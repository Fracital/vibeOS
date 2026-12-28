/*
 * nt51-cscreint.c
 *
 * Freestanding C->WASM port of real NT 5.1 CSC Reintegration Engine helpers
 * from Microsoft Windows XP SP1 source tree:
 *   - base/fs/rdr2/csc/inc/csc_bmpc.h
 *   - base/fs/rdr2/csc/inc/cscapi.h
 *   - base/fs/rdr2/csc/inc/shdcom.h
 *   - base/fs/rdr2/csc/usermode/reint/csc_bmpu.h
 *   - base/fs/rdr2/csc/usermode/reint/csc_bmpu.c
 *   - base/fs/rdr2/csc/usermode/reint/reint.h
 *   - base/fs/rdr2/csc/usermode/reint/recact.h
 *   - base/fs/rdr2/csc/usermode/reint/api.c
 *
 * Plain freestanding C: zero libc, zero imports, no malloc, no 64-bit ops.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* -------------------------------------------------------------------------
 * Constants from base/fs/rdr2/csc/inc/csc_bmpc.h
 * ------------------------------------------------------------------------- */
#define CSC_BMP_BLOCKSIZE           4096u
#define CSC_BMP_MAGICNUM            0xAA55FF0Du
#define CSC_BMP_STRMNAME            ":cscbmp"
#define CSC_BMP_STRMNAME_LEN        7u

/* Fixed on-disk header size of CscBmpFileHdr with default 4-byte alignment */
#define CSC_BMP_HDR_SIZE            16u

/* Return codes from base/fs/rdr2/csc/usermode/reint/csc_bmpu.h */
#define CSC_BITMAP_REINT_INVALID    0u
#define CSC_BITMAP_REINT_ERROR      1u
#define CSC_BITMAP_REINT_CONT       2u
#define CSC_BITMAP_REINT_DONE       3u

/* -------------------------------------------------------------------------
 * Status and hint flags from base/fs/rdr2/csc/inc/shdcom.h and cscapi.h
 * ------------------------------------------------------------------------- */
#define SHADOW_DIRTY                0x0001u
#define SHADOW_ATTRIB_CHANGE        0x0002u
#define SHADOW_TIME_CHANGE          0x0004u
#define SHADOW_STALE                0x0008u
#define SHADOW_DELETED              0x0010u
#define SHADOW_SPARSE               0x0020u
#define SHADOW_BUSY                 0x0040u
#define SHADOW_REUSED               0x0080u
#define SHADOW_ORPHAN               0x0100u
#define SHADOW_SUSPECT              0x0200u
#define SHADOW_LOCALLY_CREATED      0x0400u
#define SHADOW_LOCAL_INODE          0x4000u
#define SHADOW_NOT_FSOBJ            0x8000u
#define SHADOW_IS_FILE              0x80000000u
#define SHADOW_FILE_IS_OPEN         0x40000000u

#define SHADOW_MODFLAGS \
    (SHADOW_DIRTY | SHADOW_TIME_CHANGE | SHADOW_ATTRIB_CHANGE | \
     SHADOW_LOCALLY_CREATED | SHADOW_DELETED | SHADOW_REUSED)

#define SHADOW_MODIFIED_OFFLINE_MASK \
    (SHADOW_DIRTY | SHADOW_TIME_CHANGE | SHADOW_ATTRIB_CHANGE)

/* Bit operations from base/fs/rdr2/csc/inc/shdcom.h */
#define SHADOW_FLAGS_BITOP_MASK     0x000Fu
#define SHADOW_FLAGS_ASSIGN         0u
#define SHADOW_FLAGS_AND            1u
#define SHADOW_FLAGS_OR             2u

/* Share flags from base/fs/rdr2/csc/inc/shdcom.h */
#define SHARE_REINT                 0x0001u
#define SHARE_CONFLICTS             0x0002u
#define SHARE_ERRORS                0x0004u
#define SHARE_MANUAL_REINT          0x0000u
#define SHARE_AUTO_REINT            0x0040u
#define SHARE_VDO                   0x0080u
#define SHARE_NO_CACHING            0x00C0u
#define SHARE_CACHING_MASK          0x00C0u
#define SHARE_FINDS_IN_PROGRESS     0x0200u
#define SHARE_FILES_OPEN            0x0400u
#define SHARE_CONNECTED             0x0800u
#define SHARE_PINNED_OFFLINE        0x2000u
#define SHARE_MERGING               0x4000u
#define SHARE_DISCONNECTED_OP       0x8000u

