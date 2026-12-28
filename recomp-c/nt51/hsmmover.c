/*
 * Standalone freestanding C -> WASM port of NT 5.1 HSM Data Mover (hsmmover)
 * MTF block/stream header helpers, date/time packing, soft filemark table,
 * and transfer session/dataset state machine.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/hsm/mover/server/mtf_api.h
 *   base/fs/hsm/mover/server/mtf_api.c
 *   base/fs/hsm/mover/server/mtfsessn.h
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* MTF error codes (mtf_api.h) */
#define MTF_ERROR_NONE              0u
#define MTF_ERROR_BUFFER_TOO_SMALL  1000u
#define MTF_NO_STREAMS              1001u
#define MTF_OUT_OF_MEMORY           1002u

/* Verification error codes (local to validator helpers) */
#define MTF_ERR_BAD_SIZE            2001u
#define MTF_ERR_ZERO_TYPE           2002u
#define MTF_ERR_UNKNOWN_TYPE        2003u
#define MTF_ERR_BAD_OFFSET          2004u
#define MTF_ERR_BAD_CHECKSUM        2005u
#define MTF_ERR_BAD_PARAM           2006u
#define MTF_ERR_BAD_STATE           2007u

/* MTF format constants (mtf_api.h) */
#define MTF_DEFAULT_ALIGNMENT_FACTOR 1024u
#define MTF_MAX_ALIGNMENT_FACTOR     65536u
#define MTF_MIN_BLOCK_SIZE           512u
#define MTF_FORMAT_VER_MAJOR         1u
#define MTF_FORMAT_VER_MINOR         0u
#define MTF_PW_ENCRYPT_NONE          0u
#define MTF_DATA_ENCRYPT_NONE        0u
#define MTF_ECC_NONE                 0u
#define MTF_COMPRESS_NONE            0u
#define MTF_LOCAL_TZ                 127u
#define MTF_STRING_NONE              0u
#define MTF_STRING_ANSI_STR          1u
#define MTF_STRING_UNICODE_STR       2u
#define MTF_OSID_NT                  14u
#define MTF_OSID_DOS                 24u

/* Remote Storage vendor / version constants (mtfsessn.h) */
#define REMOTE_STORAGE_WIN2K_MTF_VENDOR_ID    0x1300u
#define REMOTE_STORAGE_MTF_VENDOR_ID          0x1515u
#define REMOTE_STORAGE_MTF_SOFTWARE_VERSION_MJ 1u
#define REMOTE_STORAGE_MTF_SOFTWARE_VERSION_MN 0u

/* MTFSessionType enum (mtfsessn.h) */
#define MTF_SESSION_TYPE_TRANSFER     0u
#define MTF_SESSION_TYPE_COPY         1u
#define MTF_SESSION_TYPE_NORMAL       2u
#define MTF_SESSION_TYPE_DIFFERENTIAL 3u
#define MTF_SESSION_TYPE_INCREMENTAL  4u
#define MTF_SESSION_TYPE_DAILY        5u
#define MTF_SESSION_TYPE_MAX          5u

/* Wire-format header sizes from packed structs in mtf_api.c / mtf_api.h */
#define MTF_DBLK_HDR_SIZE    52u
#define MTF_STREAM_HDR_SIZE  22u
#define MTF_SFMB_FIXED_SIZE  8u   /* uNumberOfFilemarkEntries + uFilemarkEntriesUsed */
#define MTF_DATE_TIME_SIZE   5u

/* Block type IDs (indices for hsmmover_build_dblk_hdr) */
#define MTF_BLK_TAPE  1u
#define MTF_BLK_VOLB  2u
#define MTF_BLK_SSET  3u
#define MTF_BLK_ESET  4u
#define MTF_BLK_EOTM  5u
#define MTF_BLK_DIRB  6u
#define MTF_BLK_FILE  7u
#define MTF_BLK_CFIL  8u
#define MTF_BLK_ESPB  9u
#define MTF_BLK_SFMB  10u

/* Stream type IDs (indices for hsmmover_build_stream_hdr) */
#define MTF_STR_STAN  1u
#define MTF_STR_PNAM  2u
#define MTF_STR_FNAM  3u
#define MTF_STR_CSUM  4u
#define MTF_STR_CRPT  5u
#define MTF_STR_SPAD  6u
#define MTF_STR_SPAR  7u
#define MTF_STR_TSMP  8u
#define MTF_STR_TFDD  9u
#define MTF_STR_MAP2  10u
#define MTF_STR_FDD2  11u
#define MTF_STR_ADAT  12u
#define MTF_STR_NTEA  13u
#define MTF_STR_NACL  14u
#define MTF_STR_NTED  15u
#define MTF_STR_NTQU  16u
#define MTF_STR_NTPR  17u
#define MTF_STR_NTRP  18u
#define MTF_STR_NTOI  19u

/* Common block header attributes (mtf_api.h) */
#define MTF_CONTINUATION        0x00000001u
#define MTF_COMPRESSION         0x00000004u
#define MTF_EOS_AT_EOM          0x00000008u
#define MTF_VAR_BLKS            0x00000010u
#define MTF_SESSION             0x00000020u
#define MTF_SM_EXISTS           0x00010000u
#define MTF_FDD_ALLOWED         0x00020000u
#define MTF_SM_ALT_OVERWRITE    0x00040000u
#define MTF_FDD_ALT_PART        0x00080000u
#define MTF_SM_ALT_APPEND       0x00200000u
#define MTF_FDD_EXISTS          0x00010000u
#define MTF_ENCRYPTION          0x00020000u
#define MTF_FDD_ABORTED         0x00010000u
#define MTF_END_OF_FAMILY       0x00020000u
#define MTF_ABORTED_SET         0x00040000u
#define MTF_SET_VERIFIED        0x00080000u
#define MTF_NO_ESET_PBA         0x00010000u
#define MTF_INVALID_ESET_PBA    0x00020000u

/* Transfer state machine values */
#define MOVER_STATE_IDLE      0u
#define MOVER_STATE_SESSION   1u
#define MOVER_STATE_TRANSFER  2u
#define MOVER_STATE_COMPLETE  3u
#define MOVER_STATE_ERROR     4u

/* Static capacities (keep well inside WASM linear memory, zero heap) */
#define MOVER_IO_BUF_SIZE     8192u
#define MOVER_MAX_SFMB        64u
#define MOVER_MAX_DATASETS    16u

