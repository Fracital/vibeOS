/*
 * NT 5.1 (Windows XP SP1) PPP Compression Control Protocol (CCP)
 * Standalone freestanding C -> WASM port.
 *
 * Source references under
 * /home/dev/src/NT5.1/Source/XPSP1/NT/net/rras/:
 *   ras/ppp/rasccp/rasccp.h   CCP_OPTION_*, CCP_N_*, CCP_OPTIONS, CCP_SIDE, CCPCB
 *   ras/ppp/rasccp/rasccp.c   CcpBegin, CcpMakeOption, CcpCheckOption,
 *                             CcpBuildOptionList, CcpMakeConfigRequest,
 *                             CcpMakeConfigResult, CcpConfigAckReceived,
 *                             CcpConfigNakReceived, CcpConfigRejReceived,
 *                             CcpThisLayerUp, CcpThisLayerDown,
 *                             CcpGetNegotiatedInfo, CcpGetInfo
 *   inc/rasman.h              MSTYPE_*, CCP_PAUSE_DATA, CCP_IS_SERVER,
 *                             CCP_SET_COMPTYPE
 *   inc/rasppp.h              PPPCFG_UseSwCompression, PPPCFG_RequireEncryption,
 *                             PPPCFG_RequireStrongEncryption,
 *                             PPPCFG_DisableEncryption
 *   ras/inc/pppcp.h           PPP_CCP_PROTOCOL, CONFIG_REQ/ACK/NAK/REJ,
 *                             TERM_REQ/ACK, CODE_REJ, PPP_CONFIG_HDR_LEN,
 *                             PPP_OPTION_HDR_LEN
 *   public/sdk/inc/raserror.h RASBASE (600), ERROR_BUFFER_TOO_SMALL (603),
 *                             ERROR_PPP_INVALID_PACKET (722),
 *                             ERROR_PROTOCOL_NOT_CONFIGURED (731),
 *                             ERROR_PPP_NOT_CONVERGING (732),
 *                             ERROR_NO_LOCAL_ENCRYPTION (741),
 *                             ERROR_NO_REMOTE_ENCRYPTION (742)
 *   public/sdk/inc/winerror.h NO_ERROR (0), ERROR_INVALID_PARAMETER (87)
 *
 * Standards:
 *   RFC 1962 - The PPP Compression Control Protocol (CCP)
 *              (Reset-Request code 14, Reset-Ack code 15)
 *   RFC 2118 / RFC 3078 - Microsoft Point-To-Point Compression / Encryption
 *
 * Freestanding wasm32 rules:
 *   - uint8_t / uint32_t exported params (no signext i8)
 *   - static byte loops instead of memcpy / memset / struct copy
 *   - static buffers (64 KiB wasm stack)
 *   - no 64-bit multiplies (avoid __multi3)
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------------- */
/* NT 5.1 constants                                                          */
/* ------------------------------------------------------------------------- */

/* ras/inc/pppcp.h */
#define PPP_CCP_PROTOCOL                0x80FDu
#define CONFIG_REQ                      1u
#define CONFIG_ACK                      2u
#define CONFIG_NAK                      3u
#define CONFIG_REJ                      4u
#define TERM_REQ                        5u
#define TERM_ACK                        6u
#define CODE_REJ                        7u
#define PPP_CONFIG_HDR_LEN              4u
#define PPP_OPTION_HDR_LEN              2u

/* RFC 1962 Section 3: Reset-Request and Reset-Ack */
#define CCP_RESET_REQ                   14u
#define CCP_RESET_ACK                   15u

/* ras/ppp/rasccp/rasccp.h */
#define CCP_OPTION_OUI                  0u
#define CCP_OPTION_MSPPC                18u
#define CCP_OPTION_MSNT31RAS            254u
#define CCP_OPTION_MAX                  254u

#define CCP_N_MSPPC                     1u
#define CCP_N_OUI                       2u
#define CCP_N_PUBLIC                    4u

/* inc/rasman.h */
#define MSTYPE_COMPRESSION              0x00000001u
#define MSTYPE_ENCRYPTION_40            0x00000010u
#define MSTYPE_ENCRYPTION_40F           0x00000020u
#define MSTYPE_ENCRYPTION_128           0x00000040u
#define MSTYPE_ENCRYPTION_56            0x00000080u
#define MSTYPE_HISTORYLESS              0x01000000u

#define MSTYPE_ENC_MASK (MSTYPE_ENCRYPTION_40 | MSTYPE_ENCRYPTION_40F | \
                         MSTYPE_ENCRYPTION_56 | MSTYPE_ENCRYPTION_128)
#define MSTYPE_KNOWN_MASK (MSTYPE_ENC_MASK | MSTYPE_COMPRESSION | \
                           MSTYPE_HISTORYLESS)
#define MSTYPE_ACTIVE_MASK (MSTYPE_ENC_MASK | MSTYPE_COMPRESSION)

#define CCP_PAUSE_DATA                  0x00000001u
#define CCP_IS_SERVER                   0x00000002u
#define CCP_SET_COMPTYPE                0x00000008u

/* inc/rasppp.h */
#define PPPCFG_UseSwCompression         0x00000002u
#define PPPCFG_RequireEncryption        0x00000080u
#define PPPCFG_RequireStrongEncryption  0x00001000u
#define PPPCFG_DisableEncryption        0x00080000u

/* public/sdk/inc/winerror.h and raserror.h (RASBASE = 600) */
#define NO_ERROR                        0u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_BUFFER_TOO_SMALL          603u
#define ERROR_PPP_INVALID_PACKET        722u
#define ERROR_PROTOCOL_NOT_CONFIGURED   731u
#define ERROR_PPP_NOT_CONVERGING        732u
#define ERROR_NO_LOCAL_ENCRYPTION       741u
#define ERROR_NO_REMOTE_ENCRYPTION      742u

/* RADIUS Microsoft VSA 311/8 (MS-MPPE-Encryption-Types) bits from rasccp.c */
#define MS_MPPE_ENC_TYPE_40             0x00000002u
#define MS_MPPE_ENC_TYPE_128            0x00000004u
#define MS_MPPE_ENC_TYPE_56             0x00000008u

/* Buffer sizes (static storage avoids 64 KiB wasm stack overflow) */
#define RASCCP_BUF_SIZE                 1024u
#define RASCCP_SCRATCH_SIZE             512u
#define RASCCP_MAX_MAC_VALUE            32u

/* Layer state */
#define CCP_LAYER_DOWN                  0u
#define CCP_LAYER_STARTED               1u
#define CCP_LAYER_UP                    2u
#define CCP_LAYER_FINISHED              3u

/* Stats indices */
#define STAT_CONFIG_REQ_BUILT           0u
#define STAT_CONFIG_REQ_RECV            1u
#define STAT_CONFIG_ACK_SENT            2u
#define STAT_CONFIG_NAK_SENT            3u
#define STAT_CONFIG_REJ_SENT            4u
#define STAT_CONFIG_ACK_RECV            5u
#define STAT_CONFIG_NAK_RECV            6u
#define STAT_CONFIG_REJ_RECV            7u
#define STAT_RESET_REQ_SENT             8u
#define STAT_RESET_REQ_RECV             9u
#define STAT_RESET_ACK_SENT             10u
#define STAT_RESET_ACK_RECV             11u
#define STAT_INVALID_PACKETS            12u
#define STAT_ENC_POLICY_REJECTS         13u
#define STAT_COUNT                      14u

/* ------------------------------------------------------------------------- */
/* Internal data structures (modeled from rasccp.h)                          */
/* ------------------------------------------------------------------------- */

typedef struct _CCP_COMP_INFO {
    uint32_t flags;             /* RCI_Flags */
    uint32_t ms_comp_type;      /* RCI_MSCompressionType */
    uint32_t mac_comp_type;     /* RCI_MacCompressionType */
    uint32_t mac_value_len;     /* RCI_MacCompressionValueLength */
    uint8_t  mac_value[RASCCP_MAX_MAC_VALUE]; /* RCI_Proprietary / RCI_Public */
} CCP_COMP_INFO;