/* Hint flags from base/fs/rdr2/csc/inc/cscapi.h */
#define FLAG_CSC_HINT_PIN_USER              0x01u
#define FLAG_CSC_HINT_PIN_INHERIT_USER      0x02u
#define FLAG_CSC_HINT_PIN_INHERIT_SYSTEM    0x04u
#define FLAG_CSC_HINT_CONSERVE_BANDWIDTH    0x08u
#define FLAG_CSC_HINT_PIN_SYSTEM            0x10u
#define FLAG_CSC_HINT_COMMAND_ALTER_PIN_COUNT 0x80000000u

/* Access masks from base/fs/rdr2/csc/inc/cscapi.h */
#define FLAG_CSC_ACCESS_MASK                0x003F0000u
#define FLAG_CSC_USER_ACCESS_SHIFT_COUNT    16u
#define FLAG_CSC_GUEST_ACCESS_SHIFT_COUNT   18u
#define FLAG_CSC_OTHER_ACCESS_SHIFT_COUNT   20u

/* Database status flags from base/fs/rdr2/csc/inc/cscapi.h */
#define FLAG_DATABASESTATUS_DIRTY                   0x00000001u
#define FLAG_DATABASESTATUS_ENCRYPTION_MASK         0x00000006u
#define FLAG_DATABASESTATUS_UNENCRYPTED             0x00000000u
#define FLAG_DATABASESTATUS_ENCRYPTED               0x00000002u
#define FLAG_DATABASESTATUS_PARTIALLY_UNENCRYPTED   0x00000004u
#define FLAG_DATABASESTATUS_PARTIALLY_ENCRYPTED     0x00000006u

/* Callback reasons and return codes from cscapi.h */
#define CSCPROC_REASON_BEGIN            1u
#define CSCPROC_REASON_MORE_DATA        2u
#define CSCPROC_REASON_END              3u

#define CSCPROC_RETURN_CONTINUE         1u
#define CSCPROC_RETURN_SKIP             2u
#define CSCPROC_RETURN_ABORT            3u
#define CSCPROC_RETURN_FORCE_INWARD     4u
#define CSCPROC_RETURN_FORCE_OUTWARD    5u
#define CSCPROC_RETURN_RETRY            6u

/* Error codes from base/fs/rdr2/csc/usermode/reint/reint.h */
#define ERROR_SHADOW_OP_FAILED      3000u
#define ERROR_REINT_FAILED          3001u
#define ERROR_STALE                 3002u
#define ERROR_REMOTE_OP_FAILED      3003u
#define ERROR_CREATE_CONFLICT       3100u
#define ERROR_DELETE_CONFLICT       3101u
#define ERROR_UPDATE_CONFLICT       3102u
#define ERROR_ATTRIBUTE_CONFLICT    3103u
#define ERROR_NO_CONFLICT_DIR       3104u

/* RecAct side states and actions from base/fs/rdr2/csc/usermode/reint/recact.h */
#define SI_UNCHANGED                0u
#define SI_CHANGED                  1u
#define SI_NEW                      2u
#define SI_NOEXIST                  3u
#define SI_UNAVAILABLE              4u
#define SI_DELETED                  5u

#define RAIA_TOOUT                  0u
#define RAIA_TOIN                   1u
#define RAIA_SKIP                   2u
#define RAIA_CONFLICT               3u
#define RAIA_MERGE                  4u
#define RAIA_SOMETHING              5u
#define RAIA_NOTHING                6u
#define RAIA_ORPHAN                 7u

/* Buffer sizes and signatures from reint.h and api.c */
#define FILL_BUF_SIZE_SLOWLINK      4096u
#define FILL_BUF_SIZE_LAN           (FILL_BUF_SIZE_SLOWLINK * 4u)
#define SHADOW_FIND_SIGNATURE       0x61626162u
#define CSC_MAX_SPACE_LOW_LIMIT     0x7FFFFFFFu

