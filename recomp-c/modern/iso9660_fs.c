/*
 * Standalone freestanding wasm32 ISO 9660 (ECMA-119), Joliet (UCS-2BE),
 * and El Torito bootable CD-ROM filesystem parser.
 *
 * Backing subsystems:
 *   - Virtual CD/DVD mounting and ISO image inspection
 *   - ECMA-119 Volume Descriptor scanner (sector 16+, "CD001")
 *   - Both-endian uint16 / uint32 (ECMA-119 7.2.3 / 7.3.3) validator
 *   - Primary Volume Descriptor (PVD) and Joliet SVD field parser
 *   - Directory Record walker with Joliet UCS-2BE to UTF-8 decode and ;1 strip
 *   - El Torito Boot Record and Boot Catalog validation/initial entry parser
 *
 * Specification origins:
 *   - ECMA-119 (ISO 9660:1988) Volume and File Structure of CD-ROM
 *   - Microsoft Joliet Specification (UCS-2BE escape sequences %/@, %/C, %/E)
 *   - El Torito Bootable CD-ROM Format Specification v1.0
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - All large buffers are static (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters and buffers use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (unsigned BYTE for 8-bit JS wasm ABI safety) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  INT32;

/* ---- Constants ---- */

#define ISO_MODULE_VERSION      0x00010000u

#define ISO_SECTOR_SIZE         2048u
#define ISO_VD_START_SECTOR     16u
#define ISO_VD_MAX_SCAN         32u

#define ISO_VD_BOOT_RECORD      0u
#define ISO_VD_PRIMARY          1u
#define ISO_VD_SUPPLEMENTARY    2u
#define ISO_VD_PARTITION        3u
#define ISO_VD_TERMINATOR       255u

#define ISO_FLAG_HIDDEN         0x01u
#define ISO_FLAG_DIRECTORY      0x02u
#define ISO_FLAG_ASSOCIATED     0x04u
#define ISO_FLAG_RECORD         0x08u
#define ISO_FLAG_PROTECTION     0x10u
#define ISO_FLAG_MULTI_EXTENT   0x80u

#define ISO_EL_TORITO_BOOTABLE  0x88u
#define ISO_EL_TORITO_SIG_LEN   23u /* "EL TORITO SPECIFICATION" */

#define ISO_IN_BUF_CAP          (256u * 1024u)
#define ISO_OUT_BUF_CAP         (16u * 1024u)
#define ISO_MAX_DIR_ENTRIES     256u
#define ISO_NAME_POOL_CAP       (32u * 1024u)
#define ISO_MAX_PATH_ENTRIES    128u
#define ISO_PATH_NAME_POOL_CAP  (16u * 1024u)

/* ---- Status / error codes ---- */

#define ISO_OK                   0
#define ISO_ERR_NULL            -1
#define ISO_ERR_BOUNDS          -2
#define ISO_ERR_BAD_SIG         -3
#define ISO_ERR_BAD_TYPE        -4
#define ISO_ERR_BAD_VERSION     -5
#define ISO_ERR_BOTH_ENDIAN     -6
#define ISO_ERR_NO_PVD          -7
#define ISO_ERR_NO_EL_TORITO    -8
#define ISO_ERR_BAD_CHECKSUM    -9
#define ISO_ERR_BAD_RECORD      -10
#define ISO_ERR_FULL            -11
#define ISO_ERR_NOT_FOUND       -12

/* ---- Parsed structures ---- */

typedef struct IsoDateTime {
    WORD  year;       /* e.g. 2026 (1900 + byte[0]), 0 if unset */
    BYTE  month;
    BYTE  day;
    BYTE  hour;
    BYTE  minute;
    BYTE  second;
    INT32 gmt_offset; /* signed 15-minute intervals from GMT */
    BYTE  valid;
} IsoDateTime;

typedef struct IsoDirEntry {
    DWORD       extent_lba;
    DWORD       data_length;
    BYTE        ext_attr_len;
    BYTE        file_flags;
    BYTE        file_unit_size;
    BYTE        interleave_gap;
    WORD        volume_seq_num;
    BYTE        is_dir;
    BYTE        is_hidden;
    BYTE        is_dot;
    BYTE        is_dotdot;
    BYTE        both_endian_ok;
    IsoDateTime mtime;
    DWORD       name_offset; /* offset into g_name_pool */
    WORD        name_len;    /* UTF-8 byte length (without NUL) */
} IsoDirEntry;

typedef struct IsoPathEntry {
    DWORD dir_extent_lba;
    WORD  parent_dir_index; /* 1-based ECMA-119 parent number */
    BYTE  ext_attr_len;
    DWORD name_offset; /* offset into g_path_name_pool */
    WORD  name_len;
} IsoPathEntry;

typedef struct IsoVolumeInfo {
    BYTE  valid;
    BYTE  is_joliet;
    BYTE  joliet_level; /* 0 = none, 1 = %/@, 2 = %/C, 3 = %/E */
    BYTE  file_struct_version;
    DWORD volume_space_size;
    WORD  volume_set_size;
    WORD  volume_seq_num;
    WORD  logical_block_size;
    DWORD path_table_size;
    DWORD type_l_path_table;
    DWORD opt_type_l_path_table;
    DWORD type_m_path_table;
    DWORD opt_type_m_path_table;
    DWORD root_extent_lba;
    DWORD root_data_length;
    BYTE  root_flags;
    IsoDateTime root_mtime;
    BYTE  system_id[33];
    BYTE  volume_id[97]; /* up to 32 bytes ASCII or 16 UCS-2 chars -> <=48 bytes UTF-8 */
    BYTE  volume_set_id[129];
    BYTE  publisher_id[129];
    BYTE  preparer_id[129];
    BYTE  application_id[129];
    DWORD mismatch_count;
} IsoVolumeInfo;

typedef struct IsoScanState {
    BYTE  valid;
    DWORD sectors_scanned;
    DWORD vd_count;
    DWORD boot_record_count;
    DWORD pvd_count;
    DWORD svd_count;
    DWORD partition_vd_count;
    BYTE  has_terminator;
    INT32 boot_record_sector;
    INT32 pvd_sector;
    INT32 joliet_svd_sector;
    INT32 terminator_sector;
    BYTE  joliet_level;
} IsoScanState;

