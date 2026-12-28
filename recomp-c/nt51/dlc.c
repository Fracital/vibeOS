/*
 * NT 5.1 (Windows XP SP1) DLC (Data Link Control) Driver (dlc.sys /
 * net/dlc/driver) IEEE 802.2 LLC header & SNAP codec, LLC link station
 * finite state machine, station ID / SAP packing & validation, fixed-size
 * buffer pool free-list allocator, and DLC_STATUS_* / LLC_STATUS_* error
 * classifier ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - net/dlc/driver/llcdef.h:
 *       LLC_SSAP_RESPONSE (0x01), LLC_DSAP_GROUP (0x01), LLC_SSAP_GLOBAL (0xFF),
 *       LLC_SSAP_NULL (0x00), LLC_DSAP_MASK (0xFE), LLC_SSAP_MASK (0xFE),
 *       LLC_RR (0x01), LLC_RNR (0x05), LLC_REJ (0x09),
 *       LLC_SABME (0x6F), LLC_DISC (0x43), LLC_UA (0x63), LLC_DM (0x0F),
 *       LLC_FRMR (0x87), LLC_UI (0x03), LLC_XID (0xAF), LLC_TEST (0xE3),
 *       LLC_U_POLL_FINAL (0x10), LLC_I_S_POLL_FINAL (0x01),
 *       enum eLanLlcState (LINK_CLOSED=0..FRMR_RECEIVED=20),
 *       enum eLanLlcInput (DISC0=0..T2_Expired=43),
 *       CONFIRM_CONNECT / CONFIRM_DISCONNECT / CONFIRM_CONNECT_FAILED,
 *       enum _DLC_CMD_TOKENS.
 *   - net/dlc/driver/dlcdef.h:
 *       MAX_SAP_STATIONS (128), MAX_LINK_STATIONS (255),
 *       GROUP_SAP_BIT (0x0100), DLC_BUFFER_SEGMENTS (5),
 *       DLC_STATION_MASK_SPECIFIC / SAP / ALL,
 *       NDIS_RING_STATUS_TO_DLC_RING_STATUS / DLC_RING_STATUS_TO_NDIS_RING_STATUS.
 *   - net/dlc/driver/dlcopen.c:
 *       StationId packing ((SapValue << 8) | LinkIndex+1),
 *       group SAP bit (0x0100), individual SAP low-bit clearing (& 0xFE),
 *       SapIndex == 0 || SapIndex >= MAX_SAP_STATIONS rejection.
 *   - net/dlc/driver/dlcbuf.c:
 *       Fixed binary segment sizes (256, 512, 1024, 2048, 4096) and
 *       pool allocation / release / free-space tracking concepts.
 *   - net/dlc/driver/llcsm.c & net/dlc/driver/llclink.c:
 *       IEEE 802.2 Class II link station state transitions and actions.
 *   - net/dlc/driver/llcapi.h & public/sdk/inc/dlcapi.h:
 *       DLC_STATUS_ERROR_BASE (0x6000) and LLC_STATUS_* / DLC_STATUS_* codes.
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported parameters use uint8_t/uint32_t to avoid signext i8 ABI issues.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- IEEE 802.2 LLC constants (net/dlc/driver/llcdef.h) ---- */

#define LLC_SSAP_RESPONSE       0x01U
#define LLC_DSAP_GROUP          0x01U
#define LLC_SSAP_GLOBAL         0xFFU
#define LLC_SSAP_NULL           0x00U
#define LLC_SSAP_MASK           0xFEU
#define LLC_DSAP_MASK           0xFEU

#define LLC_SNAP_SAP            0xAAU

#define LLC_RR                  0x01U
#define LLC_RNR                 0x05U
#define LLC_REJ                 0x09U

#define LLC_SABME               0x6FU
#define LLC_DISC                0x43U
#define LLC_UA                  0x63U
#define LLC_DM                  0x0FU
#define LLC_FRMR                0x87U
#define LLC_UI                  0x03U
#define LLC_XID                 0xAFU
#define LLC_TEST                0xE3U

#define LLC_S_U_TYPE_MASK       0x03U
#define LLC_I_TYPE              0x00U
#define LLC_S_TYPE              0x01U
#define LLC_U_TYPE              0x03U

#define LLC_NOT_I_FRAME         0x01U
#define LLC_U_POLL_FINAL        0x10U
#define LLC_I_S_POLL_FINAL      0x01U

#define LLC_U_HDR_LEN           3U
#define LLC_IS_HDR_LEN          4U
#define LLC_SNAP_HDR_LEN        8U

/* ---- DLC command tokens / confirmations (net/dlc/driver/llcdef.h) ---- */

#define CONFIRM_CONNECT         0x0008U
#define CONFIRM_DISCONNECT      0x0004U
#define CONFIRM_CONNECT_FAILED  0x0002U

#define DLC_TOKEN_RESPONSE      0x00U
#define DLC_TOKEN_COMMAND       0x02U
#define DLC_REJ_TOKEN           0x04U
#define DLC_RNR_TOKEN           0x08U
#define DLC_RR_TOKEN            0x0CU
#define DLC_DISC_TOKEN          (0x10U | DLC_TOKEN_COMMAND)
#define DLC_DM_TOKEN            0x14U
#define DLC_FRMR_TOKEN          0x18U
#define DLC_SABME_TOKEN         (0x1CU | DLC_TOKEN_COMMAND)
#define DLC_UA_TOKEN            0x20U

/* ---- Station / SAP constants (net/dlc/driver/dlcdef.h) ---- */

#define MAX_SAP_STATIONS        128U
#define MAX_LINK_STATIONS       255U
#define GROUP_SAP_BIT           0x0100U
#define DLC_IGNORE_STATION_ID   0x00FFU
#define DLC_STATION_MASK_SPEC   0xFFFFU
#define DLC_STATION_MASK_SAP    0xFF00U
#define DLC_BUFFER_SEGMENTS     5U

/* ---- DLC_STATUS_* codes (net/dlc/driver/llcapi.h) ---- */

