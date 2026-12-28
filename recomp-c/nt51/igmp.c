/*
 * nt51-igmp.c - Windows XP SP1 IGMPv1/v2/v3 Router Proxy (net/rras/ip/igmp)
 * Freestanding C->WASM port of RFC 2236 / RFC 3376 packet codec, RFC 1071
 * ones-complement checksum, QQIC / MaxRespCode floating-point codec,
 * multicast IPv4 classifier + Ethernet MAC mapper, and group membership FSM.
 *
 * Source references (NT 5.1 XPSP1, net/rras/ip/igmp/):
 *   packet.h    - IGMP_HEADER, IGMP_HEADER_V3_EXT, MIN_PACKET_SIZE (8),
 *                 INPUT_PACKET_SZ (1000), IGMP_QUERY (0x11),
 *                 IGMP_REPORT_V1 (0x12), IGMP_REPORT_V2 (0x16),
 *                 IGMP_LEAVE (0x17), IGMP_REPORT_V3 (0x22),
 *                 IS_IN..BLOCK (1..6), ALL_HOSTS_MCAST (224.0.0.1),
 *                 ALL_ROUTERS_MCAST (224.0.0.2),
 *                 ALL_IGMP_ROUTERS_MCAST (224.0.0.22),
 *                 IS_MCAST_ADDR, LOCAL_MCAST_GROUP, SSM_MCAST_GROUP,
 *                 GET_QQIC_FROM_CODE
 *   packet.c    - SendPacket, xsum, GetMaxRespCode, GetQqic
 *   global.h    - IGMP_VER1_RTR_PRESENT_TIMEOUT (40000L in 10ms = 400s),
 *                 IGMP_STATUS_*
 *   igmptimer.h - CONV_CONFIG_TO_INTERNAL_TIME (sec * 1000 ms)
 *   if.h        - Interface lifecycle constants/prototypes
 *
 * ABI notes:
 *   All exported scalar parameters use uint32_t to avoid wasm32 signext i8.
 *   No libc imports: no memcpy/memset, no 64-bit multiplies, large buffers
 *   are static to respect the 64 KiB wasm32 stack limit.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 net/rras/ip/igmp constants                                  */
/* ------------------------------------------------------------------ */

/* packet.h: IGMP message types */
#define IGMP_QUERY                      0x11u
#define IGMP_REPORT_V1                  0x12u
#define IGMP_REPORT_V2                  0x16u
#define IGMP_LEAVE                      0x17u
#define IGMP_REPORT_V3                  0x22u

/* packet.h: IGMPv3 group record types */
#define IGMP_REC_IS_IN                  1u
#define IGMP_REC_IS_EX                  2u
#define IGMP_REC_TO_IN                  3u
#define IGMP_REC_TO_EX                  4u
#define IGMP_REC_ALLOW                  5u
#define IGMP_REC_BLOCK                  6u

/* packet.h: header sizes */
#define IGMP_MIN_PACKET_SIZE            8u    /* MIN_PACKET_SIZE = sizeof(IGMP_HEADER) */
#define IGMP_V3_QUERY_MIN_SIZE          12u   /* IGMP_HEADER + IGMP_HEADER_V3_EXT */
#define IGMP_INPUT_PACKET_SZ            1000u /* INPUT_PACKET_SZ */
#define IGMP_BUF_SIZE                   1024u

/*
 * packet.h: multicast group addresses.
 * NT5.1 stores these in network byte order on little-endian x86:
 *   ALL_HOSTS_MCAST        = 0x010000E0  (224.0.0.1)
 *   ALL_ROUTERS_MCAST      = 0x020000E0  (224.0.0.2)
 *   ALL_IGMP_ROUTERS_MCAST = 0x160000E0  (224.0.0.22)
 * This WASM module uses host-order uint32_t IPv4 addresses (e.g. 0xE0000001).
 */
