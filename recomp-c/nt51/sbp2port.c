/*
 * NT 5.1 (Windows XP SP1) IEEE 1394 SBP-2 Storage Port Driver (sbp2port.sys /
 * drivers/storage/sbp2port) core ORB codec, status block decoder, SRB_STATUS
 * mapper, unrestricted page table helpers, and quadlet byte-swap helpers
 * ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/storage/sbp2port/sbp2.h:
 *       ORB_NORMAL_CMD (32 bytes, CMD_ORB_HEADER_SIZE = 0x14 = 20 bytes),
 *       ORB_LOGIN / ORB_QUERY_LOGIN / ORB_SET_PASSWORD / ORB_MNG /
 *       ORB_TASK_MNG (all 32 bytes in sbp2.h), ORB_DUMMY (32 bytes),
 *       STATUS_FIFO_BLOCK (first 8 bytes carry status header + 48-bit ORB
 *       offset), SBP2_MIN_ORB_SIZE (32), SBP2_ORB_CDB_SIZE (12),
 *       SBP2_MAX_DIRECT_BUFFER_SIZE (65535), TRANSACTION_* codes.
 *   - drivers/storage/sbp2port/sbp2port.h:
 *       octbswap macro (swaps HighQuad and LowQuad via bswap),
 *       STATUS_BLOCK_UNSOLICITED_BIT_MASK (0x8000),
 *       STATUS_BLOCK_ENDOFLIST_BIT_MASK (0x4000),
 *       STATUS_BLOCK_RESP_MASK (0x3000),
 *       STATUS_BLOCK_DEAD_BIT_MASK (0x0800),
 *       STATUS_BLOCK_SBP_STATUS_MASK (0x00FF),
 *       ORB_PAGE_TABLE_BIT_MASK (0x0008),
 *       ORB_DIRECTION_BIT_MASK (0x0800),
 *       ORB_NOTIFY_BIT_MASK (0x8000),
 *       ORB_DUMMY_RQ_FMT_VALUE (0x6000),
 *       ORB_MNG_RQ_FMT_VALUE (0x0000),
 *       ORB_MNG_EXCLUSIVE_BIT_MASK (0x1000).
 *   - drivers/storage/sbp2port/sbp2scsi.c:
 *       Sbp2InitializeOrb() command ORB setup and page table handling,
 *       Sbp2AllocComplete() MaxSegmentSize = (SBP2_MAX_DIRECT_BUFFER_SIZE+1)/2.
 *   - drivers/storage/sbp2port/sbp21394.c:
 *       Sbp2ManagementTransaction() management ORB setup,
 *       Sbp2GlobalStatusCallback() status block length/resp -> SRB_STATUS.
 *   - drivers/storage/sbp2port/util.c:
 *       CheckStatusResponseValue() status block -> NTSTATUS mapping.
 *   - public/ddk/inc/srb.h:
 *       SRB_STATUS_* constants.
 *   - public/sdk/inc/ntstatus.h:
 *       STATUS_* NTSTATUS constants.
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported integer parameters use uint8_t/uint32_t to avoid signext i8 ABI
 * mismatches when called from JavaScript.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 SBP-2 constants (sbp2.h, sbp2port.h) ---- */

#define SBP2_CMD_ORB_SIZE               32U  /* SBP2_MIN_ORB_SIZE (sbp2.h) */
#define SBP2_CMD_ORB_HEADER_SIZE        20U  /* CMD_ORB_HEADER_SIZE = 0x14 */
#define SBP2_MGMT_ORB_SIZE              32U  /* sizeof(ORB_MNG) in sbp2.h */
#define SBP2_STATUS_BLOCK_HDR_SIZE      8U   /* first 2 quadlets of STATUS_FIFO_BLOCK */
#define SBP2_PTE_SIZE                   8U   /* unrestricted page table element */
#define SBP2_ORB_CDB_SIZE               12U  /* SBP2_ORB_CDB_SIZE (sbp2.h) */
#define SBP2_MAX_DIRECT_BUFFER_SIZE     65535U
#define SBP2_DEFAULT_MAX_SEGMENT_SIZE   ((SBP2_MAX_DIRECT_BUFFER_SIZE + 1U) / 2U)

