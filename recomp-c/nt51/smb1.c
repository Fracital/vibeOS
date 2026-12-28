/*
 * NT 5.1 (Windows XP) SMB1 header and message framing core
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/internal/base/inc/smb.h:
 *       SMB_HEADER, NT_SMB_HEADER, SMB_HEADER_PROTOCOL, SMB_PARAMS,
 *       GENERIC_ANDX, SMB_COM_* command codes, SMB_FLAGS_*, SMB_FLAGS2_*,
 *       NEGOTIATE_*, CAP_*, SMB_ERR_CLASS_*, SMB_ERR_*,
 *       REQ_NEGOTIATE, RESP_NEGOTIATE, RESP_NT_NEGOTIATE,
 *       REQ_NT_SESSION_SETUP_ANDX, RESP_SESSION_SETUP_ANDX,
 *       REQ_TREE_CONNECT_ANDX, RESP_21_TREE_CONNECT_ANDX,
 *       REQ_TREE_DISCONNECT, REQ_LOGOFF_ANDX,
 *       REQ_OPEN, REQ_NT_CREATE_ANDX, RESP_NT_CREATE_ANDX,
 *       REQ_NT_READ_ANDX, RESP_READ_ANDX,
 *       REQ_NT_WRITE_ANDX, RESP_WRITE_ANDX,
 *       REQ_CLOSE, REQ_ECHO
 *   - public/internal/base/inc/smbtypes.h:
 *       SMB_DIALECT, SMB_DATE, SMB_TIME
 *   - public/internal/base/inc/smbmacro.h:
 *       ALIGN_SMB_WSTR, SIZEOF_SMB_PARAMS, GET_ANDX_OFFSET
 *   - base/fs/rdr2/inc/cifs.h:
 *       Dialect strings (NTLANMAN "NT LM 0.12", LANMAN21, DOSLANMAN21,
 *       DOSLANMAN12, XENIXCORE, WFW10)
 *   - base/fs/rdr2/rdbss/smb.mrx/smbutils.c:
 *       BASE_DOS_ERROR, SmbErrorMap, Os2ErrorMap,
 *       GetSmbResponseNtStatus, IsValidShortFileName
 *   - public/sdk/inc/ntstatus.h:
 *       NTSTATUS values
 *   - public/sdk/inc/lmerr.h:
 *       NERR_BASE (2100) and NERR_* logon/share errors
 *
 * Wire spec reference: MS-CIFS (Common Internet File System Protocol).
 *
 * Zero imports, static pools, no stubs, no mocks, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  BOOLEAN;
typedef uint16_t USHORT;
typedef uint32_t ULONG;
typedef uint32_t NTSTATUS;

#define TRUE  ((BOOLEAN)1)
#define FALSE ((BOOLEAN)0)

#define NT_ERROR(s)   ((((ULONG)(s)) >> 30) == 3U)
#define NT_WARNING(s) ((((ULONG)(s)) >> 30) == 2U)

/* ---- SMB1 Header constants (public/internal/base/inc/smb.h) ---- */

#define SMB_HEADER_SIZE                32U
#define SMB_MIN_FRAME_SIZE             35U /* 32 header + 1 WordCount + 2 ByteCount */
#define SMB_SECURITY_SIGNATURE_LENGTH  8U
#define SMB_MAX_ANDX_CHAIN             16U
#define SMB_HEADER_PROTOCOL_LE         0x424D53FFU /* 0xFF, 'S', 'M', 'B' */
#define SMB_DIALECT_NO_MATCH           0xFFFFU

#define SMB_COM_NO_ANDX_COMMAND        ((BYTE)0xFFU)

/* SMB_COM_* command codes */
#define SMB_COM_CREATE_DIRECTORY       ((BYTE)0x00U)
#define SMB_COM_DELETE_DIRECTORY       ((BYTE)0x01U)
#define SMB_COM_OPEN                   ((BYTE)0x02U)
#define SMB_COM_CREATE                 ((BYTE)0x03U)
#define SMB_COM_CLOSE                  ((BYTE)0x04U)
#define SMB_COM_FLUSH                  ((BYTE)0x05U)
#define SMB_COM_DELETE                 ((BYTE)0x06U)
#define SMB_COM_RENAME                 ((BYTE)0x07U)
#define SMB_COM_QUERY_INFORMATION      ((BYTE)0x08U)
#define SMB_COM_SET_INFORMATION        ((BYTE)0x09U)
#define SMB_COM_READ                   ((BYTE)0x0AU)
#define SMB_COM_WRITE                  ((BYTE)0x0BU)
#define SMB_COM_LOCK_BYTE_RANGE        ((BYTE)0x0CU)
#define SMB_COM_UNLOCK_BYTE_RANGE      ((BYTE)0x0DU)
#define SMB_COM_CREATE_TEMPORARY       ((BYTE)0x0EU)
#define SMB_COM_CREATE_NEW             ((BYTE)0x0FU)
#define SMB_COM_CHECK_DIRECTORY        ((BYTE)0x10U)
#define SMB_COM_PROCESS_EXIT           ((BYTE)0x11U)
#define SMB_COM_SEEK                   ((BYTE)0x12U)
#define SMB_COM_LOCK_AND_READ          ((BYTE)0x13U)
#define SMB_COM_WRITE_AND_UNLOCK       ((BYTE)0x14U)
#define SMB_COM_READ_RAW               ((BYTE)0x1AU)
#define SMB_COM_READ_MPX               ((BYTE)0x1BU)
#define SMB_COM_READ_MPX_SECONDARY     ((BYTE)0x1CU)
#define SMB_COM_WRITE_RAW              ((BYTE)0x1DU)
#define SMB_COM_WRITE_MPX              ((BYTE)0x1EU)
#define SMB_COM_WRITE_MPX_SECONDARY    ((BYTE)0x1FU)
#define SMB_COM_WRITE_COMPLETE         ((BYTE)0x20U)
#define SMB_COM_QUERY_INFORMATION_SRV  ((BYTE)0x21U)
#define SMB_COM_SET_INFORMATION2       ((BYTE)0x22U)
#define SMB_COM_QUERY_INFORMATION2     ((BYTE)0x23U)
#define SMB_COM_LOCKING_ANDX           ((BYTE)0x24U)
#define SMB_COM_TRANSACTION            ((BYTE)0x25U)
#define SMB_COM_TRANSACTION_SECONDARY  ((BYTE)0x26U)
#define SMB_COM_IOCTL                  ((BYTE)0x27U)
#define SMB_COM_IOCTL_SECONDARY        ((BYTE)0x28U)
#define SMB_COM_COPY                   ((BYTE)0x29U)
#define SMB_COM_MOVE                   ((BYTE)0x2AU)
#define SMB_COM_ECHO                   ((BYTE)0x2BU)
#define SMB_COM_WRITE_AND_CLOSE        ((BYTE)0x2CU)
#define SMB_COM_OPEN_ANDX              ((BYTE)0x2DU)
#define SMB_COM_READ_ANDX              ((BYTE)0x2EU)
#define SMB_COM_WRITE_ANDX             ((BYTE)0x2FU)
#define SMB_COM_CLOSE_AND_TREE_DISC    ((BYTE)0x31U)
#define SMB_COM_TRANSACTION2           ((BYTE)0x32U)
#define SMB_COM_TRANSACTION2_SECONDARY ((BYTE)0x33U)
#define SMB_COM_FIND_CLOSE2            ((BYTE)0x34U)
#define SMB_COM_FIND_NOTIFY_CLOSE      ((BYTE)0x35U)
#define SMB_COM_TREE_CONNECT           ((BYTE)0x70U)
#define SMB_COM_TREE_DISCONNECT        ((BYTE)0x71U)
#define SMB_COM_NEGOTIATE              ((BYTE)0x72U)
#define SMB_COM_SESSION_SETUP_ANDX     ((BYTE)0x73U)
#define SMB_COM_LOGOFF_ANDX            ((BYTE)0x74U)
#define SMB_COM_TREE_CONNECT_ANDX      ((BYTE)0x75U)
#define SMB_COM_QUERY_INFORMATION_DISK ((BYTE)0x80U)
#define SMB_COM_SEARCH                 ((BYTE)0x81U)
#define SMB_COM_FIND                   ((BYTE)0x82U)
#define SMB_COM_FIND_UNIQUE            ((BYTE)0x83U)
#define SMB_COM_FIND_CLOSE             ((BYTE)0x84U)
#define SMB_COM_NT_TRANSACT            ((BYTE)0xA0U)
#define SMB_COM_NT_TRANSACT_SECONDARY  ((BYTE)0xA1U)
#define SMB_COM_NT_CREATE_ANDX         ((BYTE)0xA2U)
#define SMB_COM_NT_CANCEL              ((BYTE)0xA4U)
#define SMB_COM_NT_RENAME              ((BYTE)0xA5U)
#define SMB_COM_OPEN_PRINT_FILE        ((BYTE)0xC0U)
#define SMB_COM_WRITE_PRINT_FILE       ((BYTE)0xC1U)
#define SMB_COM_CLOSE_PRINT_FILE       ((BYTE)0xC2U)
#define SMB_COM_GET_PRINT_QUEUE        ((BYTE)0xC3U)
#define SMB_COM_SEND_MESSAGE           ((BYTE)0xD0U)
#define SMB_COM_SEND_BROADCAST_MESSAGE ((BYTE)0xD1U)
#define SMB_COM_FORWARD_USER_NAME      ((BYTE)0xD2U)
#define SMB_COM_CANCEL_FORWARD         ((BYTE)0xD3U)
#define SMB_COM_GET_MACHINE_NAME       ((BYTE)0xD4U)
#define SMB_COM_SEND_START_MB_MESSAGE  ((BYTE)0xD5U)
#define SMB_COM_SEND_END_MB_MESSAGE    ((BYTE)0xD6U)
#define SMB_COM_SEND_TEXT_MB_MESSAGE   ((BYTE)0xD7U)

/* SMB_FLAGS */
#define SMB_FLAGS_LOCK_AND_READ_OK     ((BYTE)0x01U)
#define SMB_FLAGS_SEND_NO_ACK          ((BYTE)0x02U)
#define SMB_FLAGS_CASE_INSENSITIVE     ((BYTE)0x08U)
#define SMB_FLAGS_CANONICALIZED_PATHS  ((BYTE)0x10U)
#define SMB_FLAGS_OPLOCK               ((BYTE)0x20U)
#define SMB_FLAGS_OPLOCK_NOTIFY_ANY    ((BYTE)0x40U)
#define SMB_FLAGS_SERVER_TO_REDIR      ((BYTE)0x80U)

/* SMB_FLAGS2 */
#define SMB_FLAGS2_KNOWS_LONG_NAMES       ((USHORT)0x0001U)
#define SMB_FLAGS2_KNOWS_EAS              ((USHORT)0x0002U)
#define SMB_FLAGS2_SMB_SECURITY_SIGNATURE ((USHORT)0x0004U)
#define SMB_FLAGS2_COMPRESSED             ((USHORT)0x0008U)
#define SMB_FLAGS2_IS_LONG_NAME           ((USHORT)0x0040U)
#define SMB_FLAGS2_REPARSE_PATH           ((USHORT)0x0400U)
#define SMB_FLAGS2_EXTENDED_SECURITY      ((USHORT)0x0800U)
#define SMB_FLAGS2_DFS                    ((USHORT)0x1000U)
#define SMB_FLAGS2_PAGING_IO              ((USHORT)0x2000U)
#define SMB_FLAGS2_NT_STATUS              ((USHORT)0x4000U)
#define SMB_FLAGS2_UNICODE                ((USHORT)0x8000U)

/* Negotiate SecurityMode */
#define NEGOTIATE_USER_SECURITY                ((BYTE)0x01U)
#define NEGOTIATE_ENCRYPT_PASSWORDS            ((BYTE)0x02U)
#define NEGOTIATE_SECURITY_SIGNATURES_ENABLED  ((BYTE)0x04U)
#define NEGOTIATE_SECURITY_SIGNATURES_REQUIRED ((BYTE)0x08U)

