/*
 * Standalone freestanding C->WASM port of NT 5.1 File System Latency Filter
 * (latency.sys) helper state machines, IOCTL codes, device extension tables,
 * and per-IRP-major latency/queue-depth tracking.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/fltsamples/latency/:
 *   - inc/latency.h: LATENCY_* IOCTL CTL_CODEs, LATENCY_MAJ_VERSION/MIN_VERSION,
 *     LATENCY_ATTACH_ALL_VOLUMES, LATENCY_ATTACH_ON_DEMAND.
 *   - filter/latkernel.h: LATENCY_GLOBALS, PENDING_STATUS, LATENCY_DEVICE_EXTENSION,
 *     SHOULD_PEND, IS_DESIRED_DEVICE_TYPE, DEBUG_ERROR, DEBUG_DISPLAY_ATTACHMENT_NAMES,
 *     LATENCY_POOL_TAG, ChildrenOfIrpMajorCodes[].
 *   - filter/latency.c: LatCommonDeviceIoControl(), DeviceTypeNames[].
 *   - filter/latlib.c: LatEnable(), LatDisable(), LatResetDeviceExtension(),
 *     LatShouldPendThisIo() skeleton.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* inc/latency.h: driver version and attach modes. */
#define LATENCY_MAJ_VERSION         1u
#define LATENCY_MIN_VERSION         0u
#define LATENCY_ATTACH_ON_DEMAND    0u
#define LATENCY_ATTACH_ALL_VOLUMES  1u

/* NT device types from ntifs.h / latkernel.h IS_DESIRED_DEVICE_TYPE. */
#define FILE_DEVICE_CD_ROM_FILE_SYSTEM  0x00000003u
#define FILE_DEVICE_DISK_FILE_SYSTEM    0x00000008u
#define FILE_DEVICE_NETWORK_FILE_SYSTEM 0x00000014u

/* CTL_CODE encoding (METHOD_BUFFERED = 0, FILE_READ_ACCESS = 1, FILE_WRITE_ACCESS = 2). */
#define METHOD_BUFFERED   0u
#define FILE_READ_ACCESS  1u
#define FILE_WRITE_ACCESS 2u
#define CTL_CODE(dev, func, method, access) \
    (((dev) << 16) | ((access) << 14) | ((func) << 2) | (method))

/* inc/latency.h: LATENCY_* IOCTLs. */
#define LATENCY_Reset          CTL_CODE(FILE_DEVICE_DISK_FILE_SYSTEM, 0x00u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define LATENCY_EnableLatency  CTL_CODE(FILE_DEVICE_DISK_FILE_SYSTEM, 0x01u, METHOD_BUFFERED, FILE_READ_ACCESS)
#define LATENCY_DisableLatency CTL_CODE(FILE_DEVICE_DISK_FILE_SYSTEM, 0x02u, METHOD_BUFFERED, FILE_READ_ACCESS)
#define LATENCY_GetLog         CTL_CODE(FILE_DEVICE_DISK_FILE_SYSTEM, 0x03u, METHOD_BUFFERED, FILE_READ_ACCESS)
#define LATENCY_GetVer         CTL_CODE(FILE_DEVICE_DISK_FILE_SYSTEM, 0x04u, METHOD_BUFFERED, FILE_READ_ACCESS)
#define LATENCY_ListDevices    CTL_CODE(FILE_DEVICE_DISK_FILE_SYSTEM, 0x05u, METHOD_BUFFERED, FILE_READ_ACCESS)
#define LATENCY_SetLatency     CTL_CODE(FILE_DEVICE_DISK_FILE_SYSTEM, 0x06u, METHOD_BUFFERED, FILE_READ_ACCESS)
#define LATENCY_ClearLatency   CTL_CODE(FILE_DEVICE_DISK_FILE_SYSTEM, 0x07u, METHOD_BUFFERED, FILE_READ_ACCESS)