/* SBP-2 Management Transaction function codes (sbp2.h) */
#define TRANSACTION_LOGIN               0x00U
#define TRANSACTION_QUERY_LOGINS        0x01U
#define TRANSACTION_ISOCHRONOUS_LOGIN   0x02U
#define TRANSACTION_RECONNECT           0x03U
#define TRANSACTION_SET_PASSWORD        0x04U
#define TRANSACTION_LOGOUT              0x07U
#define TRANSACTION_ABORT_TASK          0x0BU
#define TRANSACTION_ABORT_TASK_SET      0x0CU
#define TRANSACTION_CLEAR_TASK_SET      0x0DU
#define TRANSACTION_LOGICAL_UNIT_RESET  0x0EU
#define TRANSACTION_TARGET_RESET        0x0FU

/* High-16-bit OrbInfo masks (sbp2port.h) */
#define ORB_NOTIFY_BIT_MASK             0x8000U
#define ORB_RQ_FMT_MASK                 0x6000U
#define ORB_DUMMY_RQ_FMT_VALUE          0x6000U
#define ORB_MNG_RQ_FMT_VALUE            0x0000U
#define ORB_MNG_EXCLUSIVE_BIT_MASK      0x1000U
#define ORB_DIRECTION_BIT_MASK          0x0800U
#define ORB_SPEED_MASK                  0x0700U
#define ORB_MAX_PAYLOAD_MASK            0x00F0U
#define ORB_PAGE_TABLE_BIT_MASK         0x0008U
#define ORB_PAGE_SIZE_MASK              0x0007U

/* Status block first 16-bit header masks (sbp2port.h, sbp21394.c) */
#define STATUS_BLOCK_UNSOLICITED_BIT_MASK 0x8000U
#define STATUS_BLOCK_ENDOFLIST_BIT_MASK   0x4000U
#define STATUS_BLOCK_RESP_MASK            0x3000U
#define STATUS_BLOCK_DEAD_BIT_MASK        0x0800U
#define STATUS_BLOCK_LEN_MASK             0x0700U
#define STATUS_BLOCK_SBP_STATUS_MASK      0x00FFU

/* Status block resp field values (SBP-2 section 5.3, sbp21394.c:2404) */
#define SBP2_RESP_REQUEST_COMPLETE      0U
#define SBP2_RESP_TRANSPORT_FAILURE     1U
#define SBP2_RESP_ILLEGAL_REQUEST       2U
#define SBP2_RESP_VENDOR_DEPENDENT      3U

/* SRB_STATUS_* constants (public/ddk/inc/srb.h) */
#define SRB_STATUS_PENDING              0x00U
#define SRB_STATUS_SUCCESS              0x01U
#define SRB_STATUS_ABORTED              0x02U
#define SRB_STATUS_ABORT_FAILED         0x03U
#define SRB_STATUS_ERROR                0x04U
#define SRB_STATUS_BUSY                 0x05U
#define SRB_STATUS_INVALID_REQUEST      0x06U
#define SRB_STATUS_NO_DEVICE            0x08U
#define SRB_STATUS_TIMEOUT              0x09U
#define SRB_STATUS_MESSAGE_REJECTED     0x0DU
#define SRB_STATUS_PARITY_ERROR         0x0FU
#define SRB_STATUS_DATA_OVERRUN         0x12U
#define SRB_STATUS_REQUEST_FLUSHED      0x16U
#define SRB_STATUS_INVALID_LUN          0x20U
#define SRB_STATUS_BAD_FUNCTION         0x22U

/* NTSTATUS constants (public/sdk/inc/ntstatus.h) */
#define STATUS_SUCCESS                  0x00000000U
#define STATUS_DEVICE_BUSY              0x80000011U
#define STATUS_UNSUCCESSFUL             0xC0000001U
#define STATUS_INVALID_PARAMETER        0xC000000DU
#define STATUS_INVALID_DEVICE_REQUEST   0xC0000010U
#define STATUS_ACCESS_DENIED            0xC0000022U
#define STATUS_INSUFFICIENT_RESOURCES   0xC000009AU
#define STATUS_ILLEGAL_FUNCTION         0xC00000AFU
#define STATUS_NOT_SUPPORTED            0xC00000BBU
#define STATUS_INVALID_ADDRESS          0xC0000141U
#define STATUS_DEVICE_PROTOCOL_ERROR    0xC0000186U
#define STATUS_TRANSACTION_INVALID_ID   0xC0000214U
#define STATUS_NOT_FOUND                0xC0000225U