/* Stat selector IDs for hsmmover_get_stat */
#define STAT_HEADERS_BUILT     0u
#define STAT_HEADERS_VERIFIED  1u
#define STAT_VERIFY_FAILURES   2u
#define STAT_STREAMS_BUILT     3u
#define STAT_STREAMS_VERIFIED  4u
#define STAT_SESSIONS_STARTED  5u
#define STAT_SESSIONS_ENDED    6u
#define STAT_DIRS_ADDED        7u
#define STAT_FILES_ADDED       8u
#define STAT_BYTES_LO          9u
#define STAT_BYTES_HI          10u
#define STAT_PAD_BYTES         11u
#define STAT_SFMB_INSERTS      12u
#define STAT_CURRENT_BLOCK_ID  13u
#define STAT_CURRENT_FLA_LO    14u
#define STAT_CURRENT_FLA_HI    15u
#define STAT_TRANSFER_STATE    16u
#define STAT_TRANSFER_REM_LO   17u
#define STAT_TRANSFER_REM_HI   18u

typedef struct {
    uint32_t dataset_number;
    uint32_t session_type;
    uint32_t pba_start;
    uint32_t pba_end;
    uint32_t file_count;
    uint32_t dir_count;
    uint32_t corrupt_files;
    uint32_t bytes_lo;
    uint32_t bytes_hi;
    uint32_t flags;
} mover_dataset_t;

/* Static storage (zero 64 KiB stack pressure) */
static uint8_t  g_io_buf[MOVER_IO_BUF_SIZE];
static uint32_t g_alignment_factor;
static uint32_t g_block_size;

/* Soft filemark table matching MTF_DBLK_SFMB_INFO (mtf_api.h / mtf_api.c) */
static uint32_t g_sfmb_capacity;
static uint32_t g_sfmb_used;
static uint32_t g_sfmb_entries[MOVER_MAX_SFMB];

/* Session state matching CMTFSession (mtfsessn.h) */
static uint32_t g_state;
static uint32_t g_current_block_id;
static uint32_t g_directory_id;
static uint32_t g_file_id;
static uint32_t g_fla_lo;
static uint32_t g_fla_hi;
static uint32_t g_session_pba;
static uint32_t g_active_dataset_num;
static uint32_t g_active_session_type;
static uint32_t g_active_files;
static uint32_t g_active_dirs;
static uint32_t g_active_bytes_lo;
static uint32_t g_active_bytes_hi;

/* Active file transfer chunk state */
static uint32_t g_xfer_total_lo;
static uint32_t g_xfer_total_hi;
static uint32_t g_xfer_done_lo;
static uint32_t g_xfer_done_hi;
static uint32_t g_xfer_chunk_size;
static uint32_t g_xfer_align_accum;

/* Dataset history ring */
static mover_dataset_t g_datasets[MOVER_MAX_DATASETS];
static uint32_t g_dataset_count;

/* Counters / telemetry */
static uint32_t g_stat_headers_built;
static uint32_t g_stat_headers_verified;
static uint32_t g_stat_verify_failures;
static uint32_t g_stat_streams_built;
static uint32_t g_stat_streams_verified;
static uint32_t g_stat_sessions_started;
static uint32_t g_stat_sessions_ended;
static uint32_t g_stat_dirs_added;
static uint32_t g_stat_files_added;
static uint32_t g_stat_total_bytes_lo;
static uint32_t g_stat_total_bytes_hi;
static uint32_t g_stat_pad_bytes;
static uint32_t g_stat_sfmb_inserts;

/* Byte-level helpers (avoid libc memset/memcpy emission) */
static void zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