#define IGMP_ALL_HOSTS_MCAST            0xE0000001u /* 224.0.0.1 */
#define IGMP_ALL_ROUTERS_MCAST          0xE0000002u /* 224.0.0.2 */
#define IGMP_ALL_IGMP_ROUTERS_MCAST     0xE0000016u /* 224.0.0.22 */

/* Classification bitmask returned by igmp_classify_group() */
#define IGMP_CLS_MULTICAST              0x01u /* 224.0.0.0/4 */
#define IGMP_CLS_VALID_GROUP            0x02u /* 224.0.0.1 .. 239.255.255.255 */
#define IGMP_CLS_LINK_LOCAL             0x04u /* 224.0.0.0/24 */
#define IGMP_CLS_ALL_HOSTS              0x08u /* 224.0.0.1 */
#define IGMP_CLS_ALL_ROUTERS            0x10u /* 224.0.0.2 */
#define IGMP_CLS_ALL_IGMPV3_ROUTERS     0x20u /* 224.0.0.22 */
#define IGMP_CLS_SSM                    0x40u /* 232.0.0.0/8 */

/* Group membership FSM states */
#define IGMP_STATE_NON_MEMBER           0u
#define IGMP_STATE_DELAYING             1u
#define IGMP_STATE_IDLE                 2u
#define IGMP_STATE_CHECKING             3u

/* Group table sizing and default timers (ms, per igmptimer.h) */
#define IGMP_MAX_GROUPS                 32u
#define IGMP_DEFAULT_QUERY_INTERVAL_MS  125000u /* 125 s */
#define IGMP_DEFAULT_QUERY_RESP_MS      10000u  /* 10 s (100 * 100ms) */
#define IGMP_DEFAULT_ROBUSTNESS         2u
#define IGMP_DEFAULT_LMQI_MS            1000u   /* 1 s */
#define IGMP_DEFAULT_LMQC               2u
#define IGMP_DEFAULT_GROUP_TIMEOUT_MS   260000u /* R * QI + QRI = 260 s */
#define IGMP_V1_HOST_PRESENT_MS         260000u /* RFC 2236 Sec. 8.3 */

/* Error codes */
#define IGMP_ERR_NULL                   (-1)
#define IGMP_ERR_LEN                    (-2)
#define IGMP_ERR_CHECKSUM               (-3)
#define IGMP_ERR_TYPE                   (-4)
#define IGMP_ERR_GROUP                  (-5)
#define IGMP_ERR_TABLE_FULL             (-6)
#define IGMP_ERR_NOT_FOUND              (-7)

/* ------------------------------------------------------------------ */
/* Static state (no heap, no large stack frames)                      */
/* ------------------------------------------------------------------ */

typedef struct {
    uint32_t in_use;
    uint32_t group;
    uint32_t state;
    uint32_t timer_ms;
    uint32_t v1_host_timer_ms;
    uint32_t last_version;
} igmp_group_entry_t;

static uint8_t g_scratch_buf[IGMP_BUF_SIZE];
static igmp_group_entry_t g_groups[IGMP_MAX_GROUPS];
static uint32_t g_group_count;

/* ------------------------------------------------------------------ */
/* Static helpers (no libc imports)                                   */
/* ------------------------------------------------------------------ */

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint32_t read_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static void write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           (uint32_t)p[3];
}

static void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

/*
 * Folded ones-complement sum over big-endian 16-bit words.
 * Matches packet.c:xsum() without unaligned pointer casts.
 */
static uint32_t igmp_xsum_raw(const uint8_t *buf, uint32_t len) {
    uint32_t sum = 0u;
    uint32_t i = 0u;

    while ((len - i) > 1u) {
        sum += read_be16(buf + i);
        i += 2u;
    }
    if (i < len) {
        /* Odd trailing byte goes in the high byte of a 16-bit BE word. */
        sum += (uint32_t)buf[i] << 8;
    }

    sum = (sum >> 16) + (sum & 0xFFFFu);
    sum += (sum >> 16);
    return sum & 0xFFFFu;
}

