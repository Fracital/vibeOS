/*
 * Standalone freestanding C -> WASM port of NT 5.1 SMB Mini-Redirector
 * (mrxsmb.sys) helpers.
 *
 * Source references in NT 5.1 (XPSP1):
 *   base/fs/rdr2/rdbss/smb.mrx/3connect.c  (BuildCanonicalNetRootInformation,
 *                                           CoreBuildTreeConnectSmb,
 *                                           LmBuildTreeConnectSmb,
 *                                           NtBuildTreeConnectSmb,
 *                                           s_NetRootTypeName)
 *   base/fs/rdr2/rdbss/smb.mrx/smbce.h     (SMB_DIALECT, SECURITY_MODE_*)
 *   base/fs/rdr2/rdbss/smb.mrx/smbcaps.h   (DF_* dialect capability flags)
 *   base/fs/rdr2/rdbss/smb.mrx/csc.h       (MRxSmbIsCscEnabled et al.,
 *                                           Shared/Exclusive_SmbFcbAcquire)
 *   base/fs/rdr2/rdbss/smb.mrx/bulkw.h     (SMB_WRITE_BULK_DATA_EXCHANGE)
 *   base/fs/rdr2/inc/mrxfcb.h              (NET_ROOT_DISK..NET_ROOT_WILD)
 *   public/internal/base/inc/smb.h         (SMB_COM_*, SMB_FLAGS_*,
 *                                           SMB_FLAGS2_*, SHARE_TYPE_NAME_*,
 *                                           TREE_CONNECT_ANDX_EXTENDED_RESPONSE)
 */

#include <stdint.h>

/* SMB1 header constants from public/internal/base/inc/smb.h */
#define SMB_HEADER_SIZE                     32U
#define SMB_PROTOCOL_ID_0                   0xFFU
#define SMB_PROTOCOL_ID_1                   0x53U /* 'S' */
#define SMB_PROTOCOL_ID_2                   0x4DU /* 'M' */
#define SMB_PROTOCOL_ID_3                   0x42U /* 'B' */

/* SMB_COM_* command codes from public/internal/base/inc/smb.h */
#define SMB_COM_CREATE_DIRECTORY            0x00U
#define SMB_COM_DELETE_DIRECTORY            0x01U
#define SMB_COM_OPEN                        0x02U
#define SMB_COM_CREATE                      0x03U
#define SMB_COM_CLOSE                       0x04U
#define SMB_COM_FLUSH                       0x05U
#define SMB_COM_DELETE                      0x06U
#define SMB_COM_RENAME                      0x07U
#define SMB_COM_QUERY_INFORMATION           0x08U
#define SMB_COM_SET_INFORMATION             0x09U
#define SMB_COM_CREATE_TEMPORARY            0x0EU
#define SMB_COM_CREATE_NEW                  0x0FU
#define SMB_COM_QUERY_INFORMATION_SRV       0x21U
#define SMB_COM_SET_INFORMATION2            0x22U
#define SMB_COM_QUERY_INFORMATION2          0x23U
#define SMB_COM_LOCKING_ANDX                0x24U
#define SMB_COM_TRANSACTION                 0x25U
#define SMB_COM_TRANSACTION_SECONDARY       0x26U
#define SMB_COM_ECHO                        0x2BU
#define SMB_COM_OPEN_ANDX                   0x2DU
#define SMB_COM_READ_ANDX                   0x2EU
#define SMB_COM_WRITE_ANDX                  0x2FU
#define SMB_COM_CLOSE_AND_TREE_DISC         0x31U
#define SMB_COM_TRANSACTION2                0x32U
#define SMB_COM_TRANSACTION2_SECONDARY      0x33U
#define SMB_COM_FIND_CLOSE2                 0x34U
#define SMB_COM_FIND_NOTIFY_CLOSE           0x35U
#define SMB_COM_TREE_CONNECT                0x70U
#define SMB_COM_TREE_DISCONNECT             0x71U
#define SMB_COM_NEGOTIATE                   0x72U
#define SMB_COM_SESSION_SETUP_ANDX          0x73U
#define SMB_COM_LOGOFF_ANDX                 0x74U
#define SMB_COM_TREE_CONNECT_ANDX           0x75U
#define SMB_COM_QUERY_INFORMATION_DISK      0x80U
#define SMB_COM_FIND                        0x82U
#define SMB_COM_FIND_UNIQUE                 0x83U
#define SMB_COM_FIND_CLOSE                  0x84U
#define SMB_COM_NT_TRANSACT                 0xA0U
#define SMB_COM_NT_TRANSACT_SECONDARY       0xA1U
#define SMB_COM_NT_CREATE_ANDX              0xA2U
#define SMB_COM_NT_CANCEL                   0xA4U
#define SMB_COM_OPEN_PRINT_FILE             0xC0U
#define SMB_COM_CLOSE_PRINT_FILE            0xC2U
#define SMB_COM_NO_ANDX_COMMAND             0xFFU

/* SMB_FLAGS_* from public/internal/base/inc/smb.h */
#define SMB_FLAGS_LOCK_AND_READ_OK          0x01U
#define SMB_FLAGS_SEND_NO_ACK               0x02U
#define SMB_FLAGS_CASE_INSENSITIVE          0x08U
#define SMB_FLAGS_CANONICALIZED_PATHS       0x10U
#define SMB_FLAGS_OPLOCK                    0x20U
#define SMB_FLAGS_OPLOCK_NOTIFY_ANY         0x40U
#define SMB_FLAGS_SERVER_TO_REDIR           0x80U

