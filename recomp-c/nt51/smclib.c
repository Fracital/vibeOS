/*
 * NT 5.1 (Windows XP SP1) Smart Card Library Driver (smclib.sys /
 * drivers/smartcrd/smclib) ISO 7816-3 ATR parser, T=1 block framing
 * (LRC/CRC-16), ISO 7816-4 APDU command header classifier, SW1/SW2
 * status word interpreter, reader state machine, and IOCTL_SMARTCARD_*
 * classifier ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/smartcrd/inc/smclib.h:
 *       MAXIMUM_ATR_CODES (4), MAXIMUM_ATR_LENGTH (33),
 *       ClockRateConversion[] (Fi -> F, fs),
 *       BitRateAdjustment[] (Di -> DNumerator, DDivisor),
 *       T1_INIT (0), T1_START (1), T1_I_BLOCK (2), T1_R_BLOCK (3),
 *       T1_RESTART (4), T1_RESYNCH_REQUEST (0xC0), T1_RESYNCH_RESPONSE (0xE0),
 *       T1_IFS_REQUEST (0xC1), T1_IFS_RESPONSE (0xE1),
 *       T1_ABORT_REQUEST (0xC2), T1_ABORT_RESPONSE (0xE2),
 *       T1_WTX_REQUEST (0xC3), T1_WTX_RESPONSE (0xE3), T1_VPP_ERROR (0xE4),
 *       T1_IFSD (254), T1_IFSD_DEFAULT (32), T1_MORE_DATA (0x20),
 *       T1_CRC_CHECK (1), T1_CWI_DEFAULT (13), T1_BWI_DEFAULT (4).
 *   - drivers/smartcrd/smclib/smcutil.c:
 *       SmartcardInvertData(), SmartcardUpdateCardCapabilities()
 *       (TS 0x3B/0x3F/0x03 detection, T0/TAi/TBi/TCi/TDi walker,
 *       TCK XOR checksum rule when protocolTypes & ~1, Fl/Dl/II/P/N
 *       extraction, T=0 WI and T=1 IFSC/CWI/BWI/EDC extraction, ETU math).
 *   - drivers/smartcrd/smclib/smcprot.c:
 *       SmartcardT1Chksum() (LRC XOR and crc16a[]/crc16b[] tables),
 *       T=1 I/R/S block PCB encoding/decoding, ISO 7816-4 APDU Case 1..4
 *       header decoding (from APDU_SUPPORT block in SmartcardT0Request).
 *   - drivers/smartcrd/smclib/smcioctl.c:
 *       MapIoControlCodeToString(), SmartcardDeviceIoControl()
 *       CheckMinCardStatus(), SCARD_ATTR_ICC_PRESENCE mapping.
 *   - drivers/smartcrd/smclib/smcnt.c:
 *       DriverEntry(), SmartcardCreateLink(), NT driver glue.
 *   - public/sdk/inc/winsmcrd.h:
 *       FILE_DEVICE_SMARTCARD (0x31), SCARD_CTL_CODE(),
 *       IOCTL_SMARTCARD_*, SCARD_UNKNOWN..SCARD_SPECIFIC,
 *       SCARD_PROTOCOL_T0/T1/RAW, SCARD_T1_PROLOGUE_LENGTH (3),
 *       SCARD_T1_EPILOGUE_LENGTH (2), SCARD_T1_MAX_IFS (254).
 *   - public/sdk/inc/ntstatus.h:
 *       STATUS_SUCCESS (0x00000000),
 *       STATUS_INVALID_PARAMETER (0xC000000D),
 *       STATUS_INVALID_DEVICE_STATE (0xC0000184),
 *       STATUS_UNRECOGNIZED_MEDIA (0xC0000014),
 *       STATUS_BUFFER_TOO_SMALL (0xC0000023),
 *       STATUS_DEVICE_PROTOCOL_ERROR (0xC0000186).
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS               0x00000000U
#define STATUS_INVALID_PARAMETER     0xC000000DU
#define STATUS_UNRECOGNIZED_MEDIA    0xC0000014U
#define STATUS_BUFFER_TOO_SMALL      0xC0000023U
#define STATUS_INVALID_DEVICE_STATE  0xC0000184U
#define STATUS_DEVICE_PROTOCOL_ERROR 0xC0000186U

/* ---- Protocol flags (winsmcrd.h) ---- */

#define SCARD_PROTOCOL_UNDEFINED 0x00000000U
#define SCARD_PROTOCOL_T0        0x00000001U
#define SCARD_PROTOCOL_T1        0x00000002U
#define SCARD_PROTOCOL_T15       0x00008000U
#define SCARD_PROTOCOL_RAW       0x00010000U

/* ---- Reader states (winsmcrd.h) ---- */

#define SCARD_UNKNOWN    0U
#define SCARD_ABSENT     1U
#define SCARD_PRESENT    2U
#define SCARD_SWALLOWED  3U
#define SCARD_POWERED    4U
#define SCARD_NEGOTIABLE 5U
#define SCARD_SPECIFIC   6U

/* ---- Reader state transition events ---- */

#define SMCLIB_EVT_RESET_STATE  0U
#define SMCLIB_EVT_CARD_INSERT  1U
#define SMCLIB_EVT_CARD_REMOVE  2U
#define SMCLIB_EVT_SWALLOW      3U
#define SMCLIB_EVT_POWER_DOWN   4U
#define SMCLIB_EVT_COLD_RESET   5U
#define SMCLIB_EVT_WARM_RESET   6U
#define SMCLIB_EVT_PTS_COMPLETE 7U

/* ---- ATR constants (smclib.h) ---- */

#define MAXIMUM_ATR_CODES  4U
#define MAXIMUM_ATR_LENGTH 33U
#define ATR_BUF_SIZE       64U
#define ATR_TS_DIRECT      0x3BU
#define ATR_TS_INVERSE     0x3FU
#define ATR_TS_INVERSE_RAW 0x03U

/* ---- T=1 constants (smclib.h / winsmcrd.h) ---- */