/* -------------------------------------------------------------------------
 * Static backing state for freestanding CSC_BITMAP_U and stats
 * ------------------------------------------------------------------------- */
#define MAX_BMP_DWORDS              256u
#define MAX_BMP_BITS                (MAX_BMP_DWORDS * 32u)
#define MAX_PATH_BUF                260u

typedef struct {
    uint32_t bitmapsize;
    uint32_t numDWORD;
    uint32_t reintProgress;
    uint32_t active;
    uint32_t bits[MAX_BMP_DWORDS];
} csc_bmp_state_t;

typedef struct {
    uint32_t total_files;
    uint32_t total_dirs;
    uint32_t dirty_count;
    uint32_t stale_count;
    uint32_t sparse_count;
    uint32_t conflict_count;
    uint32_t orphan_count;
    uint32_t suspect_count;
    uint32_t deleted_count;
    uint32_t created_count;
    uint32_t pinned_user_count;
    uint32_t pinned_system_count;
} csc_reint_stats_t;

static csc_bmp_state_t g_bmp;
static csc_reint_stats_t g_stats;
static uint8_t g_path_buf[MAX_PATH_BUF];
static uint32_t g_last_run_offset;
static uint32_t g_last_run_len;
static uint32_t g_last_error;

/* -------------------------------------------------------------------------
 * Static byte helpers (avoid compiler-emitted memset/memcpy calls)
 * ------------------------------------------------------------------------- */
static void zero_u32_array(uint32_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0; i < count; i++) {
        dst[i] = 0u;
    }
}

static void zero_u8_array(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0; i < count; i++) {
        dst[i] = 0u;
    }
}

static uint32_t csc_div_ceil_u32(uint32_t num, uint32_t den) {
    uint32_t q;
    if (den == 0u) {
        return 0u;
    }
    q = num / den;
    if ((num % den) != 0u) {
        q++;
    }
    return q;
}

/* -------------------------------------------------------------------------
 * Bitmap helpers ported from base/fs/rdr2/csc/usermode/reint/csc_bmpu.c
 * ------------------------------------------------------------------------- */

/* Mirrors CSC_BitmapGetBlockSize() in csc_bmpu.c */
WASM_EXPORT uint32_t csc_bmp_get_block_size(void) {
    return CSC_BMP_BLOCKSIZE;
}

/* Mirrors CSC_BitmapStreamNameLen() in csc_bmpu.c */
WASM_EXPORT uint32_t csc_bmp_stream_name_len(void) {
    return CSC_BMP_STRMNAME_LEN;
}

/* Mirrors CSC_BitmapCreate(DWORD filesize) in csc_bmpu.c */
WASM_EXPORT uint32_t csc_bmp_create(uint32_t filesize) {
    uint32_t bits;
    uint32_t dwords;

    bits = csc_div_ceil_u32(filesize, CSC_BMP_BLOCKSIZE);
    if (bits > MAX_BMP_BITS) {
        g_bmp.active = 0u;
        g_last_error = ERROR_SHADOW_OP_FAILED;
        return 0u;
    }

    dwords = csc_div_ceil_u32(bits, 32u);
    g_bmp.bitmapsize = bits;
    g_bmp.numDWORD = dwords;
    g_bmp.reintProgress = 0u;
    g_bmp.active = 1u;
    zero_u32_array(g_bmp.bits, dwords);
    g_last_run_offset = 0u;
    g_last_run_len = 0u;
    g_last_error = 0u;
    return bits;
}

/* Mirrors CSC_BitmapDelete() in csc_bmpu.c */
WASM_EXPORT void csc_bmp_delete(void) {
    zero_u32_array(g_bmp.bits, g_bmp.numDWORD);
    g_bmp.bitmapsize = 0u;
    g_bmp.numDWORD = 0u;
    g_bmp.reintProgress = 0u;
    g_bmp.active = 0u;
    g_last_run_offset = 0u;
    g_last_run_len = 0u;
}

/* Mirrors CSC_BitmapGetSize() in csc_bmpu.c (returns 0xFFFFFFFF if inactive) */
WASM_EXPORT uint32_t csc_bmp_get_size(void) {
    if (g_bmp.active == 0u) {
        return 0xFFFFFFFFu;
    }
    return g_bmp.bitmapsize;
}

