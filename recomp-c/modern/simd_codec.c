/*
 * Standalone freestanding wasm32 columnar integer/byte compression codec suite.
 *
 * Codecs:
 *   - Delta + ZigZag int32 and int64 array encode/decode, plus combined
 *     Delta + ZigZag + LEB128 varint stream encode/decode.
 *   - Unsigned LEB128 varint uint32/uint64 scalar and array encode/decode,
 *     plus signed ZigZag LEB128 varint array encode/decode.
 *   - Arbitrary bit-width (0..32) tight BitPack/BitUnpack array encode/decode,
 *     max_bitwidth helper, random-access get, Frame-of-Reference (FOR)
 *     encode/decode, and 32-element BP32 block encode/decode.
 *   - Byte-Stream-Split (Parquet-style lane transpose/untranspose) for
 *     generic widths (1..16) and specialized 4-byte / 8-byte lanes.
 *   - Apple/TIFF PackBits RLE byte encode/decode/decoded_size with strict
 *     bounds checking on both input and output buffers.
 *
 * Origins / standards:
 *   - ZigZag / LEB128 varint: Protocol Buffers & DWARF LEB128 encodings.
 *   - Delta + BitPack + FOR + Byte-Stream-Split: Apache Parquet Encodings
 *     specification (DELTA_BINARY_PACKED, BYTE_STREAM_SPLIT, RLE_DICTIONARY).
 *   - PackBits RLE: Apple Macintosh Technical Note TN1023 & TIFF 6.0 Spec.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Large scratch buffers are static (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/libm imports emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  LONG;
typedef int64_t  LONGLONG;

/* ---- Constants & status codes ---- */

#define SC_VERSION          0x00010000u
#define SC_SCRATCH_CAP      65536u
#define SC_BSS_MAX_WIDTH    16u
#define SC_BP32_LANES       32u
#define SC_PACKBITS_MAX_RUN 128u
#define SC_PACKBITS_NOP     0x80u

#define SC_OK               0
#define SC_ERR_NULL         (-1)
#define SC_ERR_OVERFLOW     (-2)
#define SC_ERR_TRUNCATED    (-3)
#define SC_ERR_INVALID_ARG  (-4)
#define SC_ERR_BAD_VARINT   (-5)

/* ---- Static state ---- */

static BYTE  g_scratch[SC_SCRATCH_CAP];
static LONG  g_last_error = SC_OK;
static DWORD g_stats_ops  = 0u;

/* ---- Internal freestanding memory helpers ---- */

INTERNAL void sc_memset_zero(void *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void sc_memcpy_bytes(BYTE *dst, const BYTE *src, DWORD len) {
    volatile BYTE *d = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; i++) {
        d[i] = src[i];
    }
}

INTERNAL LONG sc_fail(LONG err) {
    g_last_error = err;
    return err;
}

INTERNAL DWORD sc_bitmask32(DWORD bit_width) {
    if (bit_width == 0u) {
        return 0u;
    }
    if (bit_width >= 32u) {
        return 0xFFFFFFFFu;
    }
    return (1u << bit_width) - 1u;
}

/* ---- Module metadata & scratch exports ---- */

WASM_EXPORT DWORD sc_version(void) {
    return SC_VERSION;
}

WASM_EXPORT BYTE *sc_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD sc_get_scratch_cap(void) {
    return SC_SCRATCH_CAP;
}

WASM_EXPORT void sc_reset_scratch(void) {
    sc_memset_zero(g_scratch, SC_SCRATCH_CAP);
}

WASM_EXPORT LONG sc_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT DWORD sc_get_stats_ops(void) {
    return g_stats_ops;
}

WASM_EXPORT void sc_reset_stats(void) {
    g_stats_ops = 0u;
    g_last_error = SC_OK;
}

WASM_EXPORT DWORD sc_compression_ratio_x1000(DWORD orig_bytes, DWORD comp_bytes) {
    if (orig_bytes == 0u) {
        return 0u;
    }
    return (DWORD)(((QWORD)comp_bytes * 1000ULL) / (QWORD)orig_bytes);
}

/* ============================================================================
 * 1. ZigZag & Delta encoding / decoding (int32 & int64)
 * ============================================================================ */

WASM_EXPORT DWORD sc_zigzag_encode32(LONG v) {
    DWORD u = (DWORD)v;
    return (u << 1) ^ (0u - (u >> 31));
}

WASM_EXPORT LONG sc_zigzag_decode32(DWORD z) {
    return (LONG)((z >> 1) ^ (0u - (z & 1u)));
}

