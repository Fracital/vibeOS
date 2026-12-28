/*
 * recomp-c/nt51/ppp.c - Windows XP SP1 PPP Engine (rasppp.dll)
 * Freestanding C->WASM port of RFC 1661/1662 HDLC-like framing, FCS-16,
 * PPP/CP header codecs, LCP/NCP option TLV walker, and RFC 1661 Option
 * Negotiation Automaton (FSM).
 *
 * Source references (NT 5.1 XPSP1, net/rras/ras/):
 *   ras/inc/pppcp.h       - PPP_*_PROTOCOL constants, CONFIG_REQ..TIME_REMAINING,
 *                           PPP_CONFIG header, PPP_CONFIG_HDR_LEN
 *   ras/ppp/engine/ppp.h  - FSM_STATE enum (0..9), PPP_DEF_MAXCONFIGURE (10),
 *                           PPP_DEF_MAXTERMINATE (2), PPP_DEF_MAXFAILURE (5),
 *                           PPP_DEF_MAXREJECT (5), PPP_PACKET_HDR_LEN
 *   ras/ppp/engine/lcp.h  - LCP_OPTION_* types, LCP_ACCM_DEFAULT (0xFFFFFFFF),
 *                           LCP_DEFAULT_MRU (1500), LCP_MRU_LO (128), LCP_MRU_HI (1500)
 *   ras/ppp/engine/lcp.c  - LCP option validation & parsing rules
 *   ras/ppp/engine/smevents.c - FsmUp, FsmOpen, FsmDown, FsmClose, FsmTimeout, FsmReceive
 *   ras/ppp/engine/receive.c  - ReceiveConfigReq, ReceiveConfigAck, ReceiveConfigNakRej,
 *                               ReceiveTermReq, ReceiveTermAck, ReceiveUnknownCode,
 *                               ReceiveDiscardReq, ReceiveEchoReq, ReceiveCodeRej
 *   ras/ppp/engine/smaction.c - Action helpers and restart counter conventions
 *
 * All exported scalar parameters use uint32_t to avoid wasm32 signext i8 issues.
 * Zero libc imports: no memcpy/memset, no 64-bit multiplies, static buffers only.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* RFC 1662 HDLC-like framing & FCS-16 constants                      */
/* ------------------------------------------------------------------ */

#define PPP_HDLC_FLAG           0x7Eu
#define PPP_HDLC_ESCAPE         0x7Du
#define PPP_HDLC_ESCAPE_XOR     0x20u
#define PPP_ALLSTATIONS         0xFFu
#define PPP_UI                  0x03u

#define PPP_INITFCS16           0xFFFFu
#define PPP_GOODFCS16           0xF0B8u

/* ------------------------------------------------------------------ */
/* NT 5.1 Protocol IDs (ras/inc/pppcp.h + RFC 1661 / RFC 5072)        */
/* ------------------------------------------------------------------ */

#define PPP_IPV4_PROTOCOL       0x0021u
#define PPP_IPV6_PROTOCOL       0x0057u
#define PPP_IPCP_PROTOCOL       0x8021u
#define PPP_ATCP_PROTOCOL       0x8029u
#define PPP_IPXCP_PROTOCOL      0x802Bu
#define PPP_NBFCP_PROTOCOL      0x803Fu
#define PPP_IPV6CP_PROTOCOL     0x8057u
#define PPP_CCP_PROTOCOL        0x80FDu
#define PPP_LCP_PROTOCOL        0xC021u
#define PPP_PAP_PROTOCOL        0xC023u
#define PPP_SPAP_NEW_PROTOCOL   0xC027u
#define PPP_CBCP_PROTOCOL       0xC029u
#define PPP_BACP_PROTOCOL       0xC02Bu
#define PPP_BAP_PROTOCOL        0xC02Du
#define PPP_CHAP_PROTOCOL       0xC223u
#define PPP_EAP_PROTOCOL        0xC227u

/* ------------------------------------------------------------------ */
/* NT 5.1 Control Packet Codes (ras/inc/pppcp.h)                      */
/* ------------------------------------------------------------------ */

#define PPP_CODE_CONFIG_REQ     1u
#define PPP_CODE_CONFIG_ACK     2u
#define PPP_CODE_CONFIG_NAK     3u
#define PPP_CODE_CONFIG_REJ     4u
#define PPP_CODE_TERM_REQ       5u
#define PPP_CODE_TERM_ACK       6u
#define PPP_CODE_CODE_REJ       7u
#define PPP_CODE_PROT_REJ       8u
#define PPP_CODE_ECHO_REQ       9u
#define PPP_CODE_ECHO_REPLY     10u
#define PPP_CODE_DISCARD_REQ    11u
#define PPP_CODE_IDENTIFICATION 12u
#define PPP_CODE_TIME_REMAINING 13u

#define PPP_CONFIG_HDR_LEN      4u

/* ------------------------------------------------------------------ */
/* NT 5.1 LCP Option Types (ras/ppp/engine/lcp.h + RFC 1661)          */
/* ------------------------------------------------------------------ */

#define LCP_OPTION_MRU          1u
#define LCP_OPTION_ACCM         2u
#define LCP_OPTION_AUTHENT      3u
#define LCP_OPTION_QUALITY      4u
#define LCP_OPTION_MAGIC        5u
#define LCP_OPTION_PFC          7u
#define LCP_OPTION_ACFC         8u
#define LCP_OPTION_CALLBACK     0x0Du
#define LCP_OPTION_MRRU         0x11u
#define LCP_OPTION_SHORT_SEQ    0x12u
#define LCP_OPTION_ENDPOINT     0x13u
#define LCP_OPTION_LINK_DISCRIM 0x17u

#define LCP_ACCM_DEFAULT        0xFFFFFFFFu
#define LCP_MRU_HI              1500u
#define LCP_MRU_LO              128u
#define LCP_DEFAULT_MRU         1500u

