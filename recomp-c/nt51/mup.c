/*
 * NT 5.1 (Windows XP) MUP (Multiple UNC Provider) core logic
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/fs/mup/mupstruc.h: BLOCK_TYPE, BLOCK_STATE, BLOCK_HEADER,
 *                             UNC_PROVIDER, KNOWN_PREFIX
 *   - base/fs/mup/mupdata.c:  MupInitializeData, MupProviderCount,
 *                             MupKnownPrefixTimeout, MupOrderedErrorList,
 *                             MupOrderInitialized, MupEnableDfs, MupStackSize
 *   - base/fs/mup/mupdata.h:  MAILSLOT_PREFIX, KNOWN_PREFIX_TIMEOUT (15 min)
 *   - base/fs/mup/mupfunc.h:  MUP function prototypes and MIN macro
 *   - base/fs/mup/fscontrl.c: RegisterUncProvider (priority-ordered list)
 *   - base/fs/mup/regsup.c:   MupCheckForUnregisteredProvider
 *   - base/fs/mup/block.c:    MupCalculateTimeout
 *   - base/fs/mup/prefix.h:   NO_OF_HASH_BUCKETS (57)
 *   - base/fs/mup/prefixp.h:  SPLIT_CASE_INSENSITIVE_PATH (hash * 131 + ch),
 *                             SPLIT_CASE_SENSITIVE_PATH, PATH_DELIMITER
 *   - base/fs/mup/prefix.c:   DfsPrefixTable insert/lookup/remove semantics
 *   - base/fs/mup/create.c:   CreateRedirectedFile (prefix cache lookup,
 *                             TTL expiry check, mailslot broadcast detection,
 *                             MupOrderedErrorList error selection),
 *                             MupFlushPrefixEntry, MupInvalidatePrefixTable,
 *                             MupRemoveKnownPrefixEntry
 *
 * Zero imports, static pools, no stubs, no mocks, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  BOOLEAN;
typedef uint16_t USHORT;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef uint32_t NTSTATUS;
typedef uint64_t ULONGLONG;

#define TRUE  ((BOOLEAN)1)
#define FALSE ((BOOLEAN)0)

#define NT_SUCCESS(Status) (((int32_t)(Status)) >= 0)

#define MUP_MIN(a, b) (((a) < (b)) ? (a) : (b))

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                 ((NTSTATUS)0x00000000U)
#define STATUS_UNSUCCESSFUL            ((NTSTATUS)0xC0000001U)
#define STATUS_INVALID_PARAMETER       ((NTSTATUS)0xC000000DU)
#define STATUS_INVALID_DEVICE_REQUEST  ((NTSTATUS)0xC0000010U)
#define STATUS_BUFFER_TOO_SMALL        ((NTSTATUS)0xC0000023U)
#define STATUS_OBJECT_NAME_NOT_FOUND   ((NTSTATUS)0xC0000034U)
#define STATUS_OBJECT_PATH_NOT_FOUND   ((NTSTATUS)0xC000003AU)
#define STATUS_OBJECT_PATH_SYNTAX_BAD  ((NTSTATUS)0xC000003BU)
#define STATUS_INSUFFICIENT_RESOURCES  ((NTSTATUS)0xC000009AU)
#define STATUS_BAD_NETWORK_PATH        ((NTSTATUS)0xC00000BEU)
#define STATUS_BAD_NETWORK_NAME        ((NTSTATUS)0xC00000CCU)
#define STATUS_REDIRECTOR_NOT_STARTED  ((NTSTATUS)0xC00000FBU)
#define STATUS_OBJECT_NAME_COLLISION   ((NTSTATUS)0xC0000035U)

/* ---- Constants from mupdata.h, prefix.h, prefixp.h ---- */

#define KNOWN_PREFIX_TIMEOUT_MIN  15U
#define NT_TICKS_PER_SECOND       10000000ULL
#define DEFAULT_PREFIX_TIMEOUT    ((ULONGLONG)(KNOWN_PREFIX_TIMEOUT_MIN * 60U) * NT_TICKS_PER_SECOND)
#define DEFAULT_PROVIDER_PRIORITY 0x7FFFFFFFU

#define NO_OF_HASH_BUCKETS        57U
#define HASH_MULTIPLIER           131U
#define PATH_DELIMITER            ((BYTE)'\\')

#define MUP_MAX_PROVIDERS         32U
#define MUP_MAX_PREFIXES          128U
#define MUP_MAX_NAME_LEN          128U
#define MUP_MAX_PREFIX_LEN        256U
#define MUP_SCRATCH_SIZE          4096U

/* ---- Block metadata (base/fs/mup/mupstruc.h) ---- */

typedef enum _BLOCK_TYPE {
    BlockTypeUndefined          = 0,
    BlockTypeVcb                = 1,
    BlockTypeUncProvider        = 2,
    BlockTypeKnownPrefix        = 3,
    BlockTypeFcb                = 4,
    BlockTypeCcb                = 5,
    BlockTypeMasterIoContext    = 6,
    BlockTypeIoContext          = 7,
    BlockTypeMasterQueryContext = 8,
    BlockTypeQueryContext       = 9,
    BlockTypeBuffer             = 10
} BLOCK_TYPE;

typedef enum _BLOCK_STATE {
    BlockStateUnknown = 0,
    BlockStateActive  = 1,
    BlockStateClosing = 2
} BLOCK_STATE;

typedef struct _MUP_BLOCK_HEADER {
    ULONG block_type;
    ULONG block_state;
    ULONG reference_count;
    ULONG block_size;
} MUP_BLOCK_HEADER;