#define DLC_STATUS_SUCCESS                          0x0000U
#define DLC_STATUS_ERROR_BASE                       0x6000U
#define DLC_STATUS_INVALID_COMMAND                  (DLC_STATUS_ERROR_BASE + 0x01U)
#define DLC_STATUS_DUPLICATE_COMMAND                (DLC_STATUS_ERROR_BASE + 0x02U)
#define DLC_STATUS_ADAPTER_OPEN                     (DLC_STATUS_ERROR_BASE + 0x03U)
#define DLC_STATUS_ADAPTER_CLOSED                   (DLC_STATUS_ERROR_BASE + 0x04U)
#define DLC_STATUS_PARAMETER_MISSING                (DLC_STATUS_ERROR_BASE + 0x05U)
#define DLC_STATUS_INVALID_OPTION                   (DLC_STATUS_ERROR_BASE + 0x06U)
#define DLC_STATUS_COMMAND_CANCELLED_FAILURE        (DLC_STATUS_ERROR_BASE + 0x07U)
#define DLC_STATUS_CANCELLED_BY_USER                (DLC_STATUS_ERROR_BASE + 0x0AU)
#define DLC_STATUS_SUCCESS_NOT_OPEN                 (DLC_STATUS_ERROR_BASE + 0x0CU)
#define DLC_STATUS_TIMER_ERROR                      (DLC_STATUS_ERROR_BASE + 0x11U)
#define DLC_STATUS_NO_MEMORY                        (DLC_STATUS_ERROR_BASE + 0x12U)
#define DLC_STATUS_LOST_LOG_DATA                    (DLC_STATUS_ERROR_BASE + 0x15U)
#define DLC_STATUS_BUFFER_SIZE_EXCEEDED             (DLC_STATUS_ERROR_BASE + 0x16U)
#define DLC_STATUS_INVALID_BUFFER_LENGTH            (DLC_STATUS_ERROR_BASE + 0x18U)
#define DLC_STATUS_INADEQUATE_BUFFERS               (DLC_STATUS_ERROR_BASE + 0x19U)
#define DLC_STATUS_USER_LENGTH_TOO_LARGE            (DLC_STATUS_ERROR_BASE + 0x1AU)
#define DLC_STATUS_INVALID_CCB_POINTER              (DLC_STATUS_ERROR_BASE + 0x1BU)
#define DLC_STATUS_INVALID_POINTER                  (DLC_STATUS_ERROR_BASE + 0x1CU)
#define DLC_STATUS_INVALID_ADAPTER                  (DLC_STATUS_ERROR_BASE + 0x1DU)
#define DLC_STATUS_INVALID_FUNCTIONAL_ADDRESS       (DLC_STATUS_ERROR_BASE + 0x1EU)
#define DLC_STATUS_LOST_DATA_NO_BUFFERS             (DLC_STATUS_ERROR_BASE + 0x20U)
#define DLC_STATUS_LOST_DATA_INADEQUATE_SPACE       (DLC_STATUS_ERROR_BASE + 0x21U)
#define DLC_STATUS_TRANSMIT_ERROR_FS                (DLC_STATUS_ERROR_BASE + 0x22U)
#define DLC_STATUS_TRANSMIT_ERROR                   (DLC_STATUS_ERROR_BASE + 0x23U)
#define DLC_STATUS_UNAUTHORIZED_MAC                 (DLC_STATUS_ERROR_BASE + 0x24U)
#define DLC_STATUS_LINK_NOT_TRANSMITTING            (DLC_STATUS_ERROR_BASE + 0x27U)
#define DLC_STATUS_INVALID_FRAME_LENGTH             (DLC_STATUS_ERROR_BASE + 0x28U)
#define DLC_STATUS_INVALID_NODE_ADDRESS             (DLC_STATUS_ERROR_BASE + 0x32U)
#define DLC_STATUS_INVALID_RECEIVE_BUFFER_LENGTH    (DLC_STATUS_ERROR_BASE + 0x33U)
#define DLC_STATUS_INVALID_TRANSMIT_BUFFER_LENGTH   (DLC_STATUS_ERROR_BASE + 0x34U)
#define DLC_STATUS_INVALID_STATION_ID               (DLC_STATUS_ERROR_BASE + 0x40U)
#define DLC_STATUS_LINK_PROTOCOL_ERROR              (DLC_STATUS_ERROR_BASE + 0x41U)
#define DLC_STATUS_PARMETERS_EXCEEDED_MAX           (DLC_STATUS_ERROR_BASE + 0x42U)
#define DLC_STATUS_INVALID_SAP_VALUE                (DLC_STATUS_ERROR_BASE + 0x43U)
#define DLC_STATUS_INVALID_ROUTING_INFO             (DLC_STATUS_ERROR_BASE + 0x44U)
#define DLC_STATUS_LINK_STATIONS_OPEN               (DLC_STATUS_ERROR_BASE + 0x47U)
#define DLC_STATUS_INCOMPATIBLE_COMMAND_IN_PROGRESS (DLC_STATUS_ERROR_BASE + 0x4AU)
#define DLC_STATUS_CONNECT_FAILED                   (DLC_STATUS_ERROR_BASE + 0x4DU)
#define DLC_STATUS_INVALID_REMOTE_ADDRESS           (DLC_STATUS_ERROR_BASE + 0x4FU)
#define DLC_STATUS_CCB_POINTER_FIELD                (DLC_STATUS_ERROR_BASE + 0x50U)
#define DLC_STATUS_INADEQUATE_LINKS                 (DLC_STATUS_ERROR_BASE + 0x57U)
#define DLC_STATUS_INVALID_PARAMETER_1              (DLC_STATUS_ERROR_BASE + 0x58U)
#define DLC_STATUS_DIRECT_STATIONS_NOT_AVAILABLE    (DLC_STATUS_ERROR_BASE + 0x5CU)
#define DLC_STATUS_DEVICE_DRIVER_NOT_INSTALLED      (DLC_STATUS_ERROR_BASE + 0x5DU)
#define DLC_STATUS_ADAPTER_NOT_INSTALLED            (DLC_STATUS_ERROR_BASE + 0x5EU)
#define DLC_STATUS_CHAINED_DIFFERENT_ADAPTERS       (DLC_STATUS_ERROR_BASE + 0x5FU)
#define DLC_STATUS_INIT_COMMAND_STARTED             (DLC_STATUS_ERROR_BASE + 0x60U)
#define DLC_STATUS_CANCELLED_BY_SYSTEM_ACTION       (DLC_STATUS_ERROR_BASE + 0x62U)
#define DLC_STATUS_MEMORY_LOCK_FAILED               (DLC_STATUS_ERROR_BASE + 0x69U)
#define DLC_STATUS_INVALID_BUFFER_ADDRESS           (DLC_STATUS_ERROR_BASE + 0x80U)
#define DLC_STATUS_BUFFER_ALREADY_RELEASED          (DLC_STATUS_ERROR_BASE + 0x81U)
#define DLC_STATUS_INVALID_VERSION                  (DLC_STATUS_ERROR_BASE + 0xA1U)
#define DLC_STATUS_INVALID_BUFFER_HANDLE            (DLC_STATUS_ERROR_BASE + 0xA2U)
#define DLC_STATUS_NT_ERROR_STATUS                  (DLC_STATUS_ERROR_BASE + 0xA3U)
#define DLC_STATUS_UNKNOWN_MEDIUM                   (DLC_STATUS_ERROR_BASE + 0xC0U)
#define DLC_STATUS_DISCARD_INFO_FIELD               (DLC_STATUS_ERROR_BASE + 0xC1U)
#define DLC_STATUS_NO_ACTION                        (DLC_STATUS_ERROR_BASE + 0xC2U)
#define DLC_STATUS_PENDING                          (DLC_STATUS_ERROR_BASE + 0xFFU)

/* ---- DLC status categories ---- */

#define DLC_CAT_SUCCESS         0U
#define DLC_CAT_COMMAND_PARAM   1U
#define DLC_CAT_BUFFER_MEMORY   2U
#define DLC_CAT_ADAPTER_HW      3U
#define DLC_CAT_STATION_LINK    4U
#define DLC_CAT_NT_SPECIFIC     5U
#define DLC_CAT_INTERNAL        6U
#define DLC_CAT_PENDING         7U
#define DLC_CAT_UNKNOWN         8U

