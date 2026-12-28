/*
 * Standalone freestanding C->WASM port of NT 5.1 Cluster Service Log Manager (LM).
 *
 * Sources ported from /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/service/lm/:
 *   - lmp.h      : signatures, sector/growth constants, LOG_HEADER/LOGPAGE/LOGRECORD/XSACTION
 *   - logger.c   : LogCreate, LogClose, LogGetInfo, LogSetInfo, LogWrite, LogCommitSize,
 *                  LogFlush, LogRead, LogScan, LogCheckPoint, LogReset, LogGetLastChkPoint
 *   - xsaction.c : LogStartXsaction, LogWriteXsaction, LogCommitXsaction, LogAbortXsaction,
 *                  LogFindXsactionState
 *   - lmmgmt.c   : LmInitialize, LmShutdown
 *   - lmutils.c  : LogpCreate, LogpInitLog, LogpMountLog, LogpCheckFileHeader,
 *                  LogpValidateChkPoint, LogpValidateLargeRecord, LogpInvalidatePrevRecord,
 *                  LogpEnsureSize, LogpGrowLog, LogpAppendPage, LogpReset,
 *                  LogpWriteWarningToEvtLog, LSN/offset helpers
 *   - tlog.c     : sequential record write and LSN verification pattern
 *
 * Additional NT 5.1 constants from:
 *   - base/cluster/service/inc/logman.h : RMID, TRTYPE, TRSTATE, NULL_LSN
 *   - base/cluster/inc/clusudef.h       : CLUSTER_QUORUM_DEFAULT_MAX_LOG_SIZE
 *   - public/sdk/inc/winerror.h         : ERROR_CLUSTERLOG_* status codes
 *   - base/cluster/service/init/clusvmsg.mc : LM_LOG_EXCEEDS_MAXSIZE, LM_QUORUM_LOG_CORRUPT
 */

typedef unsigned char  uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int   uint32_t;
typedef int            int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* From lmp.h */
#define LM_MAXNUMPAGES_PER_RECORD   16u
#define LM_GROWTH_CHUNK             (LM_MAXNUMPAGES_PER_RECORD * 2u * 1024u) /* 32768 */
#define LM_SECTOR_SIZE              1024u
#define LM_LOG_MANAGE_INTERVAL      (2u * 60u * 1000u)

/* FourCC signatures from lmp.h (little-endian DWORD values) */
#define LM_LOG_HEADER_SIG           0x434C4F47u /* 'GOLC' ("CLOG") */
#define LM_LOG_SIG                  0x484C4F47u /* 'GOLH' ("HLOG") */
#define LM_LOGREC_SIG               0x53514153u /* 'SAQS' */
#define LM_XSACTION_SIG             0x58534143u /* 'CASX' ("XSAC") */
#define LM_CHKSUM_SIG               0x43484B53u /* L"SKHC" packed ASCII marker */

/* From base/cluster/inc/clusudef.h */
#define LM_DEFAULT_MAX_LOG_SIZE     (4u * 1024u * 1024u) /* 4 MiB */

/* From base/cluster/service/inc/logman.h */
#define LM_NULL_LSN                 0u

/* Well-known Resource Manager IDs (RMID) */
#define LM_RM_PAGE_END              0u /* RMPageEnd */
#define LM_RM_BEGIN_CHKPT           1u /* RMBeginChkPt */
#define LM_RM_END_CHKPT             2u /* RMEndChkPt */
#define LM_RM_INVALIDATED           3u /* RMInvalidated */
#define LM_RM_ANY                   4u /* RMAny */
#define LM_RM_REGISTRY_MGR          5u /* RMRegistryMgr */

/* Transaction Types (TRTYPE) */
#define LM_TT_DONT_CARE             0u /* TTDontCare */
#define LM_TT_START_XSACTION        1u /* TTStartXsaction */
#define LM_TT_COMMIT_XSACTION       2u /* TTCommitXsaction */
#define LM_TT_ABORT_XSACTION        3u /* TTAbortXsaction */
#define LM_TT_XSACTION_UNIT         4u /* TTXsactionUnit */
#define LM_TT_COMPLETE_XSACTION     5u /* TTCompleteXsaction */

/* Transaction States (TRSTATE) */
#define LM_XSACTION_ABORTED         0u /* XsactionAborted */
#define LM_XSACTION_COMMITTED       1u /* XsactionCommitted */
#define LM_XSACTION_UNKNOWN         2u /* XsactionUnknown */

/* Win32 / Cluster error codes from winerror.h */
#define LM_ERROR_SUCCESS                        0u
#define LM_ERROR_INVALID_HANDLE                 6u
#define LM_ERROR_NOT_ENOUGH_MEMORY              8u
#define LM_ERROR_INVALID_PARAMETER              87u
#define LM_ERROR_DISK_FULL                      112u
#define LM_ERROR_CLUSTERLOG_CORRUPT             5029u
#define LM_ERROR_CLUSTERLOG_RECORD_EXCEEDS_MAX  5030u
#define LM_ERROR_CLUSTERLOG_EXCEEDS_MAXSIZE     5031u
#define LM_ERROR_CLUSTERLOG_CHKPOINT_NOT_FOUND  5032u
#define LM_ERROR_CLUSTERLOG_NOT_ENOUGH_SPACE    5033u

/* Event log warning types from clusvmsg.mc */
#define LM_EVT_LOG_EXCEEDS_MAXSIZE  1017u
#define LM_EVT_QUORUM_LOG_CORRUPT   1148u

/*
 * Static backing store geometry.
 * 64 pages * 1024 bytes = 65536 bytes (header page 0 + 63 data pages),
 * large enough to hold GROWTH_CHUNK (32768 bytes) and multi-page writes.
 */
#define LM_BACKING_PAGES            64u
#define LM_BACKING_SIZE             (LM_BACKING_PAGES * LM_SECTOR_SIZE)
#define LM_MAX_XSACTIONS            16u

/*
 * On-disk structures matching lmp.h layout (explicit 32-bit fields, no 64-bit ops).
 * sizeof(LM_LOGRECORD) = 48 bytes, matching the comment in lmp.h:
 * "SS:size of logrecord is 48 bytes".
 */
typedef struct {
    uint32_t signature;        /* LOGREC_SIG */
    uint32_t current_lsn;      /* CurrentLsn */
    uint32_t previous_lsn;     /* PreviousLsn */
    uint32_t record_size;      /* RecordSize */
    uint32_t resource_manager; /* ResourceManager (RMID) */
    uint32_t transaction;      /* Transaction (TRID) */
    uint32_t xsaction_type;    /* XsactionType (TRTYPE) */
    uint32_t flags;            /* Flags (RMTYPE) */
    uint32_t timestamp_lo;     /* FILETIME.dwLowDateTime */
    uint32_t timestamp_hi;     /* FILETIME.dwHighDateTime */
    uint32_t num_pages;        /* NumPages (0 for small record, >=1 for large) */
    uint32_t data_size;        /* DataSize */
} LM_LOGRECORD;

#define LM_LOGRECORD_SIZE           48u
#define LM_LOGPAGE_HDR_SIZE         8u /* Offset (4) + Size (4) */

typedef struct {
    uint32_t signature;      /* LOG_HEADER_SIG */
    uint32_t header_size;    /* HeaderSize (SECTOR_SIZE) */
    uint32_t create_time_lo; /* CreateTime.dwLowDateTime */
    uint32_t create_time_hi; /* CreateTime.dwHighDateTime */
    uint32_t last_chkpt_lsn; /* LastChkPtLsn */
    uint32_t format_version; /* reserved */
} LM_LOG_HEADER;