/* Parsed LCP option presence bitmask */
#define LCP_FLAG_MRU            (1u << LCP_OPTION_MRU)
#define LCP_FLAG_ACCM           (1u << LCP_OPTION_ACCM)
#define LCP_FLAG_AUTHENT        (1u << LCP_OPTION_AUTHENT)
#define LCP_FLAG_QUALITY        (1u << LCP_OPTION_QUALITY)
#define LCP_FLAG_MAGIC          (1u << LCP_OPTION_MAGIC)
#define LCP_FLAG_PFC            (1u << LCP_OPTION_PFC)
#define LCP_FLAG_ACFC           (1u << LCP_OPTION_ACFC)

/* ------------------------------------------------------------------ */
/* NT 5.1 FSM States & Defaults (ras/ppp/engine/ppp.h)                */
/* ------------------------------------------------------------------ */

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
#define FSM_STATE_COUNT         10u

#define PPP_DEF_MAXTERMINATE    2u
#define PPP_DEF_MAXCONFIGURE    10u
#define PPP_DEF_MAXFAILURE      5u

/* RFC 1661 Events */
#define PPP_EVT_UP              0u
#define PPP_EVT_DOWN            1u
#define PPP_EVT_OPEN            2u
#define PPP_EVT_CLOSE           3u
#define PPP_EVT_TO_PLUS         4u
#define PPP_EVT_TO_MINUS        5u
#define PPP_EVT_RCR_PLUS        6u
#define PPP_EVT_RCR_MINUS       7u
#define PPP_EVT_RCA             8u
#define PPP_EVT_RCN             9u
#define PPP_EVT_RTR             10u
#define PPP_EVT_RTA             11u
#define PPP_EVT_RUC             12u
#define PPP_EVT_RXJ_PLUS        13u
#define PPP_EVT_RXJ_MINUS       14u
#define PPP_EVT_RXR             15u
#define PPP_EVT_COUNT           16u

/* RFC 1661 Action Bitmask */
#define PPP_ACT_NONE            0x0000u
#define PPP_ACT_TLU             0x0001u  /* This-Layer-Up */
#define PPP_ACT_TLD             0x0002u  /* This-Layer-Down */
#define PPP_ACT_TLS             0x0004u  /* This-Layer-Started */
#define PPP_ACT_TLF             0x0008u  /* This-Layer-Finished */
#define PPP_ACT_IRC             0x0010u  /* Initialize-Restart-Count */
#define PPP_ACT_ZRC             0x0020u  /* Zero-Restart-Count */
#define PPP_ACT_SCR             0x0040u  /* Send-Configure-Request */
#define PPP_ACT_SCA             0x0080u  /* Send-Configure-Ack */
#define PPP_ACT_SCN             0x0100u  /* Send-Configure-Nak/Rej */
#define PPP_ACT_STR             0x0200u  /* Send-Terminate-Request */
#define PPP_ACT_STA             0x0400u  /* Send-Terminate-Ack */
#define PPP_ACT_SCJ             0x0800u  /* Send-Code-Reject */
#define PPP_ACT_SER             0x1000u  /* Send-Echo-Reply */

/* Error codes */
#define PPP_ERR_NULL            (-1)
#define PPP_ERR_LEN             (-2)
#define PPP_ERR_OVERFLOW        (-3)
#define PPP_ERR_NO_FLAG         (-4)
#define PPP_ERR_BAD_ESCAPE      (-5)
#define PPP_ERR_BAD_FCS         (-6)
#define PPP_ERR_BAD_PROTO       (-7)
#define PPP_ERR_BAD_OPTION      (-8)
#define PPP_ERR_BAD_STATE       (-9)
#define PPP_ERR_BAD_EVENT       (-10)
#define PPP_ERR_BAD_ID          (-11)

/* ------------------------------------------------------------------ */
/* Static scratch buffers (keep wasm32 stack tiny)                    */
/* ------------------------------------------------------------------ */

#define PPP_IN_BUF_SIZE         2048u
#define PPP_OUT_BUF_SIZE        4096u
#define PPP_INFO_BUF_SIZE       256u

static uint8_t g_in_buf[PPP_IN_BUF_SIZE];
static uint8_t g_out_buf[PPP_OUT_BUF_SIZE];
static uint8_t g_info_buf[PPP_INFO_BUF_SIZE];

/* Stateful RFC 1661 FSM control block (mirrors CPCB fields in ppp.h) */
typedef struct {
    uint32_t state;
    uint32_t last_id;
    uint32_t next_id;
    uint32_t last_actions;
    uint32_t max_configure;
    uint32_t max_terminate;
    uint32_t max_failure;
    uint32_t config_retry_count;
    uint32_t term_retry_count;
    uint32_t nak_retry_count;
} ppp_fsm_cb_t;

static ppp_fsm_cb_t g_fsm = {
    FSM_INITIAL,
    0u,
    1u,
    PPP_ACT_NONE,
    PPP_DEF_MAXCONFIGURE,
    PPP_DEF_MAXTERMINATE,
    PPP_DEF_MAXFAILURE,
    PPP_DEF_MAXCONFIGURE,
    PPP_DEF_MAXTERMINATE,
    PPP_DEF_MAXFAILURE
};

/* ------------------------------------------------------------------ */
/* RFC 1662 Appendix C FCS-16 lookup table (CRC-16/CCITT poly 0x8408) */
/* ------------------------------------------------------------------ */