/* ---- Link station states (enum eLanLlcState in llcdef.h) ---- */

#define LS_LINK_CLOSED               0U
#define LS_DISCONNECTED              1U
#define LS_LINK_OPENING              2U
#define LS_DISCONNECTING             3U
#define LS_FRMR_SENT                 4U
#define LS_LINK_OPENED               5U
#define LS_LOCAL_BUSY                6U
#define LS_REJECTION                 7U
#define LS_CHECKPOINTING             8U
#define LS_CHKP_LOCAL_BUSY           9U
#define LS_CHKP_REJECT               10U
#define LS_RESETTING                 11U
#define LS_REMOTE_BUSY               12U
#define LS_LOCAL_REMOTE_BUSY         13U
#define LS_REJECT_LOCAL_BUSY         14U
#define LS_REJECT_REMOTE_BUSY        15U
#define LS_CHKP_REJECT_LOCAL_BUSY    16U
#define LS_CHKP_CLEARING             17U
#define LS_CHKP_REJECT_CLEARING      18U
#define LS_REJECT_LOCAL_REMOTE_BUSY  19U
#define LS_FRMR_RECEIVED             20U
#define LS_MAX_STATE                 21U

/* ---- Link station inputs (enum eLanLlcInput in llcdef.h) ---- */

#define EVT_DISC0                    0U
#define EVT_DISC1                    1U
#define EVT_DM0                      2U
#define EVT_DM1                      3U
#define EVT_FRMR0                    4U
#define EVT_FRMR1                    5U
#define EVT_SABME0                   6U
#define EVT_SABME1                   7U
#define EVT_UA0                      8U
#define EVT_UA1                      9U
#define EVT_REJ_r0                   18U
#define EVT_REJ_r1                   19U
#define EVT_REJ_c0                   20U
#define EVT_REJ_c1                   21U
#define EVT_RNR_r0                   22U
#define EVT_RNR_r1                   23U
#define EVT_RNR_c0                   24U
#define EVT_RNR_c1                   25U
#define EVT_RR_r0                    26U
#define EVT_RR_r1                    27U
#define EVT_RR_c0                    28U
#define EVT_RR_c1                    29U
#define EVT_ACTIVATE_LS              34U
#define EVT_DEACTIVATE_LS            35U
#define EVT_ENTER_LCL_BUSY           36U
#define EVT_EXIT_LCL_BUSY            37U
#define EVT_SEND_I_POLL              38U
#define EVT_SET_ABME                 39U
#define EVT_SET_ADM                  40U
#define EVT_TI_EXPIRED               41U
#define EVT_T1_EXPIRED               42U
#define EVT_T2_EXPIRED               43U
#define EVT_MAX                      44U

/* ---- Static scratch buffer & decoded state ---- */

#define DLC_SCRATCH_SIZE        1024U
#define DLC_MAX_LS_SLOTS        16U
#define DLC_POOL_MAX_SEGMENTS   64U
#define DLC_POOL_MIN_SEG_SIZE   256U
#define DLC_POOL_MAX_SEG_SIZE   4096U

static uint8_t g_scratch[DLC_SCRATCH_SIZE];

typedef struct {
    uint32_t valid;
    uint32_t format;      /* 0=I, 1=S, 3=U */
    uint32_t hdr_len;     /* 3 or 4 */
    uint32_t dsap;        /* DSAP without I/G bit (masked 0xFE) */
    uint32_t dsap_group;  /* 0 or 1 */
    uint32_t ssap;        /* SSAP without C/R bit (masked 0xFE) */
    uint32_t ssap_resp;   /* 0=command, 1=response */
    uint32_t ctrl0;
    uint32_t ctrl1;
    uint32_t cmd;         /* U-frame opcode (P/F cleared) or S-frame code (0x01/0x05/0x09) */
    uint32_t ns;          /* 0..127 for I-frame */
    uint32_t nr;          /* 0..127 for I/S-frame */
    uint32_t pf;          /* 0 or 1 */
} dlc_decoded_llc_t;

static dlc_decoded_llc_t g_decoded_llc;

typedef struct {
    uint32_t valid;
    uint32_t oui;         /* 24-bit OUI */
    uint32_t ethertype;   /* 16-bit big-endian EtherType */
} dlc_decoded_snap_t;

static dlc_decoded_snap_t g_decoded_snap;

typedef struct {
    uint32_t state;
    uint32_t last_action;   /* DLC_*_TOKEN or 0 */
    uint32_t status_flags;  /* CONFIRM_* bits */
    uint32_t send_vs;
    uint32_t recv_vr;
    uint32_t transitions;
} dlc_ls_slot_t;

static dlc_ls_slot_t g_ls_slots[DLC_MAX_LS_SLOTS];

typedef struct {
    uint32_t initialized;
    uint32_t seg_size;
    uint32_t total_segs;
    uint32_t free_top;      /* stack pointer into free_stack */
    uint32_t allocated;
    uint32_t peak_allocated;
    uint32_t alloc_ops;
    uint32_t free_ops;
    uint8_t  in_use[DLC_POOL_MAX_SEGMENTS];
    uint32_t free_stack[DLC_POOL_MAX_SEGMENTS];
} dlc_buf_pool_t;

static dlc_buf_pool_t g_pool;

/* ---- Internal helpers ---- */

static uint32_t is_power_of_two(uint32_t v) {
    return (v != 0U) && ((v & (v - 1U)) == 0U);
}

static uint32_t llc_normalize_status(uint32_t status) {
    if (status == 0U) {
        return 0U;
    }
    if ((status & 0xFF00U) == DLC_STATUS_ERROR_BASE) {
        return status & 0xFFU;
    }
    if (status <= 0xFFU) {
        return status;
    }
    return 0x100U; /* out of LLC/DLC status range */
}

/* ---- Scratch buffer accessors ---- */

WASM_EXPORT uint32_t dlc_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t dlc_get_scratch_size(void) {
    return DLC_SCRATCH_SIZE;
}

/* ---- IEEE 802.2 LLC header & SNAP codec ---- */

WASM_EXPORT uint32_t dlc_llc_classify_control(uint32_t ctrl0) {
    uint32_t c = ctrl0 & 0xFFU;
    if ((c & LLC_NOT_I_FRAME) == 0U) {
        return LLC_I_TYPE;
    }
    if ((c & LLC_S_U_TYPE_MASK) == LLC_U_TYPE) {
        return LLC_U_TYPE;
    }
    return LLC_S_TYPE;
}

WASM_EXPORT uint32_t dlc_llc_header_len(uint32_t ctrl0) {
    return (dlc_llc_classify_control(ctrl0) == LLC_U_TYPE) ? LLC_U_HDR_LEN : LLC_IS_HDR_LEN;
}

