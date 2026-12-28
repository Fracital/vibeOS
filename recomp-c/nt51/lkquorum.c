/*
 * Standalone freestanding C->WASM port of NT 5.1 Cluster Local Quorum Resource DLL (lkquorum).
 *
 * Source references:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/resdll/lkquorum/lkquorum.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc/clusapi.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc/resapi.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc/winerror.h
 *
 * Design notes:
 *   - No heap, no libc, no 64-bit math (__multi3), no struct copy/memset builtins.
 *   - All buffers are static; byte loops copy/zero memory.
 *   - Public 8-bit parameters use uint8_t to avoid wasm32 signext mismatches from JS.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* resapi.h:42 */
#define CLRES_VERSION_V1_00 0x00000100u

/* lkquorum.c:25 */
#define LKQUORUM_MAX_RETRIES 20u

/* lkquorum.c:52 (MAX_PATH = 260) */
#define LKQUORUM_MAX_PATH 260u

/* lkquorum.c:1656 */
#define LKQUORUM_DISK_SIGNATURE 777u

/* winerror.h */
#define ERROR_SUCCESS                    0u
#define ERROR_INVALID_FUNCTION           1u
#define ERROR_NOT_ENOUGH_MEMORY          8u
#define ERROR_INVALID_DATA               13u
#define ERROR_INVALID_PARAMETER          87u
#define ERROR_INVALID_NAME               123u
#define ERROR_BAD_PATHNAME               161u
#define ERROR_MORE_DATA                  234u
#define ERROR_REVISION_MISMATCH          1306u
#define ERROR_RESOURCE_NOT_FOUND         5007u
#define ERROR_RESOURCE_PROPERTIES_STORED 5024u

/* clusapi.h:758-768 */
#define ClusterResourceStateUnknown    ((int32_t)-1)
#define ClusterResourceInherited       0u
#define ClusterResourceInitializing    1u
#define ClusterResourceOnline          2u
#define ClusterResourceOffline         3u
#define ClusterResourceFailed          4u
#define ClusterResourcePending         128u
#define ClusterResourceOnlinePending   129u
#define ClusterResourceOfflinePending  130u

/* clusapi.h:1805-1816 */
#define CLUS_RESCLASS_UNKNOWN   0u
#define CLUS_RESCLASS_STORAGE   1u
#define CLUS_RESSUBCLASS_SHARED 0x80000000u

/* clusapi.h:1821-1827 */
#define CLUS_CHAR_UNKNOWN                   0x00000000u
#define CLUS_CHAR_QUORUM                    0x00000001u
#define CLUS_CHAR_DELETE_REQUIRES_ALL_NODES 0x00000002u
#define CLUS_CHAR_LOCAL_QUORUM              0x00000004u
#define CLUS_CHAR_LOCAL_QUORUM_DEBUG        0x00000008u

/* clusapi.h:2008-2011 */
#define CLUSPROP_PIFLAG_STICKY         0x00000001u
#define CLUSPROP_PIFLAG_USABLE         0x00000004u
#define CLUSPROP_PIFLAG_DEFAULT_QUORUM 0x00000008u

/* clusapi.h:977-1017 */
#define CLUSPROP_TYPE_ENDMARK        0u
#define CLUSPROP_TYPE_LIST_VALUE     1u
#define CLUSPROP_TYPE_NAME           4u
#define CLUSPROP_TYPE_SIGNATURE      5u
#define CLUSPROP_TYPE_PARTITION_INFO 8u

#define CLUSPROP_FORMAT_UNKNOWN 0u
#define CLUSPROP_FORMAT_BINARY  1u
#define CLUSPROP_FORMAT_DWORD   2u
#define CLUSPROP_FORMAT_SZ      3u

#define CLUSPROP_SYNTAX_VALUE(type, format) (((uint32_t)(type) << 16) | (uint32_t)(format))
#define CLUSPROP_SYNTAX_ENDMARK         CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_ENDMARK, CLUSPROP_FORMAT_UNKNOWN)
#define CLUSPROP_SYNTAX_NAME            CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_NAME, CLUSPROP_FORMAT_SZ)
#define CLUSPROP_SYNTAX_LIST_VALUE_DWORD CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_LIST_VALUE, CLUSPROP_FORMAT_DWORD)
#define CLUSPROP_SYNTAX_LIST_VALUE_SZ   CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_LIST_VALUE, CLUSPROP_FORMAT_SZ)
#define CLUSPROP_SYNTAX_DISK_SIGNATURE  CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_SIGNATURE, CLUSPROP_FORMAT_DWORD)
#define CLUSPROP_SYNTAX_PARTITION_INFO  CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_PARTITION_INFO, CLUSPROP_FORMAT_BINARY)

/* clusapi.h:1053-1196 */
#define CLUS_ACCESS_ANY   0u
#define CLUS_ACCESS_READ  1u
#define CLUS_ACCESS_WRITE 2u
#define CLUS_NO_MODIFY    0u
#define CLUS_MODIFY       1u

#define CLUS_OBJECT_RESOURCE      1u
#define CLUS_OBJECT_RESOURCE_TYPE 2u

#define CLUSCTL_ACCESS_SHIFT   0u
#define CLUSCTL_FUNCTION_SHIFT 2u
#define CLCTL_MODIFY_SHIFT     22u
#define CLUSCTL_OBJECT_SHIFT   24u

#define CLCTL_EXTERNAL_CODE(fn, access, modify) \
    (((uint32_t)(access) << CLUSCTL_ACCESS_SHIFT) | \
     ((uint32_t)(fn) << CLUSCTL_FUNCTION_SHIFT) | \
     ((uint32_t)(modify) << CLCTL_MODIFY_SHIFT))

#define CLUSCTL_RESOURCE_CODE(fn)      ((CLUS_OBJECT_RESOURCE << CLUSCTL_OBJECT_SHIFT) | (fn))
#define CLUSCTL_RESOURCE_TYPE_CODE(fn) ((CLUS_OBJECT_RESOURCE_TYPE << CLUSCTL_OBJECT_SHIFT) | (fn))

