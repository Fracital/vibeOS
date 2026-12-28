/*
 * autodial.c - Windows XP SP1 RAS AutoDial Driver (rasacd.sys)
 * Freestanding C->WASM port of address hashing, failed-connection suppression
 * cache, pending notification FIFO queue, connection timer/FSM, and IOCTL
 * classifiers.
 *
 * Source references (NT 5.1 XPSP1):
 *   public/internal/net/inc/acd.h
 *     - ACD_ADDR_TYPE (ACD_ADDR_IP=0, ACD_ADDR_IPX=1, ACD_ADDR_NB=2,
 *       ACD_ADDR_INET=3, ACD_ADDR_MAX=4; slot 3 also used for IPv6 strings)
 *     - ACD_ADDR_IPX_LEN (6), ACD_ADDR_NB_LEN (16), ACD_ADDR_INET_LEN (1024)
 *     - ACD_NOTIFICATION_SUCCESS (0x00000001)
 *     - FILE_DEVICE_ACD (0x000000f1) and IOCTL_ACD_* control codes
 *   public/internal/net/inc/acdapi.h
 *     - IOCTL_INTERNAL_ACD_BIND, IOCTL_INTERNAL_ACD_UNBIND,
 *       IOCTL_INTERNAL_ACD_QUERY_STATE
 *   net/rras/ras/autodial/rasacd/table.h, table.c
 *     - NBUCKETS (13), HashString (sum of tolower(ch)^2 mod NBUCKETS)
 *   net/rras/ras/autodial/rasacd/timer.c
 *     - ACD_MAX_TIMER_CALLS (180), ACD_MAX_MISSED_PINGS (40),
 *       AcdConnectionTimer
 *   net/rras/ras/autodial/rasacd/api.c
 *     - MAX_ACD_REQUESTS (100), AcdEnable, AcdpDisableAddress,
 *       AcdpEnableAddress, AcdSignalCompletion
 *   net/rras/ras/autodial/rasacd/request.c
 *     - AcdNotificationRequestThread pending notification dispatch
 *   net/rras/ras/autodial/rasacd/ntdisp.c
 *     - AcdDispatchDeviceControl, AcdDispatchInternalDeviceControl
 *
 * ABI rules:
 *   - Exported parameters use uint32_t to avoid wasm32 signext i8 issues.
 *   - Large arrays are static to respect the 64 KiB wasm32 stack limit.
 *   - No libc imports: custom byte loops and no 64-bit multiplies.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 rasacd.sys constants                                        */
/* ------------------------------------------------------------------ */

/* public/internal/net/inc/acd.h: ACD_ADDR_TYPE */
#define ACD_ADDR_IP                    0u
#define ACD_ADDR_IPX                   1u
#define ACD_ADDR_NB                    2u
#define ACD_ADDR_INET                  3u
#define ACD_ADDR_MAX                   4u

#define ACD_ADDR_IP_LEN                4u
#define ACD_ADDR_IPX_LEN               6u
#define ACD_ADDR_NB_LEN                16u
#define ACD_ADDR_INET_LEN              1024u

#define ACD_NOTIFICATION_SUCCESS       0x00000001u

/* CTL_CODE(DeviceType, Function, Method, Access) */
#define FILE_DEVICE_ACD                0x000000F1u
#define ACD_METHOD_BUFFERED            0u
#define ACD_FILE_ANY_ACCESS            0u
#define ACD_FILE_READ_ACCESS           1u
#define ACD_FILE_WRITE_ACCESS          2u

#define ACD_CTL_CODE(fn, method, access) \
    (((FILE_DEVICE_ACD) << 16) | ((access) << 14) | ((fn) << 2) | (method))

/* public/internal/net/inc/acd.h */
#define IOCTL_ACD_RESET \
    ACD_CTL_CODE(0u, ACD_METHOD_BUFFERED, ACD_FILE_WRITE_ACCESS)
#define IOCTL_ACD_ENABLE \
    ACD_CTL_CODE(1u, ACD_METHOD_BUFFERED, ACD_FILE_WRITE_ACCESS)
#define IOCTL_ACD_NOTIFICATION \
    ACD_CTL_CODE(2u, ACD_METHOD_BUFFERED, ACD_FILE_READ_ACCESS)
#define IOCTL_ACD_KEEPALIVE \
    ACD_CTL_CODE(3u, ACD_METHOD_BUFFERED, ACD_FILE_READ_ACCESS)
#define IOCTL_ACD_COMPLETION \
    ACD_CTL_CODE(4u, ACD_METHOD_BUFFERED, ACD_FILE_WRITE_ACCESS)
#define IOCTL_ACD_CONNECT_ADDRESS \
    ACD_CTL_CODE(5u, ACD_METHOD_BUFFERED, ACD_FILE_READ_ACCESS)
