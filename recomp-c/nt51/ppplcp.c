/*
 * NT 5.1 PPP Link Control Protocol (LCP) & engine helpers.
 * Freestanding C port to wasm32-unknown-unknown (0 imports, no libc).
 *
 * Source references (NT 5.1 XPSP1):
 *   net/rras/ras/ppp/engine/lcp.h      - LCP_OPTION_*, LCP_N_*, LCP_AP_*, LCPCB
 *   net/rras/ras/ppp/engine/lcp.c      - MakeAuthProtocolOption, LcpBegin,
 *                                        LcpReset, MakeOption, CheckOption,
 *                                        BuildOptionList, LcpMakeConfigRequest,
 *                                        LcpMakeConfigResult,
 *                                        LcpConfigAckReceived,
 *                                        LcpConfigNakReceived,
 *                                        LcpConfigRejReceived, LcpThisLayerUp,
 *                                        LcpThisLayerDown, LcpGetNegotiatedInfo
 *   net/rras/ras/ppp/engine/ppp.h      - FSM_STATE, PPP_DEF_* defaults
 *   net/rras/ras/inc/pppcp.h           - PPP_*_PROTOCOL, CONFIG_*, TERM_*,
 *                                        ECHO_*, PPP_CHAP_DIGEST_*
 *   net/rras/inc/rasppp.h              - PPPCFG_*, PPPLCPO_*
 *   public/ddk/inc/ndiswan.h           - PPP_FRAMING, PPP_MULTILINK_FRAMING,
 *                                        PPP_COMPRESS_*, PPP_SHORT_SEQUENCE_*
 *   public/sdk/inc/raserror.h          - ERROR_PPP_INVALID_PACKET,
 *                                        ERROR_PPP_LOOPBACK_DETECTED
 *   public/sdk/inc/mprerror.h          - ERROR_NO_AUTH_PROTOCOL_AVAILABLE,
 *                                        ERROR_PEER_REFUSED_AUTH
 */

typedef unsigned char      uint8_t;
typedef unsigned short     uint16_t;
typedef unsigned int       uint32_t;
typedef int                int32_t;

/* Win32 / RAS / MPR status codes */
#define NO_ERROR                           0u
#define ERROR_INVALID_PARAMETER            87u
#define ERROR_BUFFER_TOO_SMALL             122u
#define RASBASE                            600u
#define ROUTEBASE                          900u
#define ERROR_PPP_INVALID_PACKET           (RASBASE + 122u)   /* 722 */
#define ERROR_PPP_LOOPBACK_DETECTED        (RASBASE + 137u)   /* 737 */
#define ERROR_NO_AUTH_PROTOCOL_AVAILABLE   (ROUTEBASE + 18u)  /* 918 */
#define ERROR_PEER_REFUSED_AUTH            (ROUTEBASE + 19u)  /* 919 */

/* Control protocol IDs (net/rras/ras/inc/pppcp.h) */
#define PPP_LCP_PROTOCOL        0xC021u
#define PPP_PAP_PROTOCOL        0xC023u
#define PPP_SPAP_NEW_PROTOCOL   0xC027u
#define PPP_CBCP_PROTOCOL       0xC029u
#define PPP_BACP_PROTOCOL       0xC02Bu
#define PPP_BAP_PROTOCOL        0xC02Du
#define PPP_CHAP_PROTOCOL       0xC223u
#define PPP_EAP_PROTOCOL        0xC227u
#define PPP_IPCP_PROTOCOL       0x8021u
#define PPP_CCP_PROTOCOL        0x80FDu

/* CHAP digest codes (net/rras/ras/inc/pppcp.h) */
#define PPP_CHAP_DIGEST_MD5       0x05u
#define PPP_CHAP_DIGEST_MSEXT     0x80u
#define PPP_CHAP_DIGEST_MSEXT_NEW 0x81u

/* PPP packet codes (net/rras/ras/inc/pppcp.h) */
#define CONFIG_REQ              1u
#define CONFIG_ACK              2u
#define CONFIG_NAK              3u
#define CONFIG_REJ              4u
#define TERM_REQ                5u
#define TERM_ACK                6u
#define CODE_REJ                7u
#define PROT_REJ                8u
#define ECHO_REQ                9u
#define ECHO_REPLY              10u
#define DISCARD_REQ             11u
#define IDENTIFICATION          12u
#define TIME_REMAINING          13u

#define PPP_CONFIG_HDR_LEN      4u
#define PPP_OPTION_HDR_LEN      2u

/* LCP option types (net/rras/ras/ppp/engine/lcp.h) */
#define LCP_OPTION_MRU          0x01u
#define LCP_OPTION_ACCM         0x02u
#define LCP_OPTION_AUTHENT      0x03u
#define LCP_OPTION_MAGIC        0x05u
#define LCP_OPTION_PFC          0x07u
#define LCP_OPTION_ACFC         0x08u
#define LCP_OPTION_CALLBACK     0x0Du
#define LCP_OPTION_MRRU         0x11u
#define LCP_OPTION_SHORT_SEQ    0x12u
#define LCP_OPTION_ENDPOINT     0x13u
#define LCP_OPTION_LINK_DISCRIM 0x17u
#define LCP_OPTION_LIMIT        0x17u

/* LCP negotiation flags (net/rras/ras/ppp/engine/lcp.h) */
#define LCP_N_MRU               (1u << LCP_OPTION_MRU)
#define LCP_N_ACCM              (1u << LCP_OPTION_ACCM)
#define LCP_N_AUTHENT           (1u << LCP_OPTION_AUTHENT)
#define LCP_N_MAGIC             (1u << LCP_OPTION_MAGIC)
#define LCP_N_PFC               (1u << LCP_OPTION_PFC)
#define LCP_N_ACFC              (1u << LCP_OPTION_ACFC)
#define LCP_N_CALLBACK          (1u << LCP_OPTION_CALLBACK)
#define LCP_N_MRRU              (1u << LCP_OPTION_MRRU)
#define LCP_N_SHORT_SEQ         (1u << LCP_OPTION_SHORT_SEQ)
#define LCP_N_ENDPOINT          (1u << LCP_OPTION_ENDPOINT)
#define LCP_N_LINK_DISCRIM      (1u << LCP_OPTION_LINK_DISCRIM)

/* Authentication protocol bitmask (net/rras/ras/ppp/engine/lcp.h) */
#define LCP_AP_FIRST            0x00000001u
#define LCP_AP_EAP              0x00000001u
#define LCP_AP_CHAP_MS_NEW      0x00000002u
#define LCP_AP_CHAP_MS          0x00000004u
#define LCP_AP_CHAP_MD5         0x00000008u
#define LCP_AP_SPAP_NEW         0x00000010u
#define LCP_AP_SPAP_OLD         0x00000020u
#define LCP_AP_PAP              0x00000040u
#define LCP_AP_MAX              0x00000080u

/* Default / limit values (net/rras/ras/ppp/engine/lcp.h) */
#define LCP_ACCM_DEFAULT        0xFFFFFFFFu
#define LCP_MRU_HI              1500u
#define LCP_MRU_LO              128u
#define LCP_DEFAULT_MRU         1500u
#define LCP_REQ_TRY             20u
#define LCP_SPAP_VERSION        0x01000001u
#define PPP_NEGOTIATE_CALLBACK  0x06u

/* PPP engine defaults (net/rras/ras/ppp/engine/ppp.h) */
#define PPP_DEF_MAXTERMINATE          2u
#define PPP_DEF_MAXCONFIGURE          10u
#define PPP_DEF_MAXFAILURE            5u
#define PPP_DEF_MAXREJECT             5u
#define PPP_DEF_RESTARTTIMER          3u
#define PPP_DEF_NEGOTIATETIME         150u
#define PPP_DEF_ECHO_REQUEST_INTERVAL 60u
#define PPP_DEF_ECHO_REQUEST_IDLE     300u
#define PPP_DEF_ECHO_NUM_MISSED_ECHOS 3u

/* PPP config mask flags (net/rras/inc/rasppp.h) */
#define PPPCFG_NegotiateSPAP          0x00000040u
#define PPPCFG_NegotiateMSCHAP        0x00000100u
#define PPPCFG_UseLcpExtensions       0x00000200u
#define PPPCFG_NegotiateMultilink     0x00000400u
#define PPPCFG_AuthenticatePeer       0x00000800u
#define PPPCFG_NegotiateBacp          0x00002000u
#define PPPCFG_AllowNoAuthentication  0x00004000u
#define PPPCFG_NegotiateEAP           0x00008000u
#define PPPCFG_NegotiatePAP           0x00010000u
#define PPPCFG_NegotiateMD5CHAP       0x00020000u
#define PPPCFG_AllowNoAuthOnDCPorts   0x00400000u
#define PPPCFG_NegotiateStrongMSCHAP  0x00800000u

/* Negotiated LCP result options (net/rras/inc/rasppp.h) */
#define PPPLCPO_PFC             0x00000001u
#define PPPLCPO_ACFC            0x00000002u
#define PPPLCPO_SSHF            0x00000004u

/* Framing bits (public/ddk/inc/ndiswan.h) */
#define PPP_MULTILINK_FRAMING          0x00000010u
#define PPP_SHORT_SEQUENCE_HDR_FORMAT  0x00000020u
#define PPP_FRAMING                    0x00000100u
#define PPP_COMPRESS_ADDRESS_CONTROL   0x00000200u
#define PPP_COMPRESS_PROTOCOL_FIELD    0x00000400u
#define PPP_ACCM_SUPPORTED             0x00000800u

/* FSM states (net/rras/ras/ppp/engine/ppp.h) */
#define FSM_INITIAL             0u
#define FSM_STARTING            1u
#define FSM_CLOSED              2u
#define FSM_STOPPED             3u
#define FSM_CLOSING             4u
#define FSM_STOPPING            5u
#define FSM_REQ_SENT            6u
#define FSM_ACK_RCVD            7u
#define FSM_ACK_SENT            8u
#define FSM_OPENED              9u

#define LCP_MAX_SESSIONS        8u
#define LCP_IO_BUF_CAP          2048u
#define LCP_MAX_AP_DATA         32u
#define LCP_MAX_ED_LEN          21u