#define CLCTL_UNKNOWN                           CLCTL_EXTERNAL_CODE(0, CLUS_ACCESS_ANY, CLUS_NO_MODIFY)
#define CLCTL_GET_CHARACTERISTICS               CLCTL_EXTERNAL_CODE(1, CLUS_ACCESS_READ, CLUS_NO_MODIFY)
#define CLCTL_GET_CLASS_INFO                    CLCTL_EXTERNAL_CODE(3, CLUS_ACCESS_READ, CLUS_NO_MODIFY)
#define CLCTL_ENUM_PRIVATE_PROPERTIES           CLCTL_EXTERNAL_CODE(30, CLUS_ACCESS_READ, CLUS_NO_MODIFY)
#define CLCTL_GET_PRIVATE_PROPERTIES            CLCTL_EXTERNAL_CODE(32, CLUS_ACCESS_READ, CLUS_NO_MODIFY)
#define CLCTL_SET_PRIVATE_PROPERTIES            CLCTL_EXTERNAL_CODE(33, CLUS_ACCESS_WRITE, CLUS_MODIFY)
#define CLCTL_VALIDATE_PRIVATE_PROPERTIES       CLCTL_EXTERNAL_CODE(34, CLUS_ACCESS_READ, CLUS_NO_MODIFY)
#define CLCTL_GET_PRIVATE_PROPERTY_FMTS         CLCTL_EXTERNAL_CODE(35, CLUS_ACCESS_READ, CLUS_NO_MODIFY)
#define CLCTL_GET_PRIVATE_RESOURCE_PROPERTY_FMTS CLCTL_EXTERNAL_CODE(36, CLUS_ACCESS_READ, CLUS_NO_MODIFY)
#define CLCTL_STORAGE_GET_DISK_INFO             CLCTL_EXTERNAL_CODE(100, CLUS_ACCESS_READ, CLUS_NO_MODIFY)

#define CLUSCTL_RESOURCE_UNKNOWN                      CLUSCTL_RESOURCE_CODE(CLCTL_UNKNOWN)
#define CLUSCTL_RESOURCE_GET_CHARACTERISTICS          CLUSCTL_RESOURCE_CODE(CLCTL_GET_CHARACTERISTICS)
#define CLUSCTL_RESOURCE_GET_CLASS_INFO               CLUSCTL_RESOURCE_CODE(CLCTL_GET_CLASS_INFO)
#define CLUSCTL_RESOURCE_ENUM_PRIVATE_PROPERTIES      CLUSCTL_RESOURCE_CODE(CLCTL_ENUM_PRIVATE_PROPERTIES)
#define CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTIES       CLUSCTL_RESOURCE_CODE(CLCTL_GET_PRIVATE_PROPERTIES)
#define CLUSCTL_RESOURCE_SET_PRIVATE_PROPERTIES       CLUSCTL_RESOURCE_CODE(CLCTL_SET_PRIVATE_PROPERTIES)
#define CLUSCTL_RESOURCE_VALIDATE_PRIVATE_PROPERTIES  CLUSCTL_RESOURCE_CODE(CLCTL_VALIDATE_PRIVATE_PROPERTIES)
#define CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTY_FMTS    CLUSCTL_RESOURCE_CODE(CLCTL_GET_PRIVATE_PROPERTY_FMTS)
#define CLUSCTL_RESOURCE_STORAGE_GET_DISK_INFO        CLUSCTL_RESOURCE_CODE(CLCTL_STORAGE_GET_DISK_INFO)

#define CLUSCTL_RESOURCE_TYPE_UNKNOWN                       CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_UNKNOWN)
#define CLUSCTL_RESOURCE_TYPE_GET_CHARACTERISTICS           CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_GET_CHARACTERISTICS)
#define CLUSCTL_RESOURCE_TYPE_GET_CLASS_INFO                CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_GET_CLASS_INFO)
#define CLUSCTL_RESOURCE_TYPE_ENUM_PRIVATE_PROPERTIES       CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_ENUM_PRIVATE_PROPERTIES)
#define CLUSCTL_RESOURCE_TYPE_GET_PRIVATE_RESOURCE_PROPERTY_FMTS CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_GET_PRIVATE_RESOURCE_PROPERTY_FMTS)

/* Arbitration/reservation state machine values */
#define LKQ_ARB_IDLE       0u
#define LKQ_ARB_ARBITRATED 1u
#define LKQ_ARB_RESERVED   2u
#define LKQ_ARB_LOST       3u

#define LKQ_MAX_SLOTS      8u
#define LKQ_IO_BUF_SIZE    1024u
#define LKQ_IN_BUF_SIZE    512u
#define LKQ_SYSROOT_SIZE   64u
#define LKQ_MAGIC          0x4C4B5131u /* "LKQ1" */

/* Minimal representation of LKQUORUM_PARAMS (lkquorum.c:34-37) */
typedef struct {
    uint8_t  path[LKQUORUM_MAX_PATH];
    uint32_t debug;
} lkquorum_params_t;

/* Minimal representation of LKQUORUM_RESOURCE (lkquorum.c:39-45) */
typedef struct {
    uint32_t          magic;
    uint32_t          in_use;
    uint32_t          res_id;
    uint32_t          resource_handle;
    uint32_t          state;
    lkquorum_params_t params;
    /* Arbitration/reservation state tracking */
    uint32_t          arb_state;
    uint32_t          owner_node;
    uint32_t          reserve_count;
    uint32_t          release_count;
    uint32_t          epoch;
    uint32_t          online_count;
    uint32_t          offline_count;
    uint32_t          terminate_count;
} lkquorum_resource_t;

/* Static storage */
static lkquorum_resource_t g_slots[LKQ_MAX_SLOTS];
static uint32_t g_initialized = 0u;
static uint32_t g_last_error = ERROR_SUCCESS;
static uint8_t  g_system_root[LKQ_SYSROOT_SIZE];
static uint8_t  g_io_buf[LKQ_IO_BUF_SIZE];
static uint8_t  g_in_buf[LKQ_IN_BUF_SIZE];
static uint32_t g_last_bytes_returned = 0u;