/* Server Capabilities */
#define CAP_RAW_MODE           0x00000001U
#define CAP_MPX_MODE           0x00000002U
#define CAP_UNICODE            0x00000004U
#define CAP_LARGE_FILES        0x00000008U
#define CAP_NT_SMBS            0x00000010U
#define CAP_RPC_REMOTE_APIS    0x00000020U
#define CAP_NT_STATUS          0x00000040U
#define CAP_LEVEL_II_OPLOCKS   0x00000080U
#define CAP_LOCK_AND_READ      0x00000100U
#define CAP_NT_FIND            0x00000200U
#define CAP_DFS                0x00001000U
#define CAP_INFOLEVEL_PASSTHRU 0x00002000U
#define CAP_LARGE_READX        0x00004000U
#define CAP_LARGE_WRITEX       0x00008000U
#define CAP_EXTENDED_SECURITY  0x80000000U

/* BufferFormat tags (MS-CIFS / smb.h) */
#define SMB_BUF_FMT_DATA_BLOCK ((BYTE)0x01U)
#define SMB_BUF_FMT_DIALECT    ((BYTE)0x02U)
#define SMB_BUF_FMT_PATHNAME   ((BYTE)0x03U)
#define SMB_BUF_FMT_ASCII      ((BYTE)0x04U)
#define SMB_BUF_FMT_VARIABLE   ((BYTE)0x05U)

/* Error classes (public/internal/base/inc/smb.h) */
#define SMB_ERR_SUCCESS        ((BYTE)0x00U)
#define SMB_ERR_CLASS_DOS      ((BYTE)0x01U)
#define SMB_ERR_CLASS_SERVER   ((BYTE)0x02U)
#define SMB_ERR_CLASS_HARDWARE ((BYTE)0x03U)
#define SMB_ERR_CLASS_COMMAND  ((BYTE)0xFFU)

/* DOS error codes (SMB_ERR_CLASS_DOS / winerror.h) */
#define DOS_ERR_INVALID_FUNCTION    1U
#define DOS_ERR_FILE_NOT_FOUND      2U
#define DOS_ERR_PATH_NOT_FOUND      3U
#define DOS_ERR_TOO_MANY_OPEN_FILES 4U
#define DOS_ERR_ACCESS_DENIED       5U
#define DOS_ERR_INVALID_HANDLE      6U
#define DOS_ERR_NOT_ENOUGH_MEMORY   8U
#define DOS_ERR_INVALID_ACCESS      12U
#define DOS_ERR_INVALID_DATA        13U
#define DOS_ERR_CURRENT_DIRECTORY   16U
#define DOS_ERR_NOT_SAME_DEVICE     17U
#define DOS_ERR_NO_MORE_FILES       18U
#define DOS_ERR_WRITE_PROTECT       19U
#define DOS_ERR_NOT_READY           21U
#define DOS_ERR_CRC                 23U
#define DOS_ERR_BAD_LENGTH          24U
#define DOS_ERR_NOT_DOS_DISK        26U
#define DOS_ERR_SECTOR_NOT_FOUND    27U
#define DOS_ERR_OUT_OF_PAPER        28U
#define DOS_ERR_SHARING_VIOLATION   32U
#define DOS_ERR_LOCK_VIOLATION      33U
#define DOS_ERR_WRONG_DISK          34U
#define DOS_ERR_NOT_SUPPORTED       50U
#define DOS_ERR_REM_NOT_LIST        51U
#define DOS_ERR_DUP_NAME            52U
#define DOS_ERR_BAD_NETPATH         53U
#define DOS_ERR_NETWORK_BUSY        54U
#define DOS_ERR_DEV_NOT_EXIST       55U
#define DOS_ERR_TOO_MANY_CMDS       56U
#define DOS_ERR_ADAP_HDW_ERR        57U
#define DOS_ERR_BAD_NET_RESP        58U
#define DOS_ERR_UNEXP_NET_ERR       59U
#define DOS_ERR_BAD_REM_ADAP        60U
#define DOS_ERR_PRINTQ_FULL         61U
#define DOS_ERR_NO_SPOOL_SPACE      62U
#define DOS_ERR_PRINT_CANCELLED     63U
#define DOS_ERR_NETNAME_DELETED     64U
#define DOS_ERR_NETWORK_ACCESS_DEN  65U
#define DOS_ERR_BAD_DEV_TYPE        66U
#define DOS_ERR_BAD_NET_NAME        67U
#define DOS_ERR_TOO_MANY_NAMES      68U
#define DOS_ERR_TOO_MANY_SESS       69U
#define DOS_ERR_SHARING_PAUSED      70U
#define DOS_ERR_REQ_NOT_ACCEP       71U
#define DOS_ERR_REDIR_PAUSED        72U
#define DOS_ERR_FILE_EXISTS         80U
#define DOS_ERR_INVALID_PASSWORD    86U
#define DOS_ERR_INVALID_PARAMETER   87U
#define DOS_ERR_NET_WRITE_FAULT     88U
#define DOS_ERR_BROKEN_PIPE         109U
#define DOS_ERR_OPEN_FAILED         110U
#define DOS_ERR_BUFFER_OVERFLOW     111U
#define DOS_ERR_DISK_FULL           112U
#define DOS_ERR_SEM_TIMEOUT         121U
#define DOS_ERR_INSUFFICIENT_BUFFER 122U
#define DOS_ERR_INVALID_NAME        123U
#define DOS_ERR_INVALID_LEVEL       124U
#define DOS_ERR_BAD_PATHNAME        161U
#define DOS_ERR_BAD_PIPE            230U
#define DOS_ERR_PIPE_BUSY           231U
#define DOS_ERR_NO_DATA             232U
#define DOS_ERR_PIPE_NOT_CONNECTED  233U
#define DOS_ERR_MORE_DATA           234U
#define DOS_ERR_VC_DISCONNECTED     240U
#define DOS_ERR_INVALID_EA_NAME     254U
#define DOS_ERR_EA_LIST_INCONSIST   255U
#define DOS_ERR_EAS_DIDNT_FIT       275U
#define DOS_ERR_EA_FILE_CORRUPT     276U
#define DOS_ERR_EA_TABLE_FULL       277U
#define DOS_ERR_INVALID_EA_HANDLE   278U

/* Server error codes (SMB_ERR_CLASS_SERVER) */
#define SMB_ERR_ERROR               1U
#define SMB_ERR_BAD_PASSWORD        2U
#define SMB_ERR_BAD_TYPE            3U
#define SMB_ERR_ACCESS              4U
#define SMB_ERR_BAD_TID             5U
#define SMB_ERR_BAD_NET_NAME        6U
#define SMB_ERR_BAD_DEVICE          7U
#define SMB_ERR_QUEUE_FULL          49U
#define SMB_ERR_QUEUE_TOO_BIG       50U
#define SMB_ERR_QUEUE_EOF           51U
#define SMB_ERR_BAD_PRINT_FID       52U
#define SMB_ERR_BAD_SMB_COMMAND     64U
#define SMB_ERR_SERVER_ERROR        65U
#define SMB_ERR_FILE_SPECS          67U
#define SMB_ERR_BAD_PERMITS         69U
#define SMB_ERR_BAD_ATTRIBUTE_MODE  71U
#define SMB_ERR_SERVER_PAUSED       81U
#define SMB_ERR_MESSAGE_OFF         82U
#define SMB_ERR_NO_ROOM             83U
#define SMB_ERR_TOO_MANY_NAMES      87U
#define SMB_ERR_TIMEOUT             88U
#define SMB_ERR_NO_RESOURCE         89U
#define SMB_ERR_TOO_MANY_UIDS       90U
#define SMB_ERR_BAD_UID             91U
#define SMB_ERR_INVALID_NAME        123U
#define SMB_ERR_INVALID_NAME_RANGE  206U
#define SMB_ERR_NO_SUPPORT          0xFFFFU

/* NERR_* codes (public/sdk/inc/lmerr.h, NERR_BASE = 2100) */
#define NERR_BASE                   2100U
#define NERR_DuplicateShare         (NERR_BASE + 18U)
#define NERR_AccountExpired         (NERR_BASE + 139U)
#define NERR_InvalidWorkstation     (NERR_BASE + 140U)
#define NERR_InvalidLogonHours      (NERR_BASE + 141U)
#define NERR_PasswordExpired        (NERR_BASE + 142U)

/* NTSTATUS codes (public/sdk/inc/ntstatus.h) */
#define BASE_DOS_ERROR                  ((NTSTATUS)0xC0010000U)
#define STATUS_SUCCESS                  ((NTSTATUS)0x00000000U)
#define STATUS_BUFFER_OVERFLOW          ((NTSTATUS)0x80000005U)
#define STATUS_NO_MORE_FILES            ((NTSTATUS)0x80000006U)
#define STATUS_DEVICE_PAPER_EMPTY       ((NTSTATUS)0x8000000EU)
#define STATUS_INVALID_EA_NAME          ((NTSTATUS)0x80000013U)
#define STATUS_EA_LIST_INCONSISTENT     ((NTSTATUS)0x80000014U)
#define STATUS_UNSUCCESSFUL             ((NTSTATUS)0xC0000001U)
#define STATUS_NOT_IMPLEMENTED          ((NTSTATUS)0xC0000002U)
#define STATUS_INVALID_HANDLE           ((NTSTATUS)0xC0000008U)
#define STATUS_INVALID_PARAMETER        ((NTSTATUS)0xC000000DU)
#define STATUS_NO_SUCH_FILE             ((NTSTATUS)0xC000000FU)
#define STATUS_INVALID_DEVICE_REQUEST   ((NTSTATUS)0xC0000010U)
#define STATUS_WRONG_VOLUME             ((NTSTATUS)0xC0000012U)
#define STATUS_NONEXISTENT_SECTOR       ((NTSTATUS)0xC0000015U)
#define STATUS_MORE_PROCESSING_REQUIRED ((NTSTATUS)0xC0000016U)
#define STATUS_ACCESS_DENIED            ((NTSTATUS)0xC0000022U)
#define STATUS_BUFFER_TOO_SMALL         ((NTSTATUS)0xC0000023U)
#define STATUS_DISK_CORRUPT_ERROR       ((NTSTATUS)0xC0000032U)
#define STATUS_OBJECT_NAME_INVALID      ((NTSTATUS)0xC0000033U)
#define STATUS_OBJECT_NAME_NOT_FOUND    ((NTSTATUS)0xC0000034U)
#define STATUS_OBJECT_NAME_COLLISION    ((NTSTATUS)0xC0000035U)
#define STATUS_OBJECT_PATH_INVALID      ((NTSTATUS)0xC0000039U)
#define STATUS_OBJECT_PATH_NOT_FOUND    ((NTSTATUS)0xC000003AU)
#define STATUS_DATA_ERROR               ((NTSTATUS)0xC000003EU)
#define STATUS_CRC_ERROR                ((NTSTATUS)0xC000003FU)
#define STATUS_SHARING_VIOLATION        ((NTSTATUS)0xC0000043U)
#define STATUS_EA_TOO_LARGE             ((NTSTATUS)0xC0000050U)
#define STATUS_EA_CORRUPT_ERROR         ((NTSTATUS)0xC0000053U)
#define STATUS_FILE_LOCK_CONFLICT       ((NTSTATUS)0xC0000054U)
#define STATUS_WRONG_PASSWORD           ((NTSTATUS)0xC000006AU)
#define STATUS_LOGON_FAILURE            ((NTSTATUS)0xC000006DU)
#define STATUS_INVALID_LOGON_HOURS      ((NTSTATUS)0xC000006FU)
#define STATUS_INVALID_WORKSTATION      ((NTSTATUS)0xC0000070U)
#define STATUS_PASSWORD_EXPIRED         ((NTSTATUS)0xC0000071U)
#define STATUS_ACCOUNT_DISABLED         ((NTSTATUS)0xC0000072U)
#define STATUS_DISK_FULL                ((NTSTATUS)0xC000007FU)
#define STATUS_INSUFFICIENT_RESOURCES   ((NTSTATUS)0xC000009AU)
#define STATUS_MEDIA_WRITE_PROTECTED    ((NTSTATUS)0xC00000A2U)
#define STATUS_DEVICE_NOT_READY         ((NTSTATUS)0xC00000A3U)
#define STATUS_PIPE_NOT_AVAILABLE       ((NTSTATUS)0xC00000ACU)
#define STATUS_PIPE_DISCONNECTED        ((NTSTATUS)0xC00000B0U)
#define STATUS_PIPE_CLOSING             ((NTSTATUS)0xC00000B1U)
#define STATUS_IO_TIMEOUT               ((NTSTATUS)0xC00000B5U)
#define STATUS_NOT_SUPPORTED            ((NTSTATUS)0xC00000BBU)
#define STATUS_REMOTE_NOT_LISTENING     ((NTSTATUS)0xC00000BCU)
#define STATUS_DUPLICATE_NAME           ((NTSTATUS)0xC00000BDU)
#define STATUS_BAD_NETWORK_PATH         ((NTSTATUS)0xC00000BEU)
#define STATUS_NETWORK_BUSY             ((NTSTATUS)0xC00000BFU)
#define STATUS_DEVICE_DOES_NOT_EXIST    ((NTSTATUS)0xC00000C0U)
#define STATUS_TOO_MANY_COMMANDS        ((NTSTATUS)0xC00000C1U)
#define STATUS_ADAPTER_HARDWARE_ERROR   ((NTSTATUS)0xC00000C2U)
#define STATUS_INVALID_NETWORK_RESPONSE ((NTSTATUS)0xC00000C3U)
#define STATUS_UNEXPECTED_NETWORK_ERROR ((NTSTATUS)0xC00000C4U)
#define STATUS_BAD_REMOTE_ADAPTER       ((NTSTATUS)0xC00000C5U)
#define STATUS_PRINT_QUEUE_FULL         ((NTSTATUS)0xC00000C6U)
#define STATUS_NO_SPOOL_SPACE           ((NTSTATUS)0xC00000C7U)
#define STATUS_PRINT_CANCELLED          ((NTSTATUS)0xC00000C8U)
#define STATUS_NETWORK_NAME_DELETED     ((NTSTATUS)0xC00000C9U)
#define STATUS_NETWORK_ACCESS_DENIED    ((NTSTATUS)0xC00000CAU)
#define STATUS_BAD_DEVICE_TYPE          ((NTSTATUS)0xC00000CBU)
#define STATUS_BAD_NETWORK_NAME         ((NTSTATUS)0xC00000CCU)
#define STATUS_TOO_MANY_NAMES           ((NTSTATUS)0xC00000CDU)
#define STATUS_TOO_MANY_SESSIONS        ((NTSTATUS)0xC00000CEU)
#define STATUS_SHARING_PAUSED           ((NTSTATUS)0xC00000CFU)
#define STATUS_REQUEST_NOT_ACCEPTED     ((NTSTATUS)0xC00000D0U)
#define STATUS_REDIRECTOR_PAUSED        ((NTSTATUS)0xC00000D1U)
#define STATUS_NET_WRITE_FAULT          ((NTSTATUS)0xC00000D2U)
#define STATUS_NOT_SAME_DEVICE          ((NTSTATUS)0xC00000D4U)
#define STATUS_VIRTUAL_CIRCUIT_CLOSED   ((NTSTATUS)0xC00000D6U)
#define STATUS_PIPE_EMPTY               ((NTSTATUS)0xC00000D9U)
#define STATUS_DIRECTORY_NOT_EMPTY      ((NTSTATUS)0xC0000101U)
#define STATUS_TOO_MANY_OPENED_FILES    ((NTSTATUS)0xC000011FU)
#define STATUS_OPEN_FAILED              ((NTSTATUS)0xC0000136U)
#define STATUS_INVALID_LEVEL            ((NTSTATUS)0xC0000148U)
#define STATUS_PIPE_BROKEN              ((NTSTATUS)0xC000014BU)
#define STATUS_USER_SESSION_DELETED     ((NTSTATUS)0xC0000203U)

