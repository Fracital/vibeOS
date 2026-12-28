/*
 * NT 5.1 Client Side Caching (CSC / Offline Files) DB utility port.
 * Standalone freestanding C to WASM32 module with zero imports.
 *
 * Source references (Windows XP SP1):
 *   base/fs/rdr2/csc/inc/csc_bmpc.h
 *   base/fs/rdr2/csc/inc/shdcom.h
 *   base/fs/rdr2/csc/record.mgr/record.h
 *   base/fs/rdr2/csc/usermode/db/csc_bmpd.h
 *   base/fs/rdr2/csc/usermode/db/csc_bmpd.c
 *   base/fs/rdr2/csc/usermode/db/db.c
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef unsigned int uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* csc_bmpc.h */
#define CSC_BMP_BLOCKSIZE 4096u
#define CSC_BMP_MAGICNUM  0xAA55FF0Du
#define CSC_BMP_STRMNAME  ":cscbmp"
#define CSC_BMP_STRMLEN   7u

/* shdcom.h */
#define CSC_DATABASE_VERSION 0x00010005u

/* record.h: record type tags */
#define REC_EMPTY    0x45u /* 'E' */
#define REC_DATA     0x44u /* 'D' */
#define REC_OVERFLOW 0x4Fu /* 'O' */
#define REC_SKIP     0x53u /* 'S' */

/* record.h: special inode numbers and subdir hashing */
#define ULID_SHARE                  1u
#define ULID_PQ                     (ULID_SHARE + 1u)
#define ULID_SID_MAPPINGS           (ULID_PQ + 1u)
#define ULID_TEMPORARY_SID_MAPPINGS (ULID_SID_MAPPINGS + 1u)
#define ULID_TEMP1                  (ULID_TEMPORARY_SID_MAPPINGS + 1u)
#define ULID_TEMP2                  (ULID_TEMP1 + 1u)
#define ULID_FIRST_USER_DIR         (ULID_PQ + 15u)
#define CSCDB_SUBDIR_COUNT          8u
#define INODE_STRING_LENGTH         8u
#define GENERIC_HEADER_SIZE         64u

/* db.c: paging constants */
#define MAX_PQ_PER_PAGE     10u
#define MAX_SHARES_PER_PAGE 6u
#define MAX_FILE_PER_PAGE   4u
#define MAX_INODES_PER_PAGE 15u

/* Header validation error bits */
#define CSCDB_HDR_ERR_TYPE     0x01u
#define CSCDB_HDR_ERR_VERSION  0x02u
#define CSCDB_HDR_ERR_RECSIZE  0x04u
#define CSCDB_HDR_ERR_FIRSTREC 0x08u
#define CSCDB_HDR_ERR_RECCOUNT 0x10u

/* Static capacities (kept off the 64 KiB wasm stack). */
#define CSCDB_BMP_MAX_DWORDS 1024u
#define CSCDB_BMP_MAX_BITS   (CSCDB_BMP_MAX_DWORDS * 32u)
#define CSCDB_SCRATCH_SIZE   1024u
#define CSCDB_INODE_CAP      64u
#define CSCDB_INODE_MASK     (CSCDB_INODE_CAP - 1u)

/* Mirrors CSC_BITMAP_DB in csc_bmpd.h */
struct csc_bitmap_db {
    uint32_t bitmapsize;
    uint32_t num_dword;
    uint32_t words[CSCDB_BMP_MAX_DWORDS];
};

/* Mirrors QREC ancestor mapping fields used by FindAncestor in db.c */
struct csc_inode_entry {
    uint32_t used;
    uint32_t ulid;
    uint32_t ulid_dir;
    uint32_t status;
    uint32_t file_size;
};

static struct csc_bitmap_db g_bmp;
static uint8_t g_scratch[CSCDB_SCRATCH_SIZE];
static struct csc_inode_entry g_inodes[CSCDB_INODE_CAP];

static uint32_t g_inode_count;
static uint32_t g_inode_total_size;
static uint32_t g_stat_probes;
static uint32_t g_stat_hits;
static uint32_t g_stat_misses;
static uint32_t g_stat_collisions;