/* SMB_FLAGS2_* from public/internal/base/inc/smb.h */
#define SMB_FLAGS2_KNOWS_LONG_NAMES         0x0001U
#define SMB_FLAGS2_KNOWS_EAS                0x0002U
#define SMB_FLAGS2_SMB_SECURITY_SIGNATURE   0x0004U
#define SMB_FLAGS2_COMPRESSED               0x0008U
#define SMB_FLAGS2_IS_LONG_NAME             0x0040U
#define SMB_FLAGS2_REPARSE_PATH             0x0400U
#define SMB_FLAGS2_EXTENDED_SECURITY        0x0800U
#define SMB_FLAGS2_DFS                      0x1000U
#define SMB_FLAGS2_PAGING_IO                0x2000U
#define SMB_FLAGS2_NT_STATUS                0x4000U
#define SMB_FLAGS2_UNICODE                  0x8000U

/* TREE_CONNECT_ANDX flags from public/internal/base/inc/smb.h */
#define TREE_CONNECT_ANDX_DISCONNECT_TID    0x0001U
#define TREE_CONNECT_ANDX_EXTENDED_RESPONSE 0x0008U

/* NET_ROOT_TYPE from base/fs/rdr2/inc/mrxfcb.h */
#define NET_ROOT_DISK                       0U
#define NET_ROOT_PIPE                       1U
#define NET_ROOT_COMM                       2U
#define NET_ROOT_PRINT                      3U
#define NET_ROOT_WILD                       4U

/* SMB_DIALECT enum from base/fs/rdr2/rdbss/smb.mrx/smbce.h */
#define PCNET1_DIALECT                      0U
#define LANMAN10_DIALECT                    1U
#define WFW10_DIALECT                       2U
#define LANMAN12_DIALECT                    3U
#define LANMAN21_DIALECT                    4U
#define NTLANMAN_DIALECT                    5U
#define SMB_DIALECT_COUNT                   6U

/* SECURITY_MODE_* from base/fs/rdr2/rdbss/smb.mrx/smbce.h */
#define SECURITY_MODE_SHARE_LEVEL           0U
#define SECURITY_MODE_USER_LEVEL            1U

/* DF_* dialect flags from base/fs/rdr2/rdbss/smb.mrx/smbcaps.h */
#define DF_CORE                             0x00000001U
#define DF_MIXEDCASEPW                      0x00000002U
#define DF_OLDRAWIO                         0x00000004U
#define DF_NEWRAWIO                         0x00000008U
#define DF_LANMAN10                         0x00000010U
#define DF_LANMAN20                         0x00000020U
#define DF_MIXEDCASE                        0x00000040U
#define DF_LONGNAME                         0x00000080U
#define DF_EXTENDNEGOT                      0x00000100U
#define DF_LOCKREAD                         0x00000200U
#define DF_SECURITY                         0x00000400U
#define DF_NTPROTOCOL                       0x00000800U
#define DF_SUPPORTEA                        0x00001000U
#define DF_LANMAN21                         0x00002000U
#define DF_CANCEL                           0x00004000U
#define DF_UNICODE                          0x00008000U
#define DF_NTNEGOTIATE                      0x00010000U
#define DF_LARGE_FILES                      0x00020000U
#define DF_NT_SMBS                          0x00040000U
#define DF_RPC_REMOTE                       0x00080000U
#define DF_NT_STATUS                        0x00100000U
#define DF_OPLOCK_LVL2                      0x00200000U
#define DF_TIME_IS_UTC                      0x00400000U
#define DF_WFW                              0x00800000U
#define DF_EXTENDED_SECURITY                0x01000000U
#define DF_TRANS2_FSCTL                     0x02000000U
#define DF_DFS_TRANS2                       0x04000000U
#define DF_NT_FIND                          0x08000000U
#define DF_W95                              0x10000000U
#define DF_NT_INFO_PASSTHROUGH              0x20000000U
#define DF_LARGE_WRITEX                     0x40000000U
#define DF_OPLOCK                           0x80000000U

/* Command classification bitmask returned by mrxsmb_classify_cmd */
#define MRXSMB_CLS_CORE                     0x00000001U
#define MRXSMB_CLS_ANDX                     0x00000002U
#define MRXSMB_CLS_TRANS                    0x00000004U
#define MRXSMB_CLS_SESSION_TREE             0x00000008U
#define MRXSMB_CLS_FILE_IO                  0x00000010U
#define MRXSMB_CLS_DIRECTORY                0x00000020U
#define MRXSMB_CLS_PRINT                    0x00000040U
#define MRXSMB_CLS_NT_EXT                   0x00000080U
#define MRXSMB_CLS_CANCEL                   0x00000100U
#define MRXSMB_CLS_VALID                    0x80000000U

/* CSC flag bits mirroring globals in base/fs/rdr2/rdbss/smb.mrx/csc.h */
#define MRXSMB_CSC_FLAG_ENABLED             0x00000001U
#define MRXSMB_CSC_FLAG_DISCONNECTED        0x00000002U
#define MRXSMB_CSC_FLAG_TRANSITION_DEFAULT  0x00000004U
#define MRXSMB_CSC_FLAG_AUTODIAL            0x00000008U