/* ------------------------------------------------------------------ */
/* Exported scratch buffer accessors                                  */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t igmp_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch_buf;
}

WASM_EXPORT uint32_t igmp_buf_size(void) {
    return IGMP_BUF_SIZE;
}

/* ------------------------------------------------------------------ */
/* RFC 1071 ones-complement checksum (packet.c:xsum)                  */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t igmp_checksum(const uint8_t *buf, uint32_t len) {
    uint32_t raw;
    if (buf == (const uint8_t *)0) {
        return 0u;
    }
    raw = igmp_xsum_raw(buf, len);
    return (~raw) & 0xFFFFu;
}

WASM_EXPORT uint32_t igmp_verify_checksum(const uint8_t *buf, uint32_t len) {
    if (buf == (const uint8_t *)0 || len < IGMP_MIN_PACKET_SIZE) {
        return 0u;
    }
    return (igmp_xsum_raw(buf, len) == 0xFFFFu) ? 1u : 0u;
}

/* ------------------------------------------------------------------ */
/* IGMPv3 MaxRespCode & QQIC floating-point codec                     */
/* RFC 3376 Sec. 4.1.1 / 4.1.7; packet.c:GetMaxRespCode, GetQqic      */
/* ------------------------------------------------------------------ */

/*
 * Note: NT 5.1 packet.h GET_QQIC_FROM_CODE(qqic) omits ">> 4" on (qqic&0x70).
 * We implement the spec-accurate RFC 3376 formula:
 *   if code < 128: value = code
 *   else: exp = (code >> 4) & 0x07; mant = code & 0x0F;
 *         value = (mant | 0x10) << (exp + 3)
 */
WASM_EXPORT uint32_t igmp_decode_fp_code(uint32_t code) {
    uint32_t c = code & 0xFFu;
    uint32_t exp;
    uint32_t mant;

    if (c < 128u) {
        return c;
    }
    exp = (c >> 4) & 0x07u;
    mant = c & 0x0Fu;
    return (mant | 0x10u) << (exp + 3u);
}

WASM_EXPORT uint32_t igmp_decode_max_resp_code(uint32_t code) {
    return igmp_decode_fp_code(code);
}

WASM_EXPORT uint32_t igmp_decode_qqic(uint32_t code) {
    return igmp_decode_fp_code(code);
}

static uint32_t encode_fp_code(uint32_t val) {
    uint32_t exp = 0u;
    uint32_t shifted;
    uint32_t mant;

    if (val < 128u) {
        return val;
    }
    /* Maximum representable value: (0x1F) << (7 + 3) = 31744 */
    if (val >= 31744u) {
        return 0xFFu;
    }
    shifted = val >> 3;
    while (shifted >= 32u && exp < 7u) {
        shifted >>= 1;
        exp++;
    }
    mant = shifted - 16u;
    if (mant > 15u) {
        mant = 15u;
    }
    return 0x80u | (exp << 4) | mant;
}

WASM_EXPORT uint32_t igmp_encode_max_resp_code(uint32_t val_tenths_sec) {
    return encode_fp_code(val_tenths_sec);
}

WASM_EXPORT uint32_t igmp_encode_qqic(uint32_t val_sec) {
    return encode_fp_code(val_sec);
}

/* ------------------------------------------------------------------ */
/* Multicast IPv4 classifier & Ethernet MAC mapper                    */
/* packet.h: IS_MCAST_ADDR, LOCAL_MCAST_GROUP, SSM_MCAST_GROUP        */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t igmp_classify_group(uint32_t group) {
    uint32_t cls = 0u;

    if ((group & 0xF0000000u) == 0xE0000000u) {
        cls |= IGMP_CLS_MULTICAST;
        if (group != 0xE0000000u) {
            cls |= IGMP_CLS_VALID_GROUP;
        }
    }
    if ((group & 0xFFFFFF00u) == 0xE0000000u) {
        cls |= IGMP_CLS_LINK_LOCAL;
    }
    if (group == IGMP_ALL_HOSTS_MCAST) {
        cls |= IGMP_CLS_ALL_HOSTS;
    }
    if (group == IGMP_ALL_ROUTERS_MCAST) {
        cls |= IGMP_CLS_ALL_ROUTERS;
    }
    if (group == IGMP_ALL_IGMP_ROUTERS_MCAST) {
        cls |= IGMP_CLS_ALL_IGMPV3_ROUTERS;
    }
    if ((group & 0xFF000000u) == 0xE8000000u) {
        cls |= IGMP_CLS_SSM;
    }
    return cls;
}