static uint32_t my_toupper(uint32_t ch) {
    if (ch >= (uint32_t)'a' && ch <= (uint32_t)'z') {
        return ch - (uint32_t)'a' + (uint32_t)'A';
    }
    return ch;
}

static uint32_t ceil_div_u32(uint32_t value, uint32_t denom) {
    uint32_t q = value / denom;
    if ((value % denom) != 0u) {
        q += 1u;
    }
    return q;
}

static uint32_t csc_hash_u32(uint32_t x) {
    /* Multiplicative mix to spread sequential inode IDs across buckets. */
    return x * 2654435761u;
}

static uint32_t scratch_strlen(uint32_t off, uint32_t cap) {
    uint32_t n = 0u;
    if (off >= CSCDB_SCRATCH_SIZE) {
        return cap;
    }
    while (n < cap && (off + n) < CSCDB_SCRATCH_SIZE && g_scratch[off + n] != 0u) {
        n += 1u;
    }
    return n;
}

WASM_EXPORT
uint32_t cscdb_get_block_size(void) {
    return CSC_BMP_BLOCKSIZE;
}

WASM_EXPORT
uint32_t cscdb_get_magic(void) {
    return CSC_BMP_MAGICNUM;
}

WASM_EXPORT
uint32_t cscdb_get_version(void) {
    return CSC_DATABASE_VERSION;
}

WASM_EXPORT
uint32_t cscdb_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT
uint32_t cscdb_get_scratch_size(void) {
    return CSCDB_SCRATCH_SIZE;
}

WASM_EXPORT
uint32_t cscdb_get_bmp_max_bits(void) {
    return CSCDB_BMP_MAX_BITS;
}

WASM_EXPORT
void cscdb_inode_table_clear(void) {
    uint32_t i;
    for (i = 0u; i < CSCDB_INODE_CAP; i += 1u) {
        g_inodes[i].used = 0u;
        g_inodes[i].ulid = 0u;
        g_inodes[i].ulid_dir = 0u;
        g_inodes[i].status = 0u;
        g_inodes[i].file_size = 0u;
    }
    g_inode_count = 0u;
    g_inode_total_size = 0u;
    g_stat_probes = 0u;
    g_stat_hits = 0u;
    g_stat_misses = 0u;
    g_stat_collisions = 0u;
}

WASM_EXPORT
void cscdb_reset(void) {
    uint32_t i;
    g_bmp.bitmapsize = 0u;
    g_bmp.num_dword = 0u;
    for (i = 0u; i < CSCDB_BMP_MAX_DWORDS; i += 1u) {
        g_bmp.words[i] = 0u;
    }
    for (i = 0u; i < CSCDB_SCRATCH_SIZE; i += 1u) {
        g_scratch[i] = 0u;
    }
    cscdb_inode_table_clear();
}

/* Port of DBCSC_BitmapCreate() sizing and zero-init from csc_bmpd.c. */
WASM_EXPORT
uint32_t cscdb_bmp_init(uint32_t filesize) {
    uint32_t bits;
    uint32_t dwords;
    uint32_t i;

    bits = ceil_div_u32(filesize, CSC_BMP_BLOCKSIZE);
    dwords = ceil_div_u32(bits, 32u);
    if (dwords > CSCDB_BMP_MAX_DWORDS) {
        return 0xFFFFFFFFu;
    }
    g_bmp.bitmapsize = bits;
    g_bmp.num_dword = dwords;
    for (i = 0u; i < dwords; i += 1u) {
        g_bmp.words[i] = 0u;
    }
    return bits;
}

WASM_EXPORT
uint32_t cscdb_bmp_get_size_bits(void) {
    return g_bmp.bitmapsize;
}

WASM_EXPORT
uint32_t cscdb_bmp_get_num_dwords(void) {
    return g_bmp.num_dword;
}

/* Port of DBCSC_BitmapIsMarked() from csc_bmpd.c. */
WASM_EXPORT
int32_t cscdb_bmp_is_marked(uint32_t bitoffset) {
    uint32_t word_idx;
    uint32_t mask;

    if (bitoffset >= g_bmp.bitmapsize) {
        return -1;
    }
    word_idx = bitoffset >> 5u;
    mask = 1u << (bitoffset & 31u);
    return (g_bmp.words[word_idx] & mask) ? 1 : 0;
}

