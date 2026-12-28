/*
 * Standalone freestanding C->WASM port of the NT 5.1 IPSec Security Policy Agent
 * (SPD server) address validation and driver filter management core.
 *
 * Sources referenced from NT 5.1 XPSP1:
 *   net/ipsec/spd/server/address.h
 *   net/ipsec/spd/server/address.c
 *   net/ipsec/spd/server/driver.h
 *   net/ipsec/spd/server/driver.c
 *   net/ipsec/spd/server/structs.h
 *   net/inc/winipsec.h
 *   net/inc/ipsec.h
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Win32 error codes used by address.c and driver.c */
#define SPD_ERROR_SUCCESS           0u
#define SPD_ERROR_ALREADY_EXISTS    183u
#define SPD_ERROR_INVALID_PARAMETER 87u
#define SPD_ERROR_BUFFER_OVERFLOW   111u
#define SPD_ERROR_NOT_FOUND         1168u

/* net/inc/winipsec.h address and filter constants */
#define IP_ADDRESS_ME               0x00000000u
#define IP_ADDRESS_MASK_NONE        0xFFFFFFFFu
#define SUBNET_ADDRESS_ANY          0x00000000u
#define SUBNET_MASK_ANY             0x00000000u

#define IP_ADDR_UNIQUE              1u
#define IP_ADDR_SUBNET              2u
#define IP_ADDR_INTERFACE           3u

#define FILTER_NATURE_PASS_THRU     0x00000001u
#define FILTER_NATURE_BLOCKING      0x00000002u
#define FILTER_DIRECTION_INBOUND    0x00000004u
#define FILTER_DIRECTION_OUTBOUND   0x00000008u

#define PASS_THRU                   1u
#define BLOCKING                    2u
#define NEGOTIATE_SECURITY          3u

/* net/inc/ipsec.h driver filter flags */
#define FILTER_FLAGS_PASS_THRU      0x0001u
#define FILTER_FLAGS_DROP           0x0002u
#define FILTER_FLAGS_INBOUND        0x0004u
#define FILTER_FLAGS_OUTBOUND       0x0008u
#define FILTER_FLAGS_MANUAL         0x0010u

/* net/inc/ipsec.h OPERATION_MODE enum */
#define IPSEC_BYPASS_MODE           0u
#define IPSEC_BLOCK_MODE            1u
#define IPSEC_SECURE_MODE           2u
#define IPSEC_OPERATION_MODE_MAX    3u

/* net/inc/ipsec.h REGISTER_PROTOCOL enum */
#define IPSEC_REGISTER_PROTOCOLS    0u
#define IPSEC_DEREGISTER_PROTOCOLS  1u
#define REGISTER_PROTOCOL_MAX       2u

/* net/ipsec/spd/server/structs.h protocol and weight constants */
#define TCP_PROTOCOL                        6u
#define UDP_PROTOCOL                        17u
#define WEIGHT_SPECIFIC_SOURCE_PORT         0x00000001u
#define WEIGHT_SPECIFIC_DESTINATION_PORT    0x00000002u
#define WEIGHT_SPECIFIC_PROTOCOL            0x00000100u
#define WEIGHT_TUNNEL_FILTER                0x00001000u
#define WEIGHT_SPECIFIC_TUNNEL_FILTER       0x00002000u

/* Standard IPv4 class macros in host byte order (address.h / winsock2.h) */
#define IN_CLASSA(i)        (((uint32_t)(i) & 0x80000000u) == 0u)
#define IN_CLASSA_NET       0xFF000000u
#define IN_CLASSA_HOST      0x00FFFFFFu

#define IN_CLASSB(i)        (((uint32_t)(i) & 0xC0000000u) == 0x80000000u)
#define IN_CLASSB_NET       0xFFFF0000u
#define IN_CLASSB_HOST      0x0000FFFFu

#define IN_CLASSC(i)        (((uint32_t)(i) & 0xE0000000u) == 0xC0000000u)
#define IN_CLASSC_NET       0xFFFFFF00u
#define IN_CLASSC_HOST      0x000000FFu

#define IN_CLASSD(i)        (((uint32_t)(i) & 0xF0000000u) == 0xE0000000u)
#define IN_CLASSE(i)        (((uint32_t)(i) & 0xF0000000u) == 0xF0000000u)

