/*
 * Standalone wasm32 Khronos glTF 2.0 binary container (.glb) parser,
 * validator, chunk walker/writer, and top-level JSON metadata extractor.
 *
 * Specifications implemented:
 * - Khronos glTF 2.0 Specification, Section 4.4 (Binary glTF Layout):
 *     - 12-byte GLB header: magic (0x46546C67 "glTF"), version (2),
 *       total length in bytes (little-endian uint32).
 *     - 4-byte-aligned chunk stream: 8-byte header (chunkLength, chunkType)
 *       followed by chunkData.
 *     - Chunk 0 must be JSON (0x4E4F534A).
 *     - Chunk 1, if present, may be BIN (0x004E4942).
 *     - Unknown future chunk types are skipped safely with bounds and
 *       4-byte alignment checks.
 *     - Strict padding byte checks: 0x20 (ASCII space) for JSON chunk,
 *       0x00 for BIN chunk.
 * - RFC 8259 (JSON) iterative structural validator and top-level glTF
 *   metadata extractor (asset.version, asset.minVersion, asset.generator,
 *   asset.copyright, buffers[0].byteLength, and top-level array counts
 *   for buffers, bufferViews, accessors, meshes, nodes, materials, scenes,
 *   textures, images, samplers, animations, skins, cameras).
 *
 * Build constraints:
 * - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 * - Iterative JSON parser with explicit depth stack (no recursion).
 * - Static buffers for IO, metadata strings, and chunk table (64 KiB wasm32 stack).
 * - No signed char ABI parameters (uint8_t / BYTE only).
 * - Plain ASCII only. No stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t BYTE;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI version and GLB specification constants ---- */

#define GLB_ABI_VERSION          0x00010000u

#define GLB_MAGIC                0x46546C67u /* "glTF" little-endian */
#define GLB_VERSION_2            2u
#define GLB_HEADER_SIZE          12u
#define GLB_CHUNK_HEADER_SIZE    8u
#define GLB_CHUNK_JSON           0x4E4F534Au /* "JSON" little-endian */
#define GLB_CHUNK_BIN            0x004E4942u /* "BIN\0" little-endian */

#define GLB_PAD_JSON             0x20u /* ASCII space */
#define GLB_PAD_BIN              0x00u /* zero byte */

/* ---- Static buffer limits ---- */

#define GLB_IN_BUF_SIZE          65536u
#define GLB_OUT_BUF_SIZE         65536u
#define GLB_MAX_CHUNKS           64u
#define GLB_MAX_JSON_DEPTH       64u
#define GLB_STR_CAP              256u

/* ---- Validation flags ---- */

#define GLB_FLAG_NONE                 0x00u
#define GLB_FLAG_STRICT_JSON_PADDING  0x01u
#define GLB_FLAG_STRICT_BIN_PADDING   0x02u
#define GLB_FLAG_REQUIRE_ASSET_V2     0x04u
#define GLB_FLAG_ALLOW_UNKNOWN_CHUNKS 0x08u
#define GLB_FLAG_STRICT               (GLB_FLAG_STRICT_JSON_PADDING | \
                                       GLB_FLAG_STRICT_BIN_PADDING | \
                                       GLB_FLAG_REQUIRE_ASSET_V2 | \
                                       GLB_FLAG_ALLOW_UNKNOWN_CHUNKS)

/* ---- Error codes ---- */

#define GLB_OK                        0
#define GLB_ERR_NULL                 -1
#define GLB_ERR_TRUNCATED            -2
#define GLB_ERR_BAD_MAGIC            -3
#define GLB_ERR_BAD_VERSION          -4
#define GLB_ERR_LENGTH_MISMATCH      -5
#define GLB_ERR_UNALIGNED            -6
#define GLB_ERR_CHUNK_OVERFLOW       -7
#define GLB_ERR_MISSING_JSON         -8
#define GLB_ERR_JSON_NOT_FIRST       -9
#define GLB_ERR_DUP_JSON             -10
#define GLB_ERR_BIN_NOT_SECOND       -11
#define GLB_ERR_DUP_BIN              -12
#define GLB_ERR_UNKNOWN_DISALLOWED   -13
#define GLB_ERR_BAD_JSON_PADDING     -14
#define GLB_ERR_BAD_BIN_PADDING      -15
#define GLB_ERR_JSON_SYNTAX          -16
#define GLB_ERR_JSON_DEPTH           -17
#define GLB_ERR_JSON_NOT_OBJECT      -18
#define GLB_ERR_JSON_BAD_ESCAPE      -19
#define GLB_ERR_JSON_BAD_NUMBER      -20
#define GLB_ERR_JSON_BAD_CONTROL     -21
#define GLB_ERR_MISSING_ASSET        -22
#define GLB_ERR_BAD_ASSET_VERSION    -23
#define GLB_ERR_BIN_TOO_SHORT        -24
#define GLB_ERR_BUF_FULL             -25
#define GLB_ERR_BAD_INDEX            -26
#define GLB_ERR_TOO_MANY_CHUNKS      -27
#define GLB_ERR_WRITER_STATE         -28
#define GLB_ERR_BAD_ARG              -29

/* ---- Metadata count IDs for glb_meta_get_count ---- */

#define GLB_COUNT_BUFFERS            0u
#define GLB_COUNT_BUFFER_VIEWS       1u
#define GLB_COUNT_ACCESSORS          2u
#define GLB_COUNT_MESHES             3u
#define GLB_COUNT_NODES              4u
#define GLB_COUNT_MATERIALS          5u
#define GLB_COUNT_SCENES             6u
#define GLB_COUNT_TEXTURES           7u
#define GLB_COUNT_IMAGES             8u
#define GLB_COUNT_SAMPLERS           9u
#define GLB_COUNT_ANIMATIONS         10u
#define GLB_COUNT_SKINS              11u
#define GLB_COUNT_CAMERAS            12u
#define GLB_COUNT_MAX                13u

/* ---- Metadata string IDs for glb_meta_copy_string ---- */

#define GLB_STR_ASSET_VERSION        0u
#define GLB_STR_ASSET_MIN_VERSION    1u
#define GLB_STR_ASSET_GENERATOR      2u
#define GLB_STR_ASSET_COPYRIGHT      3u

/* ---- Structs ---- */

typedef struct {
    uint32_t magic;
    uint32_t version;
    uint32_t length;
} GlbHeader;

typedef struct {
    uint32_t type;
    uint32_t data_off;
    uint32_t data_len;
} GlbChunk;

