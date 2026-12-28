/*
 * NT 5.1 (Windows XP SP1) WINS Server NMS (Name Space Manager) core
 * NetBIOS name encoding, RFC 1002 packet header codec, suffix classifier,
 * record state machine, scavenger transitions, and 32-slot in-memory table.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/net/wins/server/:
 *   - inc/comm.h:
 *       WINS_NBT_PORT (137), COMM_DATAGRAM_SIZE (576).
 *   - inc/nms.h:
 *       NMS_OPCODE_MASK (0x78), NMS_RESPONSE_MASK (0x80),
 *       NMSISNBT_M macro.
 *   - inc/nmsmsgf.h:
 *       NMSMSGF_ERR_CODE_E (SUCCESS=0, FMT_ERR=1, SRV_ERR=2, NAM_ERR=3,
 *         IMP_ERR=4, RFS_ERR=5, ACT_ERR=6, CFT_ERR=7).
 *       NMSMSGF_NODE_TYP_E (BNODE=0, PNODE=1, MNODE=2).
 *       NMSMSGF_NAM_REQ_TYP_E (NAM_QUERY=0, NAM_REG=5, NAM_REL=6,
 *         NAM_WACK=7, NAM_REF=8, NAM_REF_UB=9, MULTIH_REG=0xF, INV_REQ=10).
 *       NMSMSGF_MODIFY_NAME_IF_REQD_M (swap bytes 0 and 15 when byte 15 == 0x1B).
 *   - nms/nmsmsgf.c:
 *       NAME_HEADER_SIZE (12), NAME_FORMAT_MASK (0xC0), LENGTH_MASK (0x3F),
 *       NODE_TYPE_MASK (0x60), GROUP_BIT_MASK (0x80).
 *       RFC_NAM_REG_RSP_OPC (0xAD), RFC_NAM_REL_RSP_OPC (0xB4),
 *       RFC_NAM_QUERY_RSP_OPC_NO_T (0x85), RFC_NAM_QUERY_RSP_OPC_T (0x87).
 *       FormatName / GetName first-level encoding: 'A' + (b >> 4), 'A' + (b & 0x0F).
 *   - inc/nmsdb.h:
 *       NMSDB_BIT_ENT_TYP (0x03), NMSDB_BIT_STATE (0x0C),
 *       NMSDB_BIT_LOCAL (0x10), NMSDB_BIT_NODE_TYP (0x60), NMSDB_BIT_STATIC (0x80).
 *       NMSDB_UNIQUE_ENTRY (0), NMSDB_NORM_GRP_ENTRY (1),
 *       NMSDB_SPEC_GRP_ENTRY (2), NMSDB_MULTIHOMED_ENTRY (3).
 *       NMSDB_ENTRY_STATE_E (ACTIVE=0, RELEASED=1, TOMBSTONE=2, DELETED=3).
 *       NMSDB_IS_IT_PDC_NM_M, NMSDB_IS_IT_DOMAIN_NM_M (0x1C),
 *       NMSDB_IS_IT_BROWSER_NM_M (0x1D).
 *   - nms/nmsscv.c and inc/winscnst.h (in server/msc or net/wins):
 *       SET_STATE_IF_REQD_M transitions:
 *         ACTIVE    -> RELEASED  (NewTimeStamp = TimeStamp + TombstoneInterval)
 *         RELEASED  -> TOMBSTONE (NewTimeStamp = TimeStamp + TombstoneTimeout)
 *         TOMBSTONE -> DELETED   (when CurrentTime - BootTime >= THREE_DAYS or sfNoLimitChk)
 *       Time constants: ONEDAY (86400), TWO_DAYS (172800), THREE_DAYS (259200),
 *         FOUR_DAYS (345600), SIX_DAYS (518400).
 *
 * Freestanding wasm32 rules:
 *   - Zero imports (no memcpy, memset, or __multi3).
 *   - Static byte loops and static buffers (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Constants from comm.h, nms.h, nmsmsgf.h, nmsmsgf.c, nmsdb.h ---- */

#define WINSNMS_NBT_PORT              137u
#define WINSNMS_DATAGRAM_SIZE         576u
#define WINSNMS_NAME_HEADER_SIZE      12u
#define WINSNMS_NETBIOS_NAME_LEN      16u
#define WINSNMS_ENCODED_NAME_LEN      32u
#define WINSNMS_LABEL_WIRE_LEN        34u  /* 0x20 + 32 encoded bytes + 0x00 */

