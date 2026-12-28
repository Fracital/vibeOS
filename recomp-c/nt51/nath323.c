/*
 * nt51-nath323.c - Windows XP SP1 H.323 NAT proxy subsystem (h323ics / nath323)
 * Freestanding C->WASM port of core CRV allocation, Q.931 header/IE parsing
 * and classification, CALL_BRIDGE state machine and NAT address/port
 * translation table, and BER tag/length helpers.
 *
 * Source references (NT 5.1 XPSP1, net/rras/ip/nath323/):
 *   crv.h, crv.cpp         - TOTAL_CRVS, CRV_BIT_MAP_SIZE, CALL_REF_FLAG,
 *                            MAX_CALL_REF_RAND_GEN, AllocCallRefVal,
 *                            DeallocCallRefVal, LinearBitMapSearch
 *   q931defs.h             - Q931_PROTOCOL_DISCRIMINATOR, Q931_TSAP_IP_TCP,
 *                            Q931_MESSAGE_TYPE, Q931_IE_IDENTIFIER,
 *                            Q931_UUIE_TYPE
 *   q931msg.h, q931msg.cpp - Q.931 header and IE decode/encode layout
 *   q931info.h             - Q931_SOURCE_STATE, Q931_DEST_STATE, CRV flag rules
 *   cbridge.h              - CALL_BRIDGE::STATE (NONE/CONNECTED/TERMINATED)
 *   dstq931.cpp            - DEST_Q931_INFO state transitions and timer setup
 *   srcq931.cpp            - SOURCE_Q931_INFO state transitions
 *   h225pp.h               - H323_UU_PDU_h323_message_body choice constants
 *   timerval.h             - Q931_POST_SETUP/CALL_PROC/ALERTING timers
 *   ber.h, berdump.c       - BER class/form/tag constants and length decoder
 *
 * All exported parameters use uint32_t to avoid wasm signext i8 issues.
 * Zero libc imports: no memcpy/memset/64-bit arithmetic/large stack locals.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 nath323 constants                                           */
/* ------------------------------------------------------------------ */

/* crv.h / crv.cpp */
#define MAX_CALL_REF_RAND_GEN          4u
#define TOTAL_CRVS                     0x8000u
#define CRV_BIT_MAP_SIZE               (TOTAL_CRVS / 8u)
#define CALL_REF_FLAG                  0x8000u
#define CALL_REF_MASK                  0x7FFFu

/* q931defs.h */
#define Q931_PROTOCOL_DISCRIMINATOR    0x08u
#define Q931_TSAP_IP_TCP               1720u
#define Q931_TSAP_IP_TCP_SECURE        1300u

/* Q931_MESSAGE_TYPE (q931defs.h) */
#define Q931_MSG_ALERTING              0x01u
#define Q931_MSG_CALL_PROCEEDING       0x02u
#define Q931_MSG_PROGRESS              0x03u
#define Q931_MSG_SETUP                 0x05u
#define Q931_MSG_CONNECT               0x07u
#define Q931_MSG_SETUP_ACK             0x0Eu
#define Q931_MSG_CONNECT_ACK           0x0Fu
#define Q931_MSG_FACILITY              0x1Cu
#define Q931_MSG_USER_INFORMATION      0x20u
#define Q931_MSG_SUSPEND_REJECT        0x21u
#define Q931_MSG_RESUME_REJECT         0x22u
#define Q931_MSG_SUSPEND               0x25u
#define Q931_MSG_RESUME                0x26u
#define Q931_MSG_SUSPEND_ACK           0x2Du
#define Q931_MSG_RESUME_ACK            0x2Eu
#define Q931_MSG_DISCONNECT            0x45u
#define Q931_MSG_RESTART               0x46u
#define Q931_MSG_RELEASE               0x4Du
#define Q931_MSG_RESTART_ACK           0x4Eu
#define Q931_MSG_RELEASE_COMPLETE      0x5Au
#define Q931_MSG_SEGMENT               0x60u
#define Q931_MSG_NOTIFY                0x6Eu
#define Q931_MSG_STATUS_ENQUIRY        0x75u
#define Q931_MSG_CONGESTION_CONTROL    0x79u
#define Q931_MSG_INFORMATION           0x7Bu
#define Q931_MSG_STATUS                0x7Du

/* Q.931 message phases (derived from Q931_MESSAGE_TYPE in q931defs.h) */
#define Q931_PHASE_UNKNOWN             0u
#define Q931_PHASE_ESTABLISHMENT       1u
#define Q931_PHASE_INFORMATION         2u
#define Q931_PHASE_CLEARING            3u
#define Q931_PHASE_MISC                4u

/* Q931_IE_IDENTIFIER (q931defs.h) */
#define Q931_IE_SEGMENTED_MESSAGE      0x00u
#define Q931_IE_BEARER_CAPABILITY      0x04u
#define Q931_IE_CAUSE                  0x08u
#define Q931_IE_CALL_IDENTITY          0x10u
#define Q931_IE_CALL_STATE             0x14u
#define Q931_IE_DISPLAY                0x28u
#define Q931_IE_CALLING_PARTY_NUMBER   0x6Au
#define Q931_IE_CALLED_PARTY_NUMBER    0x70u
#define Q931_IE_USER_TO_USER           0x7Eu
#define Q931_IE_SINGLE_OCTET_MASK      0x80u

/* H323_UU_PDU_h323_message_body choices (h225pp.h) */
#define H225_CHOICE_NONE               0u
#define H225_SETUP_CHOSEN              1u
#define H225_CALL_PROCEEDING_CHOSEN    2u
#define H225_CONNECT_CHOSEN            3u
#define H225_ALERTING_CHOSEN           4u
#define H225_INFORMATION_CHOSEN        5u
#define H225_RELEASE_COMPLETE_CHOSEN   6u
#define H225_FACILITY_CHOSEN           7u
#define H225_PROGRESS_CHOSEN           8u
#define H225_EMPTY_CHOSEN              9u

