/*
 * NT 5.1 (Windows XP SP1) registry hive engine ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/ntos/inc/hivedata.h:
 *       HBASE_BLOCK ("regf"), HBIN ("hbin"), HCELL, HCELL_INDEX bitfields,
 *       HBLOCK_SIZE (0x1000), HSECTOR_SIZE (0x200), HCELL_ALLOCATE_FILL (0xb2),
 *       HCELL_FREE_FILL (0xfc), HSYS_MAJOR (1), HSYS_MINOR (3..5)
 *   - base/ntos/inc/cmdata.h:
 *       CM_KEY_NODE ("nk"), CM_KEY_VALUE ("vk"), CM_KEY_INDEX ("ri"/"li"),
 *       CM_KEY_FAST_INDEX ("lf"/"lh"), CM_INDEX, CHILD_LIST,
 *       CM_KEY_VALUE_SPECIAL_SIZE (0x80000000), CM_KEY_VALUE_SMALL (4),
 *       KEY_* and VALUE_COMP_NAME flags
 *   - base/ntos/config/hive.h:
 *       Hive initialization and storage constants, HSTORAGE_TYPE
 *   - base/ntos/config/hivesum.c:
 *       HvpHeaderCheckSum (XOR over first 127 ULONGs, 0->1, -1->-2)
 *   - base/ntos/config/hivechek.c:
 *       HvCheckHive, HvCheckBin consistency validation
 *   - base/ntos/config/hiveinit.c:
 *       Base block initialization and hive setup logic
 *   - base/ntos/config/cmname.c:
 *       CmpNameSize, CmpCopyName, CmpCompressedNameSize,
 *       CmpCopyCompressedName, CmpCompareCompressedName,
 *       CmpCompareUnicodeString
 *   - base/ntos/config/cmindex.c:
 *       CmpComputeHashKey, CmpComputeHashKeyForCompressedName,
 *       subkey index lookup/insert/remove (lf/lh/li)
 *   - base/ntos/config/cmparse.c, cmvalue.c:
 *       Subkey creation/open/delete and value list set/query/enum/delete
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  UCHAR;
typedef uint16_t USHORT;
typedef uint16_t WCHAR;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef uint32_t HCELL_INDEX;
typedef int64_t  LARGE_INTEGER;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error / status codes ---- */

#define REGF_OK                  0
#define REGF_ERR_BAD_PARAM       (-1)
#define REGF_ERR_BAD_SIG         (-2)
#define REGF_ERR_BAD_VERSION     (-3)
#define REGF_ERR_BAD_SEQ         (-4)
#define REGF_ERR_BAD_FORMAT      (-5)
#define REGF_ERR_BAD_LENGTH      (-6)
#define REGF_ERR_BAD_CHECKSUM    (-7)
#define REGF_ERR_BAD_ROOT        (-8)
#define REGF_ERR_NO_SPACE        (-9)
#define REGF_ERR_NOT_FOUND       (-10)
#define REGF_ERR_EXISTS          (-11)
#define REGF_ERR_NOT_EMPTY       (-12)
#define REGF_ERR_PROTECTED       (-13)
#define REGF_ERR_BUF_TOO_SMALL   (-14)
#define REGF_ERR_CORRUPT         (-15)

/* ---- Constants from base/ntos/inc/hivedata.h ---- */

#define HBLOCK_SIZE              0x1000U
#define HSECTOR_SIZE             0x200U
#define HSECTOR_COUNT            8U

#define HCELL_NIL                0xFFFFFFFFU
#define HCELL_TYPE_MASK          0x80000000U
#define HCELL_TYPE_SHIFT         31U
#define HCELL_TABLE_MASK         0x7FE00000U
#define HCELL_TABLE_SHIFT        21U
#define HCELL_BLOCK_MASK         0x001FF000U
#define HCELL_BLOCK_SHIFT        12U
#define HCELL_OFFSET_MASK        0x00000FFFU

#define HCELL_ALLOCATE_FILL      ((BYTE)0xB2U)
#define HCELL_FREE_FILL          ((BYTE)0xFCU)

#define HBIN_SIGNATURE           0x6E696268U  /* "hbin" */
#define HBIN_NIL                 0xFFFFFFFFU

#define HBASE_BLOCK_SIGNATURE    0x66676572U  /* "regf" */
#define HLOG_DV_SIGNATURE        0x54524944U  /* "DIRT" */

#define HSYS_MAJOR               1U
#define HSYS_MINOR               3U
#define HSYS_WHISTLER_BETA1      4U
#define HSYS_WHISTLER            5U
#define HSYS_MINOR_SUPPORTED     HSYS_WHISTLER

#define HBASE_FORMAT_MEMORY      1U
#define HBASE_NAME_ALLOC         64U
#define HFILE_TYPE_PRIMARY       0U
#define HTYPE_COUNT              2U

/* ---- Constants from base/ntos/inc/cmdata.h ---- */

#define CM_KEY_INDEX_ROOT        0x6972U      /* "ri" */
#define CM_KEY_INDEX_LEAF        0x696CU      /* "li" */
#define CM_KEY_FAST_LEAF         0x666CU      /* "lf" */
#define CM_KEY_HASH_LEAF         0x686CU      /* "lh" */

#define CM_KEY_NODE_SIGNATURE    0x6B6EU      /* "nk" */
#define CM_LINK_NODE_SIGNATURE   0x6B6CU      /* "kl" */
#define CM_KEY_VALUE_SIGNATURE   0x6B76U      /* "vk" */
#define CM_KEY_SECURITY_SIG      0x6B73U      /* "ks" */
#define CM_BIG_DATA_SIGNATURE    0x6264U      /* "bd" */

#define KEY_VOLATILE             0x0001U
#define KEY_HIVE_EXIT            0x0002U
#define KEY_HIVE_ENTRY           0x0004U
#define KEY_NO_DELETE            0x0008U
#define KEY_SYM_LINK             0x0010U
#define KEY_COMP_NAME            0x0020U
#define KEY_PREDEF_HANDLE        0x0040U

#define VALUE_COMP_NAME          0x0001U
#define CM_KEY_VALUE_SPECIAL_SIZE 0x80000000U
#define CM_KEY_VALUE_SMALL       4U
#define CM_KEY_VALUE_BIG         0x3FD8U

/* ---- On-disk packed structures ---- */

#pragma pack(push, 4)

typedef struct _HBASE_BLOCK {
    ULONG         Signature;
    ULONG         Sequence1;
    ULONG         Sequence2;
    LARGE_INTEGER TimeStamp;
    ULONG         Major;
    ULONG         Minor;
    ULONG         Type;
    ULONG         Format;
    HCELL_INDEX   RootCell;
    ULONG         Length;
    ULONG         Cluster;
    UCHAR         FileName[HBASE_NAME_ALLOC];
    ULONG         Reserved1[99];
    ULONG         CheckSum;
    ULONG         Reserved2[128 * 7 - 2];
    ULONG         BootType;
    ULONG         BootRecover;
} HBASE_BLOCK;

typedef struct _HBIN {
    ULONG         Signature;
    ULONG         FileOffset;
    ULONG         Size;
    ULONG         Reserved1[2];
    LARGE_INTEGER TimeStamp;
    ULONG         Spare;
} HBIN;

typedef struct _CHILD_LIST {
    ULONG       Count;
    HCELL_INDEX List;
} CHILD_LIST;

typedef struct _CM_INDEX {
    HCELL_INDEX Cell;
    union {
        UCHAR   NameHint[4];
        ULONG   HashKey;
    } u;
} CM_INDEX;

typedef struct _CM_KEY_FAST_INDEX {
    USHORT   Signature;
    USHORT   Count;
    CM_INDEX List[1];
} CM_KEY_FAST_INDEX;

typedef struct _CM_KEY_INDEX {
    USHORT      Signature;
    USHORT      Count;
    HCELL_INDEX List[1];
} CM_KEY_INDEX;

typedef struct _CM_KEY_NODE {
    USHORT        Signature;
    USHORT        Flags;
    LARGE_INTEGER LastWriteTime;
    ULONG         Spare;
    HCELL_INDEX   Parent;
    ULONG         SubKeyCounts[HTYPE_COUNT];
    HCELL_INDEX   SubKeyLists[HTYPE_COUNT];
    CHILD_LIST    ValueList;
    HCELL_INDEX   Security;
    HCELL_INDEX   Class;
    ULONG         MaxNameLen;
    ULONG         MaxClassLen;
    ULONG         MaxValueNameLen;
    ULONG         MaxValueDataLen;
    ULONG         WorkVar;
    USHORT        NameLength;
    USHORT        ClassLength;
    /* Name bytes immediately follow (offset 76) */
} CM_KEY_NODE;

typedef struct _CM_KEY_VALUE {
    USHORT      Signature;
    USHORT      NameLength;
    ULONG       DataLength;
    HCELL_INDEX Data;
    ULONG       Type;
    USHORT      Flags;
    USHORT      Spare;
    /* Name bytes immediately follow (offset 20) */
} CM_KEY_VALUE;

/* Unpacked info structs for pack/unpack helpers */
typedef struct _REGF_NK_INFO {
    USHORT      Flags;
    ULONG       Parent;
    ULONG       SubKeyCount;
    ULONG       SubKeyList;
    ULONG       ValueCount;
    ULONG       ValueList;
    ULONG       Security;
    ULONG       Class;
    ULONG       MaxNameLen;
    ULONG       MaxClassLen;
    ULONG       MaxValueNameLen;
    ULONG       MaxValueDataLen;
    USHORT      NameLength;
    USHORT      ClassLength;
} REGF_NK_INFO;

