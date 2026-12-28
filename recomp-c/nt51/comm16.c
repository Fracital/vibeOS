/*
 * NT 5.1 (Windows XP SP1) WOW16 COMM.DRV core helpers
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/wow16/inc/windows.h:
 *       tagDCB (25B full, 20B core), tagCOMSTAT (5B), CSTF_* flags,
 *       CE_RXOVER..CE_MODE, IE_BADID..IE_BAUDRATE, EV_RXCHAR..EV_VALID,
 *       SETXOFF..RESETDEV, GETMAXLPT..GETBASEIRQ, CBR_110..CBR_256000
 *   - base/mvdm/wow16/drivers/comm/comdev.h:
 *       LPTx (0x80), LPTxMask (0x7F), PIOMAX (3), CDEVMAX (10), DEVMAX (13),
 *       NOPARITY..SPACEPARITY, ONESTOPBIT..TWOSTOPBITS, IGNORE, INFINITE
 *   - base/mvdm/wow16/drivers/comm/comdev.inc:
 *       DCB_BitMask1 (fBinary, fRTSDisable, fParity, fOutXCTSFlow,
 *         fOutXDSRFlow, fEnqAck, fEtxAck, fDTRDisable),
 *       DCB_BitMask2 (fOutX, fInX, fPErrChar, fNullStrip,
 *         fCharEvent, fDTRFlow, fRTSFlow),
 *       COMS_BitMask1 (fCTSHold..fTxImmed)
 *   - base/mvdm/wow16/drivers/comm/ibmsetup.asm:
 *       BaudRateByIndexTable, SetCom300 (115200 / baud divisor),
 *       SetCom400 (line control register + RxMask validation)
 *   - base/mvdm/wow16/drivers/comm/ibmcom.inc:
 *       ComDEB / LptDEB layout notes
 *   - base/mvdm/wow16/user/comdev.c:
 *       IBuildCommDCB, field(), getid()
 *
 * Note on CE_* constants:
 *   The 1985 comdev.h predates CE_BREAK (0x0010) and CE_TXFULL (0x0100);
 *   base/mvdm/wow16/inc/windows.h defines the canonical Win 3.1 / WOW16
 *   values used here (CE_PTO=0x0200 .. CE_OOP=0x1000, CE_MODE=0x8000).
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy/memset/__multi3).
 *   - Static byte loops and static scratch buffer (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Sizes and device limits (comdev.h / windows.h) ---- */

#define COMM16_DCB_CORE_SIZE 20u
#define COMM16_DCB_FULL_SIZE 25u
#define COMM16_COMSTAT_SIZE  5u

#define COMM16_LPTX          0x80u
#define COMM16_LPTX_MASK     0x7Fu
#define COMM16_PIOMAX        3u
#define COMM16_CDEVMAX       10u
#define COMM16_DEVMAX        13u

/* ---- DCB parity / stop bit / timeout constants (comdev.h) ---- */

#define COMM16_NOPARITY      0u
#define COMM16_ODDPARITY     1u
#define COMM16_EVENPARITY    2u
#define COMM16_MARKPARITY    3u
#define COMM16_SPACEPARITY   4u

#define COMM16_ONESTOPBIT    0u
#define COMM16_ONE5STOPBITS  1u
#define COMM16_TWOSTOPBITS   2u

#define COMM16_IGNORE        0u
#define COMM16_INFINITE      0xFFFFu

/* ---- DCB BitMask1 flags (comdev.inc / windows.h) ---- */

#define DCB1_FBINARY         0x01u
#define DCB1_FRTSDISABLE     0x02u
#define DCB1_FPARITY         0x04u
#define DCB1_FOUTXCTSFLOW    0x08u
#define DCB1_FOUTXDSRFLOW    0x10u
#define DCB1_FENQACK         0x20u
#define DCB1_FETXACK         0x40u
#define DCB1_FDTRDISABLE     0x80u

/* ---- DCB BitMask2 flags (comdev.inc / windows.h) ---- */

#define DCB2_FOUTX           0x01u
#define DCB2_FINX            0x02u
#define DCB2_FPECHAR         0x04u
#define DCB2_FNULL           0x08u
#define DCB2_FCHEVT          0x10u
#define DCB2_FDTRFLOW        0x20u
#define DCB2_FRTSFLOW        0x40u

/* ---- COMSTAT status byte flags (windows.h / comdev.inc) ---- */

#define COMM16_CSTF_CTSHOLD  0x01u
#define COMM16_CSTF_DSRHOLD  0x02u
#define COMM16_CSTF_RLSDHOLD 0x04u
#define COMM16_CSTF_XOFFHOLD 0x08u
#define COMM16_CSTF_XOFFSENT 0x10u
#define COMM16_CSTF_EOF      0x20u
#define COMM16_CSTF_TXIM     0x40u
#define COMM16_CSTF_PERR     0x80u /* comdev.h fPerr bit 7 */

