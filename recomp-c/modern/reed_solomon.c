/*
 * Modern GF(2^8) Reed-Solomon FEC encoder and Berlekamp-Massey / Chien /
 * Forney error-correcting decoder ported to standalone C for
 * wasm32-freestanding.
 *
 * Standards and references:
 *   - ISO/IEC 18004 (QR Code): GF(2^8) primitive polynomial 0x11D,
 *     generator alpha = 2, first consecutive root (FCR) = 0.
 *   - CCSDS 131.0-B (Space Link Reed-Solomon): GF(2^8) primitive
 *     polynomial 0x187, configurable FCR (e.g. 112 for RS(255,223)).
 *   - RAID-6 P/Q syndrome coding: GF(2^8) primitive polynomial 0x11D.
 *   - Algorithms:
 *       1. Log/anti-log table construction for any primitive polynomial.
 *       2. Generator polynomial builder: g(x) = prod(x - alpha^(fcr + i)).
 *       3. Systematic encoder via synthetic polynomial division.
 *       4. Syndrome evaluation: S_i = c(alpha^(fcr + i)).
 *       5. Berlekamp-Massey iterative error-locator synthesis (Lambda).
 *       6. Chien search root finder over valid codeword positions.
 *       7. Forney error-magnitude evaluation (Omega / Lambda').
 *       8. Post-correction syndrome verification with atomic rollback.
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No signed char ABI parameters (BYTE / uint8_t only).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (ILP32 wasm32 layout) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Constants and error codes ---- */

#define RS_GF_SIZE        256u
#define RS_GF_ORDER       255u
#define RS_MAX_CODEWORD   255u
#define RS_MAX_NSYM       254u

#define RS_POLY_QR_RAID6  0x11Du
#define RS_POLY_CCSDS     0x187u
#define RS_DEFAULT_GEN    2u
#define RS_DEFAULT_FCR    0u

#define RS_OK                    0
#define RS_ERR_INVALID_PARAM    (-1)
#define RS_ERR_UNCORRECTABLE    (-2)
#define RS_ERR_TOO_MANY_ERRORS  (-3)
#define RS_ERR_INVALID_POLY     (-4)
#define RS_ERR_ROOT_MISMATCH    (-5)
#define RS_ERR_ZERO_DENOM       (-6)

/* ---- Static state and work buffers (avoid wasm32 64 KiB stack pressure) ---- */

static BYTE  g_gf_exp[512];
static BYTE  g_gf_log[256];
static DWORD g_prim_poly   = 0u;
static DWORD g_gen_alpha   = RS_DEFAULT_GEN;
static DWORD g_fcr         = RS_DEFAULT_FCR;
static DWORD g_initialized = 0u;

static BYTE g_io_buf[512];
static BYTE g_gen_buf[RS_GF_SIZE];
static BYTE g_synd_buf[RS_GF_SIZE];
static BYTE g_lambda_buf[RS_GF_SIZE];
static BYTE g_omega_buf[RS_GF_SIZE];
static BYTE g_err_pos_buf[RS_GF_SIZE];
static BYTE g_err_mag_buf[RS_GF_SIZE];
static BYTE g_backup_buf[RS_GF_SIZE];

/* Scratch buffers for internal polynomial operations */
static BYTE g_bm_b[RS_GF_SIZE];
static BYTE g_bm_t[RS_GF_SIZE];
static BYTE g_gen_tmp[RS_GF_SIZE];
static BYTE g_enc_rem[RS_GF_SIZE];

/* ---- Freestanding memory helpers (no libc imports) ---- */

