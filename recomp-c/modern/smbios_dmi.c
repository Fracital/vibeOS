/*
 * DMTF SMBIOS 2.x/3.x ("_SM_", "_SM3_") entry point and structure table parser
 * ported to standalone C for wasm32-freestanding.
 *
 * Origins & specifications:
 *   - DMTF System Management BIOS (SMBIOS) Reference Specification (DSP0134)
 *     v2.1 through v3.7:
 *       - 32-bit Entry Point Structure ("_SM_", 31 bytes) with "_DMI_"
 *         15-byte Intermediate Anchor String and dual modulo-256 checksums.
 *       - 64-bit Entry Point Structure ("_SM3_", 24+ bytes) with modulo-256
 *         checksum and 64-bit table base address.
 *       - Structure header (4 bytes: type, length, handle) followed by
 *         formatted area and unformatted double-NUL-terminated ASCII string
 *         table (1-based string indices; 0 means unspecified).
 *       - Typed structures: Type 0 (BIOS Info), Type 1 (System Info w/ UUID),
 *         Type 2 (Baseboard), Type 3 (Chassis), Type 4 (Processor),
 *         Type 17 (Memory Device), Type 127 (End-of-Table).
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No signed char ABI parameters (uint8_t / BYTE only).
 *   - Plain ASCII only. No fake stubs or placeholders.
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

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module ABI & static scratch buffers ---- */

#define SMBIOS_ABI_VERSION          0x00010000u
#define SMBIOS_SCRATCH_SIZE         8192u
#define SMBIOS_TABLE_BUF_SIZE       16384u
#define SMBIOS_STR_BUF_SIZE         512u
#define SMBIOS_MAX_STRUCTURES       256u

static BYTE g_smbios_scratch[SMBIOS_SCRATCH_SIZE];
static BYTE g_smbios_table_buf[SMBIOS_TABLE_BUF_SIZE];
static BYTE g_smbios_str_buf[SMBIOS_STR_BUF_SIZE];

/* ---- Status / error codes ---- */

#define SMBIOS_OK                   0
#define SMBIOS_ERR_INVALID          -1
#define SMBIOS_ERR_TRUNCATED        -2
#define SMBIOS_ERR_BAD_SIG          -3
#define SMBIOS_ERR_BAD_CHECKSUM     -4
#define SMBIOS_ERR_BAD_LENGTH       -5
#define SMBIOS_ERR_NOT_FOUND        -6
#define SMBIOS_ERR_BUFFER_SMALL     -7
#define SMBIOS_ERR_UNTERMINATED     -8
#define SMBIOS_ERR_FULL             -9
#define SMBIOS_ERR_END_OF_TABLE     -10

/* ---- SMBIOS constants ---- */

#define SMBIOS_EPS2_SIZE            31u
#define SMBIOS_EPS2_INT_OFFSET      16u
#define SMBIOS_EPS2_INT_SIZE        15u
#define SMBIOS_EPS3_MIN_SIZE        24u

#define SMBIOS_HDR_SIZE             4u

#define SMBIOS_VER_NONE             0u
#define SMBIOS_VER_2X               2u
#define SMBIOS_VER_3X               3u

/* Standard structure types */
#define SMBIOS_TYPE_BIOS            0u
#define SMBIOS_TYPE_SYSTEM          1u
#define SMBIOS_TYPE_BASEBOARD       2u
#define SMBIOS_TYPE_CHASSIS         3u
#define SMBIOS_TYPE_PROCESSOR       4u
#define SMBIOS_TYPE_MEMORY_DEVICE   17u
#define SMBIOS_TYPE_END_OF_TABLE    127u

/* Memory Device (Type 17) size sentinels */
#define SMBIOS_MEM_SIZE_NONE        0x0000u
#define SMBIOS_MEM_SIZE_UNKNOWN     0xFFFFu
#define SMBIOS_MEM_SIZE_EXTENDED    0x7FFFu
#define SMBIOS_MEM_SIZE_KB_FLAG     0x8000u

/* ---- Low-level freestanding helpers (no libc imports) ---- */

static INTERNAL void sb_zero(BYTE *dst, DWORD len) {
    volatile BYTE *v = (volatile BYTE *)dst;
    for (DWORD i = 0u; i < len; i++) {
        v[i] = 0u;
    }
}

static INTERNAL void sb_copy(BYTE *dst, const BYTE *src, DWORD len) {
    volatile BYTE *vd = (volatile BYTE *)dst;
    for (DWORD i = 0u; i < len; i++) {
        vd[i] = src[i];
    }
}

static INTERNAL DWORD sb_cstr_len(const char *s) {
    DWORD n = 0u;
    if (!s) return 0u;
    while (s[n] != '\0') n++;
    return n;
}

static INTERNAL WORD read_le16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

