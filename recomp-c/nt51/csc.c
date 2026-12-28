/*
 * NT 5.1 Client Side Caching (CSC / Offline Files) record-manager helpers.
 * Freestanding C to WASM32 port with zero imports.
 *
 * Source references (Windows XP SP1):
 *   base/fs/rdr2/csc/inc/shdcom.h
 *   base/fs/rdr2/csc/inc/csc_bmpc.h
 *   base/fs/rdr2/csc/record.mgr/record.h
 *   base/fs/rdr2/csc/record.mgr/record.c
 *   base/fs/rdr2/csc/record.mgr/recchk.c
 *   base/fs/rdr2/csc/record.mgr/csc_bmpk.c
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef unsigned int uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* shdcom.h: persistent database version */
#define CSC_DATABASE_VERSION 0x00010005u

/* csc_bmpc.h: bitmap format constants */
#define CSC_BMP_BLOCKSIZE 4096u
#define CSC_BMP_MAGICNUM  0xAA55FF0Du

/* record.h: record type tags */
#define REC_EMPTY    0x45u /* 'E' */
#define REC_DATA     0x44u /* 'D' */
#define REC_OVERFLOW 0x4Fu /* 'O' */
#define REC_SKIP     0x53u /* 'S' */

/* record.h: special inode numbers */
#define ULID_SHARE                   1u
#define ULID_PQ                      (ULID_SHARE + 1u)
#define ULID_SID_MAPPINGS            (ULID_PQ + 1u)
#define ULID_TEMPORARY_SID_MAPPINGS  (ULID_SID_MAPPINGS + 1u)
#define ULID_TEMP1                   (ULID_TEMPORARY_SID_MAPPINGS + 1u)
#define ULID_TEMP2                   (ULID_TEMP1 + 1u)
#define ULID_FIRST_USER_DIR          (ULID_PQ + 15u)

/* record.h: flag masks and priority bounds */
#define OVF_MASK      0xFFu
#define MODFLAG_MASK  0xFFFFFF00u
#define MAX_HINT_PRI  0xFEu
#define MAX_PRI       254u
#define MIN_PRI       0u
#define INVALID_REC   0u
#define INVALID_SHADOW 0u
#define MAX_OVERFLOW_FILEREC_RECORDS 4u

/* record.h: database error flags */
#define CSC_DATABASE_ERROR_INVALID_HEADER    0x00000001u
#define CSC_DATABASE_ERROR_INVALID_OVF_COUNT 0x00000002u
#define CSC_DATABASE_ERROR_TRUNCATED_INODE   0x00000004u
#define CSC_DATABASE_ERROR_MISSING_INODE     0x00000008u

/* recchk.c: record buffer array error flags */
#define RBA_ERROR_INVALID_HEADER       0x00000001u
#define RBA_ERROR_INVALID_RECORD_COUNT 0x00000002u
#define RBA_ERROR_INVALID_OVF          0x00000004u
#define RBA_ERROR_INVALID_ENTRY        0x00000008u
#define RBA_ERROR_MISMATCHED_SIZE      0x00000010u
#define RBA_ERROR_MISALIGNED_RECORD    0x00000020u
#define RBA_ERROR_INVALID_INODE        0x00000040u
#define RBA_ERROR_LIMIT_EXCEEDED       0x00000080u

/* record.h: SHAREHEADER flags */
#define FLAG_SHAREHEADER_DATABASE_OPEN      0x00000001u
#define FLAG_SHAREHEADER_DATABASE_ENCRYPTED 0x00000002u

/* record.h: FILEREC flags */
#define FILEREC_LOCALLY_CREATED 0x0001u
#define FILEREC_DIRTY           0x0002u
#define FILEREC_BUSY            0x0004u
#define FILEREC_SPARSE          0x0008u
#define FILEREC_SUSPECT         0x0010u
#define FILEREC_DELETED         0x0020u
#define FILEREC_STALE           0x0040u

/* shdcom.h: persistent SHADOW_* status flags */
#define SHADOW_DIRTY           0x0001u
#define SHADOW_ATTRIB_CHANGE   0x0002u
#define SHADOW_TIME_CHANGE     0x0004u
#define SHADOW_STALE           0x0008u
#define SHADOW_DELETED         0x0010u
#define SHADOW_SPARSE          0x0020u
#define SHADOW_BUSY            0x0040u
#define SHADOW_REUSED          0x0080u
#define SHADOW_ORPHAN          0x0100u
#define SHADOW_SUSPECT         0x0200u
#define SHADOW_LOCALLY_CREATED 0x0400u
#define SHADOW_LOCAL_INODE     0x4000u
#define SHADOW_NOT_FSOBJ       0x8000u
#define SHADOW_IS_FILE         0x80000000u
#define SHADOW_FILE_IS_OPEN    0x40000000u

