/*
 * Standalone wasm32 Unix ar (.a/.deb) and POSIX/Linux cpio (SVR4 newc 070701 /
 * crc 070702 initramfs) archive reader, validator, walker, and builder.
 *
 * Specifications implemented:
 * - Unix ar archive format (SVR4/GNU and BSD extended names):
 *     - Global signature: "!<arch>\n" (8 bytes)
 *     - 60-byte ASCII member header:
 *         name[16], mtime[12] (dec), uid[6] (dec), gid[6] (dec),
 *         mode[8] (oct), size[10] (dec), fmag[2] ("`\n")
 *     - 2-byte alignment padding byte ('\n') after odd-sized payloads
 *     - Name resolution:
 *         * Common/SVR4 trailing '/' stripping (e.g. "foo.o/" -> "foo.o")
 *         * GNU symbol table "/" and "/SYM64/"
 *         * GNU long-name string table "//" and "/<decimal_offset>" references
 *         * BSD extended inline names "#1/<decimal_len>"
 * - POSIX/Linux cpio SVR4 portable format (newc "070701" and crc "070702"):
 *     - 110-byte ASCII hexadecimal header (6-byte magic + 13 x 8-byte hex fields):
 *         c_magic, c_ino, c_mode, c_uid, c_gid, c_nlink, c_mtime, c_filesize,
 *         c_devmajor, c_devminor, c_rdevmajor, c_rdevminor, c_namesize, c_check
 *     - 4-byte NUL alignment for (header + name) and for payload data
 *     - Unsigned 32-bit byte-sum checksum mod 2^32 in c_check for "070702"
 *     - End sentinel entry named "TRAILER!!!" (namesize 11, filesize 0)
 *
 * Build constraints:
 * - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 * - Static buffers only (64 KiB wasm32 stack limit).
 * - No signed char ABI parameters (BYTE / uint8_t only).
 * - Plain ASCII only. No stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t BYTE;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI and capacity limits ---- */

#define CPIO_AR_ABI_VERSION     0x00010000u

#define CPIO_AR_IO_BUF_SIZE     65536u
#define CPIO_AR_OUT_BUF_SIZE    65536u
#define CPIO_AR_SCRATCH_SIZE    4096u

#define AR_MAGIC_LEN            8u
#define AR_HDR_LEN              60u
#define AR_NAME_FIELD_LEN       16u
#define AR_MTIME_FIELD_LEN      12u
#define AR_UID_FIELD_LEN        6u
#define AR_GID_FIELD_LEN        6u
#define AR_MODE_FIELD_LEN       8u
#define AR_SIZE_FIELD_LEN       10u
#define AR_FMAG_FIELD_LEN       2u

#define AR_MAX_ENTRIES          128u
#define AR_MAX_NAME_LEN         256u
#define AR_STRTAB_SIZE          8192u
#define AR_BUILDER_MAX_ENTRIES  64u

#define CPIO_MAGIC_LEN          6u
#define CPIO_HDR_LEN            110u
#define CPIO_HEX_FIELD_LEN      8u

#define CPIO_FORMAT_NEWC        1u  /* "070701" */
#define CPIO_FORMAT_CRC         2u  /* "070702" */

#define CPIO_MAX_ENTRIES        128u
#define CPIO_MAX_NAME_LEN       256u
#define CPIO_BUILDER_MAX_ENTRIES 64u
#define CPIO_BUILDER_STR_SIZE   8192u

/* ---- AR entry kinds ---- */

#define AR_KIND_REGULAR         0u
#define AR_KIND_SYMTAB          1u  /* "/" or "/SYM64/" */
#define AR_KIND_STRTAB          2u  /* "//" */
#define AR_KIND_BSD_SYMTAB      3u  /* "__.SYMDEF" / "__.SYMDEF SORTED" */

/* ---- Error codes ---- */

#define CA_OK                   0
#define CA_ERR_NULL             -1
#define CA_ERR_BAD_MAGIC        -2
#define CA_ERR_TRUNCATED        -3
#define CA_ERR_BAD_FMAG         -4
#define CA_ERR_BAD_NUMBER       -5
#define CA_ERR_OVERFLOW         -6
#define CA_ERR_BAD_NAME         -7
#define CA_ERR_NO_STRTAB        -8
#define CA_ERR_STRTAB_OOB       -9
#define CA_ERR_BAD_CHECKSUM     -10
#define CA_ERR_BAD_ALIGN        -11
#define CA_ERR_MISSING_TRAILER  -12
#define CA_ERR_TABLE_FULL       -13
#define CA_ERR_BUF_FULL         -14
#define CA_ERR_BAD_INDEX        -15
#define CA_ERR_NOT_FOUND        -16
#define CA_ERR_BAD_PARAM        -17

/* ---- Structs ---- */

typedef struct {
    uint32_t hdr_off;
    uint32_t data_off;      /* offset of actual payload (after BSD #1/<n> name) */
    uint32_t data_len;      /* actual payload size (excluding BSD #1/<n> name) */
    uint32_t raw_size;      /* ar_size from header */
    uint32_t mtime;
    uint32_t uid;
    uint32_t gid;
    uint32_t mode;
    uint32_t kind;          /* AR_KIND_* */
    uint32_t name_off;      /* offset into g_ar_names */
    uint32_t name_len;
} ArEntry;

typedef struct {
    uint32_t name_off;      /* offset into g_ar_bld_names */
    uint32_t name_len;
    uint32_t strtab_off;    /* offset into g_ar_bld_strtab if long_name != 0 */
    uint32_t long_name;     /* 1 if referenced via /<offset> */
    uint32_t data_off;      /* offset into g_ar_bld_data */
    uint32_t data_len;
    uint32_t mtime;
    uint32_t uid;
    uint32_t gid;
    uint32_t mode;
} ArBuildEntry;

typedef struct {
    uint32_t format;        /* CPIO_FORMAT_NEWC or CPIO_FORMAT_CRC */
    uint32_t hdr_off;
    uint32_t name_off;      /* offset into archive buffer */
    uint32_t namesize;      /* includes trailing NUL */
    uint32_t name_len;      /* excludes trailing NUL */
    uint32_t data_off;
    uint32_t filesize;
    uint32_t ino;
    uint32_t mode;
    uint32_t uid;
    uint32_t gid;
    uint32_t nlink;
    uint32_t mtime;
    uint32_t devmajor;
    uint32_t devminor;
    uint32_t rdevmajor;
    uint32_t rdevminor;
    uint32_t check;
    uint32_t is_trailer;
} CpioEntry;

typedef struct {
    uint32_t name_off;      /* offset into g_cpio_bld_names */
    uint32_t name_len;      /* excluding NUL */
    uint32_t data_off;      /* offset into g_cpio_bld_data */
    uint32_t filesize;
    uint32_t ino;
    uint32_t mode;
    uint32_t uid;
    uint32_t gid;
    uint32_t nlink;
    uint32_t mtime;
    uint32_t devmajor;
    uint32_t devminor;
    uint32_t rdevmajor;
    uint32_t rdevminor;
} CpioBuildEntry;

/* ---- Static buffers and state ---- */

static BYTE g_io_buf[CPIO_AR_IO_BUF_SIZE];
static BYTE g_out_buf[CPIO_AR_OUT_BUF_SIZE];
static BYTE g_scratch[CPIO_AR_SCRATCH_SIZE];

static int32_t g_last_err = CA_OK;
static uint32_t g_last_err_off = 0u;

/* AR walker state */
static ArEntry g_ar_entries[AR_MAX_ENTRIES];
static BYTE g_ar_names[AR_MAX_ENTRIES * 64u];
static uint32_t g_ar_entry_count = 0u;
static uint32_t g_ar_names_used = 0u;
static uint32_t g_ar_strtab_off = 0u;
static uint32_t g_ar_strtab_len = 0u;
static uint32_t g_ar_has_strtab = 0u;
static ArEntry g_ar_single_hdr;
static BYTE g_ar_single_name[AR_MAX_NAME_LEN];