WASM_EXPORT uint32_t csc_bmp_get_num_dwords(void) {
    if (g_bmp.active == 0u) {
        return 0u;
    }
    return g_bmp.numDWORD;
}

WASM_EXPORT uint32_t csc_bmp_get_progress(void) {
    return g_bmp.reintProgress;
}

WASM_EXPORT void csc_bmp_set_progress(uint32_t byte_offset) {
    g_bmp.reintProgress = byte_offset;
}

/* Mark or clear a single bit (helper for driving CSC_BitmapReint tests) */
WASM_EXPORT uint32_t csc_bmp_set_mark(uint32_t bitoffset, uint32_t marked) {
    uint32_t dword_idx;
    uint32_t bit_mask;

    if (g_bmp.active == 0u || bitoffset >= g_bmp.bitmapsize) {
        return 0u;
    }
    dword_idx = bitoffset >> 5;
    bit_mask = 1u << (bitoffset & 31u);
    if (marked != 0u) {
        g_bmp.bits[dword_idx] |= bit_mask;
    } else {
        g_bmp.bits[dword_idx] &= ~bit_mask;
    }
    return 1u;
}

/* Mirrors CSC_BitmapIsMarked(lpbitmap, bitoffset) in csc_bmpu.c:
 * returns 1 if marked, 0 if unmarked, 0xFFFFFFFF if inactive or out of range.
 */
WASM_EXPORT uint32_t csc_bmp_is_marked(uint32_t bitoffset) {
    uint32_t dword_idx;
    uint32_t bit_mask;

    if (g_bmp.active == 0u || bitoffset >= g_bmp.bitmapsize) {
        return 0xFFFFFFFFu;
    }
    dword_idx = bitoffset >> 5;
    bit_mask = 1u << (bitoffset & 31u);
    return ((g_bmp.bits[dword_idx] & bit_mask) != 0u) ? 1u : 0u;
}

/* Count total marked bits in the active bitmap */
WASM_EXPORT uint32_t csc_bmp_count_marked(void) {
    uint32_t i;
    uint32_t total = 0u;
    if (g_bmp.active == 0u) {
        return 0u;
    }
    for (i = 0u; i < g_bmp.bitmapsize; i++) {
        uint32_t w = g_bmp.bits[i >> 5];
        if ((w & (1u << (i & 31u))) != 0u) {
            total++;
        }
    }
    return total;
}

/* Validates CscBmpFileHdr fields as checked by CSC_BitmapRead() in csc_bmpu.c */
WASM_EXPORT uint32_t csc_bmp_validate_header(
    uint32_t magicnum,
    uint8_t inuse,
    uint8_t valid,
    uint32_t sizeinbits,
    uint32_t num_dwords
) {
    uint32_t expected_dwords;
    if (magicnum != CSC_BMP_MAGICNUM) {
        return 0u;
    }
    if (valid == 0u || inuse != 0u) {
        return 0u;
    }
    expected_dwords = csc_div_ceil_u32(sizeinbits, 32u);
    if (num_dwords != expected_dwords) {
        return 0u;
    }
    if (sizeinbits > MAX_BMP_BITS) {
        return 0u;
    }
    return 1u;
}

/*
 * Plans the next contiguous marked chunk copy as in CSC_BitmapReint() in
 * base/fs/rdr2/csc/usermode/reint/csc_bmpu.c.
 *
 * Updates g_last_run_offset and g_last_run_len, advances g_bmp.reintProgress
 * when a copy chunk is planned, and returns one of:
 *   CSC_BITMAP_REINT_INVALID (0)
 *   CSC_BITMAP_REINT_ERROR   (1)
 *   CSC_BITMAP_REINT_CONT    (2)
 *   CSC_BITMAP_REINT_DONE    (3)
 */