WASM_EXPORT uint32_t dlc_llc_encode_u(
    uint32_t dsap,
    uint32_t ssap,
    uint32_t is_group,
    uint32_t is_resp,
    uint32_t u_cmd,
    uint32_t pf,
    uint32_t out_off
) {
    if (out_off + LLC_U_HDR_LEN > DLC_SCRATCH_SIZE) {
        return 0U;
    }
    g_scratch[out_off + 0U] = (uint8_t)((dsap & LLC_DSAP_MASK) | (is_group ? LLC_DSAP_GROUP : 0U));
    g_scratch[out_off + 1U] = (uint8_t)((ssap & LLC_SSAP_MASK) | (is_resp ? LLC_SSAP_RESPONSE : 0U));
    g_scratch[out_off + 2U] = (uint8_t)(((u_cmd & 0xFFU) & ~LLC_U_POLL_FINAL) |
                                        LLC_U_TYPE | (pf ? LLC_U_POLL_FINAL : 0U));
    return LLC_U_HDR_LEN;
}

WASM_EXPORT uint32_t dlc_llc_encode_i(
    uint32_t dsap,
    uint32_t ssap,
    uint32_t is_group,
    uint32_t is_resp,
    uint32_t ns,
    uint32_t nr,
    uint32_t pf,
    uint32_t out_off
) {
    if (out_off + LLC_IS_HDR_LEN > DLC_SCRATCH_SIZE) {
        return 0U;
    }
    g_scratch[out_off + 0U] = (uint8_t)((dsap & LLC_DSAP_MASK) | (is_group ? LLC_DSAP_GROUP : 0U));
    g_scratch[out_off + 1U] = (uint8_t)((ssap & LLC_SSAP_MASK) | (is_resp ? LLC_SSAP_RESPONSE : 0U));
    g_scratch[out_off + 2U] = (uint8_t)((ns & 0x7FU) << 1);
    g_scratch[out_off + 3U] = (uint8_t)(((nr & 0x7FU) << 1) | (pf ? LLC_I_S_POLL_FINAL : 0U));
    return LLC_IS_HDR_LEN;
}

WASM_EXPORT uint32_t dlc_llc_encode_s(
    uint32_t dsap,
    uint32_t ssap,
    uint32_t is_group,
    uint32_t is_resp,
    uint32_t s_cmd,
    uint32_t nr,
    uint32_t pf,
    uint32_t out_off
) {
    if (out_off + LLC_IS_HDR_LEN > DLC_SCRATCH_SIZE) {
        return 0U;
    }
    /* Normalize S-frame supervisory code to RR (0x01), RNR (0x05), or REJ (0x09). */
    uint32_t sc = s_cmd & 0x0FU;
    if (sc != LLC_RR && sc != LLC_RNR && sc != LLC_REJ) {
        return 0U;
    }
    g_scratch[out_off + 0U] = (uint8_t)((dsap & LLC_DSAP_MASK) | (is_group ? LLC_DSAP_GROUP : 0U));
    g_scratch[out_off + 1U] = (uint8_t)((ssap & LLC_SSAP_MASK) | (is_resp ? LLC_SSAP_RESPONSE : 0U));
    g_scratch[out_off + 2U] = (uint8_t)sc;
    g_scratch[out_off + 3U] = (uint8_t)(((nr & 0x7FU) << 1) | (pf ? LLC_I_S_POLL_FINAL : 0U));
    return LLC_IS_HDR_LEN;
}

WASM_EXPORT uint32_t dlc_llc_decode(uint32_t in_off, uint32_t in_len) {
    g_decoded_llc.valid = 0U;
    g_decoded_llc.format = 0U;
    g_decoded_llc.hdr_len = 0U;
    g_decoded_llc.dsap = 0U;
    g_decoded_llc.dsap_group = 0U;
    g_decoded_llc.ssap = 0U;
    g_decoded_llc.ssap_resp = 0U;
    g_decoded_llc.ctrl0 = 0U;
    g_decoded_llc.ctrl1 = 0U;
    g_decoded_llc.cmd = 0U;
    g_decoded_llc.ns = 0U;
    g_decoded_llc.nr = 0U;
    g_decoded_llc.pf = 0U;

    if (in_off >= DLC_SCRATCH_SIZE || in_len < LLC_U_HDR_LEN || in_off + in_len > DLC_SCRATCH_SIZE) {
        return 0U;
    }

    uint32_t raw_dsap = g_scratch[in_off + 0U];
    uint32_t raw_ssap = g_scratch[in_off + 1U];
    uint32_t c0 = g_scratch[in_off + 2U];
    uint32_t fmt = dlc_llc_classify_control(c0);
    uint32_t hlen = (fmt == LLC_U_TYPE) ? LLC_U_HDR_LEN : LLC_IS_HDR_LEN;

    if (in_len < hlen) {
        return 0U;
    }

    g_decoded_llc.valid = 1U;
    g_decoded_llc.format = fmt;
    g_decoded_llc.hdr_len = hlen;
    g_decoded_llc.dsap = raw_dsap & LLC_DSAP_MASK;
    g_decoded_llc.dsap_group = raw_dsap & LLC_DSAP_GROUP;
    g_decoded_llc.ssap = raw_ssap & LLC_SSAP_MASK;
    g_decoded_llc.ssap_resp = raw_ssap & LLC_SSAP_RESPONSE;
    g_decoded_llc.ctrl0 = c0;

    if (fmt == LLC_U_TYPE) {
        g_decoded_llc.cmd = c0 & ~LLC_U_POLL_FINAL;
        g_decoded_llc.pf = (c0 & LLC_U_POLL_FINAL) ? 1U : 0U;
    } else if (fmt == LLC_S_TYPE) {
        uint32_t c1 = g_scratch[in_off + 3U];
        g_decoded_llc.ctrl1 = c1;
        g_decoded_llc.cmd = c0 & 0x0FU;
        g_decoded_llc.nr = (c1 >> 1) & 0x7FU;
        g_decoded_llc.pf = c1 & LLC_I_S_POLL_FINAL;
    } else {
        uint32_t c1 = g_scratch[in_off + 3U];
        g_decoded_llc.ctrl1 = c1;
        g_decoded_llc.ns = (c0 >> 1) & 0x7FU;
        g_decoded_llc.nr = (c1 >> 1) & 0x7FU;
        g_decoded_llc.pf = c1 & LLC_I_S_POLL_FINAL;
    }

    return hlen;
}

WASM_EXPORT uint32_t dlc_decoded_format(void) { return g_decoded_llc.format; }
WASM_EXPORT uint32_t dlc_decoded_len(void) { return g_decoded_llc.hdr_len; }
WASM_EXPORT uint32_t dlc_decoded_dsap(void) { return g_decoded_llc.dsap; }
WASM_EXPORT uint32_t dlc_decoded_dsap_group(void) { return g_decoded_llc.dsap_group; }
WASM_EXPORT uint32_t dlc_decoded_ssap(void) { return g_decoded_llc.ssap; }
WASM_EXPORT uint32_t dlc_decoded_ssap_response(void) { return g_decoded_llc.ssap_resp; }
WASM_EXPORT uint32_t dlc_decoded_control0(void) { return g_decoded_llc.ctrl0; }
WASM_EXPORT uint32_t dlc_decoded_control1(void) { return g_decoded_llc.ctrl1; }
WASM_EXPORT uint32_t dlc_decoded_cmd(void) { return g_decoded_llc.cmd; }
WASM_EXPORT uint32_t dlc_decoded_ns(void) { return g_decoded_llc.ns; }
WASM_EXPORT uint32_t dlc_decoded_nr(void) { return g_decoded_llc.nr; }
WASM_EXPORT uint32_t dlc_decoded_pf(void) { return g_decoded_llc.pf; }