/* Bulk write header alignment from SMB_WRITE_BULK_DATA_EXCHANGE (bulkw.h) */
#define MRXSMB_BULKW_MIN_HEADER_BYTES       (SMB_HEADER_SIZE + 16U)

/* Table limits */
#define MRXSMB_SCRATCH_SIZE                 4096U
#define MRXSMB_MAX_SESSIONS                 16U
#define MRXSMB_MAX_TREES                    32U
#define MRXSMB_MAX_FIDS                     64U

/* Stat IDs for mrxsmb_get_stat */
#define MRXSMB_STAT_HEADERS_BUILT           0U
#define MRXSMB_STAT_HEADERS_PARSED          1U
#define MRXSMB_STAT_PARSE_ERRORS            2U
#define MRXSMB_STAT_TREE_CONNECTS_BUILT     3U
#define MRXSMB_STAT_ACTIVE_SESSIONS         4U
#define MRXSMB_STAT_ACTIVE_TREES            5U
#define MRXSMB_STAT_ACTIVE_FIDS             6U
#define MRXSMB_STAT_BULKW_VALIDATED         7U

typedef struct {
    uint32_t in_use;
    uint32_t server_hash;
    uint32_t uid;
    uint32_t dialect;
    uint32_t security_mode;
} mrxsmb_session_t;

typedef struct {
    uint32_t in_use;
    uint32_t session_slot;
    uint32_t tid;
    uint32_t net_root_type;
    uint32_t csc_flags;
} mrxsmb_tree_t;

typedef struct {
    uint32_t in_use;
    uint32_t tree_slot;
    uint32_t fid;
    uint32_t access_mask;
    uint32_t csc_cached;
} mrxsmb_fid_t;

/* Static storage to keep the 64 KiB wasm stack clear. */
static uint8_t g_scratch[MRXSMB_SCRATCH_SIZE];
static mrxsmb_session_t g_sessions[MRXSMB_MAX_SESSIONS];
static mrxsmb_tree_t g_trees[MRXSMB_MAX_TREES];
static mrxsmb_fid_t g_fids[MRXSMB_MAX_FIDS];
static uint32_t g_csc_flags;

static uint32_t g_stat_headers_built;
static uint32_t g_stat_headers_parsed;
static uint32_t g_stat_parse_errors;
static uint32_t g_stat_tree_connects_built;
static uint32_t g_stat_bulkw_validated;

/* SHARE_TYPE_NAME_* table matching s_NetRootTypeName in 3connect.c */
static const char *const g_net_root_type_name[5] = {
    "A:",     /* SHARE_TYPE_NAME_DISK  */
    "IPC",    /* SHARE_TYPE_NAME_PIPE  */
    "COMM",   /* SHARE_TYPE_NAME_COMM  */
    "LPT1:",  /* SHARE_TYPE_NAME_PRINT */
    "?????"   /* SHARE_TYPE_NAME_WILD  */
};

/* Byte-level helpers avoid emitting memcpy/memset imports. */
static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static uint32_t cstr_len(const char *s) {
    uint32_t n = 0U;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static void put_u16_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8U) & 0xFFU);
}

static void put_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8U) & 0xFFU);
    p[2] = (uint8_t)((v >> 16U) & 0xFFU);
    p[3] = (uint8_t)((v >> 24U) & 0xFFU);
}

static uint32_t get_u16_le(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8U);
}

static uint32_t get_u32_le(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8U)
         | ((uint32_t)p[2] << 16U)
         | ((uint32_t)p[3] << 24U);
}

static uint32_t ascii_upcase(uint32_t ch) {
    if (ch >= (uint32_t)'a' && ch <= (uint32_t)'z') {
        return ch - 32U;
    }
    return ch;
}

/*
 * Write canonical net root path and optional ASCII service string into
 * g_scratch[pos..end], mirroring BuildCanonicalNetRootInformation (3connect.c).
 */
static uint32_t build_canonical_net_root(
    uint32_t pos,
    uint32_t end,
    uint32_t net_root_type,
    uint32_t unicode,
    uint32_t append_service,
    uint32_t unc_off,
    uint32_t unc_len,
    uint32_t *out_pos
) {
    uint32_t i;
    const char *svc;
    uint32_t svc_len;

    if (net_root_type > NET_ROOT_WILD) {
        return 0U;
    }
    if (unc_off > MRXSMB_SCRATCH_SIZE || unc_len > MRXSMB_SCRATCH_SIZE - unc_off) {
        return 0U;
    }
    if (pos > end) {
        return 0U;
    }

    if (unicode != 0U) {
        /* ALIGN_SMB_WSTR aligns on 2-byte boundary */
        if ((pos & 1U) != 0U) {
            if (pos >= end) {
                return 0U;
            }
            g_scratch[pos++] = 0U;
        }
        if (end - pos < 2U) {
            return 0U;
        }
        g_scratch[pos++] = (uint8_t)'\\';
        g_scratch[pos++] = 0U;

        for (i = 0U; i < unc_len; i++) {
            uint32_t ch = ascii_upcase((uint32_t)g_scratch[unc_off + i]);
            if (end - pos < 2U) {
                return 0U;
            }
            g_scratch[pos++] = (uint8_t)(ch & 0xFFU);
            g_scratch[pos++] = 0U;
        }
        if (end - pos < 2U) {
            return 0U;
        }
        g_scratch[pos++] = 0U;
        g_scratch[pos++] = 0U;
    } else {
        if (end - pos < 1U) {
            return 0U;
        }
        g_scratch[pos++] = (uint8_t)'\\';

        for (i = 0U; i < unc_len; i++) {
            uint32_t ch = ascii_upcase((uint32_t)g_scratch[unc_off + i]);
            if (end - pos < 1U) {
                return 0U;
            }
            g_scratch[pos++] = (uint8_t)(ch & 0xFFU);
        }
        if (end - pos < 1U) {
            return 0U;
        }
        g_scratch[pos++] = 0U;
    }

    if (append_service != 0U) {
        svc = g_net_root_type_name[net_root_type];
        svc_len = cstr_len(svc) + 1U;
        if (end - pos < svc_len) {
            return 0U;
        }
        for (i = 0U; i < svc_len; i++) {
            g_scratch[pos++] = (uint8_t)svc[i];
        }
    }

    *out_pos = pos;
    return 1U;
}