typedef struct {
    uint32_t has_asset;
    uint32_t has_buf0_len;
    uint32_t buf0_byte_length;
    uint32_t counts[GLB_COUNT_MAX];
    BYTE asset_version[GLB_STR_CAP];
    uint32_t asset_version_len;
    BYTE asset_min_version[GLB_STR_CAP];
    uint32_t asset_min_version_len;
    BYTE asset_generator[GLB_STR_CAP];
    uint32_t asset_generator_len;
    BYTE asset_copyright[GLB_STR_CAP];
    uint32_t asset_copyright_len;
    uint32_t json_content_len;
} GlbMetadata;

typedef struct {
    BYTE *out_buf;
    uint32_t out_cap;
    uint32_t pos;
    uint32_t chunk_count;
    uint32_t active;
    uint32_t has_json;
    uint32_t has_bin;
} GlbWriter;

/* ---- Static state ---- */

static BYTE g_in_buf[GLB_IN_BUF_SIZE];
static BYTE g_out_buf[GLB_OUT_BUF_SIZE];
static GlbChunk g_chunks[GLB_MAX_CHUNKS];
static uint32_t g_chunk_count = 0u;
static GlbHeader g_header;
static GlbMetadata g_meta;
static GlbWriter g_writer;

static int32_t g_last_err = GLB_OK;
static uint32_t g_last_err_pos = 0u;
static uint32_t g_unknown_chunk_count = 0u;

/* ---- Freestanding helpers (no libc imports) ---- */

static void glb_zero(BYTE *dst, uint32_t len) {
    uint32_t i;
    volatile BYTE *v = dst;
    for (i = 0u; i < len; i++) {
        v[i] = 0u;
    }
}

static void glb_copy(BYTE *dst, const BYTE *src, uint32_t len) {
    uint32_t i;
    volatile BYTE *vd = dst;
    for (i = 0u; i < len; i++) {
        vd[i] = src[i];
    }
}

static void glb_fill(BYTE *dst, uint32_t len, BYTE val) {
    uint32_t i;
    volatile BYTE *v = dst;
    for (i = 0u; i < len; i++) {
        v[i] = val;
    }
}

static uint32_t read_u32_le(const BYTE *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8u) |
           ((uint32_t)p[2] << 16u) |
           ((uint32_t)p[3] << 24u);
}

static void write_u32_le(BYTE *p, uint32_t v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8u) & 0xFFu);
    p[2] = (BYTE)((v >> 16u) & 0xFFu);
    p[3] = (BYTE)((v >> 24u) & 0xFFu);
}

static uint32_t align4_up(uint32_t n, uint32_t *ok) {
    uint32_t rem = n & 3u;
    if (rem == 0u) {
        *ok = 1u;
        return n;
    }
    uint32_t add = 4u - rem;
    if (n > 0xFFFFFFFFu - add) {
        *ok = 0u;
        return 0u;
    }
    *ok = 1u;
    return n + add;
}

static int32_t set_err(int32_t err, uint32_t pos) {
    g_last_err = err;
    g_last_err_pos = pos;
    return err;
}

static int32_t bytes_eq_lit(const BYTE *s, uint32_t len, const char *lit) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (lit[i] == '\0') {
            return 0;
        }
        if (s[i] != (BYTE)lit[i]) {
            return 0;
        }
    }
    return lit[len] == '\0';
}

/* ---- 12-byte GLB header parse / write ---- */

WASM_EXPORT uint32_t glb_abi_version(void) {
    return GLB_ABI_VERSION;
}

WASM_EXPORT BYTE *glb_get_in_buf(void) {
    return g_in_buf;
}

WASM_EXPORT uint32_t glb_get_in_buf_cap(void) {
    return GLB_IN_BUF_SIZE;
}

WASM_EXPORT BYTE *glb_get_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT uint32_t glb_get_out_buf_cap(void) {
    return GLB_OUT_BUF_SIZE;
}

WASM_EXPORT int32_t glb_get_last_err(void) {
    return g_last_err;
}

WASM_EXPORT uint32_t glb_get_last_err_pos(void) {
    return g_last_err_pos;
}

WASM_EXPORT int32_t glb_parse_header(const BYTE *buf, uint32_t buf_len,
                                     uint32_t *out_magic,
                                     uint32_t *out_version,
                                     uint32_t *out_length) {
    if (buf == NULL) {
        return set_err(GLB_ERR_NULL, 0u);
    }
    if (buf_len < GLB_HEADER_SIZE) {
        return set_err(GLB_ERR_TRUNCATED, buf_len);
    }

    uint32_t magic = read_u32_le(buf);
    uint32_t version = read_u32_le(buf + 4u);
    uint32_t length = read_u32_le(buf + 8u);

    if (out_magic != NULL) {
        *out_magic = magic;
    }
    if (out_version != NULL) {
        *out_version = version;
    }
    if (out_length != NULL) {
        *out_length = length;
    }

    if (magic != GLB_MAGIC) {
        return set_err(GLB_ERR_BAD_MAGIC, 0u);
    }
    if (version != GLB_VERSION_2) {
        return set_err(GLB_ERR_BAD_VERSION, 4u);
    }
    if (length < GLB_HEADER_SIZE) {
        return set_err(GLB_ERR_LENGTH_MISMATCH, 8u);
    }
    if ((length & 3u) != 0u) {
        return set_err(GLB_ERR_UNALIGNED, 8u);
    }
    if (length != buf_len) {
        return set_err(GLB_ERR_LENGTH_MISMATCH, 8u);
    }

    g_header.magic = magic;
    g_header.version = version;
    g_header.length = length;
    return set_err(GLB_OK, 0u);
}

WASM_EXPORT int32_t glb_write_header(BYTE *out, uint32_t out_cap,
                                     uint32_t total_len) {
    if (out == NULL) {
        return set_err(GLB_ERR_NULL, 0u);
    }
    if (out_cap < GLB_HEADER_SIZE) {
        return set_err(GLB_ERR_BUF_FULL, 0u);
    }
    if (total_len < GLB_HEADER_SIZE) {
        return set_err(GLB_ERR_BAD_ARG, 8u);
    }
    if ((total_len & 3u) != 0u) {
        return set_err(GLB_ERR_UNALIGNED, 8u);
    }

    write_u32_le(out, GLB_MAGIC);
    write_u32_le(out + 4u, GLB_VERSION_2);
    write_u32_le(out + 8u, total_len);
    return (int32_t)GLB_HEADER_SIZE;
}

/* ---- Padding validation helpers ---- */