typedef struct _REGF_VK_INFO {
    USHORT      NameLength;
    ULONG       DataLength;
    ULONG       Data;
    ULONG       Type;
    USHORT      Flags;
    ULONG       IsSmall;
    ULONG       RealDataSize;
} REGF_VK_INFO;

#pragma pack(pop)

_Static_assert(sizeof(HBASE_BLOCK) == 4096U, "HBASE_BLOCK must be 4096 bytes");
_Static_assert(sizeof(HBIN) == 32U, "HBIN must be 32 bytes");
_Static_assert(sizeof(CHILD_LIST) == 8U, "CHILD_LIST must be 8 bytes");
_Static_assert(sizeof(CM_INDEX) == 8U, "CM_INDEX must be 8 bytes");
_Static_assert(sizeof(CM_KEY_NODE) == 76U, "CM_KEY_NODE header must be 76 bytes");
_Static_assert(sizeof(CM_KEY_VALUE) == 20U, "CM_KEY_VALUE header must be 20 bytes");

/* ---- Static memory pools ---- */

#define REGF_MAX_HIVE_SIZE     (256U * 1024U)   /* 1 base block + up to 63 4K bins */
#define REGF_SCRATCH_SIZE      (16U * 1024U)
#define REGF_MAX_INDEX_ENTRIES 256U
#define REGF_MAX_NAME_LEN      256U
#define REGF_MAX_PATH_DEPTH    64U

static BYTE g_hive[REGF_MAX_HIVE_SIZE];
static BYTE g_scratch[REGF_SCRATCH_SIZE];
static ULONG g_hive_ready = 0U;
static ULONG g_hive_version = HSYS_WHISTLER;

/* ---- Local freestanding helpers (no libc) ---- */

static void mem_zero(void *dst, ULONG len) {
    BYTE *p = (BYTE *)dst;
    ULONG i;
    for (i = 0U; i < len; i++) {
        p[i] = 0U;
    }
}

static void mem_fill(void *dst, BYTE val, ULONG len) {
    BYTE *p = (BYTE *)dst;
    ULONG i;
    for (i = 0U; i < len; i++) {
        p[i] = val;
    }
}

static void mem_copy(void *dst, const void *src, ULONG len) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    ULONG i;
    if (d == s || len == 0U) {
        return;
    }
    if (d < s) {
        for (i = 0U; i < len; i++) {
            d[i] = s[i];
        }
    } else {
        for (i = len; i > 0U; i--) {
            d[i - 1U] = s[i - 1U];
        }
    }
}

static ULONG round_up_u32(ULONG val, ULONG align) {
    return (val + align - 1U) & ~(align - 1U);
}

static WCHAR rtl_upcase_wchar(WCHAR ch) {
    if (ch >= (WCHAR)'a' && ch <= (WCHAR)'z') {
        return (WCHAR)(ch - (WCHAR)('a' - 'A'));
    }
    if (ch >= 0x00E0U && ch <= 0x00F6U) {
        return (WCHAR)(ch - 0x20U);
    }
    if (ch >= 0x00F8U && ch <= 0x00FEU) {
        return (WCHAR)(ch - 0x20U);
    }
    return ch;
}

static UCHAR upcase_byte(UCHAR ch) {
    return (UCHAR)rtl_upcase_wchar((WCHAR)ch);
}

static ULONG read_le32(const BYTE *p) {
    return ((ULONG)p[0]) |
           ((ULONG)p[1] << 8) |
           ((ULONG)p[2] << 16) |
           ((ULONG)p[3] << 24);
}

static void write_le32(BYTE *p, ULONG v) {
    p[0] = (BYTE)(v & 0xFFU);
    p[1] = (BYTE)((v >> 8) & 0xFFU);
    p[2] = (BYTE)((v >> 16) & 0xFFU);
    p[3] = (BYTE)((v >> 24) & 0xFFU);
}

static USHORT read_le16(const BYTE *p) {
    return (USHORT)(((ULONG)p[0]) | ((ULONG)p[1] << 8));
}

static void write_le16(BYTE *p, USHORT v) {
    p[0] = (BYTE)(v & 0xFFU);
    p[1] = (BYTE)((v >> 8) & 0xFFU);
}

/* ---- Arena accessors ---- */

WASM_EXPORT
BYTE *regf_get_hive_ptr(void) {
    return g_hive;
}

WASM_EXPORT
ULONG regf_get_hive_capacity(void) {
    return REGF_MAX_HIVE_SIZE;
}

WASM_EXPORT
BYTE *regf_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT
ULONG regf_get_scratch_capacity(void) {
    return REGF_SCRATCH_SIZE;
}

/* ---- Cell index math (base/ntos/inc/hivedata.h) ---- */

WASM_EXPORT
ULONG regf_cell_type(HCELL_INDEX cell) {
    return (cell & HCELL_TYPE_MASK) >> HCELL_TYPE_SHIFT;
}

WASM_EXPORT
ULONG regf_cell_table(HCELL_INDEX cell) {
    return (cell & HCELL_TABLE_MASK) >> HCELL_TABLE_SHIFT;
}

WASM_EXPORT
ULONG regf_cell_block(HCELL_INDEX cell) {
    return (cell & HCELL_BLOCK_MASK) >> HCELL_BLOCK_SHIFT;
}

WASM_EXPORT
ULONG regf_cell_offset(HCELL_INDEX cell) {
    return (cell & HCELL_OFFSET_MASK);
}

WASM_EXPORT
ULONG regf_cell_to_file_offset(HCELL_INDEX cell) {
    if (cell == HCELL_NIL || regf_cell_type(cell) != 0U) {
        return HCELL_NIL;
    }
    return HBLOCK_SIZE + cell;
}

WASM_EXPORT
ULONG regf_cell_pad(ULONG version) {
    return (version >= 2U) ? 8U : 16U;
}

/* ---- HBASE_BLOCK checksum (base/ntos/config/hivesum.c) ---- */

WASM_EXPORT
ULONG regf_header_checksum(const BYTE *base_block) {
    ULONG sum = 0U;
    ULONG i;
    if (!base_block) {
        return 0U;
    }
    for (i = 0U; i < 127U; i++) {
        sum ^= read_le32(base_block + i * 4U);
    }
    if (sum == 0xFFFFFFFFU) {
        sum = 0xFFFFFFFEU;
    }
    if (sum == 0U) {
        sum = 1U;
    }
    return sum;
}

WASM_EXPORT
LONG regf_update_checksum(BYTE *base_block, ULONG len) {
    ULONG sum;
    if (!base_block || len < HBLOCK_SIZE) {
        return REGF_ERR_BAD_PARAM;
    }
    sum = regf_header_checksum(base_block);
    write_le32(base_block + 508U, sum);
    return (LONG)sum;
}

/* ---- HBASE_BLOCK init & validate (hiveinit.c / hivechek.c) ---- */

WASM_EXPORT
LONG regf_init_header(BYTE *buf, ULONG len, HCELL_INDEX root_cell,
                      ULONG minor_version, const BYTE *file_name,
                      ULONG file_name_len) {
    HBASE_BLOCK *hdr;
    ULONG i;
    ULONG copy_chars;
    ULONG start_char;

    if (!buf || len < HBLOCK_SIZE) {
        return REGF_ERR_BAD_PARAM;
    }
    if (minor_version < 1U || minor_version > HSYS_MINOR_SUPPORTED) {
        return REGF_ERR_BAD_VERSION;
    }

    mem_zero(buf, HBLOCK_SIZE);
    hdr = (HBASE_BLOCK *)buf;
    hdr->Signature = HBASE_BLOCK_SIGNATURE;
    hdr->Sequence1 = 1U;
    hdr->Sequence2 = 1U;
    hdr->TimeStamp = 0;
    hdr->Major = HSYS_MAJOR;
    hdr->Minor = minor_version;
    hdr->Type = HFILE_TYPE_PRIMARY;
    hdr->Format = HBASE_FORMAT_MEMORY;
    hdr->RootCell = root_cell;
    hdr->Length = (len >= HBLOCK_SIZE) ? ((len - HBLOCK_SIZE) & ~(HBLOCK_SIZE - 1U)) : 0U;
    hdr->Cluster = 1U;

    /* Copy tail of filename as UTF-16LE into FileName[64] (32 WCHARs) */
    if (file_name && file_name_len > 0U) {
        ULONG max_chars = (HBASE_NAME_ALLOC / 2U) - 1U;
        if (file_name_len > max_chars) {
            start_char = file_name_len - max_chars;
            copy_chars = max_chars;
        } else {
            start_char = 0U;
            copy_chars = file_name_len;
        }
        for (i = 0U; i < copy_chars; i++) {
            write_le16(hdr->FileName + i * 2U, (USHORT)file_name[start_char + i]);
        }
    }

    hdr->CheckSum = regf_header_checksum(buf);
    return REGF_OK;
}