#define SCARD_T1_PROLOGUE_LENGTH 3U
#define SCARD_T1_EPILOGUE_LENGTH 2U
#define SCARD_T1_MAX_IFS         254U
#define T1_IFSD_DEFAULT          32U
#define T1_MORE_DATA             0x20U
#define T1_CRC_CHECK             0x01U
#define T1_CWI_DEFAULT           13U
#define T1_BWI_DEFAULT           4U
#define T1_BUF_SIZE              264U

#define T1_BLOCK_I 0U
#define T1_BLOCK_R 1U
#define T1_BLOCK_S 2U

#define T1_RESYNCH_REQUEST  0xC0U
#define T1_RESYNCH_RESPONSE 0xE0U
#define T1_IFS_REQUEST      0xC1U
#define T1_IFS_RESPONSE     0xE1U
#define T1_ABORT_REQUEST    0xC2U
#define T1_ABORT_RESPONSE   0xE2U
#define T1_WTX_REQUEST      0xC3U
#define T1_WTX_RESPONSE     0xE3U
#define T1_VPP_ERROR        0xE4U

/* ---- APDU constants (ISO 7816-4 / smcprot.c) ---- */

#define APDU_BUF_SIZE 264U

#define APDU_CASE_INVALID 0U
#define APDU_CASE_1       1U
#define APDU_CASE_2S      2U
#define APDU_CASE_3S      3U
#define APDU_CASE_4S      4U
#define APDU_CASE_2E      12U
#define APDU_CASE_3E      13U
#define APDU_CASE_4E      14U

/* ---- SW1/SW2 status word classes (ISO 7816-4) ---- */

#define SW_CLASS_SUCCESS             0U  /* 0x9000 */
#define SW_CLASS_MORE_DATA           1U  /* 0x61XX */
#define SW_CLASS_WARNING_UNCHANGED   2U  /* 0x62XX */
#define SW_CLASS_WARNING_CHANGED     3U  /* 0x63XX */
#define SW_CLASS_WRONG_LE            4U  /* 0x6CXX */
#define SW_CLASS_ERROR               5U  /* 0x64/65/67/68/6B/6D/6E/6FXX */
#define SW_CLASS_CMD_NOT_ALLOWED     6U  /* 0x69XX */
#define SW_CLASS_WRONG_PARAMS        7U  /* 0x6AXX */
#define SW_CLASS_UNKNOWN             8U

/* ---- IOCTL definitions (winsmcrd.h) ---- */

#define FILE_DEVICE_SMARTCARD          0x00000031U
#define IOCTL_SMARTCARD_POWER          ((FILE_DEVICE_SMARTCARD << 16) | (1U << 2))
#define IOCTL_SMARTCARD_GET_ATTRIBUTE  ((FILE_DEVICE_SMARTCARD << 16) | (2U << 2))
#define IOCTL_SMARTCARD_SET_ATTRIBUTE  ((FILE_DEVICE_SMARTCARD << 16) | (3U << 2))
#define IOCTL_SMARTCARD_CONFISCATE     ((FILE_DEVICE_SMARTCARD << 16) | (4U << 2))
#define IOCTL_SMARTCARD_TRANSMIT       ((FILE_DEVICE_SMARTCARD << 16) | (5U << 2))
#define IOCTL_SMARTCARD_EJECT          ((FILE_DEVICE_SMARTCARD << 16) | (6U << 2))
#define IOCTL_SMARTCARD_SWALLOW        ((FILE_DEVICE_SMARTCARD << 16) | (7U << 2))
#define IOCTL_SMARTCARD_IS_PRESENT     ((FILE_DEVICE_SMARTCARD << 16) | (10U << 2))
#define IOCTL_SMARTCARD_IS_ABSENT      ((FILE_DEVICE_SMARTCARD << 16) | (11U << 2))
#define IOCTL_SMARTCARD_SET_PROTOCOL   ((FILE_DEVICE_SMARTCARD << 16) | (12U << 2))
#define IOCTL_SMARTCARD_GET_STATE      ((FILE_DEVICE_SMARTCARD << 16) | (14U << 2))
#define IOCTL_SMARTCARD_GET_LAST_ERROR ((FILE_DEVICE_SMARTCARD << 16) | (15U << 2))
#define IOCTL_SMARTCARD_GET_PERF_CNTR  ((FILE_DEVICE_SMARTCARD << 16) | (16U << 2))

/* ---- ISO 7816-3 tables from drivers/smartcrd/inc/smclib.h ---- */

static const uint32_t g_clock_rate_f[16] = {
    372U, 372U, 558U, 744U, 1116U, 1488U, 1860U, 0U,
    0U, 512U, 768U, 1024U, 1536U, 2048U, 0U, 0U
};

static const uint32_t g_clock_rate_fs[16] = {
    4000000U, 5000000U, 6000000U, 8000000U,
    12000000U, 16000000U, 20000000U, 0U,
    0U, 5000000U, 7500000U, 10000000U,
    15000000U, 20000000U, 0U, 0U
};

static const uint32_t g_bit_rate_num[16] = {
    0U, 1U, 2U, 4U, 8U, 16U, 32U, 0U,
    12U, 20U, 0U, 0U, 0U, 0U, 0U, 0U
};

static const uint32_t g_bit_rate_div[16] = {
    0U, 1U, 1U, 1U, 1U, 1U, 1U, 0U,
    1U, 1U, 0U, 0U, 0U, 0U, 0U, 0U
};

/* ---- CRC-16 lookup tables from SmartcardT1Chksum() in smcprot.c ---- */

static const uint16_t g_crc16a[16] = {
    0000000U, 0140301U, 0140601U, 0000500U,
    0141401U, 0001700U, 0001200U, 0141101U,
    0143001U, 0003300U, 0003600U, 0143501U,
    0002400U, 0142701U, 0142201U, 0002100U
};

static const uint16_t g_crc16b[16] = {
    0000000U, 0146001U, 0154001U, 0012000U,
    0170001U, 0036000U, 0024000U, 0162001U,
    0120001U, 0066000U, 0074000U, 0132001U,
    0050000U, 0116001U, 0104001U, 0043000U
};

/* ---- Static state (avoids 64 KiB wasm32 stack limit) ---- */

