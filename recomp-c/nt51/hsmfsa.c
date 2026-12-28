/*
 * NT 5.1 HSM File System Agent (hsmfsa) standalone freestanding C -> WASM port.
 *
 * Derived from:
 *   base/fs/hsm/fsa/fsa.cpp
 *   base/fs/hsm/fsa/fsafltr.h, fsafltr.cpp
 *   base/fs/hsm/fsa/fsaftclt.cpp
 *   base/fs/hsm/fsa/fsaftrcl.h, fsaftrcl.cpp
 *   base/fs/hsm/inc/rpdata.h
 *   base/fs/hsm/inc/rpfsa.h
 *   base/fs/hsm/inc/rpio.h
 *   base/fs/hsm/inc/rslimits.h
 *   base/fs/hsm/inc/job.h
 *   base/fs/hsm/types/job/jobdef.idl
 *
 * Freestanding rules: zero libc, zero imports, no 64-bit arithmetic that
 * lowers to __multi3, no struct zeroing/copies that lower to memset/memcpy,
 * static storage for buffers, uint32_t exported ABI parameters.
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;
typedef unsigned long uintptr_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* base/fs/hsm/inc/rpdata.h */
#define RP_VERSION                      101u
#define RP_RESV_SIZE                    52u

#define RP_FLAG_TRUNCATED               0x00000001u
#define RP_FLAG_TRUNCATE_ON_CLOSE       0x00000002u
#define RP_FLAG_PREMIGRATE_ON_CLOSE     0x00000004u
#define RP_FLAG_ENGINE_ORIGINATED       0x80000000u

#define RP_MAX_RECALL_BUFFERS           20u
#define RP_DEFAULT_RUNAWAY_RECALL_LIMIT 60u

/* base/fs/hsm/inc/rslimits.h */
#define HSMADMIN_MIN_RECALL_LIMIT       1u
#define HSMADMIN_MIN_CONCURRENT_TASKS   1u
#define HSMADMIN_MAX_VOLUMES            512u

/* base/fs/hsm/fsa/fsafltr.h, fsafltr.cpp */
#define FSA_CLIENT_EXPIRATION_TIME      600u
#define FSA_DEFAULT_MIN_RECALL_INTERVAL 10u
#define FSA_MAX_XFER                    (1024u * 1024u)
#define FSA_MIN_XFER                    (8u * 1024u)

/* base/fs/hsm/inc/rpio.h */
#define RP_GET_REQUEST                  1u
#define RP_RECALL_COMPLETE              3u
#define RP_SUSPEND_NEW_RECALLS          4u
#define RP_ALLOW_NEW_RECALLS            5u
#define RP_CANCEL_ALL_RECALLS           6u
#define RP_CANCEL_ALL_DEVICEIO          7u
#define RP_GET_RECALL_INFO              8u
#define RP_SET_ADMIN_SID                9u
#define RP_PARTIAL_DATA                 10u
#define RP_CHECK_HANDLE                 11u

#define RP_OPEN_FILE                    20u
#define RP_RECALL_FILE                  21u
#define RP_CLOSE_FILE                   22u
#define RP_CANCEL_RECALL                23u
#define RP_RUN_VALIDATE                 24u
#define RP_START_NOTIFY                 25u
#define RP_END_NOTIFY                   26u
#define RP_RECALL_WAITING               27u

#define RP_RECALL_ACTION_TRUNCATE       1u

/* base/fs/hsm/inc/rpfsa.h */
#define RP_RECALL_INVALID               0xFFFFFFFFu
#define RP_RECALL_NOT_RECALLED          0u
#define RP_RECALL_STARTED               1u
#define RP_RECALL_COMPLETED             2u

#define RP_NO_DATA_ACCESS               1u
#define RP_OPEN_BY_ADMIN                2u
#define RP_OPEN_LOCAL                   4u
#define RP_NOTIFICATION_SENT            8u