#define SHADOW_MODFLAGS (SHADOW_DIRTY | SHADOW_TIME_CHANGE | \
                         SHADOW_ATTRIB_CHANGE | SHADOW_LOCALLY_CREATED | \
                         SHADOW_DELETED | SHADOW_REUSED)

/* shdcom.h: SHADOW_FLAGS_* bit operations */
#define SHADOW_FLAGS_BITOP_MASK 0x0Fu
#define SHADOW_FLAGS_ASSIGN     0u
#define SHADOW_FLAGS_AND        1u
#define SHADOW_FLAGS_OR         2u

/* shdcom.h: SHARE_* flags */
#define SHARE_REINT           0x0001u
#define SHARE_CONFLICTS       0x0002u
#define SHARE_ERRORS          0x0004u
#define SHARE_PRESERVES_CASE  0x0010u
#define SHARE_SUPPORTS_LFN    0x0020u
#define SHARE_MANUAL_REINT    0x0000u
#define SHARE_AUTO_REINT      0x0040u
#define SHARE_VDO             0x0080u
#define SHARE_NO_CACHING      0x00C0u
#define SHARE_CACHING_MASK    0x00C0u
#define SHARE_FINDS_IN_PROG   0x0200u
#define SHARE_FILES_OPEN      0x0400u
#define SHARE_CONNECTED       0x0800u
#define SHARE_SHADOWNP        0x1000u
#define SHARE_PINNED_OFFLINE  0x2000u
#define SHARE_MERGING         0x4000u
#define SHARE_DISCONNECTED_OP 0x8000u

/* shdcom.h: pin hint flags */
#define FLAG_CSC_HINT_PIN_USER             0x01u
#define FLAG_CSC_HINT_PIN_INHERIT_USER     0x02u
#define FLAG_CSC_HINT_PIN_INHERIT_SYSTEM   0x04u
#define FLAG_CSC_HINT_CONSERVE_BANDWIDTH   0x08u
#define FLAG_CSC_HINT_PIN_SYSTEM           0x10u
#define FLAG_CSC_HINT_COMMAND_ALTER_PIN    0x80000000u
#define FLAG_CSC_HINT_COMMAND_MASK         0xF0000000u
#define FLAG_CSC_HINT_INHERIT_MASK \
    (FLAG_CSC_HINT_PIN_INHERIT_USER | FLAG_CSC_HINT_PIN_INHERIT_SYSTEM)

/* Static scratch buffer and bounded record table (avoid large wasm stack). */
#define CSC_SCRATCH_BYTES 256u
#define CSC_MAX_SLOTS     16u

typedef struct _CSC_SLOT {
    uint32_t h_shadow;
    uint32_t status;
    uint32_t size_bytes;
    uint32_t is_file;
} CSC_SLOT;

typedef struct _CSC_STATS {
    uint32_t total_records;
    uint32_t files;
    uint32_t dirs;
    uint32_t dirty_count;
    uint32_t sparse_count;
    uint32_t stale_count;
    uint32_t conflict_count;
    uint32_t need_reint_count;
    uint32_t total_bytes;
    uint32_t header_ok_count;
    uint32_t header_err_count;
} CSC_STATS;

static uint8_t g_scratch[CSC_SCRATCH_BYTES];
static CSC_SLOT g_slots[CSC_MAX_SLOTS];
static CSC_STATS g_stats;

static void zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

WASM_EXPORT uint32_t csc_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t csc_db_version(void) {
    return CSC_DATABASE_VERSION;
}

WASM_EXPORT uint32_t csc_bmp_block_size(void) {
    return CSC_BMP_BLOCKSIZE;
}

WASM_EXPORT uint32_t csc_bmp_magic(void) {
    return CSC_BMP_MAGICNUM;
}

