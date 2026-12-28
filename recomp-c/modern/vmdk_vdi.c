/*
 * Standalone freestanding wasm32 VirtualBox VDI (0xBEDA107F) and VMware VMDK
 * sparse extent ("KDMV") virtual disk header parser.
 *
 * Mirrors the on-disk parser logic in src/dos/vmdkBlock.ts (backing vibebox
 * disk tooling) with extended VDI 1.1 header metadata, UUID extraction, BAT
 * entry classification, and VMDK sparse extent geometry/marker helpers.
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

#define VMDK_VDI_MODULE_VERSION         0x00010000u

/* ---- Status / error codes ---- */

#define VD_OK                           0
#define VD_ERR_NULL                     (-1)
#define VD_ERR_SIZE                     (-2)
#define VD_ERR_MAGIC                    (-3)
#define VD_ERR_VERSION                  (-4)
#define VD_ERR_FORMAT                   (-5)
#define VD_ERR_BOUNDS                   (-6)
#define VD_ERR_INDEX                    (-7)

/* ---- Format probe identifiers ---- */

#define VD_FMT_UNKNOWN                  0
#define VD_FMT_VDI                      1
#define VD_FMT_VMDK_SPARSE              2

/* ---- VirtualBox VDI constants ---- */

#define VDI_SIGNATURE                   0xBEDA107Fu
#define VDI_PREAMBLE_SIZE               64u
#define VDI_COMMENT_SIZE                256u
#define VDI_UUID_SIZE                   16u
#define VDI_MIN_HEADER_SIZE             0x1A0u
#define VDI_FULL_HEADER_SIZE            0x1C8u

#define VDI_VERSION_1_1_MAJOR           1u
#define VDI_VERSION_1_1_MINOR           1u

#define VDI_TYPE_DYNAMIC                1u
#define VDI_TYPE_STATIC                 2u
#define VDI_TYPE_UNDO                   3u
#define VDI_TYPE_DIFF                   4u

#define VDI_OFF_PREAMBLE                0x000u
#define VDI_OFF_SIGNATURE               0x040u
#define VDI_OFF_VERSION_MINOR           0x044u
#define VDI_OFF_VERSION_MAJOR           0x046u
#define VDI_OFF_HEADER_SIZE             0x048u
#define VDI_OFF_IMAGE_TYPE              0x04Cu
#define VDI_OFF_FLAGS                   0x050u
#define VDI_OFF_COMMENT                 0x054u
#define VDI_OFF_OFFSET_BLOCKS           0x154u
#define VDI_OFF_OFFSET_DATA             0x158u
#define VDI_OFF_CYLINDERS               0x15Cu
#define VDI_OFF_HEADS                   0x160u
#define VDI_OFF_SECTORS                 0x164u
#define VDI_OFF_SECTOR_SIZE             0x168u
#define VDI_OFF_DISK_SIZE               0x170u
#define VDI_OFF_BLOCK_SIZE              0x178u
#define VDI_OFF_BLOCK_EXTRA             0x17Cu
#define VDI_OFF_BLOCKS_IN_HDD           0x180u
#define VDI_OFF_BLOCKS_ALLOCATED        0x184u
#define VDI_OFF_UUID_CREATE             0x188u
#define VDI_OFF_UUID_MODIFY             0x198u
#define VDI_OFF_UUID_LINKAGE            0x1A8u
#define VDI_OFF_UUID_PARENT_MODIFY      0x1B8u

#define VDI_BLOCK_FREE                  0xFFFFFFFFu
#define VDI_BLOCK_ZERO                  0xFFFFFFFEu

#define VDI_BAT_UNALLOCATED             0
#define VDI_BAT_DISCARDED               1
#define VDI_BAT_MAPPED                  2

#define VDI_UUID_KIND_CREATE            0u
#define VDI_UUID_KIND_MODIFY            1u
#define VDI_UUID_KIND_LINKAGE           2u
#define VDI_UUID_KIND_PARENT_MODIFY     3u

/* ---- VMware VMDK sparse extent constants ---- */

#define VMDK_MAGIC                      0x564D444Bu /* "KDMV" little-endian */
#define VMDK_HEADER_SIZE                512u
#define VMDK_SECTOR_SIZE                512u
#define VMDK_MARKER_HEADER_SIZE         12u
#define VMDK_OFFSET_ABSENT              0xFFFFFFFFFFFFFFFFULL

