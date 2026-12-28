/*
 * Standalone freestanding C -> WASM port of core NT 5.1 Services for Macintosh
 * AFP Server (sfmsrv.sys) subsystem.
 *
 * Derived from Microsoft NT 5.1 XPSP1 sources under:
 *   net/sfm/afp/server/afp.h
 *   net/sfm/afp/server/afpconst.h
 *   net/sfm/afp/server/afpinfo.h
 *   net/sfm/afp/server/afpinfo.c
 *   net/sfm/afp/server/access.h
 *   net/sfm/afp/server/access.c
 *   net/sfm/afp/server/fdparm.h
 *   net/sfm/afp/server/forks.h
 *   net/sfm/afp/server/volume.h
 *   net/sfm/afp/server/sda.h
 *
 * Freestanding rules:
 *   - uint32_t / int32_t exported parameters only (no signext i8)
 *   - static state buffers (well within 64 KiB wasm stack)
 *   - explicit byte loops (no memcpy/memset imports)
 *   - no 64-bit multiplies (no __multi3)
 */

#include <stdint.h>

#ifdef __wasm__
#define AFPSRV_EXPORT __attribute__((used, visibility("default")))
#else
#define AFPSRV_EXPORT
#endif

/* --- AFP function codes from net/sfm/afp/server/afpconst.h --- */
#define AFP_BYTE_RANGE_LOCK         0x01u
#define AFP_CLOSE_VOL               0x02u
#define AFP_CLOSE_DIR               0x03u
#define AFP_CLOSE_FORK              0x04u
#define AFP_COPY_FILE               0x05u
#define AFP_CREATE_DIR              0x06u
#define AFP_CREATE_FILE             0x07u
#define AFP_DELETE                  0x08u
#define AFP_ENUMERATE               0x09u
#define AFP_FLUSH                   0x0Au
#define AFP_FLUSH_FORK              0x0Bu
#define AFP_GET_FORK_PARMS          0x0Eu
#define AFP_GET_SRVR_INFO           0x0Fu
#define AFP_GET_SRVR_PARMS          0x10u
#define AFP_GET_VOL_PARMS           0x11u
#define AFP_LOGIN                   0x12u
#define AFP_LOGIN_CONT              0x13u
#define AFP_LOGOUT                  0x14u
#define AFP_MAP_ID                  0x15u
#define AFP_MAP_NAME                0x16u
#define AFP_MOVE_AND_RENAME         0x17u
#define AFP_OPEN_VOL                0x18u
#define AFP_OPEN_DIR                0x19u
#define AFP_OPEN_FORK               0x1Au
#define AFP_READ                    0x1Bu
#define AFP_RENAME                  0x1Cu
#define AFP_SET_DIR_PARMS           0x1Du
#define AFP_SET_FILE_PARMS          0x1Eu
#define AFP_SET_FORK_PARMS          0x1Fu
#define AFP_SET_VOL_PARMS           0x20u
#define AFP_WRITE                   0x21u
#define AFP_GET_FILE_DIR_PARMS      0x22u
#define AFP_SET_FILE_DIR_PARMS      0x23u
#define AFP_CHANGE_PASSWORD         0x24u
#define AFP_GET_USER_INFO           0x25u
#define AFP_GET_SRVR_MSG            0x26u
#define AFP_CREATE_ID               0x27u
#define AFP_DELETE_ID               0x28u
#define AFP_RESOLVE_ID              0x29u
#define AFP_EXCHANGE_FILES          0x2Au
#define AFP_CAT_SEARCH              0x2Bu
#define AFP_OPEN_DT                 0x30u
#define AFP_CLOSE_DT                0x31u
#define AFP_GET_ICON                0x33u
#define AFP_GET_ICON_INFO           0x34u
#define AFP_ADD_APPL                0x35u
#define AFP_REMOVE_APPL             0x36u
#define AFP_GET_APPL                0x37u
#define AFP_ADD_COMMENT             0x38u
#define AFP_REMOVE_COMMENT          0x39u
#define AFP_GET_COMMENT             0x3Au
#define AFP_ADD_ICON                0xC0u
#define AFF_GET_DOMAIN_LIST         0xFFu

/* Command categories returned by afpsrv_cmd_category */
#define AFP_CAT_INVALID             0u
#define AFP_CAT_SESSION             1u
#define AFP_CAT_VOLUME              2u
#define AFP_CAT_DIRECTORY           3u
#define AFP_CAT_FILE                4u
#define AFP_CAT_FORK                5u
#define AFP_CAT_DESKTOP             6u
#define AFP_CAT_SERVER              7u
#define AFP_CAT_IDDB                8u

