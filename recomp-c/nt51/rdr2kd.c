/*
 * NT 5.1 RDR2 kernel debugger formatter (rdr2kd) freestanding WASM module.
 *
 * Ported constants, structure descriptors, node-type classifiers, flag
 * decoders, and persistent follow-on state from:
 *   base/fs/rdr2/rdr2kd/rdr2kd.h
 *   base/fs/rdr2/rdr2kd/rdr2kd.c
 *   base/fs/rdr2/rdr2kd/kdextlib.h
 *   base/fs/rdr2/rdr2kd/kdextlib.c
 *   base/fs/rdr2/inc/nodetype.h
 *   base/fs/rdr2/inc/fcb.h
 *   base/fs/rdr2/inc/mrxfcb.h
 *   base/fs/rdr2/inc/rxcontx.h
 *   base/fs/rdr2/inc/rxdata.h
 *   base/fs/rdr2/rdbss/smb.mrx/smbpoolt.h
 *   base/fs/rdr2/rdbss/smb.mrx/smbcedbp.h
 *   base/fs/rdr2/rdbss/smb.mrx/smbxchng.h
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* base/fs/rdr2/inc/nodetype.h */
#define NTC_UNDEFINED                    0x0000U
#define RDBSS_STORAGE_NTC(x)             (0xec00U + (x))

#define RDBSS_NTC_STORAGE_TYPE_UNKNOWN   RDBSS_STORAGE_NTC(0)
#define RDBSS_NTC_STORAGE_TYPE_DIRECTORY RDBSS_STORAGE_NTC(2)
#define RDBSS_NTC_STORAGE_TYPE_FILE      RDBSS_STORAGE_NTC(3)
#define RDBSS_NTC_SPOOLFILE              RDBSS_STORAGE_NTC(0xfc)
#define RDBSS_NTC_MAILSLOT               RDBSS_STORAGE_NTC(0xfd)
#define RDBSS_NTC_IPC_SHARE              RDBSS_STORAGE_NTC(0xfe)
#define RDBSS_NTC_OPENTARGETDIR_FCB      RDBSS_STORAGE_NTC(0xff)

#define RDBSS_NTC_DATA_HEADER            0xeb00U
#define RDBSS_NTC_VCB                    0xeb01U
#define RDBSS_NTC_ROOT_DCB               0xeb04U
#define RDBSS_NTC_FOBX                   0xeb07U
#define RDBSS_NTC_RX_CONTEXT             0xeb08U
#define RDBSS_NTC_FCB_TABLE              0xeb09U
#define RDBSS_NTC_FCB_TABLE_ENTRY        0xeb0aU
#define RDBSS_NTC_PREFIX_TABLE           0xeb0dU
#define RDBSS_NTC_PREFIX_ENTRY           0xeb0eU
#define RDBSS_NTC_SRVCALL                0xeb10U
#define RDBSS_NTC_NETROOT                0xeb11U
#define RDBSS_NTC_V_NETROOT              0xeb12U
#define RDBSS_NTC_SRVOPEN                0xeb1cU
#define RDBSS_NTC_INTERNAL_SRVOPEN       0xeb1dU
#define RDBSS_NTC_VOLUME_FCB             0xeb1fU
#define RDBSS_NTC_RXCE_TRANSPORT         0xeb71U
#define RDBSS_NTC_RXCE_ADDRESS           0xeb72U
#define RDBSS_NTC_RXCE_CONNECTION        0xeb73U
#define RDBSS_NTC_RXCE_VC                0xeb74U
#define RDBSS_NTC_DEVICE_FCB             0xeb9aU
#define RDBSS_NTC_NONPAGED_FCB           0xebfdU
#define RDBSS_NTC_COMMON_DISPATCH        0xebfeU
#define RDBSS_NTC_MINIRDR_DISPATCH       0xebffU

#define RX_SCAVENGER_MASK                0x1000U

/* base/fs/rdr2/inc/nodetype.h: RDBSS_BUG_CHECK_CODES */
#define RDBSS_BUG_CHECK_FCBSTRUC         0xfcb00000U
#define RDBSS_BUG_CHECK_CACHESUP         0xca550000U
#define RDBSS_BUG_CHECK_CLEANUP          0xc1ee0000U
#define RDBSS_BUG_CHECK_CLOSE            0xc10e0000U
#define RDBSS_BUG_CHECK_NTEXCEPT         0xbaad0000U

