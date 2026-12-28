/*
 * Modern Windows nlaapi.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Windows SDK mswsock.h:
 *       NLA_BLOB, NLA_BLOB_DATA_TYPE (NLA_RAW_DATA, NLA_INTERFACE,
 *       NLA_802_1X_LOCATION, NLA_CONNECTIVITY, NLA_ICS),
 *       NLA_CONNECTIVITY_TYPE (NLA_NETWORK_AD_HOC, NLA_NETWORK_MANAGED,
 *       NLA_NETWORK_UNMANAGED, NLA_NETWORK_UNKNOWN),
 *       NLA_INTERNET (NLA_INTERNET_UNKNOWN, NLA_INTERNET_NO,
 *       NLA_INTERNET_YES), NLA_SERVICE_CLASS_GUID
 *       {6642243A-3BA8-4AA6-BAA5-2E0BD71FDD83}.
 *   - Windows SDK winsock2.h:
 *       NS_NLA (15), LUP_* lookup flags, SOCKET_ERROR (-1),
 *       WSALookupServiceBegin / Next / End semantics, WSA* error codes.
 *   - Windows SDK winerror.h:
 *       NO_ERROR (0), WSA_INVALID_HANDLE (6), WSA_NOT_ENOUGH_MEMORY (8),
 *       WSA_INVALID_PARAMETER (87), WSAEFAULT (10014), WSAEINVAL (10022),
 *       WSAEOPNOTSUPP (10045), WSAENOBUFS (10055), WSASERVICE_NOT_FOUND (10108),
 *       WSA_E_NO_MORE (10110), WSANO_DATA (11004).
 *
 * Notes on standalone behavior:
 *   - No kernel/network stack exists in standalone wasm32, so the module
 *     maintains static network and query pools populated via
 *     nla_network_register / nla_network_update_blob.
 *   - All multi-byte reads and writes are unaligned little-endian and
 *     strictly bounds-checked against caller buffer sizes.
 *   - Static pools only. Zero imports. Zero warnings. Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Win32 / Winsock base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef int32_t  INT;
typedef uint32_t UINT;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error codes (winerror.h / winsock2.h) ---- */

#define NO_ERROR                ((DWORD)0u)
#define SOCKET_ERROR            ((INT)-1)
#define WSA_INVALID_HANDLE      ((DWORD)6u)
#define WSA_NOT_ENOUGH_MEMORY   ((DWORD)8u)
#define WSA_INVALID_PARAMETER   ((DWORD)87u)
#define WSAEFAULT               ((DWORD)10014u)
#define WSAEINVAL               ((DWORD)10022u)
#define WSAEOPNOTSUPP           ((DWORD)10045u)
#define WSAENOBUFS              ((DWORD)10055u)
#define WSASERVICE_NOT_FOUND    ((DWORD)10108u)
#define WSA_E_NO_MORE           ((DWORD)10110u)
#define WSANO_DATA              ((DWORD)11004u)

/* ---- Winsock namespace and lookup flags (winsock2.h) ---- */

#define NS_NLA                  ((DWORD)15u)

#define LUP_DEEP                ((DWORD)0x0001u)
#define LUP_CONTAINERS          ((DWORD)0x0002u)
#define LUP_NOCONTAINERS        ((DWORD)0x0004u)
#define LUP_NEAREST             ((DWORD)0x0008u)
#define LUP_RETURN_NAME         ((DWORD)0x0010u)
#define LUP_RETURN_TYPE         ((DWORD)0x0020u)
#define LUP_RETURN_VERSION      ((DWORD)0x0040u)
#define LUP_RETURN_COMMENT      ((DWORD)0x0080u)
#define LUP_RETURN_ADDR         ((DWORD)0x0100u)
#define LUP_RETURN_BLOB         ((DWORD)0x0200u)
#define LUP_RETURN_ALIASES      ((DWORD)0x0400u)
#define LUP_RETURN_QUERY_STRING ((DWORD)0x0800u)
#define LUP_RETURN_ALL          ((DWORD)0x0FF0u)
#define LUP_FLUSHCACHE          ((DWORD)0x1000u)
#define LUP_FLUSHPREVIOUS       ((DWORD)0x2000u)
#define LUP_RES_SERVICE         ((DWORD)0x8000u)

/* ---- NLA enums (mswsock.h) ---- */

#define NLA_RAW_DATA            ((DWORD)0u)
#define NLA_INTERFACE           ((DWORD)1u)
#define NLA_802_1X_LOCATION     ((DWORD)2u)
#define NLA_CONNECTIVITY        ((DWORD)3u)
#define NLA_ICS                 ((DWORD)4u)

#define NLA_NETWORK_AD_HOC      ((DWORD)0u)
#define NLA_NETWORK_MANAGED     ((DWORD)1u)
#define NLA_NETWORK_UNMANAGED   ((DWORD)2u)
#define NLA_NETWORK_UNKNOWN     ((DWORD)3u)

#define NLA_INTERNET_UNKNOWN    ((DWORD)0u)
#define NLA_INTERNET_NO         ((DWORD)1u)
#define NLA_INTERNET_YES        ((DWORD)2u)

#define NLA_FILTER_ANY          ((DWORD)0xFFFFFFFFu)

/* ---- NLA_BLOB wire layout constants (mswsock.h, ILP32) ---- */

#define NLA_BLOB_HEADER_SIZE        ((DWORD)12u)
#define NLA_INTERFACE_FIXED_SIZE    ((DWORD)8u)   /* dwType + dwSpeed */
#define NLA_CONNECTIVITY_SIZE       ((DWORD)8u)   /* type + internet */
#define NLA_ICS_NAME_WCHARS         ((DWORD)256u)
#define NLA_ICS_NAME_BYTES          (NLA_ICS_NAME_WCHARS * 2u)
#define NLA_ICS_FIXED_SIZE          ((DWORD)12u)  /* speed + type + state */
#define NLA_ICS_PAYLOAD_SIZE        (NLA_ICS_FIXED_SIZE + 2u * NLA_ICS_NAME_BYTES) /* 1036 */

/* ---- Static pool capacities ---- */

#define NLA_MAX_NETWORKS        16u
#define NLA_MAX_QUERIES         16u
#define NLA_MAX_NAME_WCHARS     64u
#define NLA_MAX_COMMENT_WCHARS  128u
#define NLA_MAX_BLOB_SIZE       2048u
#define NLA_MAX_CHAIN_BLOBS     64u
#define NLA_SCRATCH_SIZE        4096u

/* ---- Internal structures ---- */

typedef struct {
    DWORD in_use;
    DWORD net_id;
    DWORD version;
    DWORD generation;
    DWORD name_wchars;
    DWORD comment_wchars;
    DWORD blob_len;
    WCHAR name[NLA_MAX_NAME_WCHARS];
    WCHAR comment[NLA_MAX_COMMENT_WCHARS];
    BYTE  blob[NLA_MAX_BLOB_SIZE];
} NlaNetworkEntry;