/* --- AFP error codes from net/sfm/afp/server/afpconst.h --- */
#define AFP_ERR_NONE                0
#define AFP_ERR_BASE                (-5000)
#define AFP_ERR_ACCESS_DENIED       (AFP_ERR_BASE - 0)
#define AFP_ERR_AUTH_CONTINUE       (AFP_ERR_BASE - 1)
#define AFP_ERR_BAD_UAM             (AFP_ERR_BASE - 2)
#define AFP_ERR_BAD_VERSION         (AFP_ERR_BASE - 3)
#define AFP_ERR_BITMAP              (AFP_ERR_BASE - 4)
#define AFP_ERR_CANT_MOVE           (AFP_ERR_BASE - 5)
#define AFP_ERR_DENY_CONFLICT       (AFP_ERR_BASE - 6)
#define AFP_ERR_DIR_NOT_EMPTY       (AFP_ERR_BASE - 7)
#define AFP_ERR_DISK_FULL           (AFP_ERR_BASE - 8)
#define AFP_ERR_EOF                 (AFP_ERR_BASE - 9)
#define AFP_ERR_FILE_BUSY           (AFP_ERR_BASE - 10)
#define AFP_ERR_FLAT_VOL            (AFP_ERR_BASE - 11)
#define AFP_ERR_ITEM_NOT_FOUND      (AFP_ERR_BASE - 12)
#define AFP_ERR_LOCK                (AFP_ERR_BASE - 13)
#define AFP_ERR_MISC                (AFP_ERR_BASE - 14)
#define AFP_ERR_NO_MORE_LOCKS       (AFP_ERR_BASE - 15)
#define AFP_ERR_NO_SERVER           (AFP_ERR_BASE - 16)
#define AFP_ERR_OBJECT_EXISTS       (AFP_ERR_BASE - 17)
#define AFP_ERR_OBJECT_NOT_FOUND    (AFP_ERR_BASE - 18)
#define AFP_ERR_PARAM               (AFP_ERR_BASE - 19)
#define AFP_ERR_RANGE_NOT_LOCKED    (AFP_ERR_BASE - 20)
#define AFP_ERR_RANGE_OVERLAP       (AFP_ERR_BASE - 21)
#define AFP_ERR_SESS_CLOSED         (AFP_ERR_BASE - 22)
#define AFP_ERR_USER_NOT_AUTH       (AFP_ERR_BASE - 23)
#define AFP_ERR_CALL_NOT_SUPPORTED  (AFP_ERR_BASE - 24)
#define AFP_ERR_OBJECT_TYPE         (AFP_ERR_BASE - 25)
#define AFP_ERR_TOO_MANY_FILES_OPEN (AFP_ERR_BASE - 26)
#define AFP_ERR_SERVER_GOING_DOWN   (AFP_ERR_BASE - 27)
#define AFP_ERR_CANT_RENAME         (AFP_ERR_BASE - 28)
#define AFP_ERR_DIR_NOT_FOUND       (AFP_ERR_BASE - 29)
#define AFP_ERR_ICON_TYPE           (AFP_ERR_BASE - 30)
#define AFP_ERR_VOLUME_LOCKED       (AFP_ERR_BASE - 31)
#define AFP_ERR_OBJECT_LOCKED       (AFP_ERR_BASE - 32)
#define AFP_ERR_ID_NOT_FOUND        (AFP_ERR_BASE - 34)
#define AFP_ERR_ID_EXISTS           (AFP_ERR_BASE - 35)
#define AFP_ERR_DIFF_VOL            (AFP_ERR_BASE - 36)
#define AFP_ERR_CATALOG_CHANGED     (AFP_ERR_BASE - 37)
#define AFP_ERR_SAME_OBJECT         (AFP_ERR_BASE - 38)
#define AFP_ERR_BAD_ID              (AFP_ERR_BASE - 39)
#define AFP_ERR_PWD_SAME            (AFP_ERR_BASE - 40)
#define AFP_ERR_PWD_TOO_SHORT       (AFP_ERR_BASE - 41)
#define AFP_ERR_PWD_EXPIRED         (AFP_ERR_BASE - 42)
#define AFP_ERR_INSIDE_SHARE        (AFP_ERR_BASE - 43)
#define AFP_ERR_INSIDE_TRASH        (AFP_ERR_BASE - 44)
#define AFP_ERR_PWD_NEEDS_CHANGE    (AFP_ERR_BASE - 45)

/* Internal errors (never sent to client) */
#define AFP_ERR_QUEUE               (-7000)
#define AFP_ERR_DEFER               (-7001)
#define AFP_ERR_WRITE_LOCK_REQUIRED (-7002)
#define AFP_ERR_EXTENDED            (-7003)
#define AFP_ERR_REQUEUE             (-7004)

/* Extended UAM errors */
#define AFP_ERR_EXTENDED_ERRORS     (-13000)
#define AFP_ERR_ACCOUNT_RESTRICTED  (-13011)

#define ASP_SERVER_BUSY             (-1071)

/* Common NTSTATUS values for mapping */
#define NT_STATUS_SUCCESS                   0x00000000u
#define NT_STATUS_END_OF_FILE               0xC0000011u
#define NT_STATUS_ACCESS_DENIED             0xC0000022u
#define NT_STATUS_OBJECT_NAME_NOT_FOUND     0xC0000034u
#define NT_STATUS_OBJECT_NAME_COLLISION     0xC0000035u
#define NT_STATUS_OBJECT_PATH_NOT_FOUND     0xC000003Au
#define NT_STATUS_SHARING_VIOLATION         0xC0000043u
#define NT_STATUS_FILE_LOCK_CONFLICT        0xC0000054u
#define NT_STATUS_DISK_FULL                 0xC000007Fu
#define NT_STATUS_DIRECTORY_NOT_EMPTY       0xC0000101u
#define NT_STATUS_TOO_MANY_OPENED_FILES     0xC000011Fu
#define NT_STATUS_MEDIA_WRITE_PROTECTED     0xC00000A2u

/* --- Server identity & AFPINFO constants (afpconst.h / afpinfo.h) --- */
#define AFP_SERVER_SIGNATURE        0x00504641u /* *(PDWORD)"AFP" little-endian */
#define AFP_SERVER_SIGNATURE_INIT   0x00494E49u /* *(PDWORD)"INI" little-endian */
#define AFP_SERVER_SIGNATURE_STOP   0x004E414Du /* *(PDWORD)"MAN" little-endian */
#define AFP_SERVER_VERSION          0x00010000u
#define AFP_SERVER_VERSION2         0x00020000u

#define AFP_ID_PARENT_OF_ROOT       1u
#define AFP_ID_ROOT                 2u
#define AFP_ID_NETWORK_TRASH        3u
#define AFP_FIRST_DIRID             4u
#define AFP_VOLUMES_MAX             255u
#define AFP_FILENAME_LEN            31u
#define AFP_SHORTNAME_LEN           12u
#define AFP_LONGNAME_LEN            31u
#define AFP_MAXCOMMENTSIZE          199u
#define AFP_MAXPWDSIZE              8u
#define BEGINNING_OF_TIME           0x80000000u
#define ASP_QUANTUM                 4624u

/* ProDOS constants (afpconst.h) */
#define PRODOS_TYPE_FILE            0x04u
#define PRODOS_TYPE_DIR             0x0Fu
#define PRODOS_AUX_DIR              0x02u
#define PRODOS_FILETYPE_PSYS        0xFFu
#define PRODOS_FILETYPE_PS16        0xB3u

/* FinderInfo / ProDOS sizes */
#define FINDER_INFO_SIZE            32u
#define PRODOS_INFO_SIZE            6u

/* Wire size of AFPINFO (afpinfo.h: 4+4+4+4+32+6+2+1+1+1 = 59 bytes, padded to 60 in NT struct) */
#define AFPINFO_WIRE_SIZE           60u

