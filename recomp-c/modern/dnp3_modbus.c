/*
 * Modern Modbus TCP (MBAP 7-byte header) and Modbus RTU (CRC-16/MODBUS 0xA001)
 * industrial protocol frame codec ported to standalone C for wasm32-freestanding.
 *
 * Specifications:
 *   - Modbus Application Protocol Specification V1.1b3:
 *       FC 0x01: Read Coils (quantity 1..2000)
 *       FC 0x02: Read Discrete Inputs (quantity 1..2000)
 *       FC 0x03: Read Holding Registers (quantity 1..125)
 *       FC 0x04: Read Input Registers (quantity 1..125)
 *       FC 0x05: Write Single Coil (0xFF00 ON, 0x0000 OFF)
 *       FC 0x06: Write Single Register
 *       FC 0x0F: Write Multiple Coils (quantity 1..1968)
 *       FC 0x10: Write Multiple Registers (quantity 1..123)
 *       Exception Responses: (FC | 0x80), exception code
 *   - Modbus Messaging on TCP/IP Implementation Guide V1.0b:
 *       7-byte MBAP header: tx_id (2 BE), proto_id (2 BE, 0), length (2 BE), unit_id (1)
 *       Maximum ADU length: 260 bytes (7-byte MBAP + 253-byte PDU)
 *   - Modbus over Serial Line Specification V1.02 (RTU mode):
 *       ADU: addr (1), PDU (1..253), CRC-16/MODBUS (2 LE)
 *       CRC-16/MODBUS: reflected polynomial 0xA001, init 0xFFFF, xorout 0x0000
 *       Check value for ASCII "123456789": 0x4B37
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No signed char ABI parameters (BYTE / uint8_t only).
 *   - Plain ASCII only. No fake stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (ILP32 wasm32 layout) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module ABI & static scratch buffers ---- */

#define MODBUS_ABI_VERSION          0x00010000u
#define MODBUS_SCRATCH_SIZE         4096u
#define MODBUS_FRAME_BUF_SIZE       512u
#define MODBUS_STR_BUF_SIZE         128u

static BYTE g_mb_scratch[MODBUS_SCRATCH_SIZE];
static BYTE g_mb_frame_buf[MODBUS_FRAME_BUF_SIZE];
static BYTE g_mb_pdu_buf[260u];

/* ---- Status / error codes ---- */

#define MB_OK                        0
#define MB_ERR_INVALID              -1
#define MB_ERR_BUFFER_SMALL         -2
#define MB_ERR_TRUNCATED            -3
#define MB_ERR_BAD_PROTO_ID         -4
#define MB_ERR_BAD_LENGTH           -5
#define MB_ERR_BAD_CRC              -6
#define MB_ERR_BAD_ADDR             -7
#define MB_ERR_BAD_FC               -8
#define MB_ERR_BAD_QTY              -9
#define MB_ERR_BAD_VALUE            -10
#define MB_ERR_BAD_BYTE_COUNT       -11
#define MB_ERR_EXCEPTION            -12
#define MB_ERR_NOT_FOUND            -13

/* ---- Modbus protocol constants ---- */

#define MB_MBAP_LEN                 7u
#define MB_PROTO_ID_TCP             0u
#define MB_MAX_PDU_LEN              253u
#define MB_MIN_PDU_LEN              1u
#define MB_MAX_TCP_ADU_LEN          260u    /* 7 + 253 */
#define MB_MIN_TCP_ADU_LEN          8u      /* 7 + 1 */
#define MB_MAX_RTU_ADU_LEN          256u    /* 1 + 253 + 2 */
#define MB_MIN_RTU_ADU_LEN          4u      /* 1 + 1 + 2 */
#define MB_MAX_RTU_ADDR             247u

/* Function codes */
#define MB_FC_READ_COILS            0x01u
#define MB_FC_READ_DISCRETE_INPUTS  0x02u
#define MB_FC_READ_HOLDING_REGS     0x03u
#define MB_FC_READ_INPUT_REGS       0x04u
#define MB_FC_WRITE_SINGLE_COIL     0x05u
#define MB_FC_WRITE_SINGLE_REG      0x06u
#define MB_FC_WRITE_MULTIPLE_COILS  0x0Fu
#define MB_FC_WRITE_MULTIPLE_REGS   0x10u
#define MB_FC_EXCEPTION_MASK        0x80u

/* Quantity limits per Modbus spec V1.1b3 */
#define MB_MAX_READ_COILS           2000u
#define MB_MAX_READ_DISCRETE        2000u
#define MB_MAX_READ_REGS            125u
#define MB_MAX_WRITE_COILS          1968u
#define MB_MAX_WRITE_REGS           123u

/* Single coil values */
#define MB_COIL_ON                  0xFF00u
#define MB_COIL_OFF                 0x0000u

/* Standard exception codes */
#define MB_EXC_ILLEGAL_FUNCTION     0x01u
#define MB_EXC_ILLEGAL_DATA_ADDR    0x02u
#define MB_EXC_ILLEGAL_DATA_VALUE   0x03u
#define MB_EXC_SERVER_FAILURE       0x04u
#define MB_EXC_ACKNOWLEDGE          0x05u
#define MB_EXC_SERVER_BUSY          0x06u
#define MB_EXC_NEG_ACKNOWLEDGE      0x07u
#define MB_EXC_MEMORY_PARITY        0x08u
#define MB_EXC_GATEWAY_PATH         0x0Au
#define MB_EXC_GATEWAY_TARGET       0x0Bu

/* ---- CRC-16/MODBUS constants ---- */

#define MB_CRC16_INIT               0xFFFFu
#define MB_CRC16_POLY_REF           0xA001u