/* CALL_BRIDGE::STATE (cbridge.h) */
#define BRIDGE_STATE_NONE              0u
#define BRIDGE_STATE_CONNECTED         1u
#define BRIDGE_STATE_TERMINATED        2u

/* Q931_SOURCE_STATE (q931info.h) */
#define Q931_SRC_NOT_INIT              0u
#define Q931_SRC_INIT                  1u
#define Q931_SRC_CON_ESTD              2u
#define Q931_SRC_SETUP_RCVD            3u
#define Q931_SRC_REL_COMP_RCVD         4u

/* Q931_DEST_STATE (q931info.h) */
#define Q931_DST_NOT_INIT              0u
#define Q931_DST_INIT                  1u
#define Q931_DST_CON_ESTD              2u
#define Q931_DST_CALL_PROC_RCVD        3u
#define Q931_DST_ALERTING_RCVD         4u
#define Q931_DST_CONNECT_RCVD          5u
#define Q931_DST_REL_COMP_RCVD         6u

/* Timer values in milliseconds (timerval.h, non-DBG build) */
#define Q931_POST_SETUP_TIMER_VALUE    60000u
#define Q931_POST_CALL_PROC_TIMER_VALUE 600000u
#define Q931_POST_ALERTING_TIMER_VALUE 600000u
#define LC_POST_OPEN_TIMER_VALUE       600000u
#define LC_POST_CLOSE_TIMER_VALUE      600000u

/* BER constants (ber.h) */
#define BER_UNIVERSAL                  0x00u
#define BER_APPLICATION                0x40u
#define BER_CONTEXT_SPECIFIC           0x80u
#define BER_PRIVATE                    0xC0u
#define BER_CLASS_MASK                 0xC0u
#define BER_PRIMITIVE                  0x00u
#define BER_CONSTRUCTED                0x20u
#define BER_TAG_NUMBER_MASK            0x1Fu
#define BER_LEN_INDEFINITE             0xFFFFFFFFu

#define BER_BOOL                       1u
#define BER_INTEGER                    2u
#define BER_BIT_STRING                 3u
#define BER_OCTET_STRING               4u
#define BER_NULL                       5u
#define BER_OBJECT_ID                  6u
#define BER_SEQUENCE                   16u
#define BER_SET                        17u

/* Status codes */
#define NATH323_OK                     0u
#define NATH323_ERR_INVALID_ARG        1u
#define NATH323_ERR_SHORT_BUF          2u
#define NATH323_ERR_BAD_PROTO          3u
#define NATH323_ERR_BAD_STATE          4u
#define NATH323_ERR_TABLE_FULL         5u
#define NATH323_ERR_NOT_FOUND          6u
#define NATH323_ERR_OVERFLOW           7u

/* Table and scratch buffer sizes */
#define MAX_CALL_BRIDGES               64u
#define NATH323_BUF_SIZE               4096u
#define NATH323_RESULT_SIZE            128u

/* Stat indices */
#define STAT_CRV_ALLOCS                0u
#define STAT_CRV_DEALLOCS              1u
#define STAT_CRV_LINEAR_FALLBACKS      2u
#define STAT_CRV_FAILURES              3u
#define STAT_Q931_PARSED               4u
#define STAT_Q931_ERRORS               5u
#define STAT_BRIDGES_CREATED           6u
#define STAT_BRIDGES_DESTROYED         7u
#define STAT_BRIDGES_ACTIVE            8u
#define STAT_SRC_PDUS                  9u
#define STAT_DST_PDUS                  10u
#define STAT_BER_PARSED                11u
#define STAT_BER_ERRORS                12u
#define STAT_TRANSLATIONS              13u
#define STAT_COUNT                     14u

/* ------------------------------------------------------------------ */
/* Data structures (all static storage)                               */
/* ------------------------------------------------------------------ */

typedef struct {
    uint32_t in_use;
    uint32_t bridge_state;
    uint32_t src_q931_state;
    uint32_t dst_q931_state;
    uint32_t src_crv;
    uint32_t dst_crv;
    uint32_t src_addr;
    uint32_t src_port;
    uint32_t src_iface_addr;
    uint32_t dst_addr;
    uint32_t dst_port;
    uint32_t dst_iface_addr;
    uint32_t h245_callee_addr;
    uint32_t h245_callee_port;
    uint32_t timer_ms;
    uint32_t src_pdu_count;
    uint32_t dst_pdu_count;
} call_bridge_t;

static uint8_t g_crv_bitmap[CRV_BIT_MAP_SIZE];
static uint32_t g_num_allocated_crvs;
static uint32_t g_rng_state;

static call_bridge_t g_bridges[MAX_CALL_BRIDGES];
static uint32_t g_stats[STAT_COUNT];

static uint8_t g_buf[NATH323_BUF_SIZE];
static uint8_t g_result[NATH323_RESULT_SIZE];