/* ---- Static scratch buffer (keeps stack minimal, zero imports) ---- */

#define SBP2_SCRATCH_SIZE 1024U
static uint8_t sbp2_scratch[SBP2_SCRATCH_SIZE] __attribute__((aligned(8)));

WASM_EXPORT uint32_t sbp2_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)sbp2_scratch;
}

WASM_EXPORT uint32_t sbp2_get_scratch_size(void) {
    return SBP2_SCRATCH_SIZE;
}

/* ---- Local byte helpers (avoid compiler memcpy/memset emission) ---- */

static void sbp2_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0U;
    }
}

/* ---- Quadlet byte-swap helpers (sbp2port.h bswap / octbswap) ---- */

WASM_EXPORT uint32_t sbp2_bswap32(uint32_t val) {
    return ((val & 0x000000FFU) << 24) |
           ((val & 0x0000FF00U) << 8)  |
           ((val & 0x00FF0000U) >> 8)  |
           ((val & 0xFF000000U) >> 24);
}

WASM_EXPORT uint32_t sbp2_read_be16(const uint8_t *buf) {
    if (!buf) {
        return 0U;
    }
    return ((uint32_t)buf[0] << 8) | (uint32_t)buf[1];
}

WASM_EXPORT void sbp2_write_be16(uint8_t *buf, uint32_t val) {
    if (!buf) {
        return;
    }
    buf[0] = (uint8_t)((val >> 8) & 0xFFU);
    buf[1] = (uint8_t)(val & 0xFFU);
}

WASM_EXPORT uint32_t sbp2_read_be32(const uint8_t *buf) {
    if (!buf) {
        return 0U;
    }
    return ((uint32_t)buf[0] << 24) |
           ((uint32_t)buf[1] << 16) |
           ((uint32_t)buf[2] << 8)  |
           (uint32_t)buf[3];
}

WASM_EXPORT void sbp2_write_be32(uint8_t *buf, uint32_t val) {
    if (!buf) {
        return;
    }
    buf[0] = (uint8_t)((val >> 24) & 0xFFU);
    buf[1] = (uint8_t)((val >> 16) & 0xFFU);
    buf[2] = (uint8_t)((val >> 8) & 0xFFU);
    buf[3] = (uint8_t)(val & 0xFFU);
}

/* Matches octbswap() in sbp2port.h:471 (swaps each 32-bit quadlet in place). */
WASM_EXPORT void sbp2_octbswap(uint8_t *octlet8) {
    uint8_t t;
    if (!octlet8) {
        return;
    }
    /* High quadlet: bytes 0..3 */
    t = octlet8[0]; octlet8[0] = octlet8[3]; octlet8[3] = t;
    t = octlet8[1]; octlet8[1] = octlet8[2]; octlet8[2] = t;
    /* Low quadlet: bytes 4..7 */
    t = octlet8[4]; octlet8[4] = octlet8[7]; octlet8[7] = t;
    t = octlet8[5]; octlet8[5] = octlet8[6]; octlet8[6] = t;
}

/* ---- 32-byte Command Block ORB (sbp2.h ORB_NORMAL_CMD, sbp2scsi.c) ---- */