/* base/fs/rdr2/rdbss/smb.mrx/smbpoolt.h */
#define SMB_EXCHANGE_CATEGORY             0xedU
#define SMB_CONNECTION_ENGINE_DB_CATEGORY 0xeaU
#define SMB_EXCHANGE_NTC(x)               ((SMB_EXCHANGE_CATEGORY << 8) | (x))
#define SMB_CONNECTION_ENGINE_NTC(x)      ((SMB_CONNECTION_ENGINE_DB_CATEGORY << 8) | (x))
#define SMB_NTC_STUFFERSTATE              0xed80U

/* base/fs/rdr2/rdbss/smb.mrx/smbcedbp.h: SMBCEDB_OBJECT_TYPE */
#define SMBCEDB_OT_SERVER                 0U
#define SMBCEDB_OT_NETROOT                1U
#define SMBCEDB_OT_SESSION                2U
#define SMBCEDB_OT_REQUEST                3U
#define SMBCEDB_OT_VNETROOTCONTEXT        4U
#define SMBCEDB_OT_SENTINEL               5U
#define SMBCEDB_OT_TRANSPORT              6U

/* base/fs/rdr2/rdbss/smb.mrx/smbxchng.h: SMB_EXCHANGE_TYPE */
#define CONSTRUCT_NETROOT_EXCHANGE        0U
#define ORDINARY_EXCHANGE                 1U
#define TRANSACT_EXCHANGE                 2U
#define EXTENDED_SESSION_SETUP_EXCHANGE   3U
#define ADMIN_EXCHANGE                    4U
#define SENTINEL_EXCHANGE                 5U

/* base/fs/rdr2/inc/rxdata.h: RX_PROCESSOR_ARCHITECTURE_* */
#define RX_PROCESSOR_ARCHITECTURE_INTEL   0U
#define RX_PROCESSOR_ARCHITECTURE_MIPS    1U
#define RX_PROCESSOR_ARCHITECTURE_ALPHA   2U
#define RX_PROCESSOR_ARCHITECTURE_PPC     3U
#define RX_PROCESSOR_ARCHITECTURE_UNKNOWN 0xffffU

/* base/fs/rdr2/rdr2kd/rdr2kd.h: FOLLOWON_HELPER_RETURNS */
#define FOLLOWONHELPER_CALLTHRU           0U
#define FOLLOWONHELPER_DUMP               1U
#define FOLLOWONHELPER_ERROR              2U
#define FOLLOWONHELPER_DONE               3U

/* base/fs/rdr2/rdr2kd/rdr2kd.c: _STRUCTURE_IDS */
enum {
    StrEnum_NONE = 0,
    StrEnum_RX_CONTEXT = 1,
    StrEnum_FCB,
    StrEnum_SRV_OPEN,
    StrEnum_FOBX,
    StrEnum_SRV_CALL,
    StrEnum_NET_ROOT,
    StrEnum_V_NET_ROOT,
    StrEnum_SMBCEDB_SERVER_ENTRY,
    StrEnum_SMBCEDB_SESSION_ENTRY,
    StrEnum_SMBCEDB_NET_ROOT_ENTRY,
    StrEnum_SMBCE_V_NET_ROOT_CONTEXT,
    StrEnum_SMB_PSE_ORDINARY_EXCHANGE,
    StrEnum_SMB_TRANSACT_EXCHANGE,
    StrEnum_ZZEXCHANGE,
    StrEnum_SMBSTUFFER_BUFFER_STATE,
    StrEnum_SMBCE_TRANSPORT,
    StrEnum_SMBCE_SERVER_TRANSPORT,
    StrEnum_ZZSMB_HEADER,
    StrEnum_RX_FCB_TABLE_ENTRY,
    StrEnum_RX_FCB_TABLE,
    StrEnum_RX_IRP_LIST_ITEM,
    StrEnum_last
};

/* base/fs/rdr2/inc/mrxfcb.h and fcb.h flag masks */
#define FCB_STATE_BUFFERING_STATE_MASK    0x0ff80000U
#define RX_CONTEXT_PRESERVED_FLAGS        0x20000201U
#define RX_CONTEXT_INITIALIZATION_FLAGS   0x18000002U

/* base/fs/rdr2/rdr2kd/kdextlib.h: FIELD_TYPE_CLASS */
#define FIELD_TYPE_COUNT                  26U

