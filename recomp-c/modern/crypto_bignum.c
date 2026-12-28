/*
 * Standalone freestanding wasm32 multi-precision big-integer modular arithmetic core.
 *
 * Backing libraries:
 *   - bcrypt.dll   (RSA-2048/4096, Diffie-Hellman key agreement)
 *   - crypt32.dll  (X.509 certificate RSA signature verification)
 *   - schannel.dll (TLS RSA/DH key exchange and signature verification)
 *
 * Specifications:
 *   - RFC 8017: PKCS #1 v2.2 (OS2IP, I2OSP big-endian integer conversions)
 *   - Knuth TAOCP Vol. 2, 4.3.1: Algorithm D (multi-precision division)
 *   - Montgomery modular multiplication and reduction (base 2^32)
 *   - Constant-time Montgomery ladder modular exponentiation
 *   - Stein's binary GCD and unsigned extended Euclidean modular inverse
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Large buffers are static (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports (-fno-builtin + volatile loops).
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

/* ---- Constants ---- */

#define BN_VERSION       0x00010000u

#define BN_MAX_BITS      4096u
#define BN_MAX_BYTES     512u
#define BN_MAX_LIMBS     128u    /* 128 * 32 = 4096 bits */
#define BN_WORK_LIMBS    260u    /* headroom for 8192-bit intermediates */
#define BN_NUM_SLOTS     16u
#define BN_IO_CAP        1024u

/* ---- Status / error codes ---- */

#define BN_OK              0
#define BN_ERR_INVALID    -1
#define BN_ERR_OVERFLOW   -2
#define BN_ERR_BUF_SMALL  -3
#define BN_ERR_DIV_ZERO   -4
#define BN_ERR_EVEN_MOD   -5
#define BN_ERR_NO_INVERSE -6
#define BN_ERR_BAD_SLOT   -7

/* ---- Static state (kept off the 64 KiB wasm32 stack) ---- */

static DWORD g_slots[BN_NUM_SLOTS][BN_MAX_LIMBS];
static BYTE  g_io_buf[BN_IO_CAP];
static LONG  g_last_error = BN_OK;

/* Scratch buffers for arithmetic kernels */
static DWORD g_tmp_a[BN_WORK_LIMBS];
static DWORD g_tmp_b[BN_WORK_LIMBS];
static DWORD g_tmp_c[BN_WORK_LIMBS];
static DWORD g_tmp_d[BN_WORK_LIMBS];
static DWORD g_div_u[BN_WORK_LIMBS + 4u];
static DWORD g_div_v[BN_WORK_LIMBS + 4u];
static DWORD g_div_q[BN_WORK_LIMBS + 4u];
static DWORD g_div_r[BN_WORK_LIMBS + 4u];

static DWORD g_mont_r0[BN_MAX_LIMBS];
static DWORD g_mont_r1[BN_MAX_LIMBS];
static DWORD g_mont_base[BN_MAX_LIMBS];
static DWORD g_mont_r2[BN_MAX_LIMBS];
static DWORD g_mont_one[BN_MAX_LIMBS];
static DWORD g_mont_m[BN_MAX_LIMBS];
static DWORD g_mont_t[BN_WORK_LIMBS];
static DWORD g_mont_w[BN_WORK_LIMBS];
static DWORD g_mont_sub[BN_MAX_LIMBS];
static DWORD g_mont_exp[BN_MAX_LIMBS];

static DWORD g_gcd_u[BN_MAX_LIMBS];
static DWORD g_gcd_v[BN_MAX_LIMBS];

static DWORD g_inv_r0[BN_MAX_LIMBS];
static DWORD g_inv_r1[BN_MAX_LIMBS];
static DWORD g_inv_r2[BN_MAX_LIMBS];
static DWORD g_inv_t0[BN_MAX_LIMBS];
static DWORD g_inv_t1[BN_MAX_LIMBS];
static DWORD g_inv_q[BN_MAX_LIMBS];
static DWORD g_inv_qt[BN_WORK_LIMBS];
static DWORD g_inv_qt_mod[BN_MAX_LIMBS];
static DWORD g_inv_m[BN_MAX_LIMBS];

static DWORD g_api_a[BN_MAX_LIMBS];
static DWORD g_api_b[BN_MAX_LIMBS];
static DWORD g_api_m[BN_MAX_LIMBS];
static DWORD g_api_out[BN_MAX_LIMBS];

/* ---- Freestanding memory helpers (no libc imports) ---- */

INTERNAL void bn_zero_bytes(BYTE *dst, DWORD len) {
    volatile BYTE *vd = dst;
    DWORD i;
    for (i = 0; i < len; ++i) {
        vd[i] = 0u;
    }
}

INTERNAL void bn_copy_bytes(BYTE *dst, const BYTE *src, DWORD len) {
    volatile BYTE *vd = dst;
    DWORD i;
    for (i = 0; i < len; ++i) {
        vd[i] = src[i];
    }
}

INTERNAL void bn_zero_u32(DWORD *dst, DWORD n) {
    volatile DWORD *vd = dst;
    DWORD i;
    for (i = 0; i < n; ++i) {
        vd[i] = 0u;
    }
}

INTERNAL void bn_copy_u32(DWORD *dst, const DWORD *src, DWORD n) {
    volatile DWORD *vd = dst;
    DWORD i;
    for (i = 0; i < n; ++i) {
        vd[i] = src[i];
    }
}

INTERNAL LONG bn_set_err(LONG err) {
    g_last_error = err;
    return err;
}

INTERNAL int bn_valid_slot(DWORD slot) {
    return slot < BN_NUM_SLOTS;
}

/* ---- Core limb-level helpers ---- */

INTERNAL DWORD bn_clz32(DWORD x) {
    DWORD n = 0u;
    if (x == 0u) return 32u;
    if ((x & 0xFFFF0000u) == 0u) { n += 16u; x <<= 16u; }
    if ((x & 0xFF000000u) == 0u) { n += 8u;  x <<= 8u;  }
    if ((x & 0xF0000000u) == 0u) { n += 4u;  x <<= 4u;  }
    if ((x & 0xC0000000u) == 0u) { n += 2u;  x <<= 2u;  }
    if ((x & 0x80000000u) == 0u) { n += 1u; }
    return n;
}

INTERNAL DWORD bn_ctz32(DWORD x) {
    DWORD n = 0u;
    if (x == 0u) return 32u;
    if ((x & 0x0000FFFFu) == 0u) { n += 16u; x >>= 16u; }
    if ((x & 0x000000FFu) == 0u) { n += 8u;  x >>= 8u;  }
    if ((x & 0x0000000Fu) == 0u) { n += 4u;  x >>= 4u;  }
    if ((x & 0x00000003u) == 0u) { n += 2u;  x >>= 2u;  }
    if ((x & 0x00000001u) == 0u) { n += 1u; }
    return n;
}

INTERNAL DWORD bn_raw_active_limbs(const DWORD *a, DWORD n) {
    while (n > 0u && a[n - 1u] == 0u) {
        --n;
    }
    return n;
}

INTERNAL DWORD bn_raw_bit_length(const DWORD *a, DWORD n) {
    DWORD len = bn_raw_active_limbs(a, n);
    if (len == 0u) return 0u;
    return (len - 1u) * 32u + (32u - bn_clz32(a[len - 1u]));
}