WASM_EXPORT uint32_t igmp_is_multicast(uint32_t group) {
    return (igmp_classify_group(group) & IGMP_CLS_VALID_GROUP) ? 1u : 0u;
}

WASM_EXPORT uint32_t igmp_is_link_local(uint32_t group) {
    return (igmp_classify_group(group) & IGMP_CLS_LINK_LOCAL) ? 1u : 0u;
}

WASM_EXPORT uint32_t igmp_is_ssm(uint32_t group) {
    return (igmp_classify_group(group) & IGMP_CLS_SSM) ? 1u : 0u;
}

/*
 * RFC 1112 Section 6.4:
 * Map IPv4 multicast address (224.0.0.0/4) to Ethernet MAC 01:00:5E:xx:xx:xx
 * using the low 23 bits of the IPv4 address.
 */
WASM_EXPORT uint32_t igmp_group_to_mac(uint32_t group, uint8_t *out_mac) {
    if (out_mac == (uint8_t *)0) {
        return 0u;
    }
    if ((group & 0xF0000000u) != 0xE0000000u) {
        return 0u;
    }
    out_mac[0] = 0x01u;
    out_mac[1] = 0x00u;
    out_mac[2] = 0x5Eu;
    out_mac[3] = (uint8_t)((group >> 16) & 0x7Fu);
    out_mac[4] = (uint8_t)((group >> 8) & 0xFFu);
    out_mac[5] = (uint8_t)(group & 0xFFu);
    return 1u;
}

/* ------------------------------------------------------------------ */
/* IGMPv1/v2 (8B) and IGMPv3 Query (12B+) codec & validator           */
/* ------------------------------------------------------------------ */

static int32_t is_valid_v12_type(uint32_t t) {
    return (t == IGMP_QUERY ||
            t == IGMP_REPORT_V1 ||
            t == IGMP_REPORT_V2 ||
            t == IGMP_LEAVE) ? 1 : 0;
}

WASM_EXPORT int32_t igmp_encode_v12(
    uint8_t *out,
    uint32_t out_len,
    uint32_t type,
    uint32_t max_resp,
    uint32_t group
) {
    uint32_t csum;

    if (out == (uint8_t *)0) {
        return IGMP_ERR_NULL;
    }
    if (out_len < IGMP_MIN_PACKET_SIZE) {
        return IGMP_ERR_LEN;
    }
    if (!is_valid_v12_type(type)) {
        return IGMP_ERR_TYPE;
    }
    if (type == IGMP_QUERY) {
        if (group != 0u && !igmp_is_multicast(group)) {
            return IGMP_ERR_GROUP;
        }
    } else {
        if (!igmp_is_multicast(group)) {
            return IGMP_ERR_GROUP;
        }
    }

    out[0] = (uint8_t)(type & 0xFFu);
    out[1] = (type == IGMP_REPORT_V1) ? 0u : (uint8_t)(max_resp & 0xFFu);
    out[2] = 0u;
    out[3] = 0u;
    write_be32(out + 4, group);

    csum = igmp_checksum(out, IGMP_MIN_PACKET_SIZE);
    write_be16(out + 2, csum);
    return (int32_t)IGMP_MIN_PACKET_SIZE;
}

/*
 * Decode and validate an 8-byte IGMPv1/v2 message.
 * out_fields (4 x uint32_t): [type, max_resp, checksum, group]
 * Returns detected version (1 or 2) or negative IGMP_ERR_*.
 */