typedef struct _CCP_OPTIONS_STATE {
    uint32_t      negotiate;    /* CCP_N_* bitmask */
    CCP_COMP_INFO comp;
} CCP_OPTIONS_STATE;

typedef struct _CCP_SIDE_STATE {
    CCP_OPTIONS_STATE want;
    CCP_OPTIONS_STATE work;
} CCP_SIDE_STATE;

typedef struct _CCP_CB_STATE {
    uint32_t       f_server;
    uint32_t       f_force_encryption;
    uint32_t       f_disable_compression;
    uint32_t       f_disable_encryption;
    uint32_t       f_last_enc_bit_sent;
    uint32_t       f_old_last_enc_bit_sent;
    uint32_t       enc_types_mask;
    uint32_t       layer_state;
    uint32_t       last_error;
    uint32_t       last_result_code;
    uint32_t       send_proto;
    uint32_t       send_proto_data;
    uint32_t       recv_proto;
    uint32_t       recv_proto_data;
    CCP_SIDE_STATE local;
    CCP_SIDE_STATE remote;
} CCP_CB_STATE;

static CCP_CB_STATE g_cb;
static uint32_t g_stats[STAT_COUNT];
static uint8_t  g_buf[RASCCP_BUF_SIZE];
static uint8_t  g_scratch[RASCCP_SCRATCH_SIZE];

/* ------------------------------------------------------------------------- */
/* Freestanding byte/endian helpers (no libc calls)                          */
/* ------------------------------------------------------------------------- */

static void ccp_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0u;
    }
}

static void ccp_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