typedef struct IsoElToritoState {
    BYTE  br_valid;
    DWORD boot_catalog_lba;
    BYTE  boot_system_id[33];
    BYTE  catalog_valid;
    BYTE  val_header_id;
    BYTE  platform_id;
    BYTE  id_string[25];
    WORD  checksum;
    BYTE  checksum_ok;
    BYTE  key_55;
    BYTE  key_aa;
    BYTE  boot_indicator;
    BYTE  boot_media_type;
    WORD  load_segment;
    WORD  effective_load_segment; /* 0x07C0 when load_segment == 0 */
    BYTE  system_type;
    WORD  sector_count;
    DWORD load_rba;
    BYTE  selection_criteria;
    BYTE  is_bootable;
} IsoElToritoState;

/* ---- Static state & buffers (no stack overflow, no malloc) ---- */

static BYTE g_in_buf[ISO_IN_BUF_CAP];
static BYTE g_out_buf[ISO_OUT_BUF_CAP];

static IsoScanState     g_scan;
static IsoVolumeInfo    g_pvd;
static IsoVolumeInfo    g_svd;
static IsoElToritoState g_eltorito;

static IsoDirEntry  g_dir_entries[ISO_MAX_DIR_ENTRIES];
static DWORD        g_dir_count;
static DWORD        g_dir_mismatch_count;
static BYTE         g_name_pool[ISO_NAME_POOL_CAP];
static DWORD        g_name_pool_used;

static IsoPathEntry g_path_entries[ISO_MAX_PATH_ENTRIES];
static DWORD        g_path_count;
static BYTE         g_path_name_pool[ISO_PATH_NAME_POOL_CAP];
static DWORD        g_path_name_pool_used;

/* ---- Freestanding memory helpers (volatile to prevent builtin lowering) ---- */

INTERNAL void iso_memzero(void *dst, DWORD n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    for (DWORD i = 0; i < n; i++) {
        p[i] = 0;
    }
}