/* ---- Error flags CE_* (windows.h) ---- */

#define COMM16_CE_RXOVER     0x0001u
#define COMM16_CE_OVERRUN    0x0002u
#define COMM16_CE_RXPARITY   0x0004u
#define COMM16_CE_FRAME      0x0008u
#define COMM16_CE_BREAK      0x0010u
#define COMM16_CE_CTSTO      0x0020u
#define COMM16_CE_DSRTO      0x0040u
#define COMM16_CE_RLSDTO     0x0080u
#define COMM16_CE_TXFULL     0x0100u
#define COMM16_CE_PTO        0x0200u
#define COMM16_CE_IOE        0x0400u
#define COMM16_CE_DNS        0x0800u
#define COMM16_CE_OOP        0x1000u
#define COMM16_CE_MODE       0x8000u

#define COMM16_CE_LINE_MASK  (COMM16_CE_RXOVER | COMM16_CE_OVERRUN | \
                              COMM16_CE_RXPARITY | COMM16_CE_FRAME | \
                              COMM16_CE_BREAK)
#define COMM16_CE_TO_MASK    (COMM16_CE_CTSTO | COMM16_CE_DSRTO | \
                              COMM16_CE_RLSDTO)
#define COMM16_CE_LPT_MASK   (COMM16_CE_PTO | COMM16_CE_IOE | \
                              COMM16_CE_DNS | COMM16_CE_OOP)
#define COMM16_CE_VALID_MASK (COMM16_CE_LINE_MASK | COMM16_CE_TO_MASK | \
                              COMM16_CE_TXFULL | COMM16_CE_LPT_MASK | \
                              COMM16_CE_MODE)

/* ---- Initialization error codes IE_* (comdev.h / windows.h) ---- */

#define COMM16_IE_BADID      0xFFFFFFFFu /* -1  */
#define COMM16_IE_OPEN       0xFFFFFFFEu /* -2  */
#define COMM16_IE_NOPEN      0xFFFFFFFDu /* -3  */
#define COMM16_IE_MEMORY     0xFFFFFFFCu /* -4  */
#define COMM16_IE_DEFAULT    0xFFFFFFFBu /* -5  */
#define COMM16_IE_HARDWARE   0xFFFFFFF6u /* -10 */
#define COMM16_IE_BYTESIZE   0xFFFFFFF5u /* -11 */
#define COMM16_IE_BAUDRATE   0xFFFFFFF4u /* -12 */

/* ---- Event mask EV_* (windows.h) ---- */

#define COMM16_EV_RXCHAR     0x0001u
#define COMM16_EV_RXFLAG     0x0002u
#define COMM16_EV_TXEMPTY    0x0004u
#define COMM16_EV_CTS        0x0008u
#define COMM16_EV_DSR        0x0010u
#define COMM16_EV_RLSD       0x0020u
#define COMM16_EV_BREAK      0x0040u
#define COMM16_EV_ERR        0x0080u
#define COMM16_EV_RING       0x0100u
#define COMM16_EV_PERR       0x0200u
#define COMM16_EV_CTSS       0x0400u
#define COMM16_EV_DSRS       0x0800u
#define COMM16_EV_RLSDS      0x1000u
#define COMM16_EV_RINGTE     0x2000u
#define COMM16_EV_VALID      0x3FFFu

/* ---- EscapeCommFunction codes (windows.h) ---- */

#define COMM16_SETXOFF       1u
#define COMM16_SETXON        2u
#define COMM16_SETRTS        3u
#define COMM16_CLRRTS        4u
#define COMM16_SETDTR        5u
#define COMM16_CLRDTR        6u
#define COMM16_RESETDEV      7u
#define COMM16_GETMAXLPT     8u
#define COMM16_GETMAXCOM     9u
#define COMM16_GETBASEIRQ    10u

/* ---- Comm Baud Rate indices CBR_* (windows.h) ---- */

#define COMM16_CBR_110       0xFF10u
#define COMM16_CBR_300       0xFF11u
#define COMM16_CBR_600       0xFF12u
#define COMM16_CBR_1200      0xFF13u
#define COMM16_CBR_2400      0xFF14u
#define COMM16_CBR_4800      0xFF15u
#define COMM16_CBR_9600      0xFF16u
#define COMM16_CBR_14400     0xFF17u
#define COMM16_CBR_19200     0xFF18u
#define COMM16_CBR_38400     0xFF1Bu
#define COMM16_CBR_56000     0xFF1Fu
#define COMM16_CBR_128000    0xFF23u
#define COMM16_CBR_256000    0xFF27u

/* ---- 8250 ACE LCR bit definitions (ibmsetup.asm SetCom400) ---- */

