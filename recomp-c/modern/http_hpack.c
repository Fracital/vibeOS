/*
 * RFC 7541 HPACK (Header Compression for HTTP/2) core ported to
 * standalone C for wasm32-freestanding (backing winhttp.dll / http2).
 *
 * Origins and specifications:
 *   - IETF RFC 7541 (HPACK: Header Compression for HTTP/2):
 *       Section 4.1   (Dynamic table size accounting: name + value + 32)
 *       Section 4.2   (Maximum table size and eviction order)
 *       Section 4.3   (FIFO eviction, newest entry at lowest dynamic index)
 *       Section 5.1   (N-bit prefix integer representation, overflow-safe)
 *       Section 5.2   (String literal and canonical Huffman representation,
 *                      strict EOS / padding validation)
 *       Section 6.1   (Indexed Header Field, 1xxxxxxx, 7-bit prefix)
 *       Section 6.2.1 (Literal Header Field with Incremental Indexing, 01xxxxxx)
 *       Section 6.2.2 (Literal Header Field without Indexing, 0000xxxx)
 *       Section 6.2.3 (Literal Header Field Never Indexed, 0001xxxx)
 *       Section 6.3   (Dynamic Table Size Update, 001xxxxx, 5-bit prefix)
 *       Appendix A    (Static Table Definition, 61 entries)
 *       Appendix B    (Canonical Huffman Code Table, 256 bytes + EOS 256)
 *
 * Standalone freestanding wasm32 build:
 *   - 0 imports, 0 warnings, static pools only.
 *   - All 8-bit parameters use BYTE (uint8_t) to avoid signed char ABI.
 *   - No libc memcpy/memset/memcmp calls. Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  INT;
typedef int32_t  LONG;
typedef uint64_t QWORD;

/* ---- Error codes ---- */

#define HPACK_OK                    0
#define HPACK_ERR_INVALID_ARG      -1
#define HPACK_ERR_NEED_MORE        -2
#define HPACK_ERR_BUFFER_TOO_SMALL -3
#define HPACK_ERR_INT_OVERFLOW     -4
#define HPACK_ERR_BAD_INDEX        -5
#define HPACK_ERR_HUFF_INVALID     -6
#define HPACK_ERR_HUFF_PADDING     -7
#define HPACK_ERR_TABLE_SIZE       -8
#define HPACK_ERR_NO_CTX           -9
#define HPACK_ERR_ENTRY_TOO_LARGE  -10
#define HPACK_ERR_TOO_MANY_HEADERS -11
#define HPACK_ERR_PROTOCOL         -12

/* ---- RFC 7541 constants ---- */

#define HPACK_STATIC_COUNT           61u
#define HPACK_ENTRY_OVERHEAD         32u
#define HPACK_DEFAULT_MAX_TABLE_SIZE 4096u
#define HPACK_MAX_CONTEXTS           8u
#define HPACK_MAX_DYN_ENTRIES        128u
#define HPACK_DYN_BUF_SIZE           16384u
#define HPACK_SCRATCH_SIZE           16384u
#define HPACK_DECODE_MAX_HEADERS     128u
#define HPACK_DECODE_BUF_SIZE        16384u
#define HPACK_HUFF_SYM_COUNT         257u
#define HPACK_HUFF_EOS_SYM           256u
#define HPACK_HUFF_MAX_NODES         515u

/* ---- Header encode modes ---- */

#define HPACK_MODE_INDEXED_OR_INC    0u
#define HPACK_MODE_WITHOUT_INDEX     1u
#define HPACK_MODE_NEVER_INDEX       2u
#define HPACK_MODE_FORCE_INC         3u

/* ---- Header Huffman modes ---- */

#define HPACK_HUFF_NEVER             0u
#define HPACK_HUFF_ALWAYS            1u
#define HPACK_HUFF_AUTO              2u

/* ---- Decoded header flags ---- */

#define HPACK_FLAG_NEVER_INDEX       1u
#define HPACK_FLAG_INDEXED           2u
#define HPACK_FLAG_INC_INDEX         4u

/* ---- Internal freestanding byte helpers ---- */

