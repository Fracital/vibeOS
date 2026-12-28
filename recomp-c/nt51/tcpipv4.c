/*
 * NT 5.1 TCP/IP IPv4 fast-trie and ARP helper port (standalone C->WASM).
 *
 * Grounded in:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/tcpip/driver/ipv4/ftrie.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/tcpip/driver/ipv4/ftrie.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/tcpip/driver/ipv4/trie.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/tcpip/driver/ipv4/misc.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/tcpip/driver/ipv4/arpdef.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/tcpip/driver/ipv4/arp.h
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Constants from trie.h */
#define ADDRSIZE                     32u
#define MAXLEVEL                     32u

#define TRIE_SUCCESS                 0x00000000u
#define ERROR_TRIE_NOT_INITED        0xC00000EFu /* STATUS_INVALID_PARAMETER_1 */
#define ERROR_TRIE_RESOURCES         0xC000009Au /* STATUS_INSUFFICIENT_RESOURCES */
#define ERROR_TRIE_BAD_PARAM         0xC000000Du /* STATUS_INVALID_PARAMETER */
#define ERROR_TRIE_NO_ROUTES         0xC0000225u /* STATUS_NOT_FOUND */
#define ERROR_TRIE_NOT_EMPTY         0xC00000F0u /* STATUS_INVALID_PARAMETER_2 */

/* Constants from ftrie.h */
#define FTRIE_NORMAL                 0u
#define FTRIE_PARTIAL                1u

/* Static pool bounds for freestanding WASM */
#define FTRIE_MAX_BITS_PER_LEVEL     8u
#define FTRIE_MAX_CHILDREN           (1u << FTRIE_MAX_BITS_PER_LEVEL)
#define FTRIE_MAX_NODES              64u
#define FTRIE_INVALID_NODE           0xFFFFFFFFu

/*
 * Tagged slot encoding modeled on StoreDestPtr/RestoreDestPtr/IsPtrADestPtr
 * in ftrie.h:
 *   bit 0 == 1 -> destination ID is (slot >> 1)
 *   bit 0 == 0 -> child node index is (slot >> 1)
 */
#define FTRIE_TAG_DEST(d)            (((uint32_t)(d) << 1) | 1u)
#define FTRIE_UNTAG_DEST(s)          ((uint32_t)(s) >> 1)
#define FTRIE_TAG_NODE(n)            ((uint32_t)(n) << 1)
#define FTRIE_UNTAG_NODE(s)          ((uint32_t)(s) >> 1)
#define FTRIE_IS_DEST(s)             (((uint32_t)(s) & 1u) != 0u)

/* Constants from arpdef.h */
#define MEDIA_DIX                    0u
#define MEDIA_TR                     1u
#define MEDIA_FDDI                   2u
#define MEDIA_ARCNET                 3u
#define MAX_MEDIA                    4u

#define INTERFACE_UP                 0u
#define INTERFACE_INIT               1u
#define INTERFACE_DOWN               2u

#define LOOKAHEAD_SIZE               128u

#define ARP_RESOLVING_LOCAL          0u
#define ARP_RESOLVING_GLOBAL         1u
#define ARP_RESOLVING                ARP_RESOLVING_GLOBAL
#define ARP_GOOD                     2u
#define ARP_BAD                      3u
#define ARP_FLOOD_RATE               1000u
#define ARP_802_ADDR_LENGTH          6u

#define MIN_ETYPE                    0x0600u
#define SNAP_SAP                     170u
#define SNAP_UI                      3u

#define ALWAYS_VALID                 0xFFFFFFFFu
#define ARP_TABLE_SIZE               64u
#define ARP_MCAST_MASK               0xFFFF7F00u
#define ARP_TIMER_TIME               1000u
#define ARP_RESOLVE_TIMEOUT          1000u
#define ARP_MIN_VALID_TIMEOUT        600000u
#define ARP_REFRESH_TIME             2000u

#define ARP_ETYPE_IP                 0x0800u
#define ARP_ETYPE_ARP                0x0806u
#define ARP_REQUEST                  1u
#define ARP_RESPONSE                 2u
#define ARP_HW_ENET                  1u
#define ARP_HW_802                   6u
#define ARP_HW_ARCNET                7u
#define ARP_ARCPROT_ARP              0xD5u
#define ARP_ARCPROT_IP               0xD4u
#define ARCNET_ARPHEADER_ADJUSTMENT  10u

/* Static ARP cache capacity (multiple entries per hash bucket) */
#define ARP_MAX_ENTRIES              128u
#define ARP_STATE_NOT_FOUND          0xFFFFFFFFu
#define ARP_OK                       0u
#define ARP_ERR_BAD_PARAM            1u
#define ARP_ERR_FULL                 2u