/* base/fs/hsm/types/job/jobdef.idl */
#define HSM_JOB_STATE_ACTIVE            0u
#define HSM_JOB_STATE_CANCELLED         1u
#define HSM_JOB_STATE_CANCELLING        2u
#define HSM_JOB_STATE_DONE              3u
#define HSM_JOB_STATE_FAILED            4u
#define HSM_JOB_STATE_IDLE              5u
#define HSM_JOB_STATE_PAUSED            6u
#define HSM_JOB_STATE_PAUSING           7u
#define HSM_JOB_STATE_RESUMING          8u
#define HSM_JOB_STATE_SKIPPED           9u
#define HSM_JOB_STATE_STARTING          10u
#define HSM_JOB_STATE_SUSPENDED         11u
#define HSM_JOB_STATE_SUSPENDING        12u

/* RP_DATA layout sizes and offsets (base/fs/hsm/inc/rpdata.h). */
#define RP_GUID_SIZE                    16u
#define RP_DATA_OFF_VENDOR_ID           0u
#define RP_DATA_OFF_QUALIFIER           16u
#define RP_DATA_OFF_VERSION             20u
#define RP_DATA_OFF_GLOBAL_FLAGS        24u
#define RP_DATA_OFF_NUM_PRIVATE         28u
#define RP_DATA_OFF_FILE_ID             32u
#define RP_DATA_OFF_PRIVATE             48u
#define RP_DATA_OFF_RESERVED            48u
#define RP_DATA_OFF_PRIV_FLAGS          100u
#define RP_DATA_OFF_RECALL_COUNT        196u
#define RP_DATA_SIZE                    240u
#define RP_QUALIFIER_SPAN               (RP_DATA_SIZE - 4u - RP_GUID_SIZE)

/* Validation result codes returned by hsmfsa_rp_validate. */
#define RP_VALID_OK                     0u
#define RP_VALID_BAD_LENGTH             1u
#define RP_VALID_BAD_VERSION            2u
#define RP_VALID_BAD_QUALIFIER          3u
#define RP_VALID_BAD_RESERVED           4u
#define RP_VALID_BAD_FLAGS              5u
#define RP_VALID_ZERO_NUM_PRIVATE       6u

/* Filter action / result codes. */
#define FSA_OK                          0u
#define FSA_E_UNEXPECTED                0x8000FFFFu
#define FSA_E_INVALIDARG                0x80070057u
#define FSA_E_NOT_FOUND                 0x80070490u
#define FSA_E_OUTOFMEMORY               0x8007000Eu
#define FSA_E_HIT_RECALL_LIMIT          0x81060001u
#define FSA_E_DISABLED                  0x81060002u

/* NTSTATUS and Win32 error codes used in CFsaFilter::TranslateHresultToNtStatus. */
#define FACILITY_NT_BIT                 0x10000000u
#define FACILITY_WIN32                  0x00070000u
#define E_FAIL_HR                       0x80004005u
#define ERROR_NOT_ENOUGH_MEMORY_W32     8u
#define ERROR_OUTOFMEMORY_W32           14u
#define ERROR_IO_DEVICE_W32             1117u
#define ERROR_HANDLE_DISK_FULL_W32      39u
#define ERROR_DISK_FULL_W32             112u

#define STATUS_DISK_FULL_NT             0xC000007Fu
#define STATUS_NO_MEMORY_NT             0xC0000017u
#define STATUS_END_OF_FILE_NT           0xC0000011u
#define STATUS_FILE_IS_OFFLINE_NT       0xC0000267u
#define STATUS_REMOTE_STORAGE_MEDIA_ERR 0xC0000269u

/* Facility=Rms (0x101) failure codes referenced in fsafltr.cpp. */
#define RMS_E_CARTRIDGE_BUSY_HR         0x81010001u
#define RMS_E_DRIVE_BUSY_HR             0x81010002u
#define RMS_E_TIMEOUT_HR                0x81010003u
#define RMS_E_CARTRIDGE_UNAVAIL_HR      0x81010004u
#define RMS_E_LIBRARY_UNAVAIL_HR        0x81010005u
#define RMS_E_NTMS_NOT_CONNECTED_HR     0x81010006u

#define FSA_MAX_CLIENTS                 32u
#define FSA_MAX_RECALLS                 32u