INTERNAL int bn_raw_is_zero(const DWORD *a, DWORD n) {
    DWORD acc = 0u;
    DWORD i;
    for (i = 0; i < n; ++i) {
        acc |= a[i];
    }
    return acc == 0u ? 1 : 0;
}

INTERNAL int bn_raw_is_one(const DWORD *a, DWORD n) {
    DWORD acc;
    DWORD i;
    if (n == 0u) return 0;
    acc = a[0] ^ 1u;
    for (i = 1u; i < n; ++i) {
        acc |= a[i];
    }
    return acc == 0u ? 1 : 0;
}

INTERNAL int bn_raw_cmp(const DWORD *a, const DWORD *b, DWORD n) {
    DWORD i;
    for (i = n; i > 0u; --i) {
        DWORD av = a[i - 1u];
        DWORD bv = b[i - 1u];
        if (av != bv) {
            return av < bv ? -1 : 1;
        }
    }
    return 0;
}

INTERNAL int bn_raw_ct_cmp(const DWORD *a, const DWORD *b, DWORD n) {
    DWORD gt = 0u;
    DWORD lt = 0u;
    DWORD i;
    for (i = n; i > 0u; --i) {
        DWORD av = a[i - 1u];
        DWORD bv = b[i - 1u];
        DWORD eq_so_far = ~(gt | lt) & 1u;
        DWORD is_gt = (DWORD)(av > bv);
        DWORD is_lt = (DWORD)(av < bv);
        gt |= eq_so_far & is_gt;
        lt |= eq_so_far & is_lt;
    }
    return (int)gt - (int)lt;
}

INTERNAL int bn_raw_ct_eq(const DWORD *a, const DWORD *b, DWORD n) {
    DWORD diff = 0u;
    DWORD i;
    for (i = 0; i < n; ++i) {
        diff |= a[i] ^ b[i];
    }
    return diff == 0u ? 1 : 0;
}

INTERNAL void bn_raw_ct_select(DWORD *dst, const DWORD *a, const DWORD *b, DWORD n, DWORD cond) {
    DWORD mask = 0u - (cond != 0u ? 1u : 0u);
    DWORD i;
    for (i = 0; i < n; ++i) {
        dst[i] = (a[i] & mask) | (b[i] & ~mask);
    }
}

INTERNAL void bn_raw_ct_cswap(DWORD *a, DWORD *b, DWORD n, DWORD swap) {
    DWORD mask = 0u - (swap & 1u);
    DWORD i;
    for (i = 0; i < n; ++i) {
        DWORD t = (a[i] ^ b[i]) & mask;
        a[i] ^= t;
        b[i] ^= t;
    }
}

/* ---- RFC 8017 OS2IP / I2OSP ---- */

INTERNAL LONG bn_raw_os2ip(DWORD *dst, DWORD dst_limbs, const BYTE *in, DWORD in_len) {
    DWORD i;
    DWORD start = 0u;
    DWORD sig_len;

    if (dst == NULL) return BN_ERR_INVALID;
    if (in_len > 0u && in == NULL) return BN_ERR_INVALID;

    bn_zero_u32(dst, dst_limbs);
    while (start < in_len && in[start] == 0u) {
        ++start;
    }
    sig_len = in_len - start;
    if (sig_len > dst_limbs * 4u) {
        return BN_ERR_OVERFLOW;
    }

    for (i = 0; i < sig_len; ++i) {
        DWORD byte_pos = sig_len - 1u - i;
        DWORD limb_idx = i >> 2u;
        DWORD shift = (i & 3u) << 3u;
        dst[limb_idx] |= ((DWORD)in[start + byte_pos]) << shift;
    }
    return BN_OK;
}

INTERNAL LONG bn_raw_i2osp(const DWORD *src, DWORD src_limbs, BYTE *out, DWORD out_len) {
    DWORD blen;
    DWORD i;

    if (src == NULL) return BN_ERR_INVALID;
    if (out_len > 0u && out == NULL) return BN_ERR_INVALID;

    blen = (bn_raw_bit_length(src, src_limbs) + 7u) >> 3u;
    if (blen > out_len) {
        return BN_ERR_BUF_SMALL;
    }

    for (i = 0; i < out_len; ++i) {
        DWORD byte_idx = out_len - 1u - i;
        DWORD limb_idx = i >> 2u;
        DWORD shift = (i & 3u) << 3u;
        BYTE v = 0u;
        if (limb_idx < src_limbs) {
            v = (BYTE)(src[limb_idx] >> shift);
        }
        out[byte_idx] = v;
    }
    return BN_OK;
}

/* ---- Shifts ---- */

INTERNAL DWORD bn_raw_shl(DWORD *dst, const DWORD *a, DWORD n, DWORD shift) {
    DWORD limb_shift = shift >> 5u;
    DWORD bit_shift = shift & 31u;
    DWORD lost = 0u;
    DWORD i;

    if (shift == 0u) {
        if (dst != a) bn_copy_u32(dst, a, n);
        return 0u;
    }
    if (limb_shift >= n) {
        for (i = 0; i < n; ++i) lost |= a[i];
        bn_zero_u32(dst, n);
        return lost != 0u ? 1u : 0u;
    }

    for (i = n - limb_shift; i < n; ++i) {
        lost |= a[i];
    }
    if (bit_shift != 0u) {
        lost |= a[n - limb_shift - 1u] >> (32u - bit_shift);
    }

    for (i = n; i > 0u; --i) {
        DWORD idx = i - 1u;
        if (idx < limb_shift) {
            dst[idx] = 0u;
        } else {
            DWORD src_idx = idx - limb_shift;
            DWORD v = a[src_idx] << bit_shift;
            if (bit_shift != 0u && src_idx > 0u) {
                v |= a[src_idx - 1u] >> (32u - bit_shift);
            }
            dst[idx] = v;
        }
    }
    return lost != 0u ? 1u : 0u;
}

INTERNAL void bn_raw_shr(DWORD *dst, const DWORD *a, DWORD n, DWORD shift) {
    DWORD limb_shift = shift >> 5u;
    DWORD bit_shift = shift & 31u;
    DWORD i;

    if (shift == 0u) {
        if (dst != a) bn_copy_u32(dst, a, n);
        return;
    }
    if (limb_shift >= n) {
        bn_zero_u32(dst, n);
        return;
    }

    for (i = 0; i < n; ++i) {
        DWORD src_idx = i + limb_shift;
        if (src_idx >= n) {
            dst[i] = 0u;
        } else {
            DWORD v = a[src_idx] >> bit_shift;
            if (bit_shift != 0u && src_idx + 1u < n) {
                v |= a[src_idx + 1u] << (32u - bit_shift);
            }
            dst[i] = v;
        }
    }
}

/* ---- Add / Sub ---- */

INTERNAL DWORD bn_raw_add(DWORD *dst, const DWORD *a, const DWORD *b, DWORD n) {
    QWORD carry = 0u;
    DWORD i;
    for (i = 0; i < n; ++i) {
        QWORD sum = (QWORD)a[i] + (QWORD)b[i] + carry;
        dst[i] = (DWORD)sum;
        carry = sum >> 32u;
    }
    return (DWORD)carry;
}

INTERNAL DWORD bn_raw_sub(DWORD *dst, const DWORD *a, const DWORD *b, DWORD n) {
    QWORD borrow = 0u;
    DWORD i;
    for (i = 0; i < n; ++i) {
        QWORD diff = (QWORD)a[i] - (QWORD)b[i] - borrow;
        dst[i] = (DWORD)diff;
        borrow = (diff >> 63u) & 1u;
    }
    return (DWORD)borrow;
}

