/*
 * RFC 3492 Punycode and IDNA ASCII-Compatible Encoding (xn--)
 * standalone wasm32-freestanding C port (backing normaliz.dll / dnsapi.dll).
 *
 * Origins and specifications:
 *   - IETF RFC 3492: Punycode: A Bootstring encoding of Unicode for IDNA
 *       Section 5 (Parameters):
 *         base = 36, tmin = 1, tmax = 26, skew = 38, damp = 700,
 *         initial_bias = 72, initial_n = 128 (0x80), delimiter = '-' (0x2D).
 *       Section 6.1 (Bias adaptation): adapt(delta, numpoints, firsttime).
 *       Section 6.2 (Decoding procedure): overflow-safe decode with case flags.
 *       Section 6.3 (Encoding procedure): overflow-safe encode with case flags.
 *       Section 7.1 (Sample strings A..S).
 *   - IETF RFC 3490 / RFC 5890-5891 (IDNA) and UTS #46:
 *       ACE prefix "xn--" (ASCII case-insensitive),
 *       label length limit 63 octets,
 *       domain name length limit 253 octets (254 with trailing root dot),
 *       label dot separators: U+002E ('.'), U+3002, U+FF0E, U+FF61.
 *   - IETF RFC 3629: UTF-8 encoding/decoding (strict: rejects overlong
 *       sequences, UTF-16 surrogates U+D800..U+DFFF, and > U+10FFFF).
 *
 * Notes on standalone behavior:
 *   - Static buffers only; zero imports; zero warnings; plain ASCII only.
 *   - All 8-bit parameters and byte buffers use uint8_t (BYTE) to avoid
 *     wasm32 signed char ABI sign-extension bugs.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint32_t DWORD;
typedef int32_t  INT32;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error / status codes ---- */

#define PUNY_OK              0
#define PUNY_ERR_INVALID    (-1)
#define PUNY_ERR_BAD_INPUT  (-2)
#define PUNY_ERR_OVERFLOW   (-3)
#define PUNY_ERR_BIG_OUTPUT (-4)
#define PUNY_ERR_BAD_UTF8   (-5)
#define PUNY_ERR_LABEL_LEN  (-6)
#define PUNY_ERR_DOMAIN_LEN (-7)
#define PUNY_ERR_EMPTY_LABEL (-8)

/* ---- RFC 3492 Bootstring parameters for Punycode ---- */

#define PUNY_BASE         36u
#define PUNY_TMIN         1u
#define PUNY_TMAX         26u
#define PUNY_SKEW         38u
#define PUNY_DAMP         700u
#define PUNY_INITIAL_BIAS 72u
#define PUNY_INITIAL_N    128u
#define PUNY_DELIMITER    0x2Du /* '-' */
#define PUNY_MAXINT       0xFFFFFFFFu
#define PUNY_MAX_UNICODE  0x10FFFFu

/* ---- IDNA domain limits ---- */

#define IDNA_MAX_LABEL_LEN  63u
#define IDNA_MAX_DOMAIN_LEN 253u

/* ---- Static scratch and working buffers (64 KiB wasm32 stack safety) ---- */

#define PUNY_SCRATCH_SIZE  16384u
#define PUNY_MAX_CP_BUF    1024u
#define PUNY_MAX_BYTE_BUF  4096u

static INT32    g_last_error = PUNY_OK;
static BYTE     g_scratch[PUNY_SCRATCH_SIZE];
static uint32_t g_work_cp[PUNY_MAX_CP_BUF];
static BYTE     g_work_label[PUNY_MAX_BYTE_BUF];
static BYTE     g_work_encoded[PUNY_MAX_BYTE_BUF];
static BYTE     g_work_domain[PUNY_MAX_BYTE_BUF];

/* ---- Internal helpers (no libc imports) ---- */

INTERNAL INT32 set_err(INT32 code) {
    g_last_error = code;
    return code;
}

INTERNAL uint32_t is_ascii_upper(uint32_t cp) {
    return (cp >= (uint32_t)'A' && cp <= (uint32_t)'Z') ? 1u : 0u;
}

INTERNAL uint32_t is_ascii_lower(uint32_t cp) {
    return (cp >= (uint32_t)'a' && cp <= (uint32_t)'z') ? 1u : 0u;
}

INTERNAL uint32_t ascii_to_lower(uint32_t cp) {
    if (is_ascii_upper(cp)) {
        return cp + 32u;
    }
    return cp;
}

INTERNAL uint32_t ascii_to_upper(uint32_t cp) {
    if (is_ascii_lower(cp)) {
        return cp - 32u;
    }
    return cp;
}