WASM_EXPORT uint32_t sbp2_encode_cmd_orb(
    uint8_t *out32,
    uint32_t next_hi,
    uint32_t next_lo,
    uint32_t desc_hi,
    uint32_t desc_lo,
    uint32_t notify,
    uint32_t rq_fmt,
    uint32_t dir,
    uint32_t speed,
    uint32_t max_payload,
    uint32_t page_table_present,
    uint32_t page_size,
    uint32_t data_size,
    const uint8_t *cdb,
    uint32_t cdb_len
) {
    uint32_t hi_flags;
    uint32_t orb_info;
    uint32_t copy_len;
    uint32_t i;

    if (!out32) {
        return 0U;
    }

    sbp2_zero_bytes(out32, SBP2_CMD_ORB_SIZE);

    /* Bytes 0..7: NextOrbAddress (8B big-endian) */
    sbp2_write_be32(out32 + 0, next_hi);
    sbp2_write_be32(out32 + 4, next_lo);

    /* Bytes 8..15: DataDescriptor (8B big-endian) */
    sbp2_write_be32(out32 + 8, desc_hi);
    sbp2_write_be32(out32 + 12, desc_lo);

    /* Bytes 16..19: OrbInfo (high 16 flags | low 16 data_size) */
    hi_flags = 0U;
    if (notify) {
        hi_flags |= ORB_NOTIFY_BIT_MASK;
    }
    hi_flags |= ((rq_fmt & 0x03U) << 13) & ORB_RQ_FMT_MASK;
    if (dir) {
        hi_flags |= ORB_DIRECTION_BIT_MASK;
    }
    hi_flags |= ((speed & 0x07U) << 8) & ORB_SPEED_MASK;
    hi_flags |= ((max_payload & 0x0FU) << 4) & ORB_MAX_PAYLOAD_MASK;
    if (page_table_present) {
        hi_flags |= ORB_PAGE_TABLE_BIT_MASK;
    }
    hi_flags |= (page_size & 0x07U) & ORB_PAGE_SIZE_MASK;

    orb_info = (hi_flags << 16) | (data_size & 0xFFFFU);
    sbp2_write_be32(out32 + 16, orb_info);

    /* Bytes 20..31: 12-byte CDB (zero-padded per Sbp2InitializeOrb) */
    if (cdb && cdb_len > 0U) {
        copy_len = (cdb_len > SBP2_ORB_CDB_SIZE) ? SBP2_ORB_CDB_SIZE : cdb_len;
        for (i = 0; i < copy_len; i++) {
            out32[20U + i] = cdb[i];
        }
    }

    return orb_info;
}

/*
 * Decodes a 32-byte big-endian Command Block ORB.
 * out_fields receives 12 uint32_t values:
 *   [0] next_hi, [1] next_lo, [2] desc_hi, [3] desc_lo,
 *   [4] notify, [5] rq_fmt, [6] dir, [7] speed,
 *   [8] max_payload, [9] page_table_present, [10] page_size, [11] data_size
 * out_cdb12 (optional) receives the 12-byte CDB.
 * Returns raw host-order OrbInfo quadlet.
 */
WASM_EXPORT uint32_t sbp2_decode_cmd_orb(
    const uint8_t *in32,
    uint32_t *out_fields,
    uint8_t *out_cdb12
) {
    uint32_t orb_info;
    uint32_t hi_flags;
    uint32_t i;

    if (!in32 || !out_fields) {
        return 0U;
    }

    orb_info = sbp2_read_be32(in32 + 16);
    hi_flags = (orb_info >> 16) & 0xFFFFU;

    out_fields[0]  = sbp2_read_be32(in32 + 0);
    out_fields[1]  = sbp2_read_be32(in32 + 4);
    out_fields[2]  = sbp2_read_be32(in32 + 8);
    out_fields[3]  = sbp2_read_be32(in32 + 12);
    out_fields[4]  = (hi_flags & ORB_NOTIFY_BIT_MASK) ? 1U : 0U;
    out_fields[5]  = (hi_flags & ORB_RQ_FMT_MASK) >> 13;
    out_fields[6]  = (hi_flags & ORB_DIRECTION_BIT_MASK) ? 1U : 0U;
    out_fields[7]  = (hi_flags & ORB_SPEED_MASK) >> 8;
    out_fields[8]  = (hi_flags & ORB_MAX_PAYLOAD_MASK) >> 4;
    out_fields[9]  = (hi_flags & ORB_PAGE_TABLE_BIT_MASK) ? 1U : 0U;
    out_fields[10] = hi_flags & ORB_PAGE_SIZE_MASK;
    out_fields[11] = orb_info & 0xFFFFU;

    if (out_cdb12) {
        for (i = 0; i < SBP2_ORB_CDB_SIZE; i++) {
            out_cdb12[i] = in32[20U + i];
        }
    }

    return orb_info;
}

