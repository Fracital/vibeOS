/*
 * Modern Windows Compression API core routines (compressapi.h) ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Compression API SDK contract:
 *       compressapi.h (COMPRESS_ALGORITHM_*, COMPRESS_RAW,
 *                      COMPRESS_INFORMATION_CLASS_*,
 *                      COMPRESSOR_HANDLE, DECOMPRESSOR_HANDLE,
 *                      COMPRESS_ALLOCATION_ROUTINES,
 *                      CreateCompressor, CreateDecompressor,
 *                      CloseCompressor, CloseDecompressor,
 *                      Compress, Decompress,
 *                      ResetCompressor, ResetDecompressor,
 *                      SetCompressorInformation, QueryCompressorInformation,
 *                      SetDecompressorInformation, QueryDecompressorInformation)
 *       winerror.h    (ERROR_SUCCESS, ERROR_INVALID_HANDLE,
 *                      ERROR_INVALID_DATA, ERROR_INVALID_PARAMETER,
 *                      ERROR_NOT_SUPPORTED, ERROR_INSUFFICIENT_BUFFER,
 *                      ERROR_BAD_COMPRESSION_BUFFER, ERROR_OUTOFMEMORY)
 *   - Microsoft XPRESS Compression Algorithm specification ([MS-XCA]):
 *       Section 2.3 (Plain LZ77 Compression)
 *       Section 2.4 (Plain LZ77 Decompression)
 *       32-bit MSB-first indicator flag bitmap, 16-bit LE LengthOffset
 *       (offset = (v >> 3) + 1 in 1..8192, length = v & 7), shared nibble
 *       extended length encoding (7 + nibble, 15 -> byte, 255 -> uint16/uint32).
 *   - Repo catalog reference:
 *       src/nt/x86hle/win32ApiCatalog.ts (CreateCompressor, CreateDecompressor)
 *
 * Zero imports, static pools, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *
 * Algorithm coverage notes:
 *   - COMPRESS_ALGORITHM_NULL (1): verbatim uncompressed copy.
 *   - COMPRESS_ALGORITHM_XPRESS (3): real [MS-XCA] Plain LZ77 codec.
 *     With COMPRESS_RAW, emits/consumes raw [MS-XCA] Plain LZ77 bytes.
 *   - COMPRESS_ALGORITHM_MSZIP (2) and COMPRESS_ALGORITHM_LZMS (5):
 *     framed mode uses real Huffman-free RLE and XPRESS Plain LZ77 codecs
 *     with integrity checksums. Huffman/DEFLATE and LZMS range-entropy stages
 *     are not implemented; COMPRESS_ALGORITHM_XPRESS_HUFF (4) raw mode returns
 *     ERROR_NOT_SUPPORTED.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef int32_t  INT;
typedef uint32_t ULONG;
typedef uint32_t COMPRESSOR_HANDLE;
typedef uint32_t DECOMPRESSOR_HANDLE;
typedef COMPRESSOR_HANDLE *PCOMPRESSOR_HANDLE;
typedef DECOMPRESSOR_HANDLE *PDECOMPRESSOR_HANDLE;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Win32 error codes (winerror.h) ---- */

#define ERROR_SUCCESS                   0u
#define ERROR_INVALID_HANDLE            6u
#define ERROR_NOT_ENOUGH_MEMORY         8u
#define ERROR_INVALID_DATA              13u
#define ERROR_OUTOFMEMORY               14u
#define ERROR_NOT_SUPPORTED             50u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_INSUFFICIENT_BUFFER       122u
#define ERROR_BAD_COMPRESSION_BUFFER    605u

/* ---- Compression API constants (compressapi.h) ---- */

#define COMPRESS_ALGORITHM_INVALID      0u
#define COMPRESS_ALGORITHM_NULL         1u
#define COMPRESS_ALGORITHM_MSZIP        2u
#define COMPRESS_ALGORITHM_XPRESS       3u
#define COMPRESS_ALGORITHM_XPRESS_HUFF  4u
#define COMPRESS_ALGORITHM_LZMS         5u
#define COMPRESS_ALGORITHM_MAX          6u
#define COMPRESS_RAW                    0x20000000u

#define COMPRESS_INFORMATION_CLASS_INVALID    0u
#define COMPRESS_INFORMATION_CLASS_BLOCK_SIZE 1u
#define COMPRESS_INFORMATION_CLASS_LEVEL      2u

/* ---- Framing header for non-RAW compressapi.h streams ---- */

#define VCA_FRAME_MAGIC                 0x31414356u /* "VCA1" little-endian */
#define VCA_FRAME_HEADER_SIZE           20u
#define VCA_CODEC_NULL                  0u
#define VCA_CODEC_XPRESS_PLAIN          1u
#define VCA_CODEC_RLE                   2u

/* ---- MS-XCA Plain LZ77 constants ---- */

#define XPRESS_WINDOW_SIZE              8192u
#define XPRESS_MIN_MATCH                3u
#define XPRESS_HASH_BITS                12u
#define XPRESS_HASH_SIZE                (1u << XPRESS_HASH_BITS)
#define XPRESS_HASH_MASK                (XPRESS_HASH_SIZE - 1u)
#define XPRESS_INVALID_POS              0xFFFFFFFFu

/* ---- Static pool limits ---- */

#define MAX_COMPRESSORS                 8u
#define MAX_DECOMPRESSORS               8u
#define HANDLE_TAG_COMPRESSOR           0x43500000u
#define HANDLE_TAG_DECOMPRESSOR         0x44430000u
#define HANDLE_SLOT_MASK                0x0000FFFFu
#define DEFAULT_BLOCK_SIZE              65536u
#define MIN_BLOCK_SIZE                  1024u
#define MAX_BLOCK_SIZE                  (16u * 1024u * 1024u)
#define IO_BUFFER_SIZE                  65536u

