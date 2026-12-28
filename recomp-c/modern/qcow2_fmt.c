/*
 * Standalone freestanding wasm32 QEMU QCOW2 v2/v3 virtual disk image parser
 * and serializer.
 *
 * Implements:
 *   1. QCOW2 header parse/write/validate: magic "QFI\xFB" (0x514649FB),
 *      version 2/3, backing_file_offset/size, cluster_bits (9..21), size,
 *      crypt_method, l1_size, l1_table_offset, refcount_table_offset/clusters,
 *      nb_snapshots, snapshots_offset, and v3 fields (incompatible_features,
 *      compatible_features, autoclear_features, refcount_order, header_length,
 *      compression_type).
 *   2. Header extension table walker (type, length, aligned next offset).
 *   3. L1 table entry decoder/encoder (offset, copied flag refcount==1).
 *   4. L2 table entry decoder/encoder (standard, compressed, zero, unallocated,
 *      copied flag, offset, compressed sector count).
 *   5. Virtual offset to L1/L2/cluster-offset index math and required L1 size.
 *   6. Refcount table entry decoder, cluster-to-refcount table/block index
 *      math, and variable-width (1..64 bit) refcount block entry reader.
 *   7. Snapshot header parser (l1_table_offset, l1_size, id/name slice,
 *      timestamps, vm_state_size, extra_data_size, vm_state_size_large,
 *      disk_size, and 8-byte aligned next snapshot offset).
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  INT32;

#define QCOW2_MODULE_VERSION            0x00010000u

/* ---- Status / error codes ---- */

#define QCOW2_OK                        0
#define QCOW2_ERR_NULL                  (-1)
#define QCOW2_ERR_SIZE                  (-2)
#define QCOW2_ERR_MAGIC                 (-3)
#define QCOW2_ERR_VERSION               (-4)
#define QCOW2_ERR_CLUSTER_BITS          (-5)
#define QCOW2_ERR_ALIGN                 (-6)
#define QCOW2_ERR_CRYPT                 (-7)
#define QCOW2_ERR_REFCOUNT_ORDER        (-8)
#define QCOW2_ERR_HEADER_LEN            (-9)
#define QCOW2_ERR_BOUNDS                (-10)
#define QCOW2_ERR_RESERVED              (-11)
#define QCOW2_ERR_OVERFLOW              (-12)
#define QCOW2_ERR_INDEX                 (-13)
#define QCOW2_ERR_COMPRESSION           (-14)

/* ---- On-disk constants ---- */

#define QCOW2_MAGIC                     0x514649FBu /* "QFI\xFB" */
#define QCOW2_VERSION_2                 2u
#define QCOW2_VERSION_3                 3u

#define QCOW2_HEADER_V2_SIZE            72u
#define QCOW2_HEADER_V3_MIN_SIZE        104u
#define QCOW2_HEADER_V3_FULL_SIZE       112u

#define QCOW2_MIN_CLUSTER_BITS          9u
#define QCOW2_MAX_CLUSTER_BITS          21u
#define QCOW2_DEFAULT_CLUSTER_BITS      16u
#define QCOW2_DEFAULT_REFCOUNT_ORDER    4u /* 16-bit refcounts */
#define QCOW2_MAX_REFCOUNT_ORDER        6u /* 64-bit refcounts */

#define QCOW2_CRYPT_NONE                0u
#define QCOW2_CRYPT_AES                 1u
#define QCOW2_CRYPT_LUKS                2u

#define QCOW2_COMPRESSION_ZLIB          0u
#define QCOW2_COMPRESSION_ZSTD          1u

/* Incompatible feature bits (v3) */
#define QCOW2_INCOMPAT_DIRTY            (1ULL << 0)
#define QCOW2_INCOMPAT_CORRUPT          (1ULL << 1)
#define QCOW2_INCOMPAT_DATA_FILE        (1ULL << 2)
#define QCOW2_INCOMPAT_COMPRESSION      (1ULL << 3)
#define QCOW2_INCOMPAT_EXTL2            (1ULL << 4)

/* Compatible feature bits (v3) */
#define QCOW2_COMPAT_LAZY_REFCOUNTS     (1ULL << 0)

/* Autoclear feature bits (v3) */
#define QCOW2_AUTOCLEAR_BITMAPS         (1ULL << 0)
#define QCOW2_AUTOCLEAR_DATA_FILE_RAW   (1ULL << 1)

/* Header extension types */
#define QCOW2_EXT_MAGIC_END             0x00000000u
#define QCOW2_EXT_MAGIC_BACKING_FORMAT  0xE2792ACAu
#define QCOW2_EXT_MAGIC_FEATURE_TABLE   0x6803F857u
#define QCOW2_EXT_MAGIC_BITMAPS         0x23852875u
#define QCOW2_EXT_MAGIC_CRYPTO_HEADER   0x0537BE77u
#define QCOW2_EXT_MAGIC_DATA_FILE       0x44415441u

/* L1 / L2 / Refcount table entry masks and flags */
#define QCOW2_OFLAG_COPIED              (1ULL << 63)
#define QCOW2_OFLAG_COMPRESSED          (1ULL << 62)
#define QCOW2_OFLAG_ZERO                (1ULL << 0)

#define QCOW2_L1E_OFFSET_MASK           0x00FFFFFFFFFFFE00ULL
#define QCOW2_L1E_RESERVED_MASK         0x7F000000000001FFULL

#define QCOW2_L2E_OFFSET_MASK           0x00FFFFFFFFFFFE00ULL
#define QCOW2_L2E_RESERVED_MASK         0x3F000000000001FEULL

#define QCOW2_REFTABLE_OFFSET_MASK      0xFFFFFFFFFFFFFE00ULL
#define QCOW2_REFTABLE_RESERVED_MASK    0x00000000000001FFULL

/* L2 cluster classification */
#define QCOW2_CLUSTER_UNALLOCATED       0u
#define QCOW2_CLUSTER_NORMAL            1u
#define QCOW2_CLUSTER_COMPRESSED        2u
#define QCOW2_CLUSTER_ZERO_PLAIN        3u
#define QCOW2_CLUSTER_ZERO_ALLOC        4u