/* AR builder state */
static ArBuildEntry g_ar_bld_entries[AR_BUILDER_MAX_ENTRIES];
static BYTE g_ar_bld_names[AR_STRTAB_SIZE];
static BYTE g_ar_bld_strtab[AR_STRTAB_SIZE];
static BYTE g_ar_bld_data[CPIO_AR_OUT_BUF_SIZE];
static uint32_t g_ar_bld_count = 0u;
static uint32_t g_ar_bld_names_used = 0u;
static uint32_t g_ar_bld_strtab_used = 0u;
static uint32_t g_ar_bld_data_used = 0u;
static uint32_t g_ar_bld_bsd_mode = 0u;

/* CPIO walker state */
static CpioEntry g_cpio_entries[CPIO_MAX_ENTRIES];
static uint32_t g_cpio_entry_count = 0u;
static uint32_t g_cpio_saw_trailer = 0u;
static uint32_t g_cpio_archive_end = 0u;
static uint32_t g_cpio_format = 0u;
static CpioEntry g_cpio_single_hdr;

/* CPIO builder state */
static CpioBuildEntry g_cpio_bld_entries[CPIO_BUILDER_MAX_ENTRIES];
static BYTE g_cpio_bld_names[CPIO_BUILDER_STR_SIZE];
static BYTE g_cpio_bld_data[CPIO_AR_OUT_BUF_SIZE];
static uint32_t g_cpio_bld_count = 0u;
static uint32_t g_cpio_bld_names_used = 0u;
static uint32_t g_cpio_bld_data_used = 0u;
static uint32_t g_cpio_bld_format = CPIO_FORMAT_NEWC;
static uint32_t g_cpio_bld_next_ino = 1u;

/* ---- Freestanding byte helpers (avoid clang libc emission) ---- */

static void ca_copy(BYTE *dst, const BYTE *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
        __asm__ volatile("" : : : "memory");
    }
}

static void ca_fill(BYTE *dst, BYTE val, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = val;
        __asm__ volatile("" : : : "memory");
    }
}

static void ca_zero(BYTE *dst, uint32_t len) {
    ca_fill(dst, 0u, len);
}