#define WINSNMS_NAME_FORMAT_MASK      0xC0u
#define WINSNMS_LENGTH_MASK           0x3Fu
#define WINSNMS_OPCODE_MASK           0x78u
#define WINSNMS_RESPONSE_MASK         0x80u
#define WINSNMS_NODE_TYPE_MASK        0x60u
#define WINSNMS_GROUP_BIT_MASK        0x80u
#define WINSNMS_RCODE_MASK            0x0Fu
#define WINSNMS_IS_NOT_NBT_OPCODE     0x0Fu

/* RFC 1002 response header third-byte constants (nmsmsgf.c) */
#define WINSNMS_RFC_REG_RSP_OPC       0xADu
#define WINSNMS_RFC_REL_RSP_OPC       0xB4u
#define WINSNMS_RFC_QUERY_RSP_NO_T    0x85u
#define WINSNMS_RFC_QUERY_RSP_T       0x87u

/* NMSMSGF_ERR_CODE_E (nmsmsgf.h) */
#define WINSNMS_RCODE_SUCCESS         0u
#define WINSNMS_RCODE_FMT_ERR         1u
#define WINSNMS_RCODE_SRV_ERR         2u
#define WINSNMS_RCODE_NAM_ERR         3u
#define WINSNMS_RCODE_IMP_ERR         4u
#define WINSNMS_RCODE_RFS_ERR         5u
#define WINSNMS_RCODE_ACT_ERR         6u
#define WINSNMS_RCODE_CFT_ERR         7u

/* NMSMSGF_NODE_TYP_E (nmsmsgf.h) */
#define WINSNMS_NODE_BNODE            0u
#define WINSNMS_NODE_PNODE            1u
#define WINSNMS_NODE_MNODE            2u

/* NMSMSGF_NAM_REQ_TYP_E (nmsmsgf.h) */
#define WINSNMS_OP_QUERY              0u
#define WINSNMS_OP_REG                5u
#define WINSNMS_OP_REL                6u
#define WINSNMS_OP_WACK               7u
#define WINSNMS_OP_REF                8u
#define WINSNMS_OP_REF_UB             9u
#define WINSNMS_OP_MULTIH_REG         15u

/* NMSDB entry types and flag bit layout (nmsdb.h) */
#define WINSNMS_ENT_UNIQUE            0u
#define WINSNMS_ENT_NORM_GRP          1u
#define WINSNMS_ENT_SPEC_GRP          2u
#define WINSNMS_ENT_MULTIHOMED        3u

#define WINSNMS_BIT_ENT_TYP           0x03u
#define WINSNMS_BIT_STATE             0x0Cu
#define WINSNMS_BIT_LOCAL             0x10u
#define WINSNMS_BIT_NODE_TYP          0x60u
#define WINSNMS_BIT_STATIC            0x80u

#define WINSNMS_SHIFT_ENT_TYP         0u
#define WINSNMS_SHIFT_STATE           2u
#define WINSNMS_SHIFT_LOCAL           4u
#define WINSNMS_SHIFT_NODE_TYP        5u
#define WINSNMS_SHIFT_STATIC          7u

/* NMSDB_ENTRY_STATE_E (nmsdb.h) */
#define WINSNMS_STATE_ACTIVE          0u
#define WINSNMS_STATE_RELEASED        1u
#define WINSNMS_STATE_TOMBSTONE       2u
#define WINSNMS_STATE_DELETED         3u

/* NetBIOS suffix classifier IDs */
#define WINSNMS_SUFFIX_OTHER                  0u
#define WINSNMS_SUFFIX_WORKSTATION            1u  /* 0x00 */
#define WINSNMS_SUFFIX_MESSENGER              2u  /* 0x03 */
#define WINSNMS_SUFFIX_DOMAIN_MASTER_BROWSER  3u  /* 0x1B */
#define WINSNMS_SUFFIX_DOMAIN_CONTROLLERS     4u  /* 0x1C */
#define WINSNMS_SUFFIX_MASTER_BROWSER         5u  /* 0x1D */
#define WINSNMS_SUFFIX_BROWSER_ELECTION       6u  /* 0x1E */
#define WINSNMS_SUFFIX_FILE_SERVER            7u  /* 0x20 */

/* Scavenger time defaults (winscnst.h / nmsscv.c) */
#define WINSNMS_ONEDAY                86400u
#define WINSNMS_TWO_DAYS              172800u
#define WINSNMS_THREE_DAYS            259200u
#define WINSNMS_FOUR_DAYS             345600u
#define WINSNMS_SIX_DAYS              518400u