#define ACE_WLS              0x03u
#define ACE_2SB              0x04u
#define ACE_PEN              0x08u
#define ACE_EPS              0x10u
#define ACE_SP               0x20u

/* ---- Memory and endian helpers (zero libc imports) ---- */

static void mem_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t read_le16(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8);
}

static void write_le16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static uint8_t to_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t is_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

/* ---- Static scratch buffers (avoid large wasm32 stack frames) ---- */

static uint8_t g_dcb_buf[COMM16_DCB_FULL_SIZE];
static uint8_t g_comstat_buf[COMM16_COMSTAT_SIZE];
static uint8_t g_token_buf[80];
static uint8_t g_mode_buf[128];

/* ---- ABI / structure size exports ---- */

WASM_EXPORT uint32_t comm16_dcb_core_size(void) {
    return COMM16_DCB_CORE_SIZE;
}

WASM_EXPORT uint32_t comm16_dcb_full_size(void) {
    return COMM16_DCB_FULL_SIZE;
}

WASM_EXPORT uint32_t comm16_comstat_size(void) {
    return COMM16_COMSTAT_SIZE;
}

WASM_EXPORT uint32_t comm16_get_dcb_ptr(void) {
    return (uint32_t)(uintptr_t)g_dcb_buf;
}

WASM_EXPORT uint32_t comm16_get_comstat_ptr(void) {
    return (uint32_t)(uintptr_t)g_comstat_buf;
}

WASM_EXPORT uint32_t comm16_get_mode_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_mode_buf;
}

WASM_EXPORT uint32_t comm16_get_mode_buf_size(void) {
    return (uint32_t)sizeof(g_mode_buf);
}

/* ---- CBR_* baud rate constant <-> numeric bps converter ---- */

WASM_EXPORT uint32_t comm16_cbr_to_bps(uint32_t baud) {
    if (baud < COMM16_CBR_110) {
        return baud;
    }
    switch (baud) {
        case COMM16_CBR_110:    return 110u;
        case COMM16_CBR_300:    return 300u;
        case COMM16_CBR_600:    return 600u;
        case COMM16_CBR_1200:   return 1200u;
        case COMM16_CBR_2400:   return 2400u;
        case COMM16_CBR_4800:   return 4800u;
        case COMM16_CBR_9600:   return 9600u;
        case COMM16_CBR_14400:  return 14400u;
        case COMM16_CBR_19200:  return 19200u;
        case COMM16_CBR_38400:  return 38400u;
        case COMM16_CBR_56000:  return 56000u;
        case COMM16_CBR_128000: return 128000u;
        case COMM16_CBR_256000: return 256000u;
        default:                return 0u;
    }
}

WASM_EXPORT uint32_t comm16_bps_to_cbr(uint32_t bps) {
    switch (bps) {
        case 110u:    return COMM16_CBR_110;
        case 300u:    return COMM16_CBR_300;
        case 600u:    return COMM16_CBR_600;
        case 1200u:   return COMM16_CBR_1200;
        case 2400u:   return COMM16_CBR_2400;
        case 4800u:   return COMM16_CBR_4800;
        case 9600u:   return COMM16_CBR_9600;
        case 14400u:  return COMM16_CBR_14400;
        case 19200u:  return COMM16_CBR_19200;
        case 38400u:  return COMM16_CBR_38400;
        case 56000u:  return COMM16_CBR_56000;
        case 128000u: return COMM16_CBR_128000;
        case 256000u: return COMM16_CBR_256000;
        default:      return 0u;
    }
}

/*
 * Baud divisor calculation matching SetCom300 (ibmsetup.asm).
 * Returns 0 on unsupported/invalid baud rate.
 */
static const uint16_t k_baud_divisor_table[16] = {
    1047u, /* CBR_110   */
    384u,  /* CBR_300   */
    192u,  /* CBR_600   */
    96u,   /* CBR_1200  */
    48u,   /* CBR_2400  */
    24u,   /* CBR_4800  */
    12u,   /* CBR_9600  */
    9u,    /* CBR_14400 */
    6u,    /* CBR_19200 */
    0u,    /* 0xFF19    */
    0u,    /* 0xFF1A    */
    3u,    /* CBR_38400 */
    0u,    /* 0xFF1C    */
    0u,    /* 0xFF1D    */
    0u,    /* 0xFF1E    */
    2u     /* CBR_56000 */
};

WASM_EXPORT uint32_t comm16_baud_to_divisor(uint32_t baud) {
    if (baud >= COMM16_CBR_110 && baud <= 0xFFFFu) {
        if (baud > COMM16_CBR_56000) {
            return 0u;
        }
        return (uint32_t)k_baud_divisor_table[baud - COMM16_CBR_110];
    }
    if (baud < 2u || baud > 115200u) {
        return 0u;
    }
    return 115200u / baud;
}