#define IOCTL_ACD_ENABLE_ADDRESS \
    ACD_CTL_CODE(6u, ACD_METHOD_BUFFERED, ACD_FILE_WRITE_ACCESS)

/* public/internal/net/inc/acdapi.h */
#define IOCTL_INTERNAL_ACD_BIND \
    ACD_CTL_CODE(0x1234u, ACD_METHOD_BUFFERED, ACD_FILE_ANY_ACCESS)
#define IOCTL_INTERNAL_ACD_UNBIND \
    ACD_CTL_CODE(0x1235u, ACD_METHOD_BUFFERED, ACD_FILE_ANY_ACCESS)
#define IOCTL_INTERNAL_ACD_QUERY_STATE \
    ACD_CTL_CODE(0x1236u, ACD_METHOD_BUFFERED, ACD_FILE_ANY_ACCESS)

/* Classifier IDs returned by acd_ioctl_code_classify */
#define ACD_IOCTL_UNKNOWN              0u
#define ACD_IOCTL_RESET                1u
#define ACD_IOCTL_ENABLE               2u
#define ACD_IOCTL_NOTIFICATION         3u
#define ACD_IOCTL_KEEPALIVE            4u
#define ACD_IOCTL_COMPLETION           5u
#define ACD_IOCTL_CONNECT_ADDRESS      6u
#define ACD_IOCTL_ENABLE_ADDRESS       7u
#define ACD_IOCTL_INTERNAL_BIND        8u
#define ACD_IOCTL_INTERNAL_UNBIND      9u
#define ACD_IOCTL_INTERNAL_QUERY_STATE 10u

/* net/rras/ras/autodial/rasacd/table.h */
#define ACD_NBUCKETS                   13u

/* net/rras/ras/autodial/rasacd/timer.c */
#define ACD_MAX_TIMER_CALLS            180u
#define ACD_MAX_MISSED_PINGS           40u

/* net/rras/ras/autodial/rasacd/api.c */
#define ACD_MAX_REQUESTS               100u

/* Static table capacities */
#define ACD_KEY_MAX_LEN                64u
#define ACD_SUPPRESS_CACHE_MAX         32u
#define ACD_PENDING_QUEUE_MAX          16u
#define ACD_WORK_BUF_SIZE              256u

/* Exponential backoff cooldown defaults (milliseconds) */
#define ACD_COOLDOWN_BASE_MS           5000u
#define ACD_COOLDOWN_MAX_MS            300000u
#define ACD_PERMANENT_COOLDOWN         0xFFFFFFFFu
#define ACD_INVALID_VALUE              0xFFFFFFFFu

/* AutoDial service FSM states */
#define ACD_STATE_DISABLED             0u
#define ACD_STATE_IDLE                 1u
#define ACD_STATE_DIALING              2u
#define ACD_STATE_CONNECTED            3u
#define ACD_STATE_FAILED_COOLDOWN      4u

/* FNV-1a 32-bit constants */
#define ACD_FNV_OFFSET_BASIS           2166136261u
#define ACD_FNV_PRIME                  16777619u

/* ------------------------------------------------------------------ */
/* Data structures                                                    */
/* ------------------------------------------------------------------ */

typedef struct {
    uint8_t used;
    uint8_t manual_disable;
    uint8_t addr_type;
    uint8_t key_len;
    uint32_t hash;
    uint32_t last_fail_ms;
    uint32_t cooldown_ms;
    uint32_t fail_count;
    uint8_t key[ACD_KEY_MAX_LEN];
} AcdSuppressEntry;

typedef struct {
    uint8_t addr_type;
    uint8_t key_len;
    uint16_t reserved;
    uint32_t hash;
    uint32_t flags;
    uint32_t pid;
    uint8_t key[ACD_KEY_MAX_LEN];
} AcdPendingEntry;

/* ------------------------------------------------------------------ */
/* Static state (zero-initialized in WASM linear memory)              */
/* ------------------------------------------------------------------ */

static uint8_t g_work_buf[ACD_WORK_BUF_SIZE];

static AcdSuppressEntry g_suppress_cache[ACD_SUPPRESS_CACHE_MAX];
static uint32_t g_suppress_count = 0u;

static AcdPendingEntry g_pending_queue[ACD_PENDING_QUEUE_MAX];
static uint32_t g_queue_head = 0u;
static uint32_t g_queue_tail = 0u;
static uint32_t g_queue_count = 0u;
static uint32_t g_queue_dropped = 0u;

static uint32_t g_last_type = 0u;
static uint32_t g_last_flags = 0u;
static uint32_t g_last_pid = 0u;
static uint32_t g_last_hash = 0u;

static uint32_t g_fsm_state = ACD_STATE_IDLE;
static uint32_t g_enabled = 1u;
static uint32_t g_progress_ping = 0u;
static uint32_t g_timer_calls = 0u;
static uint32_t g_missed_pings = 0u;
static uint32_t g_connect_count = 0u;
static uint32_t g_cancel_count = 0u;