WASM_EXPORT
int32_t cscdb_bmp_mark(uint32_t bitoffset) {
    uint32_t word_idx;
    uint32_t mask;

    if (bitoffset >= g_bmp.bitmapsize) {
        return -1;
    }
    word_idx = bitoffset >> 5u;
    mask = 1u << (bitoffset & 31u);
    if (g_bmp.words[word_idx] & mask) {
        return 0;
    }
    g_bmp.words[word_idx] |= mask;
    return 1;
}

WASM_EXPORT
int32_t cscdb_bmp_clear(uint32_t bitoffset) {
    uint32_t word_idx;
    uint32_t mask;

    if (bitoffset >= g_bmp.bitmapsize) {
        return -1;
    }
    word_idx = bitoffset >> 5u;
    mask = 1u << (bitoffset & 31u);
    if ((g_bmp.words[word_idx] & mask) == 0u) {
        return 0;
    }
    g_bmp.words[word_idx] &= ~mask;
    return 1;
}

WASM_EXPORT
int32_t cscdb_bmp_mark_range(uint32_t start_bit, uint32_t count) {
    uint32_t i;
    uint32_t newly_marked = 0u;

    if (start_bit > g_bmp.bitmapsize || count > (g_bmp.bitmapsize - start_bit)) {
        return -1;
    }
    for (i = 0u; i < count; i += 1u) {
        uint32_t bit = start_bit + i;
        uint32_t word_idx = bit >> 5u;
        uint32_t mask = 1u << (bit & 31u);
        if ((g_bmp.words[word_idx] & mask) == 0u) {
            g_bmp.words[word_idx] |= mask;
            newly_marked += 1u;
        }
    }
    return (int32_t)newly_marked;
}

WASM_EXPORT
int32_t cscdb_bmp_clear_range(uint32_t start_bit, uint32_t count) {
    uint32_t i;
    uint32_t cleared = 0u;

    if (start_bit > g_bmp.bitmapsize || count > (g_bmp.bitmapsize - start_bit)) {
        return -1;
    }
    for (i = 0u; i < count; i += 1u) {
        uint32_t bit = start_bit + i;
        uint32_t word_idx = bit >> 5u;
        uint32_t mask = 1u << (bit & 31u);
        if (g_bmp.words[word_idx] & mask) {
            g_bmp.words[word_idx] &= ~mask;
            cleared += 1u;
        }
    }
    return (int32_t)cleared;
}

WASM_EXPORT
int32_t cscdb_bmp_count_marked(uint32_t start_bit, uint32_t count) {
    uint32_t i;
    uint32_t marked = 0u;

    if (start_bit > g_bmp.bitmapsize || count > (g_bmp.bitmapsize - start_bit)) {
        return -1;
    }
    for (i = 0u; i < count; i += 1u) {
        uint32_t bit = start_bit + i;
        uint32_t word_idx = bit >> 5u;
        uint32_t mask = 1u << (bit & 31u);
        if (g_bmp.words[word_idx] & mask) {
            marked += 1u;
        }
    }
    return (int32_t)marked;
}

WASM_EXPORT
int32_t cscdb_bmp_find_first_unmarked(uint32_t start_bit) {
    uint32_t bit;

    if (start_bit >= g_bmp.bitmapsize) {
        return -1;
    }
    for (bit = start_bit; bit < g_bmp.bitmapsize; bit += 1u) {
        uint32_t word_idx = bit >> 5u;
        uint32_t mask = 1u << (bit & 31u);
        if ((g_bmp.words[word_idx] & mask) == 0u) {
            return (int32_t)bit;
        }
    }
    return -1;
}

WASM_EXPORT
int32_t cscdb_bmp_set_dword(uint32_t index, uint32_t value) {
    if (index >= g_bmp.num_dword) {
        return -1;
    }
    g_bmp.words[index] = value;
    return 0;
}

WASM_EXPORT
uint32_t cscdb_bmp_get_dword(uint32_t index) {
    if (index >= g_bmp.num_dword) {
        return 0u;
    }
    return g_bmp.words[index];
}