struct fsa_client {
    uint32_t in_use;
    uint32_t client_id;
    uint32_t is_admin;
    uint32_t last_recall_sec;
    uint32_t recall_count;
    uint32_t hit_limit;
    uint32_t logged_limit_error;
};

struct fsa_recall {
    uint32_t in_use;
    uint32_t recall_id;
    uint32_t filter_id;
    uint32_t client_id;
    uint32_t state;
    uint32_t flags;
    uint32_t xfer_bytes;
    uint32_t action_flags;
    uint32_t last_nt_status;
};

struct fsa_stats {
    uint32_t recalls_started;
    uint32_t recalls_completed;
    uint32_t recalls_cancelled;
    uint32_t recall_limit_hits;
    uint32_t recall_limit_resets;
    uint32_t clients_expired;
    uint32_t rp_validated;
    uint32_t rp_rejected;
    uint32_t ioctl_issued;
    uint32_t last_command;
};

static uint32_t g_state = HSM_JOB_STATE_IDLE;
static uint32_t g_is_enabled = 1u;
static uint32_t g_min_recall_interval = FSA_DEFAULT_MIN_RECALL_INTERVAL;
static uint32_t g_max_recall_buffers = RP_MAX_RECALL_BUFFERS;
static uint32_t g_max_recalls = RP_DEFAULT_RUNAWAY_RECALL_LIMIT;
static uint32_t g_exempt_admin = 0u;
static uint32_t g_next_recall_id = 1u;

static struct fsa_client g_clients[FSA_MAX_CLIENTS];
static struct fsa_recall g_recalls[FSA_MAX_RECALLS];
static struct fsa_stats g_stats;
static uint8_t g_rp_buf[RP_DATA_SIZE];

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           (((uint32_t)p[1]) << 8u) |
           (((uint32_t)p[2]) << 16u) |
           (((uint32_t)p[3]) << 24u);
}

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8u) & 0xFFu);
    p[2] = (uint8_t)((v >> 16u) & 0xFFu);
    p[3] = (uint8_t)((v >> 24u) & 0xFFu);
}

static int32_t find_client_slot(uint32_t client_id) {
    uint32_t i;
    for (i = 0u; i < FSA_MAX_CLIENTS; i++) {
        if (g_clients[i].in_use && g_clients[i].client_id == client_id) {
            return (int32_t)i;
        }
    }
    return -1;
}

static int32_t find_free_client_slot(void) {
    uint32_t i;
    for (i = 0u; i < FSA_MAX_CLIENTS; i++) {
        if (!g_clients[i].in_use) {
            return (int32_t)i;
        }
    }
    return -1;
}

static int32_t find_recall_slot(uint32_t recall_id) {
    uint32_t i;
    for (i = 0u; i < FSA_MAX_RECALLS; i++) {
        if (g_recalls[i].in_use && g_recalls[i].recall_id == recall_id) {
            return (int32_t)i;
        }
    }
    return -1;
}

static int32_t find_free_recall_slot(void) {
    uint32_t i;
    for (i = 0u; i < FSA_MAX_RECALLS; i++) {
        if (!g_recalls[i].in_use) {
            return (int32_t)i;
        }
    }
    return -1;
}

/* Reset filter, clients, recalls, and counters to CFsaFilter::FinalConstruct defaults. */
WASM_EXPORT void hsmfsa_init(void) {
    uint32_t i;
    g_state = HSM_JOB_STATE_IDLE;
    g_is_enabled = 1u;
    g_min_recall_interval = FSA_DEFAULT_MIN_RECALL_INTERVAL;
    g_max_recall_buffers = RP_MAX_RECALL_BUFFERS;
    g_max_recalls = RP_DEFAULT_RUNAWAY_RECALL_LIMIT;
    g_exempt_admin = 0u;
    g_next_recall_id = 1u;

    for (i = 0u; i < FSA_MAX_CLIENTS; i++) {
        zero_bytes((uint8_t *)&g_clients[i], (uint32_t)sizeof(struct fsa_client));
    }
    for (i = 0u; i < FSA_MAX_RECALLS; i++) {
        zero_bytes((uint8_t *)&g_recalls[i], (uint32_t)sizeof(struct fsa_recall));
    }
    zero_bytes((uint8_t *)&g_stats, (uint32_t)sizeof(struct fsa_stats));
    zero_bytes(g_rp_buf, RP_DATA_SIZE);
}