WASM_EXPORT uint32_t dlc_snap_encode(uint32_t oui, uint32_t ethertype, uint32_t out_off) {
    if (out_off + LLC_SNAP_HDR_LEN > DLC_SCRATCH_SIZE) {
        return 0U;
    }
    g_scratch[out_off + 0U] = (uint8_t)LLC_SNAP_SAP;
    g_scratch[out_off + 1U] = (uint8_t)LLC_SNAP_SAP;
    g_scratch[out_off + 2U] = (uint8_t)LLC_UI;
    g_scratch[out_off + 3U] = (uint8_t)((oui >> 16) & 0xFFU);
    g_scratch[out_off + 4U] = (uint8_t)((oui >> 8) & 0xFFU);
    g_scratch[out_off + 5U] = (uint8_t)(oui & 0xFFU);
    g_scratch[out_off + 6U] = (uint8_t)((ethertype >> 8) & 0xFFU);
    g_scratch[out_off + 7U] = (uint8_t)(ethertype & 0xFFU);
    return LLC_SNAP_HDR_LEN;
}

WASM_EXPORT uint32_t dlc_snap_decode(uint32_t in_off, uint32_t in_len) {
    g_decoded_snap.valid = 0U;
    g_decoded_snap.oui = 0U;
    g_decoded_snap.ethertype = 0U;

    if (in_off >= DLC_SCRATCH_SIZE || in_len < LLC_SNAP_HDR_LEN || in_off + in_len > DLC_SCRATCH_SIZE) {
        return 0U;
    }
    if (g_scratch[in_off + 0U] != LLC_SNAP_SAP ||
        g_scratch[in_off + 1U] != LLC_SNAP_SAP ||
        g_scratch[in_off + 2U] != LLC_UI) {
        return 0U;
    }
    g_decoded_snap.valid = 1U;
    g_decoded_snap.oui = ((uint32_t)g_scratch[in_off + 3U] << 16) |
                         ((uint32_t)g_scratch[in_off + 4U] << 8) |
                         (uint32_t)g_scratch[in_off + 5U];
    g_decoded_snap.ethertype = ((uint32_t)g_scratch[in_off + 6U] << 8) |
                               (uint32_t)g_scratch[in_off + 7U];
    return 1U;
}

WASM_EXPORT uint32_t dlc_snap_oui(void) { return g_decoded_snap.oui; }
WASM_EXPORT uint32_t dlc_snap_ethertype(void) { return g_decoded_snap.ethertype; }

/* ---- LLC Link Station FSM (net/dlc/driver/llcsm.c, llcdef.h) ---- */

WASM_EXPORT uint32_t dlc_ls_init(uint32_t slot, uint32_t initial_state) {
    if (slot >= DLC_MAX_LS_SLOTS || initial_state >= LS_MAX_STATE) {
        return 0U;
    }
    g_ls_slots[slot].state = initial_state;
    g_ls_slots[slot].last_action = 0U;
    g_ls_slots[slot].status_flags = 0U;
    g_ls_slots[slot].send_vs = 0U;
    g_ls_slots[slot].recv_vr = 0U;
    g_ls_slots[slot].transitions = 0U;
    return 1U;
}

WASM_EXPORT uint32_t dlc_ls_state(uint32_t slot) {
    if (slot >= DLC_MAX_LS_SLOTS) {
        return 0xFFFFFFFFU;
    }
    return g_ls_slots[slot].state;
}

WASM_EXPORT uint32_t dlc_ls_last_action(uint32_t slot) {
    if (slot >= DLC_MAX_LS_SLOTS) {
        return 0U;
    }
    return g_ls_slots[slot].last_action;
}

WASM_EXPORT uint32_t dlc_ls_status_flags(uint32_t slot) {
    if (slot >= DLC_MAX_LS_SLOTS) {
        return 0U;
    }
    return g_ls_slots[slot].status_flags;
}

WASM_EXPORT uint32_t dlc_ls_send_vs(uint32_t slot) {
    if (slot >= DLC_MAX_LS_SLOTS) {
        return 0U;
    }
    return g_ls_slots[slot].send_vs;
}

WASM_EXPORT uint32_t dlc_ls_recv_vr(uint32_t slot) {
    if (slot >= DLC_MAX_LS_SLOTS) {
        return 0U;
    }
    return g_ls_slots[slot].recv_vr;
}

WASM_EXPORT uint32_t dlc_ls_transitions(uint32_t slot) {
    if (slot >= DLC_MAX_LS_SLOTS) {
        return 0U;
    }
    return g_ls_slots[slot].transitions;
}

static uint32_t is_disc(uint32_t e) { return e == EVT_DISC0 || e == EVT_DISC1; }
static uint32_t is_dm(uint32_t e)   { return e == EVT_DM0 || e == EVT_DM1; }
static uint32_t is_frmr(uint32_t e) { return e == EVT_FRMR0 || e == EVT_FRMR1; }
static uint32_t is_sabme(uint32_t e){ return e == EVT_SABME0 || e == EVT_SABME1; }
static uint32_t is_ua(uint32_t e)   { return e == EVT_UA0 || e == EVT_UA1; }
static uint32_t is_rej(uint32_t e)  { return e == EVT_REJ_r0 || e == EVT_REJ_r1 || e == EVT_REJ_c0 || e == EVT_REJ_c1; }
static uint32_t is_rnr(uint32_t e)  { return e == EVT_RNR_r0 || e == EVT_RNR_r1 || e == EVT_RNR_c0 || e == EVT_RNR_c1; }
static uint32_t is_rr(uint32_t e)   { return e == EVT_RR_r0 || e == EVT_RR_r1 || e == EVT_RR_c0 || e == EVT_RR_c1; }