/* Option field selector IDs for get/set helpers */
#define LCP_FIELD_NEGOTIATE     0u
#define LCP_FIELD_MRU           1u
#define LCP_FIELD_ACCM          2u
#define LCP_FIELD_AP            3u
#define LCP_FIELD_AP_DATA_SIZE  4u
#define LCP_FIELD_MAGIC         5u
#define LCP_FIELD_PFC           6u
#define LCP_FIELD_ACFC          7u
#define LCP_FIELD_CALLBACK      8u
#define LCP_FIELD_MRRU          9u
#define LCP_FIELD_SHORT_SEQ     10u
#define LCP_FIELD_ED_LEN        11u
#define LCP_FIELD_LINK_DISCRIM  12u
#define LCP_FIELD_WILL_NEG      13u
#define LCP_FIELD_APS_AVAIL     14u
#define LCP_FIELD_LAST_AP_TRIED 15u

/* Statistics selector IDs */
#define LCP_STAT_TX_CONFIG_REQ    0u
#define LCP_STAT_RX_CONFIG_REQ    1u
#define LCP_STAT_TX_CONFIG_ACK    2u
#define LCP_STAT_RX_CONFIG_ACK    3u
#define LCP_STAT_TX_CONFIG_NAK    4u
#define LCP_STAT_RX_CONFIG_NAK    5u
#define LCP_STAT_TX_CONFIG_REJ    6u
#define LCP_STAT_RX_CONFIG_REJ    7u
#define LCP_STAT_TX_TERM_REQ      8u
#define LCP_STAT_RX_TERM_REQ      9u
#define LCP_STAT_TX_TERM_ACK      10u
#define LCP_STAT_RX_TERM_ACK      11u
#define LCP_STAT_TX_ECHO_REQ      12u
#define LCP_STAT_RX_ECHO_REQ      13u
#define LCP_STAT_TX_ECHO_REPLY    14u
#define LCP_STAT_RX_ECHO_REPLY    15u
#define LCP_STAT_TX_CODE_REJ      16u
#define LCP_STAT_RX_CODE_REJ      17u
#define LCP_STAT_TX_PROT_REJ      18u
#define LCP_STAT_RX_PROT_REJ      19u
#define LCP_STAT_RX_DISCARD_REQ   20u
#define LCP_STAT_LOOPBACK_HITS    21u
#define LCP_STAT_MAGIC_CONFLICTS  22u
#define LCP_STAT_INVALID_PKTS     23u
#define LCP_STAT_COUNT            24u

/* Mirror of SizeOfOption[] in net/rras/ras/ppp/engine/lcp.c */
static const uint8_t g_size_of_option[LCP_OPTION_LIMIT + 1u] = {
    0u,                          /* 0: unused */
    PPP_OPTION_HDR_LEN + 2u,     /* 1: MRU */
    PPP_OPTION_HDR_LEN + 4u,     /* 2: ACCM */
    PPP_OPTION_HDR_LEN + 2u,     /* 3: Authentication */
    0u,                          /* 4: unused */
    PPP_OPTION_HDR_LEN + 4u,     /* 5: Magic Number */
    0u,                          /* 6: reserved */
    PPP_OPTION_HDR_LEN + 0u,     /* 7: PFC */
    PPP_OPTION_HDR_LEN + 0u,     /* 8: ACFC */
    0u, 0u, 0u, 0u,              /* 9..12: unused */
    PPP_OPTION_HDR_LEN + 1u,     /* 13: Callback */
    0u, 0u, 0u,                  /* 14..16: unused */
    PPP_OPTION_HDR_LEN + 2u,     /* 17: MRRU */
    PPP_OPTION_HDR_LEN + 0u,     /* 18: Short Sequence Header Format */
    PPP_OPTION_HDR_LEN + 0u,     /* 19: Endpoint Discriminator */
    0u, 0u, 0u,                  /* 20..22: unused */
    PPP_OPTION_HDR_LEN + 2u      /* 23: Link Discriminator */
};

/* Mirror of LCP_OPTIONS in net/rras/ras/ppp/engine/lcp.h */
typedef struct {
    uint32_t negotiate;
    uint32_t mru;
    uint32_t accm;
    uint32_t ap;
    uint32_t ap_data_size;
    uint8_t  ap_data[LCP_MAX_AP_DATA];
    uint32_t magic_number;
    uint32_t pfc;
    uint32_t acfc;
    uint32_t callback;
    uint32_t mrru;
    uint32_t short_seq;
    uint8_t  endpoint_discr[LCP_MAX_ED_LEN];
    uint32_t ed_len;
    uint32_t link_discrim;
} lcp_options_t;

/* Mirror of LCP_SIDE in net/rras/ras/ppp/engine/lcp.h */
typedef struct {
    uint32_t      will_negotiate;
    uint32_t      aps_available;
    uint32_t      last_ap_tried;
    uint32_t      old_last_ap_tried;
    lcp_options_t want;
    lcp_options_t work;
} lcp_side_t;

/* Mirror of LCPCB in net/rras/ras/ppp/engine/lcp.h plus FSM & counters */
typedef struct {
    uint32_t   in_use;
    uint32_t   f_server;
    uint32_t   f_router;
    uint32_t   f_cbcp_loaded;
    uint32_t   config_mask;
    uint32_t   framing_bits_cap;
    uint32_t   max_frame_size;
    uint32_t   max_reconstructed;
    uint32_t   desired_accm;
    uint32_t   mru_failure_count;
    uint32_t   magic_failure_count;
    uint32_t   fsm_state;
    uint32_t   last_id;
    uint32_t   last_tx_len;
    uint32_t   last_tx_code;
    uint32_t   last_tx_id;
    uint32_t   rng_state;
    lcp_side_t local;
    lcp_side_t remote;
    uint32_t   stats[LCP_STAT_COUNT];
} lcp_cb_t;

static lcp_cb_t g_sessions[LCP_MAX_SESSIONS];
static uint8_t  g_io_buf[LCP_IO_BUF_CAP];
static uint8_t  g_out_buf[LCP_IO_BUF_CAP];
static uint8_t  g_req_scratch[LCP_DEFAULT_MRU];
static uint16_t g_next_link_discrim = 0u;
static uint8_t  g_ed_bump = 0u;