#define VMDK_FLAG_NL_TEST               0x00000001u
#define VMDK_FLAG_RGD                   0x00000002u
#define VMDK_FLAG_ZEROED_GRAIN          0x00000004u
#define VMDK_FLAG_COMPRESSED            0x00010000u
#define VMDK_FLAG_MARKERS               0x00020000u

#define VMDK_COMPRESS_NONE              0u
#define VMDK_COMPRESS_DEFLATE           1u

#define VMDK_OFF_MAGIC                  0x00u
#define VMDK_OFF_VERSION                0x04u
#define VMDK_OFF_FLAGS                  0x08u
#define VMDK_OFF_CAPACITY               0x0Cu
#define VMDK_OFF_GRAIN_SIZE             0x14u
#define VMDK_OFF_DESC_OFFSET            0x1Cu
#define VMDK_OFF_DESC_SIZE              0x24u
#define VMDK_OFF_NUM_GTES_PER_GT        0x2Cu
#define VMDK_OFF_RGD_OFFSET             0x30u
#define VMDK_OFF_GD_OFFSET              0x38u
#define VMDK_OFF_OVERHEAD               0x40u
#define VMDK_OFF_UNCLEAN_SHUTDOWN       0x48u
#define VMDK_OFF_SINGLE_NL              0x49u
#define VMDK_OFF_NON_NL                 0x4Au
#define VMDK_OFF_DOUBLE_NL1             0x4Bu
#define VMDK_OFF_DOUBLE_NL2             0x4Cu
#define VMDK_OFF_COMPRESS_ALG           0x4Du

#define SCRATCH_SIZE                    65536u

/* ---- Parsed state structs ---- */

typedef struct {
    DWORD valid;
    BYTE  preamble[VDI_PREAMBLE_SIZE];
    DWORD preamble_len;
    DWORD signature;
    WORD  version_major;
    WORD  version_minor;
    DWORD header_size;
    DWORD image_type;
    DWORD flags;
    DWORD offset_blocks;
    DWORD offset_data;
    DWORD cylinders;
    DWORD heads;
    DWORD sectors;
    DWORD sector_size;
    QWORD disk_size;
    DWORD block_size;
    DWORD block_extra_data;
    DWORD blocks_in_hdd;
    DWORD blocks_allocated;
    DWORD uuid_mask;
    BYTE  uuid_create[VDI_UUID_SIZE];
    BYTE  uuid_modify[VDI_UUID_SIZE];
    BYTE  uuid_linkage[VDI_UUID_SIZE];
    BYTE  uuid_parent_modify[VDI_UUID_SIZE];
} VdiHeaderState;

typedef struct {
    DWORD valid;
    DWORD magic;
    DWORD version;
    DWORD flags;
    QWORD capacity_sectors;
    QWORD grain_size_sectors;
    QWORD descriptor_offset_sectors;
    QWORD descriptor_size_sectors;
    DWORD num_gtes_per_gt;
    QWORD rgd_offset_sectors;
    QWORD gd_offset_sectors;
    QWORD overhead_sectors;
    BYTE  unclean_shutdown;
    BYTE  single_end_line_char;
    BYTE  non_end_line_char;
    BYTE  double_end_line_char1;
    BYTE  double_end_line_char2;
    WORD  compress_algorithm;
} VmdkHeaderState;

/* Static storage to stay well inside the 64 KiB wasm32 stack limit. */
static BYTE            g_scratch[SCRATCH_SIZE];
static VdiHeaderState  g_vdi;
static VmdkHeaderState g_vmdk;
static DWORD           g_bat_count_free;
static DWORD           g_bat_count_zero;
static DWORD           g_bat_count_mapped;

/* ---- Freestanding memory and LE reader helpers ---- */

/* Volatile loops prevent clang -O2 from lowering to libc memset/memcpy. */
INTERNAL void mem_zero(void *dst, size_t len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void mem_copy(void *dst, const void *src, size_t len) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < len; i++) {
        d[i] = s[i];
    }
}

INTERNAL WORD rd_u16_le(const BYTE *buf, size_t off) {
    return (WORD)((WORD)buf[off] | ((WORD)buf[off + 1u] << 8));
}