WASM_EXPORT int32_t igmp_decode_v12(
    const uint8_t *buf,
    uint32_t len,
    uint32_t *out_fields
) {
    uint32_t type;
    uint32_t max_resp;
    uint32_t csum;
    uint32_t group;

    if (buf == (const uint8_t *)0 || out_fields == (uint32_t *)0) {
        return IGMP_ERR_NULL;
    }
    if (len < IGMP_MIN_PACKET_SIZE) {
        return IGMP_ERR_LEN;
    }
    if (!igmp_verify_checksum(buf, IGMP_MIN_PACKET_SIZE)) {
        return IGMP_ERR_CHECKSUM;
    }

    type = (uint32_t)buf[0];
    max_resp = (uint32_t)buf[1];
    csum = read_be16(buf + 2);
    group = read_be32(buf + 4);

    if (!is_valid_v12_type(type)) {
        return IGMP_ERR_TYPE;
    }
    if (type == IGMP_QUERY) {
        if (group != 0u && !igmp_is_multicast(group)) {
            return IGMP_ERR_GROUP;
        }
    } else {
        if (!igmp_is_multicast(group)) {
            return IGMP_ERR_GROUP;
        }
    }

    out_fields[0] = type;
    out_fields[1] = max_resp;
    out_fields[2] = csum;
    out_fields[3] = group;

    if (type == IGMP_REPORT_V1 || (type == IGMP_QUERY && max_resp == 0u)) {
        return 1;
    }
    return 2;
}

/*
 * Encode an IGMPv3 Membership Query (12 + 4 * num_sources bytes).
 * Matches RFC 3376 Sec. 4.1 and packet.c:SendPacket().
 */
WASM_EXPORT int32_t igmp_encode_v3_query(
    uint8_t *out,
    uint32_t out_len,
    uint32_t max_resp_code,
    uint32_t group,
    uint32_t s_flag,
    uint32_t qrv,
    uint32_t qqic,
    const uint32_t *sources,
    uint32_t num_sources
) {
    uint32_t total_len;
    uint32_t i;
    uint32_t csum;

    if (out == (uint8_t *)0) {
        return IGMP_ERR_NULL;
    }
    if (num_sources > 0u && sources == (const uint32_t *)0) {
        return IGMP_ERR_NULL;
    }
    if (num_sources > ((IGMP_INPUT_PACKET_SZ - IGMP_V3_QUERY_MIN_SIZE) >> 2)) {
        return IGMP_ERR_LEN;
    }
    total_len = IGMP_V3_QUERY_MIN_SIZE + (num_sources << 2);
    if (out_len < total_len) {
        return IGMP_ERR_LEN;
    }
    if (group != 0u && !igmp_is_multicast(group)) {
        return IGMP_ERR_GROUP;
    }

    out[0] = IGMP_QUERY;
    out[1] = (uint8_t)(max_resp_code & 0xFFu);
    out[2] = 0u;
    out[3] = 0u;
    write_be32(out + 4, group);
    out[8] = (uint8_t)(((s_flag ? 1u : 0u) << 3) | (qrv & 0x07u));
    out[9] = (uint8_t)(qqic & 0xFFu);
    write_be16(out + 10, num_sources);

    for (i = 0u; i < num_sources; i++) {
        write_be32(out + 12 + (i << 2), sources[i]);
    }

    csum = igmp_checksum(out, total_len);
    write_be16(out + 2, csum);
    return (int32_t)total_len;
}

/*
 * Decode and validate an IGMPv3 Membership Query.
 * out_fields (8 x uint32_t):
 *   [type, max_resp_code, checksum, group, s_flag, qrv, qqic, num_sources]
 * Copies up to max_sources host-order source IPs into out_sources.
 * Returns num_sources (>= 0) or negative IGMP_ERR_*.
 */