/* ------------------------------------------------------------------ */
/* Freestanding byte helpers (avoid memcpy/memset imports)            */
/* ------------------------------------------------------------------ */

static void acd_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void acd_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint8_t acd_tolower(uint8_t ch) {
    if (ch >= (uint8_t)'A' && ch <= (uint8_t)'Z') {
        return (uint8_t)(ch + 32u);
    }
    return ch;
}

static uint32_t acd_is_text_type(uint32_t addr_type) {
    return (addr_type == ACD_ADDR_NB || addr_type == ACD_ADDR_INET) ? 1u : 0u;
}

static uint32_t acd_effective_len(uint32_t addr_type, uint32_t len) {
    if (len == 0u) {
        return 0u;
    }
    if (addr_type == ACD_ADDR_IP && len > ACD_ADDR_IP_LEN) {
        return ACD_ADDR_IP_LEN;
    }
    if (addr_type == ACD_ADDR_IPX && len > ACD_ADDR_IPX_LEN) {
        return ACD_ADDR_IPX_LEN;
    }
    if (addr_type == ACD_ADDR_NB && len > ACD_ADDR_NB_LEN) {
        return ACD_ADDR_NB_LEN;
    }
    if (len > ACD_ADDR_INET_LEN) {
        return ACD_ADDR_INET_LEN;
    }
    return len;
}

static uint32_t acd_normalize_byte(uint32_t addr_type, uint8_t b) {
    if (acd_is_text_type(addr_type)) {
        return (uint32_t)acd_tolower(b);
    }
    return (uint32_t)b;
}

static uint32_t acd_compute_hash_raw(uint32_t addr_type, const uint8_t *src, uint32_t len) {
    uint32_t h = ACD_FNV_OFFSET_BASIS;
    uint32_t i;
    uint32_t eff = acd_effective_len(addr_type, len);

    h ^= (addr_type & 0xFFu);
    h *= ACD_FNV_PRIME;

    for (i = 0u; i < eff; i++) {
        uint8_t b = src[i];
        if (acd_is_text_type(addr_type) && b == 0u) {
            break;
        }
        h ^= acd_normalize_byte(addr_type, b);
        h *= ACD_FNV_PRIME;
    }
    return h;
}

static uint32_t acd_store_normalized_key(uint32_t addr_type, const uint8_t *src, uint32_t len, uint8_t *dst) {
    uint32_t eff = acd_effective_len(addr_type, len);
    uint32_t out_len = 0u;
    uint32_t i;

    if (eff > ACD_KEY_MAX_LEN) {
        eff = ACD_KEY_MAX_LEN;
    }
    for (i = 0u; i < eff; i++) {
        uint8_t b = src[i];
        if (acd_is_text_type(addr_type) && b == 0u) {
            break;
        }
        dst[out_len] = (uint8_t)acd_normalize_byte(addr_type, b);
        out_len++;
    }
    return out_len;
}

static uint32_t acd_keys_match(const AcdSuppressEntry *entry, uint32_t addr_type, uint32_t hash, const uint8_t *norm_key, uint32_t norm_len) {
    uint32_t i;
    if (!entry->used) {
        return 0u;
    }
    if (entry->addr_type != (uint8_t)addr_type) {
        return 0u;
    }
    if (entry->hash != hash) {
        return 0u;
    }
    if (entry->key_len != (uint8_t)norm_len) {
        return 0u;
    }
    for (i = 0u; i < norm_len; i++) {
        if (entry->key[i] != norm_key[i]) {
            return 0u;
        }
    }
    return 1u;
}

static int32_t acd_find_suppress_slot(uint32_t addr_type, uint32_t hash, const uint8_t *norm_key, uint32_t norm_len) {
    uint32_t i;
    for (i = 0u; i < ACD_SUPPRESS_CACHE_MAX; i++) {
        if (acd_keys_match(&g_suppress_cache[i], addr_type, hash, norm_key, norm_len)) {
            return (int32_t)i;
        }
    }
    return -1;
}

static int32_t acd_alloc_suppress_slot(uint32_t now_ms) {
    uint32_t i;
    uint32_t oldest_idx = 0u;
    uint32_t oldest_age = 0u;

    for (i = 0u; i < ACD_SUPPRESS_CACHE_MAX; i++) {
        if (!g_suppress_cache[i].used) {
            return (int32_t)i;
        }
    }
    /* Evict oldest non-manual entry, falling back to slot 0. */
    for (i = 0u; i < ACD_SUPPRESS_CACHE_MAX; i++) {
        uint32_t age = (uint32_t)(now_ms - g_suppress_cache[i].last_fail_ms);
        if (!g_suppress_cache[i].manual_disable && age >= oldest_age) {
            oldest_age = age;
            oldest_idx = i;
        }
    }
    return (int32_t)oldest_idx;
}