WASM_EXPORT int32_t glb_check_padding(const BYTE *buf, uint32_t chunk_len,
                                      uint32_t content_len, BYTE expected_pad) {
    uint32_t i;
    if (buf == NULL) {
        return set_err(GLB_ERR_NULL, 0u);
    }
    if ((chunk_len & 3u) != 0u) {
        return set_err(GLB_ERR_UNALIGNED, chunk_len);
    }
    if (content_len > chunk_len) {
        return set_err(GLB_ERR_BAD_ARG, content_len);
    }
    for (i = content_len; i < chunk_len; i++) {
        if (buf[i] != expected_pad) {
            int32_t err = (expected_pad == GLB_PAD_JSON)
                              ? GLB_ERR_BAD_JSON_PADDING
                              : GLB_ERR_BAD_BIN_PADDING;
            return set_err(err, i);
        }
    }
    return set_err(GLB_OK, 0u);
}

WASM_EXPORT int32_t glb_check_json_padding(const BYTE *buf, uint32_t chunk_len,
                                           uint32_t content_len) {
    return glb_check_padding(buf, chunk_len, content_len, GLB_PAD_JSON);
}

WASM_EXPORT int32_t glb_check_bin_padding(const BYTE *buf, uint32_t chunk_len,
                                          uint32_t content_len) {
    return glb_check_padding(buf, chunk_len, content_len, GLB_PAD_BIN);
}

/* ---- Iterative JSON lexer & glTF 2.0 top-level metadata extractor ---- */

static int32_t is_json_ws(BYTE c) {
    return (c == 0x20u || c == 0x09u || c == 0x0Au || c == 0x0Du);
}

static int32_t is_digit(BYTE c) {
    return (c >= '0' && c <= '9');
}

static int32_t is_hex_digit(BYTE c) {
    return (c >= '0' && c <= '9') ||
           (c >= 'a' && c <= 'f') ||
           (c >= 'A' && c <= 'F');
}

static uint32_t hex_val(BYTE c) {
    if (c >= '0' && c <= '9') {
        return (uint32_t)(c - '0');
    }
    if (c >= 'a' && c <= 'f') {
        return (uint32_t)(c - 'a' + 10);
    }
    return (uint32_t)(c - 'A' + 10);
}

static void skip_ws(const BYTE *buf, uint32_t len, uint32_t *pos) {
    while (*pos < len && is_json_ws(buf[*pos])) {
        (*pos)++;
    }
}

static int32_t utf8_append(BYTE *dst, uint32_t cap, uint32_t *out_len, uint32_t cp) {
    if (cp <= 0x7Fu) {
        if (*out_len + 1u >= cap) {
            return 0;
        }
        dst[(*out_len)++] = (BYTE)cp;
        return 1;
    }
    if (cp <= 0x7FFu) {
        if (*out_len + 2u >= cap) {
            return 0;
        }
        dst[(*out_len)++] = (BYTE)(0xC0u | (cp >> 6u));
        dst[(*out_len)++] = (BYTE)(0x80u | (cp & 0x3Fu));
        return 1;
    }
    if (cp <= 0xFFFFu) {
        if (*out_len + 3u >= cap) {
            return 0;
        }
        dst[(*out_len)++] = (BYTE)(0xE0u | (cp >> 12u));
        dst[(*out_len)++] = (BYTE)(0x80u | ((cp >> 6u) & 0x3Fu));
        dst[(*out_len)++] = (BYTE)(0x80u | (cp & 0x3Fu));
        return 1;
    }
    if (cp <= 0x10FFFFu) {
        if (*out_len + 4u >= cap) {
            return 0;
        }
        dst[(*out_len)++] = (BYTE)(0xF0u | (cp >> 18u));
        dst[(*out_len)++] = (BYTE)(0x80u | ((cp >> 12u) & 0x3Fu));
        dst[(*out_len)++] = (BYTE)(0x80u | ((cp >> 6u) & 0x3Fu));
        dst[(*out_len)++] = (BYTE)(0x80u | (cp & 0x3Fu));
        return 1;
    }
    return 0;
}

static int32_t parse_hex4(const BYTE *buf, uint32_t len, uint32_t pos, uint32_t *out) {
    uint32_t i;
    uint32_t v = 0u;
    if (pos + 4u > len) {
        return 0;
    }
    for (i = 0u; i < 4u; i++) {
        if (!is_hex_digit(buf[pos + i])) {
            return 0;
        }
        v = (v << 4u) | hex_val(buf[pos + i]);
    }
    *out = v;
    return 1;
}

/*
 * Parses a JSON string starting at buf[*pos] == '"'.
 * If dst != NULL, decodes up to cap-1 bytes into dst and NUL-terminates.
 * Truncation into dst is silent so long generators still validate cleanly.
 */
static int32_t json_parse_string(const BYTE *buf, uint32_t len, uint32_t *pos,
                                 BYTE *dst, uint32_t cap, uint32_t *out_len) {
    uint32_t p = *pos;
    uint32_t olen = 0u;
    if (p >= len || buf[p] != '"') {
        return set_err(GLB_ERR_JSON_SYNTAX, p);
    }
    p++;
    while (p < len) {
        BYTE c = buf[p++];
        if (c == '"') {
            if (dst != NULL && cap > 0u) {
                dst[olen] = 0u;
            }
            if (out_len != NULL) {
                *out_len = olen;
            }
            *pos = p;
            return GLB_OK;
        }
        if (c < 0x20u) {
            return set_err(GLB_ERR_JSON_BAD_CONTROL, p - 1u);
        }
        if (c == '\\') {
            if (p >= len) {
                return set_err(GLB_ERR_TRUNCATED, p);
            }
            BYTE e = buf[p++];
            uint32_t cp = 0u;
            switch (e) {
            case '"':  cp = '"'; break;
            case '\\': cp = '\\'; break;
            case '/':  cp = '/'; break;
            case 'b':  cp = 0x08u; break;
            case 'f':  cp = 0x0Cu; break;
            case 'n':  cp = 0x0Au; break;
            case 'r':  cp = 0x0Du; break;
            case 't':  cp = 0x09u; break;
            case 'u': {
                uint32_t hi = 0u;
                if (!parse_hex4(buf, len, p, &hi)) {
                    return set_err(GLB_ERR_JSON_BAD_ESCAPE, p);
                }
                p += 4u;
                if (hi >= 0xD800u && hi <= 0xDBFFu) {
                    uint32_t lo = 0u;
                    if (p + 2u > len || buf[p] != '\\' || buf[p + 1u] != 'u') {
                        return set_err(GLB_ERR_JSON_BAD_ESCAPE, p);
                    }
                    p += 2u;
                    if (!parse_hex4(buf, len, p, &lo) || lo < 0xDC00u || lo > 0xDFFFu) {
                        return set_err(GLB_ERR_JSON_BAD_ESCAPE, p);
                    }
                    p += 4u;
                    cp = 0x10000u + (((hi - 0xD800u) << 10u) | (lo - 0xDC00u));
                } else if (hi >= 0xDC00u && hi <= 0xDFFFu) {
                    return set_err(GLB_ERR_JSON_BAD_ESCAPE, p - 4u);
                } else {
                    cp = hi;
                }
                break;
            }
            default:
                return set_err(GLB_ERR_JSON_BAD_ESCAPE, p - 1u);
            }
            if (dst != NULL && cap > 0u) {
                (void)utf8_append(dst, cap, &olen, cp);
            }
        } else {
            if (dst != NULL && cap > 0u && olen + 1u < cap) {
                dst[olen++] = c;
            }
        }
    }
    return set_err(GLB_ERR_TRUNCATED, len);
}