__attribute__((export_name("mrxsmb_reset")))
void mrxsmb_reset(void) {
    zero_bytes((uint8_t *)g_scratch, (uint32_t)sizeof(g_scratch));
    zero_bytes((uint8_t *)g_sessions, (uint32_t)sizeof(g_sessions));
    zero_bytes((uint8_t *)g_trees, (uint32_t)sizeof(g_trees));
    zero_bytes((uint8_t *)g_fids, (uint32_t)sizeof(g_fids));
    g_csc_flags = 0U;
    g_stat_headers_built = 0U;
    g_stat_headers_parsed = 0U;
    g_stat_parse_errors = 0U;
    g_stat_tree_connects_built = 0U;
    g_stat_bulkw_validated = 0U;
}

__attribute__((export_name("mrxsmb_get_scratch_ptr")))
uint32_t mrxsmb_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

__attribute__((export_name("mrxsmb_get_scratch_size")))
uint32_t mrxsmb_get_scratch_size(void) {
    return MRXSMB_SCRATCH_SIZE;
}

__attribute__((export_name("mrxsmb_header_build")))
uint32_t mrxsmb_header_build(
    uint32_t buf_off,
    uint32_t cmd,
    uint32_t status,
    uint32_t flags,
    uint32_t flags2,
    uint32_t tid,
    uint32_t pid,
    uint32_t uid,
    uint32_t mid
) {
    uint8_t *p;
    if (buf_off > MRXSMB_SCRATCH_SIZE || MRXSMB_SCRATCH_SIZE - buf_off < SMB_HEADER_SIZE) {
        return 0U;
    }
    p = &g_scratch[buf_off];
    zero_bytes(p, SMB_HEADER_SIZE);

    p[0] = SMB_PROTOCOL_ID_0;
    p[1] = SMB_PROTOCOL_ID_1;
    p[2] = SMB_PROTOCOL_ID_2;
    p[3] = SMB_PROTOCOL_ID_3;
    p[4] = (uint8_t)(cmd & 0xFFU);
    put_u32_le(&p[5], status);
    p[9] = (uint8_t)(flags & 0xFFU);
    put_u16_le(&p[10], flags2);
    /* PidHigh at offset 12, reserved signature at 14..21 */
    put_u16_le(&p[12], (pid >> 16U) & 0xFFFFU);
    put_u16_le(&p[24], tid);
    put_u16_le(&p[26], pid & 0xFFFFU);
    put_u16_le(&p[28], uid);
    put_u16_le(&p[30], mid);

    g_stat_headers_built++;
    return SMB_HEADER_SIZE;
}

/*
 * Parse SMB1 header at g_scratch[buf_off..buf_off+len] and write 9 uint32_t
 * fields to g_scratch[out_off..out_off+36]:
 *   [0] cmd, [1] status, [2] flags, [3] flags2,
 *   [4] tid, [5] pid (PidHigh << 16 | PidLow), [6] uid, [7] mid,
 *   [8] is_response (1 if SMB_FLAGS_SERVER_TO_REDIR set).
 */
__attribute__((export_name("mrxsmb_header_parse")))
uint32_t mrxsmb_header_parse(uint32_t buf_off, uint32_t len, uint32_t out_off) {
    const uint8_t *p;
    uint8_t *out;
    uint32_t flags;
    uint32_t pid_hi;
    uint32_t pid_lo;

    if (len < SMB_HEADER_SIZE) {
        g_stat_parse_errors++;
        return 0U;
    }
    if (buf_off > MRXSMB_SCRATCH_SIZE || MRXSMB_SCRATCH_SIZE - buf_off < len) {
        g_stat_parse_errors++;
        return 0U;
    }
    if (out_off > MRXSMB_SCRATCH_SIZE || MRXSMB_SCRATCH_SIZE - out_off < 36U) {
        g_stat_parse_errors++;
        return 0U;
    }

    p = &g_scratch[buf_off];
    if (p[0] != SMB_PROTOCOL_ID_0 || p[1] != SMB_PROTOCOL_ID_1 ||
        p[2] != SMB_PROTOCOL_ID_2 || p[3] != SMB_PROTOCOL_ID_3) {
        g_stat_parse_errors++;
        return 0U;
    }

    flags = (uint32_t)p[9];
    pid_hi = get_u16_le(&p[12]);
    pid_lo = get_u16_le(&p[26]);

    out = &g_scratch[out_off];
    put_u32_le(&out[0], (uint32_t)p[4]);
    put_u32_le(&out[4], get_u32_le(&p[5]));
    put_u32_le(&out[8], flags);
    put_u32_le(&out[12], get_u16_le(&p[10]));
    put_u32_le(&out[16], get_u16_le(&p[24]));
    put_u32_le(&out[20], (pid_hi << 16U) | pid_lo);
    put_u32_le(&out[24], get_u16_le(&p[28]));
    put_u32_le(&out[28], get_u16_le(&p[30]));
    put_u32_le(&out[32], (flags & SMB_FLAGS_SERVER_TO_REDIR) != 0U ? 1U : 0U);

    g_stat_headers_parsed++;
    return 1U;
}