/* Static descriptor table matching Structs[] in base/fs/rdr2/rdr2kd/rdr2kd.c */
typedef struct {
    uint32_t enum_id;
    uint32_t match_mask;
    uint32_t match_value;
    uint32_t field_count;
    const char *name;
} rdr2kd_struct_desc_t;

static const rdr2kd_struct_desc_t g_structs[] = {
    { StrEnum_RX_CONTEXT,                0xffffU, RDBSS_NTC_RX_CONTEXT,                              23U, "RX_CONTEXT" },
    { StrEnum_FCB,                       0xeff0U, RDBSS_STORAGE_NTC(0U),                             15U, "FCB" },
    { StrEnum_FCB,                       0xeff0U, RDBSS_STORAGE_NTC(0xf0U),                          15U, "FCB" },
    { StrEnum_SRV_OPEN,                  0xffffU, RDBSS_NTC_SRVOPEN,                                  5U, "SRV_OPEN" },
    { StrEnum_FOBX,                      0xffffU, RDBSS_NTC_FOBX,                                     4U, "FOBX" },
    { StrEnum_SRV_CALL,                  0xffffU, RDBSS_NTC_SRVCALL,                                  7U, "SRV_CALL" },
    { StrEnum_NET_ROOT,                  0xffffU, RDBSS_NTC_NETROOT,                                 10U, "NET_ROOT" },
    { StrEnum_V_NET_ROOT,                0xffffU, RDBSS_NTC_V_NETROOT,                                9U, "V_NET_ROOT" },
    { StrEnum_SMBCEDB_SERVER_ENTRY,      0xffffU, SMB_CONNECTION_ENGINE_NTC(SMBCEDB_OT_SERVER),      14U, "SMBCEDB_SERVER_ENTRY" },
    { StrEnum_SMBCEDB_SESSION_ENTRY,     0xffffU, SMB_CONNECTION_ENGINE_NTC(SMBCEDB_OT_SESSION),      8U, "SMBCEDB_SESSION_ENTRY" },
    { StrEnum_SMBCEDB_NET_ROOT_ENTRY,    0xffffU, SMB_CONNECTION_ENGINE_NTC(SMBCEDB_OT_NETROOT),     13U, "SMBCEDB_NET_ROOT_ENTRY" },
    { StrEnum_SMBCE_V_NET_ROOT_CONTEXT,  0xffffU, SMB_CONNECTION_ENGINE_NTC(SMBCEDB_OT_VNETROOTCONTEXT), 9U, "SMBCE_V_NET_ROOT_CONTEXT" },
    { StrEnum_SMB_PSE_ORDINARY_EXCHANGE, 0xffffU, SMB_EXCHANGE_NTC(ORDINARY_EXCHANGE),               19U, "SMB_PSE_ORDINARY_EXCHANGE" },
    { StrEnum_SMB_TRANSACT_EXCHANGE,     0xffffU, SMB_EXCHANGE_NTC(TRANSACT_EXCHANGE),                7U, "SMB_TRANSACT_EXCHANGE" },
    { StrEnum_ZZEXCHANGE,                0xfff0U, SMB_EXCHANGE_NTC(0U),                               7U, "ZZEXCHANGE" },
    { StrEnum_SMBSTUFFER_BUFFER_STATE,   0xffffU, SMB_NTC_STUFFERSTATE,                              19U, "SMBSTUFFER_BUFFER_STATE" },
    { StrEnum_SMBCE_TRANSPORT,           0x0000U, 0xffffU,                                            3U, "SMBCE_TRANSPORT" },
    { StrEnum_SMBCE_SERVER_TRANSPORT,    0x0000U, 0xffffU,                                            3U, "SMBCE_SERVER_TRANSPORT" },
    { StrEnum_ZZSMB_HEADER,              0x0000U, 0xffffU,                                           11U, "ZZSMB_HEADER" },
    { StrEnum_RX_FCB_TABLE_ENTRY,        0xffffU, RDBSS_NTC_FCB_TABLE_ENTRY,                          6U, "RX_FCB_TABLE_ENTRY" },
    { StrEnum_RX_FCB_TABLE,              0xffffU, RDBSS_NTC_FCB_TABLE,                               10U, "RX_FCB_TABLE" },
    { StrEnum_RX_IRP_LIST_ITEM,          0x0000U, 0xffffU,                                            3U, "RX_IRP_LIST_ITEM" }
};

