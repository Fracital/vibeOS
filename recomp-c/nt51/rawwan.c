/*
 * NT 5.1 (Windows XP SP1) Raw WAN ATM Driver (rawwan.sys / net/atm/rawwan/sys)
 * VC/SAP/NCCB state machine, 20-byte ATM NSAP address validator/extractor,
 * TDI <-> NDIS status/address mapping helpers, and 16-slot VC/SAP table
 * ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/net/atm/rawwan/:
 *   - sys/config.h:
 *       RWAN_INITIAL_SEND_PACKET_COUNT (100),
 *       RWAN_OVERFLOW_SEND_PACKET_COUNT (1000),
 *       RWAN_INITIAL_COPY_PACKET_COUNT (100),
 *       RWAN_OVERFLOW_COPY_PACKET_COUNT (500).
 *   - sys/rwandata.h:
 *       RWANS_CO_CREATED (0x0000) .. RWANS_CO_ABORTING (0x000A),
 *       RWANF_CO_LEAF (0x0001), RWANF_CO_ROOT (0x0002),
 *       RWANF_CO_INDICATING_DATA (0x0010), RWANF_CO_PAUSE_RECEIVE (0x0020),
 *       RWANF_CO_AFSP_CONTEXT_VALID (0x0040), RWANF_CO_PENDED_DISCON (0x0100),
 *       RWANF_CO_CLOSE_SCHEDULED (0x4000), RWANF_CO_CLOSING (0x8000),
 *       RWANF_VC_OUTGOING (0x0001), RWANF_VC_PMP (0x0002),
 *       RWANF_VC_EVT_MAKECALL_OK (0x0010), RWANF_VC_EVT_MAKECALL_FAIL (0x0020),
 *       RWANF_VC_EVT_INCALL (0x0040), RWANF_VC_EVT_CALLCONN (0x0080),
 *       RWANF_VC_EVT_INCLOSE (0x0100), RWANF_VC_EVT_CLOSECOMP (0x0200),
 *       RWANF_VC_NEEDS_CLOSE (0x4000), RWANF_VC_CLOSING_CALL (0x8000),
 *       RWANF_SAP_CLOSING (0x8000).
 *   - sys/rwanpub.h:
 *       RWAN_STATUS_SUCCESS (0x00000000), RWAN_STATUS_FAILURE (0xC0000001),
 *       RWAN_STATUS_BAD_ADDRESS (0x00000001), RWAN_STATUS_NULL_ADDRESS (0x00000002),
 *       RWAN_STATUS_WILDCARD_ADDRESS (0x00000003), RWAN_STATUS_BAD_PARAMETER (0x00000010),
 *       RWAN_STATUS_MISSING_PARAMETER (0x00000020), RWAN_STATUS_RESOURCES (0x00000040),
 *       RWAN_STATUS_PENDING (0x00000103).
 *   - sys/utils.c (lines 832-877):
 *       RWanNdisToTdiStatus (maps NDIS_STATUS_* to TDI_*).
 *   - sys/tdiconn.c (lines 2578-2622):
 *       RWanToTdiStatus (maps RWAN_STATUS_* to TDI_*).
 *   - sys/addr.c, sys/info.c, sys/vc.c, sys/macros.h:
 *       RWanTdiOpenAddress, RWanTdiQueryInformation, RWanAllocateVc,
 *       RWAN_SET_BIT/RWAN_RESET_BIT/RWAN_IS_BIT_SET flag helpers.
 *   - tdi/rwanatm.h, tdi/atmsp.c:
 *       ATMSP_AF_ATM (22), TDI_ADDRESS_TYPE_ATM (22), ATMSP_ATMPROTO_AAL5 (5),
 *       SOCKATM_E164 (1), SOCKATM_NSAP (2).
 *   - public/sdk/inc/tdistat.h, public/sdk/inc/ntstatus.h, public/ddk/inc/ndis.h:
 *       TDI_SUCCESS, TDI_PENDING, TDI_INVALID_CONNECTION, TDI_NO_RESOURCES,
 *       TDI_CONNECTION_RESET, TDI_CONNECTION_ABORTED, TDI_ADDR_IN_USE,
 *       TDI_BAD_ADDR, TDI_NOT_ACCEPTED, TDI_INVALID_STATE, TDI_INVALID_PARAMETER,
 *       NDIS_STATUS_SUCCESS, NDIS_STATUS_PENDING, NDIS_STATUS_FAILURE,
 *       NDIS_STATUS_RESOURCES, NDIS_STATUS_SAP_IN_USE,
 *       NDIS_STATUS_VC_NOT_ACTIVATED, NDIS_STATUS_VC_NOT_AVAILABLE.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- Freestanding byte helpers (avoid libc memcpy/memset imports) --- */