/* ---- Multiplication ---- */

/* Computes dst[0..an+bn-1] = a[0..an-1] * b[0..bn-1]. dst must not alias a or b. */
INTERNAL void bn_raw_mul(DWORD *dst, const DWORD *a, DWORD an, const DWORD *b, DWORD bn) {
    DWORD i, j;
    bn_zero_u32(dst, an + bn);
    for (i = 0; i < an; ++i) {
        QWORD ai = (QWORD)a[i];
        QWORD carry = 0u;
        if (ai == 0u) continue;
        for (j = 0; j < bn; ++j) {
            QWORD prod = ai * (QWORD)b[j] + (QWORD)dst[i + j] + carry;
            dst[i + j] = (DWORD)prod;
            carry = prod >> 32u;
        }
        dst[i + bn] = (DWORD)carry;
    }
}

/* ---- Division (Knuth Algorithm D, base 2^32) ---- */

/*
 * Computes q = floor(a / b), r = a mod b.
 * a has a_len limbs, b has b_len limbs.
 * q receives up to a_len limbs (may be NULL).
 * r receives up to b_len limbs (may be NULL).
 */
INTERNAL LONG bn_raw_divmod(
    DWORD *q, DWORD q_cap,
    DWORD *r, DWORD r_cap,
    const DWORD *a, DWORD a_len,
    const DWORD *b, DWORD b_len
) {
    DWORD n = bn_raw_active_limbs(b, b_len);
    DWORD m = bn_raw_active_limbs(a, a_len);
    DWORD i, j;

    if (n == 0u) return BN_ERR_DIV_ZERO;
    if (q != NULL) bn_zero_u32(q, q_cap);
    if (r != NULL) bn_zero_u32(r, r_cap);

    if (m < n) {
        if (r != NULL) {
            DWORD copy_n = m < r_cap ? m : r_cap;
            bn_copy_u32(r, a, copy_n);
        }
        return BN_OK;
    }

    /* Fast path: single-limb divisor */
    if (n == 1u) {
        DWORD d = b[0];
        QWORD rem = 0u;
        for (i = m; i > 0u; --i) {
            QWORD cur = (rem << 32u) | (QWORD)a[i - 1u];
            DWORD qd = (DWORD)(cur / (QWORD)d);
            rem = cur % (QWORD)d;
            if (q != NULL && (i - 1u) < q_cap) {
                q[i - 1u] = qd;
            }
        }
        if (r != NULL && r_cap > 0u) {
            r[0] = (DWORD)rem;
        }
        return BN_OK;
    }

    if (m > BN_WORK_LIMBS || n > BN_WORK_LIMBS) {
        return BN_ERR_OVERFLOW;
    }

    {
        DWORD shift = bn_clz32(b[n - 1u]);
        DWORD qlen = m - n + 1u;

        bn_zero_u32(g_div_u, m + 2u);
        bn_zero_u32(g_div_v, n + 1u);
        bn_zero_u32(g_div_q, qlen + 1u);

        if (shift == 0u) {
            bn_copy_u32(g_div_v, b, n);
            bn_copy_u32(g_div_u, a, m);
        } else {
            DWORD carry = 0u;
            for (i = 0; i < n; ++i) {
                DWORD v = b[i];
                g_div_v[i] = (v << shift) | carry;
                carry = v >> (32u - shift);
            }
            carry = 0u;
            for (i = 0; i < m; ++i) {
                DWORD v = a[i];
                g_div_u[i] = (v << shift) | carry;
                carry = v >> (32u - shift);
            }
            g_div_u[m] = carry;
        }

        for (j = m - n + 1u; j > 0u; --j) {
            DWORD idx = j - 1u;
            QWORD top = ((QWORD)g_div_u[idx + n] << 32u) | (QWORD)g_div_u[idx + n - 1u];
            QWORD vn1 = (QWORD)g_div_v[n - 1u];
            QWORD vn2 = (QWORD)g_div_v[n - 2u];
            QWORD qhat = top / vn1;
            QWORD rhat = top % vn1;
            QWORD borrow = 0u;

            while (qhat >= (1ULL << 32u) ||
                   qhat * vn2 > ((rhat << 32u) | (QWORD)g_div_u[idx + n - 2u])) {
                qhat--;
                rhat += vn1;
                if (rhat >= (1ULL << 32u)) break;
            }

            /* Multiply and subtract: g_div_u[idx..idx+n] -= qhat * g_div_v[0..n-1] */
            {
                QWORD carry = 0u;
                for (i = 0; i < n; ++i) {
                    QWORD prod = qhat * (QWORD)g_div_v[i] + carry;
                    QWORD sub = (QWORD)g_div_u[idx + i] - (QWORD)(DWORD)prod - borrow;
                    g_div_u[idx + i] = (DWORD)sub;
                    carry = prod >> 32u;
                    borrow = (sub >> 63u) & 1u;
                }
                {
                    QWORD sub = (QWORD)g_div_u[idx + n] - carry - borrow;
                    g_div_u[idx + n] = (DWORD)sub;
                    borrow = (sub >> 63u) & 1u;
                }
            }

            /* Add back if qhat was 1 too large */
            if (borrow != 0u) {
                QWORD carry = 0u;
                qhat--;
                for (i = 0; i < n; ++i) {
                    QWORD sum = (QWORD)g_div_u[idx + i] + (QWORD)g_div_v[i] + carry;
                    g_div_u[idx + i] = (DWORD)sum;
                    carry = sum >> 32u;
                }
                g_div_u[idx + n] += (DWORD)carry;
            }

            g_div_q[idx] = (DWORD)qhat;
        }

        if (q != NULL) {
            DWORD copy_q = qlen < q_cap ? qlen : q_cap;
            bn_copy_u32(q, g_div_q, copy_q);
        }
        if (r != NULL) {
            if (shift == 0u) {
                DWORD copy_r = n < r_cap ? n : r_cap;
                bn_copy_u32(r, g_div_u, copy_r);
            } else {
                for (i = 0; i < n && i < r_cap; ++i) {
                    DWORD v = g_div_u[i] >> shift;
                    if (i + 1u < n) {
                        v |= g_div_u[i + 1u] << (32u - shift);
                    }
                    r[i] = v;
                }
            }
        }
    }
    return BN_OK;
}

/* ---- Modular arithmetic helpers ---- */

INTERNAL LONG bn_raw_mod(DWORD *dst, const DWORD *a, DWORD a_len, const DWORD *m, DWORD m_len) {
    return bn_raw_divmod(NULL, 0u, dst, m_len, a, a_len, m, m_len);
}

INTERNAL LONG bn_raw_mod_add(DWORD *dst, const DWORD *a, const DWORD *b, const DWORD *m, DWORD n) {
    DWORD carry;
    DWORD borrow;
    DWORD take_sub;
    if (bn_raw_is_zero(m, n)) return BN_ERR_DIV_ZERO;

    bn_raw_mod(g_tmp_a, a, n, m, n);
    bn_raw_mod(g_tmp_b, b, n, m, n);
    carry = bn_raw_add(g_tmp_c, g_tmp_a, g_tmp_b, n);
    borrow = bn_raw_sub(g_tmp_d, g_tmp_c, m, n);
    take_sub = (carry != 0u || borrow == 0u) ? 1u : 0u;
    bn_raw_ct_select(dst, g_tmp_d, g_tmp_c, n, take_sub);
    return BN_OK;
}