#define RDR2KD_STRUCT_COUNT (sizeof(g_structs) / sizeof(g_structs[0]))

typedef struct {
    uint32_t mask;
    const char *name;
} rdr2kd_flag_bit_t;

/* base/fs/rdr2/inc/fcb.h and mrxfcb.h: FCB_STATE_* */
static const rdr2kd_flag_bit_t g_fcb_flags[] = {
    { 0x08000000U, "WRITECACHEING_ENABLED" },
    { 0x04000000U, "WRITEBUFFERING_ENABLED" },
    { 0x02000000U, "READCACHEING_ENABLED" },
    { 0x01000000U, "READBUFFERING_ENABLED" },
    { 0x00800000U, "OPENSHARING_ENABLED" },
    { 0x00400000U, "COLLAPSING_ENABLED" },
    { 0x00200000U, "LOCK_BUFFERING_ENABLED" },
    { 0x00100000U, "FILESIZECACHEING_ENABLED" },
    { 0x00080000U, "FILETIMECACHEING_ENABLED" },
    { 0x00040000U, "TIME_AND_SIZE_ALREADY_SET" },
    { 0x00010000U, "FILE_IS_SHADOWED" },
    { 0x00008000U, "FILE_IS_DISK_COMPRESSED" },
    { 0x00004000U, "FILE_IS_BUF_COMPRESSED" },
    { 0x00002000U, "BUFFERSTATE_CHANGING" },
    { 0x00001000U, "FAKEFCB" },
    { 0x00000800U, "DELAY_CLOSE" },
    { 0x00000100U, "READAHEAD_DEFERRED" },
    { 0x00000080U, "ORPHANED" },
    { 0x00000040U, "BUFFERING_STATE_CHANGE_PENDING" },
    { 0x00000020U, "TEMPORARY" },
    { 0x00000010U, "DISABLE_LOCAL_BUFFERING" },
    { 0x00000008U, "LWIO_ENABLED" },
    { 0x00000004U, "PAGING_FILE" },
    { 0x00000002U, "TRUNCATE_ON_CLOSE" },
    { 0x00000001U, "DELETE_ON_CLOSE" }
};

/* base/fs/rdr2/inc/mrxfcb.h and fcb.h: FOBX_FLAG_* */
static const rdr2kd_flag_bit_t g_fobx_flags[] = {
    { 0x00000001U, "DFS_OPEN" },
    { 0x00000002U, "BAD_HANDLE" },
    { 0x00000004U, "BACKUP_INTENT" },
    { 0x00000010U, "FLUSH_EVEN_CACHED_READS" },
    { 0x00000020U, "DONT_ALLOW_PAGING_IO" },
    { 0x00000040U, "DONT_ALLOW_FASTIO_READ" },
    { 0x00010000U, "MATCH_ALL" },
    { 0x00020000U, "FREE_UNICODE" },
    { 0x00040000U, "USER_SET_LAST_WRITE" },
    { 0x00080000U, "USER_SET_LAST_ACCESS" },
    { 0x00100000U, "USER_SET_CREATION" },
    { 0x00200000U, "USER_SET_LAST_CHANGE" },
    { 0x00400000U, "READ_ONLY" },
    { 0x00800000U, "DELETE_ON_CLOSE" },
    { 0x01000000U, "SRVOPEN_CLOSED" },
    { 0x02000000U, "UNC_NAME" }
};

/* base/fs/rdr2/inc/mrxfcb.h and fcb.h: SRVCALL_FLAG_* */
static const rdr2kd_flag_bit_t g_srvcall_flags[] = {
    { 0x00000001U, "MAILSLOT_SERVER" },
    { 0x00000002U, "FILE_SERVER" },
    { 0x00000004U, "CASE_INSENSITIVE_NETROOTS" },
    { 0x00000008U, "CASE_INSENSITIVE_FILENAMES" },
    { 0x00000010U, "DFS_AWARE_SERVER" },
    { 0x00000020U, "FORCE_FINALIZED" },
    { 0x00010000U, "NO_CONNECTION_ALLOWED" },
    { 0x00020000U, "NO_WRITES_ALLOWED" },
    { 0x00040000U, "NO_DELETES_ALLOWED" }
};

