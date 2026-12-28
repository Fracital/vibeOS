/*
 * Modern Windows fltlib.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Windows SDK fltuser.h, fltuserstructures.h, and winerror.h:
 *     Filter Manager HRESULT error codes (ERROR_FLT_* with FACILITY_FLT_CMD
 *     0x1F and HRESULT_FROM_WIN32 encodings), FILTER_INFORMATION_CLASS,
 *     INSTANCE_INFORMATION_CLASS, FILTER_VOLUME_INFORMATION_CLASS,
 *     FLT_FILESYSTEM_TYPE, FILTER_FULL_INFORMATION,
 *     FILTER_AGGREGATE_BASIC_INFORMATION,
 *     FILTER_AGGREGATE_STANDARD_INFORMATION, INSTANCE_BASIC_INFORMATION,
 *     INSTANCE_FULL_INFORMATION, FILTER_VOLUME_BASIC_INFORMATION,
 *     FILTER_VOLUME_STANDARD_INFORMATION, FilterFindFirst, FilterFindNext,
 *     FilterFindClose, FilterVolumeFindFirst, FilterVolumeFindNext,
 *     FilterVolumeFindClose, FilterInstanceFindFirst,
 *     FilterInstanceFindNext, FilterInstanceFindClose,
 *     FilterVolumeInstanceFindFirst, FilterVolumeInstanceFindNext,
 *     FilterVolumeInstanceFindClose, FilterLoad, FilterUnload,
 *     FilterGetDosName.
 *   - Microsoft Filter Manager Load Order Groups and Altitudes specification:
 *     All 22 standard FSFilter altitude bands (FSFilter Infrastructure
 *     10000-19999 through FSFilter Top 400000-409999), arbitrary-precision
 *     ASCII decimal altitude string validation/normalization/comparison, and
 *     descending altitude ordering with collision detection per volume.
 *
 * Notes on standalone behavior:
 *   - Static pools only (no heap, no OS imports, no kernel I/O).
 *   - Every 8-bit parameter exposed to JS wasm uses BYTE (uint8_t).
 *   - Zero imports. Zero warnings under -Wall -Wextra -Werror. Plain ASCII.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Win32 / Filter Manager base types (ILP32 wasm32 layout) ---- */

typedef int32_t  BOOL;
typedef int32_t  HRESULT;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint16_t USHORT;
typedef uint32_t DWORD;
typedef uint32_t ULONG;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- HRESULT and Win32/Filter Manager error codes ---- */

#define S_OK                                       ((HRESULT)0x00000000)
#define E_HANDLE                                   ((HRESULT)0x80070006u)
#define E_OUTOFMEMORY                              ((HRESULT)0x8007000Eu)
#define E_INVALIDARG                               ((HRESULT)0x80070057u)

#define HRESULT_FROM_WIN32(x) \
    ((HRESULT)(((DWORD)(x) & 0x0000FFFFu) | 0x80070000u))

#define ERROR_INVALID_HANDLE                       ((DWORD)6u)
#define ERROR_OUTOFMEMORY                          ((DWORD)14u)
#define ERROR_INVALID_PARAMETER                    ((DWORD)87u)
#define ERROR_INSUFFICIENT_BUFFER                  ((DWORD)122u)
#define ERROR_ALREADY_EXISTS                       ((DWORD)183u)
#define ERROR_NO_MORE_ITEMS                        ((DWORD)259u)
#define ERROR_NOT_FOUND                            ((DWORD)1168u)

#define HR_ERROR_INSUFFICIENT_BUFFER               HRESULT_FROM_WIN32(ERROR_INSUFFICIENT_BUFFER)
#define HR_ERROR_ALREADY_EXISTS                    HRESULT_FROM_WIN32(ERROR_ALREADY_EXISTS)
#define HR_ERROR_NO_MORE_ITEMS                     HRESULT_FROM_WIN32(ERROR_NO_MORE_ITEMS)
#define HR_ERROR_NOT_FOUND                         HRESULT_FROM_WIN32(ERROR_NOT_FOUND)

/* Filter Manager facility 0x1F error codes (fltuser.h / winerror.h) */
#define ERROR_FLT_NO_HANDLER_DEFINED               ((HRESULT)0x801F0001u)
#define ERROR_FLT_CONTEXT_ALREADY_DEFINED          ((HRESULT)0x801F0002u)
#define ERROR_FLT_INVALID_ASYNCHRONOUS_REQUEST     ((HRESULT)0x801F0003u)
#define ERROR_FLT_DISALLOW_FAST_IO                 ((HRESULT)0x801F0004u)
#define ERROR_FLT_INVALID_NAME_REQUEST             ((HRESULT)0x801F0005u)
#define ERROR_FLT_NOT_SAFE_TO_POST_OPERATION       ((HRESULT)0x801F0006u)
#define ERROR_FLT_NOT_INITIALIZED                  ((HRESULT)0x801F0007u)
#define ERROR_FLT_FILTER_NOT_READY                 ((HRESULT)0x801F0008u)
#define ERROR_FLT_NO_DEVICE_OBJECT                 ((HRESULT)0x801F0009u)
#define ERROR_FLT_DELETING_OBJECT                  ((HRESULT)0x801F000Au)
#define ERROR_FLT_MUST_BE_NONPAGED_POOL            ((HRESULT)0x801F000Bu)
#define ERROR_FLT_DUPLICATE_ENTRY                  ((HRESULT)0x801F000Du)
#define ERROR_FLT_CBR_DISABLED                     ((HRESULT)0x801F000Eu)
#define ERROR_FLT_DO_NOT_ATTACH                    ((HRESULT)0x801F000Fu)
#define ERROR_FLT_DO_NOT_DETACH                    ((HRESULT)0x801F0010u)
#define ERROR_FLT_INSTANCE_ALTITUDE_COLLISION      ((HRESULT)0x801F0011u)
#define ERROR_FLT_INSTANCE_NAME_COLLISION          ((HRESULT)0x801F0012u)
#define ERROR_FLT_FILTER_NOT_FOUND                 ((HRESULT)0x801F0013u)
#define ERROR_FLT_VOLUME_NOT_FOUND                 ((HRESULT)0x801F0014u)
#define ERROR_FLT_INSTANCE_NOT_FOUND               ((HRESULT)0x801F0015u)
#define ERROR_FLT_CONTEXT_ALLOCATION_NOT_FOUND     ((HRESULT)0x801F0016u)
#define ERROR_FLT_INVALID_CONTEXT_REGISTRATION     ((HRESULT)0x801F0017u)
#define ERROR_FLT_VOLUME_ALREADY_MOUNTED           ((HRESULT)0x801F0018u)

/* ---- Information classes (fltuserstructures.h) ---- */

#define FilterFullInformation                      ((ULONG)0u)
#define FilterAggregateBasicInformation            ((ULONG)1u)
#define FilterAggregateStandardInformation         ((ULONG)2u)

#define InstanceBasicInformation                   ((ULONG)0u)
#define InstancePartialInformation                 ((ULONG)1u)
#define InstanceFullInformation                    ((ULONG)2u)
#define InstanceAggregateStandardInformation       ((ULONG)3u)

#define FilterVolumeBasicInformation               ((ULONG)0u)
#define FilterVolumeStandardInformation            ((ULONG)1u)

#define FLTFL_AGGREGATE_INFO_IS_MINIFILTER         ((ULONG)0x00000001u)
#define FLTFL_AGGREGATE_INFO_IS_LEGACYFILTER       ((ULONG)0x00000002u)

#define FLTFL_FILTER_LOADED                        ((ULONG)0x00000001u)
#define FLTFL_FILTER_UNLOADING                     ((ULONG)0x00000002u)

/* ---- FLT_FILESYSTEM_TYPE (fltuserstructures.h) ---- */

#define FLT_FSTYPE_UNKNOWN                         ((ULONG)0u)
#define FLT_FSTYPE_RAW                             ((ULONG)1u)
#define FLT_FSTYPE_NTFS                            ((ULONG)2u)
#define FLT_FSTYPE_FAT                             ((ULONG)3u)
#define FLT_FSTYPE_CDFS                            ((ULONG)4u)
#define FLT_FSTYPE_UDFS                            ((ULONG)5u)
#define FLT_FSTYPE_LANMAN                          ((ULONG)6u)
#define FLT_FSTYPE_WEBDAV                          ((ULONG)7u)
#define FLT_FSTYPE_RDPDR                           ((ULONG)8u)
#define FLT_FSTYPE_NFS                             ((ULONG)9u)
#define FLT_FSTYPE_MS_NETWARE                      ((ULONG)10u)
#define FLT_FSTYPE_NETWARE                         ((ULONG)11u)
#define FLT_FSTYPE_BSUDF                           ((ULONG)12u)
#define FLT_FSTYPE_MUP                             ((ULONG)13u)
#define FLT_FSTYPE_RSFX                            ((ULONG)14u)
#define FLT_FSTYPE_ROXIO_UDF1                      ((ULONG)15u)
#define FLT_FSTYPE_ROXIO_UDF2                      ((ULONG)16u)
#define FLT_FSTYPE_ROXIO_UDF3                      ((ULONG)17u)
#define FLT_FSTYPE_TACIT                           ((ULONG)18u)
#define FLT_FSTYPE_FS_REC                          ((ULONG)19u)
#define FLT_FSTYPE_INCD                            ((ULONG)20u)
#define FLT_FSTYPE_INCD_FAT                        ((ULONG)21u)
#define FLT_FSTYPE_EXFAT                           ((ULONG)22u)
#define FLT_FSTYPE_PSFS                            ((ULONG)23u)
#define FLT_FSTYPE_GPFS                            ((ULONG)24u)
#define FLT_FSTYPE_NPFS                            ((ULONG)25u)
#define FLT_FSTYPE_MSFS                            ((ULONG)26u)
#define FLT_FSTYPE_CSVFS                           ((ULONG)27u)
#define FLT_FSTYPE_REFS                            ((ULONG)28u)