static uint32_t ca_eq(const BYTE *a, const BYTE *b, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t ca_bytes_eq(const BYTE *a, uint32_t alen,
                            const BYTE *b, uint32_t blen) {
    if (alen != blen) {
        return 0u;
    }
    return ca_eq(a, b, alen);
}

static int32_t ca_fail(int32_t code, uint32_t off) {
    g_last_err = code;
    g_last_err_off = off;
    return code;
}

/* ---- ASCII numeric parse/format helpers ---- */

static int32_t ca_parse_dec_u32(const BYTE *buf, uint32_t len, uint32_t *out) {
    uint32_t i = 0u;
    uint32_t val = 0u;
    uint32_t saw_digit = 0u;

    while (i < len && buf[i] == (BYTE)' ') {
        i++;
    }
    while (i < len && buf[i] >= (BYTE)'0' && buf[i] <= (BYTE)'9') {
        uint32_t d = (uint32_t)(buf[i] - (BYTE)'0');
        if (val > 429496729u || (val == 429496729u && d > 5u)) {
            return CA_ERR_OVERFLOW;
        }
        val = val * 10u + d;
        saw_digit = 1u;
        i++;
    }
    while (i < len && (buf[i] == (BYTE)' ' || buf[i] == 0u)) {
        i++;
    }
    if (!saw_digit || i != len) {
        return CA_ERR_BAD_NUMBER;
    }
    *out = val;
    return CA_OK;
}

static int32_t ca_parse_oct_u32(const BYTE *buf, uint32_t len, uint32_t *out) {
    uint32_t i = 0u;
    uint32_t val = 0u;
    uint32_t saw_digit = 0u;

    while (i < len && buf[i] == (BYTE)' ') {
        i++;
    }
    while (i < len && buf[i] >= (BYTE)'0' && buf[i] <= (BYTE)'7') {
        uint32_t d = (uint32_t)(buf[i] - (BYTE)'0');
        if ((val >> 29) != 0u) {
            return CA_ERR_OVERFLOW;
        }
        val = (val << 3) | d;
        saw_digit = 1u;
        i++;
    }
    while (i < len && (buf[i] == (BYTE)' ' || buf[i] == 0u)) {
        i++;
    }
    if (!saw_digit || i != len) {
        return CA_ERR_BAD_NUMBER;
    }
    *out = val;
    return CA_OK;
}

static int32_t ca_hex_nibble(BYTE c) {
    if (c >= (BYTE)'0' && c <= (BYTE)'9') {
        return (int32_t)(c - (BYTE)'0');
    }
    if (c >= (BYTE)'A' && c <= (BYTE)'F') {
        return (int32_t)(c - (BYTE)'A' + 10);
    }
    if (c >= (BYTE)'a' && c <= (BYTE)'f') {
        return (int32_t)(c - (BYTE)'a' + 10);
    }
    return -1;
}

static int32_t ca_parse_hex8(const BYTE *buf, uint32_t *out) {
    uint32_t val = 0u;
    uint32_t i;
    for (i = 0u; i < 8u; i++) {
        int32_t n = ca_hex_nibble(buf[i]);
        if (n < 0) {
            return CA_ERR_BAD_NUMBER;
        }
        val = (val << 4) | (uint32_t)n;
    }
    *out = val;
    return CA_OK;
}

static void ca_write_hex8(BYTE *dst, uint32_t val) {
    static const BYTE digits[16] = {
        '0', '1', '2', '3', '4', '5', '6', '7',
        '8', '9', 'A', 'B', 'C', 'D', 'E', 'F'
    };
    uint32_t i;
    for (i = 0u; i < 8u; i++) {
        uint32_t shift = (7u - i) * 4u;
        dst[i] = digits[(val >> shift) & 0xFu];
    }
}

static int32_t ca_write_dec_left(BYTE *dst, uint32_t field_len, uint32_t val) {
    BYTE tmp[12];
    uint32_t n = 0u;
    uint32_t i;

    ca_fill(dst, (BYTE)' ', field_len);
    if (val == 0u) {
        if (field_len < 1u) {
            return CA_ERR_OVERFLOW;
        }
        dst[0] = (BYTE)'0';
        return CA_OK;
    }
    while (val > 0u) {
        tmp[n++] = (BYTE)('0' + (val % 10u));
        val /= 10u;
    }
    if (n > field_len) {
        return CA_ERR_OVERFLOW;
    }
    for (i = 0u; i < n; i++) {
        dst[i] = tmp[n - 1u - i];
    }
    return CA_OK;
}

static int32_t ca_write_oct_left(BYTE *dst, uint32_t field_len, uint32_t val) {
    BYTE tmp[12];
    uint32_t n = 0u;
    uint32_t i;

    ca_fill(dst, (BYTE)' ', field_len);
    if (val == 0u) {
        if (field_len < 1u) {
            return CA_ERR_OVERFLOW;
        }
        dst[0] = (BYTE)'0';
        return CA_OK;
    }
    while (val > 0u) {
        tmp[n++] = (BYTE)('0' + (val & 7u));
        val >>= 3;
    }
    if (n > field_len) {
        return CA_ERR_OVERFLOW;
    }
    for (i = 0u; i < n; i++) {
        dst[i] = tmp[n - 1u - i];
    }
    return CA_OK;
}

static uint32_t ca_trim_right_spaces(const BYTE *buf, uint32_t len) {
    while (len > 0u && buf[len - 1u] == (BYTE)' ') {
        len--;
    }
    return len;
}

static uint32_t ca_cstr_len(const BYTE *s, uint32_t max_len) {
    uint32_t n = 0u;
    while (n < max_len && s[n] != 0u) {
        n++;
    }
    return n;
}

static uint32_t ca_align4_pad(uint32_t n) {
    return (4u - (n & 3u)) & 3u;
}

/* ============================================================================
 * Common ABI / Buffer Exports
 * ============================================================================ */

WASM_EXPORT uint32_t cpio_ar_abi_version(void) {
    return CPIO_AR_ABI_VERSION;
}

WASM_EXPORT BYTE *cpio_ar_io_buf_ptr(void) {
    return g_io_buf;
}

WASM_EXPORT uint32_t cpio_ar_io_buf_cap(void) {
    return CPIO_AR_IO_BUF_SIZE;
}

WASM_EXPORT BYTE *cpio_ar_out_buf_ptr(void) {
    return g_out_buf;
}

WASM_EXPORT uint32_t cpio_ar_out_buf_cap(void) {
    return CPIO_AR_OUT_BUF_SIZE;
}

WASM_EXPORT BYTE *cpio_ar_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t cpio_ar_scratch_cap(void) {
    return CPIO_AR_SCRATCH_SIZE;
}

WASM_EXPORT int32_t cpio_ar_last_error(void) {
    return g_last_err;
}

WASM_EXPORT uint32_t cpio_ar_last_error_offset(void) {
    return g_last_err_off;
}

/* ============================================================================
 * Unix ar (.a / .deb) Implementation
 * ============================================================================ */

static const BYTE g_ar_magic[AR_MAGIC_LEN] = {
    '!', '<', 'a', 'r', 'c', 'h', '>', '\n'
};

static const BYTE g_ar_fmag[AR_FMAG_FIELD_LEN] = { '`', '\n' };

static const BYTE g_ar_symtab_name[1] = { '/' };
static const BYTE g_ar_sym64_name[7] = { '/', 'S', 'Y', 'M', '6', '4', '/' };
static const BYTE g_ar_strtab_name[2] = { '/', '/' };
static const BYTE g_ar_bsd_sym1[9] = {
    '_', '_', '.', 'S', 'Y', 'M', 'D', 'E', 'F'
};
static const BYTE g_ar_bsd_sym2[16] = {
    '_', '_', '.', 'S', 'Y', 'M', 'D', 'E', 'F', ' ', 'S', 'O', 'R', 'T', 'E', 'D'
};

WASM_EXPORT uint32_t ar_check_magic(const BYTE *buf, uint32_t len) {
    if (buf == NULL || len < AR_MAGIC_LEN) {
        return 0u;
    }
    return ca_eq(buf, g_ar_magic, AR_MAGIC_LEN);
}

WASM_EXPORT int32_t ar_write_magic(BYTE *out, uint32_t cap) {
    if (out == NULL) {
        return ca_fail(CA_ERR_NULL, 0u);
    }
    if (cap < AR_MAGIC_LEN) {
        return ca_fail(CA_ERR_BUF_FULL, 0u);
    }
    ca_copy(out, g_ar_magic, AR_MAGIC_LEN);
    return (int32_t)AR_MAGIC_LEN;
}

static int32_t ar_parse_header_internal(const BYTE *hdr, uint32_t off,
                                        ArEntry *out, BYTE *name_buf,
                                        uint32_t name_cap) {
    uint32_t trimmed;
    int32_t rc;

    if (hdr == NULL || out == NULL) {
        return ca_fail(CA_ERR_NULL, off);
    }
    if (hdr[58] != g_ar_fmag[0] || hdr[59] != g_ar_fmag[1]) {
        return ca_fail(CA_ERR_BAD_FMAG, off + 58u);
    }

    out->hdr_off = off;
    out->data_off = off + AR_HDR_LEN;
    out->kind = AR_KIND_REGULAR;
    out->name_off = 0u;

    /* Numeric fields (some special members like // may leave mtime/uid/gid/mode blank) */
    trimmed = ca_trim_right_spaces(hdr + 16u, AR_MTIME_FIELD_LEN);
    if (trimmed == 0u) {
        out->mtime = 0u;
    } else {
        rc = ca_parse_dec_u32(hdr + 16u, AR_MTIME_FIELD_LEN, &out->mtime);
        if (rc != CA_OK) {
            return ca_fail(rc, off + 16u);
        }
    }

    trimmed = ca_trim_right_spaces(hdr + 28u, AR_UID_FIELD_LEN);
    if (trimmed == 0u) {
        out->uid = 0u;
    } else {
        rc = ca_parse_dec_u32(hdr + 28u, AR_UID_FIELD_LEN, &out->uid);
        if (rc != CA_OK) {
            return ca_fail(rc, off + 28u);
        }
    }

    trimmed = ca_trim_right_spaces(hdr + 34u, AR_GID_FIELD_LEN);
    if (trimmed == 0u) {
        out->gid = 0u;
    } else {
        rc = ca_parse_dec_u32(hdr + 34u, AR_GID_FIELD_LEN, &out->gid);
        if (rc != CA_OK) {
            return ca_fail(rc, off + 34u);
        }
    }

    trimmed = ca_trim_right_spaces(hdr + 40u, AR_MODE_FIELD_LEN);
    if (trimmed == 0u) {
        out->mode = 0u;
    } else {
        rc = ca_parse_oct_u32(hdr + 40u, AR_MODE_FIELD_LEN, &out->mode);
        if (rc != CA_OK) {
            return ca_fail(rc, off + 40u);
        }
    }

    rc = ca_parse_dec_u32(hdr + 48u, AR_SIZE_FIELD_LEN, &out->raw_size);
    if (rc != CA_OK) {
        return ca_fail(rc, off + 48u);
    }
    out->data_len = out->raw_size;

    /* Copy trimmed raw name field */
    trimmed = ca_trim_right_spaces(hdr, AR_NAME_FIELD_LEN);
    if (trimmed > name_cap) {
        return ca_fail(CA_ERR_BAD_NAME, off);
    }
    ca_copy(name_buf, hdr, trimmed);
    out->name_len = trimmed;

    /* Classify special names */
    if (ca_bytes_eq(name_buf, trimmed, g_ar_symtab_name, 1u) ||
        ca_bytes_eq(name_buf, trimmed, g_ar_sym64_name, 7u)) {
        out->kind = AR_KIND_SYMTAB;
    } else if (ca_bytes_eq(name_buf, trimmed, g_ar_strtab_name, 2u)) {
        out->kind = AR_KIND_STRTAB;
    } else if (ca_bytes_eq(name_buf, trimmed, g_ar_bsd_sym1, 9u) ||
               ca_bytes_eq(name_buf, trimmed, g_ar_bsd_sym2, 16u)) {
        out->kind = AR_KIND_BSD_SYMTAB;
    }

    return CA_OK;
}

WASM_EXPORT int32_t ar_parse_header(const BYTE *buf, uint32_t len) {
    if (buf == NULL) {
        return ca_fail(CA_ERR_NULL, 0u);
    }
    if (len < AR_HDR_LEN) {
        return ca_fail(CA_ERR_TRUNCATED, 0u);
    }
    g_last_err = CA_OK;
    return ar_parse_header_internal(buf, 0u, &g_ar_single_hdr,
                                    g_ar_single_name, AR_MAX_NAME_LEN);
}

WASM_EXPORT uint32_t ar_single_hdr_size(void) { return g_ar_single_hdr.raw_size; }
WASM_EXPORT uint32_t ar_single_hdr_mtime(void) { return g_ar_single_hdr.mtime; }
WASM_EXPORT uint32_t ar_single_hdr_uid(void) { return g_ar_single_hdr.uid; }
WASM_EXPORT uint32_t ar_single_hdr_gid(void) { return g_ar_single_hdr.gid; }
WASM_EXPORT uint32_t ar_single_hdr_mode(void) { return g_ar_single_hdr.mode; }
WASM_EXPORT uint32_t ar_single_hdr_kind(void) { return g_ar_single_hdr.kind; }
WASM_EXPORT uint32_t ar_single_hdr_name_len(void) { return g_ar_single_hdr.name_len; }
WASM_EXPORT BYTE *ar_single_hdr_name_ptr(void) { return g_ar_single_name; }

WASM_EXPORT int32_t ar_write_header(BYTE *out, uint32_t cap,
                                    const BYTE *name, uint32_t name_len,
                                    uint32_t mtime, uint32_t uid, uint32_t gid,
                                    uint32_t mode, uint32_t size) {
    int32_t rc;
    if (out == NULL || (name == NULL && name_len > 0u)) {
        return ca_fail(CA_ERR_NULL, 0u);
    }
    if (cap < AR_HDR_LEN) {
        return ca_fail(CA_ERR_BUF_FULL, 0u);
    }
    if (name_len > AR_NAME_FIELD_LEN) {
        return ca_fail(CA_ERR_BAD_NAME, 0u);
    }

    ca_fill(out, (BYTE)' ', AR_HDR_LEN);
    if (name_len > 0u) {
        ca_copy(out, name, name_len);
    }

    rc = ca_write_dec_left(out + 16u, AR_MTIME_FIELD_LEN, mtime);
    if (rc != CA_OK) {
        return ca_fail(rc, 16u);
    }
    rc = ca_write_dec_left(out + 28u, AR_UID_FIELD_LEN, uid);
    if (rc != CA_OK) {
        return ca_fail(rc, 28u);
    }
    rc = ca_write_dec_left(out + 34u, AR_GID_FIELD_LEN, gid);
    if (rc != CA_OK) {
        return ca_fail(rc, 34u);
    }
    rc = ca_write_oct_left(out + 40u, AR_MODE_FIELD_LEN, mode);
    if (rc != CA_OK) {
        return ca_fail(rc, 40u);
    }
    rc = ca_write_dec_left(out + 48u, AR_SIZE_FIELD_LEN, size);
    if (rc != CA_OK) {
        return ca_fail(rc, 48u);
    }

    out[58] = g_ar_fmag[0];
    out[59] = g_ar_fmag[1];
    return (int32_t)AR_HDR_LEN;
}

static int32_t ar_resolve_gnu_name(const BYTE *buf, uint32_t strtab_off,
                                   uint32_t strtab_len, uint32_t idx_off,
                                   BYTE *dst, uint32_t cap, uint32_t *out_len) {
    uint32_t p;
    uint32_t n = 0u;
    if (idx_off >= strtab_len) {
        return CA_ERR_STRTAB_OOB;
    }
    p = idx_off;
    while (p < strtab_len) {
        BYTE c = buf[strtab_off + p];
        if (c == (BYTE)'\n' || c == 0u) {
            break;
        }
        if (c == (BYTE)'/' && (p + 1u == strtab_len || buf[strtab_off + p + 1u] == (BYTE)'\n' ||
                              buf[strtab_off + p + 1u] == 0u)) {
            break;
        }
        if (n >= cap) {
            return CA_ERR_BAD_NAME;
        }
        dst[n++] = c;
        p++;
    }
    *out_len = n;
    return CA_OK;
}

WASM_EXPORT int32_t ar_walk(const BYTE *buf, uint32_t len) {
    uint32_t pos;
    BYTE tmp_name[AR_MAX_NAME_LEN];

    if (buf == NULL) {
        return ca_fail(CA_ERR_NULL, 0u);
    }
    if (!ar_check_magic(buf, len)) {
        return ca_fail(CA_ERR_BAD_MAGIC, 0u);
    }

    g_last_err = CA_OK;
    g_last_err_off = 0u;
    g_ar_entry_count = 0u;
    g_ar_names_used = 0u;
    g_ar_strtab_off = 0u;
    g_ar_strtab_len = 0u;
    g_ar_has_strtab = 0u;

    pos = AR_MAGIC_LEN;
    while (pos < len) {
        ArEntry ent;
        uint32_t resolved_len = 0u;
        BYTE resolved_name[AR_MAX_NAME_LEN];
        uint32_t padded_size;
        int32_t rc;

        if (len - pos < AR_HDR_LEN) {
            return ca_fail(CA_ERR_TRUNCATED, pos);
        }
        if (g_ar_entry_count >= AR_MAX_ENTRIES) {
            return ca_fail(CA_ERR_TABLE_FULL, pos);
        }

        rc = ar_parse_header_internal(buf + pos, pos, &ent,
                                      tmp_name, AR_MAX_NAME_LEN);
        if (rc != CA_OK) {
            return rc;
        }

        if (len - ent.data_off < ent.raw_size) {
            return ca_fail(CA_ERR_TRUNCATED, ent.data_off);
        }

        /* Record GNU string table "//" */
        if (ent.kind == AR_KIND_STRTAB) {
            g_ar_strtab_off = ent.data_off;
            g_ar_strtab_len = ent.raw_size;
            g_ar_has_strtab = 1u;
            ca_copy(resolved_name, tmp_name, ent.name_len);
            resolved_len = ent.name_len;
        } else if (ent.kind == AR_KIND_SYMTAB || ent.kind == AR_KIND_BSD_SYMTAB) {
            ca_copy(resolved_name, tmp_name, ent.name_len);
            resolved_len = ent.name_len;
        } else if (ent.name_len > 3u &&
                   tmp_name[0] == (BYTE)'#' &&
                   tmp_name[1] == (BYTE)'1' &&
                   tmp_name[2] == (BYTE)'/') {
            /* BSD extended inline name: #1/<decimal_len> */
            uint32_t bsd_nlen = 0u;
            rc = ca_parse_dec_u32(tmp_name + 3u, ent.name_len - 3u, &bsd_nlen);
            if (rc != CA_OK) {
                return ca_fail(rc, pos);
            }
            if (bsd_nlen > ent.raw_size || bsd_nlen > AR_MAX_NAME_LEN) {
                return ca_fail(CA_ERR_BAD_NAME, pos);
            }
            resolved_len = ca_cstr_len(buf + ent.data_off, bsd_nlen);
            ca_copy(resolved_name, buf + ent.data_off, resolved_len);
            ent.data_off += bsd_nlen;
            ent.data_len = ent.raw_size - bsd_nlen;
        } else if (ent.name_len >= 2u &&
                   tmp_name[0] == (BYTE)'/' &&
                   tmp_name[1] >= (BYTE)'0' &&
                   tmp_name[1] <= (BYTE)'9') {
            /* GNU long-name reference: /<decimal_offset> */
            uint32_t str_off = 0u;
            if (!g_ar_has_strtab) {
                return ca_fail(CA_ERR_NO_STRTAB, pos);
            }
            rc = ca_parse_dec_u32(tmp_name + 1u, ent.name_len - 1u, &str_off);
            if (rc != CA_OK) {
                return ca_fail(rc, pos);
            }
            rc = ar_resolve_gnu_name(buf, g_ar_strtab_off, g_ar_strtab_len,
                                     str_off, resolved_name, AR_MAX_NAME_LEN,
                                     &resolved_len);
            if (rc != CA_OK) {
                return ca_fail(rc, pos);
            }
        } else {
            /* Common / SVR4 name: strip trailing '/' if present */
            resolved_len = ent.name_len;
            if (resolved_len > 0u && tmp_name[resolved_len - 1u] == (BYTE)'/') {
                resolved_len--;
            }
            ca_copy(resolved_name, tmp_name, resolved_len);
        }

        if (g_ar_names_used + resolved_len > (uint32_t)sizeof(g_ar_names)) {
            return ca_fail(CA_ERR_BUF_FULL, pos);
        }
        ent.name_off = g_ar_names_used;
        ent.name_len = resolved_len;
        if (resolved_len > 0u) {
            ca_copy(g_ar_names + g_ar_names_used, resolved_name, resolved_len);
            g_ar_names_used += resolved_len;
        }

        ca_copy((BYTE *)&g_ar_entries[g_ar_entry_count++],
                (const BYTE *)&ent, (uint32_t)sizeof(ArEntry));

        padded_size = ent.raw_size;
        if ((padded_size & 1u) != 0u) {
            if (len - (pos + AR_HDR_LEN + ent.raw_size) < 1u) {
                return ca_fail(CA_ERR_TRUNCATED, pos + AR_HDR_LEN + ent.raw_size);
            }
            padded_size++;
        }
        pos = pos + AR_HDR_LEN + padded_size;
    }

    return (int32_t)g_ar_entry_count;
}

WASM_EXPORT uint32_t ar_entry_count(void) { return g_ar_entry_count; }

WASM_EXPORT int32_t ar_entry_kind(uint32_t idx) {
    if (idx >= g_ar_entry_count) { return CA_ERR_BAD_INDEX; }
    return (int32_t)g_ar_entries[idx].kind;
}

WASM_EXPORT uint32_t ar_entry_hdr_off(uint32_t idx) {
    if (idx >= g_ar_entry_count) { return 0u; }
    return g_ar_entries[idx].hdr_off;
}

WASM_EXPORT uint32_t ar_entry_data_off(uint32_t idx) {
    if (idx >= g_ar_entry_count) { return 0u; }
    return g_ar_entries[idx].data_off;
}

WASM_EXPORT uint32_t ar_entry_data_len(uint32_t idx) {
    if (idx >= g_ar_entry_count) { return 0u; }
    return g_ar_entries[idx].data_len;
}

WASM_EXPORT uint32_t ar_entry_mtime(uint32_t idx) {
    if (idx >= g_ar_entry_count) { return 0u; }
    return g_ar_entries[idx].mtime;
}

WASM_EXPORT uint32_t ar_entry_uid(uint32_t idx) {
    if (idx >= g_ar_entry_count) { return 0u; }
    return g_ar_entries[idx].uid;
}

WASM_EXPORT uint32_t ar_entry_gid(uint32_t idx) {
    if (idx >= g_ar_entry_count) { return 0u; }
    return g_ar_entries[idx].gid;
}

WASM_EXPORT uint32_t ar_entry_mode(uint32_t idx) {
    if (idx >= g_ar_entry_count) { return 0u; }
    return g_ar_entries[idx].mode;
}

WASM_EXPORT uint32_t ar_entry_name_len(uint32_t idx) {
    if (idx >= g_ar_entry_count) { return 0u; }
    return g_ar_entries[idx].name_len;
}

WASM_EXPORT int32_t ar_entry_copy_name(uint32_t idx, BYTE *dst, uint32_t cap) {
    const ArEntry *ent;
    if (idx >= g_ar_entry_count) { return CA_ERR_BAD_INDEX; }
    if (dst == NULL) { return CA_ERR_NULL; }
    ent = &g_ar_entries[idx];
    if (ent->name_len > cap) { return CA_ERR_BUF_FULL; }
    if (ent->name_len > 0u) {
        ca_copy(dst, g_ar_names + ent->name_off, ent->name_len);
    }
    return (int32_t)ent->name_len;
}

WASM_EXPORT int32_t ar_find_entry(const BYTE *name, uint32_t name_len) {
    uint32_t i;
    if (name == NULL && name_len > 0u) { return CA_ERR_NULL; }
    for (i = 0u; i < g_ar_entry_count; i++) {
        const ArEntry *ent = &g_ar_entries[i];
        if (ent->kind != AR_KIND_REGULAR) {
            continue;
        }
        if (ca_bytes_eq(g_ar_names + ent->name_off, ent->name_len, name, name_len)) {
            return (int32_t)i;
        }
    }
    return CA_ERR_NOT_FOUND;
}

/* ---- AR Builder ---- */

WASM_EXPORT void ar_builder_reset(uint32_t bsd_mode) {
    g_ar_bld_count = 0u;
    g_ar_bld_names_used = 0u;
    g_ar_bld_strtab_used = 0u;
    g_ar_bld_data_used = 0u;
    g_ar_bld_bsd_mode = (bsd_mode != 0u) ? 1u : 0u;
    g_last_err = CA_OK;
    g_last_err_off = 0u;
}

WASM_EXPORT int32_t ar_builder_add(const BYTE *name, uint32_t name_len,
                                   const BYTE *data, uint32_t data_len,
                                   uint32_t mode, uint32_t uid, uint32_t gid,
                                   uint32_t mtime) {
    ArBuildEntry *e;
    uint32_t i;
    uint32_t has_slash = 0u;
    uint32_t is_long = 0u;

    if (name == NULL || (data == NULL && data_len > 0u)) {
        return ca_fail(CA_ERR_NULL, 0u);
    }
    if (name_len == 0u || name_len > AR_MAX_NAME_LEN) {
        return ca_fail(CA_ERR_BAD_NAME, 0u);
    }
    if (g_ar_bld_count >= AR_BUILDER_MAX_ENTRIES) {
        return ca_fail(CA_ERR_TABLE_FULL, 0u);
    }
    if (g_ar_bld_names_used + name_len > AR_STRTAB_SIZE) {
        return ca_fail(CA_ERR_BUF_FULL, 0u);
    }
    if (g_ar_bld_data_used + data_len > CPIO_AR_OUT_BUF_SIZE) {
        return ca_fail(CA_ERR_BUF_FULL, 0u);
    }

    for (i = 0u; i < name_len; i++) {
        if (name[i] == (BYTE)'/') {
            has_slash = 1u;
            break;
        }
    }

    e = &g_ar_bld_entries[g_ar_bld_count];
    e->name_off = g_ar_bld_names_used;
    e->name_len = name_len;
    ca_copy(g_ar_bld_names + g_ar_bld_names_used, name, name_len);
    g_ar_bld_names_used += name_len;

    e->strtab_off = 0u;
    e->long_name = 0u;

    if (g_ar_bld_bsd_mode) {
        /* BSD mode uses #1/<len> when name > 16 or contains '/' */
        if (name_len > 16u || has_slash) {
            is_long = 1u;
        }
    } else {
        /* GNU/SVR4 mode uses trailing '/', so max inline name is 15 bytes */
        if (name_len > 15u || has_slash) {
            is_long = 1u;
        }
    }

    if (is_long && !g_ar_bld_bsd_mode) {
        if (g_ar_bld_strtab_used + name_len + 2u > AR_STRTAB_SIZE) {
            return ca_fail(CA_ERR_BUF_FULL, 0u);
        }
        e->strtab_off = g_ar_bld_strtab_used;
        e->long_name = 1u;
        ca_copy(g_ar_bld_strtab + g_ar_bld_strtab_used, name, name_len);
        g_ar_bld_strtab_used += name_len;
        g_ar_bld_strtab[g_ar_bld_strtab_used++] = (BYTE)'/';
        g_ar_bld_strtab[g_ar_bld_strtab_used++] = (BYTE)'\n';
    } else if (is_long && g_ar_bld_bsd_mode) {
        e->long_name = 1u;
    }

    e->data_off = g_ar_bld_data_used;
    e->data_len = data_len;
    if (data_len > 0u) {
        ca_copy(g_ar_bld_data + g_ar_bld_data_used, data, data_len);
        g_ar_bld_data_used += data_len;
    }
    e->mode = mode;
    e->uid = uid;
    e->gid = gid;
    e->mtime = mtime;

    g_ar_bld_count++;
    return (int32_t)(g_ar_bld_count - 1u);
}

WASM_EXPORT int32_t ar_builder_finish(BYTE *out, uint32_t cap) {
    uint32_t pos = 0u;
    uint32_t i;
    int32_t rc;

    if (out == NULL) {
        return ca_fail(CA_ERR_NULL, 0u);
    }
    if (cap < AR_MAGIC_LEN) {
        return ca_fail(CA_ERR_BUF_FULL, 0u);
    }

    ca_copy(out + pos, g_ar_magic, AR_MAGIC_LEN);
    pos += AR_MAGIC_LEN;

    /* Emit GNU "//" string table if needed */
    if (!g_ar_bld_bsd_mode && g_ar_bld_strtab_used > 0u) {
        uint32_t pad = g_ar_bld_strtab_used & 1u;
        if (pos + AR_HDR_LEN + g_ar_bld_strtab_used + pad > cap) {
            return ca_fail(CA_ERR_BUF_FULL, pos);
        }
        rc = ar_write_header(out + pos, cap - pos, g_ar_strtab_name, 2u,
                             0u, 0u, 0u, 0u, g_ar_bld_strtab_used);
        if (rc < 0) {
            return rc;
        }
        pos += AR_HDR_LEN;
        ca_copy(out + pos, g_ar_bld_strtab, g_ar_bld_strtab_used);
        pos += g_ar_bld_strtab_used;
        if (pad) {
            out[pos++] = (BYTE)'\n';
        }
    }

    /* Emit each member */
    for (i = 0u; i < g_ar_bld_count; i++) {
        const ArBuildEntry *e = &g_ar_bld_entries[i];
        BYTE hdr_name[AR_NAME_FIELD_LEN];
        uint32_t hdr_name_len = 0u;
        uint32_t total_size = e->data_len;
        uint32_t bsd_prefix_len = 0u;
        uint32_t pad;

        if (e->long_name) {
            if (g_ar_bld_bsd_mode) {
                /* BSD: #1/<len>, real name prepended to member payload */
                hdr_name[0] = (BYTE)'#';
                hdr_name[1] = (BYTE)'1';
                hdr_name[2] = (BYTE)'/';
                rc = ca_write_dec_left(hdr_name + 3u, AR_NAME_FIELD_LEN - 3u,
                                       e->name_len);
                if (rc != CA_OK) {
                    return ca_fail(rc, pos);
                }
                hdr_name_len = AR_NAME_FIELD_LEN;
                bsd_prefix_len = e->name_len;
                total_size += bsd_prefix_len;
            } else {
                /* GNU: /<strtab_off> */
                hdr_name[0] = (BYTE)'/';
                rc = ca_write_dec_left(hdr_name + 1u, AR_NAME_FIELD_LEN - 1u,
                                       e->strtab_off);
                if (rc != CA_OK) {
                    return ca_fail(rc, pos);
                }
                hdr_name_len = AR_NAME_FIELD_LEN;
            }
        } else {
            ca_copy(hdr_name, g_ar_bld_names + e->name_off, e->name_len);
            hdr_name_len = e->name_len;
            if (!g_ar_bld_bsd_mode) {
                hdr_name[hdr_name_len++] = (BYTE)'/';
            }
        }

        pad = total_size & 1u;
        if (pos + AR_HDR_LEN + total_size + pad > cap) {
            return ca_fail(CA_ERR_BUF_FULL, pos);
        }

        rc = ar_write_header(out + pos, cap - pos, hdr_name, hdr_name_len,
                             e->mtime, e->uid, e->gid, e->mode, total_size);
        if (rc < 0) {
            return rc;
        }
        pos += AR_HDR_LEN;

        if (bsd_prefix_len > 0u) {
            ca_copy(out + pos, g_ar_bld_names + e->name_off, bsd_prefix_len);
            pos += bsd_prefix_len;
        }
        if (e->data_len > 0u) {
            ca_copy(out + pos, g_ar_bld_data + e->data_off, e->data_len);
            pos += e->data_len;
        }
        if (pad) {
            out[pos++] = (BYTE)'\n';
        }
    }

    return (int32_t)pos;
}

/* ============================================================================
 * POSIX / Linux cpio SVR4 newc ("070701") and crc ("070702") Implementation
 * ============================================================================ */

static const BYTE g_cpio_magic_newc[CPIO_MAGIC_LEN] = {
    '0', '7', '0', '7', '0', '1'
};

static const BYTE g_cpio_magic_crc[CPIO_MAGIC_LEN] = {
    '0', '7', '0', '7', '0', '2'
};

static const BYTE g_cpio_trailer[11] = {
    'T', 'R', 'A', 'I', 'L', 'E', 'R', '!', '!', '!', 0
};

WASM_EXPORT uint32_t cpio_checksum(const BYTE *buf, uint32_t len) {
    uint32_t sum = 0u;
    uint32_t i;
    if (buf == NULL) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        sum += (uint32_t)buf[i];
    }
    return sum;
}