/* Header byte offsets */
#define HDR_OFF_MAGIC                   0u
#define HDR_OFF_VERSION                 4u
#define HDR_OFF_BACKING_FILE_OFFSET     8u
#define HDR_OFF_BACKING_FILE_SIZE       16u
#define HDR_OFF_CLUSTER_BITS            20u
#define HDR_OFF_SIZE                    24u
#define HDR_OFF_CRYPT_METHOD            32u
#define HDR_OFF_L1_SIZE                 36u
#define HDR_OFF_L1_TABLE_OFFSET         40u
#define HDR_OFF_REFCOUNT_TABLE_OFFSET   48u
#define HDR_OFF_REFCOUNT_TABLE_CLUSTERS 56u
#define HDR_OFF_NB_SNAPSHOTS            60u
#define HDR_OFF_SNAPSHOTS_OFFSET        64u
#define HDR_OFF_INCOMPAT_FEATURES       72u
#define HDR_OFF_COMPAT_FEATURES         80u
#define HDR_OFF_AUTOCLEAR_FEATURES      88u
#define HDR_OFF_REFCOUNT_ORDER          96u
#define HDR_OFF_HEADER_LENGTH           100u
#define HDR_OFF_COMPRESSION_TYPE        104u

/* Snapshot header base size and offsets */
#define QCOW2_SNAP_HDR_BASE_SIZE        40u
#define SNAP_OFF_L1_TABLE_OFFSET        0u
#define SNAP_OFF_L1_SIZE                8u
#define SNAP_OFF_ID_STR_SIZE            12u
#define SNAP_OFF_NAME_SIZE              14u
#define SNAP_OFF_DATE_SEC               16u
#define SNAP_OFF_DATE_NSEC              20u
#define SNAP_OFF_VM_CLOCK_NSEC          24u
#define SNAP_OFF_VM_STATE_SIZE          32u
#define SNAP_OFF_EXTRA_DATA_SIZE        36u

#define QCOW2_SCRATCH_SIZE              65536u
#define QCOW2_MAX_SNAP_STR              512u

/* ---- Internal structures ---- */

typedef struct {
    DWORD magic;
    DWORD version;
    QWORD backing_file_offset;
    DWORD backing_file_size;
    DWORD cluster_bits;
    QWORD size;
    DWORD crypt_method;
    DWORD l1_size;
    QWORD l1_table_offset;
    QWORD refcount_table_offset;
    DWORD refcount_table_clusters;
    DWORD nb_snapshots;
    QWORD snapshots_offset;
    QWORD incompatible_features;
    QWORD compatible_features;
    QWORD autoclear_features;
    DWORD refcount_order;
    DWORD header_length;
    BYTE  compression_type;
    BYTE  valid;
    BYTE  pad[2];
} qcow2_header_t;

typedef struct {
    QWORD raw;
    QWORD offset;
    BYTE  copied;
    BYTE  reserved_ok;
    BYTE  valid;
    BYTE  pad;
} qcow2_l1_entry_t;

typedef struct {
    QWORD raw;
    QWORD offset;
    DWORD cluster_type;
    DWORD nb_sectors;
    BYTE  copied;
    BYTE  compressed;
    BYTE  zero;
    BYTE  reserved_ok;
} qcow2_l2_entry_t;

typedef struct {
    QWORD l1_table_offset;
    DWORD l1_size;
    DWORD id_str_offset;
    DWORD id_str_size;
    DWORD name_offset;
    DWORD name_size;
    DWORD date_sec;
    DWORD date_nsec;
    QWORD vm_clock_nsec;
    DWORD vm_state_size;
    DWORD extra_data_size;
    QWORD vm_state_size_large;
    QWORD disk_size;
    QWORD icount;
    DWORD total_size;
    BYTE  has_vm_state_large;
    BYTE  has_disk_size;
    BYTE  has_icount;
    BYTE  valid;
} qcow2_snapshot_t;

typedef struct {
    DWORD ext_type;
    DWORD data_offset;
    DWORD data_length;
    DWORD next_offset;
    BYTE  is_end;
    BYTE  valid;
    BYTE  pad[2];
} qcow2_ext_t;

/* ---- Static module state (keeps wasm32 stack tiny) ---- */

static BYTE g_scratch[QCOW2_SCRATCH_SIZE];
static qcow2_header_t g_hdr;
static qcow2_l1_entry_t g_l1;
static qcow2_l2_entry_t g_l2;
static qcow2_snapshot_t g_snap;
static qcow2_ext_t g_ext;

/* ---- Freestanding memory & big-endian helpers ---- */

INTERNAL void zero_bytes(BYTE *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void copy_bytes(BYTE *dst, const BYTE *src, DWORD len) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const volatile BYTE *s = (const volatile BYTE *)src;
    DWORD i;
    for (i = 0u; i < len; i++) {
        d[i] = s[i];
    }
}

INTERNAL WORD read_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL DWORD read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           ((DWORD)p[3]);
}

INTERNAL QWORD read_be64(const BYTE *p) {
    QWORD hi = (QWORD)read_be32(p);
    QWORD lo = (QWORD)read_be32(p + 4u);
    return (hi << 32) | lo;
}

INTERNAL void write_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8)  & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL void write_be64(BYTE *p, QWORD v) {
    write_be32(p,      (DWORD)(v >> 32));
    write_be32(p + 4u, (DWORD)(v & 0xFFFFFFFFULL));
}

INTERNAL DWORD align_up_8(DWORD v) {
    return (v + 7u) & ~7u;
}

INTERNAL INT32 is_cluster_bits_valid(DWORD cluster_bits) {
    return (cluster_bits >= QCOW2_MIN_CLUSTER_BITS &&
            cluster_bits <= QCOW2_MAX_CLUSTER_BITS) ? 1 : 0;
}