INTERNAL LONG bn_raw_mod_sub(DWORD *dst, const DWORD *a, const DWORD *b, const DWORD *m, DWORD n) {
    DWORD borrow;
    if (bn_raw_is_zero(m, n)) return BN_ERR_DIV_ZERO;

    bn_raw_mod(g_tmp_a, a, n, m, n);
    bn_raw_mod(g_tmp_b, b, n, m, n);
    borrow = bn_raw_sub(g_tmp_c, g_tmp_a, g_tmp_b, n);
    bn_raw_add(g_tmp_d, g_tmp_c, m, n);
    bn_raw_ct_select(dst, g_tmp_d, g_tmp_c, n, borrow);
    return BN_OK;
}

INTERNAL LONG bn_raw_mod_mul(DWORD *dst, const DWORD *a, const DWORD *b, const DWORD *m, DWORD n) {
    if (bn_raw_is_zero(m, n)) return BN_ERR_DIV_ZERO;

    bn_copy_u32(g_tmp_a, a, n);
    bn_copy_u32(g_tmp_b, b, n);
    bn_raw_mul(g_tmp_c, g_tmp_a, n, g_tmp_b, n);
    return bn_raw_divmod(NULL, 0u, dst, n, g_tmp_c, n * 2u, m, n);
}

/* ---- Montgomery arithmetic (odd modulus, base 2^32) ---- */

/* Returns -m0^(-1) mod 2^32 for odd m0. */
INTERNAL DWORD bn_mont_n0inv(DWORD m0) {
    DWORD inv = m0;
    inv *= 2u - m0 * inv;
    inv *= 2u - m0 * inv;
    inv *= 2u - m0 * inv;
    inv *= 2u - m0 * inv;
    return 0u - inv;
}

/*
 * Montgomery reduction:
 *   Computes res = t * R^(-1) mod m, where R = 2^(32 * n).
 *   t has 2*n limbs and must satisfy t < m * R.
 *   Constant-time conditional subtraction at the end.
 */
INTERNAL void bn_mont_reduce(DWORD *res, const DWORD *t, const DWORD *m, DWORD n, DWORD n0inv) {
    DWORD i, j;
    DWORD wlen = n * 2u + 2u;
    DWORD borrow;
    DWORD take_sub;

    bn_zero_u32(g_mont_w, wlen);
    bn_copy_u32(g_mont_w, t, n * 2u);

    for (i = 0; i < n; ++i) {
        DWORD u = g_mont_w[i] * n0inv;
        QWORD carry = 0u;
        for (j = 0; j < n; ++j) {
            QWORD prod = (QWORD)u * (QWORD)m[j] + (QWORD)g_mont_w[i + j] + carry;
            g_mont_w[i + j] = (DWORD)prod;
            carry = prod >> 32u;
        }
        j = i + n;
        while (carry != 0u && j < wlen) {
            QWORD sum = (QWORD)g_mont_w[j] + carry;
            g_mont_w[j] = (DWORD)sum;
            carry = sum >> 32u;
            ++j;
        }
    }

    borrow = bn_raw_sub(g_mont_sub, g_mont_w + n, m, n);
    take_sub = (g_mont_w[n * 2u] != 0u || borrow == 0u) ? 1u : 0u;
    bn_raw_ct_select(res, g_mont_sub, g_mont_w + n, n, take_sub);
}

/* Computes res = a * b * R^(-1) mod m in Montgomery domain. */
INTERNAL void bn_mont_mul_raw(DWORD *res, const DWORD *a, const DWORD *b, const DWORD *m, DWORD n, DWORD n0inv) {
    bn_raw_mul(g_mont_t, a, n, b, n);
    bn_mont_reduce(res, g_mont_t, m, n, n0inv);
}

/* Computes R^2 mod m where R = 2^(32 * n). */
INTERNAL void bn_mont_compute_r2(DWORD *r2, const DWORD *m, DWORD n) {
    DWORD r2_len = n * 2u + 1u;
    bn_zero_u32(g_div_r, r2_len);
    g_div_r[n * 2u] = 1u;
    bn_raw_divmod(NULL, 0u, r2, n, g_div_r, r2_len, m, n);
}

/*
 * Constant-time Montgomery ladder modular exponentiation:
 *   Computes dst = base^exp mod mod for odd mod up to 4096 bits.
 *   If fixed_bits > 0, runs exactly fixed_bits ladder iterations (capped at 4096).
 *   If fixed_bits == 0, runs bn_raw_bit_length(exp) iterations.
 */
INTERNAL LONG bn_raw_mod_exp_mont(
    DWORD *dst,
    const DWORD *base,
    const DWORD *exp,
    const DWORD *mod,
    DWORD fixed_bits
) {
    DWORD n;
    DWORD n0inv;
    DWORD total_bits;
    DWORD i;
    DWORD prev_bit = 0u;

    n = bn_raw_active_limbs(mod, BN_MAX_LIMBS);
    if (n == 0u) return BN_ERR_DIV_ZERO;
    if ((mod[0] & 1u) == 0u) return BN_ERR_EVEN_MOD;

    bn_zero_u32(dst, BN_MAX_LIMBS);

    /* mod == 1 -> result is always 0 */
    if (n == 1u && mod[0] == 1u) {
        return BN_OK;
    }

    bn_copy_u32(g_mont_m, mod, n);
    bn_copy_u32(g_mont_exp, exp, BN_MAX_LIMBS);

    total_bits = fixed_bits > 0u ? fixed_bits : bn_raw_bit_length(g_mont_exp, BN_MAX_LIMBS);
    if (total_bits > BN_MAX_BITS) {
        total_bits = BN_MAX_BITS;
    }
    if (total_bits == 0u) {
        dst[0] = 1u;
        return BN_OK;
    }

    n0inv = bn_mont_n0inv(g_mont_m[0]);
    bn_mont_compute_r2(g_mont_r2, g_mont_m, n);

    /* g_mont_one = R mod m (Montgomery representation of 1) */
    bn_zero_u32(g_tmp_a, n);
    g_tmp_a[0] = 1u;
    bn_mont_mul_raw(g_mont_one, g_tmp_a, g_mont_r2, g_mont_m, n, n0inv);

    /* g_mont_base = (base mod m) * R mod m */
    bn_raw_mod(g_tmp_a, base, BN_MAX_LIMBS, g_mont_m, n);
    bn_mont_mul_raw(g_mont_base, g_tmp_a, g_mont_r2, g_mont_m, n, n0inv);

    /* Montgomery ladder invariants: r0 = base^k, r1 = base^(k+1) */
    bn_copy_u32(g_mont_r0, g_mont_one, n);
    bn_copy_u32(g_mont_r1, g_mont_base, n);

    for (i = total_bits; i > 0u; --i) {
        DWORD bit_idx = i - 1u;
        DWORD bit = (g_mont_exp[bit_idx >> 5u] >> (bit_idx & 31u)) & 1u;
        DWORD swap = bit ^ prev_bit;
        prev_bit = bit;

        bn_raw_ct_cswap(g_mont_r0, g_mont_r1, n, swap);
        bn_mont_mul_raw(g_mont_r1, g_mont_r0, g_mont_r1, g_mont_m, n, n0inv);
        bn_mont_mul_raw(g_mont_r0, g_mont_r0, g_mont_r0, g_mont_m, n, n0inv);
    }
    bn_raw_ct_cswap(g_mont_r0, g_mont_r1, n, prev_bit);

    /* Convert out of Montgomery domain: r0 * 1 * R^(-1) mod m */
    bn_zero_u32(g_mont_t, n * 2u);
    bn_copy_u32(g_mont_t, g_mont_r0, n);
    bn_mont_reduce(dst, g_mont_t, g_mont_m, n, n0inv);
    return BN_OK;
}