typedef struct {
    DWORD in_use;
    DWORD handle_id;
    DWORD control_flags;
    DWORD cursor;
    DWORD filter_data_type;
    DWORD filter_connectivity;
    DWORD filter_internet;
    DWORD name_filter_wchars;
    DWORD returned_count;
    WCHAR name_filter[NLA_MAX_NAME_WCHARS];
} NlaQueryEntry;

/* ---- Module state (static pools only) ---- */

static DWORD g_last_error = NO_ERROR;
static DWORD g_next_net_id = 1u;
static DWORD g_next_handle_id = 1u;
static DWORD g_change_epoch = 1u;

static NlaNetworkEntry g_networks[NLA_MAX_NETWORKS];
static NlaQueryEntry   g_queries[NLA_MAX_QUERIES];
static BYTE            g_scratch[NLA_SCRATCH_SIZE];

/* NLA_SERVICE_CLASS_GUID: {6642243A-3BA8-4AA6-BAA5-2E0BD71FDD83} */
static const BYTE k_nla_service_class_guid[16] = {
    0x3A, 0x24, 0x42, 0x66,
    0xA8, 0x3B,
    0xA6, 0x4A,
    0xBA, 0xA5, 0x2E, 0x0B, 0xD7, 0x1F, 0xDD, 0x83
};

/* ---- Internal helpers (zero libc dependencies) ---- */

static INTERNAL void nla_zero(BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; ++i) {
        dst[i] = 0u;
    }
}

static INTERNAL void nla_copy(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    if (dst == src || len == 0u) {
        return;
    }
    if (dst < src) {
        for (i = 0u; i < len; ++i) {
            dst[i] = src[i];
        }
    } else {
        for (i = len; i > 0u; --i) {
            dst[i - 1u] = src[i - 1u];
        }
    }
}