static uint8_t g_atr_buf[ATR_BUF_SIZE];
static uint32_t g_atr_len;
static uint8_t g_atr_ts;
static uint8_t g_atr_inverse;
static uint8_t g_atr_fl;
static uint8_t g_atr_dl;
static uint8_t g_atr_ii;
static uint8_t g_atr_p;
static uint8_t g_atr_n;
static uint8_t g_atr_hist_offset;
static uint8_t g_atr_hist_len;
static uint8_t g_atr_tck_required;
static uint8_t g_atr_tck_valid;
static uint8_t g_atr_ta2_present;
static uint8_t g_atr_num_protocols;
static uint32_t g_atr_protocol_types;
static uint32_t g_atr_supported_protocols;
static uint8_t g_atr_t0_wi;
static uint8_t g_atr_t1_ifsc;
static uint8_t g_atr_t1_cwi;
static uint8_t g_atr_t1_bwi;
static uint8_t g_atr_t1_edc;

static uint8_t g_t1_buf[T1_BUF_SIZE];
static uint8_t g_t1_nad;
static uint8_t g_t1_pcb;
static uint8_t g_t1_len;
static uint8_t g_t1_block_class;
static uint8_t g_t1_seq;
static uint8_t g_t1_more_data;
static uint8_t g_t1_error_code;
static uint8_t g_t1_is_response;
static uint8_t g_t1_s_type;
static uint8_t g_t1_chksum_ok;

static uint8_t g_apdu_buf[APDU_BUF_SIZE];
static uint8_t g_apdu_case;
static uint8_t g_apdu_cla;
static uint8_t g_apdu_ins;
static uint8_t g_apdu_p1;
static uint8_t g_apdu_p2;
static uint32_t g_apdu_lc;
static uint32_t g_apdu_le;
static uint32_t g_apdu_data_offset;

static uint32_t g_reader_state = SCARD_UNKNOWN;
static uint32_t g_selected_protocol = SCARD_PROTOCOL_UNDEFINED;

/* ---- Internal static helpers (no libc / memcpy / memset) ---- */

static void smclib_zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0U; i < count; i++) {
        dst[i] = 0U;
    }
}

static void smclib_invert_range(uint8_t *buf, uint32_t len) {
    /* SmartcardInvertData() from smcutil.c: bit-reverse and complement. */
    uint32_t i;
    for (i = 0U; i < len; i++) {
        uint8_t b = buf[i];
        uint8_t inv = 0U;
        uint32_t j;
        for (j = 0U; j < 8U; j++) {
            if (b & (uint8_t)(1U << j)) {
                inv |= (uint8_t)(1U << (7U - j));
            }
        }
        buf[i] = (uint8_t)(inv ^ 0xFFU);
    }
}

static void smclib_reset_atr_fields(void) {
    g_atr_len = 0U;
    g_atr_ts = 0U;
    g_atr_inverse = 0U;
    g_atr_fl = 1U;
    g_atr_dl = 1U;
    g_atr_ii = 0U;
    g_atr_p = 0U;
    g_atr_n = 0U;
    g_atr_hist_offset = 0U;
    g_atr_hist_len = 0U;
    g_atr_tck_required = 0U;
    g_atr_tck_valid = 0U;
    g_atr_ta2_present = 0U;
    g_atr_num_protocols = 0U;
    g_atr_protocol_types = 0U;
    g_atr_supported_protocols = SCARD_PROTOCOL_RAW;
    g_atr_t0_wi = 10U;
    g_atr_t1_ifsc = 32U;
    g_atr_t1_cwi = T1_CWI_DEFAULT;
    g_atr_t1_bwi = T1_BWI_DEFAULT;
    g_atr_t1_edc = 0U;
}

static uint8_t smclib_lrc_calc(const uint8_t *buf, uint32_t count) {
    uint8_t lrc = 0U;
    uint32_t i;
    for (i = 0U; i < count; i++) {
        lrc ^= buf[i];
    }
    return lrc;
}

static uint16_t smclib_crc16_calc(const uint8_t *buf, uint32_t count) {
    uint16_t crc = 0U;
    uint32_t i;
    for (i = 0U; i < count; i++) {
        uint8_t tmp = (uint8_t)(buf[i] ^ (uint8_t)(crc & 0xFFU));
        crc = (uint16_t)((crc >> 8U) ^ g_crc16a[tmp & 0x0FU] ^ g_crc16b[tmp >> 4U]);
    }
    return crc;
}

/* ---- ISO 7816-3 Fi/Di lookup table exports (smclib.h) ---- */

WASM_EXPORT uint32_t smclib_fi_to_f(uint8_t fl) {
    if (fl >= 16U) {
        return 0U;
    }
    return g_clock_rate_f[fl];
}

WASM_EXPORT uint32_t smclib_fi_to_fs(uint8_t fl) {
    if (fl >= 16U) {
        return 0U;
    }
    return g_clock_rate_fs[fl];
}

WASM_EXPORT uint32_t smclib_di_to_num(uint8_t dl) {
    if (dl >= 16U) {
        return 0U;
    }
    return g_bit_rate_num[dl];
}

WASM_EXPORT uint32_t smclib_di_to_div(uint8_t dl) {
    if (dl >= 16U) {
        return 0U;
    }
    return g_bit_rate_div[dl];
}

/* ---- Data inversion export (SmartcardInvertData in smcutil.c) ---- */

WASM_EXPORT uint8_t smclib_invert_byte(uint8_t val) {
    uint8_t b = val;
    smclib_invert_range(&b, 1U);
    return b;
}

/* ---- ISO 7816-3 ATR buffer accessors & parser (smcutil.c) ---- */

WASM_EXPORT uint32_t smclib_atr_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_atr_buf;
}

WASM_EXPORT void smclib_atr_set_byte(uint32_t idx, uint8_t val) {
    if (idx < ATR_BUF_SIZE) {
        g_atr_buf[idx] = val;
    }
}

WASM_EXPORT uint8_t smclib_atr_get_byte(uint32_t idx) {
    if (idx < ATR_BUF_SIZE) {
        return g_atr_buf[idx];
    }
    return 0U;
}

