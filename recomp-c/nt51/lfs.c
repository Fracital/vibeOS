/*
 * NT 5.1 (Windows XP) LFS (Log File Service) restart/record helpers
 * ported to standalone freestanding C for wasm32-unknown-unknown.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/fs/lfs/lfsdisk.h:   MINIMUM_LFS_PAGES, MINIMUM_LFS_CLIENTS,
 *                              UpdateSequenceStructureSize, UpdateSequenceArraySize,
 *                              LFS_CLIENT_ID, LFS_RECORD_HEADER,
 *                              LOG_RECORD_MULTI_PAGE, LFS_RECORD_HEADER_SIZE,
 *                              LFS_UNPACKED_RECORD_PAGE, LFS_PACKED_RECORD_PAGE,
 *                              LFS_RECORD_PAGE_HEADER, LOG_PAGE_LOG_RECORD_END,
 *                              LFS_RESTART_PAGE_HEADER, LFS_RESTART_PAGE_HEADER_SIZE,
 *                              LFS_SIGNATURE_*_ULONG, LFS_NO_CLIENT,
 *                              LFS_CLIENT_NAME_MAX, LFS_CLIENT_RECORD,
 *                              LFS_RESTART_AREA, RESTART_SINGLE_PAGE_IO,
 *                              LFS_CLEAN_SHUTDOWN, LFS_RESTART_AREA_SIZE
 *   - base/fs/lfs/lfsdata.h:   DEBUG_TRACE_* flags, LfsMaximumFileSize note
 *   - base/fs/lfs/lfsprocs.h:  LfsFileOffsetToLsn, LfsIsLsnInFile,
 *                              LfsLsnToFileOffset, LfsLsnToSeqNumber,
 *                              LfsLsnToPageOffset, LfsLogPageOffset
 *   - base/fs/lfs/lfsstruc.h:  LBCB flags (LBCB_LOG_WRAPPED, LBCB_ON_ACTIVE_QUEUE,
 *                              LBCB_NOT_EMPTY, LBCB_FLUSH_COPY, LBCB_RESTART_LBCB)
 *   - base/fs/lfs/nodetype.h:  LFS_NTC_LEB, LFS_NTC_LCH, LFS_NTC_LBCB,
 *                              LFS_NTC_LFCB, LFS_NTC_DATA
 *   - base/fs/lfs/cachesup.c:  LfsVerifyRestartPageHeader checks
 *   - base/fs/lfs/lsnsup.c:    LfsLsnFinalOffset walk logic
 *   - base/fs/lfs/rstrtsup.c:  LfsFindOldestClientLsn walk logic
 *   - base/ntos/inc/lfs.h:     SEQUENCE_NUMBER_STRIDE, MULTI_SECTOR_HEADER,
 *                              LFS_DEFAULT_LOG_PAGE_SIZE, LFS_RECORD_TYPE
 *
 * Zero imports, static buffers, no memcpy/memset/64-bit mul builtins,
 * uint8_t/uint32_t exported params (no signext i8), plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 LFS constants (base/ntos/inc/lfs.h, base/fs/lfs/lfsdisk.h) ---- */

#define SEQUENCE_NUMBER_STRIDE              512U
#define LFS_DEFAULT_LOG_PAGE_SIZE           0x1000U
#define MINIMUM_LFS_PAGES                   0x00000030U
#define MINIMUM_LFS_CLIENTS                 1U

#define LFS_SIGNATURE_RESTART_PAGE_ULONG    0x52545352U /* "RSTR" */
#define LFS_SIGNATURE_RECORD_PAGE_ULONG     0x44524352U /* "RCRD" */
#define LFS_SIGNATURE_BAD_USA_ULONG         0x44414142U /* "BAAD" */
#define LFS_SIGNATURE_MODIFIED_ULONG        0x444B4843U /* "CHKD" */
#define LFS_SIGNATURE_UNINITIALIZED_ULONG   0xFFFFFFFFU

#define LFS_PAGE_CLASS_INVALID              0U
#define LFS_PAGE_CLASS_RSTR                 1U
#define LFS_PAGE_CLASS_RCRD                 2U
#define LFS_PAGE_CLASS_CHKD                 3U
#define LFS_PAGE_CLASS_BAAD                 4U
#define LFS_PAGE_CLASS_UNINITIALIZED        5U
#define LFS_PAGE_CLASS_UNKNOWN              0xFFU

