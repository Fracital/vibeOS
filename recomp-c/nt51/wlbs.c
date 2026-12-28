/*
 * Standalone freestanding C -> WASM port of core NT 5.1 WLBS (Network Load
 * Balancing) driver algorithms and state machine.
 *
 * Derived from Microsoft NT 5.1 XPSP1 sources under:
 *   net/wlbs/driver/load.h
 *   net/wlbs/driver/load.c
 *   net/wlbs/driver/main.h
 *   net/wlbs/driver/init.h
 *   net/wlbs/driver/params.h
 *   net/inc/wlbsparm.h
 *   net/wlbs/inc/wlbsip.h
 *   net/wlbs/inc/wlbsiocl.h
 *
 * Freestanding rules:
 *   - uint8_t / uint32_t exported parameters only (no signext i8)
 *   - static state buffers (fits well inside 64 KiB wasm stack)
 *   - explicit byte/element loops (no memcpy/memset imports)
 *   - 60-bit MAP_T represented as lo/hi uint32_t words (no __multi3)
 */

#include <stdint.h>

#ifdef __wasm__
#define WLBS_EXPORT __attribute__((used, visibility("default")))
#else
#define WLBS_EXPORT
#endif

/* --- Constants from net/wlbs/driver/load.h --- */
#define CVY_LOADCODE                  0xc0deba1cu
#define CVY_ENTRCODE                  0xc0debaa5u
#define CVY_DESCCODE                  0xc0deba5au
#define CVY_BINCODE                   0xc0debabcu

#define CVY_MAXBINS                   60u
#define CVY_MAX_CHASH                 4096u
#define CVY_INIT_QCONN                1024u
#define CVY_EQUAL_LOAD                50u
#define MAP_FN_PARAMETER              0x00000000u

#define BIN_ALL_ONES_LO               0xffffffffu
#define BIN_ALL_ONES_HI               0x0fffffffu /* 60 bits: bits 0..59 */

/* Broadcast host states (load.h) */
#define HST_NORMAL                    1u
#define HST_STABLE                    2u
#define HST_CVG                       3u

/* BDA teaming code bitfield (load.h) */
#define CVY_BDA_ACTIVE_OFFSET         0u
#define CVY_BDA_MASTER_OFFSET         1u
#define CVY_BDA_HASHING_OFFSET        2u
#define CVY_BDA_NUM_MEMBERS_OFFSET    3u
#define CVY_BDA_MEMBERS_OFFSET        8u

#define CVY_BDA_ACTIVE_MASK           0x00000001u
#define CVY_BDA_MASTER_MASK           0x00000002u
#define CVY_BDA_HASHING_MASK          0x00000004u
#define CVY_BDA_NUM_MEMBERS_MASK      0x000000f8u
#define CVY_BDA_MEMBERS_MASK          0x00ffff00u

/* --- Constants from net/wlbs/driver/main.h --- */
#define MAIN_CTXT_CODE                0xc0dedeadu
#define MAIN_ACTION_CODE              0xc0deac10u
#define MAIN_BUFFER_CODE              0xc0deb4feu
#define MAIN_ADAPTER_CODE             0xc0deadbeu

#define MAIN_FRAME_SIG                0x886fu
#define MAIN_FRAME_SIG_OLD            0xbf01u
#define MAIN_FRAME_CODE               0xc0de01bfu
#define MAIN_IP_SIG                   0x0800u

/* --- Constants from net/inc/wlbsparm.h --- */
#define CVY_VERSION_MAJOR             2u
#define CVY_VERSION_MINOR             4u
#define CVY_VERSION_FULL              (CVY_VERSION_MINOR | (CVY_VERSION_MAJOR << 8))

#define CVY_MAX_USABLE_RULES          32u
#define CVY_MAX_RULES                 33u
#define CVY_MAX_HOSTS                 32u
#define CVY_MAX_PORT                  65535u
#define CVY_ALL_VIP_NUMERIC_VALUE     0xffffffffu

/* Filtering modes */
#define CVY_SINGLE                    1u
#define CVY_MULTI                     2u
#define CVY_NEVER                     3u

/* Protocol qualifiers */
#define CVY_TCP                       1u
#define CVY_UDP                       2u
#define CVY_TCP_UDP                   3u

/* Client affinity modes */
#define CVY_AFFINITY_NONE             0u
#define CVY_AFFINITY_SINGLE           1u
#define CVY_AFFINITY_CLASSC           2u

/* --- Constants from net/wlbs/inc/wlbsip.h --- */
#define TCPIP_CLASSC_MASK             0x00ffffffu
#define TCPIP_PROTOCOL_TCP            6u
#define TCPIP_PROTOCOL_UDP            17u
#define TCPIP_PROTOCOL_IPSEC1         50u

/* --- Constants from net/wlbs/inc/wlbsiocl.h --- */
#define IOCTL_CVY_OK                  0u
#define IOCTL_CVY_ALREADY             1u
#define IOCTL_CVY_BAD_PARAMS          2u
#define IOCTL_CVY_NOT_FOUND           3u
#define IOCTL_CVY_STOPPED             4u
#define IOCTL_CVY_CONVERGING          5u
#define IOCTL_CVY_SLAVE               6u
#define IOCTL_CVY_MASTER              7u

/* --- Stats indices --- */
#define WLBS_STAT_PKT_COUNT           0u
#define WLBS_STAT_PKT_ACCEPTED        1u
#define WLBS_STAT_PKT_DROPPED         2u
#define WLBS_STAT_PKT_NEVER           3u
#define WLBS_STAT_HEARTBEATS_RX       4u
#define WLBS_STAT_TIMEOUTS            5u
#define WLBS_STAT_CONVERGENCES        6u
#define WLBS_STAT_HOSTS_TIMED_OUT     7u
#define WLBS_STAT_DUP_SSPRI           8u
#define WLBS_STAT_BAD_MAP             9u
#define WLBS_STAT_COUNT               10u