/* Encodes an SBP-2 Dummy ORB (ORB_DUMMY in sbp2.h, ORB_DUMMY_RQ_FMT_VALUE). */
WASM_EXPORT uint32_t sbp2_encode_dummy_orb(
    uint8_t *out32,
    uint32_t next_hi,
    uint32_t next_lo,
    uint32_t notify
) {
    return sbp2_encode_cmd_orb(
        out32, next_hi, next_lo,
        0xFFFFFFFFU, 0xFFFFFFFFU,
        notify, 3U, 0U, 0U, 0U, 0U, 0U, 0U,
        (const uint8_t *)0, 0U
    );
}

/* ---- 32-byte Management ORB (sbp2.h ORB_MNG/ORB_LOGIN, sbp21394.c) ---- */
/*
 * Note: In NT 5.1 sbp2.h, CMD_ORB_HEADER_SIZE is 0x14 (20 bytes), while all
 * Management ORB structs (ORB_LOGIN, ORB_QUERY_LOGIN, ORB_SET_PASSWORD,
 * ORB_MNG, ORB_TASK_MNG) are 32 bytes: arg0 (8B), arg1 (8B), OrbInfo (4B),
 * LengthInfo/Reserved1 (4B), StatusBlockAddress (8B).
 */

WASM_EXPORT uint32_t sbp2_is_valid_mgmt_func(uint32_t func) {
    switch (func) {
    case TRANSACTION_LOGIN:
    case TRANSACTION_QUERY_LOGINS:
    case TRANSACTION_RECONNECT:
    case TRANSACTION_SET_PASSWORD:
    case TRANSACTION_LOGOUT:
    case TRANSACTION_ABORT_TASK:
    case TRANSACTION_ABORT_TASK_SET:
    case TRANSACTION_LOGICAL_UNIT_RESET:
    case TRANSACTION_TARGET_RESET:
        return 1U;
    default:
        return 0U;
    }
}

WASM_EXPORT uint32_t sbp2_encode_mgmt_orb(
    uint8_t *out32,
    uint32_t func,
    uint32_t notify,
    uint32_t exclusive,
    uint32_t lun_or_login_id,
    uint32_t arg0_hi,
    uint32_t arg0_lo,
    uint32_t arg1_hi,
    uint32_t arg1_lo,
    uint32_t password_len,
    uint32_t response_len,
    uint32_t status_hi,
    uint32_t status_lo
) {
    uint32_t hi_flags;
    uint32_t orb_info;
    uint32_t length_info;

    if (!out32 || !sbp2_is_valid_mgmt_func(func)) {
        return 0U;
    }

    sbp2_zero_bytes(out32, SBP2_MGMT_ORB_SIZE);

    /* Bytes 0..7: Password / OrbAddress / Reserved */
    sbp2_write_be32(out32 + 0, arg0_hi);
    sbp2_write_be32(out32 + 4, arg0_lo);

    /* Bytes 8..15: LoginResponseAddress / QueryResponseAddress / Reserved */
    sbp2_write_be32(out32 + 8, arg1_hi);
    sbp2_write_be32(out32 + 12, arg1_lo);

    /* Bytes 16..19: OrbInfo (sbp21394.c:1442-1496) */
    hi_flags = ORB_MNG_RQ_FMT_VALUE;
    if (notify) {
        hi_flags |= ORB_NOTIFY_BIT_MASK;
    }
    if (exclusive) {
        hi_flags |= ORB_MNG_EXCLUSIVE_BIT_MASK;
    }
    hi_flags |= (func & 0x0FU);
    orb_info = (hi_flags << 16) | (lun_or_login_id & 0xFFFFU);
    sbp2_write_be32(out32 + 16, orb_info);

    /* Bytes 20..23: LengthInfo (password_len << 16 | response_len) */
    length_info = ((password_len & 0xFFFFU) << 16) | (response_len & 0xFFFFU);
    sbp2_write_be32(out32 + 20, length_info);

    /* Bytes 24..31: StatusBlockAddress */
    sbp2_write_be32(out32 + 24, status_hi);
    sbp2_write_be32(out32 + 28, status_lo);

    return orb_info;
}