WASM_EXPORT uint32_t cpio_check_magic(const BYTE *buf, uint32_t len) {
    if (buf == NULL || len < CPIO_MAGIC_LEN) {
        return 0u;
    }
    if (ca_eq(buf, g_cpio_magic_newc, CPIO_MAGIC_LEN)) {
        return CPIO_FORMAT_NEWC;
    }
    if (ca_eq(buf, g_cpio_magic_crc, CPIO_MAGIC_LEN)) {
        return CPIO_FORMAT_CRC;
    }
    return 0u;
}

static int32_t cpio_parse_header_internal(const BYTE *hdr, uint32_t off,
                                          CpioEntry *out) {
    uint32_t fmt;
    int32_t rc;

    fmt = cpio_check_magic(hdr, CPIO_MAGIC_LEN);
    if (fmt == 0u) {
        return ca_fail(CA_ERR_BAD_MAGIC, off);
    }

    out->format = fmt;
    out->hdr_off = off;
    out->name_off = off + CPIO_HDR_LEN;
    out->is_trailer = 0u;

    if ((rc = ca_parse_hex8(hdr + 6u, &out->ino)) != CA_OK) { return ca_fail(rc, off + 6u); }
    if ((rc = ca_parse_hex8(hdr + 14u, &out->mode)) != CA_OK) { return ca_fail(rc, off + 14u); }
    if ((rc = ca_parse_hex8(hdr + 22u, &out->uid)) != CA_OK) { return ca_fail(rc, off + 22u); }
    if ((rc = ca_parse_hex8(hdr + 30u, &out->gid)) != CA_OK) { return ca_fail(rc, off + 30u); }
    if ((rc = ca_parse_hex8(hdr + 38u, &out->nlink)) != CA_OK) { return ca_fail(rc, off + 38u); }
    if ((rc = ca_parse_hex8(hdr + 46u, &out->mtime)) != CA_OK) { return ca_fail(rc, off + 46u); }
    if ((rc = ca_parse_hex8(hdr + 54u, &out->filesize)) != CA_OK) { return ca_fail(rc, off + 54u); }
    if ((rc = ca_parse_hex8(hdr + 62u, &out->devmajor)) != CA_OK) { return ca_fail(rc, off + 62u); }
    if ((rc = ca_parse_hex8(hdr + 70u, &out->devminor)) != CA_OK) { return ca_fail(rc, off + 70u); }
    if ((rc = ca_parse_hex8(hdr + 78u, &out->rdevmajor)) != CA_OK) { return ca_fail(rc, off + 78u); }
    if ((rc = ca_parse_hex8(hdr + 86u, &out->rdevminor)) != CA_OK) { return ca_fail(rc, off + 86u); }
    if ((rc = ca_parse_hex8(hdr + 94u, &out->namesize)) != CA_OK) { return ca_fail(rc, off + 94u); }
    if ((rc = ca_parse_hex8(hdr + 102u, &out->check)) != CA_OK) { return ca_fail(rc, off + 102u); }

    if (out->namesize == 0u || out->namesize > CPIO_MAX_NAME_LEN) {
        return ca_fail(CA_ERR_BAD_NAME, off + 94u);
    }
    out->name_len = out->namesize - 1u;
    out->data_off = out->name_off + out->namesize +
                    ca_align4_pad(CPIO_HDR_LEN + out->namesize);
    return CA_OK;
}