WASM_EXPORT uint32_t csc_bmp_plan_reint_chunk(uint32_t file_size, uint32_t buf_size) {
    uint32_t start_offset;
    uint32_t bitoffset;
    uint32_t dword_offset;
    uint32_t bitmask;
    uint32_t bytes_to_copy = 0u;
    uint32_t seen_one = 0u;
    uint32_t ret = CSC_BITMAP_REINT_CONT;

    if (g_bmp.active == 0u || buf_size == 0u) {
        return CSC_BITMAP_REINT_INVALID;
    }

    start_offset = g_bmp.reintProgress;
    bitoffset = start_offset / CSC_BMP_BLOCKSIZE;
    start_offset = bitoffset * CSC_BMP_BLOCKSIZE;
    dword_offset = bitoffset >> 5;
    bitmask = 1u << (bitoffset & 31u);

    while (bytes_to_copy < buf_size && bitoffset < g_bmp.bitmapsize) {
        if ((bitmask & g_bmp.bits[dword_offset]) != 0u) {
            if (seen_one == 0u) {
                start_offset = bitoffset * CSC_BMP_BLOCKSIZE;
                seen_one = 1u;
            }
            bytes_to_copy += CSC_BMP_BLOCKSIZE;
        } else {
            if (seen_one != 0u) {
                break;
            }
        }
        bitoffset++;
        bitmask <<= 1;
        if (bitmask == 0u) {
            bitmask = 1u;
            dword_offset++;
        }
    }

    if (bytes_to_copy > buf_size) {
        bytes_to_copy = buf_size;
    }

    if (file_size == 0xFFFFFFFFu) {
        if (seen_one != 0u) {
            if (bitoffset >= g_bmp.bitmapsize) {
                bytes_to_copy = buf_size;
            }
        } else {
            start_offset = (g_bmp.bitmapsize != 0u)
                ? ((g_bmp.bitmapsize - 1u) * CSC_BMP_BLOCKSIZE)
                : 0u;
            bytes_to_copy = buf_size;
        }
    } else {
        if (start_offset >= file_size) {
            g_last_run_offset = start_offset;
            g_last_run_len = 0u;
            return CSC_BITMAP_REINT_DONE;
        }
        if (seen_one == 0u) {
            if ((bitoffset * CSC_BMP_BLOCKSIZE) >= file_size) {
                g_last_run_offset = start_offset;
                g_last_run_len = 0u;
                return CSC_BITMAP_REINT_DONE;
            }
            if (start_offset < g_bmp.bitmapsize * CSC_BMP_BLOCKSIZE) {
                start_offset = (g_bmp.bitmapsize != 0u)
                    ? ((g_bmp.bitmapsize - 1u) * CSC_BMP_BLOCKSIZE)
                    : 0u;
            }
            bytes_to_copy = file_size - start_offset;
            if (bytes_to_copy > buf_size) {
                bytes_to_copy = buf_size;
            }
        } else {
            if (bitoffset >= g_bmp.bitmapsize) {
                if ((bitoffset * CSC_BMP_BLOCKSIZE) < file_size) {
                    bytes_to_copy = file_size - start_offset;
                    if (bytes_to_copy > buf_size) {
                        bytes_to_copy = buf_size;
                    }
                } else {
                    ret = CSC_BITMAP_REINT_DONE;
                }
            }
            if (start_offset + bytes_to_copy > file_size) {
                bytes_to_copy = file_size - start_offset;
            }
        }
    }

    g_last_run_offset = start_offset;
    g_last_run_len = bytes_to_copy;
    g_bmp.reintProgress = start_offset + bytes_to_copy;

    if (file_size != 0xFFFFFFFFu && g_bmp.reintProgress >= file_size) {
        ret = CSC_BITMAP_REINT_DONE;
    }
    return ret;
}

WASM_EXPORT uint32_t csc_bmp_get_last_run_offset(void) {
    return g_last_run_offset;
}

WASM_EXPORT uint32_t csc_bmp_get_last_run_len(void) {
    return g_last_run_len;
}

/*
 * Mirrors CSC_BitmapAppendStreamName(fname, bufsize) in csc_bmpu.c using the
 * static g_path_buf buffer. Returns 1 on success, 0 if buffer is too small.
 */
WASM_EXPORT void csc_path_reset(void) {
    zero_u8_array(g_path_buf, MAX_PATH_BUF);
}

