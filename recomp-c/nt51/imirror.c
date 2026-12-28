/*
 * Standalone C -> WASM port of NT 5.1 Remote Boot IntelliMirror Engine (imirror).
 *
 * Sources ported from /home/dev/src/NT5.1/Source/XPSP1/NT/base/remoteboot/imirror/:
 *   - imirror.h / imirror.c : IMIRROR_TODO enum, COPY_ERROR_ACTION_* codes,
 *                             IMirrorInitDll, ToDo stack/queue processing
 *   - ckmach.h  / ckmach.c  : CheckIfNt5 (NT5 build >= 2080), CheckForPartitions
 *                             (ON_DISK_MBR, PARTITION_LDM, PARTITION_IFS,
 *                             FS_VOL_IS_COMPRESSED), HarddiskN device parser
 *   - mirror.h  / mirror.c  : IMIRROR_ATTRIBUTES_TO_{REPLICATE,STORE,IGNORE},
 *                             COMPUTE_STRING_HASH, root/ignore file filtering,
 *                             COPY_TREE_CONTEXT progress counters, error reports
 *   - copy.h    / copy.c    : MIN_BOOT_SECTOR_BLOCK_SIZE, TMP_BUFFER_SIZE,
 *                             long-path \\?\ / \\?\UNC\ transform, \Mirror<N>
 *   - regcopy.c / regtool.h : REG_TARGET_* flags, hive root classification,
 *                             \Device\...\ hive path stripping, UserData path,
 *                             .old backup suffix formatting
 *   - modify.c              : startrom.com netbootMachineFilePath formatting
 *                             (note: wrapped in #if 0 in NT 5.1 XPSP1)
 *   - findfile.c            : IMIRROR_DIR_ENUM_BUFFER_SIZE, IMConvertNT2Win32Error
 *
 * Freestanding design: static buffers only, no heap allocation, no struct-copy
 * memcpy/memset calls, explicit byte loops, uint8_t/uint32_t ABI parameters,
 * and 32-bit arithmetic only to avoid emitting __multi3.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define EXPORT __attribute__((visibility("default")))

/* -------------------------------------------------------------------------
 * Constants from imirror.h
 * ------------------------------------------------------------------------- */
#define COPY_ERROR_ACTION_CREATE_FILE 1u
#define COPY_ERROR_ACTION_OPEN_DIR    2u
#define COPY_ERROR_ACTION_CREATE_DIR  3u
#define COPY_ERROR_ACTION_SETATTR     4u
#define COPY_ERROR_ACTION_GETATTR     5u
#define COPY_ERROR_ACTION_GETACL      6u
#define COPY_ERROR_ACTION_SETACL      7u
#define COPY_ERROR_ACTION_DELETE      8u
#define COPY_ERROR_ACTION_ENUMERATE   9u
#define COPY_ERROR_ACTION_MALLOC      10u
#define COPY_ERROR_ACTION_SETTIME     11u
#define COPY_ERROR_ACTION_GETSFN      12u
#define COPY_ERROR_ACTION_SETSFN      13u

/* IMIRROR_TODO enum from imirror.h */
#define IMIRROR_TODO_NONE             0u
#define IMIRROR_TODO_INITIALIZE       1u
#define IMIRROR_TODO_VERIFY_NT5       2u
#define IMIRROR_TODO_CHECK_PARTITIONS 3u
#define IMIRROR_TODO_COPY_PARTITIONS  4u
#define IMIRROR_TODO_COPY_FILES       5u
#define IMIRROR_TODO_COPY_REGISTRY    6u
#define IMIRROR_TODO_PATCH_DS_ENTRIES 7u
#define IMIRROR_TODO_REBOOT_SYSTEM    8u

/* -------------------------------------------------------------------------
 * Constants from mirror.h, mirror.c, copy.h, copy.c, findfile.c, regtool.h
 * ------------------------------------------------------------------------- */
#define FILE_ATTRIBUTE_READONLY            0x00000001u
#define FILE_ATTRIBUTE_HIDDEN              0x00000002u
#define FILE_ATTRIBUTE_SYSTEM              0x00000004u
#define FILE_ATTRIBUTE_DIRECTORY           0x00000010u
#define FILE_ATTRIBUTE_ARCHIVE             0x00000020u
#define FILE_ATTRIBUTE_NORMAL              0x00000080u
#define FILE_ATTRIBUTE_TEMPORARY           0x00000100u
#define FILE_ATTRIBUTE_SPARSE_FILE         0x00000200u
#define FILE_ATTRIBUTE_OFFLINE             0x00001000u
#define FILE_ATTRIBUTE_NOT_CONTENT_INDEXED 0x00002000u

#define IMIRROR_ATTRIBUTES_TO_REPLICATE \
    (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_READONLY | FILE_ATTRIBUTE_SYSTEM | \
     FILE_ATTRIBUTE_TEMPORARY | FILE_ATTRIBUTE_NORMAL | \
     FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_ARCHIVE)
#define IMIRROR_ATTRIBUTES_TO_STORE (~(IMIRROR_ATTRIBUTES_TO_REPLICATE))
#define IMIRROR_ATTRIBUTES_TO_IGNORE \
    (FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_SPARSE_FILE | \
     FILE_ATTRIBUTE_NOT_CONTENT_INDEXED)

#define IMIRROR_INITIAL_SD_LENGTH    2048u
#define IMIRROR_INITIAL_SFN_LENGTH   32u
#define IMIRROR_DIR_ENUM_BUFFER_SIZE 4096u
#define IMIRROR_TMP_BUFFER_SIZE      1024u
#define MIN_BOOT_SECTOR_BLOCK_SIZE   512u
/* From public/internal/base/inc/remboot.h */
#define IMIRROR_CURRENT_VERSION      2u

/* COMPUTE_STRING_HASH constants from mirror.c */
#define RNDM_CONSTANT 314159269u
#define RNDM_PRIME    1000000007u

/* CheckIfNt5 constants from ckmach.c */
#define VER_PLATFORM_WIN32_NT 2u
#define IMIRROR_NT5_MAJOR     5u
#define IMIRROR_MIN_NT_BUILD  2080u