#define SPD_MAX_FILTERS     64u

/* Stat identifiers for ipsecspd_get_stat */
#define SPD_STAT_FILTER_COUNT       0u
#define SPD_STAT_TRANSPORT_COUNT    1u
#define SPD_STAT_TUNNEL_COUNT       2u
#define SPD_STAT_ADDS               3u
#define SPD_STAT_DELETES            4u
#define SPD_STAT_LOOKUPS            5u
#define SPD_STAT_HITS               6u
#define SPD_STAT_PASS_THRU_HITS     7u
#define SPD_STAT_DROP_HITS          8u
#define SPD_STAT_SECURE_HITS        9u
#define SPD_STAT_VALIDATION_FAILS   10u
#define SPD_STAT_OP_MODE            11u
#define SPD_STAT_PROTO_REG          12u

/*
 * Mirror of IPSEC_FILTER_INFO / IPSEC_FILTER from net/inc/ipsec.h, using
 * 32-bit FilterId/PolicyId tokens for compact freestanding WASM storage.
 */
typedef struct SpdFilterEntry {
    uint32_t in_use;
    uint32_t filter_id;
    uint32_t policy_id;
    uint32_t index_weight;
    uint32_t src_addr;
    uint32_t src_mask;
    uint32_t dest_addr;
    uint32_t dest_mask;
    uint32_t tunnel_addr;
    uint32_t protocol;
    uint32_t src_port;
    uint32_t dest_port;
    uint32_t tunnel_filter;
    uint32_t flags;
} SpdFilterEntry;

static SpdFilterEntry g_filters[SPD_MAX_FILTERS];
static uint32_t g_op_mode = IPSEC_SECURE_MODE;
static uint32_t g_proto_reg = IPSEC_DEREGISTER_PROTOCOLS;
static uint32_t g_stats[16];

static uint32_t spd_ntohl(uint32_t v) {
    return ((v & 0x000000FFu) << 24) |
           ((v & 0x0000FF00u) << 8) |
           ((v & 0x00FF0000u) >> 8) |
           ((v & 0xFF000000u) >> 24);
}

static void spd_zero_entry(SpdFilterEntry *e) {
    e->in_use = 0u;
    e->filter_id = 0u;
    e->policy_id = 0u;
    e->index_weight = 0u;
    e->src_addr = 0u;
    e->src_mask = 0u;
    e->dest_addr = 0u;
    e->dest_mask = 0u;
    e->tunnel_addr = 0u;
    e->protocol = 0u;
    e->src_port = 0u;
    e->dest_port = 0u;
    e->tunnel_filter = 0u;
    e->flags = 0u;
}

static uint32_t spd_mask_prefix_bits(uint32_t mask_host) {
    uint32_t count = 0u;
    uint32_t bit = 0x80000000u;
    while (bit != 0u) {
        if ((mask_host & bit) == 0u) {
            break;
        }
        count++;
        bit >>= 1;
    }
    return count;
}

static uint32_t spd_find_slot_by_id(uint32_t filter_id) {
    uint32_t i = 0u;
    for (i = 0u; i < SPD_MAX_FILTERS; i++) {
        if (g_filters[i].in_use && g_filters[i].filter_id == filter_id) {
            return i;
        }
    }
    return SPD_MAX_FILTERS;
}

/*
 * Reset SPD driver filter table, operation mode, registration state, and stats.
 */
WASM_EXPORT void ipsecspd_reset(void) {
    uint32_t i = 0u;
    for (i = 0u; i < SPD_MAX_FILTERS; i++) {
        spd_zero_entry(&g_filters[i]);
    }
    for (i = 0u; i < 16u; i++) {
        g_stats[i] = 0u;
    }
    g_op_mode = IPSEC_SECURE_MODE;
    g_proto_reg = IPSEC_DEREGISTER_PROTOCOLS;
}

/*
 * bIsValidIPMask from net/ipsec/spd/server/address.c.
 * Mask must be contiguous leading 1 bits (and non-zero in NT 5.1 loop).
 */