/* Constant keys for tcpipv4_get_const */
#define CONST_ADDRSIZE               0u
#define CONST_MAXLEVEL               1u
#define CONST_ARP_TABLE_SIZE         2u
#define CONST_ARP_802_ADDR_LENGTH    3u
#define CONST_ARP_FLOOD_RATE         4u
#define CONST_ARP_RESOLVE_TIMEOUT    5u
#define CONST_ARP_MIN_VALID_TIMEOUT  6u
#define CONST_ARP_REFRESH_TIME       7u
#define CONST_ARP_ETYPE_IP           8u
#define CONST_ARP_ETYPE_ARP          9u
#define CONST_MIN_ETYPE              10u
#define CONST_ARP_MCAST_MASK         11u
#define CONST_LOOKAHEAD_SIZE         12u
#define CONST_ALWAYS_VALID           13u
#define CONST_FTRIE_NORMAL           14u
#define CONST_FTRIE_PARTIAL          15u

/* Stat indices for tcpipv4_get_stat */
#define STAT_TRIE_INSERTS            0u
#define STAT_TRIE_DELETES            1u
#define STAT_TRIE_LOOKUPS            2u
#define STAT_TRIE_HITS               3u
#define STAT_TRIE_MISSES             4u
#define STAT_TRIE_NODE_ALLOCS        5u
#define STAT_TRIE_NODE_FREES         6u
#define STAT_ARP_UPDATES             7u
#define STAT_ARP_DELETES             8u
#define STAT_ARP_LOOKUPS             9u
#define STAT_ARP_HITS                10u
#define STAT_ARP_MISSES              11u
#define STAT_ARP_EXPIRED             12u
#define STAT_ARP_REFRESHES           13u
#define STAT_COUNT                   14u

typedef struct FTrieNodeSlot {
    uint32_t com_dest;
    uint32_t num_dests;
    uint32_t num_bits;
    uint32_t used;
    uint32_t child[FTRIE_MAX_CHILDREN];
} FTrieNodeSlot;

typedef struct FTrieState {
    uint32_t inited;
    uint32_t trie_root;
    uint32_t num_levels;
    uint32_t bits_in_level[MAXLEVEL + 1u];
    uint32_t num_dests_in_orig_level[MAXLEVEL + 1u];
    uint32_t num_nodes_in_expn_level[MAXLEVEL + 1u];
    uint32_t num_dests_in_expn_level[MAXLEVEL + 1u];
    uint32_t alloc_count;
} FTrieState;

typedef struct ArpEntrySlot {
    uint32_t used;
    uint32_t ip_addr;
    uint32_t mac_hi;
    uint32_t mac_lo;
    uint32_t state;
    uint32_t valid_ms;
    uint32_t use_ticks;
    uint32_t refresh_ms;
    uint32_t bucket;
} ArpEntrySlot;

/* Static BSS state (keeps WASM stack small and binary compact) */
static FTrieNodeSlot g_nodes[FTRIE_MAX_NODES];
static FTrieState g_trie;
static ArpEntrySlot g_arp_entries[ARP_MAX_ENTRIES];
static uint32_t g_arp_count;
static uint32_t g_stats[STAT_COUNT];

/* Local helper modeled on RtlConvertEndianLong in misc.h */
static uint32_t convert_endian_long(uint32_t value) {
    return ((value & 0xFF000000u) >> 24) |
           ((value & 0x00FF0000u) >> 8)  |
           ((value & 0x0000FF00u) << 8)  |
           ((value & 0x000000FFu) << 24);
}

/* Local helper modeled on RtlConvertEndianShort in misc.h */
static uint32_t convert_endian_short(uint32_t value) {
    return ((value & 0xFF00u) >> 8) | ((value & 0x00FFu) << 8);
}

/* Extract the top num_bits bits from a 32-bit value (PickMostSigNBits). */
static uint32_t pick_most_sig_n_bits(uint32_t value, uint32_t num_bits) {
    if (num_bits == 0u) {
        return 0u;
    }
    if (num_bits >= ADDRSIZE) {
        return value;
    }
    return value >> (ADDRSIZE - num_bits);
}

static uint32_t show_most_sig_n_bits(uint32_t value, uint32_t num_bits) {
    if (num_bits == 0u) {
        return 0u;
    }
    if (num_bits >= ADDRSIZE) {
        return value;
    }
    uint32_t shift = ADDRSIZE - num_bits;
    return (value >> shift) << shift;
}

static void clear_u32_array(uint32_t *arr, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        arr[i] = 0u;
    }
}

static uint32_t alloc_ftrie_node(uint32_t num_bits, uint32_t com_dest) {
    uint32_t i;
    uint32_t j;
    uint32_t num_child;

    if (num_bits == 0u || num_bits > FTRIE_MAX_BITS_PER_LEVEL) {
        return FTRIE_INVALID_NODE;
    }

    num_child = 1u << num_bits;

    for (i = 0u; i < FTRIE_MAX_NODES; i++) {
        if (g_nodes[i].used == 0u) {
            g_nodes[i].used = 1u;
            g_nodes[i].com_dest = com_dest;
            g_nodes[i].num_dests = 0u;
            g_nodes[i].num_bits = num_bits;
            for (j = 0u; j < num_child; j++) {
                g_nodes[i].child[j] = FTRIE_TAG_DEST(0u);
            }
            g_trie.alloc_count++;
            g_stats[STAT_TRIE_NODE_ALLOCS]++;
            return i;
        }
    }

    return FTRIE_INVALID_NODE;
}