/*
 * Decodes a 32-byte big-endian Management ORB.
 * out_fields receives 13 uint32_t values:
 *   [0] func, [1] notify, [2] exclusive, [3] rq_fmt, [4] lun_or_login_id,
 *   [5] arg0_hi, [6] arg0_lo, [7] arg1_hi, [8] arg1_lo,
 *   [9] password_len, [10] response_len, [11] status_hi, [12] status_lo
 * Returns raw host-order OrbInfo quadlet.
 */
WASM_EXPORT uint32_t sbp2_decode_mgmt_orb(
    const uint8_t *in32,
    uint32_t *out_fields
) {
    uint32_t orb_info;
    uint32_t hi_flags;
    uint32_t length_info;

    if (!in32 || !out_fields) {
        return 0U;
    }

    orb_info = sbp2_read_be32(in32 + 16);
    hi_flags = (orb_info >> 16) & 0xFFFFU;
    length_info = sbp2_read_be32(in32 + 20);

    out_fields[0]  = hi_flags & 0xFFU;
    out_fields[1]  = (hi_flags & ORB_NOTIFY_BIT_MASK) ? 1U : 0U;
    out_fields[2]  = (hi_flags & ORB_MNG_EXCLUSIVE_BIT_MASK) ? 1U : 0U;
    out_fields[3]  = (hi_flags & ORB_RQ_FMT_MASK) >> 13;
    out_fields[4]  = orb_info & 0xFFFFU;
    out_fields[5]  = sbp2_read_be32(in32 + 0);
    out_fields[6]  = sbp2_read_be32(in32 + 4);
    out_fields[7]  = sbp2_read_be32(in32 + 8);
    out_fields[8]  = sbp2_read_be32(in32 + 12);
    out_fields[9]  = (length_info >> 16) & 0xFFFFU;
    out_fields[10] = length_info & 0xFFFFU;
    out_fields[11] = sbp2_read_be32(in32 + 24);
    out_fields[12] = sbp2_read_be32(in32 + 28);

    return orb_info;
}

/* ---- 8-byte Status Block (STATUS_FIFO_BLOCK, sbp21394.c, util.c) ---- */

/*
 * Decodes the first 8 bytes (2 quadlets) of an SBP-2 big-endian Status Block.
 * out_fields receives 7 uint32_t values:
 *   [0] src (unsolicited), [1] resp (2-bit), [2] dead, [3] len (3-bit),
 *   [4] sbp_status (8-bit), [5] orb_off_hi16, [6] orb_off_lo32
 * Returns the decoded 16-bit header word.
 */
WASM_EXPORT uint32_t sbp2_decode_status_block(
    const uint8_t *in8,
    uint32_t *out_fields
) {
    uint32_t hdr;
    uint32_t orb_hi16;
    uint32_t orb_lo32;

    if (!in8 || !out_fields) {
        return 0U;
    }

    hdr = sbp2_read_be16(in8 + 0);
    orb_hi16 = sbp2_read_be16(in8 + 2);
    orb_lo32 = sbp2_read_be32(in8 + 4);

    out_fields[0] = (hdr & STATUS_BLOCK_UNSOLICITED_BIT_MASK) ? 1U : 0U;
    out_fields[1] = (hdr & STATUS_BLOCK_RESP_MASK) >> 12;
    out_fields[2] = (hdr & STATUS_BLOCK_DEAD_BIT_MASK) ? 1U : 0U;
    out_fields[3] = (hdr & STATUS_BLOCK_LEN_MASK) >> 8;
    out_fields[4] = hdr & STATUS_BLOCK_SBP_STATUS_MASK;
    out_fields[5] = orb_hi16;
    out_fields[6] = orb_lo32;

    return hdr;
}

/*
 * Maps decoded SBP-2 status fields to SRB_STATUS_* (srb.h).
 * Mirrors Sbp2GlobalStatusCallback (sbp21394.c:2343-2425) and the
 * protocol/request error cases in CheckStatusResponseValue (util.c:1165).
 */