WASM_EXPORT
LONG regf_validate_header(const BYTE *buf, ULONG len) {
    const HBASE_BLOCK *hdr;
    ULONG expected_sum;

    if (!buf || len < HBLOCK_SIZE) {
        return REGF_ERR_BAD_LENGTH;
    }
    hdr = (const HBASE_BLOCK *)buf;
    if (hdr->Signature != HBASE_BLOCK_SIGNATURE) {
        return REGF_ERR_BAD_SIG;
    }
    if (hdr->Major != HSYS_MAJOR || hdr->Minor > HSYS_MINOR_SUPPORTED) {
        return REGF_ERR_BAD_VERSION;
    }
    if (hdr->Sequence1 != hdr->Sequence2) {
        return REGF_ERR_BAD_SEQ;
    }
    if (hdr->Format != HBASE_FORMAT_MEMORY) {
        return REGF_ERR_BAD_FORMAT;
    }
    if (hdr->Length == 0U || (hdr->Length & (HBLOCK_SIZE - 1U)) != 0U) {
        return REGF_ERR_BAD_LENGTH;
    }
    if (HBLOCK_SIZE + hdr->Length > len) {
        return REGF_ERR_BAD_LENGTH;
    }
    expected_sum = regf_header_checksum(buf);
    if (hdr->CheckSum != expected_sum) {
        return REGF_ERR_BAD_CHECKSUM;
    }
    if (hdr->RootCell != HCELL_NIL && hdr->RootCell >= hdr->Length) {
        return REGF_ERR_BAD_ROOT;
    }
    return REGF_OK;
}

/* ---- HBIN init & HvCheckBin validation (hivechek.c) ---- */

WASM_EXPORT
LONG regf_init_bin(BYTE *bin_buf, ULONG file_offset, ULONG bin_size, ULONG version) {
    HBIN *bin;
    BYTE *first_cell;
    ULONG cell_size;

    if (!bin_buf || bin_size < HBLOCK_SIZE || (bin_size & (HBLOCK_SIZE - 1U)) != 0U) {
        return REGF_ERR_BAD_PARAM;
    }

    mem_zero(bin_buf, sizeof(HBIN));
    bin = (HBIN *)bin_buf;
    bin->Signature = HBIN_SIGNATURE;
    bin->FileOffset = file_offset;
    bin->Size = bin_size;

    cell_size = bin_size - (ULONG)sizeof(HBIN);
    first_cell = bin_buf + sizeof(HBIN);
    mem_fill(first_cell, HCELL_FREE_FILL, cell_size);
    write_le32(first_cell, cell_size); /* positive = free cell */
    if (version == 1U) {
        write_le32(first_cell + 4U, HBIN_NIL); /* OldCell.Last */
    }
    return REGF_OK;
}

WASM_EXPORT
LONG regf_validate_bin(const BYTE *bin_buf, ULONG buf_len, ULONG expected_offset,
                       ULONG version, ULONG *out_user_bytes) {
    const HBIN *bin;
    ULONG bin_size;
    ULONG off;
    ULONG last_off;
    ULONG freespace = 0U;
    ULONG allocated = 0U;
    ULONG userallocated = 0U;
    ULONG hdr_overhead;

    if (!bin_buf || buf_len < sizeof(HBIN)) {
        return 2010;
    }
    bin = (const HBIN *)bin_buf;
    if (bin->Signature != HBIN_SIGNATURE) {
        return 2010;
    }
    if (bin->FileOffset != expected_offset) {
        return 2010;
    }
    bin_size = bin->Size;
    if (bin_size < HBLOCK_SIZE || (bin_size & (HBLOCK_SIZE - 1U)) != 0U || bin_size > buf_len) {
        return 2010;
    }

    hdr_overhead = (version == 1U) ? 8U : 4U;
    off = (ULONG)sizeof(HBIN);
    last_off = off;

    while (off < bin_size) {
        LONG raw_size;
        ULONG abs_size;

        if (off + hdr_overhead > bin_size) {
            return 60;
        }
        if (version == 1U) {
            ULONG last_ptr = read_le32(bin_buf + off + 4U);
            if (off == sizeof(HBIN)) {
                if (last_ptr != HBIN_NIL) {
                    return 20;
                }
            } else {
                if (last_ptr != last_off) {
                    return 30;
                }
            }
        }

        raw_size = (LONG)read_le32(bin_buf + off);
        if (raw_size < 0) {
            abs_size = (ULONG)(-raw_size);
            if (abs_size < hdr_overhead || abs_size > bin_size || off + abs_size > bin_size) {
                return 40;
            }
            allocated += abs_size;
            userallocated += (abs_size - hdr_overhead);
            if (allocated > bin_size) {
                return 50;
            }
        } else {
            abs_size = (ULONG)raw_size;
            if (abs_size == 0U || abs_size > bin_size || off + abs_size > bin_size) {
                return 60;
            }
            freespace += abs_size;
            if (freespace > bin_size) {
                return 70;
            }
        }

        last_off = off;
        off += abs_size;
    }

    if (freespace + allocated + (ULONG)sizeof(HBIN) != bin_size) {
        return 995;
    }
    if (off != bin_size) {
        return 1000;
    }
    if (out_user_bytes) {
        *out_user_bytes += userallocated;
    }
    return 0;
}

WASM_EXPORT
LONG regf_validate_hive(const BYTE *hive_buf, ULONG hive_len, ULONG *out_user_bytes) {
    LONG rc;
    const HBASE_BLOCK *hdr;
    ULONG length;
    ULONG version;
    ULONG pos;
    ULONG total_user = 0U;

    rc = regf_validate_header(hive_buf, hive_len);
    if (rc != REGF_OK) {
        return rc;
    }
    hdr = (const HBASE_BLOCK *)hive_buf;
    length = hdr->Length;
    version = hdr->Minor;

    pos = 0U;
    while (pos < length) {
        const BYTE *bin_ptr = hive_buf + HBLOCK_SIZE + pos;
        const HBIN *bin = (const HBIN *)bin_ptr;
        LONG brc;

        if (length - pos < sizeof(HBIN)) {
            return 2010;
        }
        brc = regf_validate_bin(bin_ptr, length - pos, pos, version, &total_user);
        if (brc != 0) {
            return brc;
        }
        pos += bin->Size;
    }

    if (out_user_bytes) {
        *out_user_bytes = total_user;
    }
    return 0;
}

/* ---- Name compression & hashing (cmname.c / cmindex.c) ---- */

WASM_EXPORT
ULONG regf_hash_name_utf16(const WCHAR *name, ULONG char_count) {
    ULONG conv_key = 0U;
    ULONG i;
    if (!name) {
        return 0U;
    }
    for (i = 0U; i < char_count; i++) {
        conv_key = 37U * conv_key + (ULONG)rtl_upcase_wchar(name[i]);
    }
    return conv_key;
}

WASM_EXPORT
ULONG regf_hash_name_compressed(const BYTE *name, ULONG len) {
    ULONG conv_key = 0U;
    ULONG i;
    if (!name) {
        return 0U;
    }
    for (i = 0U; i < len; i++) {
        conv_key = 37U * conv_key + (ULONG)rtl_upcase_wchar((WCHAR)name[i]);
    }
    return conv_key;
}

WASM_EXPORT
ULONG regf_hash_name_ascii(const BYTE *name, ULONG len) {
    return regf_hash_name_compressed(name, len);
}

WASM_EXPORT
ULONG regf_lf_hint_ascii(const BYTE *name, ULONG len) {
    BYTE hint[4];
    ULONG i;
    hint[0] = 0U;
    hint[1] = 0U;
    hint[2] = 0U;
    hint[3] = 0U;
    if (name) {
        for (i = 0U; i < 4U && i < len; i++) {
            hint[i] = upcase_byte(name[i]);
        }
    }
    return read_le32(hint);
}

WASM_EXPORT
ULONG regf_name_size_compressed(const WCHAR *src_utf16, ULONG char_count, ULONG version) {
    ULONG i;
    if (version == 1U) {
        return char_count * 2U;
    }
    if (!src_utf16) {
        return 0U;
    }
    for (i = 0U; i < char_count; i++) {
        if (src_utf16[i] > 0x00FFU) {
            return char_count * 2U;
        }
    }
    return char_count;
}

WASM_EXPORT
ULONG regf_copy_name_compressed(BYTE *dst, const WCHAR *src_utf16,
                                ULONG char_count, ULONG version) {
    ULONG i;
    if (!dst || !src_utf16) {
        return 0U;
    }
    if (version == 1U) {
        mem_copy(dst, src_utf16, char_count * 2U);
        return char_count * 2U;
    }
    for (i = 0U; i < char_count; i++) {
        if (src_utf16[i] > 0x00FFU) {
            mem_copy(dst, src_utf16, char_count * 2U);
            return char_count * 2U;
        }
        dst[i] = (BYTE)(src_utf16[i] & 0xFFU);
    }
    return char_count;
}

WASM_EXPORT
ULONG regf_expand_compressed_name(WCHAR *dst_utf16, ULONG dst_chars,
                                  const BYTE *src_comp, ULONG src_len) {
    ULONG chars;
    ULONG i;
    if (!dst_utf16 || !src_comp) {
        return 0U;
    }
    chars = (dst_chars < src_len) ? dst_chars : src_len;
    for (i = 0U; i < chars; i++) {
        dst_utf16[i] = (WCHAR)src_comp[i];
    }
    return chars;
}

WASM_EXPORT
LONG regf_compare_compressed_name(const WCHAR *search_utf16, ULONG search_chars,
                                  const BYTE *comp_name, ULONG comp_len) {
    ULONG n1 = search_chars;
    ULONG n2 = comp_len;
    ULONG i = 0U;
    while (n1 > 0U && n2 > 0U) {
        WCHAR c1 = rtl_upcase_wchar(search_utf16[i]);
        WCHAR c2 = rtl_upcase_wchar((WCHAR)comp_name[i]);
        LONG diff = (LONG)c1 - (LONG)c2;
        if (diff != 0) {
            return diff;
        }
        i++;
        n1--;
        n2--;
    }
    return (LONG)n1 - (LONG)n2;
}