/* --- Bitmap & attribute constants from net/sfm/afp/server/fdparm.h --- */
#define FD_BITMAP_ATTR              0x0001u
#define FD_BITMAP_PARENT_DIRID      0x0002u
#define FD_BITMAP_CREATETIME        0x0004u
#define FD_BITMAP_MODIFIEDTIME      0x0008u
#define FD_BITMAP_BACKUPTIME        0x0010u
#define FD_BITMAP_FINDERINFO        0x0020u
#define FD_BITMAP_LONGNAME          0x0040u
#define FD_BITMAP_SHORTNAME         0x0080u
#define FD_BITMAP_PRODOSINFO        0x2000u

#define FILE_BITMAP_FILENUM         0x0100u
#define FILE_BITMAP_DATALEN         0x0200u
#define FILE_BITMAP_RESCLEN         0x0400u
#define FILE_BITMAP_MASK            0x27FFu

#define DIR_BITMAP_DIRID            0x0100u
#define DIR_BITMAP_OFFSPRINGS       0x0200u
#define DIR_BITMAP_OWNERID          0x0400u
#define DIR_BITMAP_GROUPID          0x0800u
#define DIR_BITMAP_ACCESSRIGHTS     0x1000u
#define DIR_BITMAP_MASK             0x3FFFu

#define FD_VALID_SET_PARMS          (FD_BITMAP_ATTR | FD_BITMAP_FINDERINFO | \
                                     FD_BITMAP_PRODOSINFO | FD_BITMAP_CREATETIME | \
                                     FD_BITMAP_BACKUPTIME | FD_BITMAP_MODIFIEDTIME)
#define DIR_VALID_SET_PARMS         (FD_VALID_SET_PARMS | DIR_BITMAP_OWNERID | \
                                     DIR_BITMAP_GROUPID | DIR_BITMAP_ACCESSRIGHTS)
#define FILE_VALID_SET_PARMS        (FD_VALID_SET_PARMS)

#define FD_BITMAP_ATTR_INVISIBLE    0x0001u
#define FD_BITMAP_ATTR_SYSTEM       0x0004u
#define FD_BITMAP_ATTR_BACKUPNEED   0x0040u
#define FD_BITMAP_ATTR_RENAMEINH    0x0080u
#define FD_BITMAP_ATTR_DELETEINH    0x0100u
#define FD_BITMAP_ATTR_SET          0x8000u
#define FILE_BITMAP_ATTR_WRITEINH   0x0020u

#define FD_BITMAP_ATTR_NT_RO        (FD_BITMAP_ATTR_RENAMEINH | \
                                     FD_BITMAP_ATTR_DELETEINH | \
                                     FILE_BITMAP_ATTR_WRITEINH)

/* Directory Access Permissions (fdparm.h) */
#define DIR_ACCESS_SEARCH           0x01u
#define DIR_ACCESS_READ             0x02u
#define DIR_ACCESS_WRITE            0x04u
#define DIR_ACCESS_OWNER            0x80u
#define DIR_ACCESS_ALL              (DIR_ACCESS_READ | DIR_ACCESS_SEARCH | DIR_ACCESS_WRITE)

/* NT Access Mask constants matching net/sfm/afp/server/access.h */
#define NT_READ_CONTROL             0x00020000u
#define NT_WRITE_DAC                0x00040000u
#define NT_WRITE_OWNER              0x00080000u
#define NT_DELETE                   0x00010000u
#define NT_FILE_LIST_DIRECTORY      0x00000001u
#define NT_FILE_ADD_FILE            0x00000002u
#define NT_FILE_ADD_SUBDIRECTORY    0x00000004u
#define NT_FILE_READ_EA             0x00000008u
#define NT_FILE_WRITE_EA            0x00000010u
#define NT_FILE_TRAVERSE            0x00000020u
#define NT_FILE_DELETE_CHILD        0x00000040u
#define NT_FILE_READ_ATTRIBUTES     0x00000080u
#define NT_FILE_WRITE_ATTRIBUTES    0x00000100u

#define AFP_READ_ACCESS             (NT_READ_CONTROL | NT_FILE_READ_ATTRIBUTES | \
                                     NT_FILE_TRAVERSE | NT_FILE_LIST_DIRECTORY | \
                                     NT_FILE_READ_EA)
#define AFP_WRITE_ACCESS            (NT_FILE_ADD_FILE | NT_FILE_ADD_SUBDIRECTORY | \
                                     NT_FILE_WRITE_ATTRIBUTES | NT_FILE_WRITE_EA | \
                                     NT_DELETE)
#define AFP_OWNER_ACCESS            (NT_WRITE_DAC | NT_WRITE_OWNER)
#define AFP_MIN_ACCESS              (NT_FILE_READ_ATTRIBUTES | NT_READ_CONTROL)

/* --- Fork open/deny modes from net/sfm/afp/server/forks.h --- */
#define FORK_OPEN_NONE              0x00u
#define FORK_OPEN_READ              0x01u
#define FORK_OPEN_WRITE             0x02u
#define FORK_OPEN_READWRITE         0x03u
#define FORK_OPEN_MASK              0x03u

#define FORK_DENY_NONE              0x00u
#define FORK_DENY_READ              0x01u
#define FORK_DENY_WRITE             0x02u
#define FORK_DENY_ALL               0x03u
#define FORK_DENY_MASK              0x03u

#define FORK_DATA                   0x00u
#define FORK_RSRC                   0x80u

/* --- Volume flags from net/sfm/afp/server/volume.h --- */
#define AFP_VOLUME_READONLY         0x00000001u
#define AFP_VOLUME_HASPASSWORD      0x00000002u
#define AFP_VOLUME_SUPPORTS_FILEID  0x00000004u
#define AFP_VOLUME_SUPPORTS_CATSRCH 0x00000008u
#define AFP_VOLUME_SUPPORTS_BLANKPRV 0x00000010u
#define AFP_VOLUME_MASK_AFP         0x0000001Fu
#define VOLUME_STOPPED              0x00000080u
#define VOLUME_DELETED              0x00000100u
#define VOLUME_NTFS                 0x00000400u

/* --- Session flags from net/sfm/afp/server/sda.h --- */
#define SDA_USER_NOT_LOGGEDIN       0x0000u
#define SDA_USER_LOGIN_PARTIAL      0x0001u
#define SDA_USER_LOGGEDIN           0x0002u
#define SDA_LOGIN_MASK              0x0003u
#define SDA_SESSION_CLOSED          0x0400u
#define SDA_SESSION_OVER_TCP        0x1000u
#define SDA_CLOSING                 0x8000u