WASM_EXPORT int32_t igmp_decode_v3_query(
    const uint8_t *buf,
    uint32_t len,
    uint32_t *out_fields,
    uint32_t *out_sources,
    uint32_t max_sources
) {
    uint32_t type;
    uint32_t max_resp_code;
    uint32_t csum;
    uint32_t group;
    uint32_t byte8;
    uint32_t s_flag;
    uint32_t qrv;
    uint32_t qqic;
    uint32_t num_sources;
    uint32_t required_len;
    uint32_t copy_count;
    uint32_t i;

    if (buf == (const uint8_t *)0 || out_fields == (uint32_t *)0) {
        return IGMP_ERR_NULL;
    }
    if (len < IGMP_V3_QUERY_MIN_SIZE) {
        return IGMP_ERR_LEN;
    }

    type = (uint32_t)buf[0];
    if (type != IGMP_QUERY) {
        return IGMP_ERR_TYPE;
    }

    num_sources = read_be16(buf + 10);
    if (num_sources > ((IGMP_BUF_SIZE - IGMP_V3_QUERY_MIN_SIZE) >> 2)) {
        return IGMP_ERR_LEN;
    }
    required_len = IGMP_V3_QUERY_MIN_SIZE + (num_sources << 2);
    if (len < required_len) {
        return IGMP_ERR_LEN;
    }
    if (!igmp_verify_checksum(buf, required_len)) {
        return IGMP_ERR_CHECKSUM;
    }

    max_resp_code = (uint32_t)buf[1];
    csum = read_be16(buf + 2);
    group = read_be32(buf + 4);
    byte8 = (uint32_t)buf[8];
    s_flag = (byte8 >> 3) & 0x01u;
    qrv = byte8 & 0x07u;
    qqic = (uint32_t)buf[9];

    if (group != 0u && !igmp_is_multicast(group)) {
        return IGMP_ERR_GROUP;
    }

    out_fields[0] = type;
    out_fields[1] = max_resp_code;
    out_fields[2] = csum;
    out_fields[3] = group;
    out_fields[4] = s_flag;
    out_fields[5] = qrv;
    out_fields[6] = qqic;
    out_fields[7] = num_sources;

    if (out_sources != (uint32_t *)0 && max_sources > 0u) {
        copy_count = (num_sources < max_sources) ? num_sources : max_sources;
        for (i = 0u; i < copy_count; i++) {
            out_sources[i] = read_be32(buf + 12 + (i << 2));
        }
    }
    return (int32_t)num_sources;
}

/*
 * Validate an arbitrary IGMP packet and return its version (1, 2, or 3),
 * or a negative IGMP_ERR_* code.
 */
WASM_EXPORT int32_t igmp_validate_packet(const uint8_t *buf, uint32_t len) {
    uint32_t type;
    uint32_t group;

    if (buf == (const uint8_t *)0) {
        return IGMP_ERR_NULL;
    }
    if (len < IGMP_MIN_PACKET_SIZE) {
        return IGMP_ERR_LEN;
    }

    type = (uint32_t)buf[0];

    if (type == IGMP_QUERY) {
        if (len >= IGMP_V3_QUERY_MIN_SIZE) {
            uint32_t num_sources = read_be16(buf + 10);
            uint32_t req_len;
            if (num_sources > ((IGMP_BUF_SIZE - IGMP_V3_QUERY_MIN_SIZE) >> 2)) {
                return IGMP_ERR_LEN;
            }
            req_len = IGMP_V3_QUERY_MIN_SIZE + (num_sources << 2);
            if (len < req_len) {
                return IGMP_ERR_LEN;
            }
            if (!igmp_verify_checksum(buf, req_len)) {
                return IGMP_ERR_CHECKSUM;
            }
            group = read_be32(buf + 4);
            if (group != 0u && !igmp_is_multicast(group)) {
                return IGMP_ERR_GROUP;
            }
            return 3;
        }
        if (!igmp_verify_checksum(buf, IGMP_MIN_PACKET_SIZE)) {
            return IGMP_ERR_CHECKSUM;
        }
        group = read_be32(buf + 4);
        if (group != 0u && !igmp_is_multicast(group)) {
            return IGMP_ERR_GROUP;
        }
        return (buf[1] == 0u) ? 1 : 2;
    }

    if (type == IGMP_REPORT_V3) {
        if (!igmp_verify_checksum(buf, len)) {
            return IGMP_ERR_CHECKSUM;
        }
        return 3;
    }

    if (!is_valid_v12_type(type)) {
        return IGMP_ERR_TYPE;
    }
    if (!igmp_verify_checksum(buf, IGMP_MIN_PACKET_SIZE)) {
        return IGMP_ERR_CHECKSUM;
    }
    group = read_be32(buf + 4);
    if (!igmp_is_multicast(group)) {
        return IGMP_ERR_GROUP;
    }
    return (type == IGMP_REPORT_V1) ? 1 : 2;
}

