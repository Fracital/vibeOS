/*
 * Modern Windows wimgapi.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Microsoft Windows Imaging (WIM) File Format specification (MS-WIM):
 *       Section 2.2.1: WIMHEADER_V1_PACKED (208 bytes, "MSWIM\0\0\0" tag,
 *                      version, flags, compression chunk size, GUID,
 *                      part number / total parts, image count, boot index,
 *                      resource headers for offset table, XML, boot metadata,
 *                      and integrity table).
 *       Section 2.2.2: RESHDR_DISK_SHORT (24 bytes, 56-bit disk size +
 *                      8-bit flags, 64-bit file offset, 64-bit original size).
 *       Section 2.2.3: Offset / Lookup Table entry (50 bytes:
 *                      RESHDR_DISK_SHORT + 2-byte part number +
 *                      4-byte reference count + 20-byte SHA-1 hash).
 *       Section 2.2.4: Security data header (dwTotalLength, dwNumEntries,
 *                      per-entry length table).
 *       Section 2.2.5: DIRENTRY fixed header (102 bytes) and STREAMENTRY
 *                      fixed header (38 bytes), UTF-16LE file/stream names,
 *                      8-byte alignment.
 *       Section 2.2.6: Integrity table header (cbSize, dwNumElements,
 *                      dwChunkSize, SHA-1 hash list).
 *       Section 2.2.7: Compressed resource chunk offset table (32-bit for
 *                      streams under 4 GiB, 64-bit for 4 GiB and larger).
 *       Section 2.2.8: XML metadata framing (UTF-16LE BOM, <WIM>, <IMAGE>,
 *                      <TOTALBYTES>, <NAME>, <DESCRIPTION>, <DIRCOUNT>,
 *                      <FILECOUNT>, <FLAGS>, <DISPLAYNAME>).
 *   - Windows SDK headers:
 *       wimgapi.h  (WIM_COMPRESS_*, WIM_FLAG_*, WIM_INFO attribute contract,
 *                   WIMCreateFile, WIMCloseHandle, WIMGetImageCount,
 *                   WIMGetAttributes, WIMSetBootImage semantics)
 *       winerror.h (ERROR_SUCCESS, ERROR_INVALID_HANDLE, ERROR_INVALID_DATA,
 *                   ERROR_NOT_SUPPORTED, ERROR_INVALID_PARAMETER,
 *                   ERROR_INSUFFICIENT_BUFFER, ERROR_BAD_FORMAT,
 *                   ERROR_TOO_MANY_OPEN_FILES, ERROR_FILE_NOT_FOUND,
 *                   ERROR_NOT_FOUND)
 *   - RFC 3174:
 *       SHA-1 message digest (used for WIM resource and integrity hash checks).
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t ULONGLONG;
typedef int32_t  LONG;
typedef uint32_t UINT;
typedef uint32_t HANDLE;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Win32 error codes (winerror.h) ---- */

#define ERROR_SUCCESS               0u
#define ERROR_FILE_NOT_FOUND        2u
#define ERROR_TOO_MANY_OPEN_FILES   4u
#define ERROR_INVALID_HANDLE        6u
#define ERROR_BAD_FORMAT            11u
#define ERROR_INVALID_DATA          13u
#define ERROR_NOT_SUPPORTED         50u
#define ERROR_INVALID_PARAMETER     87u
#define ERROR_INSUFFICIENT_BUFFER   122u
#define ERROR_NOT_FOUND             1168u

/* ---- MS-WIM format constants ---- */

#define WIM_HEADER_SIZE             208u
#define WIM_RESHDR_SIZE             24u
#define WIM_LOOKUP_ENTRY_SIZE       50u
#define WIM_DIRENTRY_FIXED_SIZE     102u
#define WIM_STREAMENTRY_FIXED_SIZE  38u
#define WIM_INTEGRITY_FIXED_SIZE    12u
#define WIM_SECURITY_FIXED_SIZE     8u
#define WIM_SHA1_SIZE               20u
#define WIM_GUID_SIZE               16u

/* Magic tag: "MSWIM\0\0\0" */
#define WIM_TAG_LO                  0x4957534Du /* "MSWI" */
#define WIM_TAG_HI                  0x0000004Du /* "M\0\0\0" */

/* Known MS-WIM header versions */
#define WIM_VERSION_TEXT            0x00010D00u /* 1.13 standard WIM */
#define WIM_VERSION_SOLID           0x00000E00u /* 0.14 solid/ESD WIM */

/* WIMHEADER_V1_PACKED dwFlags (MS-WIM 2.2.1) */
#define FLAG_HEADER_RESERVED           0x00000001u
#define FLAG_HEADER_COMPRESSION        0x00000002u
#define FLAG_HEADER_READONLY           0x00000004u
#define FLAG_HEADER_SPANNED            0x00000008u
#define FLAG_HEADER_RESOURCE_ONLY      0x00000010u
#define FLAG_HEADER_METADATA_ONLY      0x00000020u
#define FLAG_HEADER_WRITE_IN_PROGRESS  0x00000040u
#define FLAG_HEADER_RP_FIX             0x00000080u
#define FLAG_HEADER_COMPRESS_RESERVED  0x00010000u
#define FLAG_HEADER_COMPRESS_XPRESS    0x00020000u
#define FLAG_HEADER_COMPRESS_LZX       0x00040000u
#define FLAG_HEADER_COMPRESS_LZMS      0x00080000u
#define FLAG_HEADER_COMPRESS_MASK      0x000F0000u

/* RESHDR_DISK_SHORT bFlags (MS-WIM 2.2.2) */
#define RESHDR_FLAG_FREE               0x01u
#define RESHDR_FLAG_METADATA           0x02u
#define RESHDR_FLAG_COMPRESSED         0x04u
#define RESHDR_FLAG_SPANNED            0x08u
#define RESHDR_FLAG_SOLID              0x10u

/* wimgapi.h compression type constants */
#define WIM_COMPRESS_NONE              0u
#define WIM_COMPRESS_XPRESS            1u
#define WIM_COMPRESS_LZX               2u
#define WIM_COMPRESS_LZMS              3u

/* wimgapi.h WIM_INFO attribute flags */
#define WIM_ATTRIBUTE_NORMAL           0x00000000u
#define WIM_ATTRIBUTE_RESOURCE_ONLY    0x00000001u
#define WIM_ATTRIBUTE_METADATA_ONLY    0x00000002u
#define WIM_ATTRIBUTE_VERIFY_DATA      0x00000004u
#define WIM_ATTRIBUTE_RP_FIX           0x00000008u
#define WIM_ATTRIBUTE_SPANNED          0x00000010u
#define WIM_ATTRIBUTE_READONLY         0x00000020u

/* Default chunk sizes */
#define WIM_CHUNK_SIZE_XPRESS_DEFAULT  32768u
#define WIM_CHUNK_SIZE_LZX_DEFAULT     32768u
#define WIM_CHUNK_SIZE_LZMS_DEFAULT    131072u
#define WIM_INTEGRITY_CHUNK_DEFAULT    10485760u /* 10 MiB */

/* DIRENTRY special values */
#define WIM_NO_SECURITY_ID             0xFFFFFFFFu