/*
 * RFC 3492 encode_basic: preserves case if flag is nonzero (uppercase)
 * or forces lowercase if flag is zero, only when bcp is an ASCII letter.
 */
INTERNAL BYTE encode_basic(uint32_t bcp, uint32_t flag) {
    bcp = bcp & 0x7Fu;
    if (flag != 0u) {
        if (is_ascii_lower(bcp)) {
            bcp = ascii_to_upper(bcp);
        }
    } else {
        if (is_ascii_upper(bcp)) {
            bcp = ascii_to_lower(bcp);
        }
    }
    return (BYTE)bcp;
}

INTERNAL void copy_bytes_local(BYTE *dst, const BYTE *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

INTERNAL uint32_t is_utf8_cont(BYTE b) {
    return ((b & 0xC0u) == 0x80u) ? 1u : 0u;
}

/* ---- Exported diagnostics and scratch buffer ---- */

WASM_EXPORT BYTE *puny_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t puny_scratch_size(void) {
    return PUNY_SCRATCH_SIZE;
}

WASM_EXPORT INT32 puny_last_error(void) {
    return g_last_error;
}

/* ---- RFC 3492 core primitives ---- */

/*
 * decode_digit(cp) returns the numeric value of a basic code point
 * (for use in representing integers) in the range 0 to base-1, or base
 * if cp does not represent a value.
 *   'A'..'Z' (65..90)   -> 0..25
 *   'a'..'z' (97..122)  -> 0..25
 *   '0'..'9' (48..57)   -> 26..35
 */
WASM_EXPORT uint32_t puny_decode_digit(uint32_t cp) {
    if (cp - 48u < 10u) {
        return cp - 22u;
    }
    if (cp - 65u < 26u) {
        return cp - 65u;
    }
    if (cp - 97u < 26u) {
        return cp - 97u;
    }
    return PUNY_BASE;
}

/*
 * encode_digit(d, flag) returns the basic code point whose value
 * (when used for representing integers) is d, which must be in 0..35.
 * Lowercase if flag == 0, uppercase if flag != 0.
 *   0..25  -> 'a'..'z' (or 'A'..'Z' if flag != 0)
 *   26..35 -> '0'..'9'
 */
WASM_EXPORT BYTE puny_encode_digit(uint32_t d, uint32_t flag) {
    uint32_t base_ch;
    if (d < 26u) {
        base_ch = (flag != 0u) ? (uint32_t)'A' : (uint32_t)'a';
        return (BYTE)(base_ch + d);
    }
    if (d < PUNY_BASE) {
        return (BYTE)((uint32_t)'0' + (d - 26u));
    }
    return (BYTE)'?';
}

/*
 * RFC 3492 Section 6.1 bias adaptation function.
 */
WASM_EXPORT uint32_t puny_adapt(uint32_t delta, uint32_t numpoints, uint32_t firsttime) {
    uint32_t k;
    if (numpoints == 0u) {
        return PUNY_INITIAL_BIAS;
    }
    delta = (firsttime != 0u) ? (delta / PUNY_DAMP) : (delta >> 1u);
    delta += delta / numpoints;

    for (k = 0u; delta > ((PUNY_BASE - PUNY_TMIN) * PUNY_TMAX) / 2u; k += PUNY_BASE) {
        delta /= (PUNY_BASE - PUNY_TMIN);
    }

    return k + (((PUNY_BASE - PUNY_TMIN + 1u) * delta) / (delta + PUNY_SKEW));
}

/* ---- UTF-8 <-> Unicode codepoint conversion (RFC 3629) ---- */

/*
 * Converts UTF-8 bytes to Unicode scalar values (uint32_t).
 * Rejects overlong encodings, UTF-16 surrogates (U+D800..U+DFFF),
 * values > U+10FFFF, and truncated or invalid continuation bytes.
 * Returns number of codepoints written, or negative PUNY_ERR_* code.
 */
WASM_EXPORT INT32 puny_utf8_to_cp(
    const BYTE *input,
    uint32_t input_len,
    uint32_t *output,
    uint32_t output_cap
) {
    uint32_t i = 0u;
    uint32_t out = 0u;

    if (input_len > 0u && !input) {
        return set_err(PUNY_ERR_INVALID);
    }
    if (output_cap > 0u && !output) {
        return set_err(PUNY_ERR_INVALID);
    }

    while (i < input_len) {
        BYTE b0 = input[i];
        uint32_t cp;

        if (b0 < 0x80u) {
            cp = (uint32_t)b0;
            i += 1u;
        } else if ((b0 & 0xE0u) == 0xC0u) {
            BYTE b1;
            if (i + 1u >= input_len) {
                return set_err(PUNY_ERR_BAD_UTF8);
            }
            b1 = input[i + 1u];
            if (!is_utf8_cont(b1)) {
                return set_err(PUNY_ERR_BAD_UTF8);
            }
            cp = ((uint32_t)(b0 & 0x1Fu) << 6u) | (uint32_t)(b1 & 0x3Fu);
            if (cp < 0x80u) {
                return set_err(PUNY_ERR_BAD_UTF8);
            }
            i += 2u;
        } else if ((b0 & 0xF0u) == 0xE0u) {
            BYTE b1, b2;
            if (i + 2u >= input_len) {
                return set_err(PUNY_ERR_BAD_UTF8);
            }
            b1 = input[i + 1u];
            b2 = input[i + 2u];
            if (!is_utf8_cont(b1) || !is_utf8_cont(b2)) {
                return set_err(PUNY_ERR_BAD_UTF8);
            }
            cp = ((uint32_t)(b0 & 0x0Fu) << 12u) |
                 ((uint32_t)(b1 & 0x3Fu) << 6u) |
                 (uint32_t)(b2 & 0x3Fu);
            if (cp < 0x800u || (cp >= 0xD800u && cp <= 0xDFFFu)) {
                return set_err(PUNY_ERR_BAD_UTF8);
            }
            i += 3u;
        } else if ((b0 & 0xF8u) == 0xF0u) {
            BYTE b1, b2, b3;
            if (i + 3u >= input_len) {
                return set_err(PUNY_ERR_BAD_UTF8);
            }
            b1 = input[i + 1u];
            b2 = input[i + 2u];
            b3 = input[i + 3u];
            if (!is_utf8_cont(b1) || !is_utf8_cont(b2) || !is_utf8_cont(b3)) {
                return set_err(PUNY_ERR_BAD_UTF8);
            }
            cp = ((uint32_t)(b0 & 0x07u) << 18u) |
                 ((uint32_t)(b1 & 0x3Fu) << 12u) |
                 ((uint32_t)(b2 & 0x3Fu) << 6u) |
                 (uint32_t)(b3 & 0x3Fu);
            if (cp < 0x10000u || cp > PUNY_MAX_UNICODE) {
                return set_err(PUNY_ERR_BAD_UTF8);
            }
            i += 4u;
        } else {
            return set_err(PUNY_ERR_BAD_UTF8);
        }

        if (out >= output_cap) {
            return set_err(PUNY_ERR_BIG_OUTPUT);
        }
        output[out++] = cp;
    }

    g_last_error = PUNY_OK;
    return (INT32)out;
}

/*
 * Converts Unicode scalar values (uint32_t) to UTF-8 bytes.
 * Rejects surrogates (U+D800..U+DFFF) and values > U+10FFFF.
 * Returns number of bytes written, or negative PUNY_ERR_* code.
 */
WASM_EXPORT INT32 puny_cp_to_utf8(
    const uint32_t *input,
    uint32_t input_len,
    BYTE *output,
    uint32_t output_cap
) {
    uint32_t i;
    uint32_t out = 0u;

    if (input_len > 0u && !input) {
        return set_err(PUNY_ERR_INVALID);
    }
    if (output_cap > 0u && !output) {
        return set_err(PUNY_ERR_INVALID);
    }

    for (i = 0u; i < input_len; i++) {
        uint32_t cp = input[i];
        if (cp > PUNY_MAX_UNICODE || (cp >= 0xD800u && cp <= 0xDFFFu)) {
            return set_err(PUNY_ERR_BAD_UTF8);
        }
        if (cp < 0x80u) {
            if (out + 1u > output_cap) {
                return set_err(PUNY_ERR_BIG_OUTPUT);
            }
            output[out++] = (BYTE)cp;
        } else if (cp < 0x800u) {
            if (out + 2u > output_cap) {
                return set_err(PUNY_ERR_BIG_OUTPUT);
            }
            output[out++] = (BYTE)(0xC0u | (cp >> 6u));
            output[out++] = (BYTE)(0x80u | (cp & 0x3Fu));
        } else if (cp < 0x10000u) {
            if (out + 3u > output_cap) {
                return set_err(PUNY_ERR_BIG_OUTPUT);
            }
            output[out++] = (BYTE)(0xE0u | (cp >> 12u));
            output[out++] = (BYTE)(0x80u | ((cp >> 6u) & 0x3Fu));
            output[out++] = (BYTE)(0x80u | (cp & 0x3Fu));
        } else {
            if (out + 4u > output_cap) {
                return set_err(PUNY_ERR_BIG_OUTPUT);
            }
            output[out++] = (BYTE)(0xF0u | (cp >> 18u));
            output[out++] = (BYTE)(0x80u | ((cp >> 12u) & 0x3Fu));
            output[out++] = (BYTE)(0x80u | ((cp >> 6u) & 0x3Fu));
            output[out++] = (BYTE)(0x80u | (cp & 0x3Fu));
        }
    }

    g_last_error = PUNY_OK;
    return (INT32)out;
}

/* ---- RFC 3492 Section 6.3: Punycode encode (codepoints -> ASCII) ---- */

/*
 * Encodes input_len Unicode code points into Punycode ASCII bytes.
 * case_flags is optional (may be NULL). When non-NULL, case_flags[j] != 0
 * emits uppercase for basic ASCII letters and sets the uppercase flag bit
 * on the final digit of the corresponding non-basic code point delta.
 * When case_flags is NULL, basic ASCII bytes are preserved as-is.
 *
 * Does NOT write a NUL terminator unless space is added by the caller.
 * Returns number of ASCII bytes written, or negative PUNY_ERR_* code.
 */
WASM_EXPORT INT32 puny_encode_cp(
    const uint32_t *input,
    uint32_t input_len,
    const BYTE *case_flags,
    BYTE *output,
    uint32_t output_cap
) {
    uint32_t n = PUNY_INITIAL_N;
    uint32_t delta = 0u;
    uint32_t bias = PUNY_INITIAL_BIAS;
    uint32_t h;
    uint32_t b;
    uint32_t out = 0u;
    uint32_t j;

    if (input_len > 0u && !input) {
        return set_err(PUNY_ERR_INVALID);
    }
    if (output_cap > 0u && !output) {
        return set_err(PUNY_ERR_INVALID);
    }

    /* Copy basic code points (< 0x80) verbatim (or with case_flags) */
    for (j = 0u; j < input_len; j++) {
        uint32_t cp = input[j];
        if (cp < PUNY_INITIAL_N) {
            if (out >= output_cap) {
                return set_err(PUNY_ERR_BIG_OUTPUT);
            }
            if (case_flags) {
                output[out++] = encode_basic(cp, (uint32_t)case_flags[j]);
            } else {
                output[out++] = (BYTE)cp;
            }
        } else if (cp > PUNY_MAX_UNICODE) {
            return set_err(PUNY_ERR_BAD_INPUT);
        }
    }

    h = out;
    b = out;

    /* Emit delimiter '-' if any basic code points were copied */
    if (b > 0u) {
        if (out >= output_cap) {
            return set_err(PUNY_ERR_BIG_OUTPUT);
        }
        output[out++] = (BYTE)PUNY_DELIMITER;
    }

    /* Main encoding loop */
    while (h < input_len) {
        uint32_t m = PUNY_MAXINT;
        for (j = 0u; j < input_len; j++) {
            uint32_t cp = input[j];
            if (cp >= n && cp < m) {
                m = cp;
            }
        }

        if (m - n > (PUNY_MAXINT - delta) / (h + 1u)) {
            return set_err(PUNY_ERR_OVERFLOW);
        }
        delta += (m - n) * (h + 1u);
        n = m;

        for (j = 0u; j < input_len; j++) {
            uint32_t cp = input[j];
            if (cp < n) {
                delta++;
                if (delta == 0u) {
                    return set_err(PUNY_ERR_OVERFLOW);
                }
            } else if (cp == n) {
                uint32_t q = delta;
                uint32_t k;
                for (k = PUNY_BASE; ; k += PUNY_BASE) {
                    uint32_t t;
                    if (out >= output_cap) {
                        return set_err(PUNY_ERR_BIG_OUTPUT);
                    }
                    if (k <= bias) {
                        t = PUNY_TMIN;
                    } else if (k >= bias + PUNY_TMAX) {
                        t = PUNY_TMAX;
                    } else {
                        t = k - bias;
                    }
                    if (q < t) {
                        break;
                    }
                    output[out++] = puny_encode_digit(t + ((q - t) % (PUNY_BASE - t)), 0u);
                    q = (q - t) / (PUNY_BASE - t);
                }

                output[out++] = puny_encode_digit(q, case_flags ? (uint32_t)case_flags[j] : 0u);
                bias = puny_adapt(delta, h + 1u, (h == b) ? 1u : 0u);
                delta = 0u;
                h++;
            }
        }

        delta++;
        if (delta == 0u) {
            return set_err(PUNY_ERR_OVERFLOW);
        }
        if (n == PUNY_MAXINT) {
            return set_err(PUNY_ERR_OVERFLOW);
        }
        n++;
    }

    g_last_error = PUNY_OK;
    return (INT32)out;
}

/* ---- RFC 3492 Section 6.2: Punycode decode (ASCII -> codepoints) ---- */

/*
 * Decodes a Punycode ASCII string into Unicode code points.
 * case_flags is optional (may be NULL). When non-NULL, receives 1 at
 * positions that had uppercase ASCII letters or uppercase final digits.
 *
 * Returns number of codepoints written, or negative PUNY_ERR_* code.
 */
WASM_EXPORT INT32 puny_decode_cp(
    const BYTE *input,
    uint32_t input_len,
    uint32_t *output,
    uint32_t output_cap,
    BYTE *case_flags
) {
    uint32_t n = PUNY_INITIAL_N;
    uint32_t i = 0u;
    uint32_t bias = PUNY_INITIAL_BIAS;
    uint32_t b = 0u;
    uint32_t j;
    uint32_t in_idx;
    uint32_t out = 0u;
    uint32_t found_delim = 0u;

    if (input_len > 0u && !input) {
        return set_err(PUNY_ERR_INVALID);
    }
    if (output_cap > 0u && !output) {
        return set_err(PUNY_ERR_INVALID);
    }

    /* Find the last delimiter '-' */
    for (j = 0u; j < input_len; j++) {
        if (input[j] == (BYTE)PUNY_DELIMITER) {
            b = j;
            found_delim = 1u;
        }
    }

    if (found_delim) {
        if (b > output_cap) {
            return set_err(PUNY_ERR_BIG_OUTPUT);
        }
        for (j = 0u; j < b; j++) {
            uint32_t cp = (uint32_t)input[j];
            if (cp >= PUNY_INITIAL_N) {
                return set_err(PUNY_ERR_BAD_INPUT);
            }
            output[out] = cp;
            if (case_flags) {
                case_flags[out] = (BYTE)is_ascii_upper(cp);
            }
            out++;
        }
        in_idx = b + 1u;
    } else {
        in_idx = 0u;
    }

    /* Main decoding loop */
    while (in_idx < input_len) {
        uint32_t oldi = i;
        uint32_t w = 1u;
        uint32_t k;
        uint32_t last_byte = 0u;

        for (k = PUNY_BASE; ; k += PUNY_BASE) {
            uint32_t digit;
            uint32_t t;

            if (in_idx >= input_len) {
                return set_err(PUNY_ERR_BAD_INPUT);
            }
            last_byte = (uint32_t)input[in_idx++];
            digit = puny_decode_digit(last_byte);
            if (digit >= PUNY_BASE) {
                return set_err(PUNY_ERR_BAD_INPUT);
            }
            if (digit > (PUNY_MAXINT - i) / w) {
                return set_err(PUNY_ERR_OVERFLOW);
            }
            i += digit * w;

            if (k <= bias) {
                t = PUNY_TMIN;
            } else if (k >= bias + PUNY_TMAX) {
                t = PUNY_TMAX;
            } else {
                t = k - bias;
            }
            if (digit < t) {
                break;
            }
            if (w > PUNY_MAXINT / (PUNY_BASE - t)) {
                return set_err(PUNY_ERR_OVERFLOW);
            }
            w *= (PUNY_BASE - t);
        }

        bias = puny_adapt(i - oldi, out + 1u, (oldi == 0u) ? 1u : 0u);

        if (i / (out + 1u) > PUNY_MAXINT - n) {
            return set_err(PUNY_ERR_OVERFLOW);
        }
        n += i / (out + 1u);
        if (n > PUNY_MAX_UNICODE) {
            return set_err(PUNY_ERR_BAD_INPUT);
        }
        i %= (out + 1u);

        if (out >= output_cap) {
            return set_err(PUNY_ERR_BIG_OUTPUT);
        }

        /* Shift output right to insert n at index i */
        for (j = out; j > i; j--) {
            output[j] = output[j - 1u];
            if (case_flags) {
                case_flags[j] = case_flags[j - 1u];
            }
        }
        output[i] = n;
        if (case_flags) {
            case_flags[i] = (BYTE)is_ascii_upper(last_byte);
        }
        out++;
        i++;
    }

    g_last_error = PUNY_OK;
    return (INT32)out;
}

/* ---- UTF-8 convenience wrappers for raw Punycode ---- */

WASM_EXPORT INT32 puny_encode_utf8(
    const BYTE *input,
    uint32_t input_len,
    BYTE *output,
    uint32_t output_cap
) {
    INT32 cp_len = puny_utf8_to_cp(input, input_len, g_work_cp, PUNY_MAX_CP_BUF);
    if (cp_len < 0) {
        return cp_len;
    }
    return puny_encode_cp(g_work_cp, (uint32_t)cp_len, NULL, output, output_cap);
}

WASM_EXPORT INT32 puny_decode_utf8(
    const BYTE *input,
    uint32_t input_len,
    BYTE *output,
    uint32_t output_cap
) {
    INT32 cp_len = puny_decode_cp(input, input_len, g_work_cp, PUNY_MAX_CP_BUF, NULL);
    if (cp_len < 0) {
        return cp_len;
    }
    return puny_cp_to_utf8(g_work_cp, (uint32_t)cp_len, output, output_cap);
}

/* ---- IDNA label & dotted-domain conversion (xn--) ---- */

/*
 * Returns 1 if cp is an IDNA label separator dot:
 *   U+002E (FULL STOP '.')
 *   U+3002 (IDEOGRAPHIC FULL STOP)
 *   U+FF0E (FULLWIDTH FULL STOP)
 *   U+FF61 (HALFWIDTH IDEOGRAPHIC FULL STOP)
 */
WASM_EXPORT uint32_t idna_is_label_dot(uint32_t cp) {
    if (cp == 0x002Eu || cp == 0x3002u || cp == 0xFF0Eu || cp == 0xFF61u) {
        return 1u;
    }
    return 0u;
}

/*
 * Returns 1 if label starts with ASCII case-insensitive "xn--".
 */
WASM_EXPORT uint32_t idna_has_ace_prefix(const BYTE *label, uint32_t label_len) {
    if (!label || label_len < 4u) {
        return 0u;
    }
    if (ascii_to_lower((uint32_t)label[0]) == (uint32_t)'x' &&
        ascii_to_lower((uint32_t)label[1]) == (uint32_t)'n' &&
        label[2] == (BYTE)'-' &&
        label[3] == (BYTE)'-') {
        return 1u;
    }
    return 0u;
}

/*
 * Converts a single UTF-8 label to ASCII (ACE "xn--" if non-ASCII present).
 * Enforces label length <= 63 octets.
 */
WASM_EXPORT INT32 idna_to_ascii_label(
    const BYTE *input,
    uint32_t input_len,
    BYTE *output,
    uint32_t output_cap
) {
    INT32 cp_len;
    uint32_t has_non_ascii = 0u;
    uint32_t i;

    if (input_len == 0u) {
        return set_err(PUNY_ERR_EMPTY_LABEL);
    }
    if (!input || (output_cap > 0u && !output)) {
        return set_err(PUNY_ERR_INVALID);
    }

    cp_len = puny_utf8_to_cp(input, input_len, g_work_cp, PUNY_MAX_CP_BUF);
    if (cp_len < 0) {
        return cp_len;
    }

    for (i = 0u; i < (uint32_t)cp_len; i++) {
        if (g_work_cp[i] >= PUNY_INITIAL_N) {
            has_non_ascii = 1u;
            break;
        }
    }

    if (!has_non_ascii) {
        if (input_len > IDNA_MAX_LABEL_LEN) {
            return set_err(PUNY_ERR_LABEL_LEN);
        }
        if (input_len > output_cap) {
            return set_err(PUNY_ERR_BIG_OUTPUT);
        }
        copy_bytes_local(output, input, input_len);
        g_last_error = PUNY_OK;
        return (INT32)input_len;
    }

    {
        INT32 enc_len = puny_encode_cp(
            g_work_cp,
            (uint32_t)cp_len,
            NULL,
            g_work_encoded,
            PUNY_MAX_BYTE_BUF
        );
        uint32_t total_len;
        if (enc_len < 0) {
            return enc_len;
        }
        total_len = 4u + (uint32_t)enc_len;
        if (total_len > IDNA_MAX_LABEL_LEN) {
            return set_err(PUNY_ERR_LABEL_LEN);
        }
        if (total_len > output_cap) {
            return set_err(PUNY_ERR_BIG_OUTPUT);
        }
        output[0] = (BYTE)'x';
        output[1] = (BYTE)'n';
        output[2] = (BYTE)'-';
        output[3] = (BYTE)'-';
        copy_bytes_local(output + 4u, g_work_encoded, (uint32_t)enc_len);
        g_last_error = PUNY_OK;
        return (INT32)total_len;
    }
}

/*
 * Converts a single ASCII/ACE ("xn--") or UTF-8 label to Unicode UTF-8.
 */
WASM_EXPORT INT32 idna_to_unicode_label(
    const BYTE *input,
    uint32_t input_len,
    BYTE *output,
    uint32_t output_cap
) {
    if (input_len == 0u) {
        return set_err(PUNY_ERR_EMPTY_LABEL);
    }
    if (!input || (output_cap > 0u && !output)) {
        return set_err(PUNY_ERR_INVALID);
    }

    if (idna_has_ace_prefix(input, input_len)) {
        INT32 cp_len;
        if (input_len == 4u) {
            return set_err(PUNY_ERR_BAD_INPUT);
        }
        cp_len = puny_decode_cp(
            input + 4u,
            input_len - 4u,
            g_work_cp,
            PUNY_MAX_CP_BUF,
            NULL
        );
        if (cp_len < 0) {
            return cp_len;
        }
        return puny_cp_to_utf8(g_work_cp, (uint32_t)cp_len, output, output_cap);
    }

    if (input_len > output_cap) {
        return set_err(PUNY_ERR_BIG_OUTPUT);
    }
    copy_bytes_local(output, input, input_len);
    g_last_error = PUNY_OK;
    return (INT32)input_len;
}

/*
 * Converts a full dotted UTF-8 domain name to ASCII ACE (xn--).
 * Normalizes dot variants U+3002, U+FF0E, and U+FF61 to '.'.
 * Enforces label length <= 63 and domain length <= 253 (254 with trailing '.').
 * Rejects leading dot and consecutive empty labels (e.g. "a..b").
 */
WASM_EXPORT INT32 idna_to_ascii(
    const BYTE *domain,
    uint32_t domain_len,
    BYTE *output,
    uint32_t output_cap
) {
    INT32 cp_len;
    uint32_t i = 0u;
    uint32_t out = 0u;
    uint32_t trailing_dot = 0u;

    if (domain_len == 0u) {
        g_last_error = PUNY_OK;
        return 0;
    }
    if (!domain || (output_cap > 0u && !output)) {
        return set_err(PUNY_ERR_INVALID);
    }

    cp_len = puny_utf8_to_cp(domain, domain_len, g_work_cp, PUNY_MAX_CP_BUF);
    if (cp_len < 0) {
        return cp_len;
    }

    /* Copy into static domain buffer to preserve across label conversion */
    {
        uint32_t total_cp = (uint32_t)cp_len;
        uint32_t start = 0u;

        /* Serialize back per label using dot detection */
        for (i = 0u; i <= total_cp; i++) {
            uint32_t at_end = (i == total_cp) ? 1u : 0u;
            uint32_t is_dot = (!at_end && idna_is_label_dot(g_work_cp[i])) ? 1u : 0u;

            if (at_end || is_dot) {
                uint32_t seg_cp_len = i - start;
                if (seg_cp_len == 0u) {
                    if (at_end && total_cp > 0u && out > 0u) {
                        /* Single trailing root dot already emitted */
                        trailing_dot = 1u;
                        break;
                    }
                    return set_err(PUNY_ERR_EMPTY_LABEL);
                }

                /* Encode segment */
                {
                    uint32_t k;
                    uint32_t has_non_ascii = 0u;
                    for (k = start; k < i; k++) {
                        if (g_work_cp[k] >= PUNY_INITIAL_N) {
                            has_non_ascii = 1u;
                            break;
                        }
                    }

                    if (!has_non_ascii) {
                        if (seg_cp_len > IDNA_MAX_LABEL_LEN) {
                            return set_err(PUNY_ERR_LABEL_LEN);
                        }
                        if (out + seg_cp_len > PUNY_MAX_BYTE_BUF) {
                            return set_err(PUNY_ERR_BIG_OUTPUT);
                        }
                        for (k = 0u; k < seg_cp_len; k++) {
                            g_work_domain[out++] = (BYTE)g_work_cp[start + k];
                        }
                    } else {
                        INT32 enc_len = puny_encode_cp(
                            g_work_cp + start,
                            seg_cp_len,
                            NULL,
                            g_work_encoded,
                            PUNY_MAX_BYTE_BUF
                        );
                        uint32_t label_len;
                        if (enc_len < 0) {
                            return enc_len;
                        }
                        label_len = 4u + (uint32_t)enc_len;
                        if (label_len > IDNA_MAX_LABEL_LEN) {
                            return set_err(PUNY_ERR_LABEL_LEN);
                        }
                        if (out + label_len > PUNY_MAX_BYTE_BUF) {
                            return set_err(PUNY_ERR_BIG_OUTPUT);
                        }
                        g_work_domain[out++] = (BYTE)'x';
                        g_work_domain[out++] = (BYTE)'n';
                        g_work_domain[out++] = (BYTE)'-';
                        g_work_domain[out++] = (BYTE)'-';
                        copy_bytes_local(g_work_domain + out, g_work_encoded, (uint32_t)enc_len);
                        out += (uint32_t)enc_len;
                    }
                }

                if (is_dot) {
                    if (out + 1u > PUNY_MAX_BYTE_BUF) {
                        return set_err(PUNY_ERR_BIG_OUTPUT);
                    }
                    g_work_domain[out++] = (BYTE)'.';
                }
                start = i + 1u;
            }
        }
    }

    if (out > IDNA_MAX_DOMAIN_LEN + trailing_dot) {
        return set_err(PUNY_ERR_DOMAIN_LEN);
    }
    if (out > output_cap) {
        return set_err(PUNY_ERR_BIG_OUTPUT);
    }
    copy_bytes_local(output, g_work_domain, out);
    g_last_error = PUNY_OK;
    return (INT32)out;
}

/*
 * Converts a full dotted domain name (ASCII ACE or UTF-8) to Unicode UTF-8.
 * Normalizes dot variants U+3002, U+FF0E, and U+FF61 to '.'.
 * Rejects leading dot and consecutive empty labels (e.g. "a..b").
 */
WASM_EXPORT INT32 idna_to_unicode(
    const BYTE *domain,
    uint32_t domain_len,
    BYTE *output,
    uint32_t output_cap
) {
    INT32 cp_len;
    uint32_t i;
    uint32_t start = 0u;
    uint32_t out = 0u;
    uint32_t total_cp;

    if (domain_len == 0u) {
        g_last_error = PUNY_OK;
        return 0;
    }
    if (!domain || (output_cap > 0u && !output)) {
        return set_err(PUNY_ERR_INVALID);
    }

    cp_len = puny_utf8_to_cp(domain, domain_len, g_work_cp, PUNY_MAX_CP_BUF);
    if (cp_len < 0) {
        return cp_len;
    }
    total_cp = (uint32_t)cp_len;

    for (i = 0u; i <= total_cp; i++) {
        uint32_t at_end = (i == total_cp) ? 1u : 0u;
        uint32_t is_dot = (!at_end && idna_is_label_dot(g_work_cp[i])) ? 1u : 0u;

        if (at_end || is_dot) {
            uint32_t seg_cp_len = i - start;
            INT32 utf8_seg_len;
            INT32 lbl_out_len;

            if (seg_cp_len == 0u) {
                if (at_end && total_cp > 0u && out > 0u) {
                    break;
                }
                return set_err(PUNY_ERR_EMPTY_LABEL);
            }

            utf8_seg_len = puny_cp_to_utf8(
                g_work_cp + start,
                seg_cp_len,
                g_work_label,
                PUNY_MAX_BYTE_BUF
            );
            if (utf8_seg_len < 0) {
                return utf8_seg_len;
            }

            /*
             * Preserve g_work_cp across idna_to_unicode_label:
             * decode directly without calling idna_to_unicode_label
             * (which shares g_work_cp).
             */
            if (idna_has_ace_prefix(g_work_label, (uint32_t)utf8_seg_len)) {
                static uint32_t s_dec_cp[PUNY_MAX_CP_BUF];
                INT32 dec_len;
                if ((uint32_t)utf8_seg_len == 4u) {
                    return set_err(PUNY_ERR_BAD_INPUT);
                }
                dec_len = puny_decode_cp(
                    g_work_label + 4u,
                    (uint32_t)utf8_seg_len - 4u,
                    s_dec_cp,
                    PUNY_MAX_CP_BUF,
                    NULL
                );
                if (dec_len < 0) {
                    return dec_len;
                }
                lbl_out_len = puny_cp_to_utf8(
                    s_dec_cp,
                    (uint32_t)dec_len,
                    g_work_encoded,
                    PUNY_MAX_BYTE_BUF
                );
                if (lbl_out_len < 0) {
                    return lbl_out_len;
                }
            } else {
                copy_bytes_local(g_work_encoded, g_work_label, (uint32_t)utf8_seg_len);
                lbl_out_len = utf8_seg_len;
            }

            if (out + (uint32_t)lbl_out_len > PUNY_MAX_BYTE_BUF) {
                return set_err(PUNY_ERR_BIG_OUTPUT);
            }
            copy_bytes_local(g_work_domain + out, g_work_encoded, (uint32_t)lbl_out_len);
            out += (uint32_t)lbl_out_len;

            if (is_dot) {
                if (out + 1u > PUNY_MAX_BYTE_BUF) {
                    return set_err(PUNY_ERR_BIG_OUTPUT);
                }
                g_work_domain[out++] = (BYTE)'.';
            }
            start = i + 1u;
        }
    }

    if (out > output_cap) {
        return set_err(PUNY_ERR_BIG_OUTPUT);
    }
    copy_bytes_local(output, g_work_domain, out);
    g_last_error = PUNY_OK;
    return (INT32)out;
}