/* ---- Internal memory helpers (no libc imports) ---- */

INTERNAL void mb_copy_bytes(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    volatile BYTE *vdst = dst;
    for (i = 0u; i < len; i++) {
        vdst[i] = src[i];
    }
}

INTERNAL void mb_zero_bytes(BYTE *dst, DWORD len) {
    DWORD i;
    volatile BYTE *vdst = dst;
    for (i = 0u; i < len; i++) {
        vdst[i] = 0u;
    }
}

INTERNAL DWORD mb_cstr_len(const char *s) {
    DWORD n = 0u;
    if (!s) {
        return 0u;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL WORD mb_read_be16(const BYTE *p) {
    return (WORD)(((DWORD)p[0] << 8) | (DWORD)p[1]);
}

INTERNAL void mb_write_be16(BYTE *p, WORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

INTERNAL WORD mb_read_le16(const BYTE *p) {
    return (WORD)((DWORD)p[0] | ((DWORD)p[1] << 8));
}

INTERNAL void mb_write_le16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL DWORD mb_coil_byte_count(DWORD qty) {
    return (qty + 7u) / 8u;
}

/* ---- Structs for parsed headers / requests / responses ---- */

typedef struct MbapHeader {
    WORD tx_id;
    WORD proto_id;
    WORD length;
    BYTE unit_id;
    BYTE reserved;
} MbapHeader;

typedef struct RtuFrameInfo {
    BYTE  addr;
    BYTE  fc;
    WORD  crc_frame;
    WORD  crc_calc;
    DWORD pdu_offset;
    DWORD pdu_len;
} RtuFrameInfo;

typedef struct ReadReq {
    BYTE  fc;
    BYTE  reserved;
    WORD  start_addr;
    WORD  quantity;
} ReadReq;

typedef struct SingleWrite {
    BYTE  fc;
    BYTE  reserved;
    WORD  addr;
    WORD  value;
} SingleWrite;

typedef struct MultiWriteInfo {
    BYTE  fc;
    BYTE  byte_count;
    WORD  start_addr;
    WORD  quantity;
    DWORD data_offset;
    DWORD data_len;
} MultiWriteInfo;

typedef struct ExceptionInfo {
    BYTE  raw_fc;
    BYTE  base_fc;
    BYTE  exc_code;
    BYTE  reserved;
} ExceptionInfo;

/* ---- ABI and static buffer accessors ---- */

WASM_EXPORT DWORD modbus_get_abi_version(void) {
    return MODBUS_ABI_VERSION;
}

WASM_EXPORT BYTE *modbus_get_scratch_ptr(void) {
    return g_mb_scratch;
}

WASM_EXPORT DWORD modbus_get_scratch_size(void) {
    return MODBUS_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *modbus_get_frame_buf_ptr(void) {
    return g_mb_frame_buf;
}

WASM_EXPORT DWORD modbus_get_frame_buf_size(void) {
    return MODBUS_FRAME_BUF_SIZE;
}

WASM_EXPORT BYTE *modbus_get_pdu_buf_ptr(void) {
    return g_mb_pdu_buf;
}

WASM_EXPORT DWORD modbus_get_pdu_buf_size(void) {
    return (DWORD)sizeof(g_mb_pdu_buf);
}

/* ---- CRC-16/MODBUS (reflected poly 0xA001, init 0xFFFF, xorout 0) ---- */

WASM_EXPORT WORD modbus_crc16_init(void) {
    return MB_CRC16_INIT;
}

WASM_EXPORT WORD modbus_crc16_update(WORD crc, const BYTE *data, DWORD len) {
    DWORD i;
    DWORD b;
    WORD cur = crc;
    if (!data && len != 0u) {
        return cur;
    }
    for (i = 0u; i < len; i++) {
        cur ^= (WORD)data[i];
        for (b = 0u; b < 8u; b++) {
            if ((cur & 0x0001u) != 0u) {
                cur = (WORD)((cur >> 1) ^ MB_CRC16_POLY_REF);
            } else {
                cur = (WORD)(cur >> 1);
            }
        }
    }
    return cur;
}

WASM_EXPORT WORD modbus_crc16_final(WORD crc) {
    return crc;
}

WASM_EXPORT WORD modbus_crc16(const BYTE *data, DWORD len) {
    return modbus_crc16_update(MB_CRC16_INIT, data, len);
}

/* ---- Modbus TCP MBAP 7-byte header encode / decode ---- */

WASM_EXPORT LONG modbus_mbap_encode(
    BYTE *out,
    DWORD out_cap,
    WORD  tx_id,
    WORD  proto_id,
    WORD  length,
    BYTE  unit_id
) {
    if (!out) {
        return MB_ERR_INVALID;
    }
    if (out_cap < MB_MBAP_LEN) {
        return MB_ERR_BUFFER_SMALL;
    }
    if (proto_id != MB_PROTO_ID_TCP) {
        return MB_ERR_BAD_PROTO_ID;
    }
    if (length < 2u || length > (1u + MB_MAX_PDU_LEN)) {
        return MB_ERR_BAD_LENGTH;
    }
    mb_write_be16(out + 0, tx_id);
    mb_write_be16(out + 2, proto_id);
    mb_write_be16(out + 4, length);
    out[6] = unit_id;
    return (LONG)MB_MBAP_LEN;
}

WASM_EXPORT LONG modbus_mbap_decode(
    const BYTE *buf,
    DWORD       len,
    MbapHeader *out_hdr
) {
    WORD proto_id;
    WORD mbap_len;
    if (!buf || !out_hdr) {
        return MB_ERR_INVALID;
    }
    if (len < MB_MBAP_LEN) {
        return MB_ERR_TRUNCATED;
    }
    proto_id = mb_read_be16(buf + 2);
    if (proto_id != MB_PROTO_ID_TCP) {
        return MB_ERR_BAD_PROTO_ID;
    }
    mbap_len = mb_read_be16(buf + 4);
    if (mbap_len < 2u || mbap_len > (1u + MB_MAX_PDU_LEN)) {
        return MB_ERR_BAD_LENGTH;
    }
    out_hdr->tx_id    = mb_read_be16(buf + 0);
    out_hdr->proto_id = proto_id;
    out_hdr->length   = mbap_len;
    out_hdr->unit_id  = buf[6];
    out_hdr->reserved = 0u;
    return (LONG)MB_MBAP_LEN;
}

/* ---- Modbus TCP full ADU frame encode / decode ---- */

WASM_EXPORT LONG modbus_tcp_encode(
    BYTE       *out,
    DWORD       out_cap,
    WORD        tx_id,
    BYTE        unit_id,
    const BYTE *pdu,
    DWORD       pdu_len
) {
    DWORD total_len;
    WORD  mbap_len;
    if (!out || !pdu) {
        return MB_ERR_INVALID;
    }
    if (pdu_len < MB_MIN_PDU_LEN || pdu_len > MB_MAX_PDU_LEN) {
        return MB_ERR_BAD_LENGTH;
    }
    total_len = MB_MBAP_LEN + pdu_len;
    if (out_cap < total_len) {
        return MB_ERR_BUFFER_SMALL;
    }
    mbap_len = (WORD)(1u + pdu_len);
    mb_write_be16(out + 0, tx_id);
    mb_write_be16(out + 2, MB_PROTO_ID_TCP);
    mb_write_be16(out + 4, mbap_len);
    out[6] = unit_id;
    mb_copy_bytes(out + MB_MBAP_LEN, pdu, pdu_len);
    return (LONG)total_len;
}

WASM_EXPORT LONG modbus_tcp_decode(
    const BYTE *frame,
    DWORD       frame_len,
    MbapHeader *out_hdr,
    BYTE       *out_pdu,
    DWORD       out_pdu_cap
) {
    MbapHeader hdr;
    LONG rc;
    DWORD pdu_len;
    DWORD total_len;
    if (!frame || !out_hdr) {
        return MB_ERR_INVALID;
    }
    rc = modbus_mbap_decode(frame, frame_len, &hdr);
    if (rc < 0) {
        return rc;
    }
    pdu_len = (DWORD)(hdr.length - 1u);
    total_len = MB_MBAP_LEN + pdu_len;
    if (frame_len < total_len) {
        return MB_ERR_TRUNCATED;
    }
    if (frame_len > total_len) {
        return MB_ERR_BAD_LENGTH;
    }
    if (out_pdu) {
        if (out_pdu_cap < pdu_len) {
            return MB_ERR_BUFFER_SMALL;
        }
        mb_copy_bytes(out_pdu, frame + MB_MBAP_LEN, pdu_len);
    }
    *out_hdr = hdr;
    return (LONG)pdu_len;
}

/* ---- Modbus RTU frame encode / verify / decode ---- */

WASM_EXPORT LONG modbus_rtu_encode(
    BYTE       *out,
    DWORD       out_cap,
    BYTE        addr,
    const BYTE *pdu,
    DWORD       pdu_len
) {
    DWORD payload_len;
    DWORD total_len;
    WORD  crc;
    if (!out || !pdu) {
        return MB_ERR_INVALID;
    }
    if ((DWORD)addr > MB_MAX_RTU_ADDR) {
        return MB_ERR_BAD_ADDR;
    }
    if (pdu_len < MB_MIN_PDU_LEN || pdu_len > MB_MAX_PDU_LEN) {
        return MB_ERR_BAD_LENGTH;
    }
    payload_len = 1u + pdu_len;
    total_len = payload_len + 2u;
    if (out_cap < total_len) {
        return MB_ERR_BUFFER_SMALL;
    }
    out[0] = addr;
    mb_copy_bytes(out + 1, pdu, pdu_len);
    crc = modbus_crc16(out, payload_len);
    mb_write_le16(out + payload_len, crc);
    return (LONG)total_len;
}

WASM_EXPORT LONG modbus_rtu_verify(const BYTE *frame, DWORD frame_len) {
    WORD crc_frame;
    WORD crc_calc;
    DWORD payload_len;
    if (!frame) {
        return MB_ERR_INVALID;
    }
    if (frame_len < MB_MIN_RTU_ADU_LEN) {
        return MB_ERR_TRUNCATED;
    }
    if (frame_len > MB_MAX_RTU_ADU_LEN) {
        return MB_ERR_BAD_LENGTH;
    }
    payload_len = frame_len - 2u;
    crc_frame = mb_read_le16(frame + payload_len);
    crc_calc  = modbus_crc16(frame, payload_len);
    if (crc_frame != crc_calc) {
        return MB_ERR_BAD_CRC;
    }
    return MB_OK;
}

WASM_EXPORT LONG modbus_rtu_decode(
    const BYTE   *frame,
    DWORD         frame_len,
    RtuFrameInfo *out_info,
    BYTE         *out_pdu,
    DWORD         out_pdu_cap
) {
    DWORD payload_len;
    DWORD pdu_len;
    WORD  crc_frame;
    WORD  crc_calc;
    if (!frame || !out_info) {
        return MB_ERR_INVALID;
    }
    if (frame_len < MB_MIN_RTU_ADU_LEN) {
        return MB_ERR_TRUNCATED;
    }
    if (frame_len > MB_MAX_RTU_ADU_LEN) {
        return MB_ERR_BAD_LENGTH;
    }
    if ((DWORD)frame[0] > MB_MAX_RTU_ADDR) {
        return MB_ERR_BAD_ADDR;
    }
    payload_len = frame_len - 2u;
    pdu_len = payload_len - 1u;
    crc_frame = mb_read_le16(frame + payload_len);
    crc_calc  = modbus_crc16(frame, payload_len);
    out_info->addr       = frame[0];
    out_info->fc         = frame[1];
    out_info->crc_frame  = crc_frame;
    out_info->crc_calc   = crc_calc;
    out_info->pdu_offset = 1u;
    out_info->pdu_len    = pdu_len;
    if (crc_frame != crc_calc) {
        return MB_ERR_BAD_CRC;
    }
    if (out_pdu) {
        if (out_pdu_cap < pdu_len) {
            return MB_ERR_BUFFER_SMALL;
        }
        mb_copy_bytes(out_pdu, frame + 1, pdu_len);
    }
    return (LONG)pdu_len;
}

/* ---- Coil bit helpers ---- */

WASM_EXPORT LONG modbus_coil_get_bit(
    const BYTE *coil_bytes,
    DWORD       byte_count,
    DWORD       index
) {
    DWORD byte_idx;
    DWORD bit_idx;
    if (!coil_bytes) {
        return MB_ERR_INVALID;
    }
    byte_idx = index >> 3;
    bit_idx  = index & 7u;
    if (byte_idx >= byte_count) {
        return MB_ERR_BAD_VALUE;
    }
    return (LONG)((coil_bytes[byte_idx] >> bit_idx) & 1u);
}

WASM_EXPORT LONG modbus_coil_set_bit(
    BYTE  *coil_bytes,
    DWORD  byte_count,
    DWORD  index,
    DWORD  value
) {
    DWORD byte_idx;
    DWORD bit_idx;
    BYTE  mask;
    if (!coil_bytes) {
        return MB_ERR_INVALID;
    }
    byte_idx = index >> 3;
    bit_idx  = index & 7u;
    if (byte_idx >= byte_count) {
        return MB_ERR_BAD_VALUE;
    }
    mask = (BYTE)(1u << bit_idx);
    if (value != 0u) {
        coil_bytes[byte_idx] = (BYTE)(coil_bytes[byte_idx] | mask);
    } else {
        coil_bytes[byte_idx] = (BYTE)(coil_bytes[byte_idx] & (BYTE)(~mask));
    }
    return MB_OK;
}

/* ---- Exception response PDU encode / decode ---- */

WASM_EXPORT LONG modbus_pdu_is_exception(const BYTE *pdu, DWORD pdu_len) {
    if (!pdu || pdu_len < 1u) {
        return MB_ERR_INVALID;
    }
    return ((pdu[0] & MB_FC_EXCEPTION_MASK) != 0u) ? 1 : 0;
}

WASM_EXPORT LONG modbus_pdu_build_exception(
    BYTE  *out,
    DWORD  out_cap,
    BYTE   fc,
    BYTE   exc_code
) {
    if (!out) {
        return MB_ERR_INVALID;
    }
    if (out_cap < 2u) {
        return MB_ERR_BUFFER_SMALL;
    }
    out[0] = (BYTE)(fc | MB_FC_EXCEPTION_MASK);
    out[1] = exc_code;
    return 2;
}

WASM_EXPORT LONG modbus_pdu_parse_exception(
    const BYTE    *pdu,
    DWORD          pdu_len,
    ExceptionInfo *out_info
) {
    if (!pdu || !out_info) {
        return MB_ERR_INVALID;
    }
    if (pdu_len < 2u) {
        return MB_ERR_TRUNCATED;
    }
    if ((pdu[0] & MB_FC_EXCEPTION_MASK) == 0u) {
        return MB_ERR_BAD_FC;
    }
    out_info->raw_fc   = pdu[0];
    out_info->base_fc  = (BYTE)(pdu[0] & 0x7Fu);
    out_info->exc_code = pdu[1];
    out_info->reserved = 0u;
    return MB_OK;
}

/* ---- Generic read request builder / parser (FC 01, 02, 03, 04) ---- */

INTERNAL LONG mb_build_read_req(
    BYTE  *out,
    DWORD  out_cap,
    BYTE   fc,
    WORD   start_addr,
    WORD   quantity,
    DWORD  max_qty
) {
    if (!out) {
        return MB_ERR_INVALID;
    }
    if (out_cap < 5u) {
        return MB_ERR_BUFFER_SMALL;
    }
    if ((DWORD)quantity < 1u || (DWORD)quantity > max_qty) {
        return MB_ERR_BAD_QTY;
    }
    out[0] = fc;
    mb_write_be16(out + 1, start_addr);
    mb_write_be16(out + 3, quantity);
    return 5;
}

INTERNAL LONG mb_parse_read_req(
    const BYTE *pdu,
    DWORD       pdu_len,
    BYTE        expected_fc,
    DWORD       max_qty,
    ReadReq    *out_req
) {
    WORD qty;
    if (!pdu || !out_req) {
        return MB_ERR_INVALID;
    }
    if (pdu_len < 5u) {
        return MB_ERR_TRUNCATED;
    }
    if (pdu[0] != expected_fc) {
        return MB_ERR_BAD_FC;
    }
    if (pdu_len != 5u) {
        return MB_ERR_BAD_LENGTH;
    }
    qty = mb_read_be16(pdu + 3);
    if ((DWORD)qty < 1u || (DWORD)qty > max_qty) {
        return MB_ERR_BAD_QTY;
    }
    out_req->fc         = pdu[0];
    out_req->reserved   = 0u;
    out_req->start_addr = mb_read_be16(pdu + 1);
    out_req->quantity   = qty;
    return MB_OK;
}

INTERNAL LONG mb_build_bit_read_resp(
    BYTE       *out,
    DWORD       out_cap,
    BYTE        fc,
    const BYTE *bits,
    DWORD       byte_count
) {
    DWORD total;
    if (!out || (!bits && byte_count != 0u)) {
        return MB_ERR_INVALID;
    }
    if (byte_count < 1u || byte_count > 250u) {
        return MB_ERR_BAD_BYTE_COUNT;
    }
    total = 2u + byte_count;
    if (out_cap < total) {
        return MB_ERR_BUFFER_SMALL;
    }
    out[0] = fc;
    out[1] = (BYTE)byte_count;
    mb_copy_bytes(out + 2, bits, byte_count);
    return (LONG)total;
}

INTERNAL LONG mb_parse_bit_read_resp(
    const BYTE *pdu,
    DWORD       pdu_len,
    BYTE        expected_fc,
    BYTE       *out_bits,
    DWORD       out_cap
) {
    DWORD byte_count;
    if (!pdu) {
        return MB_ERR_INVALID;
    }
    if (pdu_len < 2u) {
        return MB_ERR_TRUNCATED;
    }
    if ((pdu[0] & MB_FC_EXCEPTION_MASK) != 0u) {
        return MB_ERR_EXCEPTION;
    }
    if (pdu[0] != expected_fc) {
        return MB_ERR_BAD_FC;
    }
    byte_count = (DWORD)pdu[1];
    if (byte_count < 1u || byte_count > 250u) {
        return MB_ERR_BAD_BYTE_COUNT;
    }
    if (pdu_len != 2u + byte_count) {
        return MB_ERR_BAD_LENGTH;
    }
    if (out_bits) {
        if (out_cap < byte_count) {
            return MB_ERR_BUFFER_SMALL;
        }
        mb_copy_bytes(out_bits, pdu + 2, byte_count);
    }
    return (LONG)byte_count;
}

INTERNAL LONG mb_build_reg_read_resp(
    BYTE       *out,
    DWORD       out_cap,
    BYTE        fc,
    const WORD *regs,
    DWORD       reg_count
) {
    DWORD byte_count;
    DWORD total;
    DWORD i;
    if (!out || !regs) {
        return MB_ERR_INVALID;
    }
    if (reg_count < 1u || reg_count > MB_MAX_READ_REGS) {
        return MB_ERR_BAD_QTY;
    }
    byte_count = reg_count * 2u;
    total = 2u + byte_count;
    if (out_cap < total) {
        return MB_ERR_BUFFER_SMALL;
    }
    out[0] = fc;
    out[1] = (BYTE)byte_count;
    for (i = 0u; i < reg_count; i++) {
        mb_write_be16(out + 2u + i * 2u, regs[i]);
    }
    return (LONG)total;
}

INTERNAL LONG mb_parse_reg_read_resp(
    const BYTE *pdu,
    DWORD       pdu_len,
    BYTE        expected_fc,
    WORD       *out_regs,
    DWORD       out_reg_cap
) {
    DWORD byte_count;
    DWORD reg_count;
    DWORD i;
    if (!pdu) {
        return MB_ERR_INVALID;
    }
    if (pdu_len < 2u) {
        return MB_ERR_TRUNCATED;
    }
    if ((pdu[0] & MB_FC_EXCEPTION_MASK) != 0u) {
        return MB_ERR_EXCEPTION;
    }
    if (pdu[0] != expected_fc) {
        return MB_ERR_BAD_FC;
    }
    byte_count = (DWORD)pdu[1];
    if (byte_count < 2u || (byte_count & 1u) != 0u || byte_count > (MB_MAX_READ_REGS * 2u)) {
        return MB_ERR_BAD_BYTE_COUNT;
    }
    if (pdu_len != 2u + byte_count) {
        return MB_ERR_BAD_LENGTH;
    }
    reg_count = byte_count / 2u;
    if (out_regs) {
        if (out_reg_cap < reg_count) {
            return MB_ERR_BUFFER_SMALL;
        }
        for (i = 0u; i < reg_count; i++) {
            out_regs[i] = mb_read_be16(pdu + 2u + i * 2u);
        }
    }
    return (LONG)reg_count;
}

/* ---- FC 01: Read Coils ---- */

WASM_EXPORT LONG modbus_pdu_build_fc01_req(
    BYTE *out, DWORD out_cap, WORD start_addr, WORD quantity
) {
    return mb_build_read_req(out, out_cap, MB_FC_READ_COILS, start_addr, quantity, MB_MAX_READ_COILS);
}

WASM_EXPORT LONG modbus_pdu_parse_fc01_req(
    const BYTE *pdu, DWORD pdu_len, ReadReq *out_req
) {
    return mb_parse_read_req(pdu, pdu_len, MB_FC_READ_COILS, MB_MAX_READ_COILS, out_req);
}

WASM_EXPORT LONG modbus_pdu_build_fc01_resp(
    BYTE *out, DWORD out_cap, const BYTE *coil_bytes, DWORD byte_count
) {
    return mb_build_bit_read_resp(out, out_cap, MB_FC_READ_COILS, coil_bytes, byte_count);
}

WASM_EXPORT LONG modbus_pdu_parse_fc01_resp(
    const BYTE *pdu, DWORD pdu_len, BYTE *out_bits, DWORD out_cap
) {
    return mb_parse_bit_read_resp(pdu, pdu_len, MB_FC_READ_COILS, out_bits, out_cap);
}

/* ---- FC 02: Read Discrete Inputs ---- */

WASM_EXPORT LONG modbus_pdu_build_fc02_req(
    BYTE *out, DWORD out_cap, WORD start_addr, WORD quantity
) {
    return mb_build_read_req(out, out_cap, MB_FC_READ_DISCRETE_INPUTS, start_addr, quantity, MB_MAX_READ_DISCRETE);
}

WASM_EXPORT LONG modbus_pdu_parse_fc02_req(
    const BYTE *pdu, DWORD pdu_len, ReadReq *out_req
) {
    return mb_parse_read_req(pdu, pdu_len, MB_FC_READ_DISCRETE_INPUTS, MB_MAX_READ_DISCRETE, out_req);
}

WASM_EXPORT LONG modbus_pdu_build_fc02_resp(
    BYTE *out, DWORD out_cap, const BYTE *input_bytes, DWORD byte_count
) {
    return mb_build_bit_read_resp(out, out_cap, MB_FC_READ_DISCRETE_INPUTS, input_bytes, byte_count);
}

WASM_EXPORT LONG modbus_pdu_parse_fc02_resp(
    const BYTE *pdu, DWORD pdu_len, BYTE *out_bits, DWORD out_cap
) {
    return mb_parse_bit_read_resp(pdu, pdu_len, MB_FC_READ_DISCRETE_INPUTS, out_bits, out_cap);
}

/* ---- FC 03: Read Holding Registers ---- */

WASM_EXPORT LONG modbus_pdu_build_fc03_req(
    BYTE *out, DWORD out_cap, WORD start_addr, WORD quantity
) {
    return mb_build_read_req(out, out_cap, MB_FC_READ_HOLDING_REGS, start_addr, quantity, MB_MAX_READ_REGS);
}

WASM_EXPORT LONG modbus_pdu_parse_fc03_req(
    const BYTE *pdu, DWORD pdu_len, ReadReq *out_req
) {
    return mb_parse_read_req(pdu, pdu_len, MB_FC_READ_HOLDING_REGS, MB_MAX_READ_REGS, out_req);
}

WASM_EXPORT LONG modbus_pdu_build_fc03_resp(
    BYTE *out, DWORD out_cap, const WORD *regs, DWORD reg_count
) {
    return mb_build_reg_read_resp(out, out_cap, MB_FC_READ_HOLDING_REGS, regs, reg_count);
}

WASM_EXPORT LONG modbus_pdu_parse_fc03_resp(
    const BYTE *pdu, DWORD pdu_len, WORD *out_regs, DWORD out_reg_cap
) {
    return mb_parse_reg_read_resp(pdu, pdu_len, MB_FC_READ_HOLDING_REGS, out_regs, out_reg_cap);
}

/* ---- FC 04: Read Input Registers ---- */

WASM_EXPORT LONG modbus_pdu_build_fc04_req(
    BYTE *out, DWORD out_cap, WORD start_addr, WORD quantity
) {
    return mb_build_read_req(out, out_cap, MB_FC_READ_INPUT_REGS, start_addr, quantity, MB_MAX_READ_REGS);
}

WASM_EXPORT LONG modbus_pdu_parse_fc04_req(
    const BYTE *pdu, DWORD pdu_len, ReadReq *out_req
) {
    return mb_parse_read_req(pdu, pdu_len, MB_FC_READ_INPUT_REGS, MB_MAX_READ_REGS, out_req);
}

WASM_EXPORT LONG modbus_pdu_build_fc04_resp(
    BYTE *out, DWORD out_cap, const WORD *regs, DWORD reg_count
) {
    return mb_build_reg_read_resp(out, out_cap, MB_FC_READ_INPUT_REGS, regs, reg_count);
}

WASM_EXPORT LONG modbus_pdu_parse_fc04_resp(
    const BYTE *pdu, DWORD pdu_len, WORD *out_regs, DWORD out_reg_cap
) {
    return mb_parse_reg_read_resp(pdu, pdu_len, MB_FC_READ_INPUT_REGS, out_regs, out_reg_cap);
}

/* ---- FC 05: Write Single Coil ---- */

WASM_EXPORT LONG modbus_pdu_build_fc05(
    BYTE *out, DWORD out_cap, WORD output_addr, DWORD on
) {
    if (!out) {
        return MB_ERR_INVALID;
    }
    if (out_cap < 5u) {
        return MB_ERR_BUFFER_SMALL;
    }
    out[0] = MB_FC_WRITE_SINGLE_COIL;
    mb_write_be16(out + 1, output_addr);
    mb_write_be16(out + 3, on ? MB_COIL_ON : MB_COIL_OFF);
    return 5;
}

WASM_EXPORT LONG modbus_pdu_parse_fc05(
    const BYTE *pdu, DWORD pdu_len, SingleWrite *out_w
) {
    WORD val;
    if (!pdu || !out_w) {
        return MB_ERR_INVALID;
    }
    if (pdu_len < 5u) {
        return MB_ERR_TRUNCATED;
    }
    if ((pdu[0] & MB_FC_EXCEPTION_MASK) != 0u) {
        return MB_ERR_EXCEPTION;
    }
    if (pdu[0] != MB_FC_WRITE_SINGLE_COIL) {
        return MB_ERR_BAD_FC;
    }
    if (pdu_len != 5u) {
        return MB_ERR_BAD_LENGTH;
    }
    val = mb_read_be16(pdu + 3);
    if (val != MB_COIL_ON && val != MB_COIL_OFF) {
        return MB_ERR_BAD_VALUE;
    }
    out_w->fc       = pdu[0];
    out_w->reserved = 0u;
    out_w->addr     = mb_read_be16(pdu + 1);
    out_w->value    = val;
    return MB_OK;
}

/* ---- FC 06: Write Single Register ---- */

WASM_EXPORT LONG modbus_pdu_build_fc06(
    BYTE *out, DWORD out_cap, WORD reg_addr, WORD reg_value
) {
    if (!out) {
        return MB_ERR_INVALID;
    }
    if (out_cap < 5u) {
        return MB_ERR_BUFFER_SMALL;
    }
    out[0] = MB_FC_WRITE_SINGLE_REG;
    mb_write_be16(out + 1, reg_addr);
    mb_write_be16(out + 3, reg_value);
    return 5;
}

WASM_EXPORT LONG modbus_pdu_parse_fc06(
    const BYTE *pdu, DWORD pdu_len, SingleWrite *out_w
) {
    if (!pdu || !out_w) {
        return MB_ERR_INVALID;
    }
    if (pdu_len < 5u) {
        return MB_ERR_TRUNCATED;
    }
    if ((pdu[0] & MB_FC_EXCEPTION_MASK) != 0u) {
        return MB_ERR_EXCEPTION;
    }
    if (pdu[0] != MB_FC_WRITE_SINGLE_REG) {
        return MB_ERR_BAD_FC;
    }
    if (pdu_len != 5u) {
        return MB_ERR_BAD_LENGTH;
    }
    out_w->fc       = pdu[0];
    out_w->reserved = 0u;
    out_w->addr     = mb_read_be16(pdu + 1);
    out_w->value    = mb_read_be16(pdu + 3);
    return MB_OK;
}

/* ---- FC 15 (0x0F): Write Multiple Coils ---- */

WASM_EXPORT LONG modbus_pdu_build_fc15_req(
    BYTE       *out,
    DWORD       out_cap,
    WORD        start_addr,
    WORD        quantity,
    const BYTE *coil_bytes,
    DWORD       byte_count
) {
    DWORD expected_bytes;
    DWORD total;
    if (!out || !coil_bytes) {
        return MB_ERR_INVALID;
    }
    if ((DWORD)quantity < 1u || (DWORD)quantity > MB_MAX_WRITE_COILS) {
        return MB_ERR_BAD_QTY;
    }
    expected_bytes = mb_coil_byte_count((DWORD)quantity);
    if (byte_count != expected_bytes) {
        return MB_ERR_BAD_BYTE_COUNT;
    }
    total = 6u + byte_count;
    if (out_cap < total) {
        return MB_ERR_BUFFER_SMALL;
    }
    out[0] = MB_FC_WRITE_MULTIPLE_COILS;
    mb_write_be16(out + 1, start_addr);
    mb_write_be16(out + 3, quantity);
    out[5] = (BYTE)byte_count;
    mb_copy_bytes(out + 6, coil_bytes, byte_count);
    return (LONG)total;
}

WASM_EXPORT LONG modbus_pdu_parse_fc15_req(
    const BYTE     *pdu,
    DWORD           pdu_len,
    MultiWriteInfo *out_info,
    BYTE           *out_bits,
    DWORD           out_cap
) {
    WORD qty;
    DWORD byte_count;
    DWORD expected_bytes;
    if (!pdu || !out_info) {
        return MB_ERR_INVALID;
    }
    if (pdu_len < 6u) {
        return MB_ERR_TRUNCATED;
    }
    if (pdu[0] != MB_FC_WRITE_MULTIPLE_COILS) {
        return MB_ERR_BAD_FC;
    }
    qty = mb_read_be16(pdu + 3);
    if ((DWORD)qty < 1u || (DWORD)qty > MB_MAX_WRITE_COILS) {
        return MB_ERR_BAD_QTY;
    }
    byte_count = (DWORD)pdu[5];
    expected_bytes = mb_coil_byte_count((DWORD)qty);
    if (byte_count != expected_bytes) {
        return MB_ERR_BAD_BYTE_COUNT;
    }
    if (pdu_len != 6u + byte_count) {
        return MB_ERR_BAD_LENGTH;
    }
    if (out_bits) {
        if (out_cap < byte_count) {
            return MB_ERR_BUFFER_SMALL;
        }
        mb_copy_bytes(out_bits, pdu + 6, byte_count);
    }
    out_info->fc          = pdu[0];
    out_info->byte_count  = (BYTE)byte_count;
    out_info->start_addr  = mb_read_be16(pdu + 1);
    out_info->quantity    = qty;
    out_info->data_offset = 6u;
    out_info->data_len    = byte_count;
    return MB_OK;
}

WASM_EXPORT LONG modbus_pdu_build_fc15_resp(
    BYTE *out, DWORD out_cap, WORD start_addr, WORD quantity
) {
    return mb_build_read_req(out, out_cap, MB_FC_WRITE_MULTIPLE_COILS, start_addr, quantity, MB_MAX_WRITE_COILS);
}

WASM_EXPORT LONG modbus_pdu_parse_fc15_resp(
    const BYTE *pdu, DWORD pdu_len, ReadReq *out_resp
) {
    if (!pdu || !out_resp) {
        return MB_ERR_INVALID;
    }
    if (pdu_len >= 1u && (pdu[0] & MB_FC_EXCEPTION_MASK) != 0u) {
        return MB_ERR_EXCEPTION;
    }
    return mb_parse_read_req(pdu, pdu_len, MB_FC_WRITE_MULTIPLE_COILS, MB_MAX_WRITE_COILS, out_resp);
}

/* ---- FC 16 (0x10): Write Multiple Registers ---- */

WASM_EXPORT LONG modbus_pdu_build_fc16_req(
    BYTE       *out,
    DWORD       out_cap,
    WORD        start_addr,
    const WORD *regs,
    DWORD       reg_count
) {
    DWORD byte_count;
    DWORD total;
    DWORD i;
    if (!out || !regs) {
        return MB_ERR_INVALID;
    }
    if (reg_count < 1u || reg_count > MB_MAX_WRITE_REGS) {
        return MB_ERR_BAD_QTY;
    }
    byte_count = reg_count * 2u;
    total = 6u + byte_count;
    if (out_cap < total) {
        return MB_ERR_BUFFER_SMALL;
    }
    out[0] = MB_FC_WRITE_MULTIPLE_REGS;
    mb_write_be16(out + 1, start_addr);
    mb_write_be16(out + 3, (WORD)reg_count);
    out[5] = (BYTE)byte_count;
    for (i = 0u; i < reg_count; i++) {
        mb_write_be16(out + 6u + i * 2u, regs[i]);
    }
    return (LONG)total;
}

WASM_EXPORT LONG modbus_pdu_parse_fc16_req(
    const BYTE     *pdu,
    DWORD           pdu_len,
    MultiWriteInfo *out_info,
    WORD           *out_regs,
    DWORD           out_reg_cap
) {
    WORD qty;
    DWORD byte_count;
    DWORD i;
    if (!pdu || !out_info) {
        return MB_ERR_INVALID;
    }
    if (pdu_len < 6u) {
        return MB_ERR_TRUNCATED;
    }
    if (pdu[0] != MB_FC_WRITE_MULTIPLE_REGS) {
        return MB_ERR_BAD_FC;
    }
    qty = mb_read_be16(pdu + 3);
    if ((DWORD)qty < 1u || (DWORD)qty > MB_MAX_WRITE_REGS) {
        return MB_ERR_BAD_QTY;
    }
    byte_count = (DWORD)pdu[5];
    if (byte_count != (DWORD)qty * 2u) {
        return MB_ERR_BAD_BYTE_COUNT;
    }
    if (pdu_len != 6u + byte_count) {
        return MB_ERR_BAD_LENGTH;
    }
    if (out_regs) {
        if (out_reg_cap < (DWORD)qty) {
            return MB_ERR_BUFFER_SMALL;
        }
        for (i = 0u; i < (DWORD)qty; i++) {
            out_regs[i] = mb_read_be16(pdu + 6u + i * 2u);
        }
    }
    out_info->fc          = pdu[0];
    out_info->byte_count  = (BYTE)byte_count;
    out_info->start_addr  = mb_read_be16(pdu + 1);
    out_info->quantity    = qty;
    out_info->data_offset = 6u;
    out_info->data_len    = byte_count;
    return MB_OK;
}

WASM_EXPORT LONG modbus_pdu_build_fc16_resp(
    BYTE *out, DWORD out_cap, WORD start_addr, WORD quantity
) {
    return mb_build_read_req(out, out_cap, MB_FC_WRITE_MULTIPLE_REGS, start_addr, quantity, MB_MAX_WRITE_REGS);
}

WASM_EXPORT LONG modbus_pdu_parse_fc16_resp(
    const BYTE *pdu, DWORD pdu_len, ReadReq *out_resp
) {
    if (!pdu || !out_resp) {
        return MB_ERR_INVALID;
    }
    if (pdu_len >= 1u && (pdu[0] & MB_FC_EXCEPTION_MASK) != 0u) {
        return MB_ERR_EXCEPTION;
    }
    return mb_parse_read_req(pdu, pdu_len, MB_FC_WRITE_MULTIPLE_REGS, MB_MAX_WRITE_REGS, out_resp);
}

/* ---- Name tables for exception codes and function codes ---- */

WASM_EXPORT const char *modbus_exception_name(BYTE exc_code) {
    switch (exc_code) {
        case MB_EXC_ILLEGAL_FUNCTION:   return "Illegal Function";
        case MB_EXC_ILLEGAL_DATA_ADDR:  return "Illegal Data Address";
        case MB_EXC_ILLEGAL_DATA_VALUE: return "Illegal Data Value";
        case MB_EXC_SERVER_FAILURE:     return "Server Device Failure";
        case MB_EXC_ACKNOWLEDGE:        return "Acknowledge";
        case MB_EXC_SERVER_BUSY:        return "Server Device Busy";
        case MB_EXC_NEG_ACKNOWLEDGE:    return "Negative Acknowledge";
        case MB_EXC_MEMORY_PARITY:      return "Memory Parity Error";
        case MB_EXC_GATEWAY_PATH:       return "Gateway Path Unavailable";
        case MB_EXC_GATEWAY_TARGET:     return "Gateway Target Device Failed to Respond";
        default:                        return "Unknown Exception";
    }
}

WASM_EXPORT DWORD modbus_exception_name_len(BYTE exc_code) {
    return mb_cstr_len(modbus_exception_name(exc_code));
}

WASM_EXPORT const char *modbus_fc_name(BYTE fc) {
    BYTE base = (BYTE)(fc & 0x7Fu);
    switch (base) {
        case MB_FC_READ_COILS:           return "Read Coils";
        case MB_FC_READ_DISCRETE_INPUTS: return "Read Discrete Inputs";
        case MB_FC_READ_HOLDING_REGS:    return "Read Holding Registers";
        case MB_FC_READ_INPUT_REGS:      return "Read Input Registers";
        case MB_FC_WRITE_SINGLE_COIL:    return "Write Single Coil";
        case MB_FC_WRITE_SINGLE_REG:     return "Write Single Register";
        case MB_FC_WRITE_MULTIPLE_COILS: return "Write Multiple Coils";
        case MB_FC_WRITE_MULTIPLE_REGS:  return "Write Multiple Registers";
        default:                         return "Unknown Function";
    }
}

WASM_EXPORT DWORD modbus_fc_name_len(BYTE fc) {
    return mb_cstr_len(modbus_fc_name(fc));
}