static const uint16_t g_fcs16_tab[256] = {
    0x0000u, 0x1189u, 0x2312u, 0x329Bu, 0x4624u, 0x57ADu, 0x6536u, 0x74BFu,
    0x8C48u, 0x9DC1u, 0xAF5Au, 0xBED3u, 0xCA6Cu, 0xDBE5u, 0xE97Eu, 0xF8F7u,
    0x1081u, 0x0108u, 0x3393u, 0x221Au, 0x56A5u, 0x472Cu, 0x75B7u, 0x643Eu,
    0x9CC9u, 0x8D40u, 0xBFDBu, 0xAE52u, 0xDAEDu, 0xCB64u, 0xF9FFu, 0xE876u,
    0x2102u, 0x308Bu, 0x0210u, 0x1399u, 0x6726u, 0x76AFu, 0x4434u, 0x55BDu,
    0xAD4Au, 0xBCC3u, 0x8E58u, 0x9FD1u, 0xEB6Eu, 0xFAE7u, 0xC87Cu, 0xD9F5u,
    0x3183u, 0x200Au, 0x1291u, 0x0318u, 0x77A7u, 0x662Eu, 0x54B5u, 0x453Cu,
    0xBDCBu, 0xAC42u, 0x9ED9u, 0x8F50u, 0xFBEFu, 0xEA66u, 0xD8FDu, 0xC974u,
    0x4204u, 0x538Du, 0x6116u, 0x709Fu, 0x0420u, 0x15A9u, 0x2732u, 0x36BBu,
    0xCE4Cu, 0xDFC5u, 0xED5Eu, 0xFCD7u, 0x8868u, 0x99E1u, 0xAB7Au, 0xBAF3u,
    0x5285u, 0x430Cu, 0x7197u, 0x601Eu, 0x14A1u, 0x0528u, 0x37B3u, 0x263Au,
    0xDECDu, 0xCF44u, 0xFDDFu, 0xEC56u, 0x98E9u, 0x8960u, 0xBBFBu, 0xAA72u,
    0x6306u, 0x728Fu, 0x4014u, 0x519Du, 0x2522u, 0x34ABu, 0x0630u, 0x17B9u,
    0xEF4Eu, 0xFEC7u, 0xCC5Cu, 0xDDD5u, 0xA96Au, 0xB8E3u, 0x8A78u, 0x9BF1u,
    0x7387u, 0x620Eu, 0x5095u, 0x411Cu, 0x35A3u, 0x242Au, 0x16B1u, 0x0738u,
    0xFFCFu, 0xEE46u, 0xDCDDu, 0xCD54u, 0xB9EBu, 0xA862u, 0x9AF9u, 0x8B70u,
    0x8408u, 0x9581u, 0xA71Au, 0xB693u, 0xC22Cu, 0xD3A5u, 0xE13Eu, 0xF0B7u,
    0x0840u, 0x19C9u, 0x2B52u, 0x3ADBu, 0x4E64u, 0x5FEDu, 0x6D76u, 0x7CFFu,
    0x9489u, 0x8500u, 0xB79Bu, 0xA612u, 0xD2ADu, 0xC324u, 0xF1BFu, 0xE036u,
    0x18C1u, 0x0948u, 0x3BD3u, 0x2A5Au, 0x5EE5u, 0x4F6Cu, 0x7DF7u, 0x6C7Eu,
    0xA50Au, 0xB483u, 0x8618u, 0x9791u, 0xE32Eu, 0xF2A7u, 0xC03Cu, 0xD1B5u,
    0x2942u, 0x38CBu, 0x0A50u, 0x1BD9u, 0x6F66u, 0x7EEFu, 0x4C74u, 0x5DFDu,
    0xB58Bu, 0xA402u, 0x9699u, 0x8710u, 0xF3AFu, 0xE226u, 0xD0BDu, 0xC134u,
    0x39C3u, 0x284Au, 0x1AD1u, 0x0B58u, 0x7FE7u, 0x6E6Eu, 0x5CF5u, 0x4D7Cu,
    0xC60Cu, 0xD785u, 0xE51Eu, 0xF497u, 0x8028u, 0x91A1u, 0xA33Au, 0xB2B3u,
    0x4A44u, 0x5BCDu, 0x6956u, 0x78DFu, 0x0C60u, 0x1DE9u, 0x2F72u, 0x3EFBu,
    0xD68Du, 0xC704u, 0xF59Fu, 0xE416u, 0x90A9u, 0x8120u, 0xB3BBu, 0xA232u,
    0x5AC5u, 0x4B4Cu, 0x79D7u, 0x685Eu, 0x1CE1u, 0x0D68u, 0x3FF3u, 0x2E7Au,
    0xE70Eu, 0xF687u, 0xC41Cu, 0xD595u, 0xA12Au, 0xB0A3u, 0x8238u, 0x93B1u,
    0x6B46u, 0x7ACFu, 0x4854u, 0x59DDu, 0x2D62u, 0x3CEBu, 0x0E70u, 0x1FF9u,
    0xF78Fu, 0xE606u, 0xD49Du, 0xC514u, 0xB1ABu, 0xA022u, 0x92B9u, 0x8330u,
    0x7BC7u, 0x6A4Eu, 0x58D5u, 0x495Cu, 0x3DE3u, 0x2C6Au, 0x1EF1u, 0x0F78u
};

static uint32_t fcs16_step(uint32_t fcs, uint8_t byte) {
    return ((fcs >> 8) ^ (uint32_t)g_fcs16_tab[(fcs ^ (uint32_t)byte) & 0xFFu]) & 0xFFFFu;
}

static int needs_escape(uint8_t byte, uint32_t accm) {
    if (byte == PPP_HDLC_FLAG || byte == PPP_HDLC_ESCAPE) {
        return 1;
    }
    if (byte < 0x20u && ((accm >> byte) & 1u)) {
        return 1;
    }
    return 0;
}

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

/* ------------------------------------------------------------------ */
/* Scratch buffer accessors                                           */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t ppp_in_buf(void) {
    return (uint32_t)(uintptr_t)&g_in_buf[0];
}

WASM_EXPORT uint32_t ppp_out_buf(void) {
    return (uint32_t)(uintptr_t)&g_out_buf[0];
}

WASM_EXPORT uint32_t ppp_info_buf(void) {
    return (uint32_t)(uintptr_t)&g_info_buf[0];
}

/* ------------------------------------------------------------------ */
/* FCS-16 exports                                                     */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t ppp_fcs16_init(void) {
    return PPP_INITFCS16;
}

WASM_EXPORT uint32_t ppp_fcs16_update(uint32_t fcs, uint32_t data_ptr, uint32_t len) {
    const uint8_t *data = (const uint8_t *)(uintptr_t)data_ptr;
    uint32_t cur = fcs & 0xFFFFu;
    uint32_t i;

    if (data == 0 || len == 0u) {
        return cur;
    }
    for (i = 0u; i < len; i++) {
        cur = fcs16_step(cur, data[i]);
    }
    return cur;
}

WASM_EXPORT uint32_t ppp_fcs16_final(uint32_t fcs) {
    return (fcs ^ 0xFFFFu) & 0xFFFFu;
}