/* Pointer to static RP_DATA scratch buffer (RP_DATA_SIZE = 240 bytes). */
WASM_EXPORT uint32_t hsmfsa_rp_buffer_ptr(void) {
    return (uint32_t)(uintptr_t)g_rp_buf;
}

WASM_EXPORT uint32_t hsmfsa_rp_buffer_size(void) {
    return RP_DATA_SIZE;
}

/* RP_GEN_QUALIFIER byte-sum checksum from base/fs/hsm/inc/rpdata.h. */
WASM_EXPORT uint32_t hsmfsa_rp_gen_qualifier(const uint8_t *rp_data, uint32_t len) {
    uint32_t qual = 0u;
    uint32_t i;
    if (!rp_data || len < RP_DATA_SIZE) {
        return 0u;
    }
    for (i = 0u; i < RP_QUALIFIER_SPAN; i++) {
        qual += (uint32_t)rp_data[RP_DATA_OFF_VERSION + i];
    }
    return qual;
}

/*
 * Check mutually exclusive RP_FLAG_* bits from base/fs/hsm/inc/rpdata.h:
 * TRUNCATED, TRUNCATE_ON_CLOSE, and PREMIGRATE_ON_CLOSE cannot be combined.
 */
WASM_EXPORT uint32_t hsmfsa_rp_flags_valid(uint32_t bit_flags) {
    uint32_t state_bits = bit_flags &
        (RP_FLAG_TRUNCATED | RP_FLAG_TRUNCATE_ON_CLOSE | RP_FLAG_PREMIGRATE_ON_CLOSE);
    if (state_bits & (state_bits - 1u)) {
        return 0u;
    }
    return 1u;
}

/* Populate static RP_DATA buffer with a valid placeholder header and qualifier. */
WASM_EXPORT uint32_t hsmfsa_rp_build_placeholder(uint32_t file_id, uint32_t global_flags, uint32_t priv_flags, uint32_t num_private) {
    uint32_t qual;
    if (!hsmfsa_rp_flags_valid(global_flags) || !hsmfsa_rp_flags_valid(priv_flags)) {
        return RP_VALID_BAD_FLAGS;
    }
    if (num_private == 0u) {
        return RP_VALID_ZERO_NUM_PRIVATE;
    }
    zero_bytes(g_rp_buf, RP_DATA_SIZE);
    /* Write a non-zero HSM vendor marker in vendorId[0..3]. */
    write_u32_le(g_rp_buf + RP_DATA_OFF_VENDOR_ID, 0x48534D31u);
    write_u32_le(g_rp_buf + RP_DATA_OFF_VERSION, RP_VERSION);
    write_u32_le(g_rp_buf + RP_DATA_OFF_GLOBAL_FLAGS, global_flags & ~RP_FLAG_ENGINE_ORIGINATED);
    write_u32_le(g_rp_buf + RP_DATA_OFF_NUM_PRIVATE, num_private);
    write_u32_le(g_rp_buf + RP_DATA_OFF_FILE_ID, file_id);
    write_u32_le(g_rp_buf + RP_DATA_OFF_PRIV_FLAGS, priv_flags & ~RP_FLAG_ENGINE_ORIGINATED);
    qual = hsmfsa_rp_gen_qualifier(g_rp_buf, RP_DATA_SIZE);
    write_u32_le(g_rp_buf + RP_DATA_OFF_QUALIFIER, qual);
    return RP_VALID_OK;
}