/* Static default path: LkQuorumDefaultPath = "%SystemRoot%\\cluster" (lkquorum.c:52) */
static const uint8_t k_default_path[] = "%SystemRoot%\\cluster";
static const uint8_t k_default_sysroot[] = "C:\\WINDOWS";
static const uint8_t k_param_path[] = "Path";
static const uint8_t k_param_debug[] = "Debug";
static const uint8_t k_env_sysroot[] = "%SystemRoot%";

/* Static byte helpers (avoid clang lowering loops to libc memset/memcpy) */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i = 0u;
    volatile uint8_t *p = dst;
    while (i < n) {
        p[i] = 0u;
        i++;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i = 0u;
    volatile uint8_t *d = dst;
    while (i < n) {
        d[i] = src[i];
        i++;
    }
}

static uint32_t cstr_len(const uint8_t *s, uint32_t max_n) {
    uint32_t i = 0u;
    while (i < max_n && s[i] != 0u) {
        i++;
    }
    return i;
}

static void copy_cstr(uint8_t *dst, uint32_t dst_cap, const uint8_t *src, uint32_t src_cap) {
    uint32_t i = 0u;
    if (dst_cap == 0u) {
        return;
    }
    while (i + 1u < dst_cap && i < src_cap && src[i] != 0u) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0u;
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint8_t ascii_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t ascii_is_alpha(uint8_t c) {
    uint8_t lc = ascii_lower(c);
    return (lc >= (uint8_t)'a' && lc <= (uint8_t)'z') ? 1u : 0u;
}

static uint32_t ascii_is_lower(uint8_t c) {
    return (c >= (uint8_t)'a' && c <= (uint8_t)'z') ? 1u : 0u;
}

static uint32_t ascii_ieq(const uint8_t *a, const uint8_t *b, uint32_t n) {
    uint32_t i = 0u;
    while (i < n) {
        if (ascii_lower(a[i]) != ascii_lower(b[i])) {
            return 0u;
        }
        i++;
    }
    return 1u;
}

static uint32_t ascii_ieq_cstr(const uint8_t *a, uint32_t a_max, const uint8_t *b) {
    uint32_t i = 0u;
    while (i < a_max) {
        uint8_t ca = ascii_lower(a[i]);
        uint8_t cb = ascii_lower(b[i]);
        if (ca != cb) {
            return 0u;
        }
        if (ca == 0u) {
            return 1u;
        }
        i++;
    }
    return 0u;
}

static void write_u32_le(uint8_t *buf, uint32_t off, uint32_t val) {
    buf[off + 0u] = (uint8_t)(val & 0xFFu);
    buf[off + 1u] = (uint8_t)((val >> 8) & 0xFFu);
    buf[off + 2u] = (uint8_t)((val >> 16) & 0xFFu);
    buf[off + 3u] = (uint8_t)((val >> 24) & 0xFFu);
}

static uint32_t read_u32_le(const uint8_t *buf, uint32_t off) {
    return ((uint32_t)buf[off + 0u]) |
           ((uint32_t)buf[off + 1u] << 8) |
           ((uint32_t)buf[off + 2u] << 16) |
           ((uint32_t)buf[off + 3u] << 24);
}

static uint32_t align4(uint32_t n) {
    return (n + 3u) & ~3u;
}

static lkquorum_resource_t *lookup_slot(uint32_t res_id) {
    uint32_t idx;
    if (res_id == 0u || res_id > LKQ_MAX_SLOTS) {
        return (lkquorum_resource_t *)0;
    }
    idx = res_id - 1u;
    if (g_slots[idx].in_use == 0u ||
        g_slots[idx].magic != LKQ_MAGIC ||
        g_slots[idx].res_id != res_id) {
        return (lkquorum_resource_t *)0;
    }
    return &g_slots[idx];
}

/* Validate quorum path syntax for NT 5.1 local quorum storage */
static uint32_t validate_path_buf(const uint8_t *path, uint32_t max_len) {
    uint32_t len;
    uint32_t i;
    uint32_t has_prefix = 0u;

    if (path == (const uint8_t *)0 || max_len == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    len = cstr_len(path, max_len);
    if (len == 0u) {
        return ERROR_BAD_PATHNAME;
    }
    if (len >= LKQUORUM_MAX_PATH) {
        return ERROR_INVALID_NAME;
    }

    /* Check invalid NT filename/path characters (allow ':' only at index 1 for drive letter) */
    for (i = 0u; i < len; i++) {
        uint8_t c = path[i];
        if (c < 0x20u || c == (uint8_t)'<' || c == (uint8_t)'>' ||
            c == (uint8_t)'"' || c == (uint8_t)'|' ||
            c == (uint8_t)'?' || c == (uint8_t)'*') {
            return ERROR_INVALID_NAME;
        }
        if (c == (uint8_t)':' && i != 1u) {
            return ERROR_INVALID_NAME;
        }
    }

    /* Drive-letter path: e.g. C:\cluster */
    if (len >= 3u && ascii_is_alpha(path[0]) && path[1] == (uint8_t)':' && path[2] == (uint8_t)'\\') {
        has_prefix = 1u;
    }
    /* UNC share path: e.g. \\server\share (lkquorum.c:1679) */
    if (len >= 5u && path[0] == (uint8_t)'\\' && path[1] == (uint8_t)'\\' && path[2] != (uint8_t)'\\') {
        uint32_t slash_pos = 0u;
        for (i = 3u; i < len; i++) {
            if (path[i] == (uint8_t)'\\') {
                slash_pos = i;
                break;
            }
        }
        if (slash_pos > 3u && slash_pos + 1u < len && path[slash_pos + 1u] != (uint8_t)'\\') {
            has_prefix = 1u;
        }
    }
    /* Environment-variable default prefix: %SystemRoot%\... (lkquorum.c:52) */
    if (len >= 12u && ascii_ieq(path, k_env_sysroot, 12u)) {
        if (len == 12u || path[12] == (uint8_t)'\\') {
            has_prefix = 1u;
        }
    }

    if (has_prefix == 0u) {
        return ERROR_BAD_PATHNAME;
    }
    return ERROR_SUCCESS;
}

/* Expand %SystemRoot% prefix into dst (matches ClRtlExpandEnvironmentStrings usage in lkquorum.c:1663) */
static uint32_t expand_path(const uint8_t *src, uint8_t *dst, uint32_t dst_cap) {
    uint32_t src_len = cstr_len(src, LKQUORUM_MAX_PATH);
    uint32_t out = 0u;
    uint32_t i = 0u;

    if (src_len >= 12u && ascii_ieq(src, k_env_sysroot, 12u) &&
        (src_len == 12u || src[12] == (uint8_t)'\\')) {
        uint32_t sr_len = cstr_len(g_system_root, LKQ_SYSROOT_SIZE);
        uint32_t j = 0u;
        while (j < sr_len && out + 1u < dst_cap) {
            dst[out++] = g_system_root[j++];
        }
        i = 12u;
    }

    while (i < src_len && out + 1u < dst_cap) {
        dst[out++] = src[i++];
    }
    dst[out] = 0u;
    return out;
}

/*
 * Format property enumeration buffer (ResUtilEnumProperties equivalent):
 * writes null-terminated ASCII names ("Path\0Debug\0\0").
 */
static uint32_t enum_private_properties(uint8_t *out, uint32_t out_size, uint32_t *bytes_returned) {
    uint32_t p_len = 5u; /* "Path\0" */
    uint32_t d_len = 6u; /* "Debug\0" */
    uint32_t total = p_len + d_len + 1u;

    *bytes_returned = total;
    if (out_size < total) {
        return ERROR_MORE_DATA;
    }
    copy_bytes(out, k_param_path, p_len);
    copy_bytes(out + p_len, k_param_debug, d_len);
    out[p_len + d_len] = 0u;
    return ERROR_SUCCESS;
}

/*
 * Format property formats buffer (ResUtilGetPropertyFormats equivalent):
 * pairs of (name_syntax, name_len, name, fmt_dword) + endmark.
 */
static uint32_t get_private_property_fmts(uint8_t *out, uint32_t out_size, uint32_t *bytes_returned) {
    uint32_t path_aligned = align4(5u);
    uint32_t debug_aligned = align4(6u);
    uint32_t total = 4u + (8u + path_aligned + 4u) + (8u + debug_aligned + 4u) + 4u;
    uint32_t off = 0u;

    *bytes_returned = total;
    if (out_size < total) {
        return ERROR_MORE_DATA;
    }
    zero_bytes(out, total);
    write_u32_le(out, off, 2u); off += 4u; /* property count */

    /* Path: CLUSPROP_FORMAT_SZ */
    write_u32_le(out, off, CLUSPROP_SYNTAX_NAME); off += 4u;
    write_u32_le(out, off, 5u); off += 4u;
    copy_bytes(out + off, k_param_path, 5u); off += path_aligned;
    write_u32_le(out, off, CLUSPROP_FORMAT_SZ); off += 4u;

    /* Debug: CLUSPROP_FORMAT_DWORD */
    write_u32_le(out, off, CLUSPROP_SYNTAX_NAME); off += 4u;
    write_u32_le(out, off, 6u); off += 4u;
    copy_bytes(out + off, k_param_debug, 6u); off += debug_aligned;
    write_u32_le(out, off, CLUSPROP_FORMAT_DWORD); off += 4u;

    write_u32_le(out, off, CLUSPROP_SYNTAX_ENDMARK);
    return ERROR_SUCCESS;
}

/*
 * Serialize LKQUORUM_PARAMS into a simplified cluster property list:
 * [u32 count=2]
 *   [CLUSPROP_SYNTAX_NAME][u32 len][name padded to 4][CLUSPROP_SYNTAX_LIST_VALUE_*][u32 len][value padded to 4]
 * [CLUSPROP_SYNTAX_ENDMARK]
 */
static uint32_t get_private_properties(const lkquorum_resource_t *res,
                                       uint8_t *out, uint32_t out_size,
                                       uint32_t *bytes_returned) {
    uint32_t path_len = cstr_len(res->params.path, LKQUORUM_MAX_PATH) + 1u;
    uint32_t path_val_aligned = align4(path_len);
    uint32_t p_name_aligned = align4(5u);
    uint32_t d_name_aligned = align4(6u);
    uint32_t total = 4u
                   + (8u + p_name_aligned + 8u + path_val_aligned)
                   + (8u + d_name_aligned + 8u + 4u)
                   + 4u;
    uint32_t off = 0u;

    *bytes_returned = total;
    if (out_size < total) {
        return ERROR_MORE_DATA;
    }
    zero_bytes(out, total);
    write_u32_le(out, off, 2u); off += 4u;

    /* Path */
    write_u32_le(out, off, CLUSPROP_SYNTAX_NAME); off += 4u;
    write_u32_le(out, off, 5u); off += 4u;
    copy_bytes(out + off, k_param_path, 5u); off += p_name_aligned;
    write_u32_le(out, off, CLUSPROP_SYNTAX_LIST_VALUE_SZ); off += 4u;
    write_u32_le(out, off, path_len); off += 4u;
    copy_bytes(out + off, res->params.path, path_len); off += path_val_aligned;

    /* Debug */
    write_u32_le(out, off, CLUSPROP_SYNTAX_NAME); off += 4u;
    write_u32_le(out, off, 6u); off += 4u;
    copy_bytes(out + off, k_param_debug, 6u); off += d_name_aligned;
    write_u32_le(out, off, CLUSPROP_SYNTAX_LIST_VALUE_DWORD); off += 4u;
    write_u32_le(out, off, 4u); off += 4u;
    write_u32_le(out, off, res->params.debug); off += 4u;

    write_u32_le(out, off, CLUSPROP_SYNTAX_ENDMARK);
    return ERROR_SUCCESS;
}

/*
 * Parse and validate a property list buffer (lkquorum.c:1428-1505).
 * When apply != 0, writes validated values into res->params.
 */
static uint32_t parse_private_properties(lkquorum_resource_t *res,
                                         const uint8_t *in, uint32_t in_size,
                                         uint32_t apply) {
    uint32_t count;
    uint32_t off = 4u;
    uint32_t i;
    uint8_t  pending_path[LKQUORUM_MAX_PATH];
    uint32_t has_path = 0u;
    uint32_t pending_debug = res->params.debug;
    uint32_t has_debug = 0u;

    if (in == (const uint8_t *)0 || in_size < 4u) {
        return ERROR_INVALID_DATA;
    }
    count = read_u32_le(in, 0u);
    if (count > 16u) {
        return ERROR_INVALID_DATA;
    }

    zero_bytes(pending_path, LKQUORUM_MAX_PATH);

    for (i = 0u; i < count; i++) {
        uint32_t name_syntax, name_len, name_aligned, val_syntax, val_len, val_aligned;
        const uint8_t *name_ptr;
        const uint8_t *val_ptr;

        if (off + 8u > in_size) {
            return ERROR_INVALID_DATA;
        }
        name_syntax = read_u32_le(in, off); off += 4u;
        name_len = read_u32_le(in, off); off += 4u;
        if (name_syntax != CLUSPROP_SYNTAX_NAME || name_len == 0u || name_len > 128u) {
            return ERROR_INVALID_DATA;
        }
        name_aligned = align4(name_len);
        if (off + name_aligned + 8u > in_size) {
            return ERROR_INVALID_DATA;
        }
        name_ptr = in + off;
        off += name_aligned;

        val_syntax = read_u32_le(in, off); off += 4u;
        val_len = read_u32_le(in, off); off += 4u;
        val_aligned = align4(val_len);
        if (val_len > LKQUORUM_MAX_PATH || off + val_aligned > in_size) {
            return ERROR_INVALID_DATA;
        }
        val_ptr = in + off;
        off += val_aligned;

        if (ascii_ieq_cstr(name_ptr, name_len, k_param_path)) {
            uint32_t path_status;
            if (val_syntax != CLUSPROP_SYNTAX_LIST_VALUE_SZ || val_len == 0u) {
                return ERROR_INVALID_PARAMETER;
            }
            copy_cstr(pending_path, LKQUORUM_MAX_PATH, val_ptr, val_len);
            path_status = validate_path_buf(pending_path, LKQUORUM_MAX_PATH);
            if (path_status != ERROR_SUCCESS) {
                return path_status;
            }
            has_path = 1u;
        } else if (ascii_ieq_cstr(name_ptr, name_len, k_param_debug)) {
            uint32_t dbg_val;
            if (val_syntax != CLUSPROP_SYNTAX_LIST_VALUE_DWORD || val_len < 4u) {
                return ERROR_INVALID_PARAMETER;
            }
            dbg_val = read_u32_le(val_ptr, 0u);
            /* lkquorum.c:62 min=0, max=1 for Debug property */
            if (dbg_val > 1u) {
                return ERROR_INVALID_PARAMETER;
            }
            pending_debug = dbg_val;
            has_debug = 1u;
        }
        /* Unknown properties are accepted, matching ResUtilVerifyPropertyTable(..., TRUE, ...) */
    }

    if (apply != 0u) {
        if (has_path != 0u) {
            copy_cstr(res->params.path, LKQUORUM_MAX_PATH, pending_path, LKQUORUM_MAX_PATH);
        }
        if (has_debug != 0u) {
            res->params.debug = pending_debug;
        }
        if (res->state == ClusterResourceOnline || res->state == ClusterResourceOnlinePending) {
            return ERROR_RESOURCE_PROPERTIES_STORED;
        }
    }
    return ERROR_SUCCESS;
}

/*
 * Build disk info buffer for CLUSCTL_RESOURCE_STORAGE_GET_DISK_INFO (lkquorum.c:1605-1752).
 * Layout:
 *   [CLUSPROP_SYNTAX_DISK_SIGNATURE][cbLength=4][dw=777]
 *   [CLUSPROP_SYNTAX_PARTITION_INFO][cbLength=12 + LKQUORUM_MAX_PATH]
 *     [dwFlags][drive_letter_upper][reserved_u16][serial=0][szDeviceName (LKQUORUM_MAX_PATH)]
 *   [CLUSPROP_SYNTAX_ENDMARK]
 */
static uint32_t get_disk_info(const lkquorum_resource_t *res,
                              uint8_t *out, uint32_t out_size,
                              uint32_t *bytes_returned) {
    uint8_t expanded[LKQUORUM_MAX_PATH];
    uint32_t exp_len;
    uint8_t drive_ch;
    uint32_t flags = 0u;
    uint32_t pi_payload = 12u + LKQUORUM_MAX_PATH;
    uint32_t total = 12u + (8u + pi_payload) + 4u;
    uint32_t off = 0u;

    *bytes_returned = total;
    if (out_size < total) {
        return ERROR_MORE_DATA;
    }

    zero_bytes(expanded, LKQUORUM_MAX_PATH);
    exp_len = expand_path(res->params.path, expanded, LKQUORUM_MAX_PATH);

    /* Extract drive letter or fall back to SystemDrive (lkquorum.c:1671-1690) */
    if (exp_len > 2u && expanded[1] == (uint8_t)':' && ascii_is_alpha(expanded[0])) {
        drive_ch = expanded[0];
    } else {
        drive_ch = g_system_root[0];
    }

    /* lkquorum.c:1703-1709: STICKY only when drive letter was not lowercase */
    if (ascii_is_lower(drive_ch) != 0u) {
        drive_ch = ascii_upper(drive_ch);
    } else {
        flags |= CLUSPROP_PIFLAG_STICKY;
    }
    flags |= CLUSPROP_PIFLAG_USABLE;
    flags |= CLUSPROP_PIFLAG_DEFAULT_QUORUM;

    /* lkquorum.c:1730-1734: strip trailing backslash from szDeviceName */
    if (exp_len > 0u && expanded[exp_len - 1u] == (uint8_t)'\\') {
        expanded[exp_len - 1u] = 0u;
    }

    zero_bytes(out, total);
    /* Disk signature DWORD */
    write_u32_le(out, off, CLUSPROP_SYNTAX_DISK_SIGNATURE); off += 4u;
    write_u32_le(out, off, 4u); off += 4u;
    write_u32_le(out, off, LKQUORUM_DISK_SIGNATURE); off += 4u;

    /* Partition info */
    write_u32_le(out, off, CLUSPROP_SYNTAX_PARTITION_INFO); off += 4u;
    write_u32_le(out, off, pi_payload); off += 4u;
    write_u32_le(out, off, flags); off += 4u;
    out[off] = drive_ch;
    off += 4u;
    write_u32_le(out, off, 0u); off += 4u; /* serial number */
    copy_bytes(out + off, expanded, LKQUORUM_MAX_PATH); off += LKQUORUM_MAX_PATH;

    /* Endmark */
    write_u32_le(out, off, CLUSPROP_SYNTAX_ENDMARK);
    return ERROR_SUCCESS;
}

/* ==================== Exported API ==================== */

WASM_EXPORT void lkquorum_init(void) {
    uint32_t i;
    for (i = 0u; i < LKQ_MAX_SLOTS; i++) {
        zero_bytes((uint8_t *)&g_slots[i], (uint32_t)sizeof(lkquorum_resource_t));
    }
    zero_bytes(g_io_buf, LKQ_IO_BUF_SIZE);
    zero_bytes(g_in_buf, LKQ_IN_BUF_SIZE);
    zero_bytes(g_system_root, LKQ_SYSROOT_SIZE);
    copy_cstr(g_system_root, LKQ_SYSROOT_SIZE, k_default_sysroot, (uint32_t)sizeof(k_default_sysroot));
    g_last_error = ERROR_SUCCESS;
    g_last_bytes_returned = 0u;
    g_initialized = 1u;
}

/* Startup version check (lkquorum.c:231-318) */
WASM_EXPORT uint32_t lkquorum_startup_check(uint32_t min_version, uint32_t max_version) {
    if (g_initialized == 0u) {
        lkquorum_init();
    }
    if (min_version > CLRES_VERSION_V1_00 || max_version < CLRES_VERSION_V1_00) {
        g_last_error = ERROR_REVISION_MISMATCH;
        return ERROR_REVISION_MISMATCH;
    }
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* LkQuorumOpen (lkquorum.c:325-445) */
WASM_EXPORT uint32_t lkquorum_open(uint32_t resource_handle) {
    uint32_t i;
    if (g_initialized == 0u) {
        lkquorum_init();
    }
    for (i = 0u; i < LKQ_MAX_SLOTS; i++) {
        if (g_slots[i].in_use == 0u) {
            lkquorum_resource_t *res = &g_slots[i];
            zero_bytes((uint8_t *)res, (uint32_t)sizeof(lkquorum_resource_t));
            res->magic = LKQ_MAGIC;
            res->in_use = 1u;
            res->res_id = i + 1u;
            res->resource_handle = resource_handle;
            res->state = ClusterResourceOffline;
            copy_cstr(res->params.path, LKQUORUM_MAX_PATH,
                      k_default_path, (uint32_t)sizeof(k_default_path));
            res->params.debug = 0u;
            res->arb_state = LKQ_ARB_IDLE;
            res->owner_node = 0u;
            g_last_error = ERROR_SUCCESS;
            return res->res_id;
        }
    }
    g_last_error = ERROR_NOT_ENOUGH_MEMORY;
    return 0u;
}

/* LkQuorumClose (lkquorum.c:450-516) */
WASM_EXPORT void lkquorum_close(uint32_t res_id) {
    lkquorum_resource_t *res = lookup_slot(res_id);
    if (res == (lkquorum_resource_t *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return;
    }
    zero_bytes((uint8_t *)res, (uint32_t)sizeof(lkquorum_resource_t));
    g_last_error = ERROR_SUCCESS;
}

/* LkQuorumOnline (lkquorum.c:521-606) */
WASM_EXPORT uint32_t lkquorum_online(uint32_t res_id) {
    lkquorum_resource_t *res = lookup_slot(res_id);
    uint32_t status;
    if (res == (lkquorum_resource_t *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    status = validate_path_buf(res->params.path, LKQUORUM_MAX_PATH);
    if (status != ERROR_SUCCESS) {
        g_last_error = status;
        return status;
    }
    res->state = ClusterResourceOnline;
    res->online_count++;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* LkQuorumOffline (lkquorum.c:611-687) */
WASM_EXPORT uint32_t lkquorum_offline(uint32_t res_id) {
    lkquorum_resource_t *res = lookup_slot(res_id);
    if (res == (lkquorum_resource_t *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    res->state = ClusterResourceOffline;
    res->offline_count++;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* LkQuorumTerminate / LkQuorumDoTerminate (lkquorum.c:692-811) */
WASM_EXPORT void lkquorum_terminate(uint32_t res_id) {
    lkquorum_resource_t *res = lookup_slot(res_id);
    if (res == (lkquorum_resource_t *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return;
    }
    res->state = ClusterResourceOffline;
    res->terminate_count++;
    g_last_error = ERROR_SUCCESS;
}

/* LkQuorumLooksAlive (lkquorum.c:816-883) */
WASM_EXPORT uint32_t lkquorum_looks_alive(uint32_t res_id) {
    lkquorum_resource_t *res = lookup_slot(res_id);
    if (res == (lkquorum_resource_t *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return 0u;
    }
    /* LkQuorumCheckIsAlive returns TRUE for valid resource entries (lkquorum.c:962) */
    g_last_error = ERROR_SUCCESS;
    return 1u;
}

/* LkQuorumIsAlive (lkquorum.c:888-968) */
WASM_EXPORT uint32_t lkquorum_is_alive(uint32_t res_id) {
    lkquorum_resource_t *res = lookup_slot(res_id);
    if (res == (lkquorum_resource_t *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return 0u;
    }
    g_last_error = ERROR_SUCCESS;
    return 1u;
}

/* LkQuorumArbitrate (lkquorum.c:1554-1575) with deterministic state machine */
WASM_EXPORT uint32_t lkquorum_arbitrate(uint32_t res_id, uint32_t node_id) {
    lkquorum_resource_t *res = lookup_slot(res_id);
    if (res == (lkquorum_resource_t *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (node_id == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    res->owner_node = node_id;
    res->arb_state = LKQ_ARB_ARBITRATED;
    res->epoch++;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* Periodic reservation transition (lkquorum.c:1563 comment: keep reservations on disk) */
WASM_EXPORT uint32_t lkquorum_reserve(uint32_t res_id, uint32_t node_id) {
    lkquorum_resource_t *res = lookup_slot(res_id);
    if (res == (lkquorum_resource_t *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if ((res->arb_state != LKQ_ARB_ARBITRATED && res->arb_state != LKQ_ARB_RESERVED) ||
        res->owner_node != node_id) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    res->arb_state = LKQ_ARB_RESERVED;
    res->reserve_count++;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* LkQuorumRelease (lkquorum.c:1579-1601) */
WASM_EXPORT uint32_t lkquorum_release(uint32_t res_id, uint32_t node_id) {
    lkquorum_resource_t *res = lookup_slot(res_id);
    if (res == (lkquorum_resource_t *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (res->arb_state == LKQ_ARB_ARBITRATED || res->arb_state == LKQ_ARB_RESERVED) {
        if (node_id != 0u && res->owner_node != node_id) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return ERROR_INVALID_PARAMETER;
        }
    }
    res->arb_state = LKQ_ARB_IDLE;
    res->owner_node = 0u;
    res->release_count++;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* Simulate LostQuorumResource notification */
WASM_EXPORT uint32_t lkquorum_lose_quorum(uint32_t res_id) {
    lkquorum_resource_t *res = lookup_slot(res_id);
    if (res == (lkquorum_resource_t *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    res->arb_state = LKQ_ARB_LOST;
    res->owner_node = 0u;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* Direct property helpers using static buffers */
WASM_EXPORT uint32_t lkquorum_validate_path(uint32_t len) {
    if (len > LKQ_IN_BUF_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    if (len < LKQ_IN_BUF_SIZE) {
        g_in_buf[len] = 0u;
    }
    return validate_path_buf(g_in_buf, len + (len < LKQ_IN_BUF_SIZE ? 1u : 0u));
}

WASM_EXPORT uint32_t lkquorum_set_path(uint32_t res_id, uint32_t len) {
    lkquorum_resource_t *res = lookup_slot(res_id);
    uint32_t status;
    if (res == (lkquorum_resource_t *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (len >= LKQUORUM_MAX_PATH || len >= LKQ_IN_BUF_SIZE) {
        g_last_error = ERROR_INVALID_NAME;
        return ERROR_INVALID_NAME;
    }
    g_in_buf[len] = 0u;
    status = validate_path_buf(g_in_buf, len + 1u);
    if (status != ERROR_SUCCESS) {
        g_last_error = status;
        return status;
    }
    copy_cstr(res->params.path, LKQUORUM_MAX_PATH, g_in_buf, len + 1u);
    if (res->state == ClusterResourceOnline || res->state == ClusterResourceOnlinePending) {
        g_last_error = ERROR_RESOURCE_PROPERTIES_STORED;
        return ERROR_RESOURCE_PROPERTIES_STORED;
    }
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t lkquorum_get_path(uint32_t res_id) {
    lkquorum_resource_t *res = lookup_slot(res_id);
    uint32_t len;
    if (res == (lkquorum_resource_t *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return 0u;
    }
    len = cstr_len(res->params.path, LKQUORUM_MAX_PATH);
    copy_bytes(g_io_buf, res->params.path, len);
    g_io_buf[len] = 0u;
    g_last_bytes_returned = len;
    g_last_error = ERROR_SUCCESS;
    return len;
}

WASM_EXPORT uint32_t lkquorum_set_debug(uint32_t res_id, uint32_t debug_flag) {
    lkquorum_resource_t *res = lookup_slot(res_id);
    if (res == (lkquorum_resource_t *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (debug_flag > 1u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    res->params.debug = debug_flag;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t lkquorum_get_debug(uint32_t res_id) {
    lkquorum_resource_t *res = lookup_slot(res_id);
    if (res == (lkquorum_resource_t *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return 0u;
    }
    return res->params.debug;
}

WASM_EXPORT uint32_t lkquorum_set_system_root(uint32_t len) {
    if (g_initialized == 0u) {
        lkquorum_init();
    }
    if (len < 3u || len >= LKQ_SYSROOT_SIZE || len >= LKQ_IN_BUF_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    g_in_buf[len] = 0u;
    if (!ascii_is_alpha(g_in_buf[0]) || g_in_buf[1] != (uint8_t)':' || g_in_buf[2] != (uint8_t)'\\') {
        return ERROR_BAD_PATHNAME;
    }
    copy_cstr(g_system_root, LKQ_SYSROOT_SIZE, g_in_buf, len + 1u);
    return ERROR_SUCCESS;
}

/* LkQuorumResourceControl (lkquorum.c:973-1140) */
WASM_EXPORT uint32_t lkquorum_resource_control(uint32_t res_id, uint32_t control_code,
                                               uint32_t in_size, uint32_t out_size) {
    lkquorum_resource_t *res = lookup_slot(res_id);
    uint32_t status = ERROR_SUCCESS;
    uint32_t bytes_returned = 0u;

    if (out_size > LKQ_IO_BUF_SIZE) {
        out_size = LKQ_IO_BUF_SIZE;
    }
    if (in_size > LKQ_IN_BUF_SIZE) {
        in_size = LKQ_IN_BUF_SIZE;
    }
    if (res == (lkquorum_resource_t *)0) {
        g_last_bytes_returned = 0u;
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }

    switch (control_code) {
    case CLUSCTL_RESOURCE_UNKNOWN:
        bytes_returned = 0u;
        status = ERROR_SUCCESS;
        break;

    case CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTY_FMTS:
        status = get_private_property_fmts(g_io_buf, out_size, &bytes_returned);
        break;

    case CLUSCTL_RESOURCE_GET_CHARACTERISTICS:
        bytes_returned = 4u;
        if (out_size < 4u) {
            status = ERROR_MORE_DATA;
        } else {
            uint32_t chars = CLUS_CHAR_QUORUM | CLUS_CHAR_LOCAL_QUORUM |
                ((res->params.debug == 1u) ? CLUS_CHAR_LOCAL_QUORUM_DEBUG : 0u);
            write_u32_le(g_io_buf, 0u, chars);
            status = ERROR_SUCCESS;
        }
        break;

    case CLUSCTL_RESOURCE_GET_CLASS_INFO:
        bytes_returned = 8u;
        if (out_size < 8u) {
            status = ERROR_MORE_DATA;
        } else {
            write_u32_le(g_io_buf, 0u, CLUS_RESCLASS_STORAGE);
            write_u32_le(g_io_buf, 4u, CLUS_RESSUBCLASS_SHARED);
            status = ERROR_SUCCESS;
        }
        break;

    case CLUSCTL_RESOURCE_STORAGE_GET_DISK_INFO:
        status = get_disk_info(res, g_io_buf, out_size, &bytes_returned);
        break;

    case CLUSCTL_RESOURCE_ENUM_PRIVATE_PROPERTIES:
        status = enum_private_properties(g_io_buf, out_size, &bytes_returned);
        break;

    case CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTIES:
        status = get_private_properties(res, g_io_buf, out_size, &bytes_returned);
        break;

    case CLUSCTL_RESOURCE_VALIDATE_PRIVATE_PROPERTIES:
        status = parse_private_properties(res, g_in_buf, in_size, 0u);
        break;

    case CLUSCTL_RESOURCE_SET_PRIVATE_PROPERTIES:
        status = parse_private_properties(res, g_in_buf, in_size, 1u);
        break;

    default:
        status = ERROR_INVALID_FUNCTION;
        break;
    }

    g_last_bytes_returned = bytes_returned;
    g_last_error = status;
    return status;
}

/* LkQuorumResourceTypeControl (lkquorum.c:1145-1255) */
WASM_EXPORT uint32_t lkquorum_resource_type_control(uint32_t control_code, uint32_t out_size) {
    uint32_t status = ERROR_SUCCESS;
    uint32_t bytes_returned = 0u;

    if (out_size > LKQ_IO_BUF_SIZE) {
        out_size = LKQ_IO_BUF_SIZE;
    }

    switch (control_code) {
    case CLUSCTL_RESOURCE_TYPE_UNKNOWN:
        bytes_returned = 0u;
        status = ERROR_SUCCESS;
        break;

    case CLUSCTL_RESOURCE_TYPE_GET_PRIVATE_RESOURCE_PROPERTY_FMTS:
        status = get_private_property_fmts(g_io_buf, out_size, &bytes_returned);
        break;

    case CLUSCTL_RESOURCE_TYPE_ENUM_PRIVATE_PROPERTIES:
        status = enum_private_properties(g_io_buf, out_size, &bytes_returned);
        break;

    case CLUSCTL_RESOURCE_TYPE_GET_CHARACTERISTICS:
        bytes_returned = 4u;
        if (out_size < 4u) {
            status = ERROR_MORE_DATA;
        } else {
            write_u32_le(g_io_buf, 0u, CLUS_CHAR_QUORUM | CLUS_CHAR_LOCAL_QUORUM);
            status = ERROR_SUCCESS;
        }
        break;

    case CLUSCTL_RESOURCE_TYPE_GET_CLASS_INFO:
        bytes_returned = 8u;
        if (out_size < 8u) {
            status = ERROR_MORE_DATA;
        } else {
            write_u32_le(g_io_buf, 0u, CLUS_RESCLASS_STORAGE);
            write_u32_le(g_io_buf, 4u, CLUS_RESSUBCLASS_SHARED);
            status = ERROR_SUCCESS;
        }
        break;

    default:
        status = ERROR_INVALID_FUNCTION;
        break;
    }

    g_last_bytes_returned = bytes_returned;
    g_last_error = status;
    return status;
}

/* State and buffer accessors */
WASM_EXPORT uint32_t lkquorum_get_state(uint32_t res_id) {
    lkquorum_resource_t *res = lookup_slot(res_id);
    if (res == (lkquorum_resource_t *)0) {
        return (uint32_t)ClusterResourceStateUnknown;
    }
    return res->state;
}

WASM_EXPORT uint32_t lkquorum_get_characteristics(uint32_t res_id) {
    lkquorum_resource_t *res = lookup_slot(res_id);
    if (res == (lkquorum_resource_t *)0) {
        return 0u;
    }
    return CLUS_CHAR_QUORUM | CLUS_CHAR_LOCAL_QUORUM |
           ((res->params.debug == 1u) ? CLUS_CHAR_LOCAL_QUORUM_DEBUG : 0u);
}

WASM_EXPORT uint32_t lkquorum_get_arb_state(uint32_t res_id) {
    lkquorum_resource_t *res = lookup_slot(res_id);
    return (res != (lkquorum_resource_t *)0) ? res->arb_state : 0u;
}

WASM_EXPORT uint32_t lkquorum_get_owner_node(uint32_t res_id) {
    lkquorum_resource_t *res = lookup_slot(res_id);
    return (res != (lkquorum_resource_t *)0) ? res->owner_node : 0u;
}

WASM_EXPORT uint32_t lkquorum_get_reserve_count(uint32_t res_id) {
    lkquorum_resource_t *res = lookup_slot(res_id);
    return (res != (lkquorum_resource_t *)0) ? res->reserve_count : 0u;
}

WASM_EXPORT uint32_t lkquorum_get_release_count(uint32_t res_id) {
    lkquorum_resource_t *res = lookup_slot(res_id);
    return (res != (lkquorum_resource_t *)0) ? res->release_count : 0u;
}

WASM_EXPORT uint32_t lkquorum_get_epoch(uint32_t res_id) {
    lkquorum_resource_t *res = lookup_slot(res_id);
    return (res != (lkquorum_resource_t *)0) ? res->epoch : 0u;
}

WASM_EXPORT uint32_t lkquorum_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT uint32_t lkquorum_get_last_bytes_returned(void) {
    return g_last_bytes_returned;
}

WASM_EXPORT uint32_t lkquorum_get_max_retries(void) {
    return LKQUORUM_MAX_RETRIES;
}

WASM_EXPORT uint32_t lkquorum_get_io_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_io_buf;
}

WASM_EXPORT uint32_t lkquorum_get_io_buf_size(void) {
    return LKQ_IO_BUF_SIZE;
}

WASM_EXPORT uint32_t lkquorum_get_in_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_in_buf;
}

WASM_EXPORT uint32_t lkquorum_get_in_buf_size(void) {
    return LKQ_IN_BUF_SIZE;
}