static INTERNAL DWORD nla_read_u32_le(const BYTE *p) {
    return ((DWORD)p[0])
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

static INTERNAL void nla_write_u32_le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

static INTERNAL WORD nla_read_u16_le(const BYTE *p) {
    return (WORD)(((DWORD)p[0]) | ((DWORD)p[1] << 8));
}

static INTERNAL void nla_write_u16_le(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

static INTERNAL void nla_set_error(DWORD err) {
    g_last_error = err;
}

static INTERNAL DWORD nla_align4(DWORD v) {
    return (v + 3u) & ~3u;
}

static INTERNAL BOOL nla_type_valid(DWORD t) {
    return (t <= NLA_ICS) ? TRUE : FALSE;
}

static INTERNAL BOOL nla_conn_valid(DWORD t) {
    return (t <= NLA_NETWORK_UNKNOWN) ? TRUE : FALSE;
}

static INTERNAL BOOL nla_internet_valid(DWORD t) {
    return (t <= NLA_INTERNET_YES) ? TRUE : FALSE;
}

static INTERNAL WCHAR nla_ascii_lower_w(WCHAR ch) {
    if (ch >= (WCHAR)'A' && ch <= (WCHAR)'Z') {
        return (WCHAR)(ch + 32u);
    }
    return ch;
}

static INTERNAL BOOL nla_wstr_equal_ci(const WCHAR *a, DWORD alen,
                                       const WCHAR *b, DWORD blen) {
    DWORD i;
    if (alen != blen) {
        return FALSE;
    }
    for (i = 0u; i < alen; ++i) {
        if (nla_ascii_lower_w(a[i]) != nla_ascii_lower_w(b[i])) {
            return FALSE;
        }
    }
    return TRUE;
}

static INTERNAL DWORD nla_copy_wstr_from_bytes(WCHAR *dst, DWORD dst_cap_wchars,
                                               const BYTE *src, DWORD src_wchars) {
    DWORD count;
    DWORD i;
    if (dst_cap_wchars == 0u) {
        return 0u;
    }
    if (src == NULL || src_wchars == 0u) {
        dst[0] = 0u;
        return 0u;
    }
    count = src_wchars;
    if (count >= dst_cap_wchars) {
        count = dst_cap_wchars - 1u;
    }
    for (i = 0u; i < count; ++i) {
        WORD ch = nla_read_u16_le(src + i * 2u);
        if (ch == 0u) {
            break;
        }
        dst[i] = ch;
    }
    dst[i] = 0u;
    return i;
}

static INTERNAL void nla_write_wstr_to_bytes(BYTE *dst, DWORD dst_cap_bytes,
                                             const WCHAR *src, DWORD src_wchars) {
    DWORD max_wchars;
    DWORD count;
    DWORD i;
    if (dst == NULL || dst_cap_bytes < 2u) {
        return;
    }
    max_wchars = dst_cap_bytes / 2u;
    count = src_wchars;
    if (count >= max_wchars) {
        count = max_wchars - 1u;
    }
    for (i = 0u; i < count; ++i) {
        nla_write_u16_le(dst + i * 2u, src[i]);
    }
    nla_write_u16_le(dst + count * 2u, 0u);
}

static INTERNAL DWORD nla_blob_validate_chain_internal(const BYTE *buf, DWORD len,
                                                       DWORD *out_count) {
    DWORD offset = 0u;
    DWORD count = 0u;

    if (out_count != NULL) {
        *out_count = 0u;
    }
    if (buf == NULL || len == 0u) {
        return WSAEINVAL;
    }

    while (offset < len) {
        DWORD type;
        DWORD dw_size;
        DWORD next_offset;

        if (count >= NLA_MAX_CHAIN_BLOBS) {
            return WSAEFAULT;
        }
        if (len - offset < NLA_BLOB_HEADER_SIZE) {
            return WSAEFAULT;
        }

        type = nla_read_u32_le(buf + offset);
        dw_size = nla_read_u32_le(buf + offset + 4u);
        next_offset = nla_read_u32_le(buf + offset + 8u);

        if (!nla_type_valid(type)) {
            return WSAEINVAL;
        }
        if (dw_size < NLA_BLOB_HEADER_SIZE || dw_size > len - offset) {
            return WSAEFAULT;
        }

        /* Validate minimum fixed payload sizes for typed records. */
        if (type == NLA_INTERFACE && dw_size < NLA_BLOB_HEADER_SIZE + NLA_INTERFACE_FIXED_SIZE) {
            return WSAEFAULT;
        }
        if (type == NLA_CONNECTIVITY && dw_size < NLA_BLOB_HEADER_SIZE + NLA_CONNECTIVITY_SIZE) {
            return WSAEFAULT;
        }
        if (type == NLA_ICS && dw_size < NLA_BLOB_HEADER_SIZE + NLA_ICS_PAYLOAD_SIZE) {
            return WSAEFAULT;
        }

        count += 1u;

        if (next_offset == 0u) {
            break;
        }
        if (next_offset < dw_size || next_offset > len - offset) {
            return WSAEFAULT;
        }
        offset += next_offset;
    }

    if (count == 0u) {
        return WSAEINVAL;
    }
    if (out_count != NULL) {
        *out_count = count;
    }
    return NO_ERROR;
}

static INTERNAL BOOL nla_network_matches_query(const NlaNetworkEntry *net,
                                               const NlaQueryEntry *q) {
    DWORD offset = 0u;
    DWORD seen_type = 0u;
    DWORD seen_conn = 0u;
    DWORD seen_net = 0u;

    if (!net->in_use) {
        return FALSE;
    }
    if (q->name_filter_wchars > 0u) {
        if (!nla_wstr_equal_ci(net->name, net->name_wchars,
                               q->name_filter, q->name_filter_wchars)) {
            return FALSE;
        }
    }

    if (q->filter_data_type == NLA_FILTER_ANY &&
        q->filter_connectivity == NLA_FILTER_ANY &&
        q->filter_internet == NLA_FILTER_ANY) {
        return TRUE;
    }

    if (net->blob_len < NLA_BLOB_HEADER_SIZE) {
        return FALSE;
    }

    while (offset < net->blob_len) {
        DWORD type;
        DWORD dw_size;
        DWORD next_offset;

        if (net->blob_len - offset < NLA_BLOB_HEADER_SIZE) {
            break;
        }
        type = nla_read_u32_le(net->blob + offset);
        dw_size = nla_read_u32_le(net->blob + offset + 4u);
        next_offset = nla_read_u32_le(net->blob + offset + 8u);

        if (dw_size < NLA_BLOB_HEADER_SIZE || dw_size > net->blob_len - offset) {
            break;
        }

        if (q->filter_data_type == NLA_FILTER_ANY || type == q->filter_data_type) {
            seen_type = 1u;
        }
        if (type == NLA_CONNECTIVITY && dw_size >= NLA_BLOB_HEADER_SIZE + NLA_CONNECTIVITY_SIZE) {
            DWORD c_type = nla_read_u32_le(net->blob + offset + NLA_BLOB_HEADER_SIZE);
            DWORD c_inet = nla_read_u32_le(net->blob + offset + NLA_BLOB_HEADER_SIZE + 4u);
            if (q->filter_connectivity == NLA_FILTER_ANY || c_type == q->filter_connectivity) {
                seen_conn = 1u;
            }
            if (q->filter_internet == NLA_FILTER_ANY || c_inet == q->filter_internet) {
                seen_net = 1u;
            }
        }

        if (next_offset == 0u || next_offset > net->blob_len - offset) {
            break;
        }
        offset += next_offset;
    }

    if (q->filter_data_type != NLA_FILTER_ANY && !seen_type) {
        return FALSE;
    }
    if (q->filter_connectivity != NLA_FILTER_ANY && !seen_conn) {
        return FALSE;
    }
    if (q->filter_internet != NLA_FILTER_ANY && !seen_net) {
        return FALSE;
    }
    return TRUE;
}

static INTERNAL NlaQueryEntry *nla_find_query(DWORD handle) {
    DWORD i;
    if (handle == 0u) {
        return NULL;
    }
    for (i = 0u; i < NLA_MAX_QUERIES; ++i) {
        if (g_queries[i].in_use && g_queries[i].handle_id == handle) {
            return &g_queries[i];
        }
    }
    return NULL;
}

static INTERNAL NlaNetworkEntry *nla_find_network(DWORD net_id) {
    DWORD i;
    if (net_id == 0u) {
        return NULL;
    }
    for (i = 0u; i < NLA_MAX_NETWORKS; ++i) {
        if (g_networks[i].in_use && g_networks[i].net_id == net_id) {
            return &g_networks[i];
        }
    }
    return NULL;
}

/* ---- Exported state / metadata helpers ---- */

WASM_EXPORT void nla_reset_all(void) {
    nla_zero((BYTE *)g_networks, (DWORD)sizeof(g_networks));
    nla_zero((BYTE *)g_queries, (DWORD)sizeof(g_queries));
    nla_zero(g_scratch, (DWORD)sizeof(g_scratch));
    g_last_error = NO_ERROR;
    g_next_net_id = 1u;
    g_next_handle_id = 1u;
    g_change_epoch = 1u;
}

WASM_EXPORT DWORD nla_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT DWORD nla_scratch_ptr(void) {
    return (DWORD)(uintptr_t)g_scratch;
}

WASM_EXPORT DWORD nla_scratch_size(void) {
    return NLA_SCRATCH_SIZE;
}

WASM_EXPORT DWORD nla_get_namespace_id(void) {
    return NS_NLA;
}

WASM_EXPORT DWORD nla_blob_header_size(void) {
    return NLA_BLOB_HEADER_SIZE;
}

WASM_EXPORT DWORD nla_network_change_epoch(void) {
    return g_change_epoch;
}

WASM_EXPORT DWORD nla_service_class_guid(BYTE *out16) {
    if (out16 == NULL) {
        nla_set_error(WSAEFAULT);
        return WSAEFAULT;
    }
    nla_copy(out16, k_nla_service_class_guid, 16u);
    nla_set_error(NO_ERROR);
    return NO_ERROR;
}

WASM_EXPORT BOOL nla_is_valid_data_type(DWORD type) {
    return nla_type_valid(type);
}

WASM_EXPORT BOOL nla_is_valid_connectivity(DWORD conn_type) {
    return nla_conn_valid(conn_type);
}

WASM_EXPORT BOOL nla_is_valid_internet(DWORD internet) {
    return nla_internet_valid(internet);
}

/* ---- Exported NLA_BLOB TLV pack / parse / walk / validate ---- */

WASM_EXPORT DWORD nla_blob_pack(BYTE *buf, DWORD cap, DWORD offset, DWORD type,
                                const BYTE *payload, DWORD payload_len,
                                DWORD more_follows) {
    DWORD dw_size;
    DWORD aligned_size;
    DWORD next_offset;

    if (buf == NULL || !nla_type_valid(type)) {
        nla_set_error(WSA_INVALID_PARAMETER);
        return 0u;
    }
    if (payload_len > 0u && payload == NULL) {
        nla_set_error(WSAEFAULT);
        return 0u;
    }
    if (offset > cap || cap - offset < NLA_BLOB_HEADER_SIZE) {
        nla_set_error(WSAENOBUFS);
        return 0u;
    }
    if (payload_len > (cap - offset - NLA_BLOB_HEADER_SIZE)) {
        nla_set_error(WSAENOBUFS);
        return 0u;
    }

    dw_size = NLA_BLOB_HEADER_SIZE + payload_len;
    aligned_size = nla_align4(dw_size);
    if (more_follows) {
        if (aligned_size > cap - offset) {
            nla_set_error(WSAENOBUFS);
            return 0u;
        }
        next_offset = aligned_size;
    } else {
        aligned_size = dw_size;
        next_offset = 0u;
    }

    nla_write_u32_le(buf + offset, type);
    nla_write_u32_le(buf + offset + 4u, dw_size);
    nla_write_u32_le(buf + offset + 8u, next_offset);

    if (payload_len > 0u) {
        nla_copy(buf + offset + NLA_BLOB_HEADER_SIZE, payload, payload_len);
    }
    if (aligned_size > dw_size) {
        nla_zero(buf + offset + dw_size, aligned_size - dw_size);
    }

    nla_set_error(NO_ERROR);
    return offset + aligned_size;
}

WASM_EXPORT DWORD nla_blob_append_to_chain(BYTE *buf, DWORD cap, DWORD *inout_used,
                                           DWORD type, const BYTE *payload,
                                           DWORD payload_len) {
    DWORD used;
    DWORD new_used;
    DWORD offset;
    DWORD prev_offset;
    DWORD prev_last;

    if (buf == NULL || inout_used == NULL || !nla_type_valid(type)) {
        nla_set_error(WSA_INVALID_PARAMETER);
        return WSA_INVALID_PARAMETER;
    }

    used = *inout_used;
    if (used > cap) {
        nla_set_error(WSAEFAULT);
        return WSAEFAULT;
    }

    if (used == 0u) {
        new_used = nla_blob_pack(buf, cap, 0u, type, payload, payload_len, 0u);
        if (new_used == 0u) {
            return g_last_error;
        }
        *inout_used = new_used;
        nla_set_error(NO_ERROR);
        return NO_ERROR;
    }

    /* Walk to the tail blob and align start offset for the new entry. */
    offset = 0u;
    prev_offset = 0u;
    prev_last = 0u;
    while (offset < used) {
        DWORD dw_size;
        DWORD next_offset;
        if (used - offset < NLA_BLOB_HEADER_SIZE) {
            nla_set_error(WSAEFAULT);
            return WSAEFAULT;
        }
        dw_size = nla_read_u32_le(buf + offset + 4u);
        next_offset = nla_read_u32_le(buf + offset + 8u);
        if (dw_size < NLA_BLOB_HEADER_SIZE || dw_size > used - offset) {
            nla_set_error(WSAEFAULT);
            return WSAEFAULT;
        }
        prev_offset = offset;
        prev_last = offset + dw_size;
        if (next_offset == 0u) {
            break;
        }
        if (next_offset > used - offset) {
            nla_set_error(WSAEFAULT);
            return WSAEFAULT;
        }
        offset += next_offset;
    }

    {
        DWORD start = nla_align4(prev_last);
        if (start > cap) {
            nla_set_error(WSAENOBUFS);
            return WSAENOBUFS;
        }
        new_used = nla_blob_pack(buf, cap, start, type, payload, payload_len, 0u);
        if (new_used == 0u) {
            return g_last_error;
        }
        if (start > prev_last) {
            nla_zero(buf + prev_last, start - prev_last);
        }
        nla_write_u32_le(buf + prev_offset + 8u, start - prev_offset);
        *inout_used = new_used;
    }

    nla_set_error(NO_ERROR);
    return NO_ERROR;
}

WASM_EXPORT DWORD nla_blob_validate_chain(const BYTE *buf, DWORD len, DWORD *out_count) {
    DWORD err = nla_blob_validate_chain_internal(buf, len, out_count);
    nla_set_error(err);
    return err;
}

WASM_EXPORT DWORD nla_blob_count_chain(const BYTE *buf, DWORD len) {
    DWORD count = 0u;
    DWORD err = nla_blob_validate_chain_internal(buf, len, &count);
    nla_set_error(err);
    return (err == NO_ERROR) ? count : 0u;
}

WASM_EXPORT DWORD nla_blob_finalize_chain(BYTE *buf, DWORD total_len) {
    DWORD offset = 0u;
    DWORD count = 0u;

    if (buf == NULL || total_len < NLA_BLOB_HEADER_SIZE) {
        nla_set_error(WSA_INVALID_PARAMETER);
        return 0u;
    }

    while (offset < total_len) {
        DWORD type;
        DWORD dw_size;
        DWORD next_offset;

        if (count >= NLA_MAX_CHAIN_BLOBS || total_len - offset < NLA_BLOB_HEADER_SIZE) {
            nla_set_error(WSAEFAULT);
            return 0u;
        }
        type = nla_read_u32_le(buf + offset);
        dw_size = nla_read_u32_le(buf + offset + 4u);
        next_offset = nla_read_u32_le(buf + offset + 8u);

        if (!nla_type_valid(type) || dw_size < NLA_BLOB_HEADER_SIZE ||
            dw_size > total_len - offset) {
            nla_set_error(WSAEFAULT);
            return 0u;
        }

        count += 1u;

        if (next_offset == 0u || offset + next_offset >= total_len) {
            nla_write_u32_le(buf + offset + 8u, 0u);
            break;
        }
        if (next_offset < dw_size || next_offset > total_len - offset) {
            nla_set_error(WSAEFAULT);
            return 0u;
        }
        offset += next_offset;
    }

    nla_set_error(NO_ERROR);
    return count;
}

WASM_EXPORT DWORD nla_blob_walk(const BYTE *buf, DWORD len, DWORD cur_offset,
                                DWORD *out_type, DWORD *out_size,
                                DWORD *out_next_offset, DWORD *out_payload_offset) {
    DWORD type;
    DWORD dw_size;
    DWORD next_offset;

    if (buf == NULL || len == 0u) {
        nla_set_error(WSA_INVALID_PARAMETER);
        return WSA_INVALID_PARAMETER;
    }
    if (cur_offset >= len) {
        nla_set_error(WSA_E_NO_MORE);
        return WSA_E_NO_MORE;
    }
    if (len - cur_offset < NLA_BLOB_HEADER_SIZE) {
        nla_set_error(WSAEFAULT);
        return WSAEFAULT;
    }

    type = nla_read_u32_le(buf + cur_offset);
    dw_size = nla_read_u32_le(buf + cur_offset + 4u);
    next_offset = nla_read_u32_le(buf + cur_offset + 8u);

    if (!nla_type_valid(type) || dw_size < NLA_BLOB_HEADER_SIZE ||
        dw_size > len - cur_offset) {
        nla_set_error(WSAEFAULT);
        return WSAEFAULT;
    }
    if (next_offset != 0u && (next_offset < dw_size || next_offset > len - cur_offset)) {
        nla_set_error(WSAEFAULT);
        return WSAEFAULT;
    }

    if (out_type != NULL) {
        *out_type = type;
    }
    if (out_size != NULL) {
        *out_size = dw_size;
    }
    if (out_next_offset != NULL) {
        *out_next_offset = (next_offset == 0u) ? 0u : (cur_offset + next_offset);
    }
    if (out_payload_offset != NULL) {
        *out_payload_offset = cur_offset + NLA_BLOB_HEADER_SIZE;
    }

    nla_set_error(NO_ERROR);
    return NO_ERROR;
}

WASM_EXPORT DWORD nla_blob_find_by_type(const BYTE *buf, DWORD len, DWORD target_type,
                                        DWORD start_offset, DWORD *out_offset,
                                        DWORD *out_payload_offset, DWORD *out_payload_len) {
    DWORD offset = start_offset;
    DWORD steps = 0u;

    if (buf == NULL || len == 0u || !nla_type_valid(target_type)) {
        nla_set_error(WSA_INVALID_PARAMETER);
        return WSA_INVALID_PARAMETER;
    }

    while (offset < len && steps < NLA_MAX_CHAIN_BLOBS) {
        DWORD type = 0u;
        DWORD dw_size = 0u;
        DWORD next_offset = 0u;
        DWORD payload_off = 0u;
        DWORD err = nla_blob_walk(buf, len, offset, &type, &dw_size,
                                  &next_offset, &payload_off);
        if (err != NO_ERROR) {
            return err;
        }
        if (type == target_type) {
            if (out_offset != NULL) {
                *out_offset = offset;
            }
            if (out_payload_offset != NULL) {
                *out_payload_offset = payload_off;
            }
            if (out_payload_len != NULL) {
                *out_payload_len = dw_size - NLA_BLOB_HEADER_SIZE;
            }
            nla_set_error(NO_ERROR);
            return NO_ERROR;
        }
        if (next_offset == 0u) {
            break;
        }
        offset = next_offset;
        steps += 1u;
    }

    nla_set_error(WSANO_DATA);
    return WSANO_DATA;
}

/* ---- Typed NLA_BLOB helpers ---- */

WASM_EXPORT DWORD nla_pack_raw_data(BYTE *buf, DWORD cap, DWORD *inout_used,
                                    const BYTE *raw, DWORD raw_len) {
    return nla_blob_append_to_chain(buf, cap, inout_used, NLA_RAW_DATA, raw, raw_len);
}

WASM_EXPORT DWORD nla_parse_raw_data(const BYTE *buf, DWORD len, DWORD blob_offset,
                                     BYTE *out_raw, DWORD out_cap, DWORD *out_len) {
    DWORD type = 0u;
    DWORD dw_size = 0u;
    DWORD next_off = 0u;
    DWORD pay_off = 0u;
    DWORD pay_len;
    DWORD err;

    err = nla_blob_walk(buf, len, blob_offset, &type, &dw_size, &next_off, &pay_off);
    if (err != NO_ERROR) {
        return err;
    }
    if (type != NLA_RAW_DATA) {
        nla_set_error(WSAEINVAL);
        return WSAEINVAL;
    }

    pay_len = dw_size - NLA_BLOB_HEADER_SIZE;
    if (out_len != NULL) {
        *out_len = pay_len;
    }
    if (out_raw != NULL && pay_len > 0u) {
        if (out_cap < pay_len) {
            nla_set_error(WSAENOBUFS);
            return WSAENOBUFS;
        }
        nla_copy(out_raw, buf + pay_off, pay_len);
    }

    nla_set_error(NO_ERROR);
    return NO_ERROR;
}

WASM_EXPORT DWORD nla_pack_interface(BYTE *buf, DWORD cap, DWORD *inout_used,
                                     DWORD if_type, DWORD if_speed,
                                     const BYTE *adapter_name, DWORD name_len) {
    BYTE payload[NLA_INTERFACE_FIXED_SIZE + 256u];
    DWORD copy_len;

    if (name_len > 255u) {
        nla_set_error(WSA_INVALID_PARAMETER);
        return WSA_INVALID_PARAMETER;
    }
    if (name_len > 0u && adapter_name == NULL) {
        nla_set_error(WSAEFAULT);
        return WSAEFAULT;
    }

    nla_write_u32_le(payload, if_type);
    nla_write_u32_le(payload + 4u, if_speed);

    copy_len = name_len;
    if (copy_len > 0u) {
        nla_copy(payload + NLA_INTERFACE_FIXED_SIZE, adapter_name, copy_len);
    }
    payload[NLA_INTERFACE_FIXED_SIZE + copy_len] = 0u;

    return nla_blob_append_to_chain(buf, cap, inout_used, NLA_INTERFACE,
                                    payload, NLA_INTERFACE_FIXED_SIZE + copy_len + 1u);
}

WASM_EXPORT DWORD nla_parse_interface(const BYTE *buf, DWORD len, DWORD blob_offset,
                                      DWORD *out_if_type, DWORD *out_if_speed,
                                      BYTE *out_name, DWORD name_cap, DWORD *out_name_len) {
    DWORD type = 0u;
    DWORD dw_size = 0u;
    DWORD next_off = 0u;
    DWORD pay_off = 0u;
    DWORD pay_len;
    DWORD raw_name_len;
    DWORD actual_len = 0u;
    DWORD err;

    err = nla_blob_walk(buf, len, blob_offset, &type, &dw_size, &next_off, &pay_off);
    if (err != NO_ERROR) {
        return err;
    }
    if (type != NLA_INTERFACE) {
        nla_set_error(WSAEINVAL);
        return WSAEINVAL;
    }
    pay_len = dw_size - NLA_BLOB_HEADER_SIZE;
    if (pay_len < NLA_INTERFACE_FIXED_SIZE) {
        nla_set_error(WSAEFAULT);
        return WSAEFAULT;
    }

    if (out_if_type != NULL) {
        *out_if_type = nla_read_u32_le(buf + pay_off);
    }
    if (out_if_speed != NULL) {
        *out_if_speed = nla_read_u32_le(buf + pay_off + 4u);
    }

    raw_name_len = pay_len - NLA_INTERFACE_FIXED_SIZE;
    while (actual_len < raw_name_len &&
           buf[pay_off + NLA_INTERFACE_FIXED_SIZE + actual_len] != 0u) {
        actual_len += 1u;
    }

    if (out_name_len != NULL) {
        *out_name_len = actual_len;
    }
    if (out_name != NULL && name_cap > 0u) {
        if (name_cap < actual_len + 1u) {
            nla_set_error(WSAENOBUFS);
            return WSAENOBUFS;
        }
        if (actual_len > 0u) {
            nla_copy(out_name, buf + pay_off + NLA_INTERFACE_FIXED_SIZE, actual_len);
        }
        out_name[actual_len] = 0u;
    }

    nla_set_error(NO_ERROR);
    return NO_ERROR;
}

WASM_EXPORT DWORD nla_pack_802_1x_location(BYTE *buf, DWORD cap, DWORD *inout_used,
                                           const BYTE *info, DWORD info_len) {
    BYTE payload[256u];
    DWORD copy_len;

    if (info_len > 255u) {
        nla_set_error(WSA_INVALID_PARAMETER);
        return WSA_INVALID_PARAMETER;
    }
    if (info_len > 0u && info == NULL) {
        nla_set_error(WSAEFAULT);
        return WSAEFAULT;
    }

    copy_len = info_len;
    if (copy_len > 0u) {
        nla_copy(payload, info, copy_len);
    }
    payload[copy_len] = 0u;

    return nla_blob_append_to_chain(buf, cap, inout_used, NLA_802_1X_LOCATION,
                                    payload, copy_len + 1u);
}

WASM_EXPORT DWORD nla_parse_802_1x_location(const BYTE *buf, DWORD len, DWORD blob_offset,
                                            BYTE *out_info, DWORD info_cap,
                                            DWORD *out_info_len) {
    DWORD type = 0u;
    DWORD dw_size = 0u;
    DWORD next_off = 0u;
    DWORD pay_off = 0u;
    DWORD pay_len;
    DWORD actual_len = 0u;
    DWORD err;

    err = nla_blob_walk(buf, len, blob_offset, &type, &dw_size, &next_off, &pay_off);
    if (err != NO_ERROR) {
        return err;
    }
    if (type != NLA_802_1X_LOCATION) {
        nla_set_error(WSAEINVAL);
        return WSAEINVAL;
    }
    pay_len = dw_size - NLA_BLOB_HEADER_SIZE;
    while (actual_len < pay_len && buf[pay_off + actual_len] != 0u) {
        actual_len += 1u;
    }

    if (out_info_len != NULL) {
        *out_info_len = actual_len;
    }
    if (out_info != NULL && info_cap > 0u) {
        if (info_cap < actual_len + 1u) {
            nla_set_error(WSAENOBUFS);
            return WSAENOBUFS;
        }
        if (actual_len > 0u) {
            nla_copy(out_info, buf + pay_off, actual_len);
        }
        out_info[actual_len] = 0u;
    }

    nla_set_error(NO_ERROR);
    return NO_ERROR;
}

WASM_EXPORT DWORD nla_pack_connectivity(BYTE *buf, DWORD cap, DWORD *inout_used,
                                        DWORD conn_type, DWORD internet) {
    BYTE payload[NLA_CONNECTIVITY_SIZE];

    if (!nla_conn_valid(conn_type) || !nla_internet_valid(internet)) {
        nla_set_error(WSA_INVALID_PARAMETER);
        return WSA_INVALID_PARAMETER;
    }

    nla_write_u32_le(payload, conn_type);
    nla_write_u32_le(payload + 4u, internet);

    return nla_blob_append_to_chain(buf, cap, inout_used, NLA_CONNECTIVITY,
                                    payload, NLA_CONNECTIVITY_SIZE);
}

WASM_EXPORT DWORD nla_parse_connectivity(const BYTE *buf, DWORD len, DWORD blob_offset,
                                         DWORD *out_conn_type, DWORD *out_internet) {
    DWORD type = 0u;
    DWORD dw_size = 0u;
    DWORD next_off = 0u;
    DWORD pay_off = 0u;
    DWORD conn_type;
    DWORD internet;
    DWORD err;

    err = nla_blob_walk(buf, len, blob_offset, &type, &dw_size, &next_off, &pay_off);
    if (err != NO_ERROR) {
        return err;
    }
    if (type != NLA_CONNECTIVITY) {
        nla_set_error(WSAEINVAL);
        return WSAEINVAL;
    }
    if (dw_size - NLA_BLOB_HEADER_SIZE < NLA_CONNECTIVITY_SIZE) {
        nla_set_error(WSAEFAULT);
        return WSAEFAULT;
    }

    conn_type = nla_read_u32_le(buf + pay_off);
    internet = nla_read_u32_le(buf + pay_off + 4u);
    if (!nla_conn_valid(conn_type) || !nla_internet_valid(internet)) {
        nla_set_error(WSAEINVAL);
        return WSAEINVAL;
    }

    if (out_conn_type != NULL) {
        *out_conn_type = conn_type;
    }
    if (out_internet != NULL) {
        *out_internet = internet;
    }

    nla_set_error(NO_ERROR);
    return NO_ERROR;
}

WASM_EXPORT DWORD nla_pack_ics(BYTE *buf, DWORD cap, DWORD *inout_used,
                               DWORD speed, DWORD if_type, DWORD state,
                               const BYTE *machine_name_w, DWORD machine_wchars,
                               const BYTE *shared_adapter_w, DWORD adapter_wchars) {
    static BYTE ics_payload[NLA_ICS_PAYLOAD_SIZE];
    DWORD m_bytes;
    DWORD a_bytes;

    nla_zero(ics_payload, NLA_ICS_PAYLOAD_SIZE);
    nla_write_u32_le(ics_payload, speed);
    nla_write_u32_le(ics_payload + 4u, if_type);
    nla_write_u32_le(ics_payload + 8u, state);

    if (machine_name_w != NULL && machine_wchars > 0u) {
        DWORD count = (machine_wchars >= NLA_ICS_NAME_WCHARS)
                    ? (NLA_ICS_NAME_WCHARS - 1u)
                    : machine_wchars;
        m_bytes = count * 2u;
        nla_copy(ics_payload + NLA_ICS_FIXED_SIZE, machine_name_w, m_bytes);
    }

    if (shared_adapter_w != NULL && adapter_wchars > 0u) {
        DWORD count = (adapter_wchars >= NLA_ICS_NAME_WCHARS)
                    ? (NLA_ICS_NAME_WCHARS - 1u)
                    : adapter_wchars;
        a_bytes = count * 2u;
        nla_copy(ics_payload + NLA_ICS_FIXED_SIZE + NLA_ICS_NAME_BYTES,
                 shared_adapter_w, a_bytes);
    }

    return nla_blob_append_to_chain(buf, cap, inout_used, NLA_ICS,
                                    ics_payload, NLA_ICS_PAYLOAD_SIZE);
}

WASM_EXPORT DWORD nla_parse_ics(const BYTE *buf, DWORD len, DWORD blob_offset,
                                DWORD *out_speed, DWORD *out_if_type, DWORD *out_state,
                                BYTE *out_machine_w, DWORD machine_cap_bytes,
                                BYTE *out_adapter_w, DWORD adapter_cap_bytes) {
    DWORD type = 0u;
    DWORD dw_size = 0u;
    DWORD next_off = 0u;
    DWORD pay_off = 0u;
    DWORD err;

    err = nla_blob_walk(buf, len, blob_offset, &type, &dw_size, &next_off, &pay_off);
    if (err != NO_ERROR) {
        return err;
    }
    if (type != NLA_ICS) {
        nla_set_error(WSAEINVAL);
        return WSAEINVAL;
    }
    if (dw_size - NLA_BLOB_HEADER_SIZE < NLA_ICS_PAYLOAD_SIZE) {
        nla_set_error(WSAEFAULT);
        return WSAEFAULT;
    }

    if (out_speed != NULL) {
        *out_speed = nla_read_u32_le(buf + pay_off);
    }
    if (out_if_type != NULL) {
        *out_if_type = nla_read_u32_le(buf + pay_off + 4u);
    }
    if (out_state != NULL) {
        *out_state = nla_read_u32_le(buf + pay_off + 8u);
    }
    if (out_machine_w != NULL && machine_cap_bytes >= 2u) {
        DWORD copy_b = (machine_cap_bytes < NLA_ICS_NAME_BYTES)
                     ? machine_cap_bytes
                     : NLA_ICS_NAME_BYTES;
        nla_copy(out_machine_w, buf + pay_off + NLA_ICS_FIXED_SIZE, copy_b);
        if (copy_b == machine_cap_bytes) {
            out_machine_w[machine_cap_bytes - 2u] = 0u;
            out_machine_w[machine_cap_bytes - 1u] = 0u;
        }
    }
    if (out_adapter_w != NULL && adapter_cap_bytes >= 2u) {
        DWORD copy_b = (adapter_cap_bytes < NLA_ICS_NAME_BYTES)
                     ? adapter_cap_bytes
                     : NLA_ICS_NAME_BYTES;
        nla_copy(out_adapter_w,
                 buf + pay_off + NLA_ICS_FIXED_SIZE + NLA_ICS_NAME_BYTES,
                 copy_b);
        if (copy_b == adapter_cap_bytes) {
            out_adapter_w[adapter_cap_bytes - 2u] = 0u;
            out_adapter_w[adapter_cap_bytes - 1u] = 0u;
        }
    }

    nla_set_error(NO_ERROR);
    return NO_ERROR;
}

/* ---- Static network pool management ---- */

WASM_EXPORT DWORD nla_network_register(const BYTE *name_w, DWORD name_wchars,
                                       const BYTE *comment_w, DWORD comment_wchars,
                                       DWORD version,
                                       const BYTE *blob, DWORD blob_len,
                                       DWORD *out_net_id) {
    DWORD i;
    DWORD slot = NLA_MAX_NETWORKS;

    if (blob_len > NLA_MAX_BLOB_SIZE) {
        nla_set_error(WSAENOBUFS);
        return WSAENOBUFS;
    }
    if (blob_len > 0u) {
        DWORD count = 0u;
        DWORD err = nla_blob_validate_chain_internal(blob, blob_len, &count);
        if (err != NO_ERROR) {
            nla_set_error(err);
            return err;
        }
    }

    for (i = 0u; i < NLA_MAX_NETWORKS; ++i) {
        if (!g_networks[i].in_use) {
            slot = i;
            break;
        }
    }
    if (slot == NLA_MAX_NETWORKS) {
        nla_set_error(WSA_NOT_ENOUGH_MEMORY);
        return WSA_NOT_ENOUGH_MEMORY;
    }

    {
        NlaNetworkEntry *e = &g_networks[slot];
        nla_zero((BYTE *)e, (DWORD)sizeof(*e));
        e->in_use = 1u;
        e->net_id = g_next_net_id++;
        if (g_next_net_id == 0u) {
            g_next_net_id = 1u;
        }
        e->version = version;
        e->generation = ++g_change_epoch;
        e->name_wchars = nla_copy_wstr_from_bytes(e->name, NLA_MAX_NAME_WCHARS,
                                                  name_w, name_wchars);
        e->comment_wchars = nla_copy_wstr_from_bytes(e->comment, NLA_MAX_COMMENT_WCHARS,
                                                     comment_w, comment_wchars);
        if (blob_len > 0u) {
            nla_copy(e->blob, blob, blob_len);
            e->blob_len = blob_len;
        }
        if (out_net_id != NULL) {
            *out_net_id = e->net_id;
        }
    }

    nla_set_error(NO_ERROR);
    return NO_ERROR;
}

WASM_EXPORT DWORD nla_network_update_blob(DWORD net_id, const BYTE *blob, DWORD blob_len) {
    NlaNetworkEntry *e = nla_find_network(net_id);
    if (e == NULL) {
        nla_set_error(WSASERVICE_NOT_FOUND);
        return WSASERVICE_NOT_FOUND;
    }
    if (blob_len > NLA_MAX_BLOB_SIZE) {
        nla_set_error(WSAENOBUFS);
        return WSAENOBUFS;
    }
    if (blob_len > 0u) {
        DWORD count = 0u;
        DWORD err = nla_blob_validate_chain_internal(blob, blob_len, &count);
        if (err != NO_ERROR) {
            nla_set_error(err);
            return err;
        }
        nla_copy(e->blob, blob, blob_len);
        e->blob_len = blob_len;
    } else {
        e->blob_len = 0u;
    }
    e->generation = ++g_change_epoch;
    nla_set_error(NO_ERROR);
    return NO_ERROR;
}

WASM_EXPORT DWORD nla_network_remove(DWORD net_id) {
    NlaNetworkEntry *e = nla_find_network(net_id);
    if (e == NULL) {
        nla_set_error(WSASERVICE_NOT_FOUND);
        return WSASERVICE_NOT_FOUND;
    }
    nla_zero((BYTE *)e, (DWORD)sizeof(*e));
    g_change_epoch += 1u;
    nla_set_error(NO_ERROR);
    return NO_ERROR;
}

WASM_EXPORT DWORD nla_network_count(void) {
    DWORD i;
    DWORD count = 0u;
    for (i = 0u; i < NLA_MAX_NETWORKS; ++i) {
        if (g_networks[i].in_use) {
            count += 1u;
        }
    }
    return count;
}

/* ---- Query pool: WSALookupServiceBegin / Next / End semantics ---- */

WASM_EXPORT INT WSALookupServiceBeginW_nla(const BYTE *name_filter_w, DWORD name_wchars,
                                           DWORD control_flags, DWORD *out_handle) {
    DWORD i;
    DWORD slot = NLA_MAX_QUERIES;

    if (out_handle == NULL) {
        nla_set_error(WSAEFAULT);
        return SOCKET_ERROR;
    }
    *out_handle = 0u;

    for (i = 0u; i < NLA_MAX_QUERIES; ++i) {
        if (!g_queries[i].in_use) {
            slot = i;
            break;
        }
    }
    if (slot == NLA_MAX_QUERIES) {
        nla_set_error(WSA_NOT_ENOUGH_MEMORY);
        return SOCKET_ERROR;
    }

    {
        NlaQueryEntry *q = &g_queries[slot];
        nla_zero((BYTE *)q, (DWORD)sizeof(*q));
        q->in_use = 1u;
        q->handle_id = g_next_handle_id++;
        if (g_next_handle_id == 0u) {
            g_next_handle_id = 1u;
        }
        q->control_flags = control_flags;
        q->cursor = 0u;
        q->filter_data_type = NLA_FILTER_ANY;
        q->filter_connectivity = NLA_FILTER_ANY;
        q->filter_internet = NLA_FILTER_ANY;
        q->name_filter_wchars = nla_copy_wstr_from_bytes(
            q->name_filter, NLA_MAX_NAME_WCHARS, name_filter_w, name_wchars);
        *out_handle = q->handle_id;
    }

    nla_set_error(NO_ERROR);
    return 0;
}

WASM_EXPORT DWORD nla_query_set_filters(DWORD handle, DWORD data_type,
                                        DWORD conn_type, DWORD internet) {
    NlaQueryEntry *q = nla_find_query(handle);
    if (q == NULL) {
        nla_set_error(WSA_INVALID_HANDLE);
        return WSA_INVALID_HANDLE;
    }
    if (data_type != NLA_FILTER_ANY && !nla_type_valid(data_type)) {
        nla_set_error(WSA_INVALID_PARAMETER);
        return WSA_INVALID_PARAMETER;
    }
    if (conn_type != NLA_FILTER_ANY && !nla_conn_valid(conn_type)) {
        nla_set_error(WSA_INVALID_PARAMETER);
        return WSA_INVALID_PARAMETER;
    }
    if (internet != NLA_FILTER_ANY && !nla_internet_valid(internet)) {
        nla_set_error(WSA_INVALID_PARAMETER);
        return WSA_INVALID_PARAMETER;
    }

    q->filter_data_type = data_type;
    q->filter_connectivity = conn_type;
    q->filter_internet = internet;
    nla_set_error(NO_ERROR);
    return NO_ERROR;
}

WASM_EXPORT DWORD nla_query_reset_cursor(DWORD handle) {
    NlaQueryEntry *q = nla_find_query(handle);
    if (q == NULL) {
        nla_set_error(WSA_INVALID_HANDLE);
        return WSA_INVALID_HANDLE;
    }
    q->cursor = 0u;
    q->returned_count = 0u;
    nla_set_error(NO_ERROR);
    return NO_ERROR;
}

WASM_EXPORT INT WSALookupServiceNextW_nla(
    DWORD handle, DWORD control_flags,
    DWORD *out_net_id, DWORD *out_version,
    BYTE *out_name_w, DWORD name_cap_bytes, DWORD *out_name_wchars,
    BYTE *out_comment_w, DWORD comment_cap_bytes, DWORD *out_comment_wchars,
    BYTE *out_blob, DWORD blob_cap, DWORD *out_blob_len) {
    NlaQueryEntry *q = nla_find_query(handle);
    DWORD eff_flags;

    if (q == NULL) {
        nla_set_error(WSA_INVALID_HANDLE);
        return SOCKET_ERROR;
    }

    eff_flags = (control_flags != 0u) ? control_flags : q->control_flags;
    if (eff_flags == 0u) {
        eff_flags = LUP_RETURN_ALL;
    }
    if ((eff_flags & LUP_FLUSHPREVIOUS) != 0u) {
        q->cursor = 0u;
    }

    while (q->cursor < NLA_MAX_NETWORKS) {
        DWORD idx = q->cursor;
        NlaNetworkEntry *net = &g_networks[idx];
        q->cursor += 1u;

        if (!nla_network_matches_query(net, q)) {
            continue;
        }

        if (out_net_id != NULL) {
            *out_net_id = net->net_id;
        }
        if ((eff_flags & LUP_RETURN_VERSION) != 0u && out_version != NULL) {
            *out_version = net->version;
        }
        if ((eff_flags & LUP_RETURN_NAME) != 0u) {
            if (out_name_wchars != NULL) {
                *out_name_wchars = net->name_wchars;
            }
            if (out_name_w != NULL) {
                if (name_cap_bytes < (net->name_wchars + 1u) * 2u) {
                    q->cursor = idx;
                    nla_set_error(WSAEFAULT);
                    return SOCKET_ERROR;
                }
                nla_write_wstr_to_bytes(out_name_w, name_cap_bytes,
                                        net->name, net->name_wchars);
            }
        }
        if ((eff_flags & LUP_RETURN_COMMENT) != 0u) {
            if (out_comment_wchars != NULL) {
                *out_comment_wchars = net->comment_wchars;
            }
            if (out_comment_w != NULL) {
                if (comment_cap_bytes < (net->comment_wchars + 1u) * 2u) {
                    q->cursor = idx;
                    nla_set_error(WSAEFAULT);
                    return SOCKET_ERROR;
                }
                nla_write_wstr_to_bytes(out_comment_w, comment_cap_bytes,
                                        net->comment, net->comment_wchars);
            }
        }
        if ((eff_flags & LUP_RETURN_BLOB) != 0u) {
            if (out_blob_len != NULL) {
                *out_blob_len = net->blob_len;
            }
            if (out_blob != NULL && net->blob_len > 0u) {
                if (blob_cap < net->blob_len) {
                    q->cursor = idx;
                    nla_set_error(WSAEFAULT);
                    return SOCKET_ERROR;
                }
                nla_copy(out_blob, net->blob, net->blob_len);
            }
        }

        q->returned_count += 1u;
        nla_set_error(NO_ERROR);
        return 0;
    }

    nla_set_error(WSA_E_NO_MORE);
    return SOCKET_ERROR;
}

WASM_EXPORT INT WSALookupServiceEnd_nla(DWORD handle) {
    NlaQueryEntry *q = nla_find_query(handle);
    if (q == NULL) {
        nla_set_error(WSA_INVALID_HANDLE);
        return SOCKET_ERROR;
    }
    nla_zero((BYTE *)q, (DWORD)sizeof(*q));
    nla_set_error(NO_ERROR);
    return 0;
}

WASM_EXPORT DWORD nla_query_active_count(void) {
    DWORD i;
    DWORD count = 0u;
    for (i = 0u; i < NLA_MAX_QUERIES; ++i) {
        if (g_queries[i].in_use) {
            count += 1u;
        }
    }
    return count;
}