__attribute__((export_name("mrxsmb_cmd_is_andx")))
uint32_t mrxsmb_cmd_is_andx(uint32_t cmd) {
    switch (cmd & 0xFFU) {
        case SMB_COM_LOCKING_ANDX:
        case SMB_COM_OPEN_ANDX:
        case SMB_COM_READ_ANDX:
        case SMB_COM_WRITE_ANDX:
        case SMB_COM_SESSION_SETUP_ANDX:
        case SMB_COM_LOGOFF_ANDX:
        case SMB_COM_TREE_CONNECT_ANDX:
        case SMB_COM_NT_CREATE_ANDX:
            return 1U;
        default:
            return 0U;
    }
}

__attribute__((export_name("mrxsmb_classify_cmd")))
uint32_t mrxsmb_classify_cmd(uint32_t cmd) {
    uint32_t c = cmd & 0xFFU;
    uint32_t mask = 0U;

    if (mrxsmb_cmd_is_andx(c) != 0U) {
        mask |= MRXSMB_CLS_ANDX;
    }

    switch (c) {
        case SMB_COM_CREATE_DIRECTORY:
        case SMB_COM_DELETE_DIRECTORY:
        case SMB_COM_FIND:
        case SMB_COM_FIND_UNIQUE:
        case SMB_COM_FIND_CLOSE:
        case SMB_COM_FIND_CLOSE2:
        case SMB_COM_FIND_NOTIFY_CLOSE:
            return mask | MRXSMB_CLS_VALID | MRXSMB_CLS_DIRECTORY;

        case SMB_COM_OPEN:
        case SMB_COM_CREATE:
        case SMB_COM_CLOSE:
        case SMB_COM_FLUSH:
        case SMB_COM_DELETE:
        case SMB_COM_RENAME:
        case SMB_COM_QUERY_INFORMATION:
        case SMB_COM_SET_INFORMATION:
        case SMB_COM_CREATE_TEMPORARY:
        case SMB_COM_CREATE_NEW:
        case SMB_COM_QUERY_INFORMATION2:
        case SMB_COM_SET_INFORMATION2:
            return mask | MRXSMB_CLS_VALID | MRXSMB_CLS_CORE | MRXSMB_CLS_FILE_IO;

        case SMB_COM_LOCKING_ANDX:
        case SMB_COM_OPEN_ANDX:
        case SMB_COM_READ_ANDX:
        case SMB_COM_WRITE_ANDX:
            return mask | MRXSMB_CLS_VALID | MRXSMB_CLS_FILE_IO;

        case SMB_COM_CLOSE_AND_TREE_DISC:
            return mask | MRXSMB_CLS_VALID | MRXSMB_CLS_FILE_IO | MRXSMB_CLS_SESSION_TREE;

        case SMB_COM_NEGOTIATE:
        case SMB_COM_SESSION_SETUP_ANDX:
        case SMB_COM_LOGOFF_ANDX:
        case SMB_COM_TREE_CONNECT:
        case SMB_COM_TREE_CONNECT_ANDX:
        case SMB_COM_TREE_DISCONNECT:
        case SMB_COM_ECHO:
            return mask | MRXSMB_CLS_VALID | MRXSMB_CLS_SESSION_TREE;

        case SMB_COM_QUERY_INFORMATION_SRV:
        case SMB_COM_QUERY_INFORMATION_DISK:
            return mask | MRXSMB_CLS_VALID | MRXSMB_CLS_CORE;

        case SMB_COM_TRANSACTION:
        case SMB_COM_TRANSACTION_SECONDARY:
        case SMB_COM_TRANSACTION2:
        case SMB_COM_TRANSACTION2_SECONDARY:
            return mask | MRXSMB_CLS_VALID | MRXSMB_CLS_TRANS;

        case SMB_COM_NT_TRANSACT:
        case SMB_COM_NT_TRANSACT_SECONDARY:
            return mask | MRXSMB_CLS_VALID | MRXSMB_CLS_TRANS | MRXSMB_CLS_NT_EXT;

        case SMB_COM_NT_CREATE_ANDX:
            return mask | MRXSMB_CLS_VALID | MRXSMB_CLS_FILE_IO | MRXSMB_CLS_NT_EXT;

        case SMB_COM_NT_CANCEL:
            return mask | MRXSMB_CLS_VALID | MRXSMB_CLS_CANCEL | MRXSMB_CLS_NT_EXT;

        case SMB_COM_OPEN_PRINT_FILE:
        case SMB_COM_CLOSE_PRINT_FILE:
            return mask | MRXSMB_CLS_VALID | MRXSMB_CLS_PRINT;

        default:
            return 0U;
    }
}

/*
 * Choose highest mutually supported SMB_DIALECT (smbce.h).
 * Returns 0xFFFFFFFF if no dialect bit overlaps.
 */