static uint16_t read_u16_le(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static void write_u16_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static uint32_t read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static void add_u64_split(uint32_t *lo, uint32_t *hi, uint32_t add_lo, uint32_t add_hi) {
    uint32_t new_lo = *lo + add_lo;
    uint32_t carry = (new_lo < *lo) ? 1u : 0u;
    *lo = new_lo;
    *hi = *hi + add_hi + carry;
}

static void sub_u64_split(uint32_t *lo, uint32_t *hi, uint32_t sub_lo, uint32_t sub_hi) {
    uint32_t borrow = (*lo < sub_lo) ? 1u : 0u;
    *lo = *lo - sub_lo;
    *hi = *hi - sub_hi - borrow;
}

/* Matches Align() in base/fs/hsm/mover/server/mtf_api.c */
static uint32_t align_up_internal(uint32_t size, uint32_t alignment) {
    uint32_t rem;
    if (alignment == 0u) {
        return size;
    }
    rem = size % alignment;
    if (rem != 0u) {
        return (size - rem) + alignment;
    }
    return size;
}

/* Matches CalcChecksum() in mtf_api.c: 16-bit XOR sum over LE16 words */
static uint16_t calc_checksum16_internal(const uint8_t *buf, uint32_t word_count) {
    uint16_t acc = 0u;
    uint32_t i;
    for (i = 0u; i < word_count; i++) {
        acc ^= read_u16_le(buf + (i * 2u));
    }
    return acc;
}

/* Matches CalcChecksumOfStreamData() in mtf_api.c: 32-bit XOR sum over LE32 words */
static uint32_t calc_checksum32_internal(const uint8_t *buf, uint32_t dword_count) {
    uint32_t acc = 0u;
    uint32_t i;
    for (i = 0u; i < dword_count; i++) {
        acc ^= read_u32_le(buf + (i * 4u));
    }
    return acc;
}

static int get_block_fourcc(uint32_t block_type_id, uint8_t out[4]) {
    switch (block_type_id) {
        case MTF_BLK_TAPE: out[0] = 'T'; out[1] = 'A'; out[2] = 'P'; out[3] = 'E'; return 1;
        case MTF_BLK_VOLB: out[0] = 'V'; out[1] = 'O'; out[2] = 'L'; out[3] = 'B'; return 1;
        case MTF_BLK_SSET: out[0] = 'S'; out[1] = 'S'; out[2] = 'E'; out[3] = 'T'; return 1;
        case MTF_BLK_ESET: out[0] = 'E'; out[1] = 'S'; out[2] = 'E'; out[3] = 'T'; return 1;
        case MTF_BLK_EOTM: out[0] = 'E'; out[1] = 'O'; out[2] = 'T'; out[3] = 'M'; return 1;
        case MTF_BLK_DIRB: out[0] = 'D'; out[1] = 'I'; out[2] = 'R'; out[3] = 'B'; return 1;
        case MTF_BLK_FILE: out[0] = 'F'; out[1] = 'I'; out[2] = 'L'; out[3] = 'E'; return 1;
        case MTF_BLK_CFIL: out[0] = 'C'; out[1] = 'F'; out[2] = 'I'; out[3] = 'L'; return 1;
        case MTF_BLK_ESPB: out[0] = 'E'; out[1] = 'S'; out[2] = 'P'; out[3] = 'B'; return 1;
        case MTF_BLK_SFMB: out[0] = 'S'; out[1] = 'F'; out[2] = 'M'; out[3] = 'B'; return 1;
        default: return 0;
    }
}

static uint32_t match_block_fourcc(const uint8_t b[4]) {
    if (b[0] == 'T' && b[1] == 'A' && b[2] == 'P' && b[3] == 'E') return MTF_BLK_TAPE;
    if (b[0] == 'V' && b[1] == 'O' && b[2] == 'L' && b[3] == 'B') return MTF_BLK_VOLB;
    if (b[0] == 'S' && b[1] == 'S' && b[2] == 'E' && b[3] == 'T') return MTF_BLK_SSET;
    if (b[0] == 'E' && b[1] == 'S' && b[2] == 'E' && b[3] == 'T') return MTF_BLK_ESET;
    if (b[0] == 'E' && b[1] == 'O' && b[2] == 'T' && b[3] == 'M') return MTF_BLK_EOTM;
    if (b[0] == 'D' && b[1] == 'I' && b[2] == 'R' && b[3] == 'B') return MTF_BLK_DIRB;
    if (b[0] == 'F' && b[1] == 'I' && b[2] == 'L' && b[3] == 'E') return MTF_BLK_FILE;
    if (b[0] == 'C' && b[1] == 'F' && b[2] == 'I' && b[3] == 'L') return MTF_BLK_CFIL;
    if (b[0] == 'E' && b[1] == 'S' && b[2] == 'P' && b[3] == 'B') return MTF_BLK_ESPB;
    if (b[0] == 'S' && b[1] == 'F' && b[2] == 'M' && b[3] == 'B') return MTF_BLK_SFMB;
    return 0u;
}

static int get_stream_fourcc(uint32_t stream_type_id, uint8_t out[4]) {
    switch (stream_type_id) {
        case MTF_STR_STAN: out[0] = 'S'; out[1] = 'T'; out[2] = 'A'; out[3] = 'N'; return 1;
        case MTF_STR_PNAM: out[0] = 'P'; out[1] = 'N'; out[2] = 'A'; out[3] = 'M'; return 1;
        case MTF_STR_FNAM: out[0] = 'F'; out[1] = 'N'; out[2] = 'A'; out[3] = 'M'; return 1;
        case MTF_STR_CSUM: out[0] = 'C'; out[1] = 'S'; out[2] = 'U'; out[3] = 'M'; return 1;
        case MTF_STR_CRPT: out[0] = 'C'; out[1] = 'R'; out[2] = 'P'; out[3] = 'T'; return 1;
        case MTF_STR_SPAD: out[0] = 'S'; out[1] = 'P'; out[2] = 'A'; out[3] = 'D'; return 1;
        case MTF_STR_SPAR: out[0] = 'S'; out[1] = 'P'; out[2] = 'A'; out[3] = 'R'; return 1;
        case MTF_STR_TSMP: out[0] = 'T'; out[1] = 'S'; out[2] = 'M'; out[3] = 'P'; return 1;
        case MTF_STR_TFDD: out[0] = 'T'; out[1] = 'F'; out[2] = 'D'; out[3] = 'D'; return 1;
        case MTF_STR_MAP2: out[0] = 'M'; out[1] = 'A'; out[2] = 'P'; out[3] = '2'; return 1;
        case MTF_STR_FDD2: out[0] = 'F'; out[1] = 'D'; out[2] = 'D'; out[3] = '2'; return 1;
        case MTF_STR_ADAT: out[0] = 'A'; out[1] = 'D'; out[2] = 'A'; out[3] = 'T'; return 1;
        case MTF_STR_NTEA: out[0] = 'N'; out[1] = 'T'; out[2] = 'E'; out[3] = 'A'; return 1;
        case MTF_STR_NACL: out[0] = 'N'; out[1] = 'A'; out[2] = 'C'; out[3] = 'L'; return 1;
        case MTF_STR_NTED: out[0] = 'N'; out[1] = 'T'; out[2] = 'E'; out[3] = 'D'; return 1;
        case MTF_STR_NTQU: out[0] = 'N'; out[1] = 'T'; out[2] = 'Q'; out[3] = 'U'; return 1;
        case MTF_STR_NTPR: out[0] = 'N'; out[1] = 'T'; out[2] = 'P'; out[3] = 'R'; return 1;
        case MTF_STR_NTRP: out[0] = 'N'; out[1] = 'T'; out[2] = 'R'; out[3] = 'P'; return 1;
        case MTF_STR_NTOI: out[0] = 'N'; out[1] = 'T'; out[2] = 'O'; out[3] = 'I'; return 1;
        default: return 0;
    }
}

static uint32_t match_stream_fourcc(const uint8_t b[4]) {
    if (b[0] == 'S' && b[1] == 'T' && b[2] == 'A' && b[3] == 'N') return MTF_STR_STAN;
    if (b[0] == 'P' && b[1] == 'N' && b[2] == 'A' && b[3] == 'M') return MTF_STR_PNAM;
    if (b[0] == 'F' && b[1] == 'N' && b[2] == 'A' && b[3] == 'M') return MTF_STR_FNAM;
    if (b[0] == 'C' && b[1] == 'S' && b[2] == 'U' && b[3] == 'M') return MTF_STR_CSUM;
    if (b[0] == 'C' && b[1] == 'R' && b[2] == 'P' && b[3] == 'T') return MTF_STR_CRPT;
    if (b[0] == 'S' && b[1] == 'P' && b[2] == 'A' && b[3] == 'D') return MTF_STR_SPAD;
    if (b[0] == 'S' && b[1] == 'P' && b[2] == 'A' && b[3] == 'R') return MTF_STR_SPAR;
    if (b[0] == 'T' && b[1] == 'S' && b[2] == 'M' && b[3] == 'P') return MTF_STR_TSMP;
    if (b[0] == 'T' && b[1] == 'F' && b[2] == 'D' && b[3] == 'D') return MTF_STR_TFDD;
    if (b[0] == 'M' && b[1] == 'A' && b[2] == 'P' && b[3] == '2') return MTF_STR_MAP2;
    if (b[0] == 'F' && b[1] == 'D' && b[2] == 'D' && b[3] == '2') return MTF_STR_FDD2;
    if (b[0] == 'A' && b[1] == 'D' && b[2] == 'A' && b[3] == 'T') return MTF_STR_ADAT;
    if (b[0] == 'N' && b[1] == 'T' && b[2] == 'E' && b[3] == 'A') return MTF_STR_NTEA;
    if (b[0] == 'N' && b[1] == 'A' && b[2] == 'C' && b[3] == 'L') return MTF_STR_NACL;
    if (b[0] == 'N' && b[1] == 'T' && b[2] == 'E' && b[3] == 'D') return MTF_STR_NTED;
    if (b[0] == 'N' && b[1] == 'T' && b[2] == 'Q' && b[3] == 'U') return MTF_STR_NTQU;
    if (b[0] == 'N' && b[1] == 'T' && b[2] == 'P' && b[3] == 'R') return MTF_STR_NTPR;
    if (b[0] == 'N' && b[1] == 'T' && b[2] == 'R' && b[3] == 'P') return MTF_STR_NTRP;
    if (b[0] == 'N' && b[1] == 'T' && b[2] == 'O' && b[3] == 'I') return MTF_STR_NTOI;
    return 0u;
}

/* ============================================================================
 * Exported API
 * ========================================================================== */

WASM_EXPORT uint32_t hsmmover_get_io_buf_ptr(void) {
    return (uint32_t)(&g_io_buf[0]);
}

WASM_EXPORT uint32_t hsmmover_get_io_buf_size(void) {
    return MOVER_IO_BUF_SIZE;
}

WASM_EXPORT uint32_t hsmmover_get_vendor_id(void) {
    return REMOTE_STORAGE_MTF_VENDOR_ID;
}

WASM_EXPORT void hsmmover_reset(void) {
    uint32_t i;
    zero_bytes(g_io_buf, MOVER_IO_BUF_SIZE);
    g_alignment_factor = MTF_DEFAULT_ALIGNMENT_FACTOR;
    g_block_size = MTF_MIN_BLOCK_SIZE;

    g_sfmb_capacity = MOVER_MAX_SFMB;
    g_sfmb_used = 0u;
    for (i = 0u; i < MOVER_MAX_SFMB; i++) {
        g_sfmb_entries[i] = 0u;
    }

    g_state = MOVER_STATE_IDLE;
    g_current_block_id = 0u;
    g_directory_id = 0u;
    g_file_id = 0u;
    g_fla_lo = 0u;
    g_fla_hi = 0u;
    g_session_pba = 0u;
    g_active_dataset_num = 0u;
    g_active_session_type = 0u;
    g_active_files = 0u;
    g_active_dirs = 0u;
    g_active_bytes_lo = 0u;
    g_active_bytes_hi = 0u;

    g_xfer_total_lo = 0u;
    g_xfer_total_hi = 0u;
    g_xfer_done_lo = 0u;
    g_xfer_done_hi = 0u;
    g_xfer_chunk_size = 0u;
    g_xfer_align_accum = 0u;

    for (i = 0u; i < MOVER_MAX_DATASETS; i++) {
        zero_bytes((uint8_t *)&g_datasets[i], (uint32_t)sizeof(mover_dataset_t));
    }
    g_dataset_count = 0u;

    g_stat_headers_built = 0u;
    g_stat_headers_verified = 0u;
    g_stat_verify_failures = 0u;
    g_stat_streams_built = 0u;
    g_stat_streams_verified = 0u;
    g_stat_sessions_started = 0u;
    g_stat_sessions_ended = 0u;
    g_stat_dirs_added = 0u;
    g_stat_files_added = 0u;
    g_stat_total_bytes_lo = 0u;
    g_stat_total_bytes_hi = 0u;
    g_stat_pad_bytes = 0u;
    g_stat_sfmb_inserts = 0u;
}

WASM_EXPORT uint32_t hsmmover_set_alignment_factor(uint32_t af) {
    if (af == 0u || af > MTF_MAX_ALIGNMENT_FACTOR) {
        return MTF_ERR_BAD_PARAM;
    }
    g_alignment_factor = af;
    return MTF_ERROR_NONE;
}

WASM_EXPORT uint32_t hsmmover_get_alignment_factor(void) {
    return g_alignment_factor;
}

WASM_EXPORT uint32_t hsmmover_align_up(uint32_t size, uint32_t alignment) {
    return align_up_internal(size, alignment);
}

WASM_EXPORT uint32_t hsmmover_calc_checksum16(uint32_t offset, uint32_t word_count) {
    uint32_t byte_len = word_count * 2u;
    if (offset > MOVER_IO_BUF_SIZE || byte_len > (MOVER_IO_BUF_SIZE - offset)) {
        return 0u;
    }
    return (uint32_t)calc_checksum16_internal(g_io_buf + offset, word_count);
}

WASM_EXPORT uint32_t hsmmover_calc_checksum32(uint32_t offset, uint32_t dword_count) {
    uint32_t byte_len = dword_count * 4u;
    if (offset > MOVER_IO_BUF_SIZE || byte_len > (MOVER_IO_BUF_SIZE - offset)) {
        return 0u;
    }
    return calc_checksum32_internal(g_io_buf + offset, dword_count);
}

/*
 * Pack MTF_DATE_TIME into g_io_buf[out_off..out_off+4].
 * Layout from mtf_api.h:
 *   BYTE 0    BYTE 1    BYTE 2    BYTE 3    BYTE 4
 *   yyyyyyyy  yyyyyymm  mmdddddh  hhhhmmmm  mmssssss
 */
WASM_EXPORT uint32_t hsmmover_pack_datetime(
    uint32_t year,
    uint32_t month,
    uint32_t day,
    uint32_t hour,
    uint32_t minute,
    uint32_t second,
    uint32_t out_off
) {
    uint32_t t;
    if (out_off > MOVER_IO_BUF_SIZE || MTF_DATE_TIME_SIZE > (MOVER_IO_BUF_SIZE - out_off)) {
        return MTF_ERROR_BUFFER_TOO_SMALL;
    }
    if (year > 16383u || month > 12u || day > 31u ||
        hour > 23u || minute > 59u || second > 59u) {
        return MTF_ERR_BAD_PARAM;
    }

    zero_bytes(g_io_buf + out_off, MTF_DATE_TIME_SIZE);

    t = (year << 2) & 0xFFFFu;
    g_io_buf[out_off + 0u] = (uint8_t)((t >> 8) & 0xFFu);
    g_io_buf[out_off + 1u] = (uint8_t)(t & 0xFFu);

    t = (month << 6) & 0xFFFFu;
    g_io_buf[out_off + 1u] |= (uint8_t)((t >> 8) & 0xFFu);
    g_io_buf[out_off + 2u] = (uint8_t)(t & 0xFFu);

    t = (day << 1) & 0xFFFFu;
    g_io_buf[out_off + 2u] |= (uint8_t)(t & 0xFFu);

    t = (hour << 4) & 0xFFFFu;
    g_io_buf[out_off + 2u] |= (uint8_t)((t >> 8) & 0xFFu);
    g_io_buf[out_off + 3u] = (uint8_t)(t & 0xFFu);

    t = (minute << 6) & 0xFFFFu;
    g_io_buf[out_off + 3u] |= (uint8_t)((t >> 8) & 0xFFu);
    g_io_buf[out_off + 4u] = (uint8_t)(t & 0xFFu);

    g_io_buf[out_off + 4u] |= (uint8_t)(second & 0x3Fu);
    return MTF_ERROR_NONE;
}

/*
 * Unpack one field from MTF_DATE_TIME at g_io_buf[in_off..in_off+4].
 * field: 0=year, 1=month, 2=day, 3=hour, 4=minute, 5=second.
 */
WASM_EXPORT uint32_t hsmmover_unpack_datetime(uint32_t in_off, uint32_t field) {
    uint32_t w;
    if (in_off > MOVER_IO_BUF_SIZE || MTF_DATE_TIME_SIZE > (MOVER_IO_BUF_SIZE - in_off)) {
        return 0u;
    }
    switch (field) {
        case 0u:
            w = ((uint32_t)g_io_buf[in_off + 0u] << 8) | (uint32_t)g_io_buf[in_off + 1u];
            return (w >> 2) & 0x3FFFu;
        case 1u:
            w = ((uint32_t)g_io_buf[in_off + 1u] << 8) | (uint32_t)g_io_buf[in_off + 2u];
            return (w >> 6) & 0x0Fu;
        case 2u:
            w = ((uint32_t)g_io_buf[in_off + 1u] << 8) | (uint32_t)g_io_buf[in_off + 2u];
            return (w >> 1) & 0x1Fu;
        case 3u:
            w = ((uint32_t)g_io_buf[in_off + 2u] << 8) | (uint32_t)g_io_buf[in_off + 3u];
            return (w >> 4) & 0x1Fu;
        case 4u:
            w = ((uint32_t)g_io_buf[in_off + 3u] << 8) | (uint32_t)g_io_buf[in_off + 4u];
            return (w >> 6) & 0x3Fu;
        case 5u:
            return (uint32_t)g_io_buf[in_off + 4u] & 0x3Fu;
        default:
            return 0u;
    }
}

/*
 * Build a 52-byte MTF_DBLK_HDR at g_io_buf[out_off] matching
 * MTF_WriteDblkHdrToBuffer() in base/fs/hsm/mover/server/mtf_api.c.
 */
WASM_EXPORT uint32_t hsmmover_build_dblk_hdr(
    uint32_t out_off,
    uint32_t block_type_id,
    uint32_t block_attrs,
    uint32_t offset_to_first_stream,
    uint32_t os_id,
    uint32_t os_ver,
    uint32_t display_size_lo,
    uint32_t display_size_hi,
    uint32_t fla_lo,
    uint32_t fla_hi,
    uint32_t ctrl_block_id,
    uint32_t string_type
) {
    uint8_t *p;
    uint8_t fourcc[4];
    uint16_t csum;

    if (out_off > MOVER_IO_BUF_SIZE || MTF_DBLK_HDR_SIZE > (MOVER_IO_BUF_SIZE - out_off)) {
        return MTF_ERROR_BUFFER_TOO_SMALL;
    }
    if (!get_block_fourcc(block_type_id, fourcc)) {
        return MTF_ERR_UNKNOWN_TYPE;
    }
    if (offset_to_first_stream < MTF_DBLK_HDR_SIZE || offset_to_first_stream > 0xFFFFu) {
        return MTF_ERR_BAD_OFFSET;
    }
    if (string_type > MTF_STRING_UNICODE_STR) {
        return MTF_ERR_BAD_PARAM;
    }

    p = g_io_buf + out_off;
    zero_bytes(p, MTF_DBLK_HDR_SIZE);

    /* 00h: acBlockType[4] */
    p[0] = fourcc[0];
    p[1] = fourcc[1];
    p[2] = fourcc[2];
    p[3] = fourcc[3];
    /* 04h: uBlockAttributes */
    write_u32_le(p + 0x04u, block_attrs);
    /* 08h: uOffsetToFirstStream */
    write_u16_le(p + 0x08u, offset_to_first_stream);
    /* 0Ah: uOSID, 0Bh: uOSVersion */
    p[0x0Au] = (uint8_t)(os_id & 0xFFu);
    p[0x0Bu] = (uint8_t)(os_ver & 0xFFu);
    /* 0Ch: uDisplayableSize (UINT64 LE) */
    write_u32_le(p + 0x0Cu, display_size_lo);
    write_u32_le(p + 0x10u, display_size_hi);
    /* 14h: uFormatLogicalAddress (UINT64 LE) */
    write_u32_le(p + 0x14u, fla_lo);
    write_u32_le(p + 0x18u, fla_hi);
    /* 1Ch: uReservedForMBC = 0, 1Eh: uSoftwareCompression = MTF_COMPRESS_NONE */
    write_u16_le(p + 0x1Cu, 0u);
    write_u16_le(p + 0x1Eu, MTF_COMPRESS_NONE);
    /* 24h: uControlBlockId */
    write_u32_le(p + 0x24u, ctrl_block_id);
    /* 2Ch: sOSSpecificData (size=0, offset=0) already zeroed */
    /* 30h: uStringType */
    p[0x30u] = (uint8_t)(string_type & 0xFFu);
    /* 32h: uHeaderCheckSum = XOR of first 25 LE16 words */
    csum = calc_checksum16_internal(p, (MTF_DBLK_HDR_SIZE / 2u) - 1u);
    write_u16_le(p + 0x32u, csum);

    g_stat_headers_built++;
    return MTF_ERROR_NONE;
}

/*
 * Validate a 52-byte MTF_DBLK_HDR at g_io_buf[offset].
 * Checks non-zero block type, known FourCC, offset_to_first_stream >= 52,
 * and 16-bit XOR header checksum.
 */
WASM_EXPORT uint32_t hsmmover_verify_dblk_hdr(uint32_t offset, uint32_t len) {
    const uint8_t *p;
    uint16_t off_stream;
    uint16_t expected;
    uint16_t stored;

    if (len < MTF_DBLK_HDR_SIZE) {
        g_stat_verify_failures++;
        return MTF_ERR_BAD_SIZE;
    }
    if (offset > MOVER_IO_BUF_SIZE || MTF_DBLK_HDR_SIZE > (MOVER_IO_BUF_SIZE - offset)) {
        g_stat_verify_failures++;
        return MTF_ERROR_BUFFER_TOO_SMALL;
    }

    p = g_io_buf + offset;
    if (p[0] == 0u && p[1] == 0u && p[2] == 0u && p[3] == 0u) {
        g_stat_verify_failures++;
        return MTF_ERR_ZERO_TYPE;
    }
    if (match_block_fourcc(p) == 0u) {
        g_stat_verify_failures++;
        return MTF_ERR_UNKNOWN_TYPE;
    }
    off_stream = read_u16_le(p + 0x08u);
    if (off_stream < MTF_DBLK_HDR_SIZE) {
        g_stat_verify_failures++;
        return MTF_ERR_BAD_OFFSET;
    }
    expected = calc_checksum16_internal(p, (MTF_DBLK_HDR_SIZE / 2u) - 1u);
    stored = read_u16_le(p + 0x32u);
    if (expected != stored) {
        g_stat_verify_failures++;
        return MTF_ERR_BAD_CHECKSUM;
    }

    g_stat_headers_verified++;
    return MTF_ERROR_NONE;
}

/* Return matched block type ID from g_io_buf[offset], or 0 if unknown. */
WASM_EXPORT uint32_t hsmmover_parse_dblk_type(uint32_t offset) {
    if (offset > MOVER_IO_BUF_SIZE || 4u > (MOVER_IO_BUF_SIZE - offset)) {
        return 0u;
    }
    return match_block_fourcc(g_io_buf + offset);
}

/*
 * Build a 22-byte MTF_STREAM_INFO header at g_io_buf[out_off] matching
 * MTF_WriteStreamHeader() in mtf_api.c.
 */
WASM_EXPORT uint32_t hsmmover_build_stream_hdr(
    uint32_t out_off,
    uint32_t stream_type_id,
    uint32_t fs_attrs,
    uint32_t tape_attrs,
    uint32_t length_lo,
    uint32_t length_hi,
    uint32_t encrypt_alg,
    uint32_t compress_alg
) {
    uint8_t *p;
    uint8_t fourcc[4];
    uint16_t csum;

    if (out_off > MOVER_IO_BUF_SIZE || MTF_STREAM_HDR_SIZE > (MOVER_IO_BUF_SIZE - out_off)) {
        return MTF_ERROR_BUFFER_TOO_SMALL;
    }
    if (!get_stream_fourcc(stream_type_id, fourcc)) {
        return MTF_ERR_UNKNOWN_TYPE;
    }

    p = g_io_buf + out_off;
    zero_bytes(p, MTF_STREAM_HDR_SIZE);

    p[0] = fourcc[0];
    p[1] = fourcc[1];
    p[2] = fourcc[2];
    p[3] = fourcc[3];
    write_u16_le(p + 0x04u, fs_attrs);
    write_u16_le(p + 0x06u, tape_attrs);
    write_u32_le(p + 0x08u, length_lo);
    write_u32_le(p + 0x0Cu, length_hi);
    write_u16_le(p + 0x10u, encrypt_alg);
    write_u16_le(p + 0x12u, compress_alg);
    csum = calc_checksum16_internal(p, (MTF_STREAM_HDR_SIZE / 2u) - 1u);
    write_u16_le(p + 0x14u, csum);

    g_stat_streams_built++;
    return MTF_ERROR_NONE;
}

WASM_EXPORT uint32_t hsmmover_verify_stream_hdr(uint32_t offset, uint32_t len) {
    const uint8_t *p;
    uint16_t expected;
    uint16_t stored;

    if (len < MTF_STREAM_HDR_SIZE) {
        g_stat_verify_failures++;
        return MTF_ERR_BAD_SIZE;
    }
    if (offset > MOVER_IO_BUF_SIZE || MTF_STREAM_HDR_SIZE > (MOVER_IO_BUF_SIZE - offset)) {
        g_stat_verify_failures++;
        return MTF_ERROR_BUFFER_TOO_SMALL;
    }

    p = g_io_buf + offset;
    if (p[0] == 0u && p[1] == 0u && p[2] == 0u && p[3] == 0u) {
        g_stat_verify_failures++;
        return MTF_ERR_ZERO_TYPE;
    }
    if (match_stream_fourcc(p) == 0u) {
        g_stat_verify_failures++;
        return MTF_ERR_UNKNOWN_TYPE;
    }
    expected = calc_checksum16_internal(p, (MTF_STREAM_HDR_SIZE / 2u) - 1u);
    stored = read_u16_le(p + 0x14u);
    if (expected != stored) {
        g_stat_verify_failures++;
        return MTF_ERR_BAD_CHECKSUM;
    }

    g_stat_streams_verified++;
    return MTF_ERROR_NONE;
}

/*
 * Pad g_io_buf starting at buf_used with an SPAD stream to the next alignment
 * boundary (matches MTF_PadToNextAlignmentFactor / MTF_PadToNextPhysicalBlockBoundary).
 * Returns new used size on success, or 0 if buffer is too small / invalid alignment.
 */
WASM_EXPORT uint32_t hsmmover_pad_to_alignment(uint32_t buf_used, uint32_t buf_size, uint32_t alignment) {
    uint32_t eff_align = (alignment != 0u) ? alignment : g_alignment_factor;
    uint32_t aligned;
    uint32_t pad_data_len;
    uint32_t rc;

    if (eff_align == 0u || buf_size > MOVER_IO_BUF_SIZE || buf_used > buf_size) {
        return 0u;
    }
    aligned = align_up_internal(buf_used + MTF_STREAM_HDR_SIZE, eff_align);
    if (aligned > buf_size) {
        return 0u;
    }
    pad_data_len = aligned - buf_used - MTF_STREAM_HDR_SIZE;
    rc = hsmmover_build_stream_hdr(buf_used, MTF_STR_SPAD, 0u, 0u, pad_data_len, 0u, 0u, 0u);
    if (rc != MTF_ERROR_NONE) {
        return 0u;
    }
    if (pad_data_len > 0u) {
        zero_bytes(g_io_buf + buf_used + MTF_STREAM_HDR_SIZE, pad_data_len);
    }
    g_stat_pad_bytes += (MTF_STREAM_HDR_SIZE + pad_data_len);
    return aligned;
}

/* Matches MTF_GetMaxSoftFilemarkEntries() in mtf_api.c */
WASM_EXPORT uint32_t hsmmover_get_max_sfmb_entries(uint32_t block_size) {
    if (block_size == 0u || (block_size % MTF_MIN_BLOCK_SIZE) != 0u) {
        return 0u;
    }
    if (block_size <= (MTF_DBLK_HDR_SIZE + MTF_SFMB_FIXED_SIZE)) {
        return 0u;
    }
    return (block_size - MTF_DBLK_HDR_SIZE - MTF_SFMB_FIXED_SIZE) / 4u;
}

/* Matches MTF_InsertSoftFilemark() in mtf_api.c (newest entry at index 0) */
WASM_EXPORT uint32_t hsmmover_sfmb_insert(uint32_t pba) {
    uint32_t count;
    uint32_t i;

    if (g_sfmb_capacity == 0u) {
        return MTF_ERR_BAD_STATE;
    }
    count = (g_sfmb_used < g_sfmb_capacity) ? g_sfmb_used : (g_sfmb_capacity - 1u);
    for (i = count; i > 0u; i--) {
        g_sfmb_entries[i] = g_sfmb_entries[i - 1u];
    }
    g_sfmb_entries[0] = pba;
    if (g_sfmb_used < g_sfmb_capacity) {
        g_sfmb_used++;
    }
    g_stat_sfmb_inserts++;
    return MTF_ERROR_NONE;
}

WASM_EXPORT uint32_t hsmmover_sfmb_count(void) {
    return g_sfmb_used;
}

WASM_EXPORT uint32_t hsmmover_sfmb_get(uint32_t index) {
    if (index >= g_sfmb_used) {
        return 0u;
    }
    return g_sfmb_entries[index];
}

/*
 * CMTFSession-inspired session and transfer chunk state machine (mtfsessn.h)
 */
WASM_EXPORT uint32_t hsmmover_session_begin(
    uint32_t dataset_num,
    uint32_t session_type,
    uint32_t block_size,
    uint32_t align_factor,
    uint32_t start_pba
) {
    if (g_state != MOVER_STATE_IDLE) {
        return MTF_ERR_BAD_STATE;
    }
    if (session_type > MTF_SESSION_TYPE_MAX) {
        return MTF_ERR_BAD_PARAM;
    }
    if (block_size == 0u || (block_size % MTF_MIN_BLOCK_SIZE) != 0u) {
        return MTF_ERR_BAD_PARAM;
    }
    if (align_factor == 0u || align_factor > MTF_MAX_ALIGNMENT_FACTOR) {
        return MTF_ERR_BAD_PARAM;
    }

    g_block_size = block_size;
    g_alignment_factor = align_factor;
    g_session_pba = start_pba;
    g_active_dataset_num = dataset_num;
    g_active_session_type = session_type;
    g_active_files = 0u;
    g_active_dirs = 0u;
    g_active_bytes_lo = 0u;
    g_active_bytes_hi = 0u;
    g_current_block_id++;
    g_fla_lo = 0u;
    g_fla_hi = 0u;
    g_xfer_total_lo = 0u;
    g_xfer_total_hi = 0u;
    g_xfer_done_lo = 0u;
    g_xfer_done_hi = 0u;
    g_xfer_chunk_size = 0u;
    g_xfer_align_accum = 0u;
    g_state = MOVER_STATE_SESSION;
    g_stat_sessions_started++;
    return MTF_ERROR_NONE;
}

WASM_EXPORT uint32_t hsmmover_session_add_dir(void) {
    if (g_state != MOVER_STATE_SESSION) {
        return MTF_ERR_BAD_STATE;
    }
    g_directory_id++;
    g_current_block_id++;
    g_active_dirs++;
    g_stat_dirs_added++;
    return g_directory_id;
}

WASM_EXPORT uint32_t hsmmover_session_add_file(uint32_t size_lo, uint32_t size_hi, uint32_t chunk_size) {
    if (g_state != MOVER_STATE_SESSION) {
        return MTF_ERR_BAD_STATE;
    }
    if (chunk_size == 0u) {
        return MTF_ERR_BAD_PARAM;
    }
    g_file_id++;
    g_current_block_id++;
    g_active_files++;
    g_stat_files_added++;
    g_xfer_total_lo = size_lo;
    g_xfer_total_hi = size_hi;
    g_xfer_done_lo = 0u;
    g_xfer_done_hi = 0u;
    g_xfer_chunk_size = chunk_size;
    g_xfer_align_accum = 0u;
    if (size_lo == 0u && size_hi == 0u) {
        g_state = MOVER_STATE_SESSION;
    } else {
        g_state = MOVER_STATE_TRANSFER;
    }
    return g_file_id;
}

/*
 * Advance active file transfer by up to chunk_size bytes.
 * Returns MOVER_STATE_TRANSFER while bytes remain, or MOVER_STATE_SESSION when done.
 */
WASM_EXPORT uint32_t hsmmover_transfer_step(uint32_t bytes_moved) {
    uint32_t rem_lo;
    uint32_t rem_hi;
    uint32_t step;
    uint32_t fla_inc;

    if (g_state != MOVER_STATE_TRANSFER) {
        return MTF_ERR_BAD_STATE;
    }
    if (bytes_moved == 0u) {
        return MTF_ERR_BAD_PARAM;
    }

    rem_lo = g_xfer_total_lo;
    rem_hi = g_xfer_total_hi;
    sub_u64_split(&rem_lo, &rem_hi, g_xfer_done_lo, g_xfer_done_hi);

    step = bytes_moved;
    if (g_xfer_chunk_size != 0u && step > g_xfer_chunk_size) {
        step = g_xfer_chunk_size;
    }
    if (rem_hi == 0u && step > rem_lo) {
        step = rem_lo;
    }

    add_u64_split(&g_xfer_done_lo, &g_xfer_done_hi, step, 0u);
    add_u64_split(&g_active_bytes_lo, &g_active_bytes_hi, step, 0u);
    add_u64_split(&g_stat_total_bytes_lo, &g_stat_total_bytes_hi, step, 0u);

    g_xfer_align_accum += step;
    if (g_alignment_factor != 0u && g_xfer_align_accum >= g_alignment_factor) {
        fla_inc = g_xfer_align_accum / g_alignment_factor;
        g_xfer_align_accum = g_xfer_align_accum % g_alignment_factor;
        add_u64_split(&g_fla_lo, &g_fla_hi, fla_inc, 0u);
    }

    if (g_xfer_done_lo == g_xfer_total_lo && g_xfer_done_hi == g_xfer_total_hi) {
        if (g_xfer_align_accum != 0u) {
            add_u64_split(&g_fla_lo, &g_fla_hi, 1u, 0u);
            g_xfer_align_accum = 0u;
        }
        g_state = MOVER_STATE_SESSION;
    }
    return g_state;
}

WASM_EXPORT uint32_t hsmmover_session_end(uint32_t end_pba, uint32_t corrupt_files) {
    uint32_t slot;
    if (g_state != MOVER_STATE_SESSION) {
        return MTF_ERR_BAD_STATE;
    }
    g_current_block_id++;
    slot = g_dataset_count % MOVER_MAX_DATASETS;
    g_datasets[slot].dataset_number = g_active_dataset_num;
    g_datasets[slot].session_type = g_active_session_type;
    g_datasets[slot].pba_start = g_session_pba;
    g_datasets[slot].pba_end = end_pba;
    g_datasets[slot].file_count = g_active_files;
    g_datasets[slot].dir_count = g_active_dirs;
    g_datasets[slot].corrupt_files = corrupt_files;
    g_datasets[slot].bytes_lo = g_active_bytes_lo;
    g_datasets[slot].bytes_hi = g_active_bytes_hi;
    g_datasets[slot].flags = MTF_SET_VERIFIED | ((corrupt_files != 0u) ? MTF_ABORTED_SET : 0u);
    if (g_dataset_count < MOVER_MAX_DATASETS) {
        g_dataset_count++;
    }
    g_state = MOVER_STATE_IDLE;
    g_stat_sessions_ended++;
    return MTF_ERROR_NONE;
}

WASM_EXPORT uint32_t hsmmover_get_dataset_count(void) {
    return g_dataset_count;
}

/* field: 0=num, 1=type, 2=pba_start, 3=pba_end, 4=files, 5=dirs, 6=corrupt, 7=bytes_lo, 8=bytes_hi, 9=flags */
WASM_EXPORT uint32_t hsmmover_get_dataset_info(uint32_t index, uint32_t field) {
    if (index >= g_dataset_count) {
        return 0u;
    }
    switch (field) {
        case 0u: return g_datasets[index].dataset_number;
        case 1u: return g_datasets[index].session_type;
        case 2u: return g_datasets[index].pba_start;
        case 3u: return g_datasets[index].pba_end;
        case 4u: return g_datasets[index].file_count;
        case 5u: return g_datasets[index].dir_count;
        case 6u: return g_datasets[index].corrupt_files;
        case 7u: return g_datasets[index].bytes_lo;
        case 8u: return g_datasets[index].bytes_hi;
        case 9u: return g_datasets[index].flags;
        default: return 0u;
    }
}

WASM_EXPORT uint32_t hsmmover_get_stat(uint32_t stat_id) {
    uint32_t rem_lo;
    uint32_t rem_hi;
    switch (stat_id) {
        case STAT_HEADERS_BUILT:    return g_stat_headers_built;
        case STAT_HEADERS_VERIFIED: return g_stat_headers_verified;
        case STAT_VERIFY_FAILURES:  return g_stat_verify_failures;
        case STAT_STREAMS_BUILT:    return g_stat_streams_built;
        case STAT_STREAMS_VERIFIED: return g_stat_streams_verified;
        case STAT_SESSIONS_STARTED: return g_stat_sessions_started;
        case STAT_SESSIONS_ENDED:   return g_stat_sessions_ended;
        case STAT_DIRS_ADDED:       return g_stat_dirs_added;
        case STAT_FILES_ADDED:      return g_stat_files_added;
        case STAT_BYTES_LO:         return g_stat_total_bytes_lo;
        case STAT_BYTES_HI:         return g_stat_total_bytes_hi;
        case STAT_PAD_BYTES:        return g_stat_pad_bytes;
        case STAT_SFMB_INSERTS:     return g_stat_sfmb_inserts;
        case STAT_CURRENT_BLOCK_ID: return g_current_block_id;
        case STAT_CURRENT_FLA_LO:   return g_fla_lo;
        case STAT_CURRENT_FLA_HI:   return g_fla_hi;
        case STAT_TRANSFER_STATE:   return g_state;
        case STAT_TRANSFER_REM_LO:
            rem_lo = g_xfer_total_lo;
            rem_hi = g_xfer_total_hi;
            sub_u64_split(&rem_lo, &rem_hi, g_xfer_done_lo, g_xfer_done_hi);
            return rem_lo;
        case STAT_TRANSFER_REM_HI:
            rem_lo = g_xfer_total_lo;
            rem_hi = g_xfer_total_hi;
            sub_u64_split(&rem_lo, &rem_hi, g_xfer_done_lo, g_xfer_done_hi);
            return rem_hi;
        default: return 0u;
    }
}