static LONG cmp_name_ascii_to_stored(const BYTE *search, ULONG search_len,
                                     const BYTE *stored, ULONG stored_len,
                                     ULONG is_compressed) {
    ULONG i;
    ULONG n2 = is_compressed ? stored_len : (stored_len / 2U);
    ULONG min_n = (search_len < n2) ? search_len : n2;

    for (i = 0U; i < min_n; i++) {
        WCHAR c1 = (WCHAR)upcase_byte(search[i]);
        WCHAR c2 = is_compressed
            ? (WCHAR)upcase_byte(stored[i])
            : rtl_upcase_wchar(read_le16(stored + i * 2U));
        if (c1 != c2) {
            return (LONG)c1 - (LONG)c2;
        }
    }
    return (LONG)search_len - (LONG)n2;
}

static ULONG hash_stored_name(const BYTE *stored, ULONG stored_len, ULONG is_compressed) {
    ULONG h = 0U;
    ULONG i;
    if (is_compressed) {
        return regf_hash_name_compressed(stored, stored_len);
    }
    for (i = 0U; i + 1U < stored_len; i += 2U) {
        h = 37U * h + (ULONG)rtl_upcase_wchar(read_le16(stored + i));
    }
    return h;
}

static ULONG copy_stored_name_ascii(BYTE *out, ULONG out_cap,
                                    const BYTE *stored, ULONG stored_len,
                                    ULONG is_compressed) {
    ULONG n = is_compressed ? stored_len : (stored_len / 2U);
    ULONG i;
    if (!out || out_cap == 0U) {
        return n;
    }
    for (i = 0U; i < n && i < out_cap; i++) {
        if (is_compressed) {
            out[i] = stored[i];
        } else {
            WCHAR w = read_le16(stored + i * 2U);
            out[i] = (w <= 0xFFU) ? (BYTE)w : (BYTE)'?';
        }
    }
    return n;
}

/* ---- Standalone NK / VK pack & unpack helpers ---- */

WASM_EXPORT
LONG regf_pack_nk(BYTE *cell_buf, ULONG cell_cap, const REGF_NK_INFO *info,
                  const BYTE *name, ULONG name_len, BYTE compressed) {
    CM_KEY_NODE *nk;
    ULONG total;

    if (!cell_buf || !info) {
        return REGF_ERR_BAD_PARAM;
    }
    total = (ULONG)sizeof(CM_KEY_NODE) + name_len;
    if (cell_cap < total) {
        return REGF_ERR_BUF_TOO_SMALL;
    }
    mem_zero(cell_buf, total);
    nk = (CM_KEY_NODE *)cell_buf;
    nk->Signature = CM_KEY_NODE_SIGNATURE;
    nk->Flags = compressed ? (USHORT)(info->Flags | KEY_COMP_NAME) : info->Flags;
    nk->LastWriteTime = 0;
    nk->Spare = 0U;
    nk->Parent = info->Parent;
    nk->SubKeyCounts[0] = info->SubKeyCount;
    nk->SubKeyCounts[1] = 0U;
    nk->SubKeyLists[0] = info->SubKeyList;
    nk->SubKeyLists[1] = HCELL_NIL;
    nk->ValueList.Count = info->ValueCount;
    nk->ValueList.List = info->ValueList;
    nk->Security = info->Security;
    nk->Class = info->Class;
    nk->MaxNameLen = info->MaxNameLen;
    nk->MaxClassLen = info->MaxClassLen;
    nk->MaxValueNameLen = info->MaxValueNameLen;
    nk->MaxValueDataLen = info->MaxValueDataLen;
    nk->WorkVar = 0U;
    nk->NameLength = (USHORT)name_len;
    nk->ClassLength = info->ClassLength;
    if (name && name_len > 0U) {
        mem_copy(cell_buf + sizeof(CM_KEY_NODE), name, name_len);
    }
    return (LONG)total;
}

WASM_EXPORT
LONG regf_unpack_nk(const BYTE *cell_buf, ULONG cell_len, REGF_NK_INFO *out_info) {
    const CM_KEY_NODE *nk;
    if (!cell_buf || !out_info || cell_len < sizeof(CM_KEY_NODE)) {
        return REGF_ERR_BAD_PARAM;
    }
    nk = (const CM_KEY_NODE *)cell_buf;
    if (nk->Signature != CM_KEY_NODE_SIGNATURE) {
        return REGF_ERR_BAD_SIG;
    }
    if ((ULONG)sizeof(CM_KEY_NODE) + nk->NameLength > cell_len) {
        return REGF_ERR_CORRUPT;
    }
    out_info->Flags = nk->Flags;
    out_info->Parent = nk->Parent;
    out_info->SubKeyCount = nk->SubKeyCounts[0];
    out_info->SubKeyList = nk->SubKeyLists[0];
    out_info->ValueCount = nk->ValueList.Count;
    out_info->ValueList = nk->ValueList.List;
    out_info->Security = nk->Security;
    out_info->Class = nk->Class;
    out_info->MaxNameLen = nk->MaxNameLen;
    out_info->MaxClassLen = nk->MaxClassLen;
    out_info->MaxValueNameLen = nk->MaxValueNameLen;
    out_info->MaxValueDataLen = nk->MaxValueDataLen;
    out_info->NameLength = nk->NameLength;
    out_info->ClassLength = nk->ClassLength;
    return REGF_OK;
}

WASM_EXPORT
LONG regf_pack_vk(BYTE *cell_buf, ULONG cell_cap, const REGF_VK_INFO *info,
                  const BYTE *name, ULONG name_len, BYTE compressed) {
    CM_KEY_VALUE *vk;
    ULONG total;

    if (!cell_buf || !info) {
        return REGF_ERR_BAD_PARAM;
    }
    total = (ULONG)sizeof(CM_KEY_VALUE) + name_len;
    if (cell_cap < total) {
        return REGF_ERR_BUF_TOO_SMALL;
    }
    mem_zero(cell_buf, total);
    vk = (CM_KEY_VALUE *)cell_buf;
    vk->Signature = CM_KEY_VALUE_SIGNATURE;
    vk->NameLength = (USHORT)name_len;
    vk->DataLength = info->DataLength;
    vk->Data = info->Data;
    vk->Type = info->Type;
    vk->Flags = compressed ? (USHORT)(info->Flags | VALUE_COMP_NAME) : info->Flags;
    vk->Spare = 0U;
    if (name && name_len > 0U) {
        mem_copy(cell_buf + sizeof(CM_KEY_VALUE), name, name_len);
    }
    return (LONG)total;
}

WASM_EXPORT
LONG regf_unpack_vk(const BYTE *cell_buf, ULONG cell_len, REGF_VK_INFO *out_info) {
    const CM_KEY_VALUE *vk;
    if (!cell_buf || !out_info || cell_len < sizeof(CM_KEY_VALUE)) {
        return REGF_ERR_BAD_PARAM;
    }
    vk = (const CM_KEY_VALUE *)cell_buf;
    if (vk->Signature != CM_KEY_VALUE_SIGNATURE) {
        return REGF_ERR_BAD_SIG;
    }
    if ((ULONG)sizeof(CM_KEY_VALUE) + vk->NameLength > cell_len) {
        return REGF_ERR_CORRUPT;
    }
    out_info->NameLength = vk->NameLength;
    out_info->DataLength = vk->DataLength;
    out_info->Data = vk->Data;
    out_info->Type = vk->Type;
    out_info->Flags = vk->Flags;
    if (vk->DataLength >= CM_KEY_VALUE_SPECIAL_SIZE) {
        out_info->IsSmall = 1U;
        out_info->RealDataSize = vk->DataLength - CM_KEY_VALUE_SPECIAL_SIZE;
    } else {
        out_info->IsSmall = 0U;
        out_info->RealDataSize = vk->DataLength;
    }
    return REGF_OK;
}

/* ---- In-memory hive arena cell management ---- */

static HBASE_BLOCK *arena_hdr(void) {
    return (HBASE_BLOCK *)g_hive;
}

static BYTE *arena_cell_data(HCELL_INDEX cell) {
    ULONG file_off;
    LONG raw_size;
    if (!g_hive_ready || cell == HCELL_NIL || regf_cell_type(cell) != 0U) {
        return NULL;
    }
    file_off = HBLOCK_SIZE + cell;
    if (file_off + 4U > HBLOCK_SIZE + arena_hdr()->Length) {
        return NULL;
    }
    raw_size = (LONG)read_le32(g_hive + file_off);
    if (raw_size >= 0) {
        return NULL;
    }
    return g_hive + file_off + 4U;
}

static ULONG arena_cell_user_size(HCELL_INDEX cell) {
    ULONG file_off;
    LONG raw_size;
    if (!g_hive_ready || cell == HCELL_NIL || regf_cell_type(cell) != 0U) {
        return 0U;
    }
    file_off = HBLOCK_SIZE + cell;
    if (file_off + 4U > HBLOCK_SIZE + arena_hdr()->Length) {
        return 0U;
    }
    raw_size = (LONG)read_le32(g_hive + file_off);
    if (raw_size >= 0) {
        return 0U;
    }
    return (ULONG)(-raw_size) - 4U;
}

static void arena_sync_header(void) {
    HBASE_BLOCK *hdr = arena_hdr();
    hdr->Sequence1 += 1U;
    hdr->Sequence2 = hdr->Sequence1;
    hdr->CheckSum = regf_header_checksum(g_hive);
}