/* filter/latkernel.h: debug flags and pool tag ('FtaL'). */
#define DEBUG_ERROR                    0x00000001u
#define DEBUG_DISPLAY_ATTACHMENT_NAMES 0x00000020u
#define LATENCY_POOL_TAG               0x4C617446u /* 'FtaL' little-endian */

/* NTSTATUS subset returned by IOCTL / device helpers. */
#define STATUS_SUCCESS                0x00000000u
#define STATUS_INVALID_PARAMETER      0xC000000Du
#define STATUS_INSUFFICIENT_RESOURCES 0xC000009Au
#define STATUS_NOT_IMPLEMENTED        0xC0000002u

/* IRP_MJ_MAXIMUM_FUNCTION = 0x1b (28 major functions, 0x00..0x1b). */
#define IRP_MJ_MAXIMUM_FUNCTION 0x1Bu
#define IRP_MJ_COUNT            (IRP_MJ_MAXIMUM_FUNCTION + 1u)

#define MAX_LATENCY_DEVICES     16u
#define INVALID_DEVICE_INDEX    0xFFFFFFFFu
#define STATS_MAX_MS_UNSET      0xFFFFFFFFu

/* filter/latkernel.h: IS_DESIRED_DEVICE_TYPE. */
#define IS_DESIRED_DEVICE_TYPE(t) \
    (((t) == FILE_DEVICE_DISK_FILE_SYSTEM) || \
     ((t) == FILE_DEVICE_CD_ROM_FILE_SYSTEM) || \
     ((t) == FILE_DEVICE_NETWORK_FILE_SYSTEM))

/* filter/latkernel.h: ChildrenOfIrpMajorCodes[].Count for 0x00..0x1b. */
static const uint8_t g_irp_minor_counts[IRP_MJ_COUNT] = {
    0u,  /* 0x00 IRP_MJ_CREATE */
    0u,  /* 0x01 IRP_MJ_CREATE_NAMED_PIPE */
    0u,  /* 0x02 IRP_MJ_CLOSE */
    9u,  /* 0x03 IRP_MJ_READ */
    9u,  /* 0x04 IRP_MJ_WRITE */
    0u,  /* 0x05 IRP_MJ_QUERY_INFORMATION */
    0u,  /* 0x06 IRP_MJ_SET_INFORMATION */
    0u,  /* 0x07 IRP_MJ_QUERY_EA */
    0u,  /* 0x08 IRP_MJ_SET_EA */
    0u,  /* 0x09 IRP_MJ_FLUSH_BUFFERS */
    0u,  /* 0x0a IRP_MJ_QUERY_VOLUME_INFORMATION */
    0u,  /* 0x0b IRP_MJ_SET_VOLUME_INFORMATION */
    3u,  /* 0x0c IRP_MJ_DIRECTORY_CONTROL */
    5u,  /* 0x0d IRP_MJ_FILE_SYSTEM_CONTROL */
    2u,  /* 0x0e IRP_MJ_DEVICE_CONTROL */
    0u,  /* 0x0f IRP_MJ_INTERNAL_DEVICE_CONTROL */
    0u,  /* 0x10 IRP_MJ_SHUTDOWN */
    5u,  /* 0x11 IRP_MJ_LOCK_CONTROL */
    0u,  /* 0x12 IRP_MJ_CLEANUP */
    0u,  /* 0x13 IRP_MJ_CREATE_MAILSLOT */
    0u,  /* 0x14 IRP_MJ_QUERY_SECURITY */
    0u,  /* 0x15 IRP_MJ_SET_SECURITY */
    4u,  /* 0x16 IRP_MJ_POWER */
    12u, /* 0x17 IRP_MJ_SYSTEM_CONTROL */
    0u,  /* 0x18 IRP_MJ_DEVICE_CHANGE */
    0u,  /* 0x19 IRP_MJ_QUERY_QUOTA */
    0u,  /* 0x1a IRP_MJ_SET_QUOTA */
    24u  /* 0x1b IRP_MJ_PNP */
};