/* ---- Static scratch pool (zero dynamic allocation) ---- */

#define SMB1_SCRATCH_SIZE 8192U
static BYTE g_smb1_scratch[SMB1_SCRATCH_SIZE];

WASM_EXPORT BYTE *Smb1GetScratchBuffer(void) {
    return g_smb1_scratch;
}

WASM_EXPORT ULONG Smb1GetScratchSize(void) {
    return SMB1_SCRATCH_SIZE;
}

/* ---- Freestanding memory/string helpers ---- */

static void smb_zero(BYTE *dst, ULONG len) {
    ULONG i;
    for (i = 0; i < len; i++) {
        dst[i] = 0U;
    }
}

static void smb_copy(BYTE *dst, const BYTE *src, ULONG len) {
    ULONG i;
    if (dst == NULL || src == NULL || len == 0U) {
        return;
    }
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

static ULONG smb_cstr_len(const BYTE *s, ULONG max_len) {
    ULONG n = 0U;
    if (s == NULL) {
        return 0U;
    }
    while (n < max_len && s[n] != 0U) {
        n++;
    }
    return n;
}

static BOOLEAN smb_streq(const BYTE *a, ULONG a_len, const char *b) {
    ULONG i;
    for (i = 0; i < a_len; i++) {
        if (b[i] == '\0' || a[i] != (BYTE)b[i]) {
            return FALSE;
        }
    }
    return (b[a_len] == '\0') ? TRUE : FALSE;
}

/* ---- Unaligned little-endian wire accessors ---- */

static USHORT get_le16(const BYTE *p) {
    return (USHORT)((USHORT)p[0] | ((USHORT)p[1] << 8));
}

static ULONG get_le32(const BYTE *p) {
    return ((ULONG)p[0]) |
           ((ULONG)p[1] << 8) |
           ((ULONG)p[2] << 16) |
           ((ULONG)p[3] << 24);
}

static void put_le16(BYTE *p, USHORT v) {
    p[0] = (BYTE)(v & 0xFFU);
    p[1] = (BYTE)((v >> 8) & 0xFFU);
}

static void put_le32(BYTE *p, ULONG v) {
    p[0] = (BYTE)(v & 0xFFU);
    p[1] = (BYTE)((v >> 8) & 0xFFU);
    p[2] = (BYTE)((v >> 16) & 0xFFU);
    p[3] = (BYTE)((v >> 24) & 0xFFU);
}

/* ---- Error mapping tables (base/fs/rdr2/rdbss/smb.mrx/smbutils.c) ---- */

typedef struct _SMB1_STATUS_MAP {
    USHORT   ErrorCode;
    NTSTATUS ResultingStatus;
} SMB1_STATUS_MAP;

static const SMB1_STATUS_MAP g_smb_error_map[] = {
    { SMB_ERR_BAD_PASSWORD,       STATUS_WRONG_PASSWORD },
    { SMB_ERR_ACCESS,             STATUS_NETWORK_ACCESS_DENIED },
    { SMB_ERR_BAD_TID,            STATUS_NETWORK_NAME_DELETED },
    { SMB_ERR_BAD_NET_NAME,       STATUS_BAD_NETWORK_NAME },
    { SMB_ERR_BAD_DEVICE,         STATUS_BAD_DEVICE_TYPE },
    { SMB_ERR_QUEUE_FULL,         STATUS_PRINT_QUEUE_FULL },
    { SMB_ERR_QUEUE_TOO_BIG,      STATUS_NO_SPOOL_SPACE },
    { SMB_ERR_BAD_PRINT_FID,      STATUS_PRINT_CANCELLED },
    { SMB_ERR_SERVER_PAUSED,      STATUS_SHARING_PAUSED },
    { SMB_ERR_MESSAGE_OFF,        STATUS_REQUEST_NOT_ACCEPTED },
    { SMB_ERR_BAD_TYPE,           STATUS_BAD_DEVICE_TYPE },
    { SMB_ERR_BAD_SMB_COMMAND,    STATUS_NOT_IMPLEMENTED },
    { SMB_ERR_BAD_PERMITS,        STATUS_NETWORK_ACCESS_DENIED },
    { SMB_ERR_NO_ROOM,            STATUS_DISK_FULL },
    { SMB_ERR_NO_RESOURCE,        STATUS_REQUEST_NOT_ACCEPTED },
    { SMB_ERR_TOO_MANY_UIDS,      STATUS_TOO_MANY_SESSIONS },
    { SMB_ERR_BAD_UID,            STATUS_USER_SESSION_DELETED },
    { SMB_ERR_INVALID_NAME,       STATUS_OBJECT_NAME_INVALID },
    { SMB_ERR_INVALID_NAME_RANGE, STATUS_OBJECT_NAME_INVALID },
    { SMB_ERR_NO_SUPPORT,         STATUS_NOT_SUPPORTED },
    { NERR_PasswordExpired,       STATUS_PASSWORD_EXPIRED },
    { NERR_AccountExpired,        STATUS_ACCOUNT_DISABLED },
    { NERR_InvalidLogonHours,     STATUS_INVALID_LOGON_HOURS },
    { NERR_InvalidWorkstation,    STATUS_INVALID_WORKSTATION },
    { NERR_DuplicateShare,        STATUS_LOGON_FAILURE }
};

static const SMB1_STATUS_MAP g_os2_error_map[] = {
    { DOS_ERR_INVALID_FUNCTION,    STATUS_NOT_IMPLEMENTED },
    { DOS_ERR_FILE_NOT_FOUND,      STATUS_NO_SUCH_FILE },
    { DOS_ERR_PATH_NOT_FOUND,      STATUS_OBJECT_PATH_NOT_FOUND },
    { DOS_ERR_TOO_MANY_OPEN_FILES, STATUS_TOO_MANY_OPENED_FILES },
    { DOS_ERR_ACCESS_DENIED,       STATUS_ACCESS_DENIED },
    { DOS_ERR_INVALID_HANDLE,      STATUS_INVALID_HANDLE },
    { DOS_ERR_NOT_ENOUGH_MEMORY,   STATUS_INSUFFICIENT_RESOURCES },
    { DOS_ERR_INVALID_ACCESS,      STATUS_ACCESS_DENIED },
    { DOS_ERR_INVALID_DATA,        STATUS_DATA_ERROR },
    { DOS_ERR_CURRENT_DIRECTORY,   STATUS_DIRECTORY_NOT_EMPTY },
    { DOS_ERR_NOT_SAME_DEVICE,     STATUS_NOT_SAME_DEVICE },
    { DOS_ERR_NO_MORE_FILES,       STATUS_NO_MORE_FILES },
    { DOS_ERR_WRITE_PROTECT,       STATUS_MEDIA_WRITE_PROTECTED },
    { DOS_ERR_NOT_READY,           STATUS_DEVICE_NOT_READY },
    { DOS_ERR_CRC,                 STATUS_CRC_ERROR },
    { DOS_ERR_BAD_LENGTH,          STATUS_DATA_ERROR },
    { DOS_ERR_NOT_DOS_DISK,        STATUS_DISK_CORRUPT_ERROR },
    { DOS_ERR_SECTOR_NOT_FOUND,    STATUS_NONEXISTENT_SECTOR },
    { DOS_ERR_OUT_OF_PAPER,        STATUS_DEVICE_PAPER_EMPTY },
    { DOS_ERR_SHARING_VIOLATION,   STATUS_SHARING_VIOLATION },
    { DOS_ERR_LOCK_VIOLATION,      STATUS_FILE_LOCK_CONFLICT },
    { DOS_ERR_WRONG_DISK,          STATUS_WRONG_VOLUME },
    { DOS_ERR_NOT_SUPPORTED,       STATUS_NOT_SUPPORTED },
    { DOS_ERR_REM_NOT_LIST,        STATUS_REMOTE_NOT_LISTENING },
    { DOS_ERR_DUP_NAME,            STATUS_DUPLICATE_NAME },
    { DOS_ERR_BAD_NETPATH,         STATUS_BAD_NETWORK_PATH },
    { DOS_ERR_NETWORK_BUSY,        STATUS_NETWORK_BUSY },
    { DOS_ERR_DEV_NOT_EXIST,       STATUS_DEVICE_DOES_NOT_EXIST },
    { DOS_ERR_TOO_MANY_CMDS,       STATUS_TOO_MANY_COMMANDS },
    { DOS_ERR_ADAP_HDW_ERR,        STATUS_ADAPTER_HARDWARE_ERROR },
    { DOS_ERR_BAD_NET_RESP,        STATUS_INVALID_NETWORK_RESPONSE },
    { DOS_ERR_UNEXP_NET_ERR,       STATUS_UNEXPECTED_NETWORK_ERROR },
    { DOS_ERR_BAD_REM_ADAP,        STATUS_BAD_REMOTE_ADAPTER },
    { DOS_ERR_PRINTQ_FULL,         STATUS_PRINT_QUEUE_FULL },
    { DOS_ERR_NO_SPOOL_SPACE,      STATUS_NO_SPOOL_SPACE },
    { DOS_ERR_PRINT_CANCELLED,     STATUS_PRINT_CANCELLED },
    { DOS_ERR_NETNAME_DELETED,     STATUS_NETWORK_NAME_DELETED },
    { DOS_ERR_NETWORK_ACCESS_DEN,  STATUS_NETWORK_ACCESS_DENIED },
    { DOS_ERR_BAD_DEV_TYPE,        STATUS_BAD_DEVICE_TYPE },
    { DOS_ERR_BAD_NET_NAME,        STATUS_BAD_NETWORK_NAME },
    { DOS_ERR_TOO_MANY_NAMES,      STATUS_TOO_MANY_NAMES },
    { DOS_ERR_TOO_MANY_SESS,       STATUS_TOO_MANY_SESSIONS },
    { DOS_ERR_SHARING_PAUSED,      STATUS_SHARING_PAUSED },
    { DOS_ERR_REQ_NOT_ACCEP,       STATUS_REQUEST_NOT_ACCEPTED },
    { DOS_ERR_REDIR_PAUSED,        STATUS_REDIRECTOR_PAUSED },
    { DOS_ERR_FILE_EXISTS,         STATUS_OBJECT_NAME_COLLISION },
    { DOS_ERR_INVALID_PASSWORD,    STATUS_WRONG_PASSWORD },
    { DOS_ERR_INVALID_PARAMETER,   STATUS_INVALID_PARAMETER },
    { DOS_ERR_NET_WRITE_FAULT,     STATUS_NET_WRITE_FAULT },
    { DOS_ERR_BROKEN_PIPE,         STATUS_PIPE_BROKEN },
    { DOS_ERR_OPEN_FAILED,         STATUS_OPEN_FAILED },
    { DOS_ERR_BUFFER_OVERFLOW,     STATUS_BUFFER_OVERFLOW },
    { DOS_ERR_DISK_FULL,           STATUS_DISK_FULL },
    { DOS_ERR_SEM_TIMEOUT,         STATUS_IO_TIMEOUT },
    { DOS_ERR_INSUFFICIENT_BUFFER, STATUS_BUFFER_TOO_SMALL },
    { DOS_ERR_INVALID_NAME,        STATUS_OBJECT_NAME_INVALID },
    { DOS_ERR_INVALID_LEVEL,       STATUS_INVALID_LEVEL },
    { DOS_ERR_BAD_PATHNAME,        STATUS_OBJECT_PATH_INVALID },
    { DOS_ERR_BAD_PIPE,            STATUS_INVALID_PARAMETER },
    { DOS_ERR_PIPE_BUSY,           STATUS_PIPE_NOT_AVAILABLE },
    { DOS_ERR_NO_DATA,             STATUS_PIPE_EMPTY },
    { DOS_ERR_PIPE_NOT_CONNECTED,  STATUS_PIPE_DISCONNECTED },
    { DOS_ERR_MORE_DATA,           STATUS_BUFFER_OVERFLOW },
    { DOS_ERR_VC_DISCONNECTED,     STATUS_VIRTUAL_CIRCUIT_CLOSED },
    { DOS_ERR_INVALID_EA_NAME,     STATUS_INVALID_EA_NAME },
    { DOS_ERR_EA_LIST_INCONSIST,   STATUS_EA_LIST_INCONSISTENT },
    { DOS_ERR_EAS_DIDNT_FIT,       STATUS_EA_TOO_LARGE },
    { DOS_ERR_EA_FILE_CORRUPT,     STATUS_EA_CORRUPT_ERROR },
    { DOS_ERR_EA_TABLE_FULL,       STATUS_EA_CORRUPT_ERROR },
    { DOS_ERR_INVALID_EA_HANDLE,   STATUS_EA_CORRUPT_ERROR }
};

/* ---- Dialect table (smbtypes.h + base/fs/rdr2/inc/cifs.h) ---- */

typedef struct _SMB1_DIALECT_ENTRY {
    const char *Name;
    BYTE        Rank; /* Lower rank = higher preference */
} SMB1_DIALECT_ENTRY;

static const SMB1_DIALECT_ENTRY g_dialect_table[] = {
    { "NT LM 0.12",                  0U },
    { "LANMAN2.1",                   1U },
    { "DOS LANMAN2.1",               2U },
    { "LM1.2X002",                   3U },
    { "DOS LM1.2X002",               4U },
    { "LANMAN1.0",                   5U },
    { "MICROSOFT NETWORKS 3.0",      6U },
    { "MICROSOFT NETWORKS 1.03",     7U },
    { "PC NETWORK PROGRAM 1.0",      8U },
    { "PCLAN1.0",                    9U },
    { "XENIX CORE",                  10U },
    { "Windows for Workgroups 3.1a", 11U }
};

#define SMB1_DIALECT_COUNT (sizeof(g_dialect_table) / sizeof(g_dialect_table[0]))

/* Default Negotiate dialect wire payload (0x02 + ASCIIZ entries) */
static const BYTE g_default_dialects[] =
    "\x02" "PC NETWORK PROGRAM 1.0\0"
    "\x02" "LANMAN1.0\0"
    "\x02" "Windows for Workgroups 3.1a\0"
    "\x02" "LM1.2X002\0"
    "\x02" "LANMAN2.1\0"
    "\x02" "NT LM 0.12\0";

/* ---- Exported Header Pack / Parse / Validate APIs ---- */

WASM_EXPORT ULONG Smb1PackHeader(
    BYTE  *out,
    ULONG  out_cap,
    BYTE   cmd,
    ULONG  nt_status,
    BYTE   flags,
    USHORT flags2,
    USHORT pid_high,
    USHORT tid,
    USHORT pid,
    USHORT uid,
    USHORT mid)
{
    if (out == NULL || out_cap < SMB_HEADER_SIZE) {
        return 0U;
    }
    smb_zero(out, SMB_HEADER_SIZE);
    put_le32(out + 0, SMB_HEADER_PROTOCOL_LE);
    out[4] = cmd;
    put_le32(out + 5, nt_status);
    out[9] = flags;
    put_le16(out + 10, flags2);
    put_le16(out + 12, pid_high);
    /* out[14..21]: 8-byte SecuritySignature (zeroed) */
    /* out[22..23]: Reserved (zeroed) */
    put_le16(out + 24, tid);
    put_le16(out + 26, pid);
    put_le16(out + 28, uid);
    put_le16(out + 30, mid);
    return SMB_HEADER_SIZE;
}

WASM_EXPORT ULONG Smb1PackHeaderDosError(
    BYTE  *out,
    ULONG  out_cap,
    BYTE   cmd,
    BYTE   err_class,
    USHORT err_code,
    BYTE   flags,
    USHORT flags2,
    USHORT tid,
    USHORT pid,
    USHORT uid,
    USHORT mid)
{
    ULONG status_field = ((ULONG)err_class) | ((ULONG)err_code << 16);
    return Smb1PackHeader(out, out_cap, cmd, status_field, flags,
                          (USHORT)(flags2 & ~SMB_FLAGS2_NT_STATUS),
                          0U, tid, pid, uid, mid);
}

WASM_EXPORT NTSTATUS Smb1ValidateHeader(const BYTE *buf, ULONG len) {
    if (buf == NULL || len < SMB_HEADER_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    if (get_le32(buf) != SMB_HEADER_PROTOCOL_LE) {
        return STATUS_INVALID_NETWORK_RESPONSE;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT BYTE Smb1GetHeaderCommand(const BYTE *buf, ULONG len) {
    if (buf == NULL || len < SMB_HEADER_SIZE) {
        return SMB_COM_NO_ANDX_COMMAND;
    }
    return buf[4];
}

WASM_EXPORT BYTE Smb1GetHeaderFlags(const BYTE *buf, ULONG len) {
    if (buf == NULL || len < SMB_HEADER_SIZE) {
        return 0U;
    }
    return buf[9];
}

WASM_EXPORT USHORT Smb1GetHeaderFlags2(const BYTE *buf, ULONG len) {
    if (buf == NULL || len < SMB_HEADER_SIZE) {
        return 0U;
    }
    return get_le16(buf + 10);
}

WASM_EXPORT USHORT Smb1GetHeaderTid(const BYTE *buf, ULONG len) {
    if (buf == NULL || len < SMB_HEADER_SIZE) {
        return 0U;
    }
    return get_le16(buf + 24);
}

WASM_EXPORT ULONG Smb1GetHeaderPid(const BYTE *buf, ULONG len) {
    if (buf == NULL || len < SMB_HEADER_SIZE) {
        return 0U;
    }
    return ((ULONG)get_le16(buf + 12) << 16) | (ULONG)get_le16(buf + 26);
}

WASM_EXPORT USHORT Smb1GetHeaderUid(const BYTE *buf, ULONG len) {
    if (buf == NULL || len < SMB_HEADER_SIZE) {
        return 0U;
    }
    return get_le16(buf + 28);
}

WASM_EXPORT USHORT Smb1GetHeaderMid(const BYTE *buf, ULONG len) {
    if (buf == NULL || len < SMB_HEADER_SIZE) {
        return 0U;
    }
    return get_le16(buf + 30);
}

WASM_EXPORT BYTE Smb1GetHeaderErrorClass(const BYTE *buf, ULONG len) {
    if (buf == NULL || len < SMB_HEADER_SIZE) {
        return 0U;
    }
    return buf[5];
}

WASM_EXPORT USHORT Smb1GetHeaderErrorCode(const BYTE *buf, ULONG len) {
    if (buf == NULL || len < SMB_HEADER_SIZE) {
        return 0U;
    }
    return get_le16(buf + 7);
}

WASM_EXPORT ULONG Smb1GetHeaderNtStatus(const BYTE *buf, ULONG len) {
    if (buf == NULL || len < SMB_HEADER_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    return get_le32(buf + 5);
}

WASM_EXPORT NTSTATUS Smb1SetHeaderSignature(BYTE *buf, ULONG len, const BYTE *sig8) {
    USHORT flags2;
    if (buf == NULL || sig8 == NULL || len < SMB_HEADER_SIZE) {
        return STATUS_INVALID_PARAMETER;
    }
    if (get_le32(buf) != SMB_HEADER_PROTOCOL_LE) {
        return STATUS_INVALID_NETWORK_RESPONSE;
    }
    smb_copy(buf + 14, sig8, SMB_SECURITY_SIGNATURE_LENGTH);
    flags2 = get_le16(buf + 10);
    flags2 = (USHORT)(flags2 | SMB_FLAGS2_SMB_SECURITY_SIGNATURE);
    put_le16(buf + 10, flags2);
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG Smb1GetHeaderSignature(const BYTE *buf, ULONG len, BYTE *out_sig8) {
    if (buf == NULL || out_sig8 == NULL || len < SMB_HEADER_SIZE) {
        return 0U;
    }
    smb_copy(out_sig8, buf + 14, SMB_SECURITY_SIGNATURE_LENGTH);
    return SMB_SECURITY_SIGNATURE_LENGTH;
}

WASM_EXPORT BOOLEAN Smb1IsResponse(const BYTE *buf, ULONG len) {
    if (buf == NULL || len < SMB_HEADER_SIZE) {
        return FALSE;
    }
    return (buf[9] & SMB_FLAGS_SERVER_TO_REDIR) ? TRUE : FALSE;
}

WASM_EXPORT BOOLEAN Smb1IsValidCommand(BYTE cmd) {
    if (cmd <= 0x14U) {
        return TRUE;
    }
    if (cmd >= 0x1AU && cmd <= 0x2FU) {
        return TRUE;
    }
    if (cmd >= 0x31U && cmd <= 0x35U) {
        return TRUE;
    }
    if (cmd >= 0x70U && cmd <= 0x75U) {
        return TRUE;
    }
    if (cmd >= 0x80U && cmd <= 0x84U) {
        return TRUE;
    }
    if (cmd >= 0xA0U && cmd <= 0xA5U && cmd != 0xA3U) {
        return TRUE;
    }
    if (cmd >= 0xC0U && cmd <= 0xC3U) {
        return TRUE;
    }
    if (cmd >= 0xD0U && cmd <= 0xD7U) {
        return TRUE;
    }
    return FALSE;
}

/* ---- WordCount / ByteCount and NetBIOS framing bounds checks ---- */

WASM_EXPORT ULONG Smb1ValidateFrame(const BYTE *buf, ULONG len) {
    ULONG word_count;
    ULONG byte_count_off;
    ULONG byte_count;
    ULONG total;

    if (buf == NULL || len < SMB_MIN_FRAME_SIZE) {
        return 0U;
    }
    if (get_le32(buf) != SMB_HEADER_PROTOCOL_LE) {
        return 0U;
    }
    word_count = (ULONG)buf[SMB_HEADER_SIZE];
    byte_count_off = SMB_HEADER_SIZE + 1U + (word_count * 2U);
    if (byte_count_off + 2U > len) {
        return 0U;
    }
    byte_count = (ULONG)get_le16(buf + byte_count_off);
    total = byte_count_off + 2U + byte_count;
    if (total > len) {
        return 0U;
    }
    return total;
}

WASM_EXPORT ULONG Smb1GetWordCount(const BYTE *buf, ULONG len) {
    if (buf == NULL || len < SMB_MIN_FRAME_SIZE) {
        return 0U;
    }
    return (ULONG)buf[SMB_HEADER_SIZE];
}

WASM_EXPORT ULONG Smb1GetByteCount(const BYTE *buf, ULONG len) {
    ULONG word_count;
    ULONG off;
    if (buf == NULL || len < SMB_MIN_FRAME_SIZE) {
        return 0U;
    }
    word_count = (ULONG)buf[SMB_HEADER_SIZE];
    off = SMB_HEADER_SIZE + 1U + (word_count * 2U);
    if (off + 2U > len) {
        return 0U;
    }
    return (ULONG)get_le16(buf + off);
}

WASM_EXPORT ULONG Smb1GetDataOffset(const BYTE *buf, ULONG len) {
    ULONG word_count;
    ULONG off;
    if (buf == NULL || len < SMB_MIN_FRAME_SIZE) {
        return 0U;
    }
    word_count = (ULONG)buf[SMB_HEADER_SIZE];
    off = SMB_HEADER_SIZE + 1U + (word_count * 2U) + 2U;
    if (off > len) {
        return 0U;
    }
    return off;
}

WASM_EXPORT USHORT Smb1GetWord(const BYTE *buf, ULONG len, ULONG word_index) {
    ULONG word_count;
    ULONG off;
    if (buf == NULL || len < SMB_MIN_FRAME_SIZE) {
        return 0U;
    }
    word_count = (ULONG)buf[SMB_HEADER_SIZE];
    if (word_index >= word_count) {
        return 0U;
    }
    off = SMB_HEADER_SIZE + 1U + (word_index * 2U);
    if (off + 2U > len) {
        return 0U;
    }
    return get_le16(buf + off);
}

static BOOLEAN is_andx_command(BYTE cmd) {
    return (cmd == SMB_COM_LOCKING_ANDX ||
            cmd == SMB_COM_OPEN_ANDX ||
            cmd == SMB_COM_READ_ANDX ||
            cmd == SMB_COM_WRITE_ANDX ||
            cmd == SMB_COM_SESSION_SETUP_ANDX ||
            cmd == SMB_COM_LOGOFF_ANDX ||
            cmd == SMB_COM_TREE_CONNECT_ANDX ||
            cmd == SMB_COM_NT_CREATE_ANDX) ? TRUE : FALSE;
}

WASM_EXPORT ULONG Smb1ValidateAndXChain(const BYTE *buf, ULONG len) {
    ULONG off;
    ULONG count = 0U;
    BYTE  cmd;

    if (buf == NULL || len < SMB_MIN_FRAME_SIZE) {
        return 0U;
    }
    if (get_le32(buf) != SMB_HEADER_PROTOCOL_LE) {
        return 0U;
    }

    cmd = buf[4];
    off = SMB_HEADER_SIZE;

    while (count < SMB_MAX_ANDX_CHAIN) {
        ULONG word_count;
        ULONG byte_count_off;
        ULONG byte_count;
        ULONG next_cmd;
        ULONG next_off;

        if (off + 3U > len) {
            return 0U;
        }
        word_count = (ULONG)buf[off];
        byte_count_off = off + 1U + (word_count * 2U);
        if (byte_count_off + 2U > len) {
            return 0U;
        }
        byte_count = (ULONG)get_le16(buf + byte_count_off);
        if (byte_count_off + 2U + byte_count > len) {
            return 0U;
        }
        count++;

        if (!is_andx_command(cmd)) {
            break;
        }
        if (word_count < 2U) {
            return 0U;
        }
        next_cmd = (ULONG)buf[off + 1U];
        if (next_cmd == SMB_COM_NO_ANDX_COMMAND) {
            break;
        }
        next_off = (ULONG)get_le16(buf + off + 3U);
        if (next_off <= off || next_off < byte_count_off + 2U + byte_count || next_off >= len) {
            return 0U;
        }
        cmd = (BYTE)next_cmd;
        off = next_off;
    }

    return count;
}

/* RFC 1002 / Direct TCP (port 445) 4-byte framing prefix */
WASM_EXPORT ULONG Smb1PackNetbiosPrefix(BYTE *out, ULONG out_cap, BYTE msg_type, ULONG payload_len) {
    if (out == NULL || out_cap < 4U || payload_len > 0x00FFFFFFU) {
        return 0U;
    }
    out[0] = msg_type;
    out[1] = (BYTE)((payload_len >> 16) & 0xFFU);
    out[2] = (BYTE)((payload_len >> 8) & 0xFFU);
    out[3] = (BYTE)(payload_len & 0xFFU);
    return 4U;
}

WASM_EXPORT NTSTATUS Smb1ParseNetbiosPrefix(
    const BYTE *buf,
    ULONG       len,
    BYTE       *out_type,
    ULONG      *out_payload_len)
{
    ULONG plen;
    if (buf == NULL || len < 4U) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    plen = ((ULONG)buf[1] << 16) | ((ULONG)buf[2] << 8) | (ULONG)buf[3];
    if (out_type != NULL) {
        *out_type = buf[0];
    }
    if (out_payload_len != NULL) {
        *out_payload_len = plen;
    }
    if (buf[0] == 0x00U && (4U + plen) > len) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    return STATUS_SUCCESS;
}

/* ---- Error Mapping APIs (base/fs/rdr2/rdbss/smb.mrx/smbutils.c) ---- */

WASM_EXPORT NTSTATUS Smb1DosErrorToNtStatus(BYTE err_class, USHORT err_code) {
    ULONG i;

    if (err_class == SMB_ERR_SUCCESS) {
        return STATUS_SUCCESS;
    }
    if (err_code == 0U) {
        return STATUS_UNEXPECTED_NETWORK_ERROR;
    }

    if (err_class == SMB_ERR_CLASS_DOS || err_class == SMB_ERR_CLASS_HARDWARE) {
        for (i = 0U; i < (sizeof(g_os2_error_map) / sizeof(g_os2_error_map[0])); i++) {
            if (g_os2_error_map[i].ErrorCode == err_code) {
                return g_os2_error_map[i].ResultingStatus;
            }
        }
        return BASE_DOS_ERROR + (ULONG)err_code;
    }

    if (err_class == SMB_ERR_CLASS_SERVER) {
        for (i = 0U; i < (sizeof(g_smb_error_map) / sizeof(g_smb_error_map[0])); i++) {
            if (g_smb_error_map[i].ErrorCode == err_code) {
                return g_smb_error_map[i].ResultingStatus;
            }
        }
        return STATUS_UNEXPECTED_NETWORK_ERROR;
    }

    return STATUS_UNEXPECTED_NETWORK_ERROR;
}

WASM_EXPORT NTSTATUS Smb1HeaderToNtStatus(const BYTE *buf, ULONG len) {
    USHORT flags2;
    NTSTATUS status;

    if (buf == NULL || len < SMB_HEADER_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    if (get_le32(buf) != SMB_HEADER_PROTOCOL_LE) {
        return STATUS_INVALID_NETWORK_RESPONSE;
    }

    flags2 = get_le16(buf + 10);
    if (flags2 & SMB_FLAGS2_NT_STATUS) {
        status = get_le32(buf + 5);
        if (status == STATUS_SUCCESS || NT_ERROR(status) || NT_WARNING(status)) {
            return status;
        }
    }

    return Smb1DosErrorToNtStatus(buf[5], get_le16(buf + 7));
}

/* Returns packed (err_class << 16) | err_code; 0 for STATUS_SUCCESS */
WASM_EXPORT ULONG Smb1NtStatusToDosError(NTSTATUS nt_status) {
    ULONG i;

    if (nt_status == STATUS_SUCCESS) {
        return 0U;
    }
    if ((nt_status & 0xFFFF0000U) == BASE_DOS_ERROR) {
        return ((ULONG)SMB_ERR_CLASS_DOS << 16) | (nt_status & 0xFFFFU);
    }

    for (i = 0U; i < (sizeof(g_os2_error_map) / sizeof(g_os2_error_map[0])); i++) {
        if (g_os2_error_map[i].ResultingStatus == nt_status) {
            return ((ULONG)SMB_ERR_CLASS_DOS << 16) | (ULONG)g_os2_error_map[i].ErrorCode;
        }
    }

    for (i = 0U; i < (sizeof(g_smb_error_map) / sizeof(g_smb_error_map[0])); i++) {
        if (g_smb_error_map[i].ResultingStatus == nt_status) {
            return ((ULONG)SMB_ERR_CLASS_SERVER << 16) | (ULONG)g_smb_error_map[i].ErrorCode;
        }
    }

    return ((ULONG)SMB_ERR_CLASS_SERVER << 16) | (ULONG)SMB_ERR_ERROR;
}

/* ---- Negotiate (SMB_COM_NEGOTIATE = 0x72) ---- */

WASM_EXPORT ULONG Smb1BuildNegotiateReq(
    BYTE       *out,
    ULONG       out_cap,
    const BYTE *dialects_buf,
    ULONG       dialects_len,
    USHORT      pid,
    USHORT      mid)
{
    ULONG total;
    if (out == NULL || dialects_buf == NULL || dialects_len < 2U || dialects_len > 0xFFFFU) {
        return 0U;
    }
    total = SMB_HEADER_SIZE + 3U + dialects_len;
    if (total > out_cap) {
        return 0U;
    }
    Smb1PackHeader(out, out_cap, SMB_COM_NEGOTIATE, STATUS_SUCCESS,
                   SMB_FLAGS_CANONICALIZED_PATHS | SMB_FLAGS_CASE_INSENSITIVE,
                   SMB_FLAGS2_NT_STATUS | SMB_FLAGS2_UNICODE | SMB_FLAGS2_IS_LONG_NAME |
                   SMB_FLAGS2_KNOWS_LONG_NAMES | SMB_FLAGS2_EXTENDED_SECURITY,
                   0U, 0xFFFFU, pid, 0U, mid);
    out[SMB_HEADER_SIZE] = 0U; /* WordCount = 0 */
    put_le16(out + SMB_HEADER_SIZE + 1U, (USHORT)dialects_len);
    smb_copy(out + SMB_HEADER_SIZE + 3U, dialects_buf, dialects_len);
    return total;
}

WASM_EXPORT ULONG Smb1BuildDefaultNegotiateReq(BYTE *out, ULONG out_cap, USHORT pid, USHORT mid) {
    return Smb1BuildNegotiateReq(out, out_cap, g_default_dialects,
                                 (ULONG)(sizeof(g_default_dialects) - 1U), pid, mid);
}

WASM_EXPORT USHORT Smb1SelectDialect(const BYTE *req_buf, ULONG req_len) {
    ULONG framed;
    ULONG data_off;
    ULONG byte_count;
    ULONG pos;
    ULONG end;
    USHORT cur_idx = 0U;
    USHORT best_idx = SMB_DIALECT_NO_MATCH;
    BYTE   best_rank = 0xFFU;

    framed = Smb1ValidateFrame(req_buf, req_len);
    if (framed == 0U || req_buf[4] != SMB_COM_NEGOTIATE || req_buf[SMB_HEADER_SIZE] != 0U) {
        return SMB_DIALECT_NO_MATCH;
    }

    data_off = SMB_HEADER_SIZE + 3U;
    byte_count = (ULONG)get_le16(req_buf + SMB_HEADER_SIZE + 1U);
    pos = data_off;
    end = data_off + byte_count;

    while (pos < end) {
        ULONG name_start;
        ULONG name_len;
        ULONG j;

        if (req_buf[pos] != SMB_BUF_FMT_DIALECT) {
            return SMB_DIALECT_NO_MATCH;
        }
        pos++;
        name_start = pos;
        while (pos < end && req_buf[pos] != 0U) {
            pos++;
        }
        if (pos >= end) {
            return SMB_DIALECT_NO_MATCH; /* Missing NUL terminator */
        }
        name_len = pos - name_start;
        pos++; /* skip NUL */

        for (j = 0U; j < SMB1_DIALECT_COUNT; j++) {
            if (smb_streq(req_buf + name_start, name_len, g_dialect_table[j].Name)) {
                if (g_dialect_table[j].Rank < best_rank) {
                    best_rank = g_dialect_table[j].Rank;
                    best_idx = cur_idx;
                }
                break;
            }
        }
        cur_idx++;
    }

    return best_idx;
}

WASM_EXPORT ULONG Smb1BuildNtNegotiateResp(
    BYTE       *out,
    ULONG       out_cap,
    USHORT      dialect_index,
    BYTE        security_mode,
    USHORT      max_mpx,
    USHORT      max_vcs,
    ULONG       max_buf_size,
    ULONG       max_raw_size,
    ULONG       session_key,
    ULONG       capabilities,
    ULONG       sys_time_low,
    ULONG       sys_time_high,
    USHORT      tz_minutes,
    const BYTE *challenge8,
    const BYTE *domain_oem,
    ULONG       domain_len,
    USHORT      pid,
    USHORT      mid)
{
    BYTE  key_len = (challenge8 != NULL) ? 8U : 0U;
    ULONG byte_count;
    ULONG total;
    ULONG p;

    if (out == NULL || domain_len > 256U) {
        return 0U;
    }
    byte_count = (ULONG)key_len + ((domain_oem != NULL && domain_len > 0U) ? (domain_len + 1U) : 0U);
    /* Header (32) + WordCount (1) + 17 words (34) + ByteCount (2) + data */
    total = SMB_HEADER_SIZE + 1U + 34U + 2U + byte_count;
    if (total > out_cap) {
        return 0U;
    }

    Smb1PackHeader(out, out_cap, SMB_COM_NEGOTIATE, STATUS_SUCCESS,
                   SMB_FLAGS_SERVER_TO_REDIR | SMB_FLAGS_CANONICALIZED_PATHS | SMB_FLAGS_CASE_INSENSITIVE,
                   SMB_FLAGS2_NT_STATUS | SMB_FLAGS2_UNICODE | SMB_FLAGS2_IS_LONG_NAME |
                   SMB_FLAGS2_KNOWS_LONG_NAMES,
                   0U, 0xFFFFU, pid, 0U, mid);

    p = SMB_HEADER_SIZE;
    out[p++] = 17U; /* WordCount = 17 */
    put_le16(out + p, dialect_index); p += 2U;
    out[p++] = security_mode;
    put_le16(out + p, max_mpx);       p += 2U;
    put_le16(out + p, max_vcs);       p += 2U;
    put_le32(out + p, max_buf_size);  p += 4U;
    put_le32(out + p, max_raw_size);  p += 4U;
    put_le32(out + p, session_key);   p += 4U;
    put_le32(out + p, capabilities);  p += 4U;
    put_le32(out + p, sys_time_low);  p += 4U;
    put_le32(out + p, sys_time_high); p += 4U;
    put_le16(out + p, tz_minutes);    p += 2U;
    out[p++] = key_len;
    put_le16(out + p, (USHORT)byte_count); p += 2U;

    if (challenge8 != NULL) {
        smb_copy(out + p, challenge8, 8U);
        p += 8U;
    }
    if (domain_oem != NULL && domain_len > 0U) {
        smb_copy(out + p, domain_oem, domain_len);
        p += domain_len;
        out[p++] = 0U;
    }
    return total;
}

WASM_EXPORT NTSTATUS Smb1ParseNtNegotiateResp(
    const BYTE *buf,
    ULONG       len,
    USHORT     *out_dialect_idx,
    ULONG      *out_caps,
    ULONG      *out_max_buf,
    ULONG      *out_session_key)
{
    ULONG p;
    if (Smb1ValidateFrame(buf, len) == 0U || buf[4] != SMB_COM_NEGOTIATE) {
        return STATUS_INVALID_NETWORK_RESPONSE;
    }
    if (buf[SMB_HEADER_SIZE] != 17U) {
        return STATUS_INVALID_NETWORK_RESPONSE;
    }
    p = SMB_HEADER_SIZE + 1U;
    if (out_dialect_idx != NULL) *out_dialect_idx = get_le16(buf + p);
    if (out_max_buf != NULL)     *out_max_buf     = get_le32(buf + p + 7U);
    if (out_session_key != NULL) *out_session_key = get_le32(buf + p + 15U);
    if (out_caps != NULL)        *out_caps        = get_le32(buf + p + 19U);
    return STATUS_SUCCESS;
}

/* ---- Session Setup AndX (SMB_COM_SESSION_SETUP_ANDX = 0x73) ---- */

WASM_EXPORT ULONG Smb1BuildSessionSetupAndXReq(
    BYTE       *out,
    ULONG       out_cap,
    USHORT      pid,
    USHORT      mid,
    USHORT      max_buf_size,
    USHORT      max_mpx,
    USHORT      vc_number,
    ULONG       session_key,
    ULONG       capabilities,
    const BYTE *account,
    const BYTE *domain,
    const BYTE *native_os,
    const BYTE *native_lanman)
{
    ULONG a_len = smb_cstr_len(account, 128U) + 1U;
    ULONG d_len = smb_cstr_len(domain, 128U) + 1U;
    ULONG o_len = smb_cstr_len(native_os, 128U) + 1U;
    ULONG l_len = smb_cstr_len(native_lanman, 128U) + 1U;
    ULONG byte_count = a_len + d_len + o_len + l_len;
    ULONG total = SMB_HEADER_SIZE + 1U + 26U + 2U + byte_count;
    ULONG p;

    if (out == NULL || total > out_cap) {
        return 0U;
    }

    Smb1PackHeader(out, out_cap, SMB_COM_SESSION_SETUP_ANDX, STATUS_SUCCESS,
                   SMB_FLAGS_CANONICALIZED_PATHS | SMB_FLAGS_CASE_INSENSITIVE,
                   SMB_FLAGS2_NT_STATUS | SMB_FLAGS2_IS_LONG_NAME | SMB_FLAGS2_KNOWS_LONG_NAMES,
                   0U, 0xFFFFU, pid, 0U, mid);

    p = SMB_HEADER_SIZE;
    out[p++] = 13U; /* WordCount = 13 (REQ_NT_SESSION_SETUP_ANDX) */
    out[p++] = SMB_COM_NO_ANDX_COMMAND;
    out[p++] = 0U;
    put_le16(out + p, 0U);           p += 2U; /* AndXOffset */
    put_le16(out + p, max_buf_size); p += 2U;
    put_le16(out + p, max_mpx);      p += 2U;
    put_le16(out + p, vc_number);    p += 2U;
    put_le32(out + p, session_key);  p += 4U;
    put_le16(out + p, 0U);           p += 2U; /* CaseInsensitivePasswordLength */
    put_le16(out + p, 0U);           p += 2U; /* CaseSensitivePasswordLength */
    put_le32(out + p, 0U);           p += 4U; /* Reserved */
    put_le32(out + p, capabilities); p += 4U;
    put_le16(out + p, (USHORT)byte_count); p += 2U;

    if (a_len > 1U) smb_copy(out + p, account, a_len - 1U);
    out[p + a_len - 1U] = 0U; p += a_len;
    if (d_len > 1U) smb_copy(out + p, domain, d_len - 1U);
    out[p + d_len - 1U] = 0U; p += d_len;
    if (o_len > 1U) smb_copy(out + p, native_os, o_len - 1U);
    out[p + o_len - 1U] = 0U; p += o_len;
    if (l_len > 1U) smb_copy(out + p, native_lanman, l_len - 1U);
    out[p + l_len - 1U] = 0U; p += l_len;

    return total;
}

WASM_EXPORT ULONG Smb1BuildSessionSetupAndXResp(
    BYTE       *out,
    ULONG       out_cap,
    USHORT      uid,
    USHORT      pid,
    USHORT      mid,
    USHORT      action,
    const BYTE *native_os,
    const BYTE *native_lanman,
    const BYTE *primary_domain)
{
    ULONG o_len = smb_cstr_len(native_os, 128U) + 1U;
    ULONG l_len = smb_cstr_len(native_lanman, 128U) + 1U;
    ULONG d_len = smb_cstr_len(primary_domain, 128U) + 1U;
    ULONG byte_count = o_len + l_len + d_len;
    ULONG total = SMB_HEADER_SIZE + 1U + 6U + 2U + byte_count;
    ULONG p;

    if (out == NULL || total > out_cap) {
        return 0U;
    }

    Smb1PackHeader(out, out_cap, SMB_COM_SESSION_SETUP_ANDX, STATUS_SUCCESS,
                   SMB_FLAGS_SERVER_TO_REDIR | SMB_FLAGS_CANONICALIZED_PATHS | SMB_FLAGS_CASE_INSENSITIVE,
                   SMB_FLAGS2_NT_STATUS | SMB_FLAGS2_IS_LONG_NAME | SMB_FLAGS2_KNOWS_LONG_NAMES,
                   0U, 0xFFFFU, pid, uid, mid);

    p = SMB_HEADER_SIZE;
    out[p++] = 3U; /* WordCount = 3 (RESP_SESSION_SETUP_ANDX) */
    out[p++] = SMB_COM_NO_ANDX_COMMAND;
    out[p++] = 0U;
    put_le16(out + p, 0U);                 p += 2U;
    put_le16(out + p, action);             p += 2U;
    put_le16(out + p, (USHORT)byte_count); p += 2U;

    if (o_len > 1U) smb_copy(out + p, native_os, o_len - 1U);
    out[p + o_len - 1U] = 0U; p += o_len;
    if (l_len > 1U) smb_copy(out + p, native_lanman, l_len - 1U);
    out[p + l_len - 1U] = 0U; p += l_len;
    if (d_len > 1U) smb_copy(out + p, primary_domain, d_len - 1U);
    out[p + d_len - 1U] = 0U; p += d_len;

    return total;
}

WASM_EXPORT NTSTATUS Smb1ParseSessionSetupAndXResp(
    const BYTE *buf,
    ULONG       len,
    USHORT     *out_uid,
    USHORT     *out_action)
{
    if (Smb1ValidateFrame(buf, len) == 0U || buf[4] != SMB_COM_SESSION_SETUP_ANDX) {
        return STATUS_INVALID_NETWORK_RESPONSE;
    }
    if (buf[SMB_HEADER_SIZE] < 3U) {
        return STATUS_INVALID_NETWORK_RESPONSE;
    }
    if (out_uid != NULL)    *out_uid    = get_le16(buf + 28);
    if (out_action != NULL) *out_action = get_le16(buf + SMB_HEADER_SIZE + 5U);
    return STATUS_SUCCESS;
}

/* ---- Tree Connect AndX (0x75) / Disconnect (0x71) / Logoff AndX (0x74) ---- */

WASM_EXPORT ULONG Smb1BuildTreeConnectAndXReq(
    BYTE       *out,
    ULONG       out_cap,
    USHORT      uid,
    USHORT      pid,
    USHORT      mid,
    USHORT      flags,
    const BYTE *path,
    const BYTE *service)
{
    ULONG path_len = smb_cstr_len(path, 256U) + 1U;
    ULONG svc_len = smb_cstr_len(service, 32U) + 1U;
    ULONG byte_count = 1U + path_len + svc_len; /* 1-byte null password */
    ULONG total = SMB_HEADER_SIZE + 1U + 8U + 2U + byte_count;
    ULONG p;

    if (out == NULL || total > out_cap) {
        return 0U;
    }

    Smb1PackHeader(out, out_cap, SMB_COM_TREE_CONNECT_ANDX, STATUS_SUCCESS,
                   SMB_FLAGS_CANONICALIZED_PATHS | SMB_FLAGS_CASE_INSENSITIVE,
                   SMB_FLAGS2_NT_STATUS | SMB_FLAGS2_IS_LONG_NAME | SMB_FLAGS2_KNOWS_LONG_NAMES,
                   0U, 0xFFFFU, pid, uid, mid);

    p = SMB_HEADER_SIZE;
    out[p++] = 4U; /* WordCount = 4 (REQ_TREE_CONNECT_ANDX) */
    out[p++] = SMB_COM_NO_ANDX_COMMAND;
    out[p++] = 0U;
    put_le16(out + p, 0U);                 p += 2U;
    put_le16(out + p, flags);              p += 2U;
    put_le16(out + p, 1U);                 p += 2U; /* PasswordLength = 1 (null) */
    put_le16(out + p, (USHORT)byte_count); p += 2U;
    out[p++] = 0U; /* Password = "" */
    if (path_len > 1U) smb_copy(out + p, path, path_len - 1U);
    out[p + path_len - 1U] = 0U; p += path_len;
    if (svc_len > 1U) smb_copy(out + p, service, svc_len - 1U);
    out[p + svc_len - 1U] = 0U; p += svc_len;

    return total;
}

WASM_EXPORT ULONG Smb1BuildTreeConnectAndXResp(
    BYTE       *out,
    ULONG       out_cap,
    USHORT      tid,
    USHORT      uid,
    USHORT      pid,
    USHORT      mid,
    USHORT      optional_support,
    const BYTE *service,
    const BYTE *native_fs)
{
    ULONG svc_len = smb_cstr_len(service, 32U) + 1U;
    ULONG fs_len = smb_cstr_len(native_fs, 64U) + 1U;
    ULONG byte_count = svc_len + fs_len;
    ULONG total = SMB_HEADER_SIZE + 1U + 6U + 2U + byte_count;
    ULONG p;

    if (out == NULL || total > out_cap) {
        return 0U;
    }

    Smb1PackHeader(out, out_cap, SMB_COM_TREE_CONNECT_ANDX, STATUS_SUCCESS,
                   SMB_FLAGS_SERVER_TO_REDIR | SMB_FLAGS_CANONICALIZED_PATHS | SMB_FLAGS_CASE_INSENSITIVE,
                   SMB_FLAGS2_NT_STATUS | SMB_FLAGS2_IS_LONG_NAME | SMB_FLAGS2_KNOWS_LONG_NAMES,
                   0U, tid, pid, uid, mid);

    p = SMB_HEADER_SIZE;
    out[p++] = 3U; /* WordCount = 3 (RESP_21_TREE_CONNECT_ANDX) */
    out[p++] = SMB_COM_NO_ANDX_COMMAND;
    out[p++] = 0U;
    put_le16(out + p, 0U);                 p += 2U;
    put_le16(out + p, optional_support);   p += 2U;
    put_le16(out + p, (USHORT)byte_count); p += 2U;
    if (svc_len > 1U) smb_copy(out + p, service, svc_len - 1U);
    out[p + svc_len - 1U] = 0U; p += svc_len;
    if (fs_len > 1U) smb_copy(out + p, native_fs, fs_len - 1U);
    out[p + fs_len - 1U] = 0U; p += fs_len;

    return total;
}

WASM_EXPORT NTSTATUS Smb1ParseTreeConnectAndXResp(
    const BYTE *buf,
    ULONG       len,
    USHORT     *out_tid,
    USHORT     *out_optional_support)
{
    if (Smb1ValidateFrame(buf, len) == 0U || buf[4] != SMB_COM_TREE_CONNECT_ANDX) {
        return STATUS_INVALID_NETWORK_RESPONSE;
    }
    if (buf[SMB_HEADER_SIZE] < 2U) {
        return STATUS_INVALID_NETWORK_RESPONSE;
    }
    if (out_tid != NULL) *out_tid = get_le16(buf + 24);
    if (out_optional_support != NULL) {
        *out_optional_support = (buf[SMB_HEADER_SIZE] >= 3U) ?
                                get_le16(buf + SMB_HEADER_SIZE + 5U) : 0U;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG Smb1BuildTreeDisconnectReq(
    BYTE *out, ULONG out_cap, USHORT tid, USHORT uid, USHORT pid, USHORT mid)
{
    ULONG total = SMB_MIN_FRAME_SIZE;
    if (out == NULL || total > out_cap) {
        return 0U;
    }
    Smb1PackHeader(out, out_cap, SMB_COM_TREE_DISCONNECT, STATUS_SUCCESS,
                   SMB_FLAGS_CANONICALIZED_PATHS | SMB_FLAGS_CASE_INSENSITIVE,
                   SMB_FLAGS2_NT_STATUS, 0U, tid, pid, uid, mid);
    out[SMB_HEADER_SIZE] = 0U;
    put_le16(out + SMB_HEADER_SIZE + 1U, 0U);
    return total;
}

WASM_EXPORT ULONG Smb1BuildLogoffAndXReq(
    BYTE *out, ULONG out_cap, USHORT uid, USHORT pid, USHORT mid)
{
    ULONG total = SMB_HEADER_SIZE + 1U + 4U + 2U;
    ULONG p;
    if (out == NULL || total > out_cap) {
        return 0U;
    }
    Smb1PackHeader(out, out_cap, SMB_COM_LOGOFF_ANDX, STATUS_SUCCESS,
                   SMB_FLAGS_CANONICALIZED_PATHS | SMB_FLAGS_CASE_INSENSITIVE,
                   SMB_FLAGS2_NT_STATUS, 0U, 0U, pid, uid, mid);
    p = SMB_HEADER_SIZE;
    out[p++] = 2U; /* WordCount = 2 */
    out[p++] = SMB_COM_NO_ANDX_COMMAND;
    out[p++] = 0U;
    put_le16(out + p, 0U); p += 2U;
    put_le16(out + p, 0U); /* ByteCount = 0 */
    return total;
}

/* ---- Open (0x02) and NT Create AndX (0xA2) ---- */

WASM_EXPORT ULONG Smb1BuildOpenReq(
    BYTE       *out,
    ULONG       out_cap,
    USHORT      tid,
    USHORT      uid,
    USHORT      pid,
    USHORT      mid,
    USHORT      desired_access,
    USHORT      search_attrs,
    const BYTE *filename)
{
    ULONG name_len = smb_cstr_len(filename, 512U) + 1U;
    ULONG byte_count = 1U + name_len; /* BufferFormat 0x04 + ASCIIZ */
    ULONG total = SMB_HEADER_SIZE + 1U + 4U + 2U + byte_count;
    ULONG p;

    if (out == NULL || total > out_cap) {
        return 0U;
    }
    Smb1PackHeader(out, out_cap, SMB_COM_OPEN, STATUS_SUCCESS,
                   SMB_FLAGS_CANONICALIZED_PATHS | SMB_FLAGS_CASE_INSENSITIVE,
                   SMB_FLAGS2_NT_STATUS, 0U, tid, pid, uid, mid);
    p = SMB_HEADER_SIZE;
    out[p++] = 2U; /* WordCount = 2 */
    put_le16(out + p, desired_access);     p += 2U;
    put_le16(out + p, search_attrs);       p += 2U;
    put_le16(out + p, (USHORT)byte_count); p += 2U;
    out[p++] = SMB_BUF_FMT_ASCII;
    if (name_len > 1U) smb_copy(out + p, filename, name_len - 1U);
    out[p + name_len - 1U] = 0U;
    return total;
}

WASM_EXPORT ULONG Smb1BuildNtCreateAndXReq(
    BYTE       *out,
    ULONG       out_cap,
    USHORT      tid,
    USHORT      uid,
    USHORT      pid,
    USHORT      mid,
    ULONG       flags,
    ULONG       root_dir_fid,
    ULONG       desired_access,
    ULONG       alloc_lo,
    ULONG       alloc_hi,
    ULONG       file_attrs,
    ULONG       share_access,
    ULONG       create_disp,
    ULONG       create_opts,
    ULONG       impersonation_level,
    BYTE        security_flags,
    const BYTE *name_bytes,
    USHORT      name_len,
    BYTE        unicode_flag)
{
    ULONG pad = (unicode_flag != 0U) ? 1U : 0U; /* Align UTF-16LE after odd byte count */
    ULONG nul_bytes = (unicode_flag != 0U) ? 2U : 1U;
    ULONG byte_count = pad + (ULONG)name_len + nul_bytes;
    ULONG total = SMB_HEADER_SIZE + 1U + 48U + 2U + byte_count;
    USHORT flags2 = SMB_FLAGS2_NT_STATUS | SMB_FLAGS2_IS_LONG_NAME | SMB_FLAGS2_KNOWS_LONG_NAMES;
    ULONG p;

    if (out == NULL || byte_count > 0xFFFFU || total > out_cap) {
        return 0U;
    }
    if (unicode_flag != 0U) {
        flags2 = (USHORT)(flags2 | SMB_FLAGS2_UNICODE);
    }

    Smb1PackHeader(out, out_cap, SMB_COM_NT_CREATE_ANDX, STATUS_SUCCESS,
                   SMB_FLAGS_CANONICALIZED_PATHS | SMB_FLAGS_CASE_INSENSITIVE,
                   flags2, 0U, tid, pid, uid, mid);

    p = SMB_HEADER_SIZE;
    out[p++] = 24U; /* WordCount = 24 (REQ_NT_CREATE_ANDX) */
    out[p++] = SMB_COM_NO_ANDX_COMMAND;
    out[p++] = 0U;
    put_le16(out + p, 0U);                  p += 2U; /* AndXOffset */
    out[p++] = 0U;                                   /* Reserved */
    put_le16(out + p, name_len);            p += 2U;
    put_le32(out + p, flags);               p += 4U;
    put_le32(out + p, root_dir_fid);        p += 4U;
    put_le32(out + p, desired_access);      p += 4U;
    put_le32(out + p, alloc_lo);            p += 4U;
    put_le32(out + p, alloc_hi);            p += 4U;
    put_le32(out + p, file_attrs);          p += 4U;
    put_le32(out + p, share_access);        p += 4U;
    put_le32(out + p, create_disp);         p += 4U;
    put_le32(out + p, create_opts);         p += 4U;
    put_le32(out + p, impersonation_level); p += 4U;
    out[p++] = security_flags;
    put_le16(out + p, (USHORT)byte_count);  p += 2U;

    if (pad != 0U) {
        out[p++] = 0U;
    }
    if (name_bytes != NULL && name_len > 0U) {
        smb_copy(out + p, name_bytes, name_len);
        p += name_len;
    }
    out[p++] = 0U;
    if (unicode_flag != 0U) {
        out[p++] = 0U;
    }
    return total;
}

WASM_EXPORT NTSTATUS Smb1ParseNtCreateAndXResp(
    const BYTE *buf,
    ULONG       len,
    USHORT     *out_fid,
    ULONG      *out_create_action,
    ULONG      *out_file_attrs,
    ULONG      *out_eof_lo,
    ULONG      *out_eof_hi,
    BYTE       *out_is_dir)
{
    ULONG p;
    if (Smb1ValidateFrame(buf, len) == 0U || buf[4] != SMB_COM_NT_CREATE_ANDX) {
        return STATUS_INVALID_NETWORK_RESPONSE;
    }
    if (buf[SMB_HEADER_SIZE] < 34U) {
        return STATUS_INVALID_NETWORK_RESPONSE;
    }
    p = SMB_HEADER_SIZE + 1U;
    if (out_fid != NULL)           *out_fid           = get_le16(buf + p + 5U);
    if (out_create_action != NULL) *out_create_action = get_le32(buf + p + 7U);
    if (out_file_attrs != NULL)    *out_file_attrs    = get_le32(buf + p + 43U);
    if (out_eof_lo != NULL)        *out_eof_lo        = get_le32(buf + p + 55U);
    if (out_eof_hi != NULL)        *out_eof_hi        = get_le32(buf + p + 59U);
    if (out_is_dir != NULL)        *out_is_dir        = buf[p + 67U];
    return STATUS_SUCCESS;
}

/* ---- Read AndX (0x2E) ---- */

WASM_EXPORT ULONG Smb1BuildReadAndXReq(
    BYTE  *out,
    ULONG  out_cap,
    USHORT tid,
    USHORT uid,
    USHORT pid,
    USHORT mid,
    USHORT fid,
    ULONG  offset_lo,
    ULONG  offset_hi,
    USHORT max_count,
    USHORT min_count,
    USHORT remaining)
{
    ULONG total = SMB_HEADER_SIZE + 1U + 24U + 2U;
    ULONG p;
    if (out == NULL || total > out_cap) {
        return 0U;
    }
    Smb1PackHeader(out, out_cap, SMB_COM_READ_ANDX, STATUS_SUCCESS,
                   SMB_FLAGS_CANONICALIZED_PATHS | SMB_FLAGS_CASE_INSENSITIVE,
                   SMB_FLAGS2_NT_STATUS, 0U, tid, pid, uid, mid);
    p = SMB_HEADER_SIZE;
    out[p++] = 12U; /* WordCount = 12 (REQ_NT_READ_ANDX) */
    out[p++] = SMB_COM_NO_ANDX_COMMAND;
    out[p++] = 0U;
    put_le16(out + p, 0U);        p += 2U;
    put_le16(out + p, fid);       p += 2U;
    put_le32(out + p, offset_lo); p += 4U;
    put_le16(out + p, max_count); p += 2U;
    put_le16(out + p, min_count); p += 2U;
    put_le32(out + p, 0U);        p += 4U; /* MaxCountHigh / Timeout */
    put_le16(out + p, remaining); p += 2U;
    put_le32(out + p, offset_hi); p += 4U;
    put_le16(out + p, 0U);                 /* ByteCount = 0 */
    return total;
}

WASM_EXPORT ULONG Smb1BuildReadAndXResp(
    BYTE       *out,
    ULONG       out_cap,
    USHORT      tid,
    USHORT      uid,
    USHORT      pid,
    USHORT      mid,
    USHORT      remaining,
    const BYTE *data,
    USHORT      data_len)
{
    ULONG data_off = SMB_HEADER_SIZE + 1U + 24U + 2U + 1U; /* 1-byte pad for even offset (60) */
    ULONG byte_count = 1U + (ULONG)data_len;
    ULONG total = data_off + (ULONG)data_len;
    ULONG p;

    if (out == NULL || byte_count > 0xFFFFU || total > out_cap) {
        return 0U;
    }
    Smb1PackHeader(out, out_cap, SMB_COM_READ_ANDX, STATUS_SUCCESS,
                   SMB_FLAGS_SERVER_TO_REDIR | SMB_FLAGS_CANONICALIZED_PATHS | SMB_FLAGS_CASE_INSENSITIVE,
                   SMB_FLAGS2_NT_STATUS, 0U, tid, pid, uid, mid);
    p = SMB_HEADER_SIZE;
    out[p++] = 12U; /* WordCount = 12 (RESP_READ_ANDX) */
    out[p++] = SMB_COM_NO_ANDX_COMMAND;
    out[p++] = 0U;
    put_le16(out + p, 0U);                 p += 2U;
    put_le16(out + p, remaining);          p += 2U;
    put_le16(out + p, 0U);                 p += 2U; /* DataCompactionMode */
    put_le16(out + p, 0U);                 p += 2U; /* Reserved */
    put_le16(out + p, data_len);           p += 2U; /* DataLength */
    put_le16(out + p, (USHORT)data_off);   p += 2U; /* DataOffset */
    put_le16(out + p, 0U);                 p += 2U; /* DataLengthHigh */
    put_le32(out + p, 0U);                 p += 4U;
    put_le32(out + p, 0U);                 p += 4U;
    put_le16(out + p, (USHORT)byte_count); p += 2U;
    out[p++] = 0U; /* Pad */
    if (data != NULL && data_len > 0U) {
        smb_copy(out + p, data, data_len);
    }
    return total;
}

WASM_EXPORT NTSTATUS Smb1ParseReadAndXResp(
    const BYTE *buf,
    ULONG       len,
    USHORT     *out_data_off,
    USHORT     *out_data_len,
    USHORT     *out_remaining)
{
    USHORT d_off;
    USHORT d_len;
    ULONG p;

    if (Smb1ValidateFrame(buf, len) == 0U || buf[4] != SMB_COM_READ_ANDX) {
        return STATUS_INVALID_NETWORK_RESPONSE;
    }
    if (buf[SMB_HEADER_SIZE] != 12U) {
        return STATUS_INVALID_NETWORK_RESPONSE;
    }
    p = SMB_HEADER_SIZE + 1U;
    d_len = get_le16(buf + p + 10U);
    d_off = get_le16(buf + p + 12U);
    if (d_len > 0U && ((ULONG)d_off + (ULONG)d_len > len)) {
        return STATUS_INVALID_NETWORK_RESPONSE;
    }
    if (out_remaining != NULL) *out_remaining = get_le16(buf + p + 4U);
    if (out_data_len != NULL)  *out_data_len  = d_len;
    if (out_data_off != NULL)  *out_data_off  = d_off;
    return STATUS_SUCCESS;
}

/* ---- Write AndX (0x2F) ---- */

WASM_EXPORT ULONG Smb1BuildWriteAndXReq(
    BYTE       *out,
    ULONG       out_cap,
    USHORT      tid,
    USHORT      uid,
    USHORT      pid,
    USHORT      mid,
    USHORT      fid,
    ULONG       offset_lo,
    ULONG       offset_hi,
    USHORT      write_mode,
    USHORT      remaining,
    const BYTE *data,
    USHORT      data_len)
{
    ULONG data_off = SMB_HEADER_SIZE + 1U + 28U + 2U + 1U; /* 1-byte pad (64) */
    ULONG byte_count = 1U + (ULONG)data_len;
    ULONG total = data_off + (ULONG)data_len;
    ULONG p;

    if (out == NULL || byte_count > 0xFFFFU || total > out_cap) {
        return 0U;
    }
    Smb1PackHeader(out, out_cap, SMB_COM_WRITE_ANDX, STATUS_SUCCESS,
                   SMB_FLAGS_CANONICALIZED_PATHS | SMB_FLAGS_CASE_INSENSITIVE,
                   SMB_FLAGS2_NT_STATUS, 0U, tid, pid, uid, mid);
    p = SMB_HEADER_SIZE;
    out[p++] = 14U; /* WordCount = 14 (REQ_NT_WRITE_ANDX) */
    out[p++] = SMB_COM_NO_ANDX_COMMAND;
    out[p++] = 0U;
    put_le16(out + p, 0U);                 p += 2U;
    put_le16(out + p, fid);                p += 2U;
    put_le32(out + p, offset_lo);          p += 4U;
    put_le32(out + p, 0U);                 p += 4U; /* Timeout */
    put_le16(out + p, write_mode);         p += 2U;
    put_le16(out + p, remaining);          p += 2U;
    put_le16(out + p, 0U);                 p += 2U; /* DataLengthHigh */
    put_le16(out + p, data_len);           p += 2U; /* DataLength */
    put_le16(out + p, (USHORT)data_off);   p += 2U; /* DataOffset */
    put_le32(out + p, offset_hi);          p += 4U;
    put_le16(out + p, (USHORT)byte_count); p += 2U;
    out[p++] = 0U; /* Pad */
    if (data != NULL && data_len > 0U) {
        smb_copy(out + p, data, data_len);
    }
    return total;
}

WASM_EXPORT ULONG Smb1BuildWriteAndXResp(
    BYTE  *out,
    ULONG  out_cap,
    USHORT tid,
    USHORT uid,
    USHORT pid,
    USHORT mid,
    USHORT count,
    USHORT remaining)
{
    ULONG total = SMB_HEADER_SIZE + 1U + 12U + 2U;
    ULONG p;
    if (out == NULL || total > out_cap) {
        return 0U;
    }
    Smb1PackHeader(out, out_cap, SMB_COM_WRITE_ANDX, STATUS_SUCCESS,
                   SMB_FLAGS_SERVER_TO_REDIR | SMB_FLAGS_CANONICALIZED_PATHS | SMB_FLAGS_CASE_INSENSITIVE,
                   SMB_FLAGS2_NT_STATUS, 0U, tid, pid, uid, mid);
    p = SMB_HEADER_SIZE;
    out[p++] = 6U; /* WordCount = 6 (RESP_WRITE_ANDX) */
    out[p++] = SMB_COM_NO_ANDX_COMMAND;
    out[p++] = 0U;
    put_le16(out + p, 0U);        p += 2U;
    put_le16(out + p, count);     p += 2U;
    put_le16(out + p, remaining); p += 2U;
    put_le32(out + p, 0U);        p += 4U; /* Reserved / CountHigh */
    put_le16(out + p, 0U);                 /* ByteCount = 0 */
    return total;
}

WASM_EXPORT NTSTATUS Smb1ParseWriteAndXResp(
    const BYTE *buf,
    ULONG       len,
    USHORT     *out_count,
    USHORT     *out_remaining)
{
    ULONG p;
    if (Smb1ValidateFrame(buf, len) == 0U || buf[4] != SMB_COM_WRITE_ANDX) {
        return STATUS_INVALID_NETWORK_RESPONSE;
    }
    if (buf[SMB_HEADER_SIZE] != 6U) {
        return STATUS_INVALID_NETWORK_RESPONSE;
    }
    p = SMB_HEADER_SIZE + 1U;
    if (out_count != NULL)     *out_count     = get_le16(buf + p + 4U);
    if (out_remaining != NULL) *out_remaining = get_le16(buf + p + 6U);
    return STATUS_SUCCESS;
}

/* ---- Close (0x04) and Echo (0x2B) ---- */

WASM_EXPORT ULONG Smb1BuildCloseReq(
    BYTE  *out,
    ULONG  out_cap,
    USHORT tid,
    USHORT uid,
    USHORT pid,
    USHORT mid,
    USHORT fid,
    ULONG  last_write_time)
{
    ULONG total = SMB_HEADER_SIZE + 1U + 6U + 2U;
    ULONG p;
    if (out == NULL || total > out_cap) {
        return 0U;
    }
    Smb1PackHeader(out, out_cap, SMB_COM_CLOSE, STATUS_SUCCESS,
                   SMB_FLAGS_CANONICALIZED_PATHS | SMB_FLAGS_CASE_INSENSITIVE,
                   SMB_FLAGS2_NT_STATUS, 0U, tid, pid, uid, mid);
    p = SMB_HEADER_SIZE;
    out[p++] = 3U; /* WordCount = 3 (REQ_CLOSE) */
    put_le16(out + p, fid);             p += 2U;
    put_le32(out + p, last_write_time); p += 4U;
    put_le16(out + p, 0U);                       /* ByteCount = 0 */
    return total;
}

WASM_EXPORT ULONG Smb1BuildEchoReq(
    BYTE       *out,
    ULONG       out_cap,
    USHORT      tid,
    USHORT      uid,
    USHORT      pid,
    USHORT      mid,
    USHORT      echo_count,
    const BYTE *data,
    USHORT      data_len)
{
    ULONG total = SMB_HEADER_SIZE + 1U + 2U + 2U + (ULONG)data_len;
    ULONG p;
    if (out == NULL || total > out_cap) {
        return 0U;
    }
    Smb1PackHeader(out, out_cap, SMB_COM_ECHO, STATUS_SUCCESS,
                   SMB_FLAGS_CANONICALIZED_PATHS | SMB_FLAGS_CASE_INSENSITIVE,
                   SMB_FLAGS2_NT_STATUS, 0U, tid, pid, uid, mid);
    p = SMB_HEADER_SIZE;
    out[p++] = 1U; /* WordCount = 1 (REQ_ECHO) */
    put_le16(out + p, echo_count); p += 2U;
    put_le16(out + p, data_len);   p += 2U;
    if (data != NULL && data_len > 0U) {
        smb_copy(out + p, data, data_len);
    }
    return total;
}

/* ---- Helpers (smbmacro.h / smbtypes.h / smbutils.c) ---- */

WASM_EXPORT ULONG Smb1AlignWstrOffset(ULONG offset) {
    return (offset + 1U) & ~1U;
}

WASM_EXPORT USHORT Smb1EncodeDosDate(USHORT year, BYTE month, BYTE day) {
    USHORT y = (year >= 1980U) ? (USHORT)(year - 1980U) : 0U;
    if (y > 127U) y = 127U;
    return (USHORT)(((y & 0x7FU) << 9) | (((USHORT)month & 0x0FU) << 5) | ((USHORT)day & 0x1FU));
}

WASM_EXPORT USHORT Smb1EncodeDosTime(BYTE hour, BYTE minute, BYTE second) {
    return (USHORT)((((USHORT)hour & 0x1FU) << 11) |
                    (((USHORT)minute & 0x3FU) << 5) |
                    (((USHORT)(second / 2U)) & 0x1FU));
}

/* Port of IsValidShortFileName from base/fs/rdr2/rdbss/smb.mrx/smbutils.c */
WASM_EXPORT BOOLEAN Smb1IsValidShortFileName(const BYTE *name, ULONG len) {
    ULONG start = 0U;
    if (name == NULL || len == 0U) {
        return TRUE;
    }
    while (start < len) {
        ULONG end = len;
        ULONG dot;
        ULONG i;
        for (i = start + 1U; i < len; i++) {
            if (name[i] == (BYTE)'\\') {
                end = i;
                break;
            }
        }
        if (end - start > 13U) {
            return FALSE;
        }
        dot = end;
        for (i = start; i < end; i++) {
            if (name[i] == (BYTE)'.') {
                if (dot == end) {
                    dot = i;
                } else {
                    return FALSE;
                }
            }
        }
        if ((dot - start) > 9U || (end - dot) > 4U) {
            return FALSE;
        }
        start = end;
    }
    return TRUE;
}