/* 4 GiB threshold for 32-bit vs 64-bit chunk table entries */
#define WIM_CHUNK_TABLE_64_THRESHOLD   0x100000000ULL

/* Static pool capacities */
#define WIM_MAX_HANDLES                16u
#define WIM_MAX_RESOURCES_PER_HANDLE   256u
#define WIM_SCRATCH_SIZE               131072u /* 128 KiB */

/* WIM_INFO serialized size:
 * guid(16) + image_count(4) + compression_type(4) + part_number(2) +
 * total_parts(2) + boot_index(4) + wim_flags(4) + attribute_flags(4) = 40 bytes.
 */
#define WIM_INFO_SERIALIZED_SIZE       40u

/* ---- Internal structures ---- */

typedef struct {
    ULONGLONG size_on_disk;   /* low 56 bits */
    BYTE      flags;          /* high 8 bits */
    ULONGLONG offset;
    ULONGLONG original_size;
} WIM_RESHDR;

typedef struct {
    BYTE       tag[8];
    DWORD      cb_size;
    DWORD      version;
    DWORD      flags;
    DWORD      compression_size;
    BYTE       guid[WIM_GUID_SIZE];
    WORD       part_number;
    WORD       total_parts;
    DWORD      image_count;
    WIM_RESHDR rh_offset_table;
    WIM_RESHDR rh_xml_data;
    WIM_RESHDR rh_boot_metadata;
    DWORD      boot_index;
    WIM_RESHDR rh_integrity;
    BYTE       unused[60];
} WIM_HEADER;

typedef struct {
    WIM_RESHDR rh;
    WORD       part_number;
    DWORD      ref_count;
    BYTE       hash[WIM_SHA1_SIZE];
} WIM_LOOKUP_ENTRY;

typedef struct {
    BOOL             in_use;
    WIM_HEADER       header;
    DWORD            compression_type;
    DWORD            resource_count;
    WIM_LOOKUP_ENTRY resources[WIM_MAX_RESOURCES_PER_HANDLE];
} WIM_HANDLE_SLOT;

/* ---- Static global state (zero heap, zero imports) ---- */

static DWORD           g_last_error = ERROR_SUCCESS;
static WIM_HANDLE_SLOT g_handles[WIM_MAX_HANDLES];
static BYTE            g_scratch[WIM_SCRATCH_SIZE];

/* ---- Freestanding memory helpers ---- */

INTERNAL void *memcpy(void *dst, const void *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const volatile BYTE *s = (const volatile BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
    return dst;
}

INTERNAL void *memset(void *dst, int val, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    BYTE b = (BYTE)val;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = b;
    }
    return dst;
}

INTERNAL void wim_memset(void *dst, BYTE val, size_t n) {
    (void)memset(dst, (int)val, n);
}

INTERNAL void wim_memcpy(void *dst, const void *src, size_t n) {
    (void)memcpy(dst, src, n);
}