static HCELL_INDEX arena_add_bin(ULONG needed_bytes) {
    HBASE_BLOCK *hdr = arena_hdr();
    ULONG bin_offset = hdr->Length;
    ULONG bin_size = round_up_u32(needed_bytes + (ULONG)sizeof(HBIN), HBLOCK_SIZE);

    if (HBLOCK_SIZE + bin_offset + bin_size > REGF_MAX_HIVE_SIZE) {
        return HCELL_NIL;
    }
    if (regf_init_bin(g_hive + HBLOCK_SIZE + bin_offset, bin_offset, bin_size, g_hive_version) != REGF_OK) {
        return HCELL_NIL;
    }
    hdr->Length += bin_size;
    return bin_offset;
}

WASM_EXPORT
HCELL_INDEX regf_alloc_cell(ULONG user_size) {
    HBASE_BLOCK *hdr;
    ULONG total_need;
    ULONG pos;
    ULONG pad;
    ULONG attempt;

    if (!g_hive_ready || user_size == 0U || user_size > (1024U * 1024U)) {
        return HCELL_NIL;
    }
    hdr = arena_hdr();
    pad = regf_cell_pad(g_hive_version);
    total_need = round_up_u32(user_size + 4U, pad);

    for (attempt = 0U; attempt < 2U; attempt++) {
        pos = 0U;
        while (pos < hdr->Length) {
            BYTE *bin_ptr = g_hive + HBLOCK_SIZE + pos;
            const HBIN *bin = (const HBIN *)bin_ptr;
            ULONG off = (ULONG)sizeof(HBIN);

            if (bin->Signature != HBIN_SIGNATURE || bin->Size < HBLOCK_SIZE) {
                return HCELL_NIL;
            }
            while (off < bin->Size) {
                LONG raw_size = (LONG)read_le32(bin_ptr + off);
                ULONG abs_size = (raw_size < 0) ? (ULONG)(-raw_size) : (ULONG)raw_size;
                if (abs_size == 0U || off + abs_size > bin->Size) {
                    return HCELL_NIL;
                }
                if (raw_size > 0 && abs_size >= total_need) {
                    ULONG rem = abs_size - total_need;
                    if (rem >= pad) {
                        write_le32(bin_ptr + off, (ULONG)(-(LONG)total_need));
                        mem_fill(bin_ptr + off + 4U, HCELL_ALLOCATE_FILL, total_need - 4U);
                        write_le32(bin_ptr + off + total_need, rem);
                    } else {
                        write_le32(bin_ptr + off, (ULONG)(-(LONG)abs_size));
                        mem_fill(bin_ptr + off + 4U, HCELL_ALLOCATE_FILL, abs_size - 4U);
                    }
                    arena_sync_header();
                    return pos + off;
                }
                off += abs_size;
            }
            pos += bin->Size;
        }
        if (attempt == 0U) {
            if (arena_add_bin(total_need) == HCELL_NIL) {
                return HCELL_NIL;
            }
        }
    }
    return HCELL_NIL;
}

WASM_EXPORT
LONG regf_free_cell(HCELL_INDEX cell) {
    HBASE_BLOCK *hdr;
    ULONG pos;

    if (!g_hive_ready || cell == HCELL_NIL || regf_cell_type(cell) != 0U) {
        return REGF_ERR_BAD_PARAM;
    }
    hdr = arena_hdr();
    pos = 0U;
    while (pos < hdr->Length) {
        BYTE *bin_ptr = g_hive + HBLOCK_SIZE + pos;
        const HBIN *bin = (const HBIN *)bin_ptr;
        if (bin->Signature != HBIN_SIGNATURE || bin->Size < HBLOCK_SIZE) {
            return REGF_ERR_CORRUPT;
        }
        if (cell >= pos + sizeof(HBIN) && cell < pos + bin->Size) {
            ULONG target_off = cell - pos;
            ULONG off = (ULONG)sizeof(HBIN);
            ULONG prev_off = 0U;
            LONG prev_size = 0;

            while (off < bin->Size) {
                LONG raw_size = (LONG)read_le32(bin_ptr + off);
                ULONG abs_size = (raw_size < 0) ? (ULONG)(-raw_size) : (ULONG)raw_size;
                if (abs_size == 0U || off + abs_size > bin->Size) {
                    return REGF_ERR_CORRUPT;
                }
                if (off == target_off) {
                    ULONG new_off = off;
                    ULONG new_size = abs_size;
                    ULONG next_off = off + abs_size;
                    if (raw_size >= 0) {
                        return REGF_ERR_BAD_PARAM; /* already free */
                    }
                    /* Coalesce forward */
                    if (next_off < bin->Size) {
                        LONG next_raw = (LONG)read_le32(bin_ptr + next_off);
                        if (next_raw > 0) {
                            new_size += (ULONG)next_raw;
                        }
                    }
                    /* Coalesce backward */
                    if (prev_off != 0U && prev_size > 0) {
                        new_off = prev_off;
                        new_size += (ULONG)prev_size;
                    }
                    write_le32(bin_ptr + new_off, new_size);
                    mem_fill(bin_ptr + new_off + 4U, HCELL_FREE_FILL, new_size - 4U);
                    arena_sync_header();
                    return REGF_OK;
                }
                prev_off = off;
                prev_size = raw_size;
                off += abs_size;
            }
            return REGF_ERR_NOT_FOUND;
        }
        pos += bin->Size;
    }
    return REGF_ERR_NOT_FOUND;
}

/* ---- Hive lifecycle ---- */

WASM_EXPORT
HCELL_INDEX regf_hive_create(ULONG minor_version, const BYTE *root_name, ULONG root_name_len) {
    ULONG total_init = HBLOCK_SIZE * 2U;
    HCELL_INDEX root_cell;
    BYTE *nk_ptr;
    REGF_NK_INFO info;
    BYTE hive_name[] = { 'r', 'e', 'g', 'f' };

    if (minor_version < 2U || minor_version > HSYS_MINOR_SUPPORTED) {
        minor_version = HSYS_WHISTLER;
    }
    if (!root_name || root_name_len == 0U) {
        root_name = (const BYTE *)"ROOT";
        root_name_len = 4U;
    }
    if (root_name_len > REGF_MAX_NAME_LEN) {
        return HCELL_NIL;
    }

    mem_zero(g_hive, total_init);
    g_hive_version = minor_version;
    g_hive_ready = 0U;

    if (regf_init_header(g_hive, total_init, HCELL_NIL, minor_version,
                         hive_name, (ULONG)sizeof(hive_name)) != REGF_OK) {
        return HCELL_NIL;
    }
    if (regf_init_bin(g_hive + HBLOCK_SIZE, 0U, HBLOCK_SIZE, minor_version) != REGF_OK) {
        return HCELL_NIL;
    }
    g_hive_ready = 1U;

    root_cell = regf_alloc_cell((ULONG)sizeof(CM_KEY_NODE) + root_name_len);
    if (root_cell == HCELL_NIL) {
        g_hive_ready = 0U;
        return HCELL_NIL;
    }

    nk_ptr = arena_cell_data(root_cell);
    mem_zero(&info, (ULONG)sizeof(info));
    info.Flags = KEY_HIVE_ENTRY | KEY_NO_DELETE;
    info.Parent = HCELL_NIL;
    info.SubKeyList = HCELL_NIL;
    info.ValueList = HCELL_NIL;
    info.Security = HCELL_NIL;
    info.Class = HCELL_NIL;
    regf_pack_nk(nk_ptr, arena_cell_user_size(root_cell), &info, root_name, root_name_len, 1U);

    arena_hdr()->RootCell = root_cell;
    arena_sync_header();
    return root_cell;
}

WASM_EXPORT
LONG regf_hive_load(const BYTE *src, ULONG len) {
    LONG rc;
    if (!src || len < HBLOCK_SIZE * 2U || len > REGF_MAX_HIVE_SIZE) {
        return REGF_ERR_BAD_PARAM;
    }
    rc = regf_validate_hive(src, len, NULL);
    if (rc != 0) {
        return rc;
    }
    mem_copy(g_hive, src, len);
    g_hive_version = ((const HBASE_BLOCK *)g_hive)->Minor;
    g_hive_ready = 1U;
    return REGF_OK;
}

WASM_EXPORT
ULONG regf_hive_get_size(void) {
    if (!g_hive_ready) {
        return 0U;
    }
    return HBLOCK_SIZE + arena_hdr()->Length;
}

WASM_EXPORT
HCELL_INDEX regf_hive_get_root(void) {
    if (!g_hive_ready) {
        return HCELL_NIL;
    }
    return arena_hdr()->RootCell;
}

WASM_EXPORT
LONG regf_hive_validate(ULONG *out_user_bytes) {
    if (!g_hive_ready) {
        return REGF_ERR_BAD_PARAM;
    }
    return regf_validate_hive(g_hive, regf_hive_get_size(), out_user_bytes);
}

/* ---- Subkey index helpers (lf/lh/li) ---- */