/* --- Static state tables --- */
#define MAX_SESSIONS                16u
#define MAX_VOLUMES                 8u
#define MAX_FORKS                   32u
#define SHARED_BUF_SIZE             1024u

typedef struct {
    uint32_t in_use;
    uint32_t flags;
    uint32_t client_type;
    uint32_t max_write_size;
} AfpSessionSlot;

typedef struct {
    uint32_t in_use;
    uint32_t flags;
} AfpVolumeSlot;

typedef struct {
    uint32_t in_use;
    uint32_t sess_id;
    uint32_t vol_id;
    uint32_t file_id;
    uint32_t fork_type;
    uint32_t open_mode;
    uint32_t deny_mode;
} AfpForkSlot;

static uint8_t g_shared_buf[SHARED_BUF_SIZE];
static AfpSessionSlot g_sessions[MAX_SESSIONS];
static AfpVolumeSlot g_volumes[MAX_VOLUMES];
static AfpForkSlot g_forks[MAX_FORKS];

static uint32_t g_initialized = 0u;
static uint32_t g_stats_sessions_total = 0u;
static uint32_t g_stats_deny_conflicts = 0u;
static uint32_t g_stats_afpinfo_valid = 0u;
static uint32_t g_stats_afpinfo_invalid = 0u;
static uint32_t g_stats_cmds_checked = 0u;

