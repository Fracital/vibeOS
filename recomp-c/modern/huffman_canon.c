/*
 * Standalone freestanding wasm32 canonical Huffman codec.
 *
 * Components:
 *   - Frequency-to-codelength Huffman tree builder (static binary min-heap,
 *     up to 257 symbols, length-limited up to 15 bits, Kraft-preserving).
 *   - Kraft inequality validator (complete / incomplete / oversubscribed).
 *   - Canonical codeword generator (RFC 1951 Section 3.2.2), producing both
 *     MSB-first (JPEG / HPACK) and bit-reversed LSB-first (DEFLATE) codes.
 *   - Fast root lookup table (LUT) builder for both LSB-first and MSB-first
 *     bitstreams, with exact canonical fallback for codes longer than lut_bits.
 *   - Bitstream encoder and decoder supporting both LSB-first (DEFLATE) and
 *     MSB-first (JPEG / HPACK) bit ordering.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Large arrays are static (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/libm imports emitted.
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  LONG;

/* ---- Constants ---- */

#define HC_VERSION             0x00010000u

#define HC_MAX_SYMBOLS         257u
#define HC_MAX_NODES           ((HC_MAX_SYMBOLS * 2u) - 1u)
#define HC_MAX_BITS            15u
#define HC_MAX_LUT_BITS        12u
#define HC_DEFAULT_LUT_BITS    9u
#define HC_MAX_LUT_ENTRIES     (1u << HC_MAX_LUT_BITS)

#define HC_IO_BUF_CAP          65536u
#define HC_SYM_BUF_CAP         32768u

/* LUT entry bit packing */
#define HC_LUT_SYM_MASK        0x0000FFFFu
#define HC_LUT_LEN_SHIFT       16u
#define HC_LUT_LEN_MASK        0x00FF0000u
#define HC_LUT_FLAG_VALID      0x01000000u
#define HC_LUT_FLAG_LONG       0x02000000u

/* Bit ordering */
#define HC_ORDER_LSB           0u /* DEFLATE */
#define HC_ORDER_MSB           1u /* JPEG / HPACK */

/* Status / error codes */
#define HC_OK                  0
#define HC_KRAFT_COMPLETE      0
#define HC_KRAFT_INCOMPLETE    1
#define HC_KRAFT_OVERSUB       (-1)
#define HC_ERR_BAD_LEN         (-2)
#define HC_ERR_BAD_ARG         (-3)
#define HC_ERR_CAPACITY        (-4)
#define HC_ERR_BAD_CODE        (-5)
#define HC_ERR_TRUNCATED       (-6)
#define HC_ERR_OVERFLOW        (-7)

/* ---- Static state & buffers ---- */

static DWORD g_freq[HC_MAX_SYMBOLS];
static BYTE  g_lengths[HC_MAX_SYMBOLS];
static DWORD g_codes_msb[HC_MAX_SYMBOLS];
static DWORD g_codes_lsb[HC_MAX_SYMBOLS];
static DWORD g_bl_count[HC_MAX_BITS + 1u];
static DWORD g_first_code_msb[HC_MAX_BITS + 1u];
static DWORD g_first_sym_idx[HC_MAX_BITS + 1u];
static WORD  g_sorted_syms[HC_MAX_SYMBOLS];

static DWORD g_lut_lsb[HC_MAX_LUT_ENTRIES];
static DWORD g_lut_msb[HC_MAX_LUT_ENTRIES];

static BYTE  g_io_buf[HC_IO_BUF_CAP];
static WORD  g_sym_buf[HC_SYM_BUF_CAP];

static DWORD g_num_symbols = 0u;
static DWORD g_max_bits = 0u;
static DWORD g_lut_bits_lsb = 0u;
static DWORD g_lut_bits_msb = 0u;
static QWORD g_last_kraft_sum = 0u;
static QWORD g_last_kraft_limit = 0u;
static LONG  g_last_kraft_status = HC_KRAFT_INCOMPLETE;
static DWORD g_last_bit_count = 0u;
static DWORD g_last_bits_consumed = 0u;