WASM_EXPORT void csc_path_set_byte(uint32_t idx, uint8_t ch) {
    if (idx < MAX_PATH_BUF - 1u) {
        g_path_buf[idx] = ch;
    }
}

WASM_EXPORT uint8_t csc_path_get_byte(uint32_t idx) {
    if (idx < MAX_PATH_BUF) {
        return g_path_buf[idx];
    }
    return 0u;
}

WASM_EXPORT uint32_t csc_bmp_append_stream_name(uint32_t buf_size) {
    static const uint8_t strm[CSC_BMP_STRMNAME_LEN] = {
        ':', 'c', 's', 'c', 'b', 'm', 'p'
    };
    uint32_t len = 0u;
    uint32_t i;

    if (buf_size > MAX_PATH_BUF) {
        buf_size = MAX_PATH_BUF;
    }
    while (len < buf_size && g_path_buf[len] != 0u) {
        len++;
    }
    if ((len + CSC_BMP_STRMNAME_LEN + 1u) > buf_size) {
        return 0u;
    }
    for (i = 0u; i < CSC_BMP_STRMNAME_LEN; i++) {
        g_path_buf[len + i] = strm[i];
    }
    g_path_buf[len + CSC_BMP_STRMNAME_LEN] = 0u;
    return 1u;
}

/* -------------------------------------------------------------------------
 * Shadow status, share status, and bitop helpers from shdcom.h / cscapi.h
 * ------------------------------------------------------------------------- */

/* Mirrors mShadowNeedReint(uFlags) in shdcom.h */
WASM_EXPORT uint32_t csc_shadow_need_reint(uint32_t status) {
    return ((status & SHADOW_MODFLAGS) != 0u) ? 1u : 0u;
}

/* Mirrors mModifiedOffline(ulStatus) in reint.h */
WASM_EXPORT uint32_t csc_shadow_modified_offline(uint32_t status) {
    return ((status & SHADOW_MODIFIED_OFFLINE_MASK) != 0u) ? 1u : 0u;
}

/* Mirrors mShadowConflict(uFlags) in shdcom.h */
WASM_EXPORT uint32_t csc_shadow_is_conflict(uint32_t status) {
    return (((status & SHADOW_STALE) != 0u) && ((status & SHADOW_MODFLAGS) != 0u))
        ? 1u : 0u;
}

/* Mirrors mShadowUsable(uFlags) in shdcom.h */
WASM_EXPORT uint32_t csc_shadow_is_usable(uint32_t status) {
    return ((status & (SHADOW_STALE | SHADOW_SUSPECT)) == 0u) ? 1u : 0u;
}

/* Mirrors mShadowIsFile(uFlags) in shdcom.h */
WASM_EXPORT uint32_t csc_shadow_is_file(uint32_t status) {
    return ((status & SHADOW_IS_FILE) != 0u) ? 1u : 0u;
}

/* Mirrors SHADOW_FLAGS_ASSIGN / AND / OR in shdcom.h */
WASM_EXPORT uint32_t csc_apply_shadow_flag_op(uint32_t current, uint32_t mask, uint32_t op) {
    uint32_t bitop = op & SHADOW_FLAGS_BITOP_MASK;
    if (bitop == SHADOW_FLAGS_ASSIGN) {
        return mask;
    }
    if (bitop == SHADOW_FLAGS_AND) {
        return current & mask;
    }
    if (bitop == SHADOW_FLAGS_OR) {
        return current | mask;
    }
    return current;
}

/* Extracts SHARE_CACHING_MASK mode (0x00, 0x40, 0x80, 0xC0) */
WASM_EXPORT uint32_t csc_share_caching_mode(uint32_t share_status) {
    return share_status & SHARE_CACHING_MASK;
}

/* Extracts user/guest/other permission bits from CSC status */
WASM_EXPORT uint32_t csc_extract_perms(uint32_t status, uint32_t role) {
    if (role == 0u) {
        return (status >> FLAG_CSC_USER_ACCESS_SHIFT_COUNT) & 0x3u;
    }
    if (role == 1u) {
        return (status >> FLAG_CSC_GUEST_ACCESS_SHIFT_COUNT) & 0x3u;
    }
    if (role == 2u) {
        return (status >> FLAG_CSC_OTHER_ACCESS_SHIFT_COUNT) & 0x3u;
    }
    return 0u;
}