/* Explicit freestanding byte helpers to avoid clang emitting memset/memcpy */
static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t rd_le32(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void wr_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static uint32_t rd_le16(const uint8_t *p) {
    return ((uint32_t)p[0]) | ((uint32_t)p[1] << 8);
}

static void wr_le16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static uint32_t is_hex_digit(uint32_t c) {
    return ((c >= '0' && c <= '9') ||
            (c >= 'a' && c <= 'f') ||
            (c >= 'A' && c <= 'F')) ? 1u : 0u;
}

static uint32_t hex_val(uint32_t c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10u;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10u;
    return 0u;
}

static uint32_t make_fourcc_be(uint32_t a, uint32_t b, uint32_t c, uint32_t d) {
    return ((a & 0xFFu) << 24) |
           ((b & 0xFFu) << 16) |
           ((c & 0xFFu) << 8) |
           (d & 0xFFu);
}

/* --- Lifecycle & buffer accessors --- */

AFPSRV_EXPORT
uint32_t afpsrv_reset(void) {
    uint32_t i;
    zero_bytes(g_shared_buf, SHARED_BUF_SIZE);
    for (i = 0u; i < MAX_SESSIONS; i++) {
        g_sessions[i].in_use = 0u;
        g_sessions[i].flags = 0u;
        g_sessions[i].client_type = 0u;
        g_sessions[i].max_write_size = 0u;
    }
    for (i = 0u; i < MAX_VOLUMES; i++) {
        g_volumes[i].in_use = 0u;
        g_volumes[i].flags = 0u;
    }
    for (i = 0u; i < MAX_FORKS; i++) {
        g_forks[i].in_use = 0u;
        g_forks[i].sess_id = 0u;
        g_forks[i].vol_id = 0u;
        g_forks[i].file_id = 0u;
        g_forks[i].fork_type = 0u;
        g_forks[i].open_mode = 0u;
        g_forks[i].deny_mode = 0u;
    }
    g_stats_sessions_total = 0u;
    g_stats_deny_conflicts = 0u;
    g_stats_afpinfo_valid = 0u;
    g_stats_afpinfo_invalid = 0u;
    g_stats_cmds_checked = 0u;
    g_initialized = 1u;
    return 0u;
}

AFPSRV_EXPORT
uint32_t afpsrv_init(void) {
    if (!g_initialized) {
        return afpsrv_reset();
    }
    return 0u;
}

AFPSRV_EXPORT
uint32_t afpsrv_get_version(void) {
    return AFP_SERVER_VERSION;
}

AFPSRV_EXPORT
uint32_t afpsrv_get_signature(void) {
    return AFP_SERVER_SIGNATURE;
}

AFPSRV_EXPORT
uint32_t afpsrv_get_buffer_ptr(void) {
    return (uint32_t)(uintptr_t)&g_shared_buf[0];
}

AFPSRV_EXPORT
uint32_t afpsrv_get_buffer_size(void) {
    return SHARED_BUF_SIZE;
}

/* --- AFP wire big-endian helpers (afpconst.h GET/PUT macros) --- */

AFPSRV_EXPORT
uint32_t afpsrv_be_get_u16(uint32_t offset) {
    if (offset + 2u > SHARED_BUF_SIZE) return 0u;
    return ((uint32_t)g_shared_buf[offset] << 8) |
           ((uint32_t)g_shared_buf[offset + 1u]);
}

AFPSRV_EXPORT
uint32_t afpsrv_be_put_u16(uint32_t offset, uint32_t val) {
    if (offset + 2u > SHARED_BUF_SIZE) return 0u;
    g_shared_buf[offset] = (uint8_t)((val >> 8) & 0xFFu);
    g_shared_buf[offset + 1u] = (uint8_t)(val & 0xFFu);
    return 1u;
}

AFPSRV_EXPORT
uint32_t afpsrv_be_get_u32(uint32_t offset) {
    if (offset + 4u > SHARED_BUF_SIZE) return 0u;
    return ((uint32_t)g_shared_buf[offset] << 24) |
           ((uint32_t)g_shared_buf[offset + 1u] << 16) |
           ((uint32_t)g_shared_buf[offset + 2u] << 8) |
           ((uint32_t)g_shared_buf[offset + 3u]);
}

AFPSRV_EXPORT
uint32_t afpsrv_be_put_u32(uint32_t offset, uint32_t val) {
    if (offset + 4u > SHARED_BUF_SIZE) return 0u;
    g_shared_buf[offset] = (uint8_t)((val >> 24) & 0xFFu);
    g_shared_buf[offset + 1u] = (uint8_t)((val >> 16) & 0xFFu);
    g_shared_buf[offset + 2u] = (uint8_t)((val >> 8) & 0xFFu);
    g_shared_buf[offset + 3u] = (uint8_t)(val & 0xFFu);
    return 1u;
}

/* --- AFP command code classification (afpconst.h) --- */

AFPSRV_EXPORT
uint32_t afpsrv_cmd_category(uint32_t cmd) {
    g_stats_cmds_checked++;
    switch (cmd) {
        case AFP_LOGIN:
        case AFP_LOGIN_CONT:
        case AFP_LOGOUT:
        case AFP_CHANGE_PASSWORD:
        case AFP_GET_USER_INFO:
        case AFP_MAP_ID:
        case AFP_MAP_NAME:
            return AFP_CAT_SESSION;

        case AFP_GET_SRVR_INFO:
        case AFP_GET_SRVR_PARMS:
        case AFP_GET_SRVR_MSG:
        case AFF_GET_DOMAIN_LIST:
            return AFP_CAT_SERVER;

        case AFP_OPEN_VOL:
        case AFP_CLOSE_VOL:
        case AFP_GET_VOL_PARMS:
        case AFP_SET_VOL_PARMS:
        case AFP_FLUSH:
            return AFP_CAT_VOLUME;

        case AFP_CREATE_DIR:
        case AFP_OPEN_DIR:
        case AFP_CLOSE_DIR:
        case AFP_ENUMERATE:
        case AFP_SET_DIR_PARMS:
        case AFP_CAT_SEARCH:
            return AFP_CAT_DIRECTORY;

        case AFP_COPY_FILE:
        case AFP_CREATE_FILE:
        case AFP_DELETE:
        case AFP_MOVE_AND_RENAME:
        case AFP_RENAME:
        case AFP_SET_FILE_PARMS:
        case AFP_GET_FILE_DIR_PARMS:
        case AFP_SET_FILE_DIR_PARMS:
        case AFP_EXCHANGE_FILES:
            return AFP_CAT_FILE;

        case AFP_BYTE_RANGE_LOCK:
        case AFP_CLOSE_FORK:
        case AFP_FLUSH_FORK:
        case AFP_GET_FORK_PARMS:
        case AFP_OPEN_FORK:
        case AFP_READ:
        case AFP_SET_FORK_PARMS:
        case AFP_WRITE:
            return AFP_CAT_FORK;

        case AFP_OPEN_DT:
        case AFP_CLOSE_DT:
        case AFP_GET_ICON:
        case AFP_GET_ICON_INFO:
        case AFP_ADD_APPL:
        case AFP_REMOVE_APPL:
        case AFP_GET_APPL:
        case AFP_ADD_COMMENT:
        case AFP_REMOVE_COMMENT:
        case AFP_GET_COMMENT:
        case AFP_ADD_ICON:
            return AFP_CAT_DESKTOP;

        case AFP_CREATE_ID:
        case AFP_DELETE_ID:
        case AFP_RESOLVE_ID:
            return AFP_CAT_IDDB;

        default:
            return AFP_CAT_INVALID;
    }
}

AFPSRV_EXPORT
uint32_t afpsrv_is_valid_cmd(uint32_t cmd) {
    return (afpsrv_cmd_category(cmd) != AFP_CAT_INVALID) ? 1u : 0u;
}

AFPSRV_EXPORT
uint32_t afpsrv_cmd_requires_auth(uint32_t cmd) {
    if (afpsrv_cmd_category(cmd) == AFP_CAT_INVALID) return 0u;
    switch (cmd) {
        case AFP_GET_SRVR_INFO:
        case AFP_LOGIN:
        case AFP_LOGIN_CONT:
        case AFF_GET_DOMAIN_LIST:
            return 0u;
        default:
            return 1u;
    }
}

/* --- AFP error code classification & NTSTATUS mapping (afpconst.h) --- */

AFPSRV_EXPORT
uint32_t afpsrv_is_afp_error(int32_t code) {
    if (code == AFP_ERR_NONE) return 0u;
    if (code <= AFP_ERR_BASE && code >= AFP_ERR_PWD_NEEDS_CHANGE && code != (AFP_ERR_BASE - 33)) {
        return 1u;
    }
    if (code == ASP_SERVER_BUSY) return 1u;
    return 0u;
}

AFPSRV_EXPORT
uint32_t afpsrv_is_internal_error(int32_t code) {
    return (code <= AFP_ERR_QUEUE && code >= AFP_ERR_REQUEUE) ? 1u : 0u;
}

AFPSRV_EXPORT
uint32_t afpsrv_is_extended_error(int32_t code) {
    return (code <= (AFP_ERR_EXTENDED_ERRORS - 2) && code >= AFP_ERR_ACCOUNT_RESTRICTED) ? 1u : 0u;
}

AFPSRV_EXPORT
int32_t afpsrv_nt_status_to_afp_error(uint32_t status) {
    switch (status) {
        case NT_STATUS_SUCCESS:               return AFP_ERR_NONE;
        case NT_STATUS_END_OF_FILE:           return AFP_ERR_EOF;
        case NT_STATUS_ACCESS_DENIED:         return AFP_ERR_ACCESS_DENIED;
        case NT_STATUS_OBJECT_NAME_NOT_FOUND: return AFP_ERR_OBJECT_NOT_FOUND;
        case NT_STATUS_OBJECT_PATH_NOT_FOUND: return AFP_ERR_DIR_NOT_FOUND;
        case NT_STATUS_OBJECT_NAME_COLLISION: return AFP_ERR_OBJECT_EXISTS;
        case NT_STATUS_SHARING_VIOLATION:     return AFP_ERR_DENY_CONFLICT;
        case NT_STATUS_FILE_LOCK_CONFLICT:    return AFP_ERR_LOCK;
        case NT_STATUS_DISK_FULL:             return AFP_ERR_DISK_FULL;
        case NT_STATUS_DIRECTORY_NOT_EMPTY:   return AFP_ERR_DIR_NOT_EMPTY;
        case NT_STATUS_TOO_MANY_OPENED_FILES: return AFP_ERR_TOO_MANY_FILES_OPEN;
        case NT_STATUS_MEDIA_WRITE_PROTECTED: return AFP_ERR_VOLUME_LOCKED;
        default:                              return AFP_ERR_MISC;
    }
}

/* --- AFPINFO stream helpers (afpinfo.h & afpinfo.c) --- */
/*
 * Layout in g_shared_buf[0..59]:
 *   0..3   afpi_Signature (LE uint32)
 *   4..7   afpi_Version (LE int32)
 *   8..11  afpi_Id (LE uint32)
 *   12..15 afpi_BackupTime (LE uint32)
 *   16..47 afpi_FinderInfo (32 bytes)
 *   48..53 afpi_ProDosInfo (6 bytes)
 *   54..55 afpi_Attributes (LE uint16)
 *   56     afpi_AccessOwner
 *   57     afpi_AccessGroup
 *   58     afpi_AccessWorld
 *   59     padding
 */

AFPSRV_EXPORT
uint32_t afpsrv_afpinfo_init(uint32_t afp_id, uint32_t is_dir, uint32_t backup_time) {
    zero_bytes(g_shared_buf, AFPINFO_WIRE_SIZE);
    wr_le32(&g_shared_buf[0], AFP_SERVER_SIGNATURE);
    wr_le32(&g_shared_buf[4], AFP_SERVER_VERSION);
    wr_le32(&g_shared_buf[8], afp_id);
    wr_le32(&g_shared_buf[12], backup_time);

    if (is_dir) {
        uint8_t def_dir_access = (uint8_t)(DIR_ACCESS_READ | DIR_ACCESS_SEARCH);
        g_shared_buf[48] = (uint8_t)PRODOS_TYPE_DIR;
        g_shared_buf[51] = (uint8_t)PRODOS_AUX_DIR;
        g_shared_buf[56] = def_dir_access;
        g_shared_buf[57] = def_dir_access;
        g_shared_buf[58] = def_dir_access;
    } else {
        g_shared_buf[48] = (uint8_t)PRODOS_TYPE_FILE;
    }
    return AFPINFO_WIRE_SIZE;
}

AFPSRV_EXPORT
uint32_t afpsrv_afpinfo_validate(uint32_t offset, uint32_t len) {
    uint32_t sig;
    uint32_t ver;
    if (len < AFPINFO_WIRE_SIZE || offset + len > SHARED_BUF_SIZE) {
        g_stats_afpinfo_invalid++;
        return 0u;
    }
    sig = rd_le32(&g_shared_buf[offset]);
    ver = rd_le32(&g_shared_buf[offset + 4u]);
    if (sig != AFP_SERVER_SIGNATURE || ver != AFP_SERVER_VERSION) {
        g_stats_afpinfo_invalid++;
        return 0u;
    }
    g_stats_afpinfo_valid++;
    return 1u;
}

AFPSRV_EXPORT
uint32_t afpsrv_afpinfo_get_id(uint32_t offset) {
    if (offset + AFPINFO_WIRE_SIZE > SHARED_BUF_SIZE) return 0u;
    return rd_le32(&g_shared_buf[offset + 8u]);
}

AFPSRV_EXPORT
uint32_t afpsrv_afpinfo_get_backup_time(uint32_t offset) {
    if (offset + AFPINFO_WIRE_SIZE > SHARED_BUF_SIZE) return 0u;
    return rd_le32(&g_shared_buf[offset + 12u]);
}

AFPSRV_EXPORT
uint32_t afpsrv_afpinfo_get_attr(uint32_t offset) {
    if (offset + AFPINFO_WIRE_SIZE > SHARED_BUF_SIZE) return 0u;
    return rd_le16(&g_shared_buf[offset + 54u]);
}

AFPSRV_EXPORT
uint32_t afpsrv_afpinfo_set_attr(uint32_t offset, uint32_t attr) {
    if (offset + AFPINFO_WIRE_SIZE > SHARED_BUF_SIZE) return 0u;
    /* AfpSetAfpInfo clears FD_BITMAP_ATTR_SET before persisting */
    wr_le16(&g_shared_buf[offset + 54u], attr & ~FD_BITMAP_ATTR_SET);
    return 1u;
}

AFPSRV_EXPORT
uint32_t afpsrv_afpinfo_get_access(uint32_t offset) {
    if (offset + AFPINFO_WIRE_SIZE > SHARED_BUF_SIZE) return 0u;
    return ((uint32_t)g_shared_buf[offset + 56u]) |
           ((uint32_t)g_shared_buf[offset + 57u] << 8) |
           ((uint32_t)g_shared_buf[offset + 58u] << 16);
}

AFPSRV_EXPORT
uint32_t afpsrv_afpinfo_set_access(uint32_t offset, uint32_t owner, uint32_t group, uint32_t world) {
    if (offset + AFPINFO_WIRE_SIZE > SHARED_BUF_SIZE) return 0u;
    g_shared_buf[offset + 56u] = (uint8_t)(owner & 0xFFu);
    g_shared_buf[offset + 57u] = (uint8_t)(group & 0xFFu);
    g_shared_buf[offset + 58u] = (uint8_t)(world & 0xFFu);
    return 1u;
}

/* --- FinderInfo <-> ProDOS conversion (net/sfm/afp/server/afpinfo.c) --- */

AFPSRV_EXPORT
uint32_t afpsrv_prodos_from_finder(uint32_t type_be, uint32_t creator_be) {
    uint32_t ft0 = 0u;
    uint32_t aux0 = 0u;
    uint32_t aux1 = 0u;

    uint32_t t0 = (type_be >> 24) & 0xFFu;
    uint32_t t1 = (type_be >> 16) & 0xFFu;
    uint32_t t2 = (type_be >> 8) & 0xFFu;
    uint32_t t3 = type_be & 0xFFu;

    if (type_be == make_fourcc_be('T', 'E', 'X', 'T')) {
        ft0 = PRODOS_TYPE_FILE;
    } else if (creator_be == make_fourcc_be('p', 'd', 'o', 's')) {
        if (type_be == make_fourcc_be('P', 'S', 'Y', 'S')) {
            ft0 = PRODOS_FILETYPE_PSYS;
        } else if (type_be == make_fourcc_be('P', 'S', '1', '6')) {
            ft0 = PRODOS_FILETYPE_PS16;
        } else if (t0 == 'p') {
            ft0 = t1;
            aux0 = t3;
            aux1 = t2;
        } else if (t2 == ' ' && t3 == ' ' && is_hex_digit(t0) && is_hex_digit(t1)) {
            ft0 = (hex_val(t0) << 4) | hex_val(t1);
        }
    }

    return (ft0 & 0xFFu) | ((aux0 & 0xFFu) << 16) | ((aux1 & 0xFFu) << 24);
}

AFPSRV_EXPORT
uint32_t afpsrv_finder_type_from_prodos(uint32_t ft0, uint32_t aux0, uint32_t aux1) {
    uint32_t t = ft0 & 0xFFu;
    uint32_t a0 = aux0 & 0xFFu;
    uint32_t a1 = aux1 & 0xFFu;

    if (t == PRODOS_TYPE_FILE && a0 == 0u && a1 == 0u) {
        return make_fourcc_be('T', 'E', 'X', 'T');
    }
    if (t == PRODOS_FILETYPE_PSYS) {
        return make_fourcc_be('P', 'S', 'Y', 'S');
    }
    if (t == PRODOS_FILETYPE_PS16) {
        return make_fourcc_be('P', 'S', '1', '6');
    }
    if (t == 0u) {
        return make_fourcc_be('B', 'I', 'N', 'A');
    }
    return make_fourcc_be('p', t, a1, a0);
}

/* --- Access bitmask evaluation (access.h, access.c, fdparm.h) --- */

AFPSRV_EXPORT
uint32_t afpsrv_perms_to_nt_mask(uint32_t afp_perms) {
    uint32_t nt_access = 0u;
    if (afp_perms & DIR_ACCESS_OWNER) {
        nt_access |= AFP_OWNER_ACCESS;
    }
    if ((afp_perms & DIR_ACCESS_ALL) == DIR_ACCESS_ALL) {
        nt_access |= (AFP_READ_ACCESS | AFP_WRITE_ACCESS | NT_FILE_DELETE_CHILD);
    } else {
        if (afp_perms & (DIR_ACCESS_READ | DIR_ACCESS_SEARCH)) {
            nt_access |= AFP_READ_ACCESS;
        }
        if (afp_perms & DIR_ACCESS_WRITE) {
            nt_access |= AFP_WRITE_ACCESS;
        }
    }
    return nt_access;
}

AFPSRV_EXPORT
uint32_t afpsrv_nt_mask_to_perms(uint32_t rights, uint32_t nt_mask, uint32_t is_allow) {
    uint32_t r = rights & 0xFFu;
    if (is_allow) {
        if ((nt_mask & AFP_READ_ACCESS) == AFP_READ_ACCESS) {
            r |= (DIR_ACCESS_READ | DIR_ACCESS_SEARCH);
        }
        if ((nt_mask & AFP_WRITE_ACCESS) == AFP_WRITE_ACCESS) {
            r |= DIR_ACCESS_WRITE;
        }
        if ((nt_mask & AFP_OWNER_ACCESS) == AFP_OWNER_ACCESS) {
            r |= DIR_ACCESS_OWNER;
        }
    } else {
        if (nt_mask & AFP_READ_ACCESS) {
            r &= ~(DIR_ACCESS_READ | DIR_ACCESS_SEARCH);
        }
        if (nt_mask & AFP_WRITE_ACCESS) {
            r &= ~DIR_ACCESS_WRITE;
        }
        if (nt_mask & AFP_OWNER_ACCESS) {
            r &= ~DIR_ACCESS_OWNER;
        }
    }
    return r & 0xFFu;
}

AFPSRV_EXPORT
uint32_t afpsrv_eval_effective_perms(uint32_t owner_rights, uint32_t group_rights,
                                     uint32_t world_rights, uint32_t is_owner,
                                     uint32_t is_group_member) {
    uint32_t eff = world_rights & DIR_ACCESS_ALL;
    if (is_group_member) {
        eff |= (group_rights & DIR_ACCESS_ALL);
    }
    if (is_owner) {
        eff |= (owner_rights & DIR_ACCESS_ALL) | DIR_ACCESS_OWNER;
    }
    return eff;
}

AFPSRV_EXPORT
uint32_t afpsrv_validate_fd_bitmap(uint32_t bitmap, uint32_t is_dir, uint32_t is_set) {
    uint32_t mask;
    if (is_set) {
        mask = is_dir ? DIR_VALID_SET_PARMS : FILE_VALID_SET_PARMS;
    } else {
        mask = is_dir ? DIR_BITMAP_MASK : FILE_BITMAP_MASK;
    }
    return ((bitmap & ~mask) == 0u) ? 1u : 0u;
}

AFPSRV_EXPORT
uint32_t afpsrv_attr_maps_to_nt_ro(uint32_t attr) {
    return ((attr & FD_BITMAP_ATTR_NT_RO) != 0u) ? 1u : 0u;
}

/* --- Session, volume, and fork tracking (sda.h, volume.h, forks.h) --- */

AFPSRV_EXPORT
uint32_t afpsrv_session_open(uint32_t client_type, uint32_t over_tcp) {
    uint32_t i;
    for (i = 0u; i < MAX_SESSIONS; i++) {
        if (!g_sessions[i].in_use) {
            g_sessions[i].in_use = 1u;
            g_sessions[i].client_type = client_type;
            g_sessions[i].flags = SDA_USER_NOT_LOGGEDIN | (over_tcp ? SDA_SESSION_OVER_TCP : 0u);
            g_sessions[i].max_write_size = over_tcp ? 64000u : ASP_QUANTUM;
            g_stats_sessions_total++;
            return i + 1u;
        }
    }
    return 0u;
}

AFPSRV_EXPORT
uint32_t afpsrv_session_set_login_state(uint32_t sess_id, uint32_t state) {
    uint32_t idx;
    if (sess_id == 0u || sess_id > MAX_SESSIONS) return 0u;
    idx = sess_id - 1u;
    if (!g_sessions[idx].in_use) return 0u;
    g_sessions[idx].flags = (g_sessions[idx].flags & ~SDA_LOGIN_MASK) | (state & SDA_LOGIN_MASK);
    return 1u;
}

AFPSRV_EXPORT
uint32_t afpsrv_session_get_flags(uint32_t sess_id) {
    uint32_t idx;
    if (sess_id == 0u || sess_id > MAX_SESSIONS) return 0u;
    idx = sess_id - 1u;
    if (!g_sessions[idx].in_use) return 0u;
    return g_sessions[idx].flags;
}

AFPSRV_EXPORT
uint32_t afpsrv_session_close(uint32_t sess_id) {
    uint32_t idx;
    uint32_t i;
    if (sess_id == 0u || sess_id > MAX_SESSIONS) return 0u;
    idx = sess_id - 1u;
    if (!g_sessions[idx].in_use) return 0u;
    for (i = 0u; i < MAX_FORKS; i++) {
        if (g_forks[i].in_use && g_forks[i].sess_id == sess_id) {
            g_forks[i].in_use = 0u;
        }
    }
    g_sessions[idx].in_use = 0u;
    g_sessions[idx].flags = SDA_SESSION_CLOSED;
    return 1u;
}

AFPSRV_EXPORT
uint32_t afpsrv_volume_mount(uint32_t flags) {
    uint32_t i;
    for (i = 0u; i < MAX_VOLUMES; i++) {
        if (!g_volumes[i].in_use) {
            g_volumes[i].in_use = 1u;
            g_volumes[i].flags = flags;
            return i + 1u;
        }
    }
    return 0u;
}

AFPSRV_EXPORT
uint32_t afpsrv_volume_get_afp_flags(uint32_t vol_id) {
    uint32_t idx;
    if (vol_id == 0u || vol_id > MAX_VOLUMES) return 0u;
    idx = vol_id - 1u;
    if (!g_volumes[idx].in_use) return 0u;
    return g_volumes[idx].flags & AFP_VOLUME_MASK_AFP;
}

AFPSRV_EXPORT
uint32_t afpsrv_volume_unmount(uint32_t vol_id) {
    uint32_t idx;
    uint32_t i;
    if (vol_id == 0u || vol_id > MAX_VOLUMES) return 0u;
    idx = vol_id - 1u;
    if (!g_volumes[idx].in_use) return 0u;
    for (i = 0u; i < MAX_FORKS; i++) {
        if (g_forks[i].in_use && g_forks[i].vol_id == vol_id) {
            g_forks[i].in_use = 0u;
        }
    }
    g_volumes[idx].in_use = 0u;
    g_volumes[idx].flags = VOLUME_STOPPED | VOLUME_DELETED;
    return 1u;
}

AFPSRV_EXPORT
int32_t afpsrv_fork_open(uint32_t sess_id, uint32_t vol_id, uint32_t file_id,
                         uint32_t fork_type, uint32_t open_mode, uint32_t deny_mode) {
    uint32_t om = open_mode & FORK_OPEN_MASK;
    uint32_t dm = deny_mode & FORK_DENY_MASK;
    uint32_t ft = (fork_type & FORK_RSRC) ? FORK_RSRC : FORK_DATA;
    uint32_t i;
    int32_t free_idx = -1;

    if (sess_id == 0u || sess_id > MAX_SESSIONS || !g_sessions[sess_id - 1u].in_use) {
        return AFP_ERR_SESS_CLOSED;
    }
    if (vol_id == 0u || vol_id > MAX_VOLUMES || !g_volumes[vol_id - 1u].in_use) {
        return AFP_ERR_PARAM;
    }
    if (om == FORK_OPEN_NONE) {
        return AFP_ERR_PARAM;
    }
    if ((om & FORK_OPEN_WRITE) && (g_volumes[vol_id - 1u].flags & AFP_VOLUME_READONLY)) {
        return AFP_ERR_VOLUME_LOCKED;
    }

    for (i = 0u; i < MAX_FORKS; i++) {
        if (!g_forks[i].in_use) {
            if (free_idx < 0) free_idx = (int32_t)i;
            continue;
        }
        if (g_forks[i].vol_id == vol_id &&
            g_forks[i].file_id == file_id &&
            g_forks[i].fork_type == ft) {
            /* Check open/deny conflict in both directions */
            if ((om & g_forks[i].deny_mode) != 0u ||
                (g_forks[i].open_mode & dm) != 0u) {
                g_stats_deny_conflicts++;
                return AFP_ERR_DENY_CONFLICT;
            }
        }
    }

    if (free_idx < 0) {
        return AFP_ERR_TOO_MANY_FILES_OPEN;
    }

    g_forks[free_idx].in_use = 1u;
    g_forks[free_idx].sess_id = sess_id;
    g_forks[free_idx].vol_id = vol_id;
    g_forks[free_idx].file_id = file_id;
    g_forks[free_idx].fork_type = ft;
    g_forks[free_idx].open_mode = om;
    g_forks[free_idx].deny_mode = dm;
    return free_idx + 1;
}

AFPSRV_EXPORT
uint32_t afpsrv_fork_close(uint32_t fork_ref) {
    uint32_t idx;
    if (fork_ref == 0u || fork_ref > MAX_FORKS) return 0u;
    idx = fork_ref - 1u;
    if (!g_forks[idx].in_use) return 0u;
    g_forks[idx].in_use = 0u;
    return 1u;
}

/* --- Stats counters --- */

AFPSRV_EXPORT
uint32_t afpsrv_stats_sessions_active(void) {
    uint32_t i, n = 0u;
    for (i = 0u; i < MAX_SESSIONS; i++) if (g_sessions[i].in_use) n++;
    return n;
}

AFPSRV_EXPORT
uint32_t afpsrv_stats_sessions_total(void) {
    return g_stats_sessions_total;
}

AFPSRV_EXPORT
uint32_t afpsrv_stats_volumes_active(void) {
    uint32_t i, n = 0u;
    for (i = 0u; i < MAX_VOLUMES; i++) if (g_volumes[i].in_use) n++;
    return n;
}

AFPSRV_EXPORT
uint32_t afpsrv_stats_forks_active(void) {
    uint32_t i, n = 0u;
    for (i = 0u; i < MAX_FORKS; i++) if (g_forks[i].in_use) n++;
    return n;
}

AFPSRV_EXPORT
uint32_t afpsrv_stats_deny_conflicts(void) {
    return g_stats_deny_conflicts;
}

AFPSRV_EXPORT
uint32_t afpsrv_stats_afpinfo_valid(void) {
    return g_stats_afpinfo_valid;
}

AFPSRV_EXPORT
uint32_t afpsrv_stats_afpinfo_invalid(void) {
    return g_stats_afpinfo_invalid;
}

AFPSRV_EXPORT
uint32_t afpsrv_stats_cmds_checked(void) {
    return g_stats_cmds_checked;
}