/* Partition/filesystem constants from ckmach.c */
#define PARTITION_IFS        0x07u
#define PARTITION_LDM        0x42u
#define FS_VOL_IS_COMPRESSED 0x00008000u
#define MBR_SIZE             512u
#define MBR_SIG_OFFSET       440u
#define MBR_PTABLE_OFFSET    446u
#define MBR_PTE_SIZE         16u
#define MBR_MAGIC_OFFSET     510u

/* CheckForPartitions result flags (bitmask) */
#define IMIRROR_PART_VALID          0x0001u
#define IMIRROR_PART_DYNAMIC_LDM    0x0002u
#define IMIRROR_PART_BAD_MBR_SIG    0x0004u
#define IMIRROR_PART_COMPRESSED_FAT 0x0008u
#define IMIRROR_PART_ACTIVE         0x0010u
#define IMIRROR_PART_IS_BOOT_DISK   0x0020u
#define IMIRROR_PART_NOT_NTFS       0x0040u
#define IMIRROR_PART_SYS_NOT_ACTIVE 0x0080u

/* Registry constants from regtool.h / regcopy.c */
#define REG_TARGET_DISCONNECTED    0u
#define REG_TARGET_LOCAL_REGISTRY  1u
#define REG_TARGET_REMOTE_REGISTRY 2u
#define REG_TARGET_HIVE_REGISTRY   4u
#define HKEY_LOCAL_MACHINE_VAL     0x80000002u
#define HKEY_USERS_VAL             0x80000003u
#define HKEY_REGISTRY_ROOT_VAL     0x8000000Au

/* NTSTATUS and Win32 error codes used in imirror sources */
#define STATUS_SUCCESS                0x00000000u
#define STATUS_UNSUCCESSFUL           0xC0000001u
#define STATUS_NOT_IMPLEMENTED        0xC0000002u
#define STATUS_INVALID_DEVICE_REQUEST 0xC0000010u
#define STATUS_NO_MEMORY              0xC0000017u
#define STATUS_ACCESS_DENIED          0xC0000022u
#define STATUS_BUFFER_TOO_SMALL       0xC0000023u
#define STATUS_OBJECT_NAME_NOT_FOUND  0xC0000034u
#define STATUS_MISSING_SYSTEMFILE     0xC0000034u
#define STATUS_INSUFFICIENT_RESOURCES 0xC000009Au
#define STATUS_SHARING_VIOLATION      0xC0000043u
#define STATUS_REQUEST_ABORTED        0xC0000120u
#define STATUS_RETRY                  0xC000022Du

#define NO_ERROR                    0u
#define ERROR_FILE_NOT_FOUND        2u
#define ERROR_PATH_NOT_FOUND        3u
#define ERROR_ACCESS_DENIED         5u
#define ERROR_NOT_ENOUGH_MEMORY     8u
#define ERROR_INVALID_DRIVE         15u
#define ERROR_SHARING_VIOLATION     32u
#define ERROR_INVALID_FUNCTION      1u
#define ERROR_NO_MORE_ITEMS         259u
#define ERROR_INSUFFICIENT_BUFFER   122u
#define ERROR_OLD_WIN_VERSION       1150u
#define ERROR_REQUEST_ABORTED       1235u
#define ERROR_GEN_FAILURE           31u
#define ERROR_DS_SERVER_DOWN        8524u

/* DLL attach/detach */
#define DLL_PROCESS_DETACH 0u
#define DLL_PROCESS_ATTACH 1u

/* Static capacity bounds */
#define MAX_TODO_ITEMS     32u
#define MAX_TODO_DATA      128u
#define MAX_VOLUMES        8u
#define MAX_IGNORE_ENTRIES 16u
#define MAX_IGNORE_PATH    128u
#define MAX_ERRORS         16u
#define MAX_PATH_BUF       260u

/* -------------------------------------------------------------------------
 * Freestanding byte helpers (no libc memcpy/memset/strlen)
 * ------------------------------------------------------------------------- */
static void zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0; i < count; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t count) {
    uint32_t i;
    for (i = 0; i < count; i++) {
        dst[i] = src[i];
    }
}