INTERNAL INT32 is_cluster_aligned(QWORD off, DWORD cluster_bits) {
    QWORD mask = (1ULL << cluster_bits) - 1ULL;
    return ((off & mask) == 0ULL) ? 1 : 0;
}

/* ---- Module info & scratch buffer exports ---- */

WASM_EXPORT DWORD qcow2_module_version(void) {
    return QCOW2_MODULE_VERSION;
}

WASM_EXPORT BYTE *qcow2_get_scratch_buf(void) {
    return g_scratch;
}

WASM_EXPORT DWORD qcow2_get_scratch_size(void) {
    return QCOW2_SCRATCH_SIZE;
}

WASM_EXPORT void qcow2_reset_state(void) {
    zero_bytes((BYTE *)&g_hdr, (DWORD)sizeof(g_hdr));
    zero_bytes((BYTE *)&g_l1,  (DWORD)sizeof(g_l1));
    zero_bytes((BYTE *)&g_l2,  (DWORD)sizeof(g_l2));
    zero_bytes((BYTE *)&g_snap,(DWORD)sizeof(g_snap));
    zero_bytes((BYTE *)&g_ext, (DWORD)sizeof(g_ext));
}

/* ---- Header parse / validate / serialize ---- */

INTERNAL INT32 validate_header_struct(const qcow2_header_t *h) {
    if (h->magic != QCOW2_MAGIC) {
        return QCOW2_ERR_MAGIC;
    }
    if (h->version != QCOW2_VERSION_2 && h->version != QCOW2_VERSION_3) {
        return QCOW2_ERR_VERSION;
    }
    if (!is_cluster_bits_valid(h->cluster_bits)) {
        return QCOW2_ERR_CLUSTER_BITS;
    }
    if (h->crypt_method > QCOW2_CRYPT_LUKS) {
        return QCOW2_ERR_CRYPT;
    }
    if (h->l1_table_offset != 0ULL &&
        !is_cluster_aligned(h->l1_table_offset, h->cluster_bits)) {
        return QCOW2_ERR_ALIGN;
    }
    if (h->refcount_table_offset != 0ULL &&
        !is_cluster_aligned(h->refcount_table_offset, h->cluster_bits)) {
        return QCOW2_ERR_ALIGN;
    }
    if (h->snapshots_offset != 0ULL && (h->snapshots_offset & 7ULL) != 0ULL) {
        return QCOW2_ERR_ALIGN;
    }
    if (h->version == QCOW2_VERSION_3) {
        if (h->refcount_order > QCOW2_MAX_REFCOUNT_ORDER) {
            return QCOW2_ERR_REFCOUNT_ORDER;
        }
        if (h->header_length < QCOW2_HEADER_V3_MIN_SIZE ||
            (h->header_length & 7u) != 0u) {
            return QCOW2_ERR_HEADER_LEN;
        }
        if (h->header_length > HDR_OFF_COMPRESSION_TYPE &&
            h->compression_type > QCOW2_COMPRESSION_ZSTD) {
            return QCOW2_ERR_COMPRESSION;
        }
    }
    return QCOW2_OK;
}

WASM_EXPORT INT32 qcow2_header_parse(const BYTE *buf, DWORD len) {
    qcow2_header_t h;
    INT32 rc;

    if (!buf) {
        return QCOW2_ERR_NULL;
    }
    if (len < QCOW2_HEADER_V2_SIZE) {
        return QCOW2_ERR_SIZE;
    }

    zero_bytes((BYTE *)&h, (DWORD)sizeof(h));
    h.magic                   = read_be32(buf + HDR_OFF_MAGIC);
    h.version                 = read_be32(buf + HDR_OFF_VERSION);
    h.backing_file_offset     = read_be64(buf + HDR_OFF_BACKING_FILE_OFFSET);
    h.backing_file_size       = read_be32(buf + HDR_OFF_BACKING_FILE_SIZE);
    h.cluster_bits            = read_be32(buf + HDR_OFF_CLUSTER_BITS);
    h.size                    = read_be64(buf + HDR_OFF_SIZE);
    h.crypt_method            = read_be32(buf + HDR_OFF_CRYPT_METHOD);
    h.l1_size                 = read_be32(buf + HDR_OFF_L1_SIZE);
    h.l1_table_offset         = read_be64(buf + HDR_OFF_L1_TABLE_OFFSET);
    h.refcount_table_offset   = read_be64(buf + HDR_OFF_REFCOUNT_TABLE_OFFSET);
    h.refcount_table_clusters = read_be32(buf + HDR_OFF_REFCOUNT_TABLE_CLUSTERS);
    h.nb_snapshots            = read_be32(buf + HDR_OFF_NB_SNAPSHOTS);
    h.snapshots_offset        = read_be64(buf + HDR_OFF_SNAPSHOTS_OFFSET);

    if (h.magic != QCOW2_MAGIC) {
        return QCOW2_ERR_MAGIC;
    }
    if (h.version == QCOW2_VERSION_2) {
        h.refcount_order = QCOW2_DEFAULT_REFCOUNT_ORDER;
        h.header_length  = QCOW2_HEADER_V2_SIZE;
    } else if (h.version == QCOW2_VERSION_3) {
        if (len < QCOW2_HEADER_V3_MIN_SIZE) {
            return QCOW2_ERR_SIZE;
        }
        h.incompatible_features = read_be64(buf + HDR_OFF_INCOMPAT_FEATURES);
        h.compatible_features   = read_be64(buf + HDR_OFF_COMPAT_FEATURES);
        h.autoclear_features    = read_be64(buf + HDR_OFF_AUTOCLEAR_FEATURES);
        h.refcount_order        = read_be32(buf + HDR_OFF_REFCOUNT_ORDER);
        h.header_length         = read_be32(buf + HDR_OFF_HEADER_LENGTH);
        if (h.header_length > HDR_OFF_COMPRESSION_TYPE &&
            len > HDR_OFF_COMPRESSION_TYPE) {
            h.compression_type = buf[HDR_OFF_COMPRESSION_TYPE];
        }
    } else {
        return QCOW2_ERR_VERSION;
    }

    rc = validate_header_struct(&h);
    if (rc != QCOW2_OK) {
        return rc;
    }

    h.valid = 1u;
    copy_bytes((BYTE *)&g_hdr, (const BYTE *)&h, (DWORD)sizeof(h));
    return QCOW2_OK;
}

