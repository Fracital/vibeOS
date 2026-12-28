/*
 * NT 5.1 (Windows XP) Single Instance Store (SIS) core logic
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/fs/sis/filter/sis.h:       CSID, LINK_INDEX, SIS_BACKPOINTER,
 *                                     SIS_BACKPOINTER_STREAM_HEADER,
 *                                     BACKPOINTER_MAGIC (0xf1ebf00d),
 *                                     BACKPOINTER_STREAM_FORMAT_VERSION (1),
 *                                     SI_REPARSE_BUFFER (v4/v5),
 *                                     SIS_REPARSE_BUFFER_FORMAT_VERSION (5),
 *                                     SIS_LINK_FILES_OP_* constants
 *   - base/fs/sis/filter/silog.c:     SipComputeChecksum (32-bit word 131-hash)
 *   - base/fs/sis/filter/index.c:     SipIndicesFromReparseBuffer,
 *                                     SipIndicesIntoReparseBuffer,
 *                                     SipIntegerToBase36UnicodeString,
 *                                     SipAllocateIndex (monotonic 63-bit)
 *   - base/fs/sis/filter/sis.c:       Backpointer stream header validation
 *   - base/fs/sis/filter/refcount.c:  Common Store refcount & backpointer ops
 *   - base/fs/sis/groveler/utility.cpp:
 *                                     Checksum (64-bit word 131-hash Signature)
 *                                     Table::Hash (16-bit mult-37 hash)
 *   - base/fs/sis/groveler/utility.h: TABLE_RANDOM_CONSTANT (314159269)
 *   - public/sdk/inc/ntstatus.h:      NTSTATUS codes
 *
 * Also includes FIPS 180-4 SHA-1 content signature computation and a static
 * deduplication table keyed by (file_size, sig64, sha1, attributes).
 *
 * Zero imports, static pools, no stubs, no mocks, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  BOOLEAN;
typedef uint16_t USHORT;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef uint32_t NTSTATUS;
typedef int64_t  LONGLONG;
typedef uint64_t ULONGLONG;

#define TRUE  ((BOOLEAN)1)
#define FALSE ((BOOLEAN)0)

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS              ((NTSTATUS)0x00000000U)
#define STATUS_INVALID_PARAMETER    ((NTSTATUS)0xC000000DU)
#define STATUS_BUFFER_TOO_SMALL     ((NTSTATUS)0xC0000023U)
#define STATUS_NOT_FOUND            ((NTSTATUS)0xC0000225U)
#define STATUS_OBJECT_NAME_COLLISION ((NTSTATUS)0xC0000035U)
#define STATUS_FILE_INVALID         ((NTSTATUS)0xC0000098U)
#define STATUS_UNKNOWN_REVISION     ((NTSTATUS)0xC0000058U)
#define STATUS_CORRUPT_SYSTEM_FILE  ((NTSTATUS)0xC0000103U)
#define STATUS_INSUFFICIENT_RESOURCES ((NTSTATUS)0xC000009AU)
#define STATUS_DIRECTORY_NOT_EMPTY  ((NTSTATUS)0xC0000101U)
#define STATUS_IO_REPARSE_TAG_MISMATCH ((NTSTATUS)0xC0000277U)
#define STATUS_IO_REPARSE_DATA_INVALID ((NTSTATUS)0xC0000278U)
#define STATUS_DATA_CHECKSUM_ERROR  ((NTSTATUS)0xC0000470U)

/* ---- SIS constants (base/fs/sis/filter/sis.h, groveler/utility.h) ---- */

#define IO_REPARSE_TAG_SIS                  0x80000007U
#define SIS_REPARSE_HEADER_RESERVED         0x0cafU
#define SIS_REPARSE_BUFFER_RESERVED         0xb111b010U
#define SIS_REPARSE_BUFFER_FORMAT_V4        4U
#define SIS_REPARSE_BUFFER_FORMAT_VERSION   5U

#define BACKPOINTER_STREAM_FORMAT_VERSION   1U
#define BACKPOINTER_MAGIC                   0xf1ebf00dU
#define SIS_BACKPOINTER_RESERVED_ENTRIES    1U

#define TABLE_RANDOM_CONSTANT               314159269U

#define LINK_INDEX_CHECK_BIT                (1ULL << 63)
#define LINK_INDEX_VALUE_MASK               (LINK_INDEX_CHECK_BIT - 1ULL)

#define SIS_REPARSE_HEADER_SIZE             8U
#define SIS_MAX_REPARSE_DATA_VALUE_LENGTH   64U
#define SIS_REPARSE_DATA_SIZE               (SIS_REPARSE_HEADER_SIZE + SIS_MAX_REPARSE_DATA_VALUE_LENGTH)

/* ---- On-disk / wire structures (little-endian) ---- */

typedef struct _SI_REPARSE_BUFFER {
    ULONG     ReparsePointFormatVersion;
    ULONG     Reserved;
    BYTE      CSid[16];
    ULONGLONG LinkIndex;
    ULONGLONG LinkFileNtfsId;
    ULONGLONG CSFileNtfsId;
    LONGLONG  CSChecksum;
    LONGLONG  Checksum;
} SI_REPARSE_BUFFER;