/* ---- Binary GCD (Stein's algorithm) ---- */

INTERNAL void bn_raw_gcd(DWORD *dst, const DWORD *a, const DWORD *b, DWORD n) {
    DWORD shift = 0u;
    DWORD shift_a;
    DWORD shift_b;
    DWORD limb_z;

    bn_copy_u32(g_gcd_u, a, n);
    bn_copy_u32(g_gcd_v, b, n);

    if (bn_raw_is_zero(g_gcd_u, n)) {
        bn_copy_u32(dst, g_gcd_v, n);
        return;
    }
    if (bn_raw_is_zero(g_gcd_v, n)) {
        bn_copy_u32(dst, g_gcd_u, n);
        return;
    }

    /* Count common factors of 2 */
    limb_z = 0u;
    while (limb_z < n && ((g_gcd_u[limb_z] | g_gcd_v[limb_z]) == 0u)) {
        ++limb_z;
    }
    shift = limb_z * 32u + bn_ctz32(g_gcd_u[limb_z] | g_gcd_v[limb_z]);
    bn_raw_shr(g_gcd_u, g_gcd_u, n, shift);
    bn_raw_shr(g_gcd_v, g_gcd_v, n, shift);

    /* Make u odd */
    limb_z = 0u;
    while (limb_z < n && g_gcd_u[limb_z] == 0u) ++limb_z;
    shift_a = limb_z * 32u + bn_ctz32(g_gcd_u[limb_z]);
    bn_raw_shr(g_gcd_u, g_gcd_u, n, shift_a);

    for (;;) {
        int cmp;
        /* Make v odd */
        limb_z = 0u;
        while (limb_z < n && g_gcd_v[limb_z] == 0u) ++limb_z;
        shift_b = limb_z * 32u + bn_ctz32(g_gcd_v[limb_z]);
        bn_raw_shr(g_gcd_v, g_gcd_v, n, shift_b);

        cmp = bn_raw_cmp(g_gcd_u, g_gcd_v, n);
        if (cmp == 0) break;
        if (cmp > 0) {
            /* Swap u and v so u < v */
            DWORD i;
            for (i = 0; i < n; ++i) {
                DWORD t = g_gcd_u[i];
                g_gcd_u[i] = g_gcd_v[i];
                g_gcd_v[i] = t;
            }
        }
        bn_raw_sub(g_gcd_v, g_gcd_v, g_gcd_u, n);
        if (bn_raw_is_zero(g_gcd_v, n)) break;
    }

    bn_raw_shl(dst, g_gcd_u, n, shift);
}

/* ---- Extended Euclidean modular inverse (works for even and odd m > 1) ---- */

INTERNAL LONG bn_raw_mod_inv(DWORD *dst, const DWORD *a, const DWORD *m, DWORD n) {
    DWORD m_active = bn_raw_active_limbs(m, n);
    if (m_active == 0u) return BN_ERR_DIV_ZERO;
    if (m_active == 1u && m[0] == 1u) return BN_ERR_NO_INVERSE;

    bn_copy_u32(g_inv_m, m, n);
    bn_copy_u32(g_inv_r0, g_inv_m, n);
    bn_raw_mod(g_inv_r1, a, n, g_inv_m, n);
    if (bn_raw_is_zero(g_inv_r1, n)) return BN_ERR_NO_INVERSE;

    bn_zero_u32(g_inv_t0, n);
    bn_zero_u32(g_inv_t1, n);
    g_inv_t1[0] = 1u;

    while (!bn_raw_is_zero(g_inv_r1, n)) {
        DWORD borrow;
        bn_raw_divmod(g_inv_q, n, g_inv_r2, n, g_inv_r0, n, g_inv_r1, n);

        /* qt_mod = (q * t1) mod m */
        bn_raw_mul(g_inv_qt, g_inv_q, n, g_inv_t1, n);
        bn_raw_divmod(NULL, 0u, g_inv_qt_mod, n, g_inv_qt, n * 2u, g_inv_m, n);

        /* t2 = (t0 - qt_mod) mod m */
        borrow = bn_raw_sub(g_inv_qt, g_inv_t0, g_inv_qt_mod, n);
        if (borrow != 0u) {
            bn_raw_add(g_inv_qt, g_inv_qt, g_inv_m, n);
        }

        bn_copy_u32(g_inv_r0, g_inv_r1, n);
        bn_copy_u32(g_inv_r1, g_inv_r2, n);
        bn_copy_u32(g_inv_t0, g_inv_t1, n);
        bn_copy_u32(g_inv_t1, g_inv_qt, n);
    }

    if (!bn_raw_is_one(g_inv_r0, n)) {
        return BN_ERR_NO_INVERSE;
    }
    bn_copy_u32(dst, g_inv_t0, n);
    return BN_OK;
}

/* ========================================================================= */
/*                         Exported wasm32 ABI                               */
/* ========================================================================= */

WASM_EXPORT DWORD bn_get_version(void) {
    return BN_VERSION;
}

WASM_EXPORT LONG bn_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT DWORD bn_get_max_bits(void) {
    return BN_MAX_BITS;
}

WASM_EXPORT DWORD bn_get_max_bytes(void) {
    return BN_MAX_BYTES;
}

WASM_EXPORT DWORD bn_get_max_limbs(void) {
    return BN_MAX_LIMBS;
}

WASM_EXPORT DWORD bn_get_num_slots(void) {
    return BN_NUM_SLOTS;
}

WASM_EXPORT DWORD bn_get_io_cap(void) {
    return BN_IO_CAP;
}

WASM_EXPORT BYTE *bn_get_io_buf(void) {
    return g_io_buf;
}

WASM_EXPORT DWORD *bn_slot_ptr(DWORD slot) {
    if (!bn_valid_slot(slot)) {
        bn_set_err(BN_ERR_BAD_SLOT);
        return NULL;
    }
    return g_slots[slot];
}

/* ---- Slot management ---- */

WASM_EXPORT LONG bn_slot_zero(DWORD slot) {
    if (!bn_valid_slot(slot)) return bn_set_err(BN_ERR_BAD_SLOT);
    bn_zero_u32(g_slots[slot], BN_MAX_LIMBS);
    return bn_set_err(BN_OK);
}

WASM_EXPORT LONG bn_slot_copy(DWORD dst, DWORD src) {
    if (!bn_valid_slot(dst) || !bn_valid_slot(src)) return bn_set_err(BN_ERR_BAD_SLOT);
    if (dst != src) {
        bn_copy_u32(g_slots[dst], g_slots[src], BN_MAX_LIMBS);
    }
    return bn_set_err(BN_OK);
}

