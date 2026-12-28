/*
 * POSIX.1-1988 ustar and POSIX.1-2001 pax tar archive core routines ported
 * to standalone C for wasm32-freestanding.
 *
 * Specification origins:
 *   - IEEE Std 1003.1-1988 (POSIX.1-1988) ustar 512-byte header format:
 *       name[100], mode[8], uid[8], gid[8], size[12], mtime[12], chksum[8],
 *       typeflag, linkname[100], magic[6] ("ustar\0"), version[2] ("00"),
 *       uname[32], gname[32], devmajor[8], devminor[8], prefix[155], pad[12].
 *   - IEEE Std 1003.1-2001 (POSIX.1-2001) pax extended header format:
 *       "%d %s=%s\n" records inside typeflag 'x' (per-entry) and 'g' (global)
 *       extended header blocks.
 *   - GNU tar extensions:
 *       oldgnu magic "ustar " + version " \0", base-256 binary numeric
 *       encoding (high bit 0x80 set, positive/two's-complement negative),
 *       longname ('L'), longlink ('K'), and sparse ('S') typeflags.
 *
 * Zero imports, static pools, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t BYTE;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Format constants ---- */

#define TAR_BLOCK_SIZE            512u
#define TAR_NAME_OFF              0u
#define TAR_NAME_LEN              100u
#define TAR_MODE_OFF              100u
#define TAR_MODE_LEN              8u
#define TAR_UID_OFF               108u
#define TAR_UID_LEN               8u
#define TAR_GID_OFF               116u
#define TAR_GID_LEN               8u
#define TAR_SIZE_OFF              124u
#define TAR_SIZE_LEN              12u
#define TAR_MTIME_OFF             136u
#define TAR_MTIME_LEN             12u
#define TAR_CHKSUM_OFF            148u
#define TAR_CHKSUM_LEN            8u
#define TAR_TYPEFLAG_OFF          156u
#define TAR_LINKNAME_OFF          157u
#define TAR_LINKNAME_LEN          100u
#define TAR_MAGIC_OFF             257u
#define TAR_MAGIC_LEN             6u
#define TAR_VERSION_OFF           263u
#define TAR_VERSION_LEN           2u
#define TAR_UNAME_OFF             265u
#define TAR_UNAME_LEN             32u
#define TAR_GNAME_OFF             297u
#define TAR_GNAME_LEN             32u
#define TAR_DEVMAJOR_OFF          329u
#define TAR_DEVMAJOR_LEN          8u
#define TAR_DEVMINOR_OFF          337u
#define TAR_DEVMINOR_LEN          8u
#define TAR_PREFIX_OFF            345u
#define TAR_PREFIX_LEN            155u

/* ---- Typeflag values ---- */

#define TAR_TYPE_REG              '0'
#define TAR_TYPE_AREG             '\0'
#define TAR_TYPE_LINK             '1'
#define TAR_TYPE_SYMLINK          '2'
#define TAR_TYPE_CHR              '3'
#define TAR_TYPE_BLK              '4'
#define TAR_TYPE_DIR              '5'
#define TAR_TYPE_FIFO             '6'
#define TAR_TYPE_CONT             '7'
#define TAR_TYPE_XHD              'x'
#define TAR_TYPE_XGL              'g'
#define TAR_TYPE_GNU_LONGNAME     'L'
#define TAR_TYPE_GNU_LONGLINK     'K'
#define TAR_TYPE_GNU_SPARSE       'S'

/* ---- Typeflag classification codes ---- */

#define TAR_CLASS_UNKNOWN         0u
#define TAR_CLASS_FILE            1u
#define TAR_CLASS_HARDLINK        2u
#define TAR_CLASS_SYMLINK         3u
#define TAR_CLASS_CHARDEV         4u
#define TAR_CLASS_BLOCKDEV        5u
#define TAR_CLASS_DIR             6u
#define TAR_CLASS_FIFO            7u
#define TAR_CLASS_CONTIGUOUS      8u
#define TAR_CLASS_PAX_EXT         9u
#define TAR_CLASS_PAX_GLOBAL      10u
#define TAR_CLASS_GNU_LONGNAME    11u
#define TAR_CLASS_GNU_LONGLINK    12u
#define TAR_CLASS_GNU_SPARSE      13u

/* ---- Archive format codes ---- */

#define TAR_FMT_V7                0u
#define TAR_FMT_USTAR             1u
#define TAR_FMT_GNU               2u

/* ---- Checksum status codes ---- */

#define TAR_CHKSUM_INVALID        0u
#define TAR_CHKSUM_UNSIGNED       1u
#define TAR_CHKSUM_SIGNED         2u
#define TAR_CHKSUM_ZERO_BLOCK     3u

/* ---- Error codes ---- */

#define TAR_OK                    0
#define TAR_EOF                   1
#define TAR_ERR_PARAM             (-1)
#define TAR_ERR_CHECKSUM          (-2)
#define TAR_ERR_FORMAT            (-3)
#define TAR_ERR_OVERFLOW          (-4)
#define TAR_ERR_BUFFER            (-5)
#define TAR_ERR_TRUNCATED         (-6)
#define TAR_ERR_PAX_LIMIT         (-7)

/* ---- Static pool capacities ---- */

#define TAR_SCRATCH_SIZE          65536u
#define TAR_MAX_PATH_LEN          512u
#define TAR_MAX_UNAME_LEN         64u
#define TAR_MAX_PAX_RECORDS       64u
#define TAR_PAX_POOL_SIZE         16384u

/* ---- Parsed header structure ---- */

typedef struct TarHeader {
    char name[TAR_MAX_PATH_LEN];
    char linkname[TAR_MAX_PATH_LEN];
    char uname[TAR_MAX_UNAME_LEN];
    char gname[TAR_MAX_UNAME_LEN];
    uint64_t size;
    uint64_t mtime;
    uint32_t mode;
    uint32_t uid;
    uint32_t gid;
    uint32_t devmajor;
    uint32_t devminor;
    uint32_t chksum;
    uint32_t chksum_status;
    uint32_t format;
    uint32_t typeflag;
    uint32_t type_class;
} TarHeader;

typedef struct TarPaxRecord {
    uint32_t key_off;
    uint32_t key_len;
    uint32_t val_off;
    uint32_t val_len;
} TarPaxRecord;

typedef struct TarOverrides {
    int32_t has_path;
    int32_t has_linkpath;
    int32_t has_size;
    int32_t has_mtime;
    int32_t has_uid;
    int32_t has_gid;
    int32_t has_uname;
    int32_t has_gname;
    char path[TAR_MAX_PATH_LEN];
    char linkpath[TAR_MAX_PATH_LEN];
    char uname[TAR_MAX_UNAME_LEN];
    char gname[TAR_MAX_UNAME_LEN];
    uint64_t size;
    uint64_t mtime;
    uint32_t uid;
    uint32_t gid;
} TarOverrides;