/*
 * Parses a JSON number per RFC 8259.
 * If out_u32 != NULL and the number is a non-negative integer fitting uint32_t,
 * sets *out_is_u32 = 1 and writes *out_u32.
 */
static int32_t json_parse_number(const BYTE *buf, uint32_t len, uint32_t *pos,
                                 uint32_t *out_is_u32, uint32_t *out_u32) {
    uint32_t p = *pos;
    uint32_t is_neg = 0u;
    uint32_t is_frac_or_exp = 0u;
    uint32_t val = 0u;
    uint32_t overflow = 0u;

    if (out_is_u32 != NULL) {
        *out_is_u32 = 0u;
    }
    if (p >= len) {
        return set_err(GLB_ERR_TRUNCATED, p);
    }
    if (buf[p] == '-') {
        is_neg = 1u;
        p++;
        if (p >= len) {
            return set_err(GLB_ERR_JSON_BAD_NUMBER, p);
        }
    }
    if (buf[p] == '0') {
        p++;
        if (p < len && is_digit(buf[p])) {
            return set_err(GLB_ERR_JSON_BAD_NUMBER, p);
        }
    } else if (buf[p] >= '1' && buf[p] <= '9') {
        while (p < len && is_digit(buf[p])) {
            uint32_t d = (uint32_t)(buf[p] - '0');
            if (!is_neg && !overflow) {
                if (val > (0xFFFFFFFFu - d) / 10u) {
                    overflow = 1u;
                } else {
                    val = val * 10u + d;
                }
            }
            p++;
        }
    } else {
        return set_err(GLB_ERR_JSON_BAD_NUMBER, p);
    }
    if (p < len && buf[p] == '.') {
        is_frac_or_exp = 1u;
        p++;
        if (p >= len || !is_digit(buf[p])) {
            return set_err(GLB_ERR_JSON_BAD_NUMBER, p);
        }
        while (p < len && is_digit(buf[p])) {
            p++;
        }
    }
    if (p < len && (buf[p] == 'e' || buf[p] == 'E')) {
        is_frac_or_exp = 1u;
        p++;
        if (p < len && (buf[p] == '+' || buf[p] == '-')) {
            p++;
        }
        if (p >= len || !is_digit(buf[p])) {
            return set_err(GLB_ERR_JSON_BAD_NUMBER, p);
        }
        while (p < len && is_digit(buf[p])) {
            p++;
        }
    }

    if (out_is_u32 != NULL && out_u32 != NULL && !is_neg && !is_frac_or_exp && !overflow) {
        *out_is_u32 = 1u;
        *out_u32 = val;
    }
    *pos = p;
    return GLB_OK;
}

static int32_t json_parse_literal(const BYTE *buf, uint32_t len, uint32_t *pos,
                                  const char *lit, uint32_t lit_len) {
    uint32_t i;
    if (*pos + lit_len > len) {
        return set_err(GLB_ERR_JSON_SYNTAX, *pos);
    }
    for (i = 0u; i < lit_len; i++) {
        if (buf[*pos + i] != (BYTE)lit[i]) {
            return set_err(GLB_ERR_JSON_SYNTAX, *pos + i);
        }
    }
    *pos += lit_len;
    return GLB_OK;
}

static uint32_t lookup_count_slot(const BYTE *key, uint32_t key_len) {
    if (bytes_eq_lit(key, key_len, "buffers")) return GLB_COUNT_BUFFERS;
    if (bytes_eq_lit(key, key_len, "bufferViews")) return GLB_COUNT_BUFFER_VIEWS;
    if (bytes_eq_lit(key, key_len, "accessors")) return GLB_COUNT_ACCESSORS;
    if (bytes_eq_lit(key, key_len, "meshes")) return GLB_COUNT_MESHES;
    if (bytes_eq_lit(key, key_len, "nodes")) return GLB_COUNT_NODES;
    if (bytes_eq_lit(key, key_len, "materials")) return GLB_COUNT_MATERIALS;
    if (bytes_eq_lit(key, key_len, "scenes")) return GLB_COUNT_SCENES;
    if (bytes_eq_lit(key, key_len, "textures")) return GLB_COUNT_TEXTURES;
    if (bytes_eq_lit(key, key_len, "images")) return GLB_COUNT_IMAGES;
    if (bytes_eq_lit(key, key_len, "samplers")) return GLB_COUNT_SAMPLERS;
    if (bytes_eq_lit(key, key_len, "animations")) return GLB_COUNT_ANIMATIONS;
    if (bytes_eq_lit(key, key_len, "skins")) return GLB_COUNT_SKINS;
    if (bytes_eq_lit(key, key_len, "cameras")) return GLB_COUNT_CAMERAS;
    return GLB_COUNT_MAX;
}

/*
 * Iterative parser frame kinds for tracking glTF top-level structure.
 */
#define JF_OBJ_ROOT      1u
#define JF_OBJ_ASSET     2u
#define JF_OBJ_BUF0      3u
#define JF_OBJ_OTHER     4u
#define JF_ARR_COUNT     5u
#define JF_ARR_BUFFERS   6u
#define JF_ARR_OTHER     7u

typedef struct {
    BYTE kind;
    BYTE expect_key;   /* objects: 1 expecting key/}, 0 expecting value */
    BYTE need_comma;   /* 1 if at least one member/elem seen */
    BYTE after_comma;  /* 1 immediately after consuming ',' (reject trailing comma) */
    uint32_t meta_id;  /* count slot index for JF_ARR_COUNT, else 0 */
    uint32_t arr_idx;  /* element index inside arrays */
} JsonFrame;

static JsonFrame g_jstack[GLB_MAX_JSON_DEPTH];
static BYTE g_key_buf[GLB_STR_CAP];
static BYTE g_val_buf[GLB_STR_CAP];