static LONG find_subkey_in_leaf(HCELL_INDEX list_cell, const BYTE *name,
                                ULONG name_len, HCELL_INDEX *out_cell,
                                ULONG *out_pos) {
    BYTE *idx_ptr = arena_cell_data(list_cell);
    const CM_KEY_FAST_INDEX *fast;
    ULONG count;
    ULONG i;
    ULONG target_hash;

    if (!idx_ptr) {
        return REGF_ERR_CORRUPT;
    }
    fast = (const CM_KEY_FAST_INDEX *)idx_ptr;
    count = fast->Count;
    target_hash = regf_hash_name_ascii(name, name_len);

    if (fast->Signature == CM_KEY_HASH_LEAF || fast->Signature == CM_KEY_FAST_LEAF) {
        for (i = 0U; i < count; i++) {
            HCELL_INDEX child = fast->List[i].Cell;
            BYTE *nk_ptr;
            const CM_KEY_NODE *nk;
            const BYTE *nk_name;
            ULONG is_comp;
            if (fast->Signature == CM_KEY_HASH_LEAF && fast->List[i].u.HashKey != target_hash) {
                continue;
            }
            nk_ptr = arena_cell_data(child);
            if (!nk_ptr) {
                continue;
            }
            nk = (const CM_KEY_NODE *)nk_ptr;
            if (nk->Signature != CM_KEY_NODE_SIGNATURE) {
                continue;
            }
            nk_name = nk_ptr + sizeof(CM_KEY_NODE);
            is_comp = (nk->Flags & KEY_COMP_NAME) ? 1U : 0U;
            if (cmp_name_ascii_to_stored(name, name_len, nk_name, nk->NameLength, is_comp) == 0) {
                if (out_cell) {
                    *out_cell = child;
                }
                if (out_pos) {
                    *out_pos = i;
                }
                return REGF_OK;
            }
        }
        return REGF_ERR_NOT_FOUND;
    }

    if (fast->Signature == CM_KEY_INDEX_LEAF) {
        const CM_KEY_INDEX *plain = (const CM_KEY_INDEX *)idx_ptr;
        for (i = 0U; i < count; i++) {
            HCELL_INDEX child = plain->List[i];
            BYTE *nk_ptr = arena_cell_data(child);
            const CM_KEY_NODE *nk;
            const BYTE *nk_name;
            ULONG is_comp;
            if (!nk_ptr) {
                continue;
            }
            nk = (const CM_KEY_NODE *)nk_ptr;
            if (nk->Signature != CM_KEY_NODE_SIGNATURE) {
                continue;
            }
            nk_name = nk_ptr + sizeof(CM_KEY_NODE);
            is_comp = (nk->Flags & KEY_COMP_NAME) ? 1U : 0U;
            if (cmp_name_ascii_to_stored(name, name_len, nk_name, nk->NameLength, is_comp) == 0) {
                if (out_cell) {
                    *out_cell = child;
                }
                if (out_pos) {
                    *out_pos = i;
                }
                return REGF_OK;
            }
        }
        return REGF_ERR_NOT_FOUND;
    }

    return REGF_ERR_CORRUPT;
}

WASM_EXPORT
HCELL_INDEX regf_key_open_subkey(HCELL_INDEX parent_cell, const BYTE *name, ULONG name_len) {
    BYTE *nk_ptr;
    const CM_KEY_NODE *parent;
    HCELL_INDEX found = HCELL_NIL;

    if (!g_hive_ready || !name || name_len == 0U) {
        return HCELL_NIL;
    }
    nk_ptr = arena_cell_data(parent_cell);
    if (!nk_ptr) {
        return HCELL_NIL;
    }
    parent = (const CM_KEY_NODE *)nk_ptr;
    if (parent->Signature != CM_KEY_NODE_SIGNATURE) {
        return HCELL_NIL;
    }
    if (parent->SubKeyCounts[0] == 0U || parent->SubKeyLists[0] == HCELL_NIL) {
        return HCELL_NIL;
    }
    if (find_subkey_in_leaf(parent->SubKeyLists[0], name, name_len, &found, NULL) != REGF_OK) {
        return HCELL_NIL;
    }
    return found;
}

WASM_EXPORT
HCELL_INDEX regf_key_create_subkey(HCELL_INDEX parent_cell, const BYTE *name,
                                   ULONG name_len, ULONG flags) {
    BYTE *parent_ptr;
    CM_KEY_NODE *parent;
    HCELL_INDEX existing;
    HCELL_INDEX child_cell;
    HCELL_INDEX old_list;
    HCELL_INDEX new_list;
    BYTE *child_ptr;
    BYTE *new_idx_ptr;
    CM_KEY_FAST_INDEX *new_fast;
    REGF_NK_INFO info;
    ULONG old_count;
    ULONG new_count;
    USHORT leaf_sig;
    ULONG entry_key;
    ULONG i;

    if (!g_hive_ready || !name || name_len == 0U || name_len > REGF_MAX_NAME_LEN) {
        return HCELL_NIL;
    }
    parent_ptr = arena_cell_data(parent_cell);
    if (!parent_ptr) {
        return HCELL_NIL;
    }
    parent = (CM_KEY_NODE *)parent_ptr;
    if (parent->Signature != CM_KEY_NODE_SIGNATURE) {
        return HCELL_NIL;
    }

    existing = regf_key_open_subkey(parent_cell, name, name_len);
    if (existing != HCELL_NIL) {
        return existing;
    }

    old_count = parent->SubKeyCounts[0];
    if (old_count >= REGF_MAX_INDEX_ENTRIES) {
        return HCELL_NIL;
    }
    old_list = parent->SubKeyLists[0];
    new_count = old_count + 1U;
    leaf_sig = (g_hive_version >= HSYS_WHISTLER) ? CM_KEY_HASH_LEAF : CM_KEY_FAST_LEAF;
    entry_key = (leaf_sig == CM_KEY_HASH_LEAF)
        ? regf_hash_name_ascii(name, name_len)
        : regf_lf_hint_ascii(name, name_len);

    child_cell = regf_alloc_cell((ULONG)sizeof(CM_KEY_NODE) + name_len);
    if (child_cell == HCELL_NIL) {
        return HCELL_NIL;
    }
    child_ptr = arena_cell_data(child_cell);
    mem_zero(&info, (ULONG)sizeof(info));
    info.Flags = (USHORT)(flags & 0xFFFFU);
    info.Parent = parent_cell;
    info.SubKeyList = HCELL_NIL;
    info.ValueList = HCELL_NIL;
    info.Security = HCELL_NIL;
    info.Class = HCELL_NIL;
    regf_pack_nk(child_ptr, arena_cell_user_size(child_cell), &info, name, name_len, 1U);

    new_list = regf_alloc_cell(4U + new_count * (ULONG)sizeof(CM_INDEX));
    if (new_list == HCELL_NIL) {
        regf_free_cell(child_cell);
        return HCELL_NIL;
    }

    new_idx_ptr = arena_cell_data(new_list);
    new_fast = (CM_KEY_FAST_INDEX *)new_idx_ptr;
    new_fast->Signature = leaf_sig;
    new_fast->Count = (USHORT)new_count;

    if (old_count > 0U && old_list != HCELL_NIL) {
        BYTE *old_ptr = arena_cell_data(old_list);
        const CM_KEY_FAST_INDEX *old_fast = (const CM_KEY_FAST_INDEX *)old_ptr;
        if (old_fast->Signature == CM_KEY_HASH_LEAF || old_fast->Signature == CM_KEY_FAST_LEAF) {
            for (i = 0U; i < old_count; i++) {
                new_fast->List[i] = old_fast->List[i];
            }
        } else {
            const CM_KEY_INDEX *old_plain = (const CM_KEY_INDEX *)old_ptr;
            for (i = 0U; i < old_count; i++) {
                BYTE *cptr = arena_cell_data(old_plain->List[i]);
                const CM_KEY_NODE *cnk = (const CM_KEY_NODE *)cptr;
                new_fast->List[i].Cell = old_plain->List[i];
                if (cnk) {
                    const BYTE *cname = cptr + sizeof(CM_KEY_NODE);
                    ULONG ccomp = (cnk->Flags & KEY_COMP_NAME) ? 1U : 0U;
                    new_fast->List[i].u.HashKey = hash_stored_name(cname, cnk->NameLength, ccomp);
                } else {
                    new_fast->List[i].u.HashKey = 0U;
                }
            }
        }
    }

    /* Insert keeping entries sorted by HashKey/NameHint or name */
    new_fast->List[old_count].Cell = child_cell;
    new_fast->List[old_count].u.HashKey = entry_key;

    /* Simple insertion sort step for the newly added entry */
    for (i = old_count; i > 0U; i--) {
        if (new_fast->List[i].u.HashKey < new_fast->List[i - 1U].u.HashKey) {
            CM_INDEX tmp = new_fast->List[i - 1U];
            new_fast->List[i - 1U] = new_fast->List[i];
            new_fast->List[i] = tmp;
        } else {
            break;
        }
    }

    /* Re-fetch parent pointer (arena never reallocs, still clean) */
    parent = (CM_KEY_NODE *)arena_cell_data(parent_cell);
    parent->SubKeyCounts[0] = new_count;
    parent->SubKeyLists[0] = new_list;
    if (name_len * 2U > parent->MaxNameLen) {
        parent->MaxNameLen = name_len * 2U;
    }

    if (old_list != HCELL_NIL) {
        regf_free_cell(old_list);
    }
    arena_sync_header();
    return child_cell;
}

WASM_EXPORT
HCELL_INDEX regf_key_open_path(const BYTE *path, ULONG path_len) {
    HCELL_INDEX cur;
    ULONG i = 0U;

    if (!g_hive_ready) {
        return HCELL_NIL;
    }
    cur = arena_hdr()->RootCell;
    if (!path || path_len == 0U) {
        return cur;
    }

    while (i < path_len) {
        ULONG start;
        ULONG seg_len;
        while (i < path_len && path[i] == (BYTE)'\\') {
            i++;
        }
        if (i >= path_len) {
            break;
        }
        start = i;
        while (i < path_len && path[i] != (BYTE)'\\') {
            i++;
        }
        seg_len = i - start;
        cur = regf_key_open_subkey(cur, path + start, seg_len);
        if (cur == HCELL_NIL) {
            return HCELL_NIL;
        }
    }
    return cur;
}