/* Static workspace for Huffman tree building */
typedef struct {
    QWORD freq;
    WORD  sym;      /* 0..256 for leaves, 0xFFFF for internal nodes */
    WORD  left;
    WORD  right;
    WORD  depth;
} HcNode;

static HcNode g_nodes[HC_MAX_NODES];
static WORD   g_heap[HC_MAX_SYMBOLS];
static WORD   g_dfs_node[HC_MAX_NODES];
static WORD   g_dfs_depth[HC_MAX_NODES];
static WORD   g_active_syms[HC_MAX_SYMBOLS];
static QWORD  g_active_freq[HC_MAX_SYMBOLS];

/* ---- Freestanding memory helpers (volatile to prevent memcpy/memset lowering) ---- */

INTERNAL void hc_zero_u32(DWORD *dst, DWORD count) {
    volatile DWORD *vd = (volatile DWORD *)dst;
    DWORD i;
    for (i = 0u; i < count; i++) {
        vd[i] = 0u;
    }
}

INTERNAL void hc_zero_u8(BYTE *dst, DWORD count) {
    volatile BYTE *vd = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < count; i++) {
        vd[i] = 0u;
    }
}

INTERNAL DWORD hc_reverse_bits(DWORD code, DWORD len) {
    DWORD res = 0u;
    DWORD i;
    for (i = 0u; i < len; i++) {
        res = (res << 1u) | (code & 1u);
        code >>= 1u;
    }
    return res;
}

/* ---- Min-heap comparator & operations ---- */

INTERNAL int hc_node_less(WORD a, WORD b) {
    if (g_nodes[a].freq != g_nodes[b].freq) {
        return g_nodes[a].freq < g_nodes[b].freq;
    }
    if (g_nodes[a].sym != g_nodes[b].sym) {
        return g_nodes[a].sym < g_nodes[b].sym;
    }
    return a < b;
}

INTERNAL void hc_heap_push(WORD *heap_size, WORD node_idx) {
    WORD pos = *heap_size;
    g_heap[pos] = node_idx;
    (*heap_size)++;
    while (pos > 0u) {
        WORD parent = (WORD)((pos - 1u) >> 1u);
        if (hc_node_less(g_heap[pos], g_heap[parent])) {
            WORD tmp = g_heap[pos];
            g_heap[pos] = g_heap[parent];
            g_heap[parent] = tmp;
            pos = parent;
        } else {
            break;
        }
    }
}

INTERNAL WORD hc_heap_pop(WORD *heap_size) {
    WORD top = g_heap[0];
    WORD sz = (WORD)(*heap_size - 1u);
    WORD pos = 0u;
    *heap_size = sz;
    if (sz == 0u) {
        return top;
    }
    g_heap[0] = g_heap[sz];
    for (;;) {
        WORD left = (WORD)((pos << 1u) + 1u);
        WORD right = (WORD)(left + 1u);
        WORD smallest = pos;
        if (left < sz && hc_node_less(g_heap[left], g_heap[smallest])) {
            smallest = left;
        }
        if (right < sz && hc_node_less(g_heap[right], g_heap[smallest])) {
            smallest = right;
        }
        if (smallest != pos) {
            WORD tmp = g_heap[pos];
            g_heap[pos] = g_heap[smallest];
            g_heap[smallest] = tmp;
            pos = smallest;
        } else {
            break;
        }
    }
    return top;
}

/* ---- Version & static buffer accessors ---- */

WASM_EXPORT DWORD hc_version(void) {
    return HC_VERSION;
}

WASM_EXPORT DWORD *hc_get_freq_buf(void) {
    return g_freq;
}

WASM_EXPORT BYTE *hc_get_len_buf(void) {
    return g_lengths;
}

WASM_EXPORT DWORD *hc_get_codes_msb_buf(void) {
    return g_codes_msb;
}

WASM_EXPORT DWORD *hc_get_codes_lsb_buf(void) {
    return g_codes_lsb;
}

WASM_EXPORT DWORD *hc_get_bl_count_buf(void) {
    return g_bl_count;
}