WASM_EXPORT int32_t cpio_parse_header(const BYTE *buf, uint32_t len) {
    if (buf == NULL) {
        return ca_fail(CA_ERR_NULL, 0u);
    }
    if (len < CPIO_HDR_LEN) {
        return ca_fail(CA_ERR_TRUNCATED, 0u);
    }
    g_last_err = CA_OK;
    return cpio_parse_header_internal(buf, 0u, &g_cpio_single_hdr);
}

WASM_EXPORT uint32_t cpio_single_hdr_format(void) { return g_cpio_single_hdr.format; }
WASM_EXPORT uint32_t cpio_single_hdr_ino(void) { return g_cpio_single_hdr.ino; }
WASM_EXPORT uint32_t cpio_single_hdr_mode(void) { return g_cpio_single_hdr.mode; }
WASM_EXPORT uint32_t cpio_single_hdr_uid(void) { return g_cpio_single_hdr.uid; }
WASM_EXPORT uint32_t cpio_single_hdr_gid(void) { return g_cpio_single_hdr.gid; }
WASM_EXPORT uint32_t cpio_single_hdr_nlink(void) { return g_cpio_single_hdr.nlink; }
WASM_EXPORT uint32_t cpio_single_hdr_mtime(void) { return g_cpio_single_hdr.mtime; }
WASM_EXPORT uint32_t cpio_single_hdr_filesize(void) { return g_cpio_single_hdr.filesize; }
WASM_EXPORT uint32_t cpio_single_hdr_devmajor(void) { return g_cpio_single_hdr.devmajor; }
WASM_EXPORT uint32_t cpio_single_hdr_devminor(void) { return g_cpio_single_hdr.devminor; }
WASM_EXPORT uint32_t cpio_single_hdr_rdevmajor(void) { return g_cpio_single_hdr.rdevmajor; }
WASM_EXPORT uint32_t cpio_single_hdr_rdevminor(void) { return g_cpio_single_hdr.rdevminor; }
WASM_EXPORT uint32_t cpio_single_hdr_namesize(void) { return g_cpio_single_hdr.namesize; }
WASM_EXPORT uint32_t cpio_single_hdr_check(void) { return g_cpio_single_hdr.check; }