static uint32_t acd_calc_backoff_ms(uint32_t fail_count) {
    uint32_t ms = ACD_COOLDOWN_BASE_MS;
    uint32_t shift;
    if (fail_count <= 1u) {
        return ms;
    }
    shift = fail_count - 1u;
    if (shift > 6u) {
        return ACD_COOLDOWN_MAX_MS;
    }
    ms = ACD_COOLDOWN_BASE_MS << shift;
    if (ms > ACD_COOLDOWN_MAX_MS) {
        ms = ACD_COOLDOWN_MAX_MS;
    }
    return ms;
}

static void acd_clear_suppress_slot(uint32_t idx) {
    AcdSuppressEntry *e = &g_suppress_cache[idx];
    if (e->used && g_suppress_count > 0u) {
        g_suppress_count--;
    }
    e->used = 0u;
    e->manual_disable = 0u;
    e->addr_type = 0u;
    e->key_len = 0u;
    e->hash = 0u;
    e->last_fail_ms = 0u;
    e->cooldown_ms = 0u;
    e->fail_count = 0u;
    acd_zero_bytes(e->key, ACD_KEY_MAX_LEN);
}

static void acd_clear_pending_slot(uint32_t idx) {
    AcdPendingEntry *p = &g_pending_queue[idx];
    p->addr_type = 0u;
    p->key_len = 0u;
    p->reserved = 0u;
    p->hash = 0u;
    p->flags = 0u;
    p->pid = 0u;
    acd_zero_bytes(p->key, ACD_KEY_MAX_LEN);
}

static uint32_t acd_queue_flush_internal(void) {
    uint32_t flushed = g_queue_count;
    uint32_t i;
    for (i = 0u; i < ACD_PENDING_QUEUE_MAX; i++) {
        acd_clear_pending_slot(i);
    }
    g_queue_head = 0u;
    g_queue_tail = 0u;
    g_queue_count = 0u;
    return flushed;
}

static void acd_reset_timer_fields(void) {
    g_progress_ping = 0u;
    g_timer_calls = 0u;
    g_missed_pings = 0u;
}

/* ------------------------------------------------------------------ */
/* Work buffer & reset exports                                        */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t acd_get_work_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_work_buf[0];
}

WASM_EXPORT uint32_t acd_get_work_buf_size(void) {
    return ACD_WORK_BUF_SIZE;
}

WASM_EXPORT void acd_reset(void) {
    uint32_t i;
    for (i = 0u; i < ACD_SUPPRESS_CACHE_MAX; i++) {
        acd_clear_suppress_slot(i);
    }
    g_suppress_count = 0u;
    (void)acd_queue_flush_internal();
    g_queue_dropped = 0u;
    g_last_type = 0u;
    g_last_flags = 0u;
    g_last_pid = 0u;
    g_last_hash = 0u;
    g_enabled = 1u;
    g_fsm_state = ACD_STATE_IDLE;
    acd_reset_timer_fields();
    g_connect_count = 0u;
    g_cancel_count = 0u;
    acd_zero_bytes(g_work_buf, ACD_WORK_BUF_SIZE);
}

/* ------------------------------------------------------------------ */
/* ACD_ADDR classifier & hash helpers (acd.h, table.c)                */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t acd_addr_type_valid(uint32_t addr_type) {
    return (addr_type < ACD_ADDR_MAX) ? 1u : 0u;
}

WASM_EXPORT uint32_t acd_addr_expected_len(uint32_t addr_type) {
    switch (addr_type) {
    case ACD_ADDR_IP:
        return ACD_ADDR_IP_LEN;
    case ACD_ADDR_IPX:
        return ACD_ADDR_IPX_LEN;
    case ACD_ADDR_NB:
        return ACD_ADDR_NB_LEN;
    case ACD_ADDR_INET:
        return ACD_ADDR_INET_LEN;
    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t acd_addr_classify_bytes(uint32_t ptr, uint32_t len) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)ptr;
    uint32_t i;
    uint32_t has_inet_delim = 0u;
    uint32_t all_ascii_print = 1u;

    if (ptr == 0u || len == 0u || len > ACD_ADDR_INET_LEN) {
        return ACD_INVALID_VALUE;
    }
    if (len == ACD_ADDR_IP_LEN) {
        return ACD_ADDR_IP;
    }
    if (len == ACD_ADDR_IPX_LEN) {
        return ACD_ADDR_IPX;
    }
    for (i = 0u; i < len; i++) {
        uint8_t b = p[i];
        if (b == 0u) {
            break;
        }
        if (b == (uint8_t)'.' || b == (uint8_t)':') {
            has_inet_delim = 1u;
        }
        if (b < 0x20u || b > 0x7Eu) {
            all_ascii_print = 0u;
        }
    }
    if (len <= ACD_ADDR_NB_LEN && !has_inet_delim && all_ascii_print) {
        return ACD_ADDR_NB;
    }
    return ACD_ADDR_INET;
}