/* ---- DCB16 encode / decode / validate ---- */

WASM_EXPORT uint32_t comm16_dcb_encode(
    uint8_t *out_buf,
    uint32_t id,
    uint32_t baud_rate,
    uint32_t byte_size,
    uint32_t parity,
    uint32_t stop_bits,
    uint32_t rls_timeout,
    uint32_t cts_timeout,
    uint32_t dsr_timeout,
    uint32_t flags1,
    uint32_t flags2,
    uint32_t xon_char,
    uint32_t xoff_char,
    uint32_t xon_lim,
    uint32_t xoff_lim
) {
    if (!out_buf) {
        return 0u;
    }
    mem_zero(out_buf, COMM16_DCB_CORE_SIZE);
    out_buf[0] = (uint8_t)(id & 0xFFu);
    write_le16(&out_buf[1], baud_rate);
    out_buf[3] = (uint8_t)(byte_size & 0xFFu);
    out_buf[4] = (uint8_t)(parity & 0xFFu);
    out_buf[5] = (uint8_t)(stop_bits & 0xFFu);
    write_le16(&out_buf[6], rls_timeout);
    write_le16(&out_buf[8], cts_timeout);
    write_le16(&out_buf[10], dsr_timeout);
    out_buf[12] = (uint8_t)(flags1 & 0xFFu);
    out_buf[13] = (uint8_t)(flags2 & 0xFFu);
    out_buf[14] = (uint8_t)(xon_char & 0xFFu);
    out_buf[15] = (uint8_t)(xoff_char & 0xFFu);
    write_le16(&out_buf[16], xon_lim);
    write_le16(&out_buf[18], xoff_lim);
    return COMM16_DCB_CORE_SIZE;
}

WASM_EXPORT uint32_t comm16_dcb_get_id(const uint8_t *dcb) {
    return dcb ? (uint32_t)dcb[0] : 0u;
}

WASM_EXPORT uint32_t comm16_dcb_get_baud(const uint8_t *dcb) {
    return dcb ? read_le16(&dcb[1]) : 0u;
}

WASM_EXPORT uint32_t comm16_dcb_get_byte_size(const uint8_t *dcb) {
    return dcb ? (uint32_t)dcb[3] : 0u;
}

WASM_EXPORT uint32_t comm16_dcb_get_parity(const uint8_t *dcb) {
    return dcb ? (uint32_t)dcb[4] : 0u;
}

WASM_EXPORT uint32_t comm16_dcb_get_stop_bits(const uint8_t *dcb) {
    return dcb ? (uint32_t)dcb[5] : 0u;
}

WASM_EXPORT uint32_t comm16_dcb_get_rls_timeout(const uint8_t *dcb) {
    return dcb ? read_le16(&dcb[6]) : 0u;
}

WASM_EXPORT uint32_t comm16_dcb_get_cts_timeout(const uint8_t *dcb) {
    return dcb ? read_le16(&dcb[8]) : 0u;
}

WASM_EXPORT uint32_t comm16_dcb_get_dsr_timeout(const uint8_t *dcb) {
    return dcb ? read_le16(&dcb[10]) : 0u;
}

WASM_EXPORT uint32_t comm16_dcb_get_flags1(const uint8_t *dcb) {
    return dcb ? (uint32_t)dcb[12] : 0u;
}

WASM_EXPORT uint32_t comm16_dcb_get_flags2(const uint8_t *dcb) {
    return dcb ? (uint32_t)dcb[13] : 0u;
}

WASM_EXPORT uint32_t comm16_dcb_get_xon_char(const uint8_t *dcb) {
    return dcb ? (uint32_t)dcb[14] : 0u;
}

WASM_EXPORT uint32_t comm16_dcb_get_xoff_char(const uint8_t *dcb) {
    return dcb ? (uint32_t)dcb[15] : 0u;
}

WASM_EXPORT uint32_t comm16_dcb_get_xon_lim(const uint8_t *dcb) {
    return dcb ? read_le16(&dcb[16]) : 0u;
}

WASM_EXPORT uint32_t comm16_dcb_get_xoff_lim(const uint8_t *dcb) {
    return dcb ? read_le16(&dcb[18]) : 0u;
}

WASM_EXPORT uint32_t comm16_dcb_pack_flags1(
    uint32_t f_binary,
    uint32_t f_rts_disable,
    uint32_t f_parity,
    uint32_t f_outx_cts_flow,
    uint32_t f_outx_dsr_flow,
    uint32_t f_dtr_disable
) {
    uint32_t v = 0u;
    if (f_binary)        v |= DCB1_FBINARY;
    if (f_rts_disable)   v |= DCB1_FRTSDISABLE;
    if (f_parity)        v |= DCB1_FPARITY;
    if (f_outx_cts_flow) v |= DCB1_FOUTXCTSFLOW;
    if (f_outx_dsr_flow) v |= DCB1_FOUTXDSRFLOW;
    if (f_dtr_disable)   v |= DCB1_FDTRDISABLE;
    return v;
}