INTERNAL void rs_memzero(BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void rs_memcpy(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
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

/* ---- GF(2^8) core arithmetic ---- */

INTERNAL BYTE rs_gf_mul_slow(BYTE a, BYTE b, DWORD prim_poly) {
    DWORD x = (DWORD)a;
    DWORD y = (DWORD)b;
    DWORD p = 0u;
    DWORD i;
    for (i = 0u; i < 8u; i++) {
        if ((y & 1u) != 0u) {
            p ^= x;
        }
        x <<= 1;
        if ((x & 0x100u) != 0u) {
            x ^= prim_poly;
        }
        y >>= 1;
    }
    return (BYTE)(p & 0xFFu);
}

WASM_EXPORT LONG rs_gf_init_ex(DWORD prim_poly, DWORD gen_alpha, DWORD fcr) {
    DWORD i;
    DWORD x;
    BYTE seen[RS_GF_SIZE];

    if (prim_poly < 0x101u || prim_poly > 0x1FFu) {
        return RS_ERR_INVALID_POLY;
    }
    if (gen_alpha == 0u || gen_alpha >= RS_GF_SIZE) {
        return RS_ERR_INVALID_PARAM;
    }

    rs_memzero(seen, RS_GF_SIZE);

    x = 1u;
    for (i = 0u; i < RS_GF_ORDER; i++) {
        if (x == 0u || seen[x] != 0u) {
            return RS_ERR_INVALID_POLY;
        }
        seen[x] = 1u;
        g_gf_exp[i] = (BYTE)x;
        g_gf_log[x] = (BYTE)i;
        x = (DWORD)rs_gf_mul_slow((BYTE)x, (BYTE)gen_alpha, prim_poly);
    }

    /* Verify that gen_alpha^255 == 1 (primitive generator of full group) */
    if (x != 1u) {
        return RS_ERR_INVALID_POLY;
    }

    g_gf_log[0] = 0u;

    /* Duplicate exp table to avoid modulo in multiply/divide hot paths */
    for (i = RS_GF_ORDER; i < 512u; i++) {
        g_gf_exp[i] = g_gf_exp[i - RS_GF_ORDER];
    }

    g_prim_poly   = prim_poly;
    g_gen_alpha   = gen_alpha;
    g_fcr         = fcr % RS_GF_ORDER;
    g_initialized = 1u;
    return RS_OK;
}

WASM_EXPORT LONG rs_gf_init(DWORD prim_poly) {
    return rs_gf_init_ex(prim_poly, RS_DEFAULT_GEN, RS_DEFAULT_FCR);
}

WASM_EXPORT void rs_set_fcr(DWORD fcr) {
    if (g_initialized == 0u) {
        (void)rs_gf_init_ex(RS_POLY_QR_RAID6, RS_DEFAULT_GEN, fcr);
        return;
    }
    g_fcr = fcr % RS_GF_ORDER;
}

INTERNAL void rs_ensure_init(void) {
    if (g_initialized == 0u) {
        (void)rs_gf_init_ex(RS_POLY_QR_RAID6, RS_DEFAULT_GEN, RS_DEFAULT_FCR);
    }
}

WASM_EXPORT DWORD rs_get_prim_poly(void) {
    rs_ensure_init();
    return g_prim_poly;
}

WASM_EXPORT DWORD rs_get_gen_alpha(void) {
    rs_ensure_init();
    return g_gen_alpha;
}

WASM_EXPORT DWORD rs_get_fcr(void) {
    rs_ensure_init();
    return g_fcr;
}

WASM_EXPORT BYTE rs_gf_exp(DWORD i) {
    rs_ensure_init();
    return g_gf_exp[i % RS_GF_ORDER];
}

WASM_EXPORT BYTE rs_gf_log(BYTE x) {
    rs_ensure_init();
    return g_gf_log[x];
}

WASM_EXPORT BYTE rs_gf_mul(BYTE x, BYTE y) {
    rs_ensure_init();
    if (x == 0u || y == 0u) {
        return 0u;
    }
    return g_gf_exp[(DWORD)g_gf_log[x] + (DWORD)g_gf_log[y]];
}

WASM_EXPORT BYTE rs_gf_div(BYTE x, BYTE y) {
    DWORD diff;
    rs_ensure_init();
    if (y == 0u) {
        return 0u;
    }
    if (x == 0u) {
        return 0u;
    }
    diff = (DWORD)g_gf_log[x] + RS_GF_ORDER - (DWORD)g_gf_log[y];
    return g_gf_exp[diff];
}

WASM_EXPORT BYTE rs_gf_inv(BYTE x) {
    rs_ensure_init();
    if (x == 0u) {
        return 0u;
    }
    return g_gf_exp[RS_GF_ORDER - (DWORD)g_gf_log[x]];
}

WASM_EXPORT BYTE rs_gf_pow(BYTE x, LONG power) {
    DWORD lp;
    LONG modp;
    rs_ensure_init();
    if (power == 0) {
        return 1u;
    }
    if (x == 0u) {
        return 0u;
    }
    modp = power % (LONG)RS_GF_ORDER;
    if (modp < 0) {
        modp += (LONG)RS_GF_ORDER;
    }
    lp = ((DWORD)g_gf_log[x] * (DWORD)modp) % RS_GF_ORDER;
    return g_gf_exp[lp];
}

/* ---- Buffer accessors for WASM callers ---- */

WASM_EXPORT BYTE *rs_get_io_buf(void) {
    return g_io_buf;
}

WASM_EXPORT DWORD rs_get_io_buf_size(void) {
    return (DWORD)sizeof(g_io_buf);
}

WASM_EXPORT BYTE *rs_get_gen_buf(void) {
    return g_gen_buf;
}

WASM_EXPORT BYTE *rs_get_synd_buf(void) {
    return g_synd_buf;
}

WASM_EXPORT BYTE *rs_get_lambda_buf(void) {
    return g_lambda_buf;
}

WASM_EXPORT BYTE *rs_get_omega_buf(void) {
    return g_omega_buf;
}

WASM_EXPORT BYTE *rs_get_err_pos_buf(void) {
    return g_err_pos_buf;
}

WASM_EXPORT BYTE *rs_get_err_mag_buf(void) {
    return g_err_mag_buf;
}

WASM_EXPORT const BYTE *rs_get_gf_exp_ptr(void) {
    rs_ensure_init();
    return g_gf_exp;
}

WASM_EXPORT const BYTE *rs_get_gf_log_ptr(void) {
    rs_ensure_init();
    return g_gf_log;
}

/* ---- Generator polynomial builder ---- */
/*
 * Builds g(x) = prod_{i=0}^{nsym-1} (x - alpha^(fcr + i)).
 * Output coefficients are in descending degree order:
 *   out_gen[0] == 1 (coefficient of x^nsym)
 *   out_gen[nsym] == constant term.
 * Output length is nsym + 1 bytes.
 */
WASM_EXPORT LONG rs_build_generator(DWORD nsym, BYTE *out_gen) {
    DWORD i;
    DWORD j;
    DWORD deg;
    BYTE root;

    rs_ensure_init();
    if (nsym == 0u || nsym > RS_MAX_NSYM || out_gen == NULL) {
        return RS_ERR_INVALID_PARAM;
    }

    rs_memzero(out_gen, nsym + 1u);
    out_gen[0] = 1u;
    deg = 0u;

    for (i = 0u; i < nsym; i++) {
        root = g_gf_exp[(g_fcr + i) % RS_GF_ORDER];

        /* Multiply out_gen[0..deg] by (x + root) in descending order */
        rs_memzero(g_gen_tmp, deg + 2u);
        for (j = 0u; j <= deg; j++) {
            g_gen_tmp[j] ^= out_gen[j];
            g_gen_tmp[j + 1u] ^= rs_gf_mul(out_gen[j], root);
        }
        deg += 1u;
        rs_memcpy(out_gen, g_gen_tmp, deg + 1u);
    }

    return (LONG)(nsym + 1u);
}

/* ---- Systematic Reed-Solomon encoder ---- */
/*
 * Encodes msg[0..msg_len-1] into out_codeword[0..msg_len+nsym-1],
 * appending nsym parity bytes computed as msg(x) * x^nsym mod g(x).
 * out_codeword may alias msg for in-place encoding.
 * Returns total codeword length (msg_len + nsym) or negative error code.
 */
WASM_EXPORT LONG rs_encode(const BYTE *msg, DWORD msg_len, DWORD nsym, BYTE *out_codeword) {
    DWORD i;
    DWORD j;
    BYTE coef;
    LONG gl;

    rs_ensure_init();
    if (msg == NULL || out_codeword == NULL) {
        return RS_ERR_INVALID_PARAM;
    }
    if (nsym == 0u || nsym > RS_MAX_NSYM) {
        return RS_ERR_INVALID_PARAM;
    }
    if (msg_len + nsym > RS_MAX_CODEWORD) {
        return RS_ERR_INVALID_PARAM;
    }

    gl = rs_build_generator(nsym, g_gen_buf);
    if (gl < 0) {
        return gl;
    }

    /* Copy message first so aliasing out_codeword == msg is safe */
    rs_memcpy(out_codeword, msg, msg_len);
    rs_memzero(g_enc_rem, nsym);

    /* LFSR-style systematic division by monic generator g_gen_buf[0..nsym] */
    for (i = 0u; i < msg_len; i++) {
        coef = (BYTE)(out_codeword[i] ^ g_enc_rem[0]);
        for (j = 0u; j + 1u < nsym; j++) {
            g_enc_rem[j] = g_enc_rem[j + 1u];
        }
        g_enc_rem[nsym - 1u] = 0u;
        if (coef != 0u) {
            for (j = 0u; j < nsym; j++) {
                g_enc_rem[j] ^= rs_gf_mul(g_gen_buf[j + 1u], coef);
            }
        }
    }

    rs_memcpy(out_codeword + msg_len, g_enc_rem, nsym);
    return (LONG)(msg_len + nsym);
}

WASM_EXPORT LONG rs_encode_in_place(BYTE *buf, DWORD msg_len, DWORD nsym) {
    return rs_encode(buf, msg_len, nsym, buf);
}

/* ---- Syndrome evaluator ---- */
/*
 * Evaluates S[i] = c(alpha^(fcr + i)) for i = 0..nsym-1 using Horner's rule,
 * where c(x) = sum_{j=0}^{total_len-1} codeword[j] * x^(total_len - 1 - j).
 * Returns count of non-zero syndromes (0 means clean codeword) or negative error.
 */
WASM_EXPORT LONG rs_calc_syndromes(const BYTE *codeword, DWORD total_len, DWORD nsym, BYTE *out_synd) {
    DWORD i;
    DWORD j;
    BYTE root;
    BYTE acc;
    LONG nonzero = 0;

    rs_ensure_init();
    if (codeword == NULL || out_synd == NULL) {
        return RS_ERR_INVALID_PARAM;
    }
    if (nsym == 0u || nsym > RS_MAX_NSYM || total_len == 0u || total_len > RS_MAX_CODEWORD) {
        return RS_ERR_INVALID_PARAM;
    }

    for (i = 0u; i < nsym; i++) {
        root = g_gf_exp[(g_fcr + i) % RS_GF_ORDER];
        acc = 0u;
        for (j = 0u; j < total_len; j++) {
            acc = (BYTE)(rs_gf_mul(acc, root) ^ codeword[j]);
        }
        out_synd[i] = acc;
        if (acc != 0u) {
            nonzero++;
        }
    }

    return nonzero;
}

/* ---- Berlekamp-Massey error-locator polynomial ---- */
/*
 * Computes Lambda(z) = 1 + Lambda[1]*z + ... + Lambda[L]*z^L (ascending order)
 * from syndrome array synd[0..nsym-1].
 * Returns degree L on success, or negative error code.
 */
WASM_EXPORT LONG rs_berlekamp_massey(const BYTE *synd, DWORD nsym, BYTE *out_lambda) {
    DWORD n;
    DWORD i;
    DWORD L;
    DWORD m;
    BYTE b;
    BYTE d;
    BYTE coef;

    rs_ensure_init();
    if (synd == NULL || out_lambda == NULL || nsym == 0u || nsym > RS_MAX_NSYM) {
        return RS_ERR_INVALID_PARAM;
    }

    rs_memzero(out_lambda, nsym + 1u);
    rs_memzero(g_bm_b, nsym + 1u);
    out_lambda[0] = 1u;
    g_bm_b[0]     = 1u;

    L = 0u;
    m = 1u;
    b = 1u;

    for (n = 0u; n < nsym; n++) {
        d = synd[n];
        for (i = 1u; i <= L; i++) {
            if (out_lambda[i] != 0u && synd[n - i] != 0u) {
                d ^= rs_gf_mul(out_lambda[i], synd[n - i]);
            }
        }

        if (d == 0u) {
            m++;
        } else {
            rs_memcpy(g_bm_t, out_lambda, nsym + 1u);
            coef = rs_gf_div(d, b);
            for (i = 0u; i + m <= nsym; i++) {
                if (g_bm_b[i] != 0u) {
                    out_lambda[i + m] ^= rs_gf_mul(coef, g_bm_b[i]);
                }
            }
            if (2u * L <= n) {
                L = n + 1u - L;
                rs_memcpy(g_bm_b, g_bm_t, nsym + 1u);
                b = d;
                m = 1u;
            } else {
                m++;
            }
        }
    }

    /* Trim trailing zero coefficients if any */
    while (L > 0u && out_lambda[L] == 0u) {
        L--;
    }

    return (LONG)L;
}

/* ---- Chien search root finder ---- */
/*
 * Finds byte positions pos in [0, total_len - 1] such that
 * Lambda(X^(-1)) == 0 where X = alpha^(total_len - 1 - pos).
 * Writes matching byte indices into out_err_pos[0..found-1].
 * Returns number of roots found, or negative error code.
 */
WASM_EXPORT LONG rs_chien_search(
    const BYTE *lambda,
    DWORD lambda_deg,
    DWORD total_len,
    BYTE *out_err_pos,
    DWORD max_pos
) {
    DWORD pos;
    DWORD p;
    DWORD i;
    DWORD found = 0u;
    BYTE x_inv;
    BYTE x_inv_pow;
    BYTE val;

    rs_ensure_init();
    if (lambda == NULL || out_err_pos == NULL || total_len == 0u || total_len > RS_MAX_CODEWORD) {
        return RS_ERR_INVALID_PARAM;
    }

    for (pos = 0u; pos < total_len; pos++) {
        p = total_len - 1u - pos;
        x_inv = g_gf_exp[(RS_GF_ORDER - (p % RS_GF_ORDER)) % RS_GF_ORDER];

        /* Evaluate Lambda(x_inv) = sum_{i=0}^{lambda_deg} lambda[i] * x_inv^i */
        val = lambda[0];
        x_inv_pow = 1u;
        for (i = 1u; i <= lambda_deg; i++) {
            x_inv_pow = rs_gf_mul(x_inv_pow, x_inv);
            if (lambda[i] != 0u) {
                val ^= rs_gf_mul(lambda[i], x_inv_pow);
            }
        }

        if (val == 0u) {
            if (found >= max_pos) {
                return RS_ERR_TOO_MANY_ERRORS;
            }
            out_err_pos[found] = (BYTE)pos;
            found++;
        }
    }

    return (LONG)found;
}

/* ---- Forney error-magnitude evaluator ---- */
/*
 * Computes Omega(z) = S(z) * Lambda(z) mod z^nsym, then evaluates:
 *   Y_j = X_j^(1 - fcr) * Omega(X_j^(-1)) / Lambda'(X_j^(-1))
 * for each error position err_pos[j] (j = 0..err_count-1).
 * Writes error magnitudes into out_err_mag[0..err_count-1].
 * Also stores Omega in out_omega[0..nsym-1] if non-NULL.
 * Returns err_count on success, or negative error code.
 */
WASM_EXPORT LONG rs_forney(
    const BYTE *synd,
    DWORD nsym,
    const BYTE *lambda,
    DWORD lambda_deg,
    const BYTE *err_pos,
    DWORD err_count,
    DWORD total_len,
    BYTE *out_err_mag,
    BYTE *out_omega
) {
    DWORD k;
    DWORD i;
    DWORD j;
    DWORD p;
    DWORD fcr_exp;
    BYTE *omega;
    BYTE x;
    BYTE x_inv;
    BYTE x_inv_pow;
    BYTE x_inv_sq;
    BYTE num;
    BYTE den;
    BYTE mag;

    rs_ensure_init();
    if (synd == NULL || lambda == NULL || err_pos == NULL || out_err_mag == NULL) {
        return RS_ERR_INVALID_PARAM;
    }
    if (nsym == 0u || nsym > RS_MAX_NSYM || total_len == 0u || total_len > RS_MAX_CODEWORD) {
        return RS_ERR_INVALID_PARAM;
    }

    omega = (out_omega != NULL) ? out_omega : g_omega_buf;
    rs_memzero(omega, nsym);

    /* Omega(z) = S(z) * Lambda(z) mod z^nsym */
    for (k = 0u; k < nsym; k++) {
        BYTE sum = 0u;
        DWORD max_i = (k < lambda_deg) ? k : lambda_deg;
        for (i = 0u; i <= max_i; i++) {
            if (lambda[i] != 0u && synd[k - i] != 0u) {
                sum ^= rs_gf_mul(lambda[i], synd[k - i]);
            }
        }
        omega[k] = sum;
    }

    /* Exponent for X_j^(1 - fcr) modulo 255 */
    fcr_exp = (RS_GF_ORDER + 1u - (g_fcr % RS_GF_ORDER)) % RS_GF_ORDER;

    for (j = 0u; j < err_count; j++) {
        p = total_len - 1u - (DWORD)err_pos[j];
        x = g_gf_exp[p % RS_GF_ORDER];
        x_inv = g_gf_exp[(RS_GF_ORDER - (p % RS_GF_ORDER)) % RS_GF_ORDER];

        /* Evaluate Omega(x_inv) */
        num = omega[0];
        x_inv_pow = 1u;
        for (i = 1u; i < nsym; i++) {
            x_inv_pow = rs_gf_mul(x_inv_pow, x_inv);
            if (omega[i] != 0u) {
                num ^= rs_gf_mul(omega[i], x_inv_pow);
            }
        }

        /* Evaluate formal derivative Lambda'(x_inv) (odd terms only in GF(2^8)) */
        den = 0u;
        x_inv_sq = rs_gf_mul(x_inv, x_inv);
        x_inv_pow = 1u;
        for (i = 1u; i <= lambda_deg; i += 2u) {
            if (lambda[i] != 0u) {
                den ^= rs_gf_mul(lambda[i], x_inv_pow);
            }
            x_inv_pow = rs_gf_mul(x_inv_pow, x_inv_sq);
        }

        if (den == 0u) {
            return RS_ERR_ZERO_DENOM;
        }

        mag = rs_gf_div(num, den);
        if (fcr_exp != 0u) {
            mag = rs_gf_mul(mag, rs_gf_pow(x, (LONG)fcr_exp));
        }
        out_err_mag[j] = mag;
    }

    return (LONG)err_count;
}

/* ---- Full Reed-Solomon decoder (in-place repair) ---- */
/*
 * Decodes and repairs codeword[0..total_len-1] in place.
 * Returns:
 *   0         if codeword had no errors.
 *   1..nsym/2 number of corrupted bytes repaired.
 *   < 0       if codeword is uncorrectable (original bytes are preserved).
 */
WASM_EXPORT LONG rs_decode(BYTE *codeword, DWORD total_len, DWORD nsym) {
    LONG nonzero;
    LONG lambda_deg;
    LONG err_count;
    LONG forney_rc;
    LONG post_nonzero;
    DWORD i;

    rs_ensure_init();
    if (codeword == NULL || nsym == 0u || nsym > RS_MAX_NSYM) {
        return RS_ERR_INVALID_PARAM;
    }
    if (total_len <= nsym || total_len > RS_MAX_CODEWORD) {
        return RS_ERR_INVALID_PARAM;
    }

    nonzero = rs_calc_syndromes(codeword, total_len, nsym, g_synd_buf);
    if (nonzero < 0) {
        return nonzero;
    }
    if (nonzero == 0) {
        return 0;
    }

    lambda_deg = rs_berlekamp_massey(g_synd_buf, nsym, g_lambda_buf);
    if (lambda_deg < 0) {
        return lambda_deg;
    }
    if (lambda_deg == 0) {
        return RS_ERR_UNCORRECTABLE;
    }
    if ((DWORD)lambda_deg > (nsym / 2u)) {
        return RS_ERR_TOO_MANY_ERRORS;
    }

    err_count = rs_chien_search(
        g_lambda_buf,
        (DWORD)lambda_deg,
        total_len,
        g_err_pos_buf,
        RS_GF_SIZE
    );
    if (err_count < 0) {
        return err_count;
    }
    if (err_count != lambda_deg) {
        return RS_ERR_ROOT_MISMATCH;
    }

    forney_rc = rs_forney(
        g_synd_buf,
        nsym,
        g_lambda_buf,
        (DWORD)lambda_deg,
        g_err_pos_buf,
        (DWORD)err_count,
        total_len,
        g_err_mag_buf,
        g_omega_buf
    );
    if (forney_rc < 0) {
        return forney_rc;
    }

    /* Back up original codeword so we can roll back if verification fails */
    rs_memcpy(g_backup_buf, codeword, total_len);

    for (i = 0u; i < (DWORD)err_count; i++) {
        codeword[g_err_pos_buf[i]] ^= g_err_mag_buf[i];
    }

    post_nonzero = rs_calc_syndromes(codeword, total_len, nsym, g_synd_buf);
    if (post_nonzero != 0) {
        rs_memcpy(codeword, g_backup_buf, total_len);
        return RS_ERR_UNCORRECTABLE;
    }

    return err_count;
}