WASM_EXPORT INT32 qcow2_header_parse_scratch(DWORD len) {
    if (len > QCOW2_SCRATCH_SIZE) {
        return QCOW2_ERR_BOUNDS;
    }
    return qcow2_header_parse(g_scratch, len);
}

/* Header builder setters for qcow2_header_write */
WASM_EXPORT void qcow2_header_init_defaults(DWORD version, DWORD cluster_bits, QWORD disk_size) {
    zero_bytes((BYTE *)&g_hdr, (DWORD)sizeof(g_hdr));
    g_hdr.magic        = QCOW2_MAGIC;
    g_hdr.version      = (version == QCOW2_VERSION_2) ? QCOW2_VERSION_2 : QCOW2_VERSION_3;
    g_hdr.cluster_bits = cluster_bits;
    g_hdr.size         = disk_size;
    g_hdr.crypt_method = QCOW2_CRYPT_NONE;
    g_hdr.refcount_order = QCOW2_DEFAULT_REFCOUNT_ORDER;
    g_hdr.header_length  = (g_hdr.version == QCOW2_VERSION_2)
        ? QCOW2_HEADER_V2_SIZE
        : QCOW2_HEADER_V3_MIN_SIZE;
    if (is_cluster_bits_valid(cluster_bits)) {
        QWORD csize = 1ULL << cluster_bits;
        QWORD l2_entries = csize >> 3;
        QWORD clusters = (disk_size + csize - 1ULL) / csize;
        g_hdr.l1_size = (DWORD)((clusters + l2_entries - 1ULL) / l2_entries);
        g_hdr.refcount_table_offset = csize;
        g_hdr.refcount_table_clusters = 1u;
        g_hdr.l1_table_offset = csize * 3ULL;
    }
    g_hdr.valid = 1u;
}

WASM_EXPORT void qcow2_header_set_backing(QWORD offset, DWORD size) {
    g_hdr.backing_file_offset = offset;
    g_hdr.backing_file_size = size;
}

WASM_EXPORT void qcow2_header_set_crypt_method(DWORD crypt_method) {
    g_hdr.crypt_method = crypt_method;
}

WASM_EXPORT void qcow2_header_set_l1(DWORD l1_size, QWORD l1_table_offset) {
    g_hdr.l1_size = l1_size;
    g_hdr.l1_table_offset = l1_table_offset;
}

WASM_EXPORT void qcow2_header_set_refcount_table(QWORD offset, DWORD clusters) {
    g_hdr.refcount_table_offset = offset;
    g_hdr.refcount_table_clusters = clusters;
}

WASM_EXPORT void qcow2_header_set_snapshots(DWORD nb_snapshots, QWORD snapshots_offset) {
    g_hdr.nb_snapshots = nb_snapshots;
    g_hdr.snapshots_offset = snapshots_offset;
}

WASM_EXPORT void qcow2_header_set_v3_features(
    QWORD incompat,
    QWORD compat,
    QWORD autoclear,
    DWORD refcount_order,
    DWORD header_length,
    BYTE  compression_type
) {
    g_hdr.incompatible_features = incompat;
    g_hdr.compatible_features = compat;
    g_hdr.autoclear_features = autoclear;
    g_hdr.refcount_order = refcount_order;
    g_hdr.header_length = header_length;
    g_hdr.compression_type = compression_type;
}

WASM_EXPORT INT32 qcow2_header_write(BYTE *out, DWORD out_cap) {
    DWORD needed;
    INT32 rc;

    if (!out) {
        return QCOW2_ERR_NULL;
    }
    rc = validate_header_struct(&g_hdr);
    if (rc != QCOW2_OK) {
        return rc;
    }

    if (g_hdr.version == QCOW2_VERSION_2) {
        needed = QCOW2_HEADER_V2_SIZE;
    } else {
        needed = g_hdr.header_length;
        if (needed < QCOW2_HEADER_V3_MIN_SIZE) {
            needed = QCOW2_HEADER_V3_MIN_SIZE;
        }
    }
    if (out_cap < needed) {
        return QCOW2_ERR_SIZE;
    }

    zero_bytes(out, needed);
    write_be32(out + HDR_OFF_MAGIC,                   g_hdr.magic);
    write_be32(out + HDR_OFF_VERSION,                 g_hdr.version);
    write_be64(out + HDR_OFF_BACKING_FILE_OFFSET,     g_hdr.backing_file_offset);
    write_be32(out + HDR_OFF_BACKING_FILE_SIZE,       g_hdr.backing_file_size);
    write_be32(out + HDR_OFF_CLUSTER_BITS,            g_hdr.cluster_bits);
    write_be64(out + HDR_OFF_SIZE,                    g_hdr.size);
    write_be32(out + HDR_OFF_CRYPT_METHOD,            g_hdr.crypt_method);
    write_be32(out + HDR_OFF_L1_SIZE,                 g_hdr.l1_size);
    write_be64(out + HDR_OFF_L1_TABLE_OFFSET,         g_hdr.l1_table_offset);
    write_be64(out + HDR_OFF_REFCOUNT_TABLE_OFFSET,   g_hdr.refcount_table_offset);
    write_be32(out + HDR_OFF_REFCOUNT_TABLE_CLUSTERS, g_hdr.refcount_table_clusters);
    write_be32(out + HDR_OFF_NB_SNAPSHOTS,            g_hdr.nb_snapshots);
    write_be64(out + HDR_OFF_SNAPSHOTS_OFFSET,        g_hdr.snapshots_offset);

    if (g_hdr.version == QCOW2_VERSION_3) {
        write_be64(out + HDR_OFF_INCOMPAT_FEATURES,  g_hdr.incompatible_features);
        write_be64(out + HDR_OFF_COMPAT_FEATURES,    g_hdr.compatible_features);
        write_be64(out + HDR_OFF_AUTOCLEAR_FEATURES, g_hdr.autoclear_features);
        write_be32(out + HDR_OFF_REFCOUNT_ORDER,     g_hdr.refcount_order);
        write_be32(out + HDR_OFF_HEADER_LENGTH,      needed);
        if (needed > HDR_OFF_COMPRESSION_TYPE) {
            out[HDR_OFF_COMPRESSION_TYPE] = g_hdr.compression_type;
        }
    }

    return (INT32)needed;
}