WASM_EXPORT uint32_t ppp_fcs16_check(uint32_t data_ptr, uint32_t len) {
    const uint8_t *data = (const uint8_t *)(uintptr_t)data_ptr;
    uint32_t fcs;

    if (data == 0 || len < 2u) {
        return 0u;
    }
    fcs = ppp_fcs16_update(PPP_INITFCS16, data_ptr, len);
    return (fcs == PPP_GOODFCS16) ? 1u : 0u;
}

/* ------------------------------------------------------------------ */
/* RFC 1662 HDLC-like framing encode / decode with ACCM stuffing      */
/* ------------------------------------------------------------------ */

static int emit_stuffed_byte(uint8_t byte, uint32_t accm, uint8_t *out, uint32_t cap, uint32_t *pos) {
    if (needs_escape(byte, accm)) {
        if (*pos + 2u > cap) {
            return PPP_ERR_OVERFLOW;
        }
        out[(*pos)++] = PPP_HDLC_ESCAPE;
        out[(*pos)++] = (uint8_t)(byte ^ PPP_HDLC_ESCAPE_XOR);
    } else {
        if (*pos + 1u > cap) {
            return PPP_ERR_OVERFLOW;
        }
        out[(*pos)++] = byte;
    }
    return 0;
}

WASM_EXPORT int32_t ppp_hdlc_encode(uint32_t in_ptr, uint32_t in_len, uint32_t accm,
                                    uint32_t out_ptr, uint32_t out_cap) {
    const uint8_t *in = (const uint8_t *)(uintptr_t)in_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t pos = 0u;
    uint32_t fcs = PPP_INITFCS16;
    uint32_t i;
    int rc;

    if ((in_len > 0u && in == 0) || out == 0) {
        return PPP_ERR_NULL;
    }
    if (out_cap < 4u) {
        return PPP_ERR_OVERFLOW;
    }

    out[pos++] = PPP_HDLC_FLAG;

    for (i = 0u; i < in_len; i++) {
        uint8_t b = in[i];
        fcs = fcs16_step(fcs, b);
        rc = emit_stuffed_byte(b, accm, out, out_cap, &pos);
        if (rc != 0) {
            return rc;
        }
    }

    /* Complement FCS-16 and append LSB first per RFC 1662 Section 3.1 */
    fcs = (fcs ^ 0xFFFFu) & 0xFFFFu;
    rc = emit_stuffed_byte((uint8_t)(fcs & 0xFFu), accm, out, out_cap, &pos);
    if (rc != 0) {
        return rc;
    }
    rc = emit_stuffed_byte((uint8_t)((fcs >> 8) & 0xFFu), accm, out, out_cap, &pos);
    if (rc != 0) {
        return rc;
    }

    if (pos + 1u > out_cap) {
        return PPP_ERR_OVERFLOW;
    }
    out[pos++] = PPP_HDLC_FLAG;
    return (int32_t)pos;
}

WASM_EXPORT int32_t ppp_hdlc_decode(uint32_t in_ptr, uint32_t in_len, uint32_t accm,
                                    uint32_t out_ptr, uint32_t out_cap) {
    const uint8_t *in = (const uint8_t *)(uintptr_t)in_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t i = 0u;
    uint32_t pos = 0u;
    uint32_t fcs = PPP_INITFCS16;
    uint32_t in_frame = 0u;
    uint32_t escaped = 0u;

    if (in == 0 || out == 0) {
        return PPP_ERR_NULL;
    }
    if (in_len < 4u) {
        return PPP_ERR_LEN;
    }

    for (i = 0u; i < in_len; i++) {
        uint8_t b = in[i];

        if (b == PPP_HDLC_FLAG) {
            if (escaped) {
                return PPP_ERR_BAD_ESCAPE;
            }
            if (!in_frame) {
                in_frame = 1u;
                pos = 0u;
                fcs = PPP_INITFCS16;
                continue;
            }
            if (pos == 0u) {
                /* Skip back-to-back flag sequences per RFC 1662 */
                continue;
            }
            if (pos < 2u) {
                return PPP_ERR_LEN;
            }
            if (fcs != PPP_GOODFCS16) {
                return PPP_ERR_BAD_FCS;
            }
            return (int32_t)(pos - 2u);
        }

        if (!in_frame) {
            continue;
        }

        if (escaped) {
            b = (uint8_t)(b ^ PPP_HDLC_ESCAPE_XOR);
            escaped = 0u;
        } else {
            /* RFC 1662 Section 4.2: silently discard unescaped ACCM control chars */
            if (b < 0x20u && ((accm >> b) & 1u)) {
                continue;
            }
            if (b == PPP_HDLC_ESCAPE) {
                escaped = 1u;
                continue;
            }
        }

        if (pos >= out_cap) {
            return PPP_ERR_OVERFLOW;
        }
        out[pos++] = b;
        fcs = fcs16_step(fcs, b);
    }

    return PPP_ERR_NO_FLAG;
}

/* ------------------------------------------------------------------ */
/* PPP header & Control Packet header encode / decode                 */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t ppp_protocol_is_supported(uint32_t proto) {
    switch (proto & 0xFFFFu) {
    case PPP_LCP_PROTOCOL:
    case PPP_PAP_PROTOCOL:
    case PPP_CHAP_PROTOCOL:
    case PPP_SPAP_NEW_PROTOCOL:
    case PPP_CBCP_PROTOCOL:
    case PPP_BACP_PROTOCOL:
    case PPP_BAP_PROTOCOL:
    case PPP_EAP_PROTOCOL:
    case PPP_IPCP_PROTOCOL:
    case PPP_IPV4_PROTOCOL:
    case PPP_IPV6CP_PROTOCOL:
    case PPP_IPV6_PROTOCOL:
    case PPP_CCP_PROTOCOL:
    case PPP_ATCP_PROTOCOL:
    case PPP_IPXCP_PROTOCOL:
    case PPP_NBFCP_PROTOCOL:
        return 1u;
    default:
        return 0u;
    }
}