/* Matches net/rras/ras/autodial/rasacd/table.c:HashString mod NBUCKETS (13) */
WASM_EXPORT uint32_t acd_hash_table_bucket(uint32_t addr_type, uint32_t ptr, uint32_t len) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)ptr;
    uint32_t sum = 0u;
    uint32_t eff;
    uint32_t i;

    if (ptr == 0u || !acd_addr_type_valid(addr_type)) {
        return 0u;
    }
    eff = acd_effective_len(addr_type, len);
    for (i = 0u; i < eff; i++) {
        uint8_t b = p[i];
        uint32_t ch;
        if (acd_is_text_type(addr_type) && b == 0u) {
            break;
        }
        ch = acd_normalize_byte(addr_type, b);
        sum += ch * ch;
    }
    return sum % ACD_NBUCKETS;
}

WASM_EXPORT uint32_t acd_hash_key(uint32_t addr_type, uint32_t ptr, uint32_t len) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)ptr;
    if (ptr == 0u || len == 0u || !acd_addr_type_valid(addr_type)) {
        return 0u;
    }
    return acd_compute_hash_raw(addr_type, p, len);
}

/* ------------------------------------------------------------------ */
/* Failed-connection / AutoDial suppression cache (32 entries)        */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t acd_suppress_record_failure(uint32_t addr_type, uint32_t ptr, uint32_t len, uint32_t now_ms) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)ptr;
    uint8_t norm_key[ACD_KEY_MAX_LEN];
    uint32_t norm_len;
    uint32_t hash;
    int32_t idx;
    AcdSuppressEntry *e;

    if (ptr == 0u || len == 0u || !acd_addr_type_valid(addr_type)) {
        return 0u;
    }
    hash = acd_compute_hash_raw(addr_type, p, len);
    norm_len = acd_store_normalized_key(addr_type, p, len, norm_key);
    idx = acd_find_suppress_slot(addr_type, hash, norm_key, norm_len);
    if (idx < 0) {
        idx = acd_alloc_suppress_slot(now_ms);
        e = &g_suppress_cache[idx];
        if (!e->used) {
            g_suppress_count++;
        }
        e->used = 1u;
        e->manual_disable = 0u;
        e->addr_type = (uint8_t)addr_type;
        e->key_len = (uint8_t)norm_len;
        e->hash = hash;
        e->fail_count = 1u;
        acd_zero_bytes(e->key, ACD_KEY_MAX_LEN);
        acd_copy_bytes(e->key, norm_key, norm_len);
    } else {
        e = &g_suppress_cache[idx];
        e->fail_count++;
    }
    e->last_fail_ms = now_ms;
    e->cooldown_ms = acd_calc_backoff_ms(e->fail_count);
    return e->cooldown_ms;
}

WASM_EXPORT uint32_t acd_suppress_disable_address(uint32_t addr_type, uint32_t ptr, uint32_t len, uint32_t now_ms) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)ptr;
    uint8_t norm_key[ACD_KEY_MAX_LEN];
    uint32_t norm_len;
    uint32_t hash;
    int32_t idx;
    AcdSuppressEntry *e;

    if (ptr == 0u || len == 0u || !acd_addr_type_valid(addr_type)) {
        return 0u;
    }
    hash = acd_compute_hash_raw(addr_type, p, len);
    norm_len = acd_store_normalized_key(addr_type, p, len, norm_key);
    idx = acd_find_suppress_slot(addr_type, hash, norm_key, norm_len);
    if (idx < 0) {
        idx = acd_alloc_suppress_slot(now_ms);
        e = &g_suppress_cache[idx];
        if (!e->used) {
            g_suppress_count++;
        }
        e->used = 1u;
        e->addr_type = (uint8_t)addr_type;
        e->key_len = (uint8_t)norm_len;
        e->hash = hash;
        e->fail_count = 0u;
        acd_zero_bytes(e->key, ACD_KEY_MAX_LEN);
        acd_copy_bytes(e->key, norm_key, norm_len);
    } else {
        e = &g_suppress_cache[idx];
    }
    e->manual_disable = 1u;
    e->last_fail_ms = now_ms;
    e->cooldown_ms = ACD_PERMANENT_COOLDOWN;
    return 1u;
}