WASM_EXPORT INT32 qcow2_header_write_scratch(DWORD out_cap) {
    if (out_cap > QCOW2_SCRATCH_SIZE) {
        out_cap = QCOW2_SCRATCH_SIZE;
    }
    return qcow2_header_write(g_scratch, out_cap);
}

/* Header field getters */
WASM_EXPORT DWORD qcow2_hdr_get_magic(void)                   { return g_hdr.magic; }
WASM_EXPORT DWORD qcow2_hdr_get_version(void)                 { return g_hdr.version; }
WASM_EXPORT QWORD qcow2_hdr_get_backing_file_offset(void)     { return g_hdr.backing_file_offset; }
WASM_EXPORT DWORD qcow2_hdr_get_backing_file_size(void)       { return g_hdr.backing_file_size; }
WASM_EXPORT DWORD qcow2_hdr_get_cluster_bits(void)            { return g_hdr.cluster_bits; }
WASM_EXPORT DWORD qcow2_hdr_get_cluster_size(void)            { return is_cluster_bits_valid(g_hdr.cluster_bits) ? (1u << g_hdr.cluster_bits) : 0u; }
WASM_EXPORT QWORD qcow2_hdr_get_size(void)                    { return g_hdr.size; }
WASM_EXPORT DWORD qcow2_hdr_get_crypt_method(void)            { return g_hdr.crypt_method; }
WASM_EXPORT DWORD qcow2_hdr_get_l1_size(void)                 { return g_hdr.l1_size; }
WASM_EXPORT QWORD qcow2_hdr_get_l1_table_offset(void)         { return g_hdr.l1_table_offset; }
WASM_EXPORT QWORD qcow2_hdr_get_refcount_table_offset(void)   { return g_hdr.refcount_table_offset; }
WASM_EXPORT DWORD qcow2_hdr_get_refcount_table_clusters(void) { return g_hdr.refcount_table_clusters; }
WASM_EXPORT DWORD qcow2_hdr_get_nb_snapshots(void)            { return g_hdr.nb_snapshots; }
WASM_EXPORT QWORD qcow2_hdr_get_snapshots_offset(void)        { return g_hdr.snapshots_offset; }
WASM_EXPORT QWORD qcow2_hdr_get_incompat_features(void)       { return g_hdr.incompatible_features; }
WASM_EXPORT QWORD qcow2_hdr_get_compat_features(void)         { return g_hdr.compatible_features; }
WASM_EXPORT QWORD qcow2_hdr_get_autoclear_features(void)      { return g_hdr.autoclear_features; }
WASM_EXPORT DWORD qcow2_hdr_get_refcount_order(void)          { return g_hdr.refcount_order; }
WASM_EXPORT DWORD qcow2_hdr_get_refcount_bits(void)           { return (g_hdr.refcount_order <= QCOW2_MAX_REFCOUNT_ORDER) ? (1u << g_hdr.refcount_order) : 0u; }
WASM_EXPORT DWORD qcow2_hdr_get_header_length(void)           { return g_hdr.header_length; }
WASM_EXPORT BYTE  qcow2_hdr_get_compression_type(void)        { return g_hdr.compression_type; }
WASM_EXPORT BYTE  qcow2_hdr_is_valid(void)                    { return g_hdr.valid; }

/* ---- Header extension parser ---- */

WASM_EXPORT INT32 qcow2_ext_parse(const BYTE *buf, DWORD len, DWORD offset) {
    DWORD ext_type;
    DWORD ext_len;
    DWORD aligned;

    zero_bytes((BYTE *)&g_ext, (DWORD)sizeof(g_ext));
    if (!buf) {
        return QCOW2_ERR_NULL;
    }
    if (offset > len || (len - offset) < 8u) {
        return QCOW2_ERR_BOUNDS;
    }

    ext_type = read_be32(buf + offset);
    ext_len  = read_be32(buf + offset + 4u);
    g_ext.ext_type = ext_type;
    g_ext.data_offset = offset + 8u;
    g_ext.data_length = ext_len;

    if (ext_type == QCOW2_EXT_MAGIC_END) {
        g_ext.is_end = 1u;
        g_ext.next_offset = offset + 8u;
        g_ext.valid = 1u;
        return QCOW2_OK;
    }

    if (ext_len > (len - (offset + 8u))) {
        return QCOW2_ERR_BOUNDS;
    }
    aligned = align_up_8(ext_len);
    if (aligned > (len - (offset + 8u))) {
        return QCOW2_ERR_BOUNDS;
    }

    g_ext.next_offset = offset + 8u + aligned;
    g_ext.valid = 1u;
    return QCOW2_OK;
}

WASM_EXPORT DWORD qcow2_ext_get_type(void)        { return g_ext.ext_type; }
WASM_EXPORT DWORD qcow2_ext_get_data_offset(void) { return g_ext.data_offset; }
WASM_EXPORT DWORD qcow2_ext_get_data_length(void) { return g_ext.data_length; }
WASM_EXPORT DWORD qcow2_ext_get_next_offset(void) { return g_ext.next_offset; }
WASM_EXPORT BYTE  qcow2_ext_is_end(void)          { return g_ext.is_end; }

/* ---- L1 table entry decoder / encoder ---- */