WASM_EXPORT LONG bn_slot_set_u32(DWORD slot, DWORD val) {
    if (!bn_valid_slot(slot)) return bn_set_err(BN_ERR_BAD_SLOT);
    bn_zero_u32(g_slots[slot], BN_MAX_LIMBS);
    g_slots[slot][0] = val;
    return bn_set_err(BN_OK);
}

WASM_EXPORT DWORD bn_slot_get_u32(DWORD slot) {
    if (!bn_valid_slot(slot)) {
        bn_set_err(BN_ERR_BAD_SLOT);
        return 0u;
    }
    return g_slots[slot][0];
}

/* ---- RFC 8017 OS2IP / I2OSP ---- */

WASM_EXPORT LONG bn_os2ip(DWORD slot, const BYTE *in, DWORD in_len) {
    if (!bn_valid_slot(slot)) return bn_set_err(BN_ERR_BAD_SLOT);
    return bn_set_err(bn_raw_os2ip(g_slots[slot], BN_MAX_LIMBS, in, in_len));
}

WASM_EXPORT LONG bn_i2osp(DWORD slot, BYTE *out, DWORD out_len) {
    if (!bn_valid_slot(slot)) return bn_set_err(BN_ERR_BAD_SLOT);
    return bn_set_err(bn_raw_i2osp(g_slots[slot], BN_MAX_LIMBS, out, out_len));
}

/* ---- Comparison & constant-time helpers ---- */

WASM_EXPORT LONG bn_cmp(DWORD a, DWORD b) {
    if (!bn_valid_slot(a) || !bn_valid_slot(b)) return bn_set_err(BN_ERR_BAD_SLOT);
    bn_set_err(BN_OK);
    return (LONG)bn_raw_cmp(g_slots[a], g_slots[b], BN_MAX_LIMBS);
}

WASM_EXPORT LONG bn_ct_cmp(DWORD a, DWORD b) {
    if (!bn_valid_slot(a) || !bn_valid_slot(b)) return bn_set_err(BN_ERR_BAD_SLOT);
    bn_set_err(BN_OK);
    return (LONG)bn_raw_ct_cmp(g_slots[a], g_slots[b], BN_MAX_LIMBS);
}

WASM_EXPORT LONG bn_ct_eq(DWORD a, DWORD b) {
    if (!bn_valid_slot(a) || !bn_valid_slot(b)) return bn_set_err(BN_ERR_BAD_SLOT);
    bn_set_err(BN_OK);
    return (LONG)bn_raw_ct_eq(g_slots[a], g_slots[b], BN_MAX_LIMBS);
}

WASM_EXPORT LONG bn_is_zero(DWORD a) {
    if (!bn_valid_slot(a)) return bn_set_err(BN_ERR_BAD_SLOT);
    bn_set_err(BN_OK);
    return (LONG)bn_raw_is_zero(g_slots[a], BN_MAX_LIMBS);
}

WASM_EXPORT LONG bn_is_odd(DWORD a) {
    if (!bn_valid_slot(a)) return bn_set_err(BN_ERR_BAD_SLOT);
    bn_set_err(BN_OK);
    return (LONG)(g_slots[a][0] & 1u);
}

WASM_EXPORT LONG bn_ct_select(DWORD dst, DWORD a, DWORD b, DWORD cond) {
    if (!bn_valid_slot(dst) || !bn_valid_slot(a) || !bn_valid_slot(b)) {
        return bn_set_err(BN_ERR_BAD_SLOT);
    }
    bn_raw_ct_select(g_slots[dst], g_slots[a], g_slots[b], BN_MAX_LIMBS, cond);
    return bn_set_err(BN_OK);
}

/* ---- Bit length & shifts ---- */

WASM_EXPORT DWORD bn_bit_length(DWORD a) {
    if (!bn_valid_slot(a)) {
        bn_set_err(BN_ERR_BAD_SLOT);
        return 0u;
    }
    bn_set_err(BN_OK);
    return bn_raw_bit_length(g_slots[a], BN_MAX_LIMBS);
}

WASM_EXPORT DWORD bn_byte_length(DWORD a) {
    if (!bn_valid_slot(a)) {
        bn_set_err(BN_ERR_BAD_SLOT);
        return 0u;
    }
    bn_set_err(BN_OK);
    return (bn_raw_bit_length(g_slots[a], BN_MAX_LIMBS) + 7u) >> 3u;
}

WASM_EXPORT DWORD bn_get_bit(DWORD a, DWORD bit_idx) {
    if (!bn_valid_slot(a)) {
        bn_set_err(BN_ERR_BAD_SLOT);
        return 0u;
    }
    if (bit_idx >= BN_MAX_BITS) return 0u;
    return (g_slots[a][bit_idx >> 5u] >> (bit_idx & 31u)) & 1u;
}

WASM_EXPORT LONG bn_set_bit(DWORD a, DWORD bit_idx, DWORD val) {
    DWORD mask;
    if (!bn_valid_slot(a)) return bn_set_err(BN_ERR_BAD_SLOT);
    if (bit_idx >= BN_MAX_BITS) return bn_set_err(BN_ERR_OVERFLOW);
    mask = 1u << (bit_idx & 31u);
    if (val != 0u) {
        g_slots[a][bit_idx >> 5u] |= mask;
    } else {
        g_slots[a][bit_idx >> 5u] &= ~mask;
    }
    return bn_set_err(BN_OK);
}

WASM_EXPORT LONG bn_shl(DWORD dst, DWORD a, DWORD shift) {
    DWORD lost;
    if (!bn_valid_slot(dst) || !bn_valid_slot(a)) return bn_set_err(BN_ERR_BAD_SLOT);
    lost = bn_raw_shl(g_slots[dst], g_slots[a], BN_MAX_LIMBS, shift);
    return bn_set_err(lost != 0u ? BN_ERR_OVERFLOW : BN_OK);
}

WASM_EXPORT LONG bn_shr(DWORD dst, DWORD a, DWORD shift) {
    if (!bn_valid_slot(dst) || !bn_valid_slot(a)) return bn_set_err(BN_ERR_BAD_SLOT);
    bn_raw_shr(g_slots[dst], g_slots[a], BN_MAX_LIMBS, shift);
    return bn_set_err(BN_OK);
}

/* ---- Add / Sub ---- */

WASM_EXPORT LONG bn_add(DWORD dst, DWORD a, DWORD b) {
    DWORD carry;
    if (!bn_valid_slot(dst) || !bn_valid_slot(a) || !bn_valid_slot(b)) {
        return bn_set_err(BN_ERR_BAD_SLOT);
    }
    carry = bn_raw_add(g_slots[dst], g_slots[a], g_slots[b], BN_MAX_LIMBS);
    bn_set_err(BN_OK);
    return (LONG)carry;
}

WASM_EXPORT LONG bn_sub(DWORD dst, DWORD a, DWORD b) {
    DWORD borrow;
    if (!bn_valid_slot(dst) || !bn_valid_slot(a) || !bn_valid_slot(b)) {
        return bn_set_err(BN_ERR_BAD_SLOT);
    }
    borrow = bn_raw_sub(g_slots[dst], g_slots[a], g_slots[b], BN_MAX_LIMBS);
    bn_set_err(BN_OK);
    return (LONG)borrow;
}

/* ---- Mul ---- */