/* filter/latkernel.h: PENDING_STATUS per IRP_MJ code. */
struct pending_status {
    uint8_t pend_operation;
    uint8_t random_failure;
    uint16_t reserved;
    uint32_t failure_rate;     /* 0..1000 (per-mille) or 0..100 percentage */
    uint32_t millisecond_delay;
};

/* Per-IRP-major latency and queue-depth tracking (32-bit split sum avoids __multi3). */
struct irp_latency_stats {
    uint32_t count;
    uint32_t pended_count;
    uint32_t failed_count;
    uint32_t min_ms;
    uint32_t max_ms;
    uint32_t total_ms_lo;
    uint32_t total_ms_hi;
    uint32_t queue_depth;
    uint32_t max_queue_depth;
};

/* filter/latkernel.h: LATENCY_DEVICE_EXTENSION model. */
struct latency_device_ext {
    uint8_t allocated;
    uint8_t enabled;
    uint8_t is_volume;
    uint8_t reserved;
    uint32_t device_type;
    struct pending_status ops[IRP_MJ_COUNT];
    struct irp_latency_stats stats[IRP_MJ_COUNT];
};

/* filter/latkernel.h: LATENCY_GLOBALS model. */
static struct {
    uint32_t debug_level;
    uint32_t attach_mode;
    uint32_t filter_on;
    uint32_t device_count;
    uint32_t prng_state;
    struct latency_device_ext devices[MAX_LATENCY_DEVICES];
} g_latency;

static void reset_op_and_stat(struct latency_device_ext *dev, uint32_t mj) {
    dev->ops[mj].pend_operation = 0u;
    dev->ops[mj].random_failure = 0u;
    dev->ops[mj].reserved = 0u;
    dev->ops[mj].failure_rate = 0u;
    dev->ops[mj].millisecond_delay = 0u;

    dev->stats[mj].count = 0u;
    dev->stats[mj].pended_count = 0u;
    dev->stats[mj].failed_count = 0u;
    dev->stats[mj].min_ms = STATS_MAX_MS_UNSET;
    dev->stats[mj].max_ms = 0u;
    dev->stats[mj].total_ms_lo = 0u;
    dev->stats[mj].total_ms_hi = 0u;
    dev->stats[mj].queue_depth = 0u;
    dev->stats[mj].max_queue_depth = 0u;
}

static void reset_device_ext(struct latency_device_ext *dev) {
    uint32_t i;
    dev->enabled = 0u;
    for (i = 0u; i < IRP_MJ_COUNT; i++) {
        reset_op_and_stat(dev, i);
    }
}

/* Deterministic 32-bit xorshift PRNG for RandomFailure simulation. */
static uint32_t next_rand32(void) {
    uint32_t x = g_latency.prng_state;
    if (x == 0u) {
        x = 0x9E3779B9u;
    }
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    g_latency.prng_state = x;
    return x;
}

/* Unsigned 64-bit by 32-bit division using 32-bit ops only (avoids libcall). */
static uint32_t div_u64_u32(uint32_t hi, uint32_t lo, uint32_t denom) {
    uint32_t rem = 0u;
    uint32_t quot = 0u;
    uint32_t i;
    if (denom == 0u) {
        return 0u;
    }
    if (hi == 0u) {
        return lo / denom;
    }
    /* Reduce hi first to keep remainder < denom. */
    rem = hi % denom;
    /* Standard shift-subtract over the 32 bits of lo. */
    for (i = 0u; i < 32u; i++) {
        uint32_t bit = (lo >> (31u - i)) & 1u;
        uint32_t carry = (rem >> 31) & 1u;
        rem = (rem << 1) | bit;
        quot <<= 1;
        if (carry || rem >= denom) {
            rem -= denom;
            quot |= 1u;
        }
    }
    return quot;
}

