/*
 * Standalone freestanding wasm32 checksum and non-cryptographic hash core.
 *
 * Backing libraries:
 *   - ntdll.dll (RtlComputeCrc32)
 *   - zlib / compression and framing checksums (Adler-32, CRC-32)
 *   - storage, network, and hash-table primitives (CRC-32C, CRC-64, SipHash, MurmurHash3)
 *
 * Algorithms:
 *   - CRC-8:  SMBus (poly 0x07), Dallas/Maxim DOW (poly 0x31, reflected 0x8C)
 *   - CRC-16: CCITT-FALSE / IBM-3740 (0x1021), XMODEM (0x1021),
 *             MODBUS (0x8005, reflected 0xA001), ARC / IBM (0x8005, reflected 0xA001)
 *   - CRC-32: IEEE 802.3 / ISO-HDLC (reflected 0xEDB88320),
 *             Castagnoli / ISCSI CRC-32C (reflected 0x82F63B78),
 *             Koopman CRC-32K (reflected 0xEB31D82E)
 *   - CRC-64: ECMA-182 (normal 0x42F0E1EBA9EA3693),
 *             XZ (reflected 0xC96C5795D7870F42)
 *   - Fletcher-16, Fletcher-32
 *   - Adler-32 (RFC 1950)
 *   - FNV-1a 32-bit and 64-bit
 *   - SipHash-2-4 (Aumasson-Bernstein / RFC 7011 reference)
 *   - MurmurHash3_x86_32 (Austin Appleby)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Large buffers and lookup tables are static (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + volatile loops).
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

/* ---- Version ---- */

#define CHK_VERSION 0x00010000u

/* ---- Scratch buffer for JS/wasm interop ---- */

#define CHK_SCRATCH_CAP 65536u
static BYTE g_scratch[CHK_SCRATCH_CAP];

/* ---- Volatile memory helpers (prevent clang emitting memset/memcpy imports) ---- */