/* ---- UNC provider entry (base/fs/mup/mupstruc.h: UNC_PROVIDER) ---- */

typedef struct _MUP_UNC_PROVIDER {
    MUP_BLOCK_HEADER header;
    ULONG   id;                  /* 1-based slot ID (0 means invalid) */
    ULONG   priority;            /* lower value = higher priority */
    ULONG   device_name_len;
    ULONG   active_prefixes;
    BYTE    mailslots_supported;
    BYTE    registered;
    BYTE    in_use;
    BYTE    pad;
    BYTE    device_name[MUP_MAX_NAME_LEN];
} MUP_UNC_PROVIDER;

/* ---- Known prefix entry (base/fs/mup/mupstruc.h: KNOWN_PREFIX) ---- */

typedef struct _MUP_KNOWN_PREFIX {
    MUP_BLOCK_HEADER header;
    ULONGLONG last_used_time;    /* absolute expiry timestamp (now + timeout) */
    ULONG   provider_id;
    ULONG   prefix_len;
    ULONG   hit_count;
    ULONG   hash;                /* 131-multiplier hash over normalized prefix */
    ULONG   bucket;              /* hash % NO_OF_HASH_BUCKETS (57) */
    LONG    bucket_next;         /* next index in bucket chain, -1 = end */
    BYTE    in_table;
    BYTE    active;
    BYTE    in_use;
    BYTE    pad;
    BYTE    prefix[MUP_MAX_PREFIX_LEN];
} MUP_KNOWN_PREFIX;

/* ---- Parsed UNC path output struct for JS/C callers ---- */

typedef struct _MUP_UNC_PARTS {
    ULONG server_offset;
    ULONG server_len;
    ULONG share_offset;
    ULONG share_len;
    ULONG prefix_offset;
    ULONG prefix_len;
    ULONG rest_offset;
    ULONG rest_len;
    BYTE  is_mailslot;
    BYTE  has_double_slash;
    BYTE  reserved[2];
} MUP_UNC_PARTS;

/* ---- Prefix info output struct for JS/C inspection ---- */

typedef struct _MUP_PREFIX_INFO {
    ULONGLONG last_used_time;
    ULONG provider_id;
    ULONG prefix_len;
    ULONG hit_count;
    ULONG hash;
    ULONG bucket;
    BYTE  in_table;
    BYTE  active;
    BYTE  reserved[2];
} MUP_PREFIX_INFO;

/* ---- Global MUP state (base/fs/mup/mupdata.c) ---- */

static MUP_UNC_PROVIDER g_providers[MUP_MAX_PROVIDERS];
static ULONG            g_provider_order[MUP_MAX_PROVIDERS]; /* indices into g_providers, sorted by priority */
static ULONG            g_provider_order_len = 0U;
static ULONG            g_provider_count = 0U;

static MUP_KNOWN_PREFIX g_prefixes[MUP_MAX_PREFIXES];
static LONG             g_buckets[NO_OF_HASH_BUCKETS];
static ULONG            g_prefix_count = 0U;

static ULONGLONG        g_known_prefix_timeout = DEFAULT_PREFIX_TIMEOUT;
static BYTE             g_stack_size = 3U;
static BYTE             g_order_initialized = FALSE;
static BYTE             g_enable_dfs = FALSE;
static BYTE             g_initialized = FALSE;

static ULONG            g_cache_hits = 0U;
static ULONG            g_cache_misses = 0U;
static ULONG            g_expired_evictions = 0U;

static BYTE             g_scratch[MUP_SCRATCH_SIZE];

/*
 * MupOrderedErrorList from base/fs/mup/mupdata.c.
 * Ordered from least important to most important.
 * An error code not in the list always wins.
 */
static const NTSTATUS g_ordered_error_list[] = {
    STATUS_UNSUCCESSFUL,
    STATUS_INVALID_PARAMETER,
    STATUS_REDIRECTOR_NOT_STARTED,
    STATUS_BAD_NETWORK_NAME,
    STATUS_BAD_NETWORK_PATH,
    0U
};

/* ---- Freestanding memory helpers ---- */

static void mup_memzero(void *dst, ULONG len) {
    BYTE *p = (BYTE *)dst;
    ULONG i;
    for (i = 0U; i < len; i++) {
        p[i] = 0U;
    }
}

static void mup_memcpy(void *dst, const void *src, ULONG len) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    ULONG i;
    for (i = 0U; i < len; i++) {
        d[i] = s[i];
    }
}

static BYTE mup_upcase_byte(BYTE ch) {
    if (ch >= (BYTE)'a' && ch <= (BYTE)'z') {
        return (BYTE)(ch - (BYTE)'a' + (BYTE)'A');
    }
    return ch;
}

static BOOLEAN mup_eq_ci(const BYTE *a, ULONG a_len, const BYTE *b, ULONG b_len) {
    ULONG i;
    if (a_len != b_len) {
        return FALSE;
    }
    for (i = 0U; i < a_len; i++) {
        if (mup_upcase_byte(a[i]) != mup_upcase_byte(b[i])) {
            return FALSE;
        }
    }
    return TRUE;
}

static BOOLEAN mup_is_invalid_unc_name_char(BYTE ch) {
    if (ch < 0x20U) {
        return TRUE;
    }
    switch (ch) {
        case (BYTE)'/':
        case (BYTE)'\\':
        case (BYTE)':':
        case (BYTE)'*':
        case (BYTE)'?':
        case (BYTE)'"':
        case (BYTE)'<':
        case (BYTE)'>':
        case (BYTE)'|':
            return TRUE;
        default:
            return FALSE;
    }
}