/* base/fs/rdr2/inc/mrxfcb.h and fcb.h: NETROOT_FLAG_* */
static const rdr2kd_flag_bit_t g_netroot_flags[] = {
    { 0x00000001U, "SUPPORTS_SYMBOLIC_LINKS" },
    { 0x00000002U, "DFS_AWARE_NETROOT" },
    { 0x00000004U, "DEFER_READAHEAD" },
    { 0x00000008U, "VOLUMEID_INITIALIZED" },
    { 0x00000010U, "FINALIZE_INVOKED" },
    { 0x00000020U, "UNIQUE_FILE_NAME" },
    { 0x00010000U, "ENCLOSED_ALLOCATED" },
    { 0x00020000U, "DEVICE_NETROOT" },
    { 0x00040000U, "FINALIZATION_IN_PROGRESS" },
    { 0x00080000U, "NAME_ALREADY_REMOVED" }
};

/* base/fs/rdr2/inc/mrxfcb.h: SRVOPEN_FLAG_* and fcb.h */
static const rdr2kd_flag_bit_t g_srvopen_flags[] = {
    { 0x00000001U, "DONTUSE_READ_CACHEING" },
    { 0x00000002U, "DONTUSE_WRITE_CACHEING" },
    { 0x00000004U, "CLOSED" },
    { 0x00000008U, "CLOSE_DELAYED" },
    { 0x00000010U, "FILE_RENAMED" },
    { 0x00000020U, "FILE_DELETED" },
    { 0x00000040U, "BUFFERING_STATE_CHANGE_PENDING" },
    { 0x00000080U, "COLLAPSING_DISABLED" },
    { 0x00000100U, "BUFFERING_STATE_CHANGE_REQUESTS_PURGED" },
    { 0x00000200U, "NO_BUFFERING_STATE_CHANGE" },
    { 0x00000400U, "ORPHANED" },
    { 0x00010000U, "ENCLOSED_ALLOCATED" },
    { 0x00020000U, "FOBX_USED" },
    { 0x00040000U, "SHAREACCESS_UPDATED" }
};

/* base/fs/rdr2/inc/rxcontx.h: RX_CONTEXT_FLAG_* */
static const rdr2kd_flag_bit_t g_rxctx_flags[] = {
    { 1U << 0,  "FROM_POOL" },
    { 1U << 1,  "WAIT" },
    { 1U << 2,  "WRITE_THROUGH" },
    { 1U << 3,  "FLOPPY" },
    { 1U << 4,  "RECURSIVE_CALL" },
    { 1U << 5,  "THIS_DEVICE_TOP_LEVEL" },
    { 1U << 6,  "DEFERRED_WRITE" },
    { 1U << 7,  "VERIFY_READ" },
    { 1U << 8,  "STACK_IO_CONTEZT" },
    { 1U << 9,  "IN_FSP" },
    { 1U << 10, "CREATE_MAILSLOT" },
    { 1U << 11, "MAILSLOT_REPARSE" },
    { 1U << 12, "ASYNC_OPERATION" },
    { 1U << 13, "NO_COMPLETE_FROM_FSP" },
    { 1U << 14, "POST_ON_STABLE_CONDITION" },
    { 1U << 15, "FSP_DELAYED_OVERFLOW_QUEUE" },
    { 1U << 16, "FSP_CRITICAL_OVERFLOW_QUEUE" },
    { 1U << 17, "MINIRDR_INVOKED" },
    { 1U << 18, "WAITING_FOR_RESOURCE" },
    { 1U << 19, "CANCELLED" },
    { 1U << 20, "SYNC_EVENT_WAITERS" },
    { 1U << 21, "NO_PREPOSTING_NEEDED" },
    { 1U << 22, "BYPASS_VALIDOP_CHECK" },
    { 1U << 23, "BLOCKED_PIPE_RESUME" },
    { 1U << 24, "IN_SERIALIZATION_QUEUE" },
    { 1U << 25, "NO_EXCEPTION_BREAKPOINT" },
    { 1U << 26, "NEEDRECONNECT" },
    { 1U << 27, "MUST_SUCCEED" },
    { 1U << 28, "MUST_SUCCEED_NONBLOCKING" },
    { 1U << 29, "MUST_SUCCEED_ALLOCATED" },
    { 1U << 31, "MINIRDR_INITIATED" }
};

/* Static output and persistent state buffers (avoids wasm 64 KiB stack). */
#define RDR2KD_OUT_CAP 2048U
#define RDR2KD_HIST_CAP 100U