static int ccp_equal(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

static void ccp_copy_comp(CCP_COMP_INFO *dst, const CCP_COMP_INFO *src) {
    dst->flags = src->flags;
    dst->ms_comp_type = src->ms_comp_type;
    dst->mac_comp_type = src->mac_comp_type;
    dst->mac_value_len = src->mac_value_len;
    ccp_copy(dst->mac_value, src->mac_value, RASCCP_MAX_MAC_VALUE);
}

static void ccp_copy_opts(CCP_OPTIONS_STATE *dst, const CCP_OPTIONS_STATE *src) {
    dst->negotiate = src->negotiate;
    ccp_copy_comp(&dst->comp, &src->comp);
}

static void write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static uint32_t read_be16(const uint8_t *p) {
    return (((uint32_t)p[0]) << 8) | ((uint32_t)p[1]);
}

static void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

static uint32_t read_be32(const uint8_t *p) {
    return (((uint32_t)p[0]) << 24) |
           (((uint32_t)p[1]) << 16) |
           (((uint32_t)p[2]) << 8)  |
           ((uint32_t)p[3]);
}

/* ------------------------------------------------------------------------- */
/* Internal helpers matching rasccp.c                                        */
/* ------------------------------------------------------------------------- */

/*
 * CcpMakeOption (rasccp.c)
 * Returns NO_ERROR or ERROR_BUFFER_TOO_SMALL. Writes length into *out_len.
 */
static uint32_t ccp_make_option(
    const CCP_OPTIONS_STATE *opts,
    uint32_t opt_type,
    uint8_t *out,
    uint32_t out_cap,
    uint32_t *out_len
) {
    uint32_t val_len;
    uint32_t total;

    if (out_cap < PPP_OPTION_HDR_LEN) {
        return ERROR_BUFFER_TOO_SMALL;
    }

    out[0] = (uint8_t)(opt_type & 0xFFu);

    if (opt_type == CCP_OPTION_OUI) {
        val_len = opts->comp.mac_value_len;
        if (val_len > RASCCP_MAX_MAC_VALUE) {
            val_len = RASCCP_MAX_MAC_VALUE;
        }
        total = PPP_OPTION_HDR_LEN + val_len;
        if (total > out_cap || total > 255u) {
            return ERROR_BUFFER_TOO_SMALL;
        }
        out[1] = (uint8_t)total;
        ccp_copy(out + PPP_OPTION_HDR_LEN, opts->comp.mac_value, val_len);
        *out_len = total;
        return NO_ERROR;
    }

    if (opt_type == CCP_OPTION_MSPPC) {
        total = PPP_OPTION_HDR_LEN + 4u;
        if (total > out_cap) {
            return ERROR_BUFFER_TOO_SMALL;
        }
        out[1] = (uint8_t)total;
        write_be32(out + PPP_OPTION_HDR_LEN, opts->comp.ms_comp_type);
        *out_len = total;
        return NO_ERROR;
    }

    /* Public compression type */
    val_len = opts->comp.mac_value_len;
    if (val_len > RASCCP_MAX_MAC_VALUE) {
        val_len = RASCCP_MAX_MAC_VALUE;
    }
    total = PPP_OPTION_HDR_LEN + val_len;
    if (total > out_cap || total > 255u) {
        return ERROR_BUFFER_TOO_SMALL;
    }
    out[1] = (uint8_t)total;
    ccp_copy(out + PPP_OPTION_HDR_LEN, opts->comp.mac_value, val_len);
    *out_len = total;
    return NO_ERROR;
}

/*
 * CcpBuildOptionList (rasccp.c)
 * Builds options in ascending order: OUI (0), PUBLIC (mac_comp_type / MAX),
 * MSPPC (18). Note: rasccp.c calls CcpMakeOption with CCP_OPTION_MAX for PUBLIC.
 */
static uint32_t ccp_build_option_list(
    uint8_t *out,
    uint32_t out_cap,
    const CCP_OPTIONS_STATE *opts,
    uint32_t negotiate,
    uint32_t *out_written
) {
    uint32_t pos = 0;
    uint32_t len = 0;
    uint32_t err;

    if (negotiate & CCP_N_OUI) {
        err = ccp_make_option(opts, CCP_OPTION_OUI, out + pos, out_cap - pos, &len);
        if (err != NO_ERROR) {
            return err;
        }
        pos += len;
    }

    if (negotiate & CCP_N_PUBLIC) {
        err = ccp_make_option(opts, CCP_OPTION_MAX, out + pos, out_cap - pos, &len);
        if (err != NO_ERROR) {
            return err;
        }
        pos += len;
    }

    if (negotiate & CCP_N_MSPPC) {
        err = ccp_make_option(opts, CCP_OPTION_MSPPC, out + pos, out_cap - pos, &len);
        if (err != NO_ERROR) {
            return err;
        }
        pos += len;
    }

    *out_written = pos;
    return NO_ERROR;
}

/*
 * CcpCheckOption (rasccp.c)
 * Validates one option against pCcpSide->want and updates pCcpSide->work.
 * Sets *out_code to CONFIG_ACK, CONFIG_NAK, or CONFIG_REJ.
 */
static uint32_t ccp_check_option(
    CCP_SIDE_STATE *side,
    const uint8_t *opt,
    uint32_t *out_code,
    uint32_t f_making_result
) {
    uint32_t opt_type = opt[0];
    uint32_t opt_len = opt[1];
    uint32_t enc_types;
    uint32_t enc_requested;
    uint32_t work_ms;

    *out_code = CONFIG_ACK;

    if (opt_type == CCP_OPTION_OUI) {
        if (opt_len < PPP_OPTION_HDR_LEN + 4u) {
            return ERROR_PPP_INVALID_PACKET;
        }
        if (g_cb.f_disable_compression || g_cb.f_force_encryption) {
            *out_code = CONFIG_REJ;
            return NO_ERROR;
        }
        if (side->want.comp.mac_comp_type != CCP_OPTION_OUI) {
            *out_code = CONFIG_REJ;
            return NO_ERROR;
        }
        ccp_copy_comp(&side->work.comp, &side->want.comp);
        side->work.comp.mac_comp_type = CCP_OPTION_OUI;
        if (opt_len != PPP_OPTION_HDR_LEN + side->want.comp.mac_value_len) {
            *out_code = CONFIG_NAK;
            return NO_ERROR;
        }
        if (!ccp_equal(opt + PPP_OPTION_HDR_LEN,
                       side->want.comp.mac_value,
                       opt_len - PPP_OPTION_HDR_LEN)) {
            *out_code = CONFIG_NAK;
            return NO_ERROR;
        }
        return NO_ERROR;
    }

    if (opt_type == CCP_OPTION_MSPPC) {
        if (opt_len != PPP_OPTION_HDR_LEN + 4u) {
            return ERROR_PPP_INVALID_PACKET;
        }

        work_ms = read_be32(opt + PPP_OPTION_HDR_LEN);

        /* Reject compression bit via NAK if disabled */
        if (g_cb.f_disable_compression && (work_ms & MSTYPE_COMPRESSION)) {
            work_ms &= ~MSTYPE_COMPRESSION;
            *out_code = CONFIG_NAK;
        }

        /* Historyless only accepted if supported locally */
        if (work_ms & MSTYPE_HISTORYLESS) {
            if (!(side->want.comp.ms_comp_type & MSTYPE_HISTORYLESS)) {
                work_ms &= ~MSTYPE_HISTORYLESS;
                *out_code = CONFIG_NAK;
            }
        }

        enc_types = side->want.comp.ms_comp_type & MSTYPE_ENC_MASK;
        enc_requested = work_ms & MSTYPE_ENC_MASK;

        /* Priority: 128 -> 56 -> 40F -> 40 (matches rasccp.c lines 875-1035) */
        if (work_ms & MSTYPE_ENCRYPTION_128) {
            if (enc_types & MSTYPE_ENCRYPTION_128) {
                if (work_ms & (MSTYPE_ENCRYPTION_40F | MSTYPE_ENCRYPTION_40 | MSTYPE_ENCRYPTION_56)) {
                    work_ms &= ~(MSTYPE_ENCRYPTION_40F | MSTYPE_ENCRYPTION_40 | MSTYPE_ENCRYPTION_56);
                    *out_code = CONFIG_NAK;
                }
            } else {
                work_ms &= ~MSTYPE_ENCRYPTION_128;
                *out_code = CONFIG_NAK;
            }
        }

        if (work_ms & MSTYPE_ENCRYPTION_56) {
            if (enc_types & MSTYPE_ENCRYPTION_56) {
                if (work_ms & (MSTYPE_ENCRYPTION_40F | MSTYPE_ENCRYPTION_40)) {
                    work_ms &= ~(MSTYPE_ENCRYPTION_40F | MSTYPE_ENCRYPTION_40);
                    *out_code = CONFIG_NAK;
                }
            } else {
                work_ms &= ~MSTYPE_ENCRYPTION_56;
                *out_code = CONFIG_NAK;
            }
        }

        if (work_ms & MSTYPE_ENCRYPTION_40F) {
            if (enc_types & MSTYPE_ENCRYPTION_40F) {
                if (work_ms & MSTYPE_ENCRYPTION_40) {
                    work_ms &= ~MSTYPE_ENCRYPTION_40;
                    *out_code = CONFIG_NAK;
                }
            } else {
                work_ms &= ~MSTYPE_ENCRYPTION_40F;
                *out_code = CONFIG_NAK;
            }
        }

        if (work_ms & MSTYPE_ENCRYPTION_40) {
            if (!(enc_types & MSTYPE_ENCRYPTION_40)) {
                work_ms &= ~MSTYPE_ENCRYPTION_40;
                *out_code = CONFIG_NAK;
            }
        }

        /*
         * If no encryption bit remains, but we require encryption or peer
         * asked for it, NAK with a supported scheme (single bit when making
         * a Config-Result, matching rasccp.c lines 1051-1145).
         */
        if ((work_ms & MSTYPE_ENC_MASK) == 0u) {
            if (g_cb.f_force_encryption || enc_requested) {
                if (enc_types != 0u) {
                    if (f_making_result) {
                        uint32_t guard;
                        g_cb.f_old_last_enc_bit_sent = g_cb.f_last_enc_bit_sent;
                        for (guard = 0; guard < 12u; guard++) {
                            if (g_cb.f_last_enc_bit_sent == 0u) {
                                g_cb.f_last_enc_bit_sent = MSTYPE_ENCRYPTION_128;
                            } else if (g_cb.f_last_enc_bit_sent == MSTYPE_ENCRYPTION_128) {
                                g_cb.f_last_enc_bit_sent = MSTYPE_ENCRYPTION_56;
                            } else if (g_cb.f_last_enc_bit_sent == MSTYPE_ENCRYPTION_56) {
                                g_cb.f_last_enc_bit_sent = MSTYPE_ENCRYPTION_40F;
                            } else if (g_cb.f_last_enc_bit_sent == MSTYPE_ENCRYPTION_40F) {
                                g_cb.f_last_enc_bit_sent = MSTYPE_ENCRYPTION_40;
                            } else {
                                g_cb.f_last_enc_bit_sent = 0u;
                                if (!g_cb.f_force_encryption) {
                                    *out_code = CONFIG_NAK;
                                    break;
                                }
                            }

                            if (g_cb.f_last_enc_bit_sent & enc_types) {
                                work_ms |= g_cb.f_last_enc_bit_sent;
                                *out_code = CONFIG_NAK;
                                break;
                            }
                        }
                    } else if (g_cb.f_force_encryption) {
                        side->work.comp.ms_comp_type = work_ms;
                        return ERROR_NO_REMOTE_ENCRYPTION;
                    } else {
                        work_ms |= enc_types;
                        *out_code = CONFIG_NAK;
                    }
                }
            }
        }

        /* Strip unknown bits */
        if (work_ms & ~MSTYPE_KNOWN_MASK) {
            work_ms &= MSTYPE_KNOWN_MASK;
            *out_code = CONFIG_NAK;
        }

        /* If NAKing with nothing left, reject the option */
        if (*out_code == CONFIG_NAK && (work_ms & MSTYPE_ACTIVE_MASK) == 0u) {
            *out_code = CONFIG_REJ;
        }

        side->work.comp.ms_comp_type = work_ms;
        return NO_ERROR;
    }

    /* Public compression option */
    if (opt_len < PPP_OPTION_HDR_LEN) {
        return ERROR_PPP_INVALID_PACKET;
    }
    if (g_cb.f_disable_compression || g_cb.f_force_encryption) {
        *out_code = CONFIG_REJ;
        return NO_ERROR;
    }
    if (opt_type != side->want.comp.mac_comp_type) {
        *out_code = CONFIG_REJ;
        return NO_ERROR;
    }
    ccp_copy_comp(&side->work.comp, &side->want.comp);
    if (opt_len != PPP_OPTION_HDR_LEN + side->want.comp.mac_value_len) {
        *out_code = CONFIG_NAK;
        return NO_ERROR;
    }
    if (!ccp_equal(opt + PPP_OPTION_HDR_LEN,
                   side->want.comp.mac_value,
                   opt_len - PPP_OPTION_HDR_LEN)) {
        *out_code = CONFIG_NAK;
        return NO_ERROR;
    }
    return NO_ERROR;
}

static void init_side_policy(
    CCP_SIDE_STATE *side,
    uint32_t ms_comp,
    uint32_t mac_type,
    uint32_t enc_types,
    uint32_t f_force,
    uint32_t f_disable_comp,
    uint32_t f_disable_enc,
    uint32_t *out_err
) {
    *out_err = NO_ERROR;
    side->want.negotiate = 0u;
    side->want.comp.flags = 0u;
    side->want.comp.ms_comp_type = ms_comp;
    side->want.comp.mac_comp_type = mac_type;

    if (side->want.comp.mac_comp_type == CCP_OPTION_MSNT31RAS) {
        side->want.comp.mac_comp_type = CCP_OPTION_MAX + 1u;
    }

    if (side->want.comp.ms_comp_type != 0u) {
        side->want.negotiate = CCP_N_MSPPC;
    }

    if (side->want.comp.mac_comp_type <= CCP_OPTION_MAX) {
        if (side->want.comp.mac_comp_type == CCP_OPTION_OUI) {
            side->want.negotiate |= CCP_N_OUI;
        } else {
            side->want.negotiate |= CCP_N_PUBLIC;
        }
    }

    if (f_force) {
        if ((side->want.comp.ms_comp_type & enc_types) == 0u) {
            *out_err = ERROR_NO_LOCAL_ENCRYPTION;
            return;
        }
        side->want.comp.ms_comp_type &= (enc_types | MSTYPE_HISTORYLESS | MSTYPE_COMPRESSION);
        side->want.negotiate &= ~(CCP_N_PUBLIC | CCP_N_OUI);
    }

    if (f_disable_comp) {
        side->want.negotiate &= ~(CCP_N_PUBLIC | CCP_N_OUI);
        side->want.comp.ms_comp_type &= ~MSTYPE_COMPRESSION;
    }

    if (f_disable_enc) {
        side->want.comp.ms_comp_type &= ~MSTYPE_ENC_MASK;
    }

    if (!f_disable_enc && !f_force) {
        uint32_t allowed = side->want.comp.ms_comp_type & enc_types;
        side->want.comp.ms_comp_type &= ~MSTYPE_ENC_MASK;
        side->want.comp.ms_comp_type |= allowed;
    }
}

/* ------------------------------------------------------------------------- */
/* Exported WASM API                                                         */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t rasccp_get_buffer_ptr(void) {
    return (uint32_t)(uintptr_t)g_buf;
}

WASM_EXPORT uint32_t rasccp_get_buffer_size(void) {
    return RASCCP_BUF_SIZE;
}

WASM_EXPORT uint32_t rasccp_get_protocol_id(void) {
    return PPP_CCP_PROTOCOL;
}

WASM_EXPORT void rasccp_reset_stats(void) {
    uint32_t i;
    for (i = 0; i < STAT_COUNT; i++) {
        g_stats[i] = 0u;
    }
}

WASM_EXPORT void rasccp_reset_state(void) {
    ccp_zero((uint8_t *)&g_cb, (uint32_t)sizeof(g_cb));
    ccp_zero(g_buf, RASCCP_BUF_SIZE);
    ccp_zero(g_scratch, RASCCP_SCRATCH_SIZE);
    rasccp_reset_stats();
}

/*
 * Ports CcpBegin (rasccp.c lines 92-450).
 * dwAttrPolicy: RADIUS MS VSA 311/7 value (2 = force encryption, 0 = unset).
 * dwAttrTypes:  RADIUS MS VSA 311/8 bitmask (0 = unset).
 */
WASM_EXPORT uint32_t rasccp_begin(
    uint32_t f_server,
    uint32_t f_is_l2tp,
    uint32_t dw_config_mask,
    uint32_t f_has_mppe_keys,
    uint32_t dw_attr_policy,
    uint32_t dw_attr_types,
    uint32_t local_ms_comp,
    uint32_t local_mac_type,
    uint32_t remote_ms_comp,
    uint32_t remote_mac_type
) {
    uint32_t enc_types = 0u;
    uint32_t f_disable_enc;
    uint32_t err = NO_ERROR;

    ccp_zero((uint8_t *)&g_cb, (uint32_t)sizeof(g_cb));
    g_cb.f_server = f_server ? 1u : 0u;
    g_cb.f_force_encryption = 0u;
    g_cb.f_disable_compression = (dw_config_mask & PPPCFG_UseSwCompression) ? 0u : 1u;
    f_disable_enc = (dw_config_mask & PPPCFG_DisableEncryption) ? 1u : 0u;

    if (g_cb.f_server) {
        if (f_is_l2tp) {
            enc_types = MSTYPE_ENC_MASK;
        } else {
            if (dw_attr_policy == 2u) {
                f_disable_enc = 0u;
                g_cb.f_force_encryption = 1u;
            }
            if (dw_attr_types != 0u) {
                if (dw_attr_types & MS_MPPE_ENC_TYPE_40) {
                    enc_types |= (MSTYPE_ENCRYPTION_40 | MSTYPE_ENCRYPTION_40F);
                }
                if (dw_attr_types & MS_MPPE_ENC_TYPE_128) {
                    enc_types |= MSTYPE_ENCRYPTION_128;
                }
                if (dw_attr_types & MS_MPPE_ENC_TYPE_56) {
                    enc_types |= MSTYPE_ENCRYPTION_56;
                }
                if (enc_types == 0u) {
                    f_disable_enc = 1u;
                    g_cb.f_force_encryption = 0u;
                }
            } else {
                enc_types = MSTYPE_ENC_MASK;
            }
        }
    } else {
        if (dw_config_mask & PPPCFG_RequireEncryption) {
            enc_types |= (MSTYPE_ENCRYPTION_40 | MSTYPE_ENCRYPTION_40F | MSTYPE_ENCRYPTION_56);
            f_disable_enc = 0u;
            g_cb.f_force_encryption = 1u;
        }
        if (dw_config_mask & PPPCFG_RequireStrongEncryption) {
            enc_types |= MSTYPE_ENCRYPTION_128;
            f_disable_enc = 0u;
            g_cb.f_force_encryption = 1u;
        }
        if (!f_disable_enc && enc_types == 0u) {
            f_disable_enc = 0u;
            g_cb.f_force_encryption = 0u;
            enc_types = MSTYPE_ENC_MASK;
        }
    }

    if (!f_has_mppe_keys) {
        if (g_cb.f_force_encryption) {
            g_stats[STAT_ENC_POLICY_REJECTS]++;
            g_cb.last_error = ERROR_NO_LOCAL_ENCRYPTION;
            return ERROR_NO_LOCAL_ENCRYPTION;
        }
        f_disable_enc = 1u;
        g_cb.f_force_encryption = 0u;
        enc_types = MSTYPE_ENC_MASK;
    }

    g_cb.f_disable_encryption = f_disable_enc;
    g_cb.enc_types_mask = enc_types;

    init_side_policy(&g_cb.local, local_ms_comp, local_mac_type, enc_types,
                     g_cb.f_force_encryption, g_cb.f_disable_compression,
                     f_disable_enc, &err);
    if (err != NO_ERROR) {
        g_stats[STAT_ENC_POLICY_REJECTS]++;
        g_cb.last_error = err;
        return err;
    }

    ccp_copy_opts(&g_cb.local.work, &g_cb.local.want);

    if ((g_cb.local.want.comp.ms_comp_type & MSTYPE_ACTIVE_MASK) == 0u) {
        g_cb.local.want.negotiate &= ~CCP_N_MSPPC;
    }

    /* If we do not require encryption locally, do not request it */
    if (!g_cb.f_force_encryption) {
        g_cb.local.work.comp.ms_comp_type &= ~MSTYPE_ENC_MASK;
    }

    init_side_policy(&g_cb.remote, remote_ms_comp, remote_mac_type, enc_types,
                     g_cb.f_force_encryption, g_cb.f_disable_compression,
                     f_disable_enc, &err);
    if (err != NO_ERROR) {
        g_stats[STAT_ENC_POLICY_REJECTS]++;
        g_cb.last_error = err;
        return err;
    }

    if ((g_cb.remote.want.comp.ms_comp_type & MSTYPE_ACTIVE_MASK) == 0u) {
        g_cb.remote.want.negotiate &= ~CCP_N_MSPPC;
    }

    ccp_copy_opts(&g_cb.remote.work, &g_cb.remote.want);

    if (g_cb.remote.want.negotiate == 0u && g_cb.local.want.negotiate == 0u) {
        g_cb.last_error = ERROR_PROTOCOL_NOT_CONFIGURED;
        return ERROR_PROTOCOL_NOT_CONFIGURED;
    }

    if (g_cb.f_force_encryption) {
        g_cb.local.want.comp.flags = CCP_PAUSE_DATA;
        g_cb.remote.want.comp.flags = CCP_PAUSE_DATA;
    }

    g_cb.layer_state = CCP_LAYER_STARTED;
    g_cb.last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT uint32_t rasccp_set_local_mac_value(uint32_t buf_offset, uint32_t len) {
    if (len > RASCCP_MAX_MAC_VALUE || buf_offset + len > RASCCP_BUF_SIZE) {
        g_cb.last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    ccp_copy(g_cb.local.want.comp.mac_value, g_buf + buf_offset, len);
    g_cb.local.want.comp.mac_value_len = len;
    ccp_copy(g_cb.local.work.comp.mac_value, g_buf + buf_offset, len);
    g_cb.local.work.comp.mac_value_len = len;
    return NO_ERROR;
}

WASM_EXPORT uint32_t rasccp_set_remote_mac_value(uint32_t buf_offset, uint32_t len) {
    if (len > RASCCP_MAX_MAC_VALUE || buf_offset + len > RASCCP_BUF_SIZE) {
        g_cb.last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    ccp_copy(g_cb.remote.want.comp.mac_value, g_buf + buf_offset, len);
    g_cb.remote.want.comp.mac_value_len = len;
    ccp_copy(g_cb.remote.work.comp.mac_value, g_buf + buf_offset, len);
    g_cb.remote.work.comp.mac_value_len = len;
    return NO_ERROR;
}

WASM_EXPORT uint32_t rasccp_make_option_msppc(
    uint32_t ms_bits,
    uint32_t out_offset,
    uint32_t out_cap
) {
    CCP_OPTIONS_STATE tmp;
    uint32_t written = 0u;
    uint32_t err;

    if (out_offset + out_cap > RASCCP_BUF_SIZE || out_offset > RASCCP_BUF_SIZE) {
        g_cb.last_error = ERROR_BUFFER_TOO_SMALL;
        return 0u;
    }
    ccp_zero((uint8_t *)&tmp, (uint32_t)sizeof(tmp));
    tmp.comp.ms_comp_type = ms_bits;
    err = ccp_make_option(&tmp, CCP_OPTION_MSPPC, g_buf + out_offset, out_cap, &written);
    if (err != NO_ERROR) {
        g_cb.last_error = err;
        return 0u;
    }
    g_cb.last_error = NO_ERROR;
    return written;
}

/*
 * Ports CcpMakeConfigRequest (rasccp.c lines 1255-1285).
 * Returns total packet bytes written to g_buf + out_offset, or 0 on error.
 */
WASM_EXPORT uint32_t rasccp_make_config_request(
    uint8_t id,
    uint32_t out_offset,
    uint32_t out_cap
) {
    uint32_t data_len = 0u;
    uint32_t err;
    uint8_t *out;

    if (out_offset > RASCCP_BUF_SIZE || out_offset + out_cap > RASCCP_BUF_SIZE) {
        g_cb.last_error = ERROR_BUFFER_TOO_SMALL;
        return 0u;
    }
    if (out_cap < PPP_CONFIG_HDR_LEN) {
        g_cb.last_error = ERROR_BUFFER_TOO_SMALL;
        return 0u;
    }

    out = g_buf + out_offset;
    err = ccp_build_option_list(out + PPP_CONFIG_HDR_LEN,
                                out_cap - PPP_CONFIG_HDR_LEN,
                                &g_cb.local.work,
                                g_cb.local.work.negotiate,
                                &data_len);
    if (err != NO_ERROR) {
        g_cb.last_error = err;
        return 0u;
    }

    out[0] = (uint8_t)CONFIG_REQ;
    out[1] = id;
    write_be16(out + 2, PPP_CONFIG_HDR_LEN + data_len);
    g_stats[STAT_CONFIG_REQ_BUILT]++;
    g_cb.last_error = NO_ERROR;
    return PPP_CONFIG_HDR_LEN + data_len;
}

/*
 * Ports CcpCheckOption for CCP_OPTION_MSPPC directly.
 * Returns CONFIG_ACK (2), CONFIG_NAK (3), CONFIG_REJ (4), or 0 on error.
 */
WASM_EXPORT uint32_t rasccp_check_option_msppc(
    uint32_t ms_bits,
    uint32_t f_making_result,
    uint32_t f_remote_side
) {
    uint8_t opt[6];
    uint32_t code = CONFIG_ACK;
    uint32_t err;
    CCP_SIDE_STATE *side = f_remote_side ? &g_cb.remote : &g_cb.local;

    opt[0] = (uint8_t)CCP_OPTION_MSPPC;
    opt[1] = 6u;
    write_be32(opt + 2, ms_bits);

    err = ccp_check_option(side, opt, &code, f_making_result ? 1u : 0u);
    if (err != NO_ERROR) {
        g_cb.last_error = err;
        g_cb.last_result_code = 0u;
        return 0u;
    }
    g_cb.last_error = NO_ERROR;
    g_cb.last_result_code = code;
    return code;
}

/*
 * Ports CcpMakeConfigResult (rasccp.c lines 1295-1495).
 * Returns total response packet bytes written to g_buf + out_offset, or 0 on error.
 */
WASM_EXPORT uint32_t rasccp_make_config_result(
    uint32_t in_offset,
    uint32_t in_len,
    uint32_t out_offset,
    uint32_t out_cap,
    uint32_t f_reject_naks
) {
    const uint8_t *in_pkt;
    uint8_t *out_pkt;
    uint32_t pkt_len;
    uint32_t recv_rem;
    uint32_t recv_pos;
    uint32_t send_pos;
    uint32_t send_cap;
    uint32_t num_opts = 0u;
    uint32_t result_type = CONFIG_ACK;
    uint32_t opt_code;
    uint32_t opt_len;
    uint32_t opt_type;
    uint32_t written = 0u;
    uint32_t err;

    if (in_offset > RASCCP_BUF_SIZE || in_offset + in_len > RASCCP_BUF_SIZE ||
        out_offset > RASCCP_BUF_SIZE || out_offset + out_cap > RASCCP_BUF_SIZE) {
        g_cb.last_error = ERROR_BUFFER_TOO_SMALL;
        return 0u;
    }
    if (in_len < PPP_CONFIG_HDR_LEN || out_cap < PPP_CONFIG_HDR_LEN) {
        g_stats[STAT_INVALID_PACKETS]++;
        g_cb.last_error = ERROR_PPP_INVALID_PACKET;
        return 0u;
    }

    in_pkt = g_buf + in_offset;
    out_pkt = g_buf + out_offset;
    pkt_len = read_be16(in_pkt + 2);
    if (pkt_len < PPP_CONFIG_HDR_LEN || pkt_len > in_len) {
        g_stats[STAT_INVALID_PACKETS]++;
        g_cb.last_error = ERROR_PPP_INVALID_PACKET;
        return 0u;
    }

    g_stats[STAT_CONFIG_REQ_RECV]++;
    g_cb.remote.work.negotiate = 0u;

    recv_pos = PPP_CONFIG_HDR_LEN;
    recv_rem = pkt_len - PPP_CONFIG_HDR_LEN;
    send_pos = PPP_CONFIG_HDR_LEN;
    send_cap = out_cap;

    while (recv_rem > 0u) {
        if (recv_rem < PPP_OPTION_HDR_LEN) {
            g_stats[STAT_INVALID_PACKETS]++;
            g_cb.last_error = ERROR_PPP_INVALID_PACKET;
            return 0u;
        }
        opt_type = in_pkt[recv_pos];
        opt_len = in_pkt[recv_pos + 1];
        if (opt_len < PPP_OPTION_HDR_LEN || opt_len > recv_rem) {
            g_stats[STAT_INVALID_PACKETS]++;
            g_cb.last_error = ERROR_PPP_INVALID_PACKET;
            return 0u;
        }

        num_opts++;
        err = ccp_check_option(&g_cb.remote, in_pkt + recv_pos, &opt_code, 1u);
        if (err != NO_ERROR) {
            g_stats[STAT_INVALID_PACKETS]++;
            g_cb.last_error = err;
            return 0u;
        }

        if ((result_type == CONFIG_ACK && opt_code != CONFIG_ACK) ||
            (result_type == CONFIG_NAK && opt_code == CONFIG_REJ)) {
            result_type = opt_code;
            send_pos = PPP_CONFIG_HDR_LEN;
        }

        if (opt_code != CONFIG_REJ && opt_type <= CCP_OPTION_MAX) {
            if (opt_type == CCP_OPTION_OUI) {
                g_cb.remote.work.negotiate |= CCP_N_OUI;
            } else if (opt_type == CCP_OPTION_MSPPC) {
                g_cb.remote.work.negotiate |= CCP_N_MSPPC;
            } else {
                g_cb.remote.work.negotiate |= CCP_N_PUBLIC;
            }
        }

        if (opt_code == result_type) {
            if (opt_code == CONFIG_REJ || (opt_code == CONFIG_NAK && f_reject_naks)) {
                if (send_pos + opt_len > send_cap) {
                    g_cb.last_error = ERROR_BUFFER_TOO_SMALL;
                    return 0u;
                }
                ccp_copy(out_pkt + send_pos, in_pkt + recv_pos, opt_len);
                send_pos += opt_len;
            }
        }

        recv_pos += opt_len;
        recv_rem -= opt_len;
    }

    if (result_type == CONFIG_NAK && f_reject_naks) {
        out_pkt[0] = (uint8_t)CONFIG_REJ;
    } else {
        out_pkt[0] = (uint8_t)result_type;
    }
    out_pkt[1] = in_pkt[1];

    if (num_opts == 0u && g_cb.f_force_encryption) {
        num_opts = 1u;
        g_cb.remote.work.negotiate = CCP_N_MSPPC;
        result_type = CONFIG_NAK;
    }

    if ((result_type == CONFIG_ACK || result_type == CONFIG_NAK) && num_opts > 0u) {
        if (g_cb.remote.work.negotiate & CCP_N_MSPPC) {
            g_cb.remote.work.negotiate = CCP_N_MSPPC;
            err = ccp_make_option(&g_cb.remote.work, CCP_OPTION_MSPPC,
                                  out_pkt + send_pos, send_cap - send_pos, &written);
        } else if (g_cb.remote.work.negotiate & CCP_N_OUI) {
            g_cb.remote.work.negotiate = CCP_N_OUI;
            err = ccp_make_option(&g_cb.remote.work, CCP_OPTION_OUI,
                                  out_pkt + send_pos, send_cap - send_pos, &written);
        } else {
            g_cb.remote.work.negotiate = CCP_N_PUBLIC;
            err = ccp_make_option(&g_cb.remote.work, CCP_OPTION_MAX,
                                  out_pkt + send_pos, send_cap - send_pos, &written);
        }
        if (err != NO_ERROR) {
            g_cb.last_error = err;
            return 0u;
        }
        send_pos += written;

        if (num_opts > 1u && result_type == CONFIG_ACK) {
            out_pkt[0] = (uint8_t)CONFIG_NAK;
        } else {
            out_pkt[0] = (uint8_t)result_type;
        }
    }

    if (out_pkt[0] == CONFIG_REJ) {
        g_cb.f_last_enc_bit_sent = g_cb.f_old_last_enc_bit_sent;
        g_stats[STAT_CONFIG_REJ_SENT]++;
    } else {
        g_cb.f_old_last_enc_bit_sent = g_cb.f_last_enc_bit_sent;
        if (out_pkt[0] == CONFIG_ACK) {
            g_stats[STAT_CONFIG_ACK_SENT]++;
        } else {
            g_stats[STAT_CONFIG_NAK_SENT]++;
        }
    }

    write_be16(out_pkt + 2, send_pos);
    g_cb.last_result_code = out_pkt[0];
    g_cb.last_error = NO_ERROR;
    return send_pos;
}

/*
 * Ports CcpConfigAckReceived (rasccp.c lines 1505-1545).
 */
WASM_EXPORT uint32_t rasccp_config_ack_received(uint32_t in_offset, uint32_t in_len) {
    const uint8_t *pkt;
    uint32_t pkt_len;
    uint32_t data_len;
    uint32_t built_len = 0u;
    uint32_t err;

    if (in_offset > RASCCP_BUF_SIZE || in_offset + in_len > RASCCP_BUF_SIZE ||
        in_len < PPP_CONFIG_HDR_LEN) {
        g_stats[STAT_INVALID_PACKETS]++;
        g_cb.last_error = ERROR_PPP_INVALID_PACKET;
        return ERROR_PPP_INVALID_PACKET;
    }

    pkt = g_buf + in_offset;
    pkt_len = read_be16(pkt + 2);
    if (pkt_len < PPP_CONFIG_HDR_LEN || pkt_len > in_len) {
        g_stats[STAT_INVALID_PACKETS]++;
        g_cb.last_error = ERROR_PPP_INVALID_PACKET;
        return ERROR_PPP_INVALID_PACKET;
    }
    data_len = pkt_len - PPP_CONFIG_HDR_LEN;

    err = ccp_build_option_list(g_scratch, RASCCP_SCRATCH_SIZE,
                                &g_cb.local.work, g_cb.local.work.negotiate,
                                &built_len);
    if (err != NO_ERROR) {
        g_cb.last_error = err;
        return err;
    }
    if (data_len != built_len || !ccp_equal(g_scratch, pkt + PPP_CONFIG_HDR_LEN, data_len)) {
        g_stats[STAT_INVALID_PACKETS]++;
        g_cb.last_error = ERROR_PPP_INVALID_PACKET;
        return ERROR_PPP_INVALID_PACKET;
    }

    g_stats[STAT_CONFIG_ACK_RECV]++;
    g_cb.last_error = NO_ERROR;
    return NO_ERROR;
}

/*
 * Ports CcpConfigNakReceived (rasccp.c lines 1555-1675).
 */
WASM_EXPORT uint32_t rasccp_config_nak_received(uint32_t in_offset, uint32_t in_len) {
    const uint8_t *pkt;
    uint32_t pkt_len;
    uint32_t pos;
    uint32_t rem;
    uint32_t last_opt = 0u;
    uint32_t acceptable = 0u;
    uint32_t result = 0u;
    uint32_t err;

    if (in_offset > RASCCP_BUF_SIZE || in_offset + in_len > RASCCP_BUF_SIZE ||
        in_len < PPP_CONFIG_HDR_LEN) {
        g_stats[STAT_INVALID_PACKETS]++;
        g_cb.last_error = ERROR_PPP_INVALID_PACKET;
        return ERROR_PPP_INVALID_PACKET;
    }

    pkt = g_buf + in_offset;
    pkt_len = read_be16(pkt + 2);
    if (pkt_len < PPP_CONFIG_HDR_LEN || pkt_len > in_len) {
        g_stats[STAT_INVALID_PACKETS]++;
        g_cb.last_error = ERROR_PPP_INVALID_PACKET;
        return ERROR_PPP_INVALID_PACKET;
    }

    pos = PPP_CONFIG_HDR_LEN;
    rem = pkt_len - PPP_CONFIG_HDR_LEN;

    while (rem > 0u) {
        uint32_t opt_type;
        uint32_t opt_len;
        if (rem < PPP_OPTION_HDR_LEN) {
            g_stats[STAT_INVALID_PACKETS]++;
            g_cb.last_error = ERROR_PPP_INVALID_PACKET;
            return ERROR_PPP_INVALID_PACKET;
        }
        opt_type = pkt[pos];
        opt_len = pkt[pos + 1];
        if (opt_len < PPP_OPTION_HDR_LEN || opt_len > rem) {
            g_stats[STAT_INVALID_PACKETS]++;
            g_cb.last_error = ERROR_PPP_INVALID_PACKET;
            return ERROR_PPP_INVALID_PACKET;
        }
        if (opt_type < last_opt) {
            g_stats[STAT_INVALID_PACKETS]++;
            g_cb.last_error = ERROR_PPP_INVALID_PACKET;
            return ERROR_PPP_INVALID_PACKET;
        }
        last_opt = opt_type;

        err = ccp_check_option(&g_cb.local, pkt + pos, &result, 0u);
        if (err != NO_ERROR) {
            g_cb.last_error = err;
            return err;
        }

        if (opt_type == CCP_OPTION_OUI) {
            if (result == CONFIG_REJ) {
                g_cb.local.work.negotiate &= ~CCP_N_OUI;
            }
            if (result == CONFIG_ACK) {
                acceptable |= CCP_N_OUI;
            }
        } else if (opt_type == CCP_OPTION_MSPPC) {
            if (result == CONFIG_REJ) {
                g_cb.local.work.negotiate &= ~CCP_N_MSPPC;
            }
            if (result == CONFIG_ACK) {
                acceptable |= CCP_N_MSPPC;
            }
        } else {
            if (result == CONFIG_REJ) {
                g_cb.local.work.negotiate &= ~CCP_N_PUBLIC;
            }
            if (result == CONFIG_ACK) {
                acceptable |= CCP_N_PUBLIC;
            }
        }

        pos += opt_len;
        rem -= opt_len;
    }

    if (g_cb.local.work.negotiate == 0u) {
        acceptable = g_cb.f_force_encryption ? CCP_N_MSPPC : 0u;
    }

    if (acceptable & CCP_N_OUI) {
        g_cb.local.work.negotiate = CCP_N_OUI;
    } else if (acceptable & CCP_N_PUBLIC) {
        g_cb.local.work.negotiate = CCP_N_PUBLIC;
    } else if (acceptable & CCP_N_MSPPC) {
        g_cb.local.work.negotiate = CCP_N_MSPPC;
    }

    g_stats[STAT_CONFIG_NAK_RECV]++;
    g_cb.last_error = NO_ERROR;
    return NO_ERROR;
}

/*
 * Ports CcpConfigRejReceived (rasccp.c lines 1685-1755).
 */
WASM_EXPORT uint32_t rasccp_config_rej_received(uint32_t in_offset, uint32_t in_len) {
    const uint8_t *pkt;
    uint32_t pkt_len;
    uint32_t pos;
    uint32_t rem;
    uint32_t built_len = 0u;
    uint32_t err;

    if (in_offset > RASCCP_BUF_SIZE || in_offset + in_len > RASCCP_BUF_SIZE ||
        in_len < PPP_CONFIG_HDR_LEN) {
        g_stats[STAT_INVALID_PACKETS]++;
        g_cb.last_error = ERROR_PPP_INVALID_PACKET;
        return ERROR_PPP_INVALID_PACKET;
    }

    pkt = g_buf + in_offset;
    pkt_len = read_be16(pkt + 2);
    if (pkt_len < PPP_CONFIG_HDR_LEN || pkt_len > in_len) {
        g_stats[STAT_INVALID_PACKETS]++;
        g_cb.last_error = ERROR_PPP_INVALID_PACKET;
        return ERROR_PPP_INVALID_PACKET;
    }

    pos = PPP_CONFIG_HDR_LEN;
    rem = pkt_len - PPP_CONFIG_HDR_LEN;

    while (rem > 0u) {
        uint32_t opt_type;
        uint32_t opt_len;
        if (rem < PPP_OPTION_HDR_LEN) {
            g_stats[STAT_INVALID_PACKETS]++;
            g_cb.last_error = ERROR_PPP_INVALID_PACKET;
            return ERROR_PPP_INVALID_PACKET;
        }
        opt_type = pkt[pos];
        opt_len = pkt[pos + 1];
        if (opt_len < PPP_OPTION_HDR_LEN || opt_len > rem) {
            g_stats[STAT_INVALID_PACKETS]++;
            g_cb.last_error = ERROR_PPP_INVALID_PACKET;
            return ERROR_PPP_INVALID_PACKET;
        }

        err = ccp_make_option(&g_cb.local.work, opt_type,
                              g_scratch, RASCCP_SCRATCH_SIZE, &built_len);
        if (err != NO_ERROR) {
            g_cb.last_error = err;
            return err;
        }
        if (built_len != opt_len || !ccp_equal(g_scratch, pkt + pos, opt_len)) {
            g_stats[STAT_INVALID_PACKETS]++;
            g_cb.last_error = ERROR_PPP_INVALID_PACKET;
            return ERROR_PPP_INVALID_PACKET;
        }

        if (opt_type <= CCP_OPTION_MAX) {
            if (opt_type == CCP_OPTION_OUI) {
                g_cb.local.work.negotiate &= ~CCP_N_OUI;
            } else if (opt_type == CCP_OPTION_MSPPC) {
                g_cb.local.work.negotiate &= ~CCP_N_MSPPC;
            } else {
                g_cb.local.work.negotiate &= ~CCP_N_PUBLIC;
            }
        }

        pos += opt_len;
        rem -= opt_len;
    }

    g_stats[STAT_CONFIG_REJ_RECV]++;
    if (g_cb.local.work.negotiate == 0u) {
        g_cb.last_error = ERROR_PPP_NOT_CONVERGING;
        return ERROR_PPP_NOT_CONVERGING;
    }

    g_cb.last_error = NO_ERROR;
    return NO_ERROR;
}

/*
 * Ports CcpThisLayerUp + CcpGetNegotiatedInfo (rasccp.c).
 */
WASM_EXPORT uint32_t rasccp_this_layer_up(void) {
    if (g_cb.local.work.negotiate == CCP_N_MSPPC) {
        g_cb.local.work.comp.mac_comp_type = CCP_OPTION_MAX + 1u;
        g_cb.send_proto = CCP_OPTION_MSPPC;
        g_cb.send_proto_data = g_cb.local.work.comp.ms_comp_type;
    } else if (g_cb.local.work.negotiate == CCP_N_PUBLIC ||
               g_cb.local.work.negotiate == CCP_N_OUI) {
        g_cb.local.work.comp.ms_comp_type = 0u;
        g_cb.send_proto = g_cb.local.work.comp.mac_comp_type;
        g_cb.send_proto_data = 0u;
    } else {
        g_cb.send_proto = CCP_OPTION_MAX + 1u;
        g_cb.send_proto_data = 0u;
    }

    if (g_cb.remote.work.negotiate == CCP_N_MSPPC) {
        g_cb.remote.work.comp.mac_comp_type = CCP_OPTION_MAX + 1u;
        g_cb.recv_proto = CCP_OPTION_MSPPC;
        g_cb.recv_proto_data = g_cb.remote.work.comp.ms_comp_type;
    } else if (g_cb.remote.work.negotiate == CCP_N_PUBLIC ||
               g_cb.remote.work.negotiate == CCP_N_OUI) {
        g_cb.remote.work.comp.ms_comp_type = 0u;
        g_cb.recv_proto = g_cb.remote.work.comp.mac_comp_type;
        g_cb.recv_proto_data = 0u;
    } else {
        g_cb.recv_proto = CCP_OPTION_MAX + 1u;
        g_cb.recv_proto_data = 0u;
    }

    g_cb.local.work.comp.flags = CCP_SET_COMPTYPE;
    g_cb.remote.work.comp.flags = CCP_SET_COMPTYPE;
    if (g_cb.f_server) {
        g_cb.local.work.comp.flags |= CCP_IS_SERVER;
        g_cb.remote.work.comp.flags |= CCP_IS_SERVER;
    }

    g_cb.layer_state = CCP_LAYER_UP;
    g_cb.last_error = NO_ERROR;
    return NO_ERROR;
}

/*
 * Ports CcpThisLayerDown (rasccp.c).
 */
WASM_EXPORT uint32_t rasccp_this_layer_down(void) {
    g_cb.local.work.comp.flags = CCP_SET_COMPTYPE;
    g_cb.remote.work.comp.flags = CCP_SET_COMPTYPE;
    if (g_cb.f_force_encryption) {
        g_cb.local.work.comp.flags |= CCP_PAUSE_DATA;
        g_cb.remote.work.comp.flags |= CCP_PAUSE_DATA;
    }
    g_cb.send_proto = CCP_OPTION_MAX + 1u;
    g_cb.send_proto_data = 0u;
    g_cb.recv_proto = CCP_OPTION_MAX + 1u;
    g_cb.recv_proto_data = 0u;
    g_cb.layer_state = CCP_LAYER_DOWN;
    g_cb.last_error = NO_ERROR;
    return NO_ERROR;
}

/*
 * RFC 1962 Section 3: Reset-Request (code 14) / Reset-Ack (code 15).
 */
WASM_EXPORT uint32_t rasccp_make_reset_req(
    uint8_t id,
    uint32_t out_offset,
    uint32_t out_cap
) {
    uint8_t *out;
    if (out_offset > RASCCP_BUF_SIZE || out_offset + out_cap > RASCCP_BUF_SIZE ||
        out_cap < PPP_CONFIG_HDR_LEN) {
        g_cb.last_error = ERROR_BUFFER_TOO_SMALL;
        return 0u;
    }
    out = g_buf + out_offset;
    out[0] = (uint8_t)CCP_RESET_REQ;
    out[1] = id;
    write_be16(out + 2, PPP_CONFIG_HDR_LEN);
    g_stats[STAT_RESET_REQ_SENT]++;
    g_cb.last_error = NO_ERROR;
    return PPP_CONFIG_HDR_LEN;
}

WASM_EXPORT uint32_t rasccp_handle_reset_req(
    uint32_t in_offset,
    uint32_t in_len,
    uint32_t out_offset,
    uint32_t out_cap
) {
    const uint8_t *in_pkt;
    uint8_t *out_pkt;
    uint32_t pkt_len;

    if (in_offset > RASCCP_BUF_SIZE || in_offset + in_len > RASCCP_BUF_SIZE ||
        out_offset > RASCCP_BUF_SIZE || out_offset + out_cap > RASCCP_BUF_SIZE ||
        in_len < PPP_CONFIG_HDR_LEN || out_cap < PPP_CONFIG_HDR_LEN) {
        g_stats[STAT_INVALID_PACKETS]++;
        g_cb.last_error = ERROR_PPP_INVALID_PACKET;
        return 0u;
    }
    in_pkt = g_buf + in_offset;
    pkt_len = read_be16(in_pkt + 2);
    if (in_pkt[0] != CCP_RESET_REQ || pkt_len < PPP_CONFIG_HDR_LEN || pkt_len > in_len) {
        g_stats[STAT_INVALID_PACKETS]++;
        g_cb.last_error = ERROR_PPP_INVALID_PACKET;
        return 0u;
    }

    g_stats[STAT_RESET_REQ_RECV]++;
    out_pkt = g_buf + out_offset;
    out_pkt[0] = (uint8_t)CCP_RESET_ACK;
    out_pkt[1] = in_pkt[1];
    write_be16(out_pkt + 2, PPP_CONFIG_HDR_LEN);
    g_stats[STAT_RESET_ACK_SENT]++;
    g_cb.last_error = NO_ERROR;
    return PPP_CONFIG_HDR_LEN;
}

WASM_EXPORT uint32_t rasccp_handle_reset_ack(uint32_t in_offset, uint32_t in_len) {
    const uint8_t *pkt;
    uint32_t pkt_len;

    if (in_offset > RASCCP_BUF_SIZE || in_offset + in_len > RASCCP_BUF_SIZE ||
        in_len < PPP_CONFIG_HDR_LEN) {
        g_stats[STAT_INVALID_PACKETS]++;
        g_cb.last_error = ERROR_PPP_INVALID_PACKET;
        return ERROR_PPP_INVALID_PACKET;
    }
    pkt = g_buf + in_offset;
    pkt_len = read_be16(pkt + 2);
    if (pkt[0] != CCP_RESET_ACK || pkt_len < PPP_CONFIG_HDR_LEN || pkt_len > in_len) {
        g_stats[STAT_INVALID_PACKETS]++;
        g_cb.last_error = ERROR_PPP_INVALID_PACKET;
        return ERROR_PPP_INVALID_PACKET;
    }

    g_stats[STAT_RESET_ACK_RECV]++;
    g_cb.last_error = NO_ERROR;
    return NO_ERROR;
}

/*
 * Pure helpers for MPPE key-length selection and bitmask validation.
 * Priority matches rasccp.c: 128 > 56 > 40F > 40.
 */
WASM_EXPORT uint32_t rasccp_select_key_length(
    uint32_t supported_bits,
    uint32_t offered_bits
) {
    uint32_t common = supported_bits & offered_bits;
    if (common & MSTYPE_ENCRYPTION_128) {
        return MSTYPE_ENCRYPTION_128;
    }
    if (common & MSTYPE_ENCRYPTION_56) {
        return MSTYPE_ENCRYPTION_56;
    }
    if (common & MSTYPE_ENCRYPTION_40F) {
        return MSTYPE_ENCRYPTION_40F;
    }
    if (common & MSTYPE_ENCRYPTION_40) {
        return MSTYPE_ENCRYPTION_40;
    }
    return 0u;
}

WASM_EXPORT uint32_t rasccp_validate_ms_bits(uint32_t ms_bits) {
    return ((ms_bits & ~MSTYPE_KNOWN_MASK) == 0u) ? 1u : 0u;
}

/* ------------------------------------------------------------------------- */
/* State & statistics getters                                                */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t rasccp_get_negotiated_send_proto(void) { return g_cb.send_proto; }
WASM_EXPORT uint32_t rasccp_get_negotiated_send_data(void)  { return g_cb.send_proto_data; }
WASM_EXPORT uint32_t rasccp_get_negotiated_recv_proto(void) { return g_cb.recv_proto; }
WASM_EXPORT uint32_t rasccp_get_negotiated_recv_data(void)  { return g_cb.recv_proto_data; }
WASM_EXPORT uint32_t rasccp_get_local_want_ms(void)  { return g_cb.local.want.comp.ms_comp_type; }
WASM_EXPORT uint32_t rasccp_get_local_work_ms(void)  { return g_cb.local.work.comp.ms_comp_type; }
WASM_EXPORT uint32_t rasccp_get_remote_want_ms(void) { return g_cb.remote.want.comp.ms_comp_type; }
WASM_EXPORT uint32_t rasccp_get_remote_work_ms(void) { return g_cb.remote.work.comp.ms_comp_type; }
WASM_EXPORT uint32_t rasccp_get_local_work_neg(void) { return g_cb.local.work.negotiate; }
WASM_EXPORT uint32_t rasccp_get_remote_work_neg(void){ return g_cb.remote.work.negotiate; }
WASM_EXPORT uint32_t rasccp_get_local_flags(void)    { return g_cb.local.work.comp.flags; }
WASM_EXPORT uint32_t rasccp_get_remote_flags(void)   { return g_cb.remote.work.comp.flags; }
WASM_EXPORT uint32_t rasccp_get_last_error(void)     { return g_cb.last_error; }
WASM_EXPORT uint32_t rasccp_get_layer_state(void)    { return g_cb.layer_state; }
WASM_EXPORT uint32_t rasccp_get_last_enc_bit(void)   { return g_cb.f_last_enc_bit_sent; }
WASM_EXPORT uint32_t rasccp_get_last_result_code(void) { return g_cb.last_result_code; }

WASM_EXPORT uint32_t rasccp_get_stat(uint32_t index) {
    if (index >= STAT_COUNT) {
        return 0u;
    }
    return g_stats[index];
}