WASM_EXPORT int32_t ppp_hdr_encode(uint32_t proto, uint32_t pfc, uint32_t acfc,
                                   uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t pos = 0u;
    uint32_t p = proto & 0xFFFFu;

    if (out == 0) {
        return PPP_ERR_NULL;
    }

    if (!acfc) {
        if (pos + 2u > out_cap) {
            return PPP_ERR_OVERFLOW;
        }
        out[pos++] = PPP_ALLSTATIONS;
        out[pos++] = PPP_UI;
    }

    if (pfc && p < 0x0100u && (p & 1u) != 0u) {
        if (pos + 1u > out_cap) {
            return PPP_ERR_OVERFLOW;
        }
        out[pos++] = (uint8_t)(p & 0xFFu);
    } else {
        if (pos + 2u > out_cap) {
            return PPP_ERR_OVERFLOW;
        }
        out[pos++] = (uint8_t)((p >> 8) & 0xFFu);
        out[pos++] = (uint8_t)(p & 0xFFu);
    }

    return (int32_t)pos;
}

WASM_EXPORT int32_t ppp_hdr_decode(uint32_t in_ptr, uint32_t in_len,
                                   uint32_t out_proto_ptr, uint32_t out_hdr_len_ptr) {
    const uint8_t *in = (const uint8_t *)(uintptr_t)in_ptr;
    uint32_t *out_proto = (uint32_t *)(uintptr_t)out_proto_ptr;
    uint32_t *out_hdr_len = (uint32_t *)(uintptr_t)out_hdr_len_ptr;
    uint32_t off = 0u;
    uint32_t proto;

    if (in == 0 || out_proto == 0 || out_hdr_len == 0) {
        return PPP_ERR_NULL;
    }
    if (in_len < 1u) {
        return PPP_ERR_LEN;
    }

    /* Optional Address (0xFF) + Control (0x03) per RFC 1662 / ACFC */
    if (in_len >= 2u && in[0] == PPP_ALLSTATIONS && in[1] == PPP_UI) {
        off = 2u;
    }

    if (off >= in_len) {
        return PPP_ERR_LEN;
    }

    /* RFC 1661 Section 2: Protocol field LSB of first octet is 1 if compressed */
    if (in[off] & 1u) {
        proto = (uint32_t)in[off];
        off += 1u;
    } else {
        if (off + 2u > in_len) {
            return PPP_ERR_LEN;
        }
        proto = (((uint32_t)in[off]) << 8) | (uint32_t)in[off + 1u];
        off += 2u;
        /* Per RFC 1661, low octet must be odd and high octet must be even */
        if ((proto & 1u) == 0u || ((proto >> 8) & 1u) != 0u) {
            return PPP_ERR_BAD_PROTO;
        }
    }

    *out_proto = proto;
    *out_hdr_len = off;
    return 1;
}

WASM_EXPORT int32_t ppp_cp_hdr_encode(uint32_t code, uint32_t id, uint32_t len,
                                      uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;

    if (out == 0) {
        return PPP_ERR_NULL;
    }
    if (len < PPP_CONFIG_HDR_LEN || len > 0xFFFFu) {
        return PPP_ERR_LEN;
    }
    if (out_cap < PPP_CONFIG_HDR_LEN) {
        return PPP_ERR_OVERFLOW;
    }

    out[0] = (uint8_t)(code & 0xFFu);
    out[1] = (uint8_t)(id & 0xFFu);
    out[2] = (uint8_t)((len >> 8) & 0xFFu);
    out[3] = (uint8_t)(len & 0xFFu);
    return (int32_t)PPP_CONFIG_HDR_LEN;
}

/*
 * out_info_ptr receives 4 uint32_t values:
 *   [0] = code, [1] = id, [2] = length, [3] = payload_len (length - 4)
 */
WASM_EXPORT int32_t ppp_cp_hdr_decode(uint32_t in_ptr, uint32_t in_len, uint32_t out_info_ptr) {
    const uint8_t *in = (const uint8_t *)(uintptr_t)in_ptr;
    uint32_t *info = (uint32_t *)(uintptr_t)out_info_ptr;
    uint32_t cp_len;

    if (in == 0 || info == 0) {
        return PPP_ERR_NULL;
    }
    if (in_len < PPP_CONFIG_HDR_LEN) {
        return PPP_ERR_LEN;
    }

    cp_len = (((uint32_t)in[2]) << 8) | (uint32_t)in[3];
    if (cp_len < PPP_CONFIG_HDR_LEN || cp_len > in_len) {
        return PPP_ERR_LEN;
    }

    info[0] = (uint32_t)in[0];
    info[1] = (uint32_t)in[1];
    info[2] = cp_len;
    info[3] = cp_len - PPP_CONFIG_HDR_LEN;
    return 1;
}

/* ------------------------------------------------------------------ */
/* LCP / NCP Option TLV Walker (ras/ppp/engine/lcp.h & lcp.c)         */
/* ------------------------------------------------------------------ */

/*
 * out_tlv_ptr receives 5 uint32_t values:
 *   [0] = type, [1] = opt_len, [2] = val_offset, [3] = val_len, [4] = next_offset
 * Returns 1 on option, 0 at end of buffer, negative error on malformed TLV.
 */
WASM_EXPORT int32_t ppp_opt_walk_next(uint32_t buf_ptr, uint32_t buf_len,
                                      uint32_t offset, uint32_t out_tlv_ptr) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)buf_ptr;
    uint32_t *tlv = (uint32_t *)(uintptr_t)out_tlv_ptr;
    uint32_t opt_type;
    uint32_t opt_len;

    if ((buf_len > 0u && buf == 0) || tlv == 0) {
        return PPP_ERR_NULL;
    }
    if (offset == buf_len) {
        return 0;
    }
    if (offset > buf_len || offset + 2u > buf_len) {
        return PPP_ERR_BAD_OPTION;
    }

    opt_type = (uint32_t)buf[offset];
    opt_len = (uint32_t)buf[offset + 1u];
    if (opt_len < 2u || offset + opt_len > buf_len) {
        return PPP_ERR_BAD_OPTION;
    }

    tlv[0] = opt_type;
    tlv[1] = opt_len;
    tlv[2] = offset + 2u;
    tlv[3] = opt_len - 2u;
    tlv[4] = offset + opt_len;
    return 1;
}