WASM_EXPORT INT32 qcow2_l1_decode(QWORD entry) {
    zero_bytes((BYTE *)&g_l1, (DWORD)sizeof(g_l1));
    g_l1.raw         = entry;
    g_l1.offset      = entry & QCOW2_L1E_OFFSET_MASK;
    g_l1.copied      = ((entry & QCOW2_OFLAG_COPIED) != 0ULL) ? 1u : 0u;
    g_l1.reserved_ok = ((entry & QCOW2_L1E_RESERVED_MASK) == 0ULL) ? 1u : 0u;
    g_l1.valid       = g_l1.reserved_ok;
    return g_l1.reserved_ok ? QCOW2_OK : QCOW2_ERR_RESERVED;
}

WASM_EXPORT QWORD qcow2_l1_encode(QWORD l2_offset, BYTE copied) {
    QWORD e = l2_offset & QCOW2_L1E_OFFSET_MASK;
    if (copied) {
        e |= QCOW2_OFLAG_COPIED;
    }
    return e;
}

WASM_EXPORT QWORD qcow2_l1_get_offset(void)      { return g_l1.offset; }
WASM_EXPORT BYTE  qcow2_l1_is_copied(void)       { return g_l1.copied; }
WASM_EXPORT BYTE  qcow2_l1_is_reserved_ok(void)  { return g_l1.reserved_ok; }

/* ---- L2 table entry decoder / encoder ---- */

WASM_EXPORT INT32 qcow2_l2_decode(QWORD entry, DWORD cluster_bits) {
    zero_bytes((BYTE *)&g_l2, (DWORD)sizeof(g_l2));
    if (!is_cluster_bits_valid(cluster_bits)) {
        return QCOW2_ERR_CLUSTER_BITS;
    }

    g_l2.raw = entry;

    if ((entry & QCOW2_OFLAG_COMPRESSED) != 0ULL) {
        DWORD x = 62u - (cluster_bits - 8u); /* 70 - cluster_bits */
        DWORD sector_bits = cluster_bits - 8u;
        QWORD offset_mask = (1ULL << x) - 1ULL;
        QWORD sector_mask = (1ULL << sector_bits) - 1ULL;

        g_l2.compressed   = 1u;
        g_l2.copied       = 0u;
        g_l2.zero         = 0u;
        g_l2.offset       = entry & offset_mask;
        g_l2.nb_sectors   = (DWORD)(((entry >> x) & sector_mask) + 1ULL);
        g_l2.cluster_type = QCOW2_CLUSTER_COMPRESSED;
        g_l2.reserved_ok  = ((entry & QCOW2_OFLAG_COPIED) == 0ULL) ? 1u : 0u;
        return g_l2.reserved_ok ? QCOW2_OK : QCOW2_ERR_RESERVED;
    }

    g_l2.compressed  = 0u;
    g_l2.copied      = ((entry & QCOW2_OFLAG_COPIED) != 0ULL) ? 1u : 0u;
    g_l2.zero        = ((entry & QCOW2_OFLAG_ZERO) != 0ULL) ? 1u : 0u;
    g_l2.offset      = entry & QCOW2_L2E_OFFSET_MASK;
    g_l2.nb_sectors  = (1u << (cluster_bits - 9u));
    g_l2.reserved_ok = ((entry & QCOW2_L2E_RESERVED_MASK) == 0ULL) ? 1u : 0u;

    if (g_l2.zero) {
        g_l2.cluster_type = (g_l2.offset != 0ULL)
            ? QCOW2_CLUSTER_ZERO_ALLOC
            : QCOW2_CLUSTER_ZERO_PLAIN;
    } else if (g_l2.offset != 0ULL) {
        g_l2.cluster_type = QCOW2_CLUSTER_NORMAL;
    } else {
        g_l2.cluster_type = QCOW2_CLUSTER_UNALLOCATED;
    }

    return g_l2.reserved_ok ? QCOW2_OK : QCOW2_ERR_RESERVED;
}

WASM_EXPORT QWORD qcow2_l2_encode_standard(QWORD host_offset, BYTE copied, BYTE zero) {
    QWORD e = host_offset & QCOW2_L2E_OFFSET_MASK;
    if (copied) {
        e |= QCOW2_OFLAG_COPIED;
    }
    if (zero) {
        e |= QCOW2_OFLAG_ZERO;
    }
    return e;
}

WASM_EXPORT QWORD qcow2_l2_encode_compressed(
    QWORD host_byte_offset,
    DWORD nb_sectors,
    DWORD cluster_bits
) {
    DWORD x;
    DWORD sector_bits;
    QWORD offset_mask;
    QWORD sector_mask;
    QWORD add_sectors;

    if (!is_cluster_bits_valid(cluster_bits) || nb_sectors == 0u) {
        return 0ULL;
    }
    x = 62u - (cluster_bits - 8u);
    sector_bits = cluster_bits - 8u;
    offset_mask = (1ULL << x) - 1ULL;
    sector_mask = (1ULL << sector_bits) - 1ULL;
    add_sectors = (QWORD)(nb_sectors - 1u);
    if (add_sectors > sector_mask) {
        return 0ULL;
    }

    return QCOW2_OFLAG_COMPRESSED |
           (add_sectors << x) |
           (host_byte_offset & offset_mask);
}

WASM_EXPORT QWORD qcow2_l2_get_offset(void)       { return g_l2.offset; }
WASM_EXPORT DWORD qcow2_l2_get_cluster_type(void) { return g_l2.cluster_type; }
WASM_EXPORT DWORD qcow2_l2_get_nb_sectors(void)   { return g_l2.nb_sectors; }
WASM_EXPORT BYTE  qcow2_l2_is_copied(void)        { return g_l2.copied; }
WASM_EXPORT BYTE  qcow2_l2_is_compressed(void)    { return g_l2.compressed; }
WASM_EXPORT BYTE  qcow2_l2_is_zero(void)          { return g_l2.zero; }
WASM_EXPORT BYTE  qcow2_l2_is_reserved_ok(void)   { return g_l2.reserved_ok; }

/* ---- Virtual offset to L1 / L2 / cluster offset math ---- */

WASM_EXPORT DWORD qcow2_calc_l2_entries(DWORD cluster_bits) {
    if (!is_cluster_bits_valid(cluster_bits)) {
        return 0u;
    }
    return 1u << (cluster_bits - 3u);
}

