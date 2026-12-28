/*
 * Standalone freestanding C->WASM port of NT 5.1 Cluster Physical Disk Resource DLL.
 *
 * Sources ported from /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/:
 *   - inc/diskarbp.h (ARBITRATION_ID, START_RESERVE_DATA_V1_SIG, RESERVE_TIMER, AE_*)
 *   - resdll/disks/arbitrat.h (DEFAULT_SECTOR_SIZE, BLOCK_X, BLOCK_Y)
 *   - resdll/disks/arbitrat.c (VerifySectorSize, ArbitrateOnce, FastMutex, reserve/release)
 *   - resdll/disks/disksp.h (MAX_DISKS, UNINITIALIZED_UCHAR, MIN_USABLE_QUORUM_PARTITION_LENGTH)
 *   - resdll/disks/disks.c (DisksOpen, Close, Arbitrate, Release, Online, Offline, Terminate,
 *                           LooksAlive, IsAlive)
 *   - resdll/disks/scsi.c (INVALID_SCSIADDRESS_VALUE, SCSI_ADDRESS validation, SysDiskAddrList)
 *   - resdll/disks/mountpoints.c (ClusterHashGuid, MPS_*, MAX_ALLOWED_VOLGUID_ENTRIES_PER_DISK,
 *                                 volume GUID prefix validation)
 *   - resdll/disks/pnp.c (WAITING_DISK watch/signal state machine, VolumeListUpdateInProcess)
 *
 * Freestanding constraints: no libc, no heap, no struct assignment copies (byte loops only),
 * no 64-bit integer arithmetic.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef signed int int32_t;

#define EXPORT __attribute__((visibility("default")))

/* Win32 error codes used by NT 5.1 disks.c and arbitrat.c */
#define ERROR_SUCCESS                 0u
#define ERROR_INVALID_FUNCTION        1u
#define ERROR_NOT_READY               21u
#define ERROR_INVALID_PARAMETER       87u
#define ERROR_INSUFFICIENT_BUFFER     122u
#define ERROR_ALREADY_EXISTS          183u
#define ERROR_NO_MORE_ITEMS           259u
#define ERROR_IO_PENDING              997u
#define ERROR_RESOURCE_NOT_AVAILABLE  5006u
#define ERROR_RESOURCE_NOT_FOUND      5007u
#define ERROR_HOST_NODE_NOT_OWNER     5015u
#define ERROR_QUORUM_OWNER_ALIVE      5906u

/* Constants from resdll/disks/disksp.h */
#define MAX_DISKS                           100u
#define UNINITIALIZED_UCHAR                 0xFFu
#define MIN_USABLE_QUORUM_PARTITION_LENGTH  50000000u /* 50 MB */

/* Constants from resdll/disks/arbitrat.h and inc/diskarbp.h */
#define DEFAULT_SECTOR_SIZE    512u
#define BLOCK_X                11u
#define BLOCK_Y                12u
#define RESERVE_TIMER          3u
#define ARBITRATION_NODE_LEN   32u
#define ARBITRATION_ID_SIZE    48u /* 8 (SystemTime) + 8 (SeqNo) + 32 (NodeSignature) */
#define START_RESERVE_DATA_V1_SIG 50u

/* Constants from resdll/disks/arbitrat.c */
#define DISKARB_MAX_WORK_THREADS             1u
#define RESERVATION_TIMER                    (1000u * RESERVE_TIMER)
#define WAIT_FOR_RESERVATION_TO_BE_RESTORED  (RESERVATION_TIMER + 2000u)
#define BUS_SETTLE_TIME                      2000u
#define FAST_MUTEX_DELAY                     1000u
#define DEFAULT_SLEEP_BEFORE_RETRY           9999u
#define MIN_SLEEP_BEFORE_RETRY               0u
#define MAX_SLEEP_BEFORE_RETRY               30000u
#define DEFAULT_ARBITRATION_ATTEMPTS         1u
#define MIN_ARBITRATION_ATTEMPTS             1u
#define MAX_ARBITRATION_ATTEMPTS             9u

/* IOCTL_ARBITRATION_ESCAPE subcodes from inc/diskarbp.h */
#define AE_TEST        0u
#define AE_READ        1u
#define AE_WRITE       2u
#define AE_POKE        3u
#define AE_RESET       4u
#define AE_RESERVE     5u
#define AE_RELEASE     6u
#define AE_SECTORSIZE  7u

/* Constants from resdll/disks/scsi.c */
#define INVALID_SCSIADDRESS_VALUE  0xFFFFFFFFu
#define MAX_SYS_SCSI_ADDRS         16u