static int32_t glb_parse_json_metadata(const BYTE *buf, uint32_t chunk_len,
                                       uint32_t flags, GlbMetadata *meta) {
    uint32_t pos = 0u;
    uint32_t sp = 0u;
    uint32_t last_key_len = 0u;
    uint32_t pending_count_slot = GLB_COUNT_MAX;
    int32_t rc;

    glb_zero((BYTE *)meta, (uint32_t)sizeof(GlbMetadata));
    g_key_buf[0] = 0u;

    skip_ws(buf, chunk_len, &pos);
    if (pos >= chunk_len) {
        return set_err(GLB_ERR_JSON_SYNTAX, pos);
    }
    if (buf[pos] != '{') {
        return set_err(GLB_ERR_JSON_NOT_OBJECT, pos);
    }

    g_jstack[sp].kind = JF_OBJ_ROOT;
    g_jstack[sp].expect_key = 1u;
    g_jstack[sp].need_comma = 0u;
    g_jstack[sp].after_comma = 0u;
    g_jstack[sp].meta_id = GLB_COUNT_MAX;
    g_jstack[sp].arr_idx = 0u;
    sp++;
    pos++;

    while (sp > 0u) {
        JsonFrame *top = &g_jstack[sp - 1u];
        skip_ws(buf, chunk_len, &pos);
        if (pos >= chunk_len) {
            return set_err(GLB_ERR_TRUNCATED, pos);
        }

        BYTE c = buf[pos];
        uint32_t is_obj = (top->kind == JF_OBJ_ROOT || top->kind == JF_OBJ_ASSET ||
                           top->kind == JF_OBJ_BUF0 || top->kind == JF_OBJ_OTHER);

        if (is_obj) {
            if (top->expect_key) {
                if (c == '}') {
                    if (top->after_comma) {
                        /* trailing comma before '}' */
                        return set_err(GLB_ERR_JSON_SYNTAX, pos);
                    }
                    pos++;
                    sp--;
                    if (sp > 0u) {
                        JsonFrame *par = &g_jstack[sp - 1u];
                        par->need_comma = 1u;
                        par->after_comma = 0u;
                        if (par->kind == JF_ARR_COUNT || par->kind == JF_ARR_BUFFERS) {
                            par->arr_idx++;
                        }
                    }
                    continue;
                }
                if (top->need_comma) {
                    if (c != ',') {
                        return set_err(GLB_ERR_JSON_SYNTAX, pos);
                    }
                    pos++;
                    skip_ws(buf, chunk_len, &pos);
                    if (pos >= chunk_len || buf[pos] != '"') {
                        return set_err(GLB_ERR_JSON_SYNTAX, pos);
                    }
                    top->need_comma = 0u;
                    top->after_comma = 1u;
                } else if (c != '"') {
                    return set_err(GLB_ERR_JSON_SYNTAX, pos);
                }

                /* Only decode keys in root/asset/buf0 objects. */
                if (top->kind == JF_OBJ_ROOT || top->kind == JF_OBJ_ASSET ||
                    top->kind == JF_OBJ_BUF0) {
                    rc = json_parse_string(buf, chunk_len, &pos,
                                           g_key_buf, GLB_STR_CAP, &last_key_len);
                } else {
                    last_key_len = 0u;
                    rc = json_parse_string(buf, chunk_len, &pos, NULL, 0u, NULL);
                }
                if (rc != GLB_OK) {
                    return rc;
                }

                skip_ws(buf, chunk_len, &pos);
                if (pos >= chunk_len || buf[pos] != ':') {
                    return set_err(GLB_ERR_JSON_SYNTAX, pos);
                }
                pos++;
                top->expect_key = 0u;
                top->after_comma = 0u;
                continue;
            }
        } else {
            /* Array frame */
            if (c == ']') {
                if (top->after_comma) {
                    /* trailing comma before ']' */
                    return set_err(GLB_ERR_JSON_SYNTAX, pos);
                }
                if (top->kind == JF_ARR_COUNT || top->kind == JF_ARR_BUFFERS) {
                    if (top->meta_id < GLB_COUNT_MAX) {
                        meta->counts[top->meta_id] = top->arr_idx;
                    }
                }
                pos++;
                sp--;
                if (sp > 0u) {
                    JsonFrame *par = &g_jstack[sp - 1u];
                    par->need_comma = 1u;
                    par->after_comma = 0u;
                    if (par->kind == JF_ARR_COUNT || par->kind == JF_ARR_BUFFERS) {
                        par->arr_idx++;
                    }
                }
                continue;
            }
            if (top->need_comma) {
                if (c != ',') {
                    return set_err(GLB_ERR_JSON_SYNTAX, pos);
                }
                pos++;
                skip_ws(buf, chunk_len, &pos);
                if (pos >= chunk_len) {
                    return set_err(GLB_ERR_TRUNCATED, pos);
                }
                c = buf[pos];
                top->need_comma = 0u;
                top->after_comma = 1u;
            }
        }

        /* Now parse a JSON value at buf[pos]. */
        uint32_t parent_kind = top->kind;
        uint32_t parent_arr_idx = top->arr_idx;
        if (is_obj) {
            top->expect_key = 1u;
        }
        top->after_comma = 0u;

        pending_count_slot = GLB_COUNT_MAX;
        if (c == '{') {
            BYTE new_kind = JF_OBJ_OTHER;
            if (parent_kind == JF_OBJ_ROOT && bytes_eq_lit(g_key_buf, last_key_len, "asset")) {
                new_kind = JF_OBJ_ASSET;
                meta->has_asset = 1u;
            } else if (parent_kind == JF_ARR_BUFFERS && parent_arr_idx == 0u) {
                new_kind = JF_OBJ_BUF0;
            }
            if (sp >= GLB_MAX_JSON_DEPTH) {
                return set_err(GLB_ERR_JSON_DEPTH, pos);
            }
            g_jstack[sp].kind = new_kind;
            g_jstack[sp].expect_key = 1u;
            g_jstack[sp].need_comma = 0u;
            g_jstack[sp].after_comma = 0u;
            g_jstack[sp].meta_id = GLB_COUNT_MAX;
            g_jstack[sp].arr_idx = 0u;
            sp++;
            pos++;
            continue;
        }
        if (c == '[') {
            BYTE new_kind = JF_ARR_OTHER;
            if (parent_kind == JF_OBJ_ROOT) {
                pending_count_slot = lookup_count_slot(g_key_buf, last_key_len);
                if (pending_count_slot == GLB_COUNT_BUFFERS) {
                    new_kind = JF_ARR_BUFFERS;
                } else if (pending_count_slot < GLB_COUNT_MAX) {
                    new_kind = JF_ARR_COUNT;
                }
            }
            if (sp >= GLB_MAX_JSON_DEPTH) {
                return set_err(GLB_ERR_JSON_DEPTH, pos);
            }
            g_jstack[sp].kind = new_kind;
            g_jstack[sp].expect_key = 0u;
            g_jstack[sp].need_comma = 0u;
            g_jstack[sp].after_comma = 0u;
            g_jstack[sp].meta_id = pending_count_slot;
            g_jstack[sp].arr_idx = 0u;
            sp++;
            pos++;
            continue;
        }
        if (c == '"') {
            if (parent_kind == JF_OBJ_ASSET) {
                uint32_t vlen = 0u;
                rc = json_parse_string(buf, chunk_len, &pos,
                                       g_val_buf, GLB_STR_CAP, &vlen);
                if (rc != GLB_OK) {
                    return rc;
                }
                if (bytes_eq_lit(g_key_buf, last_key_len, "version")) {
                    glb_copy(meta->asset_version, g_val_buf, vlen + 1u);
                    meta->asset_version_len = vlen;
                } else if (bytes_eq_lit(g_key_buf, last_key_len, "minVersion")) {
                    glb_copy(meta->asset_min_version, g_val_buf, vlen + 1u);
                    meta->asset_min_version_len = vlen;
                } else if (bytes_eq_lit(g_key_buf, last_key_len, "generator")) {
                    glb_copy(meta->asset_generator, g_val_buf, vlen + 1u);
                    meta->asset_generator_len = vlen;
                } else if (bytes_eq_lit(g_key_buf, last_key_len, "copyright")) {
                    glb_copy(meta->asset_copyright, g_val_buf, vlen + 1u);
                    meta->asset_copyright_len = vlen;
                }
            } else {
                rc = json_parse_string(buf, chunk_len, &pos, NULL, 0u, NULL);
                if (rc != GLB_OK) {
                    return rc;
                }
            }
        } else if (c == 't') {
            rc = json_parse_literal(buf, chunk_len, &pos, "true", 4u);
            if (rc != GLB_OK) {
                return rc;
            }
        } else if (c == 'f') {
            rc = json_parse_literal(buf, chunk_len, &pos, "false", 5u);
            if (rc != GLB_OK) {
                return rc;
            }
        } else if (c == 'n') {
            rc = json_parse_literal(buf, chunk_len, &pos, "null", 4u);
            if (rc != GLB_OK) {
                return rc;
            }
        } else if (c == '-' || is_digit(c)) {
            uint32_t is_u32 = 0u;
            uint32_t num_val = 0u;
            rc = json_parse_number(buf, chunk_len, &pos, &is_u32, &num_val);
            if (rc != GLB_OK) {
                return rc;
            }
            if (parent_kind == JF_OBJ_BUF0 && is_u32 &&
                bytes_eq_lit(g_key_buf, last_key_len, "byteLength")) {
                meta->has_buf0_len = 1u;
                meta->buf0_byte_length = num_val;
            }
        } else {
            return set_err(GLB_ERR_JSON_SYNTAX, pos);
        }

        top->need_comma = 1u;
        if (top->kind == JF_ARR_COUNT || top->kind == JF_ARR_BUFFERS) {
            top->arr_idx++;
        }

        /* After a primitive value inside a container, mark that next member needs comma. */
        if (is_obj) {
            top->need_comma = 1u;
        }
    }

    /* Root JSON object ended at `pos`. Verify trailing bytes. */
    meta->json_content_len = pos;
    if (flags & GLB_FLAG_STRICT_JSON_PADDING) {
        uint32_t i;
        for (i = pos; i < chunk_len; i++) {
            if (buf[i] != GLB_PAD_JSON) {
                return set_err(GLB_ERR_BAD_JSON_PADDING, i);
            }
        }
    } else {
        uint32_t i;
        for (i = pos; i < chunk_len; i++) {
            if (!is_json_ws(buf[i])) {
                return set_err(GLB_ERR_BAD_JSON_PADDING, i);
            }
        }
    }

    if (flags & GLB_FLAG_REQUIRE_ASSET_V2) {
        if (!meta->has_asset) {
            return set_err(GLB_ERR_MISSING_ASSET, 0u);
        }
        if (meta->asset_version_len < 1u || meta->asset_version[0] != '2' ||
            (meta->asset_version_len >= 2u && meta->asset_version[1] != '.')) {
            return set_err(GLB_ERR_BAD_ASSET_VERSION, 0u);
        }
    }

    return GLB_OK;
}