/* ---- Microsoft FSFilter Load Order Group IDs ---- */

#define FLT_GROUP_UNKNOWN                          ((ULONG)0u)
#define FLT_GROUP_INFRASTRUCTURE                   ((ULONG)1u)
#define FLT_GROUP_SYSTEM                           ((ULONG)2u)
#define FLT_GROUP_BOTTOM                           ((ULONG)3u)
#define FLT_GROUP_COPY_PROTECTION                  ((ULONG)4u)
#define FLT_GROUP_SECURITY_ENHANCER                ((ULONG)5u)
#define FLT_GROUP_OPEN_FILE_BACKUP                 ((ULONG)6u)
#define FLT_GROUP_PHYSICAL_QUOTA_MANAGEMENT        ((ULONG)7u)
#define FLT_GROUP_VIRTUALIZATION                   ((ULONG)8u)
#define FLT_GROUP_ENCRYPTION                       ((ULONG)9u)
#define FLT_GROUP_COMPRESSION                      ((ULONG)10u)
#define FLT_GROUP_IMAGING                          ((ULONG)11u)
#define FLT_GROUP_HSM                              ((ULONG)12u)
#define FLT_GROUP_CLUSTER_FILE_SYSTEM              ((ULONG)13u)
#define FLT_GROUP_SYSTEM_RECOVERY                  ((ULONG)14u)
#define FLT_GROUP_QUOTA_MANAGEMENT                 ((ULONG)15u)
#define FLT_GROUP_CONTENT_SCREENER                 ((ULONG)16u)
#define FLT_GROUP_CONTINUOUS_BACKUP                ((ULONG)17u)
#define FLT_GROUP_REPLICATION                      ((ULONG)18u)
#define FLT_GROUP_ANTI_VIRUS                       ((ULONG)19u)
#define FLT_GROUP_UNDELETE                         ((ULONG)20u)
#define FLT_GROUP_ACTIVITY_MONITOR                 ((ULONG)21u)
#define FLT_GROUP_TOP                              ((ULONG)22u)

typedef struct {
    ULONG       group_id;
    ULONG       min_alt;
    ULONG       max_alt;
    const char *name;
} FltGroupBand;

/* Official Microsoft minifilter altitude bands sorted ascending. */
static const FltGroupBand g_group_bands[] = {
    { FLT_GROUP_INFRASTRUCTURE,            10000u,  19999u, "FSFilter Infrastructure" },
    { FLT_GROUP_SYSTEM,                    20000u,  29999u, "FSFilter System" },
    { FLT_GROUP_BOTTOM,                    40000u,  49999u, "FSFilter Bottom" },
    { FLT_GROUP_COPY_PROTECTION,           60000u,  69999u, "FSFilter Copy Protection" },
    { FLT_GROUP_SECURITY_ENHANCER,         80000u,  89999u, "FSFilter Security Enhancer" },
    { FLT_GROUP_OPEN_FILE_BACKUP,         100000u, 109999u, "FSFilter Open File Backup" },
    { FLT_GROUP_PHYSICAL_QUOTA_MANAGEMENT,120000u, 129999u, "FSFilter Physical Quota Management" },
    { FLT_GROUP_VIRTUALIZATION,           130000u, 139999u, "FSFilter Virtualization" },
    { FLT_GROUP_ENCRYPTION,               140000u, 149999u, "FSFilter Encryption" },
    { FLT_GROUP_COMPRESSION,              160000u, 169999u, "FSFilter Compression" },
    { FLT_GROUP_IMAGING,                  170000u, 179999u, "FSFilter Imaging" },
    { FLT_GROUP_HSM,                      180000u, 189999u, "FSFilter HSM" },
    { FLT_GROUP_CLUSTER_FILE_SYSTEM,      200000u, 209999u, "FSFilter Cluster File System" },
    { FLT_GROUP_SYSTEM_RECOVERY,          220000u, 229999u, "FSFilter System Recovery" },
    { FLT_GROUP_QUOTA_MANAGEMENT,         240000u, 249999u, "FSFilter Quota Management" },
    { FLT_GROUP_CONTENT_SCREENER,         260000u, 269999u, "FSFilter Content Screener" },
    { FLT_GROUP_CONTINUOUS_BACKUP,        280000u, 289999u, "FSFilter Continuous Backup" },
    { FLT_GROUP_REPLICATION,              300000u, 309999u, "FSFilter Replication" },
    { FLT_GROUP_ANTI_VIRUS,               320000u, 329999u, "FSFilter Anti-Virus" },
    { FLT_GROUP_UNDELETE,                 340000u, 349999u, "FSFilter Undelete" },
    { FLT_GROUP_ACTIVITY_MONITOR,         360000u, 389999u, "FSFilter Activity Monitor" },
    { FLT_GROUP_TOP,                      400000u, 409999u, "FSFilter Top" }
};

#define FLT_GROUP_BAND_COUNT \
    ((ULONG)(sizeof(g_group_bands) / sizeof(g_group_bands[0])))

/* ---- Static pool capacities ---- */

#define FLT_MAX_FILTERS         64u
#define FLT_MAX_VOLUMES         32u
#define FLT_MAX_INSTANCES       128u
#define FLT_MAX_FIND_HANDLES    32u
#define FLT_MAX_NAME_LEN        64u
#define FLT_MAX_ALTITUDE_LEN    64u
#define FLT_MAX_DOS_NAME_LEN    32u
#define FLT_SCRATCH_SIZE        8192u

/* Enumeration handle kinds. */
#define FLT_FIND_NONE           ((ULONG)0u)
#define FLT_FIND_FILTER         ((ULONG)1u)
#define FLT_FIND_VOLUME         ((ULONG)2u)
#define FLT_FIND_FILTER_INST    ((ULONG)3u)
#define FLT_FIND_VOLUME_INST    ((ULONG)4u)

#define FLT_HANDLE_MAGIC_BASE   ((ULONG)0x464C0000u)

typedef struct {
    ULONG active;
    ULONG id;
    ULONG frame_id;
    ULONG flags;
    ULONG group_id;
    ULONG instance_count;
    ULONG name_len;
    ULONG alt_len;
    char  name[FLT_MAX_NAME_LEN];
    char  altitude[FLT_MAX_ALTITUDE_LEN];
} FltFilterEntry;

typedef struct {
    ULONG active;
    ULONG id;
    ULONG fs_type;
    ULONG device_type;
    ULONG sector_size;
    ULONG flags;
    ULONG frame_id;
    ULONG name_len;
    ULONG dos_len;
    char  name[FLT_MAX_NAME_LEN];
    char  dos_name[FLT_MAX_DOS_NAME_LEN];
} FltVolumeEntry;

typedef struct {
    ULONG active;
    ULONG id;
    ULONG filter_id;
    ULONG volume_id;
    ULONG frame_id;
    ULONG flags;
    ULONG group_id;
    ULONG name_len;
    ULONG alt_len;
    char  name[FLT_MAX_NAME_LEN];
    char  altitude[FLT_MAX_ALTITUDE_LEN];
} FltInstanceEntry;

typedef struct {
    ULONG active;
    ULONG kind;
    ULONG cursor;
    ULONG target_id;
    ULONG generation;
} FltFindHandle;

/* ---- Module state ---- */

static FltFilterEntry   g_filters[FLT_MAX_FILTERS];
static ULONG            g_filter_order[FLT_MAX_FILTERS];
static ULONG            g_filter_count = 0u;

static FltVolumeEntry   g_volumes[FLT_MAX_VOLUMES];
static ULONG            g_volume_order[FLT_MAX_VOLUMES];
static ULONG            g_volume_count = 0u;

static FltInstanceEntry g_instances[FLT_MAX_INSTANCES];
static ULONG            g_instance_order[FLT_MAX_INSTANCES];
static ULONG            g_instance_count = 0u;

static FltFindHandle    g_handles[FLT_MAX_FIND_HANDLES];
static ULONG            g_next_filter_id = 1u;
static ULONG            g_next_volume_id = 1u;
static ULONG            g_next_instance_id = 1u;
static ULONG            g_next_handle_gen = 1u;