static void free_ftrie_node(uint32_t node_idx) {
    if (node_idx < FTRIE_MAX_NODES && g_nodes[node_idx].used != 0u) {
        g_nodes[node_idx].used = 0u;
        g_nodes[node_idx].com_dest = 0u;
        g_nodes[node_idx].num_dests = 0u;
        g_nodes[node_idx].num_bits = 0u;
        if (g_trie.alloc_count > 0u) {
            g_trie.alloc_count--;
        }
        g_stats[STAT_TRIE_NODE_FREES]++;
    }
}

/*
 * InitFTrie port from ftrie.c.
 * levels is a 32-bit bitmap of expanded prefix lengths.
 * Example: 0x01010101 -> bits 1, 9, 17, 25; 0x80808080 -> 8, 16, 24, 32.
 * Each resulting level span must be in 1..FTRIE_MAX_BITS_PER_LEVEL (8)
 * to fit in the static node pool.
 */
WASM_EXPORT uint32_t tcpipv4_ftrie_init(uint32_t levels) {
    uint32_t prev_level = 0u;
    uint32_t curr_level;
    uint32_t i = 0u;
    uint32_t bits_tmp[MAXLEVEL + 1u];
    uint32_t span;
    uint32_t num_levels;
    uint32_t k;

    if (levels == 0u) {
        return ERROR_TRIE_BAD_PARAM;
    }

    clear_u32_array(bits_tmp, MAXLEVEL + 1u);

    for (curr_level = 1u; curr_level <= MAXLEVEL; curr_level++) {
        if ((levels & 1u) != 0u) {
            span = curr_level - prev_level;
            if (span == 0u || span > FTRIE_MAX_BITS_PER_LEVEL) {
                return ERROR_TRIE_BAD_PARAM;
            }
            bits_tmp[i++] = span;
            prev_level = curr_level;
        }
        levels >>= 1;
    }

    num_levels = i;
    span = MAXLEVEL - prev_level;
    if (span != 0u) {
        if (span > FTRIE_MAX_BITS_PER_LEVEL) {
            return ERROR_TRIE_BAD_PARAM;
        }
        bits_tmp[i] = span;
        num_levels++;
    }

    /* Reset node pool and trie header using explicit loops. */
    for (k = 0u; k < FTRIE_MAX_NODES; k++) {
        g_nodes[k].used = 0u;
        g_nodes[k].com_dest = 0u;
        g_nodes[k].num_dests = 0u;
        g_nodes[k].num_bits = 0u;
    }

    clear_u32_array(g_trie.bits_in_level, MAXLEVEL + 1u);
    clear_u32_array(g_trie.num_dests_in_orig_level, MAXLEVEL + 1u);
    clear_u32_array(g_trie.num_nodes_in_expn_level, MAXLEVEL + 1u);
    clear_u32_array(g_trie.num_dests_in_expn_level, MAXLEVEL + 1u);

    for (k = 0u; k < num_levels; k++) {
        g_trie.bits_in_level[k] = bits_tmp[k];
    }

    g_trie.num_levels = num_levels;
    g_trie.trie_root = FTRIE_TAG_DEST(0u);
    g_trie.alloc_count = 0u;
    g_trie.inited = 1u;

    return TRIE_SUCCESS;
}

/*
 * CleanupFTrie port from ftrie.c.
 */
WASM_EXPORT uint32_t tcpipv4_ftrie_cleanup(void) {
    uint32_t k;

    for (k = 0u; k < FTRIE_MAX_NODES; k++) {
        if (g_nodes[k].used != 0u) {
            free_ftrie_node(k);
        }
    }

    clear_u32_array(g_trie.bits_in_level, MAXLEVEL + 1u);
    clear_u32_array(g_trie.num_dests_in_orig_level, MAXLEVEL + 1u);
    clear_u32_array(g_trie.num_nodes_in_expn_level, MAXLEVEL + 1u);
    clear_u32_array(g_trie.num_dests_in_expn_level, MAXLEVEL + 1u);

    g_trie.trie_root = FTRIE_TAG_DEST(0u);
    g_trie.num_levels = 0u;
    g_trie.alloc_count = 0u;
    g_trie.inited = 0u;

    return TRIE_SUCCESS;
}

/*
 * DeleteFromFTrie port from ftrie.c.
 * Removes a prefix (dest_net_be, prefix_len) and replaces del_dest with new_dest.
 */