/* ---- Full GLB chunk walker and validator ---- */

WASM_EXPORT int32_t glb_validate(const BYTE *buf, uint32_t buf_len, uint32_t flags) {
    uint32_t magic = 0u;
    uint32_t version = 0u;
    uint32_t length = 0u;
    int32_t rc;

    g_chunk_count = 0u;
    g_unknown_chunk_count = 0u;
    glb_zero((BYTE *)&g_meta, (uint32_t)sizeof(GlbMetadata));

    rc = glb_parse_header(buf, buf_len, &magic, &version, &length);
    if (rc != GLB_OK) {
        return rc;
    }

    uint32_t pos = GLB_HEADER_SIZE;
    uint32_t chunk_idx = 0u;
    uint32_t has_json = 0u;
    uint32_t has_bin = 0u;
    uint32_t json_off = 0u;
    uint32_t json_len = 0u;
    uint32_t bin_off = 0u;
    uint32_t bin_len = 0u;

    while (pos < length) {
        if (length - pos < GLB_CHUNK_HEADER_SIZE) {
            return set_err(GLB_ERR_TRUNCATED, pos);
        }
        uint32_t c_len = read_u32_le(buf + pos);
        uint32_t c_type = read_u32_le(buf + pos + 4u);
        uint32_t data_off = pos + GLB_CHUNK_HEADER_SIZE;

        if ((c_len & 3u) != 0u) {
            return set_err(GLB_ERR_UNALIGNED, pos);
        }
        if (c_len > length - data_off) {
            return set_err(GLB_ERR_CHUNK_OVERFLOW, pos);
        }

        if (c_type == GLB_CHUNK_JSON) {
            if (has_json) {
                return set_err(GLB_ERR_DUP_JSON, pos);
            }
            if (chunk_idx != 0u) {
                return set_err(GLB_ERR_JSON_NOT_FIRST, pos);
            }
            has_json = 1u;
            json_off = data_off;
            json_len = c_len;
        } else if (c_type == GLB_CHUNK_BIN) {
            if (has_bin) {
                return set_err(GLB_ERR_DUP_BIN, pos);
            }
            if (chunk_idx != 1u) {
                return set_err(GLB_ERR_BIN_NOT_SECOND, pos);
            }
            has_bin = 1u;
            bin_off = data_off;
            bin_len = c_len;
        } else {
            if (!(flags & GLB_FLAG_ALLOW_UNKNOWN_CHUNKS)) {
                return set_err(GLB_ERR_UNKNOWN_DISALLOWED, pos + 4u);
            }
            g_unknown_chunk_count++;
        }

        if (g_chunk_count >= GLB_MAX_CHUNKS) {
            return set_err(GLB_ERR_TOO_MANY_CHUNKS, pos);
        }
        g_chunks[g_chunk_count].type = c_type;
        g_chunks[g_chunk_count].data_off = data_off;
        g_chunks[g_chunk_count].data_len = c_len;
        g_chunk_count++;

        pos = data_off + c_len;
        chunk_idx++;
    }

    if (!has_json) {
        return set_err(GLB_ERR_MISSING_JSON, GLB_HEADER_SIZE);
    }

    rc = glb_parse_json_metadata(buf + json_off, json_len, flags, &g_meta);
    if (rc != GLB_OK) {
        /* Shift error position to absolute file offset. */
        g_last_err_pos += json_off;
        return rc;
    }

    if (has_bin && g_meta.has_buf0_len) {
        uint32_t expected_bin = g_meta.buf0_byte_length;
        if (bin_len < expected_bin) {
            return set_err(GLB_ERR_BIN_TOO_SHORT, bin_off);
        }
        if (flags & GLB_FLAG_STRICT_BIN_PADDING) {
            uint32_t ok = 0u;
            uint32_t aligned = align4_up(expected_bin, &ok);
            if (ok && aligned <= bin_len) {
                uint32_t i;
                for (i = expected_bin; i < aligned; i++) {
                    if (buf[bin_off + i] != GLB_PAD_BIN) {
                        return set_err(GLB_ERR_BAD_BIN_PADDING, bin_off + i);
                    }
                }
            }
        }
    }

    return set_err(GLB_OK, 0u);
}