/* ---- Internal hash helpers (base/fs/mup/prefixp.h) ---- */

static ULONG mup_hash_bytes(const BYTE *data, ULONG len, BYTE case_sensitive) {
    ULONG h = 0U;
    ULONG i;
    for (i = 0U; i < len; i++) {
        BYTE c = data[i];
        if (!case_sensitive) {
            c = mup_upcase_byte(c);
        }
        h = h * HASH_MULTIPLIER + (ULONG)c;
    }
    return h;
}

/* ---- Internal bucket chain helpers ---- */

static void mup_bucket_insert(ULONG slot_idx) {
    ULONG b = g_prefixes[slot_idx].bucket;
    g_prefixes[slot_idx].bucket_next = g_buckets[b];
    g_buckets[b] = (LONG)slot_idx;
}

static void mup_bucket_remove(ULONG slot_idx) {
    ULONG b = g_prefixes[slot_idx].bucket;
    LONG cur = g_buckets[b];
    LONG prev = -1;
    while (cur >= 0) {
        if ((ULONG)cur == slot_idx) {
            if (prev < 0) {
                g_buckets[b] = g_prefixes[slot_idx].bucket_next;
            } else {
                g_prefixes[(ULONG)prev].bucket_next = g_prefixes[slot_idx].bucket_next;
            }
            g_prefixes[slot_idx].bucket_next = -1;
            return;
        }
        prev = cur;
        cur = g_prefixes[(ULONG)cur].bucket_next;
    }
}

/* ---- Internal prefix normalization ---- */

/*
 * Normalizes a prefix into canonical uppercase form with a single leading '\'
 * and no trailing '\' (except when the prefix is just "\").
 * Accepts either "\server\share\..." or "\\server\share\...".
 */
static ULONG mup_normalize_prefix_internal(const BYTE *in, ULONG in_len, BYTE *out, ULONG out_cap) {
    ULONG start = 0U;
    ULONG len;
    ULONG i;
    ULONG out_len = 0U;

    if (in == NULL || out == NULL || in_len == 0U || out_cap == 0U) {
        return 0U;
    }

    /* Collapse leading double backslash to single canonical leading '\'. */
    if (in_len >= 2U && in[0] == PATH_DELIMITER && in[1] == PATH_DELIMITER) {
        start = 1U;
    } else if (in[0] != PATH_DELIMITER) {
        if (out_cap < 1U) {
            return 0U;
        }
        out[out_len++] = PATH_DELIMITER;
    }

    len = in_len;
    /* Strip trailing backslashes except when leaving a lone root '\'. */
    while (len > start + 1U && in[len - 1U] == PATH_DELIMITER) {
        len--;
    }

    for (i = start; i < len; i++) {
        BYTE ch = mup_upcase_byte(in[i]);
        /* Collapse consecutive duplicate backslashes inside path. */
        if (ch == PATH_DELIMITER && out_len > 0U && out[out_len - 1U] == PATH_DELIMITER) {
            continue;
        }
        if (out_len >= out_cap) {
            return 0U;
        }
        out[out_len++] = ch;
    }

    if (out_len > 1U && out[out_len - 1U] == PATH_DELIMITER) {
        out_len--;
    }
    return out_len;
}

/* ---- Internal provider list ordering (base/fs/mup/fscontrl.c) ---- */

static void mup_rebuild_provider_order(void) {
    ULONG i;
    g_provider_order_len = 0U;

    for (i = 0U; i < MUP_MAX_PROVIDERS; i++) {
        ULONG pos;
        ULONG prio;
        if (!g_providers[i].in_use || !g_providers[i].registered) {
            continue;
        }
        prio = g_providers[i].priority;
        /* Insert sorted by ascending priority (lower number = higher priority). */
        pos = g_provider_order_len;
        while (pos > 0U) {
            ULONG prev_idx = g_provider_order[pos - 1U];
            if (prio < g_providers[prev_idx].priority) {
                g_provider_order[pos] = prev_idx;
                pos--;
            } else {
                break;
            }
        }
        g_provider_order[pos] = i;
        g_provider_order_len++;
    }
}

/* ---- Internal known prefix removal (base/fs/mup/create.c: MupRemoveKnownPrefixEntry) ---- */

static void mup_remove_prefix_slot(ULONG slot_idx) {
    MUP_KNOWN_PREFIX *kp = &g_prefixes[slot_idx];
    ULONG pid;

    if (!kp->in_use) {
        return;
    }
    if (kp->in_table) {
        mup_bucket_remove(slot_idx);
        kp->in_table = FALSE;
        if (g_prefix_count > 0U) {
            g_prefix_count--;
        }
    }

    pid = kp->provider_id;
    if (pid >= 1U && pid <= MUP_MAX_PROVIDERS) {
        MUP_UNC_PROVIDER *prov = &g_providers[pid - 1U];
        if (prov->in_use && prov->active_prefixes > 0U) {
            prov->active_prefixes--;
        }
    }

    kp->active = FALSE;
    kp->in_use = FALSE;
    kp->header.block_state = BlockStateClosing;
    kp->header.reference_count = 0U;
    kp->prefix_len = 0U;
    kp->last_used_time = 0ULL;
    kp->hit_count = 0U;
    kp->hash = 0U;
    kp->bucket = 0U;
    kp->bucket_next = -1;
}