WASM_EXPORT uint32_t ipsecspd_is_valid_ip_mask(uint32_t mask_host) {
    uint32_t test_mask = 0xFFFFFFFFu;
    while (test_mask != 0u) {
        if (test_mask == mask_host) {
            return 1u;
        }
        test_mask <<= 1;
    }
    return 0u;
}

/*
 * bIsValidIPAddress from net/ipsec/spd/server/address.c.
 */
WASM_EXPORT uint32_t ipsecspd_is_valid_ip_address(
    uint32_t ip_host,
    uint32_t accept_me,
    uint32_t is_des_addr
) {
    uint32_t host_mask = IN_CLASSA_HOST;

    if (accept_me && ip_host == IP_ADDRESS_ME) {
        return 1u;
    }

    if (IN_CLASSD(ip_host)) {
        return is_des_addr ? 1u : 0u;
    }

    if (IN_CLASSE(ip_host)) {
        return 0u;
    }

    if ((IN_CLASSA_NET & ip_host) == 0u) {
        return 0u;
    }

    if (IN_CLASSA(ip_host)) {
        host_mask = IN_CLASSA_HOST;
    } else if (IN_CLASSB(ip_host)) {
        host_mask = IN_CLASSB_HOST;
    } else if (IN_CLASSC(ip_host)) {
        host_mask = IN_CLASSC_HOST;
    }

    return (host_mask & ip_host) ? 1u : 0u;
}

/*
 * bIsValidSubnet from net/ipsec/spd/server/address.c.
 */
WASM_EXPORT uint32_t ipsecspd_is_valid_subnet(
    uint32_t ip_host,
    uint32_t mask_host,
    uint32_t is_des_addr
) {
    uint32_t host_mask = 0u;

    if (IN_CLASSD(ip_host) && !is_des_addr) {
        return 0u;
    }

    if (IN_CLASSE(ip_host)) {
        return 0u;
    }

    if ((IN_CLASSA_NET & ip_host) == 0u) {
        return 0u;
    }

    if (!ipsecspd_is_valid_ip_mask(mask_host)) {
        return 0u;
    }

    host_mask = 0xFFFFFFFFu ^ mask_host;

    if (IN_CLASSA(ip_host)) {
        if (IN_CLASSA_NET > mask_host) {
            return 0u;
        }
    } else if (IN_CLASSB(ip_host)) {
        if (IN_CLASSB_NET > mask_host) {
            return 0u;
        }
    } else if (IN_CLASSC(ip_host)) {
        if (IN_CLASSC_NET > mask_host) {
            /* Superset of Class C subnet address, as allowed in address.c */
            return 1u;
        }
    }

    if (((host_mask & ip_host) == 0u) &&
        ((mask_host & ip_host) != 0u) &&
        ((IN_CLASSA_NET & ip_host) != 0u)) {
        return 1u;
    }

    return 0u;
}

/*
 * VerifySubNetAddress from net/ipsec/spd/server/address.c.
 */
WASM_EXPORT uint32_t ipsecspd_verify_subnet(
    uint32_t subnet_host,
    uint32_t mask_host,
    uint32_t is_des_addr
) {
    if (subnet_host == SUBNET_ADDRESS_ANY) {
        if (mask_host != SUBNET_MASK_ANY) {
            g_stats[SPD_STAT_VALIDATION_FAILS]++;
            return SPD_ERROR_INVALID_PARAMETER;
        }
        return SPD_ERROR_SUCCESS;
    }

    if (!ipsecspd_is_valid_subnet(subnet_host, mask_host, is_des_addr)) {
        g_stats[SPD_STAT_VALIDATION_FAILS]++;
        return SPD_ERROR_INVALID_PARAMETER;
    }

    return SPD_ERROR_SUCCESS;
}

/*
 * VerifyAddresses from net/ipsec/spd/server/address.c.
 * ip_net and mask_net are in network byte order (as stored in ADDR).
 */