WASM_EXPORT
HCELL_INDEX regf_key_enum_subkey(HCELL_INDEX parent_cell, ULONG index,
                                 BYTE *out_name, ULONG out_name_cap,
                                 ULONG *out_name_len) {
    BYTE *parent_ptr;
    const CM_KEY_NODE *parent;
    BYTE *idx_ptr;
    const CM_KEY_FAST_INDEX *fast;
    HCELL_INDEX child;
    BYTE *child_ptr;
    const CM_KEY_NODE *nk;
    ULONG is_comp;
    ULONG nlen;

    if (!g_hive_ready) {
        return HCELL_NIL;
    }
    parent_ptr = arena_cell_data(parent_cell);
    if (!parent_ptr) {
        return HCELL_NIL;
    }
    parent = (const CM_KEY_NODE *)parent_ptr;
    if (parent->Signature != CM_KEY_NODE_SIGNATURE || index >= parent->SubKeyCounts[0]) {
        return HCELL_NIL;
    }
    idx_ptr = arena_cell_data(parent->SubKeyLists[0]);
    if (!idx_ptr) {
        return HCELL_NIL;
    }
    fast = (const CM_KEY_FAST_INDEX *)idx_ptr;
    if (fast->Signature == CM_KEY_HASH_LEAF || fast->Signature == CM_KEY_FAST_LEAF) {
        child = fast->List[index].Cell;
    } else if (fast->Signature == CM_KEY_INDEX_LEAF) {
        child = ((const CM_KEY_INDEX *)idx_ptr)->List[index];
    } else {
        return HCELL_NIL;
    }

    child_ptr = arena_cell_data(child);
    if (!child_ptr) {
        return HCELL_NIL;
    }
    nk = (const CM_KEY_NODE *)child_ptr;
    if (nk->Signature != CM_KEY_NODE_SIGNATURE) {
        return HCELL_NIL;
    }
    is_comp = (nk->Flags & KEY_COMP_NAME) ? 1U : 0U;
    nlen = copy_stored_name_ascii(out_name, out_name_cap,
                                  child_ptr + sizeof(CM_KEY_NODE),
                                  nk->NameLength, is_comp);
    if (out_name_len) {
        *out_name_len = nlen;
    }
    return child;
}

WASM_EXPORT
LONG regf_key_delete_subkey(HCELL_INDEX parent_cell, const BYTE *name, ULONG name_len) {
    BYTE *parent_ptr;
    CM_KEY_NODE *parent;
    HCELL_INDEX child = HCELL_NIL;
    ULONG pos = 0U;
    BYTE *child_ptr;
    const CM_KEY_NODE *child_nk;
    BYTE *idx_ptr;
    CM_KEY_FAST_INDEX *fast;
    ULONG count;
    ULONG i;

    if (!g_hive_ready || !name || name_len == 0U) {
        return REGF_ERR_BAD_PARAM;
    }
    parent_ptr = arena_cell_data(parent_cell);
    if (!parent_ptr) {
        return REGF_ERR_BAD_PARAM;
    }
    parent = (CM_KEY_NODE *)parent_ptr;
    if (parent->Signature != CM_KEY_NODE_SIGNATURE) {
        return REGF_ERR_BAD_SIG;
    }
    if (parent->SubKeyCounts[0] == 0U || parent->SubKeyLists[0] == HCELL_NIL) {
        return REGF_ERR_NOT_FOUND;
    }

    if (find_subkey_in_leaf(parent->SubKeyLists[0], name, name_len, &child, &pos) != REGF_OK) {
        return REGF_ERR_NOT_FOUND;
    }

    child_ptr = arena_cell_data(child);
    if (!child_ptr) {
        return REGF_ERR_CORRUPT;
    }
    child_nk = (const CM_KEY_NODE *)child_ptr;
    if (child_nk->Flags & KEY_NO_DELETE) {
        return REGF_ERR_PROTECTED;
    }
    if (child_nk->SubKeyCounts[0] > 0U || child_nk->SubKeyCounts[1] > 0U) {
        return REGF_ERR_NOT_EMPTY;
    }

    /* Free child's values if any */
    if (child_nk->ValueList.Count > 0U && child_nk->ValueList.List != HCELL_NIL) {
        BYTE *vl_ptr = arena_cell_data(child_nk->ValueList.List);
        if (vl_ptr) {
            for (i = 0U; i < child_nk->ValueList.Count; i++) {
                HCELL_INDEX vc = read_le32(vl_ptr + i * 4U);
                BYTE *vp = arena_cell_data(vc);
                if (vp) {
                    const CM_KEY_VALUE *vk = (const CM_KEY_VALUE *)vp;
                    if (vk->DataLength < CM_KEY_VALUE_SPECIAL_SIZE && vk->DataLength > 0U &&
                        vk->Data != HCELL_NIL) {
                        regf_free_cell(vk->Data);
                    }
                    regf_free_cell(vc);
                }
            }
            regf_free_cell(child_nk->ValueList.List);
        }
    }

    /* Remove from parent's index list */
    idx_ptr = arena_cell_data(parent->SubKeyLists[0]);
    fast = (CM_KEY_FAST_INDEX *)idx_ptr;
    count = parent->SubKeyCounts[0];

    if (count == 1U) {
        HCELL_INDEX old_list = parent->SubKeyLists[0];
        parent->SubKeyCounts[0] = 0U;
        parent->SubKeyLists[0] = HCELL_NIL;
        regf_free_cell(old_list);
    } else {
        if (fast->Signature == CM_KEY_HASH_LEAF || fast->Signature == CM_KEY_FAST_LEAF) {
            for (i = pos; i + 1U < count; i++) {
                fast->List[i] = fast->List[i + 1U];
            }
        } else {
            CM_KEY_INDEX *plain = (CM_KEY_INDEX *)idx_ptr;
            for (i = pos; i + 1U < count; i++) {
                plain->List[i] = plain->List[i + 1U];
            }
        }
        fast->Count = (USHORT)(count - 1U);
        parent->SubKeyCounts[0] = count - 1U;
    }

    regf_free_cell(child);
    arena_sync_header();
    return REGF_OK;
}

/* ---- Value list CRUD (cmvalue.c) ---- */

static LONG find_value_in_key(const CM_KEY_NODE *nk, const BYTE *name,
                              ULONG name_len, HCELL_INDEX *out_cell,
                              ULONG *out_pos) {
    ULONG count;
    BYTE *vl_ptr;
    ULONG i;

    count = nk->ValueList.Count;
    if (count == 0U || nk->ValueList.List == HCELL_NIL) {
        return REGF_ERR_NOT_FOUND;
    }
    vl_ptr = arena_cell_data(nk->ValueList.List);
    if (!vl_ptr) {
        return REGF_ERR_CORRUPT;
    }
    for (i = 0U; i < count; i++) {
        HCELL_INDEX vc = read_le32(vl_ptr + i * 4U);
        BYTE *vp = arena_cell_data(vc);
        const CM_KEY_VALUE *vk;
        ULONG is_comp;
        if (!vp) {
            continue;
        }
        vk = (const CM_KEY_VALUE *)vp;
        if (vk->Signature != CM_KEY_VALUE_SIGNATURE) {
            continue;
        }
        is_comp = (vk->Flags & VALUE_COMP_NAME) ? 1U : 0U;
        if (cmp_name_ascii_to_stored(name, name_len, vp + sizeof(CM_KEY_VALUE),
                                     vk->NameLength, is_comp) == 0) {
            if (out_cell) {
                *out_cell = vc;
            }
            if (out_pos) {
                *out_pos = i;
            }
            return REGF_OK;
        }
    }
    return REGF_ERR_NOT_FOUND;
}