WASM_EXPORT int32_t cpio_write_header(BYTE *out, uint32_t cap,
                                      uint32_t use_crc,
                                      uint32_t ino, uint32_t mode,
                                      uint32_t uid, uint32_t gid,
                                      uint32_t nlink, uint32_t mtime,
                                      uint32_t filesize,
                                      uint32_t devmajor, uint32_t devminor,
                                      uint32_t rdevmajor, uint32_t rdevminor,
                                      uint32_t namesize, uint32_t check) {
    if (out == NULL) {
        return ca_fail(CA_ERR_NULL, 0u);
    }
    if (cap < CPIO_HDR_LEN) {
        return ca_fail(CA_ERR_BUF_FULL, 0u);
    }
    if (namesize == 0u) {
        return ca_fail(CA_ERR_BAD_NAME, 0u);
    }

    ca_copy(out, use_crc ? g_cpio_magic_crc : g_cpio_magic_newc, CPIO_MAGIC_LEN);
    ca_write_hex8(out + 6u, ino);
    ca_write_hex8(out + 14u, mode);
    ca_write_hex8(out + 22u, uid);
    ca_write_hex8(out + 30u, gid);
    ca_write_hex8(out + 38u, nlink);
    ca_write_hex8(out + 46u, mtime);
    ca_write_hex8(out + 54u, filesize);
    ca_write_hex8(out + 62u, devmajor);
    ca_write_hex8(out + 70u, devminor);
    ca_write_hex8(out + 78u, rdevmajor);
    ca_write_hex8(out + 86u, rdevminor);
    ca_write_hex8(out + 94u, namesize);
    ca_write_hex8(out + 102u, use_crc ? check : 0u);
    return (int32_t)CPIO_HDR_LEN;
}