WASM_EXPORT int32_t glb_validate_in_buf(uint32_t buf_len, uint32_t flags) {
    if (buf_len > GLB_IN_BUF_SIZE) {
        return set_err(GLB_ERR_BUF_FULL, buf_len);
    }
    return glb_validate(g_in_buf, buf_len, flags);
}

/* ---- Chunk table accessors ---- */

WASM_EXPORT uint32_t glb_get_header_magic(void) {
    return g_header.magic;
}

WASM_EXPORT uint32_t glb_get_header_version(void) {
    return g_header.version;
}

WASM_EXPORT uint32_t glb_get_header_length(void) {
    return g_header.length;
}

WASM_EXPORT uint32_t glb_get_chunk_count(void) {
    return g_chunk_count;
}

WASM_EXPORT uint32_t glb_get_unknown_chunk_count(void) {
    return g_unknown_chunk_count;
}

WASM_EXPORT int32_t glb_get_chunk_info(uint32_t index,
                                       uint32_t *out_type,
                                       uint32_t *out_data_off,
                                       uint32_t *out_data_len) {
    if (index >= g_chunk_count) {
        return set_err(GLB_ERR_BAD_INDEX, index);
    }
    if (out_type != NULL) {
        *out_type = g_chunks[index].type;
    }
    if (out_data_off != NULL) {
        *out_data_off = g_chunks[index].data_off;
    }
    if (out_data_len != NULL) {
        *out_data_len = g_chunks[index].data_len;
    }
    return GLB_OK;
}

WASM_EXPORT uint32_t glb_get_chunk_type(uint32_t index) {
    return (index < g_chunk_count) ? g_chunks[index].type : 0u;
}

WASM_EXPORT uint32_t glb_get_chunk_offset(uint32_t index) {
    return (index < g_chunk_count) ? g_chunks[index].data_off : 0u;
}

WASM_EXPORT uint32_t glb_get_chunk_length(uint32_t index) {
    return (index < g_chunk_count) ? g_chunks[index].data_len : 0u;
}

/* ---- Metadata accessors ---- */

WASM_EXPORT uint32_t glb_meta_get_count(uint32_t count_id) {
    if (count_id >= GLB_COUNT_MAX) {
        return 0u;
    }
    return g_meta.counts[count_id];
}

WASM_EXPORT uint32_t glb_meta_has_asset(void) {
    return g_meta.has_asset;
}

WASM_EXPORT uint32_t glb_meta_has_buf0_byte_length(void) {
    return g_meta.has_buf0_len;
}

WASM_EXPORT uint32_t glb_meta_get_buf0_byte_length(void) {
    return g_meta.buf0_byte_length;
}

WASM_EXPORT uint32_t glb_meta_get_json_content_len(void) {
    return g_meta.json_content_len;
}

WASM_EXPORT uint32_t glb_meta_get_string_len(uint32_t str_id) {
    switch (str_id) {
    case GLB_STR_ASSET_VERSION:     return g_meta.asset_version_len;
    case GLB_STR_ASSET_MIN_VERSION: return g_meta.asset_min_version_len;
    case GLB_STR_ASSET_GENERATOR:   return g_meta.asset_generator_len;
    case GLB_STR_ASSET_COPYRIGHT:   return g_meta.asset_copyright_len;
    default:                        return 0u;
    }
}

WASM_EXPORT int32_t glb_meta_copy_string(uint32_t str_id, BYTE *out, uint32_t out_cap) {
    const BYTE *src = NULL;
    uint32_t slen = 0u;
    if (out == NULL) {
        return set_err(GLB_ERR_NULL, 0u);
    }
    switch (str_id) {
    case GLB_STR_ASSET_VERSION:
        src = g_meta.asset_version;
        slen = g_meta.asset_version_len;
        break;
    case GLB_STR_ASSET_MIN_VERSION:
        src = g_meta.asset_min_version;
        slen = g_meta.asset_min_version_len;
        break;
    case GLB_STR_ASSET_GENERATOR:
        src = g_meta.asset_generator;
        slen = g_meta.asset_generator_len;
        break;
    case GLB_STR_ASSET_COPYRIGHT:
        src = g_meta.asset_copyright;
        slen = g_meta.asset_copyright_len;
        break;
    default:
        return set_err(GLB_ERR_BAD_INDEX, str_id);
    }
    if (out_cap < slen + 1u) {
        return set_err(GLB_ERR_BUF_FULL, slen);
    }
    glb_copy(out, src, slen);
    out[slen] = 0u;
    return (int32_t)slen;
}

/* ---- Standalone JSON metadata extractor ---- */

WASM_EXPORT int32_t glb_extract_json_metadata(const BYTE *json_buf,
                                              uint32_t json_len,
                                              uint32_t flags) {
    if (json_buf == NULL) {
        return set_err(GLB_ERR_NULL, 0u);
    }
    return set_err(glb_parse_json_metadata(json_buf, json_len, flags, &g_meta),
                   g_last_err_pos);
}

/* ---- GLB Builder / Writer ---- */

