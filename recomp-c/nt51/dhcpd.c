/*
 * nt51-dhcpd.c - Windows XP SP1 DHCP Server (dhcpssvc.dll)
 * Freestanding C->WASM port of core scope IP pool bitmap allocator,
 * exclusion ranges, static reservations, lease state machine, expiry/reclaim
 * scavenger, conflict check, and relay-agent (giaddr) scope selection helpers.
 *
 * Source references (NT 5.1 XPSP1, net/dhcp/server/):
 *   server/dhcpsrv.h   - Central DHCP server include
 *   server/dhcpdef.h   - ADDRESS_STATE_OFFERED (0), ADDRESS_STATE_ACTIVE (1),
 *                        ADDRESS_STATE_DECLINED (2), ADDRESS_STATE_DOOM (3),
 *                        ADDRESS_BIT_MASK_IGN (0xF0), ADDRESS_BIT_DELETED (0x80),
 *                        ADDRESS_BIT_UNREGISTERED (0x40), ADDRESS_BIT_BOTH_REC (0x20),
 *                        ADDRESS_BIT_CLEANUP (0x10), DHCP_ERROR_SUBNET_NOT_FOUND
 *   server/database.c  - ClientTable record fields (IpAddress, HardwareAddress,
 *                        State, LeaseTerminates, SubnetMask, ClientType)
 *   server/bootphlp.c  - BOOTP helper constants and boot-table parsing pattern
 *   server/pendingc.h  - Pending context fields (RawHwAddr, Address, LeaseDuration,
 *                        T1, T2, ExpiryTime)
 *   server/scavengr.c  - Scavenger sweep semantics for expired/doomed leases
 *   server/stoc.c      - DhcpDetermineInfoFromMessage giaddr relay-agent scope
 *                        selection and conflict detection flow
 *   mm/bitmask.h       - M_EXCL, MM_FLAG_ALLOW_DHCP, MM_FLAG_ALLOW_BOOTP,
 *                        MemBit* allocator semantics
 *   mm/range.h         - M_RANGE, MemRangeInit validation (Start <= End &&
 *                        (Start & Mask) == (End & Mask)), MemRangeCompare
 *   mm/reserve.h       - M_RESERVATION, MemReserveAdd/Del/FindByClientUID/FindByAddress
 *
 * All exported parameters use uint32_t to avoid wasm32 signext i8 issues.
 * Zero libc imports: no memcpy/memset/stack-heavy locals or 64-bit multiplies.
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 DHCP server constants                                       */
/* ------------------------------------------------------------------ */

/* dhcpdef.h: IP Address states */
#define ADDRESS_STATE_OFFERED       0u
#define ADDRESS_STATE_ACTIVE        1u
#define ADDRESS_STATE_DECLINED      2u
#define ADDRESS_STATE_DOOM          3u /* expired / doomed lease state */
#define ADDRESS_STATE_EXPIRED       ADDRESS_STATE_DOOM
#define ADDRESS_STATE_RELEASED      4u /* freestanding released state before reclaim */

/* dhcpdef.h: DynDns address state flag bits */
#define ADDRESS_BIT_MASK_IGN        0xF0u
#define ADDRESS_BIT_CLEANUP         0x10u
#define ADDRESS_BIT_BOTH_REC        0x20u
#define ADDRESS_BIT_UNREGISTERED    0x40u
#define ADDRESS_BIT_DELETED         0x80u

/* dhcpdef.h: error sentinel */
#define DHCP_ERROR_SUBNET_NOT_FOUND 0xFFFFFFFFu

/* mm/bitmask.h: range/client allowance flags */
#define MM_FLAG_ALLOW_DHCP          0x01u
#define MM_FLAG_ALLOW_BOOTP         0x02u

/* Pool, exclusion, reservation, lease, and scope limits */
#define DHCP_MAX_POOL_SIZE          256u
#define DHCP_BITMAP_BYTES           (DHCP_MAX_POOL_SIZE / 8u)
#define DHCP_MAX_EXCLUSIONS         16u
#define DHCP_MAX_RESERVATIONS       16u
#define DHCP_MAX_LEASES             256u
#define DHCP_MAX_SCOPES             8u
#define DHCP_MAC_LEN                6u

/* Return codes */
#define DHCP_OK                     0
#define DHCP_ERR_INVALID            (-1)
#define DHCP_ERR_NOT_FOUND          (-2)
#define DHCP_ERR_EXISTS             (-3)
#define DHCP_ERR_FULL               (-4)
#define DHCP_ERR_OUT_OF_SCOPE       (-5)
#define DHCP_ERR_EXCLUDED           (-6)
#define DHCP_ERR_CONFLICT           (-7)
#define DHCP_ERR_BAD_STATE          (-8)