/* Mirrors CSCSetMaxSpace() 2GB limit check in api.c */
WASM_EXPORT uint32_t csc_validate_max_space(uint32_t size_high, uint32_t size_low) {
    if (size_high != 0u || size_low > CSC_MAX_SPACE_LOW_LIMIT) {
        g_last_error = ERROR_SHADOW_OP_FAILED;
        return 0u;
    }
    g_last_error = 0u;
    return 1u;
}

/* Mirrors FILL_BUF_SIZE_SLOWLINK / FILL_BUF_SIZE_LAN in reint.h */
WASM_EXPORT uint32_t csc_get_fill_buf_size(uint32_t is_slow_link) {
    return (is_slow_link != 0u) ? FILL_BUF_SIZE_SLOWLINK : FILL_BUF_SIZE_LAN;
}

/* Mirrors SHADOW_FIND_SIGNATURE validation in api.c */
WASM_EXPORT uint32_t csc_is_valid_find_sig(uint32_t sig) {
    return (sig == SHADOW_FIND_SIGNATURE) ? 1u : 0u;
}

/* -------------------------------------------------------------------------
 * Reintegration conflict classifier & RecAct decision table
 * Derived from reint.h (ERROR_*_CONFLICT), recact.h (SI_*, RAIA_*),
 * and cscapi.h (CSCPROC_RETURN_*).
 * ------------------------------------------------------------------------- */
WASM_EXPORT uint32_t csc_classify_conflict(uint32_t local_status, uint32_t remote_exists) {
    if ((local_status & SHADOW_LOCALLY_CREATED) != 0u && remote_exists != 0u) {
        return ERROR_CREATE_CONFLICT;
    }
    if ((local_status & SHADOW_MODIFIED_OFFLINE_MASK) != 0u && remote_exists == 0u) {
        return ERROR_DELETE_CONFLICT;
    }
    if ((local_status & SHADOW_STALE) != 0u && (local_status & SHADOW_DIRTY) != 0u) {
        return ERROR_UPDATE_CONFLICT;
    }
    if ((local_status & SHADOW_STALE) != 0u &&
        (local_status & (SHADOW_ATTRIB_CHANGE | SHADOW_TIME_CHANGE)) != 0u) {
        return ERROR_ATTRIBUTE_CONFLICT;
    }
    if ((local_status & SHADOW_STALE) != 0u) {
        return ERROR_STALE;
    }
    return 0u;
}

/*
 * Maps (local_side_state, remote_side_state, callback_choice) to a RecAct
 * action (RAIA_* from recact.h).
 *
 * callback_choice: 0 = default, or CSCPROC_RETURN_* from cscapi.h.
 */
WASM_EXPORT uint32_t csc_decide_recact_action(
    uint32_t local_state,
    uint32_t remote_state,
    uint32_t callback_choice
) {
    if (callback_choice == CSCPROC_RETURN_FORCE_INWARD) {
        return RAIA_TOIN;
    }
    if (callback_choice == CSCPROC_RETURN_FORCE_OUTWARD) {
        return RAIA_TOOUT;
    }
    if (callback_choice == CSCPROC_RETURN_SKIP ||
        callback_choice == CSCPROC_RETURN_ABORT) {
        return RAIA_SKIP;
    }

    if (local_state == SI_UNCHANGED && remote_state == SI_UNCHANGED) {
        return RAIA_NOTHING;
    }
    if (local_state == SI_DELETED && remote_state == SI_NOEXIST) {
        return RAIA_NOTHING;
    }
    if ((local_state == SI_CHANGED || local_state == SI_NEW) &&
        remote_state == SI_UNCHANGED) {
        return RAIA_TOOUT;
    }
    if (local_state == SI_NEW && remote_state == SI_NOEXIST) {
        return RAIA_TOOUT;
    }
    if (local_state == SI_UNCHANGED &&
        (remote_state == SI_CHANGED || remote_state == SI_NEW)) {
        return RAIA_TOIN;
    }
    if (local_state == SI_NOEXIST && remote_state == SI_NEW) {
        return RAIA_TOIN;
    }
    if ((local_state == SI_CHANGED || local_state == SI_NEW) &&
        (remote_state == SI_CHANGED || remote_state == SI_NEW ||
         remote_state == SI_DELETED || remote_state == SI_NOEXIST)) {
        return RAIA_CONFLICT;
    }
    if (remote_state == SI_UNAVAILABLE) {
        return RAIA_ORPHAN;
    }
    return RAIA_SKIP;
}