WASM_EXPORT uint8_t smclib_atr_compute_tck(uint32_t len) {
    if (len < 2U || len > ATR_BUF_SIZE) {
        return 0U;
    }
    return smclib_lrc_calc(&g_atr_buf[1], len - 1U);
}

WASM_EXPORT uint32_t smclib_atr_parse(uint32_t len) {
    uint8_t ta[MAXIMUM_ATR_CODES];
    uint8_t tb[MAXIMUM_ATR_CODES];
    uint8_t tc[MAXIMUM_ATR_CODES];
    uint8_t td[MAXIMUM_ATR_CODES];
    uint32_t pos = 0U;
    uint32_t rem = 0U;
    uint32_t i = 0U;
    uint8_t y = 0U;
    uint8_t tck = 0U;
    uint8_t hist_len = 0U;
    uint8_t num_protocols = 0U;
    uint32_t protocol_types = 0U;
    uint8_t ta2_present = 0U;
    uint8_t inverse = 0U;
    uint8_t raw_inverted = 0U;
    uint8_t ts = 0U;

    smclib_reset_atr_fields();

    if (len < 2U || len > MAXIMUM_ATR_LENGTH) {
        return STATUS_UNRECOGNIZED_MEDIA;
    }

    ts = g_atr_buf[0];
    if (ts != ATR_TS_DIRECT && ts != ATR_TS_INVERSE && ts != ATR_TS_INVERSE_RAW) {
        return STATUS_UNRECOGNIZED_MEDIA;
    }

    if (ts == ATR_TS_INVERSE) {
        inverse = 1U;
    } else if (ts == ATR_TS_INVERSE_RAW) {
        inverse = 1U;
        raw_inverted = 1U;
        smclib_invert_range(g_atr_buf, len);
        ts = g_atr_buf[0];
    }

    g_atr_len = len;
    g_atr_ts = ts;
    g_atr_inverse = inverse;

    /* TCK is the XOR of all bytes from T0 through TCK (smcutil.c). */
    tck = smclib_lrc_calc(&g_atr_buf[1], len - 1U);

    smclib_zero_bytes(ta, MAXIMUM_ATR_CODES);
    smclib_zero_bytes(tb, MAXIMUM_ATR_CODES);
    smclib_zero_bytes(tc, MAXIMUM_ATR_CODES);
    smclib_zero_bytes(td, MAXIMUM_ATR_CODES);

    /* ISO 7816-3 defaults from SmartcardUpdateCardCapabilities(). */
    ta[0] = 0x11U;
    tb[0] = 0x25U;
    tc[1] = 10U;

    pos = 1U;
    rem = len - 1U;

    hist_len = (uint8_t)(g_atr_buf[pos] & 0x0FU);
    y = (uint8_t)(g_atr_buf[pos] & 0xF0U);
    pos++;
    rem--;

    for (i = 0U; i < MAXIMUM_ATR_CODES; i++) {
        if (y & 0x10U) {
            if (rem == 0U) {
                goto fail;
            }
            if (i == 1U) {
                ta2_present = 1U;
            }
            ta[i] = g_atr_buf[pos++];
            rem--;
        }

        if (y & 0x20U) {
            if (rem == 0U) {
                goto fail;
            }
            tb[i] = g_atr_buf[pos++];
            rem--;
        }

        if (y & 0x40U) {
            if (rem == 0U) {
                goto fail;
            }
            tc[i] = g_atr_buf[pos++];
            rem--;
        }

        if (y & 0x80U) {
            uint8_t proto;
            if (rem == 0U) {
                goto fail;
            }
            y = (uint8_t)(g_atr_buf[pos] & 0xF0U);
            proto = (uint8_t)(g_atr_buf[pos] & 0x0FU);
            td[i] = proto;
            pos++;
            rem--;

            if (((1U << proto) & protocol_types) == 0U) {
                num_protocols++;
            }
            protocol_types |= (1U << proto);
        } else {
            break;
        }
    }

    /* Check TCK whenever any protocol other than T=0 is indicated. */
    if (protocol_types & ~1U) {
        g_atr_tck_required = 1U;
        if (rem == 0U) {
            goto fail;
        }
        rem--;
        if (tck != 0U) {
            g_atr_tck_valid = 0U;
            goto fail;
        }
        g_atr_tck_valid = 1U;
    } else {
        g_atr_tck_required = 0U;
        g_atr_tck_valid = 1U;
    }

    if (rem != (uint32_t)hist_len) {
        goto fail;
    }

    g_atr_hist_offset = (uint8_t)pos;
    g_atr_hist_len = hist_len;
    g_atr_ta2_present = ta2_present;
    g_atr_num_protocols = num_protocols;
    g_atr_protocol_types = protocol_types;

    g_atr_fl = (uint8_t)((ta[0] & 0xF0U) >> 4U);
    g_atr_dl = (uint8_t)(ta[0] & 0x0FU);
    g_atr_ii = (uint8_t)((tb[0] & 0xC0U) >> 6U);
    g_atr_p = (uint8_t)(tb[1] ? tb[1] : ((tb[0] & 0x1FU) * 10U));
    g_atr_n = tc[0];

    if (g_bit_rate_num[g_atr_dl] == 0U || g_clock_rate_f[g_atr_fl] == 0U) {
        goto fail;
    }

    g_atr_supported_protocols = SCARD_PROTOCOL_RAW;

    if (td[0] == 0U) {
        g_atr_supported_protocols |= SCARD_PROTOCOL_T0;
        g_atr_t0_wi = tc[1];
    }

    if (protocol_types & (1U << 1U)) {
        for (i = 0U; i < MAXIMUM_ATR_CODES && td[i] != 1U; i++) {
        }
        for (; i < MAXIMUM_ATR_CODES && td[i] == 1U; i++) {
        }
        if (i == MAXIMUM_ATR_CODES) {
            goto fail;
        }
        g_atr_supported_protocols |= SCARD_PROTOCOL_T1;
        g_atr_t1_ifsc = (uint8_t)(ta[i] ? ta[i] : 32U);
        g_atr_t1_cwi = (uint8_t)((tb[i] & 0x0FU) ? (tb[i] & 0x0FU) : T1_CWI_DEFAULT);
        g_atr_t1_bwi = (uint8_t)(((tb[i] & 0xF0U) >> 4U) ? ((tb[i] & 0xF0U) >> 4U) : T1_BWI_DEFAULT);
        g_atr_t1_edc = (uint8_t)(tc[i] & 0x01U);
    }

    if (protocol_types & (1U << 15U)) {
        g_atr_supported_protocols |= SCARD_PROTOCOL_T15;
    }

    /* Update reader state if a card is at least SCARD_PRESENT (smcutil.c). */
    if (g_reader_state >= SCARD_PRESENT) {
        if (ta2_present || (num_protocols <= 1U && g_atr_fl == 1U && g_atr_dl == 1U)) {
            g_reader_state = SCARD_SPECIFIC;
            if (ta2_present) {
                g_selected_protocol = (1U << (ta[1] & 0x0FU));
            } else {
                g_selected_protocol = g_atr_supported_protocols & (SCARD_PROTOCOL_T0 | SCARD_PROTOCOL_T1);
            }
        } else {
            g_reader_state = SCARD_NEGOTIABLE;
            g_selected_protocol = SCARD_PROTOCOL_UNDEFINED;
        }
    }

    return STATUS_SUCCESS;

fail:
    if (raw_inverted) {
        smclib_invert_range(g_atr_buf, len);
    }
    return STATUS_UNRECOGNIZED_MEDIA;
}