/* Conflict check status codes */
#define DHCP_CONFLICT_NONE          0u
#define DHCP_CONFLICT_ALLOCATED     1u
#define DHCP_CONFLICT_EXCLUDED      2u
#define DHCP_CONFLICT_DECLINED      3u
#define DHCP_CONFLICT_RESERVED      4u
#define DHCP_CONFLICT_OUT_OF_SCOPE  5u

/* ------------------------------------------------------------------ */
/* Static state (avoid large wasm32 stack frames)                     */
/* ------------------------------------------------------------------ */

typedef struct {
    uint32_t start_ip;
    uint32_t end_ip;
    uint8_t  valid;
    uint8_t  pad[3];
} dhcp_excl_t;

typedef struct {
    uint32_t ip;
    uint32_t flags;
    uint8_t  mac[DHCP_MAC_LEN];
    uint8_t  valid;
    uint8_t  pad;
} dhcp_reservation_t;

typedef struct {
    uint32_t ip;
    uint32_t subnet_mask;
    uint32_t lease_start;
    uint32_t lease_expires;
    uint32_t t1;
    uint32_t t2;
    uint8_t  mac[DHCP_MAC_LEN];
    uint8_t  state;
    uint8_t  client_type;
    uint8_t  valid;
    uint8_t  pad[3];
} dhcp_lease_t;

typedef struct {
    uint32_t subnet_ip;
    uint32_t subnet_mask;
    uint32_t start_ip;
    uint32_t end_ip;
    uint8_t  active;
    uint8_t  pad[3];
} dhcp_scope_entry_t;

/* Primary active pool (mm/range.h + mm/bitmask.h) */
static uint32_t g_pool_start_ip = 0u;
static uint32_t g_pool_end_ip   = 0u;
static uint32_t g_pool_mask     = 0u;
static uint32_t g_pool_size     = 0u;
static uint32_t g_pool_cursor   = 0u;
static uint32_t g_pool_active   = 0u;

/* Allocation and exclusion bitmaps (bit = 1 means allocated / excluded) */
static uint8_t g_alloc_bitmap[DHCP_BITMAP_BYTES];
static uint8_t g_excl_bitmap[DHCP_BITMAP_BYTES];

/* Exclusion list (M_EXCL) */
static dhcp_excl_t g_exclusions[DHCP_MAX_EXCLUSIONS];

/* Static reservation table (M_RESERVATION) */
static dhcp_reservation_t g_reservations[DHCP_MAX_RESERVATIONS];

/* Lease database table (database.c ClientTable model) */
static dhcp_lease_t g_leases[DHCP_MAX_LEASES];

/* Multi-scope table for giaddr relay-agent selection (stoc.c) */
static dhcp_scope_entry_t g_scopes[DHCP_MAX_SCOPES];

/* Scratch MAC buffer for JS callers passing 6 bytes */
static uint8_t g_mac_buf[DHCP_MAC_LEN];

/* ------------------------------------------------------------------ */
/* Freestanding byte/bit helpers (no libc imports)                    */
/* ------------------------------------------------------------------ */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void copy_mac(uint8_t *dst, const uint8_t *src) {
    uint32_t i;
    for (i = 0u; i < DHCP_MAC_LEN; i++) {
        dst[i] = src[i];
    }
}