static uint8_t g_out_buf[RDR2KD_OUT_CAP];
static uint32_t g_out_len;

/* Modeled on PERSISTENT_RDR2KD_INFO in base/fs/rdr2/rdr2kd/rdr2kd.h */
static uint32_t g_open_count;
static uint32_t g_last_addr_dumped[RDR2KD_HIST_CAP];
static uint32_t g_id_of_last_dump;
static uint32_t g_index_of_last_dump;
static uint32_t g_dump_count;
static uint32_t g_classify_count;
static uint32_t g_flag_decode_count;
static uint32_t g_followon_ok_count;
static uint32_t g_followon_err_count;

static const char g_hex_digits[] = "0123456789abcdef";

static void out_clear(void) {
    g_out_len = 0U;
    g_out_buf[0] = 0U;
}

static void out_putc(uint8_t c) {
    if (g_out_len + 1U < RDR2KD_OUT_CAP) {
        g_out_buf[g_out_len++] = c;
        g_out_buf[g_out_len] = 0U;
    }
}

static void out_puts(const char *s) {
    while (*s != 0) {
        out_putc((uint8_t)*s);
        s++;
    }
}

static void out_put_hex8(uint32_t b) {
    out_putc((uint8_t)g_hex_digits[(b >> 4) & 0x0fU]);
    out_putc((uint8_t)g_hex_digits[b & 0x0fU]);
}

static void out_put_hex32(uint32_t v) {
    uint32_t shift = 28U;
    out_puts("0x");
    for (;;) {
        out_putc((uint8_t)g_hex_digits[(v >> shift) & 0x0fU]);
        if (shift == 0U) {
            break;
        }
        shift -= 4U;
    }
}

static uint32_t decode_flags_table(uint32_t flags, const rdr2kd_flag_bit_t *tab, uint32_t count) {
    uint32_t i;
    uint32_t matched = 0U;
    uint32_t known = 0U;

    out_clear();
    for (i = 0U; i < count; i++) {
        known |= tab[i].mask;
        if ((flags & tab[i].mask) != 0U) {
            if (matched != 0U) {
                out_putc((uint8_t)'|');
            }
            out_puts(tab[i].name);
            matched++;
        }
    }
    if ((flags & ~known) != 0U) {
        if (matched != 0U) {
            out_putc((uint8_t)'|');
        }
        out_put_hex32(flags & ~known);
        matched++;
    }
    if (matched == 0U) {
        out_putc((uint8_t)'0');
    }
    g_flag_decode_count++;
    return matched;
}

WASM_EXPORT
void rdr2kd_reset(void) {
    uint32_t i;
    out_clear();
    g_open_count = 0U;
    g_id_of_last_dump = 0U;
    g_index_of_last_dump = 0U;
    g_dump_count = 0U;
    g_classify_count = 0U;
    g_flag_decode_count = 0U;
    g_followon_ok_count = 0U;
    g_followon_err_count = 0U;
    for (i = 0U; i < RDR2KD_HIST_CAP; i++) {
        g_last_addr_dumped[i] = 0U;
    }
}

WASM_EXPORT
uint32_t rdr2kd_get_output_ptr(void) {
    return (uint32_t)(unsigned long)&g_out_buf[0];
}

WASM_EXPORT
uint32_t rdr2kd_get_output_len(void) {
    return g_out_len;
}

WASM_EXPORT
uint32_t rdr2kd_struct_count(void) {
    return (uint32_t)RDR2KD_STRUCT_COUNT;
}

WASM_EXPORT
uint32_t rdr2kd_field_type_count(void) {
    return FIELD_TYPE_COUNT;
}

/*
 * Matches a 16-bit RDBSS/MRXSMB node type code against Structs[] in rdr2kd.c.
 * Returns the StrEnum_* ID (1..21) or 0 if unmatched.
 * Sets g_out_buf to the matching structure name (or "UNKNOWN").
 */
WASM_EXPORT
uint32_t rdr2kd_classify_node_type(uint32_t raw_ntc) {
    uint32_t ntc = raw_ntc & 0xffffU;
    uint32_t i;

    g_classify_count++;
    out_clear();
    if (ntc == NTC_UNDEFINED) {
        out_puts("UNDEFINED");
        return StrEnum_NONE;
    }
    for (i = 0U; i < RDR2KD_STRUCT_COUNT; i++) {
        if (g_structs[i].match_mask != 0U &&
            ((ntc & g_structs[i].match_mask) == g_structs[i].match_value)) {
            out_puts(g_structs[i].name);
            return g_structs[i].enum_id;
        }
    }
    out_puts("UNKNOWN");
    return StrEnum_NONE;
}