/* In-memory name table capacity */
#define WINSNMS_MAX_SLOTS             32u
#define WINSNMS_IO_BUF_SIZE           512u
#define WINSNMS_INVALID_SLOT          0xFFFFFFFFu

/* ---- Static state and IO scratch buffer ---- */

struct winsnms_record {
    uint8_t  name[WINSNMS_NETBIOS_NAME_LEN];
    uint32_t ipv4;
    uint32_t flags;       /* NMSDB flag byte layout */
    uint32_t version_id;
    uint32_t timestamp;
    uint8_t  occupied;
    uint8_t  pad[3];
};

static uint8_t g_io_buf[WINSNMS_IO_BUF_SIZE];
static struct winsnms_record g_table[WINSNMS_MAX_SLOTS];
static uint32_t g_next_version = 1u;

/* Scavenger intervals (seconds) */
static uint32_t g_renewal_interval     = WINSNMS_SIX_DAYS;
static uint32_t g_extinction_interval  = WINSNMS_FOUR_DAYS;
static uint32_t g_extinction_timeout   = WINSNMS_SIX_DAYS;

/* ---- Local byte helpers (zero libc imports) ---- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t names_equal16(const uint8_t *a, const uint8_t *b) {
    uint32_t i;
    for (i = 0u; i < WINSNMS_NETBIOS_NAME_LEN; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static uint16_t read_be16(const uint8_t *p) {
    return (uint16_t)(((uint32_t)p[0] << 8) | (uint32_t)p[1]);
}

static void write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

/* ---- IO buffer exports ---- */

WASM_EXPORT
uint32_t winsnms_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_io_buf;
}

WASM_EXPORT
uint32_t winsnms_buf_size(void) {
    return WINSNMS_IO_BUF_SIZE;
}

WASM_EXPORT
uint32_t winsnms_nbt_port(void) {
    return WINSNMS_NBT_PORT;
}

/* ---- RFC 1001/1002 First-Level Encoding (nmsmsgf.c: FormatName / GetName) ---- */

WASM_EXPORT
uint32_t winsnms_encode_name16(const uint8_t *in16, uint8_t *out32) {
    uint32_t i;
    if (in16 == 0 || out32 == 0) {
        return 0u;
    }
    for (i = 0u; i < WINSNMS_NETBIOS_NAME_LEN; i++) {
        uint8_t b = in16[i];
        out32[i * 2u]      = (uint8_t)('A' + ((b >> 4) & 0x0Fu));
        out32[i * 2u + 1u] = (uint8_t)('A' + (b & 0x0Fu));
    }
    return WINSNMS_ENCODED_NAME_LEN;
}

WASM_EXPORT
uint32_t winsnms_decode_name16(const uint8_t *in32, uint8_t *out16) {
    uint32_t i;
    if (in32 == 0 || out16 == 0) {
        return 0u;
    }
    for (i = 0u; i < WINSNMS_NETBIOS_NAME_LEN; i++) {
        uint8_t hi = in32[i * 2u];
        uint8_t lo = in32[i * 2u + 1u];
        if (hi < (uint8_t)'A' || hi > (uint8_t)'P') {
            return 0u;
        }
        if (lo < (uint8_t)'A' || lo > (uint8_t)'P') {
            return 0u;
        }
        out16[i] = (uint8_t)(((hi - (uint8_t)'A') << 4) | (lo - (uint8_t)'A'));
    }
    return WINSNMS_NETBIOS_NAME_LEN;
}

WASM_EXPORT
uint32_t winsnms_encode_name_label(const uint8_t *in16, uint8_t *out34) {
    if (in16 == 0 || out34 == 0) {
        return 0u;
    }
    out34[0] = (uint8_t)WINSNMS_ENCODED_NAME_LEN; /* 0x20 */
    if (winsnms_encode_name16(in16, out34 + 1u) != WINSNMS_ENCODED_NAME_LEN) {
        return 0u;
    }
    out34[33] = 0u;
    return WINSNMS_LABEL_WIRE_LEN;
}

WASM_EXPORT
uint32_t winsnms_decode_name_label(const uint8_t *in, uint32_t in_len, uint8_t *out16) {
    uint8_t len_octet;
    if (in == 0 || out16 == 0 || in_len < WINSNMS_LABEL_WIRE_LEN) {
        return 0u;
    }
    /* High two bits must be 00 (no compression pointer) per GetName in nmsmsgf.c */
    if ((in[0] & WINSNMS_NAME_FORMAT_MASK) != 0u) {
        return 0u;
    }
    len_octet = (uint8_t)(in[0] & WINSNMS_LENGTH_MASK);
    if (len_octet != WINSNMS_ENCODED_NAME_LEN) {
        return 0u;
    }
    return winsnms_decode_name16(in + 1u, out16);
}