WASM_EXPORT uint8_t smclib_atr_get_convention(void) { return g_atr_ts; }
WASM_EXPORT uint8_t smclib_atr_get_inverse(void) { return g_atr_inverse; }
WASM_EXPORT uint8_t smclib_atr_get_fl(void) { return g_atr_fl; }
WASM_EXPORT uint8_t smclib_atr_get_dl(void) { return g_atr_dl; }
WASM_EXPORT uint8_t smclib_atr_get_ii(void) { return g_atr_ii; }
WASM_EXPORT uint8_t smclib_atr_get_p(void) { return g_atr_p; }
WASM_EXPORT uint8_t smclib_atr_get_n(void) { return g_atr_n; }
WASM_EXPORT uint8_t smclib_atr_get_hist_offset(void) { return g_atr_hist_offset; }
WASM_EXPORT uint8_t smclib_atr_get_hist_len(void) { return g_atr_hist_len; }
WASM_EXPORT uint8_t smclib_atr_get_tck_required(void) { return g_atr_tck_required; }
WASM_EXPORT uint8_t smclib_atr_get_tck_valid(void) { return g_atr_tck_valid; }
WASM_EXPORT uint8_t smclib_atr_get_ta2_present(void) { return g_atr_ta2_present; }
WASM_EXPORT uint8_t smclib_atr_get_num_protocols(void) { return g_atr_num_protocols; }
WASM_EXPORT uint32_t smclib_atr_get_protocol_types(void) { return g_atr_protocol_types; }
WASM_EXPORT uint32_t smclib_atr_get_protocols(void) { return g_atr_supported_protocols; }
WASM_EXPORT uint8_t smclib_atr_get_t0_wi(void) { return g_atr_t0_wi; }
WASM_EXPORT uint8_t smclib_atr_get_t1_ifsc(void) { return g_atr_t1_ifsc; }
WASM_EXPORT uint8_t smclib_atr_get_t1_cwi(void) { return g_atr_t1_cwi; }
WASM_EXPORT uint8_t smclib_atr_get_t1_bwi(void) { return g_atr_t1_bwi; }
WASM_EXPORT uint8_t smclib_atr_get_t1_edc(void) { return g_atr_t1_edc; }

WASM_EXPORT uint8_t smclib_atr_get_hist_byte(uint32_t idx) {
    if (idx < g_atr_hist_len && (uint32_t)g_atr_hist_offset + idx < ATR_BUF_SIZE) {
        return g_atr_buf[(uint32_t)g_atr_hist_offset + idx];
    }
    return 0U;
}

WASM_EXPORT uint32_t smclib_atr_get_etu(uint32_t clk_khz) {
    uint32_t f;
    uint32_t d_num;
    uint32_t d_div;
    uint32_t denom;
    if (clk_khz == 0U || g_atr_fl >= 16U || g_atr_dl >= 16U) {
        return 0U;
    }
    f = g_clock_rate_f[g_atr_fl];
    d_num = g_bit_rate_num[g_atr_dl];
    d_div = g_bit_rate_div[g_atr_dl];
    if (f == 0U || d_num == 0U || d_div == 0U) {
        return 0U;
    }
    /* etu in microseconds: 1 + (1000 * D_div * F) / (D_num * clk_khz). */
    denom = d_num * clk_khz;
    if (denom == 0U) {
        return 0U;
    }
    return 1U + (1000U * d_div * f) / denom;
}

/* ---- ISO 7816-3 T=1 block framing (smcprot.c) ---- */

WASM_EXPORT uint32_t smclib_t1_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_t1_buf;
}

WASM_EXPORT void smclib_t1_set_byte(uint32_t idx, uint8_t val) {
    if (idx < T1_BUF_SIZE) {
        g_t1_buf[idx] = val;
    }
}

WASM_EXPORT uint8_t smclib_t1_get_byte(uint32_t idx) {
    if (idx < T1_BUF_SIZE) {
        return g_t1_buf[idx];
    }
    return 0U;
}

WASM_EXPORT uint8_t smclib_t1_classify_pcb(uint8_t pcb) {
    if ((pcb & 0x80U) == 0U) {
        return T1_BLOCK_I;
    }
    if ((pcb & 0xC0U) == 0x80U) {
        return T1_BLOCK_R;
    }
    return T1_BLOCK_S;
}

WASM_EXPORT uint8_t smclib_t1_compute_lrc(uint32_t len) {
    if (len > T1_BUF_SIZE) {
        return 0U;
    }
    return smclib_lrc_calc(g_t1_buf, len);
}

WASM_EXPORT uint32_t smclib_t1_compute_crc16(uint32_t len) {
    if (len > T1_BUF_SIZE) {
        return 0U;
    }
    return (uint32_t)smclib_crc16_calc(g_t1_buf, len);
}