/*
 * Parse LCP option TLVs into 9 uint32_t values at out_opts_ptr:
 *   [0] = flags (LCP_FLAG_*)
 *   [1] = mru (default 1500)
 *   [2] = accm (default 0xFFFFFFFF)
 *   [3] = auth_proto
 *   [4] = quality_proto
 *   [5] = magic_number
 *   [6] = pfc (0/1)
 *   [7] = acfc (0/1)
 *   [8] = invalid_count
 * Returns total option count parsed, or negative error on malformed TLV.
 */
WASM_EXPORT int32_t ppp_lcp_parse_options(uint32_t buf_ptr, uint32_t buf_len, uint32_t out_opts_ptr) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)buf_ptr;
    uint32_t *opts = (uint32_t *)(uintptr_t)out_opts_ptr;
    uint32_t tlv[5];
    uint32_t off = 0u;
    uint32_t count = 0u;
    uint32_t flags = 0u;
    uint32_t invalid = 0u;
    int32_t rc;

    if ((buf_len > 0u && buf == 0) || opts == 0) {
        return PPP_ERR_NULL;
    }

    zero_bytes((uint8_t *)opts, 9u * 4u);
    opts[1] = LCP_DEFAULT_MRU;
    opts[2] = LCP_ACCM_DEFAULT;

    while ((rc = ppp_opt_walk_next(buf_ptr, buf_len, off, (uint32_t)(uintptr_t)tlv)) > 0) {
        uint32_t type = tlv[0];
        uint32_t olen = tlv[1];
        uint32_t voff = tlv[2];
        count++;

        switch (type) {
        case LCP_OPTION_MRU:
            if (olen == 4u) {
                flags |= LCP_FLAG_MRU;
                opts[1] = (((uint32_t)buf[voff]) << 8) | (uint32_t)buf[voff + 1u];
            } else {
                invalid++;
            }
            break;
        case LCP_OPTION_ACCM:
            if (olen == 6u) {
                flags |= LCP_FLAG_ACCM;
                opts[2] = (((uint32_t)buf[voff]) << 24) |
                          (((uint32_t)buf[voff + 1u]) << 16) |
                          (((uint32_t)buf[voff + 2u]) << 8) |
                          (uint32_t)buf[voff + 3u];
            } else {
                invalid++;
            }
            break;
        case LCP_OPTION_AUTHENT:
            if (olen >= 4u) {
                flags |= LCP_FLAG_AUTHENT;
                opts[3] = (((uint32_t)buf[voff]) << 8) | (uint32_t)buf[voff + 1u];
            } else {
                invalid++;
            }
            break;
        case LCP_OPTION_QUALITY:
            if (olen >= 4u) {
                flags |= LCP_FLAG_QUALITY;
                opts[4] = (((uint32_t)buf[voff]) << 8) | (uint32_t)buf[voff + 1u];
            } else {
                invalid++;
            }
            break;
        case LCP_OPTION_MAGIC:
            if (olen == 6u) {
                flags |= LCP_FLAG_MAGIC;
                opts[5] = (((uint32_t)buf[voff]) << 24) |
                          (((uint32_t)buf[voff + 1u]) << 16) |
                          (((uint32_t)buf[voff + 2u]) << 8) |
                          (uint32_t)buf[voff + 3u];
            } else {
                invalid++;
            }
            break;
        case LCP_OPTION_PFC:
            if (olen == 2u) {
                flags |= LCP_FLAG_PFC;
                opts[6] = 1u;
            } else {
                invalid++;
            }
            break;
        case LCP_OPTION_ACFC:
            if (olen == 2u) {
                flags |= LCP_FLAG_ACFC;
                opts[7] = 1u;
            } else {
                invalid++;
            }
            break;
        default:
            break;
        }
        off = tlv[4];
    }

    if (rc < 0) {
        return rc;
    }

    opts[0] = flags;
    opts[8] = invalid;
    return (int32_t)count;
}

/* ------------------------------------------------------------------ */
/* RFC 1661 Option Negotiation Automaton                              */
/* Mirrors ras/ppp/engine/smevents.c & ras/ppp/engine/receive.c       */
/* ------------------------------------------------------------------ */