WASM_EXPORT
uint32_t winsnms_pad_name16(const uint8_t *raw, uint32_t raw_len, uint8_t suffix, uint8_t *out16) {
    uint32_t i;
    uint32_t copy_len;
    if (out16 == 0) {
        return 0u;
    }
    copy_len = raw_len;
    if (copy_len > 15u) {
        copy_len = 15u;
    }
    for (i = 0u; i < 15u; i++) {
        uint8_t c = (uint8_t)' ';
        if (raw != 0 && i < copy_len) {
            c = raw[i];
            if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
                c = (uint8_t)(c - ((uint8_t)'a' - (uint8_t)'A'));
            }
        }
        out16[i] = c;
    }
    out16[15] = suffix;
    return WINSNMS_NETBIOS_NAME_LEN;
}

/* NMSMSGF_MODIFY_NAME_IF_REQD_M (nmsmsgf.h): swap byte 0 and byte 15 for 0x1B names */
WASM_EXPORT
uint32_t winsnms_modify_1b_name(uint8_t *name16) {
    uint8_t tmp;
    if (name16 == 0) {
        return 0u;
    }
    if (name16[15] == 0x1Bu) {
        tmp = name16[0];
        name16[0] = name16[15];
        name16[15] = tmp;
        return 1u;
    }
    return 0u;
}

/* ---- 12-byte RFC 1002 Name Service Header codec (nmsmsgf.c / nms.h) ---- */

WASM_EXPORT
uint32_t winsnms_make_flags(uint32_t is_resp, uint32_t opcode, uint32_t nm_flags, uint32_t rcode) {
    uint32_t hi = ((is_resp ? 1u : 0u) << 7) |
                  ((opcode & 0x0Fu) << 3) |
                  ((nm_flags >> 4) & 0x07u);
    uint32_t lo = ((nm_flags & 0x0Fu) << 4) | (rcode & WINSNMS_RCODE_MASK);
    return (hi << 8) | lo;
}

WASM_EXPORT
uint32_t winsnms_hdr_encode(
    uint8_t *out12,
    uint32_t trn_id,
    uint32_t is_resp,
    uint32_t opcode,
    uint32_t nm_flags,
    uint32_t rcode,
    uint32_t qdcount,
    uint32_t ancount,
    uint32_t nscount,
    uint32_t arcount
) {
    uint32_t flags;
    if (out12 == 0) {
        return 0u;
    }
    flags = winsnms_make_flags(is_resp, opcode, nm_flags, rcode);
    write_be16(out12 + 0u, trn_id);
    write_be16(out12 + 2u, flags);
    write_be16(out12 + 4u, qdcount);
    write_be16(out12 + 6u, ancount);
    write_be16(out12 + 8u, nscount);
    write_be16(out12 + 10u, arcount);
    return WINSNMS_NAME_HEADER_SIZE;
}

WASM_EXPORT
uint32_t winsnms_hdr_get_trn_id(const uint8_t *in12) {
    if (in12 == 0) {
        return 0u;
    }
    return (uint32_t)read_be16(in12 + 0u);
}

WASM_EXPORT
uint32_t winsnms_hdr_is_response(const uint8_t *in12) {
    if (in12 == 0) {
        return 0u;
    }
    return (in12[2] & WINSNMS_RESPONSE_MASK) ? 1u : 0u;
}

WASM_EXPORT
uint32_t winsnms_hdr_get_opcode(const uint8_t *in12) {
    if (in12 == 0) {
        return 0u;
    }
    return ((uint32_t)(in12[2] & WINSNMS_OPCODE_MASK)) >> 3;
}

WASM_EXPORT
uint32_t winsnms_hdr_get_nm_flags(const uint8_t *in12) {
    if (in12 == 0) {
        return 0u;
    }
    return (((uint32_t)in12[2] & 0x07u) << 4) | (((uint32_t)in12[3] >> 4) & 0x0Fu);
}

WASM_EXPORT
uint32_t winsnms_hdr_get_rcode(const uint8_t *in12) {
    if (in12 == 0) {
        return 0u;
    }
    return (uint32_t)(in12[3] & WINSNMS_RCODE_MASK);
}