WASM_EXPORT uint32_t smclib_t1_verify_chksum(uint32_t frame_len, uint8_t edc) {
    uint32_t offset;
    if (frame_len < 4U || frame_len > T1_BUF_SIZE) {
        return 0U;
    }
    offset = (uint32_t)g_t1_buf[2] + SCARD_T1_PROLOGUE_LENGTH;
    if (edc & T1_CRC_CHECK) {
        uint16_t crc;
        uint16_t expected;
        if (frame_len < offset + 2U || offset + 2U > T1_BUF_SIZE) {
            return 0U;
        }
        crc = smclib_crc16_calc(g_t1_buf, offset);
        expected = (uint16_t)(((uint16_t)g_t1_buf[offset] << 8U) | (uint16_t)g_t1_buf[offset + 1U]);
        return (crc == expected) ? 1U : 0U;
    } else {
        uint8_t lrc;
        if (frame_len < offset + 1U || offset + 1U > T1_BUF_SIZE) {
            return 0U;
        }
        lrc = smclib_lrc_calc(g_t1_buf, offset);
        return (lrc == g_t1_buf[offset]) ? 1U : 0U;
    }
}

WASM_EXPORT uint32_t smclib_t1_encode(uint8_t nad, uint8_t pcb, uint32_t inf_len, uint8_t edc) {
    uint32_t offset;
    if (inf_len > SCARD_T1_MAX_IFS) {
        return 0U;
    }
    g_t1_buf[0] = nad;
    g_t1_buf[1] = pcb;
    g_t1_buf[2] = (uint8_t)inf_len;
    /* Caller places INF bytes in g_t1_buf[3 .. 3 + inf_len - 1]. */
    offset = SCARD_T1_PROLOGUE_LENGTH + inf_len;
    if (edc & T1_CRC_CHECK) {
        uint16_t crc = smclib_crc16_calc(g_t1_buf, offset);
        g_t1_buf[offset] = (uint8_t)(crc >> 8U);
        g_t1_buf[offset + 1U] = (uint8_t)(crc & 0xFFU);
        return offset + 2U;
    } else {
        g_t1_buf[offset] = smclib_lrc_calc(g_t1_buf, offset);
        return offset + 1U;
    }
}