#define LFS_NO_CLIENT                       0xFFFFU
#define LFS_CLIENT_NAME_MAX                 64U

#define LOG_RECORD_MULTI_PAGE               0x0001U
#define LOG_PAGE_LOG_RECORD_END             0x00000001U

#define RESTART_SINGLE_PAGE_IO              0x0001U
#define LFS_CLEAN_SHUTDOWN                  0x0002U

/* LFS_RECORD_TYPE from base/ntos/inc/lfs.h */
#define LFS_RECORD_TYPE_CLIENT_RECORD       1U
#define LFS_RECORD_TYPE_CLIENT_RESTART      2U

/* Node type codes from base/fs/lfs/nodetype.h */
#define LFS_NTC_LEB                         0x0800U
#define LFS_NTC_LCH                         0x0801U
#define LFS_NTC_LBCB                        0x0802U
#define LFS_NTC_LFCB                        0x0803U
#define LFS_NTC_DATA                        0x0804U

/* LBCB flags from base/fs/lfs/lfsstruc.h */
#define LBCB_LOG_WRAPPED                    0x00000001U
#define LBCB_ON_ACTIVE_QUEUE                0x00000002U
#define LBCB_NOT_EMPTY                      0x00000004U
#define LBCB_FLUSH_COPY                     0x00000008U
#define LBCB_RESTART_LBCB                   0x00000020U

/* On-disk header sizes (natural quadword aligned) */
#define LFS_RECORD_HEADER_SIZE              48U
#define LFS_RESTART_PAGE_HEADER_SIZE        30U
#define LFS_RESTART_AREA_MIN_SIZE           64U
#define LFS_OLD_RESTART_AREA_MIN_SIZE       40U
#define LFS_CLIENT_RECORD_SIZE              160U
#define LFS_UNPACKED_RECORD_PAGE_HDR_SIZE   22U
#define LFS_PACKED_RECORD_PAGE_HDR_SIZE     32U

/* Restart page validation result bits */
#define LFS_RSTR_OK                         0x00000001U
#define LFS_RSTR_PACKED                     0x00000002U
#define LFS_RSTR_CHKD                       0x00000004U
#define LFS_RSTR_USA_OK                     0x00000008U

/* Static scratch buffer and LBCB pool */
#define LFS_SCRATCH_SIZE                    8192U
#define LFS_MAX_LBCBS                       16U

typedef struct _LFS_LBCB_SLOT {
    uint16_t node_type_code;
    uint16_t node_byte_size;
    uint32_t file_offset_lo;
    uint32_t length;
    uint32_t seq_lo;
    uint32_t buffer_offset;
    uint32_t last_lsn_lo;
    uint32_t last_lsn_hi;
    uint32_t page_flags;
    uint32_t lbcb_flags;
    uint32_t active;
} LFS_LBCB_SLOT;

static uint8_t g_scratch[LFS_SCRATCH_SIZE];
static LFS_LBCB_SLOT g_lbcbs[LFS_MAX_LBCBS];
static uint32_t g_lbcb_flush_count = 0U;
static uint32_t g_lbcb_bytes_written = 0U;
static uint32_t g_oldest_lsn_lo = 0U;
static uint32_t g_oldest_lsn_hi = 0U;

/* ---- Local little-endian and byte-loop helpers ---- */

static uint16_t read_u16_le(const uint8_t *p) {
    return (uint16_t)(((uint32_t)p[0]) | ((uint32_t)p[1] << 8));
}

static int16_t read_i16_le(const uint8_t *p) {
    return (int16_t)read_u16_le(p);
}

static uint32_t read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void write_u16_le(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
}

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static uint32_t is_power_of_two(uint32_t v) {
    return (v != 0U) && ((v & (v - 1U)) == 0U);
}

/* ---- Scratch & constant exports ---- */