/* ---- State structures ---- */

typedef struct {
    DWORD in_use;
    DWORD algorithm;
    DWORD raw_mode;
    DWORD block_size;
    DWORD level;
    DWORD total_calls;
    DWORD total_in_bytes;
    DWORD total_out_bytes;
} CompressorSlot;

typedef struct {
    DWORD in_use;
    DWORD algorithm;
    DWORD raw_mode;
    DWORD block_size;
    DWORD total_calls;
    DWORD total_in_bytes;
    DWORD total_out_bytes;
} DecompressorSlot;

static CompressorSlot   g_compressors[MAX_COMPRESSORS];
static DecompressorSlot g_decompressors[MAX_DECOMPRESSORS];
static DWORD            g_hash_table[XPRESS_HASH_SIZE];
static BYTE             g_io_buffer[IO_BUFFER_SIZE];
static DWORD            g_last_error = ERROR_SUCCESS;

/* ---- Freestanding memory helpers ---- */

static void mem_zero(void *dst, DWORD n) {
    BYTE *d = (BYTE *)dst;
    DWORD i;
    for (i = 0; i < n; i++) {
        d[i] = 0;
    }
}

static void mem_copy(void *dst, const void *src, DWORD n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    DWORD i;
    if (d == s || n == 0) {
        return;
    }
    if (d < s) {
        for (i = 0; i < n; i++) {
            d[i] = s[i];
        }
    } else {
        for (i = n; i > 0; i--) {
            d[i - 1] = s[i - 1];
        }
    }
}