/* ------------------------------------------------------------------ */
/* Group membership table & FSM (up to 32 groups)                     */
/* ------------------------------------------------------------------ */

WASM_EXPORT void igmp_table_reset(void) {
    uint32_t i;
    for (i = 0u; i < IGMP_MAX_GROUPS; i++) {
        zero_bytes((uint8_t *)&g_groups[i], (uint32_t)sizeof(igmp_group_entry_t));
    }
    g_group_count = 0u;
}

WASM_EXPORT uint32_t igmp_table_count(void) {
    return g_group_count;
}

WASM_EXPORT int32_t igmp_table_find(uint32_t group) {
    uint32_t i;
    for (i = 0u; i < IGMP_MAX_GROUPS; i++) {
        if (g_groups[i].in_use && g_groups[i].group == group) {
            return (int32_t)i;
        }
    }
    return -1;
}

WASM_EXPORT int32_t igmp_table_join(
    uint32_t group,
    uint32_t version,
    uint32_t timeout_ms
) {
    int32_t idx;
    uint32_t i;
    uint32_t tmo;

    if (!igmp_is_multicast(group)) {
        return IGMP_ERR_GROUP;
    }
    tmo = (timeout_ms == 0u) ? IGMP_DEFAULT_GROUP_TIMEOUT_MS : timeout_ms;

    idx = igmp_table_find(group);
    if (idx < 0) {
        for (i = 0u; i < IGMP_MAX_GROUPS; i++) {
            if (!g_groups[i].in_use) {
                idx = (int32_t)i;
                break;
            }
        }
        if (idx < 0) {
            return IGMP_ERR_TABLE_FULL;
        }
        g_groups[idx].in_use = 1u;
        g_groups[idx].group = group;
        g_groups[idx].v1_host_timer_ms = 0u;
        g_group_count++;
    }

    g_groups[idx].state = IGMP_STATE_IDLE;
    g_groups[idx].timer_ms = tmo;
    g_groups[idx].last_version = (version == 1u) ? 1u : ((version == 3u) ? 3u : 2u);
    if (version == 1u) {
        g_groups[idx].v1_host_timer_ms = IGMP_V1_HOST_PRESENT_MS;
    }
    return idx;
}

/*
 * Process an IGMPv2 Leave (0x17).
 * If a v1 host is still present (v1_host_timer_ms > 0), ignore per RFC 2236.
 * Returns 1 if transitioned to CHECKING, 0 if ignored due to v1 host,
 * or IGMP_ERR_NOT_FOUND if group is absent.
 */
WASM_EXPORT int32_t igmp_table_leave(uint32_t group, uint32_t lmqi_ms) {
    int32_t idx = igmp_table_find(group);
    uint32_t wait_ms;

    if (idx < 0) {
        return IGMP_ERR_NOT_FOUND;
    }
    if (g_groups[idx].v1_host_timer_ms > 0u) {
        return 0;
    }
    wait_ms = (lmqi_ms == 0u) ? (IGMP_DEFAULT_LMQI_MS * IGMP_DEFAULT_LMQC) : lmqi_ms;
    g_groups[idx].state = IGMP_STATE_CHECKING;
    if (g_groups[idx].timer_ms > wait_ms || g_groups[idx].timer_ms == 0u) {
        g_groups[idx].timer_ms = wait_ms;
    }
    return 1;
}