/* NodeTypeIsFcb macro from base/fs/rdr2/inc/nodetype.h */
WASM_EXPORT
uint32_t rdr2kd_is_fcb_node(uint32_t raw_ntc) {
    uint32_t ntc = raw_ntc & 0xffffU;
    return (((ntc & 0xff00U) == RDBSS_STORAGE_NTC(0U)) ||
            ((ntc & 0xfff0U) == 0xeb90U)) ? 1U : 0U;
}

/* RX_SCAVENGER_MASK helper from base/fs/rdr2/inc/nodetype.h */
WASM_EXPORT
uint32_t rdr2kd_is_scavenged_node(uint32_t raw_ntc) {
    uint32_t ntc = raw_ntc & 0xffffU;
    return ((ntc & RX_SCAVENGER_MASK) != 0U) ? 1U : 0U;
}

/* GetExtensionLibPerDebugeeArchitecture from base/fs/rdr2/rdr2kd/rdr2kd.c */
WASM_EXPORT
uint32_t rdr2kd_format_extlib_name(uint32_t arch) {
    out_clear();
    switch (arch) {
    case RX_PROCESSOR_ARCHITECTURE_INTEL:
        out_puts("kdextx86.dll");
        return 1U;
    case RX_PROCESSOR_ARCHITECTURE_MIPS:
        out_puts("kdextmip.dll");
        return 1U;
    case RX_PROCESSOR_ARCHITECTURE_ALPHA:
        out_puts("kdextalp.dll");
        return 1U;
    case RX_PROCESSOR_ARCHITECTURE_PPC:
        out_puts("kdextppc.dll");
        return 1U;
    default:
        out_puts("unknown");
        return 0U;
    }
}

/* Returns the number of descriptors defined for a StrEnum_* entry. */
WASM_EXPORT
uint32_t rdr2kd_struct_field_count(uint32_t enum_id) {
    uint32_t i;
    for (i = 0U; i < RDR2KD_STRUCT_COUNT; i++) {
        if (g_structs[i].enum_id == enum_id) {
            return g_structs[i].field_count;
        }
    }
    return 0U;
}

/* Flag decoders into static g_out_buf; return number of emitted tokens. */
WASM_EXPORT
uint32_t rdr2kd_decode_fcb_state(uint32_t flags) {
    return decode_flags_table(flags, g_fcb_flags, sizeof(g_fcb_flags) / sizeof(g_fcb_flags[0]));
}

WASM_EXPORT
uint32_t rdr2kd_decode_fobx_flags(uint32_t flags) {
    return decode_flags_table(flags, g_fobx_flags, sizeof(g_fobx_flags) / sizeof(g_fobx_flags[0]));
}

WASM_EXPORT
uint32_t rdr2kd_decode_srvcall_flags(uint32_t flags) {
    return decode_flags_table(flags, g_srvcall_flags, sizeof(g_srvcall_flags) / sizeof(g_srvcall_flags[0]));
}

WASM_EXPORT
uint32_t rdr2kd_decode_netroot_flags(uint32_t flags) {
    return decode_flags_table(flags, g_netroot_flags, sizeof(g_netroot_flags) / sizeof(g_netroot_flags[0]));
}

WASM_EXPORT
uint32_t rdr2kd_decode_srvopen_flags(uint32_t flags) {
    return decode_flags_table(flags, g_srvopen_flags, sizeof(g_srvopen_flags) / sizeof(g_srvopen_flags[0]));
}

WASM_EXPORT
uint32_t rdr2kd_decode_rxctx_flags(uint32_t flags) {
    return decode_flags_table(flags, g_rxctx_flags, sizeof(g_rxctx_flags) / sizeof(g_rxctx_flags[0]));
}

/* Checks FCB buffering state mask from base/fs/rdr2/inc/fcb.h */
WASM_EXPORT
uint32_t rdr2kd_fcb_buffering_bits(uint32_t flags) {
    return flags & FCB_STATE_BUFFERING_STATE_MASK;
}

/* RX_CONTEXT flag mask helpers from base/fs/rdr2/inc/rxcontx.h */
WASM_EXPORT
uint32_t rdr2kd_rxctx_preserved_bits(uint32_t flags) {
    return flags & RX_CONTEXT_PRESERVED_FLAGS;
}