WASM_EXPORT uint32_t sbp2_status_to_srb_status(
    uint32_t src,
    uint32_t resp,
    uint32_t dead,
    uint32_t len,
    uint32_t sbp_status
) {
    uint32_t code = sbp_status & 0xFFU;

    if (src) {
        return SRB_STATUS_ERROR;
    }

    if (resp == SBP2_RESP_TRANSPORT_FAILURE) {
        switch (code & 0x0FU) {
        case 0x02U: /* time out */
            return SRB_STATUS_TIMEOUT;
        case 0x04U: /* busy retry limit exceeded */
            return SRB_STATUS_BUSY;
        case 0x09U: /* rejected */
            return SRB_STATUS_MESSAGE_REJECTED;
        case 0x0DU: /* data error */
            return SRB_STATUS_PARITY_ERROR;
        default:
            return SRB_STATUS_ERROR;
        }
    }

    if (resp == SBP2_RESP_ILLEGAL_REQUEST) {
        return SRB_STATUS_INVALID_REQUEST;
    }

    /* Annex B.2 / sbp21394.c:2343: len > 1 means sense data / error status. */
    if (len > 1U) {
        return SRB_STATUS_ERROR;
    }

    /* sbp21394.c:2408: resp == 3 (vendor dependent) treated as success. */
    if (resp == SBP2_RESP_VENDOR_DEPENDENT) {
        return SRB_STATUS_SUCCESS;
    }

    /* resp == 0 (REQUEST_COMPLETE): inspect sbp_status. */
    switch (code) {
    case 0x00U: /* no additional status */
    case 0x11U: /* dummy ORB completed */
        return SRB_STATUS_SUCCESS;
    case 0x01U: /* request type not supported */
    case 0x02U: /* speed not supported */
    case 0x03U: /* page size not supported */
        return SRB_STATUS_INVALID_REQUEST;
    case 0x04U: /* access denied */
    case 0x05U: /* LUN not supported */
        return SRB_STATUS_INVALID_LUN;
    case 0x07U: /* insufficient resources */
    case 0x08U:
        return SRB_STATUS_BUSY;
    case 0x09U: /* function rejected */
        return SRB_STATUS_BAD_FUNCTION;
    case 0x10U: /* login id not recognized */
        return SRB_STATUS_NO_DEVICE;
    default:
        return dead ? SRB_STATUS_ABORTED : SRB_STATUS_ERROR;
    }
}

/*
 * Maps decoded SBP-2 status fields to NTSTATUS, matching
 * CheckStatusResponseValue() in util.c:1165-1315 (with the resp field
 * properly shifted right by 12 bits).
 */
WASM_EXPORT uint32_t sbp2_status_to_ntstatus(
    uint32_t src,
    uint32_t resp,
    uint32_t dead,
    uint32_t len,
    uint32_t sbp_status
) {
    uint32_t code = sbp_status & 0xFFU;
    (void)dead;
    (void)len;

    if (src) {
        return STATUS_NOT_FOUND;
    }

    if (resp == SBP2_RESP_TRANSPORT_FAILURE) {
        switch (code & 0x0FU) {
        case 0x02U: /* time out */
        case 0x0CU: /* conflict error */
        case 0x0DU: /* data error */
            return STATUS_DEVICE_PROTOCOL_ERROR;
        case 0x04U: /* busy retry limit exceeded */
            return STATUS_DEVICE_BUSY;
        case 0x09U: /* rejected */
            return STATUS_INVALID_DEVICE_REQUEST;
        case 0x0EU: /* type error */
            return STATUS_INVALID_PARAMETER;
        case 0x0FU: /* address error */
            return STATUS_INVALID_ADDRESS;
        default:
            return STATUS_UNSUCCESSFUL;
        }
    }

    if (resp == SBP2_RESP_ILLEGAL_REQUEST) {
        return STATUS_ILLEGAL_FUNCTION;
    }

    if (resp == SBP2_RESP_REQUEST_COMPLETE) {
        switch (code) {
        case 0x00U:
        case 0x11U:
            return STATUS_SUCCESS;
        case 0x01U:
        case 0x02U:
        case 0x03U:
            return STATUS_NOT_SUPPORTED;
        case 0x04U:
        case 0x05U:
            return STATUS_ACCESS_DENIED;
        case 0x07U:
        case 0x08U:
            return STATUS_INSUFFICIENT_RESOURCES;
        case 0x09U:
            return STATUS_ILLEGAL_FUNCTION;
        case 0x10U:
            return STATUS_TRANSACTION_INVALID_ID;
        default:
            return STATUS_UNSUCCESSFUL;
        }
    }

    return STATUS_SUCCESS;
}