INTERNAL DWORD rd_u32_le(const BYTE *buf, size_t off) {
    return ((DWORD)buf[off])
         | ((DWORD)buf[off + 1u] << 8)
         | ((DWORD)buf[off + 2u] << 16)
         | ((DWORD)buf[off + 3u] << 24);
}

INTERNAL QWORD rd_u64_le(const BYTE *buf, size_t off) {
    QWORD lo = (QWORD)rd_u32_le(buf, off);
    QWORD hi = (QWORD)rd_u32_le(buf, off + 4u);
    return lo | (hi << 32);
}

INTERNAL DWORD is_valid_vdi_type(DWORD t) {
    return (t >= VDI_TYPE_DYNAMIC && t <= VDI_TYPE_DIFF) ? 1u : 0u;
}

INTERNAL DWORD is_valid_vmdk_version(DWORD v) {
    return (v >= 1u && v <= 3u) ? 1u : 0u;
}

/* ---- Common exports ---- */

WASM_EXPORT DWORD vmdk_vdi_get_version(void) {
    return VMDK_VDI_MODULE_VERSION;
}

WASM_EXPORT BYTE *vmdk_vdi_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD vmdk_vdi_get_scratch_size(void) {
    return SCRATCH_SIZE;
}

WASM_EXPORT INT32 vd_probe_format(const BYTE *buf, DWORD len) {
    if (buf == NULL) {
        return VD_ERR_NULL;
    }
    if (len >= 4u && rd_u32_le(buf, 0u) == VMDK_MAGIC) {
        return VD_FMT_VMDK_SPARSE;
    }
    if (len >= VDI_OFF_SIGNATURE + 4u && rd_u32_le(buf, VDI_OFF_SIGNATURE) == VDI_SIGNATURE) {
        return VD_FMT_VDI;
    }
    return VD_FMT_UNKNOWN;
}

/* ---- VirtualBox VDI header parser & BAT classifier ---- */