WASM_EXPORT uint32_t comm16_dcb_pack_flags2(
    uint32_t f_outx,
    uint32_t f_inx,
    uint32_t f_pe_char,
    uint32_t f_null,
    uint32_t f_ch_evt,
    uint32_t f_dtr_flow,
    uint32_t f_rts_flow
) {
    uint32_t v = 0u;
    if (f_outx)     v |= DCB2_FOUTX;
    if (f_inx)      v |= DCB2_FINX;
    if (f_pe_char)  v |= DCB2_FPECHAR;
    if (f_null)     v |= DCB2_FNULL;
    if (f_ch_evt)   v |= DCB2_FCHEVT;
    if (f_dtr_flow) v |= DCB2_FDTRFLOW;
    if (f_rts_flow) v |= DCB2_FRTSFLOW;
    return v;
}

/*
 * Validate DCB16 fields following SetCom300 / SetCom400 (ibmsetup.asm).
 * Returns 0 if valid, or IE_* code (as uint32_t two's complement) on error:
 *   IE_BADID    (-1): device ID out of range
 *   IE_DEFAULT  (-5): invalid parity or stop bits combination
 *   IE_BYTESIZE (-11): byte size not in 5..8
 *   IE_BAUDRATE (-12): baud rate divisor invalid
 */
WASM_EXPORT uint32_t comm16_dcb_validate(const uint8_t *dcb) {
    uint32_t id;
    uint32_t baud;
    uint32_t byte_size;
    uint32_t parity;
    uint32_t stop_bits;

    if (!dcb) {
        return COMM16_IE_DEFAULT;
    }

    id = (uint32_t)dcb[0];
    if (id & COMM16_LPTX) {
        uint32_t lpt_idx = id & COMM16_LPTX_MASK;
        if (lpt_idx >= COMM16_PIOMAX) {
            return COMM16_IE_BADID;
        }
        return 0u;
    }
    if (id >= COMM16_CDEVMAX) {
        return COMM16_IE_BADID;
    }

    baud = read_le16(&dcb[1]);
    if (comm16_baud_to_divisor(baud) == 0u) {
        return COMM16_IE_BAUDRATE;
    }

    parity = (uint32_t)dcb[4];
    if (parity > COMM16_SPACEPARITY) {
        return COMM16_IE_DEFAULT;
    }

    byte_size = (uint32_t)dcb[3];
    if (byte_size < 5u || byte_size > 8u) {
        return COMM16_IE_BYTESIZE;
    }

    stop_bits = (uint32_t)dcb[5];
    if (stop_bits > COMM16_TWOSTOPBITS) {
        return COMM16_IE_DEFAULT;
    }
    /* SetCom400: 1.5 stop bits is only valid with 5-bit words */
    if (stop_bits == COMM16_ONE5STOPBITS && byte_size != 5u) {
        return COMM16_IE_DEFAULT;
    }

    return 0u;
}

/*
 * Compute 8250 Line Control Register (low byte) and RxMask (byte 1)
 * matching SetCom400 (ibmsetup.asm). Returns 0xFFFFFFFF on invalid DCB.
 */
WASM_EXPORT uint32_t comm16_dcb_to_lcr(const uint8_t *dcb) {
    uint32_t byte_size;
    uint32_t parity;
    uint32_t stop_bits;
    uint32_t lcr;
    uint32_t pbits;
    uint32_t rx_mask;

    if (comm16_dcb_validate(dcb) != 0u) {
        return 0xFFFFFFFFu;
    }

    byte_size = (uint32_t)dcb[3];
    parity = (uint32_t)dcb[4];
    stop_bits = (uint32_t)dcb[5];

    lcr = (byte_size - 5u) & ACE_WLS;
    if (parity != COMM16_NOPARITY) {
        /* 1->1 (PEN), 2->3 (PEN|EPS), 3->5 (PEN|SP), 4->7 (PEN|EPS|SP) */
        pbits = (parity * 2u) - 1u;
        lcr |= (pbits << 3);
    }
    if (stop_bits == COMM16_TWOSTOPBITS) {
        lcr |= ACE_2SB;
    }

    /* SetCom450: mask = (0x00FF << byte_size) >> 8 */
    rx_mask = ((0xFFu << byte_size) >> 8) & 0xFFu;
    return lcr | (rx_mask << 8);
}

/* ---- COMSTAT16 encode / decode & CE_* classifier ---- */