WASM_EXPORT QWORD qcow2_calc_l1_index(QWORD virtual_offset, DWORD cluster_bits) {
    if (!is_cluster_bits_valid(cluster_bits)) {
        return 0ULL;
    }
    return virtual_offset >> (2u * cluster_bits - 3u);
}

WASM_EXPORT DWORD qcow2_calc_l2_index(QWORD virtual_offset, DWORD cluster_bits) {
    DWORD l2_entries;
    if (!is_cluster_bits_valid(cluster_bits)) {
        return 0u;
    }
    l2_entries = 1u << (cluster_bits - 3u);
    return (DWORD)((virtual_offset >> cluster_bits) & (QWORD)(l2_entries - 1u));
}

WASM_EXPORT DWORD qcow2_calc_cluster_offset(QWORD virtual_offset, DWORD cluster_bits) {
    DWORD cluster_size;
    if (!is_cluster_bits_valid(cluster_bits)) {
        return 0u;
    }
    cluster_size = 1u << cluster_bits;
    return (DWORD)(virtual_offset & (QWORD)(cluster_size - 1u));
}

WASM_EXPORT QWORD qcow2_calc_required_l1_size(QWORD disk_size, DWORD cluster_bits) {
    QWORD csize;
    QWORD l2_entries;
    QWORD clusters;

    if (!is_cluster_bits_valid(cluster_bits) || disk_size == 0ULL) {
        return 0ULL;
    }
    csize = 1ULL << cluster_bits;
    l2_entries = csize >> 3;
    clusters = (disk_size - 1ULL) / csize + 1ULL;
    return (clusters - 1ULL) / l2_entries + 1ULL;
}

/* ---- Refcount table & block helpers ---- */

WASM_EXPORT QWORD qcow2_reftable_entry_offset(QWORD entry) {
    return entry & QCOW2_REFTABLE_OFFSET_MASK;
}

WASM_EXPORT BYTE qcow2_reftable_entry_reserved_ok(QWORD entry) {
    return ((entry & QCOW2_REFTABLE_RESERVED_MASK) == 0ULL) ? 1u : 0u;
}

WASM_EXPORT QWORD qcow2_refcount_entries_per_block(DWORD cluster_bits, DWORD refcount_order) {
    if (!is_cluster_bits_valid(cluster_bits) || refcount_order > QCOW2_MAX_REFCOUNT_ORDER) {
        return 0ULL;
    }
    return 1ULL << (cluster_bits + 3u - refcount_order);
}

WASM_EXPORT QWORD qcow2_calc_reftable_index(QWORD host_offset, DWORD cluster_bits, DWORD refcount_order) {
    QWORD cluster_idx;
    if (!is_cluster_bits_valid(cluster_bits) || refcount_order > QCOW2_MAX_REFCOUNT_ORDER) {
        return 0ULL;
    }
    cluster_idx = host_offset >> cluster_bits;
    return cluster_idx >> (cluster_bits + 3u - refcount_order);
}

WASM_EXPORT DWORD qcow2_calc_refblock_index(QWORD host_offset, DWORD cluster_bits, DWORD refcount_order) {
    QWORD cluster_idx;
    QWORD entries;
    if (!is_cluster_bits_valid(cluster_bits) || refcount_order > QCOW2_MAX_REFCOUNT_ORDER) {
        return 0u;
    }
    cluster_idx = host_offset >> cluster_bits;
    entries = 1ULL << (cluster_bits + 3u - refcount_order);
    return (DWORD)(cluster_idx & (entries - 1ULL));
}

WASM_EXPORT QWORD qcow2_refblock_get_entry(
    const BYTE *refblock,
    DWORD refblock_len,
    DWORD index,
    DWORD refcount_order
) {
    if (!refblock || refcount_order > QCOW2_MAX_REFCOUNT_ORDER) {
        return 0ULL;
    }
    switch (refcount_order) {
        case 0u: { /* 1-bit */
            DWORD byte_off = index >> 3;
            DWORD bit_off  = index & 7u;
            if (byte_off >= refblock_len) { return 0ULL; }
            return (QWORD)((refblock[byte_off] >> bit_off) & 1u);
        }
        case 1u: { /* 2-bit */
            DWORD byte_off = index >> 2;
            DWORD bit_off  = (index & 3u) << 1;
            if (byte_off >= refblock_len) { return 0ULL; }
            return (QWORD)((refblock[byte_off] >> bit_off) & 0x3u);
        }
        case 2u: { /* 4-bit */
            DWORD byte_off = index >> 1;
            DWORD bit_off  = (index & 1u) << 2;
            if (byte_off >= refblock_len) { return 0ULL; }
            return (QWORD)((refblock[byte_off] >> bit_off) & 0xFu);
        }
        case 3u: /* 8-bit */
            if (index >= refblock_len) { return 0ULL; }
            return (QWORD)refblock[index];
        case 4u: { /* 16-bit BE */
            DWORD byte_off = index << 1;
            if (byte_off > refblock_len || (refblock_len - byte_off) < 2u) { return 0ULL; }
            return (QWORD)read_be16(refblock + byte_off);
        }
        case 5u: { /* 32-bit BE */
            DWORD byte_off = index << 2;
            if (byte_off > refblock_len || (refblock_len - byte_off) < 4u) { return 0ULL; }
            return (QWORD)read_be32(refblock + byte_off);
        }
        case 6u: { /* 64-bit BE */
            DWORD byte_off = index << 3;
            if (byte_off > refblock_len || (refblock_len - byte_off) < 8u) { return 0ULL; }
            return read_be64(refblock + byte_off);
        }
        default:
            return 0ULL;
    }
}

/* ---- Snapshot header parser ---- */