static void rw_zero(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void rw_copy(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint32_t rw_is_all_zero(const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        if (src[i] != 0u) {
            return 0u;
        }
    }
    return 1u;
}

static void write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

/* --- NT 5.1 rawwan config constants (sys/config.h) --- */

#define RWAN_INITIAL_SEND_PACKET_COUNT    100u
#define RWAN_OVERFLOW_SEND_PACKET_COUNT   1000u
#define RWAN_INITIAL_COPY_PACKET_COUNT    100u
#define RWAN_OVERFLOW_COPY_PACKET_COUNT   500u

/* --- NT 5.1 TDI Connection Object states (sys/rwandata.h) --- */

#define RWANS_CO_CREATED                  0x0000u
#define RWANS_CO_ASSOCIATED               0x0001u
#define RWANS_CO_LISTENING                0x0002u
#define RWANS_CO_OUT_CALL_INITIATED       0x0003u
#define RWANS_CO_IN_CALL_INDICATED        0x0004u
#define RWANS_CO_IN_CALL_ACCEPTING        0x0005u
#define RWANS_CO_CONNECTED                0x0006u
#define RWANS_CO_DISCON_INDICATED         0x0007u
#define RWANS_CO_DISCON_HELD              0x0008u
#define RWANS_CO_DISCON_REQUESTED         0x0009u
#define RWANS_CO_ABORTING                 0x000Au

/* --- NDIS VC flags and events (sys/rwandata.h) --- */

#define RWANF_VC_OUTGOING                 0x0001u
#define RWANF_VC_PMP                      0x0002u
#define RWANF_VC_EVT_MAKECALL_OK          0x0010u
#define RWANF_VC_EVT_MAKECALL_FAIL        0x0020u
#define RWANF_VC_EVT_INCALL               0x0040u
#define RWANF_VC_EVT_CALLCONN             0x0080u
#define RWANF_VC_EVT_INCLOSE              0x0100u
#define RWANF_VC_EVT_CLOSECOMP            0x0200u
#define RWANF_VC_NEEDS_CLOSE              0x4000u
#define RWANF_VC_CLOSING_CALL             0x8000u

/* --- Compact VC state machine states --- */

#define VC_IDLE                           0u
#define VC_SETUP_OUT                      1u
#define VC_SETUP_IN                       2u
#define VC_ACTIVE                         3u
#define VC_CLOSING                        4u
#define VC_ABORTING                       5u
#define VC_STATE_COUNT                    6u

/* --- VC state machine events --- */

#define VC_EVT_OPEN                       0u
#define VC_EVT_CONNECT                    1u
#define VC_EVT_INCOMING_CALL              2u
#define VC_EVT_ACCEPT                     3u
#define VC_EVT_CALL_CONNECTED             4u
#define VC_EVT_MAKECALL_FAIL              5u
#define VC_EVT_CLOSE_REQ                  6u
#define VC_EVT_INCOMING_CLOSE             7u
#define VC_EVT_CLOSE_COMPLETE             8u
#define VC_EVT_ABORT                      9u
#define VC_EVT_RESET                      10u
#define VC_EVT_COUNT                      11u

/* --- NT 5.1 RWAN_STATUS codes (sys/rwanpub.h) --- */

#define RWAN_STATUS_SUCCESS               0x00000000u
#define RWAN_STATUS_BAD_ADDRESS           0x00000001u
#define RWAN_STATUS_NULL_ADDRESS          0x00000002u
#define RWAN_STATUS_WILDCARD_ADDRESS      0x00000003u
#define RWAN_STATUS_BAD_PARAMETER         0x00000010u
#define RWAN_STATUS_MISSING_PARAMETER     0x00000020u
#define RWAN_STATUS_RESOURCES             0x00000040u
#define RWAN_STATUS_PENDING               0x00000103u
#define RWAN_STATUS_FAILURE               0xC0000001u

/* --- NT 5.1 TDI_STATUS / NTSTATUS codes (public/sdk/inc/tdistat.h, ntstatus.h) --- */

#define TDI_SUCCESS                       0x00000000u
#define TDI_PENDING                       0x00000103u
#define TDI_INVALID_PARAMETER             0xC000000Du
#define TDI_NO_RESOURCES                  0xC000009Au
#define TDI_INVALID_STATE                 0xC0000184u
#define TDI_BAD_ADDR                      0xC0000207u
#define TDI_ADDR_IN_USE                   0xC000020Au
#define TDI_CONNECTION_RESET              0xC000020Du
#define TDI_NOT_ACCEPTED                  0xC000021Bu
#define TDI_INVALID_CONNECTION            0xC000023Au
#define TDI_CONNECTION_ABORTED            0xC0000241u

/* --- NT 5.1 NDIS_STATUS codes (public/ddk/inc/ndis.h) --- */

#define NDIS_STATUS_SUCCESS               0x00000000u
#define NDIS_STATUS_PENDING               0x00000103u
#define NDIS_STATUS_FAILURE               0xC0000001u
#define NDIS_STATUS_INVALID_DATA          0xC000000Du
#define NDIS_STATUS_RESOURCES             0xC000009Au
#define NDIS_STATUS_RESET_IN_PROGRESS     0xC001000Du
#define NDIS_STATUS_CLOSING               0xC001000Eu
#define NDIS_STATUS_NOT_ACCEPTED          0xC0010003u
#define NDIS_STATUS_SAP_IN_USE            0xC0010021u
#define NDIS_STATUS_VC_NOT_ACTIVATED      0xC0010023u
#define NDIS_STATUS_VC_NOT_AVAILABLE      0xC0010025u
#define NDIS_STATUS_INVALID_ADDRESS       0xC0010020u

/* --- ATM address constants (tdi/rwanatm.h, ATM Forum UNI 3.1/4.0) --- */

#define ATMSP_AF_ATM                      22u
#define TDI_ADDRESS_TYPE_ATM              ATMSP_AF_ATM
#define ATMSP_ATMPROTO_AAL5               5u
#define ATMSP_SOCK_TYPE                   1u

#define SOCKATM_E164                      1u
#define SOCKATM_NSAP                      2u

/* NDIS ATM_ADDRESS_TYPE values (ndis.h / atm.h) */
#define ATM_NSAP                          0u
#define ATM_E164                          1u

#define ATM_NSAP_ADDR_LEN                 20u
#define ATM_ESI_OFFSET                    13u
#define ATM_ESI_LEN                       6u
#define ATM_SEL_OFFSET                    19u

#define ATM_AFI_DCC                       0x39u
#define ATM_AFI_ICD                       0x47u
#define ATM_AFI_E164                      0x45u

/* Parsed NSAP output layout: 8 x uint32_t = 32 bytes (or raw byte slices) */
#define NSAP_INFO_BYTES                   40u

/* --- Static scratch buffer for JS/WASM callers --- */

#define RAWWAN_SCRATCH_SIZE               1024u
static uint8_t g_scratch[RAWWAN_SCRATCH_SIZE];

WASM_EXPORT uint32_t rawwan_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t rawwan_scratch_size(void) {
    return RAWWAN_SCRATCH_SIZE;
}

/* --- Config constant query helper (sys/config.h) --- */

WASM_EXPORT uint32_t rawwan_get_config(uint32_t kind) {
    switch (kind) {
        case 0u: return RWAN_INITIAL_SEND_PACKET_COUNT;
        case 1u: return RWAN_OVERFLOW_SEND_PACKET_COUNT;
        case 2u: return RWAN_INITIAL_COPY_PACKET_COUNT;
        case 3u: return RWAN_OVERFLOW_COPY_PACKET_COUNT;
        case 4u: return ATMSP_AF_ATM;
        case 5u: return ATMSP_ATMPROTO_AAL5;
        default: return 0u;
    }
}

/* --- VC State Machine --- */

/*
 * Returns the next VC state for (current_state, event), or 0xFFFFFFFFu
 * if the transition is invalid.
 */
WASM_EXPORT uint32_t rawwan_vc_transition(uint32_t state, uint32_t event) {
    if (state >= VC_STATE_COUNT || event >= VC_EVT_COUNT) {
        return 0xFFFFFFFFu;
    }

    switch (state) {
        case VC_IDLE:
            switch (event) {
                case VC_EVT_OPEN:          return VC_IDLE;
                case VC_EVT_CONNECT:       return VC_SETUP_OUT;
                case VC_EVT_INCOMING_CALL: return VC_SETUP_IN;
                case VC_EVT_ABORT:         return VC_ABORTING;
                case VC_EVT_RESET:         return VC_IDLE;
                default:                   return 0xFFFFFFFFu;
            }

        case VC_SETUP_OUT:
            switch (event) {
                case VC_EVT_CALL_CONNECTED: return VC_ACTIVE;
                case VC_EVT_MAKECALL_FAIL:  return VC_ABORTING;
                case VC_EVT_CLOSE_REQ:      return VC_CLOSING;
                case VC_EVT_INCOMING_CLOSE: return VC_CLOSING;
                case VC_EVT_ABORT:          return VC_ABORTING;
                default:                    return 0xFFFFFFFFu;
            }

        case VC_SETUP_IN:
            switch (event) {
                case VC_EVT_ACCEPT:         return VC_SETUP_IN;
                case VC_EVT_CALL_CONNECTED: return VC_ACTIVE;
                case VC_EVT_CLOSE_REQ:      return VC_CLOSING;
                case VC_EVT_INCOMING_CLOSE: return VC_CLOSING;
                case VC_EVT_ABORT:          return VC_ABORTING;
                default:                    return 0xFFFFFFFFu;
            }

        case VC_ACTIVE:
            switch (event) {
                case VC_EVT_CLOSE_REQ:      return VC_CLOSING;
                case VC_EVT_INCOMING_CLOSE: return VC_CLOSING;
                case VC_EVT_ABORT:          return VC_ABORTING;
                default:                    return 0xFFFFFFFFu;
            }

        case VC_CLOSING:
            switch (event) {
                case VC_EVT_CLOSE_COMPLETE: return VC_IDLE;
                case VC_EVT_INCOMING_CLOSE: return VC_CLOSING;
                case VC_EVT_ABORT:          return VC_ABORTING;
                default:                    return 0xFFFFFFFFu;
            }

        case VC_ABORTING:
            switch (event) {
                case VC_EVT_CLOSE_COMPLETE: return VC_IDLE;
                case VC_EVT_RESET:          return VC_IDLE;
                default:                    return 0xFFFFFFFFu;
            }

        default:
            return 0xFFFFFFFFu;
    }
}

WASM_EXPORT uint32_t rawwan_vc_can_transition(uint32_t state, uint32_t event) {
    return (rawwan_vc_transition(state, event) != 0xFFFFFFFFu) ? 1u : 0u;
}

/*
 * Map compact VC state to the closest NT 5.1 RWANS_CO_* state (sys/rwandata.h).
 */
WASM_EXPORT uint32_t rawwan_vc_to_co_state(uint32_t vc_state, uint32_t is_outgoing) {
    switch (vc_state) {
        case VC_IDLE:      return RWANS_CO_ASSOCIATED;
        case VC_SETUP_OUT: return RWANS_CO_OUT_CALL_INITIATED;
        case VC_SETUP_IN:  return is_outgoing ? RWANS_CO_IN_CALL_ACCEPTING : RWANS_CO_IN_CALL_INDICATED;
        case VC_ACTIVE:    return RWANS_CO_CONNECTED;
        case VC_CLOSING:   return RWANS_CO_DISCON_REQUESTED;
        case VC_ABORTING:  return RWANS_CO_ABORTING;
        default:           return RWANS_CO_CREATED;
    }
}

/*
 * Map VC state machine event to NT 5.1 RWANF_VC_EVT_* flag bit (sys/rwandata.h).
 */
WASM_EXPORT uint32_t rawwan_vc_event_flag(uint32_t event) {
    switch (event) {
        case VC_EVT_CALL_CONNECTED: return RWANF_VC_EVT_CALLCONN;
        case VC_EVT_MAKECALL_FAIL:  return RWANF_VC_EVT_MAKECALL_FAIL;
        case VC_EVT_INCOMING_CALL:  return RWANF_VC_EVT_INCALL;
        case VC_EVT_INCOMING_CLOSE: return RWANF_VC_EVT_INCLOSE;
        case VC_EVT_CLOSE_COMPLETE: return RWANF_VC_EVT_CLOSECOMP;
        case VC_EVT_CLOSE_REQ:      return RWANF_VC_CLOSING_CALL;
        default:                    return 0u;
    }
}

/* --- ATM 20-byte NSAP validator and field extractor --- */

/*
 * Returns 1 if the 20-byte NSAP address has a valid AFI (DCC=0x39, ICD=0x47,
 * E.164=0x45) and is not all-zero. Returns 0 otherwise.
 */
WASM_EXPORT uint32_t rawwan_nsap_validate(uint32_t addr_ptr, uint32_t addr_len) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)addr_ptr;
    uint8_t afi;

    if (addr_ptr == 0u || addr_len != ATM_NSAP_ADDR_LEN) {
        return 0u;
    }
    if (rw_is_all_zero(p, ATM_NSAP_ADDR_LEN)) {
        return 0u;
    }
    afi = p[0];
    if (afi == ATM_AFI_DCC || afi == ATM_AFI_ICD || afi == ATM_AFI_E164) {
        return 1u;
    }
    return 0u;
}