WASM_EXPORT uint32_t acd_suppress_enable_address(uint32_t addr_type, uint32_t ptr, uint32_t len) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)ptr;
    uint8_t norm_key[ACD_KEY_MAX_LEN];
    uint32_t norm_len;
    uint32_t hash;
    int32_t idx;

    if (ptr == 0u || len == 0u || !acd_addr_type_valid(addr_type)) {
        return 0u;
    }
    hash = acd_compute_hash_raw(addr_type, p, len);
    norm_len = acd_store_normalized_key(addr_type, p, len, norm_key);
    idx = acd_find_suppress_slot(addr_type, hash, norm_key, norm_len);
    if (idx < 0) {
        return 0u;
    }
    acd_clear_suppress_slot((uint32_t)idx);
    return 1u;
}

WASM_EXPORT uint32_t acd_suppress_should_dial(uint32_t addr_type, uint32_t ptr, uint32_t len, uint32_t now_ms) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)ptr;
    uint8_t norm_key[ACD_KEY_MAX_LEN];
    uint32_t norm_len;
    uint32_t hash;
    int32_t idx;
    const AcdSuppressEntry *e;
    uint32_t elapsed;

    if (ptr == 0u || len == 0u || !acd_addr_type_valid(addr_type)) {
        return 0u;
    }
    hash = acd_compute_hash_raw(addr_type, p, len);
    norm_len = acd_store_normalized_key(addr_type, p, len, norm_key);
    idx = acd_find_suppress_slot(addr_type, hash, norm_key, norm_len);
    if (idx < 0) {
        return 1u;
    }
    e = &g_suppress_cache[idx];
    if (e->manual_disable) {
        return 0u;
    }
    elapsed = (uint32_t)(now_ms - e->last_fail_ms);
    if (elapsed < e->cooldown_ms) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t acd_suppress_get_cooldown_ms(uint32_t addr_type, uint32_t ptr, uint32_t len, uint32_t now_ms) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)ptr;
    uint8_t norm_key[ACD_KEY_MAX_LEN];
    uint32_t norm_len;
    uint32_t hash;
    int32_t idx;
    const AcdSuppressEntry *e;
    uint32_t elapsed;

    if (ptr == 0u || len == 0u || !acd_addr_type_valid(addr_type)) {
        return 0u;
    }
    hash = acd_compute_hash_raw(addr_type, p, len);
    norm_len = acd_store_normalized_key(addr_type, p, len, norm_key);
    idx = acd_find_suppress_slot(addr_type, hash, norm_key, norm_len);
    if (idx < 0) {
        return 0u;
    }
    e = &g_suppress_cache[idx];
    if (e->manual_disable) {
        return ACD_PERMANENT_COOLDOWN;
    }
    elapsed = (uint32_t)(now_ms - e->last_fail_ms);
    if (elapsed >= e->cooldown_ms) {
        return 0u;
    }
    return e->cooldown_ms - elapsed;
}

WASM_EXPORT uint32_t acd_suppress_get_fail_count(uint32_t addr_type, uint32_t ptr, uint32_t len) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)ptr;
    uint8_t norm_key[ACD_KEY_MAX_LEN];
    uint32_t norm_len;
    uint32_t hash;
    int32_t idx;

    if (ptr == 0u || len == 0u || !acd_addr_type_valid(addr_type)) {
        return 0u;
    }
    hash = acd_compute_hash_raw(addr_type, p, len);
    norm_len = acd_store_normalized_key(addr_type, p, len, norm_key);
    idx = acd_find_suppress_slot(addr_type, hash, norm_key, norm_len);
    if (idx < 0) {
        return 0u;
    }
    return g_suppress_cache[idx].fail_count;
}

WASM_EXPORT uint32_t acd_suppress_expire(uint32_t now_ms) {
    uint32_t i;
    uint32_t evicted = 0u;
    for (i = 0u; i < ACD_SUPPRESS_CACHE_MAX; i++) {
        AcdSuppressEntry *e = &g_suppress_cache[i];
        if (!e->used || e->manual_disable) {
            continue;
        }
        if ((uint32_t)(now_ms - e->last_fail_ms) >= e->cooldown_ms) {
            acd_clear_suppress_slot(i);
            evicted++;
        }
    }
    return evicted;
}

WASM_EXPORT void acd_suppress_clear(void) {
    uint32_t i;
    for (i = 0u; i < ACD_SUPPRESS_CACHE_MAX; i++) {
        acd_clear_suppress_slot(i);
    }
    g_suppress_count = 0u;
}

WASM_EXPORT uint32_t acd_suppress_count(void) {
    return g_suppress_count;
}