WASM_EXPORT DWORD *hc_get_lut_lsb_buf(void) {
    return g_lut_lsb;
}

WASM_EXPORT DWORD *hc_get_lut_msb_buf(void) {
    return g_lut_msb;
}

WASM_EXPORT BYTE *hc_get_io_buf(void) {
    return g_io_buf;
}

WASM_EXPORT WORD *hc_get_sym_buf(void) {
    return g_sym_buf;
}

WASM_EXPORT DWORD hc_get_num_symbols(void) {
    return g_num_symbols;
}

WASM_EXPORT DWORD hc_get_max_bits(void) {
    return g_max_bits;
}

WASM_EXPORT QWORD hc_get_kraft_sum(void) {
    return g_last_kraft_sum;
}

WASM_EXPORT QWORD hc_get_kraft_limit(void) {
    return g_last_kraft_limit;
}

WASM_EXPORT LONG hc_get_kraft_status(void) {
    return g_last_kraft_status;
}

WASM_EXPORT DWORD hc_get_last_bit_count(void) {
    return g_last_bit_count;
}

WASM_EXPORT DWORD hc_get_last_bits_consumed(void) {
    return g_last_bits_consumed;
}

WASM_EXPORT DWORD hc_get_code_msb(DWORD sym) {
    if (sym >= HC_MAX_SYMBOLS) {
        return 0u;
    }
    return g_codes_msb[sym];
}

WASM_EXPORT DWORD hc_get_code_lsb(DWORD sym) {
    if (sym >= HC_MAX_SYMBOLS) {
        return 0u;
    }
    return g_codes_lsb[sym];
}

WASM_EXPORT BYTE hc_get_code_len(DWORD sym) {
    if (sym >= HC_MAX_SYMBOLS) {
        return 0u;
    }
    return g_lengths[sym];
}

/* ---- Kraft inequality validator ---- */

WASM_EXPORT LONG hc_validate_kraft(const BYTE *lengths, DWORD num_symbols, DWORD max_bits) {
    DWORD i;
    DWORD bits;
    QWORD limit;
    QWORD sum = 0u;

    if (lengths == NULL || num_symbols > HC_MAX_SYMBOLS || max_bits == 0u || max_bits > HC_MAX_BITS) {
        g_last_kraft_sum = 0u;
        g_last_kraft_limit = 0u;
        g_last_kraft_status = HC_ERR_BAD_ARG;
        return HC_ERR_BAD_ARG;
    }

    hc_zero_u32(g_bl_count, HC_MAX_BITS + 1u);

    for (i = 0u; i < num_symbols; i++) {
        BYTE len = lengths[i];
        if (len > max_bits) {
            g_last_kraft_sum = 0u;
            g_last_kraft_limit = (1ULL << max_bits);
            g_last_kraft_status = HC_ERR_BAD_LEN;
            return HC_ERR_BAD_LEN;
        }
        if (len != 0u) {
            g_bl_count[len]++;
        }
    }

    limit = 1ULL << max_bits;
    for (bits = 1u; bits <= max_bits; bits++) {
        if (g_bl_count[bits] != 0u) {
            sum += ((QWORD)g_bl_count[bits]) << (max_bits - bits);
        }
    }

    g_last_kraft_sum = sum;
    g_last_kraft_limit = limit;

    if (sum > limit) {
        g_last_kraft_status = HC_KRAFT_OVERSUB;
        return HC_KRAFT_OVERSUB;
    }
    if (sum == limit) {
        g_last_kraft_status = HC_KRAFT_COMPLETE;
        return HC_KRAFT_COMPLETE;
    }
    g_last_kraft_status = HC_KRAFT_INCOMPLETE;
    return HC_KRAFT_INCOMPLETE;
}

/* ---- Canonical codeword generator (RFC 1951 Section 3.2.2) ---- */