WASM_EXPORT uint32_t tcpipv4_ftrie_delete(
    uint32_t dest_net_be,
    uint32_t prefix_len,
    uint32_t del_dest,
    uint32_t new_dest,
    uint32_t trie_state
) {
    uint32_t addr_bits;
    uint32_t bits_left;
    uint32_t *pp_curr;
    uint32_t curr_slot;
    uint32_t curr_idx;
    uint32_t next_idx;
    uint32_t prev_node;
    uint32_t best_dest;
    uint32_t com_dest;
    uint32_t num_bits;
    uint32_t start_index;
    uint32_t stop_index;
    uint32_t shift_index;
    uint32_t level;
    uint32_t j;

    if (g_trie.inited == 0u) {
        return ERROR_TRIE_NOT_INITED;
    }
    if (del_dest == 0u || prefix_len > ADDRSIZE || del_dest == new_dest) {
        return ERROR_TRIE_BAD_PARAM;
    }

    addr_bits = convert_endian_long(dest_net_be);
    bits_left = prefix_len;

    if (show_most_sig_n_bits(addr_bits, bits_left) != addr_bits) {
        return ERROR_TRIE_BAD_PARAM;
    }

    if (prefix_len == 0u) {
        if (FTRIE_IS_DEST(g_trie.trie_root)) {
            g_trie.trie_root = FTRIE_TAG_DEST(new_dest);
        } else {
            curr_idx = FTRIE_UNTAG_NODE(g_trie.trie_root);
            g_nodes[curr_idx].com_dest = new_dest;
        }
        g_stats[STAT_TRIE_DELETES]++;
        return TRIE_SUCCESS;
    }

    best_dest = 0u;
    pp_curr = &g_trie.trie_root;
    curr_slot = *pp_curr;
    prev_node = FTRIE_INVALID_NODE;

    for (level = 0u; level < g_trie.num_levels; level++) {
        if (FTRIE_IS_DEST(curr_slot)) {
            if (trie_state == FTRIE_PARTIAL) {
                return TRIE_SUCCESS;
            }
            return ERROR_TRIE_NO_ROUTES;
        }

        curr_idx = FTRIE_UNTAG_NODE(curr_slot);
        com_dest = g_nodes[curr_idx].com_dest;
        if (com_dest != 0u) {
            best_dest = com_dest;
        }

        if (g_nodes[curr_idx].num_dests > 0u) {
            g_nodes[curr_idx].num_dests--;
        }

        if (g_nodes[curr_idx].num_dests == 0u) {
            if (prev_node != FTRIE_INVALID_NODE) {
                *pp_curr = FTRIE_TAG_DEST(g_nodes[curr_idx].com_dest);
            } else {
                g_trie.trie_root = FTRIE_TAG_DEST(g_nodes[curr_idx].com_dest);
            }
        }

        if (bits_left <= g_trie.bits_in_level[level]) {
            break;
        }

        num_bits = g_nodes[curr_idx].num_bits;
        next_idx = pick_most_sig_n_bits(addr_bits, num_bits);
        pp_curr = &g_nodes[curr_idx].child[next_idx];
        curr_slot = *pp_curr;

        addr_bits <<= num_bits;
        bits_left -= num_bits;

        if (g_nodes[curr_idx].num_dests == 0u) {
            free_ftrie_node(curr_idx);
            if (g_trie.num_nodes_in_expn_level[level] > 0u) {
                g_trie.num_nodes_in_expn_level[level]--;
            }
        }

        prev_node = curr_idx;
    }

    if (level >= g_trie.num_levels) {
        return ERROR_TRIE_BAD_PARAM;
    }

    if (g_trie.num_dests_in_expn_level[level] > 0u) {
        g_trie.num_dests_in_expn_level[level]--;
    }
    if (g_trie.num_dests_in_orig_level[prefix_len] > 0u) {
        g_trie.num_dests_in_orig_level[prefix_len]--;
    }

    curr_idx = FTRIE_UNTAG_NODE(curr_slot);
    if (g_nodes[curr_idx].num_dests == 0u) {
        free_ftrie_node(curr_idx);
        if (g_trie.num_nodes_in_expn_level[level] > 0u) {
            g_trie.num_nodes_in_expn_level[level]--;
        }
    } else {
        next_idx = pick_most_sig_n_bits(addr_bits, bits_left);
        shift_index = g_trie.bits_in_level[level] - bits_left;

        start_index = next_idx << shift_index;
        stop_index = (next_idx + 1u) << shift_index;

        if (best_dest == new_dest) {
            new_dest = 0u;
        }

        for (j = start_index; j < stop_index; j++) {
            uint32_t slot = g_nodes[curr_idx].child[j];
            if (FTRIE_IS_DEST(slot)) {
                if (FTRIE_UNTAG_DEST(slot) == del_dest) {
                    g_nodes[curr_idx].child[j] = FTRIE_TAG_DEST(new_dest);
                }
            } else {
                uint32_t child_node = FTRIE_UNTAG_NODE(slot);
                if (g_nodes[child_node].com_dest == del_dest) {
                    g_nodes[child_node].com_dest = new_dest;
                }
            }
        }
    }

    if (trie_state == FTRIE_NORMAL) {
        g_stats[STAT_TRIE_DELETES]++;
    }
    return TRIE_SUCCESS;
}