__attribute__((export_name("mrxsmb_select_dialect")))
uint32_t mrxsmb_select_dialect(uint32_t client_mask, uint32_t server_mask) {
    uint32_t common = client_mask & server_mask;
    uint32_t d = SMB_DIALECT_COUNT;
    while (d > 0U) {
        d--;
        if ((common & (1U << d)) != 0U) {
            return d;
        }
    }
    return 0xFFFFFFFFU;
}

/*
 * Infer base DF_* capabilities (smbcaps.h) for a negotiated SMB_DIALECT.
 */
__attribute__((export_name("mrxsmb_dialect_flags")))
uint32_t mrxsmb_dialect_flags(uint32_t dialect) {
    switch (dialect) {
        case PCNET1_DIALECT:
            return DF_CORE;
        case LANMAN10_DIALECT:
            return DF_LANMAN10 | DF_MIXEDCASEPW | DF_LOCKREAD | DF_EXTENDNEGOT;
        case WFW10_DIALECT:
            return DF_LANMAN10 | DF_LANMAN20 | DF_WFW | DF_MIXEDCASE | DF_LONGNAME | DF_LOCKREAD;
        case LANMAN12_DIALECT:
            return DF_LANMAN10 | DF_LANMAN20 | DF_MIXEDCASE | DF_LONGNAME | DF_SUPPORTEA | DF_LOCKREAD | DF_SECURITY;
        case LANMAN21_DIALECT:
            return DF_LANMAN10 | DF_LANMAN20 | DF_LANMAN21 | DF_MIXEDCASE | DF_LONGNAME | DF_SUPPORTEA | DF_LOCKREAD | DF_SECURITY | DF_RPC_REMOTE;
        case NTLANMAN_DIALECT:
            return DF_LANMAN10 | DF_LANMAN20 | DF_LANMAN21 | DF_MIXEDCASE | DF_LONGNAME | DF_SUPPORTEA | DF_LOCKREAD | DF_SECURITY | DF_NTPROTOCOL | DF_NTNEGOTIATE | DF_NT_SMBS | DF_NT_STATUS | DF_UNICODE | DF_CANCEL | DF_LARGE_FILES | DF_NT_FIND;
        default:
            return 0U;
    }
}

__attribute__((export_name("mrxsmb_share_type_name_len")))
uint32_t mrxsmb_share_type_name_len(uint32_t net_root_type) {
    if (net_root_type > NET_ROOT_WILD) {
        return 0U;
    }
    return cstr_len(g_net_root_type_name[net_root_type]) + 1U;
}

/*
 * Build SMB_COM_TREE_CONNECT (CoreBuildTreeConnectSmb in 3connect.c):
 *   WordCount = 0
 *   ByteCount = payload length
 *   Buffer = 0x04 <netname\0> 0x04 <\0> 0x04 <service\0>
 * Returns total bytes written starting at buf_off, or 0 on overflow.
 */
__attribute__((export_name("mrxsmb_build_core_tree_connect")))
uint32_t mrxsmb_build_core_tree_connect(
    uint32_t buf_off,
    uint32_t buf_cap,
    uint32_t net_root_type,
    uint32_t unc_off,
    uint32_t unc_len
) {
    uint32_t end;
    uint32_t pos;
    uint32_t i;
    const char *svc;
    uint32_t svc_len;

    if (net_root_type > NET_ROOT_WILD) {
        return 0U;
    }
    if (buf_off > MRXSMB_SCRATCH_SIZE || buf_cap > MRXSMB_SCRATCH_SIZE - buf_off || buf_cap < 4U) {
        return 0U;
    }

    end = buf_off + buf_cap;
    g_scratch[buf_off] = 0U; /* WordCount = 0 */
    pos = buf_off + 3U;      /* skip WordCount (1) + ByteCount (2) */

    if (end - pos < 1U) {
        return 0U;
    }
    g_scratch[pos++] = 0x04U; /* ASCII string format tag */

    if (build_canonical_net_root(pos, end, net_root_type, 0U, 0U, unc_off, unc_len, &pos) == 0U) {
        return 0U;
    }

    /* Empty password field (0x04 + '\0') for user-level / guest connect */
    if (end - pos < 2U) {
        return 0U;
    }
    g_scratch[pos++] = 0x04U;
    g_scratch[pos++] = 0x00U;

    /* Service string (0x04 + s_NetRootTypeName[NetRootType] + '\0') */
    svc = g_net_root_type_name[net_root_type];
    svc_len = cstr_len(svc) + 1U;
    if (end - pos < 1U + svc_len) {
        return 0U;
    }
    g_scratch[pos++] = 0x04U;
    for (i = 0U; i < svc_len; i++) {
        g_scratch[pos++] = (uint8_t)svc[i];
    }

    put_u16_le(&g_scratch[buf_off + 1U], pos - (buf_off + 3U));
    g_stat_tree_connects_built++;
    return pos - buf_off;
}

/*
 * Build SMB_COM_TREE_CONNECT_ANDX (LmBuildTreeConnectSmb /
 * NtBuildTreeConnectSmb in 3connect.c):
 *   WordCount = 4
 *   AndXCommand = 0xFF, AndXReserved = 0, AndXOffset = 0
 *   Flags = TREE_CONNECT_ANDX_EXTENDED_RESPONSE (when dialect >= NTLANMAN)
 *   PasswordLength = 1 (single NUL byte for user-level security)
 *   ByteCount = payload length
 * Returns total bytes written starting at buf_off, or 0 on overflow.
 */