/* Header validation matching DBCSC_BitmapRead() in csc_bmpd.c and CscBmpFileHdr in csc_bmpc.h. */
WASM_EXPORT
uint32_t cscdb_bmp_validate_header(
    uint32_t magic,
    uint32_t inuse,
    uint32_t valid,
    uint32_t sizeinbits,
    uint32_t num_dwords
) {
    uint32_t expected_dwords;

    if (magic != CSC_BMP_MAGICNUM) {
        return 0u;
    }
    if (valid == 0u || inuse != 0u) {
        return 0u;
    }
    expected_dwords = ceil_div_u32(sizeinbits, 32u);
    if (num_dwords != expected_dwords) {
        return 0u;
    }
    if (num_dwords > CSCDB_BMP_MAX_DWORDS) {
        return 0u;
    }
    return 1u;
}

/* Port of DBCSC_BitmapAppendStreamName() from csc_bmpd.c using g_scratch. */
WASM_EXPORT
int32_t cscdb_bmp_append_stream_name(uint32_t fname_off, uint32_t bufsize) {
    static const char strm[] = CSC_BMP_STRMNAME;
    uint32_t len;
    uint32_t i;

    if (fname_off >= CSCDB_SCRATCH_SIZE || bufsize == 0u) {
        return 0;
    }
    if (bufsize > (CSCDB_SCRATCH_SIZE - fname_off)) {
        bufsize = CSCDB_SCRATCH_SIZE - fname_off;
    }
    len = scratch_strlen(fname_off, bufsize);
    if ((len + CSC_BMP_STRMLEN + 1u) > bufsize) {
        return 0;
    }
    for (i = 0u; i < CSC_BMP_STRMLEN; i += 1u) {
        g_scratch[fname_off + len + i] = (uint8_t)strm[i];
    }
    g_scratch[fname_off + len + CSC_BMP_STRMLEN] = 0u;
    return 1;
}

/* Port of InodeFromRec() from db.c. */
WASM_EXPORT
uint32_t cscdb_inode_from_rec(uint32_t ul_rec, uint32_t f_file) {
    uint32_t base = ul_rec + ULID_FIRST_USER_DIR - 1u;
    if (f_file != 0u) {
        base |= 0x80000000u;
    }
    return base;
}

/* Port of RecFromInode() from db.c. */
WASM_EXPORT
uint32_t cscdb_rec_from_inode(uint32_t h_shadow) {
    return (h_shadow & 0x7FFFFFFFu) - (ULID_FIRST_USER_DIR - 1u);
}

/* Port of IsLeaf() from record.h. */
WASM_EXPORT
uint32_t cscdb_is_leaf(uint32_t ulid) {
    return ((ulid & 0x80000000u) != 0u) ? 1u : 0u;
}

/* Port of CSCDbSubdirSecondChar() from record.h. */
WASM_EXPORT
uint32_t cscdb_subdir_second_char(uint32_t ulid) {
    if (ulid >= ULID_FIRST_USER_DIR) {
        return (uint32_t)'1' + (ulid & (CSCDB_SUBDIR_COUNT - 1u));
    }
    return 0u;
}

/* Port of HexToA() from db.c writing uppercase hex into g_scratch. */
WASM_EXPORT
int32_t cscdb_hex_to_a(uint32_t ul_hex, uint32_t out_off, uint32_t count) {
    uint32_t i;
    uint32_t v = ul_hex;

    if (out_off >= CSCDB_SCRATCH_SIZE || count >= (CSCDB_SCRATCH_SIZE - out_off)) {
        return -1;
    }
    for (i = 0u; i < count; i += 1u) {
        uint32_t pos = out_off + count - 1u - i;
        uint8_t uch = (uint8_t)((v & 0xFu) + (uint32_t)'0');
        if (uch > (uint8_t)'9') {
            uch = (uint8_t)(uch + 7u);
        }
        g_scratch[pos] = uch;
        v >>= 4u;
    }
    g_scratch[out_off + count] = 0u;
    return 0;
}