typedef struct _REPARSE_DATA_BUFFER_SIS {
    ULONG             ReparseTag;
    USHORT            ReparseDataLength;
    USHORT            Reserved;
    SI_REPARSE_BUFFER SisBuffer;
} REPARSE_DATA_BUFFER_SIS;

typedef struct _SIS_BACKPOINTER_STREAM_HEADER {
    ULONG    FormatVersion;
    ULONG    Magic;
    LONGLONG FileContentChecksum;
} SIS_BACKPOINTER_STREAM_HEADER;

typedef struct _SIS_BACKPOINTER {
    ULONGLONG LinkFileIndex;
    LONGLONG  LinkFileNtfsId;
} SIS_BACKPOINTER;

_Static_assert(sizeof(SI_REPARSE_BUFFER) == SIS_MAX_REPARSE_DATA_VALUE_LENGTH,
               "SI_REPARSE_BUFFER must be 64 bytes");
_Static_assert(sizeof(REPARSE_DATA_BUFFER_SIS) == SIS_REPARSE_DATA_SIZE,
               "REPARSE_DATA_BUFFER_SIS must be 72 bytes");
_Static_assert(sizeof(SIS_BACKPOINTER_STREAM_HEADER) == 16,
               "SIS_BACKPOINTER_STREAM_HEADER must be 16 bytes");
_Static_assert(sizeof(SIS_BACKPOINTER) == 16,
               "SIS_BACKPOINTER must be 16 bytes");

/* ---- Freestanding memory helpers ---- */

static void mem_zero(BYTE *dst, ULONG len) {
    ULONG i;
    for (i = 0; i < len; i++) {
        dst[i] = 0;
    }
}