static BYTE             g_scratch[FLT_SCRATCH_SIZE];

/* ---- Freestanding helpers ---- */

INTERNAL void flt_memzero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    for (size_t i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void flt_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    for (size_t i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL ULONG flt_cstrlen(const char *s) {
    ULONG n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL char flt_ascii_lower(char c) {
    if (c >= 'A' && c <= 'Z') {
        return (char)(c + ('a' - 'A'));
    }
    return c;
}

INTERNAL BOOL flt_is_digit(char c) {
    return (c >= '0' && c <= '9') ? TRUE : FALSE;
}

INTERNAL int32_t flt_strcmp_ci_len(const char *a, ULONG a_len, const char *b, ULONG b_len) {
    ULONG min_len = (a_len < b_len) ? a_len : b_len;
    for (ULONG i = 0u; i < min_len; i++) {
        char ca = flt_ascii_lower(a[i]);
        char cb = flt_ascii_lower(b[i]);
        if (ca != cb) {
            return (ca < cb) ? -1 : 1;
        }
    }
    if (a_len == b_len) {
        return 0;
    }
    return (a_len < b_len) ? -1 : 1;
}

INTERNAL void flt_write_u16(BYTE *buf, ULONG offset, USHORT val) {
    buf[offset]      = (BYTE)(val & 0xFFu);
    buf[offset + 1u] = (BYTE)((val >> 8) & 0xFFu);
}

INTERNAL void flt_write_u32(BYTE *buf, ULONG offset, ULONG val) {
    buf[offset]      = (BYTE)(val & 0xFFu);
    buf[offset + 1u] = (BYTE)((val >> 8) & 0xFFu);
    buf[offset + 2u] = (BYTE)((val >> 16) & 0xFFu);
    buf[offset + 3u] = (BYTE)((val >> 24) & 0xFFu);
}

INTERNAL ULONG flt_write_utf16le(BYTE *buf, ULONG offset, const char *src, ULONG len) {
    for (ULONG i = 0u; i < len; i++) {
        buf[offset + i * 2u]      = (BYTE)src[i];
        buf[offset + i * 2u + 1u] = 0u;
    }
    return len * 2u;
}

INTERNAL ULONG flt_effective_len(const char *s, ULONG len) {
    if (s == NULL) {
        return 0u;
    }
    if (len != 0u) {
        return len;
    }
    return flt_cstrlen(s);
}

/* ---- Altitude decimal parsing, validation, normalization, comparison ---- */

typedef struct {
    const char *int_start;
    ULONG       int_len;     /* without leading zeros; 0 means value 0 */
    const char *frac_start;
    ULONG       frac_len;    /* without trailing zeros */
} FltParsedAlt;

INTERNAL BOOL flt_parse_alt_internal(const char *s, ULONG len, FltParsedAlt *out) {
    if (s == NULL || len == 0u || out == NULL) {
        return FALSE;
    }
    ULONG dot_pos = len;
    for (ULONG i = 0u; i < len; i++) {
        char c = s[i];
        if (c == '.') {
            if (dot_pos != len) {
                return FALSE; /* multiple decimal points */
            }
            if (i == 0u || i + 1u == len) {
                return FALSE; /* leading or trailing dot */
            }
            dot_pos = i;
        } else if (!flt_is_digit(c)) {
            return FALSE;
        }
    }

    const char *is = s;
    ULONG il = (dot_pos == len) ? len : dot_pos;
    while (il > 0u && *is == '0') {
        is++;
        il--;
    }

    const char *fs = NULL;
    ULONG fl = 0u;
    if (dot_pos < len) {
        fs = s + dot_pos + 1u;
        fl = len - dot_pos - 1u;
        while (fl > 0u && fs[fl - 1u] == '0') {
            fl--;
        }
    }

    out->int_start = is;
    out->int_len = il;
    out->frac_start = fs;
    out->frac_len = fl;
    return TRUE;
}

INTERNAL int32_t flt_cmp_parsed_alt(const FltParsedAlt *a, const FltParsedAlt *b) {
    if (a->int_len != b->int_len) {
        return (a->int_len < b->int_len) ? -1 : 1;
    }
    for (ULONG i = 0u; i < a->int_len; i++) {
        if (a->int_start[i] != b->int_start[i]) {
            return (a->int_start[i] < b->int_start[i]) ? -1 : 1;
        }
    }
    ULONG min_frac = (a->frac_len < b->frac_len) ? a->frac_len : b->frac_len;
    for (ULONG i = 0u; i < min_frac; i++) {
        if (a->frac_start[i] != b->frac_start[i]) {
            return (a->frac_start[i] < b->frac_start[i]) ? -1 : 1;
        }
    }
    if (a->frac_len == b->frac_len) {
        return 0;
    }
    return (a->frac_len < b->frac_len) ? -1 : 1;
}

INTERNAL HRESULT flt_normalize_alt_internal(
    const char *s,
    ULONG len,
    char *out_buf,
    ULONG out_cap,
    ULONG *out_len
) {
    FltParsedAlt p;
    if (!flt_parse_alt_internal(s, len, &p)) {
        return E_INVALIDARG;
    }
    ULONG need_int = (p.int_len == 0u) ? 1u : p.int_len;
    ULONG need = need_int + ((p.frac_len > 0u) ? (1u + p.frac_len) : 0u);
    if (out_len != NULL) {
        *out_len = need;
    }
    if (out_buf == NULL || out_cap < need) {
        return HR_ERROR_INSUFFICIENT_BUFFER;
    }
    ULONG pos = 0u;
    if (p.int_len == 0u) {
        out_buf[pos++] = '0';
    } else {
        for (ULONG i = 0u; i < p.int_len; i++) {
            out_buf[pos++] = p.int_start[i];
        }
    }
    if (p.frac_len > 0u) {
        out_buf[pos++] = '.';
        for (ULONG i = 0u; i < p.frac_len; i++) {
            out_buf[pos++] = p.frac_start[i];
        }
    }
    if (pos < out_cap) {
        out_buf[pos] = '\0';
    }
    return S_OK;
}

INTERNAL HRESULT flt_parse_alt_uint_internal(const char *s, ULONG len, ULONG *out_int) {
    FltParsedAlt p;
    if (out_int == NULL || !flt_parse_alt_internal(s, len, &p)) {
        return E_INVALIDARG;
    }
    uint64_t val = 0u;
    for (ULONG i = 0u; i < p.int_len; i++) {
        val = val * 10u + (uint64_t)(p.int_start[i] - '0');
        if (val > 0xFFFFFFFFu) {
            return E_INVALIDARG;
        }
    }
    *out_int = (ULONG)val;
    return S_OK;
}

INTERNAL ULONG flt_classify_int_internal(ULONG int_part) {
    for (ULONG i = 0u; i < FLT_GROUP_BAND_COUNT; i++) {
        if (int_part >= g_group_bands[i].min_alt && int_part <= g_group_bands[i].max_alt) {
            return g_group_bands[i].group_id;
        }
    }
    return FLT_GROUP_UNKNOWN;
}

/* ---- Pool lookup & sorting helpers ---- */

INTERNAL int32_t flt_find_filter_slot_by_id(ULONG id) {
    if (id == 0u) {
        return -1;
    }
    for (ULONG i = 0u; i < FLT_MAX_FILTERS; i++) {
        if (g_filters[i].active && g_filters[i].id == id) {
            return (int32_t)i;
        }
    }
    return -1;
}

INTERNAL int32_t flt_find_filter_slot_by_name(const char *name, ULONG name_len) {
    for (ULONG i = 0u; i < FLT_MAX_FILTERS; i++) {
        if (g_filters[i].active &&
            flt_strcmp_ci_len(g_filters[i].name, g_filters[i].name_len, name, name_len) == 0) {
            return (int32_t)i;
        }
    }
    return -1;
}

INTERNAL int32_t flt_find_volume_slot_by_id(ULONG id) {
    if (id == 0u) {
        return -1;
    }
    for (ULONG i = 0u; i < FLT_MAX_VOLUMES; i++) {
        if (g_volumes[i].active && g_volumes[i].id == id) {
            return (int32_t)i;
        }
    }
    return -1;
}

INTERNAL int32_t flt_find_volume_slot_by_name(const char *name, ULONG name_len) {
    for (ULONG i = 0u; i < FLT_MAX_VOLUMES; i++) {
        if (g_volumes[i].active &&
            flt_strcmp_ci_len(g_volumes[i].name, g_volumes[i].name_len, name, name_len) == 0) {
            return (int32_t)i;
        }
    }
    return -1;
}

INTERNAL int32_t flt_find_instance_slot_by_id(ULONG id) {
    if (id == 0u) {
        return -1;
    }
    for (ULONG i = 0u; i < FLT_MAX_INSTANCES; i++) {
        if (g_instances[i].active && g_instances[i].id == id) {
            return (int32_t)i;
        }
    }
    return -1;
}

INTERNAL int32_t flt_compare_filter_slots_desc(ULONG sa, ULONG sb) {
    const FltFilterEntry *a = &g_filters[sa];
    const FltFilterEntry *b = &g_filters[sb];
    FltParsedAlt pa, pb;
    flt_parse_alt_internal(a->altitude, a->alt_len, &pa);
    flt_parse_alt_internal(b->altitude, b->alt_len, &pb);
    int32_t cmp = flt_cmp_parsed_alt(&pa, &pb);
    if (cmp != 0) {
        return -cmp; /* descending altitude */
    }
    if (a->frame_id != b->frame_id) {
        return (a->frame_id < b->frame_id) ? -1 : 1;
    }
    return flt_strcmp_ci_len(a->name, a->name_len, b->name, b->name_len);
}

INTERNAL int32_t flt_compare_instance_slots_desc(ULONG sa, ULONG sb) {
    const FltInstanceEntry *a = &g_instances[sa];
    const FltInstanceEntry *b = &g_instances[sb];
    FltParsedAlt pa, pb;
    flt_parse_alt_internal(a->altitude, a->alt_len, &pa);
    flt_parse_alt_internal(b->altitude, b->alt_len, &pb);
    int32_t cmp = flt_cmp_parsed_alt(&pa, &pb);
    if (cmp != 0) {
        return -cmp; /* descending altitude */
    }
    if (a->frame_id != b->frame_id) {
        return (a->frame_id < b->frame_id) ? -1 : 1;
    }
    return flt_strcmp_ci_len(a->name, a->name_len, b->name, b->name_len);
}

INTERNAL void flt_rebuild_filter_order(void) {
    ULONG n = 0u;
    for (ULONG i = 0u; i < FLT_MAX_FILTERS; i++) {
        if (g_filters[i].active) {
            g_filter_order[n++] = i;
        }
    }
    /* Insertion sort keeps order deterministic and avoids recursion. */
    for (ULONG i = 1u; i < n; i++) {
        ULONG key = g_filter_order[i];
        ULONG j = i;
        while (j > 0u && flt_compare_filter_slots_desc(key, g_filter_order[j - 1u]) < 0) {
            g_filter_order[j] = g_filter_order[j - 1u];
            j--;
        }
        g_filter_order[j] = key;
    }
    g_filter_count = n;
}

INTERNAL void flt_rebuild_volume_order(void) {
    ULONG n = 0u;
    for (ULONG i = 0u; i < FLT_MAX_VOLUMES; i++) {
        if (g_volumes[i].active) {
            g_volume_order[n++] = i;
        }
    }
    for (ULONG i = 1u; i < n; i++) {
        ULONG key = g_volume_order[i];
        ULONG j = i;
        while (j > 0u &&
               flt_strcmp_ci_len(
                   g_volumes[key].name, g_volumes[key].name_len,
                   g_volumes[g_volume_order[j - 1u]].name,
                   g_volumes[g_volume_order[j - 1u]].name_len) < 0) {
            g_volume_order[j] = g_volume_order[j - 1u];
            j--;
        }
        g_volume_order[j] = key;
    }
    g_volume_count = n;
}

INTERNAL void flt_rebuild_instance_order(void) {
    ULONG n = 0u;
    for (ULONG i = 0u; i < FLT_MAX_INSTANCES; i++) {
        if (g_instances[i].active) {
            g_instance_order[n++] = i;
        }
    }
    for (ULONG i = 1u; i < n; i++) {
        ULONG key = g_instance_order[i];
        ULONG j = i;
        while (j > 0u && flt_compare_instance_slots_desc(key, g_instance_order[j - 1u]) < 0) {
            g_instance_order[j] = g_instance_order[j - 1u];
            j--;
        }
        g_instance_order[j] = key;
    }
    g_instance_count = n;
}

/* ---- Enumeration handle helpers ---- */

INTERNAL HRESULT flt_alloc_handle(ULONG kind, ULONG target_id, ULONG *out_handle) {
    for (ULONG i = 0u; i < FLT_MAX_FIND_HANDLES; i++) {
        if (!g_handles[i].active) {
            ULONG gen = g_next_handle_gen++;
            if (gen == 0u || gen > 0x0FFFu) {
                g_next_handle_gen = 1u;
                gen = 1u;
            }
            g_handles[i].active = 1u;
            g_handles[i].kind = kind;
            g_handles[i].cursor = 0u;
            g_handles[i].target_id = target_id;
            g_handles[i].generation = gen;
            *out_handle = FLT_HANDLE_MAGIC_BASE | (gen << 5) | i;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

INTERNAL FltFindHandle *flt_lookup_handle(ULONG handle, ULONG expected_kind) {
    if ((handle & 0xFFFF0000u) != FLT_HANDLE_MAGIC_BASE) {
        return NULL;
    }
    ULONG idx = handle & 0x1Fu;
    ULONG gen = (handle >> 5) & 0x0FFFu;
    if (idx >= FLT_MAX_FIND_HANDLES) {
        return NULL;
    }
    FltFindHandle *h = &g_handles[idx];
    if (!h->active || h->generation != gen || h->kind != expected_kind) {
        return NULL;
    }
    return h;
}

INTERNAL HRESULT flt_encode_filter_info(
    const FltFilterEntry *f,
    ULONG info_class,
    BYTE *buf,
    ULONG buf_size,
    ULONG *bytes_returned
) {
    if (bytes_returned == NULL) {
        return E_INVALIDARG;
    }
    ULONG name_bytes = f->name_len * 2u;
    ULONG alt_bytes = f->alt_len * 2u;
    ULONG needed = 0u;

    if (info_class == FilterFullInformation) {
        needed = 14u + name_bytes;
        *bytes_returned = needed;
        if (buf == NULL || buf_size < needed) {
            return HR_ERROR_INSUFFICIENT_BUFFER;
        }
        flt_memzero(buf, needed);
        flt_write_u32(buf, 0u, 0u);
        flt_write_u32(buf, 4u, f->frame_id);
        flt_write_u32(buf, 8u, f->instance_count);
        flt_write_u16(buf, 12u, (USHORT)name_bytes);
        flt_write_utf16le(buf, 14u, f->name, f->name_len);
        return S_OK;
    }

    if (info_class == FilterAggregateBasicInformation ||
        info_class == FilterAggregateStandardInformation) {
        ULONG name_off = 24u;
        ULONG alt_off = name_off + name_bytes;
        needed = alt_off + alt_bytes;
        *bytes_returned = needed;
        if (buf == NULL || buf_size < needed) {
            return HR_ERROR_INSUFFICIENT_BUFFER;
        }
        flt_memzero(buf, needed);
        flt_write_u32(buf, 0u, 0u);
        flt_write_u32(buf, 4u, FLTFL_AGGREGATE_INFO_IS_MINIFILTER);
        flt_write_u32(buf, 8u, f->frame_id);
        flt_write_u32(buf, 12u, f->instance_count);
        flt_write_u16(buf, 16u, (USHORT)name_bytes);
        flt_write_u16(buf, 18u, (USHORT)name_off);
        flt_write_u16(buf, 20u, (USHORT)alt_bytes);
        flt_write_u16(buf, 22u, (USHORT)alt_off);
        flt_write_utf16le(buf, name_off, f->name, f->name_len);
        flt_write_utf16le(buf, alt_off, f->altitude, f->alt_len);
        return S_OK;
    }

    return E_INVALIDARG;
}

INTERNAL HRESULT flt_encode_volume_info(
    const FltVolumeEntry *v,
    ULONG info_class,
    BYTE *buf,
    ULONG buf_size,
    ULONG *bytes_returned
) {
    if (bytes_returned == NULL) {
        return E_INVALIDARG;
    }
    ULONG name_bytes = v->name_len * 2u;
    ULONG needed = 0u;

    if (info_class == FilterVolumeBasicInformation) {
        needed = 2u + name_bytes;
        *bytes_returned = needed;
        if (buf == NULL || buf_size < needed) {
            return HR_ERROR_INSUFFICIENT_BUFFER;
        }
        flt_memzero(buf, needed);
        flt_write_u16(buf, 0u, (USHORT)name_bytes);
        flt_write_utf16le(buf, 2u, v->name, v->name_len);
        return S_OK;
    }

    if (info_class == FilterVolumeStandardInformation) {
        needed = 18u + name_bytes;
        *bytes_returned = needed;
        if (buf == NULL || buf_size < needed) {
            return HR_ERROR_INSUFFICIENT_BUFFER;
        }
        flt_memzero(buf, needed);
        flt_write_u32(buf, 0u, 0u);
        flt_write_u32(buf, 4u, v->flags);
        flt_write_u32(buf, 8u, v->frame_id);
        flt_write_u32(buf, 12u, v->fs_type);
        flt_write_u16(buf, 16u, (USHORT)name_bytes);
        flt_write_utf16le(buf, 18u, v->name, v->name_len);
        return S_OK;
    }

    return E_INVALIDARG;
}

INTERNAL HRESULT flt_encode_instance_info(
    const FltInstanceEntry *inst,
    ULONG info_class,
    BYTE *buf,
    ULONG buf_size,
    ULONG *bytes_returned
) {
    if (bytes_returned == NULL) {
        return E_INVALIDARG;
    }
    ULONG name_bytes = inst->name_len * 2u;
    ULONG alt_bytes = inst->alt_len * 2u;

    if (info_class == InstanceBasicInformation) {
        ULONG needed = 8u + name_bytes;
        *bytes_returned = needed;
        if (buf == NULL || buf_size < needed) {
            return HR_ERROR_INSUFFICIENT_BUFFER;
        }
        flt_memzero(buf, needed);
        flt_write_u32(buf, 0u, 0u);
        flt_write_u16(buf, 4u, (USHORT)name_bytes);
        flt_write_u16(buf, 6u, (USHORT)8u);
        flt_write_utf16le(buf, 8u, inst->name, inst->name_len);
        return S_OK;
    }

    if (info_class == InstancePartialInformation) {
        ULONG name_off = 12u;
        ULONG alt_off = name_off + name_bytes;
        ULONG needed = alt_off + alt_bytes;
        *bytes_returned = needed;
        if (buf == NULL || buf_size < needed) {
            return HR_ERROR_INSUFFICIENT_BUFFER;
        }
        flt_memzero(buf, needed);
        flt_write_u32(buf, 0u, 0u);
        flt_write_u16(buf, 4u, (USHORT)name_bytes);
        flt_write_u16(buf, 6u, (USHORT)name_off);
        flt_write_u16(buf, 8u, (USHORT)alt_bytes);
        flt_write_u16(buf, 10u, (USHORT)alt_off);
        flt_write_utf16le(buf, name_off, inst->name, inst->name_len);
        flt_write_utf16le(buf, alt_off, inst->altitude, inst->alt_len);
        return S_OK;
    }

    if (info_class == InstanceFullInformation ||
        info_class == InstanceAggregateStandardInformation) {
        int32_t vs = flt_find_volume_slot_by_id(inst->volume_id);
        int32_t fs = flt_find_filter_slot_by_id(inst->filter_id);
        const char *vname = (vs >= 0) ? g_volumes[vs].name : "";
        ULONG vlen = (vs >= 0) ? g_volumes[vs].name_len : 0u;
        const char *fname = (fs >= 0) ? g_filters[fs].name : "";
        ULONG flen = (fs >= 0) ? g_filters[fs].name_len : 0u;
        ULONG vbytes = vlen * 2u;
        ULONG fbytes = flen * 2u;
        ULONG name_off = 20u;
        ULONG alt_off = name_off + name_bytes;
        ULONG vol_off = alt_off + alt_bytes;
        ULONG flt_off = vol_off + vbytes;
        ULONG needed = flt_off + fbytes;
        *bytes_returned = needed;
        if (buf == NULL || buf_size < needed) {
            return HR_ERROR_INSUFFICIENT_BUFFER;
        }
        flt_memzero(buf, needed);
        flt_write_u32(buf, 0u, 0u);
        flt_write_u16(buf, 4u, (USHORT)name_bytes);
        flt_write_u16(buf, 6u, (USHORT)name_off);
        flt_write_u16(buf, 8u, (USHORT)alt_bytes);
        flt_write_u16(buf, 10u, (USHORT)alt_off);
        flt_write_u16(buf, 12u, (USHORT)vbytes);
        flt_write_u16(buf, 14u, (USHORT)vol_off);
        flt_write_u16(buf, 16u, (USHORT)fbytes);
        flt_write_u16(buf, 18u, (USHORT)flt_off);
        flt_write_utf16le(buf, name_off, inst->name, inst->name_len);
        flt_write_utf16le(buf, alt_off, inst->altitude, inst->alt_len);
        flt_write_utf16le(buf, vol_off, vname, vlen);
        flt_write_utf16le(buf, flt_off, fname, flen);
        return S_OK;
    }

    return E_INVALIDARG;
}

/* ---- Exported utility & scratch buffer ---- */

WASM_EXPORT BYTE *flt_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT ULONG flt_get_scratch_size(void) {
    return FLT_SCRATCH_SIZE;
}

WASM_EXPORT void flt_reset(void) {
    flt_memzero(g_filters, sizeof(g_filters));
    flt_memzero(g_filter_order, sizeof(g_filter_order));
    flt_memzero(g_volumes, sizeof(g_volumes));
    flt_memzero(g_volume_order, sizeof(g_volume_order));
    flt_memzero(g_instances, sizeof(g_instances));
    flt_memzero(g_instance_order, sizeof(g_instance_order));
    flt_memzero(g_handles, sizeof(g_handles));
    flt_memzero(g_scratch, sizeof(g_scratch));
    g_filter_count = 0u;
    g_volume_count = 0u;
    g_instance_count = 0u;
    g_next_filter_id = 1u;
    g_next_volume_id = 1u;
    g_next_instance_id = 1u;
    g_next_handle_gen = 1u;
}

/* ---- Exported altitude functions ---- */

WASM_EXPORT HRESULT FltLibValidateAltitude(const char *alt, ULONG alt_len) {
    ULONG len = flt_effective_len(alt, alt_len);
    FltParsedAlt p;
    return flt_parse_alt_internal(alt, len, &p) ? S_OK : E_INVALIDARG;
}

WASM_EXPORT HRESULT FltLibCompareAltitudes(
    const char *a,
    ULONG a_len,
    const char *b,
    ULONG b_len,
    int32_t *out_cmp
) {
    if (out_cmp == NULL) {
        return E_INVALIDARG;
    }
    ULONG al = flt_effective_len(a, a_len);
    ULONG bl = flt_effective_len(b, b_len);
    FltParsedAlt pa, pb;
    if (!flt_parse_alt_internal(a, al, &pa) || !flt_parse_alt_internal(b, bl, &pb)) {
        return E_INVALIDARG;
    }
    *out_cmp = flt_cmp_parsed_alt(&pa, &pb);
    return S_OK;
}

WASM_EXPORT HRESULT FltLibNormalizeAltitude(
    const char *alt,
    ULONG alt_len,
    char *out_buf,
    ULONG out_cap,
    ULONG *out_len
) {
    ULONG len = flt_effective_len(alt, alt_len);
    return flt_normalize_alt_internal(alt, len, out_buf, out_cap, out_len);
}

WASM_EXPORT HRESULT FltLibParseAltitudeIntPart(
    const char *alt,
    ULONG alt_len,
    ULONG *out_int
) {
    ULONG len = flt_effective_len(alt, alt_len);
    return flt_parse_alt_uint_internal(alt, len, out_int);
}

/* ---- Exported load order group classification ---- */

WASM_EXPORT ULONG FltLibGetGroupBandCount(void) {
    return FLT_GROUP_BAND_COUNT;
}

WASM_EXPORT HRESULT FltLibGetGroupBandInfo(
    ULONG index,
    ULONG *out_group_id,
    ULONG *out_min_alt,
    ULONG *out_max_alt,
    char *out_name,
    ULONG name_cap,
    ULONG *out_name_len
) {
    if (index >= FLT_GROUP_BAND_COUNT) {
        return E_INVALIDARG;
    }
    const FltGroupBand *b = &g_group_bands[index];
    if (out_group_id != NULL) {
        *out_group_id = b->group_id;
    }
    if (out_min_alt != NULL) {
        *out_min_alt = b->min_alt;
    }
    if (out_max_alt != NULL) {
        *out_max_alt = b->max_alt;
    }
    ULONG nlen = flt_cstrlen(b->name);
    if (out_name_len != NULL) {
        *out_name_len = nlen;
    }
    if (out_name != NULL) {
        if (name_cap < nlen) {
            return HR_ERROR_INSUFFICIENT_BUFFER;
        }
        flt_memcpy(out_name, b->name, nlen);
        if (name_cap > nlen) {
            out_name[nlen] = '\0';
        }
    }
    return S_OK;
}

WASM_EXPORT HRESULT FltLibClassifyAltitude(
    const char *alt,
    ULONG alt_len,
    ULONG *out_group_id
) {
    if (out_group_id == NULL) {
        return E_INVALIDARG;
    }
    ULONG len = flt_effective_len(alt, alt_len);
    ULONG int_part = 0u;
    HRESULT hr = flt_parse_alt_uint_internal(alt, len, &int_part);
    if (hr != S_OK) {
        return hr;
    }
    *out_group_id = flt_classify_int_internal(int_part);
    return S_OK;
}

WASM_EXPORT HRESULT FltLibGetGroupRange(
    ULONG group_id,
    ULONG *out_min_alt,
    ULONG *out_max_alt
) {
    for (ULONG i = 0u; i < FLT_GROUP_BAND_COUNT; i++) {
        if (g_group_bands[i].group_id == group_id) {
            if (out_min_alt != NULL) {
                *out_min_alt = g_group_bands[i].min_alt;
            }
            if (out_max_alt != NULL) {
                *out_max_alt = g_group_bands[i].max_alt;
            }
            return S_OK;
        }
    }
    return HR_ERROR_NOT_FOUND;
}

WASM_EXPORT HRESULT FltLibGetGroupName(
    ULONG group_id,
    char *out_buf,
    ULONG out_cap,
    ULONG *out_len
) {
    for (ULONG i = 0u; i < FLT_GROUP_BAND_COUNT; i++) {
        if (g_group_bands[i].group_id == group_id) {
            ULONG nlen = flt_cstrlen(g_group_bands[i].name);
            if (out_len != NULL) {
                *out_len = nlen;
            }
            if (out_buf == NULL || out_cap < nlen) {
                return HR_ERROR_INSUFFICIENT_BUFFER;
            }
            flt_memcpy(out_buf, g_group_bands[i].name, nlen);
            if (out_cap > nlen) {
                out_buf[nlen] = '\0';
            }
            return S_OK;
        }
    }
    return HR_ERROR_NOT_FOUND;
}

WASM_EXPORT int32_t FltLibIsAltitudeInGroup(
    const char *alt,
    ULONG alt_len,
    ULONG group_id
) {
    ULONG len = flt_effective_len(alt, alt_len);
    ULONG int_part = 0u;
    if (flt_parse_alt_uint_internal(alt, len, &int_part) != S_OK) {
        return -1;
    }
    for (ULONG i = 0u; i < FLT_GROUP_BAND_COUNT; i++) {
        if (g_group_bands[i].group_id == group_id) {
            return (int_part >= g_group_bands[i].min_alt &&
                    int_part <= g_group_bands[i].max_alt) ? 1 : 0;
        }
    }
    return -1;
}

/* ---- Exported Filter / Volume / Instance pool management ---- */

WASM_EXPORT HRESULT FltLibRegisterFilter(
    const char *name,
    ULONG name_len,
    const char *altitude,
    ULONG alt_len,
    ULONG frame_id,
    ULONG flags,
    ULONG *out_filter_id
) {
    ULONG nlen = flt_effective_len(name, name_len);
    ULONG alen = flt_effective_len(altitude, alt_len);
    if (name == NULL || nlen == 0u || nlen >= FLT_MAX_NAME_LEN) {
        return E_INVALIDARG;
    }
    if (altitude == NULL || alen == 0u) {
        return E_INVALIDARG;
    }
    char norm_alt[FLT_MAX_ALTITUDE_LEN];
    ULONG norm_len = 0u;
    HRESULT hr = flt_normalize_alt_internal(
        altitude, alen, norm_alt, FLT_MAX_ALTITUDE_LEN - 1u, &norm_len);
    if (hr != S_OK) {
        return hr;
    }
    if (flt_find_filter_slot_by_name(name, nlen) >= 0) {
        return HR_ERROR_ALREADY_EXISTS;
    }
    int32_t free_slot = -1;
    for (ULONG i = 0u; i < FLT_MAX_FILTERS; i++) {
        if (!g_filters[i].active) {
            free_slot = (int32_t)i;
            break;
        }
    }
    if (free_slot < 0) {
        return E_OUTOFMEMORY;
    }

    ULONG int_part = 0u;
    ULONG group_id = FLT_GROUP_UNKNOWN;
    if (flt_parse_alt_uint_internal(norm_alt, norm_len, &int_part) == S_OK) {
        group_id = flt_classify_int_internal(int_part);
    }

    FltFilterEntry *f = &g_filters[free_slot];
    flt_memzero(f, sizeof(*f));
    f->active = 1u;
    f->id = g_next_filter_id++;
    f->frame_id = frame_id;
    f->flags = flags | FLTFL_FILTER_LOADED;
    f->group_id = group_id;
    f->instance_count = 0u;
    f->name_len = nlen;
    f->alt_len = norm_len;
    flt_memcpy(f->name, name, nlen);
    flt_memcpy(f->altitude, norm_alt, norm_len);

    flt_rebuild_filter_order();
    if (out_filter_id != NULL) {
        *out_filter_id = f->id;
    }
    return S_OK;
}

WASM_EXPORT HRESULT FltLibUnregisterFilter(ULONG filter_id) {
    int32_t slot = flt_find_filter_slot_by_id(filter_id);
    if (slot < 0) {
        return ERROR_FLT_FILTER_NOT_FOUND;
    }
    for (ULONG i = 0u; i < FLT_MAX_INSTANCES; i++) {
        if (g_instances[i].active && g_instances[i].filter_id == filter_id) {
            flt_memzero(&g_instances[i], sizeof(g_instances[i]));
        }
    }
    flt_memzero(&g_filters[slot], sizeof(g_filters[slot]));
    flt_rebuild_instance_order();
    flt_rebuild_filter_order();
    return S_OK;
}

WASM_EXPORT HRESULT FilterLoad(const char *filter_name, ULONG name_len) {
    ULONG nlen = flt_effective_len(filter_name, name_len);
    if (filter_name == NULL || nlen == 0u || nlen >= FLT_MAX_NAME_LEN) {
        return ERROR_FLT_INVALID_NAME_REQUEST;
    }
    int32_t slot = flt_find_filter_slot_by_name(filter_name, nlen);
    if (slot < 0) {
        return ERROR_FLT_FILTER_NOT_FOUND;
    }
    g_filters[slot].flags = (g_filters[slot].flags | FLTFL_FILTER_LOADED) & ~FLTFL_FILTER_UNLOADING;
    return S_OK;
}

WASM_EXPORT HRESULT FilterUnload(const char *filter_name, ULONG name_len) {
    ULONG nlen = flt_effective_len(filter_name, name_len);
    if (filter_name == NULL || nlen == 0u || nlen >= FLT_MAX_NAME_LEN) {
        return ERROR_FLT_INVALID_NAME_REQUEST;
    }
    int32_t slot = flt_find_filter_slot_by_name(filter_name, nlen);
    if (slot < 0) {
        return ERROR_FLT_FILTER_NOT_FOUND;
    }
    return FltLibUnregisterFilter(g_filters[slot].id);
}

WASM_EXPORT HRESULT FltLibRegisterVolume(
    const char *name,
    ULONG name_len,
    const char *dos_name,
    ULONG dos_len,
    ULONG fs_type,
    ULONG device_type,
    ULONG sector_size,
    ULONG *out_volume_id
) {
    ULONG nlen = flt_effective_len(name, name_len);
    ULONG dlen = flt_effective_len(dos_name, dos_len);
    if (name == NULL || nlen == 0u || nlen >= FLT_MAX_NAME_LEN) {
        return E_INVALIDARG;
    }
    if (dlen >= FLT_MAX_DOS_NAME_LEN) {
        return E_INVALIDARG;
    }
    if (flt_find_volume_slot_by_name(name, nlen) >= 0) {
        return ERROR_FLT_VOLUME_ALREADY_MOUNTED;
    }
    int32_t free_slot = -1;
    for (ULONG i = 0u; i < FLT_MAX_VOLUMES; i++) {
        if (!g_volumes[i].active) {
            free_slot = (int32_t)i;
            break;
        }
    }
    if (free_slot < 0) {
        return E_OUTOFMEMORY;
    }
    FltVolumeEntry *v = &g_volumes[free_slot];
    flt_memzero(v, sizeof(*v));
    v->active = 1u;
    v->id = g_next_volume_id++;
    v->fs_type = fs_type;
    v->device_type = device_type;
    v->sector_size = (sector_size == 0u) ? 512u : sector_size;
    v->name_len = nlen;
    flt_memcpy(v->name, name, nlen);
    if (dos_name != NULL && dlen > 0u) {
        v->dos_len = dlen;
        flt_memcpy(v->dos_name, dos_name, dlen);
    }
    flt_rebuild_volume_order();
    if (out_volume_id != NULL) {
        *out_volume_id = v->id;
    }
    return S_OK;
}

WASM_EXPORT HRESULT FltLibUnregisterVolume(ULONG volume_id) {
    int32_t slot = flt_find_volume_slot_by_id(volume_id);
    if (slot < 0) {
        return ERROR_FLT_VOLUME_NOT_FOUND;
    }
    for (ULONG i = 0u; i < FLT_MAX_INSTANCES; i++) {
        if (g_instances[i].active && g_instances[i].volume_id == volume_id) {
            int32_t fs = flt_find_filter_slot_by_id(g_instances[i].filter_id);
            if (fs >= 0 && g_filters[fs].instance_count > 0u) {
                g_filters[fs].instance_count--;
            }
            flt_memzero(&g_instances[i], sizeof(g_instances[i]));
        }
    }
    flt_memzero(&g_volumes[slot], sizeof(g_volumes[slot]));
    flt_rebuild_instance_order();
    flt_rebuild_volume_order();
    return S_OK;
}

WASM_EXPORT HRESULT FilterGetDosName(
    const char *volume_name,
    ULONG name_len,
    char *dos_name,
    ULONG dos_cap,
    ULONG *out_len
) {
    ULONG nlen = flt_effective_len(volume_name, name_len);
    if (volume_name == NULL || nlen == 0u) {
        return E_INVALIDARG;
    }
    int32_t slot = flt_find_volume_slot_by_name(volume_name, nlen);
    if (slot < 0) {
        return ERROR_FLT_VOLUME_NOT_FOUND;
    }
    const FltVolumeEntry *v = &g_volumes[slot];
    if (out_len != NULL) {
        *out_len = v->dos_len;
    }
    if (v->dos_len == 0u) {
        return HR_ERROR_NOT_FOUND;
    }
    if (dos_name == NULL || dos_cap < v->dos_len) {
        return HR_ERROR_INSUFFICIENT_BUFFER;
    }
    flt_memcpy(dos_name, v->dos_name, v->dos_len);
    if (dos_cap > v->dos_len) {
        dos_name[v->dos_len] = '\0';
    }
    return S_OK;
}

WASM_EXPORT HRESULT FltLibCreateInstance(
    ULONG filter_id,
    ULONG volume_id,
    const char *name,
    ULONG name_len,
    const char *altitude,
    ULONG alt_len,
    ULONG flags,
    ULONG *out_instance_id
) {
    int32_t fs = flt_find_filter_slot_by_id(filter_id);
    if (fs < 0) {
        return ERROR_FLT_FILTER_NOT_FOUND;
    }
    int32_t vs = flt_find_volume_slot_by_id(volume_id);
    if (vs < 0) {
        return ERROR_FLT_VOLUME_NOT_FOUND;
    }
    ULONG nlen = flt_effective_len(name, name_len);
    if (name == NULL || nlen == 0u || nlen >= FLT_MAX_NAME_LEN) {
        return E_INVALIDARG;
    }

    const char *alt_src = altitude;
    ULONG alen = flt_effective_len(altitude, alt_len);
    if (alt_src == NULL || alen == 0u) {
        alt_src = g_filters[fs].altitude;
        alen = g_filters[fs].alt_len;
    }
    char norm_alt[FLT_MAX_ALTITUDE_LEN];
    ULONG norm_len = 0u;
    HRESULT hr = flt_normalize_alt_internal(
        alt_src, alen, norm_alt, FLT_MAX_ALTITUDE_LEN - 1u, &norm_len);
    if (hr != S_OK) {
        return hr;
    }

    /* Enforce Filter Manager uniqueness rules on the target volume. */
    for (ULONG i = 0u; i < FLT_MAX_INSTANCES; i++) {
        if (!g_instances[i].active) {
            continue;
        }
        if (g_instances[i].filter_id == filter_id &&
            flt_strcmp_ci_len(g_instances[i].name, g_instances[i].name_len, name, nlen) == 0) {
            return ERROR_FLT_INSTANCE_NAME_COLLISION;
        }
        if (g_instances[i].volume_id == volume_id &&
            g_instances[i].alt_len == norm_len &&
            flt_strcmp_ci_len(g_instances[i].altitude, g_instances[i].alt_len,
                              norm_alt, norm_len) == 0) {
            return ERROR_FLT_INSTANCE_ALTITUDE_COLLISION;
        }
    }

    int32_t free_slot = -1;
    for (ULONG i = 0u; i < FLT_MAX_INSTANCES; i++) {
        if (!g_instances[i].active) {
            free_slot = (int32_t)i;
            break;
        }
    }
    if (free_slot < 0) {
        return E_OUTOFMEMORY;
    }

    ULONG int_part = 0u;
    ULONG group_id = FLT_GROUP_UNKNOWN;
    if (flt_parse_alt_uint_internal(norm_alt, norm_len, &int_part) == S_OK) {
        group_id = flt_classify_int_internal(int_part);
    }

    FltInstanceEntry *inst = &g_instances[free_slot];
    flt_memzero(inst, sizeof(*inst));
    inst->active = 1u;
    inst->id = g_next_instance_id++;
    inst->filter_id = filter_id;
    inst->volume_id = volume_id;
    inst->frame_id = g_filters[fs].frame_id;
    inst->flags = flags;
    inst->group_id = group_id;
    inst->name_len = nlen;
    inst->alt_len = norm_len;
    flt_memcpy(inst->name, name, nlen);
    flt_memcpy(inst->altitude, norm_alt, norm_len);

    g_filters[fs].instance_count++;
    flt_rebuild_instance_order();
    if (out_instance_id != NULL) {
        *out_instance_id = inst->id;
    }
    return S_OK;
}

WASM_EXPORT HRESULT FltLibDeleteInstance(ULONG instance_id) {
    int32_t slot = flt_find_instance_slot_by_id(instance_id);
    if (slot < 0) {
        return ERROR_FLT_INSTANCE_NOT_FOUND;
    }
    int32_t fs = flt_find_filter_slot_by_id(g_instances[slot].filter_id);
    if (fs >= 0 && g_filters[fs].instance_count > 0u) {
        g_filters[fs].instance_count--;
    }
    flt_memzero(&g_instances[slot], sizeof(g_instances[slot]));
    flt_rebuild_instance_order();
    return S_OK;
}

WASM_EXPORT ULONG FltLibGetFilterCount(void) {
    return g_filter_count;
}

WASM_EXPORT ULONG FltLibGetVolumeCount(void) {
    return g_volume_count;
}

WASM_EXPORT ULONG FltLibGetInstanceCount(void) {
    return g_instance_count;
}

WASM_EXPORT HRESULT FltLibGetInstanceOrderForVolume(
    ULONG volume_id,
    ULONG *out_instance_ids,
    ULONG max_count,
    ULONG *out_count
) {
    if (out_count == NULL) {
        return E_INVALIDARG;
    }
    if (flt_find_volume_slot_by_id(volume_id) < 0) {
        return ERROR_FLT_VOLUME_NOT_FOUND;
    }
    ULONG matched = 0u;
    for (ULONG i = 0u; i < g_instance_count; i++) {
        const FltInstanceEntry *inst = &g_instances[g_instance_order[i]];
        if (inst->volume_id == volume_id) {
            if (out_instance_ids != NULL && matched < max_count) {
                out_instance_ids[matched] = inst->id;
            }
            matched++;
        }
    }
    *out_count = matched;
    if (out_instance_ids != NULL && max_count < matched) {
        return HR_ERROR_INSUFFICIENT_BUFFER;
    }
    return S_OK;
}

/* ---- Exported FilterFindFirst / Next / Close ---- */

WASM_EXPORT HRESULT FilterFindFirst(
    ULONG info_class,
    BYTE *buffer,
    ULONG buffer_size,
    ULONG *bytes_returned,
    ULONG *out_handle
) {
    if (bytes_returned == NULL || out_handle == NULL) {
        return E_INVALIDARG;
    }
    if (info_class != FilterFullInformation &&
        info_class != FilterAggregateBasicInformation &&
        info_class != FilterAggregateStandardInformation) {
        return E_INVALIDARG;
    }
    if (g_filter_count == 0u) {
        *bytes_returned = 0u;
        return HR_ERROR_NO_MORE_ITEMS;
    }
    HRESULT hr = flt_encode_filter_info(
        &g_filters[g_filter_order[0]], info_class, buffer, buffer_size, bytes_returned);
    if (hr != S_OK) {
        return hr;
    }
    ULONG handle = 0u;
    hr = flt_alloc_handle(FLT_FIND_FILTER, 0u, &handle);
    if (hr != S_OK) {
        return hr;
    }
    FltFindHandle *h = flt_lookup_handle(handle, FLT_FIND_FILTER);
    h->cursor = 1u;
    *out_handle = handle;
    return S_OK;
}

WASM_EXPORT HRESULT FilterFindNext(
    ULONG handle,
    ULONG info_class,
    BYTE *buffer,
    ULONG buffer_size,
    ULONG *bytes_returned
) {
    if (bytes_returned == NULL) {
        return E_INVALIDARG;
    }
    FltFindHandle *h = flt_lookup_handle(handle, FLT_FIND_FILTER);
    if (h == NULL) {
        return E_HANDLE;
    }
    if (h->cursor >= g_filter_count) {
        *bytes_returned = 0u;
        return HR_ERROR_NO_MORE_ITEMS;
    }
    HRESULT hr = flt_encode_filter_info(
        &g_filters[g_filter_order[h->cursor]], info_class, buffer, buffer_size, bytes_returned);
    if (hr != S_OK) {
        return hr;
    }
    h->cursor++;
    return S_OK;
}

WASM_EXPORT HRESULT FilterFindClose(ULONG handle) {
    FltFindHandle *h = flt_lookup_handle(handle, FLT_FIND_FILTER);
    if (h == NULL) {
        return E_HANDLE;
    }
    flt_memzero(h, sizeof(*h));
    return S_OK;
}

/* ---- Exported FilterVolumeFindFirst / Next / Close ---- */

WASM_EXPORT HRESULT FilterVolumeFindFirst(
    ULONG info_class,
    BYTE *buffer,
    ULONG buffer_size,
    ULONG *bytes_returned,
    ULONG *out_handle
) {
    if (bytes_returned == NULL || out_handle == NULL) {
        return E_INVALIDARG;
    }
    if (info_class != FilterVolumeBasicInformation &&
        info_class != FilterVolumeStandardInformation) {
        return E_INVALIDARG;
    }
    if (g_volume_count == 0u) {
        *bytes_returned = 0u;
        return HR_ERROR_NO_MORE_ITEMS;
    }
    HRESULT hr = flt_encode_volume_info(
        &g_volumes[g_volume_order[0]], info_class, buffer, buffer_size, bytes_returned);
    if (hr != S_OK) {
        return hr;
    }
    ULONG handle = 0u;
    hr = flt_alloc_handle(FLT_FIND_VOLUME, 0u, &handle);
    if (hr != S_OK) {
        return hr;
    }
    FltFindHandle *h = flt_lookup_handle(handle, FLT_FIND_VOLUME);
    h->cursor = 1u;
    *out_handle = handle;
    return S_OK;
}

WASM_EXPORT HRESULT FilterVolumeFindNext(
    ULONG handle,
    ULONG info_class,
    BYTE *buffer,
    ULONG buffer_size,
    ULONG *bytes_returned
) {
    if (bytes_returned == NULL) {
        return E_INVALIDARG;
    }
    FltFindHandle *h = flt_lookup_handle(handle, FLT_FIND_VOLUME);
    if (h == NULL) {
        return E_HANDLE;
    }
    if (h->cursor >= g_volume_count) {
        *bytes_returned = 0u;
        return HR_ERROR_NO_MORE_ITEMS;
    }
    HRESULT hr = flt_encode_volume_info(
        &g_volumes[g_volume_order[h->cursor]], info_class, buffer, buffer_size, bytes_returned);
    if (hr != S_OK) {
        return hr;
    }
    h->cursor++;
    return S_OK;
}

WASM_EXPORT HRESULT FilterVolumeFindClose(ULONG handle) {
    FltFindHandle *h = flt_lookup_handle(handle, FLT_FIND_VOLUME);
    if (h == NULL) {
        return E_HANDLE;
    }
    flt_memzero(h, sizeof(*h));
    return S_OK;
}

/* ---- Exported FilterInstanceFindFirst / Next / Close ---- */

WASM_EXPORT HRESULT FilterInstanceFindFirst(
    const char *filter_name,
    ULONG name_len,
    ULONG info_class,
    BYTE *buffer,
    ULONG buffer_size,
    ULONG *bytes_returned,
    ULONG *out_handle
) {
    if (bytes_returned == NULL || out_handle == NULL || filter_name == NULL) {
        return E_INVALIDARG;
    }
    if (info_class != InstanceBasicInformation &&
        info_class != InstancePartialInformation &&
        info_class != InstanceFullInformation &&
        info_class != InstanceAggregateStandardInformation) {
        return E_INVALIDARG;
    }
    ULONG nlen = flt_effective_len(filter_name, name_len);
    int32_t fs = flt_find_filter_slot_by_name(filter_name, nlen);
    if (fs < 0) {
        return ERROR_FLT_FILTER_NOT_FOUND;
    }
    ULONG filter_id = g_filters[fs].id;
    ULONG first_idx = g_instance_count;
    for (ULONG i = 0u; i < g_instance_count; i++) {
        if (g_instances[g_instance_order[i]].filter_id == filter_id) {
            first_idx = i;
            break;
        }
    }
    if (first_idx >= g_instance_count) {
        *bytes_returned = 0u;
        return HR_ERROR_NO_MORE_ITEMS;
    }
    HRESULT hr = flt_encode_instance_info(
        &g_instances[g_instance_order[first_idx]], info_class, buffer, buffer_size, bytes_returned);
    if (hr != S_OK) {
        return hr;
    }
    ULONG handle = 0u;
    hr = flt_alloc_handle(FLT_FIND_FILTER_INST, filter_id, &handle);
    if (hr != S_OK) {
        return hr;
    }
    FltFindHandle *h = flt_lookup_handle(handle, FLT_FIND_FILTER_INST);
    h->cursor = first_idx + 1u;
    *out_handle = handle;
    return S_OK;
}

WASM_EXPORT HRESULT FilterInstanceFindNext(
    ULONG handle,
    ULONG info_class,
    BYTE *buffer,
    ULONG buffer_size,
    ULONG *bytes_returned
) {
    if (bytes_returned == NULL) {
        return E_INVALIDARG;
    }
    FltFindHandle *h = flt_lookup_handle(handle, FLT_FIND_FILTER_INST);
    if (h == NULL) {
        return E_HANDLE;
    }
    ULONG idx = h->cursor;
    while (idx < g_instance_count &&
           g_instances[g_instance_order[idx]].filter_id != h->target_id) {
        idx++;
    }
    if (idx >= g_instance_count) {
        *bytes_returned = 0u;
        return HR_ERROR_NO_MORE_ITEMS;
    }
    HRESULT hr = flt_encode_instance_info(
        &g_instances[g_instance_order[idx]], info_class, buffer, buffer_size, bytes_returned);
    if (hr != S_OK) {
        return hr;
    }
    h->cursor = idx + 1u;
    return S_OK;
}

WASM_EXPORT HRESULT FilterInstanceFindClose(ULONG handle) {
    FltFindHandle *h = flt_lookup_handle(handle, FLT_FIND_FILTER_INST);
    if (h == NULL) {
        return E_HANDLE;
    }
    flt_memzero(h, sizeof(*h));
    return S_OK;
}

/* ---- Exported FilterVolumeInstanceFindFirst / Next / Close ---- */

WASM_EXPORT HRESULT FilterVolumeInstanceFindFirst(
    const char *volume_name,
    ULONG name_len,
    ULONG info_class,
    BYTE *buffer,
    ULONG buffer_size,
    ULONG *bytes_returned,
    ULONG *out_handle
) {
    if (bytes_returned == NULL || out_handle == NULL || volume_name == NULL) {
        return E_INVALIDARG;
    }
    if (info_class != InstanceBasicInformation &&
        info_class != InstancePartialInformation &&
        info_class != InstanceFullInformation &&
        info_class != InstanceAggregateStandardInformation) {
        return E_INVALIDARG;
    }
    ULONG nlen = flt_effective_len(volume_name, name_len);
    int32_t vs = flt_find_volume_slot_by_name(volume_name, nlen);
    if (vs < 0) {
        return ERROR_FLT_VOLUME_NOT_FOUND;
    }
    ULONG volume_id = g_volumes[vs].id;
    ULONG first_idx = g_instance_count;
    for (ULONG i = 0u; i < g_instance_count; i++) {
        if (g_instances[g_instance_order[i]].volume_id == volume_id) {
            first_idx = i;
            break;
        }
    }
    if (first_idx >= g_instance_count) {
        *bytes_returned = 0u;
        return HR_ERROR_NO_MORE_ITEMS;
    }
    HRESULT hr = flt_encode_instance_info(
        &g_instances[g_instance_order[first_idx]], info_class, buffer, buffer_size, bytes_returned);
    if (hr != S_OK) {
        return hr;
    }
    ULONG handle = 0u;
    hr = flt_alloc_handle(FLT_FIND_VOLUME_INST, volume_id, &handle);
    if (hr != S_OK) {
        return hr;
    }
    FltFindHandle *h = flt_lookup_handle(handle, FLT_FIND_VOLUME_INST);
    h->cursor = first_idx + 1u;
    *out_handle = handle;
    return S_OK;
}

WASM_EXPORT HRESULT FilterVolumeInstanceFindNext(
    ULONG handle,
    ULONG info_class,
    BYTE *buffer,
    ULONG buffer_size,
    ULONG *bytes_returned
) {
    if (bytes_returned == NULL) {
        return E_INVALIDARG;
    }
    FltFindHandle *h = flt_lookup_handle(handle, FLT_FIND_VOLUME_INST);
    if (h == NULL) {
        return E_HANDLE;
    }
    ULONG idx = h->cursor;
    while (idx < g_instance_count &&
           g_instances[g_instance_order[idx]].volume_id != h->target_id) {
        idx++;
    }
    if (idx >= g_instance_count) {
        *bytes_returned = 0u;
        return HR_ERROR_NO_MORE_ITEMS;
    }
    HRESULT hr = flt_encode_instance_info(
        &g_instances[g_instance_order[idx]], info_class, buffer, buffer_size, bytes_returned);
    if (hr != S_OK) {
        return hr;
    }
    h->cursor = idx + 1u;
    return S_OK;
}

WASM_EXPORT HRESULT FilterVolumeInstanceFindClose(ULONG handle) {
    FltFindHandle *h = flt_lookup_handle(handle, FLT_FIND_VOLUME_INST);
    if (h == NULL) {
        return E_HANDLE;
    }
    flt_memzero(h, sizeof(*h));
    return S_OK;
}