/*
 * Returns the AFI byte (0x39 DCC, 0x47 ICD, 0x45 E.164), or 0xFFFFFFFFu on error.
 */
WASM_EXPORT uint32_t rawwan_nsap_get_afi(uint32_t addr_ptr, uint32_t addr_len) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)addr_ptr;
    if (!rawwan_nsap_validate(addr_ptr, addr_len)) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)p[0];
}

/*
 * Extracts fields from a 20-byte ATM NSAP address into out_ptr (40 bytes):
 *   out[0..3]   (u32): afi (0x39, 0x47, or 0x45)
 *   out[4..7]   (u32): idi_offset (always 1)
 *   out[8..11]  (u32): idi_len (2 for DCC/ICD, 8 for E.164)
 *   out[12..15] (u32): dsp_offset (3 for DCC/ICD, 9 for E.164)
 *   out[16..19] (u32): dsp_len (10 for DCC/ICD, 4 for E.164)
 *   out[20..23] (u32): esi_offset (13)
 *   out[24..27] (u32): esi_len (6)
 *   out[28..31] (u32): sel (byte 19)
 *   out[32..37] (6B) : ESI bytes copied directly
 *   out[38]     (1B) : SEL byte
 *   out[39]     (1B) : 0 (padding)
 *
 * Returns 1 on success, 0 on invalid NSAP or output buffer too small.
 */