WASM_EXPORT int32_t ppp_fsm_transition(uint32_t state, uint32_t event, uint32_t out_actions_ptr) {
    uint32_t *out_actions = (uint32_t *)(uintptr_t)out_actions_ptr;
    uint32_t next = state;
    uint32_t act = PPP_ACT_NONE;

    if (state >= FSM_STATE_COUNT) {
        return PPP_ERR_BAD_STATE;
    }
    if (event >= PPP_EVT_COUNT) {
        return PPP_ERR_BAD_EVENT;
    }

    switch (event) {
    case PPP_EVT_UP:
        if (state == FSM_INITIAL) {
            next = FSM_CLOSED;
        } else if (state == FSM_STARTING) {
            act = PPP_ACT_IRC | PPP_ACT_SCR;
            next = FSM_REQ_SENT;
        }
        break;

    case PPP_EVT_DOWN:
        if (state == FSM_CLOSED || state == FSM_CLOSING) {
            next = FSM_INITIAL;
        } else if (state == FSM_STOPPED) {
            act = PPP_ACT_TLS;
            next = FSM_STARTING;
        } else if (state == FSM_STOPPING || state == FSM_REQ_SENT ||
                   state == FSM_ACK_RCVD || state == FSM_ACK_SENT) {
            next = FSM_STARTING;
        } else if (state == FSM_OPENED) {
            act = PPP_ACT_TLD;
            next = FSM_STARTING;
        }
        break;

    case PPP_EVT_OPEN:
        if (state == FSM_INITIAL) {
            act = PPP_ACT_TLS;
            next = FSM_STARTING;
        } else if (state == FSM_CLOSED) {
            act = PPP_ACT_IRC | PPP_ACT_SCR;
            next = FSM_REQ_SENT;
        } else if (state == FSM_CLOSING) {
            next = FSM_STOPPING;
        }
        break;

    case PPP_EVT_CLOSE:
        if (state == FSM_STARTING) {
            act = PPP_ACT_TLF;
            next = FSM_INITIAL;
        } else if (state == FSM_STOPPED) {
            act = PPP_ACT_TLF;
            next = FSM_CLOSED;
        } else if (state == FSM_STOPPING) {
            act = PPP_ACT_TLF;
            next = FSM_CLOSING;
        } else if (state == FSM_REQ_SENT || state == FSM_OPENED) {
            act = PPP_ACT_TLD | PPP_ACT_IRC | PPP_ACT_STR;
            next = FSM_CLOSING;
        } else if (state == FSM_ACK_RCVD || state == FSM_ACK_SENT) {
            act = PPP_ACT_IRC | PPP_ACT_STR;
            next = FSM_CLOSING;
        }
        break;

    case PPP_EVT_TO_PLUS:
        if (state == FSM_CLOSING || state == FSM_STOPPING) {
            act = PPP_ACT_STR;
        } else if (state == FSM_REQ_SENT || state == FSM_ACK_RCVD) {
            act = PPP_ACT_SCR;
            next = FSM_REQ_SENT;
        } else if (state == FSM_ACK_SENT) {
            act = PPP_ACT_SCR;
            next = FSM_ACK_SENT;
        }
        break;

    case PPP_EVT_TO_MINUS:
        if (state == FSM_CLOSING) {
            act = PPP_ACT_TLF;
            next = FSM_CLOSED;
        } else if (state == FSM_STOPPING || state == FSM_REQ_SENT ||
                   state == FSM_ACK_RCVD || state == FSM_ACK_SENT) {
            act = PPP_ACT_TLF;
            next = FSM_STOPPED;
        }
        break;

    case PPP_EVT_RCR_PLUS:
        if (state == FSM_CLOSED) {
            act = PPP_ACT_STA;
        } else if (state == FSM_STOPPED) {
            act = PPP_ACT_IRC | PPP_ACT_SCR | PPP_ACT_SCA;
            next = FSM_ACK_SENT;
        } else if (state == FSM_REQ_SENT || state == FSM_ACK_SENT) {
            act = PPP_ACT_SCA;
            next = FSM_ACK_SENT;
        } else if (state == FSM_ACK_RCVD) {
            act = PPP_ACT_SCA | PPP_ACT_TLU;
            next = FSM_OPENED;
        } else if (state == FSM_OPENED) {
            act = PPP_ACT_TLD | PPP_ACT_SCR | PPP_ACT_SCA;
            next = FSM_ACK_SENT;
        }
        break;

    case PPP_EVT_RCR_MINUS:
        if (state == FSM_CLOSED) {
            act = PPP_ACT_STA;
        } else if (state == FSM_STOPPED) {
            act = PPP_ACT_IRC | PPP_ACT_SCR | PPP_ACT_SCN;
            next = FSM_REQ_SENT;
        } else if (state == FSM_REQ_SENT || state == FSM_ACK_SENT) {
            act = PPP_ACT_SCN;
            next = FSM_REQ_SENT;
        } else if (state == FSM_ACK_RCVD) {
            act = PPP_ACT_SCN;
        } else if (state == FSM_OPENED) {
            act = PPP_ACT_TLD | PPP_ACT_SCR | PPP_ACT_SCN;
            next = FSM_REQ_SENT;
        }
        break;

    case PPP_EVT_RCA:
        if (state == FSM_CLOSED || state == FSM_STOPPED) {
            act = PPP_ACT_STA;
        } else if (state == FSM_REQ_SENT) {
            act = PPP_ACT_IRC;
            next = FSM_ACK_RCVD;
        } else if (state == FSM_ACK_RCVD) {
            act = PPP_ACT_SCR;
            next = FSM_REQ_SENT;
        } else if (state == FSM_ACK_SENT) {
            act = PPP_ACT_IRC | PPP_ACT_TLU;
            next = FSM_OPENED;
        } else if (state == FSM_OPENED) {
            act = PPP_ACT_TLD | PPP_ACT_SCR;
            next = FSM_REQ_SENT;
        }
        break;

    case PPP_EVT_RCN:
        if (state == FSM_CLOSED || state == FSM_STOPPED) {
            act = PPP_ACT_STA;
        } else if (state == FSM_REQ_SENT || state == FSM_ACK_SENT) {
            act = PPP_ACT_IRC | PPP_ACT_SCR;
        } else if (state == FSM_ACK_RCVD) {
            act = PPP_ACT_SCR;
            next = FSM_REQ_SENT;
        } else if (state == FSM_OPENED) {
            act = PPP_ACT_TLD | PPP_ACT_SCR;
            next = FSM_REQ_SENT;
        }
        break;

    case PPP_EVT_RTR:
        if (state == FSM_CLOSED || state == FSM_STOPPED ||
            state == FSM_CLOSING || state == FSM_STOPPING) {
            act = PPP_ACT_STA;
        } else if (state == FSM_REQ_SENT || state == FSM_ACK_RCVD || state == FSM_ACK_SENT) {
            act = PPP_ACT_STA;
            next = FSM_REQ_SENT;
        } else if (state == FSM_OPENED) {
            act = PPP_ACT_TLD | PPP_ACT_ZRC | PPP_ACT_STA;
            next = FSM_STOPPING;
        }
        break;

    case PPP_EVT_RTA:
        if (state == FSM_CLOSING) {
            act = PPP_ACT_TLF;
            next = FSM_CLOSED;
        } else if (state == FSM_STOPPING) {
            act = PPP_ACT_TLF;
            next = FSM_STOPPED;
        } else if (state == FSM_ACK_RCVD) {
            next = FSM_REQ_SENT;
        } else if (state == FSM_OPENED) {
            act = PPP_ACT_TLD | PPP_ACT_SCR;
            next = FSM_REQ_SENT;
        }
        break;

    case PPP_EVT_RUC:
        if (state >= FSM_CLOSED) {
            act = PPP_ACT_SCJ;
        }
        break;

    case PPP_EVT_RXJ_PLUS:
        if (state == FSM_ACK_RCVD) {
            next = FSM_REQ_SENT;
        }
        break;

    case PPP_EVT_RXJ_MINUS:
        if (state == FSM_CLOSING) {
            act = PPP_ACT_TLF;
            next = FSM_CLOSED;
        } else if (state == FSM_STOPPING || state == FSM_REQ_SENT ||
                   state == FSM_ACK_RCVD || state == FSM_ACK_SENT) {
            act = PPP_ACT_TLF;
            next = FSM_STOPPED;
        } else if (state == FSM_OPENED) {
            act = PPP_ACT_TLD | PPP_ACT_IRC | PPP_ACT_STR;
            next = FSM_STOPPING;
        }
        break;

    case PPP_EVT_RXR:
        if (state == FSM_OPENED) {
            act = PPP_ACT_SER;
        }
        break;

    default:
        break;
    }

    if (out_actions != 0) {
        *out_actions = act;
    }
    return (int32_t)next;
}