/* Validate an RP_DATA buffer against RP_VERSION, reserved[52], flags, and RP_GEN_QUALIFIER. */
WASM_EXPORT uint32_t hsmfsa_rp_validate(const uint8_t *rp_data, uint32_t len) {
    uint32_t version;
    uint32_t stored_qual;
    uint32_t calc_qual;
    uint32_t global_flags;
    uint32_t priv_flags;
    uint32_t num_private;
    uint32_t i;

    if (!rp_data || len < RP_DATA_SIZE) {
        g_stats.rp_rejected++;
        return RP_VALID_BAD_LENGTH;
    }
    version = read_u32_le(rp_data + RP_DATA_OFF_VERSION);
    if (version != RP_VERSION) {
        g_stats.rp_rejected++;
        return RP_VALID_BAD_VERSION;
    }
    num_private = read_u32_le(rp_data + RP_DATA_OFF_NUM_PRIVATE);
    if (num_private == 0u) {
        g_stats.rp_rejected++;
        return RP_VALID_ZERO_NUM_PRIVATE;
    }
    for (i = 0u; i < RP_RESV_SIZE; i++) {
        if (rp_data[RP_DATA_OFF_RESERVED + i] != 0u) {
            g_stats.rp_rejected++;
            return RP_VALID_BAD_RESERVED;
        }
    }
    global_flags = read_u32_le(rp_data + RP_DATA_OFF_GLOBAL_FLAGS);
    priv_flags = read_u32_le(rp_data + RP_DATA_OFF_PRIV_FLAGS);
    if (!hsmfsa_rp_flags_valid(global_flags) || !hsmfsa_rp_flags_valid(priv_flags)) {
        g_stats.rp_rejected++;
        return RP_VALID_BAD_FLAGS;
    }
    stored_qual = read_u32_le(rp_data + RP_DATA_OFF_QUALIFIER);
    calc_qual = hsmfsa_rp_gen_qualifier(rp_data, len);
    if (stored_qual != calc_qual) {
        g_stats.rp_rejected++;
        return RP_VALID_BAD_QUALIFIER;
    }

    g_stats.rp_validated++;
    return RP_VALID_OK;
}

/* Validate the built-in static g_rp_buf. */
WASM_EXPORT uint32_t hsmfsa_rp_validate_static(void) {
    return hsmfsa_rp_validate(g_rp_buf, RP_DATA_SIZE);
}

/* State helpers matching base/fs/hsm/inc/job.h. */
WASM_EXPORT uint32_t hsmfsa_state_is_active(uint32_t state) {
    return (state == HSM_JOB_STATE_ACTIVE ||
            state == HSM_JOB_STATE_CANCELLING ||
            state == HSM_JOB_STATE_PAUSING ||
            state == HSM_JOB_STATE_RESUMING ||
            state == HSM_JOB_STATE_STARTING ||
            state == HSM_JOB_STATE_SUSPENDING) ? 1u : 0u;
}

WASM_EXPORT uint32_t hsmfsa_state_is_done(uint32_t state) {
    return (state == HSM_JOB_STATE_DONE ||
            state == HSM_JOB_STATE_CANCELLED ||
            state == HSM_JOB_STATE_FAILED ||
            state == HSM_JOB_STATE_SKIPPED ||
            state == HSM_JOB_STATE_SUSPENDED) ? 1u : 0u;
}

WASM_EXPORT uint32_t hsmfsa_get_state(void) {
    return g_state;
}

WASM_EXPORT uint32_t hsmfsa_set_enabled(uint32_t enabled) {
    g_is_enabled = enabled ? 1u : 0u;
    return FSA_OK;
}

WASM_EXPORT uint32_t hsmfsa_is_enabled(void) {
    return g_is_enabled;
}

/* Configuration getters/setters matching CFsaFilter methods in fsafltr.cpp. */
WASM_EXPORT uint32_t hsmfsa_set_limits(uint32_t min_interval_sec, uint32_t max_recalls, uint32_t max_buffers, uint32_t exempt_admin) {
    if (max_recalls < HSMADMIN_MIN_RECALL_LIMIT || max_buffers < 1u) {
        return FSA_E_INVALIDARG;
    }
    g_min_recall_interval = min_interval_sec;
    g_max_recalls = max_recalls;
    g_max_recall_buffers = max_buffers;
    g_exempt_admin = exempt_admin ? 1u : 0u;
    return FSA_OK;
}

WASM_EXPORT uint32_t hsmfsa_get_max_recalls(void) {
    return g_max_recalls;
}