WASM_EXPORT INT32 vdi_parse_header(const BYTE *hdr, DWORD len) {
    DWORD i;
    DWORD sig;
    WORD  ver_min;
    WORD  ver_maj;
    DWORD image_type;
    DWORD block_size;
    DWORD offset_blocks;
    DWORD offset_data;

    if (hdr == NULL) {
        return VD_ERR_NULL;
    }
    if (len < VDI_MIN_HEADER_SIZE) {
        return VD_ERR_SIZE;
    }

    sig = rd_u32_le(hdr, VDI_OFF_SIGNATURE);
    if (sig != VDI_SIGNATURE) {
        return VD_ERR_MAGIC;
    }

    ver_min = rd_u16_le(hdr, VDI_OFF_VERSION_MINOR);
    ver_maj = rd_u16_le(hdr, VDI_OFF_VERSION_MAJOR);
    if (ver_maj != VDI_VERSION_1_1_MAJOR || ver_min != VDI_VERSION_1_1_MINOR) {
        return VD_ERR_VERSION;
    }

    image_type = rd_u32_le(hdr, VDI_OFF_IMAGE_TYPE);
    if (!is_valid_vdi_type(image_type)) {
        return VD_ERR_FORMAT;
    }

    offset_blocks = rd_u32_le(hdr, VDI_OFF_OFFSET_BLOCKS);
    offset_data = rd_u32_le(hdr, VDI_OFF_OFFSET_DATA);
    block_size = rd_u32_le(hdr, VDI_OFF_BLOCK_SIZE);
    if (block_size == 0u) {
        return VD_ERR_FORMAT;
    }

    mem_zero(&g_vdi, sizeof(g_vdi));
    g_vdi.valid = 1u;

    mem_copy(g_vdi.preamble, hdr + VDI_OFF_PREAMBLE, VDI_PREAMBLE_SIZE);
    for (i = 0u; i < VDI_PREAMBLE_SIZE; i++) {
        if (hdr[VDI_OFF_PREAMBLE + i] == 0u) {
            break;
        }
    }
    g_vdi.preamble_len = i;

    g_vdi.signature = sig;
    g_vdi.version_major = ver_maj;
    g_vdi.version_minor = ver_min;
    g_vdi.header_size = rd_u32_le(hdr, VDI_OFF_HEADER_SIZE);
    g_vdi.image_type = image_type;
    g_vdi.flags = rd_u32_le(hdr, VDI_OFF_FLAGS);
    g_vdi.offset_blocks = offset_blocks;
    g_vdi.offset_data = offset_data;
    g_vdi.cylinders = rd_u32_le(hdr, VDI_OFF_CYLINDERS);
    g_vdi.heads = rd_u32_le(hdr, VDI_OFF_HEADS);
    g_vdi.sectors = rd_u32_le(hdr, VDI_OFF_SECTORS);
    g_vdi.sector_size = rd_u32_le(hdr, VDI_OFF_SECTOR_SIZE);
    g_vdi.disk_size = rd_u64_le(hdr, VDI_OFF_DISK_SIZE);
    g_vdi.block_size = block_size;
    g_vdi.block_extra_data = rd_u32_le(hdr, VDI_OFF_BLOCK_EXTRA);
    g_vdi.blocks_in_hdd = rd_u32_le(hdr, VDI_OFF_BLOCKS_IN_HDD);
    g_vdi.blocks_allocated = rd_u32_le(hdr, VDI_OFF_BLOCKS_ALLOCATED);

    if (len >= VDI_OFF_UUID_CREATE + VDI_UUID_SIZE) {
        mem_copy(g_vdi.uuid_create, hdr + VDI_OFF_UUID_CREATE, VDI_UUID_SIZE);
        g_vdi.uuid_mask |= (1u << VDI_UUID_KIND_CREATE);
    }
    if (len >= VDI_OFF_UUID_MODIFY + VDI_UUID_SIZE) {
        mem_copy(g_vdi.uuid_modify, hdr + VDI_OFF_UUID_MODIFY, VDI_UUID_SIZE);
        g_vdi.uuid_mask |= (1u << VDI_UUID_KIND_MODIFY);
    }
    if (len >= VDI_OFF_UUID_LINKAGE + VDI_UUID_SIZE) {
        mem_copy(g_vdi.uuid_linkage, hdr + VDI_OFF_UUID_LINKAGE, VDI_UUID_SIZE);
        g_vdi.uuid_mask |= (1u << VDI_UUID_KIND_LINKAGE);
    }
    if (len >= VDI_OFF_UUID_PARENT_MODIFY + VDI_UUID_SIZE) {
        mem_copy(g_vdi.uuid_parent_modify, hdr + VDI_OFF_UUID_PARENT_MODIFY, VDI_UUID_SIZE);
        g_vdi.uuid_mask |= (1u << VDI_UUID_KIND_PARENT_MODIFY);
    }

    return VD_OK;
}

WASM_EXPORT DWORD vdi_is_valid(void) {
    return g_vdi.valid;
}

WASM_EXPORT DWORD vdi_get_signature(void) {
    return g_vdi.signature;
}

WASM_EXPORT DWORD vdi_get_version_major(void) {
    return (DWORD)g_vdi.version_major;
}

WASM_EXPORT DWORD vdi_get_version_minor(void) {
    return (DWORD)g_vdi.version_minor;
}

WASM_EXPORT DWORD vdi_get_header_size(void) {
    return g_vdi.header_size;
}

WASM_EXPORT DWORD vdi_get_image_type(void) {
    return g_vdi.image_type;
}

WASM_EXPORT DWORD vdi_get_flags(void) {
    return g_vdi.flags;
}

WASM_EXPORT DWORD vdi_get_offset_blocks(void) {
    return g_vdi.offset_blocks;
}

WASM_EXPORT DWORD vdi_get_offset_data(void) {
    return g_vdi.offset_data;
}

WASM_EXPORT DWORD vdi_get_sector_size(void) {
    return g_vdi.sector_size;
}

WASM_EXPORT DWORD vdi_get_disk_size_lo(void) {
    return (DWORD)(g_vdi.disk_size & 0xFFFFFFFFULL);
}

WASM_EXPORT DWORD vdi_get_disk_size_hi(void) {
    return (DWORD)(g_vdi.disk_size >> 32);
}

WASM_EXPORT QWORD vdi_get_disk_size(void) {
    return g_vdi.disk_size;
}

WASM_EXPORT DWORD vdi_get_block_size(void) {
    return g_vdi.block_size;
}