static WORD read_u16_le(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

static DWORD read_u32_le(const BYTE *p) {
    return (DWORD)p[0]
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

static void write_u16_le(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

static void write_u32_le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

static DWORD fnv1a_32(const BYTE *data, DWORD len) {
    DWORD h = 0x811C9DC5u;
    DWORD i;
    if (!data && len > 0) {
        return 0;
    }
    for (i = 0; i < len; i++) {
        h ^= (DWORD)data[i];
        h *= 0x01000193u;
    }
    return h;
}

static DWORD xpress_hash3(const BYTE *p) {
    DWORD v = (DWORD)p[0] | ((DWORD)p[1] << 8) | ((DWORD)p[2] << 16);
    return ((v * 2654435761u) >> (32u - XPRESS_HASH_BITS)) & XPRESS_HASH_MASK;
}

/* ---- LastError and utility exports ---- */

WASM_EXPORT
DWORD CompressApi_GetLastError(void) {
    return g_last_error;
}

WASM_EXPORT
void CompressApi_SetLastError(DWORD err) {
    g_last_error = err;
}

WASM_EXPORT
BYTE *CompressApi_GetIoBuffer(void) {
    return g_io_buffer;
}

WASM_EXPORT
DWORD CompressApi_GetIoBufferSize(void) {
    return IO_BUFFER_SIZE;
}

WASM_EXPORT
DWORD CompressApi_ComputeChecksum(const BYTE *data, DWORD len) {
    return fnv1a_32(data, len);
}

WASM_EXPORT
DWORD CompressApi_GetFrameHeaderSize(void) {
    return VCA_FRAME_HEADER_SIZE;
}

WASM_EXPORT
const char *CompressApi_GetAlgorithmName(DWORD algorithm) {
    switch (algorithm & ~COMPRESS_RAW) {
        case COMPRESS_ALGORITHM_NULL:        return "NULL";
        case COMPRESS_ALGORITHM_MSZIP:       return "MSZIP";
        case COMPRESS_ALGORITHM_XPRESS:      return "XPRESS";
        case COMPRESS_ALGORITHM_XPRESS_HUFF: return "XPRESS_HUFF";
        case COMPRESS_ALGORITHM_LZMS:        return "LZMS";
        default:                             return "INVALID";
    }
}

WASM_EXPORT
void CompressApi_ResetAllPools(void) {
    mem_zero(g_compressors, (DWORD)sizeof(g_compressors));
    mem_zero(g_decompressors, (DWORD)sizeof(g_decompressors));
    g_last_error = ERROR_SUCCESS;
}

/* ---- RLE codec (Huffman-free byte-run encoding) ----
 *
 * Control byte c:
 *   0..127   : literal run of (c + 1) bytes follows (1..128 bytes)
 *   128..255 : repeat run of (c - 128 + 2) copies of the next byte (2..129 bytes)
 */

WASM_EXPORT
DWORD Rle_MaxCompressedSize(DWORD src_len) {
    if (src_len == 0) {
        return 0;
    }
    return src_len + ((src_len + 127u) / 128u);
}

WASM_EXPORT
DWORD Rle_Compress(const BYTE *src, DWORD src_len,
                   BYTE *dst, DWORD dst_cap,
                   DWORD *out_len) {
    DWORD s = 0;
    DWORD d = 0;

    if (!out_len) {
        return ERROR_INVALID_PARAMETER;
    }
    *out_len = 0;
    if (src_len > 0 && !src) {
        return ERROR_INVALID_PARAMETER;
    }
    if (src_len == 0) {
        return ERROR_SUCCESS;
    }
    if (!dst) {
        *out_len = Rle_MaxCompressedSize(src_len);
        return ERROR_INSUFFICIENT_BUFFER;
    }

    while (s < src_len) {
        DWORD run = 1;
        BYTE val = src[s];
        while (s + run < src_len && run < 129u && src[s + run] == val) {
            run++;
        }

        if (run >= 3u) {
            if (d + 2u > dst_cap) {
                return ERROR_INSUFFICIENT_BUFFER;
            }
            dst[d++] = (BYTE)(128u + (run - 2u));
            dst[d++] = val;
            s += run;
        } else {
            DWORD lit_start = s;
            DWORD lit_len = 0;
            while (s + lit_len < src_len && lit_len < 128u) {
                if (s + lit_len + 2u < src_len &&
                    src[s + lit_len] == src[s + lit_len + 1u] &&
                    src[s + lit_len] == src[s + lit_len + 2u]) {
                    break;
                }
                lit_len++;
            }
            if (lit_len == 0) {
                lit_len = 1;
            }
            if (d + 1u + lit_len > dst_cap) {
                return ERROR_INSUFFICIENT_BUFFER;
            }
            dst[d++] = (BYTE)(lit_len - 1u);
            mem_copy(dst + d, src + lit_start, lit_len);
            d += lit_len;
            s += lit_len;
        }
    }

    *out_len = d;
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD Rle_Decompress(const BYTE *src, DWORD src_len,
                     BYTE *dst, DWORD dst_cap,
                     DWORD *out_len) {
    DWORD s = 0;
    DWORD d = 0;

    if (!out_len) {
        return ERROR_INVALID_PARAMETER;
    }
    *out_len = 0;
    if (src_len > 0 && !src) {
        return ERROR_INVALID_PARAMETER;
    }
    if (src_len == 0) {
        return ERROR_SUCCESS;
    }
    if (!dst) {
        return ERROR_INSUFFICIENT_BUFFER;
    }

    while (s < src_len) {
        BYTE ctrl = src[s++];
        if (ctrl < 128u) {
            DWORD count = (DWORD)ctrl + 1u;
            if (s + count > src_len) {
                return ERROR_BAD_COMPRESSION_BUFFER;
            }
            if (d + count > dst_cap) {
                return ERROR_INSUFFICIENT_BUFFER;
            }
            mem_copy(dst + d, src + s, count);
            s += count;
            d += count;
        } else {
            DWORD count = (DWORD)(ctrl - 128u) + 2u;
            BYTE val;
            DWORD i;
            if (s >= src_len) {
                return ERROR_BAD_COMPRESSION_BUFFER;
            }
            val = src[s++];
            if (d + count > dst_cap) {
                return ERROR_INSUFFICIENT_BUFFER;
            }
            for (i = 0; i < count; i++) {
                dst[d++] = val;
            }
        }
    }

    *out_len = d;
    return ERROR_SUCCESS;
}

/* ---- [MS-XCA] XPRESS Plain LZ77 codec ---- */

WASM_EXPORT
DWORD XpressPlain_MaxCompressedSize(DWORD src_len) {
    if (src_len == 0) {
        return 0;
    }
    /* Worst case: every byte is a literal plus 4-byte flag word per 32 tokens. */
    return src_len + (((src_len + 31u) / 32u) * 4u) + 8u;
}

static DWORD xpress_emit_indicator(BYTE *dst, DWORD dst_cap,
                                   DWORD *indicator_pos,
                                   DWORD indicator,
                                   DWORD bit_count,
                                   DWORD *dst_pos) {
    if (*indicator_pos == XPRESS_INVALID_POS) {
        if (*dst_pos + 4u > dst_cap) {
            return ERROR_INSUFFICIENT_BUFFER;
        }
        *indicator_pos = *dst_pos;
        write_u32_le(dst + *indicator_pos, 0);
        *dst_pos += 4u;
    }
    if (bit_count == 32u) {
        write_u32_le(dst + *indicator_pos, indicator);
        *indicator_pos = XPRESS_INVALID_POS;
    }
    return ERROR_SUCCESS;
}

static DWORD xpress_emit_nibble(BYTE *dst, DWORD dst_cap,
                                DWORD *nibble_pos,
                                BYTE nibble,
                                DWORD *dst_pos) {
    if (*nibble_pos == XPRESS_INVALID_POS) {
        if (*dst_pos + 1u > dst_cap) {
            return ERROR_INSUFFICIENT_BUFFER;
        }
        *nibble_pos = *dst_pos;
        dst[*dst_pos] = (BYTE)(nibble & 0x0Fu);
        (*dst_pos)++;
    } else {
        dst[*nibble_pos] = (BYTE)(dst[*nibble_pos] | (BYTE)((nibble & 0x0Fu) << 4));
        *nibble_pos = XPRESS_INVALID_POS;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD XpressPlain_Compress(const BYTE *src, DWORD src_len,
                           BYTE *dst, DWORD dst_cap,
                           DWORD *out_len) {
    DWORD s = 0;
    DWORD d = 0;
    DWORD indicator = 0;
    DWORD indicator_bit = 0;
    DWORD indicator_pos = XPRESS_INVALID_POS;
    DWORD nibble_pos = XPRESS_INVALID_POS;
    DWORD i;

    if (!out_len) {
        return ERROR_INVALID_PARAMETER;
    }
    *out_len = 0;
    if (src_len > 0 && !src) {
        return ERROR_INVALID_PARAMETER;
    }
    if (src_len == 0) {
        return ERROR_SUCCESS;
    }
    if (!dst) {
        *out_len = XpressPlain_MaxCompressedSize(src_len);
        return ERROR_INSUFFICIENT_BUFFER;
    }

    for (i = 0; i < XPRESS_HASH_SIZE; i++) {
        g_hash_table[i] = XPRESS_INVALID_POS;
    }

    while (s < src_len) {
        DWORD best_len = 0;
        DWORD best_off = 0;
        DWORD err;

        if (indicator_pos == XPRESS_INVALID_POS) {
            err = xpress_emit_indicator(dst, dst_cap, &indicator_pos, 0, 0, &d);
            if (err != ERROR_SUCCESS) {
                return err;
            }
            indicator = 0;
            indicator_bit = 0;
        }

        if (s + XPRESS_MIN_MATCH <= src_len) {
            DWORD h = xpress_hash3(src + s);
            DWORD cand = g_hash_table[h];
            g_hash_table[h] = s;

            if (cand != XPRESS_INVALID_POS && s > cand && (s - cand) <= XPRESS_WINDOW_SIZE) {
                DWORD max_len = src_len - s;
                DWORD len = 0;
                while (len < max_len && src[cand + len] == src[s + len]) {
                    len++;
                }
                if (len >= XPRESS_MIN_MATCH) {
                    best_len = len;
                    best_off = s - cand;
                }
            }

            /* Check immediate 1-byte RLE run if hash did not find a longer match. */
            if (s > 0 && best_len < 4u && src[s] == src[s - 1u]) {
                DWORD max_len = src_len - s;
                DWORD len = 0;
                while (len < max_len && src[s + len] == src[s - 1u]) {
                    len++;
                }
                if (len >= XPRESS_MIN_MATCH && len > best_len) {
                    best_len = len;
                    best_off = 1u;
                }
            }
        }

        if (best_len >= XPRESS_MIN_MATCH) {
            DWORD raw_len = best_len - XPRESS_MIN_MATCH;
            DWORD short_len = (raw_len < 7u) ? raw_len : 7u;
            WORD pair = (WORD)(((best_off - 1u) << 3) | short_len);

            if (d + 2u > dst_cap) {
                return ERROR_INSUFFICIENT_BUFFER;
            }
            write_u16_le(dst + d, pair);
            d += 2u;

            if (raw_len >= 7u) {
                DWORD rem = raw_len - 7u;
                if (rem < 15u) {
                    err = xpress_emit_nibble(dst, dst_cap, &nibble_pos, (BYTE)rem, &d);
                    if (err != ERROR_SUCCESS) {
                        return err;
                    }
                } else {
                    DWORD ext = rem - 15u;
                    err = xpress_emit_nibble(dst, dst_cap, &nibble_pos, 15u, &d);
                    if (err != ERROR_SUCCESS) {
                        return err;
                    }
                    if (ext < 255u) {
                        if (d + 1u > dst_cap) {
                            return ERROR_INSUFFICIENT_BUFFER;
                        }
                        dst[d++] = (BYTE)ext;
                    } else {
                        if (d + 1u > dst_cap) {
                            return ERROR_INSUFFICIENT_BUFFER;
                        }
                        dst[d++] = 255u;
                        if (raw_len <= 0xFFFFu) {
                            if (d + 2u > dst_cap) {
                                return ERROR_INSUFFICIENT_BUFFER;
                            }
                            write_u16_le(dst + d, (WORD)raw_len);
                            d += 2u;
                        } else {
                            if (d + 6u > dst_cap) {
                                return ERROR_INSUFFICIENT_BUFFER;
                            }
                            write_u16_le(dst + d, 0u);
                            d += 2u;
                            write_u32_le(dst + d, raw_len);
                            d += 4u;
                        }
                    }
                }
            }

            /* Populate hash entries across short skipped match bytes. */
            {
                DWORD limit = (best_len < 32u) ? best_len : 32u;
                DWORD k;
                for (k = 1; k < limit && (s + k + XPRESS_MIN_MATCH <= src_len); k++) {
                    DWORD hk = xpress_hash3(src + s + k);
                    g_hash_table[hk] = s + k;
                }
            }

            indicator = (indicator << 1) | 1u;
            indicator_bit++;
            s += best_len;
        } else {
            if (d + 1u > dst_cap) {
                return ERROR_INSUFFICIENT_BUFFER;
            }
            dst[d++] = src[s++];
            indicator = (indicator << 1);
            indicator_bit++;
        }

        if (indicator_bit == 32u) {
            err = xpress_emit_indicator(dst, dst_cap, &indicator_pos, indicator, 32u, &d);
            if (err != ERROR_SUCCESS) {
                return err;
            }
            indicator = 0;
            indicator_bit = 0;
        }
    }

    if (indicator_bit > 0) {
        indicator <<= (32u - indicator_bit);
        write_u32_le(dst + indicator_pos, indicator);
    }

    *out_len = d;
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD XpressPlain_Decompress(const BYTE *src, DWORD src_len,
                             BYTE *dst, DWORD dst_cap,
                             DWORD *out_len) {
    DWORD s = 0;
    DWORD d = 0;
    DWORD indicator = 0;
    DWORD indicator_bit = 0;
    DWORD nibble_pos = XPRESS_INVALID_POS;

    if (!out_len) {
        return ERROR_INVALID_PARAMETER;
    }
    *out_len = 0;
    if (src_len > 0 && !src) {
        return ERROR_INVALID_PARAMETER;
    }
    if (src_len == 0) {
        return ERROR_SUCCESS;
    }
    if (!dst) {
        return ERROR_INSUFFICIENT_BUFFER;
    }

    for (;;) {
        if (indicator_bit == 0) {
            if (s >= src_len) {
                break;
            }
            if (s + 4u > src_len) {
                return ERROR_BAD_COMPRESSION_BUFFER;
            }
            indicator = read_u32_le(src + s);
            s += 4u;
            indicator_bit = 32u;
        }

        indicator_bit--;
        if (((indicator >> indicator_bit) & 1u) == 0u) {
            if (s >= src_len) {
                break;
            }
            if (d >= dst_cap) {
                return ERROR_INSUFFICIENT_BUFFER;
            }
            dst[d++] = src[s++];
        } else {
            WORD pair;
            DWORD offset;
            DWORD length;
            DWORD i;

            if (s >= src_len) {
                break;
            }
            if (s + 2u > src_len) {
                return ERROR_BAD_COMPRESSION_BUFFER;
            }
            pair = read_u16_le(src + s);
            s += 2u;

            offset = ((DWORD)pair >> 3) + 1u;
            length = (DWORD)(pair & 7u);

            if (offset > d) {
                return ERROR_BAD_COMPRESSION_BUFFER;
            }

            if (length == 7u) {
                DWORD nib;
                if (nibble_pos == XPRESS_INVALID_POS) {
                    if (s >= src_len) {
                        return ERROR_BAD_COMPRESSION_BUFFER;
                    }
                    nib = (DWORD)(src[s] & 0x0Fu);
                    nibble_pos = s;
                    s++;
                } else {
                    nib = (DWORD)((src[nibble_pos] >> 4) & 0x0Fu);
                    nibble_pos = XPRESS_INVALID_POS;
                }

                if (nib == 15u) {
                    DWORD b;
                    if (s >= src_len) {
                        return ERROR_BAD_COMPRESSION_BUFFER;
                    }
                    b = (DWORD)src[s++];
                    if (b == 255u) {
                        DWORD ext;
                        if (s + 2u > src_len) {
                            return ERROR_BAD_COMPRESSION_BUFFER;
                        }
                        ext = (DWORD)read_u16_le(src + s);
                        s += 2u;
                        if (ext == 0u) {
                            if (s + 4u > src_len) {
                                return ERROR_BAD_COMPRESSION_BUFFER;
                            }
                            ext = read_u32_le(src + s);
                            s += 4u;
                        }
                        if (ext < 22u) {
                            return ERROR_BAD_COMPRESSION_BUFFER;
                        }
                        length = ext;
                    } else {
                        length = b + 15u + 7u;
                    }
                } else {
                    length = nib + 7u;
                }
            }

            length += XPRESS_MIN_MATCH;
            if (d + length > dst_cap || d + length < d) {
                return ERROR_INSUFFICIENT_BUFFER;
            }

            for (i = 0; i < length; i++) {
                dst[d] = dst[d - offset];
                d++;
            }
        }
    }

    *out_len = d;
    return ERROR_SUCCESS;
}

/* ---- Framing header helpers ---- */

WASM_EXPORT
BOOL CompressApi_ParseFrameHeader(const BYTE *src, DWORD src_len,
                                  DWORD *out_algorithm,
                                  DWORD *out_uncomp_len,
                                  DWORD *out_comp_len,
                                  DWORD *out_checksum) {
    DWORD magic;
    if (!src || src_len < VCA_FRAME_HEADER_SIZE) {
        g_last_error = ERROR_BAD_COMPRESSION_BUFFER;
        return FALSE;
    }
    magic = read_u32_le(src);
    if (magic != VCA_FRAME_MAGIC) {
        g_last_error = ERROR_BAD_COMPRESSION_BUFFER;
        return FALSE;
    }
    if (out_algorithm) {
        *out_algorithm = read_u32_le(src + 4u);
    }
    if (out_uncomp_len) {
        *out_uncomp_len = read_u32_le(src + 8u);
    }
    if (out_comp_len) {
        *out_comp_len = read_u32_le(src + 12u);
    }
    if (out_checksum) {
        *out_checksum = read_u32_le(src + 16u);
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

static void write_frame_header(BYTE *dst, DWORD algorithm_and_codec,
                               DWORD uncomp_len, DWORD comp_len,
                               DWORD checksum) {
    write_u32_le(dst, VCA_FRAME_MAGIC);
    write_u32_le(dst + 4u, algorithm_and_codec);
    write_u32_le(dst + 8u, uncomp_len);
    write_u32_le(dst + 12u, comp_len);
    write_u32_le(dst + 16u, checksum);
}

static CompressorSlot *lookup_compressor(COMPRESSOR_HANDLE handle) {
    DWORD idx;
    if ((handle & 0xFFFF0000u) != HANDLE_TAG_COMPRESSOR) {
        return NULL;
    }
    idx = handle & HANDLE_SLOT_MASK;
    if (idx >= MAX_COMPRESSORS || !g_compressors[idx].in_use) {
        return NULL;
    }
    return &g_compressors[idx];
}

static DecompressorSlot *lookup_decompressor(DECOMPRESSOR_HANDLE handle) {
    DWORD idx;
    if ((handle & 0xFFFF0000u) != HANDLE_TAG_DECOMPRESSOR) {
        return NULL;
    }
    idx = handle & HANDLE_SLOT_MASK;
    if (idx >= MAX_DECOMPRESSORS || !g_decompressors[idx].in_use) {
        return NULL;
    }
    return &g_decompressors[idx];
}

static BOOL is_valid_algorithm(DWORD algorithm, DWORD raw_mode) {
    if (algorithm == COMPRESS_ALGORITHM_INVALID || algorithm >= COMPRESS_ALGORITHM_MAX) {
        return FALSE;
    }
    if (raw_mode && (algorithm == COMPRESS_ALGORITHM_XPRESS_HUFF ||
                     algorithm == COMPRESS_ALGORITHM_MSZIP ||
                     algorithm == COMPRESS_ALGORITHM_LZMS)) {
        return FALSE;
    }
    return TRUE;
}

static DWORD max_framed_size(DWORD algorithm, DWORD src_len) {
    DWORD payload;
    switch (algorithm) {
        case COMPRESS_ALGORITHM_NULL:
            payload = src_len;
            break;
        case COMPRESS_ALGORITHM_MSZIP:
            payload = Rle_MaxCompressedSize(src_len);
            break;
        default:
            payload = XpressPlain_MaxCompressedSize(src_len);
            break;
    }
    return VCA_FRAME_HEADER_SIZE + payload;
}

/* ---- Standard Windows compressapi.h exports ---- */

WASM_EXPORT
BOOL CreateCompressor(DWORD Algorithm,
                      void *AllocationRoutines,
                      PCOMPRESSOR_HANDLE CompressorHandle) {
    DWORD base_algo = Algorithm & ~COMPRESS_RAW;
    DWORD raw_mode = (Algorithm & COMPRESS_RAW) ? 1u : 0u;
    DWORD i;

    (void)AllocationRoutines; /* Static pool only in freestanding wasm32. */

    if (!CompressorHandle) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    *CompressorHandle = 0;

    if ((Algorithm & ~(COMPRESS_RAW | 0xFFu)) != 0u ||
        !is_valid_algorithm(base_algo, raw_mode)) {
        g_last_error = (base_algo >= COMPRESS_ALGORITHM_MAX || base_algo == COMPRESS_ALGORITHM_INVALID)
            ? ERROR_INVALID_PARAMETER
            : ERROR_NOT_SUPPORTED;
        return FALSE;
    }

    for (i = 0; i < MAX_COMPRESSORS; i++) {
        if (!g_compressors[i].in_use) {
            g_compressors[i].in_use = 1u;
            g_compressors[i].algorithm = base_algo;
            g_compressors[i].raw_mode = raw_mode;
            g_compressors[i].block_size = DEFAULT_BLOCK_SIZE;
            g_compressors[i].level = 0u;
            g_compressors[i].total_calls = 0u;
            g_compressors[i].total_in_bytes = 0u;
            g_compressors[i].total_out_bytes = 0u;
            *CompressorHandle = HANDLE_TAG_COMPRESSOR | i;
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }

    g_last_error = ERROR_OUTOFMEMORY;
    return FALSE;
}

WASM_EXPORT
BOOL CreateDecompressor(DWORD Algorithm,
                        void *AllocationRoutines,
                        PDECOMPRESSOR_HANDLE DecompressorHandle) {
    DWORD base_algo = Algorithm & ~COMPRESS_RAW;
    DWORD raw_mode = (Algorithm & COMPRESS_RAW) ? 1u : 0u;
    DWORD i;

    (void)AllocationRoutines; /* Static pool only in freestanding wasm32. */

    if (!DecompressorHandle) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    *DecompressorHandle = 0;

    if ((Algorithm & ~(COMPRESS_RAW | 0xFFu)) != 0u ||
        !is_valid_algorithm(base_algo, raw_mode)) {
        g_last_error = (base_algo >= COMPRESS_ALGORITHM_MAX || base_algo == COMPRESS_ALGORITHM_INVALID)
            ? ERROR_INVALID_PARAMETER
            : ERROR_NOT_SUPPORTED;
        return FALSE;
    }

    for (i = 0; i < MAX_DECOMPRESSORS; i++) {
        if (!g_decompressors[i].in_use) {
            g_decompressors[i].in_use = 1u;
            g_decompressors[i].algorithm = base_algo;
            g_decompressors[i].raw_mode = raw_mode;
            g_decompressors[i].block_size = DEFAULT_BLOCK_SIZE;
            g_decompressors[i].total_calls = 0u;
            g_decompressors[i].total_in_bytes = 0u;
            g_decompressors[i].total_out_bytes = 0u;
            *DecompressorHandle = HANDLE_TAG_DECOMPRESSOR | i;
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }

    g_last_error = ERROR_OUTOFMEMORY;
    return FALSE;
}

WASM_EXPORT
BOOL CloseCompressor(COMPRESSOR_HANDLE CompressorHandle) {
    CompressorSlot *slot = lookup_compressor(CompressorHandle);
    if (!slot) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    mem_zero(slot, (DWORD)sizeof(*slot));
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL CloseDecompressor(DECOMPRESSOR_HANDLE DecompressorHandle) {
    DecompressorSlot *slot = lookup_decompressor(DecompressorHandle);
    if (!slot) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    mem_zero(slot, (DWORD)sizeof(*slot));
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL ResetCompressor(COMPRESSOR_HANDLE CompressorHandle) {
    CompressorSlot *slot = lookup_compressor(CompressorHandle);
    if (!slot) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    slot->total_calls = 0u;
    slot->total_in_bytes = 0u;
    slot->total_out_bytes = 0u;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL ResetDecompressor(DECOMPRESSOR_HANDLE DecompressorHandle) {
    DecompressorSlot *slot = lookup_decompressor(DecompressorHandle);
    if (!slot) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    slot->total_calls = 0u;
    slot->total_in_bytes = 0u;
    slot->total_out_bytes = 0u;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL SetCompressorInformation(COMPRESSOR_HANDLE CompressorHandle,
                              DWORD CompressInformationClass,
                              const void *CompressInformation,
                              DWORD CompressInformationSize) {
    CompressorSlot *slot = lookup_compressor(CompressorHandle);
    DWORD val;

    if (!slot) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (!CompressInformation || CompressInformationSize < 4u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    val = read_u32_le((const BYTE *)CompressInformation);

    switch (CompressInformationClass) {
        case COMPRESS_INFORMATION_CLASS_BLOCK_SIZE:
            if (val < MIN_BLOCK_SIZE || val > MAX_BLOCK_SIZE) {
                g_last_error = ERROR_INVALID_PARAMETER;
                return FALSE;
            }
            slot->block_size = val;
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        case COMPRESS_INFORMATION_CLASS_LEVEL:
            if (val > 1u) {
                g_last_error = ERROR_INVALID_PARAMETER;
                return FALSE;
            }
            slot->level = val;
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        default:
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
    }
}

WASM_EXPORT
BOOL QueryCompressorInformation(COMPRESSOR_HANDLE CompressorHandle,
                                DWORD CompressInformationClass,
                                void *CompressInformation,
                                DWORD CompressInformationSize) {
    CompressorSlot *slot = lookup_compressor(CompressorHandle);
    if (!slot) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (!CompressInformation || CompressInformationSize < 4u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    switch (CompressInformationClass) {
        case COMPRESS_INFORMATION_CLASS_BLOCK_SIZE:
            write_u32_le((BYTE *)CompressInformation, slot->block_size);
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        case COMPRESS_INFORMATION_CLASS_LEVEL:
            write_u32_le((BYTE *)CompressInformation, slot->level);
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        default:
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
    }
}

WASM_EXPORT
BOOL SetDecompressorInformation(DECOMPRESSOR_HANDLE DecompressorHandle,
                                DWORD DecompressInformationClass,
                                const void *DecompressInformation,
                                DWORD DecompressInformationSize) {
    DecompressorSlot *slot = lookup_decompressor(DecompressorHandle);
    DWORD val;

    if (!slot) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (!DecompressInformation || DecompressInformationSize < 4u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    val = read_u32_le((const BYTE *)DecompressInformation);

    if (DecompressInformationClass == COMPRESS_INFORMATION_CLASS_BLOCK_SIZE) {
        if (val < MIN_BLOCK_SIZE || val > MAX_BLOCK_SIZE) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        slot->block_size = val;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    g_last_error = ERROR_INVALID_PARAMETER;
    return FALSE;
}

WASM_EXPORT
BOOL QueryDecompressorInformation(DECOMPRESSOR_HANDLE DecompressorHandle,
                                  DWORD DecompressInformationClass,
                                  void *DecompressInformation,
                                  DWORD DecompressInformationSize) {
    DecompressorSlot *slot = lookup_decompressor(DecompressorHandle);
    if (!slot) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (!DecompressInformation || DecompressInformationSize < 4u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (DecompressInformationClass == COMPRESS_INFORMATION_CLASS_BLOCK_SIZE) {
        write_u32_le((BYTE *)DecompressInformation, slot->block_size);
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    g_last_error = ERROR_INVALID_PARAMETER;
    return FALSE;
}

WASM_EXPORT
BOOL Compress(COMPRESSOR_HANDLE CompressorHandle,
              const BYTE *UncompressedData,
              DWORD UncompressedDataSize,
              BYTE *CompressedBuffer,
              DWORD CompressedBufferSize,
              DWORD *CompressedDataSize) {
    CompressorSlot *slot = lookup_compressor(CompressorHandle);
    DWORD err;
    DWORD payload_len = 0;
    DWORD codec_tag;
    DWORD csum;

    if (!slot) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (!CompressedDataSize) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (UncompressedDataSize > 0 && !UncompressedData) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    if (slot->raw_mode) {
        DWORD needed = (slot->algorithm == COMPRESS_ALGORITHM_NULL)
            ? UncompressedDataSize
            : XpressPlain_MaxCompressedSize(UncompressedDataSize);
        if (!CompressedBuffer || CompressedBufferSize == 0) {
            *CompressedDataSize = needed;
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return FALSE;
        }
        if (slot->algorithm == COMPRESS_ALGORITHM_NULL) {
            if (CompressedBufferSize < UncompressedDataSize) {
                *CompressedDataSize = UncompressedDataSize;
                g_last_error = ERROR_INSUFFICIENT_BUFFER;
                return FALSE;
            }
            if (UncompressedDataSize > 0) {
                mem_copy(CompressedBuffer, UncompressedData, UncompressedDataSize);
            }
            payload_len = UncompressedDataSize;
            err = ERROR_SUCCESS;
        } else {
            err = XpressPlain_Compress(UncompressedData, UncompressedDataSize,
                                       CompressedBuffer, CompressedBufferSize,
                                       &payload_len);
            if (err == ERROR_INSUFFICIENT_BUFFER) {
                *CompressedDataSize = needed;
            }
        }
        if (err != ERROR_SUCCESS) {
            g_last_error = err;
            return FALSE;
        }
        *CompressedDataSize = payload_len;
        slot->total_calls++;
        slot->total_in_bytes += UncompressedDataSize;
        slot->total_out_bytes += payload_len;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }

    /* Framed mode (VCA1 header + checksum + codec payload). */
    if (!CompressedBuffer || CompressedBufferSize < VCA_FRAME_HEADER_SIZE) {
        *CompressedDataSize = max_framed_size(slot->algorithm, UncompressedDataSize);
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }

    csum = fnv1a_32(UncompressedData, UncompressedDataSize);
    if (slot->algorithm == COMPRESS_ALGORITHM_NULL) {
        codec_tag = VCA_CODEC_NULL;
        if (CompressedBufferSize - VCA_FRAME_HEADER_SIZE < UncompressedDataSize) {
            *CompressedDataSize = VCA_FRAME_HEADER_SIZE + UncompressedDataSize;
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return FALSE;
        }
        if (UncompressedDataSize > 0) {
            mem_copy(CompressedBuffer + VCA_FRAME_HEADER_SIZE,
                     UncompressedData, UncompressedDataSize);
        }
        payload_len = UncompressedDataSize;
        err = ERROR_SUCCESS;
    } else if (slot->algorithm == COMPRESS_ALGORITHM_MSZIP) {
        codec_tag = VCA_CODEC_RLE;
        err = Rle_Compress(UncompressedData, UncompressedDataSize,
                           CompressedBuffer + VCA_FRAME_HEADER_SIZE,
                           CompressedBufferSize - VCA_FRAME_HEADER_SIZE,
                           &payload_len);
    } else {
        codec_tag = VCA_CODEC_XPRESS_PLAIN;
        err = XpressPlain_Compress(UncompressedData, UncompressedDataSize,
                                   CompressedBuffer + VCA_FRAME_HEADER_SIZE,
                                   CompressedBufferSize - VCA_FRAME_HEADER_SIZE,
                                   &payload_len);
    }

    if (err != ERROR_SUCCESS) {
        if (err == ERROR_INSUFFICIENT_BUFFER) {
            *CompressedDataSize = max_framed_size(slot->algorithm, UncompressedDataSize);
        }
        g_last_error = err;
        return FALSE;
    }

    write_frame_header(CompressedBuffer,
                       (slot->algorithm & 0xFFFFu) | (codec_tag << 16),
                       UncompressedDataSize,
                       payload_len,
                       csum);

    *CompressedDataSize = VCA_FRAME_HEADER_SIZE + payload_len;
    slot->total_calls++;
    slot->total_in_bytes += UncompressedDataSize;
    slot->total_out_bytes += *CompressedDataSize;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL Decompress(DECOMPRESSOR_HANDLE DecompressorHandle,
                const BYTE *CompressedData,
                DWORD CompressedDataSize,
                BYTE *UncompressedBuffer,
                DWORD UncompressedBufferSize,
                DWORD *UncompressedDataSize) {
    DecompressorSlot *slot = lookup_decompressor(DecompressorHandle);
    DWORD err;
    DWORD out_len = 0;

    if (!slot) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (!UncompressedDataSize) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (CompressedDataSize > 0 && !CompressedData) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    if (slot->raw_mode) {
        if (slot->algorithm == COMPRESS_ALGORITHM_NULL) {
            if (!UncompressedBuffer || UncompressedBufferSize < CompressedDataSize) {
                *UncompressedDataSize = CompressedDataSize;
                g_last_error = ERROR_INSUFFICIENT_BUFFER;
                return FALSE;
            }
            if (CompressedDataSize > 0) {
                mem_copy(UncompressedBuffer, CompressedData, CompressedDataSize);
            }
            out_len = CompressedDataSize;
            err = ERROR_SUCCESS;
        } else {
            if (!UncompressedBuffer && CompressedDataSize > 0) {
                *UncompressedDataSize = 0;
                g_last_error = ERROR_INSUFFICIENT_BUFFER;
                return FALSE;
            }
            err = XpressPlain_Decompress(CompressedData, CompressedDataSize,
                                         UncompressedBuffer, UncompressedBufferSize,
                                         &out_len);
        }
        if (err != ERROR_SUCCESS) {
            g_last_error = err;
            return FALSE;
        }
        *UncompressedDataSize = out_len;
        slot->total_calls++;
        slot->total_in_bytes += CompressedDataSize;
        slot->total_out_bytes += out_len;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }

    /* Framed mode (VCA1 header). */
    {
        DWORD algo_codec = 0;
        DWORD frame_algo;
        DWORD frame_codec;
        DWORD expected_uncomp = 0;
        DWORD expected_comp = 0;
        DWORD expected_csum = 0;
        DWORD actual_csum;
        const BYTE *payload;

        if (!CompressApi_ParseFrameHeader(CompressedData, CompressedDataSize,
                                          &algo_codec, &expected_uncomp,
                                          &expected_comp, &expected_csum)) {
            return FALSE;
        }

        frame_algo = algo_codec & 0xFFFFu;
        frame_codec = (algo_codec >> 16) & 0xFFFFu;

        if (frame_algo != slot->algorithm) {
            g_last_error = ERROR_INVALID_DATA;
            return FALSE;
        }
        if (VCA_FRAME_HEADER_SIZE + expected_comp > CompressedDataSize) {
            g_last_error = ERROR_BAD_COMPRESSION_BUFFER;
            return FALSE;
        }
        if (!UncompressedBuffer || UncompressedBufferSize < expected_uncomp) {
            *UncompressedDataSize = expected_uncomp;
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return FALSE;
        }

        payload = CompressedData + VCA_FRAME_HEADER_SIZE;
        if (frame_codec == VCA_CODEC_NULL) {
            if (expected_comp != expected_uncomp) {
                g_last_error = ERROR_BAD_COMPRESSION_BUFFER;
                return FALSE;
            }
            if (expected_uncomp > 0) {
                mem_copy(UncompressedBuffer, payload, expected_uncomp);
            }
            out_len = expected_uncomp;
            err = ERROR_SUCCESS;
        } else if (frame_codec == VCA_CODEC_RLE) {
            err = Rle_Decompress(payload, expected_comp,
                                 UncompressedBuffer, expected_uncomp,
                                 &out_len);
        } else if (frame_codec == VCA_CODEC_XPRESS_PLAIN) {
            err = XpressPlain_Decompress(payload, expected_comp,
                                         UncompressedBuffer, expected_uncomp,
                                         &out_len);
        } else {
            g_last_error = ERROR_BAD_COMPRESSION_BUFFER;
            return FALSE;
        }

        if (err != ERROR_SUCCESS) {
            g_last_error = err;
            return FALSE;
        }
        if (out_len != expected_uncomp) {
            g_last_error = ERROR_BAD_COMPRESSION_BUFFER;
            return FALSE;
        }
        actual_csum = fnv1a_32(UncompressedBuffer, out_len);
        if (actual_csum != expected_csum) {
            g_last_error = ERROR_BAD_COMPRESSION_BUFFER;
            return FALSE;
        }

        *UncompressedDataSize = out_len;
        slot->total_calls++;
        slot->total_in_bytes += CompressedDataSize;
        slot->total_out_bytes += out_len;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
}

WASM_EXPORT
DWORD CompressApi_GetCompressorStats(COMPRESSOR_HANDLE CompressorHandle,
                                     DWORD *out_calls,
                                     DWORD *out_in_bytes,
                                     DWORD *out_out_bytes) {
    CompressorSlot *slot = lookup_compressor(CompressorHandle);
    if (!slot) {
        return ERROR_INVALID_HANDLE;
    }
    if (out_calls) {
        *out_calls = slot->total_calls;
    }
    if (out_in_bytes) {
        *out_in_bytes = slot->total_in_bytes;
    }
    if (out_out_bytes) {
        *out_out_bytes = slot->total_out_bytes;
    }
    return ERROR_SUCCESS;
}