static uint32_t mac_equal(const uint8_t *a, const uint8_t *b) {
    uint32_t i;
    for (i = 0u; i < DHCP_MAC_LEN; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t bit_get(const uint8_t *bm, uint32_t idx) {
    return (bm[idx >> 3u] >> (idx & 7u)) & 1u;
}

static void bit_set(uint8_t *bm, uint32_t idx) {
    bm[idx >> 3u] |= (uint8_t)(1u << (idx & 7u));
}

static void bit_clear(uint8_t *bm, uint32_t idx) {
    bm[idx >> 3u] &= (uint8_t)(~(1u << (idx & 7u)));
}

static uint32_t is_ip_in_pool(uint32_t ip) {
    if (g_pool_active == 0u) {
        return 0u;
    }
    if (ip < g_pool_start_ip || ip > g_pool_end_ip) {
        return 0u;
    }
    return 1u;
}

static uint32_t ip_to_idx(uint32_t ip) {
    return ip - g_pool_start_ip;
}

static int32_t find_reservation_by_mac_internal(const uint8_t *mac) {
    uint32_t i;
    for (i = 0u; i < DHCP_MAX_RESERVATIONS; i++) {
        if (g_reservations[i].valid && mac_equal(g_reservations[i].mac, mac)) {
            return (int32_t)i;
        }
    }
    return -1;
}

static int32_t find_reservation_by_ip_internal(uint32_t ip) {
    uint32_t i;
    for (i = 0u; i < DHCP_MAX_RESERVATIONS; i++) {
        if (g_reservations[i].valid && g_reservations[i].ip == ip) {
            return (int32_t)i;
        }
    }
    return -1;
}

static int32_t find_lease_by_ip_internal(uint32_t ip) {
    uint32_t i;
    for (i = 0u; i < DHCP_MAX_LEASES; i++) {
        if (g_leases[i].valid && g_leases[i].ip == ip) {
            return (int32_t)i;
        }
    }
    return -1;
}

static int32_t find_lease_by_mac_internal(const uint8_t *mac) {
    uint32_t i;
    for (i = 0u; i < DHCP_MAX_LEASES; i++) {
        if (g_leases[i].valid && mac_equal(g_leases[i].mac, mac)) {
            return (int32_t)i;
        }
    }
    return -1;
}

static uint32_t pack_mac_from_u32(uint32_t hi, uint32_t lo, uint8_t *out) {
    /* hi holds bytes [0..1] in low 16 bits; lo holds bytes [2..5] */
    out[0] = (uint8_t)((hi >> 8u) & 0xFFu);
    out[1] = (uint8_t)(hi & 0xFFu);
    out[2] = (uint8_t)((lo >> 24u) & 0xFFu);
    out[3] = (uint8_t)((lo >> 16u) & 0xFFu);
    out[4] = (uint8_t)((lo >> 8u) & 0xFFu);
    out[5] = (uint8_t)(lo & 0xFFu);
    return 1u;
}

static void clear_all_state(void) {
    uint32_t i;

    g_pool_start_ip = 0u;
    g_pool_end_ip   = 0u;
    g_pool_mask     = 0u;
    g_pool_size     = 0u;
    g_pool_cursor   = 0u;
    g_pool_active   = 0u;

    zero_bytes(g_alloc_bitmap, DHCP_BITMAP_BYTES);
    zero_bytes(g_excl_bitmap, DHCP_BITMAP_BYTES);

    for (i = 0u; i < DHCP_MAX_EXCLUSIONS; i++) {
        g_exclusions[i].start_ip = 0u;
        g_exclusions[i].end_ip   = 0u;
        g_exclusions[i].valid    = 0u;
    }

    for (i = 0u; i < DHCP_MAX_RESERVATIONS; i++) {
        g_reservations[i].ip    = 0u;
        g_reservations[i].flags = 0u;
        zero_bytes(g_reservations[i].mac, DHCP_MAC_LEN);
        g_reservations[i].valid = 0u;
    }

    for (i = 0u; i < DHCP_MAX_LEASES; i++) {
        g_leases[i].ip            = 0u;
        g_leases[i].subnet_mask   = 0u;
        g_leases[i].lease_start   = 0u;
        g_leases[i].lease_expires = 0u;
        g_leases[i].t1            = 0u;
        g_leases[i].t2            = 0u;
        zero_bytes(g_leases[i].mac, DHCP_MAC_LEN);
        g_leases[i].state         = 0u;
        g_leases[i].client_type   = 0u;
        g_leases[i].valid         = 0u;
    }

    for (i = 0u; i < DHCP_MAX_SCOPES; i++) {
        g_scopes[i].subnet_ip   = 0u;
        g_scopes[i].subnet_mask = 0u;
        g_scopes[i].start_ip    = 0u;
        g_scopes[i].end_ip      = 0u;
        g_scopes[i].active      = 0u;
    }

    zero_bytes(g_mac_buf, DHCP_MAC_LEN);
}

/* ------------------------------------------------------------------ */
/* Module initialization & scratch buffer                             */
/* ------------------------------------------------------------------ */

WASM_EXPORT void dhcp_reset(void) {
    clear_all_state();
}

WASM_EXPORT uint32_t dhcp_get_mac_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_mac_buf;
}

/* ------------------------------------------------------------------ */
/* Scope range & subnet bitmap allocator (mm/range.h, mm/bitmask.h)   */
/* ------------------------------------------------------------------ */

/*
 * Initialize the active IPv4 scope pool.
 * Matches MemRangeInit validation: start_ip <= end_ip and
 * (start_ip & mask) == (end_ip & mask), capped at DHCP_MAX_POOL_SIZE (256).
 */
WASM_EXPORT int32_t dhcp_pool_init(uint32_t start_ip, uint32_t end_ip, uint32_t mask) {
    uint32_t count;

    if (mask == 0u || start_ip > end_ip) {
        return DHCP_ERR_INVALID;
    }
    if ((start_ip & mask) != (end_ip & mask)) {
        return DHCP_ERR_INVALID;
    }
    count = (end_ip - start_ip) + 1u;
    if (count == 0u || count > DHCP_MAX_POOL_SIZE) {
        return DHCP_ERR_INVALID;
    }

    zero_bytes(g_alloc_bitmap, DHCP_BITMAP_BYTES);
    zero_bytes(g_excl_bitmap, DHCP_BITMAP_BYTES);

    g_pool_start_ip = start_ip;
    g_pool_end_ip   = end_ip;
    g_pool_mask     = mask;
    g_pool_size     = count;
    g_pool_cursor   = 0u;
    g_pool_active   = 1u;

    /* Clear old exclusions tied to previous range */
    {
        uint32_t i;
        for (i = 0u; i < DHCP_MAX_EXCLUSIONS; i++) {
            g_exclusions[i].start_ip = 0u;
            g_exclusions[i].end_ip   = 0u;
            g_exclusions[i].valid    = 0u;
        }
    }

    return DHCP_OK;
}

/*
 * Mark an exclusion range [excl_start, excl_end] inside the active pool.
 * Matches M_EXCL handling in mm/bitmask.h.
 */
WASM_EXPORT int32_t dhcp_pool_add_exclusion(uint32_t excl_start, uint32_t excl_end) {
    uint32_t slot;
    uint32_t i;
    uint32_t idx_start;
    uint32_t idx_end;

    if (g_pool_active == 0u || excl_start > excl_end) {
        return DHCP_ERR_INVALID;
    }
    if (!is_ip_in_pool(excl_start) || !is_ip_in_pool(excl_end)) {
        return DHCP_ERR_OUT_OF_SCOPE;
    }

    slot = DHCP_MAX_EXCLUSIONS;
    for (i = 0u; i < DHCP_MAX_EXCLUSIONS; i++) {
        if (g_exclusions[i].valid == 0u) {
            slot = i;
            break;
        }
    }
    if (slot == DHCP_MAX_EXCLUSIONS) {
        return DHCP_ERR_FULL;
    }

    g_exclusions[slot].start_ip = excl_start;
    g_exclusions[slot].end_ip   = excl_end;
    g_exclusions[slot].valid    = 1u;

    idx_start = ip_to_idx(excl_start);
    idx_end   = ip_to_idx(excl_end);
    for (i = idx_start; i <= idx_end; i++) {
        bit_set(g_excl_bitmap, i);
    }

    return (int32_t)slot;
}

WASM_EXPORT uint32_t dhcp_pool_in_scope(uint32_t ip) {
    return is_ip_in_pool(ip);
}

WASM_EXPORT uint32_t dhcp_pool_is_excluded(uint32_t ip) {
    if (!is_ip_in_pool(ip)) {
        return 0u;
    }
    return bit_get(g_excl_bitmap, ip_to_idx(ip));
}

WASM_EXPORT uint32_t dhcp_pool_is_allocated(uint32_t ip) {
    if (!is_ip_in_pool(ip)) {
        return 0u;
    }
    return bit_get(g_alloc_bitmap, ip_to_idx(ip));
}

/*
 * Allocate the next free non-excluded, non-reserved IPv4 address using a
 * round-robin cursor like MemBitGetSomeClearedBit (mm/bitmask.h).
 * Returns the allocated IPv4 address, or 0 if pool is inactive or full.
 */
WASM_EXPORT uint32_t dhcp_pool_alloc_next(void) {
    uint32_t step;

    if (g_pool_active == 0u) {
        return 0u;
    }

    for (step = 0u; step < g_pool_size; step++) {
        uint32_t idx = g_pool_cursor + step;
        uint32_t ip;

        if (idx >= g_pool_size) {
            idx -= g_pool_size;
        }
        if (bit_get(g_excl_bitmap, idx) != 0u) {
            continue;
        }
        if (bit_get(g_alloc_bitmap, idx) != 0u) {
            continue;
        }
        ip = g_pool_start_ip + idx;
        if (find_reservation_by_ip_internal(ip) >= 0) {
            continue;
        }

        bit_set(g_alloc_bitmap, idx);
        g_pool_cursor = idx + 1u;
        if (g_pool_cursor >= g_pool_size) {
            g_pool_cursor = 0u;
        }
        return ip;
    }

    return 0u;
}

/*
 * Mark a specific IP address allocated in the bitmap (used for reservations
 * or requested addresses).
 */
WASM_EXPORT int32_t dhcp_pool_mark_allocated(uint32_t ip) {
    uint32_t idx;

    if (!is_ip_in_pool(ip)) {
        return DHCP_ERR_OUT_OF_SCOPE;
    }
    idx = ip_to_idx(ip);
    if (bit_get(g_excl_bitmap, idx) != 0u) {
        return DHCP_ERR_EXCLUDED;
    }
    bit_set(g_alloc_bitmap, idx);
    return DHCP_OK;
}

/*
 * Release an IP address back to the pool bitmap.
 */
WASM_EXPORT int32_t dhcp_pool_release_ip(uint32_t ip) {
    uint32_t idx;

    if (!is_ip_in_pool(ip)) {
        return DHCP_ERR_OUT_OF_SCOPE;
    }
    idx = ip_to_idx(ip);
    if (bit_get(g_alloc_bitmap, idx) == 0u) {
        return DHCP_ERR_NOT_FOUND;
    }
    bit_clear(g_alloc_bitmap, idx);
    return DHCP_OK;
}

WASM_EXPORT uint32_t dhcp_pool_count_free(void) {
    uint32_t i;
    uint32_t free_count = 0u;

    if (g_pool_active == 0u) {
        return 0u;
    }
    for (i = 0u; i < g_pool_size; i++) {
        if (bit_get(g_excl_bitmap, i) == 0u &&
            bit_get(g_alloc_bitmap, i) == 0u &&
            find_reservation_by_ip_internal(g_pool_start_ip + i) < 0) {
            free_count++;
        }
    }
    return free_count;
}

WASM_EXPORT uint32_t dhcp_pool_count_used(void) {
    uint32_t i;
    uint32_t used_count = 0u;

    if (g_pool_active == 0u) {
        return 0u;
    }
    for (i = 0u; i < g_pool_size; i++) {
        if (bit_get(g_alloc_bitmap, i) != 0u) {
            used_count++;
        }
    }
    return used_count;
}

WASM_EXPORT uint32_t dhcp_pool_count_excluded(void) {
    uint32_t i;
    uint32_t excl_count = 0u;

    if (g_pool_active == 0u) {
        return 0u;
    }
    for (i = 0u; i < g_pool_size; i++) {
        if (bit_get(g_excl_bitmap, i) != 0u) {
            excl_count++;
        }
    }
    return excl_count;
}

/* ------------------------------------------------------------------ */
/* Static reservation table (mm/reserve.h)                            */
/* ------------------------------------------------------------------ */

/*
 * Add a static 6-byte MAC -> IPv4 reservation.
 * Rejects duplicate IP or duplicate MAC (matches MemReserveAdd semantics).
 */
WASM_EXPORT int32_t dhcp_reserve_add(uint32_t ip, uint32_t mac_hi, uint32_t mac_lo, uint32_t flags) {
    uint8_t mac[DHCP_MAC_LEN];
    uint32_t i;
    uint32_t slot = DHCP_MAX_RESERVATIONS;

    if (ip == 0u) {
        return DHCP_ERR_INVALID;
    }
    pack_mac_from_u32(mac_hi, mac_lo, mac);

    if (find_reservation_by_ip_internal(ip) >= 0) {
        return DHCP_ERR_EXISTS;
    }
    if (find_reservation_by_mac_internal(mac) >= 0) {
        return DHCP_ERR_EXISTS;
    }

    for (i = 0u; i < DHCP_MAX_RESERVATIONS; i++) {
        if (g_reservations[i].valid == 0u) {
            slot = i;
            break;
        }
    }
    if (slot == DHCP_MAX_RESERVATIONS) {
        return DHCP_ERR_FULL;
    }

    g_reservations[slot].ip    = ip;
    g_reservations[slot].flags = (flags != 0u) ? flags : (MM_FLAG_ALLOW_DHCP | MM_FLAG_ALLOW_BOOTP);
    copy_mac(g_reservations[slot].mac, mac);
    g_reservations[slot].valid = 1u;

    return (int32_t)slot;
}

WASM_EXPORT int32_t dhcp_reserve_remove_by_ip(uint32_t ip) {
    int32_t idx = find_reservation_by_ip_internal(ip);
    if (idx < 0) {
        return DHCP_ERR_NOT_FOUND;
    }
    g_reservations[idx].valid = 0u;
    g_reservations[idx].ip    = 0u;
    g_reservations[idx].flags = 0u;
    zero_bytes(g_reservations[idx].mac, DHCP_MAC_LEN);
    return DHCP_OK;
}

WASM_EXPORT uint32_t dhcp_reserve_lookup_by_mac(uint32_t mac_hi, uint32_t mac_lo) {
    uint8_t mac[DHCP_MAC_LEN];
    int32_t idx;

    pack_mac_from_u32(mac_hi, mac_lo, mac);
    idx = find_reservation_by_mac_internal(mac);
    if (idx < 0) {
        return 0u;
    }
    return g_reservations[idx].ip;
}

/*
 * Lookup reservation by IPv4 address.
 * Writes the 6-byte MAC into g_mac_buf (readable via dhcp_get_mac_buf_ptr())
 * and returns 1 if found, 0 if not found.
 */
WASM_EXPORT uint32_t dhcp_reserve_lookup_by_ip(uint32_t ip) {
    int32_t idx = find_reservation_by_ip_internal(ip);
    if (idx < 0) {
        return 0u;
    }
    copy_mac(g_mac_buf, g_reservations[idx].mac);
    return 1u;
}

WASM_EXPORT uint32_t dhcp_reserve_get_flags(uint32_t ip) {
    int32_t idx = find_reservation_by_ip_internal(ip);
    if (idx < 0) {
        return 0u;
    }
    return g_reservations[idx].flags;
}

/* ------------------------------------------------------------------ */
/* Lease record state machine & scavenger (dhcpdef.h, database.c,     */
/* scavengr.c)                                                        */
/* ------------------------------------------------------------------ */

static uint32_t is_valid_lease_transition(uint32_t old_state, uint32_t new_state) {
    uint32_t cur = old_state & (~ADDRESS_BIT_MASK_IGN);
    uint32_t nxt = new_state & (~ADDRESS_BIT_MASK_IGN);

    if (cur == nxt) {
        return 1u;
    }
    if (cur == ADDRESS_STATE_OFFERED) {
        return (nxt == ADDRESS_STATE_ACTIVE ||
                nxt == ADDRESS_STATE_DECLINED ||
                nxt == ADDRESS_STATE_EXPIRED ||
                nxt == ADDRESS_STATE_RELEASED) ? 1u : 0u;
    }
    if (cur == ADDRESS_STATE_ACTIVE) {
        return (nxt == ADDRESS_STATE_DECLINED ||
                nxt == ADDRESS_STATE_EXPIRED ||
                nxt == ADDRESS_STATE_RELEASED) ? 1u : 0u;
    }
    if (cur == ADDRESS_STATE_DECLINED) {
        return (nxt == ADDRESS_STATE_EXPIRED ||
                nxt == ADDRESS_STATE_RELEASED) ? 1u : 0u;
    }
    if (cur == ADDRESS_STATE_EXPIRED) {
        return (nxt == ADDRESS_STATE_OFFERED ||
                nxt == ADDRESS_STATE_ACTIVE ||
                nxt == ADDRESS_STATE_RELEASED) ? 1u : 0u;
    }
    if (cur == ADDRESS_STATE_RELEASED) {
        return (nxt == ADDRESS_STATE_OFFERED ||
                nxt == ADDRESS_STATE_ACTIVE) ? 1u : 0u;
    }
    return 0u;
}

/*
 * Create or replace a lease record in ADDRESS_STATE_OFFERED.
 * Marks the IP allocated in the pool bitmap if it belongs to the active pool.
 */
WASM_EXPORT int32_t dhcp_lease_offer(
    uint32_t ip,
    uint32_t mac_hi,
    uint32_t mac_lo,
    uint32_t now_sec,
    uint32_t duration_sec
) {
    uint8_t mac[DHCP_MAC_LEN];
    int32_t idx;
    uint32_t i;
    uint32_t half;
    uint32_t t2_delta;

    if (ip == 0u || duration_sec == 0u) {
        return DHCP_ERR_INVALID;
    }
    if (g_pool_active != 0u && !is_ip_in_pool(ip)) {
        return DHCP_ERR_OUT_OF_SCOPE;
    }
    if (g_pool_active != 0u && bit_get(g_excl_bitmap, ip_to_idx(ip)) != 0u) {
        return DHCP_ERR_EXCLUDED;
    }

    pack_mac_from_u32(mac_hi, mac_lo, mac);

    idx = find_lease_by_ip_internal(ip);
    if (idx >= 0) {
        uint32_t cur_state = g_leases[idx].state & (~ADDRESS_BIT_MASK_IGN);
        if (cur_state == ADDRESS_STATE_ACTIVE && !mac_equal(g_leases[idx].mac, mac)) {
            return DHCP_ERR_CONFLICT;
        }
        if (cur_state == ADDRESS_STATE_DECLINED) {
            return DHCP_ERR_CONFLICT;
        }
    } else {
        for (i = 0u; i < DHCP_MAX_LEASES; i++) {
            if (g_leases[i].valid == 0u) {
                idx = (int32_t)i;
                break;
            }
        }
        if (idx < 0) {
            return DHCP_ERR_FULL;
        }
    }

    /* RFC 2131 / NT 5.1 default renewal times: T1 = 0.5 * lease, T2 = 0.875 * lease */
    half = duration_sec >> 1u;
    t2_delta = (duration_sec >> 1u) + (duration_sec >> 2u) + (duration_sec >> 3u);

    g_leases[idx].ip            = ip;
    g_leases[idx].subnet_mask   = g_pool_mask;
    g_leases[idx].lease_start   = now_sec;
    g_leases[idx].lease_expires = now_sec + duration_sec;
    g_leases[idx].t1            = now_sec + half;
    g_leases[idx].t2            = now_sec + t2_delta;
    copy_mac(g_leases[idx].mac, mac);
    g_leases[idx].state         = (uint8_t)ADDRESS_STATE_OFFERED;
    g_leases[idx].client_type   = (uint8_t)MM_FLAG_ALLOW_DHCP;
    g_leases[idx].valid         = 1u;

    if (is_ip_in_pool(ip)) {
        bit_set(g_alloc_bitmap, ip_to_idx(ip));
    }

    return idx;
}

WASM_EXPORT int32_t dhcp_lease_set_state(uint32_t ip, uint32_t new_state, uint32_t now_sec, uint32_t duration_sec) {
    int32_t idx = find_lease_by_ip_internal(ip);
    uint32_t masked_new;

    if (idx < 0) {
        return DHCP_ERR_NOT_FOUND;
    }
    if (!is_valid_lease_transition(g_leases[idx].state, new_state)) {
        return DHCP_ERR_BAD_STATE;
    }

    masked_new = new_state & (~ADDRESS_BIT_MASK_IGN);
    g_leases[idx].state = (uint8_t)((g_leases[idx].state & ADDRESS_BIT_MASK_IGN) | masked_new);

    if (masked_new == ADDRESS_STATE_ACTIVE && duration_sec > 0u) {
        uint32_t half = duration_sec >> 1u;
        uint32_t t2_delta = (duration_sec >> 1u) + (duration_sec >> 2u) + (duration_sec >> 3u);
        g_leases[idx].lease_start   = now_sec;
        g_leases[idx].lease_expires = now_sec + duration_sec;
        g_leases[idx].t1            = now_sec + half;
        g_leases[idx].t2            = now_sec + t2_delta;
    }

    if (masked_new == ADDRESS_STATE_RELEASED && is_ip_in_pool(ip)) {
        bit_clear(g_alloc_bitmap, ip_to_idx(ip));
    }

    return DHCP_OK;
}

WASM_EXPORT int32_t dhcp_lease_get_state(uint32_t ip) {
    int32_t idx = find_lease_by_ip_internal(ip);
    if (idx < 0) {
        return DHCP_ERR_NOT_FOUND;
    }
    return (int32_t)(g_leases[idx].state & (~ADDRESS_BIT_MASK_IGN));
}

WASM_EXPORT uint32_t dhcp_lease_get_expiry(uint32_t ip) {
    int32_t idx = find_lease_by_ip_internal(ip);
    if (idx < 0) {
        return 0u;
    }
    return g_leases[idx].lease_expires;
}

WASM_EXPORT uint32_t dhcp_lease_find_by_mac(uint32_t mac_hi, uint32_t mac_lo) {
    uint8_t mac[DHCP_MAC_LEN];
    int32_t idx;

    pack_mac_from_u32(mac_hi, mac_lo, mac);
    idx = find_lease_by_mac_internal(mac);
    if (idx < 0) {
        return 0u;
    }
    return g_leases[idx].ip;
}

/*
 * Scavenger expiry/reclaim sweep (scavengr.c).
 * - Transitions OFFERED/ACTIVE/DECLINED leases with lease_expires <= now_sec
 *   to ADDRESS_STATE_EXPIRED (ADDRESS_STATE_DOOM) and sets ADDRESS_BIT_CLEANUP.
 * - Reclaims RELEASED leases and EXPIRED leases whose expiry + doom_grace_sec
 *   <= now_sec: frees their pool bitmap bit and invalidates the record.
 * Returns the number of reclaimed lease slots.
 */
WASM_EXPORT uint32_t dhcp_lease_sweep(uint32_t now_sec, uint32_t doom_grace_sec) {
    uint32_t i;
    uint32_t reclaimed = 0u;

    for (i = 0u; i < DHCP_MAX_LEASES; i++) {
        uint32_t st;
        if (g_leases[i].valid == 0u) {
            continue;
        }
        st = g_leases[i].state & (~ADDRESS_BIT_MASK_IGN);

        if (st == ADDRESS_STATE_RELEASED) {
            if (is_ip_in_pool(g_leases[i].ip)) {
                bit_clear(g_alloc_bitmap, ip_to_idx(g_leases[i].ip));
            }
            g_leases[i].valid = 0u;
            g_leases[i].ip    = 0u;
            reclaimed++;
            continue;
        }

        if (st == ADDRESS_STATE_OFFERED ||
            st == ADDRESS_STATE_ACTIVE ||
            st == ADDRESS_STATE_DECLINED) {
            if (now_sec >= g_leases[i].lease_expires) {
                g_leases[i].state = (uint8_t)((g_leases[i].state & ADDRESS_BIT_MASK_IGN) |
                                              ADDRESS_STATE_EXPIRED |
                                              ADDRESS_BIT_CLEANUP);
                st = ADDRESS_STATE_EXPIRED;
            }
        }

        if (st == ADDRESS_STATE_EXPIRED) {
            uint32_t elapsed = now_sec - g_leases[i].lease_expires;
            if (now_sec >= g_leases[i].lease_expires && elapsed >= doom_grace_sec) {
                if (is_ip_in_pool(g_leases[i].ip)) {
                    bit_clear(g_alloc_bitmap, ip_to_idx(g_leases[i].ip));
                }
                g_leases[i].valid = 0u;
                g_leases[i].ip    = 0u;
                reclaimed++;
            }
        }
    }

    return reclaimed;
}

/* ------------------------------------------------------------------ */
/* Conflict check & relay-agent (giaddr) scope selection (stoc.c)     */
/* ------------------------------------------------------------------ */

/*
 * Check whether an IPv4 address has a conflict for a given client MAC.
 * Returns one of DHCP_CONFLICT_* constants.
 */
WASM_EXPORT uint32_t dhcp_check_conflict(uint32_t ip, uint32_t mac_hi, uint32_t mac_lo) {
    uint8_t mac[DHCP_MAC_LEN];
    int32_t res_idx;
    int32_t lease_idx;

    if (!is_ip_in_pool(ip)) {
        return DHCP_CONFLICT_OUT_OF_SCOPE;
    }
    if (bit_get(g_excl_bitmap, ip_to_idx(ip)) != 0u) {
        return DHCP_CONFLICT_EXCLUDED;
    }

    pack_mac_from_u32(mac_hi, mac_lo, mac);

    res_idx = find_reservation_by_ip_internal(ip);
    if (res_idx >= 0 && !mac_equal(g_reservations[res_idx].mac, mac)) {
        return DHCP_CONFLICT_RESERVED;
    }

    lease_idx = find_lease_by_ip_internal(ip);
    if (lease_idx >= 0) {
        uint32_t st = g_leases[lease_idx].state & (~ADDRESS_BIT_MASK_IGN);
        if (st == ADDRESS_STATE_DECLINED) {
            return DHCP_CONFLICT_DECLINED;
        }
        if ((st == ADDRESS_STATE_OFFERED || st == ADDRESS_STATE_ACTIVE) &&
            !mac_equal(g_leases[lease_idx].mac, mac)) {
            return DHCP_CONFLICT_ALLOCATED;
        }
    }

    if (bit_get(g_alloc_bitmap, ip_to_idx(ip)) != 0u && lease_idx < 0) {
        return DHCP_CONFLICT_ALLOCATED;
    }

    return DHCP_CONFLICT_NONE;
}

/*
 * Register a scope descriptor for relay-agent (giaddr) selection.
 * Matches NT 5.1 DhcpDetermineInfoFromMessage subnet matching in stoc.c.
 */
WASM_EXPORT int32_t dhcp_scope_register(
    uint32_t scope_id,
    uint32_t subnet_ip,
    uint32_t subnet_mask,
    uint32_t start_ip,
    uint32_t end_ip
) {
    if (scope_id >= DHCP_MAX_SCOPES || subnet_mask == 0u || start_ip > end_ip) {
        return DHCP_ERR_INVALID;
    }
    if ((start_ip & subnet_mask) != (subnet_ip & subnet_mask) ||
        (end_ip & subnet_mask) != (subnet_ip & subnet_mask)) {
        return DHCP_ERR_INVALID;
    }

    g_scopes[scope_id].subnet_ip   = subnet_ip & subnet_mask;
    g_scopes[scope_id].subnet_mask = subnet_mask;
    g_scopes[scope_id].start_ip    = start_ip;
    g_scopes[scope_id].end_ip      = end_ip;
    g_scopes[scope_id].active      = 1u;
    return DHCP_OK;
}

/*
 * Select the scope for an incoming BOOTP/DHCP packet based on giaddr
 * (RelayAgentIpAddress) or endpoint_ip when giaddr == 0.
 * Mirrors DhcpDetermineInfoFromMessage (stoc.c:1645-1660).
 * Returns scope_id (0..DHCP_MAX_SCOPES-1), or DHCP_ERROR_SUBNET_NOT_FOUND.
 */
WASM_EXPORT uint32_t dhcp_select_scope_giaddr(uint32_t giaddr, uint32_t endpoint_ip) {
    uint32_t target_ip = (giaddr != 0u) ? giaddr : endpoint_ip;
    uint32_t i;

    if (target_ip == 0u) {
        return DHCP_ERROR_SUBNET_NOT_FOUND;
    }

    for (i = 0u; i < DHCP_MAX_SCOPES; i++) {
        if (g_scopes[i].active == 0u) {
            continue;
        }
        if ((target_ip & g_scopes[i].subnet_mask) == g_scopes[i].subnet_ip) {
            return i;
        }
    }

    return DHCP_ERROR_SUBNET_NOT_FOUND;
}