/* ---- 8-byte Unrestricted Page Table Element (sbp2.h, sbp2scsi.c) ---- */

WASM_EXPORT uint32_t sbp2_encode_pte(
    uint8_t *out8,
    uint32_t seg_len,
    uint32_t addr_hi16,
    uint32_t addr_lo32
) {
    if (!out8 || seg_len > SBP2_MAX_DIRECT_BUFFER_SIZE) {
        return 0U;
    }
    sbp2_write_be16(out8 + 0, seg_len);
    sbp2_write_be16(out8 + 2, addr_hi16);
    sbp2_write_be32(out8 + 4, addr_lo32);
    return 1U;
}

/*
 * Decodes an 8-byte big-endian unrestricted page table element.
 * out_fields receives 3 uint32_t values:
 *   [0] seg_len (16-bit), [1] addr_hi16, [2] addr_lo32
 * Returns seg_len.
 */
WASM_EXPORT uint32_t sbp2_decode_pte(
    const uint8_t *in8,
    uint32_t *out_fields
) {
    uint32_t seg_len;
    if (!in8 || !out_fields) {
        return 0U;
    }
    seg_len = sbp2_read_be16(in8 + 0);
    out_fields[0] = seg_len;
    out_fields[1] = sbp2_read_be16(in8 + 2);
    out_fields[2] = sbp2_read_be32(in8 + 4);
    return seg_len;
}

/*
 * Walks an unrestricted page table of num_entries 8-byte elements.
 * Writes the summed byte length to *out_total_bytes (saturating at UINT32_MAX).
 * Returns count of non-zero-length segments.
 */
WASM_EXPORT uint32_t sbp2_walk_page_table(
    const uint8_t *table,
    uint32_t num_entries,
    uint32_t *out_total_bytes
) {
    uint32_t i;
    uint32_t total = 0U;
    uint32_t active = 0U;
    uint32_t seg_len;

    if (!table || !out_total_bytes) {
        return 0U;
    }

    for (i = 0; i < num_entries; i++) {
        seg_len = sbp2_read_be16(table + (i * SBP2_PTE_SIZE));
        if (seg_len > 0U) {
            active++;
            if (total > (0xFFFFFFFFU - seg_len)) {
                total = 0xFFFFFFFFU;
            } else {
                total += seg_len;
            }
        }
    }

    *out_total_bytes = total;
    return active;
}

/*
 * Builds an unrestricted page table splitting total_len bytes starting at
 * 48-bit (base_hi16, base_lo32) into segments of at most max_seg_size bytes
 * (0 defaults to SBP2_DEFAULT_MAX_SEGMENT_SIZE = 32768, matching sbp2scsi.c).
 * Returns the number of PTEs written, or 0 on error or insufficient capacity.
 */
WASM_EXPORT uint32_t sbp2_build_page_table(
    uint8_t *out_table,
    uint32_t max_entries,
    uint32_t base_hi16,
    uint32_t base_lo32,
    uint32_t total_len,
    uint32_t max_seg_size
) {
    uint32_t remaining = total_len;
    uint32_t hi = base_hi16 & 0xFFFFU;
    uint32_t lo = base_lo32;
    uint32_t seg_cap = max_seg_size;
    uint32_t count = 0U;
    uint32_t chunk;
    uint32_t next_lo;

    if (!out_table || max_entries == 0U || total_len == 0U) {
        return 0U;
    }

    if (seg_cap == 0U) {
        seg_cap = SBP2_DEFAULT_MAX_SEGMENT_SIZE;
    } else if (seg_cap > SBP2_MAX_DIRECT_BUFFER_SIZE) {
        seg_cap = SBP2_MAX_DIRECT_BUFFER_SIZE;
    }

    while (remaining > 0U) {
        if (count >= max_entries) {
            return 0U;
        }
        chunk = (remaining > seg_cap) ? seg_cap : remaining;
        sbp2_encode_pte(out_table + (count * SBP2_PTE_SIZE), chunk, hi, lo);
        count++;
        remaining -= chunk;
        next_lo = lo + chunk;
        if (next_lo < lo) {
            hi = (hi + 1U) & 0xFFFFU;
        }
        lo = next_lo;
    }

    return count;
}