/*
 * InsertIntoFTrie port from ftrie.c.
 * Inserts a prefix (dest_net_be, prefix_len) mapping to ins_dest (nonzero),
 * replacing references to old_dest within the expanded prefix range.
 */
WASM_EXPORT uint32_t tcpipv4_ftrie_insert(
    uint32_t dest_net_be,
    uint32_t prefix_len,
    uint32_t ins_dest,
    uint32_t old_dest
) {
    uint32_t addr_bits;
    uint32_t bits_left;
    uint32_t *pp_curr;
    uint32_t curr_slot;
    uint32_t curr_idx;
    uint32_t com_dest;
    uint32_t best_dest;
    uint32_t num_bits;
    uint32_t next_idx;
    uint32_t shift_index;
    uint32_t start_index;
    uint32_t stop_index;
    uint32_t level;
    uint32_t j;

    if (g_trie.inited == 0u) {
        return ERROR_TRIE_NOT_INITED;
    }
    if (ins_dest == 0u || prefix_len > ADDRSIZE || ins_dest == old_dest) {
        return ERROR_TRIE_BAD_PARAM;
    }

    addr_bits = convert_endian_long(dest_net_be);
    bits_left = prefix_len;

    if (show_most_sig_n_bits(addr_bits, bits_left) != addr_bits) {
        return ERROR_TRIE_BAD_PARAM;
    }

    if (prefix_len == 0u) {
        if (FTRIE_IS_DEST(g_trie.trie_root)) {
            g_trie.trie_root = FTRIE_TAG_DEST(ins_dest);
        } else {
            curr_idx = FTRIE_UNTAG_NODE(g_trie.trie_root);
            g_nodes[curr_idx].com_dest = ins_dest;
        }
        g_stats[STAT_TRIE_INSERTS]++;
        return TRIE_SUCCESS;
    }

    best_dest = 0u;
    pp_curr = &g_trie.trie_root;

    for (level = 0u; level < g_trie.num_levels; level++) {
        curr_slot = *pp_curr;

        if (FTRIE_IS_DEST(curr_slot)) {
            com_dest = FTRIE_UNTAG_DEST(curr_slot);
            curr_idx = alloc_ftrie_node(g_trie.bits_in_level[level], com_dest);
            if (curr_idx == FTRIE_INVALID_NODE) {
                tcpipv4_ftrie_delete(dest_net_be, prefix_len, ins_dest, old_dest, FTRIE_PARTIAL);
                return ERROR_TRIE_RESOURCES;
            }
            *pp_curr = FTRIE_TAG_NODE(curr_idx);
            g_trie.num_nodes_in_expn_level[level]++;
        } else {
            curr_idx = FTRIE_UNTAG_NODE(curr_slot);
        }

        com_dest = g_nodes[curr_idx].com_dest;
        if (com_dest != 0u) {
            best_dest = com_dest;
        }

        g_nodes[curr_idx].num_dests++;

        if (bits_left <= g_trie.bits_in_level[level]) {
            break;
        }

        num_bits = g_nodes[curr_idx].num_bits;
        next_idx = pick_most_sig_n_bits(addr_bits, num_bits);
        pp_curr = &g_nodes[curr_idx].child[next_idx];

        addr_bits <<= num_bits;
        bits_left -= num_bits;
    }

    if (level >= g_trie.num_levels) {
        return ERROR_TRIE_BAD_PARAM;
    }

    g_trie.num_dests_in_expn_level[level]++;
    g_trie.num_dests_in_orig_level[prefix_len]++;

    next_idx = pick_most_sig_n_bits(addr_bits, bits_left);
    shift_index = g_trie.bits_in_level[level] - bits_left;

    start_index = next_idx << shift_index;
    stop_index = (next_idx + 1u) << shift_index;

    if (best_dest == old_dest) {
        old_dest = 0u;
    }

    for (j = start_index; j < stop_index; j++) {
        uint32_t slot = g_nodes[curr_idx].child[j];
        if (FTRIE_IS_DEST(slot)) {
            if (FTRIE_UNTAG_DEST(slot) == old_dest) {
                g_nodes[curr_idx].child[j] = FTRIE_TAG_DEST(ins_dest);
            }
        } else {
            uint32_t child_node = FTRIE_UNTAG_NODE(slot);
            if (g_nodes[child_node].com_dest == old_dest) {
                g_nodes[child_node].com_dest = ins_dest;
            }
        }
    }

    g_stats[STAT_TRIE_INSERTS]++;
    return TRIE_SUCCESS;
}

/*
 * SearchAddrInFTrie port from ftrie.c.
 * Longest-prefix match lookup for addr_be (network byte order IPv4).
 */