INTERNAL void h_copy(BYTE *dst, const BYTE *src, DWORD n) {
    DWORD i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

INTERNAL void h_zero(BYTE *dst, DWORD n) {
    DWORD i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

INTERNAL INT h_eq(const BYTE *a, DWORD a_len, const BYTE *b, DWORD b_len) {
    DWORD i;
    if (a_len != b_len) {
        return 0;
    }
    for (i = 0u; i < a_len; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

/* ---- RFC 7541 Appendix A: Static Table (61 entries, 1-indexed) ---- */

typedef struct {
    const char *name;
    DWORD       name_len;
    const char *value;
    DWORD       value_len;
} HpackStaticEntry;

static const HpackStaticEntry g_static_table[HPACK_STATIC_COUNT] = {
    { ":authority", 10u, "", 0u },
    { ":method", 7u, "GET", 3u },
    { ":method", 7u, "POST", 4u },
    { ":path", 5u, "/", 1u },
    { ":path", 5u, "/index.html", 11u },
    { ":scheme", 7u, "http", 4u },
    { ":scheme", 7u, "https", 5u },
    { ":status", 7u, "200", 3u },
    { ":status", 7u, "204", 3u },
    { ":status", 7u, "206", 3u },
    { ":status", 7u, "304", 3u },
    { ":status", 7u, "400", 3u },
    { ":status", 7u, "404", 3u },
    { ":status", 7u, "500", 3u },
    { "accept-charset", 14u, "", 0u },
    { "accept-encoding", 15u, "gzip, deflate", 13u },
    { "accept-language", 15u, "", 0u },
    { "accept-ranges", 13u, "", 0u },
    { "accept", 6u, "", 0u },
    { "access-control-allow-origin", 27u, "", 0u },
    { "age", 3u, "", 0u },
    { "allow", 5u, "", 0u },
    { "authorization", 13u, "", 0u },
    { "cache-control", 13u, "", 0u },
    { "content-disposition", 19u, "", 0u },
    { "content-encoding", 16u, "", 0u },
    { "content-language", 16u, "", 0u },
    { "content-length", 14u, "", 0u },
    { "content-location", 16u, "", 0u },
    { "content-range", 13u, "", 0u },
    { "content-type", 12u, "", 0u },
    { "cookie", 6u, "", 0u },
    { "date", 4u, "", 0u },
    { "etag", 4u, "", 0u },
    { "expect", 6u, "", 0u },
    { "expires", 7u, "", 0u },
    { "from", 4u, "", 0u },
    { "host", 4u, "", 0u },
    { "if-match", 8u, "", 0u },
    { "if-modified-since", 17u, "", 0u },
    { "if-none-match", 13u, "", 0u },
    { "if-range", 8u, "", 0u },
    { "if-unmodified-since", 19u, "", 0u },
    { "last-modified", 13u, "", 0u },
    { "link", 4u, "", 0u },
    { "location", 8u, "", 0u },
    { "max-forwards", 12u, "", 0u },
    { "proxy-authenticate", 18u, "", 0u },
    { "proxy-authorization", 19u, "", 0u },
    { "range", 5u, "", 0u },
    { "referer", 7u, "", 0u },
    { "refresh", 7u, "", 0u },
    { "retry-after", 11u, "", 0u },
    { "server", 6u, "", 0u },
    { "set-cookie", 10u, "", 0u },
    { "strict-transport-security", 25u, "", 0u },
    { "transfer-encoding", 17u, "", 0u },
    { "user-agent", 10u, "", 0u },
    { "vary", 4u, "", 0u },
    { "via", 3u, "", 0u },
    { "www-authenticate", 16u, "", 0u },
};

/* ---- RFC 7541 Appendix B: Canonical Huffman Table (256 + EOS) ---- */

typedef struct {
    DWORD code;
    BYTE  nbits;
} HpackHuffCode;

static const HpackHuffCode g_huff_table[HPACK_HUFF_SYM_COUNT] = {
    { 0x00001ff8u, 13u }, { 0x007fffd8u, 23u }, { 0x0fffffe2u, 28u }, { 0x0fffffe3u, 28u },
    { 0x0fffffe4u, 28u }, { 0x0fffffe5u, 28u }, { 0x0fffffe6u, 28u }, { 0x0fffffe7u, 28u },
    { 0x0fffffe8u, 28u }, { 0x00ffffeau, 24u }, { 0x3ffffffcu, 30u }, { 0x0fffffe9u, 28u },
    { 0x0fffffeau, 28u }, { 0x3ffffffdu, 30u }, { 0x0fffffebu, 28u }, { 0x0fffffecu, 28u },
    { 0x0fffffedu, 28u }, { 0x0fffffeeu, 28u }, { 0x0fffffefu, 28u }, { 0x0ffffff0u, 28u },
    { 0x0ffffff1u, 28u }, { 0x0ffffff2u, 28u }, { 0x3ffffffeu, 30u }, { 0x0ffffff3u, 28u },
    { 0x0ffffff4u, 28u }, { 0x0ffffff5u, 28u }, { 0x0ffffff6u, 28u }, { 0x0ffffff7u, 28u },
    { 0x0ffffff8u, 28u }, { 0x0ffffff9u, 28u }, { 0x0ffffffau, 28u }, { 0x0ffffffbu, 28u },
    { 0x00000014u,  6u }, { 0x000003f8u, 10u }, { 0x000003f9u, 10u }, { 0x00000ffau, 12u },
    { 0x00001ff9u, 13u }, { 0x00000015u,  6u }, { 0x000000f8u,  8u }, { 0x000007fau, 11u },
    { 0x000003fau, 10u }, { 0x000003fbu, 10u }, { 0x000000f9u,  8u }, { 0x000007fbu, 11u },
    { 0x000000fau,  8u }, { 0x00000016u,  6u }, { 0x00000017u,  6u }, { 0x00000018u,  6u },
    { 0x00000000u,  5u }, { 0x00000001u,  5u }, { 0x00000002u,  5u }, { 0x00000019u,  6u },
    { 0x0000001au,  6u }, { 0x0000001bu,  6u }, { 0x0000001cu,  6u }, { 0x0000001du,  6u },
    { 0x0000001eu,  6u }, { 0x0000001fu,  6u }, { 0x0000005cu,  7u }, { 0x000000fbu,  8u },
    { 0x00007ffcu, 15u }, { 0x00000020u,  6u }, { 0x00000ffbu, 12u }, { 0x000003fcu, 10u },
    { 0x00001ffau, 13u }, { 0x00000021u,  6u }, { 0x0000005du,  7u }, { 0x0000005eu,  7u },
    { 0x0000005fu,  7u }, { 0x00000060u,  7u }, { 0x00000061u,  7u }, { 0x00000062u,  7u },
    { 0x00000063u,  7u }, { 0x00000064u,  7u }, { 0x00000065u,  7u }, { 0x00000066u,  7u },
    { 0x00000067u,  7u }, { 0x00000068u,  7u }, { 0x00000069u,  7u }, { 0x0000006au,  7u },
    { 0x0000006bu,  7u }, { 0x0000006cu,  7u }, { 0x0000006du,  7u }, { 0x0000006eu,  7u },
    { 0x0000006fu,  7u }, { 0x00000070u,  7u }, { 0x00000071u,  7u }, { 0x00000072u,  7u },
    { 0x000000fcu,  8u }, { 0x00000073u,  7u }, { 0x000000fdu,  8u }, { 0x00001ffbu, 13u },
    { 0x0007fff0u, 19u }, { 0x00001ffcu, 13u }, { 0x00003ffcu, 14u }, { 0x00000022u,  6u },
    { 0x00007ffdu, 15u }, { 0x00000003u,  5u }, { 0x00000023u,  6u }, { 0x00000004u,  5u },
    { 0x00000024u,  6u }, { 0x00000005u,  5u }, { 0x00000025u,  6u }, { 0x00000026u,  6u },
    { 0x00000027u,  6u }, { 0x00000006u,  5u }, { 0x00000074u,  7u }, { 0x00000075u,  7u },
    { 0x00000028u,  6u }, { 0x00000029u,  6u }, { 0x0000002au,  6u }, { 0x00000007u,  5u },
    { 0x0000002bu,  6u }, { 0x00000076u,  7u }, { 0x0000002cu,  6u }, { 0x00000008u,  5u },
    { 0x00000009u,  5u }, { 0x0000002du,  6u }, { 0x00000077u,  7u }, { 0x00000078u,  7u },
    { 0x00000079u,  7u }, { 0x0000007au,  7u }, { 0x0000007bu,  7u }, { 0x00007ffeu, 15u },
    { 0x000007fcu, 11u }, { 0x00003ffdu, 14u }, { 0x00001ffdu, 13u }, { 0x0ffffffcu, 28u },
    { 0x000fffe6u, 20u }, { 0x003fffd2u, 22u }, { 0x000fffe7u, 20u }, { 0x000fffe8u, 20u },
    { 0x003fffd3u, 22u }, { 0x003fffd4u, 22u }, { 0x003fffd5u, 22u }, { 0x007fffd9u, 23u },
    { 0x003fffd6u, 22u }, { 0x007fffdau, 23u }, { 0x007fffdbu, 23u }, { 0x007fffdcu, 23u },
    { 0x007fffddu, 23u }, { 0x007fffdeu, 23u }, { 0x00ffffebu, 24u }, { 0x007fffdfu, 23u },
    { 0x00ffffecu, 24u }, { 0x00ffffedu, 24u }, { 0x003fffd7u, 22u }, { 0x007fffe0u, 23u },
    { 0x00ffffeeu, 24u }, { 0x007fffe1u, 23u }, { 0x007fffe2u, 23u }, { 0x007fffe3u, 23u },
    { 0x007fffe4u, 23u }, { 0x001fffdcu, 21u }, { 0x003fffd8u, 22u }, { 0x007fffe5u, 23u },
    { 0x003fffd9u, 22u }, { 0x007fffe6u, 23u }, { 0x007fffe7u, 23u }, { 0x00ffffefu, 24u },
    { 0x003fffdau, 22u }, { 0x001fffddu, 21u }, { 0x000fffe9u, 20u }, { 0x003fffdbu, 22u },
    { 0x003fffdcu, 22u }, { 0x007fffe8u, 23u }, { 0x007fffe9u, 23u }, { 0x001fffdeu, 21u },
    { 0x007fffeau, 23u }, { 0x003fffddu, 22u }, { 0x003fffdeu, 22u }, { 0x00fffff0u, 24u },
    { 0x001fffdfu, 21u }, { 0x003fffdfu, 22u }, { 0x007fffebu, 23u }, { 0x007fffecu, 23u },
    { 0x001fffe0u, 21u }, { 0x001fffe1u, 21u }, { 0x003fffe0u, 22u }, { 0x001fffe2u, 21u },
    { 0x007fffedu, 23u }, { 0x003fffe1u, 22u }, { 0x007fffeeu, 23u }, { 0x007fffefu, 23u },
    { 0x000fffeau, 20u }, { 0x003fffe2u, 22u }, { 0x003fffe3u, 22u }, { 0x003fffe4u, 22u },
    { 0x007ffff0u, 23u }, { 0x003fffe5u, 22u }, { 0x003fffe6u, 22u }, { 0x007ffff1u, 23u },
    { 0x03ffffe0u, 26u }, { 0x03ffffe1u, 26u }, { 0x000fffebu, 20u }, { 0x0007fff1u, 19u },
    { 0x003fffe7u, 22u }, { 0x007ffff2u, 23u }, { 0x003fffe8u, 22u }, { 0x01ffffecu, 25u },
    { 0x03ffffe2u, 26u }, { 0x03ffffe3u, 26u }, { 0x03ffffe4u, 26u }, { 0x07ffffdeu, 27u },
    { 0x07ffffdfu, 27u }, { 0x03ffffe5u, 26u }, { 0x00fffff1u, 24u }, { 0x01ffffedu, 25u },
    { 0x0007fff2u, 19u }, { 0x001fffe3u, 21u }, { 0x03ffffe6u, 26u }, { 0x07ffffe0u, 27u },
    { 0x07ffffe1u, 27u }, { 0x03ffffe7u, 26u }, { 0x07ffffe2u, 27u }, { 0x00fffff2u, 24u },
    { 0x001fffe4u, 21u }, { 0x001fffe5u, 21u }, { 0x03ffffe8u, 26u }, { 0x03ffffe9u, 26u },
    { 0x0ffffffdu, 28u }, { 0x07ffffe3u, 27u }, { 0x07ffffe4u, 27u }, { 0x07ffffe5u, 27u },
    { 0x000fffecu, 20u }, { 0x00fffff3u, 24u }, { 0x000fffedu, 20u }, { 0x001fffe6u, 21u },
    { 0x003fffe9u, 22u }, { 0x001fffe7u, 21u }, { 0x001fffe8u, 21u }, { 0x007ffff3u, 23u },
    { 0x003fffeau, 22u }, { 0x003fffebu, 22u }, { 0x01ffffeeu, 25u }, { 0x01ffffefu, 25u },
    { 0x00fffff4u, 24u }, { 0x00fffff5u, 24u }, { 0x03ffffeau, 26u }, { 0x007ffff4u, 23u },
    { 0x03ffffebu, 26u }, { 0x07ffffe6u, 27u }, { 0x03ffffecu, 26u }, { 0x03ffffedu, 26u },
    { 0x07ffffe7u, 27u }, { 0x07ffffe8u, 27u }, { 0x07ffffe9u, 27u }, { 0x07ffffeau, 27u },
    { 0x07ffffebu, 27u }, { 0x0ffffffeu, 28u }, { 0x07ffffecu, 27u }, { 0x07ffffedu, 27u },
    { 0x07ffffeeu, 27u }, { 0x07ffffefu, 27u }, { 0x07fffff0u, 27u }, { 0x03ffffeeu, 26u },
    { 0x3fffffffu, 30u }
};

typedef struct {
    int16_t child[2];
    int16_t sym;
} HpackHuffNode;

static HpackHuffNode g_huff_tree[HPACK_HUFF_MAX_NODES];
static DWORD g_huff_node_count = 0u;
static BYTE g_huff_ready = 0u;

INTERNAL void huff_init_tree(void) {
    DWORD sym;
    DWORD i;
    if (g_huff_ready) {
        return;
    }
    g_huff_tree[0].child[0] = -1;
    g_huff_tree[0].child[1] = -1;
    g_huff_tree[0].sym = -1;
    g_huff_node_count = 1u;

    for (sym = 0u; sym < HPACK_HUFF_SYM_COUNT; sym++) {
        DWORD code = g_huff_table[sym].code;
        BYTE nbits = g_huff_table[sym].nbits;
        int16_t cur = 0;
        for (i = 0u; i < (DWORD)nbits; i++) {
            BYTE bit = (BYTE)((code >> ((DWORD)nbits - 1u - i)) & 1u);
            int16_t next = g_huff_tree[cur].child[bit];
            if (next < 0) {
                next = (int16_t)g_huff_node_count;
                g_huff_node_count++;
                g_huff_tree[next].child[0] = -1;
                g_huff_tree[next].child[1] = -1;
                g_huff_tree[next].sym = -1;
                g_huff_tree[cur].child[bit] = next;
            }
            cur = next;
        }
        g_huff_tree[cur].sym = (int16_t)sym;
    }
    g_huff_ready = 1u;
}

/* ---- Static scratch and decoded header arena ---- */

static BYTE g_scratch[HPACK_SCRATCH_SIZE];

typedef struct {
    DWORD name_off;
    DWORD name_len;
    DWORD val_off;
    DWORD val_len;
    BYTE  flags;
} HpackDecodedHeader;

static HpackDecodedHeader g_decoded[HPACK_DECODE_MAX_HEADERS];
static BYTE  g_decoded_buf[HPACK_DECODE_BUF_SIZE];
static DWORD g_decoded_count = 0u;
static DWORD g_decoded_used = 0u;

/* ---- Dynamic FIFO table contexts ---- */

typedef struct {
    DWORD name_off;
    DWORD name_len;
    DWORD val_off;
    DWORD val_len;
} HpackDynEntry;

typedef struct {
    BYTE          in_use;
    DWORD         max_size;
    DWORD         allowed_max_size;
    DWORD         rfc_size;
    DWORD         count;
    DWORD         head_idx; /* index of oldest entry in ring */
    DWORD         data_start;
    DWORD         data_end;
    HpackDynEntry entries[HPACK_MAX_DYN_ENTRIES];
    BYTE          arena[HPACK_DYN_BUF_SIZE];
} HpackContext;

static HpackContext g_contexts[HPACK_MAX_CONTEXTS];

INTERNAL HpackContext *h_get_ctx(DWORD handle) {
    if (handle == 0u || handle > HPACK_MAX_CONTEXTS) {
        return NULL;
    }
    if (!g_contexts[handle - 1u].in_use) {
        return NULL;
    }
    return &g_contexts[handle - 1u];
}

/* Logical dynamic index 0 is newest (RFC 7541 index 62). */
INTERNAL HpackDynEntry *h_dyn_entry_at(HpackContext *ctx, DWORD logical_idx) {
    DWORD pos;
    if (logical_idx >= ctx->count) {
        return NULL;
    }
    pos = (ctx->head_idx + (ctx->count - 1u - logical_idx)) % HPACK_MAX_DYN_ENTRIES;
    return &ctx->entries[pos];
}

INTERNAL void h_dyn_evict_one(HpackContext *ctx) {
    HpackDynEntry *oldest;
    DWORD entry_rfc;
    if (ctx->count == 0u) {
        return;
    }
    oldest = &ctx->entries[ctx->head_idx];
    entry_rfc = oldest->name_len + oldest->val_len + HPACK_ENTRY_OVERHEAD;
    if (ctx->rfc_size >= entry_rfc) {
        ctx->rfc_size -= entry_rfc;
    } else {
        ctx->rfc_size = 0u;
    }
    ctx->head_idx = (ctx->head_idx + 1u) % HPACK_MAX_DYN_ENTRIES;
    ctx->count--;
    if (ctx->count == 0u) {
        ctx->data_start = 0u;
        ctx->data_end = 0u;
        ctx->head_idx = 0u;
        ctx->rfc_size = 0u;
    } else {
        ctx->data_start = ctx->entries[ctx->head_idx].name_off;
    }
}

INTERNAL void h_dyn_evict_to_size(HpackContext *ctx, DWORD target_size) {
    while (ctx->count > 0u && ctx->rfc_size > target_size) {
        h_dyn_evict_one(ctx);
    }
}

INTERNAL void h_dyn_compact(HpackContext *ctx) {
    DWORD live_bytes;
    DWORD shift;
    DWORD i;
    if (ctx->count == 0u) {
        ctx->data_start = 0u;
        ctx->data_end = 0u;
        return;
    }
    if (ctx->data_start == 0u) {
        return;
    }
    shift = ctx->data_start;
    live_bytes = ctx->data_end - ctx->data_start;
    for (i = 0u; i < live_bytes; i++) {
        ctx->arena[i] = ctx->arena[shift + i];
    }
    for (i = 0u; i < ctx->count; i++) {
        DWORD pos = (ctx->head_idx + i) % HPACK_MAX_DYN_ENTRIES;
        ctx->entries[pos].name_off -= shift;
        ctx->entries[pos].val_off -= shift;
    }
    ctx->data_start = 0u;
    ctx->data_end = live_bytes;
}

INTERNAL LONG h_dyn_insert(
    HpackContext *ctx,
    const BYTE *name, DWORD name_len,
    const BYTE *val,  DWORD val_len
) {
    DWORD raw_len;
    DWORD entry_rfc;
    DWORD tail_pos;
    HpackDynEntry *slot;

    if (name_len > HPACK_DYN_BUF_SIZE || val_len > HPACK_DYN_BUF_SIZE) {
        /* Per RFC 7541 Section 4.4, inserting an oversized entry empties the table. */
        while (ctx->count > 0u) {
            h_dyn_evict_one(ctx);
        }
        return HPACK_OK;
    }
    raw_len = name_len + val_len;
    if (raw_len > HPACK_DYN_BUF_SIZE) {
        while (ctx->count > 0u) {
            h_dyn_evict_one(ctx);
        }
        return HPACK_OK;
    }
    entry_rfc = raw_len + HPACK_ENTRY_OVERHEAD;
    if (entry_rfc > ctx->max_size) {
        /* RFC 7541 Section 4.4: entry larger than max_size empties table without error. */
        while (ctx->count > 0u) {
            h_dyn_evict_one(ctx);
        }
        return HPACK_OK;
    }
    while (ctx->count > 0u &&
           (ctx->rfc_size + entry_rfc > ctx->max_size || ctx->count >= HPACK_MAX_DYN_ENTRIES)) {
        h_dyn_evict_one(ctx);
    }
    if (ctx->data_end + raw_len > HPACK_DYN_BUF_SIZE) {
        h_dyn_compact(ctx);
    }
    while (ctx->count > 0u && ctx->data_end + raw_len > HPACK_DYN_BUF_SIZE) {
        h_dyn_evict_one(ctx);
        h_dyn_compact(ctx);
    }
    if (ctx->data_end + raw_len > HPACK_DYN_BUF_SIZE) {
        return HPACK_ERR_ENTRY_TOO_LARGE;
    }

    tail_pos = (ctx->head_idx + ctx->count) % HPACK_MAX_DYN_ENTRIES;
    slot = &ctx->entries[tail_pos];
    slot->name_off = ctx->data_end;
    slot->name_len = name_len;
    if (name_len > 0u) {
        h_copy(&ctx->arena[ctx->data_end], name, name_len);
    }
    ctx->data_end += name_len;

    slot->val_off = ctx->data_end;
    slot->val_len = val_len;
    if (val_len > 0u) {
        h_copy(&ctx->arena[ctx->data_end], val, val_len);
    }
    ctx->data_end += val_len;

    ctx->count++;
    ctx->rfc_size += entry_rfc;
    return HPACK_OK;
}

/* ---- Scratch buffer exports ---- */

WASM_EXPORT BYTE *hpack_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD hpack_get_scratch_size(void) {
    return HPACK_SCRATCH_SIZE;
}

/* ---- RFC 7541 Section 5.1: N-bit prefix integer encode/decode ---- */

WASM_EXPORT LONG hpack_encode_int(
    QWORD value,
    BYTE prefix_bits,
    BYTE prefix_mask,
    BYTE *out,
    DWORD out_cap,
    DWORD *out_written
) {
    DWORD max_prefix;
    BYTE high_bits;
    DWORD pos = 0u;

    if (!out || prefix_bits < 1u || prefix_bits > 8u) {
        return HPACK_ERR_INVALID_ARG;
    }
    if (out_cap < 1u) {
        return HPACK_ERR_BUFFER_TOO_SMALL;
    }
    max_prefix = (1u << (DWORD)prefix_bits) - 1u;
    high_bits = (BYTE)(prefix_mask & (BYTE)(~max_prefix));

    if (value < (QWORD)max_prefix) {
        out[pos++] = (BYTE)(high_bits | (BYTE)value);
        if (out_written) {
            *out_written = pos;
        }
        return HPACK_OK;
    }

    out[pos++] = (BYTE)(high_bits | (BYTE)max_prefix);
    value -= (QWORD)max_prefix;
    while (value >= 128u) {
        if (pos >= out_cap) {
            return HPACK_ERR_BUFFER_TOO_SMALL;
        }
        out[pos++] = (BYTE)((value & 0x7Fu) | 0x80u);
        value >>= 7u;
    }
    if (pos >= out_cap) {
        return HPACK_ERR_BUFFER_TOO_SMALL;
    }
    out[pos++] = (BYTE)value;
    if (out_written) {
        *out_written = pos;
    }
    return HPACK_OK;
}

WASM_EXPORT LONG hpack_decode_int(
    const BYTE *in,
    DWORD in_len,
    BYTE prefix_bits,
    QWORD *out_val,
    DWORD *out_consumed
) {
    DWORD max_prefix;
    QWORD val;
    DWORD pos = 1u;
    DWORD shift = 0u;

    if (!in || !out_val || prefix_bits < 1u || prefix_bits > 8u) {
        return HPACK_ERR_INVALID_ARG;
    }
    if (in_len < 1u) {
        return HPACK_ERR_NEED_MORE;
    }
    max_prefix = (1u << (DWORD)prefix_bits) - 1u;
    val = (QWORD)(in[0] & (BYTE)max_prefix);

    if (val < (QWORD)max_prefix) {
        *out_val = val;
        if (out_consumed) {
            *out_consumed = 1u;
        }
        return HPACK_OK;
    }

    for (;;) {
        BYTE b;
        QWORD payload;
        QWORD add;
        if (pos >= in_len) {
            return HPACK_ERR_NEED_MORE;
        }
        b = in[pos++];
        payload = (QWORD)(b & 0x7Fu);
        if (shift >= 64u) {
            return HPACK_ERR_INT_OVERFLOW;
        }
        if (shift == 63u && payload > 1u) {
            return HPACK_ERR_INT_OVERFLOW;
        }
        if (shift > 56u && shift < 63u) {
            DWORD max_bits = 64u - shift;
            if ((payload >> max_bits) != 0u) {
                return HPACK_ERR_INT_OVERFLOW;
            }
        }
        add = payload << shift;
        if (val > (~0ULL) - add) {
            return HPACK_ERR_INT_OVERFLOW;
        }
        val += add;
        if ((b & 0x80u) == 0u) {
            break;
        }
        shift += 7u;
    }

    *out_val = val;
    if (out_consumed) {
        *out_consumed = pos;
    }
    return HPACK_OK;
}

/* ---- RFC 7541 Section 5.2 / Appendix B: Canonical Huffman ---- */

WASM_EXPORT DWORD hpack_huff_encoded_len(const BYTE *in, DWORD in_len) {
    QWORD total_bits = 0u;
    DWORD i;
    if (!in && in_len > 0u) {
        return 0u;
    }
    for (i = 0u; i < in_len; i++) {
        total_bits += (QWORD)g_huff_table[in[i]].nbits;
    }
    return (DWORD)((total_bits + 7u) >> 3u);
}

WASM_EXPORT LONG hpack_huff_encode(
    const BYTE *in,
    DWORD in_len,
    BYTE *out,
    DWORD out_cap,
    DWORD *out_written
) {
    QWORD acc = 0u;
    DWORD acc_bits = 0u;
    DWORD pos = 0u;
    DWORD i;

    if ((!in && in_len > 0u) || !out) {
        return HPACK_ERR_INVALID_ARG;
    }

    for (i = 0u; i < in_len; i++) {
        HpackHuffCode c = g_huff_table[in[i]];
        acc = (acc << c.nbits) | (QWORD)c.code;
        acc_bits += (DWORD)c.nbits;
        while (acc_bits >= 8u) {
            if (pos >= out_cap) {
                return HPACK_ERR_BUFFER_TOO_SMALL;
            }
            acc_bits -= 8u;
            out[pos++] = (BYTE)((acc >> acc_bits) & 0xFFu);
        }
    }

    if (acc_bits > 0u) {
        DWORD pad_bits = 8u - acc_bits;
        BYTE pad_mask = (BYTE)((1u << pad_bits) - 1u);
        if (pos >= out_cap) {
            return HPACK_ERR_BUFFER_TOO_SMALL;
        }
        out[pos++] = (BYTE)(((acc << pad_bits) & 0xFFu) | pad_mask);
    }

    if (out_written) {
        *out_written = pos;
    }
    return HPACK_OK;
}

WASM_EXPORT LONG hpack_huff_decode(
    const BYTE *in,
    DWORD in_len,
    BYTE *out,
    DWORD out_cap,
    DWORD *out_written
) {
    int16_t node = 0;
    DWORD padding_bits = 0u;
    BYTE all_ones = 1u;
    DWORD out_pos = 0u;
    DWORD i;
    INT bit_idx;

    if ((!in && in_len > 0u) || (!out && out_cap > 0u)) {
        return HPACK_ERR_INVALID_ARG;
    }

    huff_init_tree();

    for (i = 0u; i < in_len; i++) {
        BYTE b = in[i];
        for (bit_idx = 7; bit_idx >= 0; bit_idx--) {
            BYTE bit = (BYTE)((b >> (DWORD)bit_idx) & 1u);
            padding_bits++;
            if (bit == 0u) {
                all_ones = 0u;
            }
            node = g_huff_tree[node].child[bit];
            if (node < 0) {
                return HPACK_ERR_HUFF_INVALID;
            }
            if (g_huff_tree[node].sym >= 0) {
                int16_t sym = g_huff_tree[node].sym;
                if (sym == (int16_t)HPACK_HUFF_EOS_SYM) {
                    /* EOS symbol inside encoded string is strictly forbidden. */
                    return HPACK_ERR_HUFF_INVALID;
                }
                if (out_pos >= out_cap) {
                    return HPACK_ERR_BUFFER_TOO_SMALL;
                }
                out[out_pos++] = (BYTE)sym;
                node = 0;
                padding_bits = 0u;
                all_ones = 1u;
            }
        }
    }

    if (padding_bits > 0u) {
        if (padding_bits > 7u || !all_ones) {
            return HPACK_ERR_HUFF_PADDING;
        }
    }

    if (out_written) {
        *out_written = out_pos;
    }
    return HPACK_OK;
}

/* ---- RFC 7541 Section 5.2: String literal encode/decode ---- */

WASM_EXPORT LONG hpack_encode_string(
    const BYTE *str,
    DWORD len,
    BYTE use_huff,
    BYTE *out,
    DWORD out_cap,
    DWORD *out_written
) {
    BYTE actually_huff = 0u;
    DWORD encoded_len = len;
    DWORD int_len = 0u;
    DWORD huff_written = 0u;
    LONG rc;

    if ((!str && len > 0u) || !out) {
        return HPACK_ERR_INVALID_ARG;
    }

    if (use_huff == HPACK_HUFF_ALWAYS) {
        actually_huff = 1u;
        encoded_len = hpack_huff_encoded_len(str, len);
    } else if (use_huff == HPACK_HUFF_AUTO) {
        DWORD hlen = hpack_huff_encoded_len(str, len);
        if (hlen < len) {
            actually_huff = 1u;
            encoded_len = hlen;
        }
    }

    rc = hpack_encode_int((QWORD)encoded_len, 7u, actually_huff ? 0x80u : 0x00u, out, out_cap, &int_len);
    if (rc != HPACK_OK) {
        return rc;
    }
    if (int_len + encoded_len > out_cap) {
        return HPACK_ERR_BUFFER_TOO_SMALL;
    }

    if (actually_huff) {
        rc = hpack_huff_encode(str, len, out + int_len, out_cap - int_len, &huff_written);
        if (rc != HPACK_OK) {
            return rc;
        }
        if (out_written) {
            *out_written = int_len + huff_written;
        }
    } else {
        if (len > 0u) {
            h_copy(out + int_len, str, len);
        }
        if (out_written) {
            *out_written = int_len + len;
        }
    }
    return HPACK_OK;
}

WASM_EXPORT LONG hpack_decode_string(
    const BYTE *in,
    DWORD in_len,
    BYTE *out,
    DWORD out_cap,
    DWORD *out_len,
    DWORD *out_consumed
) {
    BYTE is_huff;
    QWORD raw_len_q = 0u;
    DWORD int_consumed = 0u;
    DWORD raw_len;
    LONG rc;

    if (!in || (!out && out_cap > 0u)) {
        return HPACK_ERR_INVALID_ARG;
    }
    if (in_len < 1u) {
        return HPACK_ERR_NEED_MORE;
    }

    is_huff = (BYTE)((in[0] & 0x80u) != 0u);
    rc = hpack_decode_int(in, in_len, 7u, &raw_len_q, &int_consumed);
    if (rc != HPACK_OK) {
        return rc;
    }
    if (raw_len_q > (QWORD)(in_len - int_consumed)) {
        return HPACK_ERR_NEED_MORE;
    }
    raw_len = (DWORD)raw_len_q;

    if (is_huff) {
        DWORD decoded_len = 0u;
        rc = hpack_huff_decode(in + int_consumed, raw_len, out, out_cap, &decoded_len);
        if (rc != HPACK_OK) {
            return rc;
        }
        if (out_len) {
            *out_len = decoded_len;
        }
    } else {
        if (raw_len > out_cap) {
            return HPACK_ERR_BUFFER_TOO_SMALL;
        }
        if (raw_len > 0u) {
            h_copy(out, in + int_consumed, raw_len);
        }
        if (out_len) {
            *out_len = raw_len;
        }
    }

    if (out_consumed) {
        *out_consumed = int_consumed + raw_len;
    }
    return HPACK_OK;
}

/* ---- Static table API ---- */

WASM_EXPORT DWORD hpack_static_count(void) {
    return HPACK_STATIC_COUNT;
}

WASM_EXPORT const BYTE *hpack_static_get_name_ptr(DWORD index) {
    if (index < 1u || index > HPACK_STATIC_COUNT) {
        return NULL;
    }
    return (const BYTE *)g_static_table[index - 1u].name;
}

WASM_EXPORT DWORD hpack_static_get_name_len(DWORD index) {
    if (index < 1u || index > HPACK_STATIC_COUNT) {
        return 0u;
    }
    return g_static_table[index - 1u].name_len;
}

WASM_EXPORT const BYTE *hpack_static_get_value_ptr(DWORD index) {
    if (index < 1u || index > HPACK_STATIC_COUNT) {
        return NULL;
    }
    return (const BYTE *)g_static_table[index - 1u].value;
}

WASM_EXPORT DWORD hpack_static_get_value_len(DWORD index) {
    if (index < 1u || index > HPACK_STATIC_COUNT) {
        return 0u;
    }
    return g_static_table[index - 1u].value_len;
}

WASM_EXPORT LONG hpack_static_get_name(DWORD index, BYTE *out, DWORD out_cap) {
    const HpackStaticEntry *e;
    if (index < 1u || index > HPACK_STATIC_COUNT) {
        return HPACK_ERR_BAD_INDEX;
    }
    e = &g_static_table[index - 1u];
    if (!out || out_cap < e->name_len) {
        return HPACK_ERR_BUFFER_TOO_SMALL;
    }
    h_copy(out, (const BYTE *)e->name, e->name_len);
    return (LONG)e->name_len;
}

WASM_EXPORT LONG hpack_static_get_value(DWORD index, BYTE *out, DWORD out_cap) {
    const HpackStaticEntry *e;
    if (index < 1u || index > HPACK_STATIC_COUNT) {
        return HPACK_ERR_BAD_INDEX;
    }
    e = &g_static_table[index - 1u];
    if (!out && e->value_len > 0u) {
        return HPACK_ERR_INVALID_ARG;
    }
    if (out_cap < e->value_len) {
        return HPACK_ERR_BUFFER_TOO_SMALL;
    }
    if (e->value_len > 0u) {
        h_copy(out, (const BYTE *)e->value, e->value_len);
    }
    return (LONG)e->value_len;
}

WASM_EXPORT DWORD hpack_static_find(
    const BYTE *name, DWORD name_len,
    const BYTE *val,  DWORD val_len,
    DWORD *out_exact
) {
    DWORD i;
    DWORD name_match = 0u;
    if (!name && name_len > 0u) {
        return 0u;
    }
    if (out_exact) {
        *out_exact = 0u;
    }
    for (i = 0u; i < HPACK_STATIC_COUNT; i++) {
        const HpackStaticEntry *e = &g_static_table[i];
        if (h_eq(name, name_len, (const BYTE *)e->name, e->name_len)) {
            if (name_match == 0u) {
                name_match = i + 1u;
            }
            if (h_eq(val, val_len, (const BYTE *)e->value, e->value_len)) {
                if (out_exact) {
                    *out_exact = 1u;
                }
                return i + 1u;
            }
        }
    }
    return name_match;
}

/* ---- Context / dynamic table lifecycle API ---- */

WASM_EXPORT DWORD hpack_ctx_create(DWORD max_table_size) {
    DWORD i;
    for (i = 0u; i < HPACK_MAX_CONTEXTS; i++) {
        if (!g_contexts[i].in_use) {
            HpackContext *ctx = &g_contexts[i];
            ctx->in_use = 1u;
            ctx->max_size = max_table_size;
            ctx->allowed_max_size = max_table_size;
            ctx->rfc_size = 0u;
            ctx->count = 0u;
            ctx->head_idx = 0u;
            ctx->data_start = 0u;
            ctx->data_end = 0u;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT LONG hpack_ctx_destroy(DWORD handle) {
    HpackContext *ctx = h_get_ctx(handle);
    if (!ctx) {
        return HPACK_ERR_NO_CTX;
    }
    ctx->in_use = 0u;
    ctx->count = 0u;
    ctx->rfc_size = 0u;
    ctx->head_idx = 0u;
    ctx->data_start = 0u;
    ctx->data_end = 0u;
    return HPACK_OK;
}

WASM_EXPORT LONG hpack_ctx_reset(DWORD handle) {
    HpackContext *ctx = h_get_ctx(handle);
    if (!ctx) {
        return HPACK_ERR_NO_CTX;
    }
    ctx->count = 0u;
    ctx->rfc_size = 0u;
    ctx->head_idx = 0u;
    ctx->data_start = 0u;
    ctx->data_end = 0u;
    ctx->max_size = ctx->allowed_max_size;
    return HPACK_OK;
}

WASM_EXPORT LONG hpack_ctx_set_allowed_max_size(DWORD handle, DWORD allowed_max) {
    HpackContext *ctx = h_get_ctx(handle);
    if (!ctx) {
        return HPACK_ERR_NO_CTX;
    }
    ctx->allowed_max_size = allowed_max;
    if (ctx->max_size > allowed_max) {
        ctx->max_size = allowed_max;
        h_dyn_evict_to_size(ctx, ctx->max_size);
    }
    return HPACK_OK;
}

WASM_EXPORT LONG hpack_ctx_update_max_size(DWORD handle, DWORD new_max) {
    HpackContext *ctx = h_get_ctx(handle);
    if (!ctx) {
        return HPACK_ERR_NO_CTX;
    }
    if (new_max > ctx->allowed_max_size) {
        return HPACK_ERR_TABLE_SIZE;
    }
    ctx->max_size = new_max;
    h_dyn_evict_to_size(ctx, ctx->max_size);
    return HPACK_OK;
}

WASM_EXPORT DWORD hpack_ctx_get_max_size(DWORD handle) {
    HpackContext *ctx = h_get_ctx(handle);
    return ctx ? ctx->max_size : 0u;
}

WASM_EXPORT DWORD hpack_ctx_get_allowed_max_size(DWORD handle) {
    HpackContext *ctx = h_get_ctx(handle);
    return ctx ? ctx->allowed_max_size : 0u;
}

WASM_EXPORT DWORD hpack_ctx_get_dynamic_size(DWORD handle) {
    HpackContext *ctx = h_get_ctx(handle);
    return ctx ? ctx->rfc_size : 0u;
}

WASM_EXPORT DWORD hpack_ctx_get_dynamic_count(DWORD handle) {
    HpackContext *ctx = h_get_ctx(handle);
    return ctx ? ctx->count : 0u;
}

WASM_EXPORT LONG hpack_ctx_dynamic_insert(
    DWORD handle,
    const BYTE *name, DWORD name_len,
    const BYTE *val,  DWORD val_len
) {
    HpackContext *ctx = h_get_ctx(handle);
    if (!ctx) {
        return HPACK_ERR_NO_CTX;
    }
    if ((!name && name_len > 0u) || (!val && val_len > 0u)) {
        return HPACK_ERR_INVALID_ARG;
    }
    return h_dyn_insert(ctx, name, name_len, val, val_len);
}

WASM_EXPORT LONG hpack_ctx_lookup_index(
    DWORD handle,
    DWORD index,
    BYTE *name_out, DWORD name_cap, DWORD *name_len_out,
    BYTE *val_out,  DWORD val_cap,  DWORD *val_len_out
) {
    HpackContext *ctx = h_get_ctx(handle);
    if (!ctx) {
        return HPACK_ERR_NO_CTX;
    }
    if (index == 0u) {
        return HPACK_ERR_BAD_INDEX;
    }
    if (index <= HPACK_STATIC_COUNT) {
        const HpackStaticEntry *e = &g_static_table[index - 1u];
        if (name_out) {
            if (name_cap < e->name_len) {
                return HPACK_ERR_BUFFER_TOO_SMALL;
            }
            if (e->name_len > 0u) {
                h_copy(name_out, (const BYTE *)e->name, e->name_len);
            }
        }
        if (name_len_out) {
            *name_len_out = e->name_len;
        }
        if (val_out) {
            if (val_cap < e->value_len) {
                return HPACK_ERR_BUFFER_TOO_SMALL;
            }
            if (e->value_len > 0u) {
                h_copy(val_out, (const BYTE *)e->value, e->value_len);
            }
        }
        if (val_len_out) {
            *val_len_out = e->value_len;
        }
        return HPACK_OK;
    }
    {
        DWORD dyn_idx = index - HPACK_STATIC_COUNT - 1u;
        HpackDynEntry *d = h_dyn_entry_at(ctx, dyn_idx);
        if (!d) {
            return HPACK_ERR_BAD_INDEX;
        }
        if (name_out) {
            if (name_cap < d->name_len) {
                return HPACK_ERR_BUFFER_TOO_SMALL;
            }
            if (d->name_len > 0u) {
                h_copy(name_out, &ctx->arena[d->name_off], d->name_len);
            }
        }
        if (name_len_out) {
            *name_len_out = d->name_len;
        }
        if (val_out) {
            if (val_cap < d->val_len) {
                return HPACK_ERR_BUFFER_TOO_SMALL;
            }
            if (d->val_len > 0u) {
                h_copy(val_out, &ctx->arena[d->val_off], d->val_len);
            }
        }
        if (val_len_out) {
            *val_len_out = d->val_len;
        }
        return HPACK_OK;
    }
}

WASM_EXPORT DWORD hpack_ctx_find(
    DWORD handle,
    const BYTE *name, DWORD name_len,
    const BYTE *val,  DWORD val_len,
    DWORD *out_exact
) {
    HpackContext *ctx = h_get_ctx(handle);
    DWORD name_match = 0u;
    DWORD i;

    if (out_exact) {
        *out_exact = 0u;
    }
    if (!ctx) {
        return 0u;
    }
    if ((!name && name_len > 0u) || (!val && val_len > 0u)) {
        return 0u;
    }

    /* Search static table first */
    for (i = 0u; i < HPACK_STATIC_COUNT; i++) {
        const HpackStaticEntry *e = &g_static_table[i];
        if (h_eq(name, name_len, (const BYTE *)e->name, e->name_len)) {
            if (name_match == 0u) {
                name_match = i + 1u;
            }
            if (h_eq(val, val_len, (const BYTE *)e->value, e->value_len)) {
                if (out_exact) {
                    *out_exact = 1u;
                }
                return i + 1u;
            }
        }
    }

    /* Search dynamic table (newest first) */
    for (i = 0u; i < ctx->count; i++) {
        HpackDynEntry *d = h_dyn_entry_at(ctx, i);
        if (d && h_eq(name, name_len, &ctx->arena[d->name_off], d->name_len)) {
            if (name_match == 0u) {
                name_match = HPACK_STATIC_COUNT + 1u + i;
            }
            if (h_eq(val, val_len, &ctx->arena[d->val_off], d->val_len)) {
                if (out_exact) {
                    *out_exact = 1u;
                }
                return HPACK_STATIC_COUNT + 1u + i;
            }
        }
    }

    return name_match;
}

/* ---- Full header-block encode API ---- */

WASM_EXPORT LONG hpack_encode_size_update(
    DWORD handle,
    DWORD new_size,
    BYTE *out,
    DWORD out_cap,
    DWORD *out_written
) {
    HpackContext *ctx = h_get_ctx(handle);
    LONG rc;
    if (!ctx) {
        return HPACK_ERR_NO_CTX;
    }
    if (new_size > ctx->allowed_max_size) {
        return HPACK_ERR_TABLE_SIZE;
    }
    rc = hpack_encode_int((QWORD)new_size, 5u, 0x20u, out, out_cap, out_written);
    if (rc != HPACK_OK) {
        return rc;
    }
    ctx->max_size = new_size;
    h_dyn_evict_to_size(ctx, ctx->max_size);
    return HPACK_OK;
}

WASM_EXPORT LONG hpack_encode_indexed(
    DWORD handle,
    DWORD index,
    BYTE *out,
    DWORD out_cap,
    DWORD *out_written
) {
    HpackContext *ctx = h_get_ctx(handle);
    if (!ctx) {
        return HPACK_ERR_NO_CTX;
    }
    if (index == 0u || index > HPACK_STATIC_COUNT + ctx->count) {
        return HPACK_ERR_BAD_INDEX;
    }
    return hpack_encode_int((QWORD)index, 7u, 0x80u, out, out_cap, out_written);
}

WASM_EXPORT LONG hpack_encode_header(
    DWORD handle,
    const BYTE *name, DWORD name_len,
    const BYTE *val,  DWORD val_len,
    BYTE mode,
    BYTE use_huff,
    BYTE *out,
    DWORD out_cap,
    DWORD *out_written
) {
    HpackContext *ctx = h_get_ctx(handle);
    DWORD exact = 0u;
    DWORD idx;
    BYTE prefix_bits;
    BYTE prefix_mask;
    BYTE insert_dyn = 0u;
    DWORD pos = 0u;
    DWORD step = 0u;
    LONG rc;

    if (!ctx) {
        return HPACK_ERR_NO_CTX;
    }
    if ((!name && name_len > 0u) || (!val && val_len > 0u) || !out) {
        return HPACK_ERR_INVALID_ARG;
    }

    idx = hpack_ctx_find(handle, name, name_len, val, val_len, &exact);

    if (mode == HPACK_MODE_INDEXED_OR_INC && exact && idx > 0u) {
        return hpack_encode_int((QWORD)idx, 7u, 0x80u, out, out_cap, out_written);
    }

    if (mode == HPACK_MODE_INDEXED_OR_INC || mode == HPACK_MODE_FORCE_INC) {
        prefix_bits = 6u;
        prefix_mask = 0x40u;
        insert_dyn = 1u;
    } else if (mode == HPACK_MODE_WITHOUT_INDEX) {
        prefix_bits = 4u;
        prefix_mask = 0x00u;
    } else if (mode == HPACK_MODE_NEVER_INDEX) {
        prefix_bits = 4u;
        prefix_mask = 0x10u;
    } else {
        return HPACK_ERR_INVALID_ARG;
    }

    rc = hpack_encode_int((QWORD)idx, prefix_bits, prefix_mask, out, out_cap, &step);
    if (rc != HPACK_OK) {
        return rc;
    }
    pos += step;

    if (idx == 0u) {
        rc = hpack_encode_string(name, name_len, use_huff, out + pos, out_cap - pos, &step);
        if (rc != HPACK_OK) {
            return rc;
        }
        pos += step;
    }

    rc = hpack_encode_string(val, val_len, use_huff, out + pos, out_cap - pos, &step);
    if (rc != HPACK_OK) {
        return rc;
    }
    pos += step;

    if (insert_dyn) {
        rc = h_dyn_insert(ctx, name, name_len, val, val_len);
        if (rc != HPACK_OK) {
            return rc;
        }
    }

    if (out_written) {
        *out_written = pos;
    }
    return HPACK_OK;
}

/* ---- Full header-block decode API ---- */

INTERNAL LONG h_decode_emit_header(
    const BYTE *name, DWORD name_len,
    const BYTE *val,  DWORD val_len,
    BYTE flags
) {
    HpackDecodedHeader *h;
    if (g_decoded_count >= HPACK_DECODE_MAX_HEADERS) {
        return HPACK_ERR_TOO_MANY_HEADERS;
    }
    if (g_decoded_used + name_len + val_len > HPACK_DECODE_BUF_SIZE) {
        return HPACK_ERR_BUFFER_TOO_SMALL;
    }
    h = &g_decoded[g_decoded_count++];
    h->name_off = g_decoded_used;
    h->name_len = name_len;
    if (name_len > 0u) {
        h_copy(&g_decoded_buf[g_decoded_used], name, name_len);
    }
    g_decoded_used += name_len;
    h->val_off = g_decoded_used;
    h->val_len = val_len;
    if (val_len > 0u) {
        h_copy(&g_decoded_buf[g_decoded_used], val, val_len);
    }
    g_decoded_used += val_len;
    h->flags = flags;
    return HPACK_OK;
}

INTERNAL LONG h_resolve_name_into_decoded(
    HpackContext *ctx,
    DWORD index,
    DWORD *out_off,
    DWORD *out_len
) {
    if (index == 0u) {
        return HPACK_ERR_BAD_INDEX;
    }
    if (index <= HPACK_STATIC_COUNT) {
        const HpackStaticEntry *e = &g_static_table[index - 1u];
        if (g_decoded_used + e->name_len > HPACK_DECODE_BUF_SIZE) {
            return HPACK_ERR_BUFFER_TOO_SMALL;
        }
        *out_off = g_decoded_used;
        *out_len = e->name_len;
        if (e->name_len > 0u) {
            h_copy(&g_decoded_buf[g_decoded_used], (const BYTE *)e->name, e->name_len);
        }
        g_decoded_used += e->name_len;
        return HPACK_OK;
    }
    {
        HpackDynEntry *d = h_dyn_entry_at(ctx, index - HPACK_STATIC_COUNT - 1u);
        if (!d) {
            return HPACK_ERR_BAD_INDEX;
        }
        if (g_decoded_used + d->name_len > HPACK_DECODE_BUF_SIZE) {
            return HPACK_ERR_BUFFER_TOO_SMALL;
        }
        *out_off = g_decoded_used;
        *out_len = d->name_len;
        if (d->name_len > 0u) {
            h_copy(&g_decoded_buf[g_decoded_used], &ctx->arena[d->name_off], d->name_len);
        }
        g_decoded_used += d->name_len;
        return HPACK_OK;
    }
}

WASM_EXPORT LONG hpack_decode_block(
    DWORD handle,
    const BYTE *in,
    DWORD in_len,
    DWORD *out_count
) {
    HpackContext *ctx = h_get_ctx(handle);
    DWORD pos = 0u;
    BYTE saw_header = 0u;

    if (!ctx) {
        return HPACK_ERR_NO_CTX;
    }
    if (!in && in_len > 0u) {
        return HPACK_ERR_INVALID_ARG;
    }

    g_decoded_count = 0u;
    g_decoded_used = 0u;

    while (pos < in_len) {
        BYTE first = in[pos];
        QWORD idx_q = 0u;
        DWORD step = 0u;
        LONG rc;

        if ((first & 0x80u) != 0u) {
            /* Section 6.1: Indexed Header Field (7-bit prefix) */
            DWORD idx;
            saw_header = 1u;
            rc = hpack_decode_int(in + pos, in_len - pos, 7u, &idx_q, &step);
            if (rc != HPACK_OK) {
                return rc;
            }
            pos += step;
            if (idx_q == 0u || idx_q > 0xFFFFFFFFULL) {
                return HPACK_ERR_BAD_INDEX;
            }
            idx = (DWORD)idx_q;
            if (idx <= HPACK_STATIC_COUNT) {
                const HpackStaticEntry *e = &g_static_table[idx - 1u];
                rc = h_decode_emit_header(
                    (const BYTE *)e->name, e->name_len,
                    (const BYTE *)e->value, e->value_len,
                    HPACK_FLAG_INDEXED
                );
            } else {
                HpackDynEntry *d = h_dyn_entry_at(ctx, idx - HPACK_STATIC_COUNT - 1u);
                if (!d) {
                    return HPACK_ERR_BAD_INDEX;
                }
                rc = h_decode_emit_header(
                    &ctx->arena[d->name_off], d->name_len,
                    &ctx->arena[d->val_off], d->val_len,
                    HPACK_FLAG_INDEXED
                );
            }
            if (rc != HPACK_OK) {
                return rc;
            }
        } else if ((first & 0xE0u) == 0x20u) {
            /* Section 6.3: Dynamic Table Size Update (5-bit prefix) */
            if (saw_header) {
                return HPACK_ERR_PROTOCOL;
            }
            rc = hpack_decode_int(in + pos, in_len - pos, 5u, &idx_q, &step);
            if (rc != HPACK_OK) {
                return rc;
            }
            pos += step;
            if (idx_q > (QWORD)ctx->allowed_max_size) {
                return HPACK_ERR_TABLE_SIZE;
            }
            ctx->max_size = (DWORD)idx_q;
            h_dyn_evict_to_size(ctx, ctx->max_size);
        } else {
            /* Literal header field: 6.2.1 (01), 6.2.3 (0001), or 6.2.2 (0000) */
            BYTE prefix_bits;
            BYTE flags = 0u;
            BYTE do_insert = 0u;
            DWORD name_off = 0u;
            DWORD name_len = 0u;
            DWORD val_off = 0u;
            DWORD val_len = 0u;
            HpackDecodedHeader *h;

            if ((first & 0xC0u) == 0x40u) {
                prefix_bits = 6u;
                do_insert = 1u;
                flags = HPACK_FLAG_INC_INDEX;
            } else if ((first & 0xF0u) == 0x10u) {
                prefix_bits = 4u;
                flags = HPACK_FLAG_NEVER_INDEX;
            } else if ((first & 0xF0u) == 0x00u) {
                prefix_bits = 4u;
                flags = 0u;
            } else {
                return HPACK_ERR_PROTOCOL;
            }

            saw_header = 1u;
            if (g_decoded_count >= HPACK_DECODE_MAX_HEADERS) {
                return HPACK_ERR_TOO_MANY_HEADERS;
            }

            rc = hpack_decode_int(in + pos, in_len - pos, prefix_bits, &idx_q, &step);
            if (rc != HPACK_OK) {
                return rc;
            }
            pos += step;
            if (idx_q > 0xFFFFFFFFULL) {
                return HPACK_ERR_BAD_INDEX;
            }

            if (idx_q == 0u) {
                name_off = g_decoded_used;
                rc = hpack_decode_string(
                    in + pos, in_len - pos,
                    &g_decoded_buf[g_decoded_used],
                    HPACK_DECODE_BUF_SIZE - g_decoded_used,
                    &name_len, &step
                );
                if (rc != HPACK_OK) {
                    return rc;
                }
                g_decoded_used += name_len;
                pos += step;
            } else {
                rc = h_resolve_name_into_decoded(ctx, (DWORD)idx_q, &name_off, &name_len);
                if (rc != HPACK_OK) {
                    return rc;
                }
            }

            val_off = g_decoded_used;
            rc = hpack_decode_string(
                in + pos, in_len - pos,
                &g_decoded_buf[g_decoded_used],
                HPACK_DECODE_BUF_SIZE - g_decoded_used,
                &val_len, &step
            );
            if (rc != HPACK_OK) {
                return rc;
            }
            g_decoded_used += val_len;
            pos += step;

            h = &g_decoded[g_decoded_count++];
            h->name_off = name_off;
            h->name_len = name_len;
            h->val_off = val_off;
            h->val_len = val_len;
            h->flags = flags;

            if (do_insert) {
                rc = h_dyn_insert(
                    ctx,
                    &g_decoded_buf[name_off], name_len,
                    &g_decoded_buf[val_off], val_len
                );
                if (rc != HPACK_OK) {
                    return rc;
                }
            }
        }
    }

    if (out_count) {
        *out_count = g_decoded_count;
    }
    return HPACK_OK;
}

/* ---- Decoded header list accessors ---- */

WASM_EXPORT DWORD hpack_decoded_count(void) {
    return g_decoded_count;
}

WASM_EXPORT const BYTE *hpack_decoded_get_name_ptr(DWORD idx) {
    if (idx >= g_decoded_count) {
        return NULL;
    }
    return &g_decoded_buf[g_decoded[idx].name_off];
}

WASM_EXPORT DWORD hpack_decoded_get_name_len(DWORD idx) {
    if (idx >= g_decoded_count) {
        return 0u;
    }
    return g_decoded[idx].name_len;
}

WASM_EXPORT const BYTE *hpack_decoded_get_value_ptr(DWORD idx) {
    if (idx >= g_decoded_count) {
        return NULL;
    }
    return &g_decoded_buf[g_decoded[idx].val_off];
}

WASM_EXPORT DWORD hpack_decoded_get_value_len(DWORD idx) {
    if (idx >= g_decoded_count) {
        return 0u;
    }
    return g_decoded[idx].val_len;
}

WASM_EXPORT DWORD hpack_decoded_get_flags(DWORD idx) {
    if (idx >= g_decoded_count) {
        return 0u;
    }
    return (DWORD)g_decoded[idx].flags;
}

WASM_EXPORT LONG hpack_decoded_get_name(DWORD idx, BYTE *out, DWORD out_cap) {
    HpackDecodedHeader *h;
    if (idx >= g_decoded_count) {
        return HPACK_ERR_BAD_INDEX;
    }
    h = &g_decoded[idx];
    if (!out && h->name_len > 0u) {
        return HPACK_ERR_INVALID_ARG;
    }
    if (out_cap < h->name_len) {
        return HPACK_ERR_BUFFER_TOO_SMALL;
    }
    if (h->name_len > 0u) {
        h_copy(out, &g_decoded_buf[h->name_off], h->name_len);
    }
    return (LONG)h->name_len;
}

WASM_EXPORT LONG hpack_decoded_get_value(DWORD idx, BYTE *out, DWORD out_cap) {
    HpackDecodedHeader *h;
    if (idx >= g_decoded_count) {
        return HPACK_ERR_BAD_INDEX;
    }
    h = &g_decoded[idx];
    if (!out && h->val_len > 0u) {
        return HPACK_ERR_INVALID_ARG;
    }
    if (out_cap < h->val_len) {
        return HPACK_ERR_BUFFER_TOO_SMALL;
    }
    if (h->val_len > 0u) {
        h_copy(out, &g_decoded_buf[h->val_off], h->val_len);
    }
    return (LONG)h->val_len;
}