WASM_EXPORT uint32_t dlc_ls_step(uint32_t slot, uint32_t event) {
    if (slot >= DLC_MAX_LS_SLOTS || event >= EVT_MAX) {
        return 0xFFFFFFFFU;
    }
    dlc_ls_slot_t *ls = &g_ls_slots[slot];
    uint32_t st = ls->state;
    uint32_t next = st;
    uint32_t act = 0U;
    uint32_t flags = 0U;

    switch (st) {
    case LS_LINK_CLOSED:
        if (event == EVT_ACTIVATE_LS) {
            next = LS_DISCONNECTED;
        }
        break;

    case LS_DISCONNECTED:
        if (event == EVT_DEACTIVATE_LS) {
            next = LS_LINK_CLOSED;
        } else if (event == EVT_SET_ABME) {
            next = LS_LINK_OPENING;
            act = DLC_SABME_TOKEN;
        } else if (is_sabme(event)) {
            next = LS_LINK_OPENED;
            act = DLC_UA_TOKEN;
            flags = CONFIRM_CONNECT;
            ls->send_vs = 0U;
            ls->recv_vr = 0U;
        } else if (is_disc(event)) {
            next = LS_DISCONNECTED;
            act = DLC_DM_TOKEN;
        }
        break;

    case LS_LINK_OPENING:
        if (is_ua(event)) {
            next = LS_LINK_OPENED;
            flags = CONFIRM_CONNECT;
            ls->send_vs = 0U;
            ls->recv_vr = 0U;
        } else if (is_dm(event)) {
            next = LS_DISCONNECTED;
            flags = CONFIRM_CONNECT_FAILED;
        } else if (is_disc(event)) {
            next = LS_DISCONNECTED;
            act = DLC_DM_TOKEN;
            flags = CONFIRM_CONNECT_FAILED;
        } else if (is_sabme(event)) {
            next = LS_LINK_OPENING;
            act = DLC_UA_TOKEN;
        } else if (event == EVT_SET_ADM) {
            next = LS_DISCONNECTING;
            act = DLC_DISC_TOKEN;
        } else if (event == EVT_T1_EXPIRED) {
            next = LS_LINK_OPENING;
            act = DLC_SABME_TOKEN;
        }
        break;

    case LS_DISCONNECTING:
        if (is_ua(event) || is_dm(event)) {
            next = LS_DISCONNECTED;
            flags = CONFIRM_DISCONNECT;
        } else if (is_disc(event)) {
            next = LS_DISCONNECTED;
            act = DLC_UA_TOKEN;
            flags = CONFIRM_DISCONNECT;
        } else if (is_sabme(event)) {
            next = LS_DISCONNECTED;
            act = DLC_DM_TOKEN;
        } else if (event == EVT_T1_EXPIRED) {
            next = LS_DISCONNECTING;
            act = DLC_DISC_TOKEN;
        }
        break;

    case LS_FRMR_SENT:
    case LS_FRMR_RECEIVED:
        if (event == EVT_SET_ABME) {
            next = LS_LINK_OPENING;
            act = DLC_SABME_TOKEN;
        } else if (event == EVT_SET_ADM) {
            next = LS_DISCONNECTING;
            act = DLC_DISC_TOKEN;
        } else if (is_sabme(event)) {
            next = LS_LINK_OPENED;
            act = DLC_UA_TOKEN;
            ls->send_vs = 0U;
            ls->recv_vr = 0U;
        } else if (is_disc(event)) {
            next = LS_DISCONNECTED;
            act = DLC_UA_TOKEN;
            flags = CONFIRM_DISCONNECT;
        } else if (is_dm(event)) {
            next = LS_DISCONNECTED;
            flags = CONFIRM_DISCONNECT;
        }
        break;

    case LS_LINK_OPENED:
        if (event == EVT_ENTER_LCL_BUSY) {
            next = LS_LOCAL_BUSY;
            act = DLC_RNR_TOKEN;
        } else if (is_rnr(event)) {
            next = LS_REMOTE_BUSY;
        } else if (is_rej(event)) {
            next = LS_REJECTION;
            act = DLC_RR_TOKEN;
        } else if (event == EVT_SEND_I_POLL || event == EVT_T1_EXPIRED) {
            next = LS_CHECKPOINTING;
            act = DLC_RR_TOKEN | DLC_TOKEN_COMMAND;
        } else if (is_disc(event)) {
            next = LS_DISCONNECTED;
            act = DLC_UA_TOKEN;
            flags = CONFIRM_DISCONNECT;
        } else if (is_dm(event)) {
            next = LS_DISCONNECTED;
            flags = CONFIRM_DISCONNECT;
        } else if (is_frmr(event)) {
            next = LS_FRMR_RECEIVED;
        } else if (is_sabme(event)) {
            next = LS_LINK_OPENED;
            act = DLC_UA_TOKEN;
            ls->send_vs = 0U;
            ls->recv_vr = 0U;
        } else if (event == EVT_SET_ADM) {
            next = LS_DISCONNECTING;
            act = DLC_DISC_TOKEN;
        }
        break;

    case LS_LOCAL_BUSY:
        if (event == EVT_EXIT_LCL_BUSY) {
            next = LS_LINK_OPENED;
            act = DLC_RR_TOKEN;
        } else if (is_rnr(event)) {
            next = LS_LOCAL_REMOTE_BUSY;
        } else if (event == EVT_T1_EXPIRED) {
            next = LS_CHKP_LOCAL_BUSY;
            act = DLC_RNR_TOKEN | DLC_TOKEN_COMMAND;
        } else if (is_disc(event)) {
            next = LS_DISCONNECTED;
            act = DLC_UA_TOKEN;
            flags = CONFIRM_DISCONNECT;
        } else if (is_dm(event)) {
            next = LS_DISCONNECTED;
            flags = CONFIRM_DISCONNECT;
        } else if (is_frmr(event)) {
            next = LS_FRMR_RECEIVED;
        } else if (event == EVT_SET_ADM) {
            next = LS_DISCONNECTING;
            act = DLC_DISC_TOKEN;
        }
        break;

    case LS_REMOTE_BUSY:
        if (is_rr(event)) {
            next = LS_LINK_OPENED;
        } else if (event == EVT_ENTER_LCL_BUSY) {
            next = LS_LOCAL_REMOTE_BUSY;
            act = DLC_RNR_TOKEN;
        } else if (event == EVT_T1_EXPIRED) {
            next = LS_CHECKPOINTING;
            act = DLC_RR_TOKEN | DLC_TOKEN_COMMAND;
        } else if (is_disc(event)) {
            next = LS_DISCONNECTED;
            act = DLC_UA_TOKEN;
            flags = CONFIRM_DISCONNECT;
        } else if (is_dm(event)) {
            next = LS_DISCONNECTED;
            flags = CONFIRM_DISCONNECT;
        } else if (is_frmr(event)) {
            next = LS_FRMR_RECEIVED;
        } else if (event == EVT_SET_ADM) {
            next = LS_DISCONNECTING;
            act = DLC_DISC_TOKEN;
        }
        break;

    case LS_LOCAL_REMOTE_BUSY:
        if (event == EVT_EXIT_LCL_BUSY) {
            next = LS_REMOTE_BUSY;
            act = DLC_RR_TOKEN;
        } else if (is_rr(event)) {
            next = LS_LOCAL_BUSY;
        } else if (is_disc(event)) {
            next = LS_DISCONNECTED;
            act = DLC_UA_TOKEN;
            flags = CONFIRM_DISCONNECT;
        } else if (event == EVT_SET_ADM) {
            next = LS_DISCONNECTING;
            act = DLC_DISC_TOKEN;
        }
        break;

    case LS_REJECTION:
        if (is_rr(event)) {
            next = LS_LINK_OPENED;
        } else if (is_rnr(event)) {
            next = LS_REJECT_REMOTE_BUSY;
        } else if (event == EVT_ENTER_LCL_BUSY) {
            next = LS_REJECT_LOCAL_BUSY;
            act = DLC_RNR_TOKEN;
        } else if (event == EVT_T1_EXPIRED) {
            next = LS_CHKP_REJECT;
            act = DLC_RR_TOKEN | DLC_TOKEN_COMMAND;
        } else if (is_disc(event)) {
            next = LS_DISCONNECTED;
            act = DLC_UA_TOKEN;
            flags = CONFIRM_DISCONNECT;
        } else if (event == EVT_SET_ADM) {
            next = LS_DISCONNECTING;
            act = DLC_DISC_TOKEN;
        }
        break;

    case LS_CHECKPOINTING:
        if (event == EVT_RR_r1) {
            next = LS_LINK_OPENED;
        } else if (event == EVT_RNR_r1) {
            next = LS_REMOTE_BUSY;
        } else if (event == EVT_REJ_r1) {
            next = LS_REJECTION;
        } else if (event == EVT_ENTER_LCL_BUSY) {
            next = LS_CHKP_LOCAL_BUSY;
            act = DLC_RNR_TOKEN;
        } else if (is_disc(event)) {
            next = LS_DISCONNECTED;
            act = DLC_UA_TOKEN;
            flags = CONFIRM_DISCONNECT;
        } else if (is_dm(event)) {
            next = LS_DISCONNECTED;
            flags = CONFIRM_DISCONNECT;
        } else if (is_frmr(event)) {
            next = LS_FRMR_RECEIVED;
        } else if (event == EVT_SET_ADM) {
            next = LS_DISCONNECTING;
            act = DLC_DISC_TOKEN;
        }
        break;

    case LS_CHKP_LOCAL_BUSY:
        if (event == EVT_EXIT_LCL_BUSY) {
            next = LS_CHKP_CLEARING;
            act = DLC_RR_TOKEN;
        } else if (event == EVT_RR_r1) {
            next = LS_LOCAL_BUSY;
        } else if (is_disc(event)) {
            next = LS_DISCONNECTED;
            act = DLC_UA_TOKEN;
            flags = CONFIRM_DISCONNECT;
        } else if (event == EVT_SET_ADM) {
            next = LS_DISCONNECTING;
            act = DLC_DISC_TOKEN;
        }
        break;

    case LS_CHKP_CLEARING:
        if (event == EVT_RR_r1) {
            next = LS_LINK_OPENED;
        } else if (event == EVT_RNR_r1) {
            next = LS_REMOTE_BUSY;
        } else if (is_disc(event)) {
            next = LS_DISCONNECTED;
            act = DLC_UA_TOKEN;
            flags = CONFIRM_DISCONNECT;
        }
        break;

    default:
        if (is_disc(event)) {
            next = LS_DISCONNECTED;
            act = DLC_UA_TOKEN;
            flags = CONFIRM_DISCONNECT;
        } else if (is_dm(event)) {
            next = LS_DISCONNECTED;
            flags = CONFIRM_DISCONNECT;
        } else if (event == EVT_SET_ADM) {
            next = LS_DISCONNECTING;
            act = DLC_DISC_TOKEN;
        }
        break;
    }

    ls->state = next;
    ls->last_action = act;
    ls->status_flags = flags;
    ls->transitions++;
    return next;
}