WASM_EXPORT
LONG regf_val_set(HCELL_INDEX key_cell, const BYTE *name, ULONG name_len,
                  ULONG type, const BYTE *data, ULONG data_len) {
    BYTE *nk_ptr;
    CM_KEY_NODE *nk;
    HCELL_INDEX existing_vk = HCELL_NIL;
    ULONG pos = 0U;
    HCELL_INDEX vk_cell;
    HCELL_INDEX data_cell = HCELL_NIL;
    ULONG stored_data_len;
    ULONG stored_data_field;
    REGF_VK_INFO vinfo;
    BYTE *vk_ptr;

    if (!g_hive_ready || name_len > REGF_MAX_NAME_LEN) {
        return REGF_ERR_BAD_PARAM;
    }
    if (name_len > 0U && !name) {
        return REGF_ERR_BAD_PARAM;
    }
    if (data_len > 0U && !data) {
        return REGF_ERR_BAD_PARAM;
    }

    nk_ptr = arena_cell_data(key_cell);
    if (!nk_ptr) {
        return REGF_ERR_BAD_PARAM;
    }
    nk = (CM_KEY_NODE *)nk_ptr;
    if (nk->Signature != CM_KEY_NODE_SIGNATURE) {
        return REGF_ERR_BAD_SIG;
    }

    if (data_len <= CM_KEY_VALUE_SMALL) {
        BYTE inline_buf[4];
        mem_zero(inline_buf, 4U);
        if (data_len > 0U) {
            mem_copy(inline_buf, data, data_len);
        }
        stored_data_len = CM_KEY_VALUE_SPECIAL_SIZE | data_len;
        stored_data_field = read_le32(inline_buf);
    } else {
        BYTE *dp;
        data_cell = regf_alloc_cell(data_len);
        if (data_cell == HCELL_NIL) {
            return REGF_ERR_NO_SPACE;
        }
        dp = arena_cell_data(data_cell);
        mem_copy(dp, data, data_len);
        stored_data_len = data_len;
        stored_data_field = data_cell;
    }

    if (find_value_in_key(nk, name, name_len, &existing_vk, &pos) == REGF_OK) {
        BYTE *old_vp = arena_cell_data(existing_vk);
        CM_KEY_VALUE *old_vk = (CM_KEY_VALUE *)old_vp;
        if (old_vk->DataLength < CM_KEY_VALUE_SPECIAL_SIZE && old_vk->DataLength > 0U &&
            old_vk->Data != HCELL_NIL) {
            regf_free_cell(old_vk->Data);
        }
        old_vk->DataLength = stored_data_len;
        old_vk->Data = stored_data_field;
        old_vk->Type = type;
        if (data_len > nk->MaxValueDataLen) {
            nk->MaxValueDataLen = data_len;
        }
        arena_sync_header();
        return REGF_OK;
    }

    vk_cell = regf_alloc_cell((ULONG)sizeof(CM_KEY_VALUE) + name_len);
    if (vk_cell == HCELL_NIL) {
        if (data_cell != HCELL_NIL) {
            regf_free_cell(data_cell);
        }
        return REGF_ERR_NO_SPACE;
    }

    vk_ptr = arena_cell_data(vk_cell);
    mem_zero(&vinfo, (ULONG)sizeof(vinfo));
    vinfo.DataLength = stored_data_len;
    vinfo.Data = stored_data_field;
    vinfo.Type = type;
    vinfo.Flags = 0U;
    regf_pack_vk(vk_ptr, arena_cell_user_size(vk_cell), &vinfo, name, name_len, 1U);

    {
        ULONG old_count = nk->ValueList.Count;
        HCELL_INDEX old_list = nk->ValueList.List;
        HCELL_INDEX new_list = regf_alloc_cell((old_count + 1U) * 4U);
        BYTE *new_vl_ptr;
        ULONG i;

        if (new_list == HCELL_NIL) {
            regf_free_cell(vk_cell);
            if (data_cell != HCELL_NIL) {
                regf_free_cell(data_cell);
            }
            return REGF_ERR_NO_SPACE;
        }
        new_vl_ptr = arena_cell_data(new_list);
        if (old_count > 0U && old_list != HCELL_NIL) {
            BYTE *old_vl_ptr = arena_cell_data(old_list);
            for (i = 0U; i < old_count; i++) {
                write_le32(new_vl_ptr + i * 4U, read_le32(old_vl_ptr + i * 4U));
            }
        }
        write_le32(new_vl_ptr + old_count * 4U, vk_cell);

        nk = (CM_KEY_NODE *)arena_cell_data(key_cell);
        nk->ValueList.Count = old_count + 1U;
        nk->ValueList.List = new_list;
        if (name_len * 2U > nk->MaxValueNameLen) {
            nk->MaxValueNameLen = name_len * 2U;
        }
        if (data_len > nk->MaxValueDataLen) {
            nk->MaxValueDataLen = data_len;
        }
        if (old_list != HCELL_NIL) {
            regf_free_cell(old_list);
        }
    }

    arena_sync_header();
    return REGF_OK;
}

WASM_EXPORT
LONG regf_val_query(HCELL_INDEX key_cell, const BYTE *name, ULONG name_len,
                    ULONG *out_type, BYTE *out_data, ULONG out_cap,
                    ULONG *out_len) {
    BYTE *nk_ptr;
    const CM_KEY_NODE *nk;
    HCELL_INDEX vk_cell = HCELL_NIL;
    BYTE *vp;
    const CM_KEY_VALUE *vk;
    ULONG real_len;
    ULONG is_small;

    if (!g_hive_ready) {
        return REGF_ERR_BAD_PARAM;
    }
    nk_ptr = arena_cell_data(key_cell);
    if (!nk_ptr) {
        return REGF_ERR_BAD_PARAM;
    }
    nk = (const CM_KEY_NODE *)nk_ptr;
    if (nk->Signature != CM_KEY_NODE_SIGNATURE) {
        return REGF_ERR_BAD_SIG;
    }
    if (find_value_in_key(nk, name, name_len, &vk_cell, NULL) != REGF_OK) {
        return REGF_ERR_NOT_FOUND;
    }
    vp = arena_cell_data(vk_cell);
    vk = (const CM_KEY_VALUE *)vp;
    if (vk->DataLength >= CM_KEY_VALUE_SPECIAL_SIZE) {
        is_small = 1U;
        real_len = vk->DataLength - CM_KEY_VALUE_SPECIAL_SIZE;
    } else {
        is_small = 0U;
        real_len = vk->DataLength;
    }
    if (out_type) {
        *out_type = vk->Type;
    }
    if (out_len) {
        *out_len = real_len;
    }
    if (out_data && real_len > 0U) {
        if (out_cap < real_len) {
            return REGF_ERR_BUF_TOO_SMALL;
        }
        if (is_small) {
            BYTE inline_buf[4];
            write_le32(inline_buf, vk->Data);
            mem_copy(out_data, inline_buf, real_len);
        } else {
            BYTE *dp = arena_cell_data(vk->Data);
            if (!dp) {
                return REGF_ERR_CORRUPT;
            }
            mem_copy(out_data, dp, real_len);
        }
    }
    return REGF_OK;
}

WASM_EXPORT
LONG regf_val_enum(HCELL_INDEX key_cell, ULONG index,
                   BYTE *out_name, ULONG out_name_cap, ULONG *out_name_len,
                   ULONG *out_type, ULONG *out_data_len) {
    BYTE *nk_ptr;
    const CM_KEY_NODE *nk;
    BYTE *vl_ptr;
    HCELL_INDEX vk_cell;
    BYTE *vp;
    const CM_KEY_VALUE *vk;
    ULONG is_comp;
    ULONG nlen;
    ULONG real_len;

    if (!g_hive_ready) {
        return REGF_ERR_BAD_PARAM;
    }
    nk_ptr = arena_cell_data(key_cell);
    if (!nk_ptr) {
        return REGF_ERR_BAD_PARAM;
    }
    nk = (const CM_KEY_NODE *)nk_ptr;
    if (nk->Signature != CM_KEY_NODE_SIGNATURE || index >= nk->ValueList.Count) {
        return REGF_ERR_NOT_FOUND;
    }
    vl_ptr = arena_cell_data(nk->ValueList.List);
    if (!vl_ptr) {
        return REGF_ERR_CORRUPT;
    }
    vk_cell = read_le32(vl_ptr + index * 4U);
    vp = arena_cell_data(vk_cell);
    if (!vp) {
        return REGF_ERR_CORRUPT;
    }
    vk = (const CM_KEY_VALUE *)vp;
    if (vk->Signature != CM_KEY_VALUE_SIGNATURE) {
        return REGF_ERR_CORRUPT;
    }
    is_comp = (vk->Flags & VALUE_COMP_NAME) ? 1U : 0U;
    nlen = copy_stored_name_ascii(out_name, out_name_cap,
                                  vp + sizeof(CM_KEY_VALUE),
                                  vk->NameLength, is_comp);
    real_len = (vk->DataLength >= CM_KEY_VALUE_SPECIAL_SIZE)
        ? (vk->DataLength - CM_KEY_VALUE_SPECIAL_SIZE)
        : vk->DataLength;
    if (out_name_len) {
        *out_name_len = nlen;
    }
    if (out_type) {
        *out_type = vk->Type;
    }
    if (out_data_len) {
        *out_data_len = real_len;
    }
    return REGF_OK;
}

WASM_EXPORT
LONG regf_val_delete(HCELL_INDEX key_cell, const BYTE *name, ULONG name_len) {
    BYTE *nk_ptr;
    CM_KEY_NODE *nk;
    HCELL_INDEX vk_cell = HCELL_NIL;
    ULONG pos = 0U;
    BYTE *vp;
    const CM_KEY_VALUE *vk;
    ULONG count;
    BYTE *vl_ptr;
    ULONG i;

    if (!g_hive_ready) {
        return REGF_ERR_BAD_PARAM;
    }
    nk_ptr = arena_cell_data(key_cell);
    if (!nk_ptr) {
        return REGF_ERR_BAD_PARAM;
    }
    nk = (CM_KEY_NODE *)nk_ptr;
    if (nk->Signature != CM_KEY_NODE_SIGNATURE) {
        return REGF_ERR_BAD_SIG;
    }
    if (find_value_in_key(nk, name, name_len, &vk_cell, &pos) != REGF_OK) {
        return REGF_ERR_NOT_FOUND;
    }

    vp = arena_cell_data(vk_cell);
    vk = (const CM_KEY_VALUE *)vp;
    if (vk->DataLength < CM_KEY_VALUE_SPECIAL_SIZE && vk->DataLength > 0U &&
        vk->Data != HCELL_NIL) {
        regf_free_cell(vk->Data);
    }

    count = nk->ValueList.Count;
    if (count == 1U) {
        HCELL_INDEX old_list = nk->ValueList.List;
        nk->ValueList.Count = 0U;
        nk->ValueList.List = HCELL_NIL;
        regf_free_cell(old_list);
    } else {
        vl_ptr = arena_cell_data(nk->ValueList.List);
        for (i = pos; i + 1U < count; i++) {
            write_le32(vl_ptr + i * 4U, read_le32(vl_ptr + (i + 1U) * 4U));
        }
        nk->ValueList.Count = count - 1U;
    }

    regf_free_cell(vk_cell);
    arena_sync_header();
    return REGF_OK;
}