/* Static byte helpers to avoid emitting libc memcpy/memset/memcmp */
static void lcp_zero(void *dst, uint32_t n) {
    uint8_t *p = (uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

static void lcp_copy(void *dst, const void *src, uint32_t n) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

static int32_t lcp_cmp(const void *a, const void *b, uint32_t n) {
    const uint8_t *pa = (const uint8_t *)a;
    const uint8_t *pb = (const uint8_t *)b;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        if (pa[i] != pb[i]) {
            return (pa[i] < pb[i]) ? -1 : 1;
        }
    }
    return 0;
}

static void host_to_wire16(uint32_t v, uint8_t *out) {
    out[0] = (uint8_t)((v >> 8) & 0xFFu);
    out[1] = (uint8_t)(v & 0xFFu);
}

static void host_to_wire32(uint32_t v, uint8_t *out) {
    out[0] = (uint8_t)((v >> 24) & 0xFFu);
    out[1] = (uint8_t)((v >> 16) & 0xFFu);
    out[2] = (uint8_t)((v >> 8) & 0xFFu);
    out[3] = (uint8_t)(v & 0xFFu);
}

static uint32_t wire_to_host16(const uint8_t *in) {
    return ((uint32_t)in[0] << 8) | (uint32_t)in[1];
}

static uint32_t wire_to_host32(const uint8_t *in) {
    return ((uint32_t)in[0] << 24) |
           ((uint32_t)in[1] << 16) |
           ((uint32_t)in[2] << 8)  |
           (uint32_t)in[3];
}

/* Deterministic 32-bit LCG (no 64-bit math) producing 15-bit rand() chunks */
static uint32_t lcp_rand15(lcp_cb_t *cb) {
    cb->rng_state = cb->rng_state * 214013u + 2531011u;
    return (cb->rng_state >> 16) & 0x7FFFu;
}

static uint32_t lcp_rand_magic(lcp_cb_t *cb, uint32_t fallback) {
    uint32_t hi = lcp_rand15(cb);
    uint32_t lo = lcp_rand15(cb);
    uint32_t m = (hi << 16) + lo;
    if (m == 0u) {
        m = fallback;
    }
    return m;
}

static lcp_cb_t *get_cb(uint32_t sid) {
    if (sid >= LCP_MAX_SESSIONS) {
        return (lcp_cb_t *)0;
    }
    return &g_sessions[sid];
}

/* Mirror of LcpDefault in net/rras/ras/ppp/engine/lcp.c */
static void lcp_init_default_options(lcp_options_t *opt) {
    lcp_zero(opt, (uint32_t)sizeof(lcp_options_t));
    opt->mru = LCP_DEFAULT_MRU;
    opt->accm = LCP_ACCM_DEFAULT;
    opt->mrru = LCP_DEFAULT_MRU;
}

/* Mirror of MakeAuthProtocolOption in net/rras/ras/ppp/engine/lcp.c */
static void lcp_make_auth_protocol_option(lcp_side_t *side) {
    switch (side->last_ap_tried) {
    case LCP_AP_EAP:
        side->work.ap = PPP_EAP_PROTOCOL;
        side->work.ap_data_size = 0u;
        break;

    case LCP_AP_CHAP_MS_NEW:
        side->work.ap = PPP_CHAP_PROTOCOL;
        side->work.ap_data_size = 1u;
        side->work.ap_data[0] = PPP_CHAP_DIGEST_MSEXT_NEW;
        break;

    case LCP_AP_CHAP_MD5:
        side->work.ap = PPP_CHAP_PROTOCOL;
        side->work.ap_data_size = 1u;
        side->work.ap_data[0] = PPP_CHAP_DIGEST_MD5;
        break;

    case LCP_AP_SPAP_NEW:
        side->work.ap = PPP_SPAP_NEW_PROTOCOL;
        side->work.ap_data_size = 4u;
        host_to_wire32(LCP_SPAP_VERSION, side->work.ap_data);
        break;

    case LCP_AP_PAP:
        side->work.ap = PPP_PAP_PROTOCOL;
        side->work.ap_data_size = 0u;
        break;

    case LCP_AP_CHAP_MS:
    default:
        side->work.ap = PPP_CHAP_PROTOCOL;
        side->work.ap_data_size = 1u;
        side->work.ap_data[0] = PPP_CHAP_DIGEST_MSEXT;
        break;
    }
}

/* Mirror of LcpNegotiate in net/rras/ras/ppp/engine/lcp.c */
static uint32_t lcp_base_negotiate_mask(void) {
    return LCP_N_MRU | LCP_N_ACCM | LCP_N_MAGIC | LCP_N_PFC | LCP_N_ACFC;
}

static uint32_t lcp_next_weakest_ap(uint32_t cur, uint32_t avail) {
    uint32_t idx;
    if (cur == 0u) {
        cur = LCP_AP_FIRST;
    }
    for (idx = 1u; ((cur << idx) & LCP_AP_MAX) == 0u && idx < 8u; idx++) {
        uint32_t cand = cur << idx;
        if ((cand & avail) != 0u) {
            return cand;
        }
    }
    return cur;
}

/* Mirror of MakeOption in net/rras/ras/ppp/engine/lcp.c */
static uint32_t lcp_make_option_internal(
    const lcp_options_t *opt,
    uint32_t opt_type,
    uint8_t *out,
    uint32_t out_cap,
    uint32_t *out_len
) {
    uint32_t base_len;
    uint32_t total_len;

    if (opt_type == 0u || opt_type > LCP_OPTION_LIMIT) {
        return ERROR_INVALID_PARAMETER;
    }
    base_len = (uint32_t)g_size_of_option[opt_type];
    if (base_len == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    if (out_cap < base_len) {
        return ERROR_BUFFER_TOO_SMALL;
    }

    total_len = base_len;
    out[0] = (uint8_t)opt_type;
    out[1] = (uint8_t)base_len;

    switch (opt_type) {
    case LCP_OPTION_MRU:
        host_to_wire16(opt->mru, out + 2);
        break;

    case LCP_OPTION_ACCM:
        host_to_wire32(opt->accm, out + 2);
        break;

    case LCP_OPTION_AUTHENT:
        host_to_wire16(opt->ap, out + 2);
        total_len = base_len + opt->ap_data_size;
        if (out_cap < total_len) {
            return ERROR_BUFFER_TOO_SMALL;
        }
        if (opt->ap_data_size > 0u) {
            lcp_copy(out + 4, opt->ap_data, opt->ap_data_size);
        }
        out[1] = (uint8_t)total_len;
        break;

    case LCP_OPTION_MAGIC:
        host_to_wire32(opt->magic_number, out + 2);
        break;

    case LCP_OPTION_PFC:
    case LCP_OPTION_ACFC:
    case LCP_OPTION_SHORT_SEQ:
        break;

    case LCP_OPTION_CALLBACK:
        out[2] = (uint8_t)(opt->callback & 0xFFu);
        break;

    case LCP_OPTION_MRRU:
        host_to_wire16(opt->mrru, out + 2);
        break;

    case LCP_OPTION_ENDPOINT:
        total_len = base_len + opt->ed_len;
        if (out_cap < total_len) {
            return ERROR_BUFFER_TOO_SMALL;
        }
        if (opt->ed_len > 0u) {
            lcp_copy(out + 2, opt->endpoint_discr, opt->ed_len);
        }
        out[1] = (uint8_t)total_len;
        break;

    case LCP_OPTION_LINK_DISCRIM:
        host_to_wire16(opt->link_discrim, out + 2);
        break;

    default:
        return ERROR_INVALID_PARAMETER;
    }

    *out_len = total_len;
    return NO_ERROR;
}

/* Mirror of BuildOptionList in net/rras/ras/ppp/engine/lcp.c */
static uint32_t lcp_build_option_list(
    uint8_t *out,
    uint32_t cap,
    uint32_t *written,
    const lcp_options_t *opt,
    uint32_t neg_mask
) {
    uint32_t opt_type;
    uint32_t used = 0u;

    for (opt_type = 1u; opt_type <= LCP_OPTION_LIMIT; opt_type++) {
        if ((neg_mask & (1u << opt_type)) != 0u) {
            uint32_t opt_len = 0u;
            uint32_t rc = lcp_make_option_internal(
                opt, opt_type, out + used, cap - used, &opt_len
            );
            if (rc != NO_ERROR) {
                return rc;
            }
            used += opt_len;
        }
    }

    *written = used;
    return NO_ERROR;
}

/* Mirror of CheckOption in net/rras/ras/ppp/engine/lcp.c */
static uint32_t lcp_check_option(
    lcp_cb_t *cb,
    lcp_side_t *side,
    const uint8_t *opt_bytes,
    uint32_t making_result
) {
    uint32_t opt_type = (uint32_t)opt_bytes[0];
    uint32_t opt_len  = (uint32_t)opt_bytes[1];
    uint32_t ret = CONFIG_ACK;

    if (opt_type == 0u || opt_type > LCP_OPTION_LIMIT) {
        return CONFIG_REJ;
    }
    if (g_size_of_option[opt_type] == 0u) {
        return CONFIG_REJ;
    }
    if (opt_len < (uint32_t)g_size_of_option[opt_type]) {
        return CONFIG_REJ;
    }
    if ((side->will_negotiate & (1u << opt_type)) == 0u) {
        return CONFIG_REJ;
    }

    switch (opt_type) {
    case LCP_OPTION_MRU:
        side->work.mru = wire_to_host16(opt_bytes + 2);
        if (!making_result) {
            if (side->work.mru > side->want.mru) {
                if (side->work.mru <= LCP_DEFAULT_MRU) {
                    if (cb->mru_failure_count > 0u) {
                        cb->mru_failure_count--;
                    }
                    if (cb->mru_failure_count == 0u) {
                        break;
                    }
                }
                side->work.mru = side->want.mru;
                ret = CONFIG_NAK;
            }
        }
        break;

    case LCP_OPTION_ACCM:
        side->work.accm = wire_to_host32(opt_bytes + 2);
        if (!making_result) {
            if (side->work.accm != (side->work.accm | side->want.accm)) {
                side->work.accm |= side->want.accm;
                ret = CONFIG_NAK;
            }
        }
        break;

    case LCP_OPTION_AUTHENT: {
        uint32_t data_sz = 0u;
        side->work.ap = wire_to_host16(opt_bytes + 2);
        if (opt_len > PPP_OPTION_HDR_LEN + 2u) {
            data_sz = opt_len - (PPP_OPTION_HDR_LEN + 2u);
            if (data_sz > LCP_MAX_AP_DATA) {
                data_sz = LCP_MAX_AP_DATA;
            }
            side->work.ap_data_size = data_sz;
            lcp_copy(side->work.ap_data, opt_bytes + 4, data_sz);
        } else {
            side->work.ap_data_size = 0u;
        }
        side->old_last_ap_tried = side->last_ap_tried;

        switch (side->work.ap) {
        case PPP_CHAP_PROTOCOL:
            if ((side->aps_available &
                 (LCP_AP_CHAP_MS | LCP_AP_CHAP_MD5 | LCP_AP_CHAP_MS_NEW)) == 0u) {
                ret = CONFIG_NAK;
                break;
            }
            if (opt_len < PPP_OPTION_HDR_LEN + 3u) {
                side->last_ap_tried = 0u;
                ret = CONFIG_NAK;
                break;
            }
            if (side->work.ap_data[0] == PPP_CHAP_DIGEST_MSEXT) {
                if ((side->aps_available & LCP_AP_CHAP_MS) == 0u) {
                    ret = CONFIG_NAK;
                }
            } else if (side->work.ap_data[0] == PPP_CHAP_DIGEST_MSEXT_NEW) {
                if ((side->aps_available & LCP_AP_CHAP_MS_NEW) == 0u) {
                    ret = CONFIG_NAK;
                }
            } else if (side->work.ap_data[0] == PPP_CHAP_DIGEST_MD5) {
                if ((side->aps_available & LCP_AP_CHAP_MD5) == 0u) {
                    ret = CONFIG_NAK;
                }
            } else {
                ret = CONFIG_NAK;
            }
            break;

        case PPP_PAP_PROTOCOL:
            if ((side->aps_available & LCP_AP_PAP) == 0u) {
                ret = CONFIG_NAK;
            }
            break;

        case PPP_EAP_PROTOCOL:
            if ((side->aps_available & LCP_AP_EAP) == 0u) {
                ret = CONFIG_NAK;
            }
            break;

        case PPP_SPAP_NEW_PROTOCOL:
            if ((side->aps_available & LCP_AP_SPAP_NEW) == 0u) {
                ret = CONFIG_NAK;
                break;
            }
            if (opt_len < PPP_OPTION_HDR_LEN + 6u ||
                wire_to_host32(side->work.ap_data) != LCP_SPAP_VERSION) {
                ret = CONFIG_NAK;
                if (making_result) {
                    side->last_ap_tried = (LCP_AP_SPAP_NEW >> 1);
                }
            }
            break;

        default:
            ret = CONFIG_NAK;
            break;
        }

        if (ret == CONFIG_NAK) {
            side->last_ap_tried = lcp_next_weakest_ap(
                side->last_ap_tried, side->aps_available
            );
            lcp_make_auth_protocol_option(side);
        }
        break;
    }

    case LCP_OPTION_MAGIC:
        side->work.magic_number = wire_to_host32(opt_bytes + 2);
        if (making_result) {
            if (side->work.magic_number == cb->local.work.magic_number ||
                side->work.magic_number == 0u) {
                if (side->work.magic_number == cb->local.work.magic_number) {
                    cb->magic_failure_count++;
                    cb->stats[LCP_STAT_MAGIC_CONFLICTS]++;
                }
                side->work.magic_number = lcp_rand_magic(cb, 48u);
                ret = CONFIG_NAK;
            }
        } else {
            if (side->work.magic_number == cb->remote.work.magic_number) {
                cb->magic_failure_count++;
                cb->stats[LCP_STAT_MAGIC_CONFLICTS]++;
                side->work.magic_number = lcp_rand_magic(cb, 93u);
                ret = CONFIG_NAK;
            }
        }
        break;

    case LCP_OPTION_PFC:
        side->work.pfc = 1u;
        if (side->want.pfc == 0u) {
            ret = CONFIG_REJ;
        }
        break;

    case LCP_OPTION_ACFC:
        side->work.acfc = 1u;
        if (side->want.acfc == 0u) {
            ret = CONFIG_REJ;
        }
        break;

    case LCP_OPTION_CALLBACK:
        side->work.callback = (uint32_t)opt_bytes[2];
        if (!cb->f_cbcp_loaded) {
            ret = CONFIG_REJ;
        } else if (side->work.callback != PPP_NEGOTIATE_CALLBACK) {
            if (making_result) {
                side->work.callback = PPP_NEGOTIATE_CALLBACK;
                ret = CONFIG_NAK;
            } else {
                ret = CONFIG_REJ;
            }
        }
        break;

    case LCP_OPTION_MRRU:
        side->work.mrru = wire_to_host16(opt_bytes + 2);
        if (making_result) {
            if (side->work.mrru < side->want.mrru) {
                side->work.mrru = side->want.mrru;
                ret = CONFIG_NAK;
            }
        } else {
            if (side->work.mrru > side->want.mrru) {
                side->work.mrru = side->want.mrru;
                ret = CONFIG_NAK;
            }
        }
        break;

    case LCP_OPTION_SHORT_SEQ:
        side->work.short_seq = 1u;
        if (side->want.short_seq == 0u) {
            ret = CONFIG_REJ;
        }
        break;

    case LCP_OPTION_ENDPOINT:
        if (!making_result) {
            break;
        }
        lcp_zero(side->work.endpoint_discr, LCP_MAX_ED_LEN);
        {
            uint32_t ed_sz = opt_len - PPP_OPTION_HDR_LEN;
            if (ed_sz > LCP_MAX_ED_LEN) {
                ed_sz = LCP_MAX_ED_LEN;
            }
            side->work.ed_len = ed_sz;
            if (ed_sz > 0u) {
                lcp_copy(side->work.endpoint_discr, opt_bytes + 2, ed_sz);
            }
        }
        break;

    case LCP_OPTION_LINK_DISCRIM:
        side->work.link_discrim = wire_to_host16(opt_bytes + 2);
        break;

    default:
        ret = CONFIG_REJ;
        break;
    }

    return ret;
}

static uint32_t lcp_apply_begin_config(lcp_cb_t *cb) {
    cb->mru_failure_count = 2u;
    cb->magic_failure_count = 0u;
    cb->fsm_state = FSM_INITIAL;
    lcp_zero(cb->stats, (uint32_t)sizeof(cb->stats));

    lcp_init_default_options(&cb->local.want);
    lcp_init_default_options(&cb->remote.want);
    lcp_init_default_options(&cb->local.work);
    lcp_init_default_options(&cb->remote.work);

    cb->local.will_negotiate = lcp_base_negotiate_mask();
    cb->remote.will_negotiate = lcp_base_negotiate_mask();
    cb->local.aps_available = 0u;
    cb->remote.aps_available = 0u;
    cb->local.last_ap_tried = 0u;
    cb->local.old_last_ap_tried = 0u;
    cb->remote.last_ap_tried = 0u;
    cb->remote.old_last_ap_tried = 0u;

    if (cb->max_frame_size == 0u) {
        cb->max_frame_size = LCP_DEFAULT_MRU;
    }
    cb->local.want.mru = cb->max_frame_size;
    cb->remote.want.mru = cb->max_frame_size;
    cb->local.want.negotiate = LCP_N_MAGIC;
    cb->remote.want.negotiate = LCP_N_MAGIC;

    if (cb->max_frame_size != LCP_DEFAULT_MRU) {
        cb->local.want.negotiate |= LCP_N_MRU;
        cb->remote.want.negotiate |= LCP_N_MRU;
    }
    if ((cb->framing_bits_cap & PPP_COMPRESS_ADDRESS_CONTROL) != 0u) {
        cb->local.want.acfc = 1u;
        cb->local.want.negotiate |= LCP_N_ACFC;
        cb->remote.want.acfc = 1u;
        cb->remote.want.negotiate |= LCP_N_ACFC;
    }
    if ((cb->framing_bits_cap & PPP_COMPRESS_PROTOCOL_FIELD) != 0u) {
        cb->local.want.pfc = 1u;
        cb->local.want.negotiate |= LCP_N_PFC;
        cb->remote.want.pfc = 1u;
        cb->remote.want.negotiate |= LCP_N_PFC;
    }
    if ((cb->framing_bits_cap & PPP_ACCM_SUPPORTED) != 0u) {
        cb->local.want.accm = cb->desired_accm;
        cb->local.want.negotiate |= LCP_N_ACCM;
    }

    if ((cb->config_mask & PPPCFG_NegotiateMultilink) != 0u) {
        cb->local.want.negotiate |= LCP_N_ENDPOINT | LCP_N_MRRU;
        cb->remote.want.negotiate |= LCP_N_ENDPOINT | LCP_N_MRRU;
        cb->local.want.mrru =
            (cb->max_reconstructed != 0u) ? cb->max_reconstructed : LCP_DEFAULT_MRU;
        cb->remote.want.mrru = LCP_DEFAULT_MRU;
        cb->local.want.ed_len = 7u;
        cb->local.want.endpoint_discr[0] = 3u;
        cb->local.want.endpoint_discr[6] = g_ed_bump++;

        if ((cb->framing_bits_cap & PPP_SHORT_SEQUENCE_HDR_FORMAT) != 0u) {
            cb->local.want.short_seq = 1u;
            cb->local.want.negotiate |= LCP_N_SHORT_SEQ;
            cb->remote.want.short_seq = 1u;
            cb->remote.want.negotiate |= LCP_N_SHORT_SEQ;
        }
        cb->local.will_negotiate |= (LCP_N_SHORT_SEQ | LCP_N_ENDPOINT | LCP_N_MRRU);
        cb->remote.will_negotiate |= (LCP_N_SHORT_SEQ | LCP_N_ENDPOINT | LCP_N_MRRU);

        if ((cb->config_mask & PPPCFG_NegotiateBacp) != 0u) {
            cb->local.want.link_discrim = (uint32_t)(g_next_link_discrim++);
            cb->remote.want.link_discrim = 0u;
            cb->local.want.negotiate |= LCP_N_LINK_DISCRIM;
            cb->remote.want.negotiate |= LCP_N_LINK_DISCRIM;
            cb->local.will_negotiate |= LCP_N_LINK_DISCRIM;
            cb->remote.will_negotiate |= LCP_N_LINK_DISCRIM;
        }
    }

    if (cb->f_cbcp_loaded) {
        if ((cb->config_mask & PPPCFG_UseLcpExtensions) != 0u) {
            cb->local.want.negotiate |= LCP_N_CALLBACK;
            cb->local.want.callback = PPP_NEGOTIATE_CALLBACK;
        }
        cb->local.will_negotiate |= LCP_N_CALLBACK;
        cb->remote.will_negotiate |= LCP_N_CALLBACK;
    }

    if ((cb->config_mask & PPPCFG_NegotiatePAP) != 0u) {
        cb->local.aps_available |= LCP_AP_PAP;
        cb->remote.aps_available |= LCP_AP_PAP;
    }
    if ((cb->config_mask & PPPCFG_NegotiateMD5CHAP) != 0u) {
        cb->local.aps_available |= LCP_AP_CHAP_MD5;
        cb->remote.aps_available |= LCP_AP_CHAP_MD5;
    }
    if ((cb->config_mask & PPPCFG_NegotiateMSCHAP) != 0u) {
        cb->local.aps_available |= LCP_AP_CHAP_MS;
        cb->remote.aps_available |= LCP_AP_CHAP_MS;
    }
    if ((cb->config_mask & PPPCFG_NegotiateEAP) != 0u) {
        cb->local.aps_available |= LCP_AP_EAP;
        cb->remote.aps_available |= LCP_AP_EAP;
    }
    if ((cb->config_mask & PPPCFG_NegotiateSPAP) != 0u) {
        cb->local.aps_available |= LCP_AP_SPAP_NEW;
        cb->remote.aps_available |= LCP_AP_SPAP_NEW;
    }
    if ((cb->config_mask & PPPCFG_NegotiateStrongMSCHAP) != 0u) {
        cb->local.aps_available |= LCP_AP_CHAP_MS_NEW;
        cb->remote.aps_available |= LCP_AP_CHAP_MS_NEW;
    }
    if ((cb->config_mask & PPPCFG_AllowNoAuthOnDCPorts) != 0u) {
        cb->local.aps_available = 0u;
        cb->remote.aps_available = 0u;
    }

    if (cb->local.aps_available == 0u &&
        (cb->config_mask & PPPCFG_AllowNoAuthentication) == 0u &&
        (cb->f_server || cb->f_router)) {
        return ERROR_NO_AUTH_PROTOCOL_AVAILABLE;
    }

    if (cb->local.aps_available > 0u &&
        (cb->f_server ||
         (cb->f_router && (cb->config_mask & PPPCFG_AuthenticatePeer) != 0u))) {
        cb->local.want.negotiate |= LCP_N_AUTHENT;
        cb->local.will_negotiate |= LCP_N_AUTHENT;
    }

    if (!cb->f_server) {
        if ((cb->remote.aps_available & ~(LCP_AP_CHAP_MS_NEW | LCP_AP_EAP)) == 0u &&
            cb->remote.aps_available != 0u) {
            cb->remote.will_negotiate |= LCP_N_AUTHENT;
            cb->remote.want.negotiate |= LCP_N_AUTHENT;
        }
    }

    if (cb->remote.aps_available > 0u) {
        cb->remote.will_negotiate |= LCP_N_AUTHENT;
    }

    return NO_ERROR;
}

#define WASM_EXPORT __attribute__((visibility("default")))

/* ========================================================================
 * Exported WASM API (uint32_t / uint8_t parameters only)
 * ======================================================================== */

WASM_EXPORT uint32_t ppplcp_get_buf_ptr(void) {
    return (uint32_t)g_io_buf;
}

WASM_EXPORT uint32_t ppplcp_get_out_ptr(void) {
    return (uint32_t)g_out_buf;
}

WASM_EXPORT uint32_t ppplcp_get_buf_cap(void) {
    return LCP_IO_BUF_CAP;
}

WASM_EXPORT uint32_t ppplcp_option_min_size(uint32_t opt_type) {
    if (opt_type > LCP_OPTION_LIMIT) {
        return 0u;
    }
    return (uint32_t)g_size_of_option[opt_type];
}

/* Return key NT 5.1 LCP/PPP constants by selector */
WASM_EXPORT uint32_t ppplcp_get_const(uint32_t id) {
    switch (id) {
    case 0u:  return PPP_LCP_PROTOCOL;
    case 1u:  return LCP_DEFAULT_MRU;
    case 2u:  return LCP_MRU_LO;
    case 3u:  return LCP_MRU_HI;
    case 4u:  return LCP_ACCM_DEFAULT;
    case 5u:  return LCP_REQ_TRY;
    case 6u:  return LCP_SPAP_VERSION;
    case 7u:  return PPP_NEGOTIATE_CALLBACK;
    case 8u:  return PPP_DEF_MAXCONFIGURE;
    case 9u:  return PPP_DEF_MAXTERMINATE;
    case 10u: return PPP_DEF_MAXFAILURE;
    case 11u: return PPP_DEF_MAXREJECT;
    case 12u: return PPP_DEF_RESTARTTIMER;
    case 13u: return PPP_DEF_NEGOTIATETIME;
    case 14u: return PPP_DEF_ECHO_REQUEST_INTERVAL;
    case 15u: return PPP_DEF_ECHO_REQUEST_IDLE;
    case 16u: return PPP_DEF_ECHO_NUM_MISSED_ECHOS;
    case 17u: return ERROR_PPP_INVALID_PACKET;
    case 18u: return ERROR_PPP_LOOPBACK_DETECTED;
    case 19u: return ERROR_NO_AUTH_PROTOCOL_AVAILABLE;
    case 20u: return ERROR_PEER_REFUSED_AUTH;
    default:  return 0u;
    }
}

WASM_EXPORT uint32_t ppplcp_begin(
    uint32_t sid,
    uint32_t f_server,
    uint32_t f_router,
    uint32_t config_mask,
    uint32_t framing_bits,
    uint32_t max_frame_size,
    uint32_t desired_accm,
    uint32_t f_cbcp_loaded
) {
    lcp_cb_t *cb = get_cb(sid);
    uint32_t rc;
    if (cb == (lcp_cb_t *)0) {
        return ERROR_INVALID_PARAMETER;
    }
    lcp_zero(cb, (uint32_t)sizeof(lcp_cb_t));
    cb->in_use = 1u;
    cb->f_server = f_server ? 1u : 0u;
    cb->f_router = f_router ? 1u : 0u;
    cb->f_cbcp_loaded = f_cbcp_loaded ? 1u : 0u;
    cb->config_mask = config_mask;
    cb->framing_bits_cap = framing_bits;
    cb->max_frame_size = max_frame_size;
    cb->max_reconstructed = max_frame_size;
    cb->desired_accm = desired_accm;
    cb->rng_state = 0x13579BDFu ^ (sid * 0x9E3779B1u);
    rc = lcp_apply_begin_config(cb);
    if (rc != NO_ERROR) {
        cb->in_use = 0u;
    }
    return rc;
}

WASM_EXPORT uint32_t ppplcp_end(uint32_t sid) {
    lcp_cb_t *cb = get_cb(sid);
    if (cb == (lcp_cb_t *)0) {
        return ERROR_INVALID_PARAMETER;
    }
    lcp_zero(cb, (uint32_t)sizeof(lcp_cb_t));
    return NO_ERROR;
}

WASM_EXPORT uint32_t ppplcp_set_seed(uint32_t sid, uint32_t seed) {
    lcp_cb_t *cb = get_cb(sid);
    if (cb == (lcp_cb_t *)0 || !cb->in_use) {
        return ERROR_INVALID_PARAMETER;
    }
    cb->rng_state = seed;
    return NO_ERROR;
}

/* Mirror of LcpReset in net/rras/ras/ppp/engine/lcp.c */
WASM_EXPORT uint32_t ppplcp_reset(uint32_t sid) {
    lcp_cb_t *cb = get_cb(sid);
    uint32_t idx;

    if (cb == (lcp_cb_t *)0 || !cb->in_use) {
        return ERROR_INVALID_PARAMETER;
    }
    if (cb->local.aps_available == 0u &&
        (cb->config_mask & PPPCFG_AllowNoAuthentication) == 0u &&
        (cb->f_server || cb->f_router)) {
        return ERROR_NO_AUTH_PROTOCOL_AVAILABLE;
    }

    cb->magic_failure_count = 0u;
    if ((cb->local.want.negotiate & LCP_N_MAGIC) != 0u) {
        cb->local.want.magic_number = lcp_rand_magic(cb, 23u);
        cb->remote.want.magic_number = cb->local.want.magic_number + 1u;
    }

    lcp_copy(&cb->local.work, &cb->local.want, (uint32_t)sizeof(lcp_options_t));
    lcp_copy(&cb->remote.work, &cb->remote.want, (uint32_t)sizeof(lcp_options_t));

    if (cb->local.aps_available > 0u &&
        (cb->f_server ||
         (cb->f_router && (cb->config_mask & PPPCFG_AuthenticatePeer) != 0u))) {
        cb->local.last_ap_tried = LCP_AP_FIRST;
        for (idx = 0u; ((LCP_AP_FIRST << idx) & LCP_AP_MAX) == 0u; idx++) {
            uint32_t cand = LCP_AP_FIRST << idx;
            if ((cand & cb->local.aps_available) != 0u) {
                cb->local.last_ap_tried = cand;
                break;
            }
        }
        cb->local.old_last_ap_tried = cb->local.last_ap_tried;
        lcp_make_auth_protocol_option(&cb->local);
    }

    if (cb->remote.aps_available > 0u) {
        cb->remote.last_ap_tried = LCP_AP_FIRST;
        for (idx = 0u; ((LCP_AP_FIRST << idx) & LCP_AP_MAX) == 0u; idx++) {
            uint32_t cand = LCP_AP_FIRST << idx;
            if ((cand & cb->remote.aps_available) != 0u) {
                cb->remote.last_ap_tried = (cand == LCP_AP_FIRST) ? 0u : (cand >> 1);
                cb->remote.old_last_ap_tried = cb->remote.last_ap_tried;
                break;
            }
        }
    }

    cb->fsm_state = FSM_STARTING;
    return NO_ERROR;
}

WASM_EXPORT uint32_t ppplcp_get_state(uint32_t sid) {
    lcp_cb_t *cb = get_cb(sid);
    if (cb == (lcp_cb_t *)0) {
        return 0u;
    }
    return cb->fsm_state;
}

WASM_EXPORT uint32_t ppplcp_set_state(uint32_t sid, uint32_t state) {
    lcp_cb_t *cb = get_cb(sid);
    if (cb == (lcp_cb_t *)0 || !cb->in_use || state > FSM_OPENED) {
        return ERROR_INVALID_PARAMETER;
    }
    cb->fsm_state = state;
    return NO_ERROR;
}

WASM_EXPORT uint32_t ppplcp_get_last_len(uint32_t sid) {
    lcp_cb_t *cb = get_cb(sid);
    return cb ? cb->last_tx_len : 0u;
}

WASM_EXPORT uint32_t ppplcp_get_last_code(uint32_t sid) {
    lcp_cb_t *cb = get_cb(sid);
    return cb ? cb->last_tx_code : 0u;
}

WASM_EXPORT uint32_t ppplcp_get_last_id(uint32_t sid) {
    lcp_cb_t *cb = get_cb(sid);
    return cb ? cb->last_tx_id : 0u;
}

WASM_EXPORT uint32_t ppplcp_get_stat(uint32_t sid, uint32_t stat_id) {
    lcp_cb_t *cb = get_cb(sid);
    if (cb == (lcp_cb_t *)0 || stat_id >= LCP_STAT_COUNT) {
        return 0u;
    }
    return cb->stats[stat_id];
}

static uint32_t get_side_field(const lcp_side_t *side, uint32_t is_work, uint32_t field) {
    const lcp_options_t *o = is_work ? &side->work : &side->want;
    switch (field) {
    case LCP_FIELD_NEGOTIATE:     return o->negotiate;
    case LCP_FIELD_MRU:           return o->mru;
    case LCP_FIELD_ACCM:          return o->accm;
    case LCP_FIELD_AP:            return o->ap;
    case LCP_FIELD_AP_DATA_SIZE:  return o->ap_data_size;
    case LCP_FIELD_MAGIC:         return o->magic_number;
    case LCP_FIELD_PFC:           return o->pfc;
    case LCP_FIELD_ACFC:          return o->acfc;
    case LCP_FIELD_CALLBACK:      return o->callback;
    case LCP_FIELD_MRRU:          return o->mrru;
    case LCP_FIELD_SHORT_SEQ:     return o->short_seq;
    case LCP_FIELD_ED_LEN:        return o->ed_len;
    case LCP_FIELD_LINK_DISCRIM:  return o->link_discrim;
    case LCP_FIELD_WILL_NEG:      return side->will_negotiate;
    case LCP_FIELD_APS_AVAIL:     return side->aps_available;
    case LCP_FIELD_LAST_AP_TRIED: return side->last_ap_tried;
    default:                      return 0u;
    }
}

static uint32_t set_side_field(lcp_side_t *side, uint32_t is_work, uint32_t field, uint32_t val) {
    lcp_options_t *o = is_work ? &side->work : &side->want;
    switch (field) {
    case LCP_FIELD_NEGOTIATE:     o->negotiate = val; break;
    case LCP_FIELD_MRU:           o->mru = val; break;
    case LCP_FIELD_ACCM:          o->accm = val; break;
    case LCP_FIELD_AP:            o->ap = val; break;
    case LCP_FIELD_AP_DATA_SIZE:
        if (val > LCP_MAX_AP_DATA) {
            return ERROR_INVALID_PARAMETER;
        }
        o->ap_data_size = val;
        break;
    case LCP_FIELD_MAGIC:         o->magic_number = val; break;
    case LCP_FIELD_PFC:           o->pfc = val ? 1u : 0u; break;
    case LCP_FIELD_ACFC:          o->acfc = val ? 1u : 0u; break;
    case LCP_FIELD_CALLBACK:      o->callback = val; break;
    case LCP_FIELD_MRRU:          o->mrru = val; break;
    case LCP_FIELD_SHORT_SEQ:     o->short_seq = val ? 1u : 0u; break;
    case LCP_FIELD_ED_LEN:
        if (val > LCP_MAX_ED_LEN) {
            return ERROR_INVALID_PARAMETER;
        }
        o->ed_len = val;
        break;
    case LCP_FIELD_LINK_DISCRIM:  o->link_discrim = val; break;
    case LCP_FIELD_WILL_NEG:      side->will_negotiate = val; break;
    case LCP_FIELD_APS_AVAIL:     side->aps_available = val; break;
    case LCP_FIELD_LAST_AP_TRIED: side->last_ap_tried = val; break;
    default:                      return ERROR_INVALID_PARAMETER;
    }
    return NO_ERROR;
}

/* side: 0=local, 1=remote; is_work: 0=want, 1=work */
WASM_EXPORT uint32_t ppplcp_get_opt(uint32_t sid, uint32_t is_remote, uint32_t is_work, uint32_t field) {
    lcp_cb_t *cb = get_cb(sid);
    if (cb == (lcp_cb_t *)0) {
        return 0u;
    }
    return get_side_field(is_remote ? &cb->remote : &cb->local, is_work, field);
}

WASM_EXPORT uint32_t ppplcp_set_opt(
    uint32_t sid,
    uint32_t is_remote,
    uint32_t is_work,
    uint32_t field,
    uint32_t val
) {
    lcp_cb_t *cb = get_cb(sid);
    if (cb == (lcp_cb_t *)0 || !cb->in_use) {
        return ERROR_INVALID_PARAMETER;
    }
    return set_side_field(is_remote ? &cb->remote : &cb->local, is_work, field, val);
}

WASM_EXPORT uint32_t ppplcp_set_endpoint_discr(uint32_t sid, uint32_t is_remote, uint32_t len) {
    lcp_cb_t *cb = get_cb(sid);
    lcp_side_t *side;
    if (cb == (lcp_cb_t *)0 || !cb->in_use || len > LCP_MAX_ED_LEN) {
        return ERROR_INVALID_PARAMETER;
    }
    side = is_remote ? &cb->remote : &cb->local;
    lcp_zero(side->want.endpoint_discr, LCP_MAX_ED_LEN);
    lcp_zero(side->work.endpoint_discr, LCP_MAX_ED_LEN);
    if (len > 0u) {
        lcp_copy(side->want.endpoint_discr, g_io_buf, len);
        lcp_copy(side->work.endpoint_discr, g_io_buf, len);
    }
    side->want.ed_len = len;
    side->work.ed_len = len;
    return NO_ERROR;
}

WASM_EXPORT uint32_t ppplcp_set_ap_data(uint32_t sid, uint32_t is_remote, uint32_t is_work, uint32_t len) {
    lcp_cb_t *cb = get_cb(sid);
    lcp_options_t *o;
    if (cb == (lcp_cb_t *)0 || !cb->in_use || len > LCP_MAX_AP_DATA) {
        return ERROR_INVALID_PARAMETER;
    }
    o = is_remote
        ? (is_work ? &cb->remote.work : &cb->remote.want)
        : (is_work ? &cb->local.work  : &cb->local.want);
    if (len > 0u) {
        lcp_copy(o->ap_data, g_io_buf, len);
    }
    o->ap_data_size = len;
    return NO_ERROR;
}

/* Build a single LCP option directly into g_out_buf; returns byte length or 0 */
WASM_EXPORT uint32_t ppplcp_make_option(uint32_t sid, uint32_t is_remote, uint32_t opt_type) {
    lcp_cb_t *cb = get_cb(sid);
    uint32_t out_len = 0u;
    if (cb == (lcp_cb_t *)0 || !cb->in_use) {
        return 0u;
    }
    if (lcp_make_option_internal(
            is_remote ? &cb->remote.work : &cb->local.work,
            opt_type, g_out_buf, LCP_IO_BUF_CAP, &out_len) != NO_ERROR) {
        return 0u;
    }
    cb->last_tx_len = out_len;
    return out_len;
}

/* Mirror of LcpMakeConfigRequest: writes CONFIG_REQ into g_out_buf */
WASM_EXPORT uint32_t ppplcp_build_config_req(uint32_t sid, uint32_t pkt_id) {
    lcp_cb_t *cb = get_cb(sid);
    uint32_t opts_len = 0u;
    uint32_t total_len;
    uint32_t rc;

    if (cb == (lcp_cb_t *)0 || !cb->in_use) {
        return ERROR_INVALID_PARAMETER;
    }

    rc = lcp_build_option_list(
        g_out_buf + PPP_CONFIG_HDR_LEN,
        LCP_IO_BUF_CAP - PPP_CONFIG_HDR_LEN,
        &opts_len,
        &cb->local.work,
        cb->local.work.negotiate
    );
    if (rc != NO_ERROR) {
        return rc;
    }

    total_len = PPP_CONFIG_HDR_LEN + opts_len;
    g_out_buf[0] = (uint8_t)CONFIG_REQ;
    g_out_buf[1] = (uint8_t)(pkt_id & 0xFFu);
    host_to_wire16(total_len, g_out_buf + 2);

    cb->last_id = pkt_id & 0xFFu;
    cb->last_tx_len = total_len;
    cb->last_tx_code = CONFIG_REQ;
    cb->last_tx_id = cb->last_id;
    cb->stats[LCP_STAT_TX_CONFIG_REQ]++;
    if (cb->fsm_state == FSM_INITIAL || cb->fsm_state == FSM_STARTING ||
        cb->fsm_state == FSM_CLOSED || cb->fsm_state == FSM_STOPPED) {
        cb->fsm_state = FSM_REQ_SENT;
    }
    return NO_ERROR;
}

/*
 * Mirror of LcpMakeConfigResult in net/rras/ras/ppp/engine/lcp.c.
 * Reads incoming CONFIG_REQ from g_io_buf[0..pkt_len], writes
 * CONFIG_ACK / CONFIG_NAK / CONFIG_REJ into g_out_buf.
 */
WASM_EXPORT uint32_t ppplcp_make_config_result(uint32_t sid, uint32_t pkt_len, uint32_t reject_naks) {
    lcp_cb_t *cb = get_cb(sid);
    uint32_t wire_len;
    uint32_t recv_off;
    uint32_t recv_rem;
    uint32_t send_off;
    uint32_t send_rem;
    uint32_t result_type = CONFIG_ACK;
    uint32_t pkt_id;

    if (cb == (lcp_cb_t *)0 || !cb->in_use) {
        return ERROR_INVALID_PARAMETER;
    }
    if (pkt_len < PPP_CONFIG_HDR_LEN || pkt_len > LCP_IO_BUF_CAP) {
        cb->stats[LCP_STAT_INVALID_PKTS]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    wire_len = wire_to_host16(g_io_buf + 2);
    if (wire_len < PPP_CONFIG_HDR_LEN || wire_len > pkt_len) {
        cb->stats[LCP_STAT_INVALID_PKTS]++;
        return ERROR_PPP_INVALID_PACKET;
    }

    pkt_id = (uint32_t)g_io_buf[1];
    cb->stats[LCP_STAT_RX_CONFIG_REQ]++;
    cb->remote.work.negotiate = 0u;

    recv_off = PPP_CONFIG_HDR_LEN;
    recv_rem = wire_len - PPP_CONFIG_HDR_LEN;
    send_off = PPP_CONFIG_HDR_LEN;
    send_rem = LCP_IO_BUF_CAP - PPP_CONFIG_HDR_LEN;

    while (recv_rem > 0u) {
        const uint8_t *recv_opt = g_io_buf + recv_off;
        uint32_t opt_type = (uint32_t)recv_opt[0];
        uint32_t opt_len = (uint32_t)recv_opt[1];
        uint32_t chk;

        if (opt_len < PPP_OPTION_HDR_LEN || opt_len > recv_rem) {
            cb->stats[LCP_STAT_INVALID_PKTS]++;
            return ERROR_PPP_INVALID_PACKET;
        }
        recv_off += opt_len;
        recv_rem -= opt_len;

        chk = lcp_check_option(cb, &cb->remote, recv_opt, 1u);

        if ((result_type == CONFIG_ACK && chk != CONFIG_ACK) ||
            (result_type == CONFIG_NAK && chk == CONFIG_REJ)) {
            result_type = chk;
            send_off = PPP_CONFIG_HDR_LEN;
            send_rem = LCP_IO_BUF_CAP - PPP_CONFIG_HDR_LEN;
        }

        if (chk != CONFIG_REJ && opt_type <= LCP_OPTION_LIMIT) {
            cb->remote.work.negotiate |= (1u << opt_type);
        }

        if (chk == result_type) {
            if (chk == CONFIG_REJ || (chk == CONFIG_NAK && reject_naks)) {
                if (send_rem < opt_len) {
                    return ERROR_BUFFER_TOO_SMALL;
                }
                lcp_copy(g_out_buf + send_off, recv_opt, opt_len);
                send_off += opt_len;
                send_rem -= opt_len;
            } else {
                uint32_t built_len = 0u;
                uint32_t rc = lcp_make_option_internal(
                    &cb->remote.work, opt_type, g_out_buf + send_off, send_rem, &built_len
                );
                if (rc != NO_ERROR) {
                    return rc;
                }
                send_off += built_len;
                send_rem -= built_len;
            }
        }
    }

    if (result_type == CONFIG_NAK && reject_naks) {
        g_out_buf[0] = (uint8_t)CONFIG_REJ;
    } else {
        g_out_buf[0] = (uint8_t)result_type;
    }
    g_out_buf[1] = (uint8_t)pkt_id;
    host_to_wire16(send_off, g_out_buf + 2);

    /* If we require peer authentication and peer omitted LCP_N_AUTHENT, NAK it */
    if (((cb->remote.want.negotiate & LCP_N_AUTHENT) & ~cb->remote.work.negotiate) != 0u) {
        if (result_type != CONFIG_REJ) {
            uint32_t auth_len = 0u;
            uint32_t rc;
            if ((cb->remote.aps_available & LCP_AP_EAP) != 0u) {
                cb->remote.last_ap_tried = LCP_AP_EAP;
            } else {
                cb->remote.last_ap_tried = LCP_AP_CHAP_MS_NEW;
            }
            lcp_make_auth_protocol_option(&cb->remote);
            if (result_type == CONFIG_ACK) {
                result_type = CONFIG_NAK;
                send_off = PPP_CONFIG_HDR_LEN;
                send_rem = LCP_IO_BUF_CAP - PPP_CONFIG_HDR_LEN;
            }
            rc = lcp_build_option_list(
                g_out_buf + send_off, send_rem, &auth_len, &cb->remote.work, LCP_N_AUTHENT
            );
            if (rc != NO_ERROR) {
                return rc;
            }
            send_off += auth_len;
            g_out_buf[0] = (uint8_t)CONFIG_NAK;
            host_to_wire16(send_off, g_out_buf + 2);
        }
    }

    if (g_out_buf[0] == (uint8_t)CONFIG_REJ) {
        cb->remote.last_ap_tried = cb->remote.old_last_ap_tried;
        cb->stats[LCP_STAT_TX_CONFIG_REJ]++;
    } else {
        cb->remote.old_last_ap_tried = cb->remote.last_ap_tried;
        if (g_out_buf[0] == (uint8_t)CONFIG_ACK) {
            cb->stats[LCP_STAT_TX_CONFIG_ACK]++;
            if (cb->fsm_state == FSM_ACK_RCVD) {
                cb->fsm_state = FSM_OPENED;
            } else if (cb->fsm_state == FSM_REQ_SENT || cb->fsm_state == FSM_ACK_SENT) {
                cb->fsm_state = FSM_ACK_SENT;
            }
        } else {
            cb->stats[LCP_STAT_TX_CONFIG_NAK]++;
            if (cb->fsm_state == FSM_ACK_SENT) {
                cb->fsm_state = FSM_REQ_SENT;
            }
        }
    }

    cb->last_tx_len = send_off;
    cb->last_tx_code = (uint32_t)g_out_buf[0];
    cb->last_tx_id = pkt_id;

    /* More than 3 magic number conflicts indicates loopback (lcp.c) */
    if (result_type == CONFIG_NAK && cb->magic_failure_count > 3u) {
        cb->stats[LCP_STAT_LOOPBACK_HITS]++;
        return ERROR_PPP_LOOPBACK_DETECTED;
    }

    return NO_ERROR;
}

/* Mirror of LcpConfigAckReceived in net/rras/ras/ppp/engine/lcp.c */
WASM_EXPORT uint32_t ppplcp_config_ack_received(uint32_t sid, uint32_t pkt_len) {
    lcp_cb_t *cb = get_cb(sid);
    uint32_t wire_len;
    uint32_t data_len;
    uint32_t req_len = 0u;
    uint32_t rc;

    if (cb == (lcp_cb_t *)0 || !cb->in_use) {
        return ERROR_INVALID_PARAMETER;
    }
    if (pkt_len < PPP_CONFIG_HDR_LEN || pkt_len > LCP_IO_BUF_CAP) {
        cb->stats[LCP_STAT_INVALID_PKTS]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    wire_len = wire_to_host16(g_io_buf + 2);
    if (wire_len < PPP_CONFIG_HDR_LEN || wire_len > pkt_len) {
        cb->stats[LCP_STAT_INVALID_PKTS]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    cb->stats[LCP_STAT_RX_CONFIG_ACK]++;
    data_len = wire_len - PPP_CONFIG_HDR_LEN;

    rc = lcp_build_option_list(
        g_req_scratch, LCP_DEFAULT_MRU, &req_len, &cb->local.work, cb->local.work.negotiate
    );
    if (rc != NO_ERROR) {
        return rc;
    }

    if (data_len != req_len) {
        /* WinCE server-side EAP ACK quirk from lcp.c */
        if (cb->f_server && cb->local.work.ap == PPP_EAP_PROTOCOL) {
            uint32_t off = PPP_CONFIG_HDR_LEN;
            uint32_t rem = data_len;
            uint32_t saw_auth = 0u;
            while (rem > 0u) {
                uint32_t ot = (uint32_t)g_io_buf[off];
                uint32_t ol = (uint32_t)g_io_buf[off + 1u];
                if (ol < PPP_OPTION_HDR_LEN || ol > rem) {
                    return ERROR_PPP_INVALID_PACKET;
                }
                if (ot > LCP_OPTION_LIMIT || ol < (uint32_t)g_size_of_option[ot]) {
                    return ERROR_PPP_INVALID_PACKET;
                }
                if (ot == LCP_OPTION_AUTHENT) {
                    saw_auth = 1u;
                    break;
                }
                off += ol;
                rem -= ol;
            }
            if (!saw_auth) {
                cb->local.last_ap_tried = lcp_next_weakest_ap(
                    LCP_AP_EAP, cb->local.aps_available
                );
                lcp_make_auth_protocol_option(&cb->local);
            }
        }
        return ERROR_PPP_INVALID_PACKET;
    }

    if (lcp_cmp(g_req_scratch, g_io_buf + PPP_CONFIG_HDR_LEN, data_len) != 0) {
        cb->stats[LCP_STAT_INVALID_PKTS]++;
        return ERROR_PPP_INVALID_PACKET;
    }

    if (cb->fsm_state == FSM_REQ_SENT) {
        cb->fsm_state = FSM_ACK_RCVD;
    } else if (cb->fsm_state == FSM_ACK_SENT) {
        cb->fsm_state = FSM_OPENED;
    }
    return NO_ERROR;
}

/* Mirror of LcpConfigNakReceived in net/rras/ras/ppp/engine/lcp.c */
WASM_EXPORT uint32_t ppplcp_config_nak_received(uint32_t sid, uint32_t pkt_len) {
    lcp_cb_t *cb = get_cb(sid);
    uint32_t wire_len;
    uint32_t off;
    uint32_t rem;

    if (cb == (lcp_cb_t *)0 || !cb->in_use) {
        return ERROR_INVALID_PARAMETER;
    }
    if (pkt_len < PPP_CONFIG_HDR_LEN || pkt_len > LCP_IO_BUF_CAP) {
        cb->stats[LCP_STAT_INVALID_PKTS]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    wire_len = wire_to_host16(g_io_buf + 2);
    if (wire_len < PPP_CONFIG_HDR_LEN || wire_len > pkt_len) {
        cb->stats[LCP_STAT_INVALID_PKTS]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    cb->stats[LCP_STAT_RX_CONFIG_NAK]++;

    off = PPP_CONFIG_HDR_LEN;
    rem = wire_len - PPP_CONFIG_HDR_LEN;
    while (rem > 0u) {
        const uint8_t *opt = g_io_buf + off;
        uint32_t ot = (uint32_t)opt[0];
        uint32_t ol = (uint32_t)opt[1];
        uint32_t chk;

        if (ol < PPP_OPTION_HDR_LEN || ol > rem) {
            cb->stats[LCP_STAT_INVALID_PKTS]++;
            return ERROR_PPP_INVALID_PACKET;
        }
        if (ot <= LCP_OPTION_LIMIT &&
            (cb->local.will_negotiate & (1u << ot)) != 0u &&
            (cb->local.work.negotiate & (1u << ot)) == 0u) {
            cb->local.work.negotiate |= (1u << ot);
        }
        chk = lcp_check_option(cb, &cb->local, opt, 0u);
        if (chk == CONFIG_REJ && ot <= LCP_OPTION_LIMIT) {
            cb->local.work.negotiate &= ~(1u << ot);
        }
        off += ol;
        rem -= ol;
    }

    if (cb->fsm_state == FSM_ACK_RCVD) {
        cb->fsm_state = FSM_REQ_SENT;
    }
    return NO_ERROR;
}

/* Mirror of LcpConfigRejReceived in net/rras/ras/ppp/engine/lcp.c */
WASM_EXPORT uint32_t ppplcp_config_rej_received(uint32_t sid, uint32_t pkt_len) {
    lcp_cb_t *cb = get_cb(sid);
    uint32_t wire_len;
    uint32_t off;
    uint32_t rem;
    uint32_t last_opt = 0u;

    if (cb == (lcp_cb_t *)0 || !cb->in_use) {
        return ERROR_INVALID_PARAMETER;
    }
    if (pkt_len < PPP_CONFIG_HDR_LEN || pkt_len > LCP_IO_BUF_CAP) {
        cb->stats[LCP_STAT_INVALID_PKTS]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    wire_len = wire_to_host16(g_io_buf + 2);
    if (wire_len < PPP_CONFIG_HDR_LEN || wire_len > pkt_len) {
        cb->stats[LCP_STAT_INVALID_PKTS]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    cb->stats[LCP_STAT_RX_CONFIG_REJ]++;

    off = PPP_CONFIG_HDR_LEN;
    rem = wire_len - PPP_CONFIG_HDR_LEN;
    while (rem > 0u) {
        const uint8_t *opt = g_io_buf + off;
        uint32_t ot = (uint32_t)opt[0];
        uint32_t ol = (uint32_t)opt[1];
        uint32_t req_len = 0u;
        uint32_t rc;

        if (ol < PPP_OPTION_HDR_LEN || ol > rem) {
            cb->stats[LCP_STAT_INVALID_PKTS]++;
            return ERROR_PPP_INVALID_PACKET;
        }
        if (ot <= LCP_OPTION_LIMIT &&
            (ot < last_opt || (cb->local.work.negotiate & (1u << ot)) == 0u)) {
            cb->stats[LCP_STAT_INVALID_PKTS]++;
            return ERROR_PPP_INVALID_PACKET;
        }
        if ((cb->local.want.negotiate & LCP_N_AUTHENT) != 0u &&
            ot == LCP_OPTION_AUTHENT &&
            (cb->config_mask & PPPCFG_AllowNoAuthentication) == 0u) {
            return ERROR_PEER_REFUSED_AUTH;
        }

        rc = lcp_make_option_internal(&cb->local.work, ot, g_req_scratch, LCP_DEFAULT_MRU, &req_len);
        if (rc != NO_ERROR) {
            return rc;
        }
        if (ol != req_len || lcp_cmp(g_req_scratch, opt, ol) != 0) {
            cb->stats[LCP_STAT_INVALID_PKTS]++;
            return ERROR_PPP_INVALID_PACKET;
        }

        last_opt = ot;
        if (ot <= LCP_OPTION_LIMIT) {
            cb->local.work.negotiate &= ~(1u << ot);
        }
        off += ol;
        rem -= ol;
    }

    if (cb->fsm_state == FSM_ACK_RCVD) {
        cb->fsm_state = FSM_REQ_SENT;
    }
    return NO_ERROR;
}

/* Compute negotiated framing bits (mirror of LcpThisLayerUp in lcp.c) */
WASM_EXPORT uint32_t ppplcp_get_framing_bits(uint32_t sid, uint32_t is_remote) {
    lcp_cb_t *cb = get_cb(sid);
    const lcp_options_t *o;
    uint32_t bits = PPP_FRAMING;
    if (cb == (lcp_cb_t *)0) {
        return 0u;
    }
    o = is_remote ? &cb->remote.work : &cb->local.work;
    if ((o->negotiate & LCP_N_PFC) != 0u) {
        bits |= PPP_COMPRESS_PROTOCOL_FIELD;
    }
    if ((o->negotiate & LCP_N_ACFC) != 0u) {
        bits |= PPP_COMPRESS_ADDRESS_CONTROL;
    }
    if ((o->negotiate & LCP_N_SHORT_SEQ) != 0u) {
        bits |= PPP_SHORT_SEQUENCE_HDR_FORMAT;
    }
    if ((o->negotiate & LCP_N_MRRU) != 0u) {
        bits |= PPP_MULTILINK_FRAMING;
    }
    return bits;
}

/* Compute PPPLCPO_* flags (mirror of LcpGetNegotiatedInfo in lcp.c) */
WASM_EXPORT uint32_t ppplcp_get_lcp_options_flags(uint32_t sid, uint32_t is_remote) {
    lcp_cb_t *cb = get_cb(sid);
    const lcp_options_t *o;
    uint32_t flags = 0u;
    if (cb == (lcp_cb_t *)0) {
        return 0u;
    }
    o = is_remote ? &cb->remote.work : &cb->local.work;
    if ((o->negotiate & LCP_N_PFC) != 0u) {
        flags |= PPPLCPO_PFC;
    }
    if ((o->negotiate & LCP_N_ACFC) != 0u) {
        flags |= PPPLCPO_ACFC;
    }
    if ((o->negotiate & LCP_N_SHORT_SEQ) != 0u) {
        flags |= PPPLCPO_SSHF;
    }
    return flags;
}

/* Terminate-Request / Terminate-Ack builders */
WASM_EXPORT uint32_t ppplcp_build_term_req(uint32_t sid, uint32_t pkt_id) {
    lcp_cb_t *cb = get_cb(sid);
    if (cb == (lcp_cb_t *)0 || !cb->in_use) {
        return ERROR_INVALID_PARAMETER;
    }
    g_out_buf[0] = (uint8_t)TERM_REQ;
    g_out_buf[1] = (uint8_t)(pkt_id & 0xFFu);
    host_to_wire16(PPP_CONFIG_HDR_LEN, g_out_buf + 2);
    cb->last_tx_len = PPP_CONFIG_HDR_LEN;
    cb->last_tx_code = TERM_REQ;
    cb->last_tx_id = pkt_id & 0xFFu;
    cb->stats[LCP_STAT_TX_TERM_REQ]++;
    cb->fsm_state = FSM_CLOSING;
    return NO_ERROR;
}

WASM_EXPORT uint32_t ppplcp_build_term_ack(uint32_t sid, uint32_t pkt_id) {
    lcp_cb_t *cb = get_cb(sid);
    if (cb == (lcp_cb_t *)0 || !cb->in_use) {
        return ERROR_INVALID_PARAMETER;
    }
    g_out_buf[0] = (uint8_t)TERM_ACK;
    g_out_buf[1] = (uint8_t)(pkt_id & 0xFFu);
    host_to_wire16(PPP_CONFIG_HDR_LEN, g_out_buf + 2);
    cb->last_tx_len = PPP_CONFIG_HDR_LEN;
    cb->last_tx_code = TERM_ACK;
    cb->last_tx_id = pkt_id & 0xFFu;
    cb->stats[LCP_STAT_TX_TERM_ACK]++;
    if (cb->fsm_state == FSM_OPENED) {
        cb->fsm_state = FSM_STOPPING;
    }
    return NO_ERROR;
}

/* Echo-Request builder: uses local magic number and optional payload from g_io_buf */
WASM_EXPORT uint32_t ppplcp_build_echo_req(uint32_t sid, uint32_t pkt_id, uint32_t payload_len) {
    lcp_cb_t *cb = get_cb(sid);
    uint32_t total_len;
    if (cb == (lcp_cb_t *)0 || !cb->in_use) {
        return ERROR_INVALID_PARAMETER;
    }
    total_len = PPP_CONFIG_HDR_LEN + 4u + payload_len;
    if (total_len > LCP_IO_BUF_CAP) {
        return ERROR_BUFFER_TOO_SMALL;
    }
    g_out_buf[0] = (uint8_t)ECHO_REQ;
    g_out_buf[1] = (uint8_t)(pkt_id & 0xFFu);
    host_to_wire16(total_len, g_out_buf + 2);
    host_to_wire32(cb->local.work.magic_number, g_out_buf + 4);
    if (payload_len > 0u) {
        lcp_copy(g_out_buf + 8, g_io_buf, payload_len);
    }
    cb->last_tx_len = total_len;
    cb->last_tx_code = ECHO_REQ;
    cb->last_tx_id = pkt_id & 0xFFu;
    cb->stats[LCP_STAT_TX_ECHO_REQ]++;
    return NO_ERROR;
}

/*
 * Handle incoming Echo-Request from g_io_buf[0..pkt_len].
 * Detects loopback when peer magic equals non-zero local magic.
 */
WASM_EXPORT uint32_t ppplcp_handle_echo_req(uint32_t sid, uint32_t pkt_len) {
    lcp_cb_t *cb = get_cb(sid);
    uint32_t wire_len;
    uint32_t peer_magic;
    uint32_t payload_len;

    if (cb == (lcp_cb_t *)0 || !cb->in_use) {
        return ERROR_INVALID_PARAMETER;
    }
    if (pkt_len < PPP_CONFIG_HDR_LEN + 4u || pkt_len > LCP_IO_BUF_CAP) {
        cb->stats[LCP_STAT_INVALID_PKTS]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    wire_len = wire_to_host16(g_io_buf + 2);
    if (wire_len < PPP_CONFIG_HDR_LEN + 4u || wire_len > pkt_len) {
        cb->stats[LCP_STAT_INVALID_PKTS]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    cb->stats[LCP_STAT_RX_ECHO_REQ]++;

    peer_magic = wire_to_host32(g_io_buf + 4);
    if (cb->local.work.magic_number != 0u && peer_magic == cb->local.work.magic_number) {
        cb->magic_failure_count++;
        cb->stats[LCP_STAT_MAGIC_CONFLICTS]++;
        cb->stats[LCP_STAT_LOOPBACK_HITS]++;
        return ERROR_PPP_LOOPBACK_DETECTED;
    }

    payload_len = wire_len - (PPP_CONFIG_HDR_LEN + 4u);
    g_out_buf[0] = (uint8_t)ECHO_REPLY;
    g_out_buf[1] = g_io_buf[1];
    host_to_wire16(wire_len, g_out_buf + 2);
    host_to_wire32(cb->local.work.magic_number, g_out_buf + 4);
    if (payload_len > 0u) {
        lcp_copy(g_out_buf + 8, g_io_buf + 8, payload_len);
    }
    cb->last_tx_len = wire_len;
    cb->last_tx_code = ECHO_REPLY;
    cb->last_tx_id = (uint32_t)g_io_buf[1];
    cb->stats[LCP_STAT_TX_ECHO_REPLY]++;
    return NO_ERROR;
}

WASM_EXPORT uint32_t ppplcp_build_code_rej(uint32_t sid, uint32_t pkt_id, uint32_t bad_pkt_len) {
    lcp_cb_t *cb = get_cb(sid);
    uint32_t copy_len = bad_pkt_len;
    uint32_t total_len;
    if (cb == (lcp_cb_t *)0 || !cb->in_use) {
        return ERROR_INVALID_PARAMETER;
    }
    if (copy_len > LCP_IO_BUF_CAP - PPP_CONFIG_HDR_LEN) {
        copy_len = LCP_IO_BUF_CAP - PPP_CONFIG_HDR_LEN;
    }
    total_len = PPP_CONFIG_HDR_LEN + copy_len;
    g_out_buf[0] = (uint8_t)CODE_REJ;
    g_out_buf[1] = (uint8_t)(pkt_id & 0xFFu);
    host_to_wire16(total_len, g_out_buf + 2);
    if (copy_len > 0u) {
        lcp_copy(g_out_buf + 4, g_io_buf, copy_len);
    }
    cb->last_tx_len = total_len;
    cb->last_tx_code = CODE_REJ;
    cb->last_tx_id = pkt_id & 0xFFu;
    cb->stats[LCP_STAT_TX_CODE_REJ]++;
    return NO_ERROR;
}

WASM_EXPORT uint32_t ppplcp_build_prot_rej(
    uint32_t sid,
    uint32_t pkt_id,
    uint32_t rejected_proto,
    uint32_t payload_len
) {
    lcp_cb_t *cb = get_cb(sid);
    uint32_t copy_len = payload_len;
    uint32_t total_len;
    if (cb == (lcp_cb_t *)0 || !cb->in_use) {
        return ERROR_INVALID_PARAMETER;
    }
    if (copy_len > LCP_IO_BUF_CAP - (PPP_CONFIG_HDR_LEN + 2u)) {
        copy_len = LCP_IO_BUF_CAP - (PPP_CONFIG_HDR_LEN + 2u);
    }
    total_len = PPP_CONFIG_HDR_LEN + 2u + copy_len;
    g_out_buf[0] = (uint8_t)PROT_REJ;
    g_out_buf[1] = (uint8_t)(pkt_id & 0xFFu);
    host_to_wire16(total_len, g_out_buf + 2);
    host_to_wire16(rejected_proto, g_out_buf + 4);
    if (copy_len > 0u) {
        lcp_copy(g_out_buf + 6, g_io_buf, copy_len);
    }
    cb->last_tx_len = total_len;
    cb->last_tx_code = PROT_REJ;
    cb->last_tx_id = pkt_id & 0xFFu;
    cb->stats[LCP_STAT_TX_PROT_REJ]++;
    return NO_ERROR;
}

/* Dispatch an incoming LCP packet from g_io_buf[0..pkt_len] */
WASM_EXPORT uint32_t ppplcp_dispatch_packet(uint32_t sid, uint32_t pkt_len, uint32_t reject_naks) {
    lcp_cb_t *cb = get_cb(sid);
    uint32_t code;
    uint32_t pkt_id;

    if (cb == (lcp_cb_t *)0 || !cb->in_use) {
        return ERROR_INVALID_PARAMETER;
    }
    if (pkt_len < PPP_CONFIG_HDR_LEN || pkt_len > LCP_IO_BUF_CAP) {
        cb->stats[LCP_STAT_INVALID_PKTS]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    code = (uint32_t)g_io_buf[0];
    pkt_id = (uint32_t)g_io_buf[1];

    switch (code) {
    case CONFIG_REQ:
        return ppplcp_make_config_result(sid, pkt_len, reject_naks);
    case CONFIG_ACK:
        return ppplcp_config_ack_received(sid, pkt_len);
    case CONFIG_NAK:
        return ppplcp_config_nak_received(sid, pkt_len);
    case CONFIG_REJ:
        return ppplcp_config_rej_received(sid, pkt_len);
    case TERM_REQ:
        cb->stats[LCP_STAT_RX_TERM_REQ]++;
        return ppplcp_build_term_ack(sid, pkt_id);
    case TERM_ACK:
        cb->stats[LCP_STAT_RX_TERM_ACK]++;
        if (cb->fsm_state == FSM_CLOSING) {
            cb->fsm_state = FSM_CLOSED;
        } else if (cb->fsm_state == FSM_STOPPING) {
            cb->fsm_state = FSM_STOPPED;
        }
        return NO_ERROR;
    case CODE_REJ:
        cb->stats[LCP_STAT_RX_CODE_REJ]++;
        return NO_ERROR;
    case PROT_REJ:
        cb->stats[LCP_STAT_RX_PROT_REJ]++;
        return NO_ERROR;
    case ECHO_REQ:
        return ppplcp_handle_echo_req(sid, pkt_len);
    case ECHO_REPLY:
        cb->stats[LCP_STAT_RX_ECHO_REPLY]++;
        return NO_ERROR;
    case DISCARD_REQ:
        cb->stats[LCP_STAT_RX_DISCARD_REQ]++;
        return NO_ERROR;
    default:
        return ppplcp_build_code_rej(sid, pkt_id, pkt_len);
    }
}