WASM_EXPORT uint32_t tcpipv4_ftrie_lookup(uint32_t addr_be) {
    uint32_t curr_slot;
    uint32_t curr_idx;
    uint32_t best_dest = 0u;
    uint32_t dest;
    uint32_t addr_bits;
    uint32_t num_bits;
    uint32_t next_idx;
    uint32_t guard;

    if (g_trie.inited == 0u) {
        return 0u;
    }

    g_stats[STAT_TRIE_LOOKUPS]++;
    addr_bits = convert_endian_long(addr_be);
    curr_slot = g_trie.trie_root;

    for (guard = 0u; guard <= MAXLEVEL; guard++) {
        if (FTRIE_IS_DEST(curr_slot)) {
            dest = FTRIE_UNTAG_DEST(curr_slot);
            if (dest != 0u) {
                best_dest = dest;
            }
            if (best_dest != 0u) {
                g_stats[STAT_TRIE_HITS]++;
            } else {
                g_stats[STAT_TRIE_MISSES]++;
            }
            return best_dest;
        }

        curr_idx = FTRIE_UNTAG_NODE(curr_slot);
        dest = g_nodes[curr_idx].com_dest;
        if (dest != 0u) {
            best_dest = dest;
        }

        num_bits = g_nodes[curr_idx].num_bits;
        next_idx = pick_most_sig_n_bits(addr_bits, num_bits);
        curr_slot = g_nodes[curr_idx].child[next_idx];
        addr_bits <<= num_bits;
    }

    g_stats[STAT_TRIE_MISSES]++;
    return best_dest;
}

WASM_EXPORT uint32_t tcpipv4_ftrie_num_levels(void) {
    return g_trie.num_levels;
}

WASM_EXPORT uint32_t tcpipv4_ftrie_bits_in_level(uint32_t level) {
    if (level > MAXLEVEL) {
        return 0u;
    }
    return g_trie.bits_in_level[level];
}

WASM_EXPORT uint32_t tcpipv4_ftrie_nodes_in_level(uint32_t level) {
    if (level > MAXLEVEL) {
        return 0u;
    }
    return g_trie.num_nodes_in_expn_level[level];
}

WASM_EXPORT uint32_t tcpipv4_ftrie_dests_in_level(uint32_t level) {
    if (level > MAXLEVEL) {
        return 0u;
    }
    return g_trie.num_dests_in_expn_level[level];
}

WASM_EXPORT uint32_t tcpipv4_ftrie_orig_dests(uint32_t mask_len) {
    if (mask_len > MAXLEVEL) {
        return 0u;
    }
    return g_trie.num_dests_in_orig_level[mask_len];
}

/*
 * ARP_HASH macro port from arpdef.h:
 * (b0 + b1 + b2 + b3) % ARP_TABLE_SIZE
 */
WASM_EXPORT uint32_t tcpipv4_arp_hash(uint32_t ip_addr) {
    uint32_t b0 = ip_addr & 0xFFu;
    uint32_t b1 = (ip_addr >> 8) & 0xFFu;
    uint32_t b2 = (ip_addr >> 16) & 0xFFu;
    uint32_t b3 = (ip_addr >> 24) & 0xFFu;
    return (b0 + b1 + b2 + b3) % ARP_TABLE_SIZE;
}

WASM_EXPORT void tcpipv4_arp_init(void) {
    uint32_t i;
    for (i = 0u; i < ARP_MAX_ENTRIES; i++) {
        g_arp_entries[i].used = 0u;
        g_arp_entries[i].ip_addr = 0u;
        g_arp_entries[i].mac_hi = 0u;
        g_arp_entries[i].mac_lo = 0u;
        g_arp_entries[i].state = ARP_RESOLVING_LOCAL;
        g_arp_entries[i].valid_ms = 0u;
        g_arp_entries[i].use_ticks = 0u;
        g_arp_entries[i].refresh_ms = 0u;
        g_arp_entries[i].bucket = 0u;
    }
    g_arp_count = 0u;
}

static uint32_t arp_find_slot(uint32_t ip_addr) {
    uint32_t i;
    uint32_t bucket = tcpipv4_arp_hash(ip_addr);
    for (i = 0u; i < ARP_MAX_ENTRIES; i++) {
        if (g_arp_entries[i].used != 0u &&
            g_arp_entries[i].bucket == bucket &&
            g_arp_entries[i].ip_addr == ip_addr) {
            return i;
        }
    }
    return ARP_STATE_NOT_FOUND;
}

/*
 * Insert or update an ARPTableEntry (arpdef.h).
 * valid_ms == ALWAYS_VALID marks a static entry that does not age out.
 */