/* Port of FormNameStringDB() from db.c using g_scratch. */
WASM_EXPORT
int32_t cscdb_form_name_string(
    uint32_t db_dir_off,
    uint32_t ulid,
    uint32_t out_off,
    uint32_t out_cap
) {
    uint32_t dir_len;
    uint32_t ch_subdir;
    uint32_t needed;
    uint32_t pos;
    uint32_t i;

    if (db_dir_off >= CSCDB_SCRATCH_SIZE || out_off >= CSCDB_SCRATCH_SIZE || out_cap == 0u) {
        return -1;
    }
    if (out_cap > (CSCDB_SCRATCH_SIZE - out_off)) {
        out_cap = CSCDB_SCRATCH_SIZE - out_off;
    }
    dir_len = scratch_strlen(db_dir_off, CSCDB_SCRATCH_SIZE - db_dir_off);
    ch_subdir = cscdb_subdir_second_char(ulid);
    needed = dir_len + 1u + (ch_subdir ? 3u : 0u) + INODE_STRING_LENGTH + 1u;
    if (needed > out_cap) {
        return -1;
    }
    pos = out_off;
    for (i = 0u; i < dir_len; i += 1u) {
        g_scratch[pos] = g_scratch[db_dir_off + i];
        pos += 1u;
    }
    g_scratch[pos] = (uint8_t)'\\';
    pos += 1u;
    if (ch_subdir != 0u) {
        g_scratch[pos] = (uint8_t)'d';
        pos += 1u;
        g_scratch[pos] = (uint8_t)ch_subdir;
        pos += 1u;
        g_scratch[pos] = (uint8_t)'\\';
        pos += 1u;
    }
    if (cscdb_hex_to_a(ulid, pos, INODE_STRING_LENGTH) != 0) {
        return -1;
    }
    return (int32_t)(needed - 1u);
}

/* Port of RoughCompareWideStringWithAnsiString() from db.c on g_scratch. */
WASM_EXPORT
int32_t cscdb_rough_cmp_wide_ansi(uint32_t ansi_off, uint32_t wide_off, uint32_t cnt_max) {
    uint32_t i;

    if (ansi_off >= CSCDB_SCRATCH_SIZE || wide_off >= CSCDB_SCRATCH_SIZE) {
        return -1;
    }
    for (i = 0u; i < cnt_max; i += 1u) {
        uint32_t wpos = wide_off + (i * 2u);
        uint32_t ch;
        uint32_t uch;

        if ((ansi_off + i) >= CSCDB_SCRATCH_SIZE || (wpos + 1u) >= CSCDB_SCRATCH_SIZE) {
            return -1;
        }
        ch = my_toupper((uint32_t)g_scratch[ansi_off + i]);
        uch = (uint32_t)g_scratch[wpos] | ((uint32_t)g_scratch[wpos + 1u] << 8u);
        uch = my_toupper(uch);
        if (ch == 0u) {
            return 0;
        }
        if (ch != (uch & 0xFFu)) {
            return (int32_t)(uch & 0xFFu) - (int32_t)ch;
        }
    }
    return 0;
}

/* Validates RECORDMANAGER_COMMON_HEADER fields from record.h. */
WASM_EXPORT
uint32_t cscdb_validate_generic_header(
    uint32_t uch_type,
    uint32_t u_rec_size,
    uint32_t ul_records,
    uint32_t l_first_rec,
    uint32_t ul_version,
    uint32_t expected_rec_size
) {
    uint32_t err = 0u;

    if (uch_type != REC_DATA && uch_type != REC_EMPTY) {
        err |= CSCDB_HDR_ERR_TYPE;
    }
    if (ul_version != CSC_DATABASE_VERSION) {
        err |= CSCDB_HDR_ERR_VERSION;
    }
    if (expected_rec_size == 0u || u_rec_size != expected_rec_size) {
        err |= CSCDB_HDR_ERR_RECSIZE;
    }
    if (l_first_rec < GENERIC_HEADER_SIZE) {
        err |= CSCDB_HDR_ERR_FIRSTREC;
    }
    if (ul_records > 0x00100000u) {
        err |= CSCDB_HDR_ERR_RECCOUNT;
    }
    return err;
}