INTERNAL BOOL wim_memeq(const void *a, const void *b, size_t n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    size_t i;
    for (i = 0; i < n; i++) {
        if (pa[i] != pb[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

/* ---- Little-endian serialization helpers ---- */

INTERNAL WORD read_le16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD read_le32(const BYTE *p) {
    return (DWORD)p[0]
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL ULONGLONG read_le64(const BYTE *p) {
    return (ULONGLONG)read_le32(p)
         | ((ULONGLONG)read_le32(p + 4) << 32);
}

INTERNAL void write_le16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void write_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void write_le64(BYTE *p, ULONGLONG v) {
    write_le32(p, (DWORD)(v & 0xFFFFFFFFULL));
    write_le32(p + 4, (DWORD)((v >> 32) & 0xFFFFFFFFULL));
}

/* ---- Pure C SHA-1 (RFC 3174) ---- */

INTERNAL DWORD sha1_rotl32(DWORD x, UINT n) {
    return (x << n) | (x >> (32u - n));
}

INTERNAL void sha1_transform(DWORD state[5], const BYTE block[64]) {
    DWORD w[80];
    DWORD a, b, c, d, e, f, k, temp;
    UINT i;

    for (i = 0; i < 16; i++) {
        w[i] = ((DWORD)block[i * 4] << 24)
             | ((DWORD)block[i * 4 + 1] << 16)
             | ((DWORD)block[i * 4 + 2] << 8)
             | ((DWORD)block[i * 4 + 3]);
    }
    for (i = 16; i < 80; i++) {
        w[i] = sha1_rotl32(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    }

    a = state[0];
    b = state[1];
    c = state[2];
    d = state[3];
    e = state[4];

    for (i = 0; i < 80; i++) {
        if (i < 20) {
            f = (b & c) | ((~b) & d);
            k = 0x5A827999u;
        } else if (i < 40) {
            f = b ^ c ^ d;
            k = 0x6ED9EBA1u;
        } else if (i < 60) {
            f = (b & c) | (b & d) | (c & d);
            k = 0x8F1BBCDCu;
        } else {
            f = b ^ c ^ d;
            k = 0xCA62C1D6u;
        }
        temp = sha1_rotl32(a, 5) + f + e + k + w[i];
        e = d;
        d = c;
        c = sha1_rotl32(b, 30);
        b = a;
        a = temp;
    }

    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;
    state[4] += e;
}

WASM_EXPORT void WIM_Sha1Compute(const BYTE *data, DWORD len, BYTE out_hash[20]) {
    DWORD state[5];
    BYTE block[64];
    ULONGLONG bit_len;
    DWORD offset = 0;
    DWORD rem;
    UINT i;

    if (!out_hash) {
        return;
    }

    state[0] = 0x67452301u;
    state[1] = 0xEFCDAB89u;
    state[2] = 0x98BADCFEu;
    state[3] = 0x10325476u;
    state[4] = 0xC3D2E1F0u;

    if (data && len > 0) {
        while (len - offset >= 64u) {
            sha1_transform(state, data + offset);
            offset += 64u;
        }
    }

    rem = (data && len > 0) ? (len - offset) : 0u;
    wim_memset(block, 0, 64);
    if (rem > 0) {
        wim_memcpy(block, data + offset, rem);
    }
    block[rem] = 0x80u;

    if (rem > 55u) {
        sha1_transform(state, block);
        wim_memset(block, 0, 64);
    }

    bit_len = (ULONGLONG)len * 8ULL;
    for (i = 0; i < 8; i++) {
        block[56 + i] = (BYTE)((bit_len >> (56u - i * 8u)) & 0xFFu);
    }
    sha1_transform(state, block);

    for (i = 0; i < 5; i++) {
        out_hash[i * 4]     = (BYTE)((state[i] >> 24) & 0xFFu);
        out_hash[i * 4 + 1] = (BYTE)((state[i] >> 16) & 0xFFu);
        out_hash[i * 4 + 2] = (BYTE)((state[i] >> 8) & 0xFFu);
        out_hash[i * 4 + 3] = (BYTE)(state[i] & 0xFFu);
    }
}

/* ---- Internal compression/flag helpers ---- */

INTERNAL BOOL is_power_of_two_u32(DWORD v) {
    return (v != 0u) && ((v & (v - 1u)) == 0u);
}

INTERNAL DWORD decode_compression_type(DWORD flags) {
    DWORD cflags = flags & FLAG_HEADER_COMPRESS_MASK;
    if ((flags & FLAG_HEADER_COMPRESSION) == 0u || cflags == 0u) {
        return WIM_COMPRESS_NONE;
    }
    if (cflags == FLAG_HEADER_COMPRESS_XPRESS) {
        return WIM_COMPRESS_XPRESS;
    }
    if (cflags == FLAG_HEADER_COMPRESS_LZX) {
        return WIM_COMPRESS_LZX;
    }
    if (cflags == FLAG_HEADER_COMPRESS_LZMS) {
        return WIM_COMPRESS_LZMS;
    }
    return 0xFFFFFFFFu; /* invalid combination */
}

INTERNAL DWORD encode_compression_flags(DWORD comp_type) {
    switch (comp_type) {
    case WIM_COMPRESS_NONE:
        return 0u;
    case WIM_COMPRESS_XPRESS:
        return FLAG_HEADER_COMPRESSION | FLAG_HEADER_COMPRESS_XPRESS;
    case WIM_COMPRESS_LZX:
        return FLAG_HEADER_COMPRESSION | FLAG_HEADER_COMPRESS_LZX;
    case WIM_COMPRESS_LZMS:
        return FLAG_HEADER_COMPRESSION | FLAG_HEADER_COMPRESS_LZMS;
    default:
        return 0xFFFFFFFFu;
    }
}

INTERNAL DWORD compute_attribute_flags(DWORD wim_flags) {
    DWORD attr = WIM_ATTRIBUTE_NORMAL;
    if (wim_flags & FLAG_HEADER_RESOURCE_ONLY) {
        attr |= WIM_ATTRIBUTE_RESOURCE_ONLY;
    }
    if (wim_flags & FLAG_HEADER_METADATA_ONLY) {
        attr |= WIM_ATTRIBUTE_METADATA_ONLY;
    }
    if (wim_flags & FLAG_HEADER_RP_FIX) {
        attr |= WIM_ATTRIBUTE_RP_FIX;
    }
    if (wim_flags & FLAG_HEADER_SPANNED) {
        attr |= WIM_ATTRIBUTE_SPANNED;
    }
    if (wim_flags & FLAG_HEADER_READONLY) {
        attr |= WIM_ATTRIBUTE_READONLY;
    }
    return attr;
}

/* ---- Internal RESHDR parse/pack ---- */

INTERNAL void parse_reshdr(const BYTE *buf, WIM_RESHDR *out) {
    ULONGLONG size_and_flags = read_le64(buf);
    out->size_on_disk  = size_and_flags & 0x00FFFFFFFFFFFFFFULL;
    out->flags         = (BYTE)((size_and_flags >> 56) & 0xFFu);
    out->offset        = read_le64(buf + 8);
    out->original_size = read_le64(buf + 16);
}

INTERNAL void pack_reshdr(const WIM_RESHDR *in, BYTE *buf) {
    ULONGLONG size_and_flags = (in->size_on_disk & 0x00FFFFFFFFFFFFFFULL)
                             | ((ULONGLONG)in->flags << 56);
    write_le64(buf, size_and_flags);
    write_le64(buf + 8, in->offset);
    write_le64(buf + 16, in->original_size);
}

/* ---- Internal WIMHEADER_V1_PACKED parse/validate/pack ---- */

INTERNAL DWORD parse_and_validate_header(const BYTE *buf, DWORD len, WIM_HEADER *out, DWORD *out_comp_type) {
    DWORD comp_type;
    if (!buf || !out || len < WIM_HEADER_SIZE) {
        return ERROR_INVALID_DATA;
    }

    if (read_le32(buf) != WIM_TAG_LO || read_le32(buf + 4) != WIM_TAG_HI) {
        return ERROR_BAD_FORMAT;
    }

    wim_memset(out, 0, sizeof(*out));
    wim_memcpy(out->tag, buf, 8);
    out->cb_size          = read_le32(buf + 0x08);
    out->version          = read_le32(buf + 0x0C);
    out->flags            = read_le32(buf + 0x10);
    out->compression_size = read_le32(buf + 0x14);
    wim_memcpy(out->guid, buf + 0x18, WIM_GUID_SIZE);
    out->part_number      = read_le16(buf + 0x28);
    out->total_parts      = read_le16(buf + 0x2A);
    out->image_count      = read_le32(buf + 0x2C);
    parse_reshdr(buf + 0x30, &out->rh_offset_table);
    parse_reshdr(buf + 0x48, &out->rh_xml_data);
    parse_reshdr(buf + 0x60, &out->rh_boot_metadata);
    out->boot_index       = read_le32(buf + 0x78);
    parse_reshdr(buf + 0x7C, &out->rh_integrity);
    wim_memcpy(out->unused, buf + 0x94, 60);

    if (out->cb_size < WIM_HEADER_SIZE) {
        return ERROR_INVALID_DATA;
    }

    if (out->version != WIM_VERSION_TEXT && out->version != WIM_VERSION_SOLID) {
        return ERROR_NOT_SUPPORTED;
    }

    comp_type = decode_compression_type(out->flags);
    if (comp_type == 0xFFFFFFFFu) {
        return ERROR_INVALID_DATA;
    }

    if (comp_type != WIM_COMPRESS_NONE) {
        /* Valid WIM chunk sizes are powers of two (typically 32 KiB to 1 MiB). */
        if (out->compression_size < 4096u || out->compression_size > 16777216u ||
            !is_power_of_two_u32(out->compression_size)) {
            return ERROR_INVALID_DATA;
        }
    } else if (out->compression_size != 0u && !is_power_of_two_u32(out->compression_size)) {
        return ERROR_INVALID_DATA;
    }

    /* Part numbering is 1-based and must satisfy 1 <= part_number <= total_parts. */
    if (out->total_parts == 0u || out->part_number == 0u || out->part_number > out->total_parts) {
        return ERROR_INVALID_DATA;
    }

    /* Boot index 0 means non-bootable; otherwise it must refer to an existing image. */
    if (out->boot_index > out->image_count) {
        return ERROR_INVALID_DATA;
    }

    if (out_comp_type) {
        *out_comp_type = comp_type;
    }
    return ERROR_SUCCESS;
}

INTERNAL void pack_header_bytes(const WIM_HEADER *in, BYTE *buf) {
    wim_memset(buf, 0, WIM_HEADER_SIZE);
    buf[0] = (BYTE)'M';
    buf[1] = (BYTE)'S';
    buf[2] = (BYTE)'W';
    buf[3] = (BYTE)'I';
    buf[4] = (BYTE)'M';
    buf[5] = 0u;
    buf[6] = 0u;
    buf[7] = 0u;
    write_le32(buf + 0x08, in->cb_size ? in->cb_size : WIM_HEADER_SIZE);
    write_le32(buf + 0x0C, in->version);
    write_le32(buf + 0x10, in->flags);
    write_le32(buf + 0x14, in->compression_size);
    wim_memcpy(buf + 0x18, in->guid, WIM_GUID_SIZE);
    write_le16(buf + 0x28, in->part_number);
    write_le16(buf + 0x2A, in->total_parts);
    write_le32(buf + 0x2C, in->image_count);
    pack_reshdr(&in->rh_offset_table, buf + 0x30);
    pack_reshdr(&in->rh_xml_data, buf + 0x48);
    pack_reshdr(&in->rh_boot_metadata, buf + 0x60);
    write_le32(buf + 0x78, in->boot_index);
    pack_reshdr(&in->rh_integrity, buf + 0x7C);
    wim_memcpy(buf + 0x94, in->unused, 60);
}

INTERNAL WIM_HANDLE_SLOT *get_slot(HANDLE h) {
    if (h == 0u || h > WIM_MAX_HANDLES) {
        return NULL;
    }
    if (!g_handles[h - 1u].in_use) {
        return NULL;
    }
    return &g_handles[h - 1u];
}

/* ---- Exported utility & scratch buffer API ---- */

WASM_EXPORT BYTE *WIM_GetScratchPtr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD WIM_GetScratchSize(void) {
    return WIM_SCRATCH_SIZE;
}

WASM_EXPORT void WIM_ResetAll(void) {
    wim_memset(g_handles, 0, sizeof(g_handles));
    wim_memset(g_scratch, 0, sizeof(g_scratch));
    g_last_error = ERROR_SUCCESS;
}

WASM_EXPORT DWORD WIMGetLastError(void) {
    return g_last_error;
}

WASM_EXPORT DWORD WIM_CompressionFlagsToType(DWORD wim_flags) {
    return decode_compression_type(wim_flags);
}

WASM_EXPORT DWORD WIM_CompressionTypeToFlags(DWORD comp_type) {
    return encode_compression_flags(comp_type);
}

WASM_EXPORT DWORD WIM_GetAttributeFlags(DWORD wim_flags) {
    return compute_attribute_flags(wim_flags);
}

/* ---- Exported WIMHEADER_V1_PACKED functions ---- */

WASM_EXPORT DWORD WIM_ValidateHeader(const BYTE *buf, DWORD len) {
    WIM_HEADER hdr;
    DWORD comp_type = 0;
    DWORD err = parse_and_validate_header(buf, len, &hdr, &comp_type);
    g_last_error = err;
    return err;
}

/*
 * Parses a 208-byte WIMHEADER_V1_PACKED buffer and writes a compact
 * 32-byte summary into out_fields:
 *   [0]  cb_size
 *   [4]  version
 *   [8]  flags
 *   [12] compression_size
 *   [16] compression_type (WIM_COMPRESS_*)
 *   [20] part_number (u16)
 *   [22] total_parts (u16)
 *   [24] image_count
 *   [28] boot_index
 */
WASM_EXPORT DWORD WIM_ParseHeader(const BYTE *buf, DWORD len, BYTE *out_fields, DWORD out_len) {
    WIM_HEADER hdr;
    DWORD comp_type = 0;
    DWORD err;

    if (!out_fields || out_len < 32u) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }

    err = parse_and_validate_header(buf, len, &hdr, &comp_type);
    if (err != ERROR_SUCCESS) {
        g_last_error = err;
        return err;
    }

    write_le32(out_fields + 0, hdr.cb_size);
    write_le32(out_fields + 4, hdr.version);
    write_le32(out_fields + 8, hdr.flags);
    write_le32(out_fields + 12, hdr.compression_size);
    write_le32(out_fields + 16, comp_type);
    write_le16(out_fields + 20, hdr.part_number);
    write_le16(out_fields + 22, hdr.total_parts);
    write_le32(out_fields + 24, hdr.image_count);
    write_le32(out_fields + 28, hdr.boot_index);

    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/*
 * Builds a valid 208-byte WIMHEADER_V1_PACKED buffer.
 * guid_ptr may be NULL (writes zero GUID).
 */
WASM_EXPORT DWORD WIM_PackHeader(
    BYTE *out_buf,
    DWORD out_len,
    DWORD version,
    DWORD comp_type,
    DWORD comp_size,
    DWORD extra_flags,
    WORD part_number,
    WORD total_parts,
    DWORD image_count,
    DWORD boot_index,
    const BYTE *guid_ptr
) {
    WIM_HEADER hdr;
    DWORD comp_flags;

    if (!out_buf || out_len < WIM_HEADER_SIZE) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    if (version == 0u) {
        version = WIM_VERSION_TEXT;
    }
    if (version != WIM_VERSION_TEXT && version != WIM_VERSION_SOLID) {
        g_last_error = ERROR_NOT_SUPPORTED;
        return ERROR_NOT_SUPPORTED;
    }

    comp_flags = encode_compression_flags(comp_type);
    if (comp_flags == 0xFFFFFFFFu) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    if (comp_type != WIM_COMPRESS_NONE) {
        if (comp_size == 0u) {
            comp_size = (comp_type == WIM_COMPRESS_LZMS)
                      ? WIM_CHUNK_SIZE_LZMS_DEFAULT
                      : WIM_CHUNK_SIZE_LZX_DEFAULT;
        }
        if (comp_size < 4096u || comp_size > 16777216u || !is_power_of_two_u32(comp_size)) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return ERROR_INVALID_PARAMETER;
        }
    }

    if (total_parts == 0u || part_number == 0u || part_number > total_parts) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (boot_index > image_count) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    wim_memset(&hdr, 0, sizeof(hdr));
    hdr.cb_size = WIM_HEADER_SIZE;
    hdr.version = version;
    hdr.flags = (extra_flags & ~FLAG_HEADER_COMPRESS_MASK & ~FLAG_HEADER_COMPRESSION) | comp_flags;
    hdr.compression_size = comp_size;
    if (guid_ptr) {
        wim_memcpy(hdr.guid, guid_ptr, WIM_GUID_SIZE);
    }
    hdr.part_number = part_number;
    hdr.total_parts = total_parts;
    hdr.image_count = image_count;
    hdr.boot_index = boot_index;

    pack_header_bytes(&hdr, out_buf);
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/*
 * Sets one of the four RESHDR_DISK_SHORT slots in a packed 208-byte WIM header:
 *   slot 0 = rhOffsetTable (offset 0x30)
 *   slot 1 = rhXmlData     (offset 0x48)
 *   slot 2 = rhBootMetadata (offset 0x60)
 *   slot 3 = rhIntegrity   (offset 0x7C)
 */
WASM_EXPORT DWORD WIM_HeaderSetResHdr(
    BYTE *hdr_buf,
    DWORD hdr_len,
    DWORD slot,
    BYTE flags,
    ULONGLONG size_on_disk,
    ULONGLONG offset,
    ULONGLONG original_size
) {
    DWORD pos;
    WIM_RESHDR rh;

    if (!hdr_buf || hdr_len < WIM_HEADER_SIZE) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    if (size_on_disk > 0x00FFFFFFFFFFFFFFULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    switch (slot) {
    case 0u: pos = 0x30u; break;
    case 1u: pos = 0x48u; break;
    case 2u: pos = 0x60u; break;
    case 3u: pos = 0x7Cu; break;
    default:
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    rh.size_on_disk = size_on_disk;
    rh.flags = flags;
    rh.offset = offset;
    rh.original_size = original_size;
    pack_reshdr(&rh, hdr_buf + pos);
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD WIM_HeaderGetResHdr(
    const BYTE *hdr_buf,
    DWORD hdr_len,
    DWORD slot,
    BYTE *out_rh24,
    DWORD out_len
) {
    DWORD pos;
    if (!hdr_buf || hdr_len < WIM_HEADER_SIZE || !out_rh24 || out_len < WIM_RESHDR_SIZE) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    switch (slot) {
    case 0u: pos = 0x30u; break;
    case 1u: pos = 0x48u; break;
    case 2u: pos = 0x60u; break;
    case 3u: pos = 0x7Cu; break;
    default:
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    wim_memcpy(out_rh24, hdr_buf + pos, WIM_RESHDR_SIZE);
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* ---- Exported RESHDR_DISK_SHORT & 50-byte lookup-entry functions ---- */

WASM_EXPORT DWORD WIM_PackResHdr(
    BYTE *out_buf,
    DWORD out_len,
    BYTE flags,
    ULONGLONG size_on_disk,
    ULONGLONG offset,
    ULONGLONG original_size
) {
    WIM_RESHDR rh;
    if (!out_buf || out_len < WIM_RESHDR_SIZE) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    if (size_on_disk > 0x00FFFFFFFFFFFFFFULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    rh.flags = flags;
    rh.size_on_disk = size_on_disk;
    rh.offset = offset;
    rh.original_size = original_size;
    pack_reshdr(&rh, out_buf);
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/*
 * Unpacks a 24-byte RESHDR_DISK_SHORT into a 32-byte struct:
 *   [0..7]   size_on_disk (u64, low 56 bits)
 *   [8..15]  offset (u64)
 *   [16..23] original_size (u64)
 *   [24]     flags (u8)
 *   [25..31] reserved (0)
 */
WASM_EXPORT DWORD WIM_ParseResHdr(const BYTE *buf, DWORD len, BYTE *out32, DWORD out_len) {
    WIM_RESHDR rh;
    if (!buf || len < WIM_RESHDR_SIZE || !out32 || out_len < 32u) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    parse_reshdr(buf, &rh);
    wim_memset(out32, 0, 32);
    write_le64(out32 + 0, rh.size_on_disk);
    write_le64(out32 + 8, rh.offset);
    write_le64(out32 + 16, rh.original_size);
    out32[24] = rh.flags;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD WIM_PackLookupEntry(
    BYTE *out_buf,
    DWORD out_len,
    BYTE flags,
    ULONGLONG size_on_disk,
    ULONGLONG offset,
    ULONGLONG original_size,
    WORD part_number,
    DWORD ref_count,
    const BYTE *hash20
) {
    WIM_RESHDR rh;
    if (!out_buf || out_len < WIM_LOOKUP_ENTRY_SIZE) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    if (size_on_disk > 0x00FFFFFFFFFFFFFFULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    rh.flags = flags;
    rh.size_on_disk = size_on_disk;
    rh.offset = offset;
    rh.original_size = original_size;
    pack_reshdr(&rh, out_buf);
    write_le16(out_buf + 24, part_number);
    write_le32(out_buf + 26, ref_count);
    if (hash20) {
        wim_memcpy(out_buf + 30, hash20, WIM_SHA1_SIZE);
    } else {
        wim_memset(out_buf + 30, 0, WIM_SHA1_SIZE);
    }
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/*
 * Unpacks a 50-byte MS-WIM lookup/offset-table entry into a 56-byte struct:
 *   [0..7]   size_on_disk (u64)
 *   [8..15]  offset (u64)
 *   [16..23] original_size (u64)
 *   [24]     flags (u8)
 *   [25]     pad (0)
 *   [26..27] part_number (u16)
 *   [28..31] ref_count (u32)
 *   [32..51] sha1 hash (20 bytes)
 *   [52..55] reserved (0)
 */
WASM_EXPORT DWORD WIM_ParseLookupEntry(const BYTE *buf, DWORD len, BYTE *out56, DWORD out_len) {
    WIM_RESHDR rh;
    if (!buf || len < WIM_LOOKUP_ENTRY_SIZE || !out56 || out_len < 56u) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    parse_reshdr(buf, &rh);
    wim_memset(out56, 0, 56);
    write_le64(out56 + 0, rh.size_on_disk);
    write_le64(out56 + 8, rh.offset);
    write_le64(out56 + 16, rh.original_size);
    out56[24] = rh.flags;
    write_le16(out56 + 26, read_le16(buf + 24));
    write_le32(out56 + 28, read_le32(buf + 26));
    wim_memcpy(out56 + 32, buf + 30, WIM_SHA1_SIZE);
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* ---- Exported DIRENTRY & STREAMENTRY fixed header parsers ---- */

/*
 * Parses the 102-byte MS-WIM DIRENTRY fixed header (or returns end-of-dir if
 * liLength == 0). Writes a 104-byte summary:
 *   [0..7]   liLength (total aligned entry length; 0 means terminator)
 *   [8..11]  dwAttributes
 *   [12..15] dwSecurityId
 *   [16..23] liSubdirOffset
 *   [24..31] liCreationTime
 *   [32..39] liLastAccessTime
 *   [40..47] liLastWriteTime
 *   [48..67] bHash (20 bytes SHA-1)
 *   [68..71] dwReparseTag (at offset 0x58)
 *   [72..79] liHardLink (at offset 0x58)
 *   [80..81] wStreams (u16)
 *   [82..83] wShortNameLength (u16, bytes)
 *   [84..85] wFileNameLength (u16, bytes)
 *   [86..87] reserved (0)
 *   [88..91] name_offset (102 if wFileNameLength > 0, else 0)
 *   [92..95] is_directory (1 if FILE_ATTRIBUTE_DIRECTORY bit 0x10 set)
 *   [96..103] next_entry_offset (liLength if valid)
 */
WASM_EXPORT DWORD WIM_ParseDirEntry(const BYTE *buf, DWORD len, BYTE *out104, DWORD out_len) {
    ULONGLONG entry_len;
    DWORD attrs;
    WORD streams, short_len, name_len;

    if (!buf || len < 8u || !out104 || out_len < 104u) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }

    wim_memset(out104, 0, 104);
    entry_len = read_le64(buf + 0x00);
    if (entry_len == 0ULL) {
        g_last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }

    if (len < WIM_DIRENTRY_FIXED_SIZE || entry_len < WIM_DIRENTRY_FIXED_SIZE ||
        (entry_len & 7ULL) != 0ULL) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }

    attrs = read_le32(buf + 0x08);
    streams = read_le16(buf + 0x60);
    short_len = read_le16(buf + 0x62);
    name_len = read_le16(buf + 0x64);

    if ((ULONGLONG)WIM_DIRENTRY_FIXED_SIZE + (ULONGLONG)name_len + (ULONGLONG)short_len > entry_len) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }

    write_le64(out104 + 0, entry_len);
    write_le32(out104 + 8, attrs);
    write_le32(out104 + 12, read_le32(buf + 0x0C));
    write_le64(out104 + 16, read_le64(buf + 0x10));
    write_le64(out104 + 24, read_le64(buf + 0x28));
    write_le64(out104 + 32, read_le64(buf + 0x30));
    write_le64(out104 + 40, read_le64(buf + 0x38));
    wim_memcpy(out104 + 48, buf + 0x40, WIM_SHA1_SIZE);
    write_le32(out104 + 68, read_le32(buf + 0x58));
    write_le64(out104 + 72, read_le64(buf + 0x58));
    write_le16(out104 + 80, streams);
    write_le16(out104 + 82, short_len);
    write_le16(out104 + 84, name_len);
    write_le32(out104 + 88, name_len > 0u ? WIM_DIRENTRY_FIXED_SIZE : 0u);
    write_le32(out104 + 92, (attrs & 0x10u) ? 1u : 0u);
    write_le64(out104 + 96, entry_len);

    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/*
 * Parses the 38-byte MS-WIM STREAMENTRY fixed header. Writes 40 bytes:
 *   [0..7]   liLength
 *   [8..27]  bHash (20 bytes SHA-1)
 *   [28..29] wStreamNameLength (bytes)
 *   [30..31] reserved
 *   [32..35] name_offset (38 if wStreamNameLength > 0, else 0)
 *   [36..39] reserved
 */
WASM_EXPORT DWORD WIM_ParseStreamEntry(const BYTE *buf, DWORD len, BYTE *out40, DWORD out_len) {
    ULONGLONG entry_len;
    WORD name_len;

    if (!buf || len < WIM_STREAMENTRY_FIXED_SIZE || !out40 || out_len < 40u) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }

    entry_len = read_le64(buf + 0x00);
    if (entry_len < WIM_STREAMENTRY_FIXED_SIZE || (entry_len & 7ULL) != 0ULL) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    name_len = read_le16(buf + 0x24);
    if ((ULONGLONG)WIM_STREAMENTRY_FIXED_SIZE + (ULONGLONG)name_len > entry_len) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }

    wim_memset(out40, 0, 40);
    write_le64(out40 + 0, entry_len);
    wim_memcpy(out40 + 8, buf + 0x10, WIM_SHA1_SIZE);
    write_le16(out40 + 28, name_len);
    write_le32(out40 + 32, name_len > 0u ? WIM_STREAMENTRY_FIXED_SIZE : 0u);

    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* ---- Exported chunk offset table framing (MS-WIM 2.2.7) ---- */

WASM_EXPORT DWORD WIM_ChunkTableCount(ULONGLONG original_size, DWORD chunk_size) {
    if (original_size == 0ULL || chunk_size == 0u) {
        return 0u;
    }
    return (DWORD)((original_size + (ULONGLONG)chunk_size - 1ULL) / (ULONGLONG)chunk_size);
}

WASM_EXPORT DWORD WIM_ChunkTableEntryWidth(ULONGLONG original_size) {
    return (original_size < WIM_CHUNK_TABLE_64_THRESHOLD) ? 4u : 8u;
}

WASM_EXPORT DWORD WIM_ChunkTableByteSize(ULONGLONG original_size, DWORD chunk_size) {
    DWORD num_chunks = WIM_ChunkTableCount(original_size, chunk_size);
    if (num_chunks <= 1u) {
        return 0u;
    }
    return (num_chunks - 1u) * WIM_ChunkTableEntryWidth(original_size);
}

/*
 * Resolves the compressed stream range for chunk_index within a compressed WIM
 * resource (table starts at table_buf[0]). Writes 24 bytes into out24:
 *   [0..7]   chunk_offset_from_resource_start (u64)
 *   [8..15]  chunk_compressed_size (u64)
 *   [16..19] chunk_uncompressed_size (u32)
 *   [20..23] is_uncompressed (1 if stored raw, 0 if compressed)
 */
WASM_EXPORT DWORD WIM_ResolveChunkRange(
    const BYTE *table_buf,
    DWORD table_len,
    ULONGLONG original_size,
    ULONGLONG compressed_size,
    DWORD chunk_size,
    DWORD chunk_index,
    BYTE *out24,
    DWORD out_len
) {
    DWORD num_chunks;
    DWORD width;
    DWORD num_entries;
    ULONGLONG table_bytes;
    ULONGLONG data_size;
    ULONGLONG rel_start;
    ULONGLONG rel_end;
    DWORD uncomp_size;
    ULONGLONG rem;

    if (!out24 || out_len < 24u || chunk_size == 0u || original_size == 0ULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    num_chunks = WIM_ChunkTableCount(original_size, chunk_size);
    if (chunk_index >= num_chunks) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    width = WIM_ChunkTableEntryWidth(original_size);
    num_entries = (num_chunks > 1u) ? (num_chunks - 1u) : 0u;
    table_bytes = (ULONGLONG)num_entries * (ULONGLONG)width;

    if (table_bytes > compressed_size || (num_entries > 0u && (!table_buf || (ULONGLONG)table_len < table_bytes))) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }

    data_size = compressed_size - table_bytes;

    if (chunk_index == 0u) {
        rel_start = 0ULL;
    } else {
        const BYTE *ep = table_buf + (chunk_index - 1u) * width;
        rel_start = (width == 4u) ? (ULONGLONG)read_le32(ep) : read_le64(ep);
    }

    if (chunk_index + 1u == num_chunks) {
        rel_end = data_size;
    } else {
        const BYTE *ep = table_buf + chunk_index * width;
        rel_end = (width == 4u) ? (ULONGLONG)read_le32(ep) : read_le64(ep);
    }

    if (rel_start > rel_end || rel_end > data_size) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }

    rem = original_size - (ULONGLONG)chunk_index * (ULONGLONG)chunk_size;
    uncomp_size = (rem < (ULONGLONG)chunk_size) ? (DWORD)rem : chunk_size;

    write_le64(out24 + 0, table_bytes + rel_start);
    write_le64(out24 + 8, rel_end - rel_start);
    write_le32(out24 + 16, uncomp_size);
    write_le32(out24 + 20, ((rel_end - rel_start) == (ULONGLONG)uncomp_size) ? 1u : 0u);

    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* ---- Exported Integrity Table & Security Data header parsers ---- */

/*
 * Parses the 12-byte MS-WIM integrity table header and validates total size:
 *   out12: [0] cb_size, [4] num_elements, [8] chunk_size
 */
WASM_EXPORT DWORD WIM_ParseIntegrityHeader(const BYTE *buf, DWORD len, BYTE *out12, DWORD out_len) {
    DWORD cb_size, num_elems, chunk_size;
    ULONGLONG expected;

    if (!buf || len < WIM_INTEGRITY_FIXED_SIZE || !out12 || out_len < 12u) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }

    cb_size = read_le32(buf + 0);
    num_elems = read_le32(buf + 4);
    chunk_size = read_le32(buf + 8);
    expected = (ULONGLONG)WIM_INTEGRITY_FIXED_SIZE + (ULONGLONG)num_elems * (ULONGLONG)WIM_SHA1_SIZE;

    if (cb_size < WIM_INTEGRITY_FIXED_SIZE || (ULONGLONG)cb_size < expected || chunk_size == 0u) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }

    write_le32(out12 + 0, cb_size);
    write_le32(out12 + 4, num_elems);
    write_le32(out12 + 8, chunk_size);
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD WIM_ParseSecurityHeader(const BYTE *buf, DWORD len, BYTE *out8, DWORD out_len) {
    DWORD total_len, num_entries;
    ULONGLONG min_len;

    if (!buf || len < WIM_SECURITY_FIXED_SIZE || !out8 || out_len < 8u) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }

    total_len = read_le32(buf + 0);
    num_entries = read_le32(buf + 4);
    min_len = (ULONGLONG)WIM_SECURITY_FIXED_SIZE + (ULONGLONG)num_entries * 8ULL;

    if ((ULONGLONG)total_len < min_len || (total_len & 7u) != 0u) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }

    write_le32(out8 + 0, total_len);
    write_le32(out8 + 4, num_entries);
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* ---- Exported UTF-16LE XML framing helpers (MS-WIM 2.2.8) ---- */

INTERNAL BOOL xml_match_ascii_u16(const BYTE *buf, DWORD byte_pos, DWORD byte_len, const char *ascii) {
    DWORD i = 0;
    while (ascii[i] != '\0') {
        DWORD p = byte_pos + i * 2u;
        if (p + 1u >= byte_len) {
            return FALSE;
        }
        if (buf[p] != (BYTE)ascii[i] || buf[p + 1u] != 0u) {
            return FALSE;
        }
        i++;
    }
    return TRUE;
}

INTERNAL DWORD ascii_len(const char *s) {
    DWORD n = 0;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

/*
 * Counts <IMAGE ...> elements in a UTF-16LE WIM XML metadata buffer.
 * Accepts optional leading UTF-16LE BOM (FF FE).
 */
WASM_EXPORT DWORD WIM_XmlCountImages(const BYTE *xml_buf, DWORD xml_len) {
    DWORD pos = 0;
    DWORD count = 0;

    if (!xml_buf || xml_len < 12u) {
        return 0u;
    }
    if (xml_buf[0] == 0xFFu && xml_buf[1] == 0xFEu) {
        pos = 2u;
    }
    /* Ensure aligned to 2 bytes */
    while (pos + 14u <= xml_len) {
        if (xml_match_ascii_u16(xml_buf, pos, xml_len, "<IMAGE")) {
            BYTE next_lo = xml_buf[pos + 12u];
            BYTE next_hi = xml_buf[pos + 13u];
            if (next_hi == 0u && (next_lo == ' ' || next_lo == '>' || next_lo == '\t' ||
                                  next_lo == '\r' || next_lo == '\n' || next_lo == '/')) {
                count++;
                pos += 12u;
                continue;
            }
        }
        pos += 2u;
    }
    return count;
}

/*
 * Extracts the UTF-16LE value of an XML tag (e.g. "NAME", "TOTALBYTES",
 * "DIRCOUNT", "FILECOUNT", "DESCRIPTION", "FLAGS") for the 1-based image_index.
 * If image_index == 0, searches the whole XML buffer (for <TOTALBYTES>).
 * Writes ASCII-narrowed bytes (replacing non-ASCII code units with '?') into
 * out_ascii and returns the byte length copied (excluding null terminator).
 */
WASM_EXPORT DWORD WIM_XmlGetTagValue(
    const BYTE *xml_buf,
    DWORD xml_len,
    DWORD image_index,
    const BYTE *tag_ascii,
    DWORD tag_len,
    BYTE *out_ascii,
    DWORD out_cap
) {
    DWORD pos = 0;
    DWORD cur_img = 0;
    DWORD img_start = 0;
    DWORD img_end = xml_len;
    DWORD i;
    DWORD written = 0;

    if (!xml_buf || xml_len < 4u || !tag_ascii || tag_len == 0u || !out_ascii || out_cap == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }

    if (xml_buf[0] == 0xFFu && xml_buf[1] == 0xFEu) {
        pos = 2u;
    }

    if (image_index > 0u) {
        BOOL found_start = FALSE;
        while (pos + 14u <= xml_len) {
            if (xml_match_ascii_u16(xml_buf, pos, xml_len, "<IMAGE")) {
                BYTE next_lo = xml_buf[pos + 12u];
                BYTE next_hi = xml_buf[pos + 13u];
                if (next_hi == 0u && (next_lo == ' ' || next_lo == '>' || next_lo == '\t' ||
                                      next_lo == '\r' || next_lo == '\n')) {
                    cur_img++;
                    if (cur_img == image_index) {
                        img_start = pos;
                        found_start = TRUE;
                        pos += 12u;
                        break;
                    }
                }
            }
            pos += 2u;
        }
        if (!found_start) {
            g_last_error = ERROR_NOT_FOUND;
            return 0u;
        }
        /* Find matching </IMAGE> */
        while (pos + 16u <= xml_len) {
            if (xml_match_ascii_u16(xml_buf, pos, xml_len, "</IMAGE>")) {
                img_end = pos;
                break;
            }
            pos += 2u;
        }
        pos = img_start;
    }

    /* Search for <TAG> ... </TAG> within [pos, img_end) */
    while (pos + (tag_len + 2u) * 2u <= img_end) {
        if (xml_buf[pos] == '<' && xml_buf[pos + 1u] == 0u) {
            BOOL match = TRUE;
            for (i = 0; i < tag_len; i++) {
                DWORD p = pos + (1u + i) * 2u;
                if (p + 1u >= img_end || xml_buf[p] != tag_ascii[i] || xml_buf[p + 1u] != 0u) {
                    match = FALSE;
                    break;
                }
            }
            if (match) {
                DWORD gt_pos = pos + (1u + tag_len) * 2u;
                if (gt_pos + 1u < img_end && xml_buf[gt_pos] == '>' && xml_buf[gt_pos + 1u] == 0u) {
                    DWORD val_pos = gt_pos + 2u;
                    while (val_pos + 1u < img_end) {
                        /* Stop at </TAG> */
                        if (xml_buf[val_pos] == '<' && xml_buf[val_pos + 1u] == 0u &&
                            val_pos + (2u + tag_len) * 2u <= img_end &&
                            xml_buf[val_pos + 2u] == '/' && xml_buf[val_pos + 3u] == 0u) {
                            BOOL close_match = TRUE;
                            for (i = 0; i < tag_len; i++) {
                                DWORD cp = val_pos + (2u + i) * 2u;
                                if (xml_buf[cp] != tag_ascii[i] || xml_buf[cp + 1u] != 0u) {
                                    close_match = FALSE;
                                    break;
                                }
                            }
                            if (close_match) {
                                break;
                            }
                        }
                        if (written + 1u < out_cap) {
                            WORD ch = read_le16(xml_buf + val_pos);
                            out_ascii[written++] = (ch < 128u) ? (BYTE)ch : (BYTE)'?';
                        }
                        val_pos += 2u;
                    }
                    out_ascii[written] = 0u;
                    g_last_error = ERROR_SUCCESS;
                    return written;
                }
            }
        }
        pos += 2u;
    }

    (void)ascii_len;
    g_last_error = ERROR_NOT_FOUND;
    return 0u;
}

/* ---- Exported Handle Pool API (wimgapi.h semantics) ---- */

WASM_EXPORT HANDLE WIMCreateFile(const BYTE *header_buf, DWORD header_len) {
    UINT i;
    DWORD comp_type = 0;
    WIM_HEADER hdr;
    DWORD err;

    err = parse_and_validate_header(header_buf, header_len, &hdr, &comp_type);
    if (err != ERROR_SUCCESS) {
        g_last_error = err;
        return 0u;
    }

    for (i = 0; i < WIM_MAX_HANDLES; i++) {
        if (!g_handles[i].in_use) {
            wim_memset(&g_handles[i], 0, sizeof(g_handles[i]));
            g_handles[i].in_use = TRUE;
            g_handles[i].header = hdr;
            g_handles[i].compression_type = comp_type;
            g_handles[i].resource_count = 0u;
            g_last_error = ERROR_SUCCESS;
            return (HANDLE)(i + 1u);
        }
    }

    g_last_error = ERROR_TOO_MANY_OPEN_FILES;
    return 0u;
}

WASM_EXPORT BOOL WIMCloseHandle(HANDLE h) {
    WIM_HANDLE_SLOT *slot = get_slot(h);
    if (!slot) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    wim_memset(slot, 0, sizeof(*slot));
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT DWORD WIMGetImageCount(HANDLE h) {
    WIM_HANDLE_SLOT *slot = get_slot(h);
    if (!slot) {
        g_last_error = ERROR_INVALID_HANDLE;
        return 0u;
    }
    g_last_error = ERROR_SUCCESS;
    return slot->header.image_count;
}

/*
 * Writes a 40-byte serialized WIM_INFO structure into out_buf:
 *   [0..15]  GUID
 *   [16..19] ImageCount (u32)
 *   [20..23] CompressionType (u32, WIM_COMPRESS_*)
 *   [24..25] PartNumber (u16)
 *   [26..27] TotalParts (u16)
 *   [28..31] BootIndex (u32)
 *   [32..35] WimFlags (u32)
 *   [36..39] WimAttributes (u32, WIM_ATTRIBUTE_*)
 */
WASM_EXPORT BOOL WIMGetAttributes(HANDLE h, BYTE *out_buf, DWORD out_len) {
    WIM_HANDLE_SLOT *slot = get_slot(h);
    if (!slot) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (!out_buf || out_len < WIM_INFO_SERIALIZED_SIZE) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }

    wim_memcpy(out_buf + 0, slot->header.guid, WIM_GUID_SIZE);
    write_le32(out_buf + 16, slot->header.image_count);
    write_le32(out_buf + 20, slot->compression_type);
    write_le16(out_buf + 24, slot->header.part_number);
    write_le16(out_buf + 26, slot->header.total_parts);
    write_le32(out_buf + 28, slot->header.boot_index);
    write_le32(out_buf + 32, slot->header.flags);
    write_le32(out_buf + 36, compute_attribute_flags(slot->header.flags));

    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WIMSetBootImage(HANDLE h, DWORD image_index) {
    WIM_HANDLE_SLOT *slot = get_slot(h);
    if (!slot) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (image_index > slot->header.image_count) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    slot->header.boot_index = image_index;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WIMGetHeader(HANDLE h, BYTE *out_buf, DWORD out_len) {
    WIM_HANDLE_SLOT *slot = get_slot(h);
    if (!slot) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (!out_buf || out_len < WIM_HEADER_SIZE) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    pack_header_bytes(&slot->header, out_buf);
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/*
 * Loads 50-byte MS-WIM lookup/offset-table entries into the handle's static
 * resource table. Returns the number of entries loaded (0 on error).
 */
WASM_EXPORT DWORD WIMLoadOffsetTable(HANDLE h, const BYTE *table_buf, DWORD table_len) {
    WIM_HANDLE_SLOT *slot = get_slot(h);
    DWORD count;
    DWORD i;

    if (!slot) {
        g_last_error = ERROR_INVALID_HANDLE;
        return 0u;
    }
    if (!table_buf || table_len == 0u || (table_len % WIM_LOOKUP_ENTRY_SIZE) != 0u) {
        g_last_error = ERROR_INVALID_DATA;
        return 0u;
    }

    count = table_len / WIM_LOOKUP_ENTRY_SIZE;
    if (count > WIM_MAX_RESOURCES_PER_HANDLE) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }

    for (i = 0; i < count; i++) {
        const BYTE *ep = table_buf + i * WIM_LOOKUP_ENTRY_SIZE;
        parse_reshdr(ep, &slot->resources[i].rh);
        slot->resources[i].part_number = read_le16(ep + 24);
        slot->resources[i].ref_count = read_le32(ep + 26);
        wim_memcpy(slot->resources[i].hash, ep + 30, WIM_SHA1_SIZE);
    }
    slot->resource_count = count;
    g_last_error = ERROR_SUCCESS;
    return count;
}

WASM_EXPORT DWORD WIMGetResourceCount(HANDLE h) {
    WIM_HANDLE_SLOT *slot = get_slot(h);
    if (!slot) {
        g_last_error = ERROR_INVALID_HANDLE;
        return 0u;
    }
    g_last_error = ERROR_SUCCESS;
    return slot->resource_count;
}

/*
 * Writes a 56-byte unpacked lookup entry (same layout as WIM_ParseLookupEntry)
 * for resource index 0..resource_count-1.
 */
WASM_EXPORT BOOL WIMGetResourceInfo(HANDLE h, DWORD index, BYTE *out56, DWORD out_len) {
    WIM_HANDLE_SLOT *slot = get_slot(h);
    const WIM_LOOKUP_ENTRY *ent;

    if (!slot) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (index >= slot->resource_count) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!out56 || out_len < 56u) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }

    ent = &slot->resources[index];
    wim_memset(out56, 0, 56);
    write_le64(out56 + 0, ent->rh.size_on_disk);
    write_le64(out56 + 8, ent->rh.offset);
    write_le64(out56 + 16, ent->rh.original_size);
    out56[24] = ent->rh.flags;
    write_le16(out56 + 26, ent->part_number);
    write_le32(out56 + 28, ent->ref_count);
    wim_memcpy(out56 + 32, ent->hash, WIM_SHA1_SIZE);

    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/*
 * Linear lookup of a 20-byte SHA-1 hash in the handle's loaded offset table.
 * Returns the 0-based index, or 0xFFFFFFFFu if not found.
 */
WASM_EXPORT DWORD WIMFindResourceByHash(HANDLE h, const BYTE *hash20) {
    WIM_HANDLE_SLOT *slot = get_slot(h);
    DWORD i;

    if (!slot) {
        g_last_error = ERROR_INVALID_HANDLE;
        return 0xFFFFFFFFu;
    }
    if (!hash20) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0xFFFFFFFFu;
    }

    for (i = 0; i < slot->resource_count; i++) {
        if (wim_memeq(slot->resources[i].hash, hash20, WIM_SHA1_SIZE)) {
            g_last_error = ERROR_SUCCESS;
            return i;
        }
    }

    g_last_error = ERROR_FILE_NOT_FOUND;
    return 0xFFFFFFFFu;
}