INTERNAL void iso_memcpy(void *dst, const void *src, DWORD n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const volatile BYTE *s = (const volatile BYTE *)src;
    for (DWORD i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL INT32 iso_streq_ascii(const BYTE *a, const char *b, DWORD n) {
    for (DWORD i = 0; i < n; i++) {
        if (a[i] != (BYTE)b[i]) return 0;
    }
    return 1;
}

INTERNAL BYTE iso_to_lower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') return (BYTE)(c + 32u);
    return c;
}

INTERNAL BYTE iso_is_digit(BYTE c) {
    return (BYTE)(c >= (BYTE)'0' && c <= (BYTE)'9');
}

INTERNAL DWORD iso_cstr_len(const BYTE *s, DWORD max_len) {
    DWORD n = 0;
    while (n < max_len && s[n] != 0) n++;
    return n;
}

INTERNAL INT32 iso_write_out_bytes(const BYTE *src, DWORD len) {
    if (len >= ISO_OUT_BUF_CAP) return ISO_ERR_FULL;
    iso_memcpy(g_out_buf, src, len);
    g_out_buf[len] = 0;
    return (INT32)len;
}

/* ---- Endian readers ---- */

INTERNAL WORD iso_u16_le(const BYTE *b) {
    return (WORD)((WORD)b[0] | ((WORD)b[1] << 8));
}

INTERNAL WORD iso_u16_be(const BYTE *b) {
    return (WORD)(((WORD)b[0] << 8) | (WORD)b[1]);
}

INTERNAL DWORD iso_u32_le(const BYTE *b) {
    return (DWORD)b[0]
         | ((DWORD)b[1] << 8)
         | ((DWORD)b[2] << 16)
         | ((DWORD)b[3] << 24);
}

INTERNAL DWORD iso_u32_be(const BYTE *b) {
    return ((DWORD)b[0] << 24)
         | ((DWORD)b[1] << 16)
         | ((DWORD)b[2] << 8)
         | (DWORD)b[3];
}

/* Both-endian readers with ECMA-119 7.2.3 / 7.3.3 mismatch check */
INTERNAL INT32 iso_u16_both_checked(const BYTE *b, WORD *out_val) {
    WORD le = iso_u16_le(b);
    WORD be = iso_u16_be(b + 2);
    *out_val = le;
    if (le != be) return ISO_ERR_BOTH_ENDIAN;
    return ISO_OK;
}

INTERNAL INT32 iso_u32_both_checked(const BYTE *b, DWORD *out_val) {
    DWORD le = iso_u32_le(b);
    DWORD be = iso_u32_be(b + 4);
    *out_val = le;
    if (le != be) return ISO_ERR_BOTH_ENDIAN;
    return ISO_OK;
}

/* ---- String & datetime decoders ---- */

INTERNAL DWORD iso_copy_trimmed_ascii(BYTE *dst, DWORD dst_cap, const BYTE *src, DWORD src_len) {
    DWORD end = src_len;
    while (end > 0 && (src[end - 1] == (BYTE)' ' || src[end - 1] == 0)) {
        end--;
    }
    if (end >= dst_cap) end = dst_cap - 1u;
    for (DWORD i = 0; i < end; i++) {
        dst[i] = src[i];
    }
    dst[end] = 0;
    return end;
}

INTERNAL DWORD iso_utf8_encode_cp(DWORD cp, BYTE *dst, DWORD pos, DWORD cap) {
    if (cp <= 0x7Fu) {
        if (pos + 1u > cap) return pos;
        dst[pos++] = (BYTE)cp;
    } else if (cp <= 0x7FFu) {
        if (pos + 2u > cap) return pos;
        dst[pos++] = (BYTE)(0xC0u | (cp >> 6));
        dst[pos++] = (BYTE)(0x80u | (cp & 0x3Fu));
    } else if (cp <= 0xFFFFu) {
        if (pos + 3u > cap) return pos;
        dst[pos++] = (BYTE)(0xE0u | (cp >> 12));
        dst[pos++] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
        dst[pos++] = (BYTE)(0x80u | (cp & 0x3Fu));
    } else if (cp <= 0x10FFFFu) {
        if (pos + 4u > cap) return pos;
        dst[pos++] = (BYTE)(0xF0u | (cp >> 18));
        dst[pos++] = (BYTE)(0x80u | ((cp >> 12) & 0x3Fu));
        dst[pos++] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
        dst[pos++] = (BYTE)(0x80u | (cp & 0x3Fu));
    }
    return pos;
}

/* Decode Joliet UCS-2BE (handles UTF-16BE surrogate pairs safely) to UTF-8 */
INTERNAL DWORD iso_decode_ucs2be_to_utf8(BYTE *dst, DWORD dst_cap, const BYTE *src, DWORD src_len) {
    if (dst_cap == 0) return 0;
    DWORD pos = 0;
    DWORD max_out = dst_cap - 1u;
    DWORD i = 0;
    while (i + 1u < src_len) {
        WORD u = iso_u16_be(src + i);
        i += 2u;
        DWORD cp = (DWORD)u;
        if (u >= 0xD800u && u <= 0xDBFFu && i + 1u < src_len) {
            WORD lo = iso_u16_be(src + i);
            if (lo >= 0xDC00u && lo <= 0xDFFFu) {
                cp = 0x10000u + ((((DWORD)(u - 0xD800u)) << 10) | (DWORD)(lo - 0xDC00u));
                i += 2u;
            } else {
                cp = 0xFFFDu;
            }
        } else if (u >= 0xDC00u && u <= 0xDFFFu) {
            cp = 0xFFFDu;
        }
        DWORD next_pos = iso_utf8_encode_cp(cp, dst, pos, max_out);
        if (next_pos == pos) break;
        pos = next_pos;
    }
    dst[pos] = 0;
    return pos;
}

INTERNAL DWORD iso_trim_utf8_spaces(BYTE *buf, DWORD len) {
    while (len > 0 && (buf[len - 1] == (BYTE)' ' || buf[len - 1] == 0)) {
        len--;
    }
    buf[len] = 0;
    return len;
}

/* Strip ISO 9660 ";<version>" suffix and (for plain ISO) trailing dot */
INTERNAL DWORD iso_strip_version_suffix(BYTE *buf, DWORD len, BYTE strip_trailing_dot) {
    if (len == 0) return 0;
    DWORD semi = len;
    for (DWORD i = len; i > 0; i--) {
        BYTE c = buf[i - 1u];
        if (c == (BYTE)';') {
            semi = i - 1u;
            break;
        }
        if (!iso_is_digit(c)) {
            break;
        }
    }
    if (semi < len && semi + 1u < len) {
        len = semi;
    }
    if (strip_trailing_dot && len > 0 && buf[len - 1u] == (BYTE)'.') {
        len--;
    }
    buf[len] = 0;
    return len;
}

INTERNAL void iso_parse_datetime(const BYTE *b, IsoDateTime *dt) {
    iso_memzero(dt, (DWORD)sizeof(*dt));
    if (b[0] == 0 && b[1] == 0 && b[2] == 0 && b[3] == 0 && b[4] == 0 && b[5] == 0) {
        return;
    }
    dt->year = (WORD)(1900u + (WORD)b[0]);
    dt->month = b[1];
    dt->day = b[2];
    dt->hour = b[3];
    dt->minute = b[4];
    dt->second = b[5];
    /* Signed 8-bit GMT offset in 15-minute increments */
    DWORD raw_gmt = (DWORD)b[6];
    dt->gmt_offset = (raw_gmt & 0x80u) ? (INT32)(raw_gmt | 0xFFFFFF00u) : (INT32)raw_gmt;
    dt->valid = 1;
}

INTERNAL BYTE iso_detect_joliet_level(const BYTE *esc) {
    if (esc[0] == 0x25u && esc[1] == 0x2Fu) {
        if (esc[2] == 0x40u) return 1u;
        if (esc[2] == 0x43u) return 2u;
        if (esc[2] == 0x45u) return 3u;
    }
    return 0u;
}

/* ---- Internal Volume Descriptor parser (PVD / SVD) ---- */

INTERNAL INT32 iso_parse_vd_common(const BYTE *vd, DWORD len, BYTE expected_type, IsoVolumeInfo *out) {
    if (!vd) return ISO_ERR_NULL;
    if (len < ISO_SECTOR_SIZE) return ISO_ERR_BOUNDS;
    if (!iso_streq_ascii(vd + 1, "CD001", 5)) return ISO_ERR_BAD_SIG;
    if (vd[0] != expected_type) return ISO_ERR_BAD_TYPE;
    if (vd[6] != 1u) return ISO_ERR_BAD_VERSION;

    iso_memzero(out, (DWORD)sizeof(*out));
    out->valid = 1;
    out->file_struct_version = vd[881];

    if (expected_type == ISO_VD_SUPPLEMENTARY) {
        BYTE lvl = iso_detect_joliet_level(vd + 88);
        out->joliet_level = lvl;
        out->is_joliet = (lvl != 0u) ? 1u : 0u;
    }

    if (out->is_joliet) {
        DWORD n;
        n = iso_decode_ucs2be_to_utf8(out->system_id, (DWORD)sizeof(out->system_id), vd + 8, 32);
        iso_trim_utf8_spaces(out->system_id, n);
        n = iso_decode_ucs2be_to_utf8(out->volume_id, (DWORD)sizeof(out->volume_id), vd + 40, 32);
        iso_trim_utf8_spaces(out->volume_id, n);
        n = iso_decode_ucs2be_to_utf8(out->volume_set_id, (DWORD)sizeof(out->volume_set_id), vd + 190, 128);
        iso_trim_utf8_spaces(out->volume_set_id, n);
        n = iso_decode_ucs2be_to_utf8(out->publisher_id, (DWORD)sizeof(out->publisher_id), vd + 318, 128);
        iso_trim_utf8_spaces(out->publisher_id, n);
        n = iso_decode_ucs2be_to_utf8(out->preparer_id, (DWORD)sizeof(out->preparer_id), vd + 446, 128);
        iso_trim_utf8_spaces(out->preparer_id, n);
        n = iso_decode_ucs2be_to_utf8(out->application_id, (DWORD)sizeof(out->application_id), vd + 574, 128);
        iso_trim_utf8_spaces(out->application_id, n);
    } else {
        iso_copy_trimmed_ascii(out->system_id, (DWORD)sizeof(out->system_id), vd + 8, 32);
        iso_copy_trimmed_ascii(out->volume_id, (DWORD)sizeof(out->volume_id), vd + 40, 32);
        iso_copy_trimmed_ascii(out->volume_set_id, (DWORD)sizeof(out->volume_set_id), vd + 190, 128);
        iso_copy_trimmed_ascii(out->publisher_id, (DWORD)sizeof(out->publisher_id), vd + 318, 128);
        iso_copy_trimmed_ascii(out->preparer_id, (DWORD)sizeof(out->preparer_id), vd + 446, 128);
        iso_copy_trimmed_ascii(out->application_id, (DWORD)sizeof(out->application_id), vd + 574, 128);
    }

    if (iso_u32_both_checked(vd + 80, &out->volume_space_size) != ISO_OK) out->mismatch_count++;
    if (iso_u16_both_checked(vd + 120, &out->volume_set_size) != ISO_OK) out->mismatch_count++;
    if (iso_u16_both_checked(vd + 124, &out->volume_seq_num) != ISO_OK) out->mismatch_count++;
    if (iso_u16_both_checked(vd + 128, &out->logical_block_size) != ISO_OK) out->mismatch_count++;
    if (iso_u32_both_checked(vd + 132, &out->path_table_size) != ISO_OK) out->mismatch_count++;

    out->type_l_path_table = iso_u32_le(vd + 140);
    out->opt_type_l_path_table = iso_u32_le(vd + 144);
    out->type_m_path_table = iso_u32_be(vd + 148);
    out->opt_type_m_path_table = iso_u32_be(vd + 152);

    /* Root directory record (34 bytes at offset 156) */
    const BYTE *root = vd + 156;
    if (root[0] >= 34u) {
        if (iso_u32_both_checked(root + 2, &out->root_extent_lba) != ISO_OK) out->mismatch_count++;
        if (iso_u32_both_checked(root + 10, &out->root_data_length) != ISO_OK) out->mismatch_count++;
        iso_parse_datetime(root + 18, &out->root_mtime);
        out->root_flags = root[25];
    }

    return ISO_OK;
}

/* ---- Internal El Torito parsers ---- */

INTERNAL INT32 iso_parse_el_torito_br_internal(const BYTE *vd, DWORD len) {
    if (!vd) return ISO_ERR_NULL;
    if (len < ISO_SECTOR_SIZE) return ISO_ERR_BOUNDS;
    if (!iso_streq_ascii(vd + 1, "CD001", 5)) return ISO_ERR_BAD_SIG;
    if (vd[0] != ISO_VD_BOOT_RECORD) return ISO_ERR_BAD_TYPE;
    if (vd[6] != 1u) return ISO_ERR_BAD_VERSION;
    if (!iso_streq_ascii(vd + 7, "EL TORITO SPECIFICATION", ISO_EL_TORITO_SIG_LEN)) {
        return ISO_ERR_NO_EL_TORITO;
    }

    iso_copy_trimmed_ascii(g_eltorito.boot_system_id, (DWORD)sizeof(g_eltorito.boot_system_id), vd + 7, 32);
    g_eltorito.boot_catalog_lba = iso_u32_le(vd + 71);
    g_eltorito.br_valid = 1;
    return ISO_OK;
}

INTERNAL INT32 iso_parse_boot_catalog_internal(const BYTE *cat, DWORD len) {
    if (!cat) return ISO_ERR_NULL;
    if (len < 64u) return ISO_ERR_BOUNDS;

    /* Validation Entry (bytes 0..31) */
    WORD sum = 0;
    for (DWORD i = 0; i < 32u; i += 2u) {
        sum = (WORD)(sum + iso_u16_le(cat + i));
    }

    g_eltorito.val_header_id = cat[0];
    g_eltorito.platform_id = cat[1];
    iso_copy_trimmed_ascii(g_eltorito.id_string, (DWORD)sizeof(g_eltorito.id_string), cat + 4, 24);
    g_eltorito.checksum = iso_u16_le(cat + 28);
    g_eltorito.key_55 = cat[30];
    g_eltorito.key_aa = cat[31];
    g_eltorito.checksum_ok = (sum == 0u && cat[0] == 0x01u && cat[30] == 0x55u && cat[31] == 0xAAu) ? 1u : 0u;

    /* Initial/Default Entry (bytes 32..63) */
    const BYTE *init = cat + 32;
    g_eltorito.boot_indicator = init[0];
    g_eltorito.is_bootable = (init[0] == ISO_EL_TORITO_BOOTABLE) ? 1u : 0u;
    g_eltorito.boot_media_type = (BYTE)(init[1] & 0x0Fu);
    g_eltorito.load_segment = iso_u16_le(init + 2);
    g_eltorito.effective_load_segment = (g_eltorito.load_segment == 0u) ? 0x07C0u : g_eltorito.load_segment;
    g_eltorito.system_type = init[4];
    g_eltorito.sector_count = iso_u16_le(init + 6);
    g_eltorito.load_rba = iso_u32_le(init + 8);
    g_eltorito.selection_criteria = init[12];
    g_eltorito.catalog_valid = g_eltorito.checksum_ok;

    if (!g_eltorito.checksum_ok) return ISO_ERR_BAD_CHECKSUM;
    return ISO_OK;
}

/* ---- Internal single directory record parser ---- */

INTERNAL INT32 iso_parse_single_record(const BYTE *rec, DWORD avail, BYTE is_joliet, IsoDirEntry *out, BYTE *name_buf, DWORD name_cap) {
    if (!rec || !out || !name_buf) return ISO_ERR_NULL;
    if (avail < 34u) return ISO_ERR_BOUNDS;
    DWORD rec_len = (DWORD)rec[0];
    if (rec_len < 34u || rec_len > avail) return ISO_ERR_BAD_RECORD;

    BYTE name_len = rec[32];
    if (33u + (DWORD)name_len > rec_len) return ISO_ERR_BAD_RECORD;

    iso_memzero(out, (DWORD)sizeof(*out));
    out->ext_attr_len = rec[1];
    out->both_endian_ok = 1;

    if (iso_u32_both_checked(rec + 2, &out->extent_lba) != ISO_OK) {
        out->both_endian_ok = 0;
    }
    if (iso_u32_both_checked(rec + 10, &out->data_length) != ISO_OK) {
        out->both_endian_ok = 0;
    }
    iso_parse_datetime(rec + 18, &out->mtime);
    out->file_flags = rec[25];
    out->is_hidden = (out->file_flags & ISO_FLAG_HIDDEN) ? 1u : 0u;
    out->is_dir = (out->file_flags & ISO_FLAG_DIRECTORY) ? 1u : 0u;
    out->file_unit_size = rec[26];
    out->interleave_gap = rec[27];
    if (iso_u16_both_checked(rec + 28, &out->volume_seq_num) != ISO_OK) {
        out->both_endian_ok = 0;
    }

    const BYTE *id = rec + 33;
    if (name_len == 1u && id[0] == 0x00u) {
        out->is_dot = 1u;
        if (name_cap >= 2u) {
            name_buf[0] = (BYTE)'.';
            name_buf[1] = 0;
            out->name_len = 1u;
        }
        return (INT32)rec_len;
    }
    if (name_len == 1u && id[0] == 0x01u) {
        out->is_dotdot = 1u;
        if (name_cap >= 3u) {
            name_buf[0] = (BYTE)'.';
            name_buf[1] = (BYTE)'.';
            name_buf[2] = 0;
            out->name_len = 2u;
        }
        return (INT32)rec_len;
    }

    DWORD decoded_len = 0;
    if (is_joliet) {
        decoded_len = iso_decode_ucs2be_to_utf8(name_buf, name_cap, id, (DWORD)name_len);
        decoded_len = iso_strip_version_suffix(name_buf, decoded_len, 0u);
    } else {
        DWORD copy_n = (DWORD)name_len;
        if (copy_n >= name_cap) copy_n = name_cap - 1u;
        for (DWORD i = 0; i < copy_n; i++) {
            name_buf[i] = id[i];
        }
        name_buf[copy_n] = 0;
        decoded_len = iso_strip_version_suffix(name_buf, copy_n, 1u);
    }
    out->name_len = (WORD)decoded_len;
    return (INT32)rec_len;
}

/* ========================================================================
 * Exported WASM API
 * ======================================================================== */

WASM_EXPORT DWORD iso_get_version(void) {
    return ISO_MODULE_VERSION;
}

WASM_EXPORT BYTE *iso_get_in_buf(void) {
    return g_in_buf;
}

WASM_EXPORT DWORD iso_get_in_buf_cap(void) {
    return ISO_IN_BUF_CAP;
}

WASM_EXPORT BYTE *iso_get_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT DWORD iso_get_out_buf_cap(void) {
    return ISO_OUT_BUF_CAP;
}

WASM_EXPORT void iso_reset(void) {
    iso_memzero(&g_scan, (DWORD)sizeof(g_scan));
    g_scan.boot_record_sector = -1;
    g_scan.pvd_sector = -1;
    g_scan.joliet_svd_sector = -1;
    g_scan.terminator_sector = -1;

    iso_memzero(&g_pvd, (DWORD)sizeof(g_pvd));
    iso_memzero(&g_svd, (DWORD)sizeof(g_svd));
    iso_memzero(&g_eltorito, (DWORD)sizeof(g_eltorito));
    g_dir_count = 0;
    g_dir_mismatch_count = 0;
    g_name_pool_used = 0;
    g_path_count = 0;
    g_path_name_pool_used = 0;
}

/* ---- Both-endian validators (ECMA-119 7.2.3 / 7.3.3) ---- */

WASM_EXPORT INT32 iso_validate_u16_both(const BYTE *buf, DWORD len, DWORD offset) {
    if (!buf) return ISO_ERR_NULL;
    if (offset > len || len - offset < 4u) return ISO_ERR_BOUNDS;
    WORD val = 0;
    return iso_u16_both_checked(buf + offset, &val);
}

WASM_EXPORT INT32 iso_validate_u32_both(const BYTE *buf, DWORD len, DWORD offset) {
    if (!buf) return ISO_ERR_NULL;
    if (offset > len || len - offset < 8u) return ISO_ERR_BOUNDS;
    DWORD val = 0;
    return iso_u32_both_checked(buf + offset, &val);
}

WASM_EXPORT DWORD iso_read_u16_both(const BYTE *buf, DWORD len, DWORD offset, WORD *out_val) {
    if (!buf || !out_val || offset > len || len - offset < 4u) return 0u;
    if (iso_u16_both_checked(buf + offset, out_val) != ISO_OK) return 0u;
    return 1u;
}

WASM_EXPORT DWORD iso_read_u32_both(const BYTE *buf, DWORD len, DWORD offset, DWORD *out_val) {
    if (!buf || !out_val || offset > len || len - offset < 8u) return 0u;
    if (iso_u32_both_checked(buf + offset, out_val) != ISO_OK) return 0u;
    return 1u;
}

/* ---- Probe & Volume Descriptor scanner ---- */

WASM_EXPORT INT32 iso_probe(const BYTE *image, DWORD image_len) {
    if (!image) return 0;
    DWORD pvd_off = ISO_VD_START_SECTOR * ISO_SECTOR_SIZE;
    if (image_len < pvd_off + 7u) return 0;
    const BYTE *vd = image + pvd_off;
    if (vd[0] != ISO_VD_PRIMARY) return 0;
    if (!iso_streq_ascii(vd + 1, "CD001", 5)) return 0;
    return 1;
}

WASM_EXPORT INT32 iso_scan_volume_descriptors(const BYTE *image, DWORD image_len) {
    iso_reset();
    if (!image) return ISO_ERR_NULL;
    DWORD min_len = (ISO_VD_START_SECTOR + 1u) * ISO_SECTOR_SIZE;
    if (image_len < min_len) return ISO_ERR_BOUNDS;

    for (DWORD i = 0; i < ISO_VD_MAX_SCAN; i++) {
        DWORD sector = ISO_VD_START_SECTOR + i;
        DWORD off = sector * ISO_SECTOR_SIZE;
        if (off > image_len || image_len - off < ISO_SECTOR_SIZE) break;

        const BYTE *vd = image + off;
        if (!iso_streq_ascii(vd + 1, "CD001", 5)) break;

        g_scan.sectors_scanned++;
        g_scan.vd_count++;
        BYTE type = vd[0];

        if (type == ISO_VD_TERMINATOR) {
            g_scan.has_terminator = 1;
            g_scan.terminator_sector = (INT32)sector;
            break;
        } else if (type == ISO_VD_BOOT_RECORD) {
            g_scan.boot_record_count++;
            if (g_scan.boot_record_sector < 0) g_scan.boot_record_sector = (INT32)sector;
            if (!g_eltorito.br_valid) {
                if (iso_parse_el_torito_br_internal(vd, ISO_SECTOR_SIZE) == ISO_OK) {
                    DWORD cat_lba = g_eltorito.boot_catalog_lba;
                    if (cat_lba < (image_len / ISO_SECTOR_SIZE)) {
                        DWORD cat_off = cat_lba * ISO_SECTOR_SIZE;
                        if (cat_off <= image_len && image_len - cat_off >= 64u) {
                            iso_parse_boot_catalog_internal(image + cat_off, image_len - cat_off);
                        }
                    }
                }
            }
        } else if (type == ISO_VD_PRIMARY) {
            g_scan.pvd_count++;
            if (g_scan.pvd_sector < 0) {
                g_scan.pvd_sector = (INT32)sector;
                iso_parse_vd_common(vd, ISO_SECTOR_SIZE, ISO_VD_PRIMARY, &g_pvd);
            }
        } else if (type == ISO_VD_SUPPLEMENTARY) {
            g_scan.svd_count++;
            BYTE lvl = iso_detect_joliet_level(vd + 88);
            if (lvl != 0u && g_scan.joliet_svd_sector < 0) {
                g_scan.joliet_svd_sector = (INT32)sector;
                g_scan.joliet_level = lvl;
                iso_parse_vd_common(vd, ISO_SECTOR_SIZE, ISO_VD_SUPPLEMENTARY, &g_svd);
            }
        } else if (type == ISO_VD_PARTITION) {
            g_scan.partition_vd_count++;
        }
    }

    if (!g_pvd.valid) return ISO_ERR_NO_PVD;
    g_scan.valid = 1;
    return (INT32)g_scan.vd_count;
}

WASM_EXPORT INT32 iso_parse_pvd(const BYTE *sector_buf, DWORD len) {
    return iso_parse_vd_common(sector_buf, len, ISO_VD_PRIMARY, &g_pvd);
}

WASM_EXPORT INT32 iso_parse_svd(const BYTE *sector_buf, DWORD len) {
    INT32 rc = iso_parse_vd_common(sector_buf, len, ISO_VD_SUPPLEMENTARY, &g_svd);
    if (rc == ISO_OK && g_svd.joliet_level != 0u) {
        g_scan.joliet_level = g_svd.joliet_level;
    }
    return rc;
}

/* ---- Scan result getters ---- */

WASM_EXPORT DWORD iso_scan_get_vd_count(void)           { return g_scan.vd_count; }
WASM_EXPORT DWORD iso_scan_get_boot_record_count(void)  { return g_scan.boot_record_count; }
WASM_EXPORT DWORD iso_scan_get_pvd_count(void)          { return g_scan.pvd_count; }
WASM_EXPORT DWORD iso_scan_get_svd_count(void)          { return g_scan.svd_count; }
WASM_EXPORT DWORD iso_scan_get_partition_vd_count(void) { return g_scan.partition_vd_count; }
WASM_EXPORT DWORD iso_scan_has_terminator(void)         { return g_scan.has_terminator; }
WASM_EXPORT INT32 iso_scan_get_boot_record_sector(void) { return g_scan.boot_record_sector; }
WASM_EXPORT INT32 iso_scan_get_pvd_sector(void)         { return g_scan.pvd_sector; }
WASM_EXPORT INT32 iso_scan_get_joliet_svd_sector(void)  { return g_scan.joliet_svd_sector; }
WASM_EXPORT INT32 iso_scan_get_terminator_sector(void)  { return g_scan.terminator_sector; }
WASM_EXPORT DWORD iso_scan_get_joliet_level(void)       { return g_scan.joliet_level; }

/* ---- PVD / SVD getters (use_svd = 0 for PVD, 1 for Joliet SVD) ---- */

INTERNAL const IsoVolumeInfo *iso_select_vd(BYTE use_svd) {
    return use_svd ? &g_svd : &g_pvd;
}

WASM_EXPORT DWORD iso_vd_is_valid(BYTE use_svd)              { return iso_select_vd(use_svd)->valid; }
WASM_EXPORT DWORD iso_vd_is_joliet(BYTE use_svd)             { return iso_select_vd(use_svd)->is_joliet; }
WASM_EXPORT DWORD iso_vd_get_joliet_level(BYTE use_svd)      { return iso_select_vd(use_svd)->joliet_level; }
WASM_EXPORT DWORD iso_vd_get_volume_space_size(BYTE use_svd) { return iso_select_vd(use_svd)->volume_space_size; }
WASM_EXPORT DWORD iso_vd_get_volume_set_size(BYTE use_svd)   { return iso_select_vd(use_svd)->volume_set_size; }
WASM_EXPORT DWORD iso_vd_get_volume_seq_num(BYTE use_svd)    { return iso_select_vd(use_svd)->volume_seq_num; }
WASM_EXPORT DWORD iso_vd_get_logical_block_size(BYTE use_svd){ return iso_select_vd(use_svd)->logical_block_size; }
WASM_EXPORT DWORD iso_vd_get_path_table_size(BYTE use_svd)   { return iso_select_vd(use_svd)->path_table_size; }
WASM_EXPORT DWORD iso_vd_get_type_l_path_table(BYTE use_svd) { return iso_select_vd(use_svd)->type_l_path_table; }
WASM_EXPORT DWORD iso_vd_get_opt_type_l_pt(BYTE use_svd)     { return iso_select_vd(use_svd)->opt_type_l_path_table; }
WASM_EXPORT DWORD iso_vd_get_type_m_path_table(BYTE use_svd) { return iso_select_vd(use_svd)->type_m_path_table; }
WASM_EXPORT DWORD iso_vd_get_opt_type_m_pt(BYTE use_svd)     { return iso_select_vd(use_svd)->opt_type_m_path_table; }
WASM_EXPORT DWORD iso_vd_get_root_extent_lba(BYTE use_svd)   { return iso_select_vd(use_svd)->root_extent_lba; }
WASM_EXPORT DWORD iso_vd_get_root_data_length(BYTE use_svd)  { return iso_select_vd(use_svd)->root_data_length; }
WASM_EXPORT DWORD iso_vd_get_root_flags(BYTE use_svd)        { return iso_select_vd(use_svd)->root_flags; }
WASM_EXPORT DWORD iso_vd_get_mismatch_count(BYTE use_svd)    { return iso_select_vd(use_svd)->mismatch_count; }
WASM_EXPORT DWORD iso_vd_get_file_struct_ver(BYTE use_svd)   { return iso_select_vd(use_svd)->file_struct_version; }

WASM_EXPORT INT32 iso_vd_copy_system_id(BYTE use_svd) {
    const BYTE *s = iso_select_vd(use_svd)->system_id;
    return iso_write_out_bytes(s, iso_cstr_len(s, 32));
}

WASM_EXPORT INT32 iso_vd_copy_volume_id(BYTE use_svd) {
    const BYTE *s = iso_select_vd(use_svd)->volume_id;
    return iso_write_out_bytes(s, iso_cstr_len(s, 96));
}

WASM_EXPORT INT32 iso_vd_copy_publisher_id(BYTE use_svd) {
    const BYTE *s = iso_select_vd(use_svd)->publisher_id;
    return iso_write_out_bytes(s, iso_cstr_len(s, 128));
}

WASM_EXPORT INT32 iso_vd_copy_application_id(BYTE use_svd) {
    const BYTE *s = iso_select_vd(use_svd)->application_id;
    return iso_write_out_bytes(s, iso_cstr_len(s, 128));
}

WASM_EXPORT INT32 iso_vd_copy_preparer_id(BYTE use_svd) {
    const BYTE *s = iso_select_vd(use_svd)->preparer_id;
    return iso_write_out_bytes(s, iso_cstr_len(s, 128));
}

/* ---- Directory record walker ---- */

WASM_EXPORT INT32 iso_walk_directory(const BYTE *dir_data, DWORD dir_len, BYTE is_joliet, BYTE include_dots) {
    if (!dir_data) return ISO_ERR_NULL;
    g_dir_count = 0;
    g_dir_mismatch_count = 0;
    g_name_pool_used = 0;

    DWORD off = 0;
    while (off < dir_len) {
        BYTE rec_len = dir_data[off];
        if (rec_len == 0u) {
            /* Records never cross a 2048-byte sector boundary */
            DWORD next = ((off / ISO_SECTOR_SIZE) + 1u) * ISO_SECTOR_SIZE;
            if (next <= off || next >= dir_len) break;
            off = next;
            continue;
        }
        if (rec_len < 34u || rec_len > dir_len - off) break;

        if (g_dir_count >= ISO_MAX_DIR_ENTRIES) break;

        BYTE temp_name[256];
        IsoDirEntry entry;
        INT32 parsed = iso_parse_single_record(dir_data + off, dir_len - off, is_joliet, &entry, temp_name, (DWORD)sizeof(temp_name));
        if (parsed < 0) break;

        if (!entry.both_endian_ok) g_dir_mismatch_count++;

        if (include_dots || (!entry.is_dot && !entry.is_dotdot)) {
            DWORD need = (DWORD)entry.name_len + 1u;
            if (g_name_pool_used + need > ISO_NAME_POOL_CAP) {
                return ISO_ERR_FULL;
            }
            entry.name_offset = g_name_pool_used;
            iso_memcpy(g_name_pool + g_name_pool_used, temp_name, need);
            g_name_pool_used += need;
            g_dir_entries[g_dir_count++] = entry;
        }
        off += (DWORD)parsed;
    }
    return (INT32)g_dir_count;
}

WASM_EXPORT INT32 iso_walk_directory_from_image(const BYTE *image, DWORD image_len, DWORD extent_lba, DWORD data_len, BYTE is_joliet, BYTE include_dots) {
    if (!image) return ISO_ERR_NULL;
    DWORD blk = g_pvd.logical_block_size ? (DWORD)g_pvd.logical_block_size : ISO_SECTOR_SIZE;
    if (extent_lba > (image_len / blk)) return ISO_ERR_BOUNDS;
    DWORD off = extent_lba * blk;
    if (off > image_len || data_len > image_len - off) return ISO_ERR_BOUNDS;
    return iso_walk_directory(image + off, data_len, is_joliet, include_dots);
}

WASM_EXPORT DWORD iso_dir_get_count(void)          { return g_dir_count; }
WASM_EXPORT DWORD iso_dir_get_mismatch_count(void) { return g_dir_mismatch_count; }

WASM_EXPORT DWORD iso_dir_get_extent(DWORD idx)    { return (idx < g_dir_count) ? g_dir_entries[idx].extent_lba : 0u; }
WASM_EXPORT DWORD iso_dir_get_size(DWORD idx)      { return (idx < g_dir_count) ? g_dir_entries[idx].data_length : 0u; }
WASM_EXPORT DWORD iso_dir_get_flags(DWORD idx)     { return (idx < g_dir_count) ? g_dir_entries[idx].file_flags : 0u; }
WASM_EXPORT DWORD iso_dir_is_directory(DWORD idx)  { return (idx < g_dir_count) ? g_dir_entries[idx].is_dir : 0u; }
WASM_EXPORT DWORD iso_dir_is_hidden(DWORD idx)     { return (idx < g_dir_count) ? g_dir_entries[idx].is_hidden : 0u; }
WASM_EXPORT DWORD iso_dir_is_dot(DWORD idx)        { return (idx < g_dir_count) ? g_dir_entries[idx].is_dot : 0u; }
WASM_EXPORT DWORD iso_dir_is_dotdot(DWORD idx)     { return (idx < g_dir_count) ? g_dir_entries[idx].is_dotdot : 0u; }
WASM_EXPORT DWORD iso_dir_both_endian_ok(DWORD idx){ return (idx < g_dir_count) ? g_dir_entries[idx].both_endian_ok : 0u; }
WASM_EXPORT DWORD iso_dir_get_vol_seq(DWORD idx)   { return (idx < g_dir_count) ? g_dir_entries[idx].volume_seq_num : 0u; }

WASM_EXPORT DWORD iso_dir_get_year(DWORD idx)      { return (idx < g_dir_count) ? g_dir_entries[idx].mtime.year : 0u; }
WASM_EXPORT DWORD iso_dir_get_month(DWORD idx)     { return (idx < g_dir_count) ? g_dir_entries[idx].mtime.month : 0u; }
WASM_EXPORT DWORD iso_dir_get_day(DWORD idx)       { return (idx < g_dir_count) ? g_dir_entries[idx].mtime.day : 0u; }
WASM_EXPORT DWORD iso_dir_get_hour(DWORD idx)      { return (idx < g_dir_count) ? g_dir_entries[idx].mtime.hour : 0u; }
WASM_EXPORT DWORD iso_dir_get_minute(DWORD idx)    { return (idx < g_dir_count) ? g_dir_entries[idx].mtime.minute : 0u; }
WASM_EXPORT DWORD iso_dir_get_second(DWORD idx)    { return (idx < g_dir_count) ? g_dir_entries[idx].mtime.second : 0u; }
WASM_EXPORT INT32 iso_dir_get_gmt_offset(DWORD idx){ return (idx < g_dir_count) ? g_dir_entries[idx].mtime.gmt_offset : 0; }

WASM_EXPORT DWORD iso_dir_get_name_len(DWORD idx)  { return (idx < g_dir_count) ? g_dir_entries[idx].name_len : 0u; }
WASM_EXPORT const BYTE *iso_dir_get_name_ptr(DWORD idx) {
    return (idx < g_dir_count) ? (g_name_pool + g_dir_entries[idx].name_offset) : (const BYTE *)0;
}

WASM_EXPORT INT32 iso_dir_copy_name(DWORD idx) {
    if (idx >= g_dir_count) return ISO_ERR_BOUNDS;
    const IsoDirEntry *e = &g_dir_entries[idx];
    return iso_write_out_bytes(g_name_pool + e->name_offset, (DWORD)e->name_len);
}

WASM_EXPORT INT32 iso_dir_find_entry(const BYTE *name, DWORD name_len, BYTE case_insensitive) {
    if (!name) return ISO_ERR_NULL;
    for (DWORD i = 0; i < g_dir_count; i++) {
        const IsoDirEntry *e = &g_dir_entries[i];
        if ((DWORD)e->name_len != name_len) continue;
        const BYTE *cand = g_name_pool + e->name_offset;
        INT32 match = 1;
        for (DWORD j = 0; j < name_len; j++) {
            BYTE a = cand[j];
            BYTE b = name[j];
            if (case_insensitive) {
                a = iso_to_lower(a);
                b = iso_to_lower(b);
            }
            if (a != b) {
                match = 0;
                break;
            }
        }
        if (match) return (INT32)i;
    }
    return ISO_ERR_NOT_FOUND;
}

/* ---- Path Table walker (ECMA-119 9.4) ---- */

WASM_EXPORT INT32 iso_walk_path_table(const BYTE *pt_data, DWORD pt_len, BYTE big_endian, BYTE is_joliet) {
    if (!pt_data) return ISO_ERR_NULL;
    g_path_count = 0;
    g_path_name_pool_used = 0;

    DWORD off = 0;
    while (off + 8u <= pt_len) {
        BYTE id_len = pt_data[off];
        if (id_len == 0u) break;
        DWORD rec_len = 8u + (DWORD)id_len + ((id_len & 1u) ? 1u : 0u);
        if (rec_len > pt_len - off) break;
        if (g_path_count >= ISO_MAX_PATH_ENTRIES) break;

        IsoPathEntry pe;
        pe.ext_attr_len = pt_data[off + 1];
        pe.dir_extent_lba = big_endian ? iso_u32_be(pt_data + off + 2) : iso_u32_le(pt_data + off + 2);
        pe.parent_dir_index = big_endian ? iso_u16_be(pt_data + off + 6) : iso_u16_le(pt_data + off + 6);

        BYTE temp[256];
        DWORD nlen = 0;
        if (id_len == 1u && pt_data[off + 8] == 0x00u) {
            temp[0] = (BYTE)'/';
            temp[1] = 0;
            nlen = 1u;
        } else if (is_joliet) {
            nlen = iso_decode_ucs2be_to_utf8(temp, (DWORD)sizeof(temp), pt_data + off + 8, (DWORD)id_len);
        } else {
            DWORD cn = (DWORD)id_len;
            if (cn >= (DWORD)sizeof(temp)) cn = (DWORD)sizeof(temp) - 1u;
            for (DWORD i = 0; i < cn; i++) temp[i] = pt_data[off + 8 + i];
            temp[cn] = 0;
            nlen = cn;
        }

        DWORD need = nlen + 1u;
        if (g_path_name_pool_used + need > ISO_PATH_NAME_POOL_CAP) return ISO_ERR_FULL;
        pe.name_offset = g_path_name_pool_used;
        pe.name_len = (WORD)nlen;
        iso_memcpy(g_path_name_pool + g_path_name_pool_used, temp, need);
        g_path_name_pool_used += need;
        g_path_entries[g_path_count++] = pe;
        off += rec_len;
    }
    return (INT32)g_path_count;
}

WASM_EXPORT DWORD iso_path_get_count(void)           { return g_path_count; }
WASM_EXPORT DWORD iso_path_get_extent(DWORD idx)     { return (idx < g_path_count) ? g_path_entries[idx].dir_extent_lba : 0u; }
WASM_EXPORT DWORD iso_path_get_parent(DWORD idx)     { return (idx < g_path_count) ? g_path_entries[idx].parent_dir_index : 0u; }
WASM_EXPORT INT32 iso_path_copy_name(DWORD idx) {
    if (idx >= g_path_count) return ISO_ERR_BOUNDS;
    const IsoPathEntry *pe = &g_path_entries[idx];
    return iso_write_out_bytes(g_path_name_pool + pe->name_offset, (DWORD)pe->name_len);
}

/* ---- Direct Joliet UCS-2BE decode export ---- */

WASM_EXPORT INT32 iso_decode_joliet_name(const BYTE *src, DWORD src_len, BYTE strip_version) {
    if (!src) return ISO_ERR_NULL;
    DWORD n = iso_decode_ucs2be_to_utf8(g_out_buf, ISO_OUT_BUF_CAP, src, src_len);
    if (strip_version) {
        n = iso_strip_version_suffix(g_out_buf, n, 0u);
    }
    return (INT32)n;
}

/* ---- El Torito Boot Record & Boot Catalog API ---- */

WASM_EXPORT INT32 iso_parse_el_torito_br(const BYTE *sector_buf, DWORD len) {
    iso_memzero(&g_eltorito, (DWORD)sizeof(g_eltorito));
    return iso_parse_el_torito_br_internal(sector_buf, len);
}

WASM_EXPORT INT32 iso_parse_boot_catalog(const BYTE *catalog_buf, DWORD len) {
    return iso_parse_boot_catalog_internal(catalog_buf, len);
}

WASM_EXPORT DWORD iso_et_is_br_valid(void)              { return g_eltorito.br_valid; }
WASM_EXPORT DWORD iso_et_get_catalog_lba(void)          { return g_eltorito.boot_catalog_lba; }
WASM_EXPORT DWORD iso_et_is_catalog_valid(void)         { return g_eltorito.catalog_valid; }
WASM_EXPORT DWORD iso_et_get_val_header_id(void)        { return g_eltorito.val_header_id; }
WASM_EXPORT DWORD iso_et_get_platform_id(void)          { return g_eltorito.platform_id; }
WASM_EXPORT DWORD iso_et_get_checksum(void)             { return g_eltorito.checksum; }
WASM_EXPORT DWORD iso_et_is_checksum_ok(void)           { return g_eltorito.checksum_ok; }
WASM_EXPORT DWORD iso_et_get_boot_indicator(void)       { return g_eltorito.boot_indicator; }
WASM_EXPORT DWORD iso_et_is_bootable(void)              { return g_eltorito.is_bootable; }
WASM_EXPORT DWORD iso_et_get_boot_media_type(void)      { return g_eltorito.boot_media_type; }
WASM_EXPORT DWORD iso_et_get_load_segment(void)         { return g_eltorito.load_segment; }
WASM_EXPORT DWORD iso_et_get_effective_load_seg(void)   { return g_eltorito.effective_load_segment; }
WASM_EXPORT DWORD iso_et_get_system_type(void)          { return g_eltorito.system_type; }
WASM_EXPORT DWORD iso_et_get_sector_count(void)         { return g_eltorito.sector_count; }
WASM_EXPORT DWORD iso_et_get_load_rba(void)             { return g_eltorito.load_rba; }
WASM_EXPORT DWORD iso_et_get_selection_criteria(void)   { return g_eltorito.selection_criteria; }

WASM_EXPORT INT32 iso_et_copy_boot_system_id(void) {
    return iso_write_out_bytes(g_eltorito.boot_system_id, iso_cstr_len(g_eltorito.boot_system_id, 32));
}

WASM_EXPORT INT32 iso_et_copy_id_string(void) {
    return iso_write_out_bytes(g_eltorito.id_string, iso_cstr_len(g_eltorito.id_string, 24));
}