/* 60-bit bin bitmap split into two 32-bit words (no 64-bit math) */
typedef struct {
    uint32_t lo;
    uint32_t hi;
} wlbs_map_t;

/* Port rule subset of CVY_RULE (net/wlbs/driver/params.h) */
typedef struct {
    uint32_t start_port;
    uint32_t end_port;
    uint32_t virtual_ip_addr;
    uint32_t code;
    uint32_t mode;
    uint32_t protocol;
    uint32_t affinity;
    uint32_t load_amt; /* CVY_MULTI: load percentage, CVY_SINGLE: priority */
    uint8_t  equal_load;
    uint8_t  valid;
    uint8_t  pad0;
    uint8_t  pad1;
} wlbs_rule_t;

/* Bin state subset of BIN_STATE (net/wlbs/driver/load.h) */
typedef struct {
    uint32_t   index;
    uint32_t   code;
    wlbs_map_t targ_map;
    wlbs_map_t all_idle_map;
    wlbs_map_t cmap;
    wlbs_map_t new_map[CVY_MAX_HOSTS];
    wlbs_map_t cur_map[CVY_MAX_HOSTS];
    wlbs_map_t chk_map[CVY_MAX_HOSTS];
    wlbs_map_t idle_map[CVY_MAX_HOSTS];
    wlbs_map_t rdy_bins;
    wlbs_map_t rcv_bins;
    wlbs_map_t idle_bins;
    uint32_t   mode;
    uint32_t   prot;
    uint32_t   affinity;
    uint32_t   tot_load;
    uint32_t   orig_load_amt;
    uint32_t   load_amt[CVY_MAX_HOSTS];
    uint8_t    equal_bal;
    uint8_t    initialized;
    uint8_t    compatible;
    uint8_t    pad;
} wlbs_bin_state_t;

/* Context subset of LOAD_CTXT (net/wlbs/driver/load.h) */
typedef struct {
    uint32_t         code;
    uint32_t         main_code;
    uint32_t         my_host_id;
    uint32_t         state;          /* HST_NORMAL / HST_STABLE / HST_CVG */
    uint32_t         host_map;
    uint32_t         ping_map;
    uint32_t         last_hmap;
    uint32_t         stable_map;
    uint32_t         min_missed_pings;
    uint32_t         min_stable_ct;
    uint32_t         my_stable_ct;
    uint32_t         all_stable_ct;
    uint32_t         def_timeout;
    uint32_t         cur_timeout;
    uint32_t         cln_timeout;
    uint32_t         cur_time;
    uint32_t         num_rules;
    uint32_t         nmissed_pings[CVY_MAX_HOSTS];
    uint32_t         host_state[CVY_MAX_HOSTS];
    uint32_t         stats[WLBS_STAT_COUNT];
    uint8_t          initialized;
    uint8_t          active;
    uint8_t          cln_waiting;
    uint8_t          dup_sspri;
    uint8_t          bad_map;
    uint8_t          pad0;
    uint8_t          pad1;
    uint8_t          pad2;
    wlbs_rule_t      rules[CVY_MAX_RULES];
    wlbs_bin_state_t pg_state[CVY_MAX_RULES];
} wlbs_ctxt_t;

/* Static driver context and scratch buffers (avoid large wasm stack frames) */
static wlbs_ctxt_t g_wlbs;
static uint32_t    g_partsz[CVY_MAX_HOSTS + 1u];
static uint32_t    g_cur_partsz[CVY_MAX_HOSTS + 1u];
static uint32_t    g_cur_host[CVY_MAXBINS];