WASM_EXPORT LONG hc_build_canonical(const BYTE *lengths, DWORD num_symbols, DWORD max_bits) {
    LONG status;
    DWORD bits;
    DWORD code;
    DWORD i;
    DWORD total;
    DWORD next_code[HC_MAX_BITS + 1u];
    DWORD next_sym[HC_MAX_BITS + 1u];

    status = hc_validate_kraft(lengths, num_symbols, max_bits);
    if (status < 0) {
        return status;
    }

    hc_zero_u32(g_codes_msb, HC_MAX_SYMBOLS);
    hc_zero_u32(g_codes_lsb, HC_MAX_SYMBOLS);
    hc_zero_u32(g_first_code_msb, HC_MAX_BITS + 1u);
    hc_zero_u32(g_first_sym_idx, HC_MAX_BITS + 1u);

    if (lengths != g_lengths) {
        for (i = 0u; i < num_symbols; i++) {
            g_lengths[i] = lengths[i];
        }
        for (i = num_symbols; i < HC_MAX_SYMBOLS; i++) {
            g_lengths[i] = 0u;
        }
    }

    g_bl_count[0] = 0u;
    code = 0u;
    total = 0u;
    next_code[0] = 0u;
    next_sym[0] = 0u;

    for (bits = 1u; bits <= max_bits; bits++) {
        code = (code + g_bl_count[bits - 1u]) << 1u;
        next_code[bits] = code;
        g_first_code_msb[bits] = code;
        g_first_sym_idx[bits] = total;
        next_sym[bits] = total;
        total += g_bl_count[bits];
    }

    for (i = 0u; i < num_symbols; i++) {
        BYTE len = g_lengths[i];
        if (len != 0u) {
            DWORD c_msb = next_code[len]++;
            DWORD idx = next_sym[len]++;
            g_codes_msb[i] = c_msb;
            g_codes_lsb[i] = hc_reverse_bits(c_msb, len);
            g_sorted_syms[idx] = (WORD)i;
        }
    }

    g_num_symbols = num_symbols;
    g_max_bits = max_bits;
    g_lut_bits_lsb = 0u;
    g_lut_bits_msb = 0u;

    return status;
}

/* ---- Frequency-to-codelength Huffman builder (static heap, length-limited) ---- */

