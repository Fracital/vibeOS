/*
 * Burrows-Wheeler Transform (BWT forward and inverse via LF-mapping),
 * Move-To-Front (MTF), bzip2 RLE1 (4-byte run coding), bzip2 RUNA/RUNB
 * zero-run-length coding, and bzip2 non-reflected CRC-32 core for
 * standalone wasm32-freestanding.
 *
 * Specification origins:
 *   - Burrows and Wheeler, "A Block-sorting Lossless Data Compression
 *     Algorithm", DEC SRC Research Report 124 (1994).
 *   - bzip2 / libbzip2 format specification by Julian Seward:
 *       * RLE1: runs of 4..259 identical bytes encoded as 4 copies + (len - 4).
 *       * MTF: 256-entry move-to-front list initialized to 0..255.
 *       * RUNA/RUNB: bijective base-2 encoding of zero runs using symbols
 *         RUNA = 0 and RUNB = 1; non-zero MTF symbol s in 1..255 is shifted
 *         to s + 1 in 2..256.
 *       * CRC-32: non-reflected (MSB-first), poly 0x04C11DB7,
 *         init 0xFFFFFFFF, xorout 0xFFFFFFFF. Check value for
 *         "123456789" is 0xFC891918.
 *       * Combined stream CRC: rotl32(combined, 1) ^ block_crc.
 *
 * Zero imports, static buffers, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t BYTE;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error codes ---- */

#define BWT_OK             0
#define BWT_ERR_PARAM      (-1)
#define BWT_ERR_OVERFLOW   (-2)
#define BWT_ERR_FORMAT     (-3)
#define BWT_ERR_TOO_LARGE  (-4)

/* ---- Limits and constants ---- */

/* 4096 * sizeof(uint32_t) = 16384 bytes (16 KiB) per workspace array. */
#define BWT_MAX_BLOCK      4096u
#define BWT_SCRATCH_SIZE   65536u
#define BWT_RLE1_MAX_RUN   259u

#define BWT_RUNA           0u
#define BWT_RUNB           1u
#define BWT_SYM_MAX        256u

#define BZIP2_CRC32_POLY   0x04C11DB7u
#define BZIP2_CRC32_INIT   0xFFFFFFFFu
#define BZIP2_CRC32_XOROUT 0xFFFFFFFFu

/* ---- Static workspace (keeps wasm32 stack usage tiny) ---- */

static BYTE     g_scratch[BWT_SCRATCH_SIZE];
static BYTE     g_pipe_rle[BWT_MAX_BLOCK * 2u];
static BYTE     g_pipe_bwt[BWT_MAX_BLOCK * 2u];
static BYTE     g_pipe_mtf[BWT_MAX_BLOCK * 2u];

static uint32_t g_bwt_idx[BWT_MAX_BLOCK];
static uint32_t g_bwt_tmp[BWT_MAX_BLOCK];
static uint32_t g_bwt_rank[BWT_MAX_BLOCK];
static uint32_t g_bwt_next_rank[BWT_MAX_BLOCK];
static uint32_t g_bwt_head[BWT_MAX_BLOCK];
static uint32_t g_bwt_lf[BWT_MAX_BLOCK];
static uint32_t g_bwt_count[256];
static uint32_t g_bwt_last_primary = 0u;

static uint32_t g_crc32_table[256];
static uint32_t g_crc32_ready = 0u;

/* ---- Local freestanding helpers (prevent clang memcpy/memset imports) ---- */

static void bwt_copy_bytes(BYTE *dst, const BYTE *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
        __asm__ volatile("" : : : "memory");
    }
}

static void bwt_zero_u32(uint32_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
        __asm__ volatile("" : : : "memory");
    }
}

static void bwt_init_crc32_table(void) {
    uint32_t i;
    uint32_t bit;
    if (g_crc32_ready) {
        return;
    }
    for (i = 0u; i < 256u; i++) {
        uint32_t c = i << 24u;
        for (bit = 0u; bit < 8u; bit++) {
            if (c & 0x80000000u) {
                c = (c << 1u) ^ BZIP2_CRC32_POLY;
            } else {
                c <<= 1u;
            }
        }
        g_crc32_table[i] = c;
    }
    g_crc32_ready = 1u;
}

/* ---- Scratch buffer and constants exports ---- */