static INTERNAL DWORD read_le32(const BYTE *p) {
    return (DWORD)p[0]
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

static INTERNAL QWORD read_le64(const BYTE *p) {
    DWORD lo = read_le32(p);
    DWORD hi = read_le32(p + 4);
    return ((QWORD)hi << 32) | (QWORD)lo;
}

static INTERNAL void write_le16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

static INTERNAL void write_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

static INTERNAL BYTE smbios_sum_bytes(const BYTE *p, DWORD len) {
    DWORD sum = 0u;
    for (DWORD i = 0u; i < len; i++) {
        sum += (DWORD)p[i];
    }
    return (BYTE)(sum & 0xFFu);
}

static INTERNAL LONG match_sig(const BYTE *p, const char *sig, DWORD len) {
    for (DWORD i = 0u; i < len; i++) {
        if (p[i] != (BYTE)sig[i]) return 0;
    }
    return 1;
}

static INTERNAL BYTE hex_digit(BYTE v) {
    v &= 0x0Fu;
    return (v < 10u) ? (BYTE)('0' + v) : (BYTE)('a' + (v - 10u));
}

static INTERNAL void append_hex_byte(BYTE *dst, DWORD *pos, BYTE b) {
    dst[(*pos)++] = hex_digit((BYTE)(b >> 4));
    dst[(*pos)++] = hex_digit(b);
}

static INTERNAL LONG copy_cstr_to_buf(const char *s, BYTE *out, DWORD out_cap) {
    DWORD len = sb_cstr_len(s);
    if (!out || out_cap == 0u) return SMBIOS_ERR_BUFFER_SMALL;
    if (len + 1u > out_cap) {
        DWORD n = out_cap - 1u;
        for (DWORD i = 0u; i < n; i++) out[i] = (BYTE)s[i];
        out[n] = 0u;
        return SMBIOS_ERR_BUFFER_SMALL;
    }
    for (DWORD i = 0u; i < len; i++) out[i] = (BYTE)s[i];
    out[len] = 0u;
    return (LONG)len;
}

/* ---- Module buffer & ABI exports ---- */

WASM_EXPORT DWORD smbios_abi_version(void) {
    return SMBIOS_ABI_VERSION;
}

WASM_EXPORT BYTE *smbios_scratch_ptr(void) {
    return g_smbios_scratch;
}

WASM_EXPORT DWORD smbios_scratch_size(void) {
    return SMBIOS_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *smbios_table_buf_ptr(void) {
    return g_smbios_table_buf;
}

WASM_EXPORT DWORD smbios_table_buf_size(void) {
    return SMBIOS_TABLE_BUF_SIZE;
}

WASM_EXPORT BYTE *smbios_str_buf_ptr(void) {
    return g_smbios_str_buf;
}

WASM_EXPORT DWORD smbios_str_buf_size(void) {
    return SMBIOS_STR_BUF_SIZE;
}

/* ---- Modulo-256 checksum helpers ---- */

WASM_EXPORT BYTE smbios_checksum_compute(const BYTE *buf, DWORD len) {
    if (!buf) return 0u;
    return (BYTE)((256u - (DWORD)smbios_sum_bytes(buf, len)) & 0xFFu);
}

WASM_EXPORT LONG smbios_checksum_verify(const BYTE *buf, DWORD len) {
    if (!buf || len == 0u) return SMBIOS_ERR_INVALID;
    return (smbios_sum_bytes(buf, len) == 0u) ? SMBIOS_OK : SMBIOS_ERR_BAD_CHECKSUM;
}

WASM_EXPORT LONG smbios_checksum_write(BYTE *buf, DWORD len, DWORD csum_offset) {
    if (!buf || len == 0u || csum_offset >= len) return SMBIOS_ERR_INVALID;
    buf[csum_offset] = 0u;
    buf[csum_offset] = smbios_checksum_compute(buf, len);
    return SMBIOS_OK;
}

/* ---- Parsed Entry Point state ---- */

typedef struct {
    DWORD ep_version;        /* 2 = "_SM_", 3 = "_SM3_", 0 = none */
    BYTE  ep_length;
    BYTE  major;
    BYTE  minor;
    BYTE  docrev;
    BYTE  ep_revision;
    BYTE  bcd_revision;
    WORD  max_struct_size;
    WORD  num_structs;       /* 0 if SMBIOS 3.x (not present in _SM3_) */
    DWORD table_length;      /* table length (2.x) or max size (3.x) */
    QWORD table_addr;        /* physical base address of structure table */
    LONG  status;
} SmbiosEntryPoint;

static SmbiosEntryPoint g_ep;

/* ---- Structure table index ---- */

typedef struct {
    DWORD offset;            /* byte offset from table start */
    DWORD total_size;        /* header + formatted + string section incl. double-NUL */
    DWORD str_offset;        /* byte offset of string section start */
    DWORD str_size;          /* byte size of string section incl. trailing double-NUL */
    WORD  handle;
    BYTE  type;
    BYTE  formatted_len;
} SmbiosStructEntry;

static const BYTE *g_table_ptr = NULL;
static DWORD g_table_len = 0u;
static DWORD g_struct_count = 0u;
static LONG  g_saw_end_of_table = 0;
static SmbiosStructEntry g_structs[SMBIOS_MAX_STRUCTURES];

/* ---- Entry Point parsers & builders ---- */

WASM_EXPORT LONG smbios_parse_eps2(const BYTE *buf, DWORD len) {
    if (!buf) return SMBIOS_ERR_INVALID;
    if (len < SMBIOS_EPS2_SIZE) return SMBIOS_ERR_TRUNCATED;
    if (!match_sig(buf, "_SM_", 4u)) return SMBIOS_ERR_BAD_SIG;

    BYTE ep_len = buf[0x05];
    if (ep_len < SMBIOS_EPS2_SIZE || (DWORD)ep_len > len) return SMBIOS_ERR_BAD_LENGTH;

    if (!match_sig(buf + SMBIOS_EPS2_INT_OFFSET, "_DMI_", 5u)) {
        return SMBIOS_ERR_BAD_SIG;
    }

    if (smbios_sum_bytes(buf, (DWORD)ep_len) != 0u) {
        return SMBIOS_ERR_BAD_CHECKSUM;
    }

    if (smbios_sum_bytes(buf + SMBIOS_EPS2_INT_OFFSET, SMBIOS_EPS2_INT_SIZE) != 0u) {
        return SMBIOS_ERR_BAD_CHECKSUM;
    }

    sb_zero((BYTE *)&g_ep, (DWORD)sizeof(g_ep));
    g_ep.ep_version = SMBIOS_VER_2X;
    g_ep.ep_length = ep_len;
    g_ep.major = buf[0x06];
    g_ep.minor = buf[0x07];
    g_ep.docrev = 0u;
    g_ep.max_struct_size = read_le16(buf + 0x08);
    g_ep.ep_revision = buf[0x0A];
    g_ep.table_length = (DWORD)read_le16(buf + 0x16);
    g_ep.table_addr = (QWORD)read_le32(buf + 0x18);
    g_ep.num_structs = read_le16(buf + 0x1C);
    g_ep.bcd_revision = buf[0x1E];
    g_ep.status = SMBIOS_OK;
    return SMBIOS_OK;
}

WASM_EXPORT LONG smbios_parse_eps3(const BYTE *buf, DWORD len) {
    if (!buf) return SMBIOS_ERR_INVALID;
    if (len < SMBIOS_EPS3_MIN_SIZE) return SMBIOS_ERR_TRUNCATED;
    if (!match_sig(buf, "_SM3_", 5u)) return SMBIOS_ERR_BAD_SIG;

    BYTE ep_len = buf[0x06];
    if (ep_len < SMBIOS_EPS3_MIN_SIZE || (DWORD)ep_len > len) {
        return SMBIOS_ERR_BAD_LENGTH;
    }

    if (smbios_sum_bytes(buf, (DWORD)ep_len) != 0u) {
        return SMBIOS_ERR_BAD_CHECKSUM;
    }

    sb_zero((BYTE *)&g_ep, (DWORD)sizeof(g_ep));
    g_ep.ep_version = SMBIOS_VER_3X;
    g_ep.ep_length = ep_len;
    g_ep.major = buf[0x07];
    g_ep.minor = buf[0x08];
    g_ep.docrev = buf[0x09];
    g_ep.ep_revision = buf[0x0A];
    g_ep.max_struct_size = 0u;
    g_ep.num_structs = 0u;
    g_ep.table_length = read_le32(buf + 0x0C);
    g_ep.table_addr = read_le64(buf + 0x10);
    g_ep.bcd_revision = 0u;
    g_ep.status = SMBIOS_OK;
    return SMBIOS_OK;
}

/* Auto-detect "_SM3_" (preferred) or "_SM_" entry point at buf[0]. */
WASM_EXPORT LONG smbios_parse_entry_point(const BYTE *buf, DWORD len) {
    if (!buf || len < 4u) return SMBIOS_ERR_TRUNCATED;
    if (len >= 5u && match_sig(buf, "_SM3_", 5u)) {
        return smbios_parse_eps3(buf, len);
    }
    if (match_sig(buf, "_SM_", 4u)) {
        return smbios_parse_eps2(buf, len);
    }
    return SMBIOS_ERR_BAD_SIG;
}

/* Scan a memory region on 16-byte paragraph boundaries for a valid entry point.
 * Returns byte offset of first valid "_SM3_" (or "_SM_" if no "_SM3_" found),
 * or SMBIOS_ERR_NOT_FOUND. */
WASM_EXPORT LONG smbios_find_entry_point(const BYTE *mem, DWORD mem_len) {
    LONG found_v2 = -1;
    if (!mem || mem_len < SMBIOS_EPS3_MIN_SIZE) return SMBIOS_ERR_NOT_FOUND;

    for (DWORD off = 0u; off + 16u <= mem_len; off += 16u) {
        DWORD rem = mem_len - off;
        if (rem >= SMBIOS_EPS3_MIN_SIZE && match_sig(mem + off, "_SM3_", 5u)) {
            if (smbios_parse_eps3(mem + off, rem) == SMBIOS_OK) {
                return (LONG)off;
            }
        }
        if (found_v2 < 0 && rem >= SMBIOS_EPS2_SIZE && match_sig(mem + off, "_SM_", 4u)) {
            SmbiosEntryPoint saved = g_ep;
            if (smbios_parse_eps2(mem + off, rem) == SMBIOS_OK) {
                found_v2 = (LONG)off;
            }
            g_ep = saved;
        }
    }

    if (found_v2 >= 0) {
        smbios_parse_eps2(mem + (DWORD)found_v2, mem_len - (DWORD)found_v2);
        return found_v2;
    }
    return SMBIOS_ERR_NOT_FOUND;
}

/* Build a valid 31-byte SMBIOS 2.1+ ("_SM_" + "_DMI_") Entry Point Structure. */
WASM_EXPORT LONG smbios_build_eps2(
    BYTE *out,
    DWORD out_cap,
    BYTE major,
    BYTE minor,
    WORD max_struct_size,
    DWORD table_addr,
    WORD table_len,
    WORD num_structs
) {
    if (!out || out_cap < SMBIOS_EPS2_SIZE) return SMBIOS_ERR_BUFFER_SMALL;
    sb_zero(out, SMBIOS_EPS2_SIZE);

    out[0x00] = (BYTE)'_';
    out[0x01] = (BYTE)'S';
    out[0x02] = (BYTE)'M';
    out[0x03] = (BYTE)'_';
    out[0x04] = 0u;
    out[0x05] = (BYTE)SMBIOS_EPS2_SIZE;
    out[0x06] = major;
    out[0x07] = minor;
    write_le16(out + 0x08, max_struct_size);
    out[0x0A] = 0u; /* Entry Point Revision: SMBIOS 2.1 */

    out[0x10] = (BYTE)'_';
    out[0x11] = (BYTE)'D';
    out[0x12] = (BYTE)'M';
    out[0x13] = (BYTE)'I';
    out[0x14] = (BYTE)'_';
    out[0x15] = 0u;
    write_le16(out + 0x16, table_len);
    write_le32(out + 0x18, table_addr);
    write_le16(out + 0x1C, num_structs);
    out[0x1E] = (BYTE)(((major & 0x0Fu) << 4) | (minor & 0x0Fu));

    /* Compute intermediate checksum first (bytes 0x10..0x1E). */
    out[0x15] = smbios_checksum_compute(out + SMBIOS_EPS2_INT_OFFSET, SMBIOS_EPS2_INT_SIZE);
    /* Compute primary checksum over full 31-byte header. */
    out[0x04] = smbios_checksum_compute(out, SMBIOS_EPS2_SIZE);
    return (LONG)SMBIOS_EPS2_SIZE;
}

/* Build a valid 24-byte SMBIOS 3.0+ ("_SM3_") Entry Point Structure. */
WASM_EXPORT LONG smbios_build_eps3(
    BYTE *out,
    DWORD out_cap,
    BYTE major,
    BYTE minor,
    BYTE docrev,
    DWORD table_max_size,
    DWORD table_addr_lo,
    DWORD table_addr_hi
) {
    if (!out || out_cap < SMBIOS_EPS3_MIN_SIZE) return SMBIOS_ERR_BUFFER_SMALL;
    sb_zero(out, SMBIOS_EPS3_MIN_SIZE);

    out[0x00] = (BYTE)'_';
    out[0x01] = (BYTE)'S';
    out[0x02] = (BYTE)'M';
    out[0x03] = (BYTE)'3';
    out[0x04] = (BYTE)'_';
    out[0x05] = 0u;
    out[0x06] = (BYTE)SMBIOS_EPS3_MIN_SIZE;
    out[0x07] = major;
    out[0x08] = minor;
    out[0x09] = docrev;
    out[0x0A] = 0x01u; /* Entry Point Revision: SMBIOS 3.0 */
    out[0x0B] = 0u;
    write_le32(out + 0x0C, table_max_size);
    write_le32(out + 0x10, table_addr_lo);
    write_le32(out + 0x14, table_addr_hi);

    out[0x05] = smbios_checksum_compute(out, SMBIOS_EPS3_MIN_SIZE);
    return (LONG)SMBIOS_EPS3_MIN_SIZE;
}

/* Entry point field getters */
WASM_EXPORT DWORD smbios_ep_version(void)         { return g_ep.ep_version; }
WASM_EXPORT DWORD smbios_ep_length(void)          { return (DWORD)g_ep.ep_length; }
WASM_EXPORT DWORD smbios_ep_major(void)           { return (DWORD)g_ep.major; }
WASM_EXPORT DWORD smbios_ep_minor(void)           { return (DWORD)g_ep.minor; }
WASM_EXPORT DWORD smbios_ep_docrev(void)          { return (DWORD)g_ep.docrev; }
WASM_EXPORT DWORD smbios_ep_revision(void)        { return (DWORD)g_ep.ep_revision; }
WASM_EXPORT DWORD smbios_ep_bcd_revision(void)    { return (DWORD)g_ep.bcd_revision; }
WASM_EXPORT DWORD smbios_ep_max_struct_size(void) { return (DWORD)g_ep.max_struct_size; }
WASM_EXPORT DWORD smbios_ep_num_structs(void)     { return (DWORD)g_ep.num_structs; }
WASM_EXPORT DWORD smbios_ep_table_length(void)    { return g_ep.table_length; }
WASM_EXPORT DWORD smbios_ep_table_addr_lo(void)   { return (DWORD)(g_ep.table_addr & 0xFFFFFFFFu); }
WASM_EXPORT DWORD smbios_ep_table_addr_hi(void)   { return (DWORD)((g_ep.table_addr >> 32) & 0xFFFFFFFFu); }

/* ---- Structure table walker ---- */

/* Locate the end of the unformatted string section starting at str_start.
 * Returns byte offset just after the terminating double-NUL, or SMBIOS_ERR_UNTERMINATED. */
static INTERNAL LONG find_struct_end(const BYTE *table, DWORD table_len, DWORD str_start) {
    if (str_start + 2u > table_len) return SMBIOS_ERR_TRUNCATED;

    /* Empty string section is exactly two NUL bytes (0x00 0x00). */
    if (table[str_start] == 0u && table[str_start + 1u] == 0u) {
        return (LONG)(str_start + 2u);
    }

    for (DWORD i = str_start; i + 1u < table_len; i++) {
        if (table[i] == 0u && table[i + 1u] == 0u) {
            return (LONG)(i + 2u);
        }
    }
    return SMBIOS_ERR_UNTERMINATED;
}

/* Parse and index an SMBIOS structure table.
 * max_structures = 0 means walk until Type 127 or end of table_len.
 * Returns the number of indexed structures (including Type 127 if present),
 * or a negative SMBIOS_ERR_* code on malformed input. */
WASM_EXPORT LONG smbios_table_init(const BYTE *table, DWORD table_len, DWORD max_structures) {
    g_table_ptr = NULL;
    g_table_len = 0u;
    g_struct_count = 0u;
    g_saw_end_of_table = 0;

    if (!table || table_len < SMBIOS_HDR_SIZE) return SMBIOS_ERR_INVALID;

    DWORD off = 0u;
    DWORD count = 0u;

    while (off + SMBIOS_HDR_SIZE <= table_len) {
        if (max_structures > 0u && count >= max_structures) break;
        if (count >= SMBIOS_MAX_STRUCTURES) return SMBIOS_ERR_FULL;

        BYTE type = table[off];
        BYTE flen = table[off + 1u];
        WORD handle = read_le16(table + off + 2u);

        if (flen < SMBIOS_HDR_SIZE) return SMBIOS_ERR_BAD_LENGTH;
        if (off + (DWORD)flen > table_len) return SMBIOS_ERR_TRUNCATED;

        DWORD str_start = off + (DWORD)flen;
        LONG end_off = find_struct_end(table, table_len, str_start);
        if (end_off < 0) return end_off;

        SmbiosStructEntry *e = &g_structs[count];
        e->offset = off;
        e->total_size = (DWORD)end_off - off;
        e->str_offset = str_start;
        e->str_size = (DWORD)end_off - str_start;
        e->handle = handle;
        e->type = type;
        e->formatted_len = flen;

        count++;
        off = (DWORD)end_off;

        if (type == SMBIOS_TYPE_END_OF_TABLE) {
            g_saw_end_of_table = 1;
            break;
        }
    }

    g_table_ptr = table;
    g_table_len = table_len;
    g_struct_count = count;
    return (LONG)count;
}

WASM_EXPORT DWORD smbios_table_count(void) {
    return g_struct_count;
}

WASM_EXPORT LONG smbios_table_saw_end(void) {
    return g_saw_end_of_table;
}

WASM_EXPORT LONG smbios_struct_type(DWORD idx) {
    if (idx >= g_struct_count) return SMBIOS_ERR_NOT_FOUND;
    return (LONG)g_structs[idx].type;
}

WASM_EXPORT LONG smbios_struct_handle(DWORD idx) {
    if (idx >= g_struct_count) return SMBIOS_ERR_NOT_FOUND;
    return (LONG)g_structs[idx].handle;
}

WASM_EXPORT LONG smbios_struct_length(DWORD idx) {
    if (idx >= g_struct_count) return SMBIOS_ERR_NOT_FOUND;
    return (LONG)g_structs[idx].formatted_len;
}

WASM_EXPORT LONG smbios_struct_offset(DWORD idx) {
    if (idx >= g_struct_count) return SMBIOS_ERR_NOT_FOUND;
    return (LONG)g_structs[idx].offset;
}

WASM_EXPORT LONG smbios_struct_total_size(DWORD idx) {
    if (idx >= g_struct_count) return SMBIOS_ERR_NOT_FOUND;
    return (LONG)g_structs[idx].total_size;
}

WASM_EXPORT LONG smbios_struct_str_offset(DWORD idx) {
    if (idx >= g_struct_count) return SMBIOS_ERR_NOT_FOUND;
    return (LONG)g_structs[idx].str_offset;
}

WASM_EXPORT LONG smbios_struct_str_size(DWORD idx) {
    if (idx >= g_struct_count) return SMBIOS_ERR_NOT_FOUND;
    return (LONG)g_structs[idx].str_size;
}

WASM_EXPORT LONG smbios_find_type(BYTE type, DWORD start_idx) {
    for (DWORD i = start_idx; i < g_struct_count; i++) {
        if (g_structs[i].type == type) return (LONG)i;
    }
    return SMBIOS_ERR_NOT_FOUND;
}

WASM_EXPORT LONG smbios_count_type(BYTE type) {
    DWORD n = 0u;
    for (DWORD i = 0u; i < g_struct_count; i++) {
        if (g_structs[i].type == type) n++;
    }
    return (LONG)n;
}

WASM_EXPORT LONG smbios_find_handle(WORD handle) {
    for (DWORD i = 0u; i < g_struct_count; i++) {
        if (g_structs[i].handle == handle) return (LONG)i;
    }
    return SMBIOS_ERR_NOT_FOUND;
}

/* Read raw formatted field bytes directly from an indexed structure. */
WASM_EXPORT LONG smbios_read_u8(DWORD idx, DWORD field_off) {
    if (!g_table_ptr || idx >= g_struct_count) return SMBIOS_ERR_NOT_FOUND;
    const SmbiosStructEntry *e = &g_structs[idx];
    if (field_off >= (DWORD)e->formatted_len) return SMBIOS_ERR_TRUNCATED;
    return (LONG)g_table_ptr[e->offset + field_off];
}

WASM_EXPORT LONG smbios_read_u16(DWORD idx, DWORD field_off) {
    if (!g_table_ptr || idx >= g_struct_count) return SMBIOS_ERR_NOT_FOUND;
    const SmbiosStructEntry *e = &g_structs[idx];
    if (field_off + 2u > (DWORD)e->formatted_len) return SMBIOS_ERR_TRUNCATED;
    return (LONG)read_le16(g_table_ptr + e->offset + field_off);
}

WASM_EXPORT LONG smbios_read_u32(DWORD idx, DWORD field_off, DWORD *out_val) {
    if (!g_table_ptr || idx >= g_struct_count) return SMBIOS_ERR_NOT_FOUND;
    if (!out_val) return SMBIOS_ERR_INVALID;
    const SmbiosStructEntry *e = &g_structs[idx];
    if (field_off + 4u > (DWORD)e->formatted_len) return SMBIOS_ERR_TRUNCATED;
    *out_val = read_le32(g_table_ptr + e->offset + field_off);
    return SMBIOS_OK;
}

/* ---- 1-based unformatted string table resolver ---- */

/* Resolve 1-based string index inside an indexed structure.
 * Copies NUL-terminated string into out (if non-NULL and out_cap > 0).
 * Returns string byte length (excluding NUL), or negative SMBIOS_ERR_*. */
WASM_EXPORT LONG smbios_get_string(DWORD idx, BYTE str_idx, BYTE *out, DWORD out_cap) {
    if (!g_table_ptr || idx >= g_struct_count) return SMBIOS_ERR_NOT_FOUND;
    if (str_idx == 0u) return SMBIOS_ERR_NOT_FOUND;

    const SmbiosStructEntry *e = &g_structs[idx];
    DWORD pos = e->str_offset;
    DWORD end = e->str_offset + e->str_size;

    if (pos + 2u > end || (g_table_ptr[pos] == 0u && g_table_ptr[pos + 1u] == 0u)) {
        return SMBIOS_ERR_NOT_FOUND;
    }

    BYTE current = 1u;
    while (pos < end) {
        if (g_table_ptr[pos] == 0u) break;

        DWORD sstart = pos;
        while (pos < end && g_table_ptr[pos] != 0u) {
            pos++;
        }
        DWORD slen = pos - sstart;

        if (current == str_idx) {
            if (out && out_cap > 0u) {
                DWORD copy_len = (slen + 1u <= out_cap) ? slen : (out_cap - 1u);
                if (copy_len > 0u) sb_copy(out, g_table_ptr + sstart, copy_len);
                out[copy_len] = 0u;
                if (slen + 1u > out_cap) return SMBIOS_ERR_BUFFER_SMALL;
            }
            return (LONG)slen;
        }

        current++;
        pos++; /* skip NUL terminator */
    }

    return SMBIOS_ERR_NOT_FOUND;
}

/* Resolve 1-based string index into g_smbios_str_buf. */
WASM_EXPORT LONG smbios_get_string_to_buf(DWORD idx, BYTE str_idx) {
    return smbios_get_string(idx, str_idx, g_smbios_str_buf, SMBIOS_STR_BUF_SIZE);
}

/* Resolve a string referenced by a 1-byte string-index field at field_off. */
WASM_EXPORT LONG smbios_get_field_string(DWORD idx, DWORD field_off, BYTE *out, DWORD out_cap) {
    LONG sidx = smbios_read_u8(idx, field_off);
    if (sidx < 0) return sidx;
    if (sidx == 0) return SMBIOS_ERR_NOT_FOUND;
    return smbios_get_string(idx, (BYTE)sidx, out, out_cap);
}

/* Count strings in an indexed structure's unformatted section. */
WASM_EXPORT LONG smbios_count_strings(DWORD idx) {
    if (!g_table_ptr || idx >= g_struct_count) return SMBIOS_ERR_NOT_FOUND;
    const SmbiosStructEntry *e = &g_structs[idx];
    DWORD pos = e->str_offset;
    DWORD end = e->str_offset + e->str_size;

    if (pos + 2u > end || (g_table_ptr[pos] == 0u && g_table_ptr[pos + 1u] == 0u)) {
        return 0;
    }

    LONG count = 0;
    while (pos < end && g_table_ptr[pos] != 0u) {
        while (pos < end && g_table_ptr[pos] != 0u) pos++;
        count++;
        pos++; /* skip NUL */
    }
    return count;
}

/* ---- Standalone string resolver given raw table + offset ---- */

WASM_EXPORT LONG smbios_raw_lookup_string(
    const BYTE *struct_ptr,
    DWORD avail_len,
    BYTE str_idx,
    BYTE *out,
    DWORD out_cap
) {
    if (!struct_ptr || avail_len < SMBIOS_HDR_SIZE + 2u) return SMBIOS_ERR_INVALID;
    if (str_idx == 0u) return SMBIOS_ERR_NOT_FOUND;

    BYTE flen = struct_ptr[1];
    if (flen < SMBIOS_HDR_SIZE || (DWORD)flen + 2u > avail_len) return SMBIOS_ERR_TRUNCATED;

    DWORD pos = (DWORD)flen;
    if (struct_ptr[pos] == 0u && struct_ptr[pos + 1u] == 0u) return SMBIOS_ERR_NOT_FOUND;

    BYTE current = 1u;
    while (pos < avail_len && struct_ptr[pos] != 0u) {
        DWORD sstart = pos;
        while (pos < avail_len && struct_ptr[pos] != 0u) pos++;
        if (pos >= avail_len) return SMBIOS_ERR_UNTERMINATED;
        DWORD slen = pos - sstart;

        if (current == str_idx) {
            if (out && out_cap > 0u) {
                DWORD copy_len = (slen + 1u <= out_cap) ? slen : (out_cap - 1u);
                if (copy_len > 0u) sb_copy(out, struct_ptr + sstart, copy_len);
                out[copy_len] = 0u;
                if (slen + 1u > out_cap) return SMBIOS_ERR_BUFFER_SMALL;
            }
            return (LONG)slen;
        }
        current++;
        pos++;
    }
    return SMBIOS_ERR_NOT_FOUND;
}

/* ---- Type 0: BIOS Information ---- */

typedef struct {
    WORD  handle;
    WORD  start_segment;
    QWORD characteristics;
    BYTE  vendor_idx;
    BYTE  version_idx;
    BYTE  release_date_idx;
    BYTE  rom_size_byte;
    BYTE  ext1;
    BYTE  ext2;
    BYTE  bios_major;
    BYTE  bios_minor;
    BYTE  ec_major;
    BYTE  ec_minor;
    WORD  ext_rom_size;
    DWORD rom_size_kib;
    BYTE  formatted_len;
} SmbiosType0;

static SmbiosType0 g_t0;

WASM_EXPORT LONG smbios_decode_type0(DWORD idx) {
    if (!g_table_ptr || idx >= g_struct_count) return SMBIOS_ERR_NOT_FOUND;
    const SmbiosStructEntry *e = &g_structs[idx];
    if (e->type != SMBIOS_TYPE_BIOS) return SMBIOS_ERR_INVALID;
    if (e->formatted_len < 0x12u) return SMBIOS_ERR_TRUNCATED;

    const BYTE *p = g_table_ptr + e->offset;
    sb_zero((BYTE *)&g_t0, (DWORD)sizeof(g_t0));
    g_t0.handle = e->handle;
    g_t0.formatted_len = e->formatted_len;
    g_t0.vendor_idx = p[0x04];
    g_t0.version_idx = p[0x05];
    g_t0.start_segment = read_le16(p + 0x06);
    g_t0.release_date_idx = p[0x08];
    g_t0.rom_size_byte = p[0x09];
    g_t0.characteristics = read_le64(p + 0x0A);

    if (e->formatted_len >= 0x13u) g_t0.ext1 = p[0x12];
    if (e->formatted_len >= 0x14u) g_t0.ext2 = p[0x13];
    if (e->formatted_len >= 0x16u) {
        g_t0.bios_major = p[0x14];
        g_t0.bios_minor = p[0x15];
    }
    if (e->formatted_len >= 0x18u) {
        g_t0.ec_major = p[0x16];
        g_t0.ec_minor = p[0x17];
    }
    if (e->formatted_len >= 0x1Au) {
        g_t0.ext_rom_size = read_le16(p + 0x18);
    }

    if (g_t0.rom_size_byte == 0xFFu && e->formatted_len >= 0x1Au) {
        DWORD unit = (DWORD)((g_t0.ext_rom_size >> 14) & 0x03u);
        DWORD val = (DWORD)(g_t0.ext_rom_size & 0x3FFFu);
        if (unit == 0u) {
            g_t0.rom_size_kib = val * 1024u;
        } else if (unit == 1u) {
            g_t0.rom_size_kib = val * 1024u * 1024u;
        } else {
            g_t0.rom_size_kib = 0u;
        }
    } else {
        g_t0.rom_size_kib = ((DWORD)g_t0.rom_size_byte + 1u) * 64u;
    }

    return SMBIOS_OK;
}

WASM_EXPORT DWORD smbios_t0_handle(void)          { return (DWORD)g_t0.handle; }
WASM_EXPORT DWORD smbios_t0_vendor_idx(void)      { return (DWORD)g_t0.vendor_idx; }
WASM_EXPORT DWORD smbios_t0_version_idx(void)     { return (DWORD)g_t0.version_idx; }
WASM_EXPORT DWORD smbios_t0_release_date_idx(void){ return (DWORD)g_t0.release_date_idx; }
WASM_EXPORT DWORD smbios_t0_start_segment(void)   { return (DWORD)g_t0.start_segment; }
WASM_EXPORT DWORD smbios_t0_rom_size_byte(void)   { return (DWORD)g_t0.rom_size_byte; }
WASM_EXPORT DWORD smbios_t0_rom_size_kib(void)    { return g_t0.rom_size_kib; }
WASM_EXPORT DWORD smbios_t0_char_lo(void)         { return (DWORD)(g_t0.characteristics & 0xFFFFFFFFu); }
WASM_EXPORT DWORD smbios_t0_char_hi(void)         { return (DWORD)((g_t0.characteristics >> 32) & 0xFFFFFFFFu); }
WASM_EXPORT DWORD smbios_t0_ext1(void)            { return (DWORD)g_t0.ext1; }
WASM_EXPORT DWORD smbios_t0_ext2(void)            { return (DWORD)g_t0.ext2; }
WASM_EXPORT DWORD smbios_t0_bios_major(void)      { return (DWORD)g_t0.bios_major; }
WASM_EXPORT DWORD smbios_t0_bios_minor(void)      { return (DWORD)g_t0.bios_minor; }
WASM_EXPORT DWORD smbios_t0_ec_major(void)        { return (DWORD)g_t0.ec_major; }
WASM_EXPORT DWORD smbios_t0_ec_minor(void)        { return (DWORD)g_t0.ec_minor; }

/* ---- Type 1: System Information ---- */

typedef struct {
    WORD  handle;
    BYTE  manufacturer_idx;
    BYTE  product_idx;
    BYTE  version_idx;
    BYTE  serial_idx;
    BYTE  uuid[16];
    BYTE  has_uuid;
    BYTE  wakeup_type;
    BYTE  sku_idx;
    BYTE  family_idx;
} SmbiosType1;

static SmbiosType1 g_t1;

WASM_EXPORT LONG smbios_decode_type1(DWORD idx) {
    if (!g_table_ptr || idx >= g_struct_count) return SMBIOS_ERR_NOT_FOUND;
    const SmbiosStructEntry *e = &g_structs[idx];
    if (e->type != SMBIOS_TYPE_SYSTEM) return SMBIOS_ERR_INVALID;
    if (e->formatted_len < 0x08u) return SMBIOS_ERR_TRUNCATED;

    const BYTE *p = g_table_ptr + e->offset;
    sb_zero((BYTE *)&g_t1, (DWORD)sizeof(g_t1));
    g_t1.handle = e->handle;
    g_t1.manufacturer_idx = p[0x04];
    g_t1.product_idx = p[0x05];
    g_t1.version_idx = p[0x06];
    g_t1.serial_idx = p[0x07];

    if (e->formatted_len >= 0x18u) {
        sb_copy(g_t1.uuid, p + 0x08, 16u);
        g_t1.has_uuid = 1u;
    }
    if (e->formatted_len >= 0x19u) g_t1.wakeup_type = p[0x18];
    if (e->formatted_len >= 0x1Au) g_t1.sku_idx = p[0x19];
    if (e->formatted_len >= 0x1Bu) g_t1.family_idx = p[0x1A];

    return SMBIOS_OK;
}

/* Format a 16-byte SMBIOS 2.6+ UUID into canonical 36-char string (plus NUL).
 * Bytes 0..3 (time_low), 4..5 (time_mid), 6..7 (time_hi_and_version) are
 * little-endian per DSP0134 7.2.1; bytes 8..15 are big-endian. */
WASM_EXPORT LONG smbios_format_uuid(const BYTE *uuid, BYTE *out, DWORD out_cap) {
    if (!uuid || !out) return SMBIOS_ERR_INVALID;
    if (out_cap < 37u) return SMBIOS_ERR_BUFFER_SMALL;

    DWORD pos = 0u;
    /* time_low LE32 */
    append_hex_byte(out, &pos, uuid[3]);
    append_hex_byte(out, &pos, uuid[2]);
    append_hex_byte(out, &pos, uuid[1]);
    append_hex_byte(out, &pos, uuid[0]);
    out[pos++] = (BYTE)'-';
    /* time_mid LE16 */
    append_hex_byte(out, &pos, uuid[5]);
    append_hex_byte(out, &pos, uuid[4]);
    out[pos++] = (BYTE)'-';
    /* time_hi_and_version LE16 */
    append_hex_byte(out, &pos, uuid[7]);
    append_hex_byte(out, &pos, uuid[6]);
    out[pos++] = (BYTE)'-';
    /* clock_seq */
    append_hex_byte(out, &pos, uuid[8]);
    append_hex_byte(out, &pos, uuid[9]);
    out[pos++] = (BYTE)'-';
    /* node */
    for (DWORD i = 10u; i < 16u; i++) {
        append_hex_byte(out, &pos, uuid[i]);
    }
    out[pos] = 0u;
    return (LONG)pos;
}

WASM_EXPORT LONG smbios_t1_format_uuid(BYTE *out, DWORD out_cap) {
    if (!g_t1.has_uuid) return SMBIOS_ERR_NOT_FOUND;
    return smbios_format_uuid(g_t1.uuid, out, out_cap);
}

/* Returns 0 = valid UUID, 1 = all 0x00 (not present), 2 = all 0xFF (not settable). */
WASM_EXPORT LONG smbios_uuid_state(const BYTE *uuid) {
    if (!uuid) return SMBIOS_ERR_INVALID;
    BYTE all_zero = 1u;
    BYTE all_ff = 1u;
    for (DWORD i = 0u; i < 16u; i++) {
        if (uuid[i] != 0x00u) all_zero = 0u;
        if (uuid[i] != 0xFFu) all_ff = 0u;
    }
    if (all_zero) return 1;
    if (all_ff) return 2;
    return 0;
}

WASM_EXPORT DWORD smbios_t1_handle(void)           { return (DWORD)g_t1.handle; }
WASM_EXPORT DWORD smbios_t1_manufacturer_idx(void) { return (DWORD)g_t1.manufacturer_idx; }
WASM_EXPORT DWORD smbios_t1_product_idx(void)      { return (DWORD)g_t1.product_idx; }
WASM_EXPORT DWORD smbios_t1_version_idx(void)      { return (DWORD)g_t1.version_idx; }
WASM_EXPORT DWORD smbios_t1_serial_idx(void)       { return (DWORD)g_t1.serial_idx; }
WASM_EXPORT DWORD smbios_t1_has_uuid(void)         { return (DWORD)g_t1.has_uuid; }
WASM_EXPORT BYTE *smbios_t1_uuid_ptr(void)         { return g_t1.uuid; }
WASM_EXPORT DWORD smbios_t1_wakeup_type(void)      { return (DWORD)g_t1.wakeup_type; }
WASM_EXPORT DWORD smbios_t1_sku_idx(void)          { return (DWORD)g_t1.sku_idx; }
WASM_EXPORT DWORD smbios_t1_family_idx(void)       { return (DWORD)g_t1.family_idx; }

/* ---- Type 2: Baseboard / Module Information ---- */

typedef struct {
    WORD  handle;
    BYTE  manufacturer_idx;
    BYTE  product_idx;
    BYTE  version_idx;
    BYTE  serial_idx;
    BYTE  asset_tag_idx;
    BYTE  feature_flags;
    BYTE  location_idx;
    WORD  chassis_handle;
    BYTE  board_type;
    BYTE  contained_count;
} SmbiosType2;

static SmbiosType2 g_t2;

WASM_EXPORT LONG smbios_decode_type2(DWORD idx) {
    if (!g_table_ptr || idx >= g_struct_count) return SMBIOS_ERR_NOT_FOUND;
    const SmbiosStructEntry *e = &g_structs[idx];
    if (e->type != SMBIOS_TYPE_BASEBOARD) return SMBIOS_ERR_INVALID;
    if (e->formatted_len < 0x08u) return SMBIOS_ERR_TRUNCATED;

    const BYTE *p = g_table_ptr + e->offset;
    sb_zero((BYTE *)&g_t2, (DWORD)sizeof(g_t2));
    g_t2.handle = e->handle;
    g_t2.manufacturer_idx = p[0x04];
    g_t2.product_idx = p[0x05];
    g_t2.version_idx = p[0x06];
    g_t2.serial_idx = p[0x07];

    if (e->formatted_len >= 0x09u) g_t2.asset_tag_idx = p[0x08];
    if (e->formatted_len >= 0x0Au) g_t2.feature_flags = p[0x09];
    if (e->formatted_len >= 0x0Bu) g_t2.location_idx = p[0x0A];
    if (e->formatted_len >= 0x0Du) g_t2.chassis_handle = read_le16(p + 0x0B);
    if (e->formatted_len >= 0x0Eu) g_t2.board_type = p[0x0D];
    if (e->formatted_len >= 0x0Fu) g_t2.contained_count = p[0x0E];

    return SMBIOS_OK;
}

WASM_EXPORT DWORD smbios_t2_handle(void)           { return (DWORD)g_t2.handle; }
WASM_EXPORT DWORD smbios_t2_manufacturer_idx(void) { return (DWORD)g_t2.manufacturer_idx; }
WASM_EXPORT DWORD smbios_t2_product_idx(void)      { return (DWORD)g_t2.product_idx; }
WASM_EXPORT DWORD smbios_t2_version_idx(void)      { return (DWORD)g_t2.version_idx; }
WASM_EXPORT DWORD smbios_t2_serial_idx(void)       { return (DWORD)g_t2.serial_idx; }
WASM_EXPORT DWORD smbios_t2_asset_tag_idx(void)    { return (DWORD)g_t2.asset_tag_idx; }
WASM_EXPORT DWORD smbios_t2_feature_flags(void)    { return (DWORD)g_t2.feature_flags; }
WASM_EXPORT DWORD smbios_t2_location_idx(void)     { return (DWORD)g_t2.location_idx; }
WASM_EXPORT DWORD smbios_t2_chassis_handle(void)   { return (DWORD)g_t2.chassis_handle; }
WASM_EXPORT DWORD smbios_t2_board_type(void)       { return (DWORD)g_t2.board_type; }
WASM_EXPORT DWORD smbios_t2_contained_count(void)  { return (DWORD)g_t2.contained_count; }

/* ---- Type 3: System Enclosure or Chassis ---- */

typedef struct {
    WORD  handle;
    BYTE  manufacturer_idx;
    BYTE  chassis_type;      /* bits 6:0 */
    BYTE  chassis_lock;      /* bit 7 */
    BYTE  version_idx;
    BYTE  serial_idx;
    BYTE  asset_tag_idx;
    BYTE  bootup_state;
    BYTE  power_state;
    BYTE  thermal_state;
    BYTE  security_status;
    DWORD oem_defined;
    BYTE  height_u;
    BYTE  power_cords;
    BYTE  element_count;
    BYTE  element_record_len;
    BYTE  sku_idx;
} SmbiosType3;

static SmbiosType3 g_t3;

WASM_EXPORT LONG smbios_decode_type3(DWORD idx) {
    if (!g_table_ptr || idx >= g_struct_count) return SMBIOS_ERR_NOT_FOUND;
    const SmbiosStructEntry *e = &g_structs[idx];
    if (e->type != SMBIOS_TYPE_CHASSIS) return SMBIOS_ERR_INVALID;
    if (e->formatted_len < 0x09u) return SMBIOS_ERR_TRUNCATED;

    const BYTE *p = g_table_ptr + e->offset;
    sb_zero((BYTE *)&g_t3, (DWORD)sizeof(g_t3));
    g_t3.handle = e->handle;
    g_t3.manufacturer_idx = p[0x04];
    g_t3.chassis_type = (BYTE)(p[0x05] & 0x7Fu);
    g_t3.chassis_lock = (BYTE)((p[0x05] >> 7) & 0x01u);
    g_t3.version_idx = p[0x06];
    g_t3.serial_idx = p[0x07];
    g_t3.asset_tag_idx = p[0x08];

    if (e->formatted_len >= 0x0Au) g_t3.bootup_state = p[0x09];
    if (e->formatted_len >= 0x0Bu) g_t3.power_state = p[0x0A];
    if (e->formatted_len >= 0x0Cu) g_t3.thermal_state = p[0x0B];
    if (e->formatted_len >= 0x0Du) g_t3.security_status = p[0x0C];
    if (e->formatted_len >= 0x11u) g_t3.oem_defined = read_le32(p + 0x0D);
    if (e->formatted_len >= 0x12u) g_t3.height_u = p[0x11];
    if (e->formatted_len >= 0x13u) g_t3.power_cords = p[0x12];
    if (e->formatted_len >= 0x15u) {
        g_t3.element_count = p[0x13];
        g_t3.element_record_len = p[0x14];
        DWORD sku_off = 0x15u + (DWORD)g_t3.element_count * (DWORD)g_t3.element_record_len;
        if (sku_off < (DWORD)e->formatted_len) {
            g_t3.sku_idx = p[sku_off];
        }
    }

    return SMBIOS_OK;
}

WASM_EXPORT DWORD smbios_t3_handle(void)           { return (DWORD)g_t3.handle; }
WASM_EXPORT DWORD smbios_t3_manufacturer_idx(void) { return (DWORD)g_t3.manufacturer_idx; }
WASM_EXPORT DWORD smbios_t3_type(void)             { return (DWORD)g_t3.chassis_type; }
WASM_EXPORT DWORD smbios_t3_lock(void)             { return (DWORD)g_t3.chassis_lock; }
WASM_EXPORT DWORD smbios_t3_version_idx(void)      { return (DWORD)g_t3.version_idx; }
WASM_EXPORT DWORD smbios_t3_serial_idx(void)       { return (DWORD)g_t3.serial_idx; }
WASM_EXPORT DWORD smbios_t3_asset_tag_idx(void)    { return (DWORD)g_t3.asset_tag_idx; }
WASM_EXPORT DWORD smbios_t3_bootup_state(void)     { return (DWORD)g_t3.bootup_state; }
WASM_EXPORT DWORD smbios_t3_power_state(void)      { return (DWORD)g_t3.power_state; }
WASM_EXPORT DWORD smbios_t3_thermal_state(void)    { return (DWORD)g_t3.thermal_state; }
WASM_EXPORT DWORD smbios_t3_security_status(void)  { return (DWORD)g_t3.security_status; }
WASM_EXPORT DWORD smbios_t3_oem_defined(void)      { return g_t3.oem_defined; }
WASM_EXPORT DWORD smbios_t3_height_u(void)         { return (DWORD)g_t3.height_u; }
WASM_EXPORT DWORD smbios_t3_power_cords(void)      { return (DWORD)g_t3.power_cords; }
WASM_EXPORT DWORD smbios_t3_sku_idx(void)          { return (DWORD)g_t3.sku_idx; }

/* ---- Type 4: Processor Information ---- */

typedef struct {
    WORD  handle;
    BYTE  socket_idx;
    BYTE  proc_type;
    WORD  proc_family;
    BYTE  manufacturer_idx;
    QWORD proc_id;
    BYTE  version_idx;
    BYTE  voltage;
    WORD  ext_clock_mhz;
    WORD  max_speed_mhz;
    WORD  cur_speed_mhz;
    BYTE  status;
    BYTE  upgrade;
    WORD  l1_handle;
    WORD  l2_handle;
    WORD  l3_handle;
    BYTE  serial_idx;
    BYTE  asset_tag_idx;
    BYTE  part_num_idx;
    WORD  core_count;
    WORD  core_enabled;
    WORD  thread_count;
    WORD  characteristics;
} SmbiosType4;

static SmbiosType4 g_t4;

WASM_EXPORT LONG smbios_decode_type4(DWORD idx) {
    if (!g_table_ptr || idx >= g_struct_count) return SMBIOS_ERR_NOT_FOUND;
    const SmbiosStructEntry *e = &g_structs[idx];
    if (e->type != SMBIOS_TYPE_PROCESSOR) return SMBIOS_ERR_INVALID;
    if (e->formatted_len < 0x1Au) return SMBIOS_ERR_TRUNCATED;

    const BYTE *p = g_table_ptr + e->offset;
    sb_zero((BYTE *)&g_t4, (DWORD)sizeof(g_t4));
    g_t4.handle = e->handle;
    g_t4.socket_idx = p[0x04];
    g_t4.proc_type = p[0x05];
    g_t4.proc_family = (WORD)p[0x06];
    g_t4.manufacturer_idx = p[0x07];
    g_t4.proc_id = read_le64(p + 0x08);
    g_t4.version_idx = p[0x10];
    g_t4.voltage = p[0x11];
    g_t4.ext_clock_mhz = read_le16(p + 0x12);
    g_t4.max_speed_mhz = read_le16(p + 0x14);
    g_t4.cur_speed_mhz = read_le16(p + 0x16);
    g_t4.status = p[0x18];
    g_t4.upgrade = p[0x19];

    g_t4.l1_handle = 0xFFFFu;
    g_t4.l2_handle = 0xFFFFu;
    g_t4.l3_handle = 0xFFFFu;
    if (e->formatted_len >= 0x1Cu) g_t4.l1_handle = read_le16(p + 0x1A);
    if (e->formatted_len >= 0x1Eu) g_t4.l2_handle = read_le16(p + 0x1C);
    if (e->formatted_len >= 0x20u) g_t4.l3_handle = read_le16(p + 0x1E);

    if (e->formatted_len >= 0x21u) g_t4.serial_idx = p[0x20];
    if (e->formatted_len >= 0x22u) g_t4.asset_tag_idx = p[0x21];
    if (e->formatted_len >= 0x23u) g_t4.part_num_idx = p[0x22];

    if (e->formatted_len >= 0x24u) g_t4.core_count = (WORD)p[0x23];
    if (e->formatted_len >= 0x25u) g_t4.core_enabled = (WORD)p[0x24];
    if (e->formatted_len >= 0x26u) g_t4.thread_count = (WORD)p[0x25];
    if (e->formatted_len >= 0x28u) g_t4.characteristics = read_le16(p + 0x26);

    /* SMBIOS 2.6+ / 3.0+ extended 16-bit fields */
    if (g_t4.proc_family == 0xFEu && e->formatted_len >= 0x2Au) {
        g_t4.proc_family = read_le16(p + 0x28);
    }
    if (g_t4.core_count == 0xFFu && e->formatted_len >= 0x2Cu) {
        g_t4.core_count = read_le16(p + 0x2A);
    }
    if (g_t4.core_enabled == 0xFFu && e->formatted_len >= 0x2Eu) {
        g_t4.core_enabled = read_le16(p + 0x2C);
    }
    if (g_t4.thread_count == 0xFFu && e->formatted_len >= 0x30u) {
        g_t4.thread_count = read_le16(p + 0x2E);
    }

    return SMBIOS_OK;
}

WASM_EXPORT DWORD smbios_t4_handle(void)           { return (DWORD)g_t4.handle; }
WASM_EXPORT DWORD smbios_t4_socket_idx(void)       { return (DWORD)g_t4.socket_idx; }
WASM_EXPORT DWORD smbios_t4_type(void)             { return (DWORD)g_t4.proc_type; }
WASM_EXPORT DWORD smbios_t4_family(void)           { return (DWORD)g_t4.proc_family; }
WASM_EXPORT DWORD smbios_t4_manufacturer_idx(void) { return (DWORD)g_t4.manufacturer_idx; }
WASM_EXPORT DWORD smbios_t4_id_lo(void)            { return (DWORD)(g_t4.proc_id & 0xFFFFFFFFu); }
WASM_EXPORT DWORD smbios_t4_id_hi(void)            { return (DWORD)((g_t4.proc_id >> 32) & 0xFFFFFFFFu); }
WASM_EXPORT DWORD smbios_t4_version_idx(void)      { return (DWORD)g_t4.version_idx; }
WASM_EXPORT DWORD smbios_t4_voltage(void)          { return (DWORD)g_t4.voltage; }
WASM_EXPORT DWORD smbios_t4_ext_clock_mhz(void)    { return (DWORD)g_t4.ext_clock_mhz; }
WASM_EXPORT DWORD smbios_t4_max_speed_mhz(void)    { return (DWORD)g_t4.max_speed_mhz; }
WASM_EXPORT DWORD smbios_t4_cur_speed_mhz(void)    { return (DWORD)g_t4.cur_speed_mhz; }
WASM_EXPORT DWORD smbios_t4_status(void)           { return (DWORD)g_t4.status; }
WASM_EXPORT DWORD smbios_t4_upgrade(void)          { return (DWORD)g_t4.upgrade; }
WASM_EXPORT DWORD smbios_t4_l1_handle(void)        { return (DWORD)g_t4.l1_handle; }
WASM_EXPORT DWORD smbios_t4_l2_handle(void)        { return (DWORD)g_t4.l2_handle; }
WASM_EXPORT DWORD smbios_t4_l3_handle(void)        { return (DWORD)g_t4.l3_handle; }
WASM_EXPORT DWORD smbios_t4_serial_idx(void)       { return (DWORD)g_t4.serial_idx; }
WASM_EXPORT DWORD smbios_t4_asset_tag_idx(void)    { return (DWORD)g_t4.asset_tag_idx; }
WASM_EXPORT DWORD smbios_t4_part_num_idx(void)     { return (DWORD)g_t4.part_num_idx; }
WASM_EXPORT DWORD smbios_t4_core_count(void)       { return (DWORD)g_t4.core_count; }
WASM_EXPORT DWORD smbios_t4_core_enabled(void)     { return (DWORD)g_t4.core_enabled; }
WASM_EXPORT DWORD smbios_t4_thread_count(void)     { return (DWORD)g_t4.thread_count; }
WASM_EXPORT DWORD smbios_t4_characteristics(void)  { return (DWORD)g_t4.characteristics; }

/* ---- Type 17: Memory Device ---- */

typedef struct {
    WORD  handle;
    WORD  array_handle;
    WORD  err_info_handle;
    WORD  total_width;
    WORD  data_width;
    WORD  raw_size;
    DWORD ext_size_mb;
    DWORD size_kb;
    DWORD size_mb;
    DWORD size_gb;
    BYTE  size_unknown;
    BYTE  form_factor;
    BYTE  device_set;
    BYTE  device_locator_idx;
    BYTE  bank_locator_idx;
    BYTE  memory_type;
    WORD  type_detail;
    WORD  speed_mts;
    BYTE  manufacturer_idx;
    BYTE  serial_idx;
    BYTE  asset_tag_idx;
    BYTE  part_num_idx;
    BYTE  attributes;
    WORD  configured_speed_mts;
} SmbiosType17;

static SmbiosType17 g_t17;

WASM_EXPORT LONG smbios_decode_type17(DWORD idx) {
    if (!g_table_ptr || idx >= g_struct_count) return SMBIOS_ERR_NOT_FOUND;
    const SmbiosStructEntry *e = &g_structs[idx];
    if (e->type != SMBIOS_TYPE_MEMORY_DEVICE) return SMBIOS_ERR_INVALID;
    if (e->formatted_len < 0x15u) return SMBIOS_ERR_TRUNCATED;

    const BYTE *p = g_table_ptr + e->offset;
    sb_zero((BYTE *)&g_t17, (DWORD)sizeof(g_t17));
    g_t17.handle = e->handle;
    g_t17.array_handle = read_le16(p + 0x04);
    g_t17.err_info_handle = read_le16(p + 0x06);
    g_t17.total_width = read_le16(p + 0x08);
    g_t17.data_width = read_le16(p + 0x0A);
    g_t17.raw_size = read_le16(p + 0x0C);
    g_t17.form_factor = p[0x0E];
    g_t17.device_set = p[0x0F];
    g_t17.device_locator_idx = p[0x10];
    g_t17.bank_locator_idx = p[0x11];
    g_t17.memory_type = p[0x12];
    g_t17.type_detail = read_le16(p + 0x13);

    if (e->formatted_len >= 0x17u) g_t17.speed_mts = read_le16(p + 0x15);
    if (e->formatted_len >= 0x18u) g_t17.manufacturer_idx = p[0x17];
    if (e->formatted_len >= 0x19u) g_t17.serial_idx = p[0x18];
    if (e->formatted_len >= 0x1Au) g_t17.asset_tag_idx = p[0x19];
    if (e->formatted_len >= 0x1Bu) g_t17.part_num_idx = p[0x1A];
    if (e->formatted_len >= 0x1Cu) g_t17.attributes = p[0x1B];
    if (e->formatted_len >= 0x20u) g_t17.ext_size_mb = read_le32(p + 0x1C) & 0x7FFFFFFFu;
    if (e->formatted_len >= 0x22u) g_t17.configured_speed_mts = read_le16(p + 0x20);

    if (g_t17.raw_size == SMBIOS_MEM_SIZE_NONE) {
        g_t17.size_kb = 0u;
        g_t17.size_mb = 0u;
        g_t17.size_gb = 0u;
    } else if (g_t17.raw_size == SMBIOS_MEM_SIZE_UNKNOWN) {
        g_t17.size_unknown = 1u;
    } else if (g_t17.raw_size == SMBIOS_MEM_SIZE_EXTENDED && e->formatted_len >= 0x20u) {
        g_t17.size_mb = g_t17.ext_size_mb;
        g_t17.size_kb = g_t17.ext_size_mb * 1024u;
        g_t17.size_gb = g_t17.ext_size_mb / 1024u;
    } else if ((g_t17.raw_size & SMBIOS_MEM_SIZE_KB_FLAG) != 0u) {
        g_t17.size_kb = (DWORD)(g_t17.raw_size & 0x7FFFu);
        g_t17.size_mb = g_t17.size_kb / 1024u;
        g_t17.size_gb = g_t17.size_mb / 1024u;
    } else {
        g_t17.size_mb = (DWORD)(g_t17.raw_size & 0x7FFFu);
        g_t17.size_kb = g_t17.size_mb * 1024u;
        g_t17.size_gb = g_t17.size_mb / 1024u;
    }

    return SMBIOS_OK;
}

/* Sum installed memory (in MB) across all Type 17 devices in the current table. */
WASM_EXPORT DWORD smbios_total_memory_mb(void) {
    DWORD total = 0u;
    for (DWORD i = 0u; i < g_struct_count; i++) {
        if (g_structs[i].type == SMBIOS_TYPE_MEMORY_DEVICE) {
            if (smbios_decode_type17(i) == SMBIOS_OK && !g_t17.size_unknown) {
                total += g_t17.size_mb;
            }
        }
    }
    return total;
}

WASM_EXPORT DWORD smbios_t17_handle(void)             { return (DWORD)g_t17.handle; }
WASM_EXPORT DWORD smbios_t17_array_handle(void)       { return (DWORD)g_t17.array_handle; }
WASM_EXPORT DWORD smbios_t17_err_info_handle(void)    { return (DWORD)g_t17.err_info_handle; }
WASM_EXPORT DWORD smbios_t17_total_width(void)        { return (DWORD)g_t17.total_width; }
WASM_EXPORT DWORD smbios_t17_data_width(void)         { return (DWORD)g_t17.data_width; }
WASM_EXPORT DWORD smbios_t17_raw_size(void)           { return (DWORD)g_t17.raw_size; }
WASM_EXPORT DWORD smbios_t17_ext_size_mb(void)        { return g_t17.ext_size_mb; }
WASM_EXPORT DWORD smbios_t17_size_kb(void)            { return g_t17.size_kb; }
WASM_EXPORT DWORD smbios_t17_size_mb(void)            { return g_t17.size_mb; }
WASM_EXPORT DWORD smbios_t17_size_gb(void)            { return g_t17.size_gb; }
WASM_EXPORT DWORD smbios_t17_size_unknown(void)       { return (DWORD)g_t17.size_unknown; }
WASM_EXPORT DWORD smbios_t17_form_factor(void)        { return (DWORD)g_t17.form_factor; }
WASM_EXPORT DWORD smbios_t17_device_set(void)         { return (DWORD)g_t17.device_set; }
WASM_EXPORT DWORD smbios_t17_device_locator_idx(void) { return (DWORD)g_t17.device_locator_idx; }
WASM_EXPORT DWORD smbios_t17_bank_locator_idx(void)   { return (DWORD)g_t17.bank_locator_idx; }
WASM_EXPORT DWORD smbios_t17_memory_type(void)        { return (DWORD)g_t17.memory_type; }
WASM_EXPORT DWORD smbios_t17_type_detail(void)        { return (DWORD)g_t17.type_detail; }
WASM_EXPORT DWORD smbios_t17_speed_mts(void)          { return (DWORD)g_t17.speed_mts; }
WASM_EXPORT DWORD smbios_t17_configured_speed(void)   { return (DWORD)g_t17.configured_speed_mts; }
WASM_EXPORT DWORD smbios_t17_manufacturer_idx(void)   { return (DWORD)g_t17.manufacturer_idx; }
WASM_EXPORT DWORD smbios_t17_serial_idx(void)         { return (DWORD)g_t17.serial_idx; }
WASM_EXPORT DWORD smbios_t17_asset_tag_idx(void)      { return (DWORD)g_t17.asset_tag_idx; }
WASM_EXPORT DWORD smbios_t17_part_num_idx(void)       { return (DWORD)g_t17.part_num_idx; }
WASM_EXPORT DWORD smbios_t17_rank(void)               { return (DWORD)(g_t17.attributes & 0x0Fu); }

/* ---- Name / descriptor helpers ---- */

WASM_EXPORT LONG smbios_type_name(BYTE type, BYTE *out, DWORD out_cap) {
    const char *s = "Unknown";
    switch (type) {
        case 0u:   s = "BIOS Information"; break;
        case 1u:   s = "System Information"; break;
        case 2u:   s = "Baseboard Information"; break;
        case 3u:   s = "System Enclosure"; break;
        case 4u:   s = "Processor Information"; break;
        case 7u:   s = "Cache Information"; break;
        case 16u:  s = "Physical Memory Array"; break;
        case 17u:  s = "Memory Device"; break;
        case 19u:  s = "Memory Array Mapped Address"; break;
        case 32u:  s = "System Boot Information"; break;
        case 127u: s = "End-of-Table"; break;
        default:   s = "Other"; break;
    }
    return copy_cstr_to_buf(s, out, out_cap);
}

WASM_EXPORT LONG smbios_chassis_type_name(BYTE ctype, BYTE *out, DWORD out_cap) {
    const char *s = "Unknown";
    switch (ctype & 0x7Fu) {
        case 0x01u: s = "Other"; break;
        case 0x02u: s = "Unknown"; break;
        case 0x03u: s = "Desktop"; break;
        case 0x04u: s = "Low Profile Desktop"; break;
        case 0x06u: s = "Mini Tower"; break;
        case 0x07u: s = "Tower"; break;
        case 0x08u: s = "Portable"; break;
        case 0x09u: s = "Laptop"; break;
        case 0x0Au: s = "Notebook"; break;
        case 0x0Du: s = "All in One"; break;
        case 0x0Eu: s = "Sub Notebook"; break;
        case 0x11u: s = "Main Server Chassis"; break;
        case 0x17u: s = "Rack Mount Chassis"; break;
        case 0x1Cu: s = "Blade"; break;
        case 0x22u: s = "Embedded PC"; break;
        case 0x23u: s = "Mini PC"; break;
        default:    s = "Unknown"; break;
    }
    return copy_cstr_to_buf(s, out, out_cap);
}

WASM_EXPORT LONG smbios_memory_type_name(BYTE mtype, BYTE *out, DWORD out_cap) {
    const char *s = "Unknown";
    switch (mtype) {
        case 0x01u: s = "Other"; break;
        case 0x02u: s = "Unknown"; break;
        case 0x03u: s = "DRAM"; break;
        case 0x0Fu: s = "SDRAM"; break;
        case 0x12u: s = "DDR"; break;
        case 0x13u: s = "DDR2"; break;
        case 0x18u: s = "DDR3"; break;
        case 0x1Au: s = "DDR4"; break;
        case 0x1Cu: s = "LPDDR2"; break;
        case 0x1Du: s = "LPDDR3"; break;
        case 0x1Eu: s = "LPDDR4"; break;
        case 0x22u: s = "DDR5"; break;
        case 0x23u: s = "LPDDR5"; break;
        default:    s = "Unknown"; break;
    }
    return copy_cstr_to_buf(s, out, out_cap);
}

WASM_EXPORT LONG smbios_proc_type_name(BYTE ptype, BYTE *out, DWORD out_cap) {
    const char *s = "Unknown";
    switch (ptype) {
        case 0x01u: s = "Other"; break;
        case 0x02u: s = "Unknown"; break;
        case 0x03u: s = "Central Processor"; break;
        case 0x04u: s = "Math Processor"; break;
        case 0x05u: s = "DSP Processor"; break;
        case 0x06u: s = "Video Processor"; break;
        default:    s = "Unknown"; break;
    }
    return copy_cstr_to_buf(s, out, out_cap);
}

WASM_EXPORT LONG smbios_wakeup_type_name(BYTE wtype, BYTE *out, DWORD out_cap) {
    const char *s = "Unknown";
    switch (wtype) {
        case 0x01u: s = "Other"; break;
        case 0x02u: s = "Unknown"; break;
        case 0x03u: s = "APM Timer"; break;
        case 0x04u: s = "Modem Ring"; break;
        case 0x05u: s = "LAN Remote"; break;
        case 0x06u: s = "Power Switch"; break;
        case 0x07u: s = "PCI PME#"; break;
        case 0x08u: s = "AC Power Restored"; break;
        default:    s = "Unknown"; break;
    }
    return copy_cstr_to_buf(s, out, out_cap);
}