WASM_EXPORT uint32_t ipsecspd_verify_address(
    uint32_t addr_type,
    uint32_t ip_net,
    uint32_t mask_net,
    uint32_t accept_me,
    uint32_t is_des_addr
) {
    switch (addr_type) {
    case IP_ADDR_UNIQUE:
        if (!ipsecspd_is_valid_ip_address(spd_ntohl(ip_net), accept_me, is_des_addr)) {
            g_stats[SPD_STAT_VALIDATION_FAILS]++;
            return SPD_ERROR_INVALID_PARAMETER;
        }
        return SPD_ERROR_SUCCESS;

    case IP_ADDR_SUBNET:
        return ipsecspd_verify_subnet(spd_ntohl(ip_net), spd_ntohl(mask_net), is_des_addr);

    case IP_ADDR_INTERFACE:
        if (ip_net != 0u) {
            g_stats[SPD_STAT_VALIDATION_FAILS]++;
            return SPD_ERROR_INVALID_PARAMETER;
        }
        return SPD_ERROR_SUCCESS;

    default:
        g_stats[SPD_STAT_VALIDATION_FAILS]++;
        return SPD_ERROR_INVALID_PARAMETER;
    }
}

/*
 * AddressesConflict from net/ipsec/spd/server/address.c.
 */
WASM_EXPORT uint32_t ipsecspd_addresses_conflict(
    uint32_t src_type,
    uint32_t src_ip,
    uint32_t des_type,
    uint32_t des_ip
) {
    if (src_type == IP_ADDR_UNIQUE && des_type == IP_ADDR_UNIQUE) {
        if (src_ip == des_ip) {
            return 1u;
        }
    }

    if (src_type == IP_ADDR_INTERFACE && des_type == IP_ADDR_INTERFACE) {
        return 1u;
    }

    return 0u;
}

/*
 * MatchAddresses from net/ipsec/spd/server/address.c.
 * Returns 1 if AddrToMatch matches AddrTemplate, 0 otherwise.
 */
WASM_EXPORT uint32_t ipsecspd_match_address(
    uint32_t to_match_ip,
    uint32_t to_match_mask,
    uint32_t tmpl_type,
    uint32_t tmpl_ip,
    uint32_t tmpl_mask
) {
    switch (tmpl_type) {
    case IP_ADDR_UNIQUE:
        if ((to_match_ip & to_match_mask) != (tmpl_ip & to_match_mask)) {
            return 0u;
        }
        return 1u;

    case IP_ADDR_SUBNET:
        if ((to_match_ip & to_match_mask) != ((tmpl_ip & tmpl_mask) & to_match_mask)) {
            return 0u;
        }
        return 1u;

    case IP_ADDR_INTERFACE:
        return (to_match_ip == tmpl_ip) ? 1u : 0u;

    default:
        return 0u;
    }
}

/*
 * ApplyMulticastFilterValidation from net/ipsec/spd/server/address.c.
 */
WASM_EXPORT uint32_t ipsecspd_apply_mcast_validation(
    uint32_t addr_type,
    uint32_t ip_net,
    uint32_t create_mirror
) {
    if ((addr_type == IP_ADDR_UNIQUE || addr_type == IP_ADDR_SUBNET) &&
        IN_CLASSD(spd_ntohl(ip_net)) &&
        create_mirror != 0u) {
        g_stats[SPD_STAT_VALIDATION_FAILS]++;
        return SPD_ERROR_INVALID_PARAMETER;
    }
    return SPD_ERROR_SUCCESS;
}

/*
 * SPDSetIPSecDriverOpMode from net/ipsec/spd/server/driver.c.
 */