__attribute__((export_name("mrxsmb_build_tree_connect_andx")))
uint32_t mrxsmb_build_tree_connect_andx(
    uint32_t buf_off,
    uint32_t buf_cap,
    uint32_t dialect,
    uint32_t security_mode,
    uint32_t net_root_type,
    uint32_t unicode,
    uint32_t unc_off,
    uint32_t unc_len
) {
    uint32_t end;
    uint32_t pos;
    uint32_t flags = 0U;
    uint32_t effective_type = net_root_type;

    (void)security_mode;

    if (net_root_type > NET_ROOT_WILD) {
        return 0U;
    }
    /* REQ_TREE_CONNECT_ANDX header before Buffer is 11 bytes. */
    if (buf_off > MRXSMB_SCRATCH_SIZE || buf_cap > MRXSMB_SCRATCH_SIZE - buf_off || buf_cap < 12U) {
        return 0U;
    }

    if (dialect >= NTLANMAN_DIALECT) {
        flags = TREE_CONNECT_ANDX_EXTENDED_RESPONSE;
        effective_type = NET_ROOT_WILD;
    }

    end = buf_off + buf_cap;
    g_scratch[buf_off + 0U] = 4U;                      /* WordCount */
    g_scratch[buf_off + 1U] = SMB_COM_NO_ANDX_COMMAND; /* AndXCommand */
    g_scratch[buf_off + 2U] = 0U;                      /* AndXReserved */
    put_u16_le(&g_scratch[buf_off + 3U], 0U);          /* AndXOffset */
    put_u16_le(&g_scratch[buf_off + 5U], flags);       /* Flags */
    put_u16_le(&g_scratch[buf_off + 7U], 1U);          /* PasswordLength */

    pos = buf_off + 11U;
    g_scratch[pos++] = 0U; /* NUL password for user-level security */

    if (build_canonical_net_root(
            pos,
            end,
            effective_type,
            unicode != 0U ? 1U : 0U,
            1U,
            unc_off,
            unc_len,
            &pos) == 0U) {
        return 0U;
    }

    put_u16_le(&g_scratch[buf_off + 9U], pos - (buf_off + 11U));
    g_stat_tree_connects_built++;
    return pos - buf_off;
}

__attribute__((export_name("mrxsmb_session_alloc")))
uint32_t mrxsmb_session_alloc(
    uint32_t server_hash,
    uint32_t uid,
    uint32_t dialect,
    uint32_t security_mode
) {
    uint32_t i;
    if (dialect >= SMB_DIALECT_COUNT) {
        return 0U;
    }
    for (i = 0U; i < MRXSMB_MAX_SESSIONS; i++) {
        if (g_sessions[i].in_use == 0U) {
            g_sessions[i].in_use = 1U;
            g_sessions[i].server_hash = server_hash;
            g_sessions[i].uid = uid & 0xFFFFU;
            g_sessions[i].dialect = dialect;
            g_sessions[i].security_mode = security_mode;
            return i + 1U;
        }
    }
    return 0U;
}

__attribute__((export_name("mrxsmb_tree_disconnect")))
uint32_t mrxsmb_tree_disconnect(uint32_t tree_slot) {
    uint32_t i;
    uint32_t idx;
    if (tree_slot == 0U || tree_slot > MRXSMB_MAX_TREES) {
        return 0U;
    }
    idx = tree_slot - 1U;
    if (g_trees[idx].in_use == 0U) {
        return 0U;
    }
    for (i = 0U; i < MRXSMB_MAX_FIDS; i++) {
        if (g_fids[i].in_use != 0U && g_fids[i].tree_slot == tree_slot) {
            g_fids[i].in_use = 0U;
            g_fids[i].tree_slot = 0U;
            g_fids[i].fid = 0U;
            g_fids[i].access_mask = 0U;
            g_fids[i].csc_cached = 0U;
        }
    }
    g_trees[idx].in_use = 0U;
    g_trees[idx].session_slot = 0U;
    g_trees[idx].tid = 0U;
    g_trees[idx].net_root_type = 0U;
    g_trees[idx].csc_flags = 0U;
    return 1U;
}

__attribute__((export_name("mrxsmb_session_close")))
uint32_t mrxsmb_session_close(uint32_t session_slot) {
    uint32_t i;
    uint32_t idx;
    if (session_slot == 0U || session_slot > MRXSMB_MAX_SESSIONS) {
        return 0U;
    }
    idx = session_slot - 1U;
    if (g_sessions[idx].in_use == 0U) {
        return 0U;
    }
    for (i = 0U; i < MRXSMB_MAX_TREES; i++) {
        if (g_trees[i].in_use != 0U && g_trees[i].session_slot == session_slot) {
            (void)mrxsmb_tree_disconnect(i + 1U);
        }
    }
    g_sessions[idx].in_use = 0U;
    g_sessions[idx].server_hash = 0U;
    g_sessions[idx].uid = 0U;
    g_sessions[idx].dialect = 0U;
    g_sessions[idx].security_mode = 0U;
    return 1U;
}