WASM_EXPORT uint32_t tcpipv4_arp_update(
    uint32_t ip_addr,
    uint32_t mac_hi,
    uint32_t mac_lo,
    uint32_t state,
    uint32_t valid_ms,
    uint32_t use_ticks
) {
    uint32_t idx;
    uint32_t i;

    if (state > ARP_BAD) {
        return ARP_ERR_BAD_PARAM;
    }

    idx = arp_find_slot(ip_addr);
    if (idx == ARP_STATE_NOT_FOUND) {
        for (i = 0u; i < ARP_MAX_ENTRIES; i++) {
            if (g_arp_entries[i].used == 0u) {
                idx = i;
                g_arp_count++;
                break;
            }
        }
        if (idx == ARP_STATE_NOT_FOUND) {
            return ARP_ERR_FULL;
        }
    }

    g_arp_entries[idx].used = 1u;
    g_arp_entries[idx].ip_addr = ip_addr;
    g_arp_entries[idx].mac_hi = mac_hi;
    g_arp_entries[idx].mac_lo = mac_lo & 0xFFFFu;
    g_arp_entries[idx].state = state;
    g_arp_entries[idx].valid_ms = valid_ms;
    g_arp_entries[idx].use_ticks = use_ticks;
    g_arp_entries[idx].refresh_ms = (state == ARP_GOOD && valid_ms != ALWAYS_VALID)
        ? ARP_REFRESH_TIME
        : 0u;
    g_arp_entries[idx].bucket = tcpipv4_arp_hash(ip_addr);

    g_stats[STAT_ARP_UPDATES]++;
    return ARP_OK;
}

WASM_EXPORT uint32_t tcpipv4_arp_lookup_state(uint32_t ip_addr) {
    uint32_t idx;
    g_stats[STAT_ARP_LOOKUPS]++;
    idx = arp_find_slot(ip_addr);
    if (idx == ARP_STATE_NOT_FOUND) {
        g_stats[STAT_ARP_MISSES]++;
        return ARP_STATE_NOT_FOUND;
    }
    g_stats[STAT_ARP_HITS]++;
    return g_arp_entries[idx].state;
}

WASM_EXPORT uint32_t tcpipv4_arp_lookup_mac_hi(uint32_t ip_addr) {
    uint32_t idx = arp_find_slot(ip_addr);
    if (idx == ARP_STATE_NOT_FOUND) {
        return 0u;
    }
    return g_arp_entries[idx].mac_hi;
}

WASM_EXPORT uint32_t tcpipv4_arp_lookup_mac_lo(uint32_t ip_addr) {
    uint32_t idx = arp_find_slot(ip_addr);
    if (idx == ARP_STATE_NOT_FOUND) {
        return 0u;
    }
    return g_arp_entries[idx].mac_lo;
}

WASM_EXPORT uint32_t tcpipv4_arp_delete(uint32_t ip_addr) {
    uint32_t idx = arp_find_slot(ip_addr);
    if (idx == ARP_STATE_NOT_FOUND) {
        return 1u;
    }
    g_arp_entries[idx].used = 0u;
    g_arp_entries[idx].ip_addr = 0u;
    g_arp_entries[idx].state = ARP_RESOLVING_LOCAL;
    g_arp_entries[idx].valid_ms = 0u;
    g_arp_entries[idx].use_ticks = 0u;
    g_arp_entries[idx].refresh_ms = 0u;
    if (g_arp_count > 0u) {
        g_arp_count--;
    }
    g_stats[STAT_ARP_DELETES]++;
    return 0u;
}

/*
 * Advance ARP timers by elapsed_ms.
 * - Static entries (valid_ms == ALWAYS_VALID) never expire.
 * - Resolving entries expire to removal when valid_ms reaches 0.
 * - Good entries decrement refresh_ms (triggering refresh stat) and expire when valid_ms hits 0.
 */
WASM_EXPORT uint32_t tcpipv4_arp_age_tick(uint32_t elapsed_ms) {
    uint32_t i;
    uint32_t expired = 0u;

    for (i = 0u; i < ARP_MAX_ENTRIES; i++) {
        if (g_arp_entries[i].used == 0u) {
            continue;
        }
        if (g_arp_entries[i].valid_ms == ALWAYS_VALID) {
            continue;
        }

        if (g_arp_entries[i].state == ARP_GOOD && g_arp_entries[i].refresh_ms > 0u) {
            if (elapsed_ms >= g_arp_entries[i].refresh_ms) {
                g_arp_entries[i].refresh_ms = 0u;
                g_stats[STAT_ARP_REFRESHES]++;
            } else {
                g_arp_entries[i].refresh_ms -= elapsed_ms;
            }
        }

        if (elapsed_ms >= g_arp_entries[i].valid_ms) {
            g_arp_entries[i].used = 0u;
            g_arp_entries[i].valid_ms = 0u;
            if (g_arp_count > 0u) {
                g_arp_count--;
            }
            expired++;
            g_stats[STAT_ARP_EXPIRED]++;
        } else {
            g_arp_entries[i].valid_ms -= elapsed_ms;
        }
    }

    return expired;
}