WASM_EXPORT LONG hc_build_from_freq(const DWORD *freq, DWORD num_symbols, DWORD max_bits) {
    DWORD i;
    DWORD active = 0u;
    DWORD node_count = 0u;
    WORD  heap_size = 0u;
    DWORD sp;
    QWORD limit;
    QWORD kraft;
    DWORD bits;
    DWORD pos;

    if (freq == NULL || num_symbols > HC_MAX_SYMBOLS || max_bits == 0u || max_bits > HC_MAX_BITS) {
        return HC_ERR_BAD_ARG;
    }

    hc_zero_u8(g_lengths, HC_MAX_SYMBOLS);
    hc_zero_u32(g_bl_count, HC_MAX_BITS + 1u);

    for (i = 0u; i < num_symbols; i++) {
        if (freq[i] != 0u) {
            g_active_syms[active] = (WORD)i;
            g_active_freq[active] = (QWORD)freq[i];
            active++;
        }
    }

    if (active == 0u) {
        return hc_build_canonical(g_lengths, num_symbols, max_bits);
    }

    if (active > (1u << max_bits)) {
        return HC_ERR_CAPACITY;
    }

    if (active == 1u) {
        g_lengths[g_active_syms[0]] = 1u;
        return hc_build_canonical(g_lengths, num_symbols, max_bits);
    }

    /* Create leaf nodes and push into static min-heap */
    for (i = 0u; i < active; i++) {
        WORD idx = (WORD)node_count++;
        g_nodes[idx].freq = g_active_freq[i];
        g_nodes[idx].sym = g_active_syms[i];
        g_nodes[idx].left = 0xFFFFu;
        g_nodes[idx].right = 0xFFFFu;
        g_nodes[idx].depth = 0u;
        hc_heap_push(&heap_size, idx);
    }

    /* Merge two smallest nodes until a single root remains */
    while (heap_size > 1u) {
        WORD a = hc_heap_pop(&heap_size);
        WORD b = hc_heap_pop(&heap_size);
        WORD parent = (WORD)node_count++;
        g_nodes[parent].freq = g_nodes[a].freq + g_nodes[b].freq;
        g_nodes[parent].sym = 0xFFFFu;
        g_nodes[parent].left = a;
        g_nodes[parent].right = b;
        g_nodes[parent].depth = 0u;
        hc_heap_push(&heap_size, parent);
    }

    /* Iterative DFS to compute exact leaf depths */
    sp = 0u;
    g_dfs_node[sp] = hc_heap_pop(&heap_size);
    g_dfs_depth[sp] = 0u;
    sp++;

    while (sp > 0u) {
        WORD n;
        WORD d;
        sp--;
        n = g_dfs_node[sp];
        d = g_dfs_depth[sp];
        if (g_nodes[n].left == 0xFFFFu && g_nodes[n].right == 0xFFFFu) {
            DWORD len = (d == 0u) ? 1u : (DWORD)d;
            if (len > max_bits) {
                len = max_bits;
            }
            g_bl_count[len]++;
        } else {
            if (g_nodes[n].right != 0xFFFFu) {
                g_dfs_node[sp] = g_nodes[n].right;
                g_dfs_depth[sp] = (WORD)(d + 1u);
                sp++;
            }
            if (g_nodes[n].left != 0xFFFFu) {
                g_dfs_node[sp] = g_nodes[n].left;
                g_dfs_depth[sp] = (WORD)(d + 1u);
                sp++;
            }
        }
    }

    /* Kraft-preserving redistribution when any leaf exceeded max_bits */
    limit = 1ULL << max_bits;
    kraft = 0u;
    for (bits = 1u; bits <= max_bits; bits++) {
        kraft += ((QWORD)g_bl_count[bits]) << (max_bits - bits);
    }

    while (kraft > limit) {
        bits = max_bits - 1u;
        while (bits > 0u && g_bl_count[bits] == 0u) {
            bits--;
        }
        if (bits == 0u) {
            return HC_ERR_CAPACITY;
        }
        if (g_bl_count[max_bits] > 0u) {
            g_bl_count[bits]--;
            g_bl_count[bits + 1u] += 2u;
            g_bl_count[max_bits]--;
            kraft -= 1u;
        } else {
            g_bl_count[bits]--;
            g_bl_count[bits + 1u]++;
            kraft -= (1ULL << (max_bits - bits - 1u));
        }
    }

    /* Sort active symbols by descending frequency, ties by ascending symbol id */
    for (i = 1u; i < active; i++) {
        WORD s = g_active_syms[i];
        QWORD f = g_active_freq[i];
        DWORD j = i;
        while (j > 0u &&
               (g_active_freq[j - 1u] < f ||
                (g_active_freq[j - 1u] == f && g_active_syms[j - 1u] > s))) {
            g_active_syms[j] = g_active_syms[j - 1u];
            g_active_freq[j] = g_active_freq[j - 1u];
            j--;
        }
        g_active_syms[j] = s;
        g_active_freq[j] = f;
    }

    /* Assign shortest lengths to highest-frequency symbols */
    pos = 0u;
    for (bits = 1u; bits <= max_bits; bits++) {
        DWORD cnt = g_bl_count[bits];
        DWORD k;
        for (k = 0u; k < cnt; k++) {
            g_lengths[g_active_syms[pos++]] = (BYTE)bits;
        }
    }

    return hc_build_canonical(g_lengths, num_symbols, max_bits);
}

/* ---- Fast root lookup table builder ---- */

