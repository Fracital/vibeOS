/*
 * Standalone wasm32 MS-SMB2 (SMB 2.0.2 / 2.1 / 3.0 / 3.0.2 / 3.1.1) wire-format
 * packet codec backing mrxsmb20.sys / Windows file sharing.
 *
 * Origins and specifications:
 *   - Microsoft Open Specifications [MS-SMB2]: Server Message Block (SMB)
 *     Protocol Versions 2 and 3.
 *   - Section 2.1: Direct TCP transport (4-byte RFC 1002 length header).
 *   - Section 2.2.1.1 / 2.2.1.2: 64-byte SMB2 packet header (sync & async),
 *     ProtocolId 0xFE 'S' 'M' 'B', StructureSize == 64, commands 0x0000..0x0012,
 *     Flags, NextCommand compound chain walker, MessageId, ProcessId/AsyncId,
 *     TreeId, SessionId, 16-byte Signature.
 *   - Section 2.2.2 / 2.2.41 / 2.2.42: Transform (0xFD 'S' 'M' 'B') and
 *     Compression (0xFC 'S' 'M' 'B') header magic detection.
 *   - Section 2.2.3 / 2.2.4: NEGOTIATE request/response, dialect classifier
 *     (0x0202, 0x0210, 0x0300, 0x0302, 0x0311, wildcard 0x02FF), negotiate
 *     context type names (SMB 3.1.1).
 *   - Section 2.2.5 / 2.2.6: SESSION_SETUP request/response headers.
 *   - Section 2.2.9 / 2.2.10: TREE_CONNECT request/response headers.
 *   - Section 2.2.13 / 2.2.14: CREATE request/response headers.
 *   - Section 2.2.15 / 2.2.16: CLOSE request/response headers.
 *   - Section 2.2.19 / 2.2.20: READ request/response headers.
 *   - Section 2.2.21 / 2.2.22: WRITE request/response headers.
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers for IO and parsed state (64 KiB wasm32 stack limit).
 *   - No signed char ABI parameters (uint8_t / BYTE only).
 *   - No libc calls; avoids clang emitting memcpy/memset imports.
 *   - Plain ASCII only. No stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t BYTE;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI version and protocol constants ---- */

#define SMB2_ABI_VERSION                0x00010000u

#define SMB2_HEADER_SIZE                64u
#define SMB2_SIGNATURE_SIZE             16u
#define SMB2_GUID_SIZE                  16u
#define SMB2_TCP_HEADER_SIZE            4u
#define SMB2_COMPOUND_ALIGN             8u
#define SMB2_MAX_NEG_DIALECTS           16u
#define SMB2_IO_BUF_SIZE                65536u

/* Wire magic (little-endian) */
#define SMB2_PROTOCOL_ID                0x424D53FEu /* 0xFE 'S' 'M' 'B' */
#define SMB2_TRANSFORM_PROTOCOL_ID      0x424D53FDu /* 0xFD 'S' 'M' 'B' */
#define SMB2_COMPRESSION_PROTOCOL_ID    0x424D53FCu /* 0xFC 'S' 'M' 'B' */

/* SMB2 Dialects (MS-SMB2 2.2.3 / 2.2.4) */
#define SMB2_DIALECT_0202               0x0202u
#define SMB2_DIALECT_0210               0x0210u
#define SMB2_DIALECT_0300               0x0300u
#define SMB2_DIALECT_0302               0x0302u
#define SMB2_DIALECT_0311               0x0311u
#define SMB2_DIALECT_WILDCARD           0x02FFu

/* SMB2 Commands (MS-SMB2 2.2.1.1) */
#define SMB2_CMD_NEGOTIATE              0x0000u
#define SMB2_CMD_SESSION_SETUP          0x0001u
#define SMB2_CMD_LOGOFF                 0x0002u
#define SMB2_CMD_TREE_CONNECT           0x0003u
#define SMB2_CMD_TREE_DISCONNECT        0x0004u
#define SMB2_CMD_CREATE                 0x0005u
#define SMB2_CMD_CLOSE                  0x0006u
#define SMB2_CMD_FLUSH                  0x0007u
#define SMB2_CMD_READ                   0x0008u
#define SMB2_CMD_WRITE                  0x0009u
#define SMB2_CMD_LOCK                   0x000Au
#define SMB2_CMD_IOCTL                  0x000Bu
#define SMB2_CMD_CANCEL                 0x000Cu
#define SMB2_CMD_ECHO                   0x000Du
#define SMB2_CMD_QUERY_DIRECTORY        0x000Eu
#define SMB2_CMD_CHANGE_NOTIFY          0x000Fu
#define SMB2_CMD_QUERY_INFO             0x0010u
#define SMB2_CMD_SET_INFO               0x0011u
#define SMB2_CMD_OPLOCK_BREAK           0x0012u
#define SMB2_CMD_MAX                    0x0012u

/* SMB2 Header Flags (MS-SMB2 2.2.1.1 / 2.2.1.2) */
#define SMB2_FLAGS_SERVER_TO_REDIR      0x00000001u
#define SMB2_FLAGS_ASYNC_COMMAND        0x00000002u
#define SMB2_FLAGS_RELATED_OPERATIONS   0x00000004u
#define SMB2_FLAGS_SIGNED               0x00000008u
#define SMB2_FLAGS_PRIORITY_MASK        0x00000070u
#define SMB2_FLAGS_DFS_OPERATIONS       0x10000000u
#define SMB2_FLAGS_REPLAY_OPERATION     0x20000000u

/* StructureSize values from MS-SMB2 */
#define SMB2_SSIZE_HEADER               64u
#define SMB2_SSIZE_NEG_REQ              36u
#define SMB2_SSIZE_NEG_RESP             65u
#define SMB2_SSIZE_SESS_REQ             25u
#define SMB2_SSIZE_SESS_RESP            9u
#define SMB2_SSIZE_TREE_REQ             9u
#define SMB2_SSIZE_TREE_RESP            16u
#define SMB2_SSIZE_CREATE_REQ           57u
#define SMB2_SSIZE_CREATE_RESP          89u
#define SMB2_SSIZE_CLOSE_REQ            24u
#define SMB2_SSIZE_CLOSE_RESP           60u
#define SMB2_SSIZE_READ_REQ             49u
#define SMB2_SSIZE_READ_RESP            17u
#define SMB2_SSIZE_WRITE_REQ            49u
#define SMB2_SSIZE_WRITE_RESP           17u

/* Fixed on-wire byte sizes for command headers */
#define SMB2_WIRE_NEG_REQ_FIXED         36u
#define SMB2_WIRE_NEG_RESP_FIXED        64u
#define SMB2_WIRE_SESS_REQ_FIXED        24u
#define SMB2_WIRE_SESS_RESP_FIXED       8u
#define SMB2_WIRE_TREE_REQ_FIXED        8u
#define SMB2_WIRE_TREE_RESP_FIXED       16u
#define SMB2_WIRE_CREATE_REQ_FIXED      56u
#define SMB2_WIRE_CREATE_RESP_FIXED     88u
#define SMB2_WIRE_CLOSE_REQ_FIXED       24u
#define SMB2_WIRE_CLOSE_RESP_FIXED      60u
#define SMB2_WIRE_READ_REQ_FIXED        48u
#define SMB2_WIRE_READ_RESP_FIXED       16u
#define SMB2_WIRE_WRITE_REQ_FIXED       48u
#define SMB2_WIRE_WRITE_RESP_FIXED      16u

/* SecurityMode flags */
#define SMB2_NEGOTIATE_SIGNING_ENABLED  0x0001u
#define SMB2_NEGOTIATE_SIGNING_REQUIRED 0x0002u

/* Global Capabilities flags */
#define SMB2_CAP_DFS                    0x00000001u
#define SMB2_CAP_LEASING                0x00000002u
#define SMB2_CAP_LARGE_MTU              0x00000004u
#define SMB2_CAP_MULTI_CHANNEL          0x00000008u
#define SMB2_CAP_PERSISTENT_HANDLES     0x00000010u
#define SMB2_CAP_DIRECTORY_LEASING      0x00000020u
#define SMB2_CAP_ENCRYPTION             0x00000040u

/* SMB 3.1.1 Negotiate Context Types (MS-SMB2 2.2.3.1) */
#define SMB2_PREAUTH_INTEGRITY_CAP      0x0001u
#define SMB2_ENCRYPTION_CAP             0x0002u
#define SMB2_COMPRESSION_CAP            0x0003u
#define SMB2_NETNAME_NEGOTIATE_CTX_ID   0x0005u
#define SMB2_TRANSPORT_CAP              0x0006u
#define SMB2_RDMA_TRANSFORM_CAP         0x0007u
#define SMB2_SIGNING_CAP                0x0008u

/* ShareType (MS-SMB2 2.2.10) */
#define SMB2_SHARE_TYPE_DISK            0x01u
#define SMB2_SHARE_TYPE_PIPE            0x02u
#define SMB2_SHARE_TYPE_PRINT           0x03u