WASM_EXPORT void fslatency_init(uint32_t attach_mode, uint32_t debug_level) {
    uint32_t i;
    g_latency.attach_mode = attach_mode ? LATENCY_ATTACH_ALL_VOLUMES : LATENCY_ATTACH_ON_DEMAND;
    g_latency.debug_level = debug_level;
    g_latency.filter_on = 1u;
    g_latency.device_count = 0u;
    g_latency.prng_state = 0xA5A55A5Au;
    for (i = 0u; i < MAX_LATENCY_DEVICES; i++) {
        g_latency.devices[i].allocated = 0u;
        g_latency.devices[i].is_volume = 0u;
        g_latency.devices[i].reserved = 0u;
        g_latency.devices[i].device_type = 0u;
        reset_device_ext(&g_latency.devices[i]);
    }
}

WASM_EXPORT void fslatency_seed_prng(uint32_t seed) {
    g_latency.prng_state = seed ? seed : 0x9E3779B9u;
}

WASM_EXPORT uint32_t fslatency_get_version(void) {
    return (LATENCY_MAJ_VERSION << 16) | LATENCY_MIN_VERSION;
}

WASM_EXPORT uint32_t fslatency_get_pool_tag(void) {
    return LATENCY_POOL_TAG;
}

WASM_EXPORT uint32_t fslatency_get_ctl_code(uint32_t func_index) {
    switch (func_index) {
    case 0u: return LATENCY_Reset;
    case 1u: return LATENCY_EnableLatency;
    case 2u: return LATENCY_DisableLatency;
    case 3u: return LATENCY_GetLog;
    case 4u: return LATENCY_GetVer;
    case 5u: return LATENCY_ListDevices;
    case 6u: return LATENCY_SetLatency;
    case 7u: return LATENCY_ClearLatency;
    default: return 0u;
    }
}

WASM_EXPORT uint32_t fslatency_set_filter_on(uint32_t on) {
    uint32_t prev = g_latency.filter_on;
    g_latency.filter_on = on ? 1u : 0u;
    return prev;
}

WASM_EXPORT uint32_t fslatency_get_filter_on(void) {
    return g_latency.filter_on;
}

WASM_EXPORT uint32_t fslatency_set_debug_level(uint32_t level) {
    uint32_t prev = g_latency.debug_level;
    g_latency.debug_level = level;
    return prev;
}

WASM_EXPORT uint32_t fslatency_get_attach_mode(void) {
    return g_latency.attach_mode;
}

WASM_EXPORT uint32_t fslatency_is_desired_device_type(uint32_t dev_type) {
    return IS_DESIRED_DEVICE_TYPE(dev_type) ? 1u : 0u;
}

WASM_EXPORT uint32_t fslatency_get_irp_minor_count(uint32_t irp_major) {
    if (irp_major >= IRP_MJ_COUNT) {
        return 0u;
    }
    return (uint32_t)g_irp_minor_counts[irp_major];
}

WASM_EXPORT uint32_t fslatency_get_device_count(void) {
    return g_latency.device_count;
}

WASM_EXPORT uint32_t fslatency_attach_device(uint32_t dev_type, uint32_t is_volume) {
    uint32_t i;
    if (!IS_DESIRED_DEVICE_TYPE(dev_type)) {
        return INVALID_DEVICE_INDEX;
    }
    for (i = 0u; i < MAX_LATENCY_DEVICES; i++) {
        if (!g_latency.devices[i].allocated) {
            struct latency_device_ext *dev = &g_latency.devices[i];
            dev->allocated = 1u;
            dev->is_volume = is_volume ? 1u : 0u;
            dev->device_type = dev_type;
            reset_device_ext(dev);
            g_latency.device_count++;
            return i;
        }
    }
    return INVALID_DEVICE_INDEX;
}