/* Constants from resdll/disks/mountpoints.c */
#define MPS_ENABLED                        0x00000001u
#define MPS_DELETE_INVALID_MPS             0x00000002u
#define MPS_NONCLUSTERED_TO_CLUSTERED_MPS  0x00000010u
#define MPS_KEEP_EXISTING_MPS              0x00000020u
#define MPS_IGNORE_MAX_VOLGUIDS            0x00000100u
#define MAX_ALLOWED_VOLGUID_ENTRIES_PER_DISK 256u /* 32 nodes * 8 partitions */
#define MOUNTDEV_VOLUME_GUID_PREFIX_CHARS  11u
#define VOLUME_GUID_MAX_LEN                64u

/* Constants from resdll/disks/pnp.c */
#define MAX_WAITING_DISKS   16u
#define WM_WATCH_DISK       0x0401u /* WM_USER + 1 */
#define WM_STOP_WATCH_DISK  0x0402u /* WM_USER + 2 */

/* Cluster resource states matching CLUSTER_RESOURCE_STATE */
#define CLUSTER_RESOURCE_INHERITED       0u
#define CLUSTER_RESOURCE_INITIALIZING    1u
#define CLUSTER_RESOURCE_ONLINE          2u
#define CLUSTER_RESOURCE_OFFLINE         3u
#define CLUSTER_RESOURCE_FAILED          4u
#define CLUSTER_RESOURCE_PENDING         128u
#define CLUSTER_RESOURCE_ONLINE_PENDING  129u
#define CLUSTER_RESOURCE_OFFLINE_PENDING 130u

/* Arbitration FSM states */
#define ARB_STATE_IDLE       0u
#define ARB_STATE_CHECK_Y    1u
#define ARB_STATE_WAIT_OWNER 2u
#define ARB_STATE_FAST_MUTEX 3u
#define ARB_STATE_RESERVED   4u
#define ARB_STATE_CONFLICT   5u
#define ARB_STATE_RELEASED   6u

typedef struct _ARB_ID_BLOCK {
    uint32_t sys_time_lo;
    uint32_t sys_time_hi;
    uint32_t seq_lo;
    uint32_t seq_hi;
    uint8_t  node_sig[ARBITRATION_NODE_LEN];
} ARB_ID_BLOCK;

typedef struct _SCSI_ADDR_REC {
    uint8_t in_use;
    uint8_t port;
    uint8_t path_id;
    uint8_t target_id;
    uint8_t lun;
    uint8_t pad[3];
} SCSI_ADDR_REC;

typedef struct _VOL_GUID_REC {
    uint8_t  in_use;
    uint8_t  partition_no;
    uint8_t  reserved[2];
    uint32_t disk_sig;
    uint32_t guid_hash;
    uint32_t flags;
} VOL_GUID_REC;

typedef struct _WAITING_DISK_REC {
    uint8_t  in_use;
    uint8_t  signaled;
    uint8_t  pad[2];
    uint32_t resid;
    uint32_t signature;
    uint32_t partition_count;
} WAITING_DISK_REC;

typedef struct _DISK_RES_SLOT {
    uint8_t  in_use;
    uint8_t  valid;
    uint8_t  reserved;
    uint8_t  inserted;
    uint8_t  attached;
    uint8_t  legacy_mode;
    uint8_t  arb_state;
    uint8_t  drive_letter;
    uint32_t res_state;
    uint32_t signature;
    uint32_t scsi_addr_packed; /* (port << 24) | (path << 16) | (target << 8) | lun */
    uint32_t sector_size;
    uint32_t fail_status;
    uint32_t skip_chkdsk;
    uint32_t conditional_mount;
    uint32_t use_mount_points;
    uint32_t partition_count;
    uint32_t arb_count;
    uint32_t reserve_active;
    uint32_t reserve_ticks;
    uint32_t last_arb_status;
    uint32_t last_escape_op;
    uint32_t has_lost_quorum_cb;
    uint32_t mp_flags;
    ARB_ID_BLOCK block_x;
    ARB_ID_BLOCK block_y;
    ARB_ID_BLOCK owner_id;
} DISK_RES_SLOT;

/* Static module state (no heap) */
static DISK_RES_SLOT    g_disk_table[MAX_DISKS];
static SCSI_ADDR_REC    g_sys_scsi_list[MAX_SYS_SCSI_ADDRS];
static VOL_GUID_REC     g_vol_guids[MAX_ALLOWED_VOLGUID_ENTRIES_PER_DISK];
static WAITING_DISK_REC g_waiting_disks[MAX_WAITING_DISKS];

static uint32_t g_disk_count = 0u;
static uint32_t g_arb_attempts = DEFAULT_ARBITRATION_ATTEMPTS;
static uint32_t g_arb_sleep_ms = DEFAULT_SLEEP_BEFORE_RETRY;
static uint32_t g_pnp_initialized = 0u;
static uint32_t g_vol_list_updating = 0u;
static uint32_t g_io_held = 0u;
static uint32_t g_local_seq = 1u;
static uint32_t g_local_tick = 1u;
static uint8_t  g_node_name[ARBITRATION_NODE_LEN];
static uint8_t  g_scratch_buf[VOLUME_GUID_MAX_LEN * 2u];