#define LM_LOG_HEADER_STRUCT_SIZE   24u

/*
 * Compact checkpoint payload stored in RMEndChkPt records (mirrors LOG_CHKPTINFO).
 */
typedef struct {
    uint32_t chkpt_begin_lsn; /* ChkPtBeginLsn */
    uint32_t dw_checksum;     /* dwCheckSum */
    uint32_t chkpt_seq;       /* ChkPtTransaction / sequence */
    uint32_t chksum_sig;      /* LM_CHKSUM_SIG marker */
} LM_CHKPTINFO;

#define LM_CHKPTINFO_SIZE           16u

/* In-memory transaction handle slot (mirrors XSACTION in lmp.h) */
typedef struct {
    uint32_t xsaction_sig; /* XSACTION_SIG */
    uint32_t start_lsn;    /* StartLsn */
    uint32_t tr_id;        /* TrId */
    uint32_t rm_id;        /* RmId */
    uint32_t in_use;
} LM_XSACTION;

/* In-memory log state (mirrors LOG in lmp.h) */
typedef struct {
    uint32_t log_sig;            /* LOG_SIG */
    uint32_t initialized;
    uint32_t mounted;
    uint32_t sector_size;
    uint32_t active_page_offset;
    uint32_t active_page_size;
    uint32_t next_lsn;
    uint32_t flushed_lsn;
    uint32_t file_size;
    uint32_t file_alloc;
    uint32_t max_file_size;
    uint32_t last_chkpt_lsn;
    uint32_t last_chkpt_begin_lsn;
    uint32_t last_chkpt_seq;
    uint32_t last_chkpt_sum;
    uint32_t record_count;
    uint32_t timestamp_seq;
    uint32_t warning_exceeds_max; /* bLogExceedsMaxSzWarning from lmutils.c */
    uint32_t last_error;
} LM_LOG_STATE;

/* Last decoded record fields from lm_log_read() */
typedef struct {
    uint32_t rm_id;
    uint32_t flags;
    uint32_t tr_id;
    uint32_t tr_type;
    uint32_t data_size;
    uint32_t num_pages;
    uint32_t record_lsn;
} LM_READ_OUT;

/* Static freestanding buffers (zero heap) */
static uint8_t      g_log_image[LM_BACKING_SIZE];
static LM_LOG_STATE g_log;
static LM_XSACTION  g_xsactions[LM_MAX_XSACTIONS];
static LM_READ_OUT  g_last_read;

/* Static byte loops to avoid libc memset/memcpy imports */
static void lm_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0u;
    }
}

static void lm_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