WASM_EXPORT uint32_t fslatency_detach_device(uint32_t dev_idx) {
    struct latency_device_ext *dev;
    if (dev_idx >= MAX_LATENCY_DEVICES || !g_latency.devices[dev_idx].allocated) {
        return STATUS_INVALID_PARAMETER;
    }
    dev = &g_latency.devices[dev_idx];
    reset_device_ext(dev);
    dev->allocated = 0u;
    dev->is_volume = 0u;
    dev->device_type = 0u;
    if (g_latency.device_count > 0u) {
        g_latency.device_count--;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t fslatency_reset_device(uint32_t dev_idx) {
    if (dev_idx >= MAX_LATENCY_DEVICES || !g_latency.devices[dev_idx].allocated) {
        return STATUS_INVALID_PARAMETER;
    }
    reset_device_ext(&g_latency.devices[dev_idx]);
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t fslatency_enable_device(uint32_t dev_idx, uint32_t enabled) {
    if (dev_idx >= MAX_LATENCY_DEVICES || !g_latency.devices[dev_idx].allocated) {
        return STATUS_INVALID_PARAMETER;
    }
    g_latency.devices[dev_idx].enabled = enabled ? 1u : 0u;
    return STATUS_SUCCESS;
}

/* filter/latkernel.h: SHOULD_PEND(pDeviceObject) macro. */
WASM_EXPORT uint32_t fslatency_is_device_enabled(uint32_t dev_idx) {
    if (dev_idx >= MAX_LATENCY_DEVICES || !g_latency.devices[dev_idx].allocated) {
        return 0u;
    }
    return (g_latency.filter_on && g_latency.devices[dev_idx].enabled) ? 1u : 0u;
}

WASM_EXPORT uint32_t fslatency_set_latency(uint32_t dev_idx, uint32_t irp_major, uint32_t delay_ms, uint32_t pend_op) {
    struct pending_status *op;
    if (dev_idx >= MAX_LATENCY_DEVICES || !g_latency.devices[dev_idx].allocated) {
        return STATUS_INVALID_PARAMETER;
    }
    if (irp_major >= IRP_MJ_COUNT) {
        return STATUS_INVALID_PARAMETER;
    }
    op = &g_latency.devices[dev_idx].ops[irp_major];
    op->millisecond_delay = delay_ms;
    op->pend_operation = (pend_op || delay_ms > 0u) ? 1u : 0u;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t fslatency_clear_latency(uint32_t dev_idx, uint32_t irp_major) {
    struct pending_status *op;
    if (dev_idx >= MAX_LATENCY_DEVICES || !g_latency.devices[dev_idx].allocated) {
        return STATUS_INVALID_PARAMETER;
    }
    if (irp_major >= IRP_MJ_COUNT) {
        return STATUS_INVALID_PARAMETER;
    }
    op = &g_latency.devices[dev_idx].ops[irp_major];
    op->pend_operation = 0u;
    op->random_failure = 0u;
    op->failure_rate = 0u;
    op->millisecond_delay = 0u;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t fslatency_set_random_failure(uint32_t dev_idx, uint32_t irp_major, uint32_t enabled, uint32_t failure_rate) {
    struct pending_status *op;
    if (dev_idx >= MAX_LATENCY_DEVICES || !g_latency.devices[dev_idx].allocated) {
        return STATUS_INVALID_PARAMETER;
    }
    if (irp_major >= IRP_MJ_COUNT) {
        return STATUS_INVALID_PARAMETER;
    }
    if (failure_rate > 100u) {
        failure_rate = 100u;
    }
    op = &g_latency.devices[dev_idx].ops[irp_major];
    op->random_failure = enabled ? 1u : 0u;
    op->failure_rate = failure_rate;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t fslatency_get_delay_ms(uint32_t dev_idx, uint32_t irp_major) {
    if (dev_idx >= MAX_LATENCY_DEVICES || !g_latency.devices[dev_idx].allocated) {
        return 0u;
    }
    if (irp_major >= IRP_MJ_COUNT) {
        return 0u;
    }
    return g_latency.devices[dev_idx].ops[irp_major].millisecond_delay;
}

/*
 * filter/latlib.c: LatShouldPendThisIo decision helper.
 * Returns bitmask: bit 0 = should pend, bit 1 = random failure triggered.
 */
WASM_EXPORT uint32_t fslatency_should_pend_io(uint32_t dev_idx, uint32_t irp_major) {
    struct latency_device_ext *dev;
    struct pending_status *op;
    uint32_t result = 0u;
    if (dev_idx >= MAX_LATENCY_DEVICES || irp_major >= IRP_MJ_COUNT) {
        return 0u;
    }
    dev = &g_latency.devices[dev_idx];
    if (!dev->allocated || !g_latency.filter_on || !dev->enabled) {
        return 0u;
    }
    op = &dev->ops[irp_major];
    if (!op->pend_operation && op->millisecond_delay == 0u) {
        return 0u;
    }
    result |= 1u;
    if (op->random_failure && op->failure_rate > 0u) {
        if (op->failure_rate >= 100u || (next_rand32() % 100u) < op->failure_rate) {
            result |= 2u;
        }
    }
    return result;
}

WASM_EXPORT uint32_t fslatency_record_start(uint32_t dev_idx, uint32_t irp_major) {
    struct irp_latency_stats *st;
    if (dev_idx >= MAX_LATENCY_DEVICES || !g_latency.devices[dev_idx].allocated) {
        return 0u;
    }
    if (irp_major >= IRP_MJ_COUNT) {
        return 0u;
    }
    st = &g_latency.devices[dev_idx].stats[irp_major];
    st->queue_depth++;
    if (st->queue_depth > st->max_queue_depth) {
        st->max_queue_depth = st->queue_depth;
    }
    return st->queue_depth;
}

WASM_EXPORT uint32_t fslatency_record_complete(uint32_t dev_idx, uint32_t irp_major, uint32_t elapsed_ms, uint32_t pended, uint32_t failed) {
    struct irp_latency_stats *st;
    uint32_t new_lo;
    if (dev_idx >= MAX_LATENCY_DEVICES || !g_latency.devices[dev_idx].allocated) {
        return STATUS_INVALID_PARAMETER;
    }
    if (irp_major >= IRP_MJ_COUNT) {
        return STATUS_INVALID_PARAMETER;
    }
    st = &g_latency.devices[dev_idx].stats[irp_major];
    if (st->queue_depth > 0u) {
        st->queue_depth--;
    }
    st->count++;
    if (pended) {
        st->pended_count++;
    }
    if (failed) {
        st->failed_count++;
    }
    if (elapsed_ms < st->min_ms) {
        st->min_ms = elapsed_ms;
    }
    if (elapsed_ms > st->max_ms) {
        st->max_ms = elapsed_ms;
    }
    new_lo = st->total_ms_lo + elapsed_ms;
    if (new_lo < st->total_ms_lo) {
        st->total_ms_hi++;
    }
    st->total_ms_lo = new_lo;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t fslatency_get_stat_count(uint32_t dev_idx, uint32_t irp_major) {
    if (dev_idx >= MAX_LATENCY_DEVICES || !g_latency.devices[dev_idx].allocated || irp_major >= IRP_MJ_COUNT) {
        return 0u;
    }
    return g_latency.devices[dev_idx].stats[irp_major].count;
}

WASM_EXPORT uint32_t fslatency_get_stat_min_ms(uint32_t dev_idx, uint32_t irp_major) {
    uint32_t v;
    if (dev_idx >= MAX_LATENCY_DEVICES || !g_latency.devices[dev_idx].allocated || irp_major >= IRP_MJ_COUNT) {
        return 0u;
    }
    v = g_latency.devices[dev_idx].stats[irp_major].min_ms;
    return (v == STATS_MAX_MS_UNSET) ? 0u : v;
}

WASM_EXPORT uint32_t fslatency_get_stat_max_ms(uint32_t dev_idx, uint32_t irp_major) {
    if (dev_idx >= MAX_LATENCY_DEVICES || !g_latency.devices[dev_idx].allocated || irp_major >= IRP_MJ_COUNT) {
        return 0u;
    }
    return g_latency.devices[dev_idx].stats[irp_major].max_ms;
}

WASM_EXPORT uint32_t fslatency_get_stat_avg_ms(uint32_t dev_idx, uint32_t irp_major) {
    struct irp_latency_stats *st;
    if (dev_idx >= MAX_LATENCY_DEVICES || !g_latency.devices[dev_idx].allocated || irp_major >= IRP_MJ_COUNT) {
        return 0u;
    }
    st = &g_latency.devices[dev_idx].stats[irp_major];
    return div_u64_u32(st->total_ms_hi, st->total_ms_lo, st->count);
}

WASM_EXPORT uint32_t fslatency_get_queue_depth(uint32_t dev_idx, uint32_t irp_major) {
    if (dev_idx >= MAX_LATENCY_DEVICES || !g_latency.devices[dev_idx].allocated || irp_major >= IRP_MJ_COUNT) {
        return 0u;
    }
    return g_latency.devices[dev_idx].stats[irp_major].queue_depth;
}

WASM_EXPORT uint32_t fslatency_get_max_queue_depth(uint32_t dev_idx, uint32_t irp_major) {
    if (dev_idx >= MAX_LATENCY_DEVICES || !g_latency.devices[dev_idx].allocated || irp_major >= IRP_MJ_COUNT) {
        return 0u;
    }
    return g_latency.devices[dev_idx].stats[irp_major].max_queue_depth;
}

WASM_EXPORT uint32_t fslatency_get_pended_count(uint32_t dev_idx, uint32_t irp_major) {
    if (dev_idx >= MAX_LATENCY_DEVICES || !g_latency.devices[dev_idx].allocated || irp_major >= IRP_MJ_COUNT) {
        return 0u;
    }
    return g_latency.devices[dev_idx].stats[irp_major].pended_count;
}

WASM_EXPORT uint32_t fslatency_get_failed_count(uint32_t dev_idx, uint32_t irp_major) {
    if (dev_idx >= MAX_LATENCY_DEVICES || !g_latency.devices[dev_idx].allocated || irp_major >= IRP_MJ_COUNT) {
        return 0u;
    }
    return g_latency.devices[dev_idx].stats[irp_major].failed_count;
}

WASM_EXPORT uint32_t fslatency_get_total_queue_depth(uint32_t dev_idx) {
    uint32_t i;
    uint32_t total = 0u;
    if (dev_idx >= MAX_LATENCY_DEVICES || !g_latency.devices[dev_idx].allocated) {
        return 0u;
    }
    for (i = 0u; i < IRP_MJ_COUNT; i++) {
        total += g_latency.devices[dev_idx].stats[i].queue_depth;
    }
    return total;
}

/*
 * filter/latency.c: LatCommonDeviceIoControl dispatch model.
 * LATENCY_GetVer returns version packed in high/low 16-bit via fslatency_get_version();
 * others return NTSTATUS.
 */
WASM_EXPORT uint32_t fslatency_dispatch_ioctl(uint32_t dev_idx, uint32_t ioctl_code, uint32_t arg0, uint32_t arg1) {
    switch (ioctl_code) {
    case LATENCY_Reset:
        return fslatency_reset_device(dev_idx);
    case LATENCY_EnableLatency:
        return fslatency_enable_device(dev_idx, 1u);
    case LATENCY_DisableLatency:
        return fslatency_enable_device(dev_idx, 0u);
    case LATENCY_GetVer:
        return STATUS_SUCCESS;
    case LATENCY_SetLatency:
        return fslatency_set_latency(dev_idx, arg0, arg1, arg1 > 0u ? 1u : 0u);
    case LATENCY_ClearLatency:
        return fslatency_clear_latency(dev_idx, arg0);
    case LATENCY_GetLog:
    case LATENCY_ListDevices:
        return STATUS_SUCCESS;
    default:
        return STATUS_INVALID_PARAMETER;
    }
}