/* record.h: InodeFromRec / RecFromInode / IsLeaf / IsDirInode */
WASM_EXPORT uint32_t csc_inode_from_rec(uint32_t ul_rec, uint32_t is_file) {
    uint32_t inode;
    if (ul_rec == INVALID_REC) {
        return INVALID_SHADOW;
    }
    inode = ul_rec + (ULID_FIRST_USER_DIR - 1u);
    if (is_file != 0u) {
        inode |= SHADOW_IS_FILE;
    }
    return inode;
}

WASM_EXPORT uint32_t csc_rec_from_inode(uint32_t h_shadow) {
    uint32_t raw = h_shadow & 0x7FFFFFFFu;
    if (raw < ULID_FIRST_USER_DIR) {
        return INVALID_REC;
    }
    return raw - (ULID_FIRST_USER_DIR - 1u);
}

WASM_EXPORT uint32_t csc_is_leaf(uint32_t h_shadow) {
    return ((h_shadow & SHADOW_IS_FILE) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t csc_is_dir_inode(uint32_t h_shadow) {
    uint32_t raw = h_shadow & 0x7FFFFFFFu;
    if ((h_shadow & SHADOW_IS_FILE) != 0u) {
        return 0u;
    }
    return (raw >= ULID_FIRST_USER_DIR) ? 1u : 0u;
}

/* recchk.c: ValidShadowID */
WASM_EXPORT uint32_t csc_is_valid_shadow_id(uint32_t h_shadow) {
    return ((h_shadow & ~SHADOW_IS_FILE) >= ULID_FIRST_USER_DIR) ? 1u : 0u;
}

/* record.h: CSCDbSubdirSecondChar */
WASM_EXPORT uint32_t csc_subdir_second_char(uint32_t h_shadow) {
    uint32_t raw = h_shadow & 0x7FFFFFFFu;
    if (raw >= ULID_FIRST_USER_DIR) {
        return (uint32_t)('1' + (raw & 0x7u));
    }
    return 0u;
}

/*
 * record.c: ValidateGenericHeader extended with recchk.c header checks.
 * GENERICHEADER is 64 bytes; records start at l_first_rec.
 * Returns 0 on valid header, or bitmask of error flags.
 */
WASM_EXPORT uint32_t csc_validate_header(
    uint32_t uch_type,
    uint32_t uch_flags,
    uint32_t u_rec_size,
    uint32_t ul_records,
    uint32_t l_first_rec,
    uint32_t ul_version
) {
    uint32_t errors = 0u;

    (void)uch_type;
    (void)uch_flags;

    if (ul_version != CSC_DATABASE_VERSION) {
        errors |= CSC_DATABASE_ERROR_INVALID_HEADER;
    }
    if (u_rec_size == 0u || u_rec_size > 4096u) {
        errors |= CSC_DATABASE_ERROR_INVALID_HEADER;
    }
    if (l_first_rec < 64u) {
        errors |= RBA_ERROR_MISALIGNED_RECORD;
    }
    if (ul_records > 0x00100000u) {
        errors |= RBA_ERROR_INVALID_RECORD_COUNT;
    }
    return errors;
}

/* record.c: lSeek = lpGH->lFirstRec + (ulRec - 1) * lpGH->uRecSize */
WASM_EXPORT uint32_t csc_record_offset(uint32_t l_first_rec, uint32_t u_rec_size, uint32_t ul_rec) {
    uint32_t idx;
    uint32_t delta;
    if (ul_rec == INVALID_REC || u_rec_size == 0u) {
        return 0u;
    }
    idx = ul_rec - 1u;
    if (idx > (0xFFFFFFFFu - l_first_rec) / u_rec_size) {
        return 0u;
    }
    delta = idx * u_rec_size;
    return l_first_rec + delta;
}

/* record.h: validate record type byte and overflow count */
WASM_EXPORT uint32_t csc_validate_record_byte(uint32_t uch_type, uint32_t uch_flags, uint32_t max_ovf) {
    uint32_t ovf = uch_flags & OVF_MASK;
    uint32_t t = uch_type & 0xFFu;
    if (t != REC_EMPTY && t != REC_DATA && t != REC_OVERFLOW && t != REC_SKIP) {
        return RBA_ERROR_INVALID_ENTRY;
    }
    if (max_ovf == 0u) {
        max_ovf = MAX_OVERFLOW_FILEREC_RECORDS;
    }
    if (t == REC_DATA && ovf > max_ovf) {
        return CSC_DATABASE_ERROR_INVALID_OVF_COUNT;
    }
    return 0u;
}

WASM_EXPORT uint32_t csc_extract_ovf_count(uint32_t uch_flags) {
    return uch_flags & OVF_MASK;
}

WASM_EXPORT uint32_t csc_extract_mod_flag(uint32_t uch_flags) {
    return uch_flags & MODFLAG_MASK;
}

WASM_EXPORT uint32_t csc_set_ovf_count(uint32_t uch_flags, uint32_t c_ovf) {
    return (uch_flags & ~OVF_MASK) | (c_ovf & OVF_MASK);
}

/* record.h: RealFileSize rounded up to power-of-two cluster size */
WASM_EXPORT uint32_t csc_cluster_round_up(uint32_t file_size, uint32_t cluster_size) {
    uint32_t mask;
    if (cluster_size == 0u) {
        return file_size;
    }
    if ((cluster_size & (cluster_size - 1u)) == 0u) {
        mask = cluster_size - 1u;
        if (file_size > (0xFFFFFFFFu - mask)) {
            return 0xFFFFFFFFu;
        }
        return (file_size + mask) & ~mask;
    }
    {
        uint32_t rem = file_size % cluster_size;
        uint32_t add;
        if (rem == 0u) {
            return file_size;
        }
        add = cluster_size - rem;
        if (file_size > (0xFFFFFFFFu - add)) {
            return 0xFFFFFFFFu;
        }
        return file_size + add;
    }
}

/* shdcom.h: shadow flag predicates */
WASM_EXPORT uint32_t csc_shadow_need_reint(uint32_t status) {
    return ((status & SHADOW_MODFLAGS) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t csc_shadow_is_conflict(uint32_t status) {
    return (((status & SHADOW_STALE) != 0u) && ((status & SHADOW_MODFLAGS) != 0u)) ? 1u : 0u;
}

WASM_EXPORT uint32_t csc_shadow_is_usable(uint32_t status) {
    return ((status & (SHADOW_STALE | SHADOW_SUSPECT)) == 0u) ? 1u : 0u;
}

/* shdcom.h: SHADOW_FLAGS_ASSIGN / AND / OR bitop state machine */
WASM_EXPORT uint32_t csc_apply_shadow_flag_op(uint32_t current_status, uint32_t operand_flags, uint32_t u_op) {
    uint32_t op = u_op & SHADOW_FLAGS_BITOP_MASK;
    if (op == SHADOW_FLAGS_AND) {
        return current_status & operand_flags;
    }
    if (op == SHADOW_FLAGS_OR) {
        return current_status | operand_flags;
    }
    if (op == SHADOW_FLAGS_ASSIGN) {
        return operand_flags;
    }
    return current_status;
}

/* shdcom.h: pin flag helpers */
WASM_EXPORT uint32_t csc_pin_flags(uint32_t hint_flags) {
    return hint_flags & (FLAG_CSC_HINT_PIN_USER | FLAG_CSC_HINT_PIN_SYSTEM);
}

WASM_EXPORT uint32_t csc_pin_inherit_flags(uint32_t hint_flags) {
    return hint_flags & FLAG_CSC_HINT_INHERIT_MASK;
}

/* Saturating pin-count update bounded to [MIN_PRI, MAX_HINT_PRI]. */
WASM_EXPORT uint32_t csc_update_pin_count(uint32_t current_pri, uint32_t hint_flags, int32_t delta) {
    int32_t next;
    if ((hint_flags & FLAG_CSC_HINT_COMMAND_ALTER_PIN) == 0u) {
        return (current_pri > MAX_HINT_PRI) ? MAX_HINT_PRI : current_pri;
    }
    next = (int32_t)current_pri + delta;
    if (next < (int32_t)MIN_PRI) {
        return MIN_PRI;
    }
    if (next > (int32_t)MAX_HINT_PRI) {
        return MAX_HINT_PRI;
    }
    return (uint32_t)next;
}

/* record.h FILEREC_* -> shdcom.h SHADOW_* flag conversion */
WASM_EXPORT uint32_t csc_filerec_to_shadow_status(uint32_t filerec_flags) {
    uint32_t s = 0u;
    if (filerec_flags & FILEREC_LOCALLY_CREATED) {
        s |= SHADOW_LOCALLY_CREATED;
    }
    if (filerec_flags & FILEREC_DIRTY) {
        s |= SHADOW_DIRTY;
    }
    if (filerec_flags & FILEREC_BUSY) {
        s |= SHADOW_BUSY;
    }
    if (filerec_flags & FILEREC_SPARSE) {
        s |= SHADOW_SPARSE;
    }
    if (filerec_flags & FILEREC_SUSPECT) {
        s |= SHADOW_SUSPECT;
    }
    if (filerec_flags & FILEREC_DELETED) {
        s |= SHADOW_DELETED;
    }
    if (filerec_flags & FILEREC_STALE) {
        s |= SHADOW_STALE;
    }
    return s;
}

/* shdcom.h: share status state machine */
WASM_EXPORT uint32_t csc_share_caching_mode(uint32_t share_status) {
    return share_status & SHARE_CACHING_MASK;
}

WASM_EXPORT uint32_t csc_share_transition_offline(uint32_t share_status) {
    return (share_status & ~SHARE_CONNECTED) | SHARE_DISCONNECTED_OP;
}

WASM_EXPORT uint32_t csc_share_transition_online(uint32_t share_status) {
    return (share_status & ~SHARE_DISCONNECTED_OP) | SHARE_CONNECTED;
}

WASM_EXPORT uint32_t csc_share_apply_status(uint32_t current_status, uint32_t flags, uint32_t u_op) {
    return csc_apply_shadow_flag_op(current_status, flags, u_op);
}

WASM_EXPORT uint32_t csc_share_needs_reint(uint32_t share_status) {
    return ((share_status & (SHARE_REINT | SHARE_CONFLICTS | SHARE_ERRORS)) != 0u) ? 1u : 0u;
}

/* record.c: IComparePri */
WASM_EXPORT int32_t csc_compare_pri(uint32_t dst_ref_pri, uint32_t src_ref_pri) {
    uint32_t dst = dst_ref_pri & 0xFFu;
    uint32_t src = src_ref_pri & 0xFFu;
    if (dst > src) {
        return 1;
    }
    if (dst == src) {
        return 0;
    }
    return -1;
}

/* record.c: ICompareQInode */
WASM_EXPORT int32_t csc_compare_q_inode(uint32_t dst_inode, uint32_t src_inode) {
    return (dst_inode == src_inode) ? 0 : -1;
}

/*
 * csc_bmpk.c: findBitRange
 * Writes 6 uint32_t values to g_scratch (or out_ptr if non-zero):
 *   [0] startbit, [1] endbit, [2] startDWORD, [3] endDWORD,
 *   [4] startBitMask, [5] endBitMask
 * Returns 1 on valid range, 0 if bytes_to_mark == 0 or overflow.
 */
WASM_EXPORT uint32_t csc_bmp_range_masks(uint32_t file_offset, uint32_t bytes_to_mark, uint32_t out_ptr) {
    uint32_t startbit;
    uint32_t endbit;
    uint32_t start_dword;
    uint32_t end_dword;
    uint32_t start_mask;
    uint32_t end_mask;
    uint32_t *out;

    if (bytes_to_mark == 0u) {
        return 0u;
    }
    if (file_offset > (0xFFFFFFFFu - (bytes_to_mark - 1u))) {
        return 0u;
    }

    startbit = file_offset / CSC_BMP_BLOCKSIZE;
    endbit = (file_offset + bytes_to_mark - 1u) / CSC_BMP_BLOCKSIZE;
    start_dword = startbit >> 5;
    end_dword = endbit >> 5;
    start_mask = 0xFFFFFFFFu << (startbit & 31u);
    end_mask = 0xFFFFFFFFu >> (31u - (endbit & 31u));

    if (out_ptr == 0u) {
        out = (uint32_t *)(uintptr_t)&g_scratch[0];
    } else {
        out = (uint32_t *)(uintptr_t)out_ptr;
    }
    out[0] = startbit;
    out[1] = endbit;
    out[2] = start_dword;
    out[3] = end_dword;
    out[4] = start_mask;
    out[5] = end_mask;
    return 1u;
}

/* csc_bmpc.h: validate CscBmpFileHdr consistency */
WASM_EXPORT uint32_t csc_bmp_validate_hdr(
    uint32_t magic,
    uint32_t inuse,
    uint32_t valid,
    uint32_t size_in_bits,
    uint32_t num_dwords
) {
    uint32_t expected_dwords;
    if (magic != CSC_BMP_MAGICNUM) {
        return 0u;
    }
    if (inuse > 1u || valid > 1u) {
        return 0u;
    }
    if (size_in_bits == 0u) {
        return (num_dwords == 0u) ? 1u : 0u;
    }
    expected_dwords = ((size_in_bits - 1u) >> 5) + 1u;
    return (num_dwords == expected_dwords) ? 1u : 0u;
}

/* Stateful stats and bounded slot table */
static void recompute_stats(void) {
    uint32_t i;
    uint32_t hdr_ok = g_stats.header_ok_count;
    uint32_t hdr_err = g_stats.header_err_count;

    zero_bytes((uint8_t *)&g_stats, (uint32_t)sizeof(g_stats));
    g_stats.header_ok_count = hdr_ok;
    g_stats.header_err_count = hdr_err;

    for (i = 0u; i < CSC_MAX_SLOTS; i++) {
        if (g_slots[i].h_shadow == INVALID_SHADOW) {
            continue;
        }
        g_stats.total_records++;
        if (g_slots[i].is_file != 0u) {
            g_stats.files++;
        } else {
            g_stats.dirs++;
        }
        if (g_slots[i].status & SHADOW_DIRTY) {
            g_stats.dirty_count++;
        }
        if (g_slots[i].status & SHADOW_SPARSE) {
            g_stats.sparse_count++;
        }
        if (g_slots[i].status & SHADOW_STALE) {
            g_stats.stale_count++;
        }
        if (csc_shadow_is_conflict(g_slots[i].status)) {
            g_stats.conflict_count++;
        }
        if (csc_shadow_need_reint(g_slots[i].status)) {
            g_stats.need_reint_count++;
        }
        g_stats.total_bytes += g_slots[i].size_bytes;
    }
}

WASM_EXPORT void csc_reset_stats(void) {
    zero_bytes((uint8_t *)&g_slots[0], (uint32_t)sizeof(g_slots));
    zero_bytes((uint8_t *)&g_stats, (uint32_t)sizeof(g_stats));
}

WASM_EXPORT uint32_t csc_record_register(
    uint32_t h_shadow,
    uint32_t status,
    uint32_t size_bytes,
    uint32_t is_file
) {
    uint32_t i;
    uint32_t empty_idx = CSC_MAX_SLOTS;
    if (!csc_is_valid_shadow_id(h_shadow)) {
        return 0u;
    }
    for (i = 0u; i < CSC_MAX_SLOTS; i++) {
        if (g_slots[i].h_shadow == h_shadow) {
            g_slots[i].status = status;
            g_slots[i].size_bytes = size_bytes;
            g_slots[i].is_file = (is_file != 0u) ? 1u : 0u;
            recompute_stats();
            return 1u;
        }
        if (empty_idx == CSC_MAX_SLOTS && g_slots[i].h_shadow == INVALID_SHADOW) {
            empty_idx = i;
        }
    }
    if (empty_idx == CSC_MAX_SLOTS) {
        return 0u;
    }
    g_slots[empty_idx].h_shadow = h_shadow;
    g_slots[empty_idx].status = status;
    g_slots[empty_idx].size_bytes = size_bytes;
    g_slots[empty_idx].is_file = (is_file != 0u) ? 1u : 0u;
    recompute_stats();
    return 1u;
}

WASM_EXPORT uint32_t csc_validate_and_count_header(
    uint32_t uch_type,
    uint32_t uch_flags,
    uint32_t u_rec_size,
    uint32_t ul_records,
    uint32_t l_first_rec,
    uint32_t ul_version
) {
    uint32_t err = csc_validate_header(
        uch_type, uch_flags, u_rec_size, ul_records, l_first_rec, ul_version
    );
    if (err == 0u) {
        g_stats.header_ok_count++;
    } else {
        g_stats.header_err_count++;
    }
    return err;
}

WASM_EXPORT uint32_t csc_stats_get(uint32_t field_id) {
    switch (field_id) {
        case 0u: return g_stats.total_records;
        case 1u: return g_stats.files;
        case 2u: return g_stats.dirs;
        case 3u: return g_stats.dirty_count;
        case 4u: return g_stats.sparse_count;
        case 5u: return g_stats.stale_count;
        case 6u: return g_stats.conflict_count;
        case 7u: return g_stats.need_reint_count;
        case 8u: return g_stats.total_bytes;
        case 9u: return g_stats.header_ok_count;
        case 10u: return g_stats.header_err_count;
        default: return 0u;
    }
}