/*
 * Process a General Query (group == 0) or Group-Specific Query.
 * Transitions IDLE -> DELAYING and shortens timer to max_resp_ms if needed.
 * Returns the number of groups affected.
 */
WASM_EXPORT uint32_t igmp_table_query(uint32_t group, uint32_t max_resp_ms) {
    uint32_t i;
    uint32_t affected = 0u;
    uint32_t resp = (max_resp_ms == 0u) ? IGMP_DEFAULT_QUERY_RESP_MS : max_resp_ms;

    for (i = 0u; i < IGMP_MAX_GROUPS; i++) {
        if (!g_groups[i].in_use) {
            continue;
        }
        if (group != 0u && g_groups[i].group != group) {
            continue;
        }
        if (g_groups[i].state == IGMP_STATE_IDLE) {
            g_groups[i].state = IGMP_STATE_DELAYING;
            if (g_groups[i].timer_ms > resp) {
                g_groups[i].timer_ms = resp;
            }
            affected++;
        } else if (g_groups[i].state == IGMP_STATE_DELAYING) {
            if (resp < g_groups[i].timer_ms) {
                g_groups[i].timer_ms = resp;
            }
            affected++;
        }
    }
    return affected;
}

/*
 * Advance all active group timers and v1_host_timer by elapsed_ms.
 * Returns number of groups that expired and transitioned to NON_MEMBER.
 */
WASM_EXPORT uint32_t igmp_table_tick(uint32_t elapsed_ms) {
    uint32_t i;
    uint32_t expired = 0u;

    for (i = 0u; i < IGMP_MAX_GROUPS; i++) {
        if (!g_groups[i].in_use) {
            continue;
        }
        if (g_groups[i].v1_host_timer_ms > 0u) {
            if (elapsed_ms >= g_groups[i].v1_host_timer_ms) {
                g_groups[i].v1_host_timer_ms = 0u;
            } else {
                g_groups[i].v1_host_timer_ms -= elapsed_ms;
            }
        }
        if (elapsed_ms >= g_groups[i].timer_ms) {
            zero_bytes((uint8_t *)&g_groups[i], (uint32_t)sizeof(igmp_group_entry_t));
            if (g_group_count > 0u) {
                g_group_count--;
            }
            expired++;
        } else {
            g_groups[i].timer_ms -= elapsed_ms;
        }
    }
    return expired;
}

WASM_EXPORT uint32_t igmp_table_get_state(uint32_t group) {
    int32_t idx = igmp_table_find(group);
    return (idx < 0) ? IGMP_STATE_NON_MEMBER : g_groups[idx].state;
}

WASM_EXPORT uint32_t igmp_table_get_timer(uint32_t group) {
    int32_t idx = igmp_table_find(group);
    return (idx < 0) ? 0u : g_groups[idx].timer_ms;
}

WASM_EXPORT uint32_t igmp_table_get_v1_timer(uint32_t group) {
    int32_t idx = igmp_table_find(group);
    return (idx < 0) ? 0u : g_groups[idx].v1_host_timer_ms;
}

WASM_EXPORT uint32_t igmp_table_get_group(uint32_t idx) {
    if (idx >= IGMP_MAX_GROUPS || !g_groups[idx].in_use) {
        return 0u;
    }
    return g_groups[idx].group;
}

WASM_EXPORT uint32_t igmp_table_get_entry_state(uint32_t idx) {
    if (idx >= IGMP_MAX_GROUPS || !g_groups[idx].in_use) {
        return IGMP_STATE_NON_MEMBER;
    }
    return g_groups[idx].state;
}