WASM_EXPORT DWORD vdi_get_block_extra_data(void) {
    return g_vdi.block_extra_data;
}

WASM_EXPORT DWORD vdi_get_blocks_in_hdd(void) {
    return g_vdi.blocks_in_hdd;
}

WASM_EXPORT DWORD vdi_get_blocks_allocated(void) {
    return g_vdi.blocks_allocated;
}

WASM_EXPORT DWORD vdi_get_preamble_len(void) {
    return g_vdi.preamble_len;
}

WASM_EXPORT INT32 vdi_copy_preamble(BYTE *out, DWORD out_len) {
    DWORD n;
    if (out == NULL) {
        return VD_ERR_NULL;
    }
    if (!g_vdi.valid) {
        return VD_ERR_FORMAT;
    }
    n = g_vdi.preamble_len;
    if (out_len < n) {
        n = out_len;
    }
    mem_copy(out, g_vdi.preamble, n);
    return (INT32)n;
}

WASM_EXPORT DWORD vdi_get_uuid_mask(void) {
    return g_vdi.uuid_mask;
}

WASM_EXPORT INT32 vdi_copy_uuid(DWORD kind, BYTE *out, DWORD out_len) {
    const BYTE *src;
    if (out == NULL) {
        return VD_ERR_NULL;
    }
    if (out_len < VDI_UUID_SIZE) {
        return VD_ERR_SIZE;
    }
    if (!g_vdi.valid) {
        return VD_ERR_FORMAT;
    }
    if (kind > VDI_UUID_KIND_PARENT_MODIFY) {
        return VD_ERR_INDEX;
    }
    if ((g_vdi.uuid_mask & (1u << kind)) == 0u) {
        return VD_ERR_BOUNDS;
    }
    switch (kind) {
        case VDI_UUID_KIND_CREATE:        src = g_vdi.uuid_create;        break;
        case VDI_UUID_KIND_MODIFY:        src = g_vdi.uuid_modify;        break;
        case VDI_UUID_KIND_LINKAGE:       src = g_vdi.uuid_linkage;       break;
        case VDI_UUID_KIND_PARENT_MODIFY: src = g_vdi.uuid_parent_modify; break;
        default:                          return VD_ERR_INDEX;
    }
    mem_copy(out, src, VDI_UUID_SIZE);
    return (INT32)VDI_UUID_SIZE;
}

/* Classify a 32-bit VDI Block Allocation Table (BAT) entry. */
WASM_EXPORT INT32 vdi_classify_bat_entry(DWORD entry) {
    if (entry == VDI_BLOCK_FREE) {
        return VDI_BAT_UNALLOCATED;
    }
    if (entry == VDI_BLOCK_ZERO) {
        return VDI_BAT_DISCARDED;
    }
    return VDI_BAT_MAPPED;
}

/* Scan a raw little-endian BAT buffer and tally entry classes. */
WASM_EXPORT INT32 vdi_scan_bat(const BYTE *bat_buf, DWORD len, DWORD count) {
    DWORD i;
    DWORD needed;

    if (bat_buf == NULL) {
        return VD_ERR_NULL;
    }
    if (count > (0xFFFFFFFFu / 4u)) {
        return VD_ERR_BOUNDS;
    }
    needed = count * 4u;
    if (len < needed) {
        return VD_ERR_SIZE;
    }

    g_bat_count_free = 0u;
    g_bat_count_zero = 0u;
    g_bat_count_mapped = 0u;

    for (i = 0u; i < count; i++) {
        DWORD entry = rd_u32_le(bat_buf, (size_t)i * 4u);
        INT32 cls = vdi_classify_bat_entry(entry);
        if (cls == VDI_BAT_UNALLOCATED) {
            g_bat_count_free++;
        } else if (cls == VDI_BAT_DISCARDED) {
            g_bat_count_zero++;
        } else {
            g_bat_count_mapped++;
        }
    }
    return VD_OK;
}

WASM_EXPORT DWORD vdi_get_bat_count_unallocated(void) {
    return g_bat_count_free;
}

WASM_EXPORT DWORD vdi_get_bat_count_discarded(void) {
    return g_bat_count_zero;
}

WASM_EXPORT DWORD vdi_get_bat_count_mapped(void) {
    return g_bat_count_mapped;
}