INTERNAL void chk_memzero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void chk_memcpy(void *dst, const void *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL DWORD chk_load_le32(const BYTE *p) {
    return ((DWORD)p[0])
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL QWORD chk_load_le64(const BYTE *p) {
    return ((QWORD)p[0])
         | ((QWORD)p[1] << 8)
         | ((QWORD)p[2] << 16)
         | ((QWORD)p[3] << 24)
         | ((QWORD)p[4] << 32)
         | ((QWORD)p[5] << 40)
         | ((QWORD)p[6] << 48)
         | ((QWORD)p[7] << 56);
}

INTERNAL void chk_store_le64(BYTE *p, QWORD v) {
    p[0] = (BYTE)(v);
    p[1] = (BYTE)(v >> 8);
    p[2] = (BYTE)(v >> 16);
    p[3] = (BYTE)(v >> 24);
    p[4] = (BYTE)(v >> 32);
    p[5] = (BYTE)(v >> 40);
    p[6] = (BYTE)(v >> 48);
    p[7] = (BYTE)(v >> 56);
}

INTERNAL DWORD chk_rotl32(DWORD x, unsigned r) {
    return (x << r) | (x >> (32u - r));
}

INTERNAL QWORD chk_rotl64(QWORD x, unsigned r) {
    return (x << r) | (x >> (64u - r));
}

INTERNAL BYTE chk_reflect8(BYTE x) {
    BYTE r = 0u;
    unsigned i;
    for (i = 0u; i < 8u; i++) {
        r = (BYTE)((r << 1) | (x & 1u));
        x >>= 1;
    }
    return r;
}

INTERNAL WORD chk_reflect16(WORD x) {
    WORD r = 0u;
    unsigned i;
    for (i = 0u; i < 16u; i++) {
        r = (WORD)((r << 1) | (x & 1u));
        x >>= 1;
    }
    return r;
}

INTERNAL DWORD chk_reflect32(DWORD x) {
    DWORD r = 0u;
    unsigned i;
    for (i = 0u; i < 32u; i++) {
        r = (r << 1) | (x & 1u);
        x >>= 1;
    }
    return r;
}

INTERNAL QWORD chk_reflect64(QWORD x) {
    QWORD r = 0u;
    unsigned i;
    for (i = 0u; i < 64u; i++) {
        r = (r << 1) | (x & 1ULL);
        x >>= 1;
    }
    return r;
}

/* ---- Lookup tables (static, lazily initialized) ---- */

static int g_tables_ready = 0;

static BYTE  g_tbl_crc8_smbus[256];
static BYTE  g_tbl_crc8_maxim[256];
static WORD  g_tbl_crc16_ccitt[256];
static WORD  g_tbl_crc16_ibm_ref[256];
static DWORD g_tbl_crc32_ieee[256];
static DWORD g_tbl_crc32_castagnoli[256];
static DWORD g_tbl_crc32_koopman[256];
static QWORD g_tbl_crc64_ecma[256];
static QWORD g_tbl_crc64_xz[256];

INTERNAL void chk_make_tbl8_normal(BYTE tbl[256], BYTE poly) {
    unsigned i, j;
    for (i = 0u; i < 256u; i++) {
        BYTE c = (BYTE)i;
        for (j = 0u; j < 8u; j++) {
            c = (c & 0x80u) ? (BYTE)((c << 1) ^ poly) : (BYTE)(c << 1);
        }
        tbl[i] = c;
    }
}

INTERNAL void chk_make_tbl8_reflected(BYTE tbl[256], BYTE poly_ref) {
    unsigned i, j;
    for (i = 0u; i < 256u; i++) {
        BYTE c = (BYTE)i;
        for (j = 0u; j < 8u; j++) {
            c = (c & 1u) ? (BYTE)((c >> 1) ^ poly_ref) : (BYTE)(c >> 1);
        }
        tbl[i] = c;
    }
}

INTERNAL void chk_make_tbl16_normal(WORD tbl[256], WORD poly) {
    unsigned i, j;
    for (i = 0u; i < 256u; i++) {
        WORD c = (WORD)(i << 8);
        for (j = 0u; j < 8u; j++) {
            c = (c & 0x8000u) ? (WORD)((c << 1) ^ poly) : (WORD)(c << 1);
        }
        tbl[i] = c;
    }
}

INTERNAL void chk_make_tbl16_reflected(WORD tbl[256], WORD poly_ref) {
    unsigned i, j;
    for (i = 0u; i < 256u; i++) {
        WORD c = (WORD)i;
        for (j = 0u; j < 8u; j++) {
            c = (c & 1u) ? (WORD)((c >> 1) ^ poly_ref) : (WORD)(c >> 1);
        }
        tbl[i] = c;
    }
}

INTERNAL void chk_make_tbl32_reflected(DWORD tbl[256], DWORD poly_ref) {
    unsigned i, j;
    for (i = 0u; i < 256u; i++) {
        DWORD c = (DWORD)i;
        for (j = 0u; j < 8u; j++) {
            c = (c & 1u) ? ((c >> 1) ^ poly_ref) : (c >> 1);
        }
        tbl[i] = c;
    }
}

INTERNAL void chk_make_tbl64_normal(QWORD tbl[256], QWORD poly) {
    unsigned i, j;
    for (i = 0u; i < 256u; i++) {
        QWORD c = (QWORD)i << 56;
        for (j = 0u; j < 8u; j++) {
            c = (c & 0x8000000000000000ULL) ? ((c << 1) ^ poly) : (c << 1);
        }
        tbl[i] = c;
    }
}

INTERNAL void chk_make_tbl64_reflected(QWORD tbl[256], QWORD poly_ref) {
    unsigned i, j;
    for (i = 0u; i < 256u; i++) {
        QWORD c = (QWORD)i;
        for (j = 0u; j < 8u; j++) {
            c = (c & 1ULL) ? ((c >> 1) ^ poly_ref) : (c >> 1);
        }
        tbl[i] = c;
    }
}

WASM_EXPORT void chk_init_tables(void) {
    if (g_tables_ready) {
        return;
    }
    chk_make_tbl8_normal(g_tbl_crc8_smbus, 0x07u);
    chk_make_tbl8_reflected(g_tbl_crc8_maxim, 0x8Cu);
    chk_make_tbl16_normal(g_tbl_crc16_ccitt, 0x1021u);
    chk_make_tbl16_reflected(g_tbl_crc16_ibm_ref, 0xA001u);
    chk_make_tbl32_reflected(g_tbl_crc32_ieee, 0xEDB88320u);
    chk_make_tbl32_reflected(g_tbl_crc32_castagnoli, 0x82F63B78u);
    chk_make_tbl32_reflected(g_tbl_crc32_koopman, 0xEB31D82Eu);
    chk_make_tbl64_normal(g_tbl_crc64_ecma, 0x42F0E1EBA9EA3693ULL);
    chk_make_tbl64_reflected(g_tbl_crc64_xz, 0xC96C5795D7870F42ULL);
    g_tables_ready = 1;
}

INTERNAL void chk_ensure_tables(void) {
    if (!g_tables_ready) {
        chk_init_tables();
    }
}

/* ---- Version and scratch exports ---- */

WASM_EXPORT DWORD chk_version(void) {
    return CHK_VERSION;
}

WASM_EXPORT BYTE *chk_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD chk_scratch_cap(void) {
    return CHK_SCRATCH_CAP;
}

/* ---- CRC-8 ---- */

WASM_EXPORT BYTE crc8_smbus_update(BYTE crc, const BYTE *data, DWORD len) {
    DWORD i;
    chk_ensure_tables();
    if (!data || len == 0u) {
        return crc;
    }
    for (i = 0u; i < len; i++) {
        crc = g_tbl_crc8_smbus[crc ^ data[i]];
    }
    return crc;
}

WASM_EXPORT BYTE crc8_smbus(const BYTE *data, DWORD len) {
    return crc8_smbus_update(0x00u, data, len);
}

WASM_EXPORT BYTE crc8_maxim_update(BYTE crc, const BYTE *data, DWORD len) {
    DWORD i;
    chk_ensure_tables();
    if (!data || len == 0u) {
        return crc;
    }
    for (i = 0u; i < len; i++) {
        crc = g_tbl_crc8_maxim[crc ^ data[i]];
    }
    return crc;
}

WASM_EXPORT BYTE crc8_maxim(const BYTE *data, DWORD len) {
    return crc8_maxim_update(0x00u, data, len);
}

/* ---- CRC-16 ---- */

WASM_EXPORT WORD crc16_ccitt_false_update(WORD crc, const BYTE *data, DWORD len) {
    DWORD i;
    chk_ensure_tables();
    if (!data || len == 0u) {
        return crc;
    }
    for (i = 0u; i < len; i++) {
        crc = (WORD)((crc << 8) ^ g_tbl_crc16_ccitt[((crc >> 8) ^ data[i]) & 0xFFu]);
    }
    return crc;
}

WASM_EXPORT WORD crc16_ccitt_false(const BYTE *data, DWORD len) {
    return crc16_ccitt_false_update(0xFFFFu, data, len);
}

WASM_EXPORT WORD crc16_xmodem_update(WORD crc, const BYTE *data, DWORD len) {
    return crc16_ccitt_false_update(crc, data, len);
}

WASM_EXPORT WORD crc16_xmodem(const BYTE *data, DWORD len) {
    return crc16_ccitt_false_update(0x0000u, data, len);
}

WASM_EXPORT WORD crc16_ibm_ref_update(WORD crc, const BYTE *data, DWORD len) {
    DWORD i;
    chk_ensure_tables();
    if (!data || len == 0u) {
        return crc;
    }
    for (i = 0u; i < len; i++) {
        crc = (WORD)((crc >> 8) ^ g_tbl_crc16_ibm_ref[(crc ^ data[i]) & 0xFFu]);
    }
    return crc;
}

WASM_EXPORT WORD crc16_modbus_update(WORD crc, const BYTE *data, DWORD len) {
    return crc16_ibm_ref_update(crc, data, len);
}

WASM_EXPORT WORD crc16_modbus(const BYTE *data, DWORD len) {
    return crc16_ibm_ref_update(0xFFFFu, data, len);
}

WASM_EXPORT WORD crc16_arc_update(WORD crc, const BYTE *data, DWORD len) {
    return crc16_ibm_ref_update(crc, data, len);
}

WASM_EXPORT WORD crc16_arc(const BYTE *data, DWORD len) {
    return crc16_ibm_ref_update(0x0000u, data, len);
}

/* ---- CRC-32 ---- */

INTERNAL DWORD crc32_ref_table_update(DWORD crc, const BYTE *data, DWORD len, const DWORD tbl[256]) {
    DWORD i;
    if (!data || len == 0u) {
        return crc;
    }
    for (i = 0u; i < len; i++) {
        crc = (crc >> 8) ^ tbl[(crc ^ data[i]) & 0xFFu];
    }
    return crc;
}

/* Streaming update takes and returns the inverted-state CRC (pass 0 for initial). */
WASM_EXPORT DWORD crc32_ieee_update(DWORD crc, const BYTE *data, DWORD len) {
    chk_ensure_tables();
    return ~crc32_ref_table_update(~crc, data, len, g_tbl_crc32_ieee);
}

WASM_EXPORT DWORD crc32_ieee(const BYTE *data, DWORD len) {
    return crc32_ieee_update(0u, data, len);
}

WASM_EXPORT DWORD crc32c_update(DWORD crc, const BYTE *data, DWORD len) {
    chk_ensure_tables();
    return ~crc32_ref_table_update(~crc, data, len, g_tbl_crc32_castagnoli);
}

WASM_EXPORT DWORD crc32c(const BYTE *data, DWORD len) {
    return crc32c_update(0u, data, len);
}

WASM_EXPORT DWORD crc32_koopman_update(DWORD crc, const BYTE *data, DWORD len) {
    chk_ensure_tables();
    return ~crc32_ref_table_update(~crc, data, len, g_tbl_crc32_koopman);
}

WASM_EXPORT DWORD crc32_koopman(const BYTE *data, DWORD len) {
    return crc32_koopman_update(0u, data, len);
}

/* ---- CRC-64 ---- */

WASM_EXPORT QWORD crc64_ecma_update(QWORD crc, const BYTE *data, DWORD len) {
    DWORD i;
    chk_ensure_tables();
    if (!data || len == 0u) {
        return crc;
    }
    for (i = 0u; i < len; i++) {
        crc = (crc << 8) ^ g_tbl_crc64_ecma[(BYTE)((crc >> 56) ^ data[i])];
    }
    return crc;
}

WASM_EXPORT QWORD crc64_ecma(const BYTE *data, DWORD len) {
    return crc64_ecma_update(0ULL, data, len);
}

WASM_EXPORT QWORD crc64_xz_update(QWORD crc, const BYTE *data, DWORD len) {
    DWORD i;
    QWORD state;
    chk_ensure_tables();
    if (!data || len == 0u) {
        return crc;
    }
    state = ~crc;
    for (i = 0u; i < len; i++) {
        state = (state >> 8) ^ g_tbl_crc64_xz[(BYTE)(state ^ data[i])];
    }
    return ~state;
}

WASM_EXPORT QWORD crc64_xz(const BYTE *data, DWORD len) {
    return crc64_xz_update(0ULL, data, len);
}

/* ---- Generic parameterized CRC helpers ---- */

WASM_EXPORT BYTE crc_generic_8(
    const BYTE *data,
    DWORD len,
    BYTE poly,
    BYTE init,
    DWORD refin,
    DWORD refout,
    BYTE xorout
) {
    DWORD i;
    unsigned j;
    BYTE crc = init;
    if (!data) {
        len = 0u;
    }
    for (i = 0u; i < len; i++) {
        BYTE b = refin ? chk_reflect8(data[i]) : data[i];
        crc ^= b;
        for (j = 0u; j < 8u; j++) {
            crc = (crc & 0x80u) ? (BYTE)((crc << 1) ^ poly) : (BYTE)(crc << 1);
        }
    }
    if (refout) {
        crc = chk_reflect8(crc);
    }
    return (BYTE)(crc ^ xorout);
}

WASM_EXPORT WORD crc_generic_16(
    const BYTE *data,
    DWORD len,
    WORD poly,
    WORD init,
    DWORD refin,
    DWORD refout,
    WORD xorout
) {
    DWORD i;
    unsigned j;
    WORD crc = init;
    if (!data) {
        len = 0u;
    }
    for (i = 0u; i < len; i++) {
        BYTE b = refin ? chk_reflect8(data[i]) : data[i];
        crc ^= (WORD)((WORD)b << 8);
        for (j = 0u; j < 8u; j++) {
            crc = (crc & 0x8000u) ? (WORD)((crc << 1) ^ poly) : (WORD)(crc << 1);
        }
    }
    if (refout) {
        crc = chk_reflect16(crc);
    }
    return (WORD)(crc ^ xorout);
}

WASM_EXPORT DWORD crc_generic_32(
    const BYTE *data,
    DWORD len,
    DWORD poly,
    DWORD init,
    DWORD refin,
    DWORD refout,
    DWORD xorout
) {
    DWORD i;
    unsigned j;
    DWORD crc = init;
    if (!data) {
        len = 0u;
    }
    for (i = 0u; i < len; i++) {
        BYTE b = refin ? chk_reflect8(data[i]) : data[i];
        crc ^= ((DWORD)b << 24);
        for (j = 0u; j < 8u; j++) {
            crc = (crc & 0x80000000u) ? ((crc << 1) ^ poly) : (crc << 1);
        }
    }
    if (refout) {
        crc = chk_reflect32(crc);
    }
    return crc ^ xorout;
}

WASM_EXPORT QWORD crc_generic_64(
    const BYTE *data,
    DWORD len,
    QWORD poly,
    QWORD init,
    DWORD refin,
    DWORD refout,
    QWORD xorout
) {
    DWORD i;
    unsigned j;
    QWORD crc = init;
    if (!data) {
        len = 0u;
    }
    for (i = 0u; i < len; i++) {
        BYTE b = refin ? chk_reflect8(data[i]) : data[i];
        crc ^= ((QWORD)b << 56);
        for (j = 0u; j < 8u; j++) {
            crc = (crc & 0x8000000000000000ULL) ? ((crc << 1) ^ poly) : (crc << 1);
        }
    }
    if (refout) {
        crc = chk_reflect64(crc);
    }
    return crc ^ xorout;
}

/* ---- Fletcher-16 ---- */

WASM_EXPORT WORD fletcher16_update(WORD state, const BYTE *data, DWORD len) {
    DWORD sum1 = state & 0xFFu;
    DWORD sum2 = (state >> 8) & 0xFFu;
    DWORD i = 0u;
    if (!data || len == 0u) {
        return state;
    }
    while (i < len) {
        DWORD chunk = len - i;
        DWORD end;
        /* Bounded chunk prevents uint32 overflow before modulo reduction. */
        if (chunk > 5802u) {
            chunk = 5802u;
        }
        end = i + chunk;
        for (; i < end; i++) {
            sum1 += data[i];
            sum2 += sum1;
        }
        sum1 %= 255u;
        sum2 %= 255u;
    }
    return (WORD)((sum2 << 8) | sum1);
}

WASM_EXPORT WORD fletcher16(const BYTE *data, DWORD len) {
    return fletcher16_update(0u, data, len);
}

/* ---- Fletcher-32 ---- */

WASM_EXPORT DWORD fletcher32_words(const WORD *words, DWORD word_count) {
    DWORD c0 = 0u;
    DWORD c1 = 0u;
    DWORD i = 0u;
    if (!words || word_count == 0u) {
        return 0u;
    }
    while (i < word_count) {
        DWORD chunk = word_count - i;
        DWORD end;
        if (chunk > 360u) {
            chunk = 360u;
        }
        end = i + chunk;
        for (; i < end; i++) {
            c0 += words[i];
            c1 += c0;
        }
        c0 %= 65535u;
        c1 %= 65535u;
    }
    return (c1 << 16) | c0;
}

WASM_EXPORT DWORD fletcher32_update(DWORD state, const BYTE *data, DWORD len) {
    DWORD c0 = state & 0xFFFFu;
    DWORD c1 = (state >> 16) & 0xFFFFu;
    DWORD i = 0u;
    if (!data || len == 0u) {
        return state;
    }
    while (i + 1u < len) {
        DWORD pairs = (len - i) >> 1;
        DWORD k;
        if (pairs > 360u) {
            pairs = 360u;
        }
        for (k = 0u; k < pairs; k++) {
            WORD w = (WORD)((WORD)data[i] | ((WORD)data[i + 1u] << 8));
            c0 += w;
            c1 += c0;
            i += 2u;
        }
        c0 %= 65535u;
        c1 %= 65535u;
    }
    if (i < len) {
        c0 += data[i];
        c1 += c0;
        c0 %= 65535u;
        c1 %= 65535u;
    }
    return (c1 << 16) | c0;
}

WASM_EXPORT DWORD fletcher32(const BYTE *data, DWORD len) {
    return fletcher32_update(0u, data, len);
}

/* ---- Adler-32 (RFC 1950) ---- */

#define CHK_ADLER_MOD  65521u
#define CHK_ADLER_NMAX 5552u

WASM_EXPORT DWORD adler32_update(DWORD adler, const BYTE *data, DWORD len) {
    DWORD s1 = adler & 0xFFFFu;
    DWORD s2 = (adler >> 16) & 0xFFFFu;
    DWORD i = 0u;
    if (!data || len == 0u) {
        return adler;
    }
    while (i < len) {
        DWORD chunk = len - i;
        DWORD end;
        if (chunk > CHK_ADLER_NMAX) {
            chunk = CHK_ADLER_NMAX;
        }
        end = i + chunk;
        for (; i < end; i++) {
            s1 += data[i];
            s2 += s1;
        }
        s1 %= CHK_ADLER_MOD;
        s2 %= CHK_ADLER_MOD;
    }
    return (s2 << 16) | s1;
}

WASM_EXPORT DWORD adler32(const BYTE *data, DWORD len) {
    return adler32_update(1u, data, len);
}

/* ---- FNV-1a 32-bit and 64-bit ---- */

#define CHK_FNV1A_32_OFFSET 0x811C9DC5u
#define CHK_FNV1A_32_PRIME  0x01000193u

#define CHK_FNV1A_64_OFFSET 0xCBF29CE484222325ULL
#define CHK_FNV1A_64_PRIME  0x00000100000001B3ULL

WASM_EXPORT DWORD fnv1a_32_update(DWORD hash, const BYTE *data, DWORD len) {
    DWORD i;
    if (!data || len == 0u) {
        return hash;
    }
    for (i = 0u; i < len; i++) {
        hash ^= data[i];
        hash *= CHK_FNV1A_32_PRIME;
    }
    return hash;
}

WASM_EXPORT DWORD fnv1a_32(const BYTE *data, DWORD len) {
    return fnv1a_32_update(CHK_FNV1A_32_OFFSET, data, len);
}

WASM_EXPORT QWORD fnv1a_64_update(QWORD hash, const BYTE *data, DWORD len) {
    DWORD i;
    if (!data || len == 0u) {
        return hash;
    }
    for (i = 0u; i < len; i++) {
        hash ^= (QWORD)data[i];
        hash *= CHK_FNV1A_64_PRIME;
    }
    return hash;
}

WASM_EXPORT QWORD fnv1a_64(const BYTE *data, DWORD len) {
    return fnv1a_64_update(CHK_FNV1A_64_OFFSET, data, len);
}

/* ---- SipHash-2-4 (Aumasson-Bernstein / RFC 7011) ---- */

#define SIP_ROUND(v0, v1, v2, v3)            \
    do {                                     \
        (v0) += (v1);                        \
        (v1) = chk_rotl64((v1), 13u);        \
        (v1) ^= (v0);                        \
        (v0) = chk_rotl64((v0), 32u);        \
        (v2) += (v3);                        \
        (v3) = chk_rotl64((v3), 16u);        \
        (v3) ^= (v2);                        \
        (v0) += (v3);                        \
        (v3) = chk_rotl64((v3), 21u);        \
        (v3) ^= (v0);                        \
        (v2) += (v1);                        \
        (v1) = chk_rotl64((v1), 17u);        \
        (v1) ^= (v2);                        \
        (v2) = chk_rotl64((v2), 32u);        \
    } while (0)

WASM_EXPORT QWORD siphash24(const BYTE *data, DWORD len, const BYTE *key16) {
    QWORD k0, k1;
    QWORD v0 = 0x736F6D6570736575ULL;
    QWORD v1 = 0x646F72616E646F6DULL;
    QWORD v2 = 0x6C7967656E657261ULL;
    QWORD v3 = 0x7465646279746573ULL;
    QWORD b;
    DWORD i, blocks, left;

    if (!key16) {
        return 0ULL;
    }
    k0 = chk_load_le64(key16);
    k1 = chk_load_le64(key16 + 8);

    v3 ^= k1;
    v2 ^= k0;
    v1 ^= k1;
    v0 ^= k0;

    if (!data) {
        len = 0u;
    }

    blocks = len >> 3;
    for (i = 0u; i < blocks; i++) {
        QWORD m = chk_load_le64(data + (i << 3));
        v3 ^= m;
        SIP_ROUND(v0, v1, v2, v3);
        SIP_ROUND(v0, v1, v2, v3);
        v0 ^= m;
    }

    left = len & 7u;
    b = ((QWORD)len) << 56;
    {
        const BYTE *tail = data + (blocks << 3);
        switch (left) {
            case 7: b |= ((QWORD)tail[6]) << 48; /* fallthrough */
            case 6: b |= ((QWORD)tail[5]) << 40; /* fallthrough */
            case 5: b |= ((QWORD)tail[4]) << 32; /* fallthrough */
            case 4: b |= ((QWORD)tail[3]) << 24; /* fallthrough */
            case 3: b |= ((QWORD)tail[2]) << 16; /* fallthrough */
            case 2: b |= ((QWORD)tail[1]) << 8;  /* fallthrough */
            case 1: b |= ((QWORD)tail[0]);       /* fallthrough */
            case 0: break;
        }
    }

    v3 ^= b;
    SIP_ROUND(v0, v1, v2, v3);
    SIP_ROUND(v0, v1, v2, v3);
    v0 ^= b;

    v2 ^= 0xFFULL;
    SIP_ROUND(v0, v1, v2, v3);
    SIP_ROUND(v0, v1, v2, v3);
    SIP_ROUND(v0, v1, v2, v3);
    SIP_ROUND(v0, v1, v2, v3);

    return v0 ^ v1 ^ v2 ^ v3;
}

WASM_EXPORT DWORD siphash24_le(const BYTE *data, DWORD len, const BYTE *key16, BYTE *out8) {
    if (!key16 || !out8) {
        return 0u;
    }
    chk_store_le64(out8, siphash24(data, len, key16));
    return 8u;
}

/* Streaming SipHash-2-4 context pool */
#define CHK_SIP_MAX_CTX 8u

typedef struct {
    int   active;
    QWORD v0, v1, v2, v3;
    QWORD total_len;
    DWORD buf_len;
    BYTE  buf[8];
} SipCtx;

static SipCtx g_sip_ctx[CHK_SIP_MAX_CTX];

WASM_EXPORT LONG siphash24_init(const BYTE *key16) {
    DWORD slot;
    QWORD k0, k1;
    if (!key16) {
        return -1;
    }
    for (slot = 0u; slot < CHK_SIP_MAX_CTX; slot++) {
        if (!g_sip_ctx[slot].active) {
            break;
        }
    }
    if (slot == CHK_SIP_MAX_CTX) {
        return -1;
    }
    k0 = chk_load_le64(key16);
    k1 = chk_load_le64(key16 + 8);
    g_sip_ctx[slot].active = 1;
    g_sip_ctx[slot].v0 = 0x736F6D6570736575ULL ^ k0;
    g_sip_ctx[slot].v1 = 0x646F72616E646F6DULL ^ k1;
    g_sip_ctx[slot].v2 = 0x6C7967656E657261ULL ^ k0;
    g_sip_ctx[slot].v3 = 0x7465646279746573ULL ^ k1;
    g_sip_ctx[slot].total_len = 0ULL;
    g_sip_ctx[slot].buf_len = 0u;
    chk_memzero(g_sip_ctx[slot].buf, sizeof(g_sip_ctx[slot].buf));
    return (LONG)slot;
}

WASM_EXPORT LONG siphash24_update(LONG handle, const BYTE *data, DWORD len) {
    SipCtx *ctx;
    DWORD pos = 0u;
    if (handle < 0 || (DWORD)handle >= CHK_SIP_MAX_CTX || !g_sip_ctx[handle].active) {
        return -1;
    }
    if (!data || len == 0u) {
        return 0;
    }
    ctx = &g_sip_ctx[handle];
    ctx->total_len += (QWORD)len;

    if (ctx->buf_len > 0u) {
        DWORD need = 8u - ctx->buf_len;
        DWORD take = (len < need) ? len : need;
        chk_memcpy(ctx->buf + ctx->buf_len, data, take);
        ctx->buf_len += take;
        pos += take;
        if (ctx->buf_len == 8u) {
            QWORD m = chk_load_le64(ctx->buf);
            ctx->v3 ^= m;
            SIP_ROUND(ctx->v0, ctx->v1, ctx->v2, ctx->v3);
            SIP_ROUND(ctx->v0, ctx->v1, ctx->v2, ctx->v3);
            ctx->v0 ^= m;
            ctx->buf_len = 0u;
        }
    }

    while (pos + 8u <= len) {
        QWORD m = chk_load_le64(data + pos);
        ctx->v3 ^= m;
        SIP_ROUND(ctx->v0, ctx->v1, ctx->v2, ctx->v3);
        SIP_ROUND(ctx->v0, ctx->v1, ctx->v2, ctx->v3);
        ctx->v0 ^= m;
        pos += 8u;
    }

    if (pos < len) {
        DWORD rem = len - pos;
        chk_memcpy(ctx->buf, data + pos, rem);
        ctx->buf_len = rem;
    }
    return 0;
}

WASM_EXPORT QWORD siphash24_final(LONG handle) {
    SipCtx *ctx;
    QWORD v0, v1, v2, v3, b, res;
    if (handle < 0 || (DWORD)handle >= CHK_SIP_MAX_CTX || !g_sip_ctx[handle].active) {
        return 0ULL;
    }
    ctx = &g_sip_ctx[handle];
    v0 = ctx->v0;
    v1 = ctx->v1;
    v2 = ctx->v2;
    v3 = ctx->v3;
    b = (ctx->total_len & 0xFFULL) << 56;
    switch (ctx->buf_len) {
        case 7: b |= ((QWORD)ctx->buf[6]) << 48; /* fallthrough */
        case 6: b |= ((QWORD)ctx->buf[5]) << 40; /* fallthrough */
        case 5: b |= ((QWORD)ctx->buf[4]) << 32; /* fallthrough */
        case 4: b |= ((QWORD)ctx->buf[3]) << 24; /* fallthrough */
        case 3: b |= ((QWORD)ctx->buf[2]) << 16; /* fallthrough */
        case 2: b |= ((QWORD)ctx->buf[1]) << 8;  /* fallthrough */
        case 1: b |= ((QWORD)ctx->buf[0]);       /* fallthrough */
        case 0: break;
    }
    v3 ^= b;
    SIP_ROUND(v0, v1, v2, v3);
    SIP_ROUND(v0, v1, v2, v3);
    v0 ^= b;

    v2 ^= 0xFFULL;
    SIP_ROUND(v0, v1, v2, v3);
    SIP_ROUND(v0, v1, v2, v3);
    SIP_ROUND(v0, v1, v2, v3);
    SIP_ROUND(v0, v1, v2, v3);
    res = v0 ^ v1 ^ v2 ^ v3;

    chk_memzero(ctx, sizeof(*ctx));
    return res;
}

/* ---- MurmurHash3_x86_32 (Austin Appleby) ---- */

INTERNAL DWORD murmur3_fmix32(DWORD h) {
    h ^= h >> 16;
    h *= 0x85EBCA6Bu;
    h ^= h >> 13;
    h *= 0xC2B2AE35u;
    h ^= h >> 16;
    return h;
}

WASM_EXPORT DWORD murmurhash3_x86_32(const BYTE *data, DWORD len, DWORD seed) {
    const DWORD c1 = 0xCC9E2D51u;
    const DWORD c2 = 0x1B873593u;
    DWORD h1 = seed;
    DWORD nblocks = len >> 2;
    DWORD i;
    DWORD k1 = 0u;
    const BYTE *tail;

    if (!data) {
        len = 0u;
        nblocks = 0u;
    }

    for (i = 0u; i < nblocks; i++) {
        DWORD k = chk_load_le32(data + (i << 2));
        k *= c1;
        k = chk_rotl32(k, 15u);
        k *= c2;

        h1 ^= k;
        h1 = chk_rotl32(h1, 13u);
        h1 = h1 * 5u + 0xE6546B64u;
    }

    tail = data + (nblocks << 2);
    switch (len & 3u) {
        case 3:
            k1 ^= ((DWORD)tail[2]) << 16;
            /* fallthrough */
        case 2:
            k1 ^= ((DWORD)tail[1]) << 8;
            /* fallthrough */
        case 1:
            k1 ^= ((DWORD)tail[0]);
            k1 *= c1;
            k1 = chk_rotl32(k1, 15u);
            k1 *= c2;
            h1 ^= k1;
            /* fallthrough */
        case 0:
            break;
    }

    h1 ^= len;
    return murmur3_fmix32(h1);
}