WASM_EXPORT uint32_t comm16_comstat_encode(
    uint8_t *out_buf,
    uint32_t status_flags,
    uint32_t cb_in_que,
    uint32_t cb_out_que
) {
    if (!out_buf) {
        return 0u;
    }
    out_buf[0] = (uint8_t)(status_flags & 0xFFu);
    write_le16(&out_buf[1], cb_in_que);
    write_le16(&out_buf[3], cb_out_que);
    return COMM16_COMSTAT_SIZE;
}

WASM_EXPORT uint32_t comm16_comstat_pack_flags(
    uint32_t f_cts_hold,
    uint32_t f_dsr_hold,
    uint32_t f_rlsd_hold,
    uint32_t f_xoff_hold,
    uint32_t f_xoff_sent,
    uint32_t f_eof,
    uint32_t f_txim,
    uint32_t f_perr
) {
    uint32_t s = 0u;
    if (f_cts_hold)  s |= COMM16_CSTF_CTSHOLD;
    if (f_dsr_hold)  s |= COMM16_CSTF_DSRHOLD;
    if (f_rlsd_hold) s |= COMM16_CSTF_RLSDHOLD;
    if (f_xoff_hold) s |= COMM16_CSTF_XOFFHOLD;
    if (f_xoff_sent) s |= COMM16_CSTF_XOFFSENT;
    if (f_eof)       s |= COMM16_CSTF_EOF;
    if (f_txim)      s |= COMM16_CSTF_TXIM;
    if (f_perr)      s |= COMM16_CSTF_PERR;
    return s;
}

WASM_EXPORT uint32_t comm16_comstat_get_status(const uint8_t *cs) {
    return cs ? (uint32_t)cs[0] : 0u;
}

WASM_EXPORT uint32_t comm16_comstat_get_cb_in(const uint8_t *cs) {
    return cs ? read_le16(&cs[1]) : 0u;
}

WASM_EXPORT uint32_t comm16_comstat_get_cb_out(const uint8_t *cs) {
    return cs ? read_le16(&cs[3]) : 0u;
}

/*
 * Classify CE_* error bitmask:
 *   bit 0: has any valid CE_* flag
 *   bit 1: has line/rx error (RXOVER|OVERRUN|RXPARITY|FRAME|BREAK)
 *   bit 2: has timeout error (CTSTO|DSRTO|RLSDTO)
 *   bit 3: has TXFULL
 *   bit 4: has LPT error (PTO|IOE|DNS|OOP)
 *   bit 5: has CE_MODE
 *   bit 6: has unknown/reserved bits outside CE_VALID_MASK
 */
WASM_EXPORT uint32_t comm16_classify_ce(uint32_t err) {
    uint32_t cls = 0u;
    uint32_t e = err & 0xFFFFu;
    if (e & COMM16_CE_VALID_MASK) cls |= 0x01u;
    if (e & COMM16_CE_LINE_MASK)  cls |= 0x02u;
    if (e & COMM16_CE_TO_MASK)    cls |= 0x04u;
    if (e & COMM16_CE_TXFULL)     cls |= 0x08u;
    if (e & COMM16_CE_LPT_MASK)   cls |= 0x10u;
    if (e & COMM16_CE_MODE)       cls |= 0x20u;
    if (e & ~COMM16_CE_VALID_MASK) cls |= 0x40u;
    return cls;
}

WASM_EXPORT uint32_t comm16_ce_is_valid(uint32_t err) {
    return ((err & ~COMM16_CE_VALID_MASK) == 0u) ? 1u : 0u;
}

/* ---- EV_* event mask & EscapeCommFunction validators ---- */