WASM_EXPORT int32_t cpio_walk(const BYTE *buf, uint32_t len,
                              uint32_t verify_crc) {
    uint32_t pos = 0u;

    if (buf == NULL) {
        return ca_fail(CA_ERR_NULL, 0u);
    }
    g_last_err = CA_OK;
    g_last_err_off = 0u;
    g_cpio_entry_count = 0u;
    g_cpio_saw_trailer = 0u;
    g_cpio_archive_end = 0u;
    g_cpio_format = 0u;

    while (pos < len) {
        CpioEntry ent;
        uint32_t name_pad;
        uint32_t data_pad;
        uint32_t next_pos;
        int32_t rc;

        if (len - pos < CPIO_HDR_LEN) {
            return ca_fail(CA_ERR_TRUNCATED, pos);
        }

        rc = cpio_parse_header_internal(buf + pos, pos, &ent);
        if (rc != CA_OK) {
            return rc;
        }
        if (g_cpio_format == 0u) {
            g_cpio_format = ent.format;
        }

        name_pad = ca_align4_pad(CPIO_HDR_LEN + ent.namesize);
        if (len - ent.name_off < ent.namesize + name_pad) {
            return ca_fail(CA_ERR_TRUNCATED, ent.name_off);
        }
        if (buf[ent.name_off + ent.namesize - 1u] != 0u) {
            return ca_fail(CA_ERR_BAD_NAME, ent.name_off + ent.namesize - 1u);
        }

        data_pad = ca_align4_pad(ent.filesize);
        if (len - ent.data_off < ent.filesize + data_pad) {
            return ca_fail(CA_ERR_TRUNCATED, ent.data_off);
        }

        next_pos = ent.data_off + ent.filesize + data_pad;

        /* Check trailer sentinel */
        if (ent.namesize == 11u &&
            ca_eq(buf + ent.name_off, g_cpio_trailer, 11u)) {
            ent.is_trailer = 1u;
            g_cpio_saw_trailer = 1u;
            g_cpio_archive_end = next_pos;
            return (int32_t)g_cpio_entry_count;
        }

        if (verify_crc && ent.format == CPIO_FORMAT_CRC) {
            uint32_t sum = cpio_checksum(buf + ent.data_off, ent.filesize);
            if (sum != ent.check) {
                return ca_fail(CA_ERR_BAD_CHECKSUM, ent.hdr_off + 102u);
            }
        }

        if (g_cpio_entry_count >= CPIO_MAX_ENTRIES) {
            return ca_fail(CA_ERR_TABLE_FULL, pos);
        }
        ca_copy((BYTE *)&g_cpio_entries[g_cpio_entry_count++],
                (const BYTE *)&ent, (uint32_t)sizeof(CpioEntry));
        pos = next_pos;
    }

    return ca_fail(CA_ERR_MISSING_TRAILER, pos);
}

WASM_EXPORT uint32_t cpio_entry_count(void) { return g_cpio_entry_count; }
WASM_EXPORT uint32_t cpio_saw_trailer(void) { return g_cpio_saw_trailer; }
WASM_EXPORT uint32_t cpio_archive_end(void) { return g_cpio_archive_end; }
WASM_EXPORT uint32_t cpio_archive_format(void) { return g_cpio_format; }

WASM_EXPORT uint32_t cpio_entry_format(uint32_t idx) {
    return (idx < g_cpio_entry_count) ? g_cpio_entries[idx].format : 0u;
}
WASM_EXPORT uint32_t cpio_entry_hdr_off(uint32_t idx) {
    return (idx < g_cpio_entry_count) ? g_cpio_entries[idx].hdr_off : 0u;
}
WASM_EXPORT uint32_t cpio_entry_name_off(uint32_t idx) {
    return (idx < g_cpio_entry_count) ? g_cpio_entries[idx].name_off : 0u;
}
WASM_EXPORT uint32_t cpio_entry_name_len(uint32_t idx) {
    return (idx < g_cpio_entry_count) ? g_cpio_entries[idx].name_len : 0u;
}
WASM_EXPORT uint32_t cpio_entry_data_off(uint32_t idx) {
    return (idx < g_cpio_entry_count) ? g_cpio_entries[idx].data_off : 0u;
}
WASM_EXPORT uint32_t cpio_entry_filesize(uint32_t idx) {
    return (idx < g_cpio_entry_count) ? g_cpio_entries[idx].filesize : 0u;
}
WASM_EXPORT uint32_t cpio_entry_ino(uint32_t idx) {
    return (idx < g_cpio_entry_count) ? g_cpio_entries[idx].ino : 0u;
}
WASM_EXPORT uint32_t cpio_entry_mode(uint32_t idx) {
    return (idx < g_cpio_entry_count) ? g_cpio_entries[idx].mode : 0u;
}
WASM_EXPORT uint32_t cpio_entry_uid(uint32_t idx) {
    return (idx < g_cpio_entry_count) ? g_cpio_entries[idx].uid : 0u;
}
WASM_EXPORT uint32_t cpio_entry_gid(uint32_t idx) {
    return (idx < g_cpio_entry_count) ? g_cpio_entries[idx].gid : 0u;
}
WASM_EXPORT uint32_t cpio_entry_nlink(uint32_t idx) {
    return (idx < g_cpio_entry_count) ? g_cpio_entries[idx].nlink : 0u;
}
WASM_EXPORT uint32_t cpio_entry_mtime(uint32_t idx) {
    return (idx < g_cpio_entry_count) ? g_cpio_entries[idx].mtime : 0u;
}
WASM_EXPORT uint32_t cpio_entry_check(uint32_t idx) {
    return (idx < g_cpio_entry_count) ? g_cpio_entries[idx].check : 0u;
}