/* Freestanding byte helpers (no libc memcpy/memset/memcmp) */
static void byte_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void byte_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static int32_t byte_equal(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

static int32_t arb_id_is_empty(const ARB_ID_BLOCK *id) {
    const uint8_t *p = (const uint8_t *)id;
    uint32_t i;
    for (i = 0u; i < (uint32_t)sizeof(ARB_ID_BLOCK); i++) {
        if (p[i] != 0u) {
            return 0;
        }
    }
    return 1;
}

static void arb_id_zero(ARB_ID_BLOCK *id) {
    byte_zero((uint8_t *)id, (uint32_t)sizeof(ARB_ID_BLOCK));
}

static void arb_id_copy(ARB_ID_BLOCK *dst, const ARB_ID_BLOCK *src) {
    byte_copy((uint8_t *)dst, (const uint8_t *)src, (uint32_t)sizeof(ARB_ID_BLOCK));
}

static int32_t arb_id_equal(const ARB_ID_BLOCK *a, const ARB_ID_BLOCK *b) {
    return byte_equal((const uint8_t *)a, (const uint8_t *)b, (uint32_t)sizeof(ARB_ID_BLOCK));
}

static uint32_t slot_valid(uint32_t resid) {
    if (resid >= MAX_DISKS) {
        return 0u;
    }
    return g_disk_table[resid].in_use ? 1u : 0u;
}

/* ComputeArbitrationId from resdll/disks/arbitrat.c */
static void compute_arb_id(ARB_ID_BLOCK *out, const uint8_t *node_sig, uint32_t seq) {
    arb_id_zero(out);
    out->sys_time_lo = g_local_tick++;
    out->sys_time_hi = 0x01C00000u;
    out->seq_lo = seq;
    out->seq_hi = 0u;
    byte_copy(out->node_sig, node_sig, ARBITRATION_NODE_LEN);
}

static void make_node_sig_from_id(uint8_t *out, uint32_t node_id) {
    static const uint8_t hex[] = "0123456789ABCDEF";
    byte_zero(out, ARBITRATION_NODE_LEN);
    out[0] = (uint8_t)'N';
    out[1] = (uint8_t)'O';
    out[2] = (uint8_t)'D';
    out[3] = (uint8_t)'E';
    out[4] = hex[(node_id >> 12) & 0xFu];
    out[5] = hex[(node_id >> 8) & 0xFu];
    out[6] = hex[(node_id >> 4) & 0xFu];
    out[7] = hex[node_id & 0xFu];
}

/*
 * Reset all static state (matches DllEntryPoint PROCESS_ATTACH / detach clean start).
 */
EXPORT uint32_t clusdisks_init(uint32_t local_node_id) {
    uint32_t i;
    for (i = 0u; i < MAX_DISKS; i++) {
        byte_zero((uint8_t *)&g_disk_table[i], (uint32_t)sizeof(DISK_RES_SLOT));
    }
    for (i = 0u; i < MAX_SYS_SCSI_ADDRS; i++) {
        byte_zero((uint8_t *)&g_sys_scsi_list[i], (uint32_t)sizeof(SCSI_ADDR_REC));
    }
    for (i = 0u; i < MAX_ALLOWED_VOLGUID_ENTRIES_PER_DISK; i++) {
        byte_zero((uint8_t *)&g_vol_guids[i], (uint32_t)sizeof(VOL_GUID_REC));
    }
    for (i = 0u; i < MAX_WAITING_DISKS; i++) {
        byte_zero((uint8_t *)&g_waiting_disks[i], (uint32_t)sizeof(WAITING_DISK_REC));
    }
    g_disk_count = 0u;
    g_arb_attempts = DEFAULT_ARBITRATION_ATTEMPTS;
    g_arb_sleep_ms = DEFAULT_SLEEP_BEFORE_RETRY;
    g_pnp_initialized = 1u;
    g_vol_list_updating = 0u;
    g_io_held = 0u;
    g_local_seq = 1u;
    g_local_tick = 1u;
    make_node_sig_from_id(g_node_name, local_node_id);
    return ERROR_SUCCESS;
}

/*
 * Clamp and store arbitration parameters as in ReadArbitrationParameters (arbitrat.c).
 */
EXPORT uint32_t clusdisks_set_arb_params(uint32_t attempts, uint32_t sleep_ms) {
    if (attempts < MIN_ARBITRATION_ATTEMPTS) {
        attempts = MIN_ARBITRATION_ATTEMPTS;
    } else if (attempts > MAX_ARBITRATION_ATTEMPTS) {
        attempts = MAX_ARBITRATION_ATTEMPTS;
    }
    if (sleep_ms > MAX_SLEEP_BEFORE_RETRY) {
        sleep_ms = MAX_SLEEP_BEFORE_RETRY;
    }
    g_arb_attempts = attempts;
    g_arb_sleep_ms = sleep_ms;
    return (attempts << 16) | (sleep_ms & 0xFFFFu);
}

/*
 * VerifySectorSize from resdll/disks/arbitrat.c:
 * Must be >= sizeof(ARBITRATION_ID) (48 bytes) and a power of two.
 */
EXPORT uint32_t clusdisks_verify_sector_size(uint32_t sector_size) {
    if (sector_size == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    if (sector_size < ARBITRATION_ID_SIZE) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    if ((sector_size & (sector_size - 1u)) != 0u) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    return ERROR_SUCCESS;
}

/*
 * DisksOpen / DiskspGetNextDisk from resdll/disks/disks.c.
 * Returns resid (< MAX_DISKS) on success, or INVALID_SCSIADDRESS_VALUE on failure.
 */
EXPORT uint32_t clusdisks_open(uint32_t signature, uint32_t sector_size) {
    uint32_t i;
    DISK_RES_SLOT *slot;

    if (signature == 0u) {
        return INVALID_SCSIADDRESS_VALUE;
    }
    if (clusdisks_verify_sector_size(sector_size) != ERROR_SUCCESS) {
        sector_size = DEFAULT_SECTOR_SIZE;
    }
    for (i = 0u; i < MAX_DISKS; i++) {
        if (!g_disk_table[i].in_use) {
            slot = &g_disk_table[i];
            byte_zero((uint8_t *)slot, (uint32_t)sizeof(DISK_RES_SLOT));
            slot->in_use = 1u;
            slot->valid = 1u;
            slot->drive_letter = (uint8_t)UNINITIALIZED_UCHAR;
            slot->res_state = CLUSTER_RESOURCE_OFFLINE;
            slot->signature = signature;
            slot->scsi_addr_packed = INVALID_SCSIADDRESS_VALUE;
            slot->sector_size = sector_size;
            slot->conditional_mount = 1u;
            slot->use_mount_points = 1u;
            slot->mp_flags = MPS_ENABLED;
            g_disk_count++;
            return i;
        }
    }
    return INVALID_SCSIADDRESS_VALUE;
}

/* DisksClose from resdll/disks/disks.c */
EXPORT uint32_t clusdisks_close(uint32_t resid) {
    if (!slot_valid(resid)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    byte_zero((uint8_t *)&g_disk_table[resid], (uint32_t)sizeof(DISK_RES_SLOT));
    if (g_disk_count > 0u) {
        g_disk_count--;
    }
    return ERROR_SUCCESS;
}

/*
 * Check quorum partition usable size against MIN_USABLE_QUORUM_PARTITION_LENGTH (disksp.h).
 */
EXPORT uint32_t clusdisks_check_quorum_size_mb(uint32_t size_mb) {
    uint32_t min_mb = MIN_USABLE_QUORUM_PARTITION_LENGTH / 1000000u; /* 50 MB */
    if (size_mb < min_mb) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    return ERROR_SUCCESS;
}

/*
 * Simulate foreign owner writing BLOCK_Y (for arbitration challenge testing).
 */
EXPORT uint32_t clusdisks_seed_block_y(uint32_t resid, uint32_t owner_node_id, uint32_t seq_lo) {
    DISK_RES_SLOT *slot;
    uint8_t sig[ARBITRATION_NODE_LEN];
    if (!slot_valid(resid)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    slot = &g_disk_table[resid];
    if (owner_node_id == 0u) {
        arb_id_zero(&slot->block_y);
        return ERROR_SUCCESS;
    }
    make_node_sig_from_id(sig, owner_node_id);
    compute_arb_id(&slot->block_y, sig, seq_lo);
    return ERROR_SUCCESS;
}

/*
 * ArbitrateOnce state machine from resdll/disks/arbitrat.c.
 *
 * remote_restored: 0 = remote owner did not restore reservation after break/wait,
 *                  1 = remote owner restored reservation (returns ERROR_QUORUM_OWNER_ALIVE).
 * x_conflict:      0 = BLOCK_X still matches our id during FastMutex verification,
 *                  1 = concurrent writer overwrote BLOCK_X.
 */
EXPORT uint32_t clusdisks_arbitrate(uint32_t resid,
                                    uint32_t node_id,
                                    uint32_t remote_restored,
                                    uint32_t x_conflict) {
    DISK_RES_SLOT *slot;
    ARB_ID_BLOCK my_id;
    ARB_ID_BLOCK old_y;
    uint8_t node_sig[ARBITRATION_NODE_LEN];
    uint32_t attempt;
    uint32_t status = ERROR_SUCCESS;

    if (!slot_valid(resid)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    slot = &g_disk_table[resid];

    if (slot->reserve_active) {
        slot->arb_state = ARB_STATE_RESERVED;
        slot->last_arb_status = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }

    status = clusdisks_verify_sector_size(slot->sector_size);
    if (status != ERROR_SUCCESS) {
        slot->sector_size = DEFAULT_SECTOR_SIZE;
        slot->last_arb_status = status;
        return status;
    }

    slot->arb_count++;
    make_node_sig_from_id(node_sig, node_id);
    slot->attached = 1u;

    for (attempt = 0u; attempt < g_arb_attempts; attempt++) {
        compute_arb_id(&my_id, node_sig, g_local_seq++);
        arb_id_zero(&old_y);
        slot->arb_state = ARB_STATE_CHECK_Y;
        slot->last_escape_op = AE_POKE;

        if (slot->legacy_mode) {
            slot->last_escape_op = AE_RESERVE;
            if (remote_restored) {
                slot->last_escape_op = AE_RESET;
                status = ERROR_QUORUM_OWNER_ALIVE;
                slot->arb_state = ARB_STATE_CONFLICT;
                continue;
            }
            slot->reserve_active = 1u;
            slot->reserved = 1u;
            slot->arb_state = ARB_STATE_RESERVED;
            arb_id_copy(&slot->owner_id, &my_id);
            slot->last_arb_status = ERROR_SUCCESS;
            slot->has_lost_quorum_cb = 1u;
            slot->arb_count--;
            return ERROR_SUCCESS;
        }

        /* Fast arbitration check: empty BLOCK_Y or same node signature */
        if (arb_id_is_empty(&slot->block_y) ||
            byte_equal(my_id.node_sig, slot->block_y.node_sig, ARBITRATION_NODE_LEN)) {
            arb_id_copy(&old_y, &slot->block_y);
        } else {
            /* Challenge / Breaker path: DoBreakReserve -> BUS_SETTLE_TIME -> WAIT_FOR_RESERVATION_TO_BE_RESTORED */
            slot->arb_state = ARB_STATE_WAIT_OWNER;
            slot->last_escape_op = AE_RESET;
            arb_id_copy(&old_y, &my_id);
            old_y.seq_lo++;
            arb_id_copy(&slot->block_y, &old_y);

            if (remote_restored) {
                slot->arb_state = ARB_STATE_CONFLICT;
                status = ERROR_QUORUM_OWNER_ALIVE;
                continue;
            }
        }

        /* FastMutex: write(BLOCK_X, id) */
        slot->arb_state = ARB_STATE_FAST_MUTEX;
        slot->last_escape_op = AE_WRITE;
        arb_id_copy(&slot->block_x, &my_id);

        /* verify y == old_y || y == empty */
        if (!arb_id_is_empty(&slot->block_y) && !arb_id_equal(&slot->block_y, &old_y)) {
            slot->arb_state = ARB_STATE_CONFLICT;
            status = ERROR_QUORUM_OWNER_ALIVE;
            continue;
        }

        /* write(BLOCK_Y, id) */
        arb_id_copy(&slot->block_y, &my_id);

        /* verify x == id; on conflict simulate FAST_MUTEX_DELAY re-read of Y */
        if (x_conflict) {
            slot->arb_state = ARB_STATE_CONFLICT;
            status = ERROR_QUORUM_OWNER_ALIVE;
            continue;
        }

        /* WinnerCode: StartPersistentReservations */
        slot->last_escape_op = AE_RESERVE;
        slot->reserve_active = 1u;
        slot->reserved = 1u;
        slot->reserve_ticks = 0u;
        slot->arb_state = ARB_STATE_RESERVED;
        arb_id_copy(&slot->owner_id, &my_id);
        slot->has_lost_quorum_cb = 1u;
        slot->last_arb_status = ERROR_SUCCESS;
        slot->arb_count--;
        return ERROR_SUCCESS;
    }

    slot->last_arb_status = status;
    slot->arb_count--;
    return status;
}

/*
 * DisksRelease / StopPersistentReservations from disks.c and arbitrat.c.
 * Refuses to release reservation while Inserted (disk online).
 */
EXPORT uint32_t clusdisks_release(uint32_t resid) {
    DISK_RES_SLOT *slot;
    if (!slot_valid(resid)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    slot = &g_disk_table[resid];
    if (slot->inserted) {
        return ERROR_RESOURCE_NOT_AVAILABLE;
    }
    slot->reserve_active = 0u;
    slot->reserved = 0u;
    slot->last_escape_op = AE_RELEASE;
    slot->arb_state = ARB_STATE_RELEASED;
    arb_id_zero(&slot->block_y);
    arb_id_zero(&slot->owner_id);
    slot->has_lost_quorum_cb = 0u;
    return ERROR_SUCCESS;
}

/*
 * Simulate periodic reservation timer tick (RESERVE_TIMER = 3s).
 */
EXPORT uint32_t clusdisks_reserve_tick(uint32_t resid) {
    DISK_RES_SLOT *slot;
    if (!slot_valid(resid)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    slot = &g_disk_table[resid];
    if (!slot->reserve_active) {
        return ERROR_HOST_NODE_NOT_OWNER;
    }
    if (slot->fail_status != 0u) {
        return slot->fail_status;
    }
    slot->reserve_ticks++;
    slot->owner_id.seq_lo++;
    arb_id_copy(&slot->block_y, &slot->owner_id);
    slot->last_escape_op = AE_RESERVE;
    return ERROR_SUCCESS;
}

/*
 * DisksOnline / DisksOffline / DisksTerminate lifecycle transitions (disks.c).
 */
EXPORT uint32_t clusdisks_online(uint32_t resid) {
    DISK_RES_SLOT *slot;
    if (!slot_valid(resid)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    slot = &g_disk_table[resid];
    if (!slot->reserve_active) {
        slot->res_state = CLUSTER_RESOURCE_FAILED;
        return ERROR_HOST_NODE_NOT_OWNER;
    }
    if (slot->fail_status != 0u) {
        slot->res_state = CLUSTER_RESOURCE_FAILED;
        return slot->fail_status;
    }
    slot->res_state = CLUSTER_RESOURCE_ONLINE_PENDING;
    slot->inserted = 1u;
    slot->attached = 1u;
    slot->res_state = CLUSTER_RESOURCE_ONLINE;
    return ERROR_IO_PENDING;
}

EXPORT uint32_t clusdisks_offline(uint32_t resid) {
    DISK_RES_SLOT *slot;
    if (!slot_valid(resid)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    slot = &g_disk_table[resid];
    slot->res_state = CLUSTER_RESOURCE_OFFLINE_PENDING;
    slot->inserted = 0u;
    slot->res_state = CLUSTER_RESOURCE_OFFLINE;
    return ERROR_SUCCESS;
}

EXPORT uint32_t clusdisks_terminate(uint32_t resid) {
    DISK_RES_SLOT *slot;
    if (!slot_valid(resid)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    slot = &g_disk_table[resid];
    slot->inserted = 0u;
    slot->reserve_active = 0u;
    slot->reserved = 0u;
    slot->res_state = CLUSTER_RESOURCE_OFFLINE;
    slot->arb_state = ARB_STATE_RELEASED;
    arb_id_zero(&slot->block_y);
    arb_id_zero(&slot->owner_id);
    return ERROR_SUCCESS;
}

/* DisksLooksAlive from resdll/disks/disks.c */
EXPORT uint32_t clusdisks_looks_alive(uint32_t resid) {
    DISK_RES_SLOT *slot;
    if (!slot_valid(resid)) {
        return 0u;
    }
    slot = &g_disk_table[resid];
    if (slot->fail_status != 0u) {
        return 0u;
    }
    return 1u;
}

/* DisksIsAlive from resdll/disks/disks.c (clears FailStatus on reporting failure) */
EXPORT uint32_t clusdisks_is_alive(uint32_t resid) {
    DISK_RES_SLOT *slot;
    if (!slot_valid(resid)) {
        return 0u;
    }
    slot = &g_disk_table[resid];
    if (slot->fail_status != 0u) {
        slot->fail_status = 0u;
        slot->res_state = CLUSTER_RESOURCE_FAILED;
        return 0u;
    }
    if (!slot->inserted || !slot->reserve_active) {
        return 0u;
    }
    return 1u;
}

EXPORT uint32_t clusdisks_set_fail_status(uint32_t resid, uint32_t status) {
    if (!slot_valid(resid)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    g_disk_table[resid].fail_status = status;
    return ERROR_SUCCESS;
}

EXPORT uint32_t clusdisks_get_state(uint32_t resid) {
    if (!slot_valid(resid)) {
        return CLUSTER_RESOURCE_FAILED;
    }
    return g_disk_table[resid].res_state;
}

EXPORT uint32_t clusdisks_get_arb_state(uint32_t resid) {
    if (!slot_valid(resid)) {
        return ARB_STATE_IDLE;
    }
    return g_disk_table[resid].arb_state;
}

/*
 * SCSI address packing, validation, and system disk bus exclusion (resdll/disks/scsi.c).
 */
EXPORT uint32_t clusdisks_pack_scsi_addr(uint32_t port, uint32_t path_id,
                                         uint32_t target_id, uint32_t lun) {
    if (port > 255u || path_id > 255u || target_id > 127u || lun > 255u) {
        return INVALID_SCSIADDRESS_VALUE;
    }
    return (port << 24) | (path_id << 16) | (target_id << 8) | lun;
}

EXPORT uint32_t clusdisks_add_sys_scsi_addr(uint32_t port, uint32_t path_id,
                                            uint32_t target_id, uint32_t lun) {
    uint32_t i;
    if (clusdisks_pack_scsi_addr(port, path_id, target_id, lun) == INVALID_SCSIADDRESS_VALUE) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0u; i < MAX_SYS_SCSI_ADDRS; i++) {
        if (!g_sys_scsi_list[i].in_use) {
            g_sys_scsi_list[i].in_use = 1u;
            g_sys_scsi_list[i].port = (uint8_t)port;
            g_sys_scsi_list[i].path_id = (uint8_t)path_id;
            g_sys_scsi_list[i].target_id = (uint8_t)target_id;
            g_sys_scsi_list[i].lun = (uint8_t)lun;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_INSUFFICIENT_BUFFER;
}

EXPORT uint32_t clusdisks_is_system_scsi_addr(uint32_t port, uint32_t path_id,
                                              uint32_t target_id, uint32_t lun) {
    uint32_t i;
    for (i = 0u; i < MAX_SYS_SCSI_ADDRS; i++) {
        if (g_sys_scsi_list[i].in_use &&
            g_sys_scsi_list[i].port == (uint8_t)port &&
            g_sys_scsi_list[i].path_id == (uint8_t)path_id &&
            g_sys_scsi_list[i].target_id == (uint8_t)target_id &&
            g_sys_scsi_list[i].lun == (uint8_t)lun) {
            return 1u;
        }
    }
    return 0u;
}

EXPORT uint32_t clusdisks_set_disk_scsi_addr(uint32_t resid, uint32_t port,
                                             uint32_t path_id, uint32_t target_id,
                                             uint32_t lun, uint32_t manage_sys_buses) {
    uint32_t packed;
    if (!slot_valid(resid)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    packed = clusdisks_pack_scsi_addr(port, path_id, target_id, lun);
    if (packed == INVALID_SCSIADDRESS_VALUE) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!manage_sys_buses && clusdisks_is_system_scsi_addr(port, path_id, target_id, lun)) {
        return ERROR_INVALID_FUNCTION;
    }
    g_disk_table[resid].scsi_addr_packed = packed;
    return ERROR_SUCCESS;
}

/*
 * ClusterHashGuid from resdll/disks/mountpoints.c: XOR of four 32-bit GUID words.
 */
EXPORT uint32_t clusdisks_hash_guid(uint32_t w0, uint32_t w1, uint32_t w2, uint32_t w3) {
    return w0 ^ w1 ^ w2 ^ w3;
}

/*
 * Validate volume GUID prefix ("\??\Volume{" or "\\?\Volume{") and basic length
 * per MOUNTDEV_LOOKS_LIKE_VOLUME_GUID / MOUNTDEV_LOOKS_LIKE_ALT_VOLUME_GUID.
 * Writes caller ASCII bytes into g_scratch_buf via clusdisks_buf_set_byte.
 */
EXPORT uint32_t clusdisks_buf_set_byte(uint32_t index, uint32_t value) {
    if (index >= (uint32_t)sizeof(g_scratch_buf)) {
        return ERROR_INVALID_PARAMETER;
    }
    g_scratch_buf[index] = (uint8_t)(value & 0xFFu);
    return ERROR_SUCCESS;
}

EXPORT uint32_t clusdisks_validate_volume_guid(uint32_t byte_len) {
    static const uint8_t nt_prefix[MOUNTDEV_VOLUME_GUID_PREFIX_CHARS] = {
        '\\', '?', '?', '\\', 'V', 'o', 'l', 'u', 'm', 'e', '{'
    };
    static const uint8_t alt_prefix[MOUNTDEV_VOLUME_GUID_PREFIX_CHARS] = {
        '\\', '\\', '?', '\\', 'V', 'o', 'l', 'u', 'm', 'e', '{'
    };
    if (byte_len <= MOUNTDEV_VOLUME_GUID_PREFIX_CHARS || byte_len > (uint32_t)sizeof(g_scratch_buf)) {
        return 0u;
    }
    if (byte_equal(g_scratch_buf, nt_prefix, MOUNTDEV_VOLUME_GUID_PREFIX_CHARS)) {
        return 1u;
    }
    if (byte_equal(g_scratch_buf, alt_prefix, MOUNTDEV_VOLUME_GUID_PREFIX_CHARS)) {
        return 2u;
    }
    return 0u;
}

/*
 * Register a volume GUID mapping for a disk signature and partition number.
 * Enforces MAX_ALLOWED_VOLGUID_ENTRIES_PER_DISK unless MPS_IGNORE_MAX_VOLGUIDS is set.
 */
EXPORT uint32_t clusdisks_add_vol_guid(uint32_t resid, uint32_t partition_no,
                                       uint32_t w0, uint32_t w1, uint32_t w2, uint32_t w3) {
    uint32_t i;
    uint32_t hash;
    uint32_t disk_sig;
    uint32_t count = 0u;
    DISK_RES_SLOT *slot;

    if (!slot_valid(resid)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    slot = &g_disk_table[resid];
    if ((slot->mp_flags & MPS_ENABLED) == 0u) {
        return ERROR_INVALID_FUNCTION;
    }
    disk_sig = slot->signature;
    hash = clusdisks_hash_guid(w0, w1, w2, w3);

    for (i = 0u; i < MAX_ALLOWED_VOLGUID_ENTRIES_PER_DISK; i++) {
        if (g_vol_guids[i].in_use && g_vol_guids[i].disk_sig == disk_sig) {
            if (g_vol_guids[i].guid_hash == hash) {
                return ERROR_ALREADY_EXISTS;
            }
            count++;
        }
    }
    if (((slot->mp_flags & MPS_IGNORE_MAX_VOLGUIDS) == 0u) &&
        count >= MAX_ALLOWED_VOLGUID_ENTRIES_PER_DISK) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    for (i = 0u; i < MAX_ALLOWED_VOLGUID_ENTRIES_PER_DISK; i++) {
        if (!g_vol_guids[i].in_use) {
            g_vol_guids[i].in_use = 1u;
            g_vol_guids[i].partition_no = (uint8_t)(partition_no & 0xFFu);
            g_vol_guids[i].disk_sig = disk_sig;
            g_vol_guids[i].guid_hash = hash;
            g_vol_guids[i].flags = slot->mp_flags;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_INSUFFICIENT_BUFFER;
}

EXPORT uint32_t clusdisks_find_vol_guid(uint32_t resid, uint32_t guid_hash) {
    uint32_t i;
    uint32_t disk_sig;
    if (!slot_valid(resid)) {
        return INVALID_SCSIADDRESS_VALUE;
    }
    disk_sig = g_disk_table[resid].signature;
    for (i = 0u; i < MAX_ALLOWED_VOLGUID_ENTRIES_PER_DISK; i++) {
        if (g_vol_guids[i].in_use &&
            g_vol_guids[i].disk_sig == disk_sig &&
            g_vol_guids[i].guid_hash == guid_hash) {
            return (uint32_t)g_vol_guids[i].partition_no;
        }
    }
    return INVALID_SCSIADDRESS_VALUE;
}

/*
 * PnP WatchDisk / StopWatchingDisk / arrival notification (resdll/disks/pnp.c).
 */
EXPORT uint32_t clusdisks_pnp_watch(uint32_t resid, uint32_t partition_count) {
    uint32_t i;
    DISK_RES_SLOT *slot;
    if (!g_pnp_initialized) {
        return ERROR_NOT_READY;
    }
    if (!slot_valid(resid)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    slot = &g_disk_table[resid];
    for (i = 0u; i < MAX_WAITING_DISKS; i++) {
        if (g_waiting_disks[i].in_use && g_waiting_disks[i].signature == slot->signature) {
            g_waiting_disks[i].partition_count = partition_count;
            g_waiting_disks[i].signaled = 0u;
            return WM_WATCH_DISK;
        }
    }
    for (i = 0u; i < MAX_WAITING_DISKS; i++) {
        if (!g_waiting_disks[i].in_use) {
            g_waiting_disks[i].in_use = 1u;
            g_waiting_disks[i].signaled = 0u;
            g_waiting_disks[i].resid = resid;
            g_waiting_disks[i].signature = slot->signature;
            g_waiting_disks[i].partition_count = partition_count;
            return WM_WATCH_DISK;
        }
    }
    return ERROR_INSUFFICIENT_BUFFER;
}

EXPORT uint32_t clusdisks_pnp_notify_arrival(uint32_t signature, uint32_t partition_count) {
    uint32_t i;
    uint32_t matched = 0u;
    if (g_vol_list_updating) {
        return ERROR_NOT_READY;
    }
    g_vol_list_updating = 1u;
    for (i = 0u; i < MAX_WAITING_DISKS; i++) {
        if (g_waiting_disks[i].in_use &&
            g_waiting_disks[i].signature == signature &&
            partition_count >= g_waiting_disks[i].partition_count) {
            g_waiting_disks[i].signaled = 1u;
            if (slot_valid(g_waiting_disks[i].resid)) {
                g_disk_table[g_waiting_disks[i].resid].partition_count = partition_count;
            }
            matched++;
        }
    }
    g_vol_list_updating = 0u;
    return matched;
}

EXPORT uint32_t clusdisks_pnp_stop_watch(uint32_t resid) {
    uint32_t i;
    if (!slot_valid(resid)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    for (i = 0u; i < MAX_WAITING_DISKS; i++) {
        if (g_waiting_disks[i].in_use && g_waiting_disks[i].resid == resid) {
            byte_zero((uint8_t *)&g_waiting_disks[i], (uint32_t)sizeof(WAITING_DISK_REC));
            return WM_STOP_WATCH_DISK;
        }
    }
    return ERROR_NO_MORE_ITEMS;
}

/* Hold/Resume IO flag mirroring DoHoldIO / DoResumeIO (disksp.h) */
EXPORT uint32_t clusdisks_hold_io(uint32_t hold) {
    g_io_held = hold ? 1u : 0u;
    return g_io_held;
}