/*
 * Compute physical file offset inside a VDI image for a mapped BAT entry and
 * byte offset inside that block. Returns 0xFFFFFFFFFFFFFFFF on unmapped/error.
 */
WASM_EXPORT QWORD vdi_resolve_block_offset(DWORD bat_entry, DWORD offset_in_block) {
    QWORD stride;
    if (!g_vdi.valid || g_vdi.block_size == 0u) {
        return VMDK_OFFSET_ABSENT;
    }
    if (vdi_classify_bat_entry(bat_entry) != VDI_BAT_MAPPED) {
        return VMDK_OFFSET_ABSENT;
    }
    if (offset_in_block >= g_vdi.block_size) {
        return VMDK_OFFSET_ABSENT;
    }
    stride = (QWORD)g_vdi.block_size + (QWORD)g_vdi.block_extra_data;
    return (QWORD)g_vdi.offset_data + (QWORD)bat_entry * stride + (QWORD)offset_in_block;
}

/* ---- VMware VMDK sparse extent ("KDMV") header parser ---- */

WASM_EXPORT INT32 vmdk_parse_header(const BYTE *hdr, DWORD len) {
    DWORD magic;
    DWORD version;
    QWORD grain_size;
    DWORD num_gtes_per_gt;

    if (hdr == NULL) {
        return VD_ERR_NULL;
    }
    if (len < VMDK_HEADER_SIZE) {
        return VD_ERR_SIZE;
    }

    magic = rd_u32_le(hdr, VMDK_OFF_MAGIC);
    if (magic != VMDK_MAGIC) {
        return VD_ERR_MAGIC;
    }

    version = rd_u32_le(hdr, VMDK_OFF_VERSION);
    if (!is_valid_vmdk_version(version)) {
        return VD_ERR_VERSION;
    }

    grain_size = rd_u64_le(hdr, VMDK_OFF_GRAIN_SIZE);
    num_gtes_per_gt = rd_u32_le(hdr, VMDK_OFF_NUM_GTES_PER_GT);
    if (grain_size == 0u || num_gtes_per_gt == 0u) {
        return VD_ERR_FORMAT;
    }

    mem_zero(&g_vmdk, sizeof(g_vmdk));
    g_vmdk.valid = 1u;
    g_vmdk.magic = magic;
    g_vmdk.version = version;
    g_vmdk.flags = rd_u32_le(hdr, VMDK_OFF_FLAGS);
    g_vmdk.capacity_sectors = rd_u64_le(hdr, VMDK_OFF_CAPACITY);
    g_vmdk.grain_size_sectors = grain_size;
    g_vmdk.descriptor_offset_sectors = rd_u64_le(hdr, VMDK_OFF_DESC_OFFSET);
    g_vmdk.descriptor_size_sectors = rd_u64_le(hdr, VMDK_OFF_DESC_SIZE);
    g_vmdk.num_gtes_per_gt = num_gtes_per_gt;
    g_vmdk.rgd_offset_sectors = rd_u64_le(hdr, VMDK_OFF_RGD_OFFSET);
    g_vmdk.gd_offset_sectors = rd_u64_le(hdr, VMDK_OFF_GD_OFFSET);
    g_vmdk.overhead_sectors = rd_u64_le(hdr, VMDK_OFF_OVERHEAD);
    g_vmdk.unclean_shutdown = hdr[VMDK_OFF_UNCLEAN_SHUTDOWN];
    g_vmdk.single_end_line_char = hdr[VMDK_OFF_SINGLE_NL];
    g_vmdk.non_end_line_char = hdr[VMDK_OFF_NON_NL];
    g_vmdk.double_end_line_char1 = hdr[VMDK_OFF_DOUBLE_NL1];
    g_vmdk.double_end_line_char2 = hdr[VMDK_OFF_DOUBLE_NL2];
    g_vmdk.compress_algorithm = rd_u16_le(hdr, VMDK_OFF_COMPRESS_ALG);

    return VD_OK;
}

WASM_EXPORT DWORD vmdk_is_valid(void) {
    return g_vmdk.valid;
}

WASM_EXPORT DWORD vmdk_get_magic(void) {
    return g_vmdk.magic;
}

WASM_EXPORT DWORD vmdk_get_version(void) {
    return g_vmdk.version;
}