WASM_EXPORT uint32_t smclib_t1_decode(uint32_t frame_len, uint8_t edc) {
    uint32_t epilogue_len = (edc & T1_CRC_CHECK) ? 2U : 1U;
    uint32_t expected_len;
    uint8_t pcb;
    uint8_t cls;

    g_t1_nad = 0U;
    g_t1_pcb = 0U;
    g_t1_len = 0U;
    g_t1_block_class = 0U;
    g_t1_seq = 0U;
    g_t1_more_data = 0U;
    g_t1_error_code = 0U;
    g_t1_is_response = 0U;
    g_t1_s_type = 0U;
    g_t1_chksum_ok = 0U;

    if (frame_len < SCARD_T1_PROLOGUE_LENGTH + epilogue_len || frame_len > T1_BUF_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    expected_len = SCARD_T1_PROLOGUE_LENGTH + (uint32_t)g_t1_buf[2] + epilogue_len;
    if (frame_len != expected_len) {
        return STATUS_DEVICE_PROTOCOL_ERROR;
    }

    g_t1_nad = g_t1_buf[0];
    pcb = g_t1_buf[1];
    g_t1_pcb = pcb;
    g_t1_len = g_t1_buf[2];

    cls = smclib_t1_classify_pcb(pcb);
    g_t1_block_class = cls;
    if (cls == T1_BLOCK_I) {
        g_t1_seq = (uint8_t)((pcb >> 6U) & 0x01U);
        g_t1_more_data = (uint8_t)((pcb & T1_MORE_DATA) ? 1U : 0U);
    } else if (cls == T1_BLOCK_R) {
        g_t1_seq = (uint8_t)((pcb >> 4U) & 0x01U);
        g_t1_error_code = (uint8_t)(pcb & 0x0FU);
    } else {
        g_t1_is_response = (uint8_t)((pcb & 0x20U) ? 1U : 0U);
        g_t1_s_type = (uint8_t)(pcb & 0x1FU);
    }

    if (!smclib_t1_verify_chksum(frame_len, edc)) {
        g_t1_chksum_ok = 0U;
        return STATUS_DEVICE_PROTOCOL_ERROR;
    }

    g_t1_chksum_ok = 1U;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint8_t smclib_t1_get_nad(void) { return g_t1_nad; }
WASM_EXPORT uint8_t smclib_t1_get_pcb(void) { return g_t1_pcb; }
WASM_EXPORT uint8_t smclib_t1_get_len(void) { return g_t1_len; }
WASM_EXPORT uint8_t smclib_t1_get_class(void) { return g_t1_block_class; }
WASM_EXPORT uint8_t smclib_t1_get_seq(void) { return g_t1_seq; }
WASM_EXPORT uint8_t smclib_t1_get_more(void) { return g_t1_more_data; }
WASM_EXPORT uint8_t smclib_t1_get_error(void) { return g_t1_error_code; }
WASM_EXPORT uint8_t smclib_t1_get_is_response(void) { return g_t1_is_response; }
WASM_EXPORT uint8_t smclib_t1_get_s_type(void) { return g_t1_s_type; }
WASM_EXPORT uint8_t smclib_t1_get_chksum_ok(void) { return g_t1_chksum_ok; }

/* ---- ISO 7816-4 APDU header classifier & SW1/SW2 interpreter ---- */

WASM_EXPORT uint32_t smclib_apdu_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_apdu_buf;
}

WASM_EXPORT void smclib_apdu_set_byte(uint32_t idx, uint8_t val) {
    if (idx < APDU_BUF_SIZE) {
        g_apdu_buf[idx] = val;
    }
}

WASM_EXPORT uint8_t smclib_apdu_classify(uint32_t len) {
    uint32_t l_rem;
    uint8_t b1;

    g_apdu_case = APDU_CASE_INVALID;
    g_apdu_cla = 0U;
    g_apdu_ins = 0U;
    g_apdu_p1 = 0U;
    g_apdu_p2 = 0U;
    g_apdu_lc = 0U;
    g_apdu_le = 0U;
    g_apdu_data_offset = 0U;

    if (len < 4U || len > APDU_BUF_SIZE) {
        return APDU_CASE_INVALID;
    }

    g_apdu_cla = g_apdu_buf[0];
    g_apdu_ins = g_apdu_buf[1];
    g_apdu_p1 = g_apdu_buf[2];
    g_apdu_p2 = g_apdu_buf[3];

    l_rem = len - 4U;
    if (l_rem == 0U) {
        /* Case 1: header only. */
        g_apdu_case = APDU_CASE_1;
        return APDU_CASE_1;
    }

    b1 = g_apdu_buf[4];
    if (l_rem == 1U) {
        /* Case 2S: short Le (0 encodes 256). */
        g_apdu_case = APDU_CASE_2S;
        g_apdu_le = b1 ? (uint32_t)b1 : 256U;
        return APDU_CASE_2S;
    }

    if (b1 != 0U) {
        if (l_rem == 1U + (uint32_t)b1) {
            /* Case 3S: short Lc + data. */
            g_apdu_case = APDU_CASE_3S;
            g_apdu_lc = (uint32_t)b1;
            g_apdu_data_offset = 5U;
            return APDU_CASE_3S;
        }
        if (l_rem == 2U + (uint32_t)b1) {
            /* Case 4S: short Lc + data + short Le. */
            uint8_t le_byte = g_apdu_buf[len - 1U];
            g_apdu_case = APDU_CASE_4S;
            g_apdu_lc = (uint32_t)b1;
            g_apdu_le = le_byte ? (uint32_t)le_byte : 256U;
            g_apdu_data_offset = 5U;
            return APDU_CASE_4S;
        }
        return APDU_CASE_INVALID;
    }

    /* Extended APDU form (B1 == 0x00, ISO 7816-4 / smcprot.c APDU_SUPPORT). */
    if (l_rem == 3U) {
        uint32_t le_ext = ((uint32_t)g_apdu_buf[5] << 8U) | (uint32_t)g_apdu_buf[6];
        g_apdu_case = APDU_CASE_2E;
        g_apdu_le = le_ext ? le_ext : 65536U;
        return APDU_CASE_2E;
    }
    if (l_rem > 3U) {
        uint32_t lc_ext = ((uint32_t)g_apdu_buf[5] << 8U) | (uint32_t)g_apdu_buf[6];
        if (lc_ext == 0U) {
            return APDU_CASE_INVALID;
        }
        if (l_rem == 3U + lc_ext) {
            g_apdu_case = APDU_CASE_3E;
            g_apdu_lc = lc_ext;
            g_apdu_data_offset = 7U;
            return APDU_CASE_3E;
        }
        if (l_rem == 5U + lc_ext) {
            uint32_t le_ext = ((uint32_t)g_apdu_buf[len - 2U] << 8U) | (uint32_t)g_apdu_buf[len - 1U];
            g_apdu_case = APDU_CASE_4E;
            g_apdu_lc = lc_ext;
            g_apdu_le = le_ext ? le_ext : 65536U;
            g_apdu_data_offset = 7U;
            return APDU_CASE_4E;
        }
    }

    return APDU_CASE_INVALID;
}

WASM_EXPORT uint8_t smclib_apdu_get_case(void) { return g_apdu_case; }
WASM_EXPORT uint8_t smclib_apdu_get_cla(void) { return g_apdu_cla; }
WASM_EXPORT uint8_t smclib_apdu_get_ins(void) { return g_apdu_ins; }
WASM_EXPORT uint8_t smclib_apdu_get_p1(void) { return g_apdu_p1; }
WASM_EXPORT uint8_t smclib_apdu_get_p2(void) { return g_apdu_p2; }
WASM_EXPORT uint32_t smclib_apdu_get_lc(void) { return g_apdu_lc; }
WASM_EXPORT uint32_t smclib_apdu_get_le(void) { return g_apdu_le; }
WASM_EXPORT uint32_t smclib_apdu_get_data_offset(void) { return g_apdu_data_offset; }

WASM_EXPORT uint32_t smclib_sw_classify(uint8_t sw1, uint8_t sw2) {
    if (sw1 == 0x90U && sw2 == 0x00U) {
        return SW_CLASS_SUCCESS;
    }
    if (sw1 == 0x61U) {
        return SW_CLASS_MORE_DATA;
    }
    if (sw1 == 0x62U) {
        return SW_CLASS_WARNING_UNCHANGED;
    }
    if (sw1 == 0x63U) {
        return SW_CLASS_WARNING_CHANGED;
    }
    if (sw1 == 0x6CU) {
        return SW_CLASS_WRONG_LE;
    }
    if (sw1 == 0x69U) {
        return SW_CLASS_CMD_NOT_ALLOWED;
    }
    if (sw1 == 0x6AU) {
        return SW_CLASS_WRONG_PARAMS;
    }
    if (sw1 == 0x64U || sw1 == 0x65U || sw1 == 0x67U || sw1 == 0x68U ||
        sw1 == 0x6BU || sw1 == 0x6DU || sw1 == 0x6EU || sw1 == 0x6FU) {
        return SW_CLASS_ERROR;
    }
    return SW_CLASS_UNKNOWN;
}

WASM_EXPORT uint32_t smclib_sw_is_success(uint8_t sw1, uint8_t sw2) {
    return (sw1 == 0x90U && sw2 == 0x00U) ? 1U : 0U;
}

WASM_EXPORT uint32_t smclib_sw_detail(uint8_t sw1, uint8_t sw2) {
    if (sw1 == 0x61U || sw1 == 0x6CU) {
        return (uint32_t)sw2;
    }
    if (sw1 == 0x63U && (sw2 & 0xF0U) == 0xC0U) {
        return (uint32_t)(sw2 & 0x0FU);
    }
    return (uint32_t)sw2;
}

/* ---- Smart card reader state machine & IOCTL classifier (smcioctl.c) ---- */

WASM_EXPORT uint32_t smclib_state_get(void) {
    return g_reader_state;
}

WASM_EXPORT uint32_t smclib_state_set(uint32_t new_state) {
    if (new_state > SCARD_SPECIFIC) {
        return STATUS_INVALID_PARAMETER;
    }
    g_reader_state = new_state;
    if (new_state < SCARD_SPECIFIC) {
        g_selected_protocol = SCARD_PROTOCOL_UNDEFINED;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t smclib_selected_protocol_get(void) {
    return g_selected_protocol;
}

WASM_EXPORT uint32_t smclib_state_transition(uint32_t evt) {
    switch (evt) {
        case SMCLIB_EVT_RESET_STATE:
            g_reader_state = SCARD_UNKNOWN;
            g_selected_protocol = SCARD_PROTOCOL_UNDEFINED;
            return g_reader_state;
        case SMCLIB_EVT_CARD_INSERT:
            if (g_reader_state <= SCARD_ABSENT) {
                g_reader_state = SCARD_PRESENT;
            }
            return g_reader_state;
        case SMCLIB_EVT_CARD_REMOVE:
            g_reader_state = SCARD_ABSENT;
            g_selected_protocol = SCARD_PROTOCOL_UNDEFINED;
            return g_reader_state;
        case SMCLIB_EVT_SWALLOW:
            if (g_reader_state >= SCARD_PRESENT) {
                g_reader_state = SCARD_SWALLOWED;
            }
            return g_reader_state;
        case SMCLIB_EVT_POWER_DOWN:
            if (g_reader_state >= SCARD_POWERED) {
                g_reader_state = SCARD_PRESENT;
                g_selected_protocol = SCARD_PROTOCOL_UNDEFINED;
            }
            return g_reader_state;
        case SMCLIB_EVT_COLD_RESET:
        case SMCLIB_EVT_WARM_RESET:
            if (g_reader_state >= SCARD_PRESENT) {
                g_reader_state = SCARD_NEGOTIABLE;
                g_selected_protocol = SCARD_PROTOCOL_UNDEFINED;
            }
            return g_reader_state;
        case SMCLIB_EVT_PTS_COMPLETE:
            if (g_reader_state == SCARD_NEGOTIABLE) {
                g_reader_state = SCARD_SPECIFIC;
            }
            return g_reader_state;
        default:
            return g_reader_state;
    }
}

WASM_EXPORT uint32_t smclib_state_is_card_present(uint32_t state) {
    return (state >= SCARD_PRESENT && state <= SCARD_SPECIFIC) ? 1U : 0U;
}

WASM_EXPORT uint32_t smclib_state_is_powered(uint32_t state) {
    return (state >= SCARD_POWERED && state <= SCARD_SPECIFIC) ? 1U : 0U;
}

WASM_EXPORT uint32_t smclib_state_icc_presence(uint32_t state) {
    /* Matches SCARD_ATTR_ICC_PRESENCE in smcioctl.c:
     * UNKNOWN -> 0xFF (error), ABSENT -> 0, PRESENT -> 1, >= SWALLOWED -> 2. */
    if (state == SCARD_UNKNOWN) {
        return 0xFFU;
    }
    if (state == SCARD_ABSENT) {
        return 0U;
    }
    if (state == SCARD_PRESENT) {
        return 1U;
    }
    if (state <= SCARD_SPECIFIC) {
        return 2U;
    }
    return 0xFFU;
}

WASM_EXPORT uint32_t smclib_ctl_code(uint32_t fn_code) {
    return (FILE_DEVICE_SMARTCARD << 16U) | ((fn_code & 0x0FFFU) << 2U);
}

WASM_EXPORT uint32_t smclib_ioctl_classify(uint32_t ioctl_code) {
    switch (ioctl_code) {
        case IOCTL_SMARTCARD_POWER:          return 1U;
        case IOCTL_SMARTCARD_GET_ATTRIBUTE:  return 2U;
        case IOCTL_SMARTCARD_SET_ATTRIBUTE:  return 3U;
        case IOCTL_SMARTCARD_CONFISCATE:     return 4U;
        case IOCTL_SMARTCARD_TRANSMIT:       return 5U;
        case IOCTL_SMARTCARD_EJECT:          return 6U;
        case IOCTL_SMARTCARD_SWALLOW:        return 7U;
        case IOCTL_SMARTCARD_IS_PRESENT:     return 10U;
        case IOCTL_SMARTCARD_IS_ABSENT:      return 11U;
        case IOCTL_SMARTCARD_SET_PROTOCOL:   return 12U;
        case IOCTL_SMARTCARD_GET_STATE:      return 14U;
        case IOCTL_SMARTCARD_GET_LAST_ERROR: return 15U;
        case IOCTL_SMARTCARD_GET_PERF_CNTR:  return 16U;
        default:                             return 0U;
    }
}

WASM_EXPORT uint32_t smclib_ioctl_min_state(uint32_t ioctl_code) {
    /* Minimum reader state checked by SmartcardDeviceIoControl() in smcioctl.c. */
    switch (ioctl_code) {
        case IOCTL_SMARTCARD_POWER:
            return SCARD_PRESENT;
        case IOCTL_SMARTCARD_SET_PROTOCOL:
            return SCARD_NEGOTIABLE;
        case IOCTL_SMARTCARD_TRANSMIT:
            return SCARD_SPECIFIC;
        case IOCTL_SMARTCARD_EJECT:
        case IOCTL_SMARTCARD_SWALLOW:
        case IOCTL_SMARTCARD_CONFISCATE:
            return SCARD_PRESENT;
        default:
            return SCARD_UNKNOWN;
    }
}

WASM_EXPORT uint32_t smclib_ioctl_check_state(uint32_t ioctl_code, uint32_t state) {
    uint32_t min_state;
    if (smclib_ioctl_classify(ioctl_code) == 0U || state > SCARD_SPECIFIC) {
        return STATUS_INVALID_PARAMETER;
    }
    min_state = smclib_ioctl_min_state(ioctl_code);
    if (state < min_state) {
        return STATUS_INVALID_DEVICE_STATE;
    }
    return STATUS_SUCCESS;
}