/* ------------------------------------------------------------------ */
/* Freestanding helpers (no libc imports)                             */
/* ------------------------------------------------------------------ */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static uint32_t read_u16_be(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static void write_u16_be(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

/* Deterministic 32-bit LCG (avoids 64-bit math / __multi3). */
static uint32_t next_rand_crv(void) {
    g_rng_state = g_rng_state * 1103515245u + 12345u;
    return (g_rng_state >> 16) & CALL_REF_MASK;
}

static uint32_t crv_is_bit_on(uint32_t byte_idx, uint32_t bit_idx) {
    return (uint32_t)((g_crv_bitmap[byte_idx] & (uint8_t)(1u << bit_idx)) != 0u);
}

static void crv_set_bit(uint32_t byte_idx, uint32_t bit_idx, uint32_t on) {
    uint8_t mask = (uint8_t)(1u << bit_idx);
    if (on != 0u) {
        g_crv_bitmap[byte_idx] = (uint8_t)(g_crv_bitmap[byte_idx] | mask);
    } else {
        g_crv_bitmap[byte_idx] = (uint8_t)(g_crv_bitmap[byte_idx] & (uint8_t)(~mask));
    }
}

static void clear_bridge_entry(call_bridge_t *b) {
    uint8_t *p = (uint8_t *)b;
    uint32_t i;
    for (i = 0u; i < (uint32_t)sizeof(call_bridge_t); i++) {
        p[i] = 0u;
    }
}

/* ------------------------------------------------------------------ */
/* Scratch buffer and global control exports                          */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t nath323_get_buf_ptr(void) {
    return (uint32_t)g_buf;
}

WASM_EXPORT uint32_t nath323_get_buf_size(void) {
    return NATH323_BUF_SIZE;
}

WASM_EXPORT uint32_t nath323_get_result_ptr(void) {
    return (uint32_t)g_result;
}

WASM_EXPORT uint32_t nath323_get_result_size(void) {
    return NATH323_RESULT_SIZE;
}

WASM_EXPORT uint32_t nath323_get_stat(uint32_t idx) {
    if (idx >= STAT_COUNT) {
        return 0u;
    }
    return g_stats[idx];
}

WASM_EXPORT uint32_t nath323_get_const(uint32_t which) {
    switch (which) {
    case 0u: return TOTAL_CRVS;
    case 1u: return CRV_BIT_MAP_SIZE;
    case 2u: return CALL_REF_FLAG;
    case 3u: return Q931_PROTOCOL_DISCRIMINATOR;
    case 4u: return Q931_TSAP_IP_TCP;
    case 5u: return Q931_TSAP_IP_TCP_SECURE;
    case 6u: return Q931_POST_SETUP_TIMER_VALUE;
    case 7u: return Q931_POST_CALL_PROC_TIMER_VALUE;
    case 8u: return Q931_POST_ALERTING_TIMER_VALUE;
    case 9u: return LC_POST_OPEN_TIMER_VALUE;
    case 10u: return LC_POST_CLOSE_TIMER_VALUE;
    case 11u: return MAX_CALL_BRIDGES;
    default: return 0u;
    }
}

/* ------------------------------------------------------------------ */
/* CRV allocator (crv.h / crv.cpp)                                    */
/* ------------------------------------------------------------------ */

WASM_EXPORT void nath323_crv_init(uint32_t seed) {
    zero_bytes(g_crv_bitmap, CRV_BIT_MAP_SIZE);
    /*
     * crv.cpp InitCrvAllocator reserves CRV 0 so it is never allocated.
     * The original sets g_CRVBitMap[0] = 0x80; we also guard CRV 0 in
     * both alloc and dealloc so bit 0 is never handed out either.
     */
    g_crv_bitmap[0] = 0x01u;
    g_num_allocated_crvs = 1u;
    g_rng_state = (seed != 0u) ? seed : 0x5A323931u;
}

WASM_EXPORT void nath323_crv_set_seed(uint32_t seed) {
    g_rng_state = (seed != 0u) ? seed : 0x5A323931u;
}

WASM_EXPORT uint32_t nath323_crv_count(void) {
    /* Exclude reserved CRV 0 from reported active count. */
    return (g_num_allocated_crvs > 0u) ? (g_num_allocated_crvs - 1u) : 0u;
}

WASM_EXPORT uint32_t nath323_crv_is_allocated(uint32_t crv) {
    uint32_t v = crv & CALL_REF_MASK;
    if (v == 0u) {
        return 1u;
    }
    return crv_is_bit_on(v >> 3, v & 7u);
}

/* Mirrors LinearBitMapSearch in crv.cpp. Returns 0 on exhaustion. */
WASM_EXPORT uint32_t nath323_crv_alloc_linear(void) {
    uint32_t i;
    uint32_t j;
    if (g_num_allocated_crvs >= TOTAL_CRVS) {
        g_stats[STAT_CRV_FAILURES]++;
        return 0u;
    }
    for (i = 0u; i < CRV_BIT_MAP_SIZE; i++) {
        if (g_crv_bitmap[i] == 0xFFu) {
            continue;
        }
        for (j = 0u; j < 8u; j++) {
            uint32_t candidate = (i << 3) | j;
            if (candidate == 0u) {
                continue;
            }
            if (crv_is_bit_on(i, j) == 0u) {
                crv_set_bit(i, j, 1u);
                g_num_allocated_crvs++;
                g_stats[STAT_CRV_ALLOCS]++;
                return candidate;
            }
        }
    }
    g_stats[STAT_CRV_FAILURES]++;
    return 0u;
}

/*
 * Mirrors AllocCallRefVal in crv.cpp: up to MAX_CALL_REF_RAND_GEN (4)
 * random probes scanning the selected byte, then LinearBitMapSearch fallback.
 */
WASM_EXPORT uint32_t nath323_crv_alloc(void) {
    uint32_t attempt;
    uint32_t j;
    if (g_num_allocated_crvs >= TOTAL_CRVS) {
        g_stats[STAT_CRV_FAILURES]++;
        return 0u;
    }
    for (attempt = 0u; attempt < MAX_CALL_REF_RAND_GEN; attempt++) {
        uint32_t new_crv = next_rand_crv();
        uint32_t byte_num = new_crv >> 3;
        for (j = 0u; j < 8u; j++) {
            uint32_t candidate = (byte_num << 3) | j;
            if (candidate == 0u) {
                continue;
            }
            if (crv_is_bit_on(byte_num, j) == 0u) {
                crv_set_bit(byte_num, j, 1u);
                g_num_allocated_crvs++;
                g_stats[STAT_CRV_ALLOCS]++;
                return candidate;
            }
        }
    }
    g_stats[STAT_CRV_LINEAR_FALLBACKS]++;
    return nath323_crv_alloc_linear();
}

/* Mirrors DeallocCallRefVal in crv.cpp. Returns 1 if freed, 0 otherwise. */
WASM_EXPORT uint32_t nath323_crv_dealloc(uint32_t crv) {
    uint32_t v = crv & CALL_REF_MASK;
    uint32_t byte_num;
    uint32_t bit_num;
    if (v == 0u) {
        return 0u;
    }
    byte_num = v >> 3;
    bit_num = v & 7u;
    if (crv_is_bit_on(byte_num, bit_num) != 0u) {
        crv_set_bit(byte_num, bit_num, 0u);
        if (g_num_allocated_crvs > 0u) {
            g_num_allocated_crvs--;
        }
        g_stats[STAT_CRV_DEALLOCS]++;
        return 1u;
    }
    return 0u;
}

/* ------------------------------------------------------------------ */
/* Q.931 header/message classifier and IE walker (q931defs.h/msg.cpp) */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t nath323_q931_classify_phase(uint32_t msg_type) {
    switch (msg_type & 0x7Fu) {
    case Q931_MSG_ALERTING:
    case Q931_MSG_CALL_PROCEEDING:
    case Q931_MSG_PROGRESS:
    case Q931_MSG_SETUP:
    case Q931_MSG_CONNECT:
    case Q931_MSG_SETUP_ACK:
    case Q931_MSG_CONNECT_ACK:
    case Q931_MSG_FACILITY:
        return Q931_PHASE_ESTABLISHMENT;
    case Q931_MSG_USER_INFORMATION:
    case Q931_MSG_SUSPEND_REJECT:
    case Q931_MSG_RESUME_REJECT:
    case Q931_MSG_SUSPEND:
    case Q931_MSG_RESUME:
    case Q931_MSG_SUSPEND_ACK:
    case Q931_MSG_RESUME_ACK:
        return Q931_PHASE_INFORMATION;
    case Q931_MSG_DISCONNECT:
    case Q931_MSG_RESTART:
    case Q931_MSG_RELEASE:
    case Q931_MSG_RESTART_ACK:
    case Q931_MSG_RELEASE_COMPLETE:
        return Q931_PHASE_CLEARING;
    case Q931_MSG_SEGMENT:
    case Q931_MSG_NOTIFY:
    case Q931_MSG_STATUS_ENQUIRY:
    case Q931_MSG_CONGESTION_CONTROL:
    case Q931_MSG_INFORMATION:
    case Q931_MSG_STATUS:
        return Q931_PHASE_MISC;
    default:
        return Q931_PHASE_UNKNOWN;
    }
}

/* Maps Q931_MESSAGE_TYPE (q931defs.h) to h225pp.h message body choice. */
WASM_EXPORT uint32_t nath323_q931_to_h225_choice(uint32_t msg_type) {
    switch (msg_type & 0x7Fu) {
    case Q931_MSG_SETUP:            return H225_SETUP_CHOSEN;
    case Q931_MSG_CALL_PROCEEDING:  return H225_CALL_PROCEEDING_CHOSEN;
    case Q931_MSG_CONNECT:          return H225_CONNECT_CHOSEN;
    case Q931_MSG_ALERTING:         return H225_ALERTING_CHOSEN;
    case Q931_MSG_INFORMATION:      return H225_INFORMATION_CHOSEN;
    case Q931_MSG_RELEASE_COMPLETE: return H225_RELEASE_COMPLETE_CHOSEN;
    case Q931_MSG_FACILITY:         return H225_FACILITY_CHOSEN;
    case Q931_MSG_PROGRESS:         return H225_PROGRESS_CHOSEN;
    case Q931_MSG_NOTIFY:
    case Q931_MSG_STATUS:
    case Q931_MSG_STATUS_ENQUIRY:   return H225_EMPTY_CHOSEN;
    default:                        return H225_CHOICE_NONE;
    }
}

/*
 * Parses Q.931 header in g_buf[offset .. offset + len).
 * Writes 6 uint32_t fields (24 bytes, little-endian) to g_result:
 *   [0] crv_len (1 or 2)
 *   [1] crv_value (including CALL_REF_FLAG in bit 15 if set)
 *   [2] crv_flag (0 = originator, 1 = destination)
 *   [3] msg_type (7-bit Q931_MESSAGE_TYPE)
 *   [4] phase (Q931_PHASE_*)
 *   [5] ie_offset (offset from buffer start to first IE)
 * Also returns h225 choice in g_result[24..27] and header_len in [28..31].
 */
WASM_EXPORT uint32_t nath323_q931_parse_header(uint32_t offset, uint32_t len) {
    uint32_t crv_len;
    uint32_t crv_val;
    uint32_t crv_flag;
    uint32_t msg_type;
    uint32_t hdr_len;
    const uint8_t *p;

    if (offset > NATH323_BUF_SIZE || len > (NATH323_BUF_SIZE - offset)) {
        g_stats[STAT_Q931_ERRORS]++;
        return NATH323_ERR_INVALID_ARG;
    }
    if (len < 4u) {
        g_stats[STAT_Q931_ERRORS]++;
        return NATH323_ERR_SHORT_BUF;
    }
    p = g_buf + offset;
    if (p[0] != Q931_PROTOCOL_DISCRIMINATOR) {
        g_stats[STAT_Q931_ERRORS]++;
        return NATH323_ERR_BAD_PROTO;
    }
    crv_len = (uint32_t)(p[1] & 0x0Fu);
    if (crv_len != 1u && crv_len != 2u) {
        g_stats[STAT_Q931_ERRORS]++;
        return NATH323_ERR_BAD_PROTO;
    }
    hdr_len = 2u + crv_len + 1u;
    if (len < hdr_len) {
        g_stats[STAT_Q931_ERRORS]++;
        return NATH323_ERR_SHORT_BUF;
    }
    if (crv_len == 1u) {
        crv_flag = (uint32_t)((p[2] & 0x80u) != 0u);
        crv_val = (uint32_t)(p[2] & 0x7Fu);
        if (crv_flag != 0u) {
            crv_val |= CALL_REF_FLAG;
        }
    } else {
        crv_val = read_u16_be(p + 2);
        crv_flag = (uint32_t)((crv_val & CALL_REF_FLAG) != 0u);
    }
    msg_type = (uint32_t)(p[2u + crv_len] & 0x7Fu);

    write_u32_le(g_result + 0u, crv_len);
    write_u32_le(g_result + 4u, crv_val);
    write_u32_le(g_result + 8u, crv_flag);
    write_u32_le(g_result + 12u, msg_type);
    write_u32_le(g_result + 16u, nath323_q931_classify_phase(msg_type));
    write_u32_le(g_result + 20u, offset + hdr_len);
    write_u32_le(g_result + 24u, nath323_q931_to_h225_choice(msg_type));
    write_u32_le(g_result + 28u, hdr_len);
    g_stats[STAT_Q931_PARSED]++;
    return NATH323_OK;
}

/*
 * Encodes a 2-byte-CRV Q.931 header into g_buf[offset..offset+5).
 * Returns header length (5) on success, or 0 on bounds error.
 */
WASM_EXPORT uint32_t nath323_q931_build_header(
    uint32_t offset,
    uint32_t crv_with_flag,
    uint32_t msg_type
) {
    uint8_t *p;
    if (offset > NATH323_BUF_SIZE || (NATH323_BUF_SIZE - offset) < 5u) {
        return 0u;
    }
    p = g_buf + offset;
    p[0] = Q931_PROTOCOL_DISCRIMINATOR;
    p[1] = 2u;
    write_u16_be(p + 2, crv_with_flag & 0xFFFFu);
    p[4] = (uint8_t)(msg_type & 0x7Fu);
    return 5u;
}

/*
 * Walks IEs in g_buf[ie_offset .. ie_offset + ie_len) searching for target_ie.
 * Single-octet IEs have bit 7 set (0x80). Variable-length IEs use:
 *   Q931_IE_USER_TO_USER (0x7E): 2-byte big-endian length.
 *   All others: 1-byte length.
 * On match writes [data_offset, data_len, ie_id] to g_result[0..11] and returns OK.
 */
WASM_EXPORT uint32_t nath323_q931_find_ie(
    uint32_t ie_offset,
    uint32_t ie_len,
    uint32_t target_ie
) {
    uint32_t pos = ie_offset;
    uint32_t end;
    if (ie_offset > NATH323_BUF_SIZE || ie_len > (NATH323_BUF_SIZE - ie_offset)) {
        return NATH323_ERR_INVALID_ARG;
    }
    end = ie_offset + ie_len;
    while (pos < end) {
        uint32_t id = (uint32_t)g_buf[pos];
        if ((id & Q931_IE_SINGLE_OCTET_MASK) != 0u) {
            if (id == (target_ie & 0xFFu)) {
                write_u32_le(g_result + 0u, pos);
                write_u32_le(g_result + 4u, 0u);
                write_u32_le(g_result + 8u, id);
                return NATH323_OK;
            }
            pos += 1u;
        } else if (id == Q931_IE_USER_TO_USER) {
            uint32_t vlen;
            if ((end - pos) < 3u) {
                return NATH323_ERR_SHORT_BUF;
            }
            vlen = read_u16_be(g_buf + pos + 1u);
            if ((end - (pos + 3u)) < vlen) {
                return NATH323_ERR_SHORT_BUF;
            }
            if (id == (target_ie & 0xFFu)) {
                write_u32_le(g_result + 0u, pos + 3u);
                write_u32_le(g_result + 4u, vlen);
                write_u32_le(g_result + 8u, id);
                return NATH323_OK;
            }
            pos += 3u + vlen;
        } else {
            uint32_t vlen;
            if ((end - pos) < 2u) {
                return NATH323_ERR_SHORT_BUF;
            }
            vlen = (uint32_t)g_buf[pos + 1u];
            if ((end - (pos + 2u)) < vlen) {
                return NATH323_ERR_SHORT_BUF;
            }
            if (id == (target_ie & 0xFFu)) {
                write_u32_le(g_result + 0u, pos + 2u);
                write_u32_le(g_result + 4u, vlen);
                write_u32_le(g_result + 8u, id);
                return NATH323_OK;
            }
            pos += 2u + vlen;
        }
    }
    return NATH323_ERR_NOT_FOUND;
}

/* ------------------------------------------------------------------ */
/* CALL_BRIDGE state machine & NAT table (cbridge.h, dstq931.cpp)     */
/* ------------------------------------------------------------------ */

static void recompute_active_bridges(void) {
    uint32_t i;
    uint32_t active = 0u;
    for (i = 0u; i < MAX_CALL_BRIDGES; i++) {
        if (g_bridges[i].in_use != 0u) {
            active++;
        }
    }
    g_stats[STAT_BRIDGES_ACTIVE] = active;
}

/*
 * Creates a CALL_BRIDGE entry and allocates a CRV pair:
 *   src_crv carries CALL_REF_FLAG (sent by proxy to source, per q931info.h)
 *   dst_crv has CALL_REF_FLAG cleared (sent by proxy to destination)
 * Returns bridge index (0..MAX_CALL_BRIDGES-1), or 0xFFFFFFFF on failure.
 */
WASM_EXPORT uint32_t nath323_bridge_create(
    uint32_t src_addr,
    uint32_t src_port,
    uint32_t src_iface_addr,
    uint32_t dst_addr,
    uint32_t dst_port,
    uint32_t dst_iface_addr
) {
    uint32_t i;
    uint32_t crv;
    call_bridge_t *b;

    for (i = 0u; i < MAX_CALL_BRIDGES; i++) {
        if (g_bridges[i].in_use == 0u) {
            break;
        }
    }
    if (i >= MAX_CALL_BRIDGES) {
        return 0xFFFFFFFFu;
    }
    crv = nath323_crv_alloc();
    if (crv == 0u) {
        return 0xFFFFFFFFu;
    }
    b = &g_bridges[i];
    clear_bridge_entry(b);
    b->in_use = 1u;
    b->bridge_state = BRIDGE_STATE_CONNECTED;
    b->src_q931_state = Q931_SRC_CON_ESTD;
    b->dst_q931_state = Q931_DST_INIT;
    b->src_crv = crv | CALL_REF_FLAG;
    b->dst_crv = crv;
    b->src_addr = src_addr;
    b->src_port = src_port & 0xFFFFu;
    b->src_iface_addr = src_iface_addr;
    b->dst_addr = dst_addr;
    b->dst_port = dst_port & 0xFFFFu;
    b->dst_iface_addr = dst_iface_addr;
    b->timer_ms = Q931_POST_SETUP_TIMER_VALUE;

    g_stats[STAT_BRIDGES_CREATED]++;
    recompute_active_bridges();
    return i;
}

WASM_EXPORT uint32_t nath323_bridge_destroy(uint32_t idx) {
    call_bridge_t *b;
    if (idx >= MAX_CALL_BRIDGES) {
        return NATH323_ERR_INVALID_ARG;
    }
    b = &g_bridges[idx];
    if (b->in_use == 0u) {
        return NATH323_ERR_NOT_FOUND;
    }
    if (b->dst_crv != 0u) {
        (void)nath323_crv_dealloc(b->dst_crv);
    }
    clear_bridge_entry(b);
    g_stats[STAT_BRIDGES_DESTROYED]++;
    recompute_active_bridges();
    return NATH323_OK;
}

WASM_EXPORT uint32_t nath323_bridge_find_by_src(uint32_t src_addr, uint32_t src_port) {
    uint32_t i;
    uint32_t port = src_port & 0xFFFFu;
    for (i = 0u; i < MAX_CALL_BRIDGES; i++) {
        if (g_bridges[i].in_use != 0u &&
            g_bridges[i].src_addr == src_addr &&
            g_bridges[i].src_port == port) {
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t nath323_bridge_find_by_dst_crv(uint32_t crv) {
    uint32_t i;
    uint32_t v = crv & CALL_REF_MASK;
    for (i = 0u; i < MAX_CALL_BRIDGES; i++) {
        if (g_bridges[i].in_use != 0u &&
            (g_bridges[i].dst_crv & CALL_REF_MASK) == v) {
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t nath323_bridge_set_h245_callee(
    uint32_t idx,
    uint32_t h245_addr,
    uint32_t h245_port
) {
    if (idx >= MAX_CALL_BRIDGES || g_bridges[idx].in_use == 0u) {
        return NATH323_ERR_NOT_FOUND;
    }
    g_bridges[idx].h245_callee_addr = h245_addr;
    g_bridges[idx].h245_callee_port = h245_port & 0xFFFFu;
    return NATH323_OK;
}

/*
 * Source Q.931 state transition (mirrors srcq931.cpp ReceiveCallback).
 * Accepts H225_*_CHOSEN choice value.
 */
WASM_EXPORT uint32_t nath323_bridge_step_src_pdu(uint32_t idx, uint32_t h225_choice) {
    call_bridge_t *b;
    if (idx >= MAX_CALL_BRIDGES || g_bridges[idx].in_use == 0u) {
        return NATH323_ERR_NOT_FOUND;
    }
    b = &g_bridges[idx];
    if (b->bridge_state == BRIDGE_STATE_TERMINATED) {
        return NATH323_ERR_BAD_STATE;
    }
    b->src_pdu_count++;
    g_stats[STAT_SRC_PDUS]++;

    if (h225_choice == H225_RELEASE_COMPLETE_CHOSEN) {
        b->src_q931_state = Q931_SRC_REL_COMP_RCVD;
        b->bridge_state = BRIDGE_STATE_TERMINATED;
        b->timer_ms = 0u;
        return NATH323_OK;
    }

    switch (b->src_q931_state) {
    case Q931_SRC_CON_ESTD:
        if (h225_choice == H225_SETUP_CHOSEN) {
            b->src_q931_state = Q931_SRC_SETUP_RCVD;
            b->dst_q931_state = Q931_DST_CON_ESTD;
            b->timer_ms = Q931_POST_SETUP_TIMER_VALUE;
            return NATH323_OK;
        }
        return NATH323_ERR_BAD_STATE;
    case Q931_SRC_SETUP_RCVD:
        /* Forwarded to destination side without state change. */
        return NATH323_OK;
    default:
        return NATH323_ERR_BAD_STATE;
    }
}

/*
 * Destination Q.931 state transition (mirrors dstq931.cpp ReceiveCallback).
 * Accepts H225_*_CHOSEN choice value.
 */
WASM_EXPORT uint32_t nath323_bridge_step_dst_pdu(uint32_t idx, uint32_t h225_choice) {
    call_bridge_t *b;
    if (idx >= MAX_CALL_BRIDGES || g_bridges[idx].in_use == 0u) {
        return NATH323_ERR_NOT_FOUND;
    }
    b = &g_bridges[idx];
    if (b->bridge_state == BRIDGE_STATE_TERMINATED) {
        return NATH323_ERR_BAD_STATE;
    }
    b->dst_pdu_count++;
    g_stats[STAT_DST_PDUS]++;

    if (h225_choice == H225_RELEASE_COMPLETE_CHOSEN) {
        b->dst_q931_state = Q931_DST_REL_COMP_RCVD;
        b->bridge_state = BRIDGE_STATE_TERMINATED;
        b->timer_ms = 0u;
        return NATH323_OK;
    }

    switch (b->dst_q931_state) {
    case Q931_DST_CON_ESTD:
        if (h225_choice == H225_CALL_PROCEEDING_CHOSEN) {
            b->dst_q931_state = Q931_DST_CALL_PROC_RCVD;
            b->timer_ms = Q931_POST_CALL_PROC_TIMER_VALUE;
            return NATH323_OK;
        }
        if (h225_choice == H225_ALERTING_CHOSEN) {
            b->dst_q931_state = Q931_DST_ALERTING_RCVD;
            b->timer_ms = Q931_POST_ALERTING_TIMER_VALUE;
            return NATH323_OK;
        }
        if (h225_choice == H225_CONNECT_CHOSEN) {
            b->dst_q931_state = Q931_DST_CONNECT_RCVD;
            b->timer_ms = 0u;
            return NATH323_OK;
        }
        return NATH323_OK;
    case Q931_DST_CALL_PROC_RCVD:
        if (h225_choice == H225_ALERTING_CHOSEN) {
            b->dst_q931_state = Q931_DST_ALERTING_RCVD;
            b->timer_ms = Q931_POST_ALERTING_TIMER_VALUE;
            return NATH323_OK;
        }
        if (h225_choice == H225_CONNECT_CHOSEN) {
            b->dst_q931_state = Q931_DST_CONNECT_RCVD;
            b->timer_ms = 0u;
            return NATH323_OK;
        }
        return NATH323_OK;
    case Q931_DST_ALERTING_RCVD:
        if (h225_choice == H225_CONNECT_CHOSEN) {
            b->dst_q931_state = Q931_DST_CONNECT_RCVD;
            b->timer_ms = 0u;
            return NATH323_OK;
        }
        return NATH323_OK;
    case Q931_DST_CONNECT_RCVD:
        return NATH323_OK;
    default:
        return NATH323_ERR_BAD_STATE;
    }
}

/*
 * Writes NAT translation tuple for source->dest into g_result[0..19]:
 *   [0] new_src_addr (dst_iface_addr)
 *   [1] new_dst_addr (dst_addr)
 *   [2] new_dst_port (dst_port)
 *   [3] out_crv (dst_crv, flag cleared)
 *   [4] bridge_state
 */
WASM_EXPORT uint32_t nath323_bridge_translate_src_to_dst(uint32_t idx) {
    call_bridge_t *b;
    if (idx >= MAX_CALL_BRIDGES || g_bridges[idx].in_use == 0u) {
        return NATH323_ERR_NOT_FOUND;
    }
    b = &g_bridges[idx];
    write_u32_le(g_result + 0u, b->dst_iface_addr);
    write_u32_le(g_result + 4u, b->dst_addr);
    write_u32_le(g_result + 8u, b->dst_port);
    write_u32_le(g_result + 12u, b->dst_crv);
    write_u32_le(g_result + 16u, b->bridge_state);
    g_stats[STAT_TRANSLATIONS]++;
    return NATH323_OK;
}

/*
 * Writes NAT translation tuple for dest->source into g_result[0..19]:
 *   [0] new_src_addr (src_iface_addr)
 *   [1] new_dst_addr (src_addr)
 *   [2] new_dst_port (src_port)
 *   [3] out_crv (src_crv, CALL_REF_FLAG set)
 *   [4] bridge_state
 */
WASM_EXPORT uint32_t nath323_bridge_translate_dst_to_src(uint32_t idx) {
    call_bridge_t *b;
    if (idx >= MAX_CALL_BRIDGES || g_bridges[idx].in_use == 0u) {
        return NATH323_ERR_NOT_FOUND;
    }
    b = &g_bridges[idx];
    write_u32_le(g_result + 0u, b->src_iface_addr);
    write_u32_le(g_result + 4u, b->src_addr);
    write_u32_le(g_result + 8u, b->src_port);
    write_u32_le(g_result + 12u, b->src_crv);
    write_u32_le(g_result + 16u, b->bridge_state);
    g_stats[STAT_TRANSLATIONS]++;
    return NATH323_OK;
}

WASM_EXPORT uint32_t nath323_bridge_get_field(uint32_t idx, uint32_t field) {
    call_bridge_t *b;
    if (idx >= MAX_CALL_BRIDGES) {
        return 0u;
    }
    b = &g_bridges[idx];
    switch (field) {
    case 0u: return b->in_use;
    case 1u: return b->bridge_state;
    case 2u: return b->src_q931_state;
    case 3u: return b->dst_q931_state;
    case 4u: return b->src_crv;
    case 5u: return b->dst_crv;
    case 6u: return b->src_addr;
    case 7u: return b->src_port;
    case 8u: return b->src_iface_addr;
    case 9u: return b->dst_addr;
    case 10u: return b->dst_port;
    case 11u: return b->dst_iface_addr;
    case 12u: return b->h245_callee_addr;
    case 13u: return b->h245_callee_port;
    case 14u: return b->timer_ms;
    case 15u: return b->src_pdu_count;
    case 16u: return b->dst_pdu_count;
    default: return 0u;
    }
}

/* ------------------------------------------------------------------ */
/* BER tag/length helpers (ber.h, berdump.c)                          */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t nath323_ber_tag_class(uint32_t tag_byte) {
    return tag_byte & BER_CLASS_MASK;
}

WASM_EXPORT uint32_t nath323_ber_is_constructed(uint32_t tag_byte) {
    return (uint32_t)((tag_byte & BER_CONSTRUCTED) != 0u);
}

WASM_EXPORT uint32_t nath323_ber_tag_number(uint32_t tag_byte) {
    return tag_byte & BER_TAG_NUMBER_MASK;
}

/*
 * Parses a BER TLV tag + length header from g_buf[offset .. offset + len).
 * Supports single-byte tags, high-tag-number form (0x1F), short definite
 * length (<0x80), long definite length (1..4 bytes), and indefinite (0x80).
 * Writes 6 uint32_t values to g_result:
 *   [0] tag_class (BER_UNIVERSAL / APPLICATION / CONTEXT_SPECIFIC / PRIVATE)
 *   [1] constructed (0 or 1)
 *   [2] tag_number
 *   [3] value_offset (from g_buf start)
 *   [4] value_len (or BER_LEN_INDEFINITE = 0xFFFFFFFF)
 *   [5] header_len
 */
WASM_EXPORT uint32_t nath323_ber_parse_tag_len(uint32_t offset, uint32_t len) {
    uint32_t pos;
    uint32_t end;
    uint32_t first;
    uint32_t tag_class;
    uint32_t constructed;
    uint32_t tag_num;
    uint32_t len_byte;
    uint32_t value_len;
    uint32_t nbytes;
    uint32_t i;

    if (offset > NATH323_BUF_SIZE || len > (NATH323_BUF_SIZE - offset)) {
        g_stats[STAT_BER_ERRORS]++;
        return NATH323_ERR_INVALID_ARG;
    }
    if (len < 2u) {
        g_stats[STAT_BER_ERRORS]++;
        return NATH323_ERR_SHORT_BUF;
    }
    pos = offset;
    end = offset + len;
    first = (uint32_t)g_buf[pos++];
    tag_class = first & BER_CLASS_MASK;
    constructed = (uint32_t)((first & BER_CONSTRUCTED) != 0u);
    tag_num = first & BER_TAG_NUMBER_MASK;

    if (tag_num == 0x1Fu) {
        /* Multi-byte base-128 tag number. */
        uint32_t acc = 0u;
        uint32_t steps = 0u;
        uint32_t b;
        do {
            if (pos >= end) {
                g_stats[STAT_BER_ERRORS]++;
                return NATH323_ERR_SHORT_BUF;
            }
            if (steps >= 4u) {
                g_stats[STAT_BER_ERRORS]++;
                return NATH323_ERR_OVERFLOW;
            }
            b = (uint32_t)g_buf[pos++];
            acc = (acc << 7) | (b & 0x7Fu);
            steps++;
        } while ((b & 0x80u) != 0u);
        tag_num = acc;
    }

    if (pos >= end) {
        g_stats[STAT_BER_ERRORS]++;
        return NATH323_ERR_SHORT_BUF;
    }
    len_byte = (uint32_t)g_buf[pos++];
    if ((len_byte & 0x80u) == 0u) {
        value_len = len_byte;
    } else if (len_byte == 0x80u) {
        value_len = BER_LEN_INDEFINITE;
    } else {
        nbytes = len_byte & 0x7Fu;
        if (nbytes > 4u) {
            g_stats[STAT_BER_ERRORS]++;
            return NATH323_ERR_OVERFLOW;
        }
        if ((end - pos) < nbytes) {
            g_stats[STAT_BER_ERRORS]++;
            return NATH323_ERR_SHORT_BUF;
        }
        value_len = 0u;
        for (i = 0u; i < nbytes; i++) {
            value_len = (value_len << 8) | (uint32_t)g_buf[pos++];
        }
    }

    write_u32_le(g_result + 0u, tag_class);
    write_u32_le(g_result + 4u, constructed);
    write_u32_le(g_result + 8u, tag_num);
    write_u32_le(g_result + 12u, pos);
    write_u32_le(g_result + 16u, value_len);
    write_u32_le(g_result + 20u, pos - offset);
    g_stats[STAT_BER_PARSED]++;
    return NATH323_OK;
}

/*
 * Validates that a definite-length BER TLV fits completely inside
 * g_buf[offset .. offset + len). Returns total TLV bytes consumed, or 0.
 */
WASM_EXPORT uint32_t nath323_ber_validate_tlv(uint32_t offset, uint32_t len) {
    uint32_t rc = nath323_ber_parse_tag_len(offset, len);
    uint32_t hdr_len;
    uint32_t val_len;
    if (rc != NATH323_OK) {
        return 0u;
    }
    hdr_len = ((uint32_t)g_result[20]) |
              ((uint32_t)g_result[21] << 8) |
              ((uint32_t)g_result[22] << 16) |
              ((uint32_t)g_result[23] << 24);
    val_len = ((uint32_t)g_result[16]) |
              ((uint32_t)g_result[17] << 8) |
              ((uint32_t)g_result[18] << 16) |
              ((uint32_t)g_result[19] << 24);
    if (val_len == BER_LEN_INDEFINITE) {
        return 0u;
    }
    if (val_len > (len - hdr_len)) {
        g_stats[STAT_BER_ERRORS]++;
        return 0u;
    }
    return hdr_len + val_len;
}

/*
 * Encodes a single-byte BER tag and definite length into g_buf[offset..).
 * Returns number of header bytes written, or 0 on bounds error.
 */
WASM_EXPORT uint32_t nath323_ber_encode_tag_len(
    uint32_t offset,
    uint32_t tag_byte,
    uint32_t value_len
) {
    uint32_t need;
    uint8_t *p;
    if (value_len < 0x80u) {
        need = 2u;
    } else if (value_len <= 0xFFu) {
        need = 3u;
    } else if (value_len <= 0xFFFFu) {
        need = 4u;
    } else if (value_len <= 0xFFFFFFu) {
        need = 5u;
    } else {
        need = 6u;
    }
    if (offset > NATH323_BUF_SIZE || (NATH323_BUF_SIZE - offset) < need) {
        return 0u;
    }
    p = g_buf + offset;
    p[0] = (uint8_t)(tag_byte & 0xFFu);
    if (value_len < 0x80u) {
        p[1] = (uint8_t)value_len;
    } else if (value_len <= 0xFFu) {
        p[1] = 0x81u;
        p[2] = (uint8_t)value_len;
    } else if (value_len <= 0xFFFFu) {
        p[1] = 0x82u;
        p[2] = (uint8_t)((value_len >> 8) & 0xFFu);
        p[3] = (uint8_t)(value_len & 0xFFu);
    } else if (value_len <= 0xFFFFFFu) {
        p[1] = 0x83u;
        p[2] = (uint8_t)((value_len >> 16) & 0xFFu);
        p[3] = (uint8_t)((value_len >> 8) & 0xFFu);
        p[4] = (uint8_t)(value_len & 0xFFu);
    } else {
        p[1] = 0x84u;
        p[2] = (uint8_t)((value_len >> 24) & 0xFFu);
        p[3] = (uint8_t)((value_len >> 16) & 0xFFu);
        p[4] = (uint8_t)((value_len >> 8) & 0xFFu);
        p[5] = (uint8_t)(value_len & 0xFFu);
    }
    return need;
}

WASM_EXPORT void nath323_reset(void) {
    uint32_t i;
    for (i = 0u; i < MAX_CALL_BRIDGES; i++) {
        clear_bridge_entry(&g_bridges[i]);
    }
    for (i = 0u; i < STAT_COUNT; i++) {
        g_stats[i] = 0u;
    }
    zero_bytes(g_result, NATH323_RESULT_SIZE);
    nath323_crv_init(0x5A323931u);
}