static LONG mup_find_exact_prefix_slot(const BYTE *norm, ULONG norm_len, ULONG hash, ULONG bucket) {
    LONG cur = g_buckets[bucket];
    while (cur >= 0) {
        MUP_KNOWN_PREFIX *kp = &g_prefixes[(ULONG)cur];
        if (kp->in_use && kp->in_table && kp->hash == hash && kp->prefix_len == norm_len) {
            ULONG i;
            BOOLEAN same = TRUE;
            for (i = 0U; i < norm_len; i++) {
                if (kp->prefix[i] != norm[i]) {
                    same = FALSE;
                    break;
                }
            }
            if (same) {
                return cur;
            }
        }
        cur = kp->bucket_next;
    }
    return -1;
}

static void mup_ensure_init(void) {
    ULONG i;
    if (g_initialized) {
        return;
    }
    mup_memzero(g_providers, sizeof(g_providers));
    mup_memzero(g_prefixes, sizeof(g_prefixes));
    mup_memzero(g_provider_order, sizeof(g_provider_order));
    mup_memzero(g_scratch, sizeof(g_scratch));
    for (i = 0U; i < NO_OF_HASH_BUCKETS; i++) {
        g_buckets[i] = -1;
    }
    for (i = 0U; i < MUP_MAX_PREFIXES; i++) {
        g_prefixes[i].bucket_next = -1;
    }
    g_provider_order_len = 0U;
    g_provider_count = 0U;
    g_prefix_count = 0U;
    g_known_prefix_timeout = DEFAULT_PREFIX_TIMEOUT;
    g_stack_size = 3U;
    g_order_initialized = FALSE;
    g_enable_dfs = FALSE;
    g_cache_hits = 0U;
    g_cache_misses = 0U;
    g_expired_evictions = 0U;
    g_initialized = TRUE;
}

/* ---- Exported initialization and config ---- */

WASM_EXPORT
NTSTATUS mup_init(void) {
    g_initialized = FALSE;
    mup_ensure_init();
    return STATUS_SUCCESS;
}

WASM_EXPORT
BYTE *mup_get_scratch_ptr(void) {
    mup_ensure_init();
    return g_scratch;
}

WASM_EXPORT
ULONG mup_get_scratch_size(void) {
    return MUP_SCRATCH_SIZE;
}

WASM_EXPORT
ULONGLONG mup_get_prefix_timeout(void) {
    mup_ensure_init();
    return g_known_prefix_timeout;
}

WASM_EXPORT
void mup_set_prefix_timeout(ULONGLONG timeout_ticks) {
    mup_ensure_init();
    g_known_prefix_timeout = timeout_ticks;
}

/* base/fs/mup/block.c: MupCalculateTimeout */
WASM_EXPORT
ULONGLONG mup_calculate_timeout(ULONGLONG now) {
    mup_ensure_init();
    return now + g_known_prefix_timeout;
}

WASM_EXPORT
BYTE mup_get_stack_size(void) {
    mup_ensure_init();
    return g_stack_size;
}

WASM_EXPORT
BYTE mup_get_enable_dfs(void) {
    mup_ensure_init();
    return g_enable_dfs;
}

WASM_EXPORT
void mup_set_enable_dfs(BYTE enable) {
    mup_ensure_init();
    g_enable_dfs = enable ? TRUE : FALSE;
}

WASM_EXPORT
BYTE mup_get_order_initialized(void) {
    mup_ensure_init();
    return g_order_initialized;
}

WASM_EXPORT
void mup_set_order_initialized(BYTE initialized) {
    mup_ensure_init();
    g_order_initialized = initialized ? TRUE : FALSE;
}

/* ---- Exported hash functions (base/fs/mup/prefixp.h) ---- */

WASM_EXPORT
ULONG mup_hash_segment(const BYTE *seg, ULONG len, BYTE case_sensitive) {
    if (seg == NULL || len == 0U) {
        return 0U;
    }
    return mup_hash_bytes(seg, len, case_sensitive);
}

WASM_EXPORT
ULONG mup_hash_bucket(const BYTE *seg, ULONG len, BYTE case_sensitive) {
    if (seg == NULL || len == 0U) {
        return 0U;
    }
    return mup_hash_bytes(seg, len, case_sensitive) % NO_OF_HASH_BUCKETS;
}

/* ---- Exported ordered error selection (base/fs/mup/create.c:1745-1755) ---- */

WASM_EXPORT
NTSTATUS mup_select_ordered_error(NTSTATUS current_error, NTSTATUS new_error) {
    ULONG old_idx;
    ULONG new_idx;

    if (NT_SUCCESS(current_error)) {
        return new_error;
    }

    for (old_idx = 0U; g_ordered_error_list[old_idx] != 0U; old_idx++) {
        if (current_error == g_ordered_error_list[old_idx]) {
            break;
        }
    }

    for (new_idx = 0U; new_idx < old_idx; new_idx++) {
        if (new_error == g_ordered_error_list[new_idx]) {
            break;
        }
    }

    if (new_idx >= old_idx) {
        return new_error;
    }
    return current_error;
}

/* ---- Exported UNC path parsing and validation (base/fs/mup/create.c) ---- */

/*
 * Detects client-side mailslot paths of the form:
 *   \\server\mailslot\... or \server\mailslot\...
 * Matches base/fs/mup/create.c:636-656.
 */
WASM_EXPORT
BYTE mup_is_mailslot_path(const BYTE *path, ULONG len) {
    static const BYTE k_mailslot[8] = { 'M', 'A', 'I', 'L', 'S', 'L', 'O', 'T' };
    ULONG pos = 0U;

    if (path == NULL || len < 10U || path[0] != PATH_DELIMITER) {
        return FALSE;
    }

    pos = 1U;
    /* Support both \\server\mailslot and single-slash \server\mailslot. */
    if (pos < len && path[pos] == PATH_DELIMITER) {
        pos++;
    }

    /* Skip server component. */
    while (pos < len && path[pos] != PATH_DELIMITER) {
        pos++;
    }
    if (pos >= len || path[pos] != PATH_DELIMITER) {
        return FALSE;
    }
    pos++;

    if (len - pos < 8U) {
        return FALSE;
    }
    if (!mup_eq_ci(&path[pos], 8U, k_mailslot, 8U)) {
        return FALSE;
    }
    /* Must end at path boundary (end of string or '\'). */
    if (len - pos == 8U || path[pos + 8U] == PATH_DELIMITER) {
        return TRUE;
    }
    return FALSE;
}