/* Common NTSTATUS codes */
#define STATUS_SUCCESS                  0x00000000u
#define STATUS_PENDING                  0x00000103u
#define STATUS_MORE_PROCESSING_REQUIRED 0xC0000016u
#define STATUS_ACCESS_DENIED            0xC0000022u
#define STATUS_OBJECT_NAME_INVALID      0xC0000033u
#define STATUS_OBJECT_NAME_NOT_FOUND    0xC0000034u
#define STATUS_OBJECT_PATH_NOT_FOUND    0xC000003Au
#define STATUS_SHARING_VIOLATION        0xC0000043u
#define STATUS_LOGON_FAILURE            0xC000006Du
#define STATUS_BAD_NETWORK_NAME         0xC00000CCu
#define STATUS_INVALID_PARAMETER        0xC000000Du
#define STATUS_END_OF_FILE              0xC0000011u
#define STATUS_FILE_CLOSED              0xC0000128u
#define STATUS_USER_SESSION_DELETED     0xC0000203u
#define STATUS_NETWORK_SESSION_EXPIRED  0xC000035Cu

/* Error return codes for codec functions */
#define SMB2_OK                         0
#define SMB2_ERR_NULL                   (-1)
#define SMB2_ERR_TRUNCATED              (-2)
#define SMB2_ERR_BAD_MAGIC              (-3)
#define SMB2_ERR_BAD_SIZE               (-4)
#define SMB2_ERR_BAD_ALIGN              (-5)
#define SMB2_ERR_OVERFLOW               (-6)
#define SMB2_ERR_BAD_PARAM              (-7)
#define SMB2_ERR_NO_SPACE               (-8)
#define SMB2_ERR_UNSUPPORTED            (-9)

/* ---- Codec structs ---- */

typedef struct {
    uint16_t structure_size;
    uint16_t credit_charge;
    uint32_t status;
    uint16_t command;
    uint16_t credit_req_resp;
    uint32_t flags;
    uint32_t next_command;
    uint64_t message_id;
    uint32_t process_id;
    uint32_t tree_id;
    uint64_t async_id;
    uint64_t session_id;
    BYTE     signature[SMB2_SIGNATURE_SIZE];
} smb2_header_t;

typedef struct {
    uint16_t structure_size;
    uint16_t dialect_count;
    uint16_t security_mode;
    uint16_t reserved;
    uint32_t capabilities;
    BYTE     client_guid[SMB2_GUID_SIZE];
    uint64_t client_start_time;
    uint32_t negotiate_context_offset;
    uint16_t negotiate_context_count;
    uint16_t reserved2;
    uint16_t dialects[SMB2_MAX_NEG_DIALECTS];
} smb2_negotiate_req_t;

typedef struct {
    uint16_t structure_size;
    uint16_t security_mode;
    uint16_t dialect_revision;
    uint16_t negotiate_context_count;
    BYTE     server_guid[SMB2_GUID_SIZE];
    uint32_t capabilities;
    uint32_t max_transact_size;
    uint32_t max_read_size;
    uint32_t max_write_size;
    uint64_t system_time;
    uint64_t server_start_time;
    uint16_t security_buffer_offset;
    uint16_t security_buffer_length;
    uint32_t negotiate_context_offset;
} smb2_negotiate_resp_t;

typedef struct {
    uint16_t structure_size;
    BYTE     flags;
    BYTE     security_mode;
    uint32_t capabilities;
    uint32_t channel;
    uint16_t security_buffer_offset;
    uint16_t security_buffer_length;
    uint64_t previous_session_id;
} smb2_session_setup_req_t;

typedef struct {
    uint16_t structure_size;
    uint16_t session_flags;
    uint16_t security_buffer_offset;
    uint16_t security_buffer_length;
} smb2_session_setup_resp_t;

typedef struct {
    uint16_t structure_size;
    uint16_t flags;
    uint16_t path_offset;
    uint16_t path_length;
} smb2_tree_connect_req_t;

typedef struct {
    uint16_t structure_size;
    BYTE     share_type;
    BYTE     reserved;
    uint32_t share_flags;
    uint32_t capabilities;
    uint32_t maximal_access;
} smb2_tree_connect_resp_t;

typedef struct {
    uint16_t structure_size;
    BYTE     security_flags;
    BYTE     requested_oplock_level;
    uint32_t impersonation_level;
    uint64_t smb_create_flags;
    uint64_t reserved;
    uint32_t desired_access;
    uint32_t file_attributes;
    uint32_t share_access;
    uint32_t create_disposition;
    uint32_t create_options;
    uint16_t name_offset;
    uint16_t name_length;
    uint32_t create_contexts_offset;
    uint32_t create_contexts_length;
} smb2_create_req_t;

typedef struct {
    uint16_t structure_size;
    BYTE     oplock_level;
    BYTE     flags;
    uint32_t create_action;
    uint64_t creation_time;
    uint64_t last_access_time;
    uint64_t last_write_time;
    uint64_t change_time;
    uint64_t allocation_size;
    uint64_t end_of_file;
    uint32_t file_attributes;
    uint32_t reserved2;
    uint64_t file_id_persistent;
    uint64_t file_id_volatile;
    uint32_t create_contexts_offset;
    uint32_t create_contexts_length;
} smb2_create_resp_t;

typedef struct {
    uint16_t structure_size;
    uint16_t flags;
    uint32_t reserved;
    uint64_t file_id_persistent;
    uint64_t file_id_volatile;
} smb2_close_req_t;

typedef struct {
    uint16_t structure_size;
    uint16_t flags;
    uint32_t reserved;
    uint64_t creation_time;
    uint64_t last_access_time;
    uint64_t last_write_time;
    uint64_t change_time;
    uint64_t allocation_size;
    uint64_t end_of_file;
    uint32_t file_attributes;
} smb2_close_resp_t;

typedef struct {
    uint16_t structure_size;
    BYTE     padding;
    BYTE     flags;
    uint32_t length;
    uint64_t offset;
    uint64_t file_id_persistent;
    uint64_t file_id_volatile;
    uint32_t minimum_count;
    uint32_t channel;
    uint32_t remaining_bytes;
    uint16_t read_channel_info_offset;
    uint16_t read_channel_info_length;
} smb2_read_req_t;

typedef struct {
    uint16_t structure_size;
    BYTE     data_offset;
    BYTE     reserved;
    uint32_t data_length;
    uint32_t data_remaining;
    uint32_t reserved2;
} smb2_read_resp_t;

typedef struct {
    uint16_t structure_size;
    uint16_t data_offset;
    uint32_t length;
    uint64_t offset;
    uint64_t file_id_persistent;
    uint64_t file_id_volatile;
    uint32_t channel;
    uint32_t remaining_bytes;
    uint16_t write_channel_info_offset;
    uint16_t write_channel_info_length;
    uint32_t flags;
} smb2_write_req_t;

typedef struct {
    uint16_t structure_size;
    uint16_t reserved;
    uint32_t count;
    uint32_t remaining;
    uint16_t write_channel_info_offset;
    uint16_t write_channel_info_length;
} smb2_write_resp_t;

/* ---- Static buffers and state (avoid wasm32 64 KiB stack pressure) ---- */

static BYTE g_smb2_io[SMB2_IO_BUF_SIZE];
static smb2_header_t             g_hdr;
static smb2_negotiate_req_t      g_neg_req;
static smb2_negotiate_resp_t     g_neg_resp;
static smb2_session_setup_req_t  g_sess_req;
static smb2_session_setup_resp_t g_sess_resp;
static smb2_tree_connect_req_t   g_tree_req;
static smb2_tree_connect_resp_t  g_tree_resp;
static smb2_create_req_t         g_create_req;
static smb2_create_resp_t        g_create_resp;
static smb2_close_req_t          g_close_req;
static smb2_close_resp_t         g_close_resp;
static smb2_read_req_t           g_read_req;
static smb2_read_resp_t          g_read_resp;
static smb2_write_req_t          g_write_req;
static smb2_write_resp_t         g_write_resp;

/* ---- Internal freestanding byte helpers (no libc imports) ---- */

INTERNAL void smb2_zero(BYTE *dst, size_t n) {
    size_t i;
    for (i = 0; i < n; ++i) {
        dst[i] = 0u;
    }
}

INTERNAL void smb2_copy(BYTE *dst, const BYTE *src, size_t n) {
    size_t i;
    for (i = 0; i < n; ++i) {
        dst[i] = src[i];
    }
}