WASM_EXPORT void ppp_fsm_init(uint32_t max_configure, uint32_t max_terminate, uint32_t max_failure) {
    g_fsm.state = FSM_INITIAL;
    g_fsm.last_id = 0u;
    g_fsm.next_id = 1u;
    g_fsm.last_actions = PPP_ACT_NONE;
    g_fsm.max_configure = max_configure ? max_configure : PPP_DEF_MAXCONFIGURE;
    g_fsm.max_terminate = max_terminate ? max_terminate : PPP_DEF_MAXTERMINATE;
    g_fsm.max_failure = max_failure ? max_failure : PPP_DEF_MAXFAILURE;
    g_fsm.config_retry_count = g_fsm.max_configure;
    g_fsm.term_retry_count = g_fsm.max_terminate;
    g_fsm.nak_retry_count = g_fsm.max_failure;
}

WASM_EXPORT void ppp_fsm_reset(void) {
    ppp_fsm_init(g_fsm.max_configure, g_fsm.max_terminate, g_fsm.max_failure);
}

WASM_EXPORT uint32_t ppp_fsm_state(void) {
    return g_fsm.state;
}

WASM_EXPORT uint32_t ppp_fsm_last_id(void) {
    return g_fsm.last_id;
}

WASM_EXPORT uint32_t ppp_fsm_last_actions(void) {
    return g_fsm.last_actions;
}

WASM_EXPORT uint32_t ppp_fsm_config_retries(void) {
    return g_fsm.config_retry_count;
}

WASM_EXPORT uint32_t ppp_fsm_term_retries(void) {
    return g_fsm.term_retry_count;
}

WASM_EXPORT int32_t ppp_fsm_event(uint32_t event) {
    uint32_t act = PPP_ACT_NONE;
    int32_t next;

    if (event == PPP_EVT_TO_PLUS || event == PPP_EVT_TO_MINUS) {
        if (g_fsm.state == FSM_CLOSING || g_fsm.state == FSM_STOPPING) {
            if (g_fsm.term_retry_count > 0u) {
                g_fsm.term_retry_count--;
                event = PPP_EVT_TO_PLUS;
            } else {
                event = PPP_EVT_TO_MINUS;
            }
        } else if (g_fsm.state == FSM_REQ_SENT || g_fsm.state == FSM_ACK_RCVD ||
                   g_fsm.state == FSM_ACK_SENT) {
            if (g_fsm.config_retry_count > 0u) {
                g_fsm.config_retry_count--;
                event = PPP_EVT_TO_PLUS;
            } else {
                event = PPP_EVT_TO_MINUS;
            }
        }
    }

    next = ppp_fsm_transition(g_fsm.state, event, (uint32_t)(uintptr_t)&act);
    if (next < 0) {
        return next;
    }

    if (act & PPP_ACT_IRC) {
        g_fsm.config_retry_count = g_fsm.max_configure;
        g_fsm.term_retry_count = g_fsm.max_terminate;
        g_fsm.nak_retry_count = g_fsm.max_failure;
    }
    if (act & PPP_ACT_ZRC) {
        g_fsm.config_retry_count = 0u;
        g_fsm.term_retry_count = 0u;
        g_fsm.nak_retry_count = 0u;
    }
    if (act & (PPP_ACT_SCR | PPP_ACT_STR)) {
        g_fsm.last_id = g_fsm.next_id & 0xFFu;
        g_fsm.next_id = (g_fsm.next_id + 1u) & 0xFFu;
    }

    g_fsm.state = (uint32_t)next;
    g_fsm.last_actions = act;
    return next;
}

WASM_EXPORT int32_t ppp_fsm_receive_cp(uint32_t code, uint32_t id, uint32_t acceptable) {
    uint32_t pkt_id = id & 0xFFu;

    switch (code) {
    case PPP_CODE_CONFIG_REQ:
        return ppp_fsm_event(acceptable ? PPP_EVT_RCR_PLUS : PPP_EVT_RCR_MINUS);
    case PPP_CODE_CONFIG_ACK:
        if (pkt_id != g_fsm.last_id) {
            return PPP_ERR_BAD_ID;
        }
        return ppp_fsm_event(PPP_EVT_RCA);
    case PPP_CODE_CONFIG_NAK:
    case PPP_CODE_CONFIG_REJ:
        if (pkt_id != g_fsm.last_id) {
            return PPP_ERR_BAD_ID;
        }
        return ppp_fsm_event(PPP_EVT_RCN);
    case PPP_CODE_TERM_REQ:
        return ppp_fsm_event(PPP_EVT_RTR);
    case PPP_CODE_TERM_ACK:
        if (pkt_id != g_fsm.last_id) {
            return PPP_ERR_BAD_ID;
        }
        return ppp_fsm_event(PPP_EVT_RTA);
    case PPP_CODE_CODE_REJ:
    case PPP_CODE_PROT_REJ:
        return ppp_fsm_event(acceptable ? PPP_EVT_RXJ_PLUS : PPP_EVT_RXJ_MINUS);
    case PPP_CODE_ECHO_REQ:
    case PPP_CODE_ECHO_REPLY:
    case PPP_CODE_DISCARD_REQ:
        return ppp_fsm_event(PPP_EVT_RXR);
    default:
        return ppp_fsm_event(PPP_EVT_RUC);
    }
}