WASM_EXPORT uint32_t rawwan_nsap_extract(uint32_t addr_ptr, uint32_t addr_len,
                                         uint32_t out_ptr, uint32_t out_len) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)addr_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint8_t afi;
    uint32_t idi_len;
    uint32_t dsp_offset;
    uint32_t dsp_len;

    if (out_ptr == 0u || out_len < NSAP_INFO_BYTES) {
        return 0u;
    }
    if (!rawwan_nsap_validate(addr_ptr, addr_len)) {
        return 0u;
    }

    afi = p[0];
    if (afi == ATM_AFI_E164) {
        idi_len = 8u;
        dsp_offset = 9u;
        dsp_len = 4u;
    } else {
        /* DCC (0x39) and ICD (0x47) use 2-byte IDI + 10-byte HO-DSP */
        idi_len = 2u;
        dsp_offset = 3u;
        dsp_len = 10u;
    }

    rw_zero(out, NSAP_INFO_BYTES);
    write_le32(out + 0u, (uint32_t)afi);
    write_le32(out + 4u, 1u);
    write_le32(out + 8u, idi_len);
    write_le32(out + 12u, dsp_offset);
    write_le32(out + 16u, dsp_len);
    write_le32(out + 20u, ATM_ESI_OFFSET);
    write_le32(out + 24u, ATM_ESI_LEN);
    write_le32(out + 28u, (uint32_t)p[ATM_SEL_OFFSET]);
    rw_copy(out + 32u, p + ATM_ESI_OFFSET, ATM_ESI_LEN);
    out[38u] = p[ATM_SEL_OFFSET];
    out[39u] = 0u;
    return 1u;
}