WASM_EXPORT
uint32_t winsnms_hdr_get_qdcount(const uint8_t *in12) {
    if (in12 == 0) {
        return 0u;
    }
    return (uint32_t)read_be16(in12 + 4u);
}

WASM_EXPORT
uint32_t winsnms_hdr_get_ancount(const uint8_t *in12) {
    if (in12 == 0) {
        return 0u;
    }
    return (uint32_t)read_be16(in12 + 6u);
}

WASM_EXPORT
uint32_t winsnms_hdr_get_nscount(const uint8_t *in12) {
    if (in12 == 0) {
        return 0u;
    }
    return (uint32_t)read_be16(in12 + 8u);
}

WASM_EXPORT
uint32_t winsnms_hdr_get_arcount(const uint8_t *in12) {
    if (in12 == 0) {
        return 0u;
    }
    return (uint32_t)read_be16(in12 + 10u);
}

WASM_EXPORT
uint32_t winsnms_hdr_decode(const uint8_t *in12, uint32_t *out_fields9) {
    if (in12 == 0 || out_fields9 == 0) {
        return 0u;
    }
    out_fields9[0] = winsnms_hdr_get_trn_id(in12);
    out_fields9[1] = winsnms_hdr_is_response(in12);
    out_fields9[2] = winsnms_hdr_get_opcode(in12);
    out_fields9[3] = winsnms_hdr_get_nm_flags(in12);
    out_fields9[4] = winsnms_hdr_get_rcode(in12);
    out_fields9[5] = winsnms_hdr_get_qdcount(in12);
    out_fields9[6] = winsnms_hdr_get_ancount(in12);
    out_fields9[7] = winsnms_hdr_get_nscount(in12);
    out_fields9[8] = winsnms_hdr_get_arcount(in12);
    return WINSNMS_NAME_HEADER_SIZE;
}

/* NMSISNBT_M (nms.h): true when opcode != WINS_IS_NOT_NBT (0x0F) */
WASM_EXPORT
uint32_t winsnms_is_nbt_msg(const uint8_t *in12) {
    if (in12 == 0) {
        return 0u;
    }
    return (winsnms_hdr_get_opcode(in12) != WINSNMS_IS_NOT_NBT_OPCODE) ? 1u : 0u;
}

/* ---- NetBIOS suffix type classifier (nmsdb.h / NetBIOS service names) ---- */

WASM_EXPORT
uint32_t winsnms_suffix_classify(uint8_t suffix) {
    switch (suffix) {
        case 0x00u: return WINSNMS_SUFFIX_WORKSTATION;
        case 0x03u: return WINSNMS_SUFFIX_MESSENGER;
        case 0x1Bu: return WINSNMS_SUFFIX_DOMAIN_MASTER_BROWSER;
        case 0x1Cu: return WINSNMS_SUFFIX_DOMAIN_CONTROLLERS;
        case 0x1Du: return WINSNMS_SUFFIX_MASTER_BROWSER;
        case 0x1Eu: return WINSNMS_SUFFIX_BROWSER_ELECTION;
        case 0x20u: return WINSNMS_SUFFIX_FILE_SERVER;
        default:    return WINSNMS_SUFFIX_OTHER;
    }
}

WASM_EXPORT
uint32_t winsnms_suffix_is_spec_grp(uint8_t suffix) {
    return (suffix == 0x1Cu) ? 1u : 0u;
}

WASM_EXPORT
uint32_t winsnms_suffix_is_browser(uint8_t suffix) {
    return (suffix == 0x1Bu || suffix == 0x1Du || suffix == 0x1Eu) ? 1u : 0u;
}

WASM_EXPORT
uint32_t winsnms_suffix_default_group(uint8_t suffix) {
    return (suffix == 0x1Cu || suffix == 0x1Eu) ? 1u : 0u;
}

/* ---- NMSDB flag byte helpers (nmsdb.h) ---- */

WASM_EXPORT
uint32_t winsnms_flag_pack(
    uint32_t ent_typ,
    uint32_t state,
    uint32_t is_local,
    uint32_t node_typ,
    uint32_t is_static
) {
    return ((ent_typ & 0x03u) << WINSNMS_SHIFT_ENT_TYP) |
           ((state & 0x03u) << WINSNMS_SHIFT_STATE) |
           ((is_local ? 1u : 0u) << WINSNMS_SHIFT_LOCAL) |
           ((node_typ & 0x03u) << WINSNMS_SHIFT_NODE_TYP) |
           ((is_static ? 1u : 0u) << WINSNMS_SHIFT_STATIC);
}