WASM_EXPORT uint32_t ipsecspd_set_op_mode(uint32_t op_mode) {
    if (op_mode >= IPSEC_OPERATION_MODE_MAX) {
        g_stats[SPD_STAT_VALIDATION_FAILS]++;
        return SPD_ERROR_INVALID_PARAMETER;
    }
    g_op_mode = op_mode;
    return SPD_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsecspd_get_op_mode(void) {
    return g_op_mode;
}

/*
 * SPDRegisterIPSecDriverProtocols from net/ipsec/spd/server/driver.c.
 */
WASM_EXPORT uint32_t ipsecspd_register_protocols(uint32_t mode) {
    if (mode >= REGISTER_PROTOCOL_MAX) {
        g_stats[SPD_STAT_VALIDATION_FAILS]++;
        return SPD_ERROR_INVALID_PARAMETER;
    }
    g_proto_reg = mode;
    return SPD_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsecspd_get_protocol_reg(void) {
    return g_proto_reg;
}

/*
 * Flag translation from FormIPSecTransportFilter / FormIPSecTunnelFilter
 * in net/ipsec/spd/server/driver.c.
 */
WASM_EXPORT uint32_t ipsecspd_form_filter_flags(
    uint32_t direction,
    uint32_t inbound_flag,
    uint32_t outbound_flag
) {
    uint32_t flags = 0u;

    if (direction == FILTER_DIRECTION_INBOUND) {
        flags |= FILTER_FLAGS_INBOUND;
        if (inbound_flag == PASS_THRU) {
            flags |= FILTER_FLAGS_PASS_THRU;
        } else if (inbound_flag == BLOCKING) {
            flags |= FILTER_FLAGS_DROP;
        }
    } else {
        flags |= FILTER_FLAGS_OUTBOUND;
        if (outbound_flag == PASS_THRU) {
            flags |= FILTER_FLAGS_PASS_THRU;
        } else if (outbound_flag == BLOCKING) {
            flags |= FILTER_FLAGS_DROP;
        }
    }

    return flags;
}

/*
 * Filter specificity weight calculation using WEIGHT_* constants from
 * net/ipsec/spd/server/structs.h plus IPv4 mask prefix bits.
 */
WASM_EXPORT uint32_t ipsecspd_compute_filter_weight(
    uint32_t is_tunnel,
    uint32_t has_tunnel_addr,
    uint32_t protocol,
    uint32_t src_port,
    uint32_t dst_port,
    uint32_t src_mask_host,
    uint32_t dst_mask_host
) {
    uint32_t weight = 0u;
    uint32_t prefix_sum = spd_mask_prefix_bits(src_mask_host) +
                          spd_mask_prefix_bits(dst_mask_host);

    if (is_tunnel) {
        weight |= has_tunnel_addr ? WEIGHT_SPECIFIC_TUNNEL_FILTER : WEIGHT_TUNNEL_FILTER;
    }
    if (protocol != 0u) {
        weight |= WEIGHT_SPECIFIC_PROTOCOL;
    }
    if (src_port != 0u) {
        weight |= WEIGHT_SPECIFIC_SOURCE_PORT;
    }
    if (dst_port != 0u) {
        weight |= WEIGHT_SPECIFIC_DESTINATION_PORT;
    }

    /* Fold total prefix length (0..64) into bits 2..7 so more specific subnets win. */
    weight |= (prefix_sum & 0x7Fu) << 2;
    return weight;
}

static uint32_t spd_insert_filter(
    uint32_t is_tunnel,
    uint32_t filter_id,
    uint32_t policy_id,
    uint32_t src_ip_host,
    uint32_t src_mask_host,
    uint32_t dst_ip_host,
    uint32_t dst_mask_host,
    uint32_t tunnel_addr_host,
    uint32_t protocol,
    uint32_t ports_packed,
    uint32_t dir_and_flags
) {
    uint32_t i = 0u;
    uint32_t slot = SPD_MAX_FILTERS;
    uint32_t direction = (dir_and_flags & FILTER_DIRECTION_INBOUND)
        ? FILTER_DIRECTION_INBOUND
        : FILTER_DIRECTION_OUTBOUND;
    uint32_t action = dir_and_flags & 0x03u;
    uint32_t src_port = (ports_packed >> 16) & 0xFFFFu;
    uint32_t dst_port = ports_packed & 0xFFFFu;
    uint32_t driver_flags = 0u;

    if (filter_id == 0u) {
        g_stats[SPD_STAT_VALIDATION_FAILS]++;
        return SPD_ERROR_INVALID_PARAMETER;
    }

    if (spd_find_slot_by_id(filter_id) != SPD_MAX_FILTERS) {
        return SPD_ERROR_ALREADY_EXISTS;
    }

    if (src_ip_host != SUBNET_ADDRESS_ANY || src_mask_host != SUBNET_MASK_ANY) {
        if (!ipsecspd_is_valid_ip_mask(src_mask_host)) {
            g_stats[SPD_STAT_VALIDATION_FAILS]++;
            return SPD_ERROR_INVALID_PARAMETER;
        }
    }

    if (dst_ip_host != SUBNET_ADDRESS_ANY || dst_mask_host != SUBNET_MASK_ANY) {
        if (!ipsecspd_is_valid_ip_mask(dst_mask_host)) {
            g_stats[SPD_STAT_VALIDATION_FAILS]++;
            return SPD_ERROR_INVALID_PARAMETER;
        }
    }

    for (i = 0u; i < SPD_MAX_FILTERS; i++) {
        if (!g_filters[i].in_use) {
            slot = i;
            break;
        }
    }

    if (slot == SPD_MAX_FILTERS) {
        return SPD_ERROR_BUFFER_OVERFLOW;
    }

    driver_flags = ipsecspd_form_filter_flags(direction, action, action);

    g_filters[slot].in_use = 1u;
    g_filters[slot].filter_id = filter_id;
    g_filters[slot].policy_id = policy_id;
    g_filters[slot].src_addr = src_ip_host & src_mask_host;
    g_filters[slot].src_mask = src_mask_host;
    g_filters[slot].dest_addr = dst_ip_host & dst_mask_host;
    g_filters[slot].dest_mask = dst_mask_host;
    g_filters[slot].tunnel_addr = is_tunnel ? tunnel_addr_host : 0u;
    g_filters[slot].protocol = protocol;
    g_filters[slot].src_port = src_port;
    g_filters[slot].dest_port = dst_port;
    g_filters[slot].tunnel_filter = is_tunnel ? 1u : 0u;
    g_filters[slot].flags = driver_flags;
    g_filters[slot].index_weight = ipsecspd_compute_filter_weight(
        is_tunnel,
        (tunnel_addr_host != 0u) ? 1u : 0u,
        protocol,
        src_port,
        dst_port,
        src_mask_host,
        dst_mask_host
    );

    g_stats[SPD_STAT_FILTER_COUNT]++;
    if (is_tunnel) {
        g_stats[SPD_STAT_TUNNEL_COUNT]++;
    } else {
        g_stats[SPD_STAT_TRANSPORT_COUNT]++;
    }
    g_stats[SPD_STAT_ADDS]++;

    return SPD_ERROR_SUCCESS;
}

/*
 * InsertTransportFiltersIntoIPSec / FormIPSecTransportFilter analog.
 * ports_packed: (src_port << 16) | dst_port
 * dir_and_flags: (FILTER_DIRECTION_INBOUND | FILTER_DIRECTION_OUTBOUND) | (PASS_THRU | BLOCKING | NEGOTIATE_SECURITY)
 */
WASM_EXPORT uint32_t ipsecspd_add_transport_filter(
    uint32_t filter_id,
    uint32_t policy_id,
    uint32_t src_ip_host,
    uint32_t src_mask_host,
    uint32_t dst_ip_host,
    uint32_t dst_mask_host,
    uint32_t protocol,
    uint32_t ports_packed,
    uint32_t dir_and_flags
) {
    return spd_insert_filter(
        0u,
        filter_id,
        policy_id,
        src_ip_host,
        src_mask_host,
        dst_ip_host,
        dst_mask_host,
        0u,
        protocol,
        ports_packed,
        dir_and_flags
    );
}

/*
 * InsertTunnelFiltersIntoIPSec / FormIPSecTunnelFilter analog.
 */
WASM_EXPORT uint32_t ipsecspd_add_tunnel_filter(
    uint32_t filter_id,
    uint32_t policy_id,
    uint32_t src_ip_host,
    uint32_t src_mask_host,
    uint32_t dst_ip_host,
    uint32_t dst_mask_host,
    uint32_t tunnel_addr_host,
    uint32_t protocol,
    uint32_t ports_packed,
    uint32_t dir_and_flags
) {
    return spd_insert_filter(
        1u,
        filter_id,
        policy_id,
        src_ip_host,
        src_mask_host,
        dst_ip_host,
        dst_mask_host,
        tunnel_addr_host,
        protocol,
        ports_packed,
        dir_and_flags
    );
}

/*
 * DeleteTransportFiltersFromIPSec / DeleteTunnelFiltersFromIPSec analog.
 */
WASM_EXPORT uint32_t ipsecspd_delete_filter(uint32_t filter_id) {
    uint32_t slot = spd_find_slot_by_id(filter_id);
    if (slot == SPD_MAX_FILTERS) {
        return SPD_ERROR_NOT_FOUND;
    }

    if (g_filters[slot].tunnel_filter) {
        g_stats[SPD_STAT_TUNNEL_COUNT]--;
    } else {
        g_stats[SPD_STAT_TRANSPORT_COUNT]--;
    }
    g_stats[SPD_STAT_FILTER_COUNT]--;
    g_stats[SPD_STAT_DELETES]++;

    spd_zero_entry(&g_filters[slot]);
    return SPD_ERROR_SUCCESS;
}

/*
 * Match packet tuple against active SPD filters and return highest-weight filter_id.
 * Returns 0 if no filter matches.
 */
WASM_EXPORT uint32_t ipsecspd_find_matching_filter(
    uint32_t src_ip_host,
    uint32_t dst_ip_host,
    uint32_t protocol,
    uint32_t ports_packed,
    uint32_t direction
) {
    uint32_t i = 0u;
    uint32_t best_id = 0u;
    uint32_t best_weight = 0u;
    uint32_t best_flags = 0u;
    uint32_t found = 0u;
    uint32_t dir_flag = (direction == FILTER_DIRECTION_INBOUND)
        ? FILTER_FLAGS_INBOUND
        : FILTER_FLAGS_OUTBOUND;
    uint32_t src_port = (ports_packed >> 16) & 0xFFFFu;
    uint32_t dst_port = ports_packed & 0xFFFFu;

    g_stats[SPD_STAT_LOOKUPS]++;

    if (g_op_mode == IPSEC_BYPASS_MODE) {
        g_stats[SPD_STAT_PASS_THRU_HITS]++;
        return 0u;
    }

    if (g_op_mode == IPSEC_BLOCK_MODE) {
        g_stats[SPD_STAT_DROP_HITS]++;
        return 0u;
    }

    for (i = 0u; i < SPD_MAX_FILTERS; i++) {
        SpdFilterEntry *f = &g_filters[i];
        if (!f->in_use) {
            continue;
        }
        if ((f->flags & dir_flag) == 0u) {
            continue;
        }
        if ((src_ip_host & f->src_mask) != f->src_addr) {
            continue;
        }
        if ((dst_ip_host & f->dest_mask) != f->dest_addr) {
            continue;
        }
        if (f->protocol != 0u && f->protocol != protocol) {
            continue;
        }
        if (f->src_port != 0u && f->src_port != src_port) {
            continue;
        }
        if (f->dest_port != 0u && f->dest_port != dst_port) {
            continue;
        }

        if (!found || f->index_weight > best_weight) {
            found = 1u;
            best_id = f->filter_id;
            best_weight = f->index_weight;
            best_flags = f->flags;
        }
    }

    if (found) {
        g_stats[SPD_STAT_HITS]++;
        if (best_flags & FILTER_FLAGS_PASS_THRU) {
            g_stats[SPD_STAT_PASS_THRU_HITS]++;
        } else if (best_flags & FILTER_FLAGS_DROP) {
            g_stats[SPD_STAT_DROP_HITS]++;
        } else {
            g_stats[SPD_STAT_SECURE_HITS]++;
        }
    }

    return best_id;
}

WASM_EXPORT uint32_t ipsecspd_get_filter_count(void) {
    return g_stats[SPD_STAT_FILTER_COUNT];
}

WASM_EXPORT uint32_t ipsecspd_get_filter_flags(uint32_t filter_id) {
    uint32_t slot = spd_find_slot_by_id(filter_id);
    if (slot == SPD_MAX_FILTERS) {
        return 0u;
    }
    return g_filters[slot].flags;
}

WASM_EXPORT uint32_t ipsecspd_get_filter_weight(uint32_t filter_id) {
    uint32_t slot = spd_find_slot_by_id(filter_id);
    if (slot == SPD_MAX_FILTERS) {
        return 0u;
    }
    return g_filters[slot].index_weight;
}

WASM_EXPORT uint32_t ipsecspd_get_stat(uint32_t stat_id) {
    switch (stat_id) {
    case SPD_STAT_OP_MODE:
        return g_op_mode;
    case SPD_STAT_PROTO_REG:
        return g_proto_reg;
    default:
        if (stat_id < 16u) {
            return g_stats[stat_id];
        }
        return 0u;
    }
}