WASM_EXPORT LONG hc_build_lut(DWORD lut_bits, DWORD bit_order) {
    DWORD size;
    DWORD i;
    DWORD *lut;

    if (lut_bits == 0u || lut_bits > HC_MAX_LUT_BITS) {
        return HC_ERR_BAD_ARG;
    }
    if (bit_order != HC_ORDER_LSB && bit_order != HC_ORDER_MSB) {
        return HC_ERR_BAD_ARG;
    }
    if (g_num_symbols == 0u || g_max_bits == 0u) {
        return HC_ERR_BAD_ARG;
    }

    size = 1u << lut_bits;
    lut = (bit_order == HC_ORDER_LSB) ? g_lut_lsb : g_lut_msb;
    hc_zero_u32(lut, size);

    for (i = 0u; i < g_num_symbols; i++) {
        BYTE len = g_lengths[i];
        if (len == 0u) {
            continue;
        }
        if (len <= lut_bits) {
            DWORD entry = (i & HC_LUT_SYM_MASK)
                        | (((DWORD)len) << HC_LUT_LEN_SHIFT)
                        | HC_LUT_FLAG_VALID;
            if (bit_order == HC_ORDER_LSB) {
                DWORD step = 1u << len;
                DWORD idx;
                for (idx = g_codes_lsb[i]; idx < size; idx += step) {
                    lut[idx] = entry;
                }
            } else {
                DWORD shift = lut_bits - len;
                DWORD start = g_codes_msb[i] << shift;
                DWORD span = 1u << shift;
                DWORD k;
                for (k = 0u; k < span; k++) {
                    lut[start + k] = entry;
                }
            }
        } else {
            /* Mark the lut_bits prefix as needing slow canonical fallback */
            DWORD prefix;
            if (bit_order == HC_ORDER_LSB) {
                prefix = g_codes_lsb[i] & (size - 1u);
            } else {
                prefix = g_codes_msb[i] >> (len - lut_bits);
            }
            if ((lut[prefix] & HC_LUT_FLAG_VALID) == 0u) {
                lut[prefix] = HC_LUT_FLAG_LONG;
            }
        }
    }

    if (bit_order == HC_ORDER_LSB) {
        g_lut_bits_lsb = lut_bits;
    } else {
        g_lut_bits_msb = lut_bits;
    }

    return (LONG)size;
}

/* ---- Bitstream encoders ---- */

WASM_EXPORT LONG hc_encode_lsb(const WORD *syms, DWORD sym_count, BYTE *out, DWORD out_cap) {
    DWORD i;
    QWORD acc = 0u;
    DWORD nbits = 0u;
    DWORD out_pos = 0u;
    DWORD total_bits = 0u;

    if ((sym_count != 0u && syms == NULL) || out == NULL) {
        return HC_ERR_BAD_ARG;
    }

    for (i = 0u; i < sym_count; i++) {
        WORD s = syms[i];
        BYTE len;
        if (s >= g_num_symbols) {
            return HC_ERR_BAD_CODE;
        }
        len = g_lengths[s];
        if (len == 0u) {
            return HC_ERR_BAD_CODE;
        }
        acc |= ((QWORD)g_codes_lsb[s]) << nbits;
        nbits += len;
        total_bits += len;
        while (nbits >= 8u) {
            if (out_pos >= out_cap) {
                return HC_ERR_OVERFLOW;
            }
            out[out_pos++] = (BYTE)(acc & 0xFFu);
            acc >>= 8u;
            nbits -= 8u;
        }
    }

    if (nbits > 0u) {
        if (out_pos >= out_cap) {
            return HC_ERR_OVERFLOW;
        }
        out[out_pos++] = (BYTE)(acc & 0xFFu);
    }

    g_last_bit_count = total_bits;
    return (LONG)out_pos;
}

WASM_EXPORT LONG hc_encode_msb(const WORD *syms, DWORD sym_count, BYTE *out, DWORD out_cap) {
    DWORD i;
    QWORD acc = 0u;
    DWORD nbits = 0u;
    DWORD out_pos = 0u;
    DWORD total_bits = 0u;

    if ((sym_count != 0u && syms == NULL) || out == NULL) {
        return HC_ERR_BAD_ARG;
    }

    for (i = 0u; i < sym_count; i++) {
        WORD s = syms[i];
        BYTE len;
        if (s >= g_num_symbols) {
            return HC_ERR_BAD_CODE;
        }
        len = g_lengths[s];
        if (len == 0u) {
            return HC_ERR_BAD_CODE;
        }
        acc = (acc << len) | (QWORD)g_codes_msb[s];
        nbits += len;
        total_bits += len;
        while (nbits >= 8u) {
            if (out_pos >= out_cap) {
                return HC_ERR_OVERFLOW;
            }
            nbits -= 8u;
            out[out_pos++] = (BYTE)((acc >> nbits) & 0xFFu);
        }
    }

    if (nbits > 0u) {
        if (out_pos >= out_cap) {
            return HC_ERR_OVERFLOW;
        }
        out[out_pos++] = (BYTE)((acc << (8u - nbits)) & 0xFFu);
    }

    g_last_bit_count = total_bits;
    return (LONG)out_pos;
}