WASM_EXPORT
uint32_t winsnms_flag_get_ent_typ(uint32_t flag) {
    return (flag & WINSNMS_BIT_ENT_TYP) >> WINSNMS_SHIFT_ENT_TYP;
}

WASM_EXPORT
uint32_t winsnms_flag_get_state(uint32_t flag) {
    return (flag & WINSNMS_BIT_STATE) >> WINSNMS_SHIFT_STATE;
}

WASM_EXPORT
uint32_t winsnms_flag_get_node_typ(uint32_t flag) {
    return (flag & WINSNMS_BIT_NODE_TYP) >> WINSNMS_SHIFT_NODE_TYP;
}

WASM_EXPORT
uint32_t winsnms_flag_is_local(uint32_t flag) {
    return (flag & WINSNMS_BIT_LOCAL) ? 1u : 0u;
}

WASM_EXPORT
uint32_t winsnms_flag_is_static(uint32_t flag) {
    return (flag & WINSNMS_BIT_STATIC) ? 1u : 0u;
}

/* ---- Scavenger parameters and FSM transitions (nmsscv.c) ---- */

WASM_EXPORT
void winsnms_scv_set_params(
    uint32_t renewal_interval,
    uint32_t extinction_interval,
    uint32_t extinction_timeout
) {
    g_renewal_interval    = renewal_interval;
    g_extinction_interval = extinction_interval;
    g_extinction_timeout  = extinction_timeout;
}

WASM_EXPORT
uint32_t winsnms_scv_get_renewal(void) {
    return g_renewal_interval;
}

WASM_EXPORT
uint32_t winsnms_scv_get_extinction_interval(void) {
    return g_extinction_interval;
}

WASM_EXPORT
uint32_t winsnms_scv_get_extinction_timeout(void) {
    return g_extinction_timeout;
}

/*
 * Exact SET_STATE_IF_REQD_M state transition logic from nmsscv.c DoScavenging():
 *   - Static records are never aged out of ACTIVE or RELEASED.
 *   - ACTIVE    -> RELEASED  when current_time >= record_ts (new_ts = record_ts + extinction_interval).
 *   - RELEASED  -> TOMBSTONE when current_time >= record_ts (new_ts = record_ts + extinction_timeout).
 *   - TOMBSTONE -> DELETED   when current_time >= record_ts and
 *                            (no_limit_chk || (current_time >= boot_time && current_time - boot_time >= THREE_DAYS)).
 *   - Invalid/unexpected state defaults to TOMBSTONE (mirrors default branch in nmsscv.c).
 */
WASM_EXPORT
uint32_t winsnms_scv_next_state(
    uint32_t state,
    uint32_t is_static,
    uint32_t record_ts,
    uint32_t current_time,
    uint32_t boot_time,
    uint32_t no_limit_chk,
    uint32_t *out_new_ts
) {
    uint32_t next_state = state;
    uint32_t new_ts = record_ts;

    switch (state) {
        case WINSNMS_STATE_ACTIVE:
            if (!is_static && current_time >= record_ts) {
                next_state = WINSNMS_STATE_RELEASED;
                new_ts = record_ts + g_extinction_interval;
            }
            break;

        case WINSNMS_STATE_RELEASED:
            if (!is_static && current_time >= record_ts) {
                next_state = WINSNMS_STATE_TOMBSTONE;
                new_ts = record_ts + g_extinction_timeout;
            }
            break;

        case WINSNMS_STATE_TOMBSTONE:
            if (current_time >= record_ts) {
                if (no_limit_chk ||
                    (current_time >= boot_time &&
                     (current_time - boot_time) >= WINSNMS_THREE_DAYS)) {
                    next_state = WINSNMS_STATE_DELETED;
                    new_ts = record_ts + g_extinction_timeout;
                }
            }
            break;

        case WINSNMS_STATE_DELETED:
            next_state = WINSNMS_STATE_DELETED;
            break;

        default:
            /* Mirror nmsscv.c default: move weird state to TOMBSTONE */
            next_state = WINSNMS_STATE_TOMBSTONE;
            break;
    }

    if (out_new_ts != 0) {
        *out_new_ts = new_ts;
    }
    return next_state;
}

/* ---- 32-slot in-memory WINS name table ---- */