static void zero_bytes(void *ptr, uint32_t len) {
    uint8_t *p = (uint8_t *)ptr;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

/* 60-bit map helpers */
static void map_zero(wlbs_map_t *m) {
    m->lo = 0u;
    m->hi = 0u;
}

static void map_all_ones(wlbs_map_t *m) {
    m->lo = BIN_ALL_ONES_LO;
    m->hi = BIN_ALL_ONES_HI;
}

static void map_set_bit(wlbs_map_t *m, uint32_t bit) {
    if (bit < 32u) {
        m->lo |= (1u << bit);
    } else if (bit < CVY_MAXBINS) {
        m->hi |= (1u << (bit - 32u));
    }
}

static uint32_t map_test_bit(const wlbs_map_t *m, uint32_t bit) {
    if (bit < 32u) {
        return (m->lo >> bit) & 1u;
    } else if (bit < CVY_MAXBINS) {
        return (m->hi >> (bit - 32u)) & 1u;
    }
    return 0u;
}

static uint32_t map_is_nonzero(const wlbs_map_t *m) {
    return (m->lo | (m->hi & BIN_ALL_ONES_HI)) != 0u;
}

/*
 * CVY_DRIVER_RULE_CODE_SET from net/wlbs/driver/params.h
 */
static uint32_t compute_rule_code(const wlbs_rule_t *rp) {
    uint32_t aff = (rp->mode == CVY_MULTI) ? rp->affinity : 0u;
    uint32_t c = ((rp->start_port & 0x0fffu) << 0) |
                 ((rp->end_port & 0x0fffu) << 12) |
                 ((rp->protocol & 0x0fu) << 24) |
                 ((rp->mode & 0x03u) << 28) |
                 ((aff & 0x03u) << 30);
    return c ^ ~(rp->virtual_ip_addr);
}

/*
 * Exact TEA-based Map(v1, v2) hash from net/wlbs/driver/load.c lines 359-410.
 * Original expression: y += (z << 4) + a ^ z + sum ^ (z >> 5) + b;
 * Explicit parentheses match C operator precedence (+ before ^).
 */
WLBS_EXPORT uint32_t wlbs_map_hash(uint32_t v1, uint32_t v2) {
    uint32_t y = v1;
    uint32_t z = v2;
    uint32_t sum = 0u;
    const uint32_t a = 0x67u;
    const uint32_t b = 0xdfu;
    const uint32_t c = 0x40u;
    const uint32_t d = 0xd3u;
    const uint32_t delta = 0x9E3779B9u;
    uint32_t i;

    for (i = 0u; i < 8u; i++) {
        sum += delta;
        y += ((z << 4) + a) ^ (z + sum) ^ ((z >> 5) + b);
        z += ((y << 4) + c) ^ (y + sum) ^ ((y >> 5) + d);
    }

    return y ^ z;
}

/*
 * Client-to-hash input mapping matching Load_packet_check (load.c lines 2564-2580).
 */
WLBS_EXPORT uint32_t wlbs_hash_client(
    uint32_t svr_ipaddr,
    uint32_t svr_port,
    uint32_t client_ipaddr,
    uint32_t client_port,
    uint32_t affinity,
    uint32_t limit_map_fn
) {
    if (limit_map_fn) {
        if (affinity == CVY_AFFINITY_CLASSC) {
            return wlbs_map_hash(client_ipaddr & TCPIP_CLASSC_MASK, MAP_FN_PARAMETER);
        }
        return wlbs_map_hash(client_ipaddr, MAP_FN_PARAMETER);
    }

    if (affinity == CVY_AFFINITY_NONE) {
        return wlbs_map_hash(client_ipaddr, (svr_port << 16) + client_port);
    }
    if (affinity == CVY_AFFINITY_SINGLE) {
        return wlbs_map_hash(client_ipaddr, svr_ipaddr);
    }
    return wlbs_map_hash(client_ipaddr & TCPIP_CLASSC_MASK, svr_ipaddr);
}

WLBS_EXPORT uint32_t wlbs_hash_bin(
    uint32_t svr_ipaddr,
    uint32_t svr_port,
    uint32_t client_ipaddr,
    uint32_t client_port,
    uint32_t affinity,
    uint32_t limit_map_fn
) {
    return wlbs_hash_client(
        svr_ipaddr, svr_port, client_ipaddr, client_port, affinity, limit_map_fn
    ) % CVY_MAXBINS;
}

/*
 * Initialize a single BIN_STATE (load.c Bin_state_init, lines 785-874).
 */
static void bin_state_init(
    wlbs_bin_state_t *bp,
    uint32_t index,
    uint32_t my_host_id,
    uint32_t mode,
    uint32_t prot,
    uint32_t equal_bal,
    uint32_t affinity,
    uint32_t load_amt
) {
    uint32_t i;

    bp->index = index;
    bp->code = CVY_BINCODE;
    bp->equal_bal = (uint8_t)(equal_bal ? 1u : 0u);
    bp->affinity = affinity;
    bp->compatible = 1u;
    bp->mode = mode;
    bp->prot = prot;

    map_zero(&bp->targ_map);
    map_all_ones(&bp->all_idle_map);
    map_zero(&bp->cmap);

    for (i = 0u; i < CVY_MAX_HOSTS; i++) {
        map_zero(&bp->new_map[i]);
        map_zero(&bp->cur_map[i]);
        map_zero(&bp->chk_map[i]);
        map_all_ones(&bp->idle_map[i]);
    }

    if (equal_bal && mode == CVY_MULTI) {
        load_amt = CVY_EQUAL_LOAD;
    }

    bp->tot_load = load_amt;
    bp->orig_load_amt = load_amt;

    for (i = 0u; i < CVY_MAX_HOSTS; i++) {
        bp->load_amt[i] = (i == my_host_id) ? load_amt : 0u;
    }

    map_zero(&bp->rdy_bins);
    map_zero(&bp->rcv_bins);
    map_all_ones(&bp->idle_bins);
    bp->initialized = 1u;
}

/*
 * Exact Bin_map_check (load.c lines 717-749):
 * verifies all 60 bins are covered with zero overlap across CVY_MAX_HOSTS.
 */
static uint32_t bin_map_check(uint32_t tot_load, const wlbs_map_t *pbin_map) {
    uint32_t tot_lo = 0u, tot_hi = 0u;
    uint32_t ovr_lo = 0u, ovr_hi = 0u;
    uint32_t i;

    if (tot_load == 0u) {
        return 1u;
    }

    for (i = 0u; i < CVY_MAX_HOSTS; i++) {
        ovr_lo |= (pbin_map[i].lo & tot_lo);
        ovr_hi |= (pbin_map[i].hi & tot_hi);
        tot_lo |= pbin_map[i].lo;
        tot_hi |= pbin_map[i].hi;
    }

    tot_hi &= BIN_ALL_ONES_HI;
    ovr_hi &= BIN_ALL_ONES_HI;

    if (tot_lo == BIN_ALL_ONES_LO && tot_hi == BIN_ALL_ONES_HI &&
        ovr_lo == 0u && ovr_hi == 0u) {
        return 1u;
    }
    return 0u;
}

/*
 * Exact Bin_targ_map_get (load.c lines 413-714).
 */
static uint32_t bin_targ_map_get(
    wlbs_bin_state_t *bp,
    uint32_t my_host_id,
    wlbs_map_t *pmap
) {
    uint32_t tot_load = 0u;
    uint32_t i, j;

    if (bp->mode == CVY_NEVER) {
        map_zero(pmap);
        bp->tot_load = 0u;
        return 1u;
    }

    if (bp->mode == CVY_SINGLE) {
        uint32_t max_pri = CVY_MAX_HOSTS + 1u;

        for (i = 0u; i < CVY_MAX_HOSTS; i++) {
            uint32_t pri = bp->load_amt[i];
            tot_load += pri;
            if (pri != 0u) {
                if (i != my_host_id && pri == bp->load_amt[my_host_id]) {
                    g_wlbs.dup_sspri = 1u;
                    g_wlbs.stats[WLBS_STAT_DUP_SSPRI]++;
                    return 0u;
                }
                if (pri <= max_pri) {
                    max_pri = pri;
                }
            }
        }

        bp->tot_load = tot_load;

        if (bp->load_amt[my_host_id] != 0u && bp->load_amt[my_host_id] == max_pri) {
            map_all_ones(pmap);
        } else {
            map_zero(pmap);
        }
        return 1u;
    }

    /* CVY_MULTI: proportional bin ownership across CVY_MAXBINS */
    {
        uint32_t cur_nbins = 0u;
        uint32_t tot_partsz = 0u;
        uint32_t remsz;
        uint32_t donor;

        for (j = 0u; j < CVY_MAXBINS; j++) {
            g_cur_host[j] = CVY_MAX_HOSTS; /* orphan pseudo-host */
        }

        for (i = 0u; i < CVY_MAX_HOSTS; i++) {
            uint32_t count = 0u;
            tot_load += bp->load_amt[i];

            if (map_is_nonzero(&bp->cur_map[i])) {
                for (j = 0u; j < CVY_MAXBINS; j++) {
                    if (map_test_bit(&bp->cur_map[i], j) && g_cur_host[j] == CVY_MAX_HOSTS) {
                        count++;
                        g_cur_host[j] = i;
                    }
                }
            }

            g_cur_partsz[i] = count;
            cur_nbins += count;
        }

        if (cur_nbins > CVY_MAXBINS) {
            cur_nbins = CVY_MAXBINS;
        }
        g_cur_partsz[CVY_MAX_HOSTS] = CVY_MAXBINS - cur_nbins;
        bp->tot_load = tot_load;

        if (tot_load == 0u) {
            map_zero(pmap);
            return 1u;
        }

        for (i = 0u; i < CVY_MAX_HOSTS; i++) {
            g_partsz[i] = (CVY_MAXBINS * bp->load_amt[i]) / tot_load;
            tot_partsz += g_partsz[i];
        }

        remsz = CVY_MAXBINS - tot_partsz;

        /* Dole out remainder first to hosts that already own bins (v2.05) */
        for (i = 0u; i < CVY_MAX_HOSTS && remsz > 0u; i++) {
            if (g_cur_partsz[i] > 0u && bp->load_amt[i] > 0u) {
                g_partsz[i]++;
                remsz--;
            }
        }

        /* Next to active hosts with zero bins */
        for (i = 0u; i < CVY_MAX_HOSTS && remsz > 0u; i++) {
            if (g_cur_partsz[i] == 0u && bp->load_amt[i] > 0u) {
                g_partsz[i]++;
                remsz--;
            }
        }

        /* Finally round-robin among hosts with non-zero load */
        i = 0u;
        while (remsz > 0u) {
            if (bp->load_amt[i] > 0u) {
                g_partsz[i]++;
                remsz--;
            }
            i++;
            if (i == CVY_MAX_HOSTS) {
                i = 0u;
            }
        }

        donor = 0u;
        g_partsz[CVY_MAX_HOSTS] = 0u;

        for (i = 0u; i < CVY_MAX_HOSTS; i++) {
            uint32_t rcvrsz = g_partsz[i];

            while (rcvrsz > g_cur_partsz[i]) {
                uint32_t donorsz;

                while (donor < CVY_MAX_HOSTS && g_partsz[donor] >= g_cur_partsz[donor]) {
                    donor++;
                }

                if (donor >= CVY_MAX_HOSTS && g_cur_partsz[donor] == 0u) {
                    break;
                }

                donorsz = g_partsz[donor];

                for (j = 0u; j < CVY_MAXBINS; j++) {
                    if (g_cur_host[j] == donor) {
                        g_cur_host[j] = i;
                        g_cur_partsz[donor]--;
                        g_cur_partsz[i]++;
                        if (g_cur_partsz[donor] == donorsz || g_cur_partsz[i] == rcvrsz) {
                            break;
                        }
                    }
                }

                if (j == CVY_MAXBINS) {
                    break;
                }
            }
        }

        map_zero(pmap);
        for (j = 0u; j < CVY_MAXBINS; j++) {
            if (g_cur_host[j] == my_host_id) {
                map_set_bit(pmap, j);
            }
        }
    }

    return 1u;
}

/*
 * Bin_converge + Bin_converge_commit (load.c lines 877-960).
 */
static uint32_t bin_converge(wlbs_bin_state_t *bp, uint32_t my_host_id) {
    uint32_t cur_or_lo = 0u, cur_or_hi = 0u;
    uint32_t orphan_lo, orphan_hi;
    uint32_t i;

    if (!bin_targ_map_get(bp, my_host_id, &bp->targ_map)) {
        return 0u;
    }

    for (i = 0u; i < CVY_MAX_HOSTS; i++) {
        cur_or_lo |= bp->cur_map[i].lo;
        cur_or_hi |= bp->cur_map[i].hi;
    }

    orphan_lo = ~cur_or_lo;
    orphan_hi = (~cur_or_hi) & BIN_ALL_ONES_HI;

    bp->new_map[my_host_id].lo = bp->cmap.lo | (bp->targ_map.lo & orphan_lo);
    bp->new_map[my_host_id].hi = (bp->cmap.hi | (bp->targ_map.hi & orphan_hi)) & BIN_ALL_ONES_HI;

    return bin_map_check(bp->tot_load, bp->new_map);
}

static void bin_converge_commit(wlbs_bin_state_t *bp, uint32_t my_host_id) {
    uint32_t i;

    if (!bin_map_check(bp->tot_load, bp->new_map)) {
        g_wlbs.bad_map = 1u;
        g_wlbs.stats[WLBS_STAT_BAD_MAP]++;
    }

    for (i = 0u; i < CVY_MAX_HOSTS; i++) {
        bp->chk_map[i] = bp->new_map[i];
        bp->cur_map[i] = bp->new_map[i];
    }

    bp->rdy_bins.lo = bp->cur_map[my_host_id].lo & ~(bp->targ_map.lo);
    bp->rdy_bins.hi = bp->cur_map[my_host_id].hi & ~(bp->targ_map.hi) & BIN_ALL_ONES_HI;

    bp->cur_map[my_host_id].lo &= ~(bp->rdy_bins.lo);
    bp->cur_map[my_host_id].hi &= ~(bp->rdy_bins.hi);

    bp->rcv_bins.lo = bp->targ_map.lo & ~(bp->cur_map[my_host_id].lo);
    bp->rcv_bins.hi = bp->targ_map.hi & ~(bp->cur_map[my_host_id].hi) & BIN_ALL_ONES_HI;

    bp->cmap.lo = bp->cur_map[my_host_id].lo;
    bp->cmap.hi = bp->cur_map[my_host_id].hi;
}

static void converge_all_rules(void) {
    uint32_t r;
    uint32_t total = g_wlbs.num_rules + 1u;
    uint32_t all_ok = 1u;

    for (r = 0u; r < total; r++) {
        wlbs_bin_state_t *bp = &g_wlbs.pg_state[r];
        if (!bin_converge(bp, g_wlbs.my_host_id)) {
            all_ok = 0u;
        }
    }

    if (all_ok) {
        for (r = 0u; r < total; r++) {
            bin_converge_commit(&g_wlbs.pg_state[r], g_wlbs.my_host_id);
        }
    }
}

/*
 * Reset and initialize WLBS driver context.
 */
WLBS_EXPORT void wlbs_reset(void) {
    zero_bytes(&g_wlbs, (uint32_t)sizeof(g_wlbs));
    zero_bytes(g_partsz, (uint32_t)sizeof(g_partsz));
    zero_bytes(g_cur_partsz, (uint32_t)sizeof(g_cur_partsz));
    zero_bytes(g_cur_host, (uint32_t)sizeof(g_cur_host));
}

WLBS_EXPORT uint32_t wlbs_init(
    uint32_t my_host_id,
    uint32_t min_missed_pings,
    uint32_t min_stable_ct,
    uint32_t def_timeout,
    uint32_t cln_timeout
) {
    if (my_host_id >= CVY_MAX_HOSTS) {
        return IOCTL_CVY_BAD_PARAMS;
    }

    wlbs_reset();

    g_wlbs.code = CVY_LOADCODE;
    g_wlbs.main_code = MAIN_CTXT_CODE;
    g_wlbs.my_host_id = my_host_id;
    g_wlbs.state = HST_CVG;
    g_wlbs.min_missed_pings = (min_missed_pings == 0u) ? 5u : min_missed_pings;
    g_wlbs.min_stable_ct = (min_stable_ct == 0u) ? 10u : min_stable_ct;
    g_wlbs.def_timeout = (def_timeout == 0u) ? 1000u : def_timeout;
    g_wlbs.cur_timeout = g_wlbs.def_timeout;
    g_wlbs.cln_timeout = cln_timeout;
    g_wlbs.num_rules = 0u;
    g_wlbs.initialized = 1u;

    /* Default rule at slot 0 initially (shifts as user rules are added) */
    bin_state_init(
        &g_wlbs.pg_state[0],
        0u,
        my_host_id,
        CVY_MULTI,
        CVY_TCP_UDP,
        1u,
        CVY_AFFINITY_SINGLE,
        CVY_EQUAL_LOAD
    );

    return IOCTL_CVY_OK;
}

WLBS_EXPORT uint32_t wlbs_start(void) {
    uint32_t i;
    uint32_t total;

    if (!g_wlbs.initialized) {
        return IOCTL_CVY_BAD_PARAMS;
    }

    g_wlbs.active = 1u;
    g_wlbs.state = HST_CVG;
    g_wlbs.host_map = (1u << g_wlbs.my_host_id);
    g_wlbs.ping_map = (1u << g_wlbs.my_host_id);
    g_wlbs.stable_map = 0u;
    g_wlbs.my_stable_ct = 0u;
    g_wlbs.all_stable_ct = 0u;
    g_wlbs.dup_sspri = 0u;
    g_wlbs.bad_map = 0u;

    for (i = 0u; i < CVY_MAX_HOSTS; i++) {
        g_wlbs.nmissed_pings[i] = 0u;
        g_wlbs.host_state[i] = (i == g_wlbs.my_host_id) ? HST_CVG : 0u;
    }

    total = g_wlbs.num_rules + 1u;
    for (i = 0u; i < total; i++) {
        wlbs_bin_state_t *bp = &g_wlbs.pg_state[i];
        uint32_t h;
        for (h = 0u; h < CVY_MAX_HOSTS; h++) {
            map_zero(&bp->cur_map[h]);
            map_zero(&bp->new_map[h]);
            map_zero(&bp->chk_map[h]);
            map_all_ones(&bp->idle_map[h]);
            if (h != g_wlbs.my_host_id) {
                bp->load_amt[h] = 0u;
            } else {
                bp->load_amt[h] = bp->orig_load_amt;
            }
        }
        map_zero(&bp->cmap);
    }

    converge_all_rules();
    g_wlbs.stats[WLBS_STAT_CONVERGENCES]++;

    return IOCTL_CVY_OK;
}

WLBS_EXPORT uint32_t wlbs_stop(void) {
    if (!g_wlbs.initialized) {
        return IOCTL_CVY_BAD_PARAMS;
    }
    g_wlbs.active = 0u;
    g_wlbs.state = HST_CVG;
    g_wlbs.host_map = 0u;
    g_wlbs.ping_map = 0u;
    return IOCTL_CVY_OK;
}

/*
 * Configure a port rule (re-initializes the default rule slot after num_rules).
 */
WLBS_EXPORT uint32_t wlbs_rule_set(
    uint32_t index,
    uint32_t virtual_ip_addr,
    uint32_t start_port,
    uint32_t end_port,
    uint32_t protocol,
    uint32_t mode,
    uint32_t affinity,
    uint32_t equal_load,
    uint32_t load_amt
) {
    wlbs_rule_t *rp;

    if (!g_wlbs.initialized || index >= CVY_MAX_USABLE_RULES) {
        return IOCTL_CVY_BAD_PARAMS;
    }
    if (start_port > end_port || end_port > CVY_MAX_PORT) {
        return IOCTL_CVY_BAD_PARAMS;
    }
    if (protocol < CVY_TCP || protocol > CVY_TCP_UDP) {
        return IOCTL_CVY_BAD_PARAMS;
    }
    if (mode < CVY_SINGLE || mode > CVY_NEVER) {
        return IOCTL_CVY_BAD_PARAMS;
    }
    if (affinity > CVY_AFFINITY_CLASSC) {
        return IOCTL_CVY_BAD_PARAMS;
    }

    rp = &g_wlbs.rules[index];
    rp->virtual_ip_addr = virtual_ip_addr;
    rp->start_port = start_port;
    rp->end_port = end_port;
    rp->protocol = protocol;
    rp->mode = mode;
    rp->affinity = affinity;
    rp->equal_load = (uint8_t)(equal_load ? 1u : 0u);
    rp->load_amt = load_amt;
    rp->valid = 1u;
    rp->code = compute_rule_code(rp);

    if (index >= g_wlbs.num_rules) {
        g_wlbs.num_rules = index + 1u;
    }

    bin_state_init(
        &g_wlbs.pg_state[index],
        index,
        g_wlbs.my_host_id,
        mode,
        protocol,
        equal_load,
        affinity,
        load_amt
    );

    /* Ensure default rule sits at slot num_rules */
    bin_state_init(
        &g_wlbs.pg_state[g_wlbs.num_rules],
        g_wlbs.num_rules,
        g_wlbs.my_host_id,
        CVY_MULTI,
        CVY_TCP_UDP,
        1u,
        CVY_AFFINITY_SINGLE,
        CVY_EQUAL_LOAD
    );

    return IOCTL_CVY_OK;
}

WLBS_EXPORT uint32_t wlbs_rule_code(uint32_t index) {
    if (index >= g_wlbs.num_rules) {
        return 0u;
    }
    return g_wlbs.rules[index].code;
}

/*
 * Exact Load_pg_lookup (load.c lines 2472-2518).
 * Returns rule index in [0..num_rules]; num_rules is the default rule.
 */
WLBS_EXPORT uint32_t wlbs_pg_lookup(
    uint32_t svr_ipaddr,
    uint32_t svr_port,
    uint32_t is_tcp
) {
    uint32_t i;

    for (i = 0u; i < g_wlbs.num_rules; i++) {
        const wlbs_rule_t *rp = &g_wlbs.rules[i];
        if (!rp->valid) {
            continue;
        }
        if ((svr_ipaddr == rp->virtual_ip_addr ||
             rp->virtual_ip_addr == CVY_ALL_VIP_NUMERIC_VALUE) &&
            (svr_port >= rp->start_port && svr_port <= rp->end_port) &&
            ((is_tcp && rp->protocol != CVY_UDP) ||
             (!is_tcp && rp->protocol != CVY_TCP))) {
            return i;
        }
    }

    return g_wlbs.num_rules;
}

/*
 * Packet acceptance check mirroring Load_packet_check (load.c lines 2521-2620).
 */
WLBS_EXPORT uint32_t wlbs_packet_check(
    uint32_t svr_ipaddr,
    uint32_t svr_port,
    uint32_t client_ipaddr,
    uint32_t client_port,
    uint32_t protocol,
    uint32_t limit_map_fn
) {
    uint32_t is_tcp = (protocol == TCPIP_PROTOCOL_TCP) ? 1u : 0u;
    uint32_t is_session = (is_tcp || protocol == TCPIP_PROTOCOL_IPSEC1) ? 1u : 0u;
    uint32_t rule_idx;
    const wlbs_bin_state_t *bp;
    uint32_t bin;
    uint32_t owns;
    uint32_t idle_ok;

    if (!g_wlbs.active) {
        g_wlbs.stats[WLBS_STAT_PKT_DROPPED]++;
        return 0u;
    }

    g_wlbs.stats[WLBS_STAT_PKT_COUNT]++;

    rule_idx = wlbs_pg_lookup(svr_ipaddr, svr_port, is_tcp);
    bp = &g_wlbs.pg_state[rule_idx];

    if (bp->mode == CVY_NEVER) {
        g_wlbs.stats[WLBS_STAT_PKT_NEVER]++;
        g_wlbs.stats[WLBS_STAT_PKT_DROPPED]++;
        return 0u;
    }

    bin = wlbs_hash_bin(
        svr_ipaddr, svr_port, client_ipaddr, client_port, bp->affinity, limit_map_fn
    );

    owns = map_test_bit(&bp->cmap, bin);
    idle_ok = (!is_session) ||
              (map_test_bit(&bp->all_idle_map, bin) && !g_wlbs.cln_waiting);

    if (owns && idle_ok) {
        g_wlbs.stats[WLBS_STAT_PKT_ACCEPTED]++;
        return 1u;
    }

    g_wlbs.stats[WLBS_STAT_PKT_DROPPED]++;
    return 0u;
}

/*
 * Heartbeat receive and host-map / convergence state machine update.
 */
WLBS_EXPORT uint32_t wlbs_heartbeat_rx(
    uint32_t host_id,
    uint32_t host_state,
    uint32_t rule_idx,
    uint32_t load_amt
) {
    uint32_t bit;
    uint32_t joined = 0u;

    if (!g_wlbs.active || host_id >= CVY_MAX_HOSTS) {
        return IOCTL_CVY_BAD_PARAMS;
    }

    bit = (1u << host_id);
    g_wlbs.stats[WLBS_STAT_HEARTBEATS_RX]++;
    g_wlbs.ping_map |= bit;
    g_wlbs.nmissed_pings[host_id] = 0u;
    g_wlbs.host_state[host_id] = host_state;

    if ((g_wlbs.host_map & bit) == 0u) {
        g_wlbs.host_map |= bit;
        joined = 1u;
    }

    if (host_state == HST_STABLE || host_state == HST_NORMAL) {
        g_wlbs.stable_map |= bit;
    } else {
        g_wlbs.stable_map &= ~bit;
    }

    if (rule_idx <= g_wlbs.num_rules) {
        wlbs_bin_state_t *bp = &g_wlbs.pg_state[rule_idx];
        if (bp->load_amt[host_id] != load_amt) {
            bp->load_amt[host_id] = load_amt;
            joined = 1u;
        }
    }

    if (joined) {
        uint32_t r;
        uint32_t total = g_wlbs.num_rules + 1u;
        g_wlbs.state = HST_CVG;
        g_wlbs.my_stable_ct = 0u;
        g_wlbs.all_stable_ct = 0u;
        g_wlbs.stats[WLBS_STAT_CONVERGENCES]++;

        /* Rebalance target ownership across the updated host membership */
        for (r = 0u; r < total; r++) {
            wlbs_bin_state_t *bp = &g_wlbs.pg_state[r];
            uint32_t h;
            for (h = 0u; h < CVY_MAX_HOSTS; h++) {
                map_zero(&bp->cur_map[h]);
                map_zero(&bp->new_map[h]);
            }
            if (bin_targ_map_get(bp, g_wlbs.my_host_id, &bp->targ_map)) {
                bp->cur_map[g_wlbs.my_host_id] = bp->targ_map;
                bp->cmap = bp->targ_map;
            }
        }
    }

    return IOCTL_CVY_OK;
}

/*
 * Timeout handler mirroring Load_timeout (load.c lines 2161-2300).
 * Returns 1 if active cluster is converging, 0 otherwise.
 */
WLBS_EXPORT uint32_t wlbs_timeout(void) {
    uint32_t missed;
    uint32_t i;
    uint32_t host_died = 0u;

    g_wlbs.stats[WLBS_STAT_TIMEOUTS]++;

    if (g_wlbs.cln_waiting) {
        g_wlbs.cur_time += g_wlbs.cur_timeout;
        if (g_wlbs.cur_time >= g_wlbs.cln_timeout) {
            g_wlbs.cln_waiting = 0u;
            g_wlbs.cur_time = 0u;
        }
    }

    if (!g_wlbs.active) {
        g_wlbs.cur_timeout = g_wlbs.def_timeout;
        return 0u;
    }

    missed = g_wlbs.host_map & ~(g_wlbs.ping_map);
    g_wlbs.ping_map = 0u;

    for (i = 0u; i < CVY_MAX_HOSTS; i++) {
        if ((missed >> i) & 1u) {
            g_wlbs.nmissed_pings[i]++;
            if (g_wlbs.nmissed_pings[i] >= g_wlbs.min_missed_pings) {
                uint32_t bit = (1u << i);
                uint32_t r;
                uint32_t total = g_wlbs.num_rules + 1u;

                g_wlbs.host_map &= ~bit;
                g_wlbs.stable_map &= ~bit;
                g_wlbs.host_state[i] = 0u;
                g_wlbs.nmissed_pings[i] = 0u;
                g_wlbs.stats[WLBS_STAT_HOSTS_TIMED_OUT]++;
                host_died = 1u;

                for (r = 0u; r < total; r++) {
                    wlbs_bin_state_t *bp = &g_wlbs.pg_state[r];
                    bp->load_amt[i] = 0u;
                    map_zero(&bp->cur_map[i]);
                    map_zero(&bp->new_map[i]);
                    map_zero(&bp->chk_map[i]);
                    map_all_ones(&bp->idle_map[i]);
                }
            }
        } else {
            g_wlbs.nmissed_pings[i] = 0u;
        }
    }

    if (host_died) {
        g_wlbs.state = HST_CVG;
        g_wlbs.my_stable_ct = 0u;
        g_wlbs.all_stable_ct = 0u;
        g_wlbs.stats[WLBS_STAT_CONVERGENCES]++;

        if ((g_wlbs.host_map & (1u << g_wlbs.my_host_id)) != 0u) {
            uint32_t r;
            uint32_t total = g_wlbs.num_rules + 1u;
            for (r = 0u; r < total; r++) {
                wlbs_bin_state_t *bp = &g_wlbs.pg_state[r];
                if (bin_targ_map_get(bp, g_wlbs.my_host_id, &bp->targ_map)) {
                    bp->cur_map[g_wlbs.my_host_id] = bp->targ_map;
                    bp->cmap = bp->targ_map;
                }
            }
        }
    } else if (g_wlbs.state == HST_CVG) {
        g_wlbs.my_stable_ct++;
        if (g_wlbs.my_stable_ct >= g_wlbs.min_stable_ct) {
            g_wlbs.state = HST_STABLE;
            g_wlbs.stable_map |= (1u << g_wlbs.my_host_id);
        }
    } else if (g_wlbs.state == HST_STABLE) {
        if ((g_wlbs.stable_map & g_wlbs.host_map) == g_wlbs.host_map) {
            g_wlbs.all_stable_ct++;
            if (g_wlbs.all_stable_ct >= g_wlbs.min_stable_ct) {
                g_wlbs.state = HST_NORMAL;
                g_wlbs.last_hmap = g_wlbs.host_map;
            }
        } else {
            g_wlbs.all_stable_ct = 0u;
        }
    }

    return (g_wlbs.state != HST_NORMAL) ? 1u : 0u;
}

/*
 * Query cluster status mirroring Load_hosts_query (load.c lines 3618-3730).
 */
WLBS_EXPORT uint32_t wlbs_hosts_query(void) {
    if (!g_wlbs.active) {
        return IOCTL_CVY_STOPPED;
    }
    if (g_wlbs.state != HST_NORMAL) {
        return IOCTL_CVY_CONVERGING;
    }
    if (map_is_nonzero(&g_wlbs.pg_state[g_wlbs.num_rules].cmap)) {
        return IOCTL_CVY_MASTER;
    }
    return IOCTL_CVY_SLAVE;
}

/*
 * BDA teaming code helpers (load.h CVY_BDA_TEAMING_CODE_CREATE / RETRIEVE).
 */
WLBS_EXPORT uint32_t wlbs_bda_code_create(
    uint32_t active,
    uint32_t master,
    uint32_t reverse_hash,
    uint32_t num_members,
    uint32_t members_fp
) {
    uint32_t code = 0u;
    code |= ((active << CVY_BDA_ACTIVE_OFFSET) & CVY_BDA_ACTIVE_MASK);
    code |= ((master << CVY_BDA_MASTER_OFFSET) & CVY_BDA_MASTER_MASK);
    code |= ((reverse_hash << CVY_BDA_HASHING_OFFSET) & CVY_BDA_HASHING_MASK);
    code |= ((num_members << CVY_BDA_NUM_MEMBERS_OFFSET) & CVY_BDA_NUM_MEMBERS_MASK);
    code |= ((members_fp << CVY_BDA_MEMBERS_OFFSET) & CVY_BDA_MEMBERS_MASK);
    return code;
}

WLBS_EXPORT uint32_t wlbs_bda_code_consistent(uint32_t my_code, uint32_t their_code) {
    return (my_code == their_code) ? 1u : 0u;
}

/*
 * Inspection / getter exports.
 */
WLBS_EXPORT uint32_t wlbs_version(void) {
    return CVY_VERSION_FULL;
}

WLBS_EXPORT uint32_t wlbs_get_code(uint32_t kind) {
    if (kind == 0u) return CVY_LOADCODE;
    if (kind == 1u) return CVY_BINCODE;
    if (kind == 2u) return MAIN_CTXT_CODE;
    if (kind == 3u) return MAIN_FRAME_SIG;
    if (kind == 4u) return MAIN_FRAME_CODE;
    return 0u;
}

WLBS_EXPORT uint32_t wlbs_get_host_map(void) {
    return g_wlbs.host_map;
}

WLBS_EXPORT uint32_t wlbs_get_ping_map(void) {
    return g_wlbs.ping_map;
}

WLBS_EXPORT uint32_t wlbs_get_state(void) {
    return g_wlbs.state;
}

WLBS_EXPORT uint32_t wlbs_get_active(void) {
    return g_wlbs.active;
}

WLBS_EXPORT uint32_t wlbs_get_rule_count(void) {
    return g_wlbs.num_rules;
}

WLBS_EXPORT uint32_t wlbs_get_bin_map_lo(uint32_t rule_idx) {
    if (rule_idx > g_wlbs.num_rules) {
        return 0u;
    }
    return g_wlbs.pg_state[rule_idx].cmap.lo;
}

WLBS_EXPORT uint32_t wlbs_get_bin_map_hi(uint32_t rule_idx) {
    if (rule_idx > g_wlbs.num_rules) {
        return 0u;
    }
    return g_wlbs.pg_state[rule_idx].cmap.hi & BIN_ALL_ONES_HI;
}

WLBS_EXPORT uint32_t wlbs_get_bin_owner(uint32_t rule_idx, uint32_t bin) {
    if (rule_idx > g_wlbs.num_rules || bin >= CVY_MAXBINS) {
        return 0u;
    }
    return map_test_bit(&g_wlbs.pg_state[rule_idx].cmap, bin);
}

WLBS_EXPORT uint32_t wlbs_get_stat(uint32_t index) {
    if (index >= WLBS_STAT_COUNT) {
        return 0u;
    }
    return g_wlbs.stats[index];
}

WLBS_EXPORT uint32_t wlbs_check_rule_map_valid(uint32_t rule_idx) {
    if (rule_idx > g_wlbs.num_rules) {
        return 0u;
    }
    return bin_map_check(
        g_wlbs.pg_state[rule_idx].tot_load,
        g_wlbs.pg_state[rule_idx].cur_map
    );
}