/* ---- Bitstream decoders (LUT fast path + canonical fallback) ---- */

WASM_EXPORT LONG hc_decode_lsb(const BYTE *in, DWORD in_len, DWORD total_bits, WORD *out_syms, DWORD out_cap) {
    DWORD byte_pos = 0u;
    QWORD acc = 0u;
    DWORD nbits = 0u;
    DWORD bits_consumed = 0u;
    DWORD out_pos = 0u;
    DWORD lut_bits = g_lut_bits_lsb;
    DWORD lut_mask = (lut_bits != 0u) ? ((1u << lut_bits) - 1u) : 0u;

    if ((in_len != 0u && in == NULL) || out_syms == NULL) {
        return HC_ERR_BAD_ARG;
    }
    if (total_bits > in_len * 8u) {
        return HC_ERR_TRUNCATED;
    }

    while (bits_consumed < total_bits) {
        DWORD rem = total_bits - bits_consumed;
        DWORD sym = 0u;
        DWORD len = 0u;
        int   found = 0;

        while (nbits < HC_MAX_BITS && byte_pos < in_len) {
            acc |= ((QWORD)in[byte_pos++]) << nbits;
            nbits += 8u;
        }

        if (lut_bits != 0u) {
            DWORD entry = g_lut_lsb[acc & lut_mask];
            if ((entry & HC_LUT_FLAG_VALID) != 0u) {
                DWORD elen = (entry & HC_LUT_LEN_MASK) >> HC_LUT_LEN_SHIFT;
                if (elen <= rem && elen <= nbits) {
                    sym = entry & HC_LUT_SYM_MASK;
                    len = elen;
                    found = 1;
                } else {
                    return HC_ERR_TRUNCATED;
                }
            }
        }

        if (!found) {
            DWORD code_msb = 0u;
            DWORD l;
            for (l = 1u; l <= g_max_bits; l++) {
                if (l > rem || l > nbits) {
                    return HC_ERR_TRUNCATED;
                }
                code_msb = (code_msb << 1u) | (DWORD)((acc >> (l - 1u)) & 1u);
                if (g_bl_count[l] != 0u && code_msb >= g_first_code_msb[l]) {
                    DWORD offset = code_msb - g_first_code_msb[l];
                    if (offset < g_bl_count[l]) {
                        sym = g_sorted_syms[g_first_sym_idx[l] + offset];
                        len = l;
                        found = 1;
                        break;
                    }
                }
            }
        }

        if (!found) {
            return HC_ERR_BAD_CODE;
        }
        if (out_pos >= out_cap) {
            return HC_ERR_OVERFLOW;
        }

        out_syms[out_pos++] = (WORD)sym;
        acc >>= len;
        nbits -= len;
        bits_consumed += len;
    }

    g_last_bits_consumed = bits_consumed;
    return (LONG)out_pos;
}