static uint32_t str_len_max(const uint8_t *s, uint32_t max_len) {
    uint32_t i = 0u;
    while (i < max_len && s[i] != 0u) {
        i++;
    }
    return i;
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t str_eq_ci_len(const uint8_t *a, uint32_t alen,
                              const char *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0; i < alen; i++) {
        if (ascii_lower(a[i]) != ascii_lower((uint8_t)b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t str_starts_with_ci(const uint8_t *s, uint32_t slen,
                                   const char *prefix, uint32_t plen) {
    uint32_t i;
    if (slen < plen) {
        return 0u;
    }
    for (i = 0; i < plen; i++) {
        if (ascii_lower(s[i]) != ascii_lower((uint8_t)prefix[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t buf_append(uint8_t *out, uint32_t cap, uint32_t pos,
                           const uint8_t *src, uint32_t slen) {
    uint32_t i;
    for (i = 0; i < slen && pos + 1u < cap; i++) {
        out[pos++] = src[i];
    }
    if (pos < cap) {
        out[pos] = 0u;
    }
    return pos;
}

static uint32_t buf_append_lit(uint8_t *out, uint32_t cap, uint32_t pos,
                               const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0' && pos + 1u < cap) {
        out[pos++] = (uint8_t)lit[i++];
    }
    if (pos < cap) {
        out[pos] = 0u;
    }
    return pos;
}

static uint32_t buf_append_u32(uint8_t *out, uint32_t cap, uint32_t pos,
                               uint32_t val) {
    uint8_t tmp[12];
    uint32_t n = 0u;
    if (val == 0u) {
        tmp[n++] = (uint8_t)'0';
    } else {
        while (val > 0u && n < 12u) {
            tmp[n++] = (uint8_t)('0' + (val % 10u));
            val /= 10u;
        }
    }
    while (n > 0u && pos + 1u < cap) {
        out[pos++] = tmp[--n];
    }
    if (pos < cap) {
        out[pos] = 0u;
    }
    return pos;
}

/* -------------------------------------------------------------------------
 * Static engine state (mirrors globals in imirror.c, ckmach.c, mirror.c)
 * ------------------------------------------------------------------------- */
typedef struct {
    uint32_t item;
    uint32_t length;
    uint8_t data[MAX_TODO_DATA];
} TodoSlot;

typedef struct {
    uint32_t valid;
    uint32_t mirror_table_index;
    uint8_t drive_letter;
    uint8_t partition_type;
    uint8_t partition_active;
    uint8_t is_boot_disk;
    uint8_t compressed_volume;
    uint32_t disk_number;
    uint32_t partition_number;
    uint32_t disk_signature;
    uint32_t block_size;
    uint32_t fs_flags;
    uint32_t flags;
} VolumeSlot;

typedef struct {
    uint32_t valid;
    uint32_t length;
    uint8_t path[MAX_IGNORE_PATH];
} IgnoreSlot;

typedef struct {
    uint32_t action_code;
    uint32_t error_code;
    uint32_t todo_phase;
} ErrorSlot;

static uint32_t g_initialized = 0u;
static uint32_t g_current_phase = IMIRROR_TODO_NONE;
static uint32_t g_reboot_registered = 0u;
static uint32_t g_last_status = STATUS_SUCCESS;

/* ToDo list storage (front = index 0, matches imirror.c LIFO-of-batches) */
static TodoSlot g_todo[MAX_TODO_ITEMS];
static uint32_t g_todo_count = 0u;

/* Volume table (MIRROR_VOLUME_INFO array) */
static VolumeSlot g_volumes[MAX_VOLUMES];
static uint32_t g_volume_count = 0u;

/* Ignore list (FilesToIgnore from regcopy.c / mirror.c) */
static IgnoreSlot g_ignore[MAX_IGNORE_ENTRIES];
static uint32_t g_ignore_count = 0u;

/* COPY_TREE_CONTEXT counters (split 32-bit byte count to avoid 64-bit ops) */
static uint32_t g_bytes_copied_lo = 0u;
static uint32_t g_bytes_copied_hi = 0u;
static uint32_t g_files_copied = 0u;
static uint32_t g_attrs_modified = 0u;
static uint32_t g_src_files_scanned = 0u;
static uint32_t g_dst_files_scanned = 0u;
static uint32_t g_dirs_created = 0u;
static uint32_t g_errors_encountered = 0u;
static uint32_t g_files_deleted = 0u;
static uint32_t g_dirs_deleted = 0u;
static uint32_t g_cancelled = 0u;
static uint32_t g_delete_other_files = 0u;

/* Error log ring */
static ErrorSlot g_errors[MAX_ERRORS];
static uint32_t g_error_head = 0u;
static uint32_t g_error_count = 0u;

/* Shared static I/O scratch buffers exposed to JS caller */
static uint8_t g_in_buf[IMIRROR_TMP_BUFFER_SIZE];
static uint8_t g_out_buf[IMIRROR_TMP_BUFFER_SIZE];
static uint8_t g_aux_buf[IMIRROR_TMP_BUFFER_SIZE];

/* -------------------------------------------------------------------------
 * Buffer access exports for freestanding JS/WASM calls
 * ------------------------------------------------------------------------- */
EXPORT uint32_t imirror_get_in_buf(void) {
    return (uint32_t)(unsigned long)g_in_buf;
}

EXPORT uint32_t imirror_get_out_buf(void) {
    return (uint32_t)(unsigned long)g_out_buf;
}

EXPORT uint32_t imirror_get_aux_buf(void) {
    return (uint32_t)(unsigned long)g_aux_buf;
}

EXPORT uint32_t imirror_get_buffer_size(void) {
    return IMIRROR_TMP_BUFFER_SIZE;
}

/* -------------------------------------------------------------------------
 * imirror.c: DLL init and ToDo sequencing
 * ------------------------------------------------------------------------- */
static void clear_all_todo_internal(void) {
    uint32_t i;
    for (i = 0; i < MAX_TODO_ITEMS; i++) {
        g_todo[i].item = IMIRROR_TODO_NONE;
        g_todo[i].length = 0u;
        zero_bytes(g_todo[i].data, MAX_TODO_DATA);
    }
    g_todo_count = 0u;
}

static void seed_default_ignore_list(void) {
    /* From regcopy.c: GetRegistryFileList hardcoded entry */
    static const char kTracking[] = "System Volume Information\\tracking.log";
    uint32_t len = 0u;
    g_ignore_count = 0u;
    while (kTracking[len] != '\0') {
        g_ignore[0].path[len] = (uint8_t)kTracking[len];
        len++;
    }
    g_ignore[0].path[len] = 0u;
    g_ignore[0].length = len;
    g_ignore[0].valid = 1u;
    g_ignore_count = 1u;
}

EXPORT uint32_t imirror_init_dll(uint32_t reason) {
    if (reason == DLL_PROCESS_ATTACH) {
        g_initialized = 1u;
        g_current_phase = IMIRROR_TODO_INITIALIZE;
        g_last_status = STATUS_SUCCESS;
        clear_all_todo_internal();
        zero_bytes((uint8_t *)g_volumes, (uint32_t)sizeof(g_volumes));
        g_volume_count = 0u;
        zero_bytes((uint8_t *)g_errors, (uint32_t)sizeof(g_errors));
        g_error_head = 0u;
        g_error_count = 0u;
        g_bytes_copied_lo = 0u;
        g_bytes_copied_hi = 0u;
        g_files_copied = 0u;
        g_attrs_modified = 0u;
        g_src_files_scanned = 0u;
        g_dst_files_scanned = 0u;
        g_dirs_created = 0u;
        g_errors_encountered = 0u;
        g_files_deleted = 0u;
        g_dirs_deleted = 0u;
        g_cancelled = 0u;
        g_delete_other_files = 0u;
        seed_default_ignore_list();
        return 1u;
    }
    if (reason == DLL_PROCESS_DETACH) {
        g_initialized = 0u;
        g_current_phase = IMIRROR_TODO_NONE;
        return 1u;
    }
    return 0u;
}

EXPORT uint32_t imirror_add_todo(uint32_t item, uint32_t data_len) {
    uint32_t n;
    if (item > IMIRROR_TODO_REBOOT_SYSTEM) {
        return STATUS_UNSUCCESSFUL;
    }
    if (g_todo_count >= MAX_TODO_ITEMS) {
        return STATUS_NO_MEMORY;
    }
    if (data_len > MAX_TODO_DATA) {
        data_len = MAX_TODO_DATA;
    }
    n = g_todo_count;
    g_todo[n].item = item;
    g_todo[n].length = data_len;
    if (data_len > 0u) {
        copy_bytes(g_todo[n].data, g_in_buf, data_len);
    } else {
        zero_bytes(g_todo[n].data, MAX_TODO_DATA);
    }
    g_todo_count++;
    return STATUS_SUCCESS;
}

EXPORT uint32_t imirror_init_todo(uint32_t include_reboot) {
    /*
     * Matches InitToDo in imirror.c:
     *   1. AddCheckMachineToDoItems() -> VerifySystemIsNt5
     *   2. AddCopyToDoItems()         -> CheckPartitions, CopyPartitions
     *   3. If Callbacks.RebootFn      -> RebootSystem
     */
    clear_all_todo_internal();
    g_reboot_registered = (include_reboot != 0u) ? 1u : 0u;
    g_current_phase = IMIRROR_TODO_INITIALIZE;

    g_todo[0].item = IMIRROR_TODO_VERIFY_NT5;
    g_todo[0].length = 0u;
    g_todo[1].item = IMIRROR_TODO_CHECK_PARTITIONS;
    g_todo[1].length = 0u;
    g_todo[2].item = IMIRROR_TODO_COPY_PARTITIONS;
    g_todo[2].length = 0u;
    g_todo_count = 3u;

    if (g_reboot_registered != 0u) {
        g_todo[3].item = IMIRROR_TODO_REBOOT_SYSTEM;
        g_todo[3].length = 0u;
        g_todo_count = 4u;
    }

    g_last_status = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

EXPORT uint32_t imirror_get_next_todo(void) {
    uint32_t item;
    uint32_t i;
    if (g_todo_count == 0u) {
        g_current_phase = IMIRROR_TODO_NONE;
        return IMIRROR_TODO_NONE;
    }
    item = g_todo[0].item;
    if (g_todo[0].length > 0u) {
        copy_bytes(g_out_buf, g_todo[0].data, g_todo[0].length);
    }
    for (i = 1u; i < g_todo_count; i++) {
        g_todo[i - 1u].item = g_todo[i].item;
        g_todo[i - 1u].length = g_todo[i].length;
        copy_bytes(g_todo[i - 1u].data, g_todo[i].data, g_todo[i].length);
    }
    g_todo_count--;
    g_todo[g_todo_count].item = IMIRROR_TODO_NONE;
    g_todo[g_todo_count].length = 0u;
    g_current_phase = item;
    return item;
}

EXPORT uint32_t imirror_modify_todo(uint32_t item, uint32_t data_len) {
    uint32_t i;
    if (data_len > MAX_TODO_DATA) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    for (i = 0; i < g_todo_count; i++) {
        if (g_todo[i].item == item) {
            g_todo[i].length = data_len;
            if (data_len > 0u) {
                copy_bytes(g_todo[i].data, g_in_buf, data_len);
            }
            return STATUS_SUCCESS;
        }
    }
    return STATUS_UNSUCCESSFUL;
}

EXPORT uint32_t imirror_clear_todo(void) {
    clear_all_todo_internal();
    g_current_phase = IMIRROR_TODO_NONE;
    return STATUS_SUCCESS;
}

EXPORT uint32_t imirror_get_todo_count(void) {
    return g_todo_count;
}

EXPORT uint32_t imirror_get_current_phase(void) {
    return g_current_phase;
}

EXPORT uint32_t imirror_step_todo_expand(uint32_t volume_count, uint32_t has_boot_disk) {
    /*
     * Simulates ProcessToDoItems + CopyCopyPartitions expansion:
     * pops the front item; when it is CopyPartitions, pushes CopyFiles for
     * each mirrored volume and CopyRegistry if any volume is the boot disk.
     */
    uint32_t item = imirror_get_next_todo();
    if (item == IMIRROR_TODO_COPY_PARTITIONS) {
        uint32_t i;
        uint32_t insert_count = volume_count + ((has_boot_disk != 0u) ? 1u : 0u);
        if (g_todo_count + insert_count > MAX_TODO_ITEMS) {
            g_last_status = STATUS_NO_MEMORY;
            return STATUS_NO_MEMORY;
        }
        /* Shift existing tail items to preserve stack order (imirror.c) */
        for (i = g_todo_count; i > 0u; i--) {
            uint32_t dst = i + insert_count - 1u;
            uint32_t src = i - 1u;
            g_todo[dst].item = g_todo[src].item;
            g_todo[dst].length = g_todo[src].length;
            copy_bytes(g_todo[dst].data, g_todo[src].data, g_todo[src].length);
        }
        for (i = 0u; i < volume_count; i++) {
            g_todo[i].item = IMIRROR_TODO_COPY_FILES;
            g_todo[i].length = 1u;
            g_todo[i].data[0] = (uint8_t)('C' + (i % 24u));
        }
        if (has_boot_disk != 0u) {
            g_todo[volume_count].item = IMIRROR_TODO_COPY_REGISTRY;
            g_todo[volume_count].length = 0u;
        }
        g_todo_count += insert_count;
    }
    return item;
}

/* -------------------------------------------------------------------------
 * ckmach.c: OS version, MBR/partition checks, and HarddiskN parser
 * ------------------------------------------------------------------------- */
EXPORT uint32_t imirror_check_if_nt5(uint32_t platform_id, uint32_t major_ver,
                                     uint32_t build_num) {
    /*
     * Matches CheckIfNt5 in ckmach.c:
     *   - dwPlatformId == VER_PLATFORM_WIN32_NT (2)
     *   - dwMajorVersion == 5 (VER_PRODUCTVERSION[0])
     *   - dwBuildNumber >= 2080 (ADS format compatibility threshold)
     */
    g_current_phase = IMIRROR_TODO_VERIFY_NT5;
    if (platform_id != VER_PLATFORM_WIN32_NT ||
        major_ver != IMIRROR_NT5_MAJOR ||
        build_num < IMIRROR_MIN_NT_BUILD) {
        g_last_status = ERROR_OLD_WIN_VERSION;
        return ERROR_OLD_WIN_VERSION;
    }
    g_last_status = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

EXPORT uint32_t imirror_check_mbr_in_buf(uint32_t buf_len) {
    /*
     * Reads ON_DISK_MBR (512 bytes) from g_in_buf.
     * Validates 0xAA55 signature at offset 510 and checks all 4 partition
     * entries for PARTITION_LDM (0x42, dynamic disk).
     * Writes 32-bit NTFS disk signature (offset 440) little-endian into g_out_buf[0..3].
     */
    uint32_t flags = IMIRROR_PART_VALID;
    uint32_t i;
    uint16_t magic;
    if (buf_len < MBR_SIZE) {
        return IMIRROR_PART_BAD_MBR_SIG;
    }
    magic = (uint16_t)((uint16_t)g_in_buf[MBR_MAGIC_OFFSET] |
                       ((uint16_t)g_in_buf[MBR_MAGIC_OFFSET + 1u] << 8u));
    if (magic != 0xAA55u) {
        return IMIRROR_PART_BAD_MBR_SIG;
    }
    g_out_buf[0] = g_in_buf[MBR_SIG_OFFSET + 0u];
    g_out_buf[1] = g_in_buf[MBR_SIG_OFFSET + 1u];
    g_out_buf[2] = g_in_buf[MBR_SIG_OFFSET + 2u];
    g_out_buf[3] = g_in_buf[MBR_SIG_OFFSET + 3u];
    for (i = 0u; i < 4u; i++) {
        uint8_t sys_id = g_in_buf[MBR_PTABLE_OFFSET + (i * MBR_PTE_SIZE) + 4u];
        if (sys_id == PARTITION_LDM) {
            flags |= IMIRROR_PART_DYNAMIC_LDM;
            flags &= ~IMIRROR_PART_VALID;
        }
    }
    return flags;
}

EXPORT uint32_t imirror_check_partition_flags(uint32_t partition_type,
                                              uint32_t fs_flags,
                                              uint32_t boot_indicator,
                                              uint32_t is_system_drive) {
    /*
     * Matches partition evaluation in CheckForPartitions (ckmach.c):
     *   - System drive without BootIndicator fails with STATUS_MISSING_SYSTEMFILE
     *   - Non-NTFS (type != PARTITION_IFS) with FS_VOL_IS_COMPRESSED sets CompressedVolume
     *   - PARTITION_LDM marks dynamic disk
     */
    uint32_t flags = IMIRROR_PART_VALID;
    uint8_t ptype = (uint8_t)(partition_type & 0xFFu);

    if (ptype == PARTITION_LDM) {
        return IMIRROR_PART_DYNAMIC_LDM;
    }
    if (ptype != PARTITION_IFS) {
        flags |= IMIRROR_PART_NOT_NTFS;
        if ((fs_flags & FS_VOL_IS_COMPRESSED) != 0u) {
            flags |= IMIRROR_PART_COMPRESSED_FAT;
        }
    }
    if (boot_indicator != 0u) {
        flags |= IMIRROR_PART_ACTIVE;
    }
    if (is_system_drive != 0u) {
        flags |= IMIRROR_PART_IS_BOOT_DISK;
        if (boot_indicator == 0u) {
            flags |= IMIRROR_PART_SYS_NOT_ACTIVE;
            flags &= ~IMIRROR_PART_VALID;
        }
    }
    return flags;
}

EXPORT uint32_t imirror_parse_harddisk_name(uint32_t name_len) {
    /*
     * Matches HarddiskN parsing in ckmach.c:
     * returns disk number if g_in_buf matches "Harddisk<digits>",
     * or 0xFFFFFFFF if not a valid HarddiskN object name.
     */
    uint32_t i;
    uint32_t disk_num = 0u;
    if (name_len > IMIRROR_TMP_BUFFER_SIZE) {
        name_len = IMIRROR_TMP_BUFFER_SIZE;
    }
    if (name_len <= 8u || !str_starts_with_ci(g_in_buf, name_len, "Harddisk", 8u)) {
        return 0xFFFFFFFFu;
    }
    for (i = 8u; i < name_len; i++) {
        uint8_t c = g_in_buf[i];
        if (c == 0u) {
            break;
        }
        if (c < (uint8_t)'0' || c > (uint8_t)'9') {
            return 0xFFFFFFFFu;
        }
        disk_num = (disk_num * 10u) + (uint32_t)(c - (uint8_t)'0');
    }
    if (i == 8u) {
        return 0xFFFFFFFFu;
    }
    return disk_num;
}

EXPORT uint32_t imirror_add_volume(uint32_t drive_letter,
                                   uint32_t partition_type,
                                   uint32_t fs_flags,
                                   uint32_t boot_indicator,
                                   uint32_t is_system_drive,
                                   uint32_t disk_number,
                                   uint32_t partition_number,
                                   uint32_t block_size) {
    uint32_t flags;
    uint32_t idx;
    if (g_volume_count >= MAX_VOLUMES) {
        return STATUS_NO_MEMORY;
    }
    flags = imirror_check_partition_flags(partition_type, fs_flags,
                                          boot_indicator, is_system_drive);
    idx = g_volume_count++;
    g_volumes[idx].valid = 1u;
    g_volumes[idx].mirror_table_index = idx + 1u;
    g_volumes[idx].drive_letter = (uint8_t)(drive_letter & 0xFFu);
    g_volumes[idx].partition_type = (uint8_t)(partition_type & 0xFFu);
    g_volumes[idx].partition_active = (boot_indicator != 0u) ? 1u : 0u;
    g_volumes[idx].is_boot_disk = (is_system_drive != 0u) ? 1u : 0u;
    g_volumes[idx].compressed_volume = ((flags & IMIRROR_PART_COMPRESSED_FAT) != 0u) ? 1u : 0u;
    g_volumes[idx].disk_number = disk_number;
    g_volumes[idx].partition_number = partition_number;
    g_volumes[idx].disk_signature = 0u;
    g_volumes[idx].block_size = (block_size < MIN_BOOT_SECTOR_BLOCK_SIZE)
                                    ? MIN_BOOT_SECTOR_BLOCK_SIZE
                                    : block_size;
    g_volumes[idx].fs_flags = fs_flags;
    g_volumes[idx].flags = flags;
    return flags;
}

EXPORT uint32_t imirror_get_volume_count(void) {
    return g_volume_count;
}

EXPORT uint32_t imirror_get_volume_flags(uint32_t index) {
    if (index >= g_volume_count) {
        return 0u;
    }
    return g_volumes[index].flags;
}

/* -------------------------------------------------------------------------
 * mirror.h / mirror.c: Attribute masks, hashing, filters, and progress
 * ------------------------------------------------------------------------- */
EXPORT uint32_t imirror_filter_attributes(uint32_t attrs, uint32_t mode) {
    /*
     * mode 0 = IMIRROR_ATTRIBUTES_TO_REPLICATE
     * mode 1 = IMIRROR_ATTRIBUTES_TO_STORE
     * mode 2 = IMIRROR_ATTRIBUTES_TO_IGNORE
     */
    if (mode == 0u) {
        return attrs & IMIRROR_ATTRIBUTES_TO_REPLICATE;
    }
    if (mode == 1u) {
        return attrs & IMIRROR_ATTRIBUTES_TO_STORE;
    }
    if (mode == 2u) {
        return attrs & IMIRROR_ATTRIBUTES_TO_IGNORE;
    }
    return 0u;
}

EXPORT uint32_t imirror_compute_string_hash(uint32_t len) {
    /*
     * Exact 32-bit port of COMPUTE_STRING_HASH in mirror.c:
     *   h = 37 * h + ch
     *   result = abs(RNDM_CONSTANT * h) % RNDM_PRIME
     */
    uint32_t i;
    uint32_t h = 0u;
    int prod;
    uint32_t abs_prod;
    if (len > IMIRROR_TMP_BUFFER_SIZE) {
        len = IMIRROR_TMP_BUFFER_SIZE;
    }
    for (i = 0u; i < len && g_in_buf[i] != 0u; i++) {
        h = (37u * h) + (uint32_t)g_in_buf[i];
    }
    prod = (int)(RNDM_CONSTANT * h);
    abs_prod = (prod < 0) ? (uint32_t)(-prod) : (uint32_t)prod;
    return abs_prod % RNDM_PRIME;
}

EXPORT uint32_t imirror_add_ignore_path(uint32_t len) {
    uint32_t idx;
    if (g_ignore_count >= MAX_IGNORE_ENTRIES) {
        return STATUS_NO_MEMORY;
    }
    if (len >= MAX_IGNORE_PATH) {
        len = MAX_IGNORE_PATH - 1u;
    }
    idx = g_ignore_count++;
    copy_bytes(g_ignore[idx].path, g_in_buf, len);
    g_ignore[idx].path[len] = 0u;
    g_ignore[idx].length = len;
    g_ignore[idx].valid = 1u;
    return STATUS_SUCCESS;
}

EXPORT uint32_t imirror_should_skip_entry(uint32_t name_len,
                                          uint32_t file_attrs,
                                          uint32_t is_dir_root) {
    /*
     * Matches directory enumeration skip rules in mirror.c:600-625:
     *   1. Directories "." and ".."
     *   2. Root-level files "pagefile.sys" and "hiberfil.sys"
     */
    if (name_len > IMIRROR_TMP_BUFFER_SIZE) {
        name_len = IMIRROR_TMP_BUFFER_SIZE;
    }
    name_len = str_len_max(g_in_buf, name_len);
    if ((file_attrs & FILE_ATTRIBUTE_DIRECTORY) != 0u) {
        if (name_len == 1u && g_in_buf[0] == (uint8_t)'.') {
            return 1u;
        }
        if (name_len == 2u && g_in_buf[0] == (uint8_t)'.' &&
            g_in_buf[1] == (uint8_t)'.') {
            return 1u;
        }
        return 0u;
    }
    if (is_dir_root != 0u) {
        if (str_eq_ci_len(g_in_buf, name_len, "pagefile.sys", 12u) != 0u) {
            return 1u;
        }
        if (str_eq_ci_len(g_in_buf, name_len, "hiberfil.sys", 12u) != 0u) {
            return 1u;
        }
    }
    return 0u;
}

EXPORT uint32_t imirror_is_sharing_violation_ignored(uint32_t path_len) {
    /*
     * Matches sharing violation ignore check in mirror.c:1645-1680:
     * strips optional "\\?\X:\" prefix, then compares prefix case-insensitively
     * against FilesToIgnore entries (including tracking.log and registered hives).
     */
    uint32_t start = 0u;
    uint32_t i;
    uint32_t comp_len;
    const uint8_t *rel;

    if (path_len > IMIRROR_TMP_BUFFER_SIZE) {
        path_len = IMIRROR_TMP_BUFFER_SIZE;
    }
    path_len = str_len_max(g_in_buf, path_len);

    if (path_len >= 4u &&
        g_in_buf[0] == (uint8_t)'\\' && g_in_buf[1] == (uint8_t)'\\' &&
        g_in_buf[2] == (uint8_t)'?' && g_in_buf[3] == (uint8_t)'\\') {
        start = 4u;
        while (start < path_len && g_in_buf[start] != (uint8_t)'\\') {
            start++;
        }
        if (start < path_len) {
            start++;
        }
    } else if (path_len >= 3u && g_in_buf[1] == (uint8_t)':' &&
               g_in_buf[2] == (uint8_t)'\\') {
        start = 3u;
    }

    rel = g_in_buf + start;
    comp_len = path_len - start;

    for (i = 0u; i < g_ignore_count; i++) {
        uint32_t ig_len = g_ignore[i].length;
        if (g_ignore[i].valid != 0u && ig_len > 0u && comp_len >= ig_len) {
            uint32_t j;
            uint32_t match = 1u;
            for (j = 0u; j < ig_len; j++) {
                if (ascii_lower(rel[j]) != ascii_lower(g_ignore[i].path[j])) {
                    match = 0u;
                    break;
                }
            }
            if (match != 0u) {
                return 1u;
            }
        }
    }
    return 0u;
}

EXPORT uint32_t imirror_record_file_copied(uint32_t byte_count_lo) {
    uint32_t old_lo = g_bytes_copied_lo;
    g_bytes_copied_lo += byte_count_lo;
    if (g_bytes_copied_lo < old_lo) {
        g_bytes_copied_hi++;
    }
    g_files_copied++;
    return g_files_copied;
}

EXPORT uint32_t imirror_report_copy_error(uint32_t action_code,
                                          uint32_t error_code) {
    /*
     * Matches ReportCopyError in mirror.c: records error code/action and
     * returns STATUS_RETRY for transient sharing violation on create,
     * STATUS_REQUEST_ABORTED if cancelled, or STATUS_SUCCESS otherwise.
     */
    g_errors[g_error_head].action_code = action_code;
    g_errors[g_error_head].error_code = error_code;
    g_errors[g_error_head].todo_phase = g_current_phase;
    g_error_head = (g_error_head + 1u) % MAX_ERRORS;
    if (g_error_count < MAX_ERRORS) {
        g_error_count++;
    }
    if (error_code != NO_ERROR) {
        g_errors_encountered++;
    }
    if (g_cancelled != 0u) {
        return STATUS_REQUEST_ABORTED;
    }
    if (action_code == COPY_ERROR_ACTION_CREATE_FILE &&
        error_code == ERROR_SHARING_VIOLATION) {
        return STATUS_RETRY;
    }
    return STATUS_SUCCESS;
}

EXPORT uint32_t imirror_get_stat(uint32_t stat_id) {
    switch (stat_id) {
    case 0u: return g_files_copied;
    case 1u: return g_bytes_copied_lo;
    case 2u: return g_bytes_copied_hi;
    case 3u: return g_errors_encountered;
    case 4u: return g_dirs_created;
    case 5u: return g_attrs_modified;
    case 6u: return g_src_files_scanned;
    case 7u: return g_dst_files_scanned;
    case 8u: return g_files_deleted;
    case 9u: return g_dirs_deleted;
    case 10u: return g_error_count;
    default: return 0u;
    }
}

EXPORT uint32_t imirror_set_cancelled(uint32_t cancelled) {
    g_cancelled = (cancelled != 0u) ? 1u : 0u;
    return g_cancelled;
}

/* -------------------------------------------------------------------------
 * copy.c: Long-path normalization and mirror directory formatting
 * ------------------------------------------------------------------------- */
EXPORT uint32_t imirror_to_extended_path(uint32_t path_len) {
    /*
     * Matches copy.c:425-455:
     *   \\?\...    -> unchanged
     *   \\srv\shr  -> \\?\UNC\srv\shr
     *   X:\...     -> \\?\X:\...
     */
    uint32_t pos = 0u;
    if (path_len > IMIRROR_TMP_BUFFER_SIZE) {
        path_len = IMIRROR_TMP_BUFFER_SIZE;
    }
    path_len = str_len_max(g_in_buf, path_len);

    if (path_len >= 3u && g_in_buf[0] == (uint8_t)'\\' &&
        g_in_buf[1] == (uint8_t)'\\' && g_in_buf[2] == (uint8_t)'?') {
        pos = buf_append(g_out_buf, IMIRROR_TMP_BUFFER_SIZE, 0u, g_in_buf, path_len);
    } else if (path_len >= 2u && g_in_buf[0] == (uint8_t)'\\' &&
               g_in_buf[1] == (uint8_t)'\\') {
        pos = buf_append_lit(g_out_buf, IMIRROR_TMP_BUFFER_SIZE, 0u, "\\\\?\\UNC");
        pos = buf_append(g_out_buf, IMIRROR_TMP_BUFFER_SIZE, pos,
                         g_in_buf + 1u, path_len - 1u);
    } else {
        pos = buf_append_lit(g_out_buf, IMIRROR_TMP_BUFFER_SIZE, 0u, "\\\\?\\");
        pos = buf_append(g_out_buf, IMIRROR_TMP_BUFFER_SIZE, pos, g_in_buf, path_len);
    }
    return pos;
}

EXPORT uint32_t imirror_format_mirror_dir(uint32_t base_len,
                                          uint32_t table_index) {
    /* Matches copy.c:175-185: "<MirrorBase>\Mirror<index>" */
    uint32_t pos = 0u;
    if (base_len > IMIRROR_TMP_BUFFER_SIZE) {
        base_len = IMIRROR_TMP_BUFFER_SIZE;
    }
    base_len = str_len_max(g_in_buf, base_len);
    pos = buf_append(g_out_buf, IMIRROR_TMP_BUFFER_SIZE, 0u, g_in_buf, base_len);
    pos = buf_append_lit(g_out_buf, IMIRROR_TMP_BUFFER_SIZE, pos, "\\Mirror");
    pos = buf_append_u32(g_out_buf, IMIRROR_TMP_BUFFER_SIZE, pos, table_index);
    return pos;
}

/* -------------------------------------------------------------------------
 * regcopy.c / regtool.h: Hive root classification and backup path naming
 * ------------------------------------------------------------------------- */
EXPORT uint32_t imirror_classify_hive_root(uint32_t hive_key_len) {
    /*
     * Matches regcopy.c:175-190:
     * extracts parent component of HiveName (e.g. "\Registry\Machine\System")
     * and returns HKEY_LOCAL_MACHINE_VAL, HKEY_USERS_VAL, or 0.
     */
    uint32_t last_slash = 0xFFFFFFFFu;
    uint32_t prev_slash = 0xFFFFFFFFu;
    uint32_t i;
    uint32_t seg_start;
    uint32_t seg_len;

    if (hive_key_len > IMIRROR_TMP_BUFFER_SIZE) {
        hive_key_len = IMIRROR_TMP_BUFFER_SIZE;
    }
    hive_key_len = str_len_max(g_in_buf, hive_key_len);
    for (i = 0u; i < hive_key_len; i++) {
        if (g_in_buf[i] == (uint8_t)'\\') {
            prev_slash = last_slash;
            last_slash = i;
        }
    }
    if (prev_slash == 0xFFFFFFFFu || last_slash == 0xFFFFFFFFu || last_slash <= prev_slash) {
        return 0u;
    }
    seg_start = prev_slash + 1u;
    seg_len = last_slash - seg_start;
    if (str_eq_ci_len(g_in_buf + seg_start, seg_len, "MACHINE", 7u) != 0u) {
        return HKEY_LOCAL_MACHINE_VAL;
    }
    if (str_eq_ci_len(g_in_buf + seg_start, seg_len, "USER", 4u) != 0u) {
        return HKEY_USERS_VAL;
    }
    return 0u;
}

EXPORT uint32_t imirror_format_reg_backup_path(uint32_t mirror_root_len,
                                               uint32_t hive_path_len) {
    /*
     * Reads MirrorRoot from g_in_buf[0..mirror_root_len] and
     * HivePath from g_aux_buf[0..hive_path_len].
     * Matches regcopy.c:205-245:
     *   - strips "\Device\<disk>\<partition>\" or "X:"
     *   - outputs "<MirrorRoot>\UserData\<rel>" into g_out_buf
     */
    uint32_t rel_start = 0u;
    uint32_t pos = 0u;
    if (mirror_root_len > IMIRROR_TMP_BUFFER_SIZE) {
        mirror_root_len = IMIRROR_TMP_BUFFER_SIZE;
    }
    if (hive_path_len > IMIRROR_TMP_BUFFER_SIZE) {
        hive_path_len = IMIRROR_TMP_BUFFER_SIZE;
    }
    mirror_root_len = str_len_max(g_in_buf, mirror_root_len);
    hive_path_len = str_len_max(g_aux_buf, hive_path_len);

    if (str_starts_with_ci(g_aux_buf, hive_path_len, "\\Device\\", 8u) != 0u) {
        uint32_t slashes = 0u;
        uint32_t i;
        for (i = 1u; i < hive_path_len; i++) {
            if (g_aux_buf[i] == (uint8_t)'\\') {
                slashes++;
                if (slashes == 3u) {
                    rel_start = i + 1u;
                    break;
                }
            }
        }
    } else if (hive_path_len >= 2u && g_aux_buf[1] == (uint8_t)':') {
        rel_start = 2u;
        if (rel_start < hive_path_len && g_aux_buf[rel_start] == (uint8_t)'\\') {
            rel_start++;
        }
    }

    pos = buf_append(g_out_buf, IMIRROR_TMP_BUFFER_SIZE, 0u, g_in_buf, mirror_root_len);
    pos = buf_append_lit(g_out_buf, IMIRROR_TMP_BUFFER_SIZE, pos, "\\UserData\\");
    pos = buf_append(g_out_buf, IMIRROR_TMP_BUFFER_SIZE, pos,
                     g_aux_buf + rel_start, hive_path_len - rel_start);
    return pos;
}

EXPORT uint32_t imirror_format_reg_old_name(uint32_t path_len) {
    /* Matches regcopy.c:250: appends ".old" backup suffix */
    uint32_t pos = 0u;
    if (path_len > IMIRROR_TMP_BUFFER_SIZE) {
        path_len = IMIRROR_TMP_BUFFER_SIZE;
    }
    path_len = str_len_max(g_in_buf, path_len);
    pos = buf_append(g_out_buf, IMIRROR_TMP_BUFFER_SIZE, 0u, g_in_buf, path_len);
    pos = buf_append_lit(g_out_buf, IMIRROR_TMP_BUFFER_SIZE, pos, ".old");
    return pos;
}

/* -------------------------------------------------------------------------
 * modify.c: netbootMachineFilePath formatting (#if 0 in XPSP1 reference)
 * ------------------------------------------------------------------------- */
EXPORT uint32_t imirror_format_netboot_path(uint32_t server_len,
                                            uint32_t computer_len) {
    /* Matches modify.c:130: "<Server>\Clients\<Computer>\startrom.com" */
    uint32_t pos = 0u;
    if (server_len > IMIRROR_TMP_BUFFER_SIZE) {
        server_len = IMIRROR_TMP_BUFFER_SIZE;
    }
    if (computer_len > IMIRROR_TMP_BUFFER_SIZE) {
        computer_len = IMIRROR_TMP_BUFFER_SIZE;
    }
    server_len = str_len_max(g_in_buf, server_len);
    computer_len = str_len_max(g_aux_buf, computer_len);
    pos = buf_append(g_out_buf, IMIRROR_TMP_BUFFER_SIZE, 0u, g_in_buf, server_len);
    pos = buf_append_lit(g_out_buf, IMIRROR_TMP_BUFFER_SIZE, pos, "\\Clients\\");
    pos = buf_append(g_out_buf, IMIRROR_TMP_BUFFER_SIZE, pos, g_aux_buf, computer_len);
    pos = buf_append_lit(g_out_buf, IMIRROR_TMP_BUFFER_SIZE, pos, "\\startrom.com");
    return pos;
}

/* -------------------------------------------------------------------------
 * findfile.c: IMConvertNT2Win32Error mapping for imirror NTSTATUS codes
 * ------------------------------------------------------------------------- */
EXPORT uint32_t imirror_nt_to_win32_error(uint32_t nt_status) {
    switch (nt_status) {
    case STATUS_SUCCESS:                return NO_ERROR;
    case STATUS_NOT_IMPLEMENTED:        return ERROR_INVALID_FUNCTION;
    case STATUS_INVALID_DEVICE_REQUEST: return ERROR_INVALID_FUNCTION;
    case STATUS_NO_MEMORY:              return ERROR_NOT_ENOUGH_MEMORY;
    case STATUS_INSUFFICIENT_RESOURCES: return ERROR_NOT_ENOUGH_MEMORY;
    case STATUS_ACCESS_DENIED:          return ERROR_ACCESS_DENIED;
    case STATUS_BUFFER_TOO_SMALL:       return ERROR_INSUFFICIENT_BUFFER;
    case STATUS_OBJECT_NAME_NOT_FOUND:  return ERROR_FILE_NOT_FOUND;
    case STATUS_SHARING_VIOLATION:      return ERROR_SHARING_VIOLATION;
    case STATUS_REQUEST_ABORTED:        return ERROR_REQUEST_ABORTED;
    default:                            return ERROR_GEN_FAILURE;
    }
}

/* Exported constant getter so callers can query real NT 5.1 constants */
EXPORT uint32_t imirror_get_constant(uint32_t id) {
    switch (id) {
    case 0u:  return IMIRROR_MIN_NT_BUILD;
    case 1u:  return IMIRROR_INITIAL_SD_LENGTH;
    case 2u:  return IMIRROR_INITIAL_SFN_LENGTH;
    case 3u:  return IMIRROR_DIR_ENUM_BUFFER_SIZE;
    case 4u:  return MIN_BOOT_SECTOR_BLOCK_SIZE;
    case 5u:  return IMIRROR_ATTRIBUTES_TO_REPLICATE;
    case 6u:  return IMIRROR_ATTRIBUTES_TO_IGNORE;
    case 7u:  return REG_TARGET_HIVE_REGISTRY;
    case 8u:  return HKEY_REGISTRY_ROOT_VAL;
    case 9u:  return RNDM_CONSTANT;
    case 10u: return RNDM_PRIME;
    case 11u: return COPY_ERROR_ACTION_SETSFN;
    case 12u: return IMIRROR_TODO_REBOOT_SYSTEM;
    case 13u: return IMIRROR_CURRENT_VERSION;
    default:  return 0u;
    }
}