WASM_EXPORT uint8_t *lfs_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t lfs_get_scratch_size(void) {
    return LFS_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t lfs_magic_rstr(void) {
    return LFS_SIGNATURE_RESTART_PAGE_ULONG;
}

WASM_EXPORT uint32_t lfs_magic_rcrd(void) {
    return LFS_SIGNATURE_RECORD_PAGE_ULONG;
}

WASM_EXPORT uint32_t lfs_magic_chkd(void) {
    return LFS_SIGNATURE_MODIFIED_ULONG;
}

WASM_EXPORT uint32_t lfs_magic_baad(void) {
    return LFS_SIGNATURE_BAD_USA_ULONG;
}

WASM_EXPORT uint32_t lfs_magic_uninit(void) {
    return LFS_SIGNATURE_UNINITIALIZED_ULONG;
}

WASM_EXPORT uint32_t lfs_sequence_stride(void) {
    return SEQUENCE_NUMBER_STRIDE;
}

WASM_EXPORT uint32_t lfs_default_page_size(void) {
    return LFS_DEFAULT_LOG_PAGE_SIZE;
}

WASM_EXPORT uint32_t lfs_min_pages(void) {
    return MINIMUM_LFS_PAGES;
}

WASM_EXPORT uint32_t lfs_record_header_size(void) {
    return LFS_RECORD_HEADER_SIZE;
}

WASM_EXPORT uint32_t lfs_usa_array_size(uint32_t struct_size) {
    /* UpdateSequenceArraySize macro from base/fs/lfs/lfsdisk.h */
    return (struct_size / SEQUENCE_NUMBER_STRIDE) + 1U;
}

WASM_EXPORT uint32_t lfs_oldest_lsn_low(void) {
    return g_oldest_lsn_lo;
}

WASM_EXPORT uint32_t lfs_oldest_lsn_high(void) {
    return g_oldest_lsn_hi;
}

/* ---- Signature and USA fixup helpers ---- */

WASM_EXPORT uint32_t lfs_check_signature(const uint8_t *page, uint32_t len, uint32_t expected_magic) {
    if (page == NULL || len < 4U) {
        return 0U;
    }
    return (read_u32_le(page) == expected_magic) ? 1U : 0U;
}

WASM_EXPORT uint32_t lfs_classify_page_signature(const uint8_t *page, uint32_t len) {
    uint32_t sig;
    if (page == NULL || len < 4U) {
        return LFS_PAGE_CLASS_INVALID;
    }
    sig = read_u32_le(page);
    if (sig == LFS_SIGNATURE_RESTART_PAGE_ULONG) {
        return LFS_PAGE_CLASS_RSTR;
    }
    if (sig == LFS_SIGNATURE_RECORD_PAGE_ULONG) {
        return LFS_PAGE_CLASS_RCRD;
    }
    if (sig == LFS_SIGNATURE_MODIFIED_ULONG) {
        return LFS_PAGE_CLASS_CHKD;
    }
    if (sig == LFS_SIGNATURE_BAD_USA_ULONG) {
        return LFS_PAGE_CLASS_BAAD;
    }
    if (sig == LFS_SIGNATURE_UNINITIALIZED_ULONG) {
        return LFS_PAGE_CLASS_UNINITIALIZED;
    }
    return LFS_PAGE_CLASS_UNKNOWN;
}

static uint32_t validate_usa_bounds(const uint8_t *page, uint32_t page_len,
                                    uint32_t *out_usa_off, uint32_t *out_usa_cnt) {
    uint32_t usa_off;
    uint32_t usa_cnt;
    uint32_t usa_end;
    uint32_t covered_len;

    if (page == NULL || page_len < SEQUENCE_NUMBER_STRIDE) {
        return 0U;
    }
    usa_off = (uint32_t)read_u16_le(page + 4U);
    usa_cnt = (uint32_t)read_u16_le(page + 6U);

    if (usa_off < 8U || (usa_off & 1U) != 0U || usa_cnt < 2U) {
        return 0U;
    }
    /* Per base/ntos/inc/lfs.h, USA must end before the last USHORT of first 512-byte sector. */
    if (usa_cnt > 255U) {
        return 0U;
    }
    usa_end = usa_off + (usa_cnt * 2U);
    if (usa_end > (SEQUENCE_NUMBER_STRIDE - 2U) || usa_end > page_len) {
        return 0U;
    }
    /* UpdateSequenceStructureSize: (usa_cnt - 1) * SEQUENCE_NUMBER_STRIDE */
    covered_len = (usa_cnt - 1U) * SEQUENCE_NUMBER_STRIDE;
    if (covered_len > page_len) {
        return 0U;
    }
    *out_usa_off = usa_off;
    *out_usa_cnt = usa_cnt;
    return 1U;
}

WASM_EXPORT uint32_t lfs_verify_usa(const uint8_t *page, uint32_t page_len) {
    uint32_t usa_off = 0U;
    uint32_t usa_cnt = 0U;
    uint16_t seq_num;
    uint32_t i;

    if (!validate_usa_bounds(page, page_len, &usa_off, &usa_cnt)) {
        return 0U;
    }
    seq_num = read_u16_le(page + usa_off);
    for (i = 1U; i < usa_cnt; i++) {
        uint32_t tail_off = (i * SEQUENCE_NUMBER_STRIDE) - 2U;
        if (read_u16_le(page + tail_off) != seq_num) {
            return 0U;
        }
    }
    return 1U;
}

WASM_EXPORT uint32_t lfs_apply_usa_fixup(uint8_t *page, uint32_t page_len) {
    uint32_t usa_off = 0U;
    uint32_t usa_cnt = 0U;
    uint16_t seq_num;
    uint32_t i;

    if (!validate_usa_bounds(page, page_len, &usa_off, &usa_cnt)) {
        return 0U;
    }
    seq_num = read_u16_le(page + usa_off);
    for (i = 1U; i < usa_cnt; i++) {
        uint32_t tail_off = (i * SEQUENCE_NUMBER_STRIDE) - 2U;
        if (read_u16_le(page + tail_off) != seq_num) {
            return 0U;
        }
    }
    for (i = 1U; i < usa_cnt; i++) {
        uint32_t tail_off = (i * SEQUENCE_NUMBER_STRIDE) - 2U;
        uint16_t saved = read_u16_le(page + usa_off + (i * 2U));
        write_u16_le(page + tail_off, saved);
    }
    return 1U;
}

WASM_EXPORT uint32_t lfs_build_usa_fixup(uint8_t *page, uint32_t page_len, uint32_t seq_num) {
    uint32_t usa_off = 0U;
    uint32_t usa_cnt = 0U;
    uint16_t usn = (uint16_t)(seq_num & 0xFFFFU);
    uint32_t i;

    if (!validate_usa_bounds(page, page_len, &usa_off, &usa_cnt)) {
        return 0U;
    }
    write_u16_le(page + usa_off, usn);
    for (i = 1U; i < usa_cnt; i++) {
        uint32_t tail_off = (i * SEQUENCE_NUMBER_STRIDE) - 2U;
        uint16_t orig = read_u16_le(page + tail_off);
        write_u16_le(page + usa_off + (i * 2U), orig);
        write_u16_le(page + tail_off, usn);
    }
    return 1U;
}

/* ---- LSN split / comparison helpers (base/fs/lfs/lfsprocs.h, lsnsup.c) ---- */

WASM_EXPORT int32_t lfs_compare_lsn(uint32_t a_lo, uint32_t a_hi, uint32_t b_lo, uint32_t b_hi) {
    if (a_hi < b_hi) {
        return -1;
    }
    if (a_hi > b_hi) {
        return 1;
    }
    if (a_lo < b_lo) {
        return -1;
    }
    if (a_lo > b_lo) {
        return 1;
    }
    return 0;
}

WASM_EXPORT uint32_t lfs_is_zero_lsn(uint32_t lo, uint32_t hi) {
    return (lo == 0U && hi == 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t lfs_compute_file_data_bits(uint32_t seq_bits) {
    if (seq_bits == 0U || seq_bits >= 64U) {
        return 0U;
    }
    return 64U - seq_bits;
}

WASM_EXPORT uint32_t lfs_lsn_to_seq_number_low(uint32_t lo, uint32_t hi, uint32_t file_data_bits) {
    /* LfsLsnToSeqNumber: (LSN >> FileDataBits) using pure 32-bit shifts. */
    if (file_data_bits == 0U) {
        return lo;
    }
    if (file_data_bits < 32U) {
        return (lo >> file_data_bits) | (hi << (32U - file_data_bits));
    }
    if (file_data_bits == 32U) {
        return hi;
    }
    if (file_data_bits < 64U) {
        return hi >> (file_data_bits - 32U);
    }
    return 0U;
}

WASM_EXPORT uint32_t lfs_lsn_to_file_offset_low(uint32_t lo, uint32_t seq_bits) {
    /* LfsLsnToFileOffset low 32 bits: ((LSN << seq_bits) >> (seq_bits - 3)). */
    if (seq_bits < 3U || seq_bits >= 64U) {
        return 0U;
    }
    if (seq_bits <= 32U) {
        uint32_t keep = 32U - seq_bits;
        if (keep == 32U) {
            return lo << 3;
        }
        return (lo & ((1U << keep) - 1U)) << 3;
    }
    return lo << 3;
}

WASM_EXPORT uint32_t lfs_lsn_to_page_offset(uint32_t lo, uint32_t log_page_mask) {
    /* LfsLsnToPageOffset macro from base/fs/lfs/lfsprocs.h */
    return (lo << 3) & log_page_mask;
}

WASM_EXPORT uint32_t lfs_is_lsn_in_range(uint32_t lo, uint32_t hi,
                                         uint32_t oldest_lo, uint32_t oldest_hi,
                                         uint32_t curr_lo, uint32_t curr_hi) {
    /* LfsIsLsnInFile macro from base/fs/lfs/lfsprocs.h */
    if (lfs_compare_lsn(lo, hi, oldest_lo, oldest_hi) < 0) {
        return 0U;
    }
    if (lfs_compare_lsn(lo, hi, curr_lo, curr_hi) > 0) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t lfs_lsn_final_offset_low(uint32_t lsn_offset_lo,
                                              uint32_t data_len,
                                              uint32_t page_size,
                                              uint32_t page_data_offset,
                                              uint32_t record_hdr_len,
                                              uint32_t file_size_lo) {
    /* Port of LfsLsnFinalOffset (base/fs/lfs/lsnsup.c) for 32-bit file offsets. */
    uint32_t page_mask;
    uint32_t page_base;
    uint32_t page_off;
    uint32_t remaining;
    uint32_t page_data_size;
    uint32_t total_len;
    uint32_t start_off;

    if (!is_power_of_two(page_size) || page_size < SEQUENCE_NUMBER_STRIDE) {
        return 0U;
    }
    if (page_data_offset >= page_size || file_size_lo < (page_size * 4U)) {
        return 0U;
    }
    page_mask = page_size - 1U;
    page_base = lsn_offset_lo & (~page_mask);
    page_off = lsn_offset_lo & page_mask;
    remaining = page_size - page_off;
    start_off = (page_off > 0U) ? (page_off - 1U) : 0U;
    total_len = data_len + record_hdr_len;
    if (total_len < data_len) {
        return 0U;
    }

    if (total_len > remaining) {
        total_len -= remaining;
        page_data_size = page_size - page_data_offset;
        start_off = (page_data_offset > 0U) ? (page_data_offset - 1U) : 0U;

        while (1) {
            page_base += page_size;
            if (page_base >= file_size_lo) {
                page_base = page_size * 2U; /* skip the two restart pages */
            }
            if (total_len <= page_data_size) {
                break;
            }
            total_len -= page_data_size;
        }
    }

    return page_base + total_len + start_off;
}

/* ---- Restart page and restart area validation ---- */

WASM_EXPORT uint32_t lfs_validate_restart_page_header(const uint8_t *page,
                                                      uint32_t page_len,
                                                      uint32_t file_offset_lo) {
    uint32_t sig_class;
    uint32_t sys_page_size;
    uint32_t log_page_size;
    uint32_t restart_off;
    int16_t minor_ver;
    int16_t major_ver;
    uint32_t flags = 0U;
    uint32_t usa_off = 0U;
    uint32_t usa_cnt = 0U;

    if (page == NULL || page_len < LFS_RESTART_PAGE_HEADER_SIZE) {
        return 0U;
    }
    sig_class = lfs_classify_page_signature(page, page_len);
    if (sig_class == LFS_PAGE_CLASS_CHKD) {
        flags |= LFS_RSTR_CHKD;
    } else if (sig_class != LFS_PAGE_CLASS_RSTR) {
        return 0U;
    }

    /* Field offsets in LFS_RESTART_PAGE_HEADER (base/fs/lfs/lfsdisk.h) */
    sys_page_size = read_u32_le(page + 16U);
    log_page_size = read_u32_le(page + 20U);
    restart_off = (uint32_t)read_u16_le(page + 24U);
    minor_ver = read_i16_le(page + 26U);
    major_ver = read_i16_le(page + 28U);

    if (sys_page_size < SEQUENCE_NUMBER_STRIDE || log_page_size < SEQUENCE_NUMBER_STRIDE) {
        return 0U;
    }
    if (!is_power_of_two(sys_page_size) || !is_power_of_two(log_page_size)) {
        return 0U;
    }
    if (file_offset_lo != 0U && file_offset_lo != sys_page_size) {
        return 0U;
    }
    if (page_len < SEQUENCE_NUMBER_STRIDE) {
        return 0U;
    }
    if (!validate_usa_bounds(page, page_len, &usa_off, &usa_cnt)) {
        return 0U;
    }
    if (restart_off < (usa_off + (usa_cnt * 2U)) || (restart_off & 7U) != 0U || restart_off >= log_page_size) {
        return 0U;
    }
    if (major_ver == 1 && minor_ver == 1) {
        flags |= LFS_RSTR_PACKED;
    } else if (!(major_ver == 1 && minor_ver == 0) && !(major_ver == 0 && minor_ver == 0)) {
        return 0U;
    }

    flags |= LFS_RSTR_OK;
    if (lfs_verify_usa(page, page_len)) {
        flags |= LFS_RSTR_USA_OK;
    }
    return flags;
}

WASM_EXPORT uint32_t lfs_validate_restart_area(const uint8_t *page, uint32_t page_len) {
    uint32_t rstr_flags;
    uint32_t restart_off;
    uint32_t log_page_size;
    const uint8_t *ra;
    uint32_t log_clients;
    uint32_t seq_bits;
    uint32_t ra_len;
    uint32_t client_arr_off;
    uint32_t rec_hdr_len;
    uint32_t page_data_off;
    uint32_t needed_clients_end;

    rstr_flags = lfs_validate_restart_page_header(page, page_len, 0U);
    if ((rstr_flags & LFS_RSTR_OK) == 0U) {
        return 0U;
    }
    log_page_size = read_u32_le(page + 20U);
    restart_off = (uint32_t)read_u16_le(page + 24U);
    if (restart_off + LFS_OLD_RESTART_AREA_MIN_SIZE > page_len) {
        return 0U;
    }

    ra = page + restart_off;
    /* LFS_RESTART_AREA offsets (base/fs/lfs/lfsdisk.h) */
    log_clients = (uint32_t)read_u16_le(ra + 8U);
    seq_bits = read_u32_le(ra + 16U);
    ra_len = (uint32_t)read_u16_le(ra + 20U);
    client_arr_off = (uint32_t)read_u16_le(ra + 22U);
    rec_hdr_len = (uint32_t)read_u16_le(ra + 36U);
    page_data_off = (uint32_t)read_u16_le(ra + 38U);

    if (log_clients < MINIMUM_LFS_CLIENTS) {
        return 0U;
    }
    if (seq_bits == 0U || seq_bits >= 64U) {
        return 0U;
    }
    if (ra_len < LFS_OLD_RESTART_AREA_MIN_SIZE || (restart_off + ra_len) > page_len || (restart_off + ra_len) > log_page_size) {
        return 0U;
    }
    if ((client_arr_off & 7U) != 0U || client_arr_off < LFS_OLD_RESTART_AREA_MIN_SIZE) {
        return 0U;
    }
    needed_clients_end = client_arr_off + (log_clients * LFS_CLIENT_RECORD_SIZE);
    if (needed_clients_end > ra_len) {
        return 0U;
    }
    if (rec_hdr_len < LFS_RECORD_HEADER_SIZE || (rec_hdr_len & 7U) != 0U) {
        return 0U;
    }
    if (page_data_off >= log_page_size || (page_data_off & 7U) != 0U) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t lfs_find_oldest_client_lsn(const uint8_t *page, uint32_t page_len,
                                                uint32_t base_lo, uint32_t base_hi) {
    /* Port of LfsFindOldestClientLsn (base/fs/lfs/rstrtsup.c). Returns active client count. */
    uint32_t restart_off;
    const uint8_t *ra;
    uint32_t log_clients;
    uint32_t next_client;
    uint32_t client_arr_off;
    uint32_t visited = 0U;

    g_oldest_lsn_lo = base_lo;
    g_oldest_lsn_hi = base_hi;

    if (!lfs_validate_restart_area(page, page_len)) {
        return 0U;
    }
    restart_off = (uint32_t)read_u16_le(page + 24U);
    ra = page + restart_off;
    log_clients = (uint32_t)read_u16_le(ra + 8U);
    next_client = (uint32_t)read_u16_le(ra + 12U); /* ClientInUseList */
    client_arr_off = (uint32_t)read_u16_le(ra + 22U);

    while (next_client != LFS_NO_CLIENT && visited < log_clients) {
        const uint8_t *c;
        uint32_t c_lo;
        uint32_t c_hi;

        if (next_client >= log_clients) {
            break;
        }
        c = ra + client_arr_off + (next_client * LFS_CLIENT_RECORD_SIZE);
        c_lo = read_u32_le(c);
        c_hi = read_u32_le(c + 4U);
        if (c_lo != 0U || c_hi != 0U) {
            if (lfs_compare_lsn(c_lo, c_hi, g_oldest_lsn_lo, g_oldest_lsn_hi) < 0) {
                g_oldest_lsn_lo = c_lo;
                g_oldest_lsn_hi = c_hi;
            }
        }
        next_client = (uint32_t)read_u16_le(c + 18U); /* NextClient */
        visited++;
    }
    return visited;
}

/* ---- Record page and log record header validation ---- */

WASM_EXPORT uint32_t lfs_validate_record_page_header(const uint8_t *page,
                                                     uint32_t page_len,
                                                     uint32_t is_packed) {
    uint32_t page_flags;
    uint32_t page_count;
    uint32_t page_pos;
    uint32_t next_rec_off;
    uint32_t hdr_min;

    if (page == NULL || page_len < SEQUENCE_NUMBER_STRIDE) {
        return 0U;
    }
    if (read_u32_le(page) != LFS_SIGNATURE_RECORD_PAGE_ULONG) {
        return 0U;
    }
    if (!lfs_verify_usa(page, page_len)) {
        return 0U;
    }
    /* LFS_RECORD_PAGE_HEADER offsets (base/fs/lfs/lfsdisk.h) */
    page_flags = read_u32_le(page + 16U);
    page_count = (uint32_t)read_u16_le(page + 20U);
    page_pos = (uint32_t)read_u16_le(page + 22U);
    next_rec_off = (uint32_t)read_u16_le(page + 24U);
    hdr_min = is_packed ? LFS_PACKED_RECORD_PAGE_HDR_SIZE : LFS_UNPACKED_RECORD_PAGE_HDR_SIZE;

    if ((page_flags & ~LOG_PAGE_LOG_RECORD_END) != 0U) {
        return 0U;
    }
    if (page_count != 0U && (page_pos == 0U || page_pos > page_count)) {
        return 0U;
    }
    if (next_rec_off < hdr_min || next_rec_off > page_len || (next_rec_off & 7U) != 0U) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t lfs_validate_record_header(const uint8_t *hdr,
                                                uint32_t hdr_len,
                                                uint32_t log_page_size) {
    uint32_t this_lo;
    uint32_t this_hi;
    uint32_t data_len;
    uint32_t rec_type;
    uint32_t flags;

    if (hdr == NULL || hdr_len < LFS_RECORD_HEADER_SIZE) {
        return 0U;
    }
    /* LFS_RECORD_HEADER offsets (base/fs/lfs/lfsdisk.h) */
    this_lo = read_u32_le(hdr + 0U);
    this_hi = read_u32_le(hdr + 4U);
    data_len = read_u32_le(hdr + 24U);
    rec_type = read_u32_le(hdr + 32U);
    flags = (uint32_t)read_u16_le(hdr + 40U);

    if (this_lo == 0U && this_hi == 0U) {
        return 0U;
    }
    if (rec_type != LFS_RECORD_TYPE_CLIENT_RECORD &&
        rec_type != LFS_RECORD_TYPE_CLIENT_RESTART) {
        return 0U;
    }
    if ((flags & ~LOG_RECORD_MULTI_PAGE) != 0U) {
        return 0U;
    }
    if ((flags & LOG_RECORD_MULTI_PAGE) == 0U && log_page_size != 0U && data_len > log_page_size) {
        return 0U;
    }
    return 1U;
}

/* ---- LBCB flush state & stats pool (base/fs/lfs/lfsstruc.h) ---- */

WASM_EXPORT void lfs_lbcb_reset(void) {
    zero_bytes((uint8_t *)g_lbcbs, (uint32_t)sizeof(g_lbcbs));
    g_lbcb_flush_count = 0U;
    g_lbcb_bytes_written = 0U;
}

WASM_EXPORT uint32_t lfs_lbcb_alloc(uint32_t file_offset_lo,
                                    uint32_t length,
                                    uint32_t seq_lo,
                                    uint32_t page_flags,
                                    uint32_t lbcb_flags) {
    uint32_t i;
    for (i = 0U; i < LFS_MAX_LBCBS; i++) {
        if (g_lbcbs[i].active == 0U) {
            g_lbcbs[i].node_type_code = (uint16_t)LFS_NTC_LBCB;
            g_lbcbs[i].node_byte_size = (uint16_t)sizeof(LFS_LBCB_SLOT);
            g_lbcbs[i].file_offset_lo = file_offset_lo;
            g_lbcbs[i].length = length;
            g_lbcbs[i].seq_lo = seq_lo;
            g_lbcbs[i].buffer_offset = 0U;
            g_lbcbs[i].last_lsn_lo = 0U;
            g_lbcbs[i].last_lsn_hi = 0U;
            g_lbcbs[i].page_flags = page_flags;
            g_lbcbs[i].lbcb_flags = lbcb_flags | LBCB_ON_ACTIVE_QUEUE;
            g_lbcbs[i].active = 1U;
            return i;
        }
    }
    return 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t lfs_lbcb_append_record(uint32_t slot,
                                            uint32_t data_len,
                                            uint32_t lsn_lo,
                                            uint32_t lsn_hi,
                                            uint32_t is_end) {
    uint32_t aligned;
    if (slot >= LFS_MAX_LBCBS || g_lbcbs[slot].active == 0U) {
        return 0U;
    }
    aligned = (data_len + LFS_RECORD_HEADER_SIZE + 7U) & (~7U);
    if (g_lbcbs[slot].length != 0U && g_lbcbs[slot].buffer_offset + aligned > g_lbcbs[slot].length) {
        return 0U;
    }
    g_lbcbs[slot].buffer_offset += aligned;
    g_lbcbs[slot].last_lsn_lo = lsn_lo;
    g_lbcbs[slot].last_lsn_hi = lsn_hi;
    g_lbcbs[slot].lbcb_flags |= LBCB_NOT_EMPTY;
    if (is_end != 0U) {
        g_lbcbs[slot].page_flags |= LOG_PAGE_LOG_RECORD_END;
    }
    return 1U;
}

WASM_EXPORT uint32_t lfs_lbcb_mark_flushed(uint32_t slot) {
    if (slot >= LFS_MAX_LBCBS || g_lbcbs[slot].active == 0U) {
        return 0U;
    }
    g_lbcbs[slot].lbcb_flags &= ~(LBCB_ON_ACTIVE_QUEUE | LBCB_FLUSH_COPY);
    g_lbcb_flush_count++;
    g_lbcb_bytes_written += g_lbcbs[slot].buffer_offset;
    return 1U;
}

WASM_EXPORT uint32_t lfs_lbcb_get_stats(uint32_t stat_id) {
    uint32_t i;
    uint32_t count = 0U;

    if (stat_id == 5U) {
        return g_lbcb_flush_count;
    }
    if (stat_id == 6U) {
        return g_lbcb_bytes_written;
    }
    for (i = 0U; i < LFS_MAX_LBCBS; i++) {
        if (g_lbcbs[i].active == 0U) {
            continue;
        }
        if (stat_id == 0U) {
            count++;
        } else if (stat_id == 1U && (g_lbcbs[i].lbcb_flags & LBCB_ON_ACTIVE_QUEUE) != 0U) {
            count++;
        } else if (stat_id == 2U && (g_lbcbs[i].lbcb_flags & LBCB_NOT_EMPTY) != 0U) {
            count++;
        } else if (stat_id == 3U && (g_lbcbs[i].lbcb_flags & LBCB_RESTART_LBCB) != 0U) {
            count++;
        } else if (stat_id == 4U && (g_lbcbs[i].lbcb_flags & LBCB_LOG_WRAPPED) != 0U) {
            count++;
        }
    }
    return count;
}