WASM_EXPORT BYTE *bwt_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t bwt_get_scratch_size(void) {
    return BWT_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t bwt_get_max_block(void) {
    return BWT_MAX_BLOCK;
}

WASM_EXPORT uint32_t bwt_get_last_primary(void) {
    return g_bwt_last_primary;
}

/* ---- bzip2 non-reflected CRC-32 ---- */

WASM_EXPORT uint32_t bzip2_crc32_init(void) {
    bwt_init_crc32_table();
    return BZIP2_CRC32_INIT;
}

WASM_EXPORT uint32_t bzip2_crc32_update(uint32_t crc, const BYTE *data, uint32_t len) {
    uint32_t i;
    bwt_init_crc32_table();
    if (!data && len > 0u) {
        return crc;
    }
    for (i = 0u; i < len; i++) {
        uint32_t idx = ((crc >> 24u) ^ (uint32_t)data[i]) & 0xFFu;
        crc = (crc << 8u) ^ g_crc32_table[idx];
    }
    return crc;
}

WASM_EXPORT uint32_t bzip2_crc32_final(uint32_t crc) {
    return crc ^ BZIP2_CRC32_XOROUT;
}

WASM_EXPORT uint32_t bzip2_crc32(const BYTE *data, uint32_t len) {
    uint32_t crc = bzip2_crc32_init();
    crc = bzip2_crc32_update(crc, data, len);
    return bzip2_crc32_final(crc);
}

WASM_EXPORT uint32_t bzip2_crc32_combine(uint32_t combined_crc, uint32_t block_crc) {
    uint32_t rot = (combined_crc << 1u) | (combined_crc >> 31u);
    return rot ^ block_crc;
}

/* ---- BWT forward (prefix-doubling radix/counting sort) ---- */

static uint32_t bwt_wrap_add(uint32_t idx, uint32_t step, uint32_t n) {
    uint32_t s = idx + step;
    if (s >= n) {
        s -= n;
    }
    return s;
}

WASM_EXPORT int32_t bwt_forward(
    const BYTE *in,
    uint32_t n,
    BYTE *out,
    uint32_t *out_primary
) {
    uint32_t i;
    uint32_t sum;
    uint32_t num_classes;
    uint32_t step;
    uint32_t primary = 0u;

    if (n == 0u) {
        g_bwt_last_primary = 0u;
        if (out_primary) {
            *out_primary = 0u;
        }
        return 0;
    }
    if (!in || !out) {
        return BWT_ERR_PARAM;
    }
    if (n > BWT_MAX_BLOCK) {
        return BWT_ERR_TOO_LARGE;
    }
    if (n == 1u) {
        out[0] = in[0];
        g_bwt_last_primary = 0u;
        if (out_primary) {
            *out_primary = 0u;
        }
        return 1;
    }

    /* Initial counting sort on first byte of each cyclic rotation. */
    bwt_zero_u32(g_bwt_count, 256u);
    for (i = 0u; i < n; i++) {
        g_bwt_count[(uint32_t)in[i]]++;
    }
    sum = 0u;
    for (i = 0u; i < 256u; i++) {
        uint32_t c = g_bwt_count[i];
        g_bwt_count[i] = sum;
        sum += c;
    }
    for (i = 0u; i < n; i++) {
        uint32_t b = (uint32_t)in[i];
        g_bwt_idx[g_bwt_count[b]++] = i;
    }

    /* Assign initial equivalence classes in [0, num_classes). */
    num_classes = 1u;
    g_bwt_rank[g_bwt_idx[0]] = 0u;
    for (i = 1u; i < n; i++) {
        uint32_t cur = g_bwt_idx[i];
        uint32_t prev = g_bwt_idx[i - 1u];
        if (in[cur] != in[prev]) {
            num_classes++;
        }
        g_bwt_rank[cur] = num_classes - 1u;
    }

    /* Prefix-doubling counting sort for cyclic rotations. */
    for (step = 1u; step < n && num_classes < n; step <<= 1u) {
        uint32_t *cur_rank = g_bwt_rank;
        uint32_t *new_rank = g_bwt_next_rank;
        uint32_t new_classes;

        /* Order rotations by their second half (i + step) mod n. */
        for (i = 0u; i < n; i++) {
            uint32_t pos = g_bwt_idx[i];
            g_bwt_tmp[i] = (pos >= step) ? (pos - step) : (pos + n - step);
        }

        /* Stable counting sort by first-half rank. */
        bwt_zero_u32(g_bwt_head, num_classes);
        for (i = 0u; i < n; i++) {
            g_bwt_head[cur_rank[g_bwt_tmp[i]]]++;
        }
        sum = 0u;
        for (i = 0u; i < num_classes; i++) {
            uint32_t c = g_bwt_head[i];
            g_bwt_head[i] = sum;
            sum += c;
        }
        for (i = 0u; i < n; i++) {
            uint32_t r = g_bwt_tmp[i];
            g_bwt_idx[g_bwt_head[cur_rank[r]]++] = r;
        }

        /* Compute updated equivalence classes. */
        new_classes = 1u;
        new_rank[g_bwt_idx[0]] = 0u;
        for (i = 1u; i < n; i++) {
            uint32_t cur = g_bwt_idx[i];
            uint32_t prev = g_bwt_idx[i - 1u];
            uint32_t cur2 = cur_rank[bwt_wrap_add(cur, step, n)];
            uint32_t prev2 = cur_rank[bwt_wrap_add(prev, step, n)];
            if (cur_rank[cur] != cur_rank[prev] || cur2 != prev2) {
                new_classes++;
            }
            new_rank[cur] = new_classes - 1u;
        }

        for (i = 0u; i < n; i++) {
            cur_rank[i] = new_rank[i];
            __asm__ volatile("" : : : "memory");
        }
        num_classes = new_classes;
    }

    /* Emit last column and locate primary index (rotation starting at 0). */
    for (i = 0u; i < n; i++) {
        uint32_t r = g_bwt_idx[i];
        out[i] = (r == 0u) ? in[n - 1u] : in[r - 1u];
        if (r == 0u) {
            primary = i;
        }
    }

    g_bwt_last_primary = primary;
    if (out_primary) {
        *out_primary = primary;
    }
    return (int32_t)n;
}

/* ---- BWT inverse (exact LF-mapping in O(n)) ---- */

WASM_EXPORT int32_t bwt_inverse(
    const BYTE *in,
    uint32_t n,
    uint32_t primary_index,
    BYTE *out
) {
    uint32_t i;
    uint32_t sum;
    uint32_t p;

    if (n == 0u) {
        return 0;
    }
    if (!in || !out) {
        return BWT_ERR_PARAM;
    }
    if (n > BWT_MAX_BLOCK) {
        return BWT_ERR_TOO_LARGE;
    }
    if (primary_index >= n) {
        return BWT_ERR_FORMAT;
    }
    if (n == 1u) {
        out[0] = in[0];
        return 1;
    }

    bwt_zero_u32(g_bwt_count, 256u);
    for (i = 0u; i < n; i++) {
        g_bwt_count[(uint32_t)in[i]]++;
    }

    /* Convert frequencies into starting offsets in the sorted first column. */
    sum = 0u;
    for (i = 0u; i < 256u; i++) {
        uint32_t c = g_bwt_count[i];
        g_bwt_count[i] = sum;
        sum += c;
    }

    /* Build LF-mapping: LF[i] = C[L[i]] + rank(L[i], i). */
    for (i = 0u; i < n; i++) {
        uint32_t b = (uint32_t)in[i];
        g_bwt_lf[i] = g_bwt_count[b]++;
    }

    /* Walk backward from primary_index to reconstruct original bytes. */
    p = primary_index;
    for (i = n; i > 0u; i--) {
        out[i - 1u] = in[p];
        p = g_bwt_lf[p];
    }

    return (int32_t)n;
}

/* ---- Move-To-Front (MTF) forward and inverse ---- */

WASM_EXPORT int32_t mtf_encode(const BYTE *in, uint32_t len, BYTE *out) {
    BYTE table[256];
    uint32_t i;
    uint32_t j;

    if (len == 0u) {
        return 0;
    }
    if (!in || !out) {
        return BWT_ERR_PARAM;
    }
    for (i = 0u; i < 256u; i++) {
        table[i] = (BYTE)i;
    }
    for (i = 0u; i < len; i++) {
        BYTE b = in[i];
        BYTE idx = 0u;
        for (j = 0u; j < 256u; j++) {
            if (table[j] == b) {
                idx = (BYTE)j;
                break;
            }
        }
        out[i] = idx;
        while (j > 0u) {
            table[j] = table[j - 1u];
            j--;
        }
        table[0] = b;
    }
    return (int32_t)len;
}

WASM_EXPORT int32_t mtf_decode(const BYTE *in, uint32_t len, BYTE *out) {
    BYTE table[256];
    uint32_t i;
    uint32_t j;

    if (len == 0u) {
        return 0;
    }
    if (!in || !out) {
        return BWT_ERR_PARAM;
    }
    for (i = 0u; i < 256u; i++) {
        table[i] = (BYTE)i;
    }
    for (i = 0u; i < len; i++) {
        uint32_t idx = (uint32_t)in[i];
        BYTE b = table[idx];
        out[i] = b;
        for (j = idx; j > 0u; j--) {
            table[j] = table[j - 1u];
        }
        table[0] = b;
    }
    return (int32_t)len;
}

/* ---- bzip2 RLE1 (4-byte initial run coding) ---- */

WASM_EXPORT int32_t bzip2_rle1_encode(
    const BYTE *in,
    uint32_t len,
    BYTE *out,
    uint32_t out_cap
) {
    uint32_t i = 0u;
    uint32_t op = 0u;

    if (len == 0u) {
        return 0;
    }
    if (!in || !out) {
        return BWT_ERR_PARAM;
    }

    while (i < len) {
        BYTE b = in[i];
        uint32_t run = 1u;
        while (i + run < len && in[i + run] == b && run < BWT_RLE1_MAX_RUN) {
            run++;
        }
        if (run >= 4u) {
            if (op + 5u > out_cap) {
                return BWT_ERR_OVERFLOW;
            }
            out[op++] = b;
            out[op++] = b;
            out[op++] = b;
            out[op++] = b;
            out[op++] = (BYTE)(run - 4u);
        } else {
            uint32_t k;
            if (op + run > out_cap) {
                return BWT_ERR_OVERFLOW;
            }
            for (k = 0u; k < run; k++) {
                out[op++] = b;
            }
        }
        i += run;
    }
    return (int32_t)op;
}

WASM_EXPORT int32_t bzip2_rle1_decode(
    const BYTE *in,
    uint32_t len,
    BYTE *out,
    uint32_t out_cap
) {
    uint32_t i = 0u;
    uint32_t op = 0u;
    uint32_t run = 0u;
    BYTE prev = 0u;

    if (len == 0u) {
        return 0;
    }
    if (!in || !out) {
        return BWT_ERR_PARAM;
    }

    while (i < len) {
        BYTE b = in[i++];
        if (op >= out_cap) {
            return BWT_ERR_OVERFLOW;
        }
        out[op++] = b;
        if (run == 0u || b != prev) {
            prev = b;
            run = 1u;
        } else {
            run++;
            if (run == 4u) {
                uint32_t extra;
                uint32_t k;
                if (i >= len) {
                    return BWT_ERR_FORMAT;
                }
                extra = (uint32_t)in[i++];
                if (op + extra > out_cap) {
                    return BWT_ERR_OVERFLOW;
                }
                for (k = 0u; k < extra; k++) {
                    out[op++] = b;
                }
                run = 0u;
            }
        }
    }
    return (int32_t)op;
}

/* ---- bzip2 RUNA/RUNB zero-run-length coding ---- */

WASM_EXPORT int32_t bzip2_zero_rle_encode(
    const BYTE *mtf_in,
    uint32_t len,
    uint16_t *sym_out,
    uint32_t sym_cap
) {
    uint32_t i = 0u;
    uint32_t op = 0u;

    if (len == 0u) {
        return 0;
    }
    if (!mtf_in || !sym_out) {
        return BWT_ERR_PARAM;
    }

    while (i < len) {
        if (mtf_in[i] == 0u) {
            uint32_t run = 0u;
            while (i < len && mtf_in[i] == 0u) {
                run++;
                i++;
            }
            /* Bijective base-2 encoding with RUNA=0 (1*2^k) and RUNB=1 (2*2^k). */
            run--;
            for (;;) {
                if (op >= sym_cap) {
                    return BWT_ERR_OVERFLOW;
                }
                sym_out[op++] = (run & 1u) ? (uint16_t)BWT_RUNB : (uint16_t)BWT_RUNA;
                if (run < 2u) {
                    break;
                }
                run = (run - 2u) >> 1u;
            }
        } else {
            if (op >= sym_cap) {
                return BWT_ERR_OVERFLOW;
            }
            sym_out[op++] = (uint16_t)((uint32_t)mtf_in[i++] + 1u);
        }
    }
    return (int32_t)op;
}

WASM_EXPORT int32_t bzip2_zero_rle_decode(
    const uint16_t *sym_in,
    uint32_t sym_len,
    BYTE *mtf_out,
    uint32_t out_cap
) {
    uint32_t i = 0u;
    uint32_t op = 0u;

    if (sym_len == 0u) {
        return 0;
    }
    if (!sym_in || !mtf_out) {
        return BWT_ERR_PARAM;
    }

    while (i < sym_len) {
        uint16_t sym = sym_in[i];
        if (sym == BWT_RUNA || sym == BWT_RUNB) {
            uint32_t run = 0u;
            uint32_t weight = 1u;
            uint32_t k;
            while (i < sym_len && (sym_in[i] == BWT_RUNA || sym_in[i] == BWT_RUNB)) {
                uint32_t digit = (sym_in[i] == BWT_RUNA) ? 1u : 2u;
                if (weight > out_cap || run > out_cap - (weight * digit)) {
                    return BWT_ERR_OVERFLOW;
                }
                run += weight * digit;
                weight <<= 1u;
                i++;
            }
            if (op + run > out_cap) {
                return BWT_ERR_OVERFLOW;
            }
            for (k = 0u; k < run; k++) {
                mtf_out[op++] = 0u;
            }
        } else if (sym >= 2u && sym <= BWT_SYM_MAX) {
            if (op >= out_cap) {
                return BWT_ERR_OVERFLOW;
            }
            mtf_out[op++] = (BYTE)(sym - 1u);
            i++;
        } else {
            return BWT_ERR_FORMAT;
        }
    }
    return (int32_t)op;
}

/* ---- Full pipeline convenience: RLE1 -> BWT -> MTF -> RUNA/RUNB ---- */

WASM_EXPORT int32_t bzip2_pipeline_encode(
    const BYTE *in,
    uint32_t len,
    uint16_t *sym_out,
    uint32_t sym_cap,
    uint32_t *out_primary
) {
    int32_t rle_len;
    int32_t bwt_len;
    int32_t mtf_len;

    if (len == 0u) {
        g_bwt_last_primary = 0u;
        if (out_primary) {
            *out_primary = 0u;
        }
        return 0;
    }
    if (!in || !sym_out) {
        return BWT_ERR_PARAM;
    }

    rle_len = bzip2_rle1_encode(in, len, g_pipe_rle, (uint32_t)sizeof(g_pipe_rle));
    if (rle_len < 0) {
        return rle_len;
    }
    if ((uint32_t)rle_len > BWT_MAX_BLOCK) {
        return BWT_ERR_TOO_LARGE;
    }

    bwt_len = bwt_forward(g_pipe_rle, (uint32_t)rle_len, g_pipe_bwt, out_primary);
    if (bwt_len < 0) {
        return bwt_len;
    }

    mtf_len = mtf_encode(g_pipe_bwt, (uint32_t)bwt_len, g_pipe_mtf);
    if (mtf_len < 0) {
        return mtf_len;
    }

    return bzip2_zero_rle_encode(g_pipe_mtf, (uint32_t)mtf_len, sym_out, sym_cap);
}

WASM_EXPORT int32_t bzip2_pipeline_decode(
    const uint16_t *sym_in,
    uint32_t sym_len,
    uint32_t primary_index,
    BYTE *out,
    uint32_t out_cap
) {
    int32_t mtf_len;
    int32_t bwt_len;
    int32_t inv_len;

    if (sym_len == 0u) {
        return 0;
    }
    if (!sym_in || !out) {
        return BWT_ERR_PARAM;
    }

    mtf_len = bzip2_zero_rle_decode(sym_in, sym_len, g_pipe_mtf, (uint32_t)sizeof(g_pipe_mtf));
    if (mtf_len < 0) {
        return mtf_len;
    }
    if ((uint32_t)mtf_len > BWT_MAX_BLOCK) {
        return BWT_ERR_TOO_LARGE;
    }

    bwt_len = mtf_decode(g_pipe_mtf, (uint32_t)mtf_len, g_pipe_bwt);
    if (bwt_len < 0) {
        return bwt_len;
    }

    inv_len = bwt_inverse(g_pipe_bwt, (uint32_t)bwt_len, primary_index, g_pipe_rle);
    if (inv_len < 0) {
        return inv_len;
    }

    return bzip2_rle1_decode(g_pipe_rle, (uint32_t)inv_len, out, out_cap);
}

/* ---- Optional helper to copy into/out of scratch safely ---- */

WASM_EXPORT int32_t bwt_scratch_write(uint32_t offset, const BYTE *src, uint32_t len) {
    if (!src && len > 0u) {
        return BWT_ERR_PARAM;
    }
    if (offset > BWT_SCRATCH_SIZE || len > BWT_SCRATCH_SIZE - offset) {
        return BWT_ERR_OVERFLOW;
    }
    bwt_copy_bytes(g_scratch + offset, src, len);
    return BWT_OK;
}