WASM_EXPORT DWORD vmdk_get_flags(void) {
    return g_vmdk.flags;
}

WASM_EXPORT DWORD vmdk_has_compressed_grains(void) {
    return (g_vmdk.flags & VMDK_FLAG_COMPRESSED) ? 1u : 0u;
}

WASM_EXPORT DWORD vmdk_has_markers(void) {
    return (g_vmdk.flags & VMDK_FLAG_MARKERS) ? 1u : 0u;
}

WASM_EXPORT DWORD vmdk_is_footer_required(void) {
    return (g_vmdk.valid && g_vmdk.gd_offset_sectors == VMDK_OFFSET_ABSENT) ? 1u : 0u;
}

WASM_EXPORT QWORD vmdk_get_capacity_sectors(void) {
    return g_vmdk.capacity_sectors;
}

WASM_EXPORT DWORD vmdk_get_capacity_lo(void) {
    return (DWORD)(g_vmdk.capacity_sectors & 0xFFFFFFFFULL);
}

WASM_EXPORT DWORD vmdk_get_capacity_hi(void) {
    return (DWORD)(g_vmdk.capacity_sectors >> 32);
}

WASM_EXPORT QWORD vmdk_get_grain_size_sectors(void) {
    return g_vmdk.grain_size_sectors;
}

WASM_EXPORT QWORD vmdk_get_descriptor_offset_sectors(void) {
    return g_vmdk.descriptor_offset_sectors;
}

WASM_EXPORT QWORD vmdk_get_descriptor_size_sectors(void) {
    return g_vmdk.descriptor_size_sectors;
}

WASM_EXPORT DWORD vmdk_get_num_gtes_per_gt(void) {
    return g_vmdk.num_gtes_per_gt;
}

WASM_EXPORT QWORD vmdk_get_rgd_offset_sectors(void) {
    return g_vmdk.rgd_offset_sectors;
}

WASM_EXPORT DWORD vmdk_is_rgd_absent(void) {
    return (g_vmdk.rgd_offset_sectors == VMDK_OFFSET_ABSENT) ? 1u : 0u;
}

WASM_EXPORT QWORD vmdk_get_gd_offset_sectors(void) {
    return g_vmdk.gd_offset_sectors;
}

WASM_EXPORT QWORD vmdk_get_overhead_sectors(void) {
    return g_vmdk.overhead_sectors;
}

WASM_EXPORT DWORD vmdk_get_unclean_shutdown(void) {
    return (DWORD)g_vmdk.unclean_shutdown;
}

WASM_EXPORT DWORD vmdk_get_compress_algorithm(void) {
    return (DWORD)g_vmdk.compress_algorithm;
}

WASM_EXPORT QWORD vmdk_get_sectors_per_gt(void) {
    if (!g_vmdk.valid) {
        return 0ULL;
    }
    return g_vmdk.grain_size_sectors * (QWORD)g_vmdk.num_gtes_per_gt;
}

WASM_EXPORT QWORD vmdk_get_num_gdes(void) {
    QWORD spg;
    if (!g_vmdk.valid) {
        return 0ULL;
    }
    spg = g_vmdk.grain_size_sectors * (QWORD)g_vmdk.num_gtes_per_gt;
    if (spg == 0ULL) {
        return 0ULL;
    }
    return (g_vmdk.capacity_sectors + spg - 1ULL) / spg;
}

/*
 * Parse a 12-byte streamOptimized compressed grain marker header:
 *   offset 0: uint64 lba
 *   offset 8: uint32 compressed_size
 * Writes 12 bytes to out_lba (8 bytes) and out_comp_size (4 bytes) if non-NULL.
 */
WASM_EXPORT INT32 vmdk_parse_grain_marker(
    const BYTE *buf,
    DWORD len,
    QWORD *out_lba,
    DWORD *out_comp_size
) {
    if (buf == NULL) {
        return VD_ERR_NULL;
    }
    if (len < VMDK_MARKER_HEADER_SIZE) {
        return VD_ERR_SIZE;
    }
    if (out_lba != NULL) {
        *out_lba = rd_u64_le(buf, 0u);
    }
    if (out_comp_size != NULL) {
        *out_comp_size = rd_u32_le(buf, 8u);
    }
    return VD_OK;
}