/* ---- Station ID packing & SAP validation (dlcdef.h, dlcopen.c) ---- */

WASM_EXPORT uint32_t dlc_station_id_pack(uint32_t sap, uint32_t link_id) {
    return ((sap & 0xFFU) << 8) | (link_id & 0xFFU);
}

WASM_EXPORT uint32_t dlc_station_id_sap(uint32_t station_id) {
    return (station_id >> 8) & 0xFFU;
}

WASM_EXPORT uint32_t dlc_station_id_link(uint32_t station_id) {
    return station_id & 0xFFU;
}

WASM_EXPORT uint32_t dlc_station_id_is_group_sap(uint32_t station_id) {
    return (station_id & GROUP_SAP_BIT) ? 1U : 0U;
}

WASM_EXPORT uint32_t dlc_sap_is_valid(uint32_t sap, uint32_t is_group) {
    uint32_t s = sap & 0xFFU;
    if (s == LLC_SSAP_NULL || s == LLC_SSAP_GLOBAL) {
        return 0U;
    }
    if (is_group) {
        /* Group SAPs carry the low I/G bit set (odd, excluding global 0xFF). */
        return ((s & LLC_DSAP_GROUP) != 0U) ? 1U : 0U;
    }
    /* Individual SAPs must be even and fit in SapStationTable[MAX_SAP_STATIONS]. */
    if ((s & LLC_DSAP_GROUP) != 0U) {
        return 0U;
    }
    uint32_t sap_index = s >> 1;
    if (sap_index == 0U || sap_index >= MAX_SAP_STATIONS) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t dlc_station_id_validate(uint32_t station_id) {
    uint32_t sap = dlc_station_id_sap(station_id);
    uint32_t link = dlc_station_id_link(station_id);
    uint32_t is_group = (station_id & GROUP_SAP_BIT) ? 1U : 0U;

    if (station_id > 0xFFFFU || station_id == 0U) {
        return DLC_STATUS_INVALID_STATION_ID;
    }
    if (!dlc_sap_is_valid(sap, is_group)) {
        return DLC_STATUS_INVALID_SAP_VALUE;
    }
    if (link == LLC_SSAP_GLOBAL || link > MAX_LINK_STATIONS) {
        return DLC_STATUS_INVALID_STATION_ID;
    }
    return DLC_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t dlc_ring_status_ndis_to_dlc(uint32_t ndis_status) {
    return ndis_status >> 1;
}

WASM_EXPORT uint32_t dlc_ring_status_dlc_to_ndis(uint32_t dlc_status) {
    return dlc_status << 1;
}

/* ---- Fixed-size buffer pool free-list allocator (dlcbuf.c) ---- */

WASM_EXPORT uint32_t dlc_pool_round_segment_size(uint32_t req_size) {
    if (req_size == 0U || req_size > DLC_POOL_MAX_SEG_SIZE) {
        return 0U;
    }
    uint32_t sz = DLC_POOL_MIN_SEG_SIZE;
    while (sz < req_size && sz < DLC_POOL_MAX_SEG_SIZE) {
        sz <<= 1;
    }
    return sz;
}

WASM_EXPORT uint32_t dlc_pool_init(uint32_t seg_size, uint32_t seg_count) {
    if (seg_size < DLC_POOL_MIN_SEG_SIZE || seg_size > DLC_POOL_MAX_SEG_SIZE || !is_power_of_two(seg_size)) {
        return DLC_STATUS_INVALID_BUFFER_LENGTH;
    }
    if (seg_count == 0U || seg_count > DLC_POOL_MAX_SEGMENTS) {
        return DLC_STATUS_BUFFER_SIZE_EXCEEDED;
    }
    g_pool.initialized = 1U;
    g_pool.seg_size = seg_size;
    g_pool.total_segs = seg_count;
    g_pool.free_top = seg_count;
    g_pool.allocated = 0U;
    g_pool.peak_allocated = 0U;
    g_pool.alloc_ops = 0U;
    g_pool.free_ops = 0U;

    /* Push indices in reverse so the first alloc returns segment 0. */
    uint32_t i;
    for (i = 0U; i < seg_count; i++) {
        g_pool.in_use[i] = 0U;
        g_pool.free_stack[i] = (seg_count - 1U) - i;
    }
    for (i = seg_count; i < DLC_POOL_MAX_SEGMENTS; i++) {
        g_pool.in_use[i] = 0U;
        g_pool.free_stack[i] = 0U;
    }
    return DLC_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t dlc_pool_alloc(void) {
    if (!g_pool.initialized || g_pool.free_top == 0U) {
        return 0xFFFFFFFFU;
    }
    g_pool.free_top--;
    uint32_t idx = g_pool.free_stack[g_pool.free_top];
    g_pool.in_use[idx] = 1U;
    g_pool.allocated++;
    g_pool.alloc_ops++;
    if (g_pool.allocated > g_pool.peak_allocated) {
        g_pool.peak_allocated = g_pool.allocated;
    }
    return idx;
}

WASM_EXPORT uint32_t dlc_pool_free(uint32_t seg_index) {
    if (!g_pool.initialized || seg_index >= g_pool.total_segs) {
        return DLC_STATUS_INVALID_BUFFER_ADDRESS;
    }
    if (!g_pool.in_use[seg_index]) {
        return DLC_STATUS_BUFFER_ALREADY_RELEASED;
    }
    g_pool.in_use[seg_index] = 0U;
    g_pool.free_stack[g_pool.free_top] = seg_index;
    g_pool.free_top++;
    g_pool.allocated--;
    g_pool.free_ops++;
    return DLC_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t dlc_pool_segment_size(void) { return g_pool.seg_size; }
WASM_EXPORT uint32_t dlc_pool_total_count(void) { return g_pool.total_segs; }
WASM_EXPORT uint32_t dlc_pool_allocated_count(void) { return g_pool.allocated; }
WASM_EXPORT uint32_t dlc_pool_available_count(void) { return g_pool.free_top; }
WASM_EXPORT uint32_t dlc_pool_peak_count(void) { return g_pool.peak_allocated; }
WASM_EXPORT uint32_t dlc_pool_free_space_bytes(void) {
    return g_pool.free_top * g_pool.seg_size;
}

/* ---- DLC_STATUS_* / LLC_STATUS_* classifier (llcapi.h / dlcapi.h) ---- */

WASM_EXPORT uint32_t dlc_status_error_base(void) {
    return DLC_STATUS_ERROR_BASE;
}

WASM_EXPORT uint32_t dlc_status_from_llc(uint32_t llc_status) {
    uint32_t s = llc_status & 0xFFU;
    if (s == 0U) {
        return DLC_STATUS_SUCCESS;
    }
    return DLC_STATUS_ERROR_BASE + s;
}

WASM_EXPORT uint32_t dlc_status_to_llc(uint32_t dlc_status) {
    if (dlc_status == DLC_STATUS_SUCCESS) {
        return 0U;
    }
    return dlc_status & 0xFFU;
}

WASM_EXPORT uint32_t dlc_status_is_success(uint32_t status) {
    uint32_t code = llc_normalize_status(status);
    return (code == 0x00U || code == 0x0CU) ? 1U : 0U;
}

WASM_EXPORT uint32_t dlc_status_is_pending(uint32_t status) {
    return (llc_normalize_status(status) == 0xFFU) ? 1U : 0U;
}

WASM_EXPORT uint32_t dlc_status_is_nt_specific(uint32_t status) {
    uint32_t code = llc_normalize_status(status);
    return (code >= 0x80U && code <= 0xBFU) ? 1U : 0U;
}

WASM_EXPORT uint32_t dlc_status_is_internal(uint32_t status) {
    uint32_t code = llc_normalize_status(status);
    return (code >= 0xC0U && code <= 0xFEU) ? 1U : 0U;
}

WASM_EXPORT uint32_t dlc_status_is_retryable(uint32_t status) {
    uint32_t code = llc_normalize_status(status);
    switch (code) {
    case 0x12U: /* NO_MEMORY */
    case 0x19U: /* INADEQUATE_BUFFERS */
    case 0x20U: /* LOST_DATA_NO_BUFFERS */
    case 0x27U: /* LINK_NOT_TRANSMITTING */
    case 0xFFU: /* PENDING */
        return 1U;
    default:
        return 0U;
    }
}

WASM_EXPORT uint32_t dlc_status_category(uint32_t status) {
    uint32_t code = llc_normalize_status(status);
    if (code > 0xFFU) {
        return DLC_CAT_UNKNOWN;
    }
    if (code == 0x00U || code == 0x0CU) {
        return DLC_CAT_SUCCESS;
    }
    if (code == 0xFFU) {
        return DLC_CAT_PENDING;
    }
    if (code >= 0xC0U) {
        return DLC_CAT_INTERNAL;
    }
    switch (code) {
    case 0x01U: case 0x02U: case 0x05U: case 0x06U:
    case 0x07U: case 0x0AU: case 0x1BU: case 0x1CU:
    case 0x1DU: case 0x1EU: case 0x42U: case 0x4AU:
    case 0x50U: case 0x58U: case 0x5FU:
        return DLC_CAT_COMMAND_PARAM;

    case 0x12U: case 0x16U: case 0x18U: case 0x19U:
    case 0x1AU: case 0x20U: case 0x21U: case 0x33U:
    case 0x34U: case 0x69U: case 0x80U: case 0x81U:
    case 0xA2U:
        return DLC_CAT_BUFFER_MEMORY;

    case 0x03U: case 0x04U: case 0x11U: case 0x15U:
    case 0x5CU: case 0x5DU: case 0x5EU: case 0x60U:
    case 0x62U:
        return DLC_CAT_ADAPTER_HW;

    case 0x22U: case 0x23U: case 0x24U: case 0x27U:
    case 0x28U: case 0x32U: case 0x40U: case 0x41U:
    case 0x43U: case 0x44U: case 0x47U: case 0x4DU:
    case 0x4FU: case 0x57U:
        return DLC_CAT_STATION_LINK;

    case 0xA0U: case 0xA1U: case 0xA3U:
        return DLC_CAT_NT_SPECIFIC;

    default:
        return DLC_CAT_UNKNOWN;
    }
}

WASM_EXPORT uint32_t dlc_status_const(uint32_t id) {
    switch (id) {
    case 0U:  return DLC_STATUS_SUCCESS;
    case 1U:  return DLC_STATUS_INVALID_COMMAND;
    case 2U:  return DLC_STATUS_NO_MEMORY;
    case 3U:  return DLC_STATUS_INVALID_BUFFER_LENGTH;
    case 4U:  return DLC_STATUS_INADEQUATE_BUFFERS;
    case 5U:  return DLC_STATUS_INVALID_STATION_ID;
    case 6U:  return DLC_STATUS_LINK_PROTOCOL_ERROR;
    case 7U:  return DLC_STATUS_INVALID_SAP_VALUE;
    case 8U:  return DLC_STATUS_LINK_STATIONS_OPEN;
    case 9U:  return DLC_STATUS_CONNECT_FAILED;
    case 10U: return DLC_STATUS_INVALID_BUFFER_ADDRESS;
    case 11U: return DLC_STATUS_BUFFER_ALREADY_RELEASED;
    case 12U: return DLC_STATUS_INVALID_VERSION;
    case 13U: return DLC_STATUS_NT_ERROR_STATUS;
    case 14U: return DLC_STATUS_UNKNOWN_MEDIUM;
    case 15U: return DLC_STATUS_PENDING;
    default:  return 0xFFFFFFFFU;
    }
}