__attribute__((export_name("mrxsmb_tree_connect")))
uint32_t mrxsmb_tree_connect(
    uint32_t session_slot,
    uint32_t tid,
    uint32_t net_root_type,
    uint32_t csc_flags
) {
    uint32_t i;
    if (session_slot == 0U || session_slot > MRXSMB_MAX_SESSIONS) {
        return 0U;
    }
    if (g_sessions[session_slot - 1U].in_use == 0U || net_root_type > NET_ROOT_WILD) {
        return 0U;
    }
    for (i = 0U; i < MRXSMB_MAX_TREES; i++) {
        if (g_trees[i].in_use == 0U) {
            g_trees[i].in_use = 1U;
            g_trees[i].session_slot = session_slot;
            g_trees[i].tid = tid & 0xFFFFU;
            g_trees[i].net_root_type = net_root_type;
            g_trees[i].csc_flags = csc_flags;
            return i + 1U;
        }
    }
    return 0U;
}

__attribute__((export_name("mrxsmb_fid_open")))
uint32_t mrxsmb_fid_open(
    uint32_t tree_slot,
    uint32_t fid,
    uint32_t access_mask,
    uint32_t csc_cached
) {
    uint32_t i;
    if (tree_slot == 0U || tree_slot > MRXSMB_MAX_TREES) {
        return 0U;
    }
    if (g_trees[tree_slot - 1U].in_use == 0U) {
        return 0U;
    }
    for (i = 0U; i < MRXSMB_MAX_FIDS; i++) {
        if (g_fids[i].in_use == 0U) {
            g_fids[i].in_use = 1U;
            g_fids[i].tree_slot = tree_slot;
            g_fids[i].fid = fid & 0xFFFFU;
            g_fids[i].access_mask = access_mask;
            g_fids[i].csc_cached = csc_cached != 0U ? 1U : 0U;
            return i + 1U;
        }
    }
    return 0U;
}

__attribute__((export_name("mrxsmb_fid_close")))
uint32_t mrxsmb_fid_close(uint32_t fid_slot) {
    uint32_t idx;
    if (fid_slot == 0U || fid_slot > MRXSMB_MAX_FIDS) {
        return 0U;
    }
    idx = fid_slot - 1U;
    if (g_fids[idx].in_use == 0U) {
        return 0U;
    }
    g_fids[idx].in_use = 0U;
    g_fids[idx].tree_slot = 0U;
    g_fids[idx].fid = 0U;
    g_fids[idx].access_mask = 0U;
    g_fids[idx].csc_cached = 0U;
    return 1U;
}

/* CSC flag accessors mirroring globals in base/fs/rdr2/rdbss/smb.mrx/csc.h */
__attribute__((export_name("mrxsmb_csc_set_flags")))
void mrxsmb_csc_set_flags(
    uint32_t enabled,
    uint32_t disconnected,
    uint32_t transition_default,
    uint32_t autodial
) {
    uint32_t flags = 0U;
    if (enabled != 0U) {
        flags |= MRXSMB_CSC_FLAG_ENABLED;
    }
    if (disconnected != 0U) {
        flags |= MRXSMB_CSC_FLAG_DISCONNECTED;
    }
    if (transition_default != 0U) {
        flags |= MRXSMB_CSC_FLAG_TRANSITION_DEFAULT;
    }
    if (autodial != 0U) {
        flags |= MRXSMB_CSC_FLAG_AUTODIAL;
    }
    g_csc_flags = flags;
}

__attribute__((export_name("mrxsmb_csc_get_flags")))
uint32_t mrxsmb_csc_get_flags(void) {
    return g_csc_flags;
}

/* Validate SMB_WRITE_BULK_DATA_EXCHANGE sizing constraints from bulkw.h */
__attribute__((export_name("mrxsmb_bulkw_validate")))
uint32_t mrxsmb_bulkw_validate(
    uint32_t request_len,
    uint32_t data_len,
    uint32_t max_write
) {
    if (request_len < MRXSMB_BULKW_MIN_HEADER_BYTES) {
        return 0U;
    }
    if ((request_len & 3U) != 0U) {
        return 0U;
    }
    if (data_len == 0U || max_write == 0U || data_len > max_write) {
        return 0U;
    }
    g_stat_bulkw_validated++;
    return 1U;
}

__attribute__((export_name("mrxsmb_get_stat")))
uint32_t mrxsmb_get_stat(uint32_t stat_id) {
    uint32_t i;
    uint32_t count = 0U;
    switch (stat_id) {
        case MRXSMB_STAT_HEADERS_BUILT:
            return g_stat_headers_built;
        case MRXSMB_STAT_HEADERS_PARSED:
            return g_stat_headers_parsed;
        case MRXSMB_STAT_PARSE_ERRORS:
            return g_stat_parse_errors;
        case MRXSMB_STAT_TREE_CONNECTS_BUILT:
            return g_stat_tree_connects_built;
        case MRXSMB_STAT_ACTIVE_SESSIONS:
            for (i = 0U; i < MRXSMB_MAX_SESSIONS; i++) {
                count += g_sessions[i].in_use;
            }
            return count;
        case MRXSMB_STAT_ACTIVE_TREES:
            for (i = 0U; i < MRXSMB_MAX_TREES; i++) {
                count += g_trees[i].in_use;
            }
            return count;
        case MRXSMB_STAT_ACTIVE_FIDS:
            for (i = 0U; i < MRXSMB_MAX_FIDS; i++) {
                count += g_fids[i].in_use;
            }
            return count;
        case MRXSMB_STAT_BULKW_VALIDATED:
            return g_stat_bulkw_validated;
        default:
            return 0U;
    }
}