INTERNAL uint16_t rd_u16_le(const BYTE *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

INTERNAL uint32_t rd_u32_le(const BYTE *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

INTERNAL uint64_t rd_u64_le(const BYTE *p) {
    return (uint64_t)rd_u32_le(p) | ((uint64_t)rd_u32_le(p + 4) << 32);
}

INTERNAL void wr_u16_le(BYTE *p, uint16_t v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void wr_u32_le(BYTE *p, uint32_t v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void wr_u64_le(BYTE *p, uint64_t v) {
    wr_u32_le(p, (uint32_t)(v & 0xFFFFFFFFu));
    wr_u32_le(p + 4, (uint32_t)(v >> 32));
}

/* ---- ABI and buffer exports ---- */

WASM_EXPORT uint32_t smb2_abi_version(void) {
    return SMB2_ABI_VERSION;
}

WASM_EXPORT BYTE *smb2_io_buf(void) {
    return g_smb2_io;
}

WASM_EXPORT uint32_t smb2_io_buf_size(void) {
    return SMB2_IO_BUF_SIZE;
}

WASM_EXPORT uint32_t smb2_header_size(void) {
    return SMB2_HEADER_SIZE;
}

/* ---- Protocol magic detection and framing ---- */

WASM_EXPORT int32_t smb2_is_smb2_packet(const BYTE *buf, uint32_t len) {
    if (buf == NULL || len < 4u) {
        return 0;
    }
    return rd_u32_le(buf) == SMB2_PROTOCOL_ID ? 1 : 0;
}

WASM_EXPORT int32_t smb2_is_transform_header(const BYTE *buf, uint32_t len) {
    if (buf == NULL || len < 4u) {
        return 0;
    }
    return rd_u32_le(buf) == SMB2_TRANSFORM_PROTOCOL_ID ? 1 : 0;
}

WASM_EXPORT int32_t smb2_is_compression_header(const BYTE *buf, uint32_t len) {
    if (buf == NULL || len < 4u) {
        return 0;
    }
    return rd_u32_le(buf) == SMB2_COMPRESSION_PROTOCOL_ID ? 1 : 0;
}

/* Direct TCP (RFC 1002 / MS-SMB2 2.1): byte 0 == 0x00, bytes 1..3 big-endian length. */
WASM_EXPORT int32_t smb2_tcp_frame_len(const BYTE *buf, uint32_t len) {
    if (buf == NULL || len < SMB2_TCP_HEADER_SIZE) {
        return SMB2_ERR_TRUNCATED;
    }
    if (buf[0] != 0x00u) {
        return SMB2_ERR_BAD_MAGIC;
    }
    return (int32_t)(((uint32_t)buf[1] << 16) | ((uint32_t)buf[2] << 8) | (uint32_t)buf[3]);
}

WASM_EXPORT int32_t smb2_tcp_frame_encode(BYTE *out, uint32_t out_cap, uint32_t payload_len) {
    if (out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (out_cap < SMB2_TCP_HEADER_SIZE) {
        return SMB2_ERR_NO_SPACE;
    }
    if (payload_len > 0x00FFFFFFu) {
        return SMB2_ERR_OVERFLOW;
    }
    out[0] = 0x00u;
    out[1] = (BYTE)((payload_len >> 16) & 0xFFu);
    out[2] = (BYTE)((payload_len >> 8) & 0xFFu);
    out[3] = (BYTE)(payload_len & 0xFFu);
    return (int32_t)SMB2_TCP_HEADER_SIZE;
}

/* ---- Lookup tables and classifiers ---- */

static const BYTE g_cmd_names[19][17] = {
    "NEGOTIATE",
    "SESSION_SETUP",
    "LOGOFF",
    "TREE_CONNECT",
    "TREE_DISCONNECT",
    "CREATE",
    "CLOSE",
    "FLUSH",
    "READ",
    "WRITE",
    "LOCK",
    "IOCTL",
    "CANCEL",
    "ECHO",
    "QUERY_DIRECTORY",
    "CHANGE_NOTIFY",
    "QUERY_INFO",
    "SET_INFO",
    "OPLOCK_BREAK"
};

static const BYTE g_str_unknown[]     = "UNKNOWN";
static const BYTE g_str_smb202[]      = "SMB 2.0.2";
static const BYTE g_str_smb210[]      = "SMB 2.1";
static const BYTE g_str_smb300[]      = "SMB 3.0";
static const BYTE g_str_smb302[]      = "SMB 3.0.2";
static const BYTE g_str_smb311[]      = "SMB 3.1.1";
static const BYTE g_str_smb2xx[]      = "SMB 2.??";

static const BYTE g_ctx_preauth[]     = "PREAUTH_INTEGRITY_CAPABILITIES";
static const BYTE g_ctx_encrypt[]     = "ENCRYPTION_CAPABILITIES";
static const BYTE g_ctx_compress[]    = "COMPRESSION_CAPABILITIES";
static const BYTE g_ctx_netname[]     = "NETNAME_NEGOTIATE_CONTEXT_ID";
static const BYTE g_ctx_transport[]   = "TRANSPORT_CAPABILITIES";
static const BYTE g_ctx_rdma[]        = "RDMA_TRANSFORM_CAPABILITIES";
static const BYTE g_ctx_signing[]     = "SIGNING_CAPABILITIES";

static const BYTE g_share_disk[]      = "DISK";
static const BYTE g_share_pipe[]      = "PIPE";
static const BYTE g_share_print[]     = "PRINT";

static const BYTE g_st_success[]      = "STATUS_SUCCESS";
static const BYTE g_st_pending[]      = "STATUS_PENDING";
static const BYTE g_st_more_proc[]    = "STATUS_MORE_PROCESSING_REQUIRED";
static const BYTE g_st_access[]       = "STATUS_ACCESS_DENIED";
static const BYTE g_st_name_inv[]     = "STATUS_OBJECT_NAME_INVALID";
static const BYTE g_st_name_nf[]      = "STATUS_OBJECT_NAME_NOT_FOUND";
static const BYTE g_st_path_nf[]      = "STATUS_OBJECT_PATH_NOT_FOUND";
static const BYTE g_st_sharing[]      = "STATUS_SHARING_VIOLATION";
static const BYTE g_st_logon[]        = "STATUS_LOGON_FAILURE";
static const BYTE g_st_bad_net[]      = "STATUS_BAD_NETWORK_NAME";
static const BYTE g_st_inv_param[]    = "STATUS_INVALID_PARAMETER";
static const BYTE g_st_eof[]          = "STATUS_END_OF_FILE";
static const BYTE g_st_closed[]       = "STATUS_FILE_CLOSED";
static const BYTE g_st_sess_del[]     = "STATUS_USER_SESSION_DELETED";
static const BYTE g_st_sess_exp[]     = "STATUS_NETWORK_SESSION_EXPIRED";

WASM_EXPORT int32_t smb2_is_valid_command(uint16_t cmd) {
    return cmd <= SMB2_CMD_MAX ? 1 : 0;
}

WASM_EXPORT const BYTE *smb2_command_name(uint16_t cmd) {
    if (cmd <= SMB2_CMD_MAX) {
        return g_cmd_names[cmd];
    }
    return g_str_unknown;
}

WASM_EXPORT const BYTE *smb2_dialect_name(uint16_t dialect) {
    switch (dialect) {
    case SMB2_DIALECT_0202:     return g_str_smb202;
    case SMB2_DIALECT_0210:     return g_str_smb210;
    case SMB2_DIALECT_0300:     return g_str_smb300;
    case SMB2_DIALECT_0302:     return g_str_smb302;
    case SMB2_DIALECT_0311:     return g_str_smb311;
    case SMB2_DIALECT_WILDCARD: return g_str_smb2xx;
    default:                    return g_str_unknown;
    }
}

/* Returns 2 for SMB 2.x, 3 for SMB 3.x, 0xFF for wildcard 0x02FF, 0 otherwise. */
WASM_EXPORT uint32_t smb2_dialect_family(uint16_t dialect) {
    switch (dialect) {
    case SMB2_DIALECT_0202:
    case SMB2_DIALECT_0210:
        return 2u;
    case SMB2_DIALECT_0300:
    case SMB2_DIALECT_0302:
    case SMB2_DIALECT_0311:
        return 3u;
    case SMB2_DIALECT_WILDCARD:
        return 0xFFu;
    default:
        return 0u;
    }
}

WASM_EXPORT int32_t smb2_dialect_supports_large_mtu(uint16_t dialect) {
    return (dialect == SMB2_DIALECT_0210 ||
            dialect == SMB2_DIALECT_0300 ||
            dialect == SMB2_DIALECT_0302 ||
            dialect == SMB2_DIALECT_0311) ? 1 : 0;
}

WASM_EXPORT int32_t smb2_dialect_supports_encryption(uint16_t dialect) {
    return (dialect == SMB2_DIALECT_0300 ||
            dialect == SMB2_DIALECT_0302 ||
            dialect == SMB2_DIALECT_0311) ? 1 : 0;
}

WASM_EXPORT int32_t smb2_dialect_supports_preauth(uint16_t dialect) {
    return dialect == SMB2_DIALECT_0311 ? 1 : 0;
}

WASM_EXPORT int32_t smb2_dialect_supports_compression(uint16_t dialect) {
    return dialect == SMB2_DIALECT_0311 ? 1 : 0;
}

WASM_EXPORT uint16_t smb2_select_common_dialect(const uint16_t *client_dialects, uint32_t count) {
    static const uint16_t server_dialects[5] = {
        SMB2_DIALECT_0311,
        SMB2_DIALECT_0302,
        SMB2_DIALECT_0300,
        SMB2_DIALECT_0210,
        SMB2_DIALECT_0202
    };
    uint32_t s;
    uint32_t c;
    if (client_dialects == NULL || count == 0u) {
        return 0u;
    }
    for (s = 0u; s < 5u; ++s) {
        for (c = 0u; c < count; ++c) {
            if (client_dialects[c] == server_dialects[s]) {
                return server_dialects[s];
            }
        }
    }
    return 0u;
}

WASM_EXPORT const BYTE *smb2_negotiate_context_name(uint16_t ctx_type) {
    switch (ctx_type) {
    case SMB2_PREAUTH_INTEGRITY_CAP:    return g_ctx_preauth;
    case SMB2_ENCRYPTION_CAP:           return g_ctx_encrypt;
    case SMB2_COMPRESSION_CAP:          return g_ctx_compress;
    case SMB2_NETNAME_NEGOTIATE_CTX_ID: return g_ctx_netname;
    case SMB2_TRANSPORT_CAP:            return g_ctx_transport;
    case SMB2_RDMA_TRANSFORM_CAP:       return g_ctx_rdma;
    case SMB2_SIGNING_CAP:              return g_ctx_signing;
    default:                            return g_str_unknown;
    }
}

WASM_EXPORT const BYTE *smb2_share_type_name(BYTE share_type) {
    switch (share_type) {
    case SMB2_SHARE_TYPE_DISK:  return g_share_disk;
    case SMB2_SHARE_TYPE_PIPE:  return g_share_pipe;
    case SMB2_SHARE_TYPE_PRINT: return g_share_print;
    default:                    return g_str_unknown;
    }
}

WASM_EXPORT const BYTE *smb2_status_name(uint32_t status) {
    switch (status) {
    case STATUS_SUCCESS:                  return g_st_success;
    case STATUS_PENDING:                  return g_st_pending;
    case STATUS_MORE_PROCESSING_REQUIRED: return g_st_more_proc;
    case STATUS_ACCESS_DENIED:            return g_st_access;
    case STATUS_OBJECT_NAME_INVALID:      return g_st_name_inv;
    case STATUS_OBJECT_NAME_NOT_FOUND:    return g_st_name_nf;
    case STATUS_OBJECT_PATH_NOT_FOUND:    return g_st_path_nf;
    case STATUS_SHARING_VIOLATION:        return g_st_sharing;
    case STATUS_LOGON_FAILURE:            return g_st_logon;
    case STATUS_BAD_NETWORK_NAME:         return g_st_bad_net;
    case STATUS_INVALID_PARAMETER:        return g_st_inv_param;
    case STATUS_END_OF_FILE:              return g_st_eof;
    case STATUS_FILE_CLOSED:              return g_st_closed;
    case STATUS_USER_SESSION_DELETED:     return g_st_sess_del;
    case STATUS_NETWORK_SESSION_EXPIRED:  return g_st_sess_exp;
    default:                              return g_str_unknown;
    }
}

/* ---- 64-byte SMB2 Header codec (MS-SMB2 2.2.1.1 / 2.2.1.2) ---- */

WASM_EXPORT int32_t smb2_header_decode(const BYTE *buf, uint32_t len, smb2_header_t *out) {
    uint16_t ssize;
    uint32_t flags;
    if (buf == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (len < SMB2_HEADER_SIZE) {
        return SMB2_ERR_TRUNCATED;
    }
    if (rd_u32_le(buf) != SMB2_PROTOCOL_ID) {
        return SMB2_ERR_BAD_MAGIC;
    }
    ssize = rd_u16_le(buf + 4);
    if (ssize != SMB2_SSIZE_HEADER) {
        return SMB2_ERR_BAD_SIZE;
    }

    flags = rd_u32_le(buf + 16);
    out->structure_size  = ssize;
    out->credit_charge   = rd_u16_le(buf + 6);
    out->status          = rd_u32_le(buf + 8);
    out->command         = rd_u16_le(buf + 12);
    out->credit_req_resp = rd_u16_le(buf + 14);
    out->flags           = flags;
    out->next_command    = rd_u32_le(buf + 20);
    out->message_id      = rd_u64_le(buf + 24);
    if ((flags & SMB2_FLAGS_ASYNC_COMMAND) != 0u) {
        out->async_id   = rd_u64_le(buf + 32);
        out->process_id = 0u;
        out->tree_id    = 0u;
    } else {
        out->async_id   = 0u;
        out->process_id = rd_u32_le(buf + 32);
        out->tree_id    = rd_u32_le(buf + 36);
    }
    out->session_id = rd_u64_le(buf + 40);
    smb2_copy(out->signature, buf + 48, SMB2_SIGNATURE_SIZE);
    return SMB2_OK;
}

WASM_EXPORT int32_t smb2_header_encode(const smb2_header_t *hdr, BYTE *out, uint32_t out_cap) {
    if (hdr == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (out_cap < SMB2_HEADER_SIZE) {
        return SMB2_ERR_NO_SPACE;
    }
    wr_u32_le(out + 0, SMB2_PROTOCOL_ID);
    wr_u16_le(out + 4, SMB2_SSIZE_HEADER);
    wr_u16_le(out + 6, hdr->credit_charge);
    wr_u32_le(out + 8, hdr->status);
    wr_u16_le(out + 12, hdr->command);
    wr_u16_le(out + 14, hdr->credit_req_resp);
    wr_u32_le(out + 16, hdr->flags);
    wr_u32_le(out + 20, hdr->next_command);
    wr_u64_le(out + 24, hdr->message_id);
    if ((hdr->flags & SMB2_FLAGS_ASYNC_COMMAND) != 0u) {
        wr_u64_le(out + 32, hdr->async_id);
    } else {
        wr_u32_le(out + 32, hdr->process_id);
        wr_u32_le(out + 36, hdr->tree_id);
    }
    wr_u64_le(out + 40, hdr->session_id);
    smb2_copy(out + 48, hdr->signature, SMB2_SIGNATURE_SIZE);
    return (int32_t)SMB2_HEADER_SIZE;
}

/* ---- Compound chain walker ---- */

/*
 * Walks one entry of a compound SMB2 packet starting at offset.
 * Writes the next entry's offset to *out_next_offset (0 if this is the last
 * entry) and this entry's byte length to *out_pkt_len.
 */
WASM_EXPORT int32_t smb2_compound_next(
    const BYTE *buf,
    uint32_t len,
    uint32_t offset,
    uint32_t *out_next_offset,
    uint32_t *out_pkt_len
) {
    uint32_t avail;
    uint32_t next_cmd;
    if (buf == NULL || out_next_offset == NULL || out_pkt_len == NULL) {
        return SMB2_ERR_NULL;
    }
    if (offset > len) {
        return SMB2_ERR_OVERFLOW;
    }
    avail = len - offset;
    if (avail < SMB2_HEADER_SIZE) {
        return SMB2_ERR_TRUNCATED;
    }
    if (rd_u32_le(buf + offset) != SMB2_PROTOCOL_ID) {
        return SMB2_ERR_BAD_MAGIC;
    }
    if (rd_u16_le(buf + offset + 4) != SMB2_SSIZE_HEADER) {
        return SMB2_ERR_BAD_SIZE;
    }

    next_cmd = rd_u32_le(buf + offset + 20);
    if (next_cmd == 0u) {
        *out_next_offset = 0u;
        *out_pkt_len = avail;
        return SMB2_OK;
    }
    if (next_cmd < SMB2_HEADER_SIZE) {
        return SMB2_ERR_BAD_SIZE;
    }
    if ((next_cmd & (SMB2_COMPOUND_ALIGN - 1u)) != 0u) {
        return SMB2_ERR_BAD_ALIGN;
    }
    if (next_cmd > avail) {
        return SMB2_ERR_OVERFLOW;
    }
    *out_next_offset = offset + next_cmd;
    *out_pkt_len = next_cmd;
    return SMB2_OK;
}

WASM_EXPORT int32_t smb2_compound_count(const BYTE *buf, uint32_t len) {
    uint32_t offset = 0u;
    uint32_t next_offset = 0u;
    uint32_t pkt_len = 0u;
    int32_t count = 0;
    int32_t rc;
    if (buf == NULL) {
        return SMB2_ERR_NULL;
    }
    if (len < SMB2_HEADER_SIZE) {
        return SMB2_ERR_TRUNCATED;
    }
    while (1) {
        rc = smb2_compound_next(buf, len, offset, &next_offset, &pkt_len);
        if (rc != SMB2_OK) {
            return rc;
        }
        ++count;
        if (next_offset == 0u) {
            break;
        }
        if (count > 1024) {
            return SMB2_ERR_OVERFLOW;
        }
        offset = next_offset;
    }
    return count;
}

/* ---- Static header state helpers ---- */

WASM_EXPORT smb2_header_t *smb2_state_header_ptr(void) {
    return &g_hdr;
}

WASM_EXPORT int32_t smb2_state_header_decode(const BYTE *buf, uint32_t len) {
    return smb2_header_decode(buf, len, &g_hdr);
}

WASM_EXPORT int32_t smb2_state_header_encode(BYTE *out, uint32_t out_cap) {
    return smb2_header_encode(&g_hdr, out, out_cap);
}

WASM_EXPORT void smb2_header_reset(uint16_t command, uint32_t flags) {
    smb2_zero((BYTE *)&g_hdr, sizeof(g_hdr));
    g_hdr.structure_size = SMB2_SSIZE_HEADER;
    g_hdr.command = command;
    g_hdr.flags = flags;
}

WASM_EXPORT uint16_t smb2_header_get_command(void)          { return g_hdr.command; }
WASM_EXPORT uint16_t smb2_header_get_credit_charge(void)    { return g_hdr.credit_charge; }
WASM_EXPORT uint32_t smb2_header_get_status(void)           { return g_hdr.status; }
WASM_EXPORT uint16_t smb2_header_get_credit_req_resp(void)  { return g_hdr.credit_req_resp; }
WASM_EXPORT uint32_t smb2_header_get_flags(void)            { return g_hdr.flags; }
WASM_EXPORT uint32_t smb2_header_get_next_command(void)     { return g_hdr.next_command; }
WASM_EXPORT uint32_t smb2_header_get_message_id_lo(void)    { return (uint32_t)(g_hdr.message_id & 0xFFFFFFFFu); }
WASM_EXPORT uint32_t smb2_header_get_message_id_hi(void)    { return (uint32_t)(g_hdr.message_id >> 32); }
WASM_EXPORT uint32_t smb2_header_get_process_id(void)       { return g_hdr.process_id; }
WASM_EXPORT uint32_t smb2_header_get_tree_id(void)          { return g_hdr.tree_id; }
WASM_EXPORT uint32_t smb2_header_get_async_id_lo(void)      { return (uint32_t)(g_hdr.async_id & 0xFFFFFFFFu); }
WASM_EXPORT uint32_t smb2_header_get_async_id_hi(void)      { return (uint32_t)(g_hdr.async_id >> 32); }
WASM_EXPORT uint32_t smb2_header_get_session_id_lo(void)    { return (uint32_t)(g_hdr.session_id & 0xFFFFFFFFu); }
WASM_EXPORT uint32_t smb2_header_get_session_id_hi(void)    { return (uint32_t)(g_hdr.session_id >> 32); }
WASM_EXPORT int32_t  smb2_header_is_async(void)             { return (g_hdr.flags & SMB2_FLAGS_ASYNC_COMMAND) != 0u ? 1 : 0; }
WASM_EXPORT int32_t  smb2_header_is_response(void)          { return (g_hdr.flags & SMB2_FLAGS_SERVER_TO_REDIR) != 0u ? 1 : 0; }
WASM_EXPORT int32_t  smb2_header_is_signed(void)            { return (g_hdr.flags & SMB2_FLAGS_SIGNED) != 0u ? 1 : 0; }
WASM_EXPORT BYTE    *smb2_header_get_signature_ptr(void)    { return g_hdr.signature; }

WASM_EXPORT void smb2_header_set_credit_charge(uint16_t v)  { g_hdr.credit_charge = v; }
WASM_EXPORT void smb2_header_set_status(uint32_t v)         { g_hdr.status = v; }
WASM_EXPORT void smb2_header_set_credit_req_resp(uint16_t v){ g_hdr.credit_req_resp = v; }
WASM_EXPORT void smb2_header_set_next_command(uint32_t v)   { g_hdr.next_command = v; }
WASM_EXPORT void smb2_header_set_process_id(uint32_t v)     { g_hdr.process_id = v; }
WASM_EXPORT void smb2_header_set_tree_id(uint32_t v)        { g_hdr.tree_id = v; }

WASM_EXPORT void smb2_header_set_message_id(uint32_t lo, uint32_t hi) {
    g_hdr.message_id = (uint64_t)lo | ((uint64_t)hi << 32);
}

WASM_EXPORT void smb2_header_set_async_id(uint32_t lo, uint32_t hi) {
    g_hdr.async_id = (uint64_t)lo | ((uint64_t)hi << 32);
}

WASM_EXPORT void smb2_header_set_session_id(uint32_t lo, uint32_t hi) {
    g_hdr.session_id = (uint64_t)lo | ((uint64_t)hi << 32);
}

WASM_EXPORT void smb2_header_set_signature(const BYTE *sig16) {
    if (sig16 != NULL) {
        smb2_copy(g_hdr.signature, sig16, SMB2_SIGNATURE_SIZE);
    }
}

/* ---- NEGOTIATE (0x0000) Request / Response (MS-SMB2 2.2.3 / 2.2.4) ---- */

WASM_EXPORT int32_t smb2_negotiate_req_decode(const BYTE *buf, uint32_t len, smb2_negotiate_req_t *out) {
    uint16_t ssize;
    uint16_t dcount;
    uint32_t i;
    uint32_t has_311 = 0u;
    if (buf == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (len < SMB2_WIRE_NEG_REQ_FIXED) {
        return SMB2_ERR_TRUNCATED;
    }
    ssize = rd_u16_le(buf + 0);
    if (ssize != SMB2_SSIZE_NEG_REQ) {
        return SMB2_ERR_BAD_SIZE;
    }
    dcount = rd_u16_le(buf + 2);
    if (dcount == 0u || dcount > SMB2_MAX_NEG_DIALECTS) {
        return SMB2_ERR_BAD_PARAM;
    }
    if (len < SMB2_WIRE_NEG_REQ_FIXED + (uint32_t)dcount * 2u) {
        return SMB2_ERR_TRUNCATED;
    }

    smb2_zero((BYTE *)out, sizeof(*out));
    out->structure_size = ssize;
    out->dialect_count  = dcount;
    out->security_mode  = rd_u16_le(buf + 4);
    out->reserved       = rd_u16_le(buf + 6);
    out->capabilities   = rd_u32_le(buf + 8);
    smb2_copy(out->client_guid, buf + 12, SMB2_GUID_SIZE);

    for (i = 0u; i < (uint32_t)dcount; ++i) {
        uint16_t d = rd_u16_le(buf + 36u + i * 2u);
        out->dialects[i] = d;
        if (d == SMB2_DIALECT_0311) {
            has_311 = 1u;
        }
    }

    if (has_311 != 0u) {
        out->negotiate_context_offset = rd_u32_le(buf + 28);
        out->negotiate_context_count  = rd_u16_le(buf + 32);
        out->reserved2                = rd_u16_le(buf + 34);
    } else {
        out->client_start_time = rd_u64_le(buf + 28);
    }
    return SMB2_OK;
}

WASM_EXPORT int32_t smb2_negotiate_req_encode(const smb2_negotiate_req_t *req, BYTE *out, uint32_t out_cap) {
    uint32_t total;
    uint32_t i;
    uint32_t has_311 = 0u;
    if (req == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (req->dialect_count == 0u || req->dialect_count > SMB2_MAX_NEG_DIALECTS) {
        return SMB2_ERR_BAD_PARAM;
    }
    total = SMB2_WIRE_NEG_REQ_FIXED + (uint32_t)req->dialect_count * 2u;
    if (out_cap < total) {
        return SMB2_ERR_NO_SPACE;
    }

    wr_u16_le(out + 0, SMB2_SSIZE_NEG_REQ);
    wr_u16_le(out + 2, req->dialect_count);
    wr_u16_le(out + 4, req->security_mode);
    wr_u16_le(out + 6, 0u);
    wr_u32_le(out + 8, req->capabilities);
    smb2_copy(out + 12, req->client_guid, SMB2_GUID_SIZE);

    for (i = 0u; i < (uint32_t)req->dialect_count; ++i) {
        wr_u16_le(out + 36u + i * 2u, req->dialects[i]);
        if (req->dialects[i] == SMB2_DIALECT_0311) {
            has_311 = 1u;
        }
    }

    if (has_311 != 0u) {
        wr_u32_le(out + 28, req->negotiate_context_offset);
        wr_u16_le(out + 32, req->negotiate_context_count);
        wr_u16_le(out + 34, 0u);
    } else {
        wr_u64_le(out + 28, req->client_start_time);
    }
    return (int32_t)total;
}

WASM_EXPORT int32_t smb2_negotiate_resp_decode(const BYTE *buf, uint32_t len, smb2_negotiate_resp_t *out) {
    uint16_t ssize;
    if (buf == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (len < SMB2_WIRE_NEG_RESP_FIXED) {
        return SMB2_ERR_TRUNCATED;
    }
    ssize = rd_u16_le(buf + 0);
    if (ssize != SMB2_SSIZE_NEG_RESP) {
        return SMB2_ERR_BAD_SIZE;
    }
    out->structure_size           = ssize;
    out->security_mode            = rd_u16_le(buf + 2);
    out->dialect_revision         = rd_u16_le(buf + 4);
    out->negotiate_context_count  = rd_u16_le(buf + 6);
    smb2_copy(out->server_guid, buf + 8, SMB2_GUID_SIZE);
    out->capabilities             = rd_u32_le(buf + 24);
    out->max_transact_size        = rd_u32_le(buf + 28);
    out->max_read_size            = rd_u32_le(buf + 32);
    out->max_write_size           = rd_u32_le(buf + 36);
    out->system_time              = rd_u64_le(buf + 40);
    out->server_start_time        = rd_u64_le(buf + 48);
    out->security_buffer_offset   = rd_u16_le(buf + 56);
    out->security_buffer_length   = rd_u16_le(buf + 58);
    out->negotiate_context_offset = rd_u32_le(buf + 60);
    return SMB2_OK;
}

WASM_EXPORT int32_t smb2_negotiate_resp_encode(const smb2_negotiate_resp_t *resp, BYTE *out, uint32_t out_cap) {
    if (resp == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (out_cap < SMB2_WIRE_NEG_RESP_FIXED) {
        return SMB2_ERR_NO_SPACE;
    }
    wr_u16_le(out + 0, SMB2_SSIZE_NEG_RESP);
    wr_u16_le(out + 2, resp->security_mode);
    wr_u16_le(out + 4, resp->dialect_revision);
    wr_u16_le(out + 6, resp->negotiate_context_count);
    smb2_copy(out + 8, resp->server_guid, SMB2_GUID_SIZE);
    wr_u32_le(out + 24, resp->capabilities);
    wr_u32_le(out + 28, resp->max_transact_size);
    wr_u32_le(out + 32, resp->max_read_size);
    wr_u32_le(out + 36, resp->max_write_size);
    wr_u64_le(out + 40, resp->system_time);
    wr_u64_le(out + 48, resp->server_start_time);
    wr_u16_le(out + 56, resp->security_buffer_offset);
    wr_u16_le(out + 58, resp->security_buffer_length);
    wr_u32_le(out + 60, resp->negotiate_context_offset);
    return (int32_t)SMB2_WIRE_NEG_RESP_FIXED;
}

/* ---- SESSION_SETUP (0x0001) Request / Response (MS-SMB2 2.2.5 / 2.2.6) ---- */

WASM_EXPORT int32_t smb2_session_setup_req_decode(const BYTE *buf, uint32_t len, smb2_session_setup_req_t *out) {
    uint16_t ssize;
    if (buf == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (len < SMB2_WIRE_SESS_REQ_FIXED) {
        return SMB2_ERR_TRUNCATED;
    }
    ssize = rd_u16_le(buf + 0);
    if (ssize != SMB2_SSIZE_SESS_REQ) {
        return SMB2_ERR_BAD_SIZE;
    }
    out->structure_size         = ssize;
    out->flags                  = buf[2];
    out->security_mode          = buf[3];
    out->capabilities           = rd_u32_le(buf + 4);
    out->channel                = rd_u32_le(buf + 8);
    out->security_buffer_offset = rd_u16_le(buf + 12);
    out->security_buffer_length = rd_u16_le(buf + 14);
    out->previous_session_id    = rd_u64_le(buf + 16);
    return SMB2_OK;
}

WASM_EXPORT int32_t smb2_session_setup_req_encode(const smb2_session_setup_req_t *req, BYTE *out, uint32_t out_cap) {
    if (req == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (out_cap < SMB2_WIRE_SESS_REQ_FIXED) {
        return SMB2_ERR_NO_SPACE;
    }
    wr_u16_le(out + 0, SMB2_SSIZE_SESS_REQ);
    out[2] = req->flags;
    out[3] = req->security_mode;
    wr_u32_le(out + 4, req->capabilities);
    wr_u32_le(out + 8, req->channel);
    wr_u16_le(out + 12, req->security_buffer_offset);
    wr_u16_le(out + 14, req->security_buffer_length);
    wr_u64_le(out + 16, req->previous_session_id);
    return (int32_t)SMB2_WIRE_SESS_REQ_FIXED;
}

WASM_EXPORT int32_t smb2_session_setup_resp_decode(const BYTE *buf, uint32_t len, smb2_session_setup_resp_t *out) {
    uint16_t ssize;
    if (buf == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (len < SMB2_WIRE_SESS_RESP_FIXED) {
        return SMB2_ERR_TRUNCATED;
    }
    ssize = rd_u16_le(buf + 0);
    if (ssize != SMB2_SSIZE_SESS_RESP) {
        return SMB2_ERR_BAD_SIZE;
    }
    out->structure_size         = ssize;
    out->session_flags          = rd_u16_le(buf + 2);
    out->security_buffer_offset = rd_u16_le(buf + 4);
    out->security_buffer_length = rd_u16_le(buf + 6);
    return SMB2_OK;
}

WASM_EXPORT int32_t smb2_session_setup_resp_encode(const smb2_session_setup_resp_t *resp, BYTE *out, uint32_t out_cap) {
    if (resp == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (out_cap < SMB2_WIRE_SESS_RESP_FIXED) {
        return SMB2_ERR_NO_SPACE;
    }
    wr_u16_le(out + 0, SMB2_SSIZE_SESS_RESP);
    wr_u16_le(out + 2, resp->session_flags);
    wr_u16_le(out + 4, resp->security_buffer_offset);
    wr_u16_le(out + 6, resp->security_buffer_length);
    return (int32_t)SMB2_WIRE_SESS_RESP_FIXED;
}

/* ---- TREE_CONNECT (0x0003) Request / Response (MS-SMB2 2.2.9 / 2.2.10) ---- */

WASM_EXPORT int32_t smb2_tree_connect_req_decode(const BYTE *buf, uint32_t len, smb2_tree_connect_req_t *out) {
    uint16_t ssize;
    if (buf == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (len < SMB2_WIRE_TREE_REQ_FIXED) {
        return SMB2_ERR_TRUNCATED;
    }
    ssize = rd_u16_le(buf + 0);
    if (ssize != SMB2_SSIZE_TREE_REQ) {
        return SMB2_ERR_BAD_SIZE;
    }
    out->structure_size = ssize;
    out->flags          = rd_u16_le(buf + 2);
    out->path_offset    = rd_u16_le(buf + 4);
    out->path_length    = rd_u16_le(buf + 6);
    return SMB2_OK;
}

WASM_EXPORT int32_t smb2_tree_connect_req_encode(const smb2_tree_connect_req_t *req, BYTE *out, uint32_t out_cap) {
    if (req == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (out_cap < SMB2_WIRE_TREE_REQ_FIXED) {
        return SMB2_ERR_NO_SPACE;
    }
    wr_u16_le(out + 0, SMB2_SSIZE_TREE_REQ);
    wr_u16_le(out + 2, req->flags);
    wr_u16_le(out + 4, req->path_offset);
    wr_u16_le(out + 6, req->path_length);
    return (int32_t)SMB2_WIRE_TREE_REQ_FIXED;
}

WASM_EXPORT int32_t smb2_tree_connect_resp_decode(const BYTE *buf, uint32_t len, smb2_tree_connect_resp_t *out) {
    uint16_t ssize;
    if (buf == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (len < SMB2_WIRE_TREE_RESP_FIXED) {
        return SMB2_ERR_TRUNCATED;
    }
    ssize = rd_u16_le(buf + 0);
    if (ssize != SMB2_SSIZE_TREE_RESP) {
        return SMB2_ERR_BAD_SIZE;
    }
    out->structure_size = ssize;
    out->share_type     = buf[2];
    out->reserved       = buf[3];
    out->share_flags    = rd_u32_le(buf + 4);
    out->capabilities   = rd_u32_le(buf + 8);
    out->maximal_access = rd_u32_le(buf + 12);
    return SMB2_OK;
}

WASM_EXPORT int32_t smb2_tree_connect_resp_encode(const smb2_tree_connect_resp_t *resp, BYTE *out, uint32_t out_cap) {
    if (resp == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (out_cap < SMB2_WIRE_TREE_RESP_FIXED) {
        return SMB2_ERR_NO_SPACE;
    }
    wr_u16_le(out + 0, SMB2_SSIZE_TREE_RESP);
    out[2] = resp->share_type;
    out[3] = 0u;
    wr_u32_le(out + 4, resp->share_flags);
    wr_u32_le(out + 8, resp->capabilities);
    wr_u32_le(out + 12, resp->maximal_access);
    return (int32_t)SMB2_WIRE_TREE_RESP_FIXED;
}

/* ---- CREATE (0x0005) Request / Response (MS-SMB2 2.2.13 / 2.2.14) ---- */

WASM_EXPORT int32_t smb2_create_req_decode(const BYTE *buf, uint32_t len, smb2_create_req_t *out) {
    uint16_t ssize;
    if (buf == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (len < SMB2_WIRE_CREATE_REQ_FIXED) {
        return SMB2_ERR_TRUNCATED;
    }
    ssize = rd_u16_le(buf + 0);
    if (ssize != SMB2_SSIZE_CREATE_REQ) {
        return SMB2_ERR_BAD_SIZE;
    }
    out->structure_size         = ssize;
    out->security_flags         = buf[2];
    out->requested_oplock_level = buf[3];
    out->impersonation_level    = rd_u32_le(buf + 4);
    out->smb_create_flags       = rd_u64_le(buf + 8);
    out->reserved               = rd_u64_le(buf + 16);
    out->desired_access         = rd_u32_le(buf + 24);
    out->file_attributes        = rd_u32_le(buf + 28);
    out->share_access           = rd_u32_le(buf + 32);
    out->create_disposition     = rd_u32_le(buf + 36);
    out->create_options         = rd_u32_le(buf + 40);
    out->name_offset            = rd_u16_le(buf + 44);
    out->name_length            = rd_u16_le(buf + 46);
    out->create_contexts_offset = rd_u32_le(buf + 48);
    out->create_contexts_length = rd_u32_le(buf + 52);
    return SMB2_OK;
}

WASM_EXPORT int32_t smb2_create_req_encode(const smb2_create_req_t *req, BYTE *out, uint32_t out_cap) {
    if (req == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (out_cap < SMB2_WIRE_CREATE_REQ_FIXED) {
        return SMB2_ERR_NO_SPACE;
    }
    wr_u16_le(out + 0, SMB2_SSIZE_CREATE_REQ);
    out[2] = req->security_flags;
    out[3] = req->requested_oplock_level;
    wr_u32_le(out + 4, req->impersonation_level);
    wr_u64_le(out + 8, req->smb_create_flags);
    wr_u64_le(out + 16, 0u);
    wr_u32_le(out + 24, req->desired_access);
    wr_u32_le(out + 28, req->file_attributes);
    wr_u32_le(out + 32, req->share_access);
    wr_u32_le(out + 36, req->create_disposition);
    wr_u32_le(out + 40, req->create_options);
    wr_u16_le(out + 44, req->name_offset);
    wr_u16_le(out + 46, req->name_length);
    wr_u32_le(out + 48, req->create_contexts_offset);
    wr_u32_le(out + 52, req->create_contexts_length);
    return (int32_t)SMB2_WIRE_CREATE_REQ_FIXED;
}

WASM_EXPORT int32_t smb2_create_resp_decode(const BYTE *buf, uint32_t len, smb2_create_resp_t *out) {
    uint16_t ssize;
    if (buf == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (len < SMB2_WIRE_CREATE_RESP_FIXED) {
        return SMB2_ERR_TRUNCATED;
    }
    ssize = rd_u16_le(buf + 0);
    if (ssize != SMB2_SSIZE_CREATE_RESP) {
        return SMB2_ERR_BAD_SIZE;
    }
    out->structure_size         = ssize;
    out->oplock_level           = buf[2];
    out->flags                  = buf[3];
    out->create_action          = rd_u32_le(buf + 4);
    out->creation_time          = rd_u64_le(buf + 8);
    out->last_access_time       = rd_u64_le(buf + 16);
    out->last_write_time        = rd_u64_le(buf + 24);
    out->change_time            = rd_u64_le(buf + 32);
    out->allocation_size        = rd_u64_le(buf + 40);
    out->end_of_file            = rd_u64_le(buf + 48);
    out->file_attributes        = rd_u32_le(buf + 56);
    out->reserved2              = rd_u32_le(buf + 60);
    out->file_id_persistent     = rd_u64_le(buf + 64);
    out->file_id_volatile       = rd_u64_le(buf + 72);
    out->create_contexts_offset = rd_u32_le(buf + 80);
    out->create_contexts_length = rd_u32_le(buf + 84);
    return SMB2_OK;
}

WASM_EXPORT int32_t smb2_create_resp_encode(const smb2_create_resp_t *resp, BYTE *out, uint32_t out_cap) {
    if (resp == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (out_cap < SMB2_WIRE_CREATE_RESP_FIXED) {
        return SMB2_ERR_NO_SPACE;
    }
    wr_u16_le(out + 0, SMB2_SSIZE_CREATE_RESP);
    out[2] = resp->oplock_level;
    out[3] = resp->flags;
    wr_u32_le(out + 4, resp->create_action);
    wr_u64_le(out + 8, resp->creation_time);
    wr_u64_le(out + 16, resp->last_access_time);
    wr_u64_le(out + 24, resp->last_write_time);
    wr_u64_le(out + 32, resp->change_time);
    wr_u64_le(out + 40, resp->allocation_size);
    wr_u64_le(out + 48, resp->end_of_file);
    wr_u32_le(out + 56, resp->file_attributes);
    wr_u32_le(out + 60, 0u);
    wr_u64_le(out + 64, resp->file_id_persistent);
    wr_u64_le(out + 72, resp->file_id_volatile);
    wr_u32_le(out + 80, resp->create_contexts_offset);
    wr_u32_le(out + 84, resp->create_contexts_length);
    return (int32_t)SMB2_WIRE_CREATE_RESP_FIXED;
}

/* ---- CLOSE (0x0006) Request / Response (MS-SMB2 2.2.15 / 2.2.16) ---- */

WASM_EXPORT int32_t smb2_close_req_decode(const BYTE *buf, uint32_t len, smb2_close_req_t *out) {
    uint16_t ssize;
    if (buf == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (len < SMB2_WIRE_CLOSE_REQ_FIXED) {
        return SMB2_ERR_TRUNCATED;
    }
    ssize = rd_u16_le(buf + 0);
    if (ssize != SMB2_SSIZE_CLOSE_REQ) {
        return SMB2_ERR_BAD_SIZE;
    }
    out->structure_size     = ssize;
    out->flags              = rd_u16_le(buf + 2);
    out->reserved           = rd_u32_le(buf + 4);
    out->file_id_persistent = rd_u64_le(buf + 8);
    out->file_id_volatile   = rd_u64_le(buf + 16);
    return SMB2_OK;
}

WASM_EXPORT int32_t smb2_close_req_encode(const smb2_close_req_t *req, BYTE *out, uint32_t out_cap) {
    if (req == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (out_cap < SMB2_WIRE_CLOSE_REQ_FIXED) {
        return SMB2_ERR_NO_SPACE;
    }
    wr_u16_le(out + 0, SMB2_SSIZE_CLOSE_REQ);
    wr_u16_le(out + 2, req->flags);
    wr_u32_le(out + 4, 0u);
    wr_u64_le(out + 8, req->file_id_persistent);
    wr_u64_le(out + 16, req->file_id_volatile);
    return (int32_t)SMB2_WIRE_CLOSE_REQ_FIXED;
}

WASM_EXPORT int32_t smb2_close_resp_decode(const BYTE *buf, uint32_t len, smb2_close_resp_t *out) {
    uint16_t ssize;
    if (buf == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (len < SMB2_WIRE_CLOSE_RESP_FIXED) {
        return SMB2_ERR_TRUNCATED;
    }
    ssize = rd_u16_le(buf + 0);
    if (ssize != SMB2_SSIZE_CLOSE_RESP) {
        return SMB2_ERR_BAD_SIZE;
    }
    out->structure_size   = ssize;
    out->flags            = rd_u16_le(buf + 2);
    out->reserved         = rd_u32_le(buf + 4);
    out->creation_time    = rd_u64_le(buf + 8);
    out->last_access_time = rd_u64_le(buf + 16);
    out->last_write_time  = rd_u64_le(buf + 24);
    out->change_time      = rd_u64_le(buf + 32);
    out->allocation_size  = rd_u64_le(buf + 40);
    out->end_of_file      = rd_u64_le(buf + 48);
    out->file_attributes  = rd_u32_le(buf + 56);
    return SMB2_OK;
}

WASM_EXPORT int32_t smb2_close_resp_encode(const smb2_close_resp_t *resp, BYTE *out, uint32_t out_cap) {
    if (resp == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (out_cap < SMB2_WIRE_CLOSE_RESP_FIXED) {
        return SMB2_ERR_NO_SPACE;
    }
    wr_u16_le(out + 0, SMB2_SSIZE_CLOSE_RESP);
    wr_u16_le(out + 2, resp->flags);
    wr_u32_le(out + 4, 0u);
    wr_u64_le(out + 8, resp->creation_time);
    wr_u64_le(out + 16, resp->last_access_time);
    wr_u64_le(out + 24, resp->last_write_time);
    wr_u64_le(out + 32, resp->change_time);
    wr_u64_le(out + 40, resp->allocation_size);
    wr_u64_le(out + 48, resp->end_of_file);
    wr_u32_le(out + 56, resp->file_attributes);
    return (int32_t)SMB2_WIRE_CLOSE_RESP_FIXED;
}

/* ---- READ (0x0008) Request / Response (MS-SMB2 2.2.19 / 2.2.20) ---- */

WASM_EXPORT int32_t smb2_read_req_decode(const BYTE *buf, uint32_t len, smb2_read_req_t *out) {
    uint16_t ssize;
    if (buf == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (len < SMB2_WIRE_READ_REQ_FIXED) {
        return SMB2_ERR_TRUNCATED;
    }
    ssize = rd_u16_le(buf + 0);
    if (ssize != SMB2_SSIZE_READ_REQ) {
        return SMB2_ERR_BAD_SIZE;
    }
    out->structure_size           = ssize;
    out->padding                  = buf[2];
    out->flags                    = buf[3];
    out->length                   = rd_u32_le(buf + 4);
    out->offset                   = rd_u64_le(buf + 8);
    out->file_id_persistent       = rd_u64_le(buf + 16);
    out->file_id_volatile         = rd_u64_le(buf + 24);
    out->minimum_count            = rd_u32_le(buf + 32);
    out->channel                  = rd_u32_le(buf + 36);
    out->remaining_bytes          = rd_u32_le(buf + 40);
    out->read_channel_info_offset = rd_u16_le(buf + 44);
    out->read_channel_info_length = rd_u16_le(buf + 46);
    return SMB2_OK;
}

WASM_EXPORT int32_t smb2_read_req_encode(const smb2_read_req_t *req, BYTE *out, uint32_t out_cap) {
    if (req == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (out_cap < SMB2_WIRE_READ_REQ_FIXED) {
        return SMB2_ERR_NO_SPACE;
    }
    wr_u16_le(out + 0, SMB2_SSIZE_READ_REQ);
    out[2] = req->padding;
    out[3] = req->flags;
    wr_u32_le(out + 4, req->length);
    wr_u64_le(out + 8, req->offset);
    wr_u64_le(out + 16, req->file_id_persistent);
    wr_u64_le(out + 24, req->file_id_volatile);
    wr_u32_le(out + 32, req->minimum_count);
    wr_u32_le(out + 36, req->channel);
    wr_u32_le(out + 40, req->remaining_bytes);
    wr_u16_le(out + 44, req->read_channel_info_offset);
    wr_u16_le(out + 46, req->read_channel_info_length);
    return (int32_t)SMB2_WIRE_READ_REQ_FIXED;
}

WASM_EXPORT int32_t smb2_read_resp_decode(const BYTE *buf, uint32_t len, smb2_read_resp_t *out) {
    uint16_t ssize;
    if (buf == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (len < SMB2_WIRE_READ_RESP_FIXED) {
        return SMB2_ERR_TRUNCATED;
    }
    ssize = rd_u16_le(buf + 0);
    if (ssize != SMB2_SSIZE_READ_RESP) {
        return SMB2_ERR_BAD_SIZE;
    }
    out->structure_size = ssize;
    out->data_offset    = buf[2];
    out->reserved       = buf[3];
    out->data_length    = rd_u32_le(buf + 4);
    out->data_remaining = rd_u32_le(buf + 8);
    out->reserved2      = rd_u32_le(buf + 12);
    return SMB2_OK;
}

WASM_EXPORT int32_t smb2_read_resp_encode(const smb2_read_resp_t *resp, BYTE *out, uint32_t out_cap) {
    if (resp == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (out_cap < SMB2_WIRE_READ_RESP_FIXED) {
        return SMB2_ERR_NO_SPACE;
    }
    wr_u16_le(out + 0, SMB2_SSIZE_READ_RESP);
    out[2] = resp->data_offset;
    out[3] = 0u;
    wr_u32_le(out + 4, resp->data_length);
    wr_u32_le(out + 8, resp->data_remaining);
    wr_u32_le(out + 12, 0u);
    return (int32_t)SMB2_WIRE_READ_RESP_FIXED;
}

/* ---- WRITE (0x0009) Request / Response (MS-SMB2 2.2.21 / 2.2.22) ---- */

WASM_EXPORT int32_t smb2_write_req_decode(const BYTE *buf, uint32_t len, smb2_write_req_t *out) {
    uint16_t ssize;
    if (buf == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (len < SMB2_WIRE_WRITE_REQ_FIXED) {
        return SMB2_ERR_TRUNCATED;
    }
    ssize = rd_u16_le(buf + 0);
    if (ssize != SMB2_SSIZE_WRITE_REQ) {
        return SMB2_ERR_BAD_SIZE;
    }
    out->structure_size            = ssize;
    out->data_offset               = rd_u16_le(buf + 2);
    out->length                    = rd_u32_le(buf + 4);
    out->offset                    = rd_u64_le(buf + 8);
    out->file_id_persistent        = rd_u64_le(buf + 16);
    out->file_id_volatile          = rd_u64_le(buf + 24);
    out->channel                   = rd_u32_le(buf + 32);
    out->remaining_bytes           = rd_u32_le(buf + 36);
    out->write_channel_info_offset = rd_u16_le(buf + 40);
    out->write_channel_info_length = rd_u16_le(buf + 42);
    out->flags                     = rd_u32_le(buf + 44);
    return SMB2_OK;
}

WASM_EXPORT int32_t smb2_write_req_encode(const smb2_write_req_t *req, BYTE *out, uint32_t out_cap) {
    if (req == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (out_cap < SMB2_WIRE_WRITE_REQ_FIXED) {
        return SMB2_ERR_NO_SPACE;
    }
    wr_u16_le(out + 0, SMB2_SSIZE_WRITE_REQ);
    wr_u16_le(out + 2, req->data_offset);
    wr_u32_le(out + 4, req->length);
    wr_u64_le(out + 8, req->offset);
    wr_u64_le(out + 16, req->file_id_persistent);
    wr_u64_le(out + 24, req->file_id_volatile);
    wr_u32_le(out + 32, req->channel);
    wr_u32_le(out + 36, req->remaining_bytes);
    wr_u16_le(out + 40, req->write_channel_info_offset);
    wr_u16_le(out + 42, req->write_channel_info_length);
    wr_u32_le(out + 44, req->flags);
    return (int32_t)SMB2_WIRE_WRITE_REQ_FIXED;
}

WASM_EXPORT int32_t smb2_write_resp_decode(const BYTE *buf, uint32_t len, smb2_write_resp_t *out) {
    uint16_t ssize;
    if (buf == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (len < SMB2_WIRE_WRITE_RESP_FIXED) {
        return SMB2_ERR_TRUNCATED;
    }
    ssize = rd_u16_le(buf + 0);
    if (ssize != SMB2_SSIZE_WRITE_RESP) {
        return SMB2_ERR_BAD_SIZE;
    }
    out->structure_size            = ssize;
    out->reserved                  = rd_u16_le(buf + 2);
    out->count                     = rd_u32_le(buf + 4);
    out->remaining                 = rd_u32_le(buf + 8);
    out->write_channel_info_offset = rd_u16_le(buf + 12);
    out->write_channel_info_length = rd_u16_le(buf + 14);
    return SMB2_OK;
}

WASM_EXPORT int32_t smb2_write_resp_encode(const smb2_write_resp_t *resp, BYTE *out, uint32_t out_cap) {
    if (resp == NULL || out == NULL) {
        return SMB2_ERR_NULL;
    }
    if (out_cap < SMB2_WIRE_WRITE_RESP_FIXED) {
        return SMB2_ERR_NO_SPACE;
    }
    wr_u16_le(out + 0, SMB2_SSIZE_WRITE_RESP);
    wr_u16_le(out + 2, 0u);
    wr_u32_le(out + 4, resp->count);
    wr_u32_le(out + 8, resp->remaining);
    wr_u16_le(out + 12, resp->write_channel_info_offset);
    wr_u16_le(out + 14, resp->write_channel_info_length);
    return (int32_t)SMB2_WIRE_WRITE_RESP_FIXED;
}

/* ---- Static command state pointers ---- */

WASM_EXPORT smb2_negotiate_req_t      *smb2_state_neg_req_ptr(void)    { return &g_neg_req; }
WASM_EXPORT smb2_negotiate_resp_t     *smb2_state_neg_resp_ptr(void)   { return &g_neg_resp; }
WASM_EXPORT smb2_session_setup_req_t  *smb2_state_sess_req_ptr(void)   { return &g_sess_req; }
WASM_EXPORT smb2_session_setup_resp_t *smb2_state_sess_resp_ptr(void)  { return &g_sess_resp; }
WASM_EXPORT smb2_tree_connect_req_t   *smb2_state_tree_req_ptr(void)   { return &g_tree_req; }
WASM_EXPORT smb2_tree_connect_resp_t  *smb2_state_tree_resp_ptr(void)  { return &g_tree_resp; }
WASM_EXPORT smb2_create_req_t         *smb2_state_create_req_ptr(void) { return &g_create_req; }
WASM_EXPORT smb2_create_resp_t        *smb2_state_create_resp_ptr(void){ return &g_create_resp; }
WASM_EXPORT smb2_close_req_t          *smb2_state_close_req_ptr(void)  { return &g_close_req; }
WASM_EXPORT smb2_close_resp_t         *smb2_state_close_resp_ptr(void) { return &g_close_resp; }
WASM_EXPORT smb2_read_req_t           *smb2_state_read_req_ptr(void)   { return &g_read_req; }
WASM_EXPORT smb2_read_resp_t          *smb2_state_read_resp_ptr(void)  { return &g_read_resp; }
WASM_EXPORT smb2_write_req_t          *smb2_state_write_req_ptr(void)  { return &g_write_req; }
WASM_EXPORT smb2_write_resp_t         *smb2_state_write_resp_ptr(void) { return &g_write_resp; }