WASM_EXPORT uint32_t glb_build_size(uint32_t json_len, uint32_t bin_len) {
    uint32_t ok = 0u;
    uint32_t json_padded = align4_up(json_len, &ok);
    if (!ok) {
        return 0u;
    }
    uint32_t total = GLB_HEADER_SIZE;
    if (json_padded > 0xFFFFFFFFu - GLB_CHUNK_HEADER_SIZE) {
        return 0u;
    }
    if (total > 0xFFFFFFFFu - (GLB_CHUNK_HEADER_SIZE + json_padded)) {
        return 0u;
    }
    total += GLB_CHUNK_HEADER_SIZE + json_padded;
    if (bin_len > 0u) {
        uint32_t bin_padded = align4_up(bin_len, &ok);
        if (!ok) {
            return 0u;
        }
        if (bin_padded > 0xFFFFFFFFu - GLB_CHUNK_HEADER_SIZE) {
            return 0u;
        }
        if (total > 0xFFFFFFFFu - (GLB_CHUNK_HEADER_SIZE + bin_padded)) {
            return 0u;
        }
        total += GLB_CHUNK_HEADER_SIZE + bin_padded;
    }
    return total;
}

WASM_EXPORT int32_t glb_writer_begin(BYTE *out, uint32_t out_cap) {
    if (out == NULL) {
        return set_err(GLB_ERR_NULL, 0u);
    }
    if (out_cap < GLB_HEADER_SIZE) {
        return set_err(GLB_ERR_BUF_FULL, 0u);
    }
    g_writer.out_buf = out;
    g_writer.out_cap = out_cap;
    g_writer.pos = GLB_HEADER_SIZE;
    g_writer.chunk_count = 0u;
    g_writer.active = 1u;
    g_writer.has_json = 0u;
    g_writer.has_bin = 0u;
    write_u32_le(out, GLB_MAGIC);
    write_u32_le(out + 4u, GLB_VERSION_2);
    write_u32_le(out + 8u, GLB_HEADER_SIZE);
    return set_err(GLB_OK, 0u);
}

WASM_EXPORT int32_t glb_writer_add_chunk(uint32_t chunk_type,
                                         const BYTE *data,
                                         uint32_t data_len) {
    if (!g_writer.active || g_writer.out_buf == NULL) {
        return set_err(GLB_ERR_WRITER_STATE, 0u);
    }
    if (data_len > 0u && data == NULL) {
        return set_err(GLB_ERR_NULL, 0u);
    }
    if (chunk_type == GLB_CHUNK_JSON) {
        if (g_writer.has_json) {
            return set_err(GLB_ERR_DUP_JSON, g_writer.pos);
        }
        if (g_writer.chunk_count != 0u) {
            return set_err(GLB_ERR_JSON_NOT_FIRST, g_writer.pos);
        }
    } else if (chunk_type == GLB_CHUNK_BIN) {
        if (g_writer.has_bin) {
            return set_err(GLB_ERR_DUP_BIN, g_writer.pos);
        }
        if (g_writer.chunk_count != 1u) {
            return set_err(GLB_ERR_BIN_NOT_SECOND, g_writer.pos);
        }
    } else {
        if (g_writer.chunk_count == 0u) {
            return set_err(GLB_ERR_JSON_NOT_FIRST, g_writer.pos);
        }
    }

    uint32_t ok = 0u;
    uint32_t padded_len = align4_up(data_len, &ok);
    if (!ok) {
        return set_err(GLB_ERR_CHUNK_OVERFLOW, g_writer.pos);
    }
    if (padded_len > 0xFFFFFFFFu - GLB_CHUNK_HEADER_SIZE) {
        return set_err(GLB_ERR_CHUNK_OVERFLOW, g_writer.pos);
    }
    uint32_t need = GLB_CHUNK_HEADER_SIZE + padded_len;
    if (need > g_writer.out_cap - g_writer.pos) {
        return set_err(GLB_ERR_BUF_FULL, g_writer.pos);
    }

    BYTE *p = g_writer.out_buf + g_writer.pos;
    write_u32_le(p, padded_len);
    write_u32_le(p + 4u, chunk_type);
    if (data_len > 0u) {
        glb_copy(p + GLB_CHUNK_HEADER_SIZE, data, data_len);
    }
    if (padded_len > data_len) {
        BYTE pad = (chunk_type == GLB_CHUNK_JSON) ? GLB_PAD_JSON : GLB_PAD_BIN;
        glb_fill(p + GLB_CHUNK_HEADER_SIZE + data_len, padded_len - data_len, pad);
    }

    if (chunk_type == GLB_CHUNK_JSON) {
        g_writer.has_json = 1u;
    } else if (chunk_type == GLB_CHUNK_BIN) {
        g_writer.has_bin = 1u;
    }
    g_writer.pos += need;
    g_writer.chunk_count++;
    return (int32_t)g_writer.pos;
}

WASM_EXPORT int32_t glb_writer_finish(void) {
    if (!g_writer.active || g_writer.out_buf == NULL) {
        return set_err(GLB_ERR_WRITER_STATE, 0u);
    }
    if (!g_writer.has_json) {
        return set_err(GLB_ERR_MISSING_JSON, GLB_HEADER_SIZE);
    }
    write_u32_le(g_writer.out_buf + 8u, g_writer.pos);
    uint32_t final_len = g_writer.pos;
    g_writer.active = 0u;
    return (int32_t)final_len;
}

WASM_EXPORT int32_t glb_build(const BYTE *json_data, uint32_t json_len,
                              const BYTE *bin_data, uint32_t bin_len,
                              BYTE *out, uint32_t out_cap) {
    int32_t rc;
    if (json_data == NULL || out == NULL) {
        return set_err(GLB_ERR_NULL, 0u);
    }
    if (bin_len > 0u && bin_data == NULL) {
        return set_err(GLB_ERR_NULL, 0u);
    }
    rc = glb_writer_begin(out, out_cap);
    if (rc != GLB_OK) {
        return rc;
    }
    rc = glb_writer_add_chunk(GLB_CHUNK_JSON, json_data, json_len);
    if (rc < 0) {
        g_writer.active = 0u;
        return rc;
    }
    if (bin_len > 0u) {
        rc = glb_writer_add_chunk(GLB_CHUNK_BIN, bin_data, bin_len);
        if (rc < 0) {
            g_writer.active = 0u;
            return rc;
        }
    }
    return glb_writer_finish();
}

WASM_EXPORT int32_t glb_build_to_out_buf(const BYTE *json_data, uint32_t json_len,
                                         const BYTE *bin_data, uint32_t bin_len) {
    return glb_build(json_data, json_len, bin_data, bin_len,
                     g_out_buf, GLB_OUT_BUF_SIZE);
}