WASM_EXPORT uint32_t hsmfsa_get_max_recall_buffers(void) {
    return g_max_recall_buffers;
}

WASM_EXPORT uint32_t hsmfsa_get_min_recall_interval(void) {
    return g_min_recall_interval;
}

/* CFsaFilter state transitions from base/fs/hsm/fsa/fsafltr.cpp. */
WASM_EXPORT uint32_t hsmfsa_filter_start(void) {
    if (!g_is_enabled) {
        return FSA_E_DISABLED;
    }
    if (g_state != HSM_JOB_STATE_IDLE && g_state != HSM_JOB_STATE_CANCELLED) {
        return FSA_E_UNEXPECTED;
    }
    g_state = HSM_JOB_STATE_STARTING;
    g_stats.last_command = RP_ALLOW_NEW_RECALLS;
    g_stats.ioctl_issued++;
    g_state = HSM_JOB_STATE_ACTIVE;
    return FSA_OK;
}

WASM_EXPORT uint32_t hsmfsa_filter_pause(void) {
    if (g_state != HSM_JOB_STATE_ACTIVE) {
        return FSA_E_UNEXPECTED;
    }
    g_state = HSM_JOB_STATE_PAUSING;
    g_stats.last_command = RP_SUSPEND_NEW_RECALLS;
    g_stats.ioctl_issued++;
    g_state = HSM_JOB_STATE_PAUSED;
    return FSA_OK;
}

WASM_EXPORT uint32_t hsmfsa_filter_resume(void) {
    if (g_state != HSM_JOB_STATE_PAUSED) {
        return FSA_E_UNEXPECTED;
    }
    g_state = HSM_JOB_STATE_RESUMING;
    g_stats.last_command = RP_ALLOW_NEW_RECALLS;
    g_stats.ioctl_issued++;
    g_state = HSM_JOB_STATE_ACTIVE;
    return FSA_OK;
}

WASM_EXPORT uint32_t hsmfsa_filter_cancel(void) {
    uint32_t i;
    if (g_state != HSM_JOB_STATE_ACTIVE) {
        return FSA_E_UNEXPECTED;
    }
    g_state = HSM_JOB_STATE_CANCELLING;
    g_stats.last_command = RP_CANCEL_ALL_RECALLS;
    g_stats.ioctl_issued++;
    for (i = 0u; i < FSA_MAX_RECALLS; i++) {
        if (g_recalls[i].in_use && g_recalls[i].state == RP_RECALL_STARTED) {
            g_recalls[i].state = RP_RECALL_INVALID;
            g_stats.recalls_cancelled++;
        }
    }
    g_state = HSM_JOB_STATE_CANCELLED;
    return FSA_OK;
}

/* Clamp transfer size to [FSA_MIN_XFER, FSA_MAX_XFER] from fsafltr.cpp. */
WASM_EXPORT uint32_t hsmfsa_clamp_xfer_size(uint32_t requested) {
    if (requested < FSA_MIN_XFER) {
        return FSA_MIN_XFER;
    }
    if (requested > FSA_MAX_XFER) {
        return FSA_MAX_XFER;
    }
    return requested;
}

/* CFsaFilter::TranslateHresultToNtStatus from base/fs/hsm/fsa/fsafltr.cpp. */
WASM_EXPORT uint32_t hsmfsa_translate_hresult_to_ntstatus(uint32_t hr) {
    uint32_t w32_error;
    switch (hr) {
        case RMS_E_CARTRIDGE_BUSY_HR:
        case RMS_E_DRIVE_BUSY_HR:
        case RMS_E_TIMEOUT_HR:
        case RMS_E_CARTRIDGE_UNAVAIL_HR:
        case RMS_E_LIBRARY_UNAVAIL_HR:
        case RMS_E_NTMS_NOT_CONNECTED_HR:
        case E_FAIL_HR:
            return STATUS_FILE_IS_OFFLINE_NT;

        case ERROR_IO_DEVICE_W32:
            return STATUS_REMOTE_STORAGE_MEDIA_ERR;

        case STATUS_END_OF_FILE_NT:
            return hr;

        default:
            if (hr & FACILITY_NT_BIT) {
                return hr & ~FACILITY_NT_BIT;
            }
            if (hr & FACILITY_WIN32) {
                w32_error = hr & 0x0000FFFFu;
                switch (w32_error) {
                    case ERROR_NOT_ENOUGH_MEMORY_W32:
                    case ERROR_OUTOFMEMORY_W32:
                        return STATUS_NO_MEMORY_NT;
                    case ERROR_HANDLE_DISK_FULL_W32:
                    case ERROR_DISK_FULL_W32:
                        return STATUS_DISK_FULL_NT;
                    default:
                        return STATUS_FILE_IS_OFFLINE_NT;
                }
            }
            return STATUS_FILE_IS_OFFLINE_NT;
    }
}