WASM_EXPORT LONG bn_mul(DWORD dst, DWORD a, DWORD b) {
    int hi_nonzero;
    if (!bn_valid_slot(dst) || !bn_valid_slot(a) || !bn_valid_slot(b)) {
        return bn_set_err(BN_ERR_BAD_SLOT);
    }
    bn_raw_mul(g_tmp_c, g_slots[a], BN_MAX_LIMBS, g_slots[b], BN_MAX_LIMBS);
    bn_copy_u32(g_slots[dst], g_tmp_c, BN_MAX_LIMBS);
    hi_nonzero = !bn_raw_is_zero(g_tmp_c + BN_MAX_LIMBS, BN_MAX_LIMBS);
    return bn_set_err(hi_nonzero ? BN_ERR_OVERFLOW : BN_OK);
}

WASM_EXPORT LONG bn_mul_full(DWORD dst_lo, DWORD dst_hi, DWORD a, DWORD b) {
    if (!bn_valid_slot(dst_lo) || !bn_valid_slot(dst_hi) ||
        !bn_valid_slot(a) || !bn_valid_slot(b)) {
        return bn_set_err(BN_ERR_BAD_SLOT);
    }
    bn_raw_mul(g_tmp_c, g_slots[a], BN_MAX_LIMBS, g_slots[b], BN_MAX_LIMBS);
    bn_copy_u32(g_slots[dst_lo], g_tmp_c, BN_MAX_LIMBS);
    bn_copy_u32(g_slots[dst_hi], g_tmp_c + BN_MAX_LIMBS, BN_MAX_LIMBS);
    return bn_set_err(BN_OK);
}

/* ---- Divmod / Mod ---- */

WASM_EXPORT LONG bn_divmod(DWORD q, DWORD r, DWORD a, DWORD b) {
    LONG rc;
    DWORD *qp = NULL;
    DWORD *rp = NULL;

    if (!bn_valid_slot(a) || !bn_valid_slot(b)) return bn_set_err(BN_ERR_BAD_SLOT);
    if (q < BN_NUM_SLOTS) qp = g_tmp_a;
    if (r < BN_NUM_SLOTS) rp = g_tmp_b;

    rc = bn_raw_divmod(qp, BN_MAX_LIMBS, rp, BN_MAX_LIMBS,
                       g_slots[a], BN_MAX_LIMBS, g_slots[b], BN_MAX_LIMBS);
    if (rc != BN_OK) return bn_set_err(rc);

    if (qp != NULL) bn_copy_u32(g_slots[q], qp, BN_MAX_LIMBS);
    if (rp != NULL) bn_copy_u32(g_slots[r], rp, BN_MAX_LIMBS);
    return bn_set_err(BN_OK);
}

WASM_EXPORT LONG bn_mod(DWORD r, DWORD a, DWORD m) {
    LONG rc;
    if (!bn_valid_slot(r) || !bn_valid_slot(a) || !bn_valid_slot(m)) {
        return bn_set_err(BN_ERR_BAD_SLOT);
    }
    rc = bn_raw_mod(g_tmp_b, g_slots[a], BN_MAX_LIMBS, g_slots[m], BN_MAX_LIMBS);
    if (rc != BN_OK) return bn_set_err(rc);
    bn_copy_u32(g_slots[r], g_tmp_b, BN_MAX_LIMBS);
    return bn_set_err(BN_OK);
}

/* ---- Modular arithmetic ---- */

WASM_EXPORT LONG bn_mod_add(DWORD dst, DWORD a, DWORD b, DWORD m) {
    if (!bn_valid_slot(dst) || !bn_valid_slot(a) || !bn_valid_slot(b) || !bn_valid_slot(m)) {
        return bn_set_err(BN_ERR_BAD_SLOT);
    }
    return bn_set_err(bn_raw_mod_add(g_slots[dst], g_slots[a], g_slots[b], g_slots[m], BN_MAX_LIMBS));
}

WASM_EXPORT LONG bn_mod_sub(DWORD dst, DWORD a, DWORD b, DWORD m) {
    if (!bn_valid_slot(dst) || !bn_valid_slot(a) || !bn_valid_slot(b) || !bn_valid_slot(m)) {
        return bn_set_err(BN_ERR_BAD_SLOT);
    }
    return bn_set_err(bn_raw_mod_sub(g_slots[dst], g_slots[a], g_slots[b], g_slots[m], BN_MAX_LIMBS));
}

WASM_EXPORT LONG bn_mod_mul(DWORD dst, DWORD a, DWORD b, DWORD m) {
    LONG rc;
    if (!bn_valid_slot(dst) || !bn_valid_slot(a) || !bn_valid_slot(b) || !bn_valid_slot(m)) {
        return bn_set_err(BN_ERR_BAD_SLOT);
    }
    rc = bn_raw_mod_mul(g_tmp_d, g_slots[a], g_slots[b], g_slots[m], BN_MAX_LIMBS);
    if (rc != BN_OK) return bn_set_err(rc);
    bn_copy_u32(g_slots[dst], g_tmp_d, BN_MAX_LIMBS);
    return bn_set_err(BN_OK);
}

/* ---- Montgomery multiplication & constant-time ladder modexp ---- */

WASM_EXPORT LONG bn_mont_mul_slot(DWORD dst, DWORD a, DWORD b, DWORD m) {
    DWORD n;
    DWORD n0inv;
    if (!bn_valid_slot(dst) || !bn_valid_slot(a) || !bn_valid_slot(b) || !bn_valid_slot(m)) {
        return bn_set_err(BN_ERR_BAD_SLOT);
    }
    n = bn_raw_active_limbs(g_slots[m], BN_MAX_LIMBS);
    if (n == 0u) return bn_set_err(BN_ERR_DIV_ZERO);
    if ((g_slots[m][0] & 1u) == 0u) return bn_set_err(BN_ERR_EVEN_MOD);

    n0inv = bn_mont_n0inv(g_slots[m][0]);
    bn_copy_u32(g_mont_m, g_slots[m], n);
    bn_copy_u32(g_mont_r0, g_slots[a], n);
    bn_copy_u32(g_mont_r1, g_slots[b], n);
    bn_zero_u32(g_slots[dst], BN_MAX_LIMBS);
    bn_mont_mul_raw(g_slots[dst], g_mont_r0, g_mont_r1, g_mont_m, n, n0inv);
    return bn_set_err(BN_OK);
}

WASM_EXPORT LONG bn_mont_reduce_slot(DWORD dst, DWORD lo, DWORD hi, DWORD m) {
    DWORD n;
    DWORD n0inv;
    if (!bn_valid_slot(dst) || !bn_valid_slot(lo) || !bn_valid_slot(hi) || !bn_valid_slot(m)) {
        return bn_set_err(BN_ERR_BAD_SLOT);
    }
    n = bn_raw_active_limbs(g_slots[m], BN_MAX_LIMBS);
    if (n == 0u) return bn_set_err(BN_ERR_DIV_ZERO);
    if ((g_slots[m][0] & 1u) == 0u) return bn_set_err(BN_ERR_EVEN_MOD);

    n0inv = bn_mont_n0inv(g_slots[m][0]);
    bn_copy_u32(g_mont_m, g_slots[m], n);
    bn_zero_u32(g_mont_t, n * 2u);
    bn_copy_u32(g_mont_t, g_slots[lo], n);
    if (n > 0u) {
        bn_copy_u32(g_mont_t + n, g_slots[hi], n);
    }
    bn_zero_u32(g_slots[dst], BN_MAX_LIMBS);
    bn_mont_reduce(g_slots[dst], g_mont_t, g_mont_m, n, n0inv);
    return bn_set_err(BN_OK);
}