/*
 * Copies the 6-byte ESI field (bytes 13..18) into out_ptr. Returns 6 or 0.
 */
WASM_EXPORT uint32_t rawwan_nsap_get_esi(uint32_t addr_ptr, uint32_t addr_len,
                                         uint32_t out_ptr, uint32_t out_len) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)addr_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (out_ptr == 0u || out_len < ATM_ESI_LEN) {
        return 0u;
    }
    if (!rawwan_nsap_validate(addr_ptr, addr_len)) {
        return 0u;
    }
    rw_copy(out, p + ATM_ESI_OFFSET, ATM_ESI_LEN);
    return ATM_ESI_LEN;
}

/*
 * Returns the 1-byte SEL field (byte 19), or 0xFFFFFFFFu on invalid NSAP.
 */
WASM_EXPORT uint32_t rawwan_nsap_get_sel(uint32_t addr_ptr, uint32_t addr_len) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)addr_ptr;
    if (!rawwan_nsap_validate(addr_ptr, addr_len)) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)p[ATM_SEL_OFFSET];
}

/* --- TDI <-> NDIS status & address type mapping (utils.c, tdiconn.c, atmsp.c) --- */

/*
 * Maps NDIS_STATUS_* to TDI_STATUS (matching RWanNdisToTdiStatus in sys/utils.c,
 * extended with pending, invalid data/connection, reset, and abort mappings).
 */
WASM_EXPORT uint32_t rawwan_ndis_to_tdi_status(uint32_t ndis_status) {
    switch (ndis_status) {
        case NDIS_STATUS_SUCCESS:
            return TDI_SUCCESS;
        case NDIS_STATUS_PENDING:
            return TDI_PENDING;
        case NDIS_STATUS_RESOURCES:
        case NDIS_STATUS_VC_NOT_ACTIVATED:
        case NDIS_STATUS_VC_NOT_AVAILABLE:
            return TDI_NO_RESOURCES;
        case NDIS_STATUS_SAP_IN_USE:
            return TDI_ADDR_IN_USE;
        case NDIS_STATUS_INVALID_ADDRESS:
            return TDI_BAD_ADDR;
        case NDIS_STATUS_RESET_IN_PROGRESS:
            return TDI_CONNECTION_RESET;
        case NDIS_STATUS_CLOSING:
            return TDI_CONNECTION_ABORTED;
        case NDIS_STATUS_INVALID_DATA:
            return TDI_INVALID_PARAMETER;
        case TDI_INVALID_CONNECTION:
            return TDI_INVALID_CONNECTION;
        case TDI_CONNECTION_RESET:
            return TDI_CONNECTION_RESET;
        case TDI_CONNECTION_ABORTED:
            return TDI_CONNECTION_ABORTED;
        default:
            return TDI_NOT_ACCEPTED;
    }
}