/*
 * Register or update a filter client entry (CFsaFilterClient).
 * Returns client slot index or 0xFFFFFFFFu if table full.
 */
WASM_EXPORT uint32_t hsmfsa_client_register(uint32_t client_id, uint32_t is_admin, uint32_t now_sec) {
    int32_t slot = find_client_slot(client_id);
    if (slot < 0) {
        slot = find_free_client_slot();
        if (slot < 0) {
            return 0xFFFFFFFFu;
        }
        zero_bytes((uint8_t *)&g_clients[slot], (uint32_t)sizeof(struct fsa_client));
        g_clients[slot].in_use = 1u;
        g_clients[slot].client_id = client_id;
        g_clients[slot].last_recall_sec = now_sec;
    }
    g_clients[slot].is_admin = is_admin ? 1u : 0u;
    return (uint32_t)slot;
}

/*
 * CFsaFilterClient::CheckRecallLimit from base/fs/hsm/fsa/fsaftclt.cpp.
 * Uses integer seconds to avoid 64-bit FILETIME division (__multi3/__udivdi3).
 *
 * Returns FSA_OK if allowed, FSA_E_HIT_RECALL_LIMIT if runaway limit hit,
 * or FSA_E_NOT_FOUND if client_id is not registered.
 */
WASM_EXPORT uint32_t hsmfsa_check_recall_limit(uint32_t client_id, uint32_t now_sec) {
    int32_t slot = find_client_slot(client_id);
    struct fsa_client *c;
    uint32_t elapsed;
    uint32_t reset_threshold;

    if (slot < 0) {
        return FSA_E_NOT_FOUND;
    }
    c = &g_clients[slot];

    if (!c->is_admin || !g_exempt_admin) {
        elapsed = (now_sec >= c->last_recall_sec) ? (now_sec - c->last_recall_sec) : 0u;
        if (elapsed < g_min_recall_interval) {
            c->recall_count++;
            if (c->recall_count >= g_max_recalls) {
                c->hit_limit = 1u;
            }
        } else {
            reset_threshold = g_min_recall_interval * 100u;
            if (c->hit_limit) {
                if (elapsed > reset_threshold) {
                    c->hit_limit = 0u;
                    c->recall_count = 0u;
                    c->logged_limit_error = 0u;
                    g_stats.recall_limit_resets++;
                }
            } else {
                c->recall_count = 0u;
            }
        }
        c->last_recall_sec = now_sec;
        if (c->hit_limit) {
            c->logged_limit_error = 1u;
            g_stats.recall_limit_hits++;
            return FSA_E_HIT_RECALL_LIMIT;
        }
    }
    return FSA_OK;
}

/* Expire clients idle longer than FSA_CLIENT_EXPIRATION_TIME (600 s). */
WASM_EXPORT uint32_t hsmfsa_cleanup_clients(uint32_t now_sec) {
    uint32_t i;
    uint32_t expired = 0u;
    for (i = 0u; i < FSA_MAX_CLIENTS; i++) {
        if (g_clients[i].in_use) {
            uint32_t elapsed = (now_sec >= g_clients[i].last_recall_sec)
                ? (now_sec - g_clients[i].last_recall_sec) : 0u;
            if (elapsed > FSA_CLIENT_EXPIRATION_TIME) {
                zero_bytes((uint8_t *)&g_clients[i], (uint32_t)sizeof(struct fsa_client));
                expired++;
                g_stats.clients_expired++;
            }
        }
    }
    return expired;
}