WASM_EXPORT
void winsnms_table_init(void) {
    uint32_t i;
    for (i = 0u; i < WINSNMS_MAX_SLOTS; i++) {
        zero_bytes(g_table[i].name, WINSNMS_NETBIOS_NAME_LEN);
        g_table[i].ipv4 = 0u;
        g_table[i].flags = 0u;
        g_table[i].version_id = 0u;
        g_table[i].timestamp = 0u;
        g_table[i].occupied = 0u;
    }
    g_next_version = 1u;
}

WASM_EXPORT
uint32_t winsnms_table_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < WINSNMS_MAX_SLOTS; i++) {
        if (g_table[i].occupied) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT
uint32_t winsnms_table_version(void) {
    return g_next_version;
}

WASM_EXPORT
uint32_t winsnms_table_find(const uint8_t *name16) {
    uint32_t i;
    if (name16 == 0) {
        return WINSNMS_INVALID_SLOT;
    }
    for (i = 0u; i < WINSNMS_MAX_SLOTS; i++) {
        if (g_table[i].occupied && names_equal16(g_table[i].name, name16)) {
            return i;
        }
    }
    return WINSNMS_INVALID_SLOT;
}

WASM_EXPORT
uint32_t winsnms_table_register(
    const uint8_t *name16,
    uint32_t ipv4,
    uint32_t is_group,
    uint32_t node_typ,
    uint32_t now_ts
) {
    uint32_t idx;
    uint32_t ent_typ;
    uint32_t state;
    uint32_t is_static;

    if (name16 == 0) {
        return WINSNMS_RCODE_FMT_ERR;
    }

    ent_typ = is_group
        ? (winsnms_suffix_is_spec_grp(name16[15]) ? WINSNMS_ENT_SPEC_GRP : WINSNMS_ENT_NORM_GRP)
        : WINSNMS_ENT_UNIQUE;

    idx = winsnms_table_find(name16);
    if (idx != WINSNMS_INVALID_SLOT) {
        state = winsnms_flag_get_state(g_table[idx].flags);
        is_static = winsnms_flag_is_static(g_table[idx].flags);

        /* Active unique name owned by another IP -> ACT_ERR conflict */
        if (state == WINSNMS_STATE_ACTIVE &&
            winsnms_flag_get_ent_typ(g_table[idx].flags) == WINSNMS_ENT_UNIQUE &&
            !is_group &&
            g_table[idx].ipv4 != ipv4) {
            return WINSNMS_RCODE_ACT_ERR;
        }

        /* Refresh or reclaim released/tombstoned entry */
        g_table[idx].ipv4 = ipv4;
        g_table[idx].flags = winsnms_flag_pack(ent_typ, WINSNMS_STATE_ACTIVE, 1u, node_typ, is_static);
        g_table[idx].version_id = g_next_version++;
        g_table[idx].timestamp = now_ts + g_renewal_interval;
        return WINSNMS_RCODE_SUCCESS;
    }

    /* Find first free slot */
    for (idx = 0u; idx < WINSNMS_MAX_SLOTS; idx++) {
        if (!g_table[idx].occupied) {
            copy_bytes(g_table[idx].name, name16, WINSNMS_NETBIOS_NAME_LEN);
            g_table[idx].ipv4 = ipv4;
            g_table[idx].flags = winsnms_flag_pack(ent_typ, WINSNMS_STATE_ACTIVE, 1u, node_typ, 0u);
            g_table[idx].version_id = g_next_version++;
            g_table[idx].timestamp = now_ts + g_renewal_interval;
            g_table[idx].occupied = 1u;
            return WINSNMS_RCODE_SUCCESS;
        }
    }

    return WINSNMS_RCODE_SRV_ERR;
}

WASM_EXPORT
uint32_t winsnms_table_query(const uint8_t *name16, uint32_t *out_ipv4) {
    uint32_t idx;
    if (name16 == 0) {
        return 0u;
    }
    idx = winsnms_table_find(name16);
    if (idx == WINSNMS_INVALID_SLOT) {
        return 0u;
    }
    if (winsnms_flag_get_state(g_table[idx].flags) != WINSNMS_STATE_ACTIVE) {
        return 0u;
    }
    if (out_ipv4 != 0) {
        *out_ipv4 = g_table[idx].ipv4;
    }
    return 1u;
}

WASM_EXPORT
uint32_t winsnms_table_release(const uint8_t *name16, uint32_t ipv4, uint32_t now_ts) {
    uint32_t idx;
    uint32_t state;
    uint32_t ent_typ;
    uint32_t node_typ;
    uint32_t is_static;

    if (name16 == 0) {
        return WINSNMS_RCODE_FMT_ERR;
    }
    idx = winsnms_table_find(name16);
    if (idx == WINSNMS_INVALID_SLOT) {
        return WINSNMS_RCODE_NAM_ERR;
    }
    state = winsnms_flag_get_state(g_table[idx].flags);
    ent_typ = winsnms_flag_get_ent_typ(g_table[idx].flags);
    node_typ = winsnms_flag_get_node_typ(g_table[idx].flags);
    is_static = winsnms_flag_is_static(g_table[idx].flags);

    if (state != WINSNMS_STATE_ACTIVE) {
        return WINSNMS_RCODE_NAM_ERR;
    }
    if (is_static) {
        return WINSNMS_RCODE_ACT_ERR;
    }
    if (ent_typ == WINSNMS_ENT_UNIQUE && g_table[idx].ipv4 != ipv4) {
        /* ACT_ERR in negative name release response (nmsmsgf.h) */
        return WINSNMS_RCODE_ACT_ERR;
    }

    g_table[idx].flags = winsnms_flag_pack(ent_typ, WINSNMS_STATE_RELEASED, 1u, node_typ, 0u);
    g_table[idx].version_id = g_next_version++;
    g_table[idx].timestamp = now_ts + g_extinction_interval;
    return WINSNMS_RCODE_SUCCESS;
}

WASM_EXPORT
uint32_t winsnms_table_scavenge(uint32_t current_time, uint32_t boot_time, uint32_t no_limit_chk) {
    uint32_t i;
    uint32_t changed = 0u;

    for (i = 0u; i < WINSNMS_MAX_SLOTS; i++) {
        uint32_t state;
        uint32_t next_state;
        uint32_t ent_typ;
        uint32_t is_local;
        uint32_t node_typ;
        uint32_t is_static;
        uint32_t new_ts = 0u;

        if (!g_table[i].occupied) {
            continue;
        }
        state = winsnms_flag_get_state(g_table[i].flags);
        ent_typ = winsnms_flag_get_ent_typ(g_table[i].flags);
        is_local = winsnms_flag_is_local(g_table[i].flags);
        node_typ = winsnms_flag_get_node_typ(g_table[i].flags);
        is_static = winsnms_flag_is_static(g_table[i].flags);

        next_state = winsnms_scv_next_state(
            state,
            is_static,
            g_table[i].timestamp,
            current_time,
            boot_time,
            no_limit_chk,
            &new_ts
        );

        if (next_state != state) {
            changed++;
            if (next_state == WINSNMS_STATE_DELETED) {
                zero_bytes(g_table[i].name, WINSNMS_NETBIOS_NAME_LEN);
                g_table[i].ipv4 = 0u;
                g_table[i].flags = 0u;
                g_table[i].version_id = 0u;
                g_table[i].timestamp = 0u;
                g_table[i].occupied = 0u;
            } else {
                g_table[i].flags = winsnms_flag_pack(ent_typ, next_state, is_local, node_typ, is_static);
                g_table[i].timestamp = new_ts;
                if (next_state == WINSNMS_STATE_TOMBSTONE) {
                    g_table[i].version_id = g_next_version++;
                }
            }
        }
    }

    return changed;
}

WASM_EXPORT
uint32_t winsnms_table_set_static(uint32_t idx, uint32_t is_static) {
    if (idx >= WINSNMS_MAX_SLOTS || !g_table[idx].occupied) {
        return 0u;
    }
    if (is_static) {
        g_table[idx].flags |= WINSNMS_BIT_STATIC;
    } else {
        g_table[idx].flags &= ~WINSNMS_BIT_STATIC;
    }
    return 1u;
}

WASM_EXPORT
uint32_t winsnms_table_get_slot(uint32_t idx, uint8_t *out_name16, uint32_t *out_meta6) {
    if (idx >= WINSNMS_MAX_SLOTS || !g_table[idx].occupied) {
        return 0u;
    }
    if (out_name16 != 0) {
        copy_bytes(out_name16, g_table[idx].name, WINSNMS_NETBIOS_NAME_LEN);
    }
    if (out_meta6 != 0) {
        out_meta6[0] = g_table[idx].ipv4;
        out_meta6[1] = g_table[idx].flags;
        out_meta6[2] = winsnms_flag_get_state(g_table[idx].flags);
        out_meta6[3] = g_table[idx].version_id;
        out_meta6[4] = g_table[idx].timestamp;
        out_meta6[5] = g_table[idx].occupied;
    }
    return 1u;
}