typedef struct TarWalker {
    const uint8_t *archive;
    uint32_t archive_len;
    uint32_t pos;
    uint32_t entry_header_off;
    uint32_t entry_data_off;
    uint32_t entry_count;
    int32_t done;
    TarHeader entry;
    TarOverrides pax_global;
    TarOverrides pax_entry;
} TarWalker;

/* ---- Static global pools ---- */

static uint8_t g_scratch[TAR_SCRATCH_SIZE];
static uint8_t g_header_buf[TAR_BLOCK_SIZE];
static TarHeader g_parsed_header;
static TarPaxRecord g_pax_records[TAR_MAX_PAX_RECORDS];
static char g_pax_pool[TAR_PAX_POOL_SIZE];
static uint32_t g_pax_count;
static uint32_t g_pax_pool_used;
static TarWalker g_walker;

/* ---- Freestanding memory/string helpers ---- */

static void tar_memset(void *dst, uint8_t val, uint32_t len) {
    uint8_t *p = (uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = val;
    }
}

static void tar_memcpy(void *dst, const void *src, uint32_t len) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        d[i] = s[i];
    }
}

static uint32_t tar_strlen(const char *s) {
    uint32_t n = 0u;
    if (!s) {
        return 0u;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint32_t tar_strnlen(const char *s, uint32_t max_len) {
    uint32_t n = 0u;
    if (!s) {
        return 0u;
    }
    while (n < max_len && s[n] != '\0') {
        n++;
    }
    return n;
}

static int32_t tar_streq(const char *a, const char *b) {
    uint32_t i = 0u;
    if (!a || !b) {
        return 0;
    }
    while (a[i] != '\0' && b[i] != '\0') {
        if (a[i] != b[i]) {
            return 0;
        }
        i++;
    }
    return (a[i] == b[i]) ? 1 : 0;
}

static int32_t tar_memeq(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

static void tar_copy_cstr(char *dst, uint32_t dst_cap, const char *src, uint32_t src_len) {
    uint32_t n;
    if (!dst || dst_cap == 0u) {
        return;
    }
    if (!src) {
        dst[0] = '\0';
        return;
    }
    n = src_len;
    if (n >= dst_cap) {
        n = dst_cap - 1u;
    }
    tar_memcpy(dst, src, n);
    dst[n] = '\0';
}

static int32_t tar_parse_u64_dec(const char *s, uint32_t len, uint64_t *out_val, int32_t allow_frac) {
    uint64_t v = 0u;
    uint32_t i = 0u;
    uint32_t digits = 0u;
    if (!s || !out_val || len == 0u) {
        return TAR_ERR_PARAM;
    }
    while (i < len) {
        char c = s[i];
        if (c == '.' && allow_frac && digits > 0u) {
            uint32_t j = i + 1u;
            while (j < len) {
                if (s[j] < '0' || s[j] > '9') {
                    return TAR_ERR_FORMAT;
                }
                j++;
            }
            break;
        }
        if (c < '0' || c > '9') {
            return TAR_ERR_FORMAT;
        }
        {
            uint64_t d = (uint64_t)(c - '0');
            if (v > (0xFFFFFFFFFFFFFFFFull - d) / 10ull) {
                return TAR_ERR_OVERFLOW;
            }
            v = v * 10ull + d;
        }
        digits++;
        i++;
    }
    if (digits == 0u) {
        return TAR_ERR_FORMAT;
    }
    *out_val = v;
    return TAR_OK;
}

static uint32_t tar_format_u32_dec(char *out, uint32_t val) {
    char tmp[16];
    uint32_t n = 0u;
    uint32_t i;
    if (val == 0u) {
        out[0] = '0';
        return 1u;
    }
    while (val > 0u) {
        tmp[n++] = (char)('0' + (val % 10u));
        val /= 10u;
    }
    for (i = 0u; i < n; i++) {
        out[i] = tmp[n - 1u - i];
    }
    return n;
}

/* ---- Buffer and reset exports ---- */

WASM_EXPORT uint8_t *tar_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t tar_scratch_size(void) {
    return TAR_SCRATCH_SIZE;
}

WASM_EXPORT uint8_t *tar_header_buf_ptr(void) {
    return g_header_buf;
}

WASM_EXPORT TarHeader *tar_parsed_header_ptr(void) {
    return &g_parsed_header;
}

WASM_EXPORT uint32_t tar_parsed_header_size(void) {
    return (uint32_t)sizeof(TarHeader);
}

WASM_EXPORT void tar_reset(void) {
    tar_memset(&g_parsed_header, 0, (uint32_t)sizeof(g_parsed_header));
    tar_memset(g_pax_records, 0, (uint32_t)sizeof(g_pax_records));
    tar_memset(&g_walker, 0, (uint32_t)sizeof(g_walker));
    g_pax_count = 0u;
    g_pax_pool_used = 0u;
}

/* ---- Block sizing helpers ---- */

WASM_EXPORT uint64_t tar_block_count(uint64_t size) {
    if (size == 0ull) {
        return 0ull;
    }
    if (size > 0xFFFFFFFFFFFFFFFFull - 511ull) {
        return (size / 512ull) + 1ull;
    }
    return (size + 511ull) / 512ull;
}

WASM_EXPORT uint64_t tar_padded_size(uint64_t size) {
    return tar_block_count(size) * (uint64_t)TAR_BLOCK_SIZE;
}

/* ---- Zero block and checksum routines ---- */

WASM_EXPORT int32_t tar_is_zero_block(const uint8_t *blk) {
    uint32_t i;
    if (!blk) {
        return 0;
    }
    for (i = 0u; i < TAR_BLOCK_SIZE; i++) {
        if (blk[i] != 0u) {
            return 0;
        }
    }
    return 1;
}

/*
 * POSIX.1-1988 checksum treats bytes 148..155 (chksum field) as ASCII space
 * (0x20) regardless of their stored contents. Some historic tar tools summed
 * signed char bytes instead of unsigned bytes, so both variants are provided.
 */
WASM_EXPORT uint32_t tar_checksum_unsigned(const uint8_t *blk) {
    uint32_t sum = 0u;
    uint32_t i;
    if (!blk) {
        return 0u;
    }
    for (i = 0u; i < TAR_BLOCK_SIZE; i++) {
        if (i >= TAR_CHKSUM_OFF && i < TAR_CHKSUM_OFF + TAR_CHKSUM_LEN) {
            sum += (uint32_t)' ';
        } else {
            sum += (uint32_t)blk[i];
        }
    }
    return sum;
}

WASM_EXPORT int32_t tar_checksum_signed(const uint8_t *blk) {
    int32_t sum = 0;
    uint32_t i;
    if (!blk) {
        return 0;
    }
    for (i = 0u; i < TAR_BLOCK_SIZE; i++) {
        if (i >= TAR_CHKSUM_OFF && i < TAR_CHKSUM_OFF + TAR_CHKSUM_LEN) {
            sum += (int32_t)' ';
        } else {
            sum += (int32_t)(int8_t)blk[i];
        }
    }
    return sum;
}

/* ---- Octal and GNU base-256 numeric encoding/decoding ---- */

WASM_EXPORT int32_t tar_decode_octal(const uint8_t *field, uint32_t field_len, uint64_t *out_val) {
    uint32_t i = 0u;
    uint64_t val = 0u;
    if (!field || !out_val) {
        return TAR_ERR_PARAM;
    }
    while (i < field_len && (field[i] == ' ' || field[i] == '\0')) {
        i++;
    }
    while (i < field_len && field[i] >= '0' && field[i] <= '7') {
        if (val > (0xFFFFFFFFFFFFFFFFull >> 3)) {
            return TAR_ERR_OVERFLOW;
        }
        val = (val << 3) | (uint64_t)(field[i] - '0');
        i++;
    }
    while (i < field_len) {
        if (field[i] != ' ' && field[i] != '\0') {
            return TAR_ERR_FORMAT;
        }
        i++;
    }
    *out_val = val;
    return TAR_OK;
}

WASM_EXPORT uint64_t tar_decode_octal_u64(const uint8_t *field, uint32_t field_len) {
    uint64_t v = 0ull;
    if (tar_decode_octal(field, field_len, &v) != TAR_OK) {
        return 0xFFFFFFFFFFFFFFFFull;
    }
    return v;
}

WASM_EXPORT int32_t tar_encode_octal(uint8_t *field, uint32_t field_len, uint64_t val) {
    uint32_t digits;
    uint32_t i;
    uint64_t max_val;
    if (!field || field_len < 2u) {
        return TAR_ERR_PARAM;
    }
    digits = field_len - 1u;
    if (digits >= 21u) {
        max_val = 0xFFFFFFFFFFFFFFFFull;
    } else {
        max_val = (1ull << (digits * 3u)) - 1ull;
    }
    if (val > max_val) {
        return TAR_ERR_OVERFLOW;
    }
    field[field_len - 1u] = '\0';
    for (i = digits; i > 0u; i--) {
        field[i - 1u] = (uint8_t)('0' + (val & 7ull));
        val >>= 3;
    }
    return TAR_OK;
}

/*
 * GNU base-256 numeric encoding:
 *   field[0] has bit 7 (0x80) set.
 *   Bit 6 (0x40) indicates sign: 0 for positive, 1 for negative two's complement.
 */
WASM_EXPORT int32_t tar_decode_base256(
    const uint8_t *field,
    uint32_t field_len,
    uint64_t *out_val,
    int32_t *out_negative
) {
    uint32_t i;
    int32_t neg;
    uint64_t val;
    if (!field || !out_val || field_len == 0u) {
        return TAR_ERR_PARAM;
    }
    if ((field[0] & 0x80u) == 0u) {
        return TAR_ERR_FORMAT;
    }
    neg = (field[0] & 0x40u) != 0u ? 1 : 0;
    if (out_negative) {
        *out_negative = neg;
    }
    if (neg) {
        val = (uint64_t)(int64_t)-1;
        /* Sign-extend low 6 bits of first byte (bits 7..6 are sign marker). */
        val = (val << 8) | (uint64_t)(field[0] | 0xC0u);
    } else {
        val = (uint64_t)(field[0] & 0x3Fu);
    }
    for (i = 1u; i < field_len; i++) {
        if (!neg) {
            if (val > (0xFFFFFFFFFFFFFFFFull >> 8)) {
                return TAR_ERR_OVERFLOW;
            }
            val = (val << 8) | (uint64_t)field[i];
        } else {
            if ((val >> 56) != 0xFFull) {
                return TAR_ERR_OVERFLOW;
            }
            val = (val << 8) | (uint64_t)field[i];
        }
    }
    *out_val = val;
    return TAR_OK;
}

WASM_EXPORT uint64_t tar_decode_base256_u64(const uint8_t *field, uint32_t field_len) {
    uint64_t v = 0ull;
    int32_t neg = 0;
    if (tar_decode_base256(field, field_len, &v, &neg) != TAR_OK) {
        return 0xFFFFFFFFFFFFFFFFull;
    }
    return v;
}

WASM_EXPORT int32_t tar_encode_base256(uint8_t *field, uint32_t field_len, uint64_t val) {
    uint32_t i;
    if (!field || field_len < 2u) {
        return TAR_ERR_PARAM;
    }
    for (i = field_len; i > 1u; i--) {
        field[i - 1u] = (uint8_t)(val & 0xFFull);
        val >>= 8;
    }
    if (val > 0x3Full) {
        return TAR_ERR_OVERFLOW;
    }
    field[0] = (uint8_t)(0x80u | (uint8_t)val);
    return TAR_OK;
}

WASM_EXPORT int32_t tar_decode_size(const uint8_t *field, uint32_t field_len, uint64_t *out_val) {
    if (!field || !out_val || field_len == 0u) {
        return TAR_ERR_PARAM;
    }
    if ((field[0] & 0x80u) != 0u) {
        int32_t neg = 0;
        int32_t rc = tar_decode_base256(field, field_len, out_val, &neg);
        if (rc != TAR_OK) {
            return rc;
        }
        if (neg) {
            return TAR_ERR_FORMAT;
        }
        return TAR_OK;
    }
    return tar_decode_octal(field, field_len, out_val);
}

WASM_EXPORT uint64_t tar_decode_size_u64(const uint8_t *field, uint32_t field_len) {
    uint64_t v = 0ull;
    if (tar_decode_size(field, field_len, &v) != TAR_OK) {
        return 0xFFFFFFFFFFFFFFFFull;
    }
    return v;
}

WASM_EXPORT int32_t tar_encode_size(uint8_t *field, uint32_t field_len, uint64_t val) {
    if (tar_encode_octal(field, field_len, val) == TAR_OK) {
        return TAR_OK;
    }
    return tar_encode_base256(field, field_len, val);
}

WASM_EXPORT uint32_t tar_verify_checksum(const uint8_t *blk) {
    uint64_t stored = 0ull;
    uint32_t usum;
    int32_t ssum;
    if (!blk) {
        return TAR_CHKSUM_INVALID;
    }
    if (tar_is_zero_block(blk)) {
        return TAR_CHKSUM_ZERO_BLOCK;
    }
    if (tar_decode_octal(blk + TAR_CHKSUM_OFF, TAR_CHKSUM_LEN, &stored) != TAR_OK) {
        return TAR_CHKSUM_INVALID;
    }
    usum = tar_checksum_unsigned(blk);
    if ((uint64_t)usum == stored) {
        return TAR_CHKSUM_UNSIGNED;
    }
    ssum = tar_checksum_signed(blk);
    if ((uint64_t)(uint32_t)ssum == stored || (int64_t)ssum == (int64_t)stored) {
        return TAR_CHKSUM_SIGNED;
    }
    return TAR_CHKSUM_INVALID;
}

WASM_EXPORT int32_t tar_write_checksum(uint8_t *blk) {
    uint32_t sum;
    uint32_t i;
    if (!blk) {
        return TAR_ERR_PARAM;
    }
    sum = tar_checksum_unsigned(blk);
    /* Standard ustar checksum format: 6 octal digits, NUL, space. */
    blk[TAR_CHKSUM_OFF + 6u] = '\0';
    blk[TAR_CHKSUM_OFF + 7u] = ' ';
    for (i = 6u; i > 0u; i--) {
        blk[TAR_CHKSUM_OFF + i - 1u] = (uint8_t)('0' + (sum & 7u));
        sum >>= 3;
    }
    return TAR_OK;
}

/* ---- Typeflag classification ---- */

WASM_EXPORT uint32_t tar_classify_typeflag(BYTE typeflag) {
    switch (typeflag) {
        case TAR_TYPE_REG:
        case TAR_TYPE_AREG:
            return TAR_CLASS_FILE;
        case TAR_TYPE_LINK:
            return TAR_CLASS_HARDLINK;
        case TAR_TYPE_SYMLINK:
            return TAR_CLASS_SYMLINK;
        case TAR_TYPE_CHR:
            return TAR_CLASS_CHARDEV;
        case TAR_TYPE_BLK:
            return TAR_CLASS_BLOCKDEV;
        case TAR_TYPE_DIR:
            return TAR_CLASS_DIR;
        case TAR_TYPE_FIFO:
            return TAR_CLASS_FIFO;
        case TAR_TYPE_CONT:
            return TAR_CLASS_CONTIGUOUS;
        case TAR_TYPE_XHD:
            return TAR_CLASS_PAX_EXT;
        case TAR_TYPE_XGL:
            return TAR_CLASS_PAX_GLOBAL;
        case TAR_TYPE_GNU_LONGNAME:
            return TAR_CLASS_GNU_LONGNAME;
        case TAR_TYPE_GNU_LONGLINK:
            return TAR_CLASS_GNU_LONGLINK;
        case TAR_TYPE_GNU_SPARSE:
            return TAR_CLASS_GNU_SPARSE;
        default:
            return TAR_CLASS_UNKNOWN;
    }
}

WASM_EXPORT int32_t tar_typeflag_is_metadata(BYTE typeflag) {
    return (typeflag == TAR_TYPE_XHD ||
            typeflag == TAR_TYPE_XGL ||
            typeflag == TAR_TYPE_GNU_LONGNAME ||
            typeflag == TAR_TYPE_GNU_LONGLINK ||
            typeflag == TAR_TYPE_GNU_SPARSE) ? 1 : 0;
}

/* ---- ustar prefix + name join and split ---- */

WASM_EXPORT int32_t tar_join_prefix_name(
    const char *prefix,
    uint32_t prefix_len,
    const char *name,
    uint32_t name_len,
    char *out,
    uint32_t out_cap
) {
    uint32_t plen;
    uint32_t nlen;
    uint32_t need_slash;
    uint32_t total;
    uint32_t pos = 0u;
    if (!out || out_cap == 0u) {
        return TAR_ERR_PARAM;
    }
    plen = prefix ? tar_strnlen(prefix, prefix_len) : 0u;
    nlen = name ? tar_strnlen(name, name_len) : 0u;
    need_slash = (plen > 0u && prefix[plen - 1u] != '/' && nlen > 0u) ? 1u : 0u;
    total = plen + need_slash + nlen;
    if (total + 1u > out_cap) {
        return TAR_ERR_BUFFER;
    }
    if (plen > 0u) {
        tar_memcpy(out + pos, prefix, plen);
        pos += plen;
    }
    if (need_slash) {
        out[pos++] = '/';
    }
    if (nlen > 0u) {
        tar_memcpy(out + pos, name, nlen);
        pos += nlen;
    }
    out[pos] = '\0';
    return (int32_t)pos;
}

WASM_EXPORT int32_t tar_split_name_prefix(
    const char *path,
    uint32_t path_len,
    char *out_prefix,
    uint32_t prefix_cap,
    char *out_name,
    uint32_t name_cap
) {
    uint32_t len;
    uint32_t i;
    if (!path || !out_prefix || !out_name || prefix_cap == 0u || name_cap == 0u) {
        return TAR_ERR_PARAM;
    }
    len = tar_strnlen(path, path_len);
    if (len <= TAR_NAME_LEN && len < name_cap) {
        out_prefix[0] = '\0';
        tar_memcpy(out_name, path, len);
        out_name[len] = '\0';
        return TAR_OK;
    }
    /* Find the rightmost '/' that keeps prefix <= 155 and name <= 100. */
    for (i = len; i > 0u; i--) {
        uint32_t slash = i - 1u;
        if (path[slash] == '/') {
            uint32_t plen = slash;
            uint32_t nlen = len - slash - 1u;
            if (plen <= TAR_PREFIX_LEN && nlen > 0u && nlen <= TAR_NAME_LEN &&
                plen < prefix_cap && nlen < name_cap) {
                tar_memcpy(out_prefix, path, plen);
                out_prefix[plen] = '\0';
                tar_memcpy(out_name, path + slash + 1u, nlen);
                out_name[nlen] = '\0';
                return TAR_OK;
            }
        }
    }
    return TAR_ERR_OVERFLOW;
}

/* ---- Header validation, parsing, and building ---- */

WASM_EXPORT int32_t tar_validate_header(const uint8_t *blk) {
    uint32_t cstat;
    if (!blk) {
        return TAR_ERR_PARAM;
    }
    cstat = tar_verify_checksum(blk);
    if (cstat == TAR_CHKSUM_ZERO_BLOCK) {
        return TAR_EOF;
    }
    if (cstat == TAR_CHKSUM_INVALID) {
        return TAR_ERR_CHECKSUM;
    }
    return TAR_OK;
}

WASM_EXPORT int32_t tar_parse_header(const uint8_t *blk, TarHeader *out) {
    uint32_t cstat;
    uint64_t tmp = 0ull;
    int32_t rc;
    static const uint8_t k_ustar_magic[6] = {'u', 's', 't', 'a', 'r', '\0'};
    static const uint8_t k_ustar_ver[2]   = {'0', '0'};
    static const uint8_t k_gnu_magic[6]   = {'u', 's', 't', 'a', 'r', ' '};
    static const uint8_t k_gnu_ver[2]     = {' ', '\0'};
    uint32_t prefix_len = 0u;
    uint32_t name_len;

    if (!blk || !out) {
        return TAR_ERR_PARAM;
    }
    tar_memset(out, 0, (uint32_t)sizeof(TarHeader));

    cstat = tar_verify_checksum(blk);
    out->chksum_status = cstat;
    if (cstat == TAR_CHKSUM_ZERO_BLOCK) {
        return TAR_EOF;
    }
    if (cstat == TAR_CHKSUM_INVALID) {
        return TAR_ERR_CHECKSUM;
    }

    if (tar_memeq(blk + TAR_MAGIC_OFF, k_ustar_magic, 6u) &&
        tar_memeq(blk + TAR_VERSION_OFF, k_ustar_ver, 2u)) {
        out->format = TAR_FMT_USTAR;
    } else if (tar_memeq(blk + TAR_MAGIC_OFF, k_gnu_magic, 6u) &&
               tar_memeq(blk + TAR_VERSION_OFF, k_gnu_ver, 2u)) {
        out->format = TAR_FMT_GNU;
    } else {
        out->format = TAR_FMT_V7;
    }

    name_len = tar_strnlen((const char *)(blk + TAR_NAME_OFF), TAR_NAME_LEN);
    if (out->format == TAR_FMT_USTAR) {
        prefix_len = tar_strnlen((const char *)(blk + TAR_PREFIX_OFF), TAR_PREFIX_LEN);
    }
    rc = tar_join_prefix_name(
        (const char *)(blk + TAR_PREFIX_OFF),
        prefix_len,
        (const char *)(blk + TAR_NAME_OFF),
        name_len,
        out->name,
        TAR_MAX_PATH_LEN
    );
    if (rc < 0) {
        return rc;
    }

    tar_copy_cstr(
        out->linkname,
        TAR_MAX_PATH_LEN,
        (const char *)(blk + TAR_LINKNAME_OFF),
        tar_strnlen((const char *)(blk + TAR_LINKNAME_OFF), TAR_LINKNAME_LEN)
    );
    tar_copy_cstr(
        out->uname,
        TAR_MAX_UNAME_LEN,
        (const char *)(blk + TAR_UNAME_OFF),
        tar_strnlen((const char *)(blk + TAR_UNAME_OFF), TAR_UNAME_LEN)
    );
    tar_copy_cstr(
        out->gname,
        TAR_MAX_UNAME_LEN,
        (const char *)(blk + TAR_GNAME_OFF),
        tar_strnlen((const char *)(blk + TAR_GNAME_OFF), TAR_GNAME_LEN)
    );

    if (tar_decode_octal(blk + TAR_MODE_OFF, TAR_MODE_LEN, &tmp) != TAR_OK) {
        return TAR_ERR_FORMAT;
    }
    out->mode = (uint32_t)(tmp & 0xFFFFFFFFull);

    if (tar_decode_size(blk + TAR_UID_OFF, TAR_UID_LEN, &tmp) != TAR_OK) {
        return TAR_ERR_FORMAT;
    }
    out->uid = (uint32_t)(tmp & 0xFFFFFFFFull);

    if (tar_decode_size(blk + TAR_GID_OFF, TAR_GID_LEN, &tmp) != TAR_OK) {
        return TAR_ERR_FORMAT;
    }
    out->gid = (uint32_t)(tmp & 0xFFFFFFFFull);

    if (tar_decode_size(blk + TAR_SIZE_OFF, TAR_SIZE_LEN, &out->size) != TAR_OK) {
        return TAR_ERR_FORMAT;
    }

    if (tar_decode_size(blk + TAR_MTIME_OFF, TAR_MTIME_LEN, &out->mtime) != TAR_OK) {
        return TAR_ERR_FORMAT;
    }

    if (tar_decode_octal(blk + TAR_CHKSUM_OFF, TAR_CHKSUM_LEN, &tmp) != TAR_OK) {
        return TAR_ERR_FORMAT;
    }
    out->chksum = (uint32_t)(tmp & 0xFFFFFFFFull);

    if (tar_decode_octal(blk + TAR_DEVMAJOR_OFF, TAR_DEVMAJOR_LEN, &tmp) != TAR_OK) {
        return TAR_ERR_FORMAT;
    }
    out->devmajor = (uint32_t)(tmp & 0xFFFFFFFFull);

    if (tar_decode_octal(blk + TAR_DEVMINOR_OFF, TAR_DEVMINOR_LEN, &tmp) != TAR_OK) {
        return TAR_ERR_FORMAT;
    }
    out->devminor = (uint32_t)(tmp & 0xFFFFFFFFull);

    out->typeflag = (uint32_t)blk[TAR_TYPEFLAG_OFF];
    out->type_class = tar_classify_typeflag(blk[TAR_TYPEFLAG_OFF]);
    return TAR_OK;
}

WASM_EXPORT int32_t tar_build_header(
    uint8_t *out_blk,
    const char *name,
    uint32_t mode,
    uint32_t uid,
    uint32_t gid,
    uint64_t size,
    uint64_t mtime,
    BYTE typeflag,
    const char *linkname,
    const char *uname,
    const char *gname,
    uint32_t devmajor,
    uint32_t devminor
) {
    char prefix_buf[TAR_PREFIX_LEN + 1u];
    char name_buf[TAR_NAME_LEN + 1u];
    uint32_t name_len;
    uint32_t link_len;
    uint32_t u_len;
    uint32_t g_len;
    int32_t rc;

    if (!out_blk || !name) {
        return TAR_ERR_PARAM;
    }
    tar_memset(out_blk, 0, TAR_BLOCK_SIZE);

    name_len = tar_strlen(name);
    rc = tar_split_name_prefix(
        name,
        name_len,
        prefix_buf,
        (uint32_t)sizeof(prefix_buf),
        name_buf,
        (uint32_t)sizeof(name_buf)
    );
    if (rc != TAR_OK) {
        return rc;
    }

    tar_memcpy(out_blk + TAR_NAME_OFF, name_buf, tar_strlen(name_buf));
    tar_memcpy(out_blk + TAR_PREFIX_OFF, prefix_buf, tar_strlen(prefix_buf));

    if (tar_encode_octal(out_blk + TAR_MODE_OFF, TAR_MODE_LEN, (uint64_t)(mode & 0xFFFFu)) != TAR_OK) {
        return TAR_ERR_OVERFLOW;
    }
    if (tar_encode_size(out_blk + TAR_UID_OFF, TAR_UID_LEN, (uint64_t)uid) != TAR_OK) {
        return TAR_ERR_OVERFLOW;
    }
    if (tar_encode_size(out_blk + TAR_GID_OFF, TAR_GID_LEN, (uint64_t)gid) != TAR_OK) {
        return TAR_ERR_OVERFLOW;
    }
    if (tar_encode_size(out_blk + TAR_SIZE_OFF, TAR_SIZE_LEN, size) != TAR_OK) {
        return TAR_ERR_OVERFLOW;
    }
    if (tar_encode_size(out_blk + TAR_MTIME_OFF, TAR_MTIME_LEN, mtime) != TAR_OK) {
        return TAR_ERR_OVERFLOW;
    }

    out_blk[TAR_TYPEFLAG_OFF] = typeflag;

    if (linkname) {
        link_len = tar_strlen(linkname);
        if (link_len > TAR_LINKNAME_LEN) {
            return TAR_ERR_OVERFLOW;
        }
        tar_memcpy(out_blk + TAR_LINKNAME_OFF, linkname, link_len);
    }

    /* POSIX.1-1988 ustar magic and version. */
    out_blk[TAR_MAGIC_OFF + 0u] = 'u';
    out_blk[TAR_MAGIC_OFF + 1u] = 's';
    out_blk[TAR_MAGIC_OFF + 2u] = 't';
    out_blk[TAR_MAGIC_OFF + 3u] = 'a';
    out_blk[TAR_MAGIC_OFF + 4u] = 'r';
    out_blk[TAR_MAGIC_OFF + 5u] = '\0';
    out_blk[TAR_VERSION_OFF + 0u] = '0';
    out_blk[TAR_VERSION_OFF + 1u] = '0';

    if (uname) {
        u_len = tar_strlen(uname);
        if (u_len > TAR_UNAME_LEN) {
            u_len = TAR_UNAME_LEN;
        }
        tar_memcpy(out_blk + TAR_UNAME_OFF, uname, u_len);
    }
    if (gname) {
        g_len = tar_strlen(gname);
        if (g_len > TAR_GNAME_LEN) {
            g_len = TAR_GNAME_LEN;
        }
        tar_memcpy(out_blk + TAR_GNAME_OFF, gname, g_len);
    }

    if (devmajor != 0u || devminor != 0u ||
        typeflag == TAR_TYPE_CHR || typeflag == TAR_TYPE_BLK) {
        if (tar_encode_octal(out_blk + TAR_DEVMAJOR_OFF, TAR_DEVMAJOR_LEN, (uint64_t)devmajor) != TAR_OK) {
            return TAR_ERR_OVERFLOW;
        }
        if (tar_encode_octal(out_blk + TAR_DEVMINOR_OFF, TAR_DEVMINOR_LEN, (uint64_t)devminor) != TAR_OK) {
            return TAR_ERR_OVERFLOW;
        }
    }

    return tar_write_checksum(out_blk);
}

WASM_EXPORT int32_t tar_build_header_simple(
    uint8_t *out_blk,
    const char *name,
    uint32_t mode,
    uint64_t size,
    uint64_t mtime,
    BYTE typeflag
) {
    return tar_build_header(
        out_blk,
        name,
        mode,
        0u,
        0u,
        size,
        mtime,
        typeflag,
        NULL,
        "root",
        "root",
        0u,
        0u
    );
}

/* ---- PAX extended header parser and formatter ---- */

WASM_EXPORT void tar_pax_reset(void) {
    g_pax_count = 0u;
    g_pax_pool_used = 0u;
}

/*
 * POSIX.1-2001 pax record format: "<length> <keyword>=<value>\n"
 * where <length> is the decimal byte count of the entire record.
 */
WASM_EXPORT int32_t tar_pax_parse(const uint8_t *data, uint32_t len) {
    uint32_t pos = 0u;
    tar_pax_reset();
    if (!data && len > 0u) {
        return TAR_ERR_PARAM;
    }
    while (pos < len) {
        uint32_t rec_start = pos;
        uint32_t rec_len = 0u;
        uint32_t digits = 0u;
        uint32_t rec_end;
        uint32_t eq_pos = 0u;
        uint32_t key_start;
        uint32_t key_len;
        uint32_t val_start;
        uint32_t val_len;
        uint32_t i;

        if (data[pos] == '\0') {
            break;
        }
        while (pos < len && data[pos] >= '0' && data[pos] <= '9') {
            uint32_t d = (uint32_t)(data[pos] - '0');
            if (rec_len > (0xFFFFFFFFu - d) / 10u) {
                return TAR_ERR_OVERFLOW;
            }
            rec_len = rec_len * 10u + d;
            digits++;
            pos++;
        }
        if (digits == 0u || pos >= len || data[pos] != ' ') {
            return TAR_ERR_FORMAT;
        }
        pos++; /* skip ' ' */

        if (rec_len > len - rec_start) {
            return TAR_ERR_TRUNCATED;
        }
        rec_end = rec_start + rec_len;
        if (rec_end <= pos + 1u || data[rec_end - 1u] != '\n') {
            return TAR_ERR_FORMAT;
        }

        key_start = pos;
        for (i = key_start; i < rec_end - 1u; i++) {
            if (data[i] == '=') {
                eq_pos = i;
                break;
            }
        }
        if (eq_pos == 0u || eq_pos == key_start) {
            return TAR_ERR_FORMAT;
        }

        key_len = eq_pos - key_start;
        val_start = eq_pos + 1u;
        val_len = (rec_end - 1u) - val_start;

        if (g_pax_count >= TAR_MAX_PAX_RECORDS) {
            return TAR_ERR_PAX_LIMIT;
        }
        if (key_len + 1u > TAR_PAX_POOL_SIZE - g_pax_pool_used) {
            return TAR_ERR_BUFFER;
        }
        {
            uint32_t k_off = g_pax_pool_used;
            tar_memcpy(g_pax_pool + k_off, data + key_start, key_len);
            g_pax_pool[k_off + key_len] = '\0';
            g_pax_pool_used += key_len + 1u;

            if (val_len + 1u > TAR_PAX_POOL_SIZE - g_pax_pool_used) {
                return TAR_ERR_BUFFER;
            }
            {
                uint32_t v_off = g_pax_pool_used;
                tar_memcpy(g_pax_pool + v_off, data + val_start, val_len);
                g_pax_pool[v_off + val_len] = '\0';
                g_pax_pool_used += val_len + 1u;

                g_pax_records[g_pax_count].key_off = k_off;
                g_pax_records[g_pax_count].key_len = key_len;
                g_pax_records[g_pax_count].val_off = v_off;
                g_pax_records[g_pax_count].val_len = val_len;
                g_pax_count++;
            }
        }
        pos = rec_end;
    }
    return (int32_t)g_pax_count;
}

WASM_EXPORT uint32_t tar_pax_count(void) {
    return g_pax_count;
}

WASM_EXPORT const char *tar_pax_get_key(uint32_t index) {
    if (index >= g_pax_count) {
        return NULL;
    }
    return g_pax_pool + g_pax_records[index].key_off;
}

WASM_EXPORT const char *tar_pax_get_value(uint32_t index) {
    if (index >= g_pax_count) {
        return NULL;
    }
    return g_pax_pool + g_pax_records[index].val_off;
}

WASM_EXPORT const char *tar_pax_find(const char *key) {
    uint32_t i;
    if (!key) {
        return NULL;
    }
    for (i = g_pax_count; i > 0u; i--) {
        const TarPaxRecord *r = &g_pax_records[i - 1u];
        if (tar_streq(g_pax_pool + r->key_off, key)) {
            return g_pax_pool + r->val_off;
        }
    }
    return NULL;
}

static void tar_store_overrides_from_pax(TarOverrides *ov) {
    uint32_t i;
    for (i = 0u; i < g_pax_count; i++) {
        const TarPaxRecord *r = &g_pax_records[i];
        const char *k = g_pax_pool + r->key_off;
        const char *v = g_pax_pool + r->val_off;
        uint64_t num = 0ull;
        if (tar_streq(k, "path")) {
            tar_copy_cstr(ov->path, TAR_MAX_PATH_LEN, v, r->val_len);
            ov->has_path = 1;
        } else if (tar_streq(k, "linkpath")) {
            tar_copy_cstr(ov->linkpath, TAR_MAX_PATH_LEN, v, r->val_len);
            ov->has_linkpath = 1;
        } else if (tar_streq(k, "uname")) {
            tar_copy_cstr(ov->uname, TAR_MAX_UNAME_LEN, v, r->val_len);
            ov->has_uname = 1;
        } else if (tar_streq(k, "gname")) {
            tar_copy_cstr(ov->gname, TAR_MAX_UNAME_LEN, v, r->val_len);
            ov->has_gname = 1;
        } else if (tar_streq(k, "size")) {
            if (tar_parse_u64_dec(v, r->val_len, &num, 0) == TAR_OK) {
                ov->size = num;
                ov->has_size = 1;
            }
        } else if (tar_streq(k, "mtime")) {
            if (tar_parse_u64_dec(v, r->val_len, &num, 1) == TAR_OK) {
                ov->mtime = num;
                ov->has_mtime = 1;
            }
        } else if (tar_streq(k, "uid")) {
            if (tar_parse_u64_dec(v, r->val_len, &num, 0) == TAR_OK) {
                ov->uid = (uint32_t)(num & 0xFFFFFFFFull);
                ov->has_uid = 1;
            }
        } else if (tar_streq(k, "gid")) {
            if (tar_parse_u64_dec(v, r->val_len, &num, 0) == TAR_OK) {
                ov->gid = (uint32_t)(num & 0xFFFFFFFFull);
                ov->has_gid = 1;
            }
        }
    }
}

static void tar_apply_overrides(TarHeader *hdr, const TarOverrides *ov) {
    if (ov->has_path) {
        tar_copy_cstr(hdr->name, TAR_MAX_PATH_LEN, ov->path, tar_strlen(ov->path));
    }
    if (ov->has_linkpath) {
        tar_copy_cstr(hdr->linkname, TAR_MAX_PATH_LEN, ov->linkpath, tar_strlen(ov->linkpath));
    }
    if (ov->has_uname) {
        tar_copy_cstr(hdr->uname, TAR_MAX_UNAME_LEN, ov->uname, tar_strlen(ov->uname));
    }
    if (ov->has_gname) {
        tar_copy_cstr(hdr->gname, TAR_MAX_UNAME_LEN, ov->gname, tar_strlen(ov->gname));
    }
    if (ov->has_size) {
        hdr->size = ov->size;
    }
    if (ov->has_mtime) {
        hdr->mtime = ov->mtime;
    }
    if (ov->has_uid) {
        hdr->uid = ov->uid;
    }
    if (ov->has_gid) {
        hdr->gid = ov->gid;
    }
}

WASM_EXPORT int32_t tar_pax_apply_to_header(TarHeader *hdr) {
    TarOverrides ov;
    if (!hdr) {
        return TAR_ERR_PARAM;
    }
    tar_memset(&ov, 0, (uint32_t)sizeof(ov));
    tar_store_overrides_from_pax(&ov);
    tar_apply_overrides(hdr, &ov);
    return TAR_OK;
}

WASM_EXPORT int32_t tar_pax_format_record(
    uint8_t *out,
    uint32_t out_cap,
    const char *key,
    const char *value
) {
    uint32_t klen;
    uint32_t vlen;
    uint32_t body_len;
    uint32_t total_len;
    uint32_t num_len;
    char num_buf[16];
    uint32_t pos = 0u;
    int32_t iter;

    if (!out || !key || !value) {
        return TAR_ERR_PARAM;
    }
    klen = tar_strlen(key);
    vlen = tar_strlen(value);
    if (klen == 0u) {
        return TAR_ERR_PARAM;
    }
    /* Body is " <key>=<value>\n". */
    body_len = 1u + klen + 1u + vlen + 1u;
    total_len = body_len + 1u;
    num_len = 0u;
    for (iter = 0; iter < 8; iter++) {
        num_len = tar_format_u32_dec(num_buf, total_len);
        if (num_len + body_len == total_len) {
            break;
        }
        total_len = num_len + body_len;
    }
    if (total_len > out_cap) {
        return TAR_ERR_BUFFER;
    }
    tar_memcpy(out + pos, num_buf, num_len);
    pos += num_len;
    out[pos++] = ' ';
    tar_memcpy(out + pos, key, klen);
    pos += klen;
    out[pos++] = '=';
    tar_memcpy(out + pos, value, vlen);
    pos += vlen;
    out[pos++] = '\n';
    return (int32_t)pos;
}

/* ---- Multi-file archive walker ---- */

WASM_EXPORT int32_t tar_walk_init(const uint8_t *archive, uint32_t archive_len) {
    tar_memset(&g_walker, 0, (uint32_t)sizeof(g_walker));
    if (!archive && archive_len > 0u) {
        return TAR_ERR_PARAM;
    }
    g_walker.archive = archive;
    g_walker.archive_len = archive_len;
    return TAR_OK;
}

WASM_EXPORT int32_t tar_walk_next(void) {
    if (g_walker.done) {
        return 0;
    }
    while (g_walker.pos < g_walker.archive_len) {
        uint32_t hdr_off = g_walker.pos;
        uint32_t data_off;
        uint64_t padded64;
        uint32_t padded;
        TarHeader hdr;
        int32_t rc;

        if (g_walker.archive_len - hdr_off < TAR_BLOCK_SIZE) {
            g_walker.done = 1;
            return TAR_ERR_TRUNCATED;
        }

        rc = tar_parse_header(g_walker.archive + hdr_off, &hdr);
        if (rc == TAR_EOF) {
            g_walker.done = 1;
            return 0;
        }
        if (rc != TAR_OK) {
            g_walker.done = 1;
            return rc;
        }

        data_off = hdr_off + TAR_BLOCK_SIZE;

        /* Apply any pending per-entry size override before computing skip. */
        if (hdr.typeflag != TAR_TYPE_XHD &&
            hdr.typeflag != TAR_TYPE_XGL &&
            hdr.typeflag != TAR_TYPE_GNU_LONGNAME &&
            hdr.typeflag != TAR_TYPE_GNU_LONGLINK) {
            tar_apply_overrides(&hdr, &g_walker.pax_global);
            tar_apply_overrides(&hdr, &g_walker.pax_entry);
            tar_memset(&g_walker.pax_entry, 0, (uint32_t)sizeof(g_walker.pax_entry));
        }

        padded64 = tar_padded_size(hdr.size);
        if (padded64 > (uint64_t)(g_walker.archive_len - data_off)) {
            g_walker.done = 1;
            return TAR_ERR_TRUNCATED;
        }
        padded = (uint32_t)padded64;
        g_walker.pos = data_off + padded;

        if (hdr.typeflag == TAR_TYPE_XHD) {
            rc = tar_pax_parse(g_walker.archive + data_off, (uint32_t)hdr.size);
            if (rc < 0) {
                g_walker.done = 1;
                return rc;
            }
            tar_store_overrides_from_pax(&g_walker.pax_entry);
            continue;
        }
        if (hdr.typeflag == TAR_TYPE_XGL) {
            rc = tar_pax_parse(g_walker.archive + data_off, (uint32_t)hdr.size);
            if (rc < 0) {
                g_walker.done = 1;
                return rc;
            }
            tar_store_overrides_from_pax(&g_walker.pax_global);
            continue;
        }
        if (hdr.typeflag == TAR_TYPE_GNU_LONGNAME) {
            uint32_t nlen = tar_strnlen((const char *)(g_walker.archive + data_off), (uint32_t)hdr.size);
            tar_copy_cstr(
                g_walker.pax_entry.path,
                TAR_MAX_PATH_LEN,
                (const char *)(g_walker.archive + data_off),
                nlen
            );
            g_walker.pax_entry.has_path = 1;
            continue;
        }
        if (hdr.typeflag == TAR_TYPE_GNU_LONGLINK) {
            uint32_t llen = tar_strnlen((const char *)(g_walker.archive + data_off), (uint32_t)hdr.size);
            tar_copy_cstr(
                g_walker.pax_entry.linkpath,
                TAR_MAX_PATH_LEN,
                (const char *)(g_walker.archive + data_off),
                llen
            );
            g_walker.pax_entry.has_linkpath = 1;
            continue;
        }

        tar_memcpy(&g_walker.entry, &hdr, (uint32_t)sizeof(TarHeader));
        g_walker.entry_header_off = hdr_off;
        g_walker.entry_data_off = data_off;
        g_walker.entry_count++;
        return 1;
    }

    g_walker.done = 1;
    return 0;
}

WASM_EXPORT const TarHeader *tar_walk_entry_header(void) {
    return &g_walker.entry;
}

WASM_EXPORT const char *tar_walk_entry_name(void) {
    return g_walker.entry.name;
}

WASM_EXPORT const char *tar_walk_entry_linkname(void) {
    return g_walker.entry.linkname;
}

WASM_EXPORT uint64_t tar_walk_entry_size(void) {
    return g_walker.entry.size;
}

WASM_EXPORT uint32_t tar_walk_entry_mode(void) {
    return g_walker.entry.mode;
}

WASM_EXPORT uint32_t tar_walk_entry_uid(void) {
    return g_walker.entry.uid;
}

WASM_EXPORT uint32_t tar_walk_entry_gid(void) {
    return g_walker.entry.gid;
}

WASM_EXPORT uint64_t tar_walk_entry_mtime(void) {
    return g_walker.entry.mtime;
}

WASM_EXPORT uint32_t tar_walk_entry_typeflag(void) {
    return g_walker.entry.typeflag;
}

WASM_EXPORT uint32_t tar_walk_entry_type_class(void) {
    return g_walker.entry.type_class;
}

WASM_EXPORT uint32_t tar_walk_entry_header_offset(void) {
    return g_walker.entry_header_off;
}

WASM_EXPORT uint32_t tar_walk_entry_data_offset(void) {
    return g_walker.entry_data_off;
}

WASM_EXPORT const uint8_t *tar_walk_entry_data_ptr(void) {
    if (!g_walker.archive || g_walker.entry_data_off > g_walker.archive_len) {
        return NULL;
    }
    return g_walker.archive + g_walker.entry_data_off;
}

WASM_EXPORT uint32_t tar_walk_entry_count(void) {
    return g_walker.entry_count;
}

WASM_EXPORT int32_t tar_walk_find(
    const uint8_t *archive,
    uint32_t archive_len,
    const char *target_name
) {
    int32_t rc;
    if (!target_name) {
        return TAR_ERR_PARAM;
    }
    rc = tar_walk_init(archive, archive_len);
    if (rc != TAR_OK) {
        return rc;
    }
    while ((rc = tar_walk_next()) > 0) {
        if (tar_streq(g_walker.entry.name, target_name)) {
            return 1;
        }
    }
    return rc;
}

WASM_EXPORT int32_t tar_count_entries(const uint8_t *archive, uint32_t archive_len) {
    int32_t rc = tar_walk_init(archive, archive_len);
    if (rc != TAR_OK) {
        return rc;
    }
    while ((rc = tar_walk_next()) > 0) {
    }
    if (rc < 0) {
        return rc;
    }
    return (int32_t)g_walker.entry_count;
}