WASM_EXPORT INT32 qcow2_snapshot_parse(const BYTE *buf, DWORD len, DWORD offset) {
    DWORD base_end;
    DWORD extra_size;
    DWORD id_size;
    DWORD name_size;
    DWORD id_off;
    DWORD name_off;
    DWORD unaligned;
    DWORD total;

    zero_bytes((BYTE *)&g_snap, (DWORD)sizeof(g_snap));
    if (!buf) {
        return QCOW2_ERR_NULL;
    }
    if (offset > len || (len - offset) < QCOW2_SNAP_HDR_BASE_SIZE) {
        return QCOW2_ERR_BOUNDS;
    }
    if ((offset & 7u) != 0u) {
        return QCOW2_ERR_ALIGN;
    }

    g_snap.l1_table_offset = read_be64(buf + offset + SNAP_OFF_L1_TABLE_OFFSET);
    g_snap.l1_size         = read_be32(buf + offset + SNAP_OFF_L1_SIZE);
    id_size                = (DWORD)read_be16(buf + offset + SNAP_OFF_ID_STR_SIZE);
    name_size              = (DWORD)read_be16(buf + offset + SNAP_OFF_NAME_SIZE);
    g_snap.date_sec        = read_be32(buf + offset + SNAP_OFF_DATE_SEC);
    g_snap.date_nsec       = read_be32(buf + offset + SNAP_OFF_DATE_NSEC);
    g_snap.vm_clock_nsec   = read_be64(buf + offset + SNAP_OFF_VM_CLOCK_NSEC);
    g_snap.vm_state_size   = read_be32(buf + offset + SNAP_OFF_VM_STATE_SIZE);
    extra_size             = read_be32(buf + offset + SNAP_OFF_EXTRA_DATA_SIZE);

    g_snap.id_str_size     = id_size;
    g_snap.name_size       = name_size;
    g_snap.extra_data_size = extra_size;

    base_end = QCOW2_SNAP_HDR_BASE_SIZE;
    if (extra_size > (len - offset - base_end)) {
        return QCOW2_ERR_BOUNDS;
    }
    if (extra_size >= 8u) {
        g_snap.vm_state_size_large = read_be64(buf + offset + base_end);
        g_snap.has_vm_state_large = 1u;
    } else {
        g_snap.vm_state_size_large = (QWORD)g_snap.vm_state_size;
    }
    if (extra_size >= 16u) {
        g_snap.disk_size = read_be64(buf + offset + base_end + 8u);
        g_snap.has_disk_size = 1u;
    }
    if (extra_size >= 24u) {
        g_snap.icount = read_be64(buf + offset + base_end + 16u);
        g_snap.has_icount = 1u;
    }

    if (id_size > (len - offset - base_end - extra_size)) {
        return QCOW2_ERR_BOUNDS;
    }
    id_off = offset + base_end + extra_size;

    if (name_size > (len - id_off - id_size)) {
        return QCOW2_ERR_BOUNDS;
    }
    name_off = id_off + id_size;

    unaligned = base_end + extra_size + id_size + name_size;
    total = align_up_8(unaligned);
    if (total > (len - offset)) {
        return QCOW2_ERR_BOUNDS;
    }

    g_snap.id_str_offset = id_off;
    g_snap.name_offset   = name_off;
    g_snap.total_size    = total;
    g_snap.valid         = 1u;
    return QCOW2_OK;
}

WASM_EXPORT INT32 qcow2_snapshot_parse_scratch(DWORD len, DWORD offset) {
    if (len > QCOW2_SCRATCH_SIZE) {
        return QCOW2_ERR_BOUNDS;
    }
    return qcow2_snapshot_parse(g_scratch, len, offset);
}

WASM_EXPORT QWORD qcow2_snap_get_l1_table_offset(void)     { return g_snap.l1_table_offset; }
WASM_EXPORT DWORD qcow2_snap_get_l1_size(void)             { return g_snap.l1_size; }
WASM_EXPORT DWORD qcow2_snap_get_id_offset(void)           { return g_snap.id_str_offset; }
WASM_EXPORT DWORD qcow2_snap_get_id_size(void)             { return g_snap.id_str_size; }
WASM_EXPORT DWORD qcow2_snap_get_name_offset(void)         { return g_snap.name_offset; }
WASM_EXPORT DWORD qcow2_snap_get_name_size(void)           { return g_snap.name_size; }
WASM_EXPORT DWORD qcow2_snap_get_date_sec(void)            { return g_snap.date_sec; }
WASM_EXPORT DWORD qcow2_snap_get_date_nsec(void)           { return g_snap.date_nsec; }
WASM_EXPORT QWORD qcow2_snap_get_vm_clock_nsec(void)       { return g_snap.vm_clock_nsec; }
WASM_EXPORT DWORD qcow2_snap_get_vm_state_size(void)       { return g_snap.vm_state_size; }
WASM_EXPORT QWORD qcow2_snap_get_vm_state_size_large(void) { return g_snap.vm_state_size_large; }
WASM_EXPORT DWORD qcow2_snap_get_extra_data_size(void)     { return g_snap.extra_data_size; }
WASM_EXPORT QWORD qcow2_snap_get_disk_size(void)           { return g_snap.disk_size; }
WASM_EXPORT QWORD qcow2_snap_get_icount(void)              { return g_snap.icount; }
WASM_EXPORT DWORD qcow2_snap_get_total_size(void)          { return g_snap.total_size; }
WASM_EXPORT BYTE  qcow2_snap_has_vm_state_large(void)      { return g_snap.has_vm_state_large; }
WASM_EXPORT BYTE  qcow2_snap_has_disk_size(void)           { return g_snap.has_disk_size; }
WASM_EXPORT BYTE  qcow2_snap_has_icount(void)              { return g_snap.has_icount; }
WASM_EXPORT BYTE  qcow2_snap_is_valid(void)                { return g_snap.valid; }

/* ---- Utility: read big-endian 64-bit entry from a table buffer ---- */

WASM_EXPORT QWORD qcow2_read_table_entry(const BYTE *buf, DWORD len, DWORD index) {
    DWORD off;
    if (!buf) {
        return 0ULL;
    }
    off = index << 3;
    if (off > len || (len - off) < 8u || (index >> 29) != 0u) {
        return 0ULL;
    }
    return read_be64(buf + off);
}