/* ------------------------------------------------------------------ */
/* Pending AutoDial notification FIFO queue (16 entries)              */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t acd_queue_enqueue(uint32_t addr_type, uint32_t ptr, uint32_t len, uint32_t flags, uint32_t pid) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)ptr;
    AcdPendingEntry *slot;
    uint32_t norm_len;

    if (ptr == 0u || len == 0u || !acd_addr_type_valid(addr_type)) {
        return 0u;
    }
    if (g_queue_count >= ACD_PENDING_QUEUE_MAX) {
        g_queue_dropped++;
        return 0u;
    }
    slot = &g_pending_queue[g_queue_tail];
    slot->addr_type = (uint8_t)addr_type;
    slot->reserved = 0u;
    slot->flags = flags;
    slot->pid = pid;
    slot->hash = acd_compute_hash_raw(addr_type, p, len);
    acd_zero_bytes(slot->key, ACD_KEY_MAX_LEN);
    norm_len = acd_store_normalized_key(addr_type, p, len, slot->key);
    slot->key_len = (uint8_t)norm_len;

    g_queue_tail = (g_queue_tail + 1u) % ACD_PENDING_QUEUE_MAX;
    g_queue_count++;
    return 1u;
}

WASM_EXPORT uint32_t acd_queue_dequeue(uint32_t out_ptr, uint32_t out_max_len) {
    AcdPendingEntry *slot;
    uint32_t copy_len;

    if (g_queue_count == 0u) {
        return ACD_INVALID_VALUE;
    }
    slot = &g_pending_queue[g_queue_head];
    g_last_type = (uint32_t)slot->addr_type;
    g_last_flags = slot->flags;
    g_last_pid = slot->pid;
    g_last_hash = slot->hash;

    copy_len = (uint32_t)slot->key_len;
    if (copy_len > out_max_len) {
        copy_len = out_max_len;
    }
    if (out_ptr != 0u && copy_len > 0u) {
        acd_copy_bytes((uint8_t *)(uintptr_t)out_ptr, slot->key, copy_len);
    }

    acd_clear_pending_slot(g_queue_head);
    g_queue_head = (g_queue_head + 1u) % ACD_PENDING_QUEUE_MAX;
    g_queue_count--;
    return copy_len;
}

WASM_EXPORT uint32_t acd_queue_last_type(void) {
    return g_last_type;
}

WASM_EXPORT uint32_t acd_queue_last_flags(void) {
    return g_last_flags;
}

WASM_EXPORT uint32_t acd_queue_last_pid(void) {
    return g_last_pid;
}

WASM_EXPORT uint32_t acd_queue_last_hash(void) {
    return g_last_hash;
}

WASM_EXPORT uint32_t acd_queue_count(void) {
    return g_queue_count;
}

WASM_EXPORT uint32_t acd_queue_dropped(void) {
    return g_queue_dropped;
}

WASM_EXPORT uint32_t acd_queue_flush(void) {
    return acd_queue_flush_internal();
}

/* ------------------------------------------------------------------ */
/* AutoDial service FSM & timer monitor (api.c, timer.c)              */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t acd_fsm_get_state(void) {
    return g_fsm_state;
}

WASM_EXPORT uint32_t acd_fsm_set_enabled(uint32_t enabled) {
    if (enabled == 0u) {
        g_enabled = 0u;
        g_fsm_state = ACD_STATE_DISABLED;
        /* Matches api.c:AcdEnable clearing requests on disable */
        (void)acd_queue_flush_internal();
        acd_reset_timer_fields();
    } else {
        g_enabled = 1u;
        if (g_fsm_state == ACD_STATE_DISABLED) {
            g_fsm_state = ACD_STATE_IDLE;
        }
    }
    return g_fsm_state;
}

WASM_EXPORT uint32_t acd_fsm_begin_dial(void) {
    if (!g_enabled) {
        return g_fsm_state;
    }
    if (g_fsm_state == ACD_STATE_IDLE || g_fsm_state == ACD_STATE_FAILED_COOLDOWN) {
        g_fsm_state = ACD_STATE_DIALING;
        acd_reset_timer_fields();
        g_connect_count++;
    }
    return g_fsm_state;
}

WASM_EXPORT uint32_t acd_fsm_keepalive(void) {
    if (g_fsm_state == ACD_STATE_DIALING) {
        g_progress_ping = 1u;
        g_missed_pings = 0u;
    }
    return g_fsm_state;
}

/* Matches net/rras/ras/autodial/rasacd/timer.c:AcdConnectionTimer */
WASM_EXPORT uint32_t acd_fsm_timer_tick(void) {
    if (g_fsm_state != ACD_STATE_DIALING) {
        return g_fsm_state;
    }
    g_timer_calls++;
    if (g_progress_ping) {
        g_missed_pings = 0u;
        g_progress_ping = 0u;
    } else {
        g_missed_pings++;
    }
    if (g_timer_calls >= ACD_MAX_TIMER_CALLS || g_missed_pings >= ACD_MAX_MISSED_PINGS) {
        g_fsm_state = ACD_STATE_FAILED_COOLDOWN;
        g_cancel_count++;
    }
    return g_fsm_state;
}