WASM_EXPORT int32_t cpio_find_entry(const BYTE *archive, uint32_t archive_len,
                                    const BYTE *name, uint32_t name_len) {
    uint32_t i;
    if (archive == NULL || (name == NULL && name_len > 0u)) {
        return CA_ERR_NULL;
    }
    for (i = 0u; i < g_cpio_entry_count; i++) {
        const CpioEntry *e = &g_cpio_entries[i];
        if (e->name_off + e->name_len > archive_len) {
            continue;
        }
        if (ca_bytes_eq(archive + e->name_off, e->name_len, name, name_len)) {
            return (int32_t)i;
        }
    }
    return CA_ERR_NOT_FOUND;
}

/* ---- CPIO Builder ---- */

WASM_EXPORT void cpio_builder_reset(uint32_t use_crc) {
    g_cpio_bld_count = 0u;
    g_cpio_bld_names_used = 0u;
    g_cpio_bld_data_used = 0u;
    g_cpio_bld_format = use_crc ? CPIO_FORMAT_CRC : CPIO_FORMAT_NEWC;
    g_cpio_bld_next_ino = 1u;
    g_last_err = CA_OK;
    g_last_err_off = 0u;
}

WASM_EXPORT int32_t cpio_builder_add(const BYTE *name, uint32_t name_len,
                                     const BYTE *data, uint32_t data_len,
                                     uint32_t mode, uint32_t uid, uint32_t gid,
                                     uint32_t nlink, uint32_t mtime,
                                     uint32_t ino,
                                     uint32_t devmajor, uint32_t devminor,
                                     uint32_t rdevmajor, uint32_t rdevminor) {
    CpioBuildEntry *e;

    if (name == NULL || (data == NULL && data_len > 0u)) {
        return ca_fail(CA_ERR_NULL, 0u);
    }
    if (name_len == 0u || name_len + 1u > CPIO_MAX_NAME_LEN) {
        return ca_fail(CA_ERR_BAD_NAME, 0u);
    }
    if (g_cpio_bld_count >= CPIO_BUILDER_MAX_ENTRIES) {
        return ca_fail(CA_ERR_TABLE_FULL, 0u);
    }
    if (g_cpio_bld_names_used + name_len + 1u > CPIO_BUILDER_STR_SIZE) {
        return ca_fail(CA_ERR_BUF_FULL, 0u);
    }
    if (g_cpio_bld_data_used + data_len > CPIO_AR_OUT_BUF_SIZE) {
        return ca_fail(CA_ERR_BUF_FULL, 0u);
    }

    e = &g_cpio_bld_entries[g_cpio_bld_count];
    e->name_off = g_cpio_bld_names_used;
    e->name_len = name_len;
    ca_copy(g_cpio_bld_names + g_cpio_bld_names_used, name, name_len);
    g_cpio_bld_names[g_cpio_bld_names_used + name_len] = 0u;
    g_cpio_bld_names_used += name_len + 1u;

    e->data_off = g_cpio_bld_data_used;
    e->filesize = data_len;
    if (data_len > 0u) {
        ca_copy(g_cpio_bld_data + g_cpio_bld_data_used, data, data_len);
        g_cpio_bld_data_used += data_len;
    }

    e->ino = (ino != 0u) ? ino : g_cpio_bld_next_ino++;
    e->mode = mode;
    e->uid = uid;
    e->gid = gid;
    e->nlink = (nlink != 0u) ? nlink : 1u;
    e->mtime = mtime;
    e->devmajor = devmajor;
    e->devminor = devminor;
    e->rdevmajor = rdevmajor;
    e->rdevminor = rdevminor;

    g_cpio_bld_count++;
    return (int32_t)(g_cpio_bld_count - 1u);
}

WASM_EXPORT int32_t cpio_builder_add_simple(const BYTE *name, uint32_t name_len,
                                            const BYTE *data, uint32_t data_len,
                                            uint32_t mode, uint32_t mtime) {
    return cpio_builder_add(name, name_len, data, data_len,
                            mode, 0u, 0u, 1u, mtime, 0u, 0u, 0u, 0u, 0u);
}

WASM_EXPORT int32_t cpio_builder_finish(BYTE *out, uint32_t cap) {
    uint32_t pos = 0u;
    uint32_t i;
    uint32_t use_crc = (g_cpio_bld_format == CPIO_FORMAT_CRC) ? 1u : 0u;
    uint32_t trailer_namesize = 11u;
    uint32_t trailer_name_pad = ca_align4_pad(CPIO_HDR_LEN + trailer_namesize);
    int32_t rc;

    if (out == NULL) {
        return ca_fail(CA_ERR_NULL, 0u);
    }

    for (i = 0u; i < g_cpio_bld_count; i++) {
        const CpioBuildEntry *e = &g_cpio_bld_entries[i];
        uint32_t namesize = e->name_len + 1u;
        uint32_t name_pad = ca_align4_pad(CPIO_HDR_LEN + namesize);
        uint32_t data_pad = ca_align4_pad(e->filesize);
        uint32_t check = use_crc ? cpio_checksum(g_cpio_bld_data + e->data_off,
                                                 e->filesize) : 0u;

        if (pos + CPIO_HDR_LEN + namesize + name_pad + e->filesize + data_pad > cap) {
            return ca_fail(CA_ERR_BUF_FULL, pos);
        }

        rc = cpio_write_header(out + pos, cap - pos, use_crc,
                               e->ino, e->mode, e->uid, e->gid,
                               e->nlink, e->mtime, e->filesize,
                               e->devmajor, e->devminor,
                               e->rdevmajor, e->rdevminor,
                               namesize, check);
        if (rc < 0) {
            return rc;
        }
        pos += CPIO_HDR_LEN;

        ca_copy(out + pos, g_cpio_bld_names + e->name_off, namesize);
        pos += namesize;
        if (name_pad > 0u) {
            ca_zero(out + pos, name_pad);
            pos += name_pad;
        }

        if (e->filesize > 0u) {
            ca_copy(out + pos, g_cpio_bld_data + e->data_off, e->filesize);
            pos += e->filesize;
        }
        if (data_pad > 0u) {
            ca_zero(out + pos, data_pad);
            pos += data_pad;
        }
    }

    /* Emit "TRAILER!!!" sentinel */
    if (pos + CPIO_HDR_LEN + trailer_namesize + trailer_name_pad > cap) {
        return ca_fail(CA_ERR_BUF_FULL, pos);
    }
    rc = cpio_write_header(out + pos, cap - pos, use_crc,
                           0u, 0u, 0u, 0u, 1u, 0u, 0u,
                           0u, 0u, 0u, 0u,
                           trailer_namesize, 0u);
    if (rc < 0) {
        return rc;
    }
    pos += CPIO_HDR_LEN;
    ca_copy(out + pos, g_cpio_trailer, trailer_namesize);
    pos += trailer_namesize;
    if (trailer_name_pad > 0u) {
        ca_zero(out + pos, trailer_name_pad);
        pos += trailer_name_pad;
    }

    return (int32_t)pos;
}