/*
 * Reverse map TDI_STATUS -> NDIS_STATUS.
 */
WASM_EXPORT uint32_t rawwan_tdi_to_ndis_status(uint32_t tdi_status) {
    switch (tdi_status) {
        case TDI_SUCCESS:
            return NDIS_STATUS_SUCCESS;
        case TDI_PENDING:
            return NDIS_STATUS_PENDING;
        case TDI_NO_RESOURCES:
            return NDIS_STATUS_RESOURCES;
        case TDI_ADDR_IN_USE:
            return NDIS_STATUS_SAP_IN_USE;
        case TDI_BAD_ADDR:
            return NDIS_STATUS_INVALID_ADDRESS;
        case TDI_CONNECTION_RESET:
            return NDIS_STATUS_RESET_IN_PROGRESS;
        case TDI_CONNECTION_ABORTED:
            return NDIS_STATUS_CLOSING;
        case TDI_INVALID_CONNECTION:
            return NDIS_STATUS_VC_NOT_ACTIVATED;
        case TDI_INVALID_PARAMETER:
            return NDIS_STATUS_INVALID_DATA;
        case TDI_NOT_ACCEPTED:
            return NDIS_STATUS_NOT_ACCEPTED;
        default:
            return NDIS_STATUS_FAILURE;
    }
}

/*
 * Matches RWanToTdiStatus in sys/tdiconn.c:2578-2622.
 */
WASM_EXPORT uint32_t rawwan_rwan_to_tdi_status(uint32_t rwan_status) {
    switch (rwan_status) {
        case RWAN_STATUS_SUCCESS:
            return TDI_SUCCESS;
        case RWAN_STATUS_PENDING:
            return TDI_PENDING;
        case RWAN_STATUS_BAD_ADDRESS:
            return TDI_BAD_ADDR;
        case RWAN_STATUS_BAD_PARAMETER:
        case RWAN_STATUS_MISSING_PARAMETER:
            return TDI_INVALID_PARAMETER;
        case RWAN_STATUS_RESOURCES:
            return TDI_NO_RESOURCES;
        case RWAN_STATUS_FAILURE:
        default:
            return TDI_INVALID_STATE;
    }
}

/*
 * Address type conversion matching tdi/atmsp.c:1042-1043, 1467-1468, 1932-1938.
 * Returns 0xFFFFFFFFu on unknown type.
 */
WASM_EXPORT uint32_t rawwan_addr_type_sock_to_ndis(uint32_t sock_type) {
    if (sock_type == SOCKATM_E164) {
        return ATM_E164;
    }
    if (sock_type == SOCKATM_NSAP) {
        return ATM_NSAP;
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t rawwan_addr_type_ndis_to_sock(uint32_t ndis_type) {
    if (ndis_type == ATM_E164) {
        return SOCKATM_E164;
    }
    if (ndis_type == ATM_NSAP) {
        return SOCKATM_NSAP;
    }
    return 0xFFFFFFFFu;
}

/* --- 16-slot VC / SAP Connection Table (inspired by RWAN_GLOBALS.pConnTable) --- */

#define RAWWAN_MAX_VCS                    16u

typedef struct {
    uint8_t  in_use;
    uint8_t  vc_state;
    uint8_t  is_outgoing;
    uint8_t  sap_registered;
    uint32_t refcount;
    uint32_t conn_instance;
    uint32_t flags;
    uint32_t vpi;
    uint32_t vci;
    uint32_t max_send_size;
    uint8_t  remote_nsap[ATM_NSAP_ADDR_LEN];
    uint8_t  local_nsap[ATM_NSAP_ADDR_LEN];
} RwanVcSlot;

static RwanVcSlot g_vc_table[RAWWAN_MAX_VCS];
static uint32_t g_next_conn_instance = 1u;

static void rw_clear_slot(RwanVcSlot *s) {
    rw_zero((uint8_t *)s, (uint32_t)sizeof(RwanVcSlot));
}

WASM_EXPORT void rawwan_table_reset(void) {
    uint32_t i;
    for (i = 0u; i < RAWWAN_MAX_VCS; i++) {
        rw_clear_slot(&g_vc_table[i]);
    }
    g_next_conn_instance = 1u;
}

WASM_EXPORT uint32_t rawwan_vc_capacity(void) {
    return RAWWAN_MAX_VCS;
}

WASM_EXPORT uint32_t rawwan_vc_active_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < RAWWAN_MAX_VCS; i++) {
        if (g_vc_table[i].in_use) {
            count++;
        }
    }
    return count;
}

/*
 * Opens a VC slot in VC_IDLE with refcount = 1.
 * Returns slot handle (0..15) or 0xFFFFFFFFu when full.
 */