/* Start a recall entry, checking filter state and runaway recall limit. */
WASM_EXPORT uint32_t hsmfsa_recall_start(uint32_t client_id, uint32_t filter_id, uint32_t requested_bytes, uint32_t now_sec) {
    uint32_t hr;
    int32_t slot;
    uint32_t rid;

    if (g_state != HSM_JOB_STATE_ACTIVE) {
        return 0u;
    }
    hr = hsmfsa_check_recall_limit(client_id, now_sec);
    if (hr != FSA_OK) {
        return 0u;
    }
    slot = find_free_recall_slot();
    if (slot < 0) {
        return 0u;
    }
    rid = g_next_recall_id++;
    if (g_next_recall_id == 0u) {
        g_next_recall_id = 1u;
    }
    g_recalls[slot].in_use = 1u;
    g_recalls[slot].recall_id = rid;
    g_recalls[slot].filter_id = filter_id;
    g_recalls[slot].client_id = client_id;
    g_recalls[slot].state = RP_RECALL_STARTED;
    g_recalls[slot].flags = 0u;
    g_recalls[slot].xfer_bytes = hsmfsa_clamp_xfer_size(requested_bytes);
    g_recalls[slot].action_flags = 0u;
    g_recalls[slot].last_nt_status = 0u;

    g_stats.recalls_started++;
    g_stats.last_command = RP_RECALL_FILE;
    g_stats.ioctl_issued++;
    return rid;
}

/* Complete or fail a recall entry and translate HRESULT to NTSTATUS. */
WASM_EXPORT uint32_t hsmfsa_recall_complete(uint32_t recall_id, uint32_t hresult, uint32_t truncate_on_close) {
    int32_t slot = find_recall_slot(recall_id);
    uint32_t nt_status;
    if (slot < 0) {
        return FSA_E_NOT_FOUND;
    }
    nt_status = (hresult == 0u) ? 0u : hsmfsa_translate_hresult_to_ntstatus(hresult);
    g_recalls[slot].state = RP_RECALL_COMPLETED;
    g_recalls[slot].last_nt_status = nt_status;
    if (truncate_on_close) {
        g_recalls[slot].action_flags |= RP_RECALL_ACTION_TRUNCATE;
    }
    g_stats.recalls_completed++;
    g_stats.last_command = RP_RECALL_COMPLETE;
    g_stats.ioctl_issued++;
    return nt_status;
}

WASM_EXPORT uint32_t hsmfsa_recall_get_state(uint32_t recall_id) {
    int32_t slot = find_recall_slot(recall_id);
    if (slot < 0) {
        return RP_RECALL_INVALID;
    }
    return g_recalls[slot].state;
}

WASM_EXPORT uint32_t hsmfsa_recall_get_xfer_bytes(uint32_t recall_id) {
    int32_t slot = find_recall_slot(recall_id);
    if (slot < 0) {
        return 0u;
    }
    return g_recalls[slot].xfer_bytes;
}

/* Stats getters. */
WASM_EXPORT uint32_t hsmfsa_stat_recalls_started(void) { return g_stats.recalls_started; }
WASM_EXPORT uint32_t hsmfsa_stat_recalls_completed(void) { return g_stats.recalls_completed; }
WASM_EXPORT uint32_t hsmfsa_stat_recalls_cancelled(void) { return g_stats.recalls_cancelled; }
WASM_EXPORT uint32_t hsmfsa_stat_limit_hits(void) { return g_stats.recall_limit_hits; }
WASM_EXPORT uint32_t hsmfsa_stat_rp_validated(void) { return g_stats.rp_validated; }
WASM_EXPORT uint32_t hsmfsa_stat_rp_rejected(void) { return g_stats.rp_rejected; }
WASM_EXPORT uint32_t hsmfsa_stat_clients_expired(void) { return g_stats.clients_expired; }
WASM_EXPORT uint32_t hsmfsa_stat_ioctl_issued(void) { return g_stats.ioctl_issued; }