WASM_EXPORT LONG bn_mod_exp(DWORD dst, DWORD base, DWORD exp, DWORD mod) {
    if (!bn_valid_slot(dst) || !bn_valid_slot(base) || !bn_valid_slot(exp) || !bn_valid_slot(mod)) {
        return bn_set_err(BN_ERR_BAD_SLOT);
    }
    return bn_set_err(bn_raw_mod_exp_mont(g_slots[dst], g_slots[base], g_slots[exp], g_slots[mod], 0u));
}

WASM_EXPORT LONG bn_mod_exp_ct(DWORD dst, DWORD base, DWORD exp, DWORD mod, DWORD fixed_bits) {
    if (!bn_valid_slot(dst) || !bn_valid_slot(base) || !bn_valid_slot(exp) || !bn_valid_slot(mod)) {
        return bn_set_err(BN_ERR_BAD_SLOT);
    }
    return bn_set_err(bn_raw_mod_exp_mont(g_slots[dst], g_slots[base], g_slots[exp], g_slots[mod], fixed_bits));
}

/* ---- Binary GCD & extended Euclidean modular inverse ---- */

WASM_EXPORT LONG bn_gcd(DWORD dst, DWORD a, DWORD b) {
    if (!bn_valid_slot(dst) || !bn_valid_slot(a) || !bn_valid_slot(b)) {
        return bn_set_err(BN_ERR_BAD_SLOT);
    }
    bn_raw_gcd(g_slots[dst], g_slots[a], g_slots[b], BN_MAX_LIMBS);
    return bn_set_err(BN_OK);
}

WASM_EXPORT LONG bn_mod_inv(DWORD dst, DWORD a, DWORD m) {
    LONG rc;
    if (!bn_valid_slot(dst) || !bn_valid_slot(a) || !bn_valid_slot(m)) {
        return bn_set_err(BN_ERR_BAD_SLOT);
    }
    rc = bn_raw_mod_inv(g_tmp_d, g_slots[a], g_slots[m], BN_MAX_LIMBS);
    if (rc != BN_OK) return bn_set_err(rc);
    bn_copy_u32(g_slots[dst], g_tmp_d, BN_MAX_LIMBS);
    return bn_set_err(BN_OK);
}

/* ---- One-shot big-endian byte buffer exports ---- */

WASM_EXPORT LONG bn_bytes_cmp(const BYTE *a, DWORD a_len, const BYTE *b, DWORD b_len) {
    LONG rc;
    rc = bn_raw_os2ip(g_api_a, BN_MAX_LIMBS, a, a_len);
    if (rc != BN_OK) return bn_set_err(rc);
    rc = bn_raw_os2ip(g_api_b, BN_MAX_LIMBS, b, b_len);
    if (rc != BN_OK) return bn_set_err(rc);
    bn_set_err(BN_OK);
    return (LONG)bn_raw_cmp(g_api_a, g_api_b, BN_MAX_LIMBS);
}

WASM_EXPORT LONG bn_bytes_ct_cmp(const BYTE *a, DWORD a_len, const BYTE *b, DWORD b_len) {
    LONG rc;
    rc = bn_raw_os2ip(g_api_a, BN_MAX_LIMBS, a, a_len);
    if (rc != BN_OK) return bn_set_err(rc);
    rc = bn_raw_os2ip(g_api_b, BN_MAX_LIMBS, b, b_len);
    if (rc != BN_OK) return bn_set_err(rc);
    bn_set_err(BN_OK);
    return (LONG)bn_raw_ct_cmp(g_api_a, g_api_b, BN_MAX_LIMBS);
}

WASM_EXPORT LONG bn_bytes_mod_mul(
    const BYTE *a, DWORD a_len,
    const BYTE *b, DWORD b_len,
    const BYTE *mod, DWORD mod_len,
    BYTE *out, DWORD out_len
) {
    LONG rc;
    rc = bn_raw_os2ip(g_api_a, BN_MAX_LIMBS, a, a_len);
    if (rc != BN_OK) return bn_set_err(rc);
    rc = bn_raw_os2ip(g_api_b, BN_MAX_LIMBS, b, b_len);
    if (rc != BN_OK) return bn_set_err(rc);
    rc = bn_raw_os2ip(g_api_m, BN_MAX_LIMBS, mod, mod_len);
    if (rc != BN_OK) return bn_set_err(rc);
    rc = bn_raw_mod_mul(g_api_out, g_api_a, g_api_b, g_api_m, BN_MAX_LIMBS);
    if (rc != BN_OK) return bn_set_err(rc);
    return bn_set_err(bn_raw_i2osp(g_api_out, BN_MAX_LIMBS, out, out_len));
}

WASM_EXPORT LONG bn_bytes_mod_exp(
    const BYTE *base, DWORD base_len,
    const BYTE *exp, DWORD exp_len,
    const BYTE *mod, DWORD mod_len,
    BYTE *out, DWORD out_len
) {
    LONG rc;
    rc = bn_raw_os2ip(g_api_a, BN_MAX_LIMBS, base, base_len);
    if (rc != BN_OK) return bn_set_err(rc);
    rc = bn_raw_os2ip(g_api_b, BN_MAX_LIMBS, exp, exp_len);
    if (rc != BN_OK) return bn_set_err(rc);
    rc = bn_raw_os2ip(g_api_m, BN_MAX_LIMBS, mod, mod_len);
    if (rc != BN_OK) return bn_set_err(rc);
    rc = bn_raw_mod_exp_mont(g_api_out, g_api_a, g_api_b, g_api_m, 0u);
    if (rc != BN_OK) return bn_set_err(rc);
    return bn_set_err(bn_raw_i2osp(g_api_out, BN_MAX_LIMBS, out, out_len));
}

WASM_EXPORT LONG bn_bytes_mod_inv(
    const BYTE *a, DWORD a_len,
    const BYTE *mod, DWORD mod_len,
    BYTE *out, DWORD out_len
) {
    LONG rc;
    rc = bn_raw_os2ip(g_api_a, BN_MAX_LIMBS, a, a_len);
    if (rc != BN_OK) return bn_set_err(rc);
    rc = bn_raw_os2ip(g_api_m, BN_MAX_LIMBS, mod, mod_len);
    if (rc != BN_OK) return bn_set_err(rc);
    rc = bn_raw_mod_inv(g_api_out, g_api_a, g_api_m, BN_MAX_LIMBS);
    if (rc != BN_OK) return bn_set_err(rc);
    return bn_set_err(bn_raw_i2osp(g_api_out, BN_MAX_LIMBS, out, out_len));
}

WASM_EXPORT LONG bn_bytes_gcd(
    const BYTE *a, DWORD a_len,
    const BYTE *b, DWORD b_len,
    BYTE *out, DWORD out_len
) {
    LONG rc;
    rc = bn_raw_os2ip(g_api_a, BN_MAX_LIMBS, a, a_len);
    if (rc != BN_OK) return bn_set_err(rc);
    rc = bn_raw_os2ip(g_api_b, BN_MAX_LIMBS, b, b_len);
    if (rc != BN_OK) return bn_set_err(rc);
    bn_raw_gcd(g_api_out, g_api_a, g_api_b, BN_MAX_LIMBS);
    return bn_set_err(bn_raw_i2osp(g_api_out, BN_MAX_LIMBS, out, out_len));
}