WASM_EXPORT uint32_t tcpipv4_arp_count(void) {
    return g_arp_count;
}

WASM_EXPORT uint32_t tcpipv4_arp_validate_ether_type(uint32_t etype) {
    return (etype >= MIN_ETYPE) ? 1u : 0u;
}

WASM_EXPORT uint32_t tcpipv4_arp_is_mcast_masked(uint32_t ip_addr) {
    return ip_addr & ARP_MCAST_MASK;
}

/* GetWakeupPatternMaskLength inline from arpdef.h */
WASM_EXPORT uint32_t tcpipv4_arp_wakeup_mask_len(uint32_t pattern_len) {
    if (pattern_len == 0u) {
        return 0u;
    }
    return ((pattern_len - 1u) / 8u) + 1u;
}

/* Endian helpers exported directly (from misc.h) */
WASM_EXPORT uint32_t tcpipv4_convert_endian_long(uint32_t value) {
    return convert_endian_long(value);
}

WASM_EXPORT uint32_t tcpipv4_convert_endian_short(uint32_t value) {
    return convert_endian_short(value);
}

/* IPv4 prefix length <-> mask helpers */
WASM_EXPORT uint32_t tcpipv4_prefix_len_to_mask(uint32_t prefix_len) {
    if (prefix_len == 0u) {
        return 0u;
    }
    if (prefix_len >= ADDRSIZE) {
        return 0xFFFFFFFFu;
    }
    return 0xFFFFFFFFu << (ADDRSIZE - prefix_len);
}

WASM_EXPORT uint32_t tcpipv4_mask_to_prefix_len(uint32_t mask_host) {
    uint32_t len = 0u;
    uint32_t bit = 0x80000000u;

    while (bit != 0u && (mask_host & bit) != 0u) {
        len++;
        bit >>= 1;
    }
    /* Verify remaining bits are all zero (contiguous mask). */
    while (bit != 0u) {
        if ((mask_host & bit) != 0u) {
            return 0xFFFFFFFFu;
        }
        bit >>= 1;
    }
    return len;
}

/* IPv4 classful helpers (0=A, 1=B, 2=C, 3=D multicast, 4=E reserved) */
WASM_EXPORT uint32_t tcpipv4_addr_class(uint32_t addr_host) {
    uint32_t top = (addr_host >> 24) & 0xFFu;
    if ((top & 0x80u) == 0u) {
        return 0u;
    }
    if ((top & 0xC0u) == 0x80u) {
        return 1u;
    }
    if ((top & 0xE0u) == 0xC0u) {
        return 2u;
    }
    if ((top & 0xF0u) == 0xE0u) {
        return 3u;
    }
    return 4u;
}

WASM_EXPORT uint32_t tcpipv4_get_default_mask(uint32_t addr_host) {
    uint32_t cls = tcpipv4_addr_class(addr_host);
    if (cls == 0u) {
        return 0xFF000000u;
    }
    if (cls == 1u) {
        return 0xFFFF0000u;
    }
    if (cls == 2u) {
        return 0xFFFFFF00u;
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t tcpipv4_get_const(uint32_t key) {
    switch (key) {
    case CONST_ADDRSIZE:              return ADDRSIZE;
    case CONST_MAXLEVEL:              return MAXLEVEL;
    case CONST_ARP_TABLE_SIZE:        return ARP_TABLE_SIZE;
    case CONST_ARP_802_ADDR_LENGTH:   return ARP_802_ADDR_LENGTH;
    case CONST_ARP_FLOOD_RATE:        return ARP_FLOOD_RATE;
    case CONST_ARP_RESOLVE_TIMEOUT:   return ARP_RESOLVE_TIMEOUT;
    case CONST_ARP_MIN_VALID_TIMEOUT: return ARP_MIN_VALID_TIMEOUT;
    case CONST_ARP_REFRESH_TIME:      return ARP_REFRESH_TIME;
    case CONST_ARP_ETYPE_IP:          return ARP_ETYPE_IP;
    case CONST_ARP_ETYPE_ARP:         return ARP_ETYPE_ARP;
    case CONST_MIN_ETYPE:             return MIN_ETYPE;
    case CONST_ARP_MCAST_MASK:        return ARP_MCAST_MASK;
    case CONST_LOOKAHEAD_SIZE:        return LOOKAHEAD_SIZE;
    case CONST_ALWAYS_VALID:          return ALWAYS_VALID;
    case CONST_FTRIE_NORMAL:          return FTRIE_NORMAL;
    case CONST_FTRIE_PARTIAL:         return FTRIE_PARTIAL;
    default:                          return 0xFFFFFFFFu;
    }
}

WASM_EXPORT uint32_t tcpipv4_get_stat(uint32_t index) {
    if (index >= STAT_COUNT) {
        return 0u;
    }
    return g_stats[index];
}

WASM_EXPORT void tcpipv4_reset_stats(void) {
    clear_u32_array(g_stats, STAT_COUNT);
}