/* Offset math matching DisplayPriorityQ() and FindAncestor() in db.c. */
WASM_EXPORT
uint32_t cscdb_pq_offset_for_rec(uint32_t ul_rec, uint32_t rec_size, uint32_t header_size) {
    uint32_t idx;
    uint32_t body;

    if (ul_rec == 0u || rec_size == 0u) {
        return 0xFFFFFFFFu;
    }
    idx = ul_rec - 1u;
    if (idx > (0xFFFFFFFFu / rec_size)) {
        return 0xFFFFFFFFu;
    }
    body = idx * rec_size;
    if (body > (0xFFFFFFFFu - header_size)) {
        return 0xFFFFFFFFu;
    }
    return header_size + body;
}

WASM_EXPORT
uint32_t cscdb_hash_bucket(uint32_t ulid, uint32_t num_buckets) {
    if (num_buckets == 0u) {
        return 0u;
    }
    return csc_hash_u32(ulid) % num_buckets;
}

/* Open-addressed inode->dir table mirroring FindAncestor() lookups. */
WASM_EXPORT
int32_t cscdb_inode_table_put(
    uint32_t ulid,
    uint32_t ulid_dir,
    uint32_t status,
    uint32_t file_size
) {
    uint32_t slot;
    uint32_t step;

    if (ulid == 0u) {
        return -1;
    }
    slot = csc_hash_u32(ulid) & CSCDB_INODE_MASK;
    for (step = 0u; step < CSCDB_INODE_CAP; step += 1u) {
        uint32_t idx = (slot + step) & CSCDB_INODE_MASK;
        if (g_inodes[idx].used == 0u) {
            g_inodes[idx].used = 1u;
            g_inodes[idx].ulid = ulid;
            g_inodes[idx].ulid_dir = ulid_dir;
            g_inodes[idx].status = status;
            g_inodes[idx].file_size = file_size;
            g_inode_count += 1u;
            if (file_size > (0xFFFFFFFFu - g_inode_total_size)) {
                g_inode_total_size = 0xFFFFFFFFu;
            } else {
                g_inode_total_size += file_size;
            }
            return 1;
        }
        if (g_inodes[idx].ulid == ulid) {
            if (g_inode_total_size >= g_inodes[idx].file_size) {
                g_inode_total_size -= g_inodes[idx].file_size;
            } else {
                g_inode_total_size = 0u;
            }
            g_inodes[idx].ulid_dir = ulid_dir;
            g_inodes[idx].status = status;
            g_inodes[idx].file_size = file_size;
            if (file_size > (0xFFFFFFFFu - g_inode_total_size)) {
                g_inode_total_size = 0xFFFFFFFFu;
            } else {
                g_inode_total_size += file_size;
            }
            return 0;
        }
        g_stat_collisions += 1u;
    }
    return -1;
}

WASM_EXPORT
uint32_t cscdb_inode_table_lookup_dir(uint32_t ulid) {
    uint32_t slot;
    uint32_t step;

    if (ulid == 0u) {
        g_stat_misses += 1u;
        return 0u;
    }
    slot = csc_hash_u32(ulid) & CSCDB_INODE_MASK;
    for (step = 0u; step < CSCDB_INODE_CAP; step += 1u) {
        uint32_t idx = (slot + step) & CSCDB_INODE_MASK;
        g_stat_probes += 1u;
        if (g_inodes[idx].used == 0u) {
            g_stat_misses += 1u;
            return 0u;
        }
        if (g_inodes[idx].ulid == ulid) {
            g_stat_hits += 1u;
            return g_inodes[idx].ulid_dir;
        }
    }
    g_stat_misses += 1u;
    return 0u;
}

WASM_EXPORT
uint32_t cscdb_inode_table_count(void) {
    return g_inode_count;
}

WASM_EXPORT
uint32_t cscdb_inode_table_total_size(void) {
    return g_inode_total_size;
}

WASM_EXPORT
uint32_t cscdb_inode_table_stats(uint32_t stat_id) {
    if (stat_id == 0u) {
        return g_inode_count;
    }
    if (stat_id == 1u) {
        return g_stat_probes;
    }
    if (stat_id == 2u) {
        return g_stat_hits;
    }
    if (stat_id == 3u) {
        return g_stat_misses;
    }
    if (stat_id == 4u) {
        return g_stat_collisions;
    }
    return 0u;
}