WASM_EXPORT
uint32_t rdr2kd_rxctx_init_bits(uint32_t flags) {
    return flags & RX_CONTEXT_INITIALIZATION_FLAGS;
}

/* PrintHexBuf helper modeled on base/fs/rdr2/rdr2kd/kdextlib.c */
WASM_EXPORT
uint32_t rdr2kd_format_hex_words(uint32_t w0, uint32_t w1, uint32_t byte_count) {
    uint32_t i;
    uint32_t count = byte_count;
    if (count > 8U) {
        count = 8U;
    }
    out_clear();
    for (i = 0U; i < count; i++) {
        uint32_t word = (i < 4U) ? w0 : w1;
        uint32_t shift = (i & 3U) * 8U;
        if (i != 0U) {
            out_putc((uint8_t)' ');
        }
        out_put_hex8((word >> shift) & 0xffU);
    }
    return g_out_len;
}

/* Classifies RDBSS_BUG_CHECK_CODES from base/fs/rdr2/inc/nodetype.h */
WASM_EXPORT
uint32_t rdr2kd_classify_bugcheck_p1(uint32_t param1) {
    uint32_t code = param1 & 0xffff0000U;
    out_clear();
    switch (code) {
    case RDBSS_BUG_CHECK_FCBSTRUC: out_puts("FCBSTRUC"); return 1U;
    case RDBSS_BUG_CHECK_CACHESUP: out_puts("CACHESUP"); return 2U;
    case RDBSS_BUG_CHECK_CLEANUP:  out_puts("CLEANUP");  return 3U;
    case RDBSS_BUG_CHECK_CLOSE:    out_puts("CLOSE");    return 4U;
    case RDBSS_BUG_CHECK_NTEXCEPT: out_puts("NTEXCEPT"); return 5U;
    default:                       out_puts("UNKNOWN");  return 0U;
    }
}

/* Records a struct dump into PERSISTENT_RDR2KD_INFO state. */
WASM_EXPORT
uint32_t rdr2kd_record_dump(uint32_t addr, uint32_t enum_id) {
    uint32_t idx;
    uint32_t i;

    idx = g_dump_count % RDR2KD_HIST_CAP;
    g_last_addr_dumped[idx] = addr;
    g_dump_count++;
    g_open_count++;
    g_id_of_last_dump = enum_id;
    g_index_of_last_dump = 0U;
    for (i = 0U; i < RDR2KD_STRUCT_COUNT; i++) {
        if (g_structs[i].enum_id == enum_id) {
            g_index_of_last_dump = i;
            break;
        }
    }
    return idx;
}

/* FcbFollowOn modeled on base/fs/rdr2/rdr2kd/rdr2kd.c */
WASM_EXPORT
uint32_t rdr2kd_followon_fcb(uint32_t fcb_addr) {
    out_clear();
    if (g_id_of_last_dump == StrEnum_RX_CONTEXT) {
        out_put_hex32(fcb_addr);
        g_followon_ok_count++;
        return FOLLOWONHELPER_DUMP;
    }
    if (g_id_of_last_dump == 0U) {
        out_puts("Cant dump a irp. no previous dump.");
    } else {
        out_puts("Cant dump a irp from a ");
        if (g_index_of_last_dump < RDR2KD_STRUCT_COUNT) {
            out_puts(g_structs[g_index_of_last_dump].name);
        } else {
            out_puts("UNKNOWN");
        }
    }
    g_followon_err_count++;
    return FOLLOWONHELPER_ERROR;
}

/*
 * Returns diagnostic counters:
 *   0: open_count, 1: dump_count, 2: classify_count,
 *   3: flag_decode_count, 4: followon_ok_count, 5: followon_err_count,
 *   6: id_of_last_dump, 7: index_of_last_dump
 */
WASM_EXPORT
uint32_t rdr2kd_stats_get(uint32_t which) {
    switch (which) {
    case 0U: return g_open_count;
    case 1U: return g_dump_count;
    case 2U: return g_classify_count;
    case 3U: return g_flag_decode_count;
    case 4U: return g_followon_ok_count;
    case 5U: return g_followon_err_count;
    case 6U: return g_id_of_last_dump;
    case 7U: return g_index_of_last_dump;
    default: return 0U;
    }
}