static void mem_copy(BYTE *dst, const BYTE *src, ULONG len) {
    ULONG i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

static BOOLEAN mem_equal(const BYTE *a, const BYTE *b, ULONG len) {
    ULONG i;
    for (i = 0; i < len; i++) {
        if (a[i] != b[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

static USHORT read_le16(const BYTE *p) {
    return (USHORT)((USHORT)p[0] | ((USHORT)p[1] << 8));
}

static ULONG read_le32(const BYTE *p) {
    return ((ULONG)p[0])
         | ((ULONG)p[1] << 8)
         | ((ULONG)p[2] << 16)
         | ((ULONG)p[3] << 24);
}

static ULONGLONG read_le64(const BYTE *p) {
    return ((ULONGLONG)read_le32(p))
         | ((ULONGLONG)read_le32(p + 4) << 32);
}

static void write_le16(BYTE *p, USHORT v) {
    p[0] = (BYTE)(v & 0xFFU);
    p[1] = (BYTE)((v >> 8) & 0xFFU);
}

static void write_le32(BYTE *p, ULONG v) {
    p[0] = (BYTE)(v & 0xFFU);
    p[1] = (BYTE)((v >> 8) & 0xFFU);
    p[2] = (BYTE)((v >> 16) & 0xFFU);
    p[3] = (BYTE)((v >> 24) & 0xFFU);
}

static void write_le64(BYTE *p, ULONGLONG v) {
    write_le32(p, (ULONG)(v & 0xFFFFFFFFULL));
    write_le32(p + 4, (ULONG)(v >> 32));
}

static ULONG read_be32(const BYTE *p) {
    return ((ULONG)p[0] << 24)
         | ((ULONG)p[1] << 16)
         | ((ULONG)p[2] << 8)
         | ((ULONG)p[3]);
}

static void write_be32(BYTE *p, ULONG v) {
    p[0] = (BYTE)((v >> 24) & 0xFFU);
    p[1] = (BYTE)((v >> 16) & 0xFFU);
    p[2] = (BYTE)((v >> 8) & 0xFFU);
    p[3] = (BYTE)(v & 0xFFU);
}

static ULONG rotl32(ULONG x, ULONG n) {
    return (x << n) | (x >> (32U - n));
}

/* ---- Static pools ---- */

#define SCRATCH_BUF_SIZE    65536U
#define MAX_CS_FILES        64U
#define MAX_BACKPOINTERS    512U
#define MAX_DEDUP_ENTRIES   128U

typedef struct _CS_FILE_ENTRY {
    BOOLEAN   in_use;
    BOOLEAN   deleted;
    BYTE      csid[16];
    ULONGLONG cs_ntfs_id;
    ULONGLONG file_size;
    ULONGLONG cs_checksum;
    ULONGLONG sig64;
    BYTE      sha1[20];
    ULONG     refcount;
} CS_FILE_ENTRY;

typedef struct _BP_ENTRY {
    BOOLEAN   in_use;
    LONG      cs_slot;
    ULONGLONG link_index;
    ULONGLONG link_ntfs_id;
} BP_ENTRY;

typedef struct _DEDUP_ENTRY {
    BOOLEAN   in_use;
    ULONG     attributes;
    LONG      cs_slot;
    ULONGLONG file_size;
    ULONGLONG sig64;
    BYTE      sha1[20];
} DEDUP_ENTRY;

static BYTE          g_scratch[SCRATCH_BUF_SIZE];
static CS_FILE_ENTRY g_cs_files[MAX_CS_FILES];
static BP_ENTRY      g_backpointers[MAX_BACKPOINTERS];
static DEDUP_ENTRY   g_dedup[MAX_DEDUP_ENTRIES];

static ULONGLONG     g_max_used_index = 0;
static ULONGLONG     g_max_allocated_index = 0;
static BOOLEAN       g_index_corrupt = FALSE;
static NTSTATUS      g_index_last_status = STATUS_SUCCESS;

/* ---- Reset & scratch accessors ---- */

WASM_EXPORT
void sis_reset(void) {
    ULONG i;
    for (i = 0; i < MAX_CS_FILES; i++) {
        g_cs_files[i].in_use = FALSE;
        g_cs_files[i].deleted = FALSE;
        g_cs_files[i].refcount = 0;
    }
    for (i = 0; i < MAX_BACKPOINTERS; i++) {
        g_backpointers[i].in_use = FALSE;
        g_backpointers[i].cs_slot = -1;
    }
    for (i = 0; i < MAX_DEDUP_ENTRIES; i++) {
        g_dedup[i].in_use = FALSE;
        g_dedup[i].cs_slot = -1;
    }
    g_max_used_index = 0;
    g_max_allocated_index = 0;
    g_index_corrupt = FALSE;
    g_index_last_status = STATUS_SUCCESS;
}

WASM_EXPORT
BYTE *sis_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT
ULONG sis_scratch_size(void) {
    return SCRATCH_BUF_SIZE;
}

WASM_EXPORT
ULONG sis_reparse_data_size(void) {
    return SIS_REPARSE_DATA_SIZE;
}

WASM_EXPORT
ULONG sis_reparse_value_length(void) {
    return SIS_MAX_REPARSE_DATA_VALUE_LENGTH;
}

/* ---- Checksums & signatures ---- */

/*
 * Port of base/fs/sis/filter/silog.c!SipComputeChecksum.
 * Running 64-bit total multiplied by 131 plus each 32-bit LE word,
 * followed by a zero-padded trailing partial word if size % 4 != 0.
 */
WASM_EXPORT
ULONGLONG sis_compute_checksum_131(const BYTE *buf, ULONG size, ULONGLONG seed) {
    ULONGLONG running = seed;
    ULONG offset = 0;
    ULONG remaining = size;

    if (!buf && size > 0) {
        return seed;
    }

    while (remaining >= 4U) {
        ULONG word = read_le32(buf + offset);
        running = running * 131ULL + (ULONGLONG)word;
        offset += 4U;
        remaining -= 4U;
    }

    if (remaining > 0U) {
        BYTE tmp[4] = {0, 0, 0, 0};
        ULONG i;
        for (i = 0; i < remaining; i++) {
            tmp[i] = buf[offset + i];
        }
        running = running * 131ULL + (ULONGLONG)read_le32(tmp);
    }

    return running;
}

/*
 * Port of base/fs/sis/groveler/utility.cpp!Checksum (HASH131 mode).
 * Running 64-bit total multiplied by 131 plus each 64-bit LE word,
 * followed by a zero-padded trailing partial word if size % 8 != 0.
 */
WASM_EXPORT
ULONGLONG sis_groveler_signature64(const BYTE *buf, ULONG size, ULONGLONG seed) {
    ULONGLONG sig = seed;
    ULONG offset = 0;
    ULONG remaining = size;

    if (!buf && size > 0) {
        return seed;
    }

    while (remaining >= 8U) {
        ULONGLONG word = read_le64(buf + offset);
        sig = sig * 131ULL + word;
        offset += 8U;
        remaining -= 8U;
    }

    if (remaining > 0U) {
        BYTE tmp[8] = {0, 0, 0, 0, 0, 0, 0, 0};
        ULONG i;
        for (i = 0; i < remaining; i++) {
            tmp[i] = buf[offset + i];
        }
        sig = sig * 131ULL + read_le64(tmp);
    }

    return sig;
}

/*
 * Port of base/fs/sis/groveler/utility.cpp!Table::Hash.
 */
WASM_EXPORT
ULONG sis_groveler_table_hash(const BYTE *key, ULONG key_len) {
    ULONG hash = 0;
    ULONG offset = 0;
    ULONG remaining = key_len;

    if (key_len == 0U || !key) {
        return 0U;
    }

    if (key_len <= 4U) {
        BYTE tmp[4] = {0, 0, 0, 0};
        ULONG i;
        for (i = 0; i < key_len; i++) {
            tmp[i] = key[i];
        }
        return read_le32(tmp);
    }

    while (remaining >= 2U) {
        hash = hash * 37U + (ULONG)read_le16(key + offset);
        offset += 2U;
        remaining -= 2U;
    }

    if (remaining > 0U) {
        hash = hash * 37U + (ULONG)key[offset];
    }

    hash *= TABLE_RANDOM_CONSTANT;
    if ((LONG)hash < 0) {
        hash = (ULONG)(-(LONG)hash);
    }
    return hash;
}

/* ---- FIPS 180-4 SHA-1 content signature ---- */

static void sha1_compress(ULONG state[5], const BYTE block[64]) {
    ULONG w[80];
    ULONG a, b, c, d, e, f, k, temp;
    ULONG i;

    for (i = 0; i < 16U; i++) {
        w[i] = read_be32(block + i * 4U);
    }
    for (i = 16U; i < 80U; i++) {
        w[i] = rotl32(w[i - 3U] ^ w[i - 8U] ^ w[i - 14U] ^ w[i - 16U], 1U);
    }

    a = state[0];
    b = state[1];
    c = state[2];
    d = state[3];
    e = state[4];

    for (i = 0; i < 80U; i++) {
        if (i < 20U) {
            f = (b & c) | ((~b) & d);
            k = 0x5A827999U;
        } else if (i < 40U) {
            f = b ^ c ^ d;
            k = 0x6ED9EBA1U;
        } else if (i < 60U) {
            f = (b & c) | (b & d) | (c & d);
            k = 0x8F1BBCDCU;
        } else {
            f = b ^ c ^ d;
            k = 0xCA62C1D6U;
        }
        temp = rotl32(a, 5U) + f + e + k + w[i];
        e = d;
        d = c;
        c = rotl32(b, 30U);
        b = a;
        a = temp;
    }

    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;
    state[4] += e;
}

WASM_EXPORT
void sis_sha1(const BYTE *data, ULONG len, BYTE *out20) {
    ULONG state[5] = {
        0x67452301U,
        0xEFCDAB89U,
        0x98BADCFEU,
        0x10325476U,
        0xC3D2E1F0U
    };
    BYTE block[64];
    ULONG offset = 0;
    ULONG rem = len;
    ULONGLONG bit_len = (ULONGLONG)len * 8ULL;
    ULONG i;

    if (!out20) {
        return;
    }

    while (rem >= 64U) {
        sha1_compress(state, data + offset);
        offset += 64U;
        rem -= 64U;
    }

    mem_zero(block, 64U);
    if (rem > 0U && data) {
        mem_copy(block, data + offset, rem);
    }
    block[rem] = 0x80U;

    if (rem >= 56U) {
        sha1_compress(state, block);
        mem_zero(block, 64U);
    }

    write_be32(block + 56U, (ULONG)(bit_len >> 32));
    write_be32(block + 60U, (ULONG)(bit_len & 0xFFFFFFFFULL));
    sha1_compress(state, block);

    for (i = 0; i < 5U; i++) {
        write_be32(out20 + i * 4U, state[i]);
    }
}

/* ---- Base-36 & CS filename formatting (index.c) ---- */

/*
 * Port of base/fs/sis/filter/index.c!SipIntegerToBase36UnicodeString
 * (emits ASCII bytes '0'-'9', 'a'-'z'). Returns length written, or 0 on overflow.
 */
WASM_EXPORT
ULONG sis_format_base36(ULONG value, BYTE *out, ULONG max_bytes) {
    ULONG copy = value;
    ULONG num_chars = 0;
    ULONG i;

    if (!out || max_bytes == 0U) {
        return 0U;
    }
    if (value == 0U) {
        out[0] = (BYTE)'0';
        return 1U;
    }
    while (copy != 0U) {
        copy /= 36U;
        num_chars++;
    }
    if (num_chars > max_bytes) {
        return 0U;
    }
    copy = value;
    for (i = 0; i < num_chars; i++) {
        ULONG digit = copy % 36U;
        BYTE ch = (BYTE)(digit < 10U ? ('0' + digit) : ('a' + (digit - 10U)));
        out[num_chars - (i + 1U)] = ch;
        copy /= 36U;
    }
    return num_chars;
}

static BYTE hex_nibble(BYTE v) {
    v &= 0x0FU;
    return (BYTE)(v < 10U ? ('0' + v) : ('a' + (v - 10U)));
}

static ULONG write_hex_byte(BYTE *out, ULONG pos, BYTE b) {
    out[pos++] = hex_nibble((BYTE)(b >> 4));
    out[pos++] = hex_nibble(b);
    return pos;
}

/*
 * Formats a 16-byte GUID (Windows little-endian mixed layout) as
 * "<guid>.sis" without braces, matching base/fs/sis/filter/index.c!SipIndexToFileName.
 * Requires max_bytes >= 40. Returns 40 on success, 0 otherwise.
 */
WASM_EXPORT
ULONG sis_format_cs_filename(const BYTE *csid16, BYTE *out, ULONG max_bytes) {
    ULONG pos = 0;
    ULONG i;

    if (!csid16 || !out || max_bytes < 40U) {
        return 0U;
    }

    /* Data1 (DWORD LE) */
    pos = write_hex_byte(out, pos, csid16[3]);
    pos = write_hex_byte(out, pos, csid16[2]);
    pos = write_hex_byte(out, pos, csid16[1]);
    pos = write_hex_byte(out, pos, csid16[0]);
    out[pos++] = (BYTE)'-';

    /* Data2 (WORD LE) */
    pos = write_hex_byte(out, pos, csid16[5]);
    pos = write_hex_byte(out, pos, csid16[4]);
    out[pos++] = (BYTE)'-';

    /* Data3 (WORD LE) */
    pos = write_hex_byte(out, pos, csid16[7]);
    pos = write_hex_byte(out, pos, csid16[6]);
    out[pos++] = (BYTE)'-';

    /* Data4[0..1] */
    pos = write_hex_byte(out, pos, csid16[8]);
    pos = write_hex_byte(out, pos, csid16[9]);
    out[pos++] = (BYTE)'-';

    /* Data4[2..7] */
    for (i = 10U; i < 16U; i++) {
        pos = write_hex_byte(out, pos, csid16[i]);
    }

    out[pos++] = (BYTE)'.';
    out[pos++] = (BYTE)'s';
    out[pos++] = (BYTE)'i';
    out[pos++] = (BYTE)'s';
    return pos;
}

/* ---- Reparse point buffer pack / parse / validate (index.c) ---- */

/*
 * Port of base/fs/sis/filter/index.c!SipIndicesIntoReparseBuffer.
 * Packs an 8-byte REPARSE_DATA_BUFFER header + 64-byte SI_REPARSE_BUFFER (72 bytes).
 */
WASM_EXPORT
NTSTATUS sis_reparse_pack(
    BYTE *out_buf,
    ULONG out_cap,
    const BYTE *csid16,
    ULONGLONG link_index,
    ULONGLONG cs_ntfs_id,
    ULONGLONG link_ntfs_id,
    ULONGLONG cs_checksum,
    BYTE eligible_partial_final_copy)
{
    BYTE *sis;
    ULONG version;
    ULONGLONG checksum;

    if (!out_buf || !csid16) {
        return STATUS_INVALID_PARAMETER;
    }
    if (out_cap < SIS_REPARSE_DATA_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    /* NTFS REPARSE_DATA_BUFFER header */
    write_le32(out_buf + 0U, IO_REPARSE_TAG_SIS);
    write_le16(out_buf + 4U, (USHORT)SIS_MAX_REPARSE_DATA_VALUE_LENGTH);
    write_le16(out_buf + 6U, (USHORT)SIS_REPARSE_HEADER_RESERVED);

    /* SI_REPARSE_BUFFER payload */
    sis = out_buf + SIS_REPARSE_HEADER_SIZE;
    version = eligible_partial_final_copy ? SIS_REPARSE_BUFFER_FORMAT_VERSION
                                          : SIS_REPARSE_BUFFER_FORMAT_V4;
    write_le32(sis + 0U, version);
    write_le32(sis + 4U, SIS_REPARSE_BUFFER_RESERVED);
    mem_copy(sis + 8U, csid16, 16U);
    write_le64(sis + 24U, link_index);
    write_le64(sis + 32U, link_ntfs_id);
    write_le64(sis + 40U, cs_ntfs_id);
    write_le64(sis + 48U, cs_checksum);
    write_le64(sis + 56U, 0ULL);

    checksum = sis_compute_checksum_131(sis, SIS_MAX_REPARSE_DATA_VALUE_LENGTH - 8U, 0ULL);
    write_le64(sis + 56U, checksum);

    return STATUS_SUCCESS;
}

/*
 * Port of base/fs/sis/filter/index.c!SipIndicesFromReparseBuffer.
 * Validates tag, data length, version (4 or 5), and 131-hash checksum.
 * Output pointers are optional (may be NULL).
 */
WASM_EXPORT
NTSTATUS sis_reparse_parse(
    const BYTE *in_buf,
    ULONG in_len,
    BYTE *out_csid16,
    ULONGLONG *out_link_index,
    ULONGLONG *out_cs_ntfs_id,
    ULONGLONG *out_link_ntfs_id,
    ULONGLONG *out_cs_checksum,
    BYTE *out_eligible_partial,
    BYTE *out_corrupt)
{
    ULONG tag;
    USHORT data_len;
    const BYTE *sis;
    ULONG version;
    ULONGLONG expected;
    ULONGLONG actual;

    if (out_corrupt) {
        *out_corrupt = FALSE;
    }
    if (!in_buf || in_len < SIS_REPARSE_HEADER_SIZE) {
        if (out_corrupt) {
            *out_corrupt = TRUE;
        }
        return STATUS_IO_REPARSE_DATA_INVALID;
    }

    tag = read_le32(in_buf + 0U);
    if (tag != IO_REPARSE_TAG_SIS) {
        if (out_corrupt) {
            *out_corrupt = TRUE;
        }
        return STATUS_IO_REPARSE_TAG_MISMATCH;
    }

    data_len = read_le16(in_buf + 4U);
    if (data_len < 4U || (ULONG)data_len + SIS_REPARSE_HEADER_SIZE > in_len) {
        if (out_corrupt) {
            *out_corrupt = TRUE;
        }
        return STATUS_IO_REPARSE_DATA_INVALID;
    }

    sis = in_buf + SIS_REPARSE_HEADER_SIZE;
    version = read_le32(sis + 0U);

    if (version < SIS_REPARSE_BUFFER_FORMAT_V4) {
        if (out_corrupt) {
            *out_corrupt = TRUE;
        }
        return STATUS_IO_REPARSE_DATA_INVALID;
    }
    if (version > SIS_REPARSE_BUFFER_FORMAT_VERSION) {
        /* Newer version: not corrupt, just unsupported. */
        if (out_corrupt) {
            *out_corrupt = FALSE;
        }
        return STATUS_UNKNOWN_REVISION;
    }

    if (data_len < SIS_MAX_REPARSE_DATA_VALUE_LENGTH) {
        if (out_corrupt) {
            *out_corrupt = TRUE;
        }
        return STATUS_IO_REPARSE_DATA_INVALID;
    }

    expected = sis_compute_checksum_131(sis, SIS_MAX_REPARSE_DATA_VALUE_LENGTH - 8U, 0ULL);
    actual = read_le64(sis + 56U);
    if (expected != actual) {
        if (out_corrupt) {
            *out_corrupt = TRUE;
        }
        return STATUS_DATA_CHECKSUM_ERROR;
    }

    if (out_csid16) {
        mem_copy(out_csid16, sis + 8U, 16U);
    }
    if (out_link_index) {
        *out_link_index = read_le64(sis + 24U);
    }
    if (out_link_ntfs_id) {
        *out_link_ntfs_id = read_le64(sis + 32U);
    }
    if (out_cs_ntfs_id) {
        *out_cs_ntfs_id = read_le64(sis + 40U);
    }
    if (out_cs_checksum) {
        *out_cs_checksum = read_le64(sis + 48U);
    }
    if (out_eligible_partial) {
        *out_eligible_partial = (version > SIS_REPARSE_BUFFER_FORMAT_V4) ? TRUE : FALSE;
    }
    if (out_corrupt) {
        *out_corrupt = FALSE;
    }

    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS sis_reparse_validate(const BYTE *in_buf, ULONG in_len) {
    BYTE corrupt = FALSE;
    return sis_reparse_parse(in_buf, in_len, NULL, NULL, NULL, NULL, NULL, NULL, &corrupt);
}

/* ---- Monotonic LINK_INDEX allocator (index.c!SipAllocateIndex) ---- */

WASM_EXPORT
NTSTATUS sis_index_set_bounds(ULONGLONG max_used, ULONGLONG max_allocated) {
    ULONGLONG u = max_used & LINK_INDEX_VALUE_MASK;
    ULONGLONG a = max_allocated & LINK_INDEX_VALUE_MASK;
    if (u > a) {
        g_index_last_status = STATUS_INVALID_PARAMETER;
        return STATUS_INVALID_PARAMETER;
    }
    g_max_used_index = u;
    g_max_allocated_index = a;
    g_index_last_status = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WASM_EXPORT
void sis_index_set_corrupt(BYTE corrupt) {
    g_index_corrupt = corrupt ? TRUE : FALSE;
}

WASM_EXPORT
ULONGLONG sis_index_allocate(void) {
    if (g_index_corrupt) {
        g_index_last_status = STATUS_CORRUPT_SYSTEM_FILE;
        return 0ULL;
    }
    if (g_max_allocated_index <= g_max_used_index) {
        g_index_last_status = STATUS_INSUFFICIENT_RESOURCES;
        return 0ULL;
    }
    if (g_max_used_index >= LINK_INDEX_VALUE_MASK) {
        g_index_corrupt = TRUE;
        g_index_last_status = STATUS_CORRUPT_SYSTEM_FILE;
        return 0ULL;
    }
    g_max_used_index++;
    g_index_last_status = STATUS_SUCCESS;
    return g_max_used_index;
}

WASM_EXPORT
ULONGLONG sis_index_get_max_used(void) {
    return g_max_used_index;
}

WASM_EXPORT
ULONGLONG sis_index_get_max_allocated(void) {
    return g_max_allocated_index;
}

WASM_EXPORT
NTSTATUS sis_index_get_last_status(void) {
    return g_index_last_status;
}

WASM_EXPORT
BOOLEAN sis_index_verify_monotonic(const ULONGLONG *indices, ULONG count) {
    ULONG i;
    ULONGLONG prev;

    if (!indices && count > 0U) {
        return FALSE;
    }
    if (count == 0U) {
        return TRUE;
    }
    prev = indices[0] & LINK_INDEX_VALUE_MASK;
    if (prev == 0ULL) {
        return FALSE;
    }
    for (i = 1U; i < count; i++) {
        ULONGLONG cur = indices[i] & LINK_INDEX_VALUE_MASK;
        if (cur <= prev) {
            return FALSE;
        }
        prev = cur;
    }
    return TRUE;
}

/* ---- Common Store refcount & backpointer pool (sis.c, refcount.c) ---- */

WASM_EXPORT
LONG sis_cs_find_by_csid(const BYTE *csid16) {
    ULONG i;
    if (!csid16) {
        return -1;
    }
    for (i = 0; i < MAX_CS_FILES; i++) {
        if (g_cs_files[i].in_use && mem_equal(g_cs_files[i].csid, csid16, 16U)) {
            return (LONG)i;
        }
    }
    return -1;
}

WASM_EXPORT
LONG sis_cs_create(
    const BYTE *csid16,
    ULONGLONG cs_ntfs_id,
    ULONGLONG file_size,
    ULONGLONG cs_checksum,
    ULONGLONG sig64,
    const BYTE *sha1_20)
{
    ULONG i;

    if (!csid16) {
        return -1;
    }
    if (sis_cs_find_by_csid(csid16) >= 0) {
        return -1;
    }
    for (i = 0; i < MAX_CS_FILES; i++) {
        if (!g_cs_files[i].in_use) {
            g_cs_files[i].in_use = TRUE;
            g_cs_files[i].deleted = FALSE;
            mem_copy(g_cs_files[i].csid, csid16, 16U);
            g_cs_files[i].cs_ntfs_id = cs_ntfs_id;
            g_cs_files[i].file_size = file_size;
            g_cs_files[i].cs_checksum = cs_checksum;
            g_cs_files[i].sig64 = sig64;
            if (sha1_20) {
                mem_copy(g_cs_files[i].sha1, sha1_20, 20U);
            } else {
                mem_zero(g_cs_files[i].sha1, 20U);
            }
            g_cs_files[i].refcount = 0U;
            return (LONG)i;
        }
    }
    return -1;
}

WASM_EXPORT
LONG sis_cs_refcount(LONG cs_slot) {
    if (cs_slot < 0 || (ULONG)cs_slot >= MAX_CS_FILES || !g_cs_files[cs_slot].in_use) {
        return -1;
    }
    return (LONG)g_cs_files[cs_slot].refcount;
}

WASM_EXPORT
BOOLEAN sis_cs_is_deleted(LONG cs_slot) {
    if (cs_slot < 0 || (ULONG)cs_slot >= MAX_CS_FILES || !g_cs_files[cs_slot].in_use) {
        return FALSE;
    }
    return g_cs_files[cs_slot].deleted;
}

WASM_EXPORT
NTSTATUS sis_cs_delete_if_unreferenced(LONG cs_slot) {
    if (cs_slot < 0 || (ULONG)cs_slot >= MAX_CS_FILES || !g_cs_files[cs_slot].in_use) {
        return STATUS_NOT_FOUND;
    }
    if (g_cs_files[cs_slot].refcount != 0U) {
        return STATUS_DIRECTORY_NOT_EMPTY;
    }
    g_cs_files[cs_slot].deleted = TRUE;
    g_cs_files[cs_slot].in_use = FALSE;
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS sis_bp_add(LONG cs_slot, ULONGLONG link_index, ULONGLONG link_ntfs_id) {
    ULONG i;
    LONG free_slot = -1;

    if (cs_slot < 0 || (ULONG)cs_slot >= MAX_CS_FILES || !g_cs_files[cs_slot].in_use) {
        return STATUS_NOT_FOUND;
    }
    if (g_cs_files[cs_slot].deleted) {
        return STATUS_FILE_INVALID;
    }
    for (i = 0; i < MAX_BACKPOINTERS; i++) {
        if (g_backpointers[i].in_use) {
            if (g_backpointers[i].cs_slot == cs_slot
                && g_backpointers[i].link_index == link_index) {
                return STATUS_OBJECT_NAME_COLLISION;
            }
        } else if (free_slot < 0) {
            free_slot = (LONG)i;
        }
    }
    if (free_slot < 0) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    g_backpointers[free_slot].in_use = TRUE;
    g_backpointers[free_slot].cs_slot = cs_slot;
    g_backpointers[free_slot].link_index = link_index;
    g_backpointers[free_slot].link_ntfs_id = link_ntfs_id;
    g_cs_files[cs_slot].refcount++;
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS sis_bp_remove(LONG cs_slot, ULONGLONG link_index, ULONGLONG link_ntfs_id) {
    ULONG i;

    if (cs_slot < 0 || (ULONG)cs_slot >= MAX_CS_FILES || !g_cs_files[cs_slot].in_use) {
        return STATUS_NOT_FOUND;
    }
    for (i = 0; i < MAX_BACKPOINTERS; i++) {
        if (g_backpointers[i].in_use
            && g_backpointers[i].cs_slot == cs_slot
            && g_backpointers[i].link_index == link_index
            && g_backpointers[i].link_ntfs_id == link_ntfs_id) {
            g_backpointers[i].in_use = FALSE;
            g_backpointers[i].cs_slot = -1;
            if (g_cs_files[cs_slot].refcount > 0U) {
                g_cs_files[cs_slot].refcount--;
            }
            return STATUS_SUCCESS;
        }
    }
    return STATUS_NOT_FOUND;
}

WASM_EXPORT
BOOLEAN sis_bp_verify(LONG cs_slot, ULONGLONG link_index, ULONGLONG link_ntfs_id) {
    ULONG i;

    if (cs_slot < 0 || (ULONG)cs_slot >= MAX_CS_FILES || !g_cs_files[cs_slot].in_use) {
        return FALSE;
    }
    for (i = 0; i < MAX_BACKPOINTERS; i++) {
        if (g_backpointers[i].in_use
            && g_backpointers[i].cs_slot == cs_slot
            && g_backpointers[i].link_index == link_index
            && g_backpointers[i].link_ntfs_id == link_ntfs_id) {
            return TRUE;
        }
    }
    return FALSE;
}

/*
 * Serializes a Common Store file's :sisBackpointers$ stream:
 *   - 16-byte SIS_BACKPOINTER_STREAM_HEADER (FormatVersion=1, Magic=0xf1ebf00d, FileContentChecksum)
 *   - N * 16-byte SIS_BACKPOINTER entries
 * Returns total bytes written, or 0 on invalid slot / insufficient buffer.
 */
WASM_EXPORT
ULONG sis_bp_pack_stream(LONG cs_slot, BYTE *out_buf, ULONG out_cap) {
    ULONG needed;
    ULONG pos = 16U;
    ULONG i;

    if (!out_buf || cs_slot < 0 || (ULONG)cs_slot >= MAX_CS_FILES || !g_cs_files[cs_slot].in_use) {
        return 0U;
    }
    needed = (SIS_BACKPOINTER_RESERVED_ENTRIES + g_cs_files[cs_slot].refcount) * 16U;
    if (out_cap < needed) {
        return 0U;
    }

    write_le32(out_buf + 0U, BACKPOINTER_STREAM_FORMAT_VERSION);
    write_le32(out_buf + 4U, BACKPOINTER_MAGIC);
    write_le64(out_buf + 8U, g_cs_files[cs_slot].cs_checksum);

    for (i = 0; i < MAX_BACKPOINTERS; i++) {
        if (g_backpointers[i].in_use && g_backpointers[i].cs_slot == cs_slot) {
            write_le64(out_buf + pos, g_backpointers[i].link_index);
            write_le64(out_buf + pos + 8U, g_backpointers[i].link_ntfs_id);
            pos += 16U;
        }
    }

    return pos;
}

/*
 * Validates a serialized :sisBackpointers$ stream against a Common Store slot
 * per base/fs/sis/filter/sis.c header checks.
 */
WASM_EXPORT
NTSTATUS sis_bp_verify_stream(LONG cs_slot, const BYTE *in_buf, ULONG in_len) {
    ULONG version;
    ULONG magic;
    ULONGLONG checksum;
    ULONG entry_count;
    ULONG i;

    if (cs_slot < 0 || (ULONG)cs_slot >= MAX_CS_FILES || !g_cs_files[cs_slot].in_use) {
        return STATUS_NOT_FOUND;
    }
    if (!in_buf || in_len < 16U || (in_len % 16U) != 0U) {
        return STATUS_FILE_INVALID;
    }

    version = read_le32(in_buf + 0U);
    magic = read_le32(in_buf + 4U);
    checksum = read_le64(in_buf + 8U);

    if (magic != BACKPOINTER_MAGIC) {
        return STATUS_FILE_INVALID;
    }
    if (version != BACKPOINTER_STREAM_FORMAT_VERSION) {
        return STATUS_UNKNOWN_REVISION;
    }
    if (checksum != g_cs_files[cs_slot].cs_checksum) {
        return STATUS_DATA_CHECKSUM_ERROR;
    }

    entry_count = (in_len / 16U) - SIS_BACKPOINTER_RESERVED_ENTRIES;
    if (entry_count != g_cs_files[cs_slot].refcount) {
        return STATUS_CORRUPT_SYSTEM_FILE;
    }

    for (i = 0; i < entry_count; i++) {
        ULONG off = (SIS_BACKPOINTER_RESERVED_ENTRIES + i) * 16U;
        ULONGLONG link_idx = read_le64(in_buf + off);
        ULONGLONG link_ntfs = read_le64(in_buf + off + 8U);
        if (!sis_bp_verify(cs_slot, link_idx, link_ntfs)) {
            return STATUS_CORRUPT_SYSTEM_FILE;
        }
    }

    return STATUS_SUCCESS;
}

/* ---- Deduplication table (groveler SGTable key semantics) ---- */

WASM_EXPORT
LONG sis_dedup_insert(
    ULONGLONG file_size,
    ULONGLONG sig64,
    const BYTE *sha1_20,
    ULONG attributes,
    LONG cs_slot)
{
    ULONG i;

    if (!sha1_20 || cs_slot < 0 || (ULONG)cs_slot >= MAX_CS_FILES || !g_cs_files[cs_slot].in_use) {
        return -1;
    }
    for (i = 0; i < MAX_DEDUP_ENTRIES; i++) {
        if (!g_dedup[i].in_use) {
            g_dedup[i].in_use = TRUE;
            g_dedup[i].attributes = attributes;
            g_dedup[i].cs_slot = cs_slot;
            g_dedup[i].file_size = file_size;
            g_dedup[i].sig64 = sig64;
            mem_copy(g_dedup[i].sha1, sha1_20, 20U);
            return (LONG)i;
        }
    }
    return -1;
}

WASM_EXPORT
LONG sis_dedup_lookup(
    ULONGLONG file_size,
    ULONGLONG sig64,
    const BYTE *sha1_20,
    ULONG attributes)
{
    ULONG i;

    if (!sha1_20) {
        return -1;
    }
    for (i = 0; i < MAX_DEDUP_ENTRIES; i++) {
        if (g_dedup[i].in_use
            && g_dedup[i].file_size == file_size
            && g_dedup[i].sig64 == sig64
            && g_dedup[i].attributes == attributes
            && mem_equal(g_dedup[i].sha1, sha1_20, 20U)) {
            return g_dedup[i].cs_slot;
        }
    }
    return -1;
}

WASM_EXPORT
ULONG sis_dedup_remove_cs(LONG cs_slot) {
    ULONG i;
    ULONG removed = 0;
    for (i = 0; i < MAX_DEDUP_ENTRIES; i++) {
        if (g_dedup[i].in_use && g_dedup[i].cs_slot == cs_slot) {
            g_dedup[i].in_use = FALSE;
            g_dedup[i].cs_slot = -1;
            removed++;
        }
    }
    return removed;
}

WASM_EXPORT
ULONG sis_dedup_count(void) {
    ULONG i;
    ULONG count = 0;
    for (i = 0; i < MAX_DEDUP_ENTRIES; i++) {
        if (g_dedup[i].in_use) {
            count++;
        }
    }
    return count;
}