/* -------------------------------------------------------------------------
 * Pin / unpin hint flag transitions from cscapi.h
 * ------------------------------------------------------------------------- */
WASM_EXPORT uint32_t csc_pin_hint_apply(uint32_t current_hints, uint32_t add_hints) {
    uint32_t clean = add_hints & ~FLAG_CSC_HINT_COMMAND_ALTER_PIN_COUNT;
    return current_hints | clean;
}

WASM_EXPORT uint32_t csc_unpin_hint_apply(uint32_t current_hints, uint32_t remove_hints) {
    uint32_t clean = remove_hints & ~FLAG_CSC_HINT_COMMAND_ALTER_PIN_COUNT;
    return current_hints & ~clean;
}

/* -------------------------------------------------------------------------
 * Enumeration statistics accumulator (mirrors CSCEnumForStats in api.c)
 * ------------------------------------------------------------------------- */
WASM_EXPORT void csc_stats_reset(void) {
    g_stats.total_files = 0u;
    g_stats.total_dirs = 0u;
    g_stats.dirty_count = 0u;
    g_stats.stale_count = 0u;
    g_stats.sparse_count = 0u;
    g_stats.conflict_count = 0u;
    g_stats.orphan_count = 0u;
    g_stats.suspect_count = 0u;
    g_stats.deleted_count = 0u;
    g_stats.created_count = 0u;
    g_stats.pinned_user_count = 0u;
    g_stats.pinned_system_count = 0u;
}

WASM_EXPORT void csc_stats_record(uint32_t status, uint32_t hint_flags) {
    if ((status & SHADOW_IS_FILE) != 0u) {
        g_stats.total_files++;
    } else {
        g_stats.total_dirs++;
    }
    if ((status & SHADOW_DIRTY) != 0u) {
        g_stats.dirty_count++;
    }
    if ((status & SHADOW_STALE) != 0u) {
        g_stats.stale_count++;
    }
    if ((status & SHADOW_SPARSE) != 0u) {
        g_stats.sparse_count++;
    }
    if (((status & SHADOW_STALE) != 0u) && ((status & SHADOW_MODFLAGS) != 0u)) {
        g_stats.conflict_count++;
    }
    if ((status & SHADOW_ORPHAN) != 0u) {
        g_stats.orphan_count++;
    }
    if ((status & SHADOW_SUSPECT) != 0u) {
        g_stats.suspect_count++;
    }
    if ((status & SHADOW_DELETED) != 0u) {
        g_stats.deleted_count++;
    }
    if ((status & SHADOW_LOCALLY_CREATED) != 0u) {
        g_stats.created_count++;
    }
    if ((hint_flags & FLAG_CSC_HINT_PIN_USER) != 0u) {
        g_stats.pinned_user_count++;
    }
    if ((hint_flags & FLAG_CSC_HINT_PIN_SYSTEM) != 0u) {
        g_stats.pinned_system_count++;
    }
}

WASM_EXPORT uint32_t csc_stats_get(uint32_t field_id) {
    switch (field_id) {
        case 0u:  return g_stats.total_files;
        case 1u:  return g_stats.total_dirs;
        case 2u:  return g_stats.dirty_count;
        case 3u:  return g_stats.stale_count;
        case 4u:  return g_stats.sparse_count;
        case 5u:  return g_stats.conflict_count;
        case 6u:  return g_stats.orphan_count;
        case 7u:  return g_stats.suspect_count;
        case 8u:  return g_stats.deleted_count;
        case 9u:  return g_stats.created_count;
        case 10u: return g_stats.pinned_user_count;
        case 11u: return g_stats.pinned_system_count;
        default:  return 0u;
    }
}

WASM_EXPORT uint32_t csc_get_last_error(void) {
    return g_last_error;
}