WASM_EXPORT
NTSTATUS mup_parse_unc_path(const BYTE *path, ULONG len, MUP_UNC_PARTS *out) {
    static const BYTE k_mailslot[8] = { 'M', 'A', 'I', 'L', 'S', 'L', 'O', 'T' };
    ULONG pos = 0U;
    ULONG srv_start;
    ULONG srv_end;
    ULONG sh_start;
    ULONG sh_end;
    ULONG rest_start;
    ULONG i;
    BYTE double_slash = FALSE;

    if (path == NULL || out == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    mup_memzero(out, sizeof(*out));

    if (len == 0U) {
        return STATUS_INVALID_DEVICE_REQUEST;
    }
    if (path[0] != PATH_DELIMITER) {
        return STATUS_OBJECT_PATH_SYNTAX_BAD;
    }

    pos = 1U;
    if (pos < len && path[pos] == PATH_DELIMITER) {
        double_slash = TRUE;
        pos++;
    }

    /* Reject triple leading backslash. */
    if (pos >= len || path[pos] == PATH_DELIMITER) {
        return STATUS_OBJECT_PATH_SYNTAX_BAD;
    }

    /* Parse server name component. Allow lone '*' wildcard for broadcast mailslots. */
    srv_start = pos;
    if (pos < len && path[pos] == (BYTE)'*' && (pos + 1U == len || path[pos + 1U] == PATH_DELIMITER)) {
        pos++;
    } else {
        while (pos < len && path[pos] != PATH_DELIMITER) {
            if (mup_is_invalid_unc_name_char(path[pos])) {
                return STATUS_OBJECT_PATH_SYNTAX_BAD;
            }
            pos++;
        }
    }
    srv_end = pos;
    if (srv_end == srv_start) {
        return STATUS_BAD_NETWORK_PATH;
    }

    /* Require backslash separating server and share. */
    if (pos >= len || path[pos] != PATH_DELIMITER) {
        return STATUS_BAD_NETWORK_PATH;
    }
    pos++;

    /* Parse share name component. */
    sh_start = pos;
    while (pos < len && path[pos] != PATH_DELIMITER) {
        if (mup_is_invalid_unc_name_char(path[pos])) {
            return STATUS_OBJECT_PATH_SYNTAX_BAD;
        }
        pos++;
    }
    sh_end = pos;
    if (sh_end == sh_start) {
        return STATUS_BAD_NETWORK_NAME;
    }

    /* Compute remaining path after share. */
    if (pos < len && path[pos] == PATH_DELIMITER) {
        rest_start = pos + 1U;
    } else {
        rest_start = len;
    }

    /* Reject control characters in remainder. */
    for (i = rest_start; i < len; i++) {
        if (path[i] < 0x20U) {
            return STATUS_OBJECT_PATH_SYNTAX_BAD;
        }
    }

    out->server_offset = srv_start;
    out->server_len = srv_end - srv_start;
    out->share_offset = sh_start;
    out->share_len = sh_end - sh_start;
    out->prefix_offset = 0U;
    out->prefix_len = sh_end;
    out->rest_offset = rest_start;
    out->rest_len = len - rest_start;
    out->has_double_slash = double_slash;
    out->is_mailslot = mup_eq_ci(&path[sh_start], sh_end - sh_start, k_mailslot, 8U);

    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS mup_validate_unc_path(const BYTE *path, ULONG len) {
    MUP_UNC_PARTS parts;
    return mup_parse_unc_path(path, len, &parts);
}

WASM_EXPORT
ULONG mup_normalize_prefix(const BYTE *path, ULONG len, BYTE *out_buf, ULONG out_cap) {
    return mup_normalize_prefix_internal(path, len, out_buf, out_cap);
}

/* ---- Exported UNC provider registration (fscontrl.c / regsup.c) ---- */

WASM_EXPORT
ULONG mup_lookup_provider_by_name(const BYTE *name, ULONG name_len) {
    ULONG i;
    mup_ensure_init();
    if (name == NULL || name_len == 0U) {
        return 0U;
    }
    for (i = 0U; i < MUP_MAX_PROVIDERS; i++) {
        MUP_UNC_PROVIDER *p = &g_providers[i];
        if (p->in_use && mup_eq_ci(p->device_name, p->device_name_len, name, name_len)) {
            return p->id;
        }
    }
    return 0U;
}

WASM_EXPORT
NTSTATUS mup_register_provider(
    const BYTE *name,
    ULONG name_len,
    ULONG priority,
    BYTE mailslots_supported,
    ULONG *out_provider_id
) {
    ULONG i;
    LONG free_slot = -1;
    MUP_UNC_PROVIDER *p;

    mup_ensure_init();

    if (name == NULL || name_len == 0U || name_len > MUP_MAX_NAME_LEN) {
        return STATUS_INVALID_PARAMETER;
    }

    /* Check for existing unregistered or registered provider (regsup.c). */
    for (i = 0U; i < MUP_MAX_PROVIDERS; i++) {
        MUP_UNC_PROVIDER *cur = &g_providers[i];
        if (!cur->in_use) {
            if (free_slot < 0) {
                free_slot = (LONG)i;
            }
            continue;
        }
        if (mup_eq_ci(cur->device_name, cur->device_name_len, name, name_len)) {
            if (cur->registered) {
                if (out_provider_id != NULL) {
                    *out_provider_id = cur->id;
                }
                return STATUS_OBJECT_NAME_COLLISION;
            }
            /* Re-register previously unregistered provider slot. */
            cur->priority = priority;
            cur->mailslots_supported = mailslots_supported ? TRUE : FALSE;
            cur->registered = TRUE;
            cur->header.block_state = BlockStateActive;
            cur->header.reference_count = 1U;
            g_provider_count++;
            mup_rebuild_provider_order();
            if (out_provider_id != NULL) {
                *out_provider_id = cur->id;
            }
            return STATUS_SUCCESS;
        }
    }

    if (free_slot < 0) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    p = &g_providers[(ULONG)free_slot];
    mup_memzero(p, sizeof(*p));
    p->header.block_type = BlockTypeUncProvider;
    p->header.block_state = BlockStateActive;
    p->header.reference_count = 1U;
    p->header.block_size = (ULONG)sizeof(*p);
    p->id = (ULONG)free_slot + 1U;
    p->priority = priority;
    p->device_name_len = name_len;
    p->mailslots_supported = mailslots_supported ? TRUE : FALSE;
    p->registered = TRUE;
    p->in_use = TRUE;
    mup_memcpy(p->device_name, name, name_len);

    g_provider_count++;
    mup_rebuild_provider_order();

    if (out_provider_id != NULL) {
        *out_provider_id = p->id;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS mup_register_provider_default(
    const BYTE *name,
    ULONG name_len,
    BYTE mailslots_supported,
    ULONG *out_provider_id
) {
    return mup_register_provider(
        name,
        name_len,
        DEFAULT_PROVIDER_PRIORITY,
        mailslots_supported,
        out_provider_id
    );
}

WASM_EXPORT
ULONG mup_prefix_invalidate_provider(ULONG provider_id) {
    ULONG i;
    ULONG removed = 0U;
    mup_ensure_init();

    if (provider_id == 0U || provider_id > MUP_MAX_PROVIDERS) {
        return 0U;
    }
    for (i = 0U; i < MUP_MAX_PREFIXES; i++) {
        if (g_prefixes[i].in_use && g_prefixes[i].provider_id == provider_id) {
            mup_remove_prefix_slot(i);
            removed++;
        }
    }
    return removed;
}

WASM_EXPORT
NTSTATUS mup_deregister_provider(ULONG provider_id) {
    MUP_UNC_PROVIDER *p;
    mup_ensure_init();

    if (provider_id == 0U || provider_id > MUP_MAX_PROVIDERS) {
        return STATUS_INVALID_PARAMETER;
    }
    p = &g_providers[provider_id - 1U];
    if (!p->in_use || !p->registered) {
        return STATUS_OBJECT_NAME_NOT_FOUND;
    }

    (void)mup_prefix_invalidate_provider(provider_id);

    p->registered = FALSE;
    p->header.block_state = BlockStateClosing;
    p->header.reference_count = 0U;
    if (g_provider_count > 0U) {
        g_provider_count--;
    }
    mup_rebuild_provider_order();
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS mup_set_provider_priority(ULONG provider_id, ULONG priority) {
    MUP_UNC_PROVIDER *p;
    mup_ensure_init();

    if (provider_id == 0U || provider_id > MUP_MAX_PROVIDERS) {
        return STATUS_INVALID_PARAMETER;
    }
    p = &g_providers[provider_id - 1U];
    if (!p->in_use) {
        return STATUS_OBJECT_NAME_NOT_FOUND;
    }
    p->priority = priority;
    if (p->registered) {
        mup_rebuild_provider_order();
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
ULONG mup_get_provider_count(void) {
    mup_ensure_init();
    return g_provider_count;
}

WASM_EXPORT
ULONG mup_get_provider_at_rank(ULONG rank) {
    mup_ensure_init();
    if (rank >= g_provider_order_len) {
        return 0U;
    }
    return g_providers[g_provider_order[rank]].id;
}

WASM_EXPORT
ULONG mup_get_provider_priority(ULONG provider_id) {
    mup_ensure_init();
    if (provider_id == 0U || provider_id > MUP_MAX_PROVIDERS) {
        return 0xFFFFFFFFU;
    }
    if (!g_providers[provider_id - 1U].in_use) {
        return 0xFFFFFFFFU;
    }
    return g_providers[provider_id - 1U].priority;
}

WASM_EXPORT
BYTE mup_get_provider_mailslots(ULONG provider_id) {
    mup_ensure_init();
    if (provider_id == 0U || provider_id > MUP_MAX_PROVIDERS) {
        return FALSE;
    }
    if (!g_providers[provider_id - 1U].in_use) {
        return FALSE;
    }
    return g_providers[provider_id - 1U].mailslots_supported;
}

WASM_EXPORT
BYTE mup_get_provider_registered(ULONG provider_id) {
    mup_ensure_init();
    if (provider_id == 0U || provider_id > MUP_MAX_PROVIDERS) {
        return FALSE;
    }
    if (!g_providers[provider_id - 1U].in_use) {
        return FALSE;
    }
    return g_providers[provider_id - 1U].registered;
}

WASM_EXPORT
ULONG mup_get_provider_name(ULONG provider_id, BYTE *out_buf, ULONG out_cap) {
    MUP_UNC_PROVIDER *p;
    ULONG copy_len;
    mup_ensure_init();

    if (out_buf == NULL || out_cap == 0U) {
        return 0U;
    }
    if (provider_id == 0U || provider_id > MUP_MAX_PROVIDERS) {
        return 0U;
    }
    p = &g_providers[provider_id - 1U];
    if (!p->in_use) {
        return 0U;
    }
    copy_len = MUP_MIN(p->device_name_len, out_cap);
    mup_memcpy(out_buf, p->device_name, copy_len);
    return copy_len;
}

WASM_EXPORT
ULONG mup_get_broadcast_providers(ULONG *out_ids, ULONG max_ids) {
    ULONG i;
    ULONG count = 0U;
    mup_ensure_init();

    if (out_ids == NULL || max_ids == 0U) {
        return 0U;
    }
    for (i = 0U; i < g_provider_order_len && count < max_ids; i++) {
        MUP_UNC_PROVIDER *p = &g_providers[g_provider_order[i]];
        if (p->registered && p->mailslots_supported) {
            out_ids[count++] = p->id;
        }
    }
    return count;
}

/* ---- Exported prefix cache with longest-prefix match and TTL (create.c / prefix.c) ---- */

WASM_EXPORT
ULONG mup_prefix_expire_stale(ULONGLONG now) {
    ULONG i;
    ULONG evicted = 0U;
    mup_ensure_init();

    for (i = 0U; i < MUP_MAX_PREFIXES; i++) {
        if (g_prefixes[i].in_use && g_prefixes[i].in_table) {
            if (now >= g_prefixes[i].last_used_time) {
                mup_remove_prefix_slot(i);
                evicted++;
                g_expired_evictions++;
            }
        }
    }
    return evicted;
}

WASM_EXPORT
NTSTATUS mup_prefix_insert(const BYTE *prefix, ULONG len, ULONG provider_id, ULONGLONG now) {
    BYTE norm[MUP_MAX_PREFIX_LEN];
    ULONG norm_len;
    ULONG hash;
    ULONG bucket;
    LONG existing;
    LONG free_slot = -1;
    ULONG i;
    MUP_UNC_PROVIDER *prov;
    MUP_KNOWN_PREFIX *kp;

    mup_ensure_init();

    if (prefix == NULL || len == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    if (provider_id == 0U || provider_id > MUP_MAX_PROVIDERS) {
        return STATUS_INVALID_PARAMETER;
    }
    prov = &g_providers[provider_id - 1U];
    if (!prov->in_use || !prov->registered) {
        return STATUS_REDIRECTOR_NOT_STARTED;
    }

    norm_len = mup_normalize_prefix_internal(prefix, len, norm, MUP_MAX_PREFIX_LEN);
    if (norm_len == 0U) {
        return STATUS_OBJECT_PATH_SYNTAX_BAD;
    }

    hash = mup_hash_bytes(norm, norm_len, TRUE);
    bucket = hash % NO_OF_HASH_BUCKETS;

    existing = mup_find_exact_prefix_slot(norm, norm_len, hash, bucket);
    if (existing >= 0) {
        kp = &g_prefixes[(ULONG)existing];
        if (kp->provider_id != provider_id) {
            if (kp->provider_id >= 1U && kp->provider_id <= MUP_MAX_PROVIDERS) {
                MUP_UNC_PROVIDER *old_p = &g_providers[kp->provider_id - 1U];
                if (old_p->in_use && old_p->active_prefixes > 0U) {
                    old_p->active_prefixes--;
                }
            }
            kp->provider_id = provider_id;
            prov->active_prefixes++;
        }
        kp->last_used_time = mup_calculate_timeout(now);
        kp->active = TRUE;
        return STATUS_SUCCESS;
    }

    for (i = 0U; i < MUP_MAX_PREFIXES; i++) {
        if (!g_prefixes[i].in_use) {
            free_slot = (LONG)i;
            break;
        }
    }

    if (free_slot < 0) {
        /* Try reclaiming expired entries before failing. */
        if (mup_prefix_expire_stale(now) > 0U) {
            for (i = 0U; i < MUP_MAX_PREFIXES; i++) {
                if (!g_prefixes[i].in_use) {
                    free_slot = (LONG)i;
                    break;
                }
            }
        }
    }

    if (free_slot < 0) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    kp = &g_prefixes[(ULONG)free_slot];
    mup_memzero(kp, sizeof(*kp));
    kp->header.block_type = BlockTypeKnownPrefix;
    kp->header.block_state = BlockStateActive;
    kp->header.reference_count = 1U;
    kp->header.block_size = (ULONG)sizeof(*kp);
    kp->last_used_time = mup_calculate_timeout(now);
    kp->provider_id = provider_id;
    kp->prefix_len = norm_len;
    kp->hit_count = 0U;
    kp->hash = hash;
    kp->bucket = bucket;
    kp->bucket_next = -1;
    kp->in_table = TRUE;
    kp->active = TRUE;
    kp->in_use = TRUE;
    mup_memcpy(kp->prefix, norm, norm_len);

    mup_bucket_insert((ULONG)free_slot);
    g_prefix_count++;
    prov->active_prefixes++;

    return STATUS_SUCCESS;
}

/*
 * Performs longest-prefix lookup against the normalized path using the
 * 57-bucket prefix hash table. On each matching candidate:
 *   - If now >= last_used_time, removes the expired entry (create.c:621) and
 *     continues probing shorter prefixes.
 *   - Otherwise refreshes last_used_time = now + timeout (create.c:596),
 *     increments hit_count, and returns STATUS_SUCCESS.
 */
WASM_EXPORT
NTSTATUS mup_prefix_lookup(
    const BYTE *path,
    ULONG len,
    ULONGLONG now,
    ULONG *out_provider_id,
    ULONG *out_match_len,
    ULONG *out_hit_count
) {
    BYTE norm[MUP_MAX_PREFIX_LEN];
    ULONG norm_len;
    ULONG probe_len;

    mup_ensure_init();

    if (path == NULL || len == 0U) {
        return STATUS_INVALID_DEVICE_REQUEST;
    }

    norm_len = mup_normalize_prefix_internal(path, len, norm, MUP_MAX_PREFIX_LEN);
    if (norm_len == 0U) {
        g_cache_misses++;
        return STATUS_OBJECT_PATH_NOT_FOUND;
    }

    /* Probe from longest normalized path down to each '\' segment boundary. */
    probe_len = norm_len;
    for (;;) {
        ULONG hash = mup_hash_bytes(norm, probe_len, TRUE);
        ULONG bucket = hash % NO_OF_HASH_BUCKETS;
        LONG slot = mup_find_exact_prefix_slot(norm, probe_len, hash, bucket);

        if (slot >= 0) {
            MUP_KNOWN_PREFIX *kp = &g_prefixes[(ULONG)slot];
            if (now < kp->last_used_time) {
                kp->last_used_time = mup_calculate_timeout(now);
                kp->hit_count++;
                g_cache_hits++;
                if (out_provider_id != NULL) {
                    *out_provider_id = kp->provider_id;
                }
                if (out_match_len != NULL) {
                    *out_match_len = kp->prefix_len;
                }
                if (out_hit_count != NULL) {
                    *out_hit_count = kp->hit_count;
                }
                return STATUS_SUCCESS;
            }
            /* Timed out: remove stale entry and fall back to shorter prefix. */
            mup_remove_prefix_slot((ULONG)slot);
            g_expired_evictions++;
        }

        if (probe_len <= 1U) {
            break;
        }
        /* Step back to previous '\' boundary. */
        while (probe_len > 1U && norm[probe_len - 1U] != PATH_DELIMITER) {
            probe_len--;
        }
        if (probe_len > 1U && norm[probe_len - 1U] == PATH_DELIMITER) {
            probe_len--;
        } else {
            break;
        }
    }

    g_cache_misses++;
    return STATUS_OBJECT_PATH_NOT_FOUND;
}

/* base/fs/mup/create.c: MupFlushPrefixEntry */
WASM_EXPORT
BYTE mup_prefix_flush_entry(const BYTE *path, ULONG len) {
    BYTE norm[MUP_MAX_PREFIX_LEN];
    ULONG norm_len;
    ULONG probe_len;

    mup_ensure_init();

    if (path == NULL || len == 0U) {
        return FALSE;
    }

    norm_len = mup_normalize_prefix_internal(path, len, norm, MUP_MAX_PREFIX_LEN);
    if (norm_len == 0U) {
        return FALSE;
    }

    probe_len = norm_len;
    for (;;) {
        ULONG hash = mup_hash_bytes(norm, probe_len, TRUE);
        ULONG bucket = hash % NO_OF_HASH_BUCKETS;
        LONG slot = mup_find_exact_prefix_slot(norm, probe_len, hash, bucket);
        if (slot >= 0) {
            mup_remove_prefix_slot((ULONG)slot);
            return TRUE;
        }
        if (probe_len <= 1U) {
            break;
        }
        while (probe_len > 1U && norm[probe_len - 1U] != PATH_DELIMITER) {
            probe_len--;
        }
        if (probe_len > 1U && norm[probe_len - 1U] == PATH_DELIMITER) {
            probe_len--;
        } else {
            break;
        }
    }

    return FALSE;
}

/* base/fs/mup/create.c: MupInvalidatePrefixTable */
WASM_EXPORT
ULONG mup_prefix_invalidate_all(void) {
    ULONG i;
    ULONG removed = 0U;
    mup_ensure_init();

    for (i = 0U; i < MUP_MAX_PREFIXES; i++) {
        if (g_prefixes[i].in_use) {
            mup_remove_prefix_slot(i);
            removed++;
        }
    }
    return removed;
}

/* ---- Exported stats and inspection ---- */

WASM_EXPORT
ULONG mup_get_prefix_count(void) {
    mup_ensure_init();
    return g_prefix_count;
}

WASM_EXPORT
ULONG mup_get_cache_hits(void) {
    mup_ensure_init();
    return g_cache_hits;
}

WASM_EXPORT
ULONG mup_get_cache_misses(void) {
    mup_ensure_init();
    return g_cache_misses;
}

WASM_EXPORT
ULONG mup_get_expired_evictions(void) {
    mup_ensure_init();
    return g_expired_evictions;
}

WASM_EXPORT
NTSTATUS mup_get_prefix_info(ULONG slot_index, MUP_PREFIX_INFO *out) {
    MUP_KNOWN_PREFIX *kp;
    mup_ensure_init();

    if (out == NULL || slot_index >= MUP_MAX_PREFIXES) {
        return STATUS_INVALID_PARAMETER;
    }
    kp = &g_prefixes[slot_index];
    if (!kp->in_use) {
        return STATUS_OBJECT_NAME_NOT_FOUND;
    }
    out->last_used_time = kp->last_used_time;
    out->provider_id = kp->provider_id;
    out->prefix_len = kp->prefix_len;
    out->hit_count = kp->hit_count;
    out->hash = kp->hash;
    out->bucket = kp->bucket;
    out->in_table = kp->in_table;
    out->active = kp->active;
    out->reserved[0] = 0U;
    out->reserved[1] = 0U;
    return STATUS_SUCCESS;
}