WASM_EXPORT LONG hc_decode_msb(const BYTE *in, DWORD in_len, DWORD total_bits, WORD *out_syms, DWORD out_cap) {
    DWORD byte_pos = 0u;
    QWORD acc = 0u;
    DWORD nbits = 0u;
    DWORD bits_consumed = 0u;
    DWORD out_pos = 0u;
    DWORD lut_bits = g_lut_bits_msb;
    DWORD lut_mask = (lut_bits != 0u) ? ((1u << lut_bits) - 1u) : 0u;

    if ((in_len != 0u && in == NULL) || out_syms == NULL) {
        return HC_ERR_BAD_ARG;
    }
    if (total_bits > in_len * 8u) {
        return HC_ERR_TRUNCATED;
    }

    while (bits_consumed < total_bits) {
        DWORD rem = total_bits - bits_consumed;
        DWORD sym = 0u;
        DWORD len = 0u;
        int   found = 0;

        while (nbits < HC_MAX_BITS && byte_pos < in_len) {
            acc = (acc << 8u) | (QWORD)in[byte_pos++];
            nbits += 8u;
        }

        if (lut_bits != 0u) {
            DWORD peek;
            DWORD entry;
            if (nbits >= lut_bits) {
                peek = (DWORD)((acc >> (nbits - lut_bits)) & lut_mask);
            } else {
                peek = (DWORD)((acc << (lut_bits - nbits)) & lut_mask);
            }
            entry = g_lut_msb[peek];
            if ((entry & HC_LUT_FLAG_VALID) != 0u) {
                DWORD elen = (entry & HC_LUT_LEN_MASK) >> HC_LUT_LEN_SHIFT;
                if (elen <= rem && elen <= nbits) {
                    sym = entry & HC_LUT_SYM_MASK;
                    len = elen;
                    found = 1;
                } else {
                    return HC_ERR_TRUNCATED;
                }
            }
        }

        if (!found) {
            DWORD code_msb = 0u;
            DWORD l;
            for (l = 1u; l <= g_max_bits; l++) {
                if (l > rem || l > nbits) {
                    return HC_ERR_TRUNCATED;
                }
                code_msb = (code_msb << 1u) | (DWORD)((acc >> (nbits - l)) & 1u);
                if (g_bl_count[l] != 0u && code_msb >= g_first_code_msb[l]) {
                    DWORD offset = code_msb - g_first_code_msb[l];
                    if (offset < g_bl_count[l]) {
                        sym = g_sorted_syms[g_first_sym_idx[l] + offset];
                        len = l;
                        found = 1;
                        break;
                    }
                }
            }
        }

        if (!found) {
            return HC_ERR_BAD_CODE;
        }
        if (out_pos >= out_cap) {
            return HC_ERR_OVERFLOW;
        }

        out_syms[out_pos++] = (WORD)sym;
        nbits -= len;
        if (nbits == 0u) {
            acc = 0u;
        } else {
            acc &= ((1ULL << nbits) - 1ULL);
        }
        bits_consumed += len;
    }

    g_last_bits_consumed = bits_consumed;
    return (LONG)out_pos;
}

/* ---- Convenience static-buffer wrappers ---- */

WASM_EXPORT LONG hc_encode_lsb_static(DWORD sym_count) {
    if (sym_count > HC_SYM_BUF_CAP) {
        return HC_ERR_OVERFLOW;
    }
    return hc_encode_lsb(g_sym_buf, sym_count, g_io_buf, HC_IO_BUF_CAP);
}

WASM_EXPORT LONG hc_encode_msb_static(DWORD sym_count) {
    if (sym_count > HC_SYM_BUF_CAP) {
        return HC_ERR_OVERFLOW;
    }
    return hc_encode_msb(g_sym_buf, sym_count, g_io_buf, HC_IO_BUF_CAP);
}

WASM_EXPORT LONG hc_decode_lsb_static(DWORD in_len, DWORD total_bits) {
    if (in_len > HC_IO_BUF_CAP) {
        return HC_ERR_OVERFLOW;
    }
    return hc_decode_lsb(g_io_buf, in_len, total_bits, g_sym_buf, HC_SYM_BUF_CAP);
}

WASM_EXPORT LONG hc_decode_msb_static(DWORD in_len, DWORD total_bits) {
    if (in_len > HC_IO_BUF_CAP) {
        return HC_ERR_OVERFLOW;
    }
    return hc_decode_msb(g_io_buf, in_len, total_bits, g_sym_buf, HC_SYM_BUF_CAP);
}

WASM_EXPORT DWORD hc_bit_reverse(DWORD code, DWORD len) {
    if (len > 32u) {
        return 0u;
    }
    return hc_reverse_bits(code, len);
}