WASM_EXPORT QWORD sc_zigzag_encode64(LONGLONG v) {
    QWORD u = (QWORD)v;
    return (u << 1) ^ (0ULL - (u >> 63));
}

WASM_EXPORT LONGLONG sc_zigzag_decode64(QWORD z) {
    return (LONGLONG)((z >> 1) ^ (0ULL - (z & 1ULL)));
}

WASM_EXPORT LONG sc_zigzag_encode_array32(const LONG *in, DWORD count, DWORD *out) {
    DWORD i;
    if (count == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    for (i = 0u; i < count; i++) {
        out[i] = sc_zigzag_encode32(in[i]);
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)count;
}

WASM_EXPORT LONG sc_zigzag_decode_array32(const DWORD *in, DWORD count, LONG *out) {
    DWORD i;
    if (count == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    for (i = 0u; i < count; i++) {
        out[i] = sc_zigzag_decode32(in[i]);
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)count;
}

WASM_EXPORT LONG sc_delta_encode_i32(const LONG *in, DWORD count, LONG *out, LONG initial) {
    DWORD i;
    DWORD prev = (DWORD)initial;
    if (count == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    for (i = 0u; i < count; i++) {
        DWORD cur = (DWORD)in[i];
        out[i] = (LONG)(cur - prev);
        prev = cur;
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)count;
}

WASM_EXPORT LONG sc_delta_decode_i32(const LONG *in, DWORD count, LONG *out, LONG initial) {
    DWORD i;
    DWORD prev = (DWORD)initial;
    if (count == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    for (i = 0u; i < count; i++) {
        prev += (DWORD)in[i];
        out[i] = (LONG)prev;
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)count;
}

WASM_EXPORT LONG sc_delta_zigzag_encode_i32(const LONG *in, DWORD count, DWORD *out, LONG initial) {
    DWORD i;
    DWORD prev = (DWORD)initial;
    if (count == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    for (i = 0u; i < count; i++) {
        DWORD cur = (DWORD)in[i];
        LONG delta = (LONG)(cur - prev);
        out[i] = sc_zigzag_encode32(delta);
        prev = cur;
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)count;
}

WASM_EXPORT LONG sc_delta_zigzag_decode_i32(const DWORD *in, DWORD count, LONG *out, LONG initial) {
    DWORD i;
    DWORD prev = (DWORD)initial;
    if (count == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    for (i = 0u; i < count; i++) {
        LONG delta = sc_zigzag_decode32(in[i]);
        prev += (DWORD)delta;
        out[i] = (LONG)prev;
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)count;
}

WASM_EXPORT LONG sc_delta_zigzag_encode_i64(const LONGLONG *in, DWORD count, QWORD *out, LONGLONG initial) {
    DWORD i;
    QWORD prev = (QWORD)initial;
    if (count == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    for (i = 0u; i < count; i++) {
        QWORD cur = (QWORD)in[i];
        LONGLONG delta = (LONGLONG)(cur - prev);
        out[i] = sc_zigzag_encode64(delta);
        prev = cur;
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)count;
}

WASM_EXPORT LONG sc_delta_zigzag_decode_i64(const QWORD *in, DWORD count, LONGLONG *out, LONGLONG initial) {
    DWORD i;
    QWORD prev = (QWORD)initial;
    if (count == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    for (i = 0u; i < count; i++) {
        LONGLONG delta = sc_zigzag_decode64(in[i]);
        prev += (QWORD)delta;
        out[i] = (LONGLONG)prev;
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)count;
}

/* ============================================================================
 * 2. Unsigned LEB128 varint (uint32 & uint64) + ZigZag & Delta+ZigZag streams
 * ============================================================================ */

WASM_EXPORT DWORD sc_varint_size_u32(DWORD v) {
    if (v < (1u << 7))  return 1u;
    if (v < (1u << 14)) return 2u;
    if (v < (1u << 21)) return 3u;
    if (v < (1u << 28)) return 4u;
    return 5u;
}

WASM_EXPORT DWORD sc_varint_size_u64(QWORD v) {
    DWORD n = 1u;
    while (v >= 0x80ULL) {
        v >>= 7;
        n++;
    }
    return n;
}

WASM_EXPORT LONG sc_varint_encode_u32(DWORD v, BYTE *out, DWORD out_cap) {
    DWORD pos = 0u;
    if (!out) {
        return sc_fail(SC_ERR_NULL);
    }
    do {
        BYTE b = (BYTE)(v & 0x7Fu);
        v >>= 7;
        if (v != 0u) {
            b |= 0x80u;
        }
        if (pos >= out_cap) {
            return sc_fail(SC_ERR_OVERFLOW);
        }
        out[pos++] = b;
    } while (v != 0u);
    g_last_error = SC_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG sc_varint_decode_u32(const BYTE *in, DWORD in_len, DWORD *out_val) {
    DWORD result = 0u;
    DWORD shift = 0u;
    DWORD pos = 0u;
    if (!in || !out_val) {
        return sc_fail(SC_ERR_NULL);
    }
    for (;;) {
        BYTE b;
        if (pos >= in_len) {
            return sc_fail(SC_ERR_TRUNCATED);
        }
        b = in[pos++];
        if (shift == 28u && (b & 0xF0u) != 0u) {
            return sc_fail(SC_ERR_BAD_VARINT);
        }
        result |= (DWORD)(b & 0x7Fu) << shift;
        if ((b & 0x80u) == 0u) {
            *out_val = result;
            g_last_error = SC_OK;
            return (LONG)pos;
        }
        shift += 7u;
        if (shift > 28u) {
            return sc_fail(SC_ERR_BAD_VARINT);
        }
    }
}

WASM_EXPORT LONG sc_varint_encode_u64(QWORD v, BYTE *out, DWORD out_cap) {
    DWORD pos = 0u;
    if (!out) {
        return sc_fail(SC_ERR_NULL);
    }
    do {
        BYTE b = (BYTE)(v & 0x7Fu);
        v >>= 7;
        if (v != 0ULL) {
            b |= 0x80u;
        }
        if (pos >= out_cap) {
            return sc_fail(SC_ERR_OVERFLOW);
        }
        out[pos++] = b;
    } while (v != 0ULL);
    g_last_error = SC_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG sc_varint_decode_u64(const BYTE *in, DWORD in_len, QWORD *out_val) {
    QWORD result = 0ULL;
    DWORD shift = 0u;
    DWORD pos = 0u;
    if (!in || !out_val) {
        return sc_fail(SC_ERR_NULL);
    }
    for (;;) {
        BYTE b;
        if (pos >= in_len) {
            return sc_fail(SC_ERR_TRUNCATED);
        }
        b = in[pos++];
        if (shift == 63u && (b & 0xFEu) != 0u) {
            return sc_fail(SC_ERR_BAD_VARINT);
        }
        result |= (QWORD)(b & 0x7Fu) << shift;
        if ((b & 0x80u) == 0u) {
            *out_val = result;
            g_last_error = SC_OK;
            return (LONG)pos;
        }
        shift += 7u;
        if (shift > 63u) {
            return sc_fail(SC_ERR_BAD_VARINT);
        }
    }
}

WASM_EXPORT QWORD sc_varint_array_encoded_size_u32(const DWORD *in, DWORD count) {
    DWORD i;
    QWORD total = 0ULL;
    if (!in) {
        return 0ULL;
    }
    for (i = 0u; i < count; i++) {
        total += (QWORD)sc_varint_size_u32(in[i]);
    }
    return total;
}

WASM_EXPORT LONG sc_varint_array_encode_u32(const DWORD *in, DWORD count, BYTE *out, DWORD out_cap) {
    DWORD i;
    DWORD pos = 0u;
    if (count == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    for (i = 0u; i < count; i++) {
        LONG n = sc_varint_encode_u32(in[i], out + pos, out_cap - pos);
        if (n < 0) {
            return n;
        }
        pos += (DWORD)n;
        if (pos > 0x7FFFFFFFu) {
            return sc_fail(SC_ERR_OVERFLOW);
        }
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG sc_varint_array_decode_u32(
    const BYTE *in, DWORD in_len, DWORD *out, DWORD max_count, DWORD *out_count
) {
    DWORD pos = 0u;
    DWORD n_vals = 0u;
    if (in_len == 0u) {
        if (out_count) {
            *out_count = 0u;
        }
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    while (pos < in_len) {
        DWORD val = 0u;
        LONG consumed;
        if (n_vals >= max_count) {
            return sc_fail(SC_ERR_OVERFLOW);
        }
        consumed = sc_varint_decode_u32(in + pos, in_len - pos, &val);
        if (consumed < 0) {
            return consumed;
        }
        out[n_vals++] = val;
        pos += (DWORD)consumed;
    }
    if (out_count) {
        *out_count = n_vals;
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG sc_varint_array_encode_u64(const QWORD *in, DWORD count, BYTE *out, DWORD out_cap) {
    DWORD i;
    DWORD pos = 0u;
    if (count == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    for (i = 0u; i < count; i++) {
        LONG n = sc_varint_encode_u64(in[i], out + pos, out_cap - pos);
        if (n < 0) {
            return n;
        }
        pos += (DWORD)n;
        if (pos > 0x7FFFFFFFu) {
            return sc_fail(SC_ERR_OVERFLOW);
        }
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG sc_varint_array_decode_u64(
    const BYTE *in, DWORD in_len, QWORD *out, DWORD max_count, DWORD *out_count
) {
    DWORD pos = 0u;
    DWORD n_vals = 0u;
    if (in_len == 0u) {
        if (out_count) {
            *out_count = 0u;
        }
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    while (pos < in_len) {
        QWORD val = 0ULL;
        LONG consumed;
        if (n_vals >= max_count) {
            return sc_fail(SC_ERR_OVERFLOW);
        }
        consumed = sc_varint_decode_u64(in + pos, in_len - pos, &val);
        if (consumed < 0) {
            return consumed;
        }
        out[n_vals++] = val;
        pos += (DWORD)consumed;
    }
    if (out_count) {
        *out_count = n_vals;
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG sc_svarint_array_encode_i32(const LONG *in, DWORD count, BYTE *out, DWORD out_cap) {
    DWORD i;
    DWORD pos = 0u;
    if (count == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    for (i = 0u; i < count; i++) {
        LONG n = sc_varint_encode_u32(sc_zigzag_encode32(in[i]), out + pos, out_cap - pos);
        if (n < 0) {
            return n;
        }
        pos += (DWORD)n;
        if (pos > 0x7FFFFFFFu) {
            return sc_fail(SC_ERR_OVERFLOW);
        }
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG sc_svarint_array_decode_i32(
    const BYTE *in, DWORD in_len, LONG *out, DWORD max_count, DWORD *out_count
) {
    DWORD pos = 0u;
    DWORD n_vals = 0u;
    if (in_len == 0u) {
        if (out_count) {
            *out_count = 0u;
        }
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    while (pos < in_len) {
        DWORD zz = 0u;
        LONG consumed;
        if (n_vals >= max_count) {
            return sc_fail(SC_ERR_OVERFLOW);
        }
        consumed = sc_varint_decode_u32(in + pos, in_len - pos, &zz);
        if (consumed < 0) {
            return consumed;
        }
        out[n_vals++] = sc_zigzag_decode32(zz);
        pos += (DWORD)consumed;
    }
    if (out_count) {
        *out_count = n_vals;
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG sc_delta_varint_encode_i32(
    const LONG *in, DWORD count, BYTE *out, DWORD out_cap, LONG initial
) {
    DWORD i;
    DWORD pos = 0u;
    DWORD prev = (DWORD)initial;
    if (count == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    for (i = 0u; i < count; i++) {
        DWORD cur = (DWORD)in[i];
        DWORD zz = sc_zigzag_encode32((LONG)(cur - prev));
        LONG n = sc_varint_encode_u32(zz, out + pos, out_cap - pos);
        if (n < 0) {
            return n;
        }
        pos += (DWORD)n;
        prev = cur;
        if (pos > 0x7FFFFFFFu) {
            return sc_fail(SC_ERR_OVERFLOW);
        }
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG sc_delta_varint_decode_i32(
    const BYTE *in, DWORD in_len, LONG *out, DWORD max_count, LONG initial, DWORD *out_count
) {
    DWORD pos = 0u;
    DWORD n_vals = 0u;
    DWORD prev = (DWORD)initial;
    if (in_len == 0u) {
        if (out_count) {
            *out_count = 0u;
        }
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    while (pos < in_len) {
        DWORD zz = 0u;
        LONG consumed;
        if (n_vals >= max_count) {
            return sc_fail(SC_ERR_OVERFLOW);
        }
        consumed = sc_varint_decode_u32(in + pos, in_len - pos, &zz);
        if (consumed < 0) {
            return consumed;
        }
        prev += (DWORD)sc_zigzag_decode32(zz);
        out[n_vals++] = (LONG)prev;
        pos += (DWORD)consumed;
    }
    if (out_count) {
        *out_count = n_vals;
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)pos;
}

/* ============================================================================
 * 3. Arbitrary bit-width (0..32) tight BitPack / BitUnpack & FOR
 * ============================================================================ */

WASM_EXPORT DWORD sc_bitwidth_u32(DWORD v) {
    DWORD bits = 0u;
    while (v != 0u) {
        v >>= 1;
        bits++;
    }
    return bits;
}

WASM_EXPORT DWORD sc_max_bitwidth_u32(const DWORD *in, DWORD count) {
    DWORD i;
    DWORD or_acc = 0u;
    if (!in || count == 0u) {
        return 0u;
    }
    for (i = 0u; i < count; i++) {
        or_acc |= in[i];
    }
    return sc_bitwidth_u32(or_acc);
}

WASM_EXPORT QWORD sc_bitpack_byte_size(DWORD count, DWORD bit_width) {
    if (bit_width == 0u || count == 0u) {
        return 0ULL;
    }
    if (bit_width > 32u) {
        return 0ULL;
    }
    return ((QWORD)count * (QWORD)bit_width + 7ULL) >> 3;
}

WASM_EXPORT LONG sc_bitpack_encode_u32(
    const DWORD *in, DWORD count, DWORD bit_width, BYTE *out, DWORD out_cap
) {
    QWORD req;
    DWORD mask;
    QWORD acc = 0ULL;
    DWORD bits_in_acc = 0u;
    DWORD pos = 0u;
    DWORD i;

    if (bit_width > 32u) {
        return sc_fail(SC_ERR_INVALID_ARG);
    }
    if (count == 0u || bit_width == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    req = sc_bitpack_byte_size(count, bit_width);
    if (req > (QWORD)out_cap || req > 0x7FFFFFFFULL) {
        return sc_fail(SC_ERR_OVERFLOW);
    }
    mask = sc_bitmask32(bit_width);
    for (i = 0u; i < count; i++) {
        QWORD val = (QWORD)(in[i] & mask);
        acc |= val << bits_in_acc;
        bits_in_acc += bit_width;
        while (bits_in_acc >= 8u) {
            out[pos++] = (BYTE)(acc & 0xFFULL);
            acc >>= 8;
            bits_in_acc -= 8u;
        }
    }
    if (bits_in_acc > 0u) {
        out[pos++] = (BYTE)(acc & 0xFFULL);
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG sc_bitpack_decode_u32(
    const BYTE *in, DWORD in_len, DWORD count, DWORD bit_width, DWORD *out
) {
    QWORD req;
    DWORD mask;
    QWORD acc = 0ULL;
    DWORD bits_in_acc = 0u;
    DWORD pos = 0u;
    DWORD i;

    if (bit_width > 32u) {
        return sc_fail(SC_ERR_INVALID_ARG);
    }
    if (count == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!out) {
        return sc_fail(SC_ERR_NULL);
    }
    if (bit_width == 0u) {
        for (i = 0u; i < count; i++) {
            out[i] = 0u;
        }
        g_stats_ops++;
        g_last_error = SC_OK;
        return 0;
    }
    if (!in) {
        return sc_fail(SC_ERR_NULL);
    }
    req = sc_bitpack_byte_size(count, bit_width);
    if (req > (QWORD)in_len || req > 0x7FFFFFFFULL) {
        return sc_fail(SC_ERR_TRUNCATED);
    }
    mask = sc_bitmask32(bit_width);
    for (i = 0u; i < count; i++) {
        while (bits_in_acc < bit_width) {
            acc |= (QWORD)in[pos++] << bits_in_acc;
            bits_in_acc += 8u;
        }
        out[i] = (DWORD)acc & mask;
        acc >>= bit_width;
        bits_in_acc -= bit_width;
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)pos;
}

WASM_EXPORT DWORD sc_bitpack_get_u32(
    const BYTE *in, DWORD in_len, DWORD index, DWORD bit_width
) {
    QWORD bit_pos;
    QWORD byte_pos;
    DWORD shift;
    QWORD acc = 0ULL;
    DWORD i;
    DWORD mask;

    if (!in || bit_width == 0u || bit_width > 32u) {
        return 0u;
    }
    bit_pos = (QWORD)index * (QWORD)bit_width;
    byte_pos = bit_pos >> 3;
    shift = (DWORD)(bit_pos & 7ULL);
    if (byte_pos >= (QWORD)in_len) {
        return 0u;
    }
    for (i = 0u; i < 5u && (byte_pos + (QWORD)i) < (QWORD)in_len; i++) {
        acc |= (QWORD)in[byte_pos + (QWORD)i] << (i * 8u);
    }
    mask = sc_bitmask32(bit_width);
    return (DWORD)(acc >> shift) & mask;
}

WASM_EXPORT LONG sc_min_max_u32(
    const DWORD *in, DWORD count, DWORD *out_min, DWORD *out_max
) {
    DWORD i;
    DWORD mn;
    DWORD mx;
    if (count == 0u) {
        if (out_min) *out_min = 0u;
        if (out_max) *out_max = 0u;
        g_last_error = SC_OK;
        return 0;
    }
    if (!in) {
        return sc_fail(SC_ERR_NULL);
    }
    mn = in[0];
    mx = in[0];
    for (i = 1u; i < count; i++) {
        DWORD v = in[i];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
    }
    if (out_min) *out_min = mn;
    if (out_max) *out_max = mx;
    g_last_error = SC_OK;
    return SC_OK;
}

WASM_EXPORT LONG sc_for_bitpack_encode_u32(
    const DWORD *in, DWORD count, BYTE *out, DWORD out_cap, DWORD *out_min, DWORD *out_bw
) {
    DWORD mn = 0u;
    DWORD mx = 0u;
    DWORD bw;
    QWORD req;
    DWORD mask;
    QWORD acc = 0ULL;
    DWORD bits_in_acc = 0u;
    DWORD pos = 0u;
    DWORD i;

    if (count == 0u) {
        if (out_min) *out_min = 0u;
        if (out_bw) *out_bw = 0u;
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    sc_min_max_u32(in, count, &mn, &mx);
    bw = sc_bitwidth_u32(mx - mn);
    if (out_min) *out_min = mn;
    if (out_bw) *out_bw = bw;
    if (bw == 0u) {
        g_stats_ops++;
        g_last_error = SC_OK;
        return 0;
    }
    req = sc_bitpack_byte_size(count, bw);
    if (req > (QWORD)out_cap || req > 0x7FFFFFFFULL) {
        return sc_fail(SC_ERR_OVERFLOW);
    }
    mask = sc_bitmask32(bw);
    for (i = 0u; i < count; i++) {
        QWORD val = (QWORD)((in[i] - mn) & mask);
        acc |= val << bits_in_acc;
        bits_in_acc += bw;
        while (bits_in_acc >= 8u) {
            out[pos++] = (BYTE)(acc & 0xFFULL);
            acc >>= 8;
            bits_in_acc -= 8u;
        }
    }
    if (bits_in_acc > 0u) {
        out[pos++] = (BYTE)(acc & 0xFFULL);
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG sc_for_bitpack_decode_u32(
    const BYTE *in, DWORD in_len, DWORD count, DWORD min_val, DWORD bit_width, DWORD *out
) {
    LONG consumed = sc_bitpack_decode_u32(in, in_len, count, bit_width, out);
    DWORD i;
    if (consumed < 0) {
        return consumed;
    }
    if (min_val != 0u) {
        for (i = 0u; i < count; i++) {
            out[i] += min_val;
        }
    }
    return consumed;
}

WASM_EXPORT LONG sc_bitpack32_block_encode(
    const DWORD *in32, DWORD bit_width, BYTE *out, DWORD out_cap
) {
    return sc_bitpack_encode_u32(in32, SC_BP32_LANES, bit_width, out, out_cap);
}

WASM_EXPORT LONG sc_bitpack32_block_decode(
    const BYTE *in, DWORD in_len, DWORD bit_width, DWORD *out32
) {
    return sc_bitpack_decode_u32(in, in_len, SC_BP32_LANES, bit_width, out32);
}

/* ============================================================================
 * 4. Byte-Stream-Split (Parquet-style transpose / untranspose)
 * ============================================================================ */

WASM_EXPORT LONG sc_bss_encode(
    const BYTE *in, DWORD count, DWORD width, BYTE *out, DWORD out_cap
) {
    QWORD total;
    DWORD i;
    DWORD b;
    if (width == 0u || width > SC_BSS_MAX_WIDTH) {
        return sc_fail(SC_ERR_INVALID_ARG);
    }
    if (count == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    total = (QWORD)count * (QWORD)width;
    if (total > (QWORD)out_cap || total > 0x7FFFFFFFULL) {
        return sc_fail(SC_ERR_OVERFLOW);
    }
    for (i = 0u; i < count; i++) {
        DWORD base = i * width;
        for (b = 0u; b < width; b++) {
            out[b * count + i] = in[base + b];
        }
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)total;
}

WASM_EXPORT LONG sc_bss_decode(
    const BYTE *in, DWORD count, DWORD width, BYTE *out, DWORD out_cap
) {
    QWORD total;
    DWORD i;
    DWORD b;
    if (width == 0u || width > SC_BSS_MAX_WIDTH) {
        return sc_fail(SC_ERR_INVALID_ARG);
    }
    if (count == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    total = (QWORD)count * (QWORD)width;
    if (total > (QWORD)out_cap || total > 0x7FFFFFFFULL) {
        return sc_fail(SC_ERR_OVERFLOW);
    }
    for (i = 0u; i < count; i++) {
        DWORD base = i * width;
        for (b = 0u; b < width; b++) {
            out[base + b] = in[b * count + i];
        }
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)total;
}

WASM_EXPORT LONG sc_bss_encode4(const BYTE *in, DWORD count, BYTE *out, DWORD out_cap) {
    QWORD total;
    DWORD i;
    BYTE *s0;
    BYTE *s1;
    BYTE *s2;
    BYTE *s3;
    if (count == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    total = (QWORD)count * 4ULL;
    if (total > (QWORD)out_cap || total > 0x7FFFFFFFULL) {
        return sc_fail(SC_ERR_OVERFLOW);
    }
    s0 = out;
    s1 = out + count;
    s2 = s1 + count;
    s3 = s2 + count;
    for (i = 0u; i < count; i++) {
        DWORD base = i * 4u;
        s0[i] = in[base + 0u];
        s1[i] = in[base + 1u];
        s2[i] = in[base + 2u];
        s3[i] = in[base + 3u];
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)total;
}

WASM_EXPORT LONG sc_bss_decode4(const BYTE *in, DWORD count, BYTE *out, DWORD out_cap) {
    QWORD total;
    DWORD i;
    const BYTE *s0;
    const BYTE *s1;
    const BYTE *s2;
    const BYTE *s3;
    if (count == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    total = (QWORD)count * 4ULL;
    if (total > (QWORD)out_cap || total > 0x7FFFFFFFULL) {
        return sc_fail(SC_ERR_OVERFLOW);
    }
    s0 = in;
    s1 = in + count;
    s2 = s1 + count;
    s3 = s2 + count;
    for (i = 0u; i < count; i++) {
        DWORD base = i * 4u;
        out[base + 0u] = s0[i];
        out[base + 1u] = s1[i];
        out[base + 2u] = s2[i];
        out[base + 3u] = s3[i];
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)total;
}

WASM_EXPORT LONG sc_bss_encode8(const BYTE *in, DWORD count, BYTE *out, DWORD out_cap) {
    QWORD total;
    DWORD i;
    BYTE *s0;
    BYTE *s1;
    BYTE *s2;
    BYTE *s3;
    BYTE *s4;
    BYTE *s5;
    BYTE *s6;
    BYTE *s7;
    if (count == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    total = (QWORD)count * 8ULL;
    if (total > (QWORD)out_cap || total > 0x7FFFFFFFULL) {
        return sc_fail(SC_ERR_OVERFLOW);
    }
    s0 = out;
    s1 = s0 + count;
    s2 = s1 + count;
    s3 = s2 + count;
    s4 = s3 + count;
    s5 = s4 + count;
    s6 = s5 + count;
    s7 = s6 + count;
    for (i = 0u; i < count; i++) {
        DWORD base = i * 8u;
        s0[i] = in[base + 0u];
        s1[i] = in[base + 1u];
        s2[i] = in[base + 2u];
        s3[i] = in[base + 3u];
        s4[i] = in[base + 4u];
        s5[i] = in[base + 5u];
        s6[i] = in[base + 6u];
        s7[i] = in[base + 7u];
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)total;
}

WASM_EXPORT LONG sc_bss_decode8(const BYTE *in, DWORD count, BYTE *out, DWORD out_cap) {
    QWORD total;
    DWORD i;
    const BYTE *s0;
    const BYTE *s1;
    const BYTE *s2;
    const BYTE *s3;
    const BYTE *s4;
    const BYTE *s5;
    const BYTE *s6;
    const BYTE *s7;
    if (count == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }
    total = (QWORD)count * 8ULL;
    if (total > (QWORD)out_cap || total > 0x7FFFFFFFULL) {
        return sc_fail(SC_ERR_OVERFLOW);
    }
    s0 = in;
    s1 = s0 + count;
    s2 = s1 + count;
    s3 = s2 + count;
    s4 = s3 + count;
    s5 = s4 + count;
    s6 = s5 + count;
    s7 = s6 + count;
    for (i = 0u; i < count; i++) {
        DWORD base = i * 8u;
        out[base + 0u] = s0[i];
        out[base + 1u] = s1[i];
        out[base + 2u] = s2[i];
        out[base + 3u] = s3[i];
        out[base + 4u] = s4[i];
        out[base + 5u] = s5[i];
        out[base + 6u] = s6[i];
        out[base + 7u] = s7[i];
    }
    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)total;
}

/* ============================================================================
 * 5. Apple / TIFF PackBits RLE byte codec (safe bounds checking)
 * ============================================================================ */

WASM_EXPORT QWORD sc_packbits_max_encoded_size(DWORD in_len) {
    if (in_len == 0u) {
        return 0ULL;
    }
    return (QWORD)in_len + (((QWORD)in_len + 127ULL) / 128ULL) + 1ULL;
}

WASM_EXPORT LONG sc_packbits_encode(
    const BYTE *in, DWORD in_len, BYTE *out, DWORD out_cap
) {
    DWORD ip = 0u;
    DWORD op = 0u;

    if (in_len == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }

    while (ip < in_len) {
        DWORD run_len = 1u;
        BYTE cur = in[ip];
        while (ip + run_len < in_len && run_len < SC_PACKBITS_MAX_RUN && in[ip + run_len] == cur) {
            run_len++;
        }

        if (run_len >= 2u) {
            if (op + 2u > out_cap || op + 2u > 0x7FFFFFFFu) {
                return sc_fail(SC_ERR_OVERFLOW);
            }
            out[op++] = (BYTE)(257u - run_len);
            out[op++] = cur;
            ip += run_len;
        } else {
            DWORD lit_start = ip;
            DWORD lit_len = 1u;
            ip++;
            while (ip < in_len && lit_len < SC_PACKBITS_MAX_RUN) {
                /* Break literal run only for a repeat of 3+ bytes, or 2 bytes at end of input. */
                if (ip + 2u < in_len && in[ip] == in[ip + 1u] && in[ip] == in[ip + 2u]) {
                    break;
                }
                if (ip + 1u < in_len && ip + 2u == in_len && in[ip] == in[ip + 1u] && lit_len + 2u <= SC_PACKBITS_MAX_RUN) {
                    lit_len += 2u;
                    ip += 2u;
                    break;
                }
                lit_len++;
                ip++;
            }
            if (op + 1u + lit_len > out_cap || op + 1u + lit_len > 0x7FFFFFFFu) {
                return sc_fail(SC_ERR_OVERFLOW);
            }
            out[op++] = (BYTE)(lit_len - 1u);
            sc_memcpy_bytes(out + op, in + lit_start, lit_len);
            op += lit_len;
        }
    }

    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)op;
}

WASM_EXPORT LONG sc_packbits_decoded_size(const BYTE *in, DWORD in_len) {
    DWORD ip = 0u;
    QWORD total = 0ULL;

    if (in_len == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!in) {
        return sc_fail(SC_ERR_NULL);
    }

    while (ip < in_len) {
        BYTE hdr = in[ip++];
        if (hdr == SC_PACKBITS_NOP) {
            continue;
        } else if (hdr < SC_PACKBITS_NOP) {
            DWORD count = (DWORD)hdr + 1u;
            if (ip + count > in_len) {
                return sc_fail(SC_ERR_TRUNCATED);
            }
            ip += count;
            total += (QWORD)count;
        } else {
            DWORD count = 257u - (DWORD)hdr;
            if (ip >= in_len) {
                return sc_fail(SC_ERR_TRUNCATED);
            }
            ip++;
            total += (QWORD)count;
        }
        if (total > 0x7FFFFFFFULL) {
            return sc_fail(SC_ERR_OVERFLOW);
        }
    }

    g_last_error = SC_OK;
    return (LONG)total;
}

WASM_EXPORT LONG sc_packbits_decode(
    const BYTE *in, DWORD in_len, BYTE *out, DWORD out_cap
) {
    DWORD ip = 0u;
    DWORD op = 0u;

    if (in_len == 0u) {
        g_last_error = SC_OK;
        return 0;
    }
    if (!in || !out) {
        return sc_fail(SC_ERR_NULL);
    }

    while (ip < in_len) {
        BYTE hdr = in[ip++];
        if (hdr == SC_PACKBITS_NOP) {
            continue;
        } else if (hdr < SC_PACKBITS_NOP) {
            DWORD count = (DWORD)hdr + 1u;
            if (ip + count > in_len) {
                return sc_fail(SC_ERR_TRUNCATED);
            }
            if (op + count > out_cap || op + count > 0x7FFFFFFFu) {
                return sc_fail(SC_ERR_OVERFLOW);
            }
            sc_memcpy_bytes(out + op, in + ip, count);
            ip += count;
            op += count;
        } else {
            DWORD count = 257u - (DWORD)hdr;
            DWORD i;
            BYTE val;
            if (ip >= in_len) {
                return sc_fail(SC_ERR_TRUNCATED);
            }
            if (op + count > out_cap || op + count > 0x7FFFFFFFu) {
                return sc_fail(SC_ERR_OVERFLOW);
            }
            val = in[ip++];
            for (i = 0u; i < count; i++) {
                out[op + i] = val;
            }
            op += count;
        }
    }

    g_stats_ops++;
    g_last_error = SC_OK;
    return (LONG)op;
}