WASM_EXPORT uint32_t rawwan_vc_open(uint32_t vpi, uint32_t vci,
                                    uint32_t max_send_size, uint32_t sap_flag) {
    uint32_t i;
    for (i = 0u; i < RAWWAN_MAX_VCS; i++) {
        if (!g_vc_table[i].in_use) {
            RwanVcSlot *s = &g_vc_table[i];
            rw_clear_slot(s);
            s->in_use = 1u;
            s->vc_state = (uint8_t)VC_IDLE;
            s->is_outgoing = 0u;
            s->sap_registered = (sap_flag != 0u) ? 1u : 0u;
            s->refcount = 1u;
            s->conn_instance = g_next_conn_instance++;
            if (g_next_conn_instance == 0u) {
                g_next_conn_instance = 1u;
            }
            s->flags = 0u;
            s->vpi = vpi;
            s->vci = vci;
            s->max_send_size = (max_send_size != 0u) ? max_send_size : 9188u;
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

/*
 * Initiates an outgoing call (VC_IDLE -> VC_SETUP_OUT).
 * Validates remote_nsap if addr_ptr != 0. Returns TDI_STATUS.
 */
WASM_EXPORT uint32_t rawwan_vc_connect(uint32_t slot, uint32_t addr_ptr, uint32_t addr_len) {
    RwanVcSlot *s;
    uint32_t next;

    if (slot >= RAWWAN_MAX_VCS || !g_vc_table[slot].in_use) {
        return TDI_INVALID_CONNECTION;
    }
    if (addr_ptr != 0u) {
        if (!rawwan_nsap_validate(addr_ptr, addr_len)) {
            return TDI_BAD_ADDR;
        }
    }
    s = &g_vc_table[slot];
    next = rawwan_vc_transition((uint32_t)s->vc_state, VC_EVT_CONNECT);
    if (next == 0xFFFFFFFFu) {
        return TDI_INVALID_STATE;
    }
    if (addr_ptr != 0u) {
        rw_copy(s->remote_nsap, (const uint8_t *)(uintptr_t)addr_ptr, ATM_NSAP_ADDR_LEN);
    }
    s->vc_state = (uint8_t)next;
    s->is_outgoing = 1u;
    s->flags |= RWANF_VC_OUTGOING;
    s->refcount++;
    return TDI_PENDING;
}

/*
 * Records an incoming call indication (VC_IDLE -> VC_SETUP_IN).
 * Returns TDI_STATUS.
 */
WASM_EXPORT uint32_t rawwan_vc_incoming_call(uint32_t slot, uint32_t addr_ptr, uint32_t addr_len) {
    RwanVcSlot *s;
    uint32_t next;

    if (slot >= RAWWAN_MAX_VCS || !g_vc_table[slot].in_use) {
        return TDI_INVALID_CONNECTION;
    }
    if (addr_ptr != 0u && !rawwan_nsap_validate(addr_ptr, addr_len)) {
        return TDI_BAD_ADDR;
    }
    s = &g_vc_table[slot];
    next = rawwan_vc_transition((uint32_t)s->vc_state, VC_EVT_INCOMING_CALL);
    if (next == 0xFFFFFFFFu) {
        return TDI_INVALID_STATE;
    }
    if (addr_ptr != 0u) {
        rw_copy(s->remote_nsap, (const uint8_t *)(uintptr_t)addr_ptr, ATM_NSAP_ADDR_LEN);
    }
    s->vc_state = (uint8_t)next;
    s->is_outgoing = 0u;
    s->flags |= RWANF_VC_EVT_INCALL;
    return TDI_SUCCESS;
}

/*
 * Completes an outgoing or incoming call setup (VC_SETUP_OUT/VC_SETUP_IN -> VC_ACTIVE).
 * Returns TDI_STATUS.
 */
WASM_EXPORT uint32_t rawwan_vc_accept(uint32_t slot) {
    RwanVcSlot *s;
    uint32_t next;

    if (slot >= RAWWAN_MAX_VCS || !g_vc_table[slot].in_use) {
        return TDI_INVALID_CONNECTION;
    }
    s = &g_vc_table[slot];
    next = rawwan_vc_transition((uint32_t)s->vc_state, VC_EVT_CALL_CONNECTED);
    if (next == 0xFFFFFFFFu) {
        return TDI_INVALID_STATE;
    }
    s->vc_state = (uint8_t)next;
    s->flags |= RWANF_VC_EVT_CALLCONN;
    return TDI_SUCCESS;
}

/*
 * Requests VC close:
 *   - From VC_IDLE: immediately releases the slot if refcount drops to 0.
 *   - From VC_SETUP_OUT/VC_SETUP_IN/VC_ACTIVE: transitions to VC_CLOSING.
 *   - From VC_CLOSING/VC_ABORTING: completes close and frees the slot.
 * Returns TDI_STATUS.
 */
WASM_EXPORT uint32_t rawwan_vc_close(uint32_t slot) {
    RwanVcSlot *s;
    uint32_t cur;

    if (slot >= RAWWAN_MAX_VCS || !g_vc_table[slot].in_use) {
        return TDI_INVALID_CONNECTION;
    }
    s = &g_vc_table[slot];
    cur = (uint32_t)s->vc_state;

    if (cur == VC_IDLE) {
        if (s->refcount > 0u) {
            s->refcount--;
        }
        if (s->refcount == 0u) {
            rw_clear_slot(s);
        }
        return TDI_SUCCESS;
    }

    if (cur == VC_SETUP_OUT || cur == VC_SETUP_IN || cur == VC_ACTIVE) {
        s->vc_state = (uint8_t)VC_CLOSING;
        s->flags |= RWANF_VC_CLOSING_CALL;
        if (s->refcount > 1u) {
            s->refcount--;
        }
        return TDI_PENDING;
    }

    if (cur == VC_CLOSING || cur == VC_ABORTING) {
        s->flags |= RWANF_VC_EVT_CLOSECOMP;
        s->vc_state = (uint8_t)VC_IDLE;
        rw_clear_slot(s);
        return TDI_SUCCESS;
    }

    return TDI_INVALID_STATE;
}

/*
 * Forces a VC into VC_ABORTING state. Returns TDI_STATUS.
 */
WASM_EXPORT uint32_t rawwan_vc_abort(uint32_t slot) {
    RwanVcSlot *s;
    if (slot >= RAWWAN_MAX_VCS || !g_vc_table[slot].in_use) {
        return TDI_INVALID_CONNECTION;
    }
    s = &g_vc_table[slot];
    s->vc_state = (uint8_t)VC_ABORTING;
    s->flags |= RWANF_VC_NEEDS_CLOSE;
    return TDI_CONNECTION_ABORTED;
}

/*
 * Increments/decrements refcount on an open VC slot.
 * Decrementing to 0 frees the slot. Returns new refcount, or 0xFFFFFFFFu on invalid slot.
 */
WASM_EXPORT uint32_t rawwan_vc_addref(uint32_t slot) {
    if (slot >= RAWWAN_MAX_VCS || !g_vc_table[slot].in_use) {
        return 0xFFFFFFFFu;
    }
    g_vc_table[slot].refcount++;
    return g_vc_table[slot].refcount;
}

WASM_EXPORT uint32_t rawwan_vc_release(uint32_t slot) {
    RwanVcSlot *s;
    if (slot >= RAWWAN_MAX_VCS || !g_vc_table[slot].in_use) {
        return 0xFFFFFFFFu;
    }
    s = &g_vc_table[slot];
    if (s->refcount > 0u) {
        s->refcount--;
    }
    if (s->refcount == 0u) {
        rw_clear_slot(s);
        return 0u;
    }
    return s->refcount;
}

/* --- Query helpers --- */

WASM_EXPORT uint32_t rawwan_vc_get_state(uint32_t slot) {
    if (slot >= RAWWAN_MAX_VCS || !g_vc_table[slot].in_use) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)g_vc_table[slot].vc_state;
}

WASM_EXPORT uint32_t rawwan_vc_get_refcount(uint32_t slot) {
    if (slot >= RAWWAN_MAX_VCS || !g_vc_table[slot].in_use) {
        return 0u;
    }
    return g_vc_table[slot].refcount;
}

WASM_EXPORT uint32_t rawwan_vc_get_flags(uint32_t slot) {
    if (slot >= RAWWAN_MAX_VCS || !g_vc_table[slot].in_use) {
        return 0u;
    }
    return g_vc_table[slot].flags;
}

WASM_EXPORT uint32_t rawwan_vc_get_conn_instance(uint32_t slot) {
    if (slot >= RAWWAN_MAX_VCS || !g_vc_table[slot].in_use) {
        return 0u;
    }
    return g_vc_table[slot].conn_instance;
}

WASM_EXPORT uint32_t rawwan_vc_get_max_send_size(uint32_t slot) {
    if (slot >= RAWWAN_MAX_VCS || !g_vc_table[slot].in_use) {
        return 0u;
    }
    return g_vc_table[slot].max_send_size;
}

WASM_EXPORT uint32_t rawwan_vc_get_vpi_vci(uint32_t slot) {
    if (slot >= RAWWAN_MAX_VCS || !g_vc_table[slot].in_use) {
        return 0xFFFFFFFFu;
    }
    return ((g_vc_table[slot].vpi & 0xFFFFu) << 16) | (g_vc_table[slot].vci & 0xFFFFu);
}

WASM_EXPORT uint32_t rawwan_vc_is_sap(uint32_t slot) {
    if (slot >= RAWWAN_MAX_VCS || !g_vc_table[slot].in_use) {
        return 0u;
    }
    return (uint32_t)g_vc_table[slot].sap_registered;
}