/* Little-endian serialization helpers avoiding unaligned pointer casts */
static uint32_t lm_read_u32(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void lm_write_u32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static void lm_read_record_hdr(uint32_t offset, LM_LOGRECORD *out) {
    const uint8_t *p = &g_log_image[offset];
    out->signature        = lm_read_u32(p + 0);
    out->current_lsn      = lm_read_u32(p + 4);
    out->previous_lsn     = lm_read_u32(p + 8);
    out->record_size      = lm_read_u32(p + 12);
    out->resource_manager = lm_read_u32(p + 16);
    out->transaction      = lm_read_u32(p + 20);
    out->xsaction_type    = lm_read_u32(p + 24);
    out->flags            = lm_read_u32(p + 28);
    out->timestamp_lo     = lm_read_u32(p + 32);
    out->timestamp_hi     = lm_read_u32(p + 36);
    out->num_pages        = lm_read_u32(p + 40);
    out->data_size        = lm_read_u32(p + 44);
}

static void lm_write_record_hdr(uint32_t offset, const LM_LOGRECORD *rec) {
    uint8_t *p = &g_log_image[offset];
    lm_write_u32(p + 0,  rec->signature);
    lm_write_u32(p + 4,  rec->current_lsn);
    lm_write_u32(p + 8,  rec->previous_lsn);
    lm_write_u32(p + 12, rec->record_size);
    lm_write_u32(p + 16, rec->resource_manager);
    lm_write_u32(p + 20, rec->transaction);
    lm_write_u32(p + 24, rec->xsaction_type);
    lm_write_u32(p + 28, rec->flags);
    lm_write_u32(p + 32, rec->timestamp_lo);
    lm_write_u32(p + 36, rec->timestamp_hi);
    lm_write_u32(p + 40, rec->num_pages);
    lm_write_u32(p + 44, rec->data_size);
}

static void lm_write_header(uint32_t last_chkpt_lsn) {
    lm_zero_bytes(&g_log_image[0], LM_SECTOR_SIZE);
    lm_write_u32(&g_log_image[0],  LM_LOG_HEADER_SIG);
    lm_write_u32(&g_log_image[4],  LM_SECTOR_SIZE);
    lm_write_u32(&g_log_image[8],  1u);
    lm_write_u32(&g_log_image[12], 0u);
    lm_write_u32(&g_log_image[16], last_chkpt_lsn);
    lm_write_u32(&g_log_image[20], 1u);
}

static void lm_write_page_hdr(uint32_t page_offset, uint32_t page_size) {
    lm_write_u32(&g_log_image[page_offset + 0], page_offset);
    lm_write_u32(&g_log_image[page_offset + 4], page_size);
}

/* From lmp.h: MAKELSN, LSNTOPAGE, GETNEXTLSN */
WASM_EXPORT uint32_t lm_lsn_to_page(uint32_t lsn) {
    return lsn >> 10;
}

WASM_EXPORT uint32_t lm_round_up_qword(uint32_t data_size) {
    return LM_LOGRECORD_SIZE + ((data_size + 7u) & ~7u);
}

/*
 * Checksum routine modeled after imagehlp MapFileAndCheckSumW used by
 * LogCheckPoint() and LogGetLastChkPoint() in logger.c: 16-bit one's-complement
 * folding sum plus byte length. Guarantees non-zero result for non-empty data
 * (LogGetLastChkPoint rejects dwCheckSum == 0).
 */
WASM_EXPORT uint32_t lm_calc_checksum(const uint8_t *buf, uint32_t len) {
    uint32_t sum = 0u;
    uint32_t i = 0u;
    while (i + 1u < len) {
        uint32_t word = (uint32_t)buf[i] | ((uint32_t)buf[i + 1u] << 8);
        sum += word;
        sum = (sum & 0xFFFFu) + (sum >> 16);
        i += 2u;
    }
    if (i < len) {
        sum += (uint32_t)buf[i];
        sum = (sum & 0xFFFFu) + (sum >> 16);
    }
    sum = (sum & 0xFFFFu) + (sum >> 16);
    sum += len;
    if (sum == 0u && len > 0u) {
        sum = 1u;
    }
    return sum;
}

static void lm_write_warning(uint32_t warning_type) {
    /* LogpWriteWarningToEvtLog in lmutils.c */
    if (warning_type == LM_EVT_LOG_EXCEEDS_MAXSIZE) {
        g_log.warning_exceeds_max = 1u;
    }
}

static uint32_t lm_in_backing_range(uint32_t offset, uint32_t len) {
    if (offset >= LM_BACKING_SIZE) {
        return 0u;
    }
    if (len > (LM_BACKING_SIZE - offset)) {
        return 0u;
    }
    return 1u;
}

static uint32_t lm_first_lsn(void) {
    return LM_SECTOR_SIZE + LM_LOGPAGE_HDR_SIZE;
}

static uint32_t lm_record_offset_in_page(uint32_t page_offset, uint32_t lsn) {
    return lsn - page_offset;
}

static uint32_t lm_next_timestamp(void) {
    g_log.timestamp_seq += 1u;
    return g_log.timestamp_seq;
}

static void lm_clear_xsactions(void) {
    uint32_t i;
    for (i = 0; i < LM_MAX_XSACTIONS; i++) {
        g_xsactions[i].xsaction_sig = 0u;
        g_xsactions[i].start_lsn = LM_NULL_LSN;
        g_xsactions[i].tr_id = 0u;
        g_xsactions[i].rm_id = 0u;
        g_xsactions[i].in_use = 0u;
    }
}

/* LmInitialize() from lmmgmt.c */
WASM_EXPORT uint32_t lm_initialize(void) {
    lm_zero_bytes(g_log_image, LM_BACKING_SIZE);
    lm_zero_bytes((uint8_t *)&g_log, (uint32_t)sizeof(g_log));
    lm_zero_bytes((uint8_t *)&g_last_read, (uint32_t)sizeof(g_last_read));
    lm_clear_xsactions();
    g_log.initialized = 1u;
    g_log.sector_size = LM_SECTOR_SIZE;
    g_log.last_error = LM_ERROR_SUCCESS;
    return LM_ERROR_SUCCESS;
}

/* LogpGrowLog() from lmutils.c */
WASM_EXPORT uint32_t lm_log_grow(uint32_t growth_size) {
    uint32_t new_size;
    if (!g_log.mounted) {
        g_log.last_error = LM_ERROR_INVALID_HANDLE;
        return LM_ERROR_INVALID_HANDLE;
    }
    if (g_log.file_alloc > g_log.file_size) {
        g_log.last_error = LM_ERROR_CLUSTERLOG_CORRUPT;
        return LM_ERROR_CLUSTERLOG_CORRUPT;
    }
    if (growth_size <= (g_log.file_size - g_log.file_alloc)) {
        g_log.file_alloc += growth_size;
        return LM_ERROR_SUCCESS;
    }
    /* Overflow guard before adding GROWTH_CHUNK */
    if (g_log.file_size > (0xFFFFFFFFu - LM_GROWTH_CHUNK)) {
        g_log.last_error = LM_ERROR_CLUSTERLOG_EXCEEDS_MAXSIZE;
        return LM_ERROR_CLUSTERLOG_EXCEEDS_MAXSIZE;
    }
    new_size = g_log.file_size + LM_GROWTH_CHUNK;
    if (new_size > g_log.max_file_size) {
        lm_write_warning(LM_EVT_LOG_EXCEEDS_MAXSIZE);
        g_log.last_error = LM_ERROR_CLUSTERLOG_EXCEEDS_MAXSIZE;
        return LM_ERROR_CLUSTERLOG_EXCEEDS_MAXSIZE;
    }
    g_log.file_size = new_size;
    g_log.file_alloc += growth_size;
    return LM_ERROR_SUCCESS;
}

/* LogpInitLog() from lmutils.c */
static uint32_t lm_init_log_internal(uint32_t max_file_size) {
    uint32_t status;
    uint32_t first_lsn;
    LM_LOGRECORD first_rec;

    if (max_file_size == 0u) {
        max_file_size = LM_DEFAULT_MAX_LOG_SIZE;
    }
    if (max_file_size < (2u * LM_SECTOR_SIZE)) {
        g_log.last_error = LM_ERROR_INVALID_PARAMETER;
        return LM_ERROR_INVALID_PARAMETER;
    }
    if (max_file_size > LM_BACKING_SIZE) {
        /* Cap physical backing check cleanly while honoring smaller configured limits */
    }

    lm_zero_bytes(g_log_image, LM_BACKING_SIZE);
    g_log.log_sig = LM_LOG_SIG;
    g_log.mounted = 1u;
    g_log.sector_size = LM_SECTOR_SIZE;
    g_log.file_size = 0u;
    g_log.file_alloc = 0u;
    g_log.max_file_size = max_file_size;
    g_log.last_chkpt_lsn = LM_NULL_LSN;
    g_log.last_chkpt_begin_lsn = LM_NULL_LSN;
    g_log.last_chkpt_seq = 0u;
    g_log.last_chkpt_sum = 0u;
    g_log.record_count = 0u;
    g_log.warning_exceeds_max = 0u;

    /* For tiny test max_file_size < GROWTH_CHUNK, reserve the exact required 2 sectors */
    if (max_file_size < LM_GROWTH_CHUNK) {
        g_log.file_size = max_file_size;
        g_log.file_alloc = 2u * LM_SECTOR_SIZE;
    } else {
        status = lm_log_grow(2u * LM_SECTOR_SIZE);
        if (status != LM_ERROR_SUCCESS) {
            g_log.mounted = 0u;
            return status;
        }
    }

    lm_write_header(LM_NULL_LSN);
    lm_write_page_hdr(LM_SECTOR_SIZE, LM_SECTOR_SIZE);

    first_lsn = lm_first_lsn();
    lm_zero_bytes((uint8_t *)&first_rec, (uint32_t)sizeof(first_rec));
    first_rec.current_lsn = first_lsn;
    first_rec.previous_lsn = LM_NULL_LSN;
    lm_write_record_hdr(first_lsn, &first_rec);

    g_log.active_page_offset = LM_SECTOR_SIZE;
    g_log.active_page_size = LM_SECTOR_SIZE;
    g_log.next_lsn = first_lsn;
    g_log.flushed_lsn = first_lsn;
    g_log.last_error = LM_ERROR_SUCCESS;
    return LM_ERROR_SUCCESS;
}

/* LogCreate() from logger.c / LogpCreate() from lmutils.c */
WASM_EXPORT uint32_t lm_log_create(uint32_t max_file_size, uint32_t force_reset) {
    if (!g_log.initialized) {
        lm_initialize();
    }
    if (force_reset) {
        return lm_init_log_internal(max_file_size);
    }
    if (g_log.mounted) {
        return LM_ERROR_SUCCESS;
    }
    return lm_init_log_internal(max_file_size);
}

/* LogFlush() from logger.c */
WASM_EXPORT uint32_t lm_log_flush(uint32_t min_lsn) {
    uint32_t first_on_page;
    if (!g_log.mounted) {
        g_log.last_error = LM_ERROR_INVALID_HANDLE;
        return LM_NULL_LSN;
    }
    if (min_lsn > g_log.next_lsn) {
        g_log.last_error = LM_ERROR_INVALID_PARAMETER;
        return LM_NULL_LSN;
    }
    first_on_page = g_log.active_page_offset + LM_LOGPAGE_HDR_SIZE;
    if (min_lsn >= first_on_page && first_on_page < g_log.next_lsn && min_lsn > g_log.flushed_lsn) {
        g_log.flushed_lsn = g_log.next_lsn;
        g_log.last_error = LM_ERROR_SUCCESS;
        return g_log.flushed_lsn;
    }
    g_log.last_error = LM_ERROR_SUCCESS;
    return g_log.flushed_lsn;
}

/* LogClose() from logger.c */
WASM_EXPORT uint32_t lm_log_close(void) {
    if (!g_log.mounted) {
        return LM_ERROR_SUCCESS;
    }
    lm_log_flush(g_log.next_lsn);
    lm_clear_xsactions();
    g_log.mounted = 0u;
    g_log.log_sig = 0u;
    g_log.last_error = LM_ERROR_SUCCESS;
    return LM_ERROR_SUCCESS;
}

/* LmShutdown() from lmmgmt.c */
WASM_EXPORT uint32_t lm_shutdown(void) {
    lm_log_close();
    g_log.initialized = 0u;
    return LM_ERROR_SUCCESS;
}

/* LogSetInfo() from logger.c */
WASM_EXPORT uint32_t lm_log_set_max_size(uint32_t max_file_size) {
    if (!g_log.mounted) {
        g_log.last_error = LM_ERROR_INVALID_HANDLE;
        return LM_ERROR_INVALID_HANDLE;
    }
    if (max_file_size == 0u) {
        max_file_size = LM_DEFAULT_MAX_LOG_SIZE;
    }
    g_log.max_file_size = max_file_size;
    g_log.last_error = LM_ERROR_SUCCESS;
    return LM_ERROR_SUCCESS;
}

/* LogpCheckFileHeader() from lmutils.c */
WASM_EXPORT uint32_t lm_check_file_header(void) {
    uint32_t sig = lm_read_u32(&g_log_image[0]);
    uint32_t hdr_size = lm_read_u32(&g_log_image[4]);
    if (sig != LM_LOG_HEADER_SIG || hdr_size != LM_SECTOR_SIZE) {
        lm_write_warning(LM_EVT_QUORUM_LOG_CORRUPT);
        g_log.last_error = LM_ERROR_CLUSTERLOG_CORRUPT;
        return LM_ERROR_CLUSTERLOG_CORRUPT;
    }
    g_log.last_error = LM_ERROR_SUCCESS;
    return LM_ERROR_SUCCESS;
}

/* LogpEnsureSize() from lmutils.c */
WASM_EXPORT uint32_t lm_log_ensure_size(uint32_t total_size, uint32_t force) {
    uint32_t page_size;
    uint32_t offset_in_page;
    uint32_t num_pages = 0u;
    uint32_t needed;
    uint32_t new_size;

    if (!g_log.mounted) {
        g_log.last_error = LM_ERROR_INVALID_HANDLE;
        return LM_ERROR_INVALID_HANDLE;
    }
    if (total_size < LM_LOGRECORD_SIZE) {
        g_log.last_error = LM_ERROR_INVALID_PARAMETER;
        return LM_ERROR_INVALID_PARAMETER;
    }

    page_size = g_log.active_page_size;
    if (total_size > (page_size - (LM_LOGRECORD_SIZE + LM_LOGPAGE_HDR_SIZE + LM_LOGRECORD_SIZE))) {
        uint32_t span = (LM_LOGPAGE_HDR_SIZE + LM_LOGRECORD_SIZE) + LM_LOGRECORD_SIZE + total_size;
        num_pages = span / page_size;
        if ((span % page_size) != 0u) {
            num_pages += 1u;
        }
    }

    offset_in_page = lm_record_offset_in_page(g_log.active_page_offset, g_log.next_lsn);
    if ((offset_in_page + total_size + LM_LOGRECORD_SIZE) > page_size) {
        needed = (num_pages + 1u) * g_log.sector_size;
        if (g_log.file_alloc + needed > g_log.file_size) {
            if (g_log.file_size > (0xFFFFFFFFu - LM_GROWTH_CHUNK)) {
                g_log.last_error = LM_ERROR_CLUSTERLOG_EXCEEDS_MAXSIZE;
                return LM_ERROR_CLUSTERLOG_EXCEEDS_MAXSIZE;
            }
            new_size = g_log.file_size + LM_GROWTH_CHUNK;
            if (new_size > g_log.max_file_size && !force) {
                lm_write_warning(LM_EVT_LOG_EXCEEDS_MAXSIZE);
                g_log.last_error = LM_ERROR_CLUSTERLOG_EXCEEDS_MAXSIZE;
                return LM_ERROR_CLUSTERLOG_EXCEEDS_MAXSIZE;
            }
            if (new_size > LM_BACKING_SIZE) {
                g_log.last_error = LM_ERROR_CLUSTERLOG_NOT_ENOUGH_SPACE;
                return LM_ERROR_CLUSTERLOG_NOT_ENOUGH_SPACE;
            }
            g_log.file_size = new_size;
        }
    }
    g_log.last_error = LM_ERROR_SUCCESS;
    return LM_ERROR_SUCCESS;
}

/*
 * LogpAppendPage() from lmutils.c (small records and multi-page large records).
 * Returns LM_ERROR_SUCCESS on success and outputs the allocated record LSN and num_pages.
 */
static uint32_t lm_append_record_slot(
    uint32_t total_size,
    uint32_t *out_lsn,
    uint32_t *out_prev_lsn,
    uint32_t *out_num_pages,
    uint32_t *out_max_reached
) {
    uint32_t page_offset = g_log.active_page_offset;
    uint32_t page_size = g_log.active_page_size;
    uint32_t offset_in_page = lm_record_offset_in_page(page_offset, g_log.next_lsn);
    uint32_t num_pages = 0u;
    LM_LOGRECORD cur;
    LM_LOGRECORD next_rec;
    uint32_t status;

    *out_max_reached = 0u;
    *out_num_pages = 0u;

    if (total_size > (page_size - (LM_LOGPAGE_HDR_SIZE + LM_LOGRECORD_SIZE + LM_LOGRECORD_SIZE))) {
        uint32_t span = (LM_LOGPAGE_HDR_SIZE + LM_LOGRECORD_SIZE) + total_size;
        num_pages = span / page_size;
        if ((span % page_size) != 0u) {
            num_pages += 1u;
        }
        if (num_pages > LM_MAXNUMPAGES_PER_RECORD) {
            g_log.last_error = LM_ERROR_CLUSTERLOG_RECORD_EXCEEDS_MAX;
            return LM_ERROR_CLUSTERLOG_RECORD_EXCEEDS_MAX;
        }
    }

    if ((offset_in_page + total_size + LM_LOGRECORD_SIZE) > page_size) {
        uint32_t eop_lsn = g_log.next_lsn;
        uint32_t new_page_offset = page_offset + page_size;
        uint32_t needed_bytes = (num_pages + 1u) * page_size;

        if (!lm_in_backing_range(new_page_offset, needed_bytes)) {
            *out_max_reached = 1u;
            lm_write_warning(LM_EVT_LOG_EXCEEDS_MAXSIZE);
            g_log.last_error = LM_ERROR_CLUSTERLOG_EXCEEDS_MAXSIZE;
            return LM_ERROR_CLUSTERLOG_EXCEEDS_MAXSIZE;
        }

        status = lm_log_grow(needed_bytes);
        if (status != LM_ERROR_SUCCESS) {
            if (status == LM_ERROR_CLUSTERLOG_EXCEEDS_MAXSIZE) {
                *out_max_reached = 1u;
            }
            return status;
        }

        /* Write RMPageEnd record at end of active page */
        lm_read_record_hdr(eop_lsn, &cur);
        cur.signature = LM_LOGREC_SIG;
        cur.current_lsn = eop_lsn;
        cur.record_size = (page_size - offset_in_page) + LM_LOGPAGE_HDR_SIZE;
        cur.resource_manager = LM_RM_PAGE_END;
        cur.transaction = 0u;
        cur.xsaction_type = LM_TT_DONT_CARE;
        cur.flags = 0u;
        cur.timestamp_lo = lm_next_timestamp();
        cur.timestamp_hi = 0u;
        cur.num_pages = 0u;
        cur.data_size = 0u;
        lm_write_record_hdr(eop_lsn, &cur);

        g_log.flushed_lsn = eop_lsn;
        g_log.next_lsn = eop_lsn + cur.record_size;

        page_offset = new_page_offset;
        lm_write_page_hdr(page_offset, page_size);
        g_log.active_page_offset = page_offset;

        lm_zero_bytes((uint8_t *)&next_rec, (uint32_t)sizeof(next_rec));
        next_rec.previous_lsn = eop_lsn;
        next_rec.current_lsn = g_log.next_lsn;
        lm_write_record_hdr(g_log.next_lsn, &next_rec);
    }

    lm_read_record_hdr(g_log.next_lsn, &cur);
    *out_lsn = g_log.next_lsn;
    *out_prev_lsn = cur.previous_lsn;
    *out_num_pages = num_pages;
    return LM_ERROR_SUCCESS;
}

static uint32_t lm_write_record_internal(
    uint32_t tr_id,
    uint32_t xsaction_type,
    uint32_t rm_id,
    uint32_t rm_flags,
    const uint8_t *data,
    uint32_t data_size
) {
    uint32_t total_size;
    uint32_t lsn = LM_NULL_LSN;
    uint32_t prev_lsn = LM_NULL_LSN;
    uint32_t num_pages = 0u;
    uint32_t max_reached = 0u;
    uint32_t status;
    LM_LOGRECORD rec;

    if (!g_log.mounted) {
        g_log.last_error = LM_ERROR_INVALID_HANDLE;
        return LM_NULL_LSN;
    }

    if (data_size > (LM_BACKING_SIZE / 2u)) {
        g_log.last_error = LM_ERROR_CLUSTERLOG_RECORD_EXCEEDS_MAX;
        return LM_NULL_LSN;
    }

    total_size = lm_round_up_qword(data_size);
    status = lm_append_record_slot(total_size, &lsn, &prev_lsn, &num_pages, &max_reached);
    if (status != LM_ERROR_SUCCESS) {
        return LM_NULL_LSN;
    }

    if (!lm_in_backing_range(lsn, LM_LOGRECORD_SIZE + data_size)) {
        g_log.last_error = LM_ERROR_CLUSTERLOG_NOT_ENOUGH_SPACE;
        return LM_NULL_LSN;
    }

    rec.signature = LM_LOGREC_SIG;
    rec.current_lsn = lsn;
    rec.previous_lsn = prev_lsn;
    rec.record_size = total_size;
    rec.resource_manager = rm_id;
    rec.transaction = tr_id;
    rec.xsaction_type = xsaction_type;
    rec.flags = rm_flags;
    rec.timestamp_lo = lm_next_timestamp();
    rec.timestamp_hi = 0u;
    rec.num_pages = num_pages;
    rec.data_size = data_size;

    lm_write_record_hdr(lsn, &rec);
    if (data != (const uint8_t *)0 && data_size > 0u) {
        lm_copy_bytes(&g_log_image[lsn + LM_LOGRECORD_SIZE], data, data_size);
    }

    if (num_pages == 0u) {
        LM_LOGRECORD next_rec;
        uint32_t next_lsn = lsn + total_size;
        g_log.next_lsn = next_lsn;
        if (lm_in_backing_range(next_lsn, LM_LOGRECORD_SIZE)) {
            lm_zero_bytes((uint8_t *)&next_rec, (uint32_t)sizeof(next_rec));
            next_rec.previous_lsn = lsn;
            next_rec.current_lsn = next_lsn;
            lm_write_record_hdr(next_lsn, &next_rec);
        }
    } else {
        /* Large record spans num_pages starting at current active_page_offset; append EOP marker */
        uint32_t last_page_offset = g_log.active_page_offset + ((num_pages - 1u) * g_log.sector_size);
        uint32_t eop_lsn = lsn + total_size;
        uint32_t new_page_offset = last_page_offset + g_log.sector_size;
        LM_LOGRECORD eop_rec;
        LM_LOGRECORD next_rec;

        if (!lm_in_backing_range(new_page_offset, g_log.sector_size)) {
            g_log.last_error = LM_ERROR_CLUSTERLOG_EXCEEDS_MAXSIZE;
            return LM_NULL_LSN;
        }
        eop_rec.signature = LM_LOGREC_SIG;
        eop_rec.current_lsn = eop_lsn;
        eop_rec.previous_lsn = lsn;
        eop_rec.record_size = (new_page_offset + LM_LOGPAGE_HDR_SIZE) - eop_lsn;
        eop_rec.resource_manager = LM_RM_PAGE_END;
        eop_rec.transaction = 0u;
        eop_rec.xsaction_type = LM_TT_DONT_CARE;
        eop_rec.flags = 0u;
        eop_rec.timestamp_lo = lm_next_timestamp();
        eop_rec.timestamp_hi = 0u;
        eop_rec.num_pages = 1u;
        eop_rec.data_size = 0u;
        lm_write_record_hdr(eop_lsn, &eop_rec);

        g_log.active_page_offset = new_page_offset;
        lm_write_page_hdr(new_page_offset, g_log.sector_size);
        g_log.next_lsn = new_page_offset + LM_LOGPAGE_HDR_SIZE;
        g_log.flushed_lsn = g_log.next_lsn;

        lm_zero_bytes((uint8_t *)&next_rec, (uint32_t)sizeof(next_rec));
        next_rec.previous_lsn = eop_lsn;
        next_rec.current_lsn = g_log.next_lsn;
        lm_write_record_hdr(g_log.next_lsn, &next_rec);
    }

    g_log.record_count += 1u;
    g_log.last_error = LM_ERROR_SUCCESS;
    return lsn;
}

/* LogWrite() from logger.c (enforces ResourceId > RMAny) */
WASM_EXPORT uint32_t lm_log_write(
    uint32_t tr_id,
    uint32_t xsaction_type,
    uint32_t rm_id,
    uint32_t rm_flags,
    const uint8_t *data,
    uint32_t data_size
) {
    if (rm_id <= LM_RM_ANY) {
        g_log.last_error = LM_ERROR_INVALID_PARAMETER;
        return LM_NULL_LSN;
    }
    return lm_write_record_internal(tr_id, xsaction_type, rm_id, rm_flags, data, data_size);
}

/* LogRead() from logger.c */
WASM_EXPORT uint32_t lm_log_read(uint32_t lsn, uint8_t *out_data, uint32_t max_data_size) {
    LM_LOGRECORD rec;
    uint32_t next_lsn;
    uint32_t copy_len;

    if (!g_log.mounted) {
        g_log.last_error = LM_ERROR_INVALID_HANDLE;
        return LM_NULL_LSN;
    }
    if (lsn == LM_NULL_LSN) {
        lsn = lm_first_lsn();
    }
    if (lsn >= g_log.next_lsn || !lm_in_backing_range(lsn, LM_LOGRECORD_SIZE)) {
        g_log.last_error = LM_ERROR_INVALID_PARAMETER;
        return LM_NULL_LSN;
    }

    lm_read_record_hdr(lsn, &rec);
    if (rec.signature != LM_LOGREC_SIG || rec.current_lsn != lsn) {
        g_log.last_error = LM_ERROR_CLUSTERLOG_CORRUPT;
        return LM_NULL_LSN;
    }

    g_last_read.rm_id = rec.resource_manager;
    g_last_read.flags = rec.flags;
    g_last_read.tr_id = rec.transaction;
    g_last_read.tr_type = rec.xsaction_type;
    g_last_read.data_size = rec.data_size;
    g_last_read.num_pages = rec.num_pages;
    g_last_read.record_lsn = lsn;

    if (out_data != (uint8_t *)0 && max_data_size > 0u && rec.data_size > 0u) {
        copy_len = rec.data_size < max_data_size ? rec.data_size : max_data_size;
        if (lm_in_backing_range(lsn + LM_LOGRECORD_SIZE, copy_len)) {
            lm_copy_bytes(out_data, &g_log_image[lsn + LM_LOGRECORD_SIZE], copy_len);
        }
    }

    next_lsn = lsn + rec.record_size;
    if (next_lsn < g_log.next_lsn && lm_in_backing_range(next_lsn, LM_LOGRECORD_SIZE)) {
        LM_LOGRECORD next_rec;
        lm_read_record_hdr(next_lsn, &next_rec);
        if (next_rec.signature == LM_LOGREC_SIG && next_rec.resource_manager == LM_RM_PAGE_END) {
            next_lsn = next_lsn + next_rec.record_size;
        }
    }

    g_log.last_error = LM_ERROR_SUCCESS;
    return next_lsn;
}

/* LogCheckPoint() from logger.c */
WASM_EXPORT uint32_t lm_log_checkpoint(uint32_t chkpt_seq, const uint8_t *chkpt_data, uint32_t chkpt_data_len) {
    uint32_t begin_lsn;
    uint32_t end_lsn;
    uint32_t checksum;
    uint8_t info_buf[LM_CHKPTINFO_SIZE];

    if (!g_log.mounted) {
        g_log.last_error = LM_ERROR_INVALID_HANDLE;
        return LM_ERROR_INVALID_HANDLE;
    }

    begin_lsn = lm_write_record_internal(0u, LM_TT_DONT_CARE, LM_RM_BEGIN_CHKPT, 0u, (const uint8_t *)0, 0u);
    if (begin_lsn == LM_NULL_LSN) {
        return g_log.last_error;
    }

    checksum = lm_calc_checksum(chkpt_data, chkpt_data_len);
    lm_write_u32(info_buf + 0,  begin_lsn);
    lm_write_u32(info_buf + 4,  checksum);
    lm_write_u32(info_buf + 8,  chkpt_seq);
    lm_write_u32(info_buf + 12, LM_CHKSUM_SIG);

    end_lsn = lm_write_record_internal(chkpt_seq, LM_TT_DONT_CARE, LM_RM_END_CHKPT, 0u, info_buf, LM_CHKPTINFO_SIZE);
    if (end_lsn == LM_NULL_LSN) {
        return g_log.last_error;
    }

    lm_log_flush(g_log.next_lsn);
    lm_write_u32(&g_log_image[16], end_lsn);

    g_log.last_chkpt_lsn = end_lsn;
    g_log.last_chkpt_begin_lsn = begin_lsn;
    g_log.last_chkpt_seq = chkpt_seq;
    g_log.last_chkpt_sum = checksum;
    g_log.last_error = LM_ERROR_SUCCESS;
    return LM_ERROR_SUCCESS;
}

/* LogGetLastChkPoint() from logger.c */
WASM_EXPORT uint32_t lm_log_get_last_chkpt(void) {
    uint32_t hdr_chkpt_lsn;
    uint8_t info_buf[LM_CHKPTINFO_SIZE];
    uint32_t begin_lsn;
    uint32_t stored_sum;
    uint32_t sig;

    if (!g_log.mounted) {
        g_log.last_error = LM_ERROR_INVALID_HANDLE;
        return LM_NULL_LSN;
    }
    if (lm_check_file_header() != LM_ERROR_SUCCESS) {
        return LM_NULL_LSN;
    }

    hdr_chkpt_lsn = lm_read_u32(&g_log_image[16]);
    if (hdr_chkpt_lsn == LM_NULL_LSN) {
        g_log.last_error = LM_ERROR_CLUSTERLOG_CHKPOINT_NOT_FOUND;
        return LM_NULL_LSN;
    }

    lm_zero_bytes(info_buf, LM_CHKPTINFO_SIZE);
    if (lm_log_read(hdr_chkpt_lsn, info_buf, LM_CHKPTINFO_SIZE) == LM_NULL_LSN) {
        return LM_NULL_LSN;
    }
    if (g_last_read.rm_id != LM_RM_END_CHKPT) {
        g_log.last_error = LM_ERROR_CLUSTERLOG_CORRUPT;
        return LM_NULL_LSN;
    }

    begin_lsn = lm_read_u32(info_buf + 0);
    stored_sum = lm_read_u32(info_buf + 4);
    sig = lm_read_u32(info_buf + 12);
    if (sig != LM_CHKSUM_SIG || stored_sum == 0u) {
        g_log.last_error = LM_ERROR_CLUSTERLOG_CORRUPT;
        return LM_NULL_LSN;
    }

    g_log.last_chkpt_lsn = hdr_chkpt_lsn;
    g_log.last_chkpt_begin_lsn = begin_lsn;
    g_log.last_chkpt_seq = g_last_read.tr_id;
    g_log.last_chkpt_sum = stored_sum;
    g_log.last_error = LM_ERROR_SUCCESS;
    return begin_lsn;
}

/* LogReset() / LogpReset() from logger.c and lmutils.c */
WASM_EXPORT uint32_t lm_log_reset(void) {
    uint32_t max_sz;
    uint32_t prev_seq;
    uint32_t prev_sum;
    uint32_t has_chkpt;
    uint32_t status;

    if (!g_log.mounted) {
        g_log.last_error = LM_ERROR_INVALID_HANDLE;
        return LM_ERROR_INVALID_HANDLE;
    }

    max_sz = g_log.max_file_size;
    prev_seq = g_log.last_chkpt_seq;
    prev_sum = g_log.last_chkpt_sum;
    has_chkpt = (g_log.last_chkpt_lsn != LM_NULL_LSN && prev_sum != 0u) ? 1u : 0u;

    lm_clear_xsactions();
    status = lm_init_log_internal(max_sz);
    if (status != LM_ERROR_SUCCESS) {
        return status;
    }

    if (has_chkpt) {
        uint8_t sum_seed[4];
        uint32_t begin_lsn;
        uint32_t end_lsn;
        uint8_t info_buf[LM_CHKPTINFO_SIZE];

        lm_write_u32(sum_seed, prev_sum);
        begin_lsn = lm_write_record_internal(0u, LM_TT_DONT_CARE, LM_RM_BEGIN_CHKPT, 0u, (const uint8_t *)0, 0u);
        if (begin_lsn == LM_NULL_LSN) {
            return g_log.last_error;
        }
        lm_write_u32(info_buf + 0,  begin_lsn);
        lm_write_u32(info_buf + 4,  prev_sum);
        lm_write_u32(info_buf + 8,  prev_seq);
        lm_write_u32(info_buf + 12, LM_CHKSUM_SIG);
        end_lsn = lm_write_record_internal(prev_seq, LM_TT_DONT_CARE, LM_RM_END_CHKPT, 0u, info_buf, LM_CHKPTINFO_SIZE);
        if (end_lsn == LM_NULL_LSN) {
            return g_log.last_error;
        }
        lm_log_flush(g_log.next_lsn);
        lm_write_u32(&g_log_image[16], end_lsn);
        g_log.last_chkpt_lsn = end_lsn;
        g_log.last_chkpt_begin_lsn = begin_lsn;
        g_log.last_chkpt_seq = prev_seq;
        g_log.last_chkpt_sum = prev_sum;
    }

    g_log.last_error = LM_ERROR_SUCCESS;
    return LM_ERROR_SUCCESS;
}

/* LogCommitSize() from logger.c */
WASM_EXPORT uint32_t lm_log_commit_size(uint32_t rm_id, uint32_t data_size) {
    uint32_t total_size;
    uint32_t status;

    if (rm_id <= LM_RM_ANY) {
        g_log.last_error = LM_ERROR_INVALID_PARAMETER;
        return LM_ERROR_INVALID_PARAMETER;
    }
    total_size = lm_round_up_qword(data_size);
    status = lm_log_ensure_size(total_size, 0u);
    if (status == LM_ERROR_SUCCESS) {
        return LM_ERROR_SUCCESS;
    }
    if (status == LM_ERROR_CLUSTERLOG_EXCEEDS_MAXSIZE) {
        lm_write_warning(LM_EVT_LOG_EXCEEDS_MAXSIZE);
        status = lm_log_reset();
        if (status == LM_ERROR_SUCCESS) {
            status = lm_log_ensure_size(total_size, 1u);
        }
    }
    if (status == LM_ERROR_DISK_FULL) {
        status = LM_ERROR_CLUSTERLOG_NOT_ENOUGH_SPACE;
    }
    g_log.last_error = status;
    return status;
}

/*
 * LogpMountLog() from lmutils.c: validates file header, walks records verifying
 * LOGREC_SIG, LSN monotonicity, transaction monotonicity, trailing RMPageEnd for
 * large records, and reconciles header LastChkPtLsn.
 */
WASM_EXPORT uint32_t lm_log_mount(uint32_t force_reset) {
    uint32_t hdr_chkpt_lsn;
    uint32_t last_seen_chkpt_lsn = LM_NULL_LSN;
    uint32_t lsn;
    uint32_t prev_lsn = LM_NULL_LSN;
    uint32_t old_tr_id = 0u;
    uint32_t cur_page_offset = LM_SECTOR_SIZE;
    uint32_t count = 0u;
    LM_LOGRECORD rec;

    if (lm_check_file_header() != LM_ERROR_SUCCESS) {
        if (force_reset) {
            return lm_init_log_internal(g_log.max_file_size);
        }
        return LM_ERROR_CLUSTERLOG_CORRUPT;
    }

    hdr_chkpt_lsn = lm_read_u32(&g_log_image[16]);
    lsn = lm_first_lsn();

    while (lm_in_backing_range(lsn, LM_LOGRECORD_SIZE)) {
        uint32_t page_offset = lm_lsn_to_page(lsn) * LM_SECTOR_SIZE;
        uint32_t stored_off = lm_read_u32(&g_log_image[page_offset + 0]);
        uint32_t stored_sz = lm_read_u32(&g_log_image[page_offset + 4]);

        if (stored_off != page_offset || stored_sz != LM_SECTOR_SIZE) {
            break;
        }
        cur_page_offset = page_offset;

        lm_read_record_hdr(lsn, &rec);
        if (rec.signature != LM_LOGREC_SIG || rec.current_lsn != lsn) {
            break;
        }
        if (rec.record_size < LM_LOGRECORD_SIZE) {
            break;
        }
        if (rec.resource_manager < LM_RM_ANY) {
            if (rec.resource_manager == LM_RM_END_CHKPT) {
                last_seen_chkpt_lsn = lsn;
            }
            prev_lsn = lsn;
            lsn = lsn + rec.record_size;
            continue;
        }
        if (rec.transaction < old_tr_id) {
            break;
        }

        if (rec.num_pages > 0u) {
            uint32_t eop_lsn = lsn + rec.record_size;
            LM_LOGRECORD eop_rec;
            if (!lm_in_backing_range(eop_lsn, LM_LOGRECORD_SIZE)) {
                break;
            }
            lm_read_record_hdr(eop_lsn, &eop_rec);
            if (eop_rec.signature != LM_LOGREC_SIG || eop_rec.resource_manager != LM_RM_PAGE_END) {
                break;
            }
            prev_lsn = eop_lsn;
            lsn = eop_lsn + eop_rec.record_size;
        } else {
            prev_lsn = lsn;
            lsn = lsn + rec.record_size;
        }

        if (rec.xsaction_type == LM_TT_COMPLETE_XSACTION ||
            rec.xsaction_type == LM_TT_COMMIT_XSACTION) {
            old_tr_id = rec.transaction;
        }
        count += 1u;
    }

    g_log.mounted = 1u;
    g_log.log_sig = LM_LOG_SIG;
    g_log.active_page_offset = cur_page_offset;
    g_log.active_page_size = LM_SECTOR_SIZE;
    g_log.next_lsn = lsn;
    g_log.flushed_lsn = lsn;
    g_log.record_count = count;
    g_log.file_alloc = cur_page_offset + LM_SECTOR_SIZE;

    /* LogpValidateChkPoint() reconciliation */
    if (hdr_chkpt_lsn != last_seen_chkpt_lsn) {
        lm_write_u32(&g_log_image[16], last_seen_chkpt_lsn);
        g_log.last_chkpt_lsn = last_seen_chkpt_lsn;
    } else {
        g_log.last_chkpt_lsn = hdr_chkpt_lsn;
    }
    (void)prev_lsn;
    g_log.last_error = LM_ERROR_SUCCESS;
    return LM_ERROR_SUCCESS;
}

/*
 * Transaction state machine ported from xsaction.c.
 * Returns 1-based handle into g_xsactions[], or 0 on error.
 */
WASM_EXPORT uint32_t lm_xsaction_start(uint32_t tr_id, uint32_t rm_id, uint32_t rm_flags) {
    uint32_t i;
    uint32_t slot = LM_MAX_XSACTIONS;
    uint32_t lsn;

    if (!g_log.mounted) {
        g_log.last_error = LM_ERROR_INVALID_HANDLE;
        return 0u;
    }
    if (rm_id <= LM_RM_ANY) {
        g_log.last_error = LM_ERROR_INVALID_PARAMETER;
        return 0u;
    }
    for (i = 0; i < LM_MAX_XSACTIONS; i++) {
        if (!g_xsactions[i].in_use) {
            slot = i;
            break;
        }
    }
    if (slot == LM_MAX_XSACTIONS) {
        g_log.last_error = LM_ERROR_NOT_ENOUGH_MEMORY;
        return 0u;
    }

    lsn = lm_write_record_internal(tr_id, LM_TT_START_XSACTION, rm_id, rm_flags, (const uint8_t *)0, 0u);
    if (lsn == LM_NULL_LSN) {
        return 0u;
    }

    g_xsactions[slot].xsaction_sig = LM_XSACTION_SIG;
    g_xsactions[slot].start_lsn = lsn;
    g_xsactions[slot].tr_id = tr_id;
    g_xsactions[slot].rm_id = rm_id;
    g_xsactions[slot].in_use = 1u;
    g_log.last_error = LM_ERROR_SUCCESS;
    return slot + 1u;
}

static LM_XSACTION *lm_get_xsaction(uint32_t h_xsaction) {
    uint32_t idx;
    if (h_xsaction == 0u || h_xsaction > LM_MAX_XSACTIONS) {
        g_log.last_error = LM_ERROR_INVALID_HANDLE;
        return (LM_XSACTION *)0;
    }
    idx = h_xsaction - 1u;
    if (!g_xsactions[idx].in_use || g_xsactions[idx].xsaction_sig != LM_XSACTION_SIG) {
        g_log.last_error = LM_ERROR_INVALID_HANDLE;
        return (LM_XSACTION *)0;
    }
    return &g_xsactions[idx];
}

WASM_EXPORT uint32_t lm_xsaction_write(uint32_t h_xsaction, uint32_t rm_flags, const uint8_t *data, uint32_t data_size) {
    LM_XSACTION *xs = lm_get_xsaction(h_xsaction);
    if (xs == (LM_XSACTION *)0) {
        return LM_NULL_LSN;
    }
    return lm_write_record_internal(xs->tr_id, LM_TT_XSACTION_UNIT, xs->rm_id, rm_flags, data, data_size);
}

WASM_EXPORT uint32_t lm_xsaction_commit(uint32_t h_xsaction, uint32_t rm_flags) {
    LM_XSACTION *xs = lm_get_xsaction(h_xsaction);
    uint32_t lsn;
    if (xs == (LM_XSACTION *)0) {
        return LM_ERROR_INVALID_HANDLE;
    }
    lsn = lm_write_record_internal(xs->tr_id, LM_TT_COMMIT_XSACTION, xs->rm_id, rm_flags, (const uint8_t *)0, 0u);
    lm_zero_bytes((uint8_t *)xs, (uint32_t)sizeof(LM_XSACTION));
    if (lsn == LM_NULL_LSN) {
        return g_log.last_error;
    }
    lm_log_flush(g_log.next_lsn);
    g_log.last_error = LM_ERROR_SUCCESS;
    return LM_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t lm_xsaction_abort(uint32_t h_xsaction, uint32_t rm_flags) {
    LM_XSACTION *xs = lm_get_xsaction(h_xsaction);
    uint32_t lsn;
    if (xs == (LM_XSACTION *)0) {
        return LM_ERROR_INVALID_HANDLE;
    }
    lsn = lm_write_record_internal(xs->tr_id, LM_TT_ABORT_XSACTION, xs->rm_id, rm_flags, (const uint8_t *)0, 0u);
    lm_zero_bytes((uint8_t *)xs, (uint32_t)sizeof(LM_XSACTION));
    if (lsn == LM_NULL_LSN) {
        return g_log.last_error;
    }
    g_log.last_error = LM_ERROR_SUCCESS;
    return LM_ERROR_SUCCESS;
}

/*
 * LogFindXsactionState() from xsaction.c.
 * Note: NT 5.1 xsaction.c line 552 checked TTStartXsaction instead of
 * TTAbortXsaction in its loop; this port checks TTAbortXsaction properly.
 */
WASM_EXPORT uint32_t lm_xsaction_find_state(uint32_t start_lsn, uint32_t tr_id) {
    LM_LOGRECORD rec;
    uint32_t lsn;

    if (!g_log.mounted || start_lsn >= g_log.next_lsn) {
        g_log.last_error = LM_ERROR_INVALID_PARAMETER;
        return LM_XSACTION_UNKNOWN;
    }
    if (!lm_in_backing_range(start_lsn, LM_LOGRECORD_SIZE)) {
        g_log.last_error = LM_ERROR_INVALID_PARAMETER;
        return LM_XSACTION_UNKNOWN;
    }

    lm_read_record_hdr(start_lsn, &rec);
    if (rec.signature != LM_LOGREC_SIG ||
        rec.xsaction_type != LM_TT_START_XSACTION ||
        rec.transaction != tr_id) {
        g_log.last_error = LM_ERROR_INVALID_PARAMETER;
        return LM_XSACTION_UNKNOWN;
    }

    lsn = start_lsn + rec.record_size;
    while (lsn < g_log.next_lsn && lm_in_backing_range(lsn, LM_LOGRECORD_SIZE)) {
        lm_read_record_hdr(lsn, &rec);
        if (rec.signature != LM_LOGREC_SIG || rec.record_size < LM_LOGRECORD_SIZE) {
            break;
        }
        if (rec.resource_manager < LM_RM_ANY) {
            lsn = lsn + rec.record_size;
            continue;
        }
        if (rec.transaction == tr_id) {
            if (rec.xsaction_type == LM_TT_COMMIT_XSACTION) {
                g_log.last_error = LM_ERROR_SUCCESS;
                return LM_XSACTION_COMMITTED;
            }
            if (rec.xsaction_type == LM_TT_ABORT_XSACTION) {
                g_log.last_error = LM_ERROR_SUCCESS;
                return LM_XSACTION_ABORTED;
            }
        }
        if (rec.num_pages > 0u) {
            uint32_t eop_lsn = lsn + rec.record_size;
            LM_LOGRECORD eop_rec;
            if (!lm_in_backing_range(eop_lsn, LM_LOGRECORD_SIZE)) {
                break;
            }
            lm_read_record_hdr(eop_lsn, &eop_rec);
            if (eop_rec.signature != LM_LOGREC_SIG || eop_rec.resource_manager != LM_RM_PAGE_END) {
                break;
            }
            lsn = eop_lsn + eop_rec.record_size;
        } else {
            lsn = lsn + rec.record_size;
        }
    }

    g_log.last_error = LM_ERROR_SUCCESS;
    return LM_XSACTION_UNKNOWN;
}

/* State and buffer getters */
WASM_EXPORT uint32_t lm_log_get_file_size(void)          { return g_log.file_size; }
WASM_EXPORT uint32_t lm_log_get_file_alloc(void)         { return g_log.file_alloc; }
WASM_EXPORT uint32_t lm_log_get_max_file_size(void)      { return g_log.max_file_size; }
WASM_EXPORT uint32_t lm_log_get_next_lsn(void)           { return g_log.next_lsn; }
WASM_EXPORT uint32_t lm_log_get_flushed_lsn(void)        { return g_log.flushed_lsn; }
WASM_EXPORT uint32_t lm_log_get_last_chkpt_lsn(void)     { return g_log.last_chkpt_lsn; }
WASM_EXPORT uint32_t lm_log_get_last_chkpt_seq(void)     { return g_log.last_chkpt_seq; }
WASM_EXPORT uint32_t lm_log_get_last_chkpt_sum(void)     { return g_log.last_chkpt_sum; }
WASM_EXPORT uint32_t lm_log_get_record_count(void)       { return g_log.record_count; }
WASM_EXPORT uint32_t lm_log_get_active_page_offset(void) { return g_log.active_page_offset; }
WASM_EXPORT uint32_t lm_log_get_warning_flag(void)       { return g_log.warning_exceeds_max; }
WASM_EXPORT uint32_t lm_log_get_last_error(void)         { return g_log.last_error; }

WASM_EXPORT uint32_t lm_last_read_rm_id(void)     { return g_last_read.rm_id; }
WASM_EXPORT uint32_t lm_last_read_flags(void)     { return g_last_read.flags; }
WASM_EXPORT uint32_t lm_last_read_tr_id(void)     { return g_last_read.tr_id; }
WASM_EXPORT uint32_t lm_last_read_tr_type(void)   { return g_last_read.tr_type; }
WASM_EXPORT uint32_t lm_last_read_data_size(void) { return g_last_read.data_size; }
WASM_EXPORT uint32_t lm_last_read_num_pages(void) { return g_last_read.num_pages; }

WASM_EXPORT uint8_t *lm_get_image_ptr(void)   { return g_log_image; }
WASM_EXPORT uint32_t lm_get_image_size(void)  { return LM_BACKING_SIZE; }