WASM_EXPORT uint32_t comm16_ev_mask_is_valid(uint32_t mask) {
    return ((mask & ~COMM16_EV_VALID) == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t comm16_ev_mask_sanitize(uint32_t mask) {
    return mask & COMM16_EV_VALID;
}

WASM_EXPORT uint32_t comm16_escape_func_is_valid(uint32_t func) {
    return (func >= COMM16_SETXOFF && func <= COMM16_RESETDEV) ? 1u : 0u;
}

WASM_EXPORT uint32_t comm16_escape_func_is_valid_ext(uint32_t func) {
    return (func >= COMM16_SETXOFF && func <= COMM16_GETBASEIRQ) ? 1u : 0u;
}

/* ---- BuildCommDCB-style mode string parser (user/comdev.c) ---- */

static uint32_t token_len(const uint8_t *s) {
    uint32_t n = 0u;
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

/*
 * Matches field() in base/mvdm/wow16/user/comdev.c:
 * Delimiters are ' ', ':', and ','. Uppercases ASCII letters into dst.
 * Returns pointer to next non-space char after delimiter, or NULL if done.
 */
static const uint8_t *next_field(const uint8_t *src, uint8_t *dst, uint32_t dst_cap) {
    uint32_t out = 0u;
    uint8_t c;

    if (!src || *src == 0u || dst_cap == 0u) {
        if (dst && dst_cap > 0u) {
            dst[0] = 0u;
        }
        return (const uint8_t *)0;
    }

    while ((c = *src) != 0u) {
        src++;
        if (c == (uint8_t)' ' || c == (uint8_t)':' || c == (uint8_t)',') {
            dst[out] = 0u;
            while (*src == (uint8_t)' ') {
                src++;
            }
            return (*src != 0u) ? src : (const uint8_t *)0;
        }
        if (out + 1u < dst_cap) {
            dst[out++] = to_upper(c);
        }
    }

    dst[out] = 0u;
    return src;
}

/*
 * Matches getid() in base/mvdm/wow16/user/comdev.c for COM0..COM9, AUX,
 * LPT1..LPT9, PRN. Returns device id (0..9 or 0x80|idx) or 0xFFFFFFFF.
 */
static uint32_t parse_device_id(const uint8_t *tok) {
    uint32_t base = 0u;
    uint32_t require_digit = 1u;
    const char *prefix = (const char *)0;
    uint32_t i = 0u;

    switch (tok[0]) {
        case 'A':
            prefix = "AUX";
            require_digit = 0u;
            break;
        case 'C':
            prefix = "COM";
            break;
        case 'L':
            prefix = "LPT";
            base = COMM16_LPTX;
            break;
        case 'P':
            prefix = "PRN";
            base = COMM16_LPTX;
            require_digit = 0u;
            break;
        default:
            return 0xFFFFFFFFu;
    }

    while (prefix[i] != '\0') {
        if (tok[i] != (uint8_t)prefix[i]) {
            return 0xFFFFFFFFu;
        }
        i++;
    }

    if (!require_digit && tok[i] == 0u) {
        return base;
    }
    if (!is_digit(tok[i]) || tok[i + 1u] != 0u) {
        return 0xFFFFFFFFu;
    }

    if (base & COMM16_LPTX) {
        if (tok[i] < (uint8_t)'1' || tok[i] > (uint8_t)'9') {
            return 0xFFFFFFFFu;
        }
        return base | (uint32_t)(tok[i] - (uint8_t)'1');
    }
    /* COM0..COM9 -> id 0..9 (COM1 -> 0, COM2 -> 1, ...) */
    if (tok[i] == (uint8_t)'0') {
        return 0u;
    }
    return (uint32_t)(tok[i] - (uint8_t)'1');
}

/*
 * Parse baud string: matches IBuildCommDCB two-char prefix table plus
 * standard 57600 / 115200 rates. Returns 0 on unsupported baud.
 */
static uint32_t parse_baud_token(const uint8_t *tok) {
    uint32_t len = token_len(tok);
    uint32_t key;
    uint32_t i;
    uint32_t val = 0u;

    if (len < 2u) {
        return 0u;
    }

    /* Check exact numeric value for higher PC rates first */
    for (i = 0u; i < len; i++) {
        if (!is_digit(tok[i])) {
            return 0u;
        }
        if (val > 400000u) {
            return 0u;
        }
        val = val * 10u + (uint32_t)(tok[i] - (uint8_t)'0');
    }
    if (val == 57600u || val == 115200u) {
        return val;
    }
    if (val == 14400u || val == 56000u) {
        return val;
    }

    /* Canonical IBuildCommDCB 2-char prefix mapping (user/comdev.c) */
    key = ((uint32_t)tok[0] << 8) | (uint32_t)tok[1];
    switch (key) {
        case 0x3131u: return 110u;   /* "11" */
        case 0x3135u: return 150u;   /* "15" */
        case 0x3330u: return 300u;   /* "30" */
        case 0x3630u: return 600u;   /* "60" */
        case 0x3132u: return 1200u;  /* "12" */
        case 0x3234u: return 2400u;  /* "24" */
        case 0x3438u: return 4800u;  /* "48" */
        case 0x3936u: return 9600u;  /* "96" */
        case 0x3139u: return 19200u; /* "19" */
        case 0x3338u: return 38400u; /* "38" */
        default:      return 0u;
    }
}

/*
 * BuildCommDCB-style parser.
 * Accepts "COM1:9600,n,8,1", "COM2:1200,e,7,2,p", "9600,e,7,2,p", "LPT1:", etc.
 * Writes 20-byte core DCB16 (and zeroes bytes 20..24 if out_dcb is g_dcb_buf).
 * Returns 0 on success, 0xFFFFFFFF (-1) on error.
 */
WASM_EXPORT uint32_t comm16_build_dcb(const uint8_t *mode_str, uint8_t *out_dcb) {
    const uint8_t *p;
    uint32_t dev_id = 0u;
    uint32_t baud;
    uint32_t parity;
    uint32_t byte_size;
    uint32_t stop_bits;

    if (!mode_str || !out_dcb) {
        return 0xFFFFFFFFu;
    }

    mem_zero(out_dcb, COMM16_DCB_CORE_SIZE);

    p = next_field(mode_str, g_token_buf, (uint32_t)sizeof(g_token_buf));
    if (g_token_buf[0] == 0u) {
        return 0xFFFFFFFFu;
    }

    if (is_digit(g_token_buf[0])) {
        /* Shorthand without device prefix, e.g. "9600,e,7,2,p" */
        dev_id = 0u;
        out_dcb[0] = 0u;
    } else {
        dev_id = parse_device_id(g_token_buf);
        if (dev_id == 0xFFFFFFFFu) {
            return 0xFFFFFFFFu;
        }
        out_dcb[0] = (uint8_t)(dev_id & 0xFFu);
        if (dev_id & COMM16_LPTX) {
            return 0u;
        }
        p = next_field(p, g_token_buf, (uint32_t)sizeof(g_token_buf));
    }

    baud = parse_baud_token(g_token_buf);
    if (baud == 0u) {
        return 0xFFFFFFFFu;
    }

    /* Note: DCB16 BaudRate field is 16-bit (UINT). 115200 exceeds 0xFFFF. */
    if (baud > 65535u) {
        return 0xFFFFFFFFu;
    }

    write_le16(&out_dcb[1], baud);
    out_dcb[12] = DCB1_FBINARY; /* fBinary = 1 */
    out_dcb[14] = 0x11u;        /* XonChar = Ctrl-Q */
    out_dcb[15] = 0x13u;        /* XoffChar = Ctrl-S */
    write_le16(&out_dcb[16], 10u); /* XonLim = 10 */
    write_le16(&out_dcb[18], 10u); /* XoffLim = 10 */

    /* Parity */
    if (!p || *p == 0u) {
        return 0u;
    }
    p = next_field(p, g_token_buf, (uint32_t)sizeof(g_token_buf));
    switch (g_token_buf[0]) {
        case 0u:
        case 'E': parity = COMM16_EVENPARITY;  break;
        case 'O': parity = COMM16_ODDPARITY;   break;
        case 'N': parity = COMM16_NOPARITY;    break;
        case 'M': parity = COMM16_MARKPARITY;  break;
        case 'S': parity = COMM16_SPACEPARITY; break;
        default:  return 0xFFFFFFFFu;
    }
    out_dcb[4] = (uint8_t)parity;

    /* ByteSize */
    if (!p || *p == 0u) {
        return 0u;
    }
    p = next_field(p, g_token_buf, (uint32_t)sizeof(g_token_buf));
    if (g_token_buf[0] == 0u || g_token_buf[0] == (uint8_t)'7') {
        byte_size = 7u;
    } else if (g_token_buf[0] == (uint8_t)'8') {
        byte_size = 8u;
    } else if (g_token_buf[0] == (uint8_t)'6') {
        byte_size = 6u;
    } else if (g_token_buf[0] == (uint8_t)'5') {
        byte_size = 5u;
    } else {
        return 0xFFFFFFFFu;
    }
    out_dcb[3] = (uint8_t)byte_size;

    /* StopBits */
    if (!p || *p == 0u) {
        return 0u;
    }
    p = next_field(p, g_token_buf, (uint32_t)sizeof(g_token_buf));
    if (g_token_buf[0] == 0u) {
        stop_bits = (baud == 110u) ? COMM16_TWOSTOPBITS : COMM16_ONESTOPBIT;
    } else if (g_token_buf[0] == (uint8_t)'1') {
        if (g_token_buf[1] == (uint8_t)'.' && g_token_buf[2] == (uint8_t)'5' && g_token_buf[3] == 0u) {
            stop_bits = COMM16_ONE5STOPBITS;
        } else if (g_token_buf[1] == 0u) {
            stop_bits = COMM16_ONESTOPBIT;
        } else {
            return 0xFFFFFFFFu;
        }
    } else if (g_token_buf[0] == (uint8_t)'2' && g_token_buf[1] == 0u) {
        stop_bits = COMM16_TWOSTOPBITS;
    } else {
        return 0xFFFFFFFFu;
    }
    out_dcb[5] = (uint8_t)stop_bits;

    /* Optional retry flag 'P' -> infinite timeouts */
    if (!p || *p == 0u) {
        return 0u;
    }
    (void)next_field(p, g_token_buf, (uint32_t)sizeof(g_token_buf));
    if (g_token_buf[0] != (uint8_t)'P') {
        return 0xFFFFFFFFu;
    }
    write_le16(&out_dcb[6], COMM16_INFINITE);
    write_le16(&out_dcb[8], COMM16_INFINITE);
    write_le16(&out_dcb[10], COMM16_INFINITE);
    return 0u;
}