WASM_EXPORT uint32_t acd_fsm_complete(uint32_t success) {
    if (g_fsm_state == ACD_STATE_DIALING) {
        if (success != 0u) {
            g_fsm_state = ACD_STATE_CONNECTED;
        } else {
            g_fsm_state = ACD_STATE_FAILED_COOLDOWN;
            g_cancel_count++;
        }
        acd_reset_timer_fields();
    }
    return g_fsm_state;
}

WASM_EXPORT uint32_t acd_fsm_disconnect(void) {
    if (g_fsm_state == ACD_STATE_CONNECTED || g_fsm_state == ACD_STATE_DIALING) {
        g_fsm_state = g_enabled ? ACD_STATE_IDLE : ACD_STATE_DISABLED;
        acd_reset_timer_fields();
    }
    return g_fsm_state;
}

WASM_EXPORT uint32_t acd_fsm_cooldown_expired(void) {
    if (g_fsm_state == ACD_STATE_FAILED_COOLDOWN) {
        g_fsm_state = g_enabled ? ACD_STATE_IDLE : ACD_STATE_DISABLED;
    }
    return g_fsm_state;
}

WASM_EXPORT uint32_t acd_fsm_get_timer_calls(void) {
    return g_timer_calls;
}

WASM_EXPORT uint32_t acd_fsm_get_missed_pings(void) {
    return g_missed_pings;
}

WASM_EXPORT uint32_t acd_fsm_get_connect_count(void) {
    return g_connect_count;
}

WASM_EXPORT uint32_t acd_fsm_get_cancel_count(void) {
    return g_cancel_count;
}

/* ------------------------------------------------------------------ */
/* IOCTL_ACD_* classifier (acd.h, acdapi.h, ntdisp.c)                 */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t acd_ioctl_device_type(uint32_t ioctl_code) {
    return (ioctl_code >> 16) & 0xFFFFu;
}

WASM_EXPORT uint32_t acd_ioctl_code_classify(uint32_t ioctl_code) {
    switch (ioctl_code) {
    case IOCTL_ACD_RESET:
        return ACD_IOCTL_RESET;
    case IOCTL_ACD_ENABLE:
        return ACD_IOCTL_ENABLE;
    case IOCTL_ACD_NOTIFICATION:
        return ACD_IOCTL_NOTIFICATION;
    case IOCTL_ACD_KEEPALIVE:
        return ACD_IOCTL_KEEPALIVE;
    case IOCTL_ACD_COMPLETION:
        return ACD_IOCTL_COMPLETION;
    case IOCTL_ACD_CONNECT_ADDRESS:
        return ACD_IOCTL_CONNECT_ADDRESS;
    case IOCTL_ACD_ENABLE_ADDRESS:
        return ACD_IOCTL_ENABLE_ADDRESS;
    case IOCTL_INTERNAL_ACD_BIND:
        return ACD_IOCTL_INTERNAL_BIND;
    case IOCTL_INTERNAL_ACD_UNBIND:
        return ACD_IOCTL_INTERNAL_UNBIND;
    case IOCTL_INTERNAL_ACD_QUERY_STATE:
        return ACD_IOCTL_INTERNAL_QUERY_STATE;
    default:
        return ACD_IOCTL_UNKNOWN;
    }
}

WASM_EXPORT uint32_t acd_ioctl_is_internal(uint32_t ioctl_code) {
    uint32_t id = acd_ioctl_code_classify(ioctl_code);
    return (id >= ACD_IOCTL_INTERNAL_BIND && id <= ACD_IOCTL_INTERNAL_QUERY_STATE) ? 1u : 0u;
}

WASM_EXPORT uint32_t acd_ioctl_get_code(uint32_t id) {
    switch (id) {
    case ACD_IOCTL_RESET:
        return IOCTL_ACD_RESET;
    case ACD_IOCTL_ENABLE:
        return IOCTL_ACD_ENABLE;
    case ACD_IOCTL_NOTIFICATION:
        return IOCTL_ACD_NOTIFICATION;
    case ACD_IOCTL_KEEPALIVE:
        return IOCTL_ACD_KEEPALIVE;
    case ACD_IOCTL_COMPLETION:
        return IOCTL_ACD_COMPLETION;
    case ACD_IOCTL_CONNECT_ADDRESS:
        return IOCTL_ACD_CONNECT_ADDRESS;
    case ACD_IOCTL_ENABLE_ADDRESS:
        return IOCTL_ACD_ENABLE_ADDRESS;
    case ACD_IOCTL_INTERNAL_BIND:
        return IOCTL_INTERNAL_ACD_BIND;
    case ACD_IOCTL_INTERNAL_UNBIND:
        return IOCTL_INTERNAL_ACD_UNBIND;
    case ACD_IOCTL_INTERNAL_QUERY_STATE:
        return IOCTL_INTERNAL_ACD_QUERY_STATE;
    default:
        return 0u;
    }
}
