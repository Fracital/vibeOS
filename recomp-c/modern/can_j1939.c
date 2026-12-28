/*
 * ISO 11898-1 Classic CAN / CAN FD frame codec, CRC-15/17/21, SocketCAN
 * 16B/72B framing, and SAE J1939 29-bit extended identifier pack/unpack
 * ported to standalone C for wasm32-freestanding.
 *
 * Specifications:
 *   - ISO 11898-1:2015 (Road vehicles - Controller area network (CAN)):
 *       Section 8.4:   Data frame, remote frame, error frame format
 *       Section 10.4.2.5: Data length code (DLC) for Classical and FD frames
 *       Section 10.4.2.8: CRC-15 (0x4599), CRC-17 (0x1685B), CRC-21 (0x102899),
 *                         fixed stuff bits, 3-bit Gray stuff count + parity
 *       Section 10.5:  Dynamic bit stuffing (5 consecutive equal bits)
 *   - Linux SocketCAN (<linux/can.h>):
 *       struct can_frame (16 bytes) and struct canfd_frame (72 bytes)
 *       CAN_EFF_FLAG (0x80000000), CAN_RTR_FLAG (0x40000000),
 *       CAN_ERR_FLAG (0x20000000), CANFD_BRS (0x01), CANFD_ESI (0x02),
 *       CANFD_FDF (0x04)
 *   - SAE J1939-21 (Data Link Layer):
 *       29-bit ID layout: Priority (3) | EDP (1) | DP (1) | PF (8) | PS (8) | SA (8)
 *       PDU1 (PF < 240): PS = DA, PGN masks PS to 0
 *       PDU2 (PF >= 240): PS = GE, PGN includes PS, DA = 0xFF (broadcast)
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

#define CAN_ABI_VERSION          0x00010000u
#define CAN_SCRATCH_SIZE         4096u
#define CAN_BITBUF_SIZE          1024u

static BYTE g_can_scratch[CAN_SCRATCH_SIZE];
static BYTE g_can_bitbuf[CAN_BITBUF_SIZE];

/* ---- Status / error codes ---- */

#define CAN_OK                   0
#define CAN_ERR_INVALID         -1
#define CAN_ERR_BUFFER_SMALL    -2
#define CAN_ERR_TRUNCATED       -3
#define CAN_ERR_BAD_ID          -4
#define CAN_ERR_BAD_DLC         -5
#define CAN_ERR_BAD_LENGTH      -6
#define CAN_ERR_BAD_FLAGS       -7
#define CAN_ERR_BAD_PGN         -8
#define CAN_ERR_BAD_PARITY      -9
#define CAN_ERR_OVERFLOW        -10

/* ---- SocketCAN ID flags & masks ---- */

#define CAN_EFF_FLAG             0x80000000u
#define CAN_RTR_FLAG             0x40000000u
#define CAN_ERR_FLAG             0x20000000u

#define CAN_SFF_MASK             0x000007FFu
#define CAN_EFF_MASK             0x1FFFFFFFu
#define CAN_ERR_MASK             0x1FFFFFFFu

/* ---- SocketCAN frame sizes & FD flags ---- */

#define CAN_CLASSIC_FRAME_SIZE   16u
#define CAN_FD_FRAME_SIZE        72u
#define CAN_MAX_DLEN             8u
#define CAN_FD_MAX_DLEN          64u
#define CAN_MAX_DLC              15u

#define CANFD_BRS                0x01u
#define CANFD_ESI                0x02u
#define CANFD_FDF                0x04u
#define CANFD_FLAGS_MASK         (CANFD_BRS | CANFD_ESI | CANFD_FDF)

/* ---- SocketCAN error frame classes ---- */

#define CAN_ERR_TX_TIMEOUT       0x00000001u
#define CAN_ERR_LOSTARB          0x00000002u
#define CAN_ERR_CRTL             0x00000004u
#define CAN_ERR_PROT             0x00000008u
#define CAN_ERR_TRX              0x00000010u
#define CAN_ERR_ACK              0x00000020u
#define CAN_ERR_BUSOFF           0x00000040u
#define CAN_ERR_BUSERROR         0x00000080u
#define CAN_ERR_RESTARTED        0x00000100u

/* ---- ISO 11898-1 CRC polynomials & masks ---- */

#define CAN_CRC15_POLY           0x00004599u
#define CAN_CRC15_MASK           0x00007FFFu
#define CAN_CRC15_TOPBIT         0x00004000u
#define CAN_CRC15_INIT           0x00000000u

#define CAN_CRC17_POLY           0x0001685Bu
#define CAN_CRC17_MASK           0x0001FFFFu
#define CAN_CRC17_TOPBIT         0x00010000u
#define CAN_CRC17_INIT           0x00000000u
#define CAN_CRC17_ISO_INIT       0x00010000u

#define CAN_CRC21_POLY           0x00102899u
#define CAN_CRC21_MASK           0x001FFFFFu
#define CAN_CRC21_TOPBIT         0x00100000u
#define CAN_CRC21_INIT           0x00000000u
#define CAN_CRC21_ISO_INIT       0x00100000u

/* ---- SAE J1939 constants ---- */

#define J1939_MAX_PRIORITY       0x07u
#define J1939_MAX_PGN            0x3FFFFu
#define J1939_PDU1_THRESHOLD     240u
#define J1939_ADDR_GLOBAL        0xFFu
#define J1939_ADDR_NULL          0xFEu

#define J1939_PGN_ACK            0x00E800u
#define J1939_PGN_REQUEST        0x00EA00u
#define J1939_PGN_TP_DT          0x00EB00u
#define J1939_PGN_TP_CM          0x00EC00u
#define J1939_PGN_ADDRESS_CLAIM  0x00EE00u
#define J1939_PGN_PROP_A         0x00EF00u
#define J1939_PGN_PROP_A2        0x01EF00u

/* ---- Internal helpers (no libc calls) ---- */

INTERNAL void can_zero_mem(BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void can_copy_mem(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

INTERNAL DWORD can_rd_le32(const BYTE *p) {
    return ((DWORD)p[0]) |
           ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

INTERNAL void can_wr_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL DWORD can_rd_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8) |
           ((DWORD)p[3]);
}

INTERNAL void can_wr_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

/* ---- Lookup tables ---- */

static const BYTE g_dlc_to_len[16] = {
    0u, 1u, 2u, 3u, 4u, 5u, 6u, 7u,
    8u, 12u, 16u, 20u, 24u, 32u, 48u, 64u
};

static const BYTE g_gray3_encode[8] = {
    0u, 1u, 3u, 2u, 6u, 7u, 5u, 4u
};

static const BYTE g_gray3_decode[8] = {
    0u, 1u, 3u, 2u, 7u, 6u, 4u, 5u
};

/* ---- Module ABI exports ---- */

WASM_EXPORT DWORD can_abi_version(void) {
    return CAN_ABI_VERSION;
}

WASM_EXPORT BYTE *can_scratch_ptr(void) {
    return g_can_scratch;
}

WASM_EXPORT DWORD can_scratch_size(void) {
    return CAN_SCRATCH_SIZE;
}

/* ---- CAN / CAN FD DLC-to-length & length-to-DLC ---- */

WASM_EXPORT DWORD can_classic_dlc_to_len(DWORD dlc) {
    if (dlc > CAN_MAX_DLEN) {
        return CAN_MAX_DLEN;
    }
    return dlc;
}

WASM_EXPORT DWORD can_fd_dlc_to_len(DWORD dlc) {
    return (DWORD)g_dlc_to_len[dlc & 0x0Fu];
}

WASM_EXPORT LONG can_fd_dlc_to_len_strict(DWORD dlc) {
    if (dlc > CAN_MAX_DLC) {
        return CAN_ERR_BAD_DLC;
    }
    return (LONG)g_dlc_to_len[dlc];
}

WASM_EXPORT DWORD can_fd_len_to_dlc(DWORD len) {
    if (len <= 8u)  { return len; }
    if (len <= 12u) { return 9u; }
    if (len <= 16u) { return 10u; }
    if (len <= 20u) { return 11u; }
    if (len <= 24u) { return 12u; }
    if (len <= 32u) { return 13u; }
    if (len <= 48u) { return 14u; }
    return 15u;
}

WASM_EXPORT LONG can_fd_len_to_dlc_strict(DWORD len) {
    if (len > CAN_FD_MAX_DLEN) {
        return CAN_ERR_BAD_LENGTH;
    }
    return (LONG)can_fd_len_to_dlc(len);
}

WASM_EXPORT DWORD can_fd_len_is_valid(DWORD len) {
    if (len <= 8u) {
        return 1u;
    }
    if (len == 12u || len == 16u || len == 20u ||
        len == 24u || len == 32u || len == 48u || len == 64u) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT LONG can_fd_round_up_len(DWORD len) {
    if (len > CAN_FD_MAX_DLEN) {
        return CAN_ERR_BAD_LENGTH;
    }
    return (LONG)g_dlc_to_len[can_fd_len_to_dlc(len)];
}

/* ---- SocketCAN ID flag helpers ---- */

WASM_EXPORT DWORD can_id_is_eff(DWORD can_id) {
    return (can_id & CAN_EFF_FLAG) ? 1u : 0u;
}

WASM_EXPORT DWORD can_id_is_rtr(DWORD can_id) {
    return (can_id & CAN_RTR_FLAG) ? 1u : 0u;
}

WASM_EXPORT DWORD can_id_is_err(DWORD can_id) {
    return (can_id & CAN_ERR_FLAG) ? 1u : 0u;
}

WASM_EXPORT DWORD can_id_raw(DWORD can_id) {
    if ((can_id & CAN_EFF_FLAG) || (can_id & CAN_ERR_FLAG)) {
        return can_id & CAN_EFF_MASK;
    }
    return can_id & CAN_SFF_MASK;
}

INTERNAL LONG can_validate_id(DWORD can_id) {
    DWORD raw = can_id & CAN_EFF_MASK;
    if ((can_id & CAN_EFF_FLAG) == 0u && (can_id & CAN_ERR_FLAG) == 0u) {
        if ((raw & ~CAN_SFF_MASK) != 0u) {
            return CAN_ERR_BAD_ID;
        }
    }
    return CAN_OK;
}

/* ---- SocketCAN Classic 16-byte frame encode / decode ---- */

/*
 * Encodes a Classic CAN frame into a 16-byte little-endian SocketCAN buffer:
 *   [0..3]  can_id (including EFF/RTR/ERR flags)
 *   [4]     len    (0..8)
 *   [5]     __pad  (0)
 *   [6]     __res0 (0)
 *   [7]     len8_dlc (0 unless raw_dlc in 9..15 with len == 8)
 *   [8..15] data[8] (zero-padded after len)
 */
WASM_EXPORT LONG can_classic_encode(
    DWORD can_id,
    const BYTE *data,
    DWORD len,
    DWORD raw_dlc,
    BYTE *out_frame,
    DWORD out_cap
) {
    LONG rc;

    if (out_frame == NULL) {
        return CAN_ERR_INVALID;
    }
    if (out_cap < CAN_CLASSIC_FRAME_SIZE) {
        return CAN_ERR_BUFFER_SMALL;
    }
    if (len > CAN_MAX_DLEN) {
        return CAN_ERR_BAD_LENGTH;
    }
    if (len > 0u && data == NULL && (can_id & CAN_RTR_FLAG) == 0u) {
        return CAN_ERR_INVALID;
    }
    rc = can_validate_id(can_id);
    if (rc != CAN_OK) {
        return rc;
    }
    if (raw_dlc != 0u && (raw_dlc < 9u || raw_dlc > 15u || len != CAN_MAX_DLEN)) {
        return CAN_ERR_BAD_DLC;
    }

    can_zero_mem(out_frame, CAN_CLASSIC_FRAME_SIZE);
    can_wr_le32(out_frame, can_id);
    out_frame[4] = (BYTE)len;
    out_frame[5] = 0u;
    out_frame[6] = 0u;
    out_frame[7] = (BYTE)raw_dlc;

    if (len > 0u && data != NULL) {
        can_copy_mem(out_frame + 8u, data, len);
    }

    return (LONG)CAN_CLASSIC_FRAME_SIZE;
}

/*
 * Decodes a 16-byte little-endian SocketCAN Classic frame.
 * Writes header fields into out_hdr (if non-NULL, >= 16 bytes LE):
 *   [0..3]   can_id (with flags)
 *   [4..7]   raw_id (masked 11-bit or 29-bit)
 *   [8]      len (0..8)
 *   [9]      flags (bit 0 = EFF, bit 1 = RTR, bit 2 = ERR)
 *   [10]     len8_dlc
 *   [11]     reserved (0)
 *   [12..15] reserved (0)
 * Copies payload bytes (len bytes) into out_data (if non-NULL and out_data_cap >= len).
 * Returns decoded payload length (0..8) or negative error code.
 */
WASM_EXPORT LONG can_classic_decode(
    const BYTE *frame,
    DWORD frame_len,
    BYTE *out_hdr,
    DWORD out_hdr_cap,
    BYTE *out_data,
    DWORD out_data_cap
) {
    DWORD can_id;
    DWORD len;
    DWORD len8_dlc;
    DWORD flags;
    LONG rc;

    if (frame == NULL) {
        return CAN_ERR_INVALID;
    }
    if (frame_len < CAN_CLASSIC_FRAME_SIZE) {
        return CAN_ERR_TRUNCATED;
    }

    can_id = can_rd_le32(frame);
    rc = can_validate_id(can_id);
    if (rc != CAN_OK) {
        return rc;
    }

    len = (DWORD)frame[4];
    if (len > CAN_MAX_DLEN) {
        return CAN_ERR_BAD_LENGTH;
    }

    len8_dlc = (DWORD)frame[7];
    if (len8_dlc != 0u && (len8_dlc < 9u || len8_dlc > 15u || len != CAN_MAX_DLEN)) {
        return CAN_ERR_BAD_DLC;
    }

    flags = 0u;
    if (can_id & CAN_EFF_FLAG) { flags |= 0x01u; }
    if (can_id & CAN_RTR_FLAG) { flags |= 0x02u; }
    if (can_id & CAN_ERR_FLAG) { flags |= 0x04u; }

    if (out_hdr != NULL) {
        if (out_hdr_cap < 16u) {
            return CAN_ERR_BUFFER_SMALL;
        }
        can_zero_mem(out_hdr, 16u);
        can_wr_le32(out_hdr, can_id);
        can_wr_le32(out_hdr + 4u, can_id_raw(can_id));
        out_hdr[8] = (BYTE)len;
        out_hdr[9] = (BYTE)flags;
        out_hdr[10] = (BYTE)len8_dlc;
    }

    if (out_data != NULL && len > 0u) {
        if (out_data_cap < len) {
            return CAN_ERR_BUFFER_SMALL;
        }
        can_copy_mem(out_data, frame + 8u, len);
    }

    return (LONG)len;
}

/* Big-endian wire helpers for SocketCAN Classic (16 bytes) */
WASM_EXPORT LONG can_classic_encode_be(
    DWORD can_id,
    const BYTE *data,
    DWORD len,
    DWORD raw_dlc,
    BYTE *out_frame,
    DWORD out_cap
) {
    LONG rc = can_classic_encode(can_id, data, len, raw_dlc, out_frame, out_cap);
    if (rc < 0) {
        return rc;
    }
    can_wr_be32(out_frame, can_id);
    return rc;
}

WASM_EXPORT LONG can_classic_decode_be(
    const BYTE *frame,
    DWORD frame_len,
    BYTE *out_hdr,
    DWORD out_hdr_cap,
    BYTE *out_data,
    DWORD out_data_cap
) {
    BYTE tmp[CAN_CLASSIC_FRAME_SIZE];
    DWORD can_id;

    if (frame == NULL) {
        return CAN_ERR_INVALID;
    }
    if (frame_len < CAN_CLASSIC_FRAME_SIZE) {
        return CAN_ERR_TRUNCATED;
    }
    can_copy_mem(tmp, frame, CAN_CLASSIC_FRAME_SIZE);
    can_id = can_rd_be32(frame);
    can_wr_le32(tmp, can_id);
    return can_classic_decode(tmp, CAN_CLASSIC_FRAME_SIZE, out_hdr, out_hdr_cap, out_data, out_data_cap);
}

/* ---- SocketCAN CAN FD 72-byte frame encode / decode ---- */

/*
 * Encodes a CAN FD frame into a 72-byte little-endian SocketCAN buffer:
 *   [0..3]  can_id (EFF/ERR flags; RTR is invalid on CAN FD)
 *   [4]     len    (rounded up to valid CAN FD length if round_up != 0)
 *   [5]     flags  (CANFD_BRS | CANFD_ESI | CANFD_FDF)
 *   [6]     __res0 (0)
 *   [7]     __res1 (0)
 *   [8..71] data[64] (zero-padded after len)
 */
WASM_EXPORT LONG can_fd_encode(
    DWORD can_id,
    const BYTE *data,
    DWORD len,
    DWORD fd_flags,
    DWORD round_up,
    BYTE *out_frame,
    DWORD out_cap
) {
    DWORD wire_len;
    LONG rc;

    if (out_frame == NULL) {
        return CAN_ERR_INVALID;
    }
    if (out_cap < CAN_FD_FRAME_SIZE) {
        return CAN_ERR_BUFFER_SMALL;
    }
    if (can_id & CAN_RTR_FLAG) {
        return CAN_ERR_BAD_FLAGS;
    }
    if ((fd_flags & ~CANFD_FLAGS_MASK) != 0u) {
        return CAN_ERR_BAD_FLAGS;
    }
    if (len > CAN_FD_MAX_DLEN) {
        return CAN_ERR_BAD_LENGTH;
    }
    if (len > 0u && data == NULL) {
        return CAN_ERR_INVALID;
    }
    rc = can_validate_id(can_id);
    if (rc != CAN_OK) {
        return rc;
    }

    if (round_up != 0u) {
        wire_len = (DWORD)g_dlc_to_len[can_fd_len_to_dlc(len)];
    } else {
        if (!can_fd_len_is_valid(len)) {
            return CAN_ERR_BAD_LENGTH;
        }
        wire_len = len;
    }

    can_zero_mem(out_frame, CAN_FD_FRAME_SIZE);
    can_wr_le32(out_frame, can_id);
    out_frame[4] = (BYTE)wire_len;
    out_frame[5] = (BYTE)fd_flags;
    out_frame[6] = 0u;
    out_frame[7] = 0u;

    if (len > 0u) {
        can_copy_mem(out_frame + 8u, data, len);
    }

    return (LONG)CAN_FD_FRAME_SIZE;
}

/*
 * Decodes a 72-byte little-endian SocketCAN CAN FD frame.
 * Writes header fields into out_hdr (if non-NULL, >= 16 bytes LE):
 *   [0..3]   can_id (with flags)
 *   [4..7]   raw_id (masked 11-bit or 29-bit)
 *   [8]      len (0..64, valid FD length)
 *   [9]      dlc (0..15)
 *   [10]     fd_flags (CANFD_BRS | CANFD_ESI | CANFD_FDF)
 *   [11]     id_flags (bit 0 = EFF, bit 2 = ERR)
 *   [12..15] reserved (0)
 * Copies payload bytes (len bytes) into out_data (if non-NULL and out_data_cap >= len).
 * Returns decoded payload length (0..64) or negative error code.
 */
WASM_EXPORT LONG can_fd_decode(
    const BYTE *frame,
    DWORD frame_len,
    BYTE *out_hdr,
    DWORD out_hdr_cap,
    BYTE *out_data,
    DWORD out_data_cap
) {
    DWORD can_id;
    DWORD len;
    DWORD fd_flags;
    DWORD id_flags;
    LONG rc;

    if (frame == NULL) {
        return CAN_ERR_INVALID;
    }
    if (frame_len < CAN_FD_FRAME_SIZE) {
        return CAN_ERR_TRUNCATED;
    }

    can_id = can_rd_le32(frame);
    if (can_id & CAN_RTR_FLAG) {
        return CAN_ERR_BAD_FLAGS;
    }
    rc = can_validate_id(can_id);
    if (rc != CAN_OK) {
        return rc;
    }

    len = (DWORD)frame[4];
    if (!can_fd_len_is_valid(len)) {
        return CAN_ERR_BAD_LENGTH;
    }

    fd_flags = (DWORD)frame[5];
    if ((fd_flags & ~CANFD_FLAGS_MASK) != 0u) {
        return CAN_ERR_BAD_FLAGS;
    }

    id_flags = 0u;
    if (can_id & CAN_EFF_FLAG) { id_flags |= 0x01u; }
    if (can_id & CAN_ERR_FLAG) { id_flags |= 0x04u; }

    if (out_hdr != NULL) {
        if (out_hdr_cap < 16u) {
            return CAN_ERR_BUFFER_SMALL;
        }
        can_zero_mem(out_hdr, 16u);
        can_wr_le32(out_hdr, can_id);
        can_wr_le32(out_hdr + 4u, can_id_raw(can_id));
        out_hdr[8] = (BYTE)len;
        out_hdr[9] = (BYTE)can_fd_len_to_dlc(len);
        out_hdr[10] = (BYTE)fd_flags;
        out_hdr[11] = (BYTE)id_flags;
    }

    if (out_data != NULL && len > 0u) {
        if (out_data_cap < len) {
            return CAN_ERR_BUFFER_SMALL;
        }
        can_copy_mem(out_data, frame + 8u, len);
    }

    return (LONG)len;
}

/* ---- ISO 11898-1 CRC-15 / CRC-17 / CRC-21 engines ---- */

INTERNAL DWORD can_crc_step_bit(DWORD crc, DWORD bit, DWORD topbit, DWORD poly, DWORD mask) {
    DWORD crc_nxt = (bit & 1u) ^ ((crc & topbit) ? 1u : 0u);
    crc = (crc << 1) & mask;
    if (crc_nxt != 0u) {
        crc ^= poly;
    }
    return crc & mask;
}

INTERNAL DWORD can_crc_step_byte(DWORD crc, BYTE byte_val, DWORD topbit, DWORD poly, DWORD mask) {
    LONG b;
    for (b = 7; b >= 0; b--) {
        crc = can_crc_step_bit(crc, (DWORD)((byte_val >> b) & 1u), topbit, poly, mask);
    }
    return crc;
}

/* CRC-15/CAN (poly 0x4599, init 0x0000, width 15) */
WASM_EXPORT DWORD can_crc15_update_bit(DWORD crc, DWORD bit) {
    return can_crc_step_bit(crc & CAN_CRC15_MASK, bit, CAN_CRC15_TOPBIT, CAN_CRC15_POLY, CAN_CRC15_MASK);
}

WASM_EXPORT DWORD can_crc15_update_byte(DWORD crc, DWORD byte_val) {
    return can_crc_step_byte(crc & CAN_CRC15_MASK, (BYTE)byte_val, CAN_CRC15_TOPBIT, CAN_CRC15_POLY, CAN_CRC15_MASK);
}

WASM_EXPORT DWORD can_crc15_bytes_init(const BYTE *data, DWORD len, DWORD init) {
    DWORD crc = init & CAN_CRC15_MASK;
    DWORD i;
    if (data == NULL) {
        return crc;
    }
    for (i = 0; i < len; i++) {
        crc = can_crc_step_byte(crc, data[i], CAN_CRC15_TOPBIT, CAN_CRC15_POLY, CAN_CRC15_MASK);
    }
    return crc;
}

WASM_EXPORT DWORD can_crc15_bytes(const BYTE *data, DWORD len) {
    return can_crc15_bytes_init(data, len, CAN_CRC15_INIT);
}

/* CRC-17/CAN-FD (poly 0x1685B, width 17; init 0x00000 or 0x10000 for ISO) */
WASM_EXPORT DWORD can_crc17_update_bit(DWORD crc, DWORD bit) {
    return can_crc_step_bit(crc & CAN_CRC17_MASK, bit, CAN_CRC17_TOPBIT, CAN_CRC17_POLY, CAN_CRC17_MASK);
}

WASM_EXPORT DWORD can_crc17_update_byte(DWORD crc, DWORD byte_val) {
    return can_crc_step_byte(crc & CAN_CRC17_MASK, (BYTE)byte_val, CAN_CRC17_TOPBIT, CAN_CRC17_POLY, CAN_CRC17_MASK);
}

WASM_EXPORT DWORD can_crc17_bytes_init(const BYTE *data, DWORD len, DWORD init) {
    DWORD crc = init & CAN_CRC17_MASK;
    DWORD i;
    if (data == NULL) {
        return crc;
    }
    for (i = 0; i < len; i++) {
        crc = can_crc_step_byte(crc, data[i], CAN_CRC17_TOPBIT, CAN_CRC17_POLY, CAN_CRC17_MASK);
    }
    return crc;
}

WASM_EXPORT DWORD can_crc17_bytes(const BYTE *data, DWORD len) {
    return can_crc17_bytes_init(data, len, CAN_CRC17_INIT);
}

WASM_EXPORT DWORD can_crc17_iso_bytes(const BYTE *data, DWORD len) {
    return can_crc17_bytes_init(data, len, CAN_CRC17_ISO_INIT);
}

/* CRC-21/CAN-FD (poly 0x102899, width 21; init 0x000000 or 0x100000 for ISO) */
WASM_EXPORT DWORD can_crc21_update_bit(DWORD crc, DWORD bit) {
    return can_crc_step_bit(crc & CAN_CRC21_MASK, bit, CAN_CRC21_TOPBIT, CAN_CRC21_POLY, CAN_CRC21_MASK);
}

WASM_EXPORT DWORD can_crc21_update_byte(DWORD crc, DWORD byte_val) {
    return can_crc_step_byte(crc & CAN_CRC21_MASK, (BYTE)byte_val, CAN_CRC21_TOPBIT, CAN_CRC21_POLY, CAN_CRC21_MASK);
}

WASM_EXPORT DWORD can_crc21_bytes_init(const BYTE *data, DWORD len, DWORD init) {
    DWORD crc = init & CAN_CRC21_MASK;
    DWORD i;
    if (data == NULL) {
        return crc;
    }
    for (i = 0; i < len; i++) {
        crc = can_crc_step_byte(crc, data[i], CAN_CRC21_TOPBIT, CAN_CRC21_POLY, CAN_CRC21_MASK);
    }
    return crc;
}

WASM_EXPORT DWORD can_crc21_bytes(const BYTE *data, DWORD len) {
    return can_crc21_bytes_init(data, len, CAN_CRC21_INIT);
}

WASM_EXPORT DWORD can_crc21_iso_bytes(const BYTE *data, DWORD len) {
    return can_crc21_bytes_init(data, len, CAN_CRC21_ISO_INIT);
}

/* Feed packed MSB-first bit array (bit_count bits) into CRC-15/17/21 */
INTERNAL DWORD can_crc_bits(const BYTE *bits, DWORD bit_count, DWORD init, DWORD topbit, DWORD poly, DWORD mask) {
    DWORD crc = init & mask;
    DWORD i;
    if (bits == NULL) {
        return crc;
    }
    for (i = 0; i < bit_count; i++) {
        DWORD b = (DWORD)((bits[i >> 3] >> (7u - (i & 7u))) & 1u);
        crc = can_crc_step_bit(crc, b, topbit, poly, mask);
    }
    return crc;
}

WASM_EXPORT DWORD can_crc15_bits(const BYTE *bits, DWORD bit_count, DWORD init) {
    return can_crc_bits(bits, bit_count, init, CAN_CRC15_TOPBIT, CAN_CRC15_POLY, CAN_CRC15_MASK);
}

WASM_EXPORT DWORD can_crc17_bits(const BYTE *bits, DWORD bit_count, DWORD init) {
    return can_crc_bits(bits, bit_count, init, CAN_CRC17_TOPBIT, CAN_CRC17_POLY, CAN_CRC17_MASK);
}

WASM_EXPORT DWORD can_crc21_bits(const BYTE *bits, DWORD bit_count, DWORD init) {
    return can_crc_bits(bits, bit_count, init, CAN_CRC21_TOPBIT, CAN_CRC21_POLY, CAN_CRC21_MASK);
}

/* ---- ISO 11898-1:2015 CAN FD Stuff Count (3-bit Gray + even parity) ---- */

WASM_EXPORT DWORD can_fd_stuff_count_encode(DWORD stuff_count) {
    DWORD gray = (DWORD)g_gray3_encode[stuff_count & 7u];
    DWORD parity = ((gray >> 2) ^ (gray >> 1) ^ gray) & 1u;
    return (gray << 1) | parity;
}

WASM_EXPORT LONG can_fd_stuff_count_decode(DWORD field4) {
    DWORD gray = (field4 >> 1) & 7u;
    DWORD parity = field4 & 1u;
    DWORD expected = ((gray >> 2) ^ (gray >> 1) ^ gray) & 1u;
    if (parity != expected) {
        return CAN_ERR_BAD_PARITY;
    }
    return (LONG)g_gray3_decode[gray];
}

/* ---- Dynamic bit stuffing / destuffing (Classic CAN) ---- */

INTERNAL void bitbuf_push(BYTE *buf, DWORD *bit_pos, DWORD bit) {
    DWORD pos = *bit_pos;
    DWORD byte_idx = pos >> 3;
    DWORD bit_idx = 7u - (pos & 7u);
    if (bit & 1u) {
        buf[byte_idx] |= (BYTE)(1u << bit_idx);
    } else {
        buf[byte_idx] &= (BYTE)~(1u << bit_idx);
    }
    *bit_pos = pos + 1u;
}

INTERNAL DWORD bitbuf_get(const BYTE *buf, DWORD pos) {
    return (DWORD)((buf[pos >> 3] >> (7u - (pos & 7u))) & 1u);
}

/*
 * Dynamic bit stuffing: inserts a complementary bit after 5 consecutive
 * identical bits. Writes packed MSB-first output into out_bits.
 * Returns total output bit count, or negative error code.
 */
WASM_EXPORT LONG can_bit_stuff(
    const BYTE *in_bits,
    DWORD in_bit_count,
    BYTE *out_bits,
    DWORD out_byte_cap,
    DWORD *out_stuff_count
) {
    DWORD i;
    DWORD out_pos = 0u;
    DWORD out_bit_cap = out_byte_cap << 3;
    DWORD last_bit = 2u;
    DWORD run = 0u;
    DWORD stuffed = 0u;

    if (in_bits == NULL || out_bits == NULL) {
        return CAN_ERR_INVALID;
    }
    if (out_byte_cap == 0u) {
        return CAN_ERR_BUFFER_SMALL;
    }
    can_zero_mem(out_bits, out_byte_cap);

    for (i = 0; i < in_bit_count; i++) {
        DWORD b = bitbuf_get(in_bits, i);
        if (out_pos >= out_bit_cap) {
            return CAN_ERR_OVERFLOW;
        }
        bitbuf_push(out_bits, &out_pos, b);
        if (b == last_bit) {
            run++;
        } else {
            last_bit = b;
            run = 1u;
        }
        if (run == 5u) {
            DWORD stuff_bit = b ^ 1u;
            if (out_pos >= out_bit_cap) {
                return CAN_ERR_OVERFLOW;
            }
            bitbuf_push(out_bits, &out_pos, stuff_bit);
            last_bit = stuff_bit;
            run = 1u;
            stuffed++;
        }
    }

    if (out_stuff_count != NULL) {
        *out_stuff_count = stuffed;
    }
    return (LONG)out_pos;
}

/*
 * Dynamic bit destuffing: removes complementary stuff bits following 5
 * consecutive identical bits. Detects stuff error (6 identical bits).
 * Returns total destuffed output bit count, or negative error code.
 */
WASM_EXPORT LONG can_bit_destuff(
    const BYTE *in_bits,
    DWORD in_bit_count,
    BYTE *out_bits,
    DWORD out_byte_cap
) {
    DWORD i;
    DWORD out_pos = 0u;
    DWORD out_bit_cap = out_byte_cap << 3;
    DWORD last_bit = 2u;
    DWORD run = 0u;
    DWORD expect_stuff = 0u;

    if (in_bits == NULL || out_bits == NULL) {
        return CAN_ERR_INVALID;
    }
    if (out_byte_cap == 0u) {
        return CAN_ERR_BUFFER_SMALL;
    }
    can_zero_mem(out_bits, out_byte_cap);

    for (i = 0; i < in_bit_count; i++) {
        DWORD b = bitbuf_get(in_bits, i);
        if (expect_stuff != 0u) {
            if (b == last_bit) {
                return CAN_ERR_INVALID;
            }
            expect_stuff = 0u;
            last_bit = b;
            run = 1u;
            continue;
        }
        if (out_pos >= out_bit_cap) {
            return CAN_ERR_OVERFLOW;
        }
        bitbuf_push(out_bits, &out_pos, b);
        if (b == last_bit) {
            run++;
            if (run == 5u) {
                expect_stuff = 1u;
            }
        } else {
            last_bit = b;
            run = 1u;
        }
    }

    return (LONG)out_pos;
}

/* ---- Classic CAN & CAN FD frame-level CRC helpers ---- */

INTERNAL void push_bits_msb(BYTE *buf, DWORD *pos, DWORD value, DWORD count) {
    LONG i;
    for (i = (LONG)count - 1; i >= 0; i--) {
        bitbuf_push(buf, pos, (value >> (DWORD)i) & 1u);
    }
}

/*
 * Computes the ISO 11898-1 CRC-15 over the exact Classic CAN frame bitstream
 * (SOF, arbitration field, control field, data bytes).
 */
WASM_EXPORT LONG can_classic_frame_crc(
    DWORD can_id,
    const BYTE *data,
    DWORD len,
    DWORD raw_dlc
) {
    DWORD pos = 0u;
    DWORD dlc;
    DWORD i;
    DWORD is_eff = (can_id & CAN_EFF_FLAG) ? 1u : 0u;
    DWORD is_rtr = (can_id & CAN_RTR_FLAG) ? 1u : 0u;
    DWORD raw_id = can_id_raw(can_id);

    if (len > CAN_MAX_DLEN) {
        return CAN_ERR_BAD_LENGTH;
    }
    if (len > 0u && data == NULL && is_rtr == 0u) {
        return CAN_ERR_INVALID;
    }
    if (can_validate_id(can_id) != CAN_OK) {
        return CAN_ERR_BAD_ID;
    }
    dlc = (raw_dlc != 0u) ? raw_dlc : len;
    if (dlc > CAN_MAX_DLC) {
        return CAN_ERR_BAD_DLC;
    }

    can_zero_mem(g_can_bitbuf, 32u);

    /* SOF = 0 (dominant) */
    bitbuf_push(g_can_bitbuf, &pos, 0u);
    if (is_eff) {
        push_bits_msb(g_can_bitbuf, &pos, (raw_id >> 18) & 0x7FFu, 11u);
        bitbuf_push(g_can_bitbuf, &pos, 1u); /* SRR = 1 */
        bitbuf_push(g_can_bitbuf, &pos, 1u); /* IDE = 1 */
        push_bits_msb(g_can_bitbuf, &pos, raw_id & 0x3FFFFu, 18u);
        bitbuf_push(g_can_bitbuf, &pos, is_rtr);
        bitbuf_push(g_can_bitbuf, &pos, 0u); /* r1 = 0 */
        bitbuf_push(g_can_bitbuf, &pos, 0u); /* r0 = 0 */
    } else {
        push_bits_msb(g_can_bitbuf, &pos, raw_id & 0x7FFu, 11u);
        bitbuf_push(g_can_bitbuf, &pos, is_rtr);
        bitbuf_push(g_can_bitbuf, &pos, 0u); /* IDE = 0 */
        bitbuf_push(g_can_bitbuf, &pos, 0u); /* r0 = 0 */
    }
    push_bits_msb(g_can_bitbuf, &pos, dlc, 4u);

    if (is_rtr == 0u) {
        for (i = 0; i < len; i++) {
            push_bits_msb(g_can_bitbuf, &pos, (DWORD)data[i], 8u);
        }
    }

    return (LONG)can_crc15_bits(g_can_bitbuf, pos, CAN_CRC15_INIT);
}

/*
 * Computes the ISO 11898-1:2015 CAN FD frame CRC:
 *   - Uses CRC-17 (poly 0x1685B, init 0x10000) for payload len <= 16 bytes
 *   - Uses CRC-21 (poly 0x102899, init 0x100000) for payload len > 16 bytes
 * Includes the 4-bit stuff-count field (3-bit Gray code + even parity) and
 * fixed stuff bits computed over the dynamic bit-stuffed pre-CRC bitstream.
 * If out_crc_width != NULL, writes 17 or 21.
 */
WASM_EXPORT LONG can_fd_frame_crc(
    DWORD can_id,
    const BYTE *data,
    DWORD len,
    DWORD fd_flags,
    DWORD *out_crc_width
) {
    DWORD pos = 0u;
    DWORD stuffed_pos;
    DWORD stuff_count = 0u;
    DWORD sc_field;
    DWORD dlc;
    DWORD i;
    DWORD is_eff = (can_id & CAN_EFF_FLAG) ? 1u : 0u;
    DWORD raw_id = can_id_raw(can_id);
    DWORD brs = (fd_flags & CANFD_BRS) ? 1u : 0u;
    DWORD esi = (fd_flags & CANFD_ESI) ? 1u : 0u;
    DWORD crc;
    BYTE *stuffed_buf = g_can_bitbuf + 128u;
    LONG sbits;

    if (can_id & CAN_RTR_FLAG) {
        return CAN_ERR_BAD_FLAGS;
    }
    if ((fd_flags & ~CANFD_FLAGS_MASK) != 0u) {
        return CAN_ERR_BAD_FLAGS;
    }
    if (!can_fd_len_is_valid(len)) {
        return CAN_ERR_BAD_LENGTH;
    }
    if (len > 0u && data == NULL) {
        return CAN_ERR_INVALID;
    }
    if (can_validate_id(can_id) != CAN_OK) {
        return CAN_ERR_BAD_ID;
    }

    dlc = can_fd_len_to_dlc(len);
    can_zero_mem(g_can_bitbuf, 128u);

    /* SOF = 0 */
    bitbuf_push(g_can_bitbuf, &pos, 0u);
    if (is_eff) {
        push_bits_msb(g_can_bitbuf, &pos, (raw_id >> 18) & 0x7FFu, 11u);
        bitbuf_push(g_can_bitbuf, &pos, 1u); /* SRR = 1 */
        bitbuf_push(g_can_bitbuf, &pos, 1u); /* IDE = 1 */
        push_bits_msb(g_can_bitbuf, &pos, raw_id & 0x3FFFFu, 18u);
        bitbuf_push(g_can_bitbuf, &pos, 0u); /* r1 = 0 */
        bitbuf_push(g_can_bitbuf, &pos, 1u); /* FDF = 1 */
        bitbuf_push(g_can_bitbuf, &pos, 0u); /* res = 0 */
        bitbuf_push(g_can_bitbuf, &pos, brs);
        bitbuf_push(g_can_bitbuf, &pos, esi);
    } else {
        push_bits_msb(g_can_bitbuf, &pos, raw_id & 0x7FFu, 11u);
        bitbuf_push(g_can_bitbuf, &pos, 0u); /* r1 = 0 */
        bitbuf_push(g_can_bitbuf, &pos, 0u); /* IDE = 0 */
        bitbuf_push(g_can_bitbuf, &pos, 1u); /* FDF = 1 */
        bitbuf_push(g_can_bitbuf, &pos, 0u); /* res = 0 */
        bitbuf_push(g_can_bitbuf, &pos, brs);
        bitbuf_push(g_can_bitbuf, &pos, esi);
    }
    push_bits_msb(g_can_bitbuf, &pos, dlc, 4u);

    for (i = 0; i < len; i++) {
        push_bits_msb(g_can_bitbuf, &pos, (DWORD)data[i], 8u);
    }

    sbits = can_bit_stuff(g_can_bitbuf, pos, stuffed_buf, CAN_BITBUF_SIZE - 128u, &stuff_count);
    if (sbits < 0) {
        return sbits;
    }
    stuffed_pos = (DWORD)sbits;

    sc_field = can_fd_stuff_count_encode(stuff_count);
    /* Initial fixed stuff bit = inverse of last stuffed bit */
    bitbuf_push(stuffed_buf, &stuffed_pos, bitbuf_get(stuffed_buf, stuffed_pos - 1u) ^ 1u);
    push_bits_msb(stuffed_buf, &stuffed_pos, sc_field, 4u);

    if (len <= 16u) {
        crc = can_crc17_bits(stuffed_buf, stuffed_pos, CAN_CRC17_ISO_INIT);
        if (out_crc_width != NULL) {
            *out_crc_width = 17u;
        }
    } else {
        crc = can_crc21_bits(stuffed_buf, stuffed_pos, CAN_CRC21_ISO_INIT);
        if (out_crc_width != NULL) {
            *out_crc_width = 21u;
        }
    }

    return (LONG)crc;
}

/* ---- SAE J1939 29-bit extended identifier pack / unpack ---- */

WASM_EXPORT DWORD j1939_get_priority(DWORD can_id) {
    return (can_id >> 26) & 0x07u;
}

WASM_EXPORT DWORD j1939_get_edp(DWORD can_id) {
    return (can_id >> 25) & 0x01u;
}

WASM_EXPORT DWORD j1939_get_dp(DWORD can_id) {
    return (can_id >> 24) & 0x01u;
}

WASM_EXPORT DWORD j1939_get_pf(DWORD can_id) {
    return (can_id >> 16) & 0xFFu;
}

WASM_EXPORT DWORD j1939_get_ps(DWORD can_id) {
    return (can_id >> 8) & 0xFFu;
}

WASM_EXPORT DWORD j1939_get_sa(DWORD can_id) {
    return can_id & 0xFFu;
}

WASM_EXPORT DWORD j1939_is_pdu2(DWORD can_id) {
    return (j1939_get_pf(can_id) >= J1939_PDU1_THRESHOLD) ? 1u : 0u;
}

WASM_EXPORT DWORD j1939_is_pdu1(DWORD can_id) {
    return (j1939_get_pf(can_id) < J1939_PDU1_THRESHOLD) ? 1u : 0u;
}

WASM_EXPORT DWORD j1939_get_da(DWORD can_id) {
    if (j1939_is_pdu1(can_id)) {
        return j1939_get_ps(can_id);
    }
    return J1939_ADDR_GLOBAL;
}

WASM_EXPORT DWORD j1939_get_ge(DWORD can_id) {
    if (j1939_is_pdu2(can_id)) {
        return j1939_get_ps(can_id);
    }
    return 0u;
}

WASM_EXPORT DWORD j1939_get_pgn(DWORD can_id) {
    DWORD edp = j1939_get_edp(can_id);
    DWORD dp  = j1939_get_dp(can_id);
    DWORD pf  = j1939_get_pf(can_id);
    DWORD ps  = j1939_get_ps(can_id);
    DWORD pgn = (edp << 17) | (dp << 16) | (pf << 8);
    if (pf >= J1939_PDU1_THRESHOLD) {
        pgn |= ps;
    }
    return pgn;
}

WASM_EXPORT DWORD j1939_is_broadcast(DWORD can_id) {
    if (j1939_is_pdu2(can_id)) {
        return 1u;
    }
    return (j1939_get_ps(can_id) == J1939_ADDR_GLOBAL) ? 1u : 0u;
}

WASM_EXPORT DWORD j1939_pgn_is_pdu2(DWORD pgn) {
    return (((pgn >> 8) & 0xFFu) >= J1939_PDU1_THRESHOLD) ? 1u : 0u;
}

WASM_EXPORT DWORD j1939_pgn_is_pdu1(DWORD pgn) {
    return (((pgn >> 8) & 0xFFu) < J1939_PDU1_THRESHOLD) ? 1u : 0u;
}

WASM_EXPORT DWORD j1939_pgn_is_proprietary_a(DWORD pgn) {
    return (pgn == J1939_PGN_PROP_A || pgn == J1939_PGN_PROP_A2) ? 1u : 0u;
}

WASM_EXPORT DWORD j1939_pgn_is_proprietary_b(DWORD pgn) {
    DWORD pf = (pgn >> 8) & 0xFFu;
    return (pf == 0xFFu && (pgn <= J1939_MAX_PGN)) ? 1u : 0u;
}

/* Raw 29-bit J1939 ID pack from individual header fields */
WASM_EXPORT LONG j1939_id_pack_fields(
    DWORD priority,
    DWORD edp,
    DWORD dp,
    DWORD pf,
    DWORD ps,
    DWORD sa
) {
    DWORD id;
    if (priority > J1939_MAX_PRIORITY || edp > 1u || dp > 1u ||
        pf > 0xFFu || ps > 0xFFu || sa > 0xFFu) {
        return CAN_ERR_BAD_ID;
    }
    id = (priority << 26) |
         (edp << 25) |
         (dp << 24) |
         (pf << 16) |
         (ps << 8) |
         sa;
    return (LONG)(id & CAN_EFF_MASK);
}

/*
 * Pack a 29-bit J1939 ID from (priority, pgn, sa, da).
 * For PDU1 (PF < 240): low byte of pgn must be 0; da is placed into PS.
 * For PDU2 (PF >= 240): low byte of pgn (GE) is placed into PS; da is ignored.
 * Returns 29-bit ID (without CAN_EFF_FLAG), or negative error code.
 */
WASM_EXPORT LONG j1939_id_pack(DWORD priority, DWORD pgn, DWORD sa, DWORD da) {
    DWORD pf;
    DWORD ps;
    DWORD id;

    if (priority > J1939_MAX_PRIORITY || sa > 0xFFu || da > 0xFFu) {
        return CAN_ERR_BAD_ID;
    }
    if (pgn > J1939_MAX_PGN) {
        return CAN_ERR_BAD_PGN;
    }

    pf = (pgn >> 8) & 0xFFu;
    if (pf < J1939_PDU1_THRESHOLD) {
        if ((pgn & 0xFFu) != 0u) {
            return CAN_ERR_BAD_PGN;
        }
        ps = da;
    } else {
        ps = pgn & 0xFFu;
    }

    id = (priority << 26) |
         ((pgn & 0x3FF00u) << 8) |
         (ps << 8) |
         sa;
    return (LONG)(id & CAN_EFF_MASK);
}

/*
 * Same as j1939_id_pack, writing the result with CAN_EFF_FLAG set to out_id.
 * Returns CAN_OK or negative error code (safe because bit 31 is set in valid EFF IDs).
 */
WASM_EXPORT LONG j1939_id_pack_eff(DWORD priority, DWORD pgn, DWORD sa, DWORD da, DWORD *out_id) {
    LONG raw;
    if (out_id == NULL) {
        return CAN_ERR_INVALID;
    }
    raw = j1939_id_pack(priority, pgn, sa, da);
    if (raw < 0) {
        return raw;
    }
    *out_id = ((DWORD)raw) | CAN_EFF_FLAG;
    return CAN_OK;
}

/*
 * Unpacks a 29-bit J1939 ID into a 12-byte little-endian record:
 *   [0]     priority (0..7)
 *   [1]     edp      (0..1)
 *   [2]     dp       (0..1)
 *   [3]     pf       (0..255)
 *   [4]     ps       (0..255)
 *   [5]     sa       (0..255)
 *   [6]     da       (ps for PDU1, 0xFF for PDU2)
 *   [7]     is_pdu2  (0 or 1)
 *   [8..11] pgn      (uint32 LE, 18-bit PGN)
 * Returns 12 on success or negative error code.
 */
WASM_EXPORT LONG j1939_id_unpack(DWORD can_id, BYTE *out_buf, DWORD out_cap) {
    DWORD raw = can_id & CAN_EFF_MASK;
    if (out_buf == NULL) {
        return CAN_ERR_INVALID;
    }
    if (out_cap < 12u) {
        return CAN_ERR_BUFFER_SMALL;
    }

    out_buf[0] = (BYTE)j1939_get_priority(raw);
    out_buf[1] = (BYTE)j1939_get_edp(raw);
    out_buf[2] = (BYTE)j1939_get_dp(raw);
    out_buf[3] = (BYTE)j1939_get_pf(raw);
    out_buf[4] = (BYTE)j1939_get_ps(raw);
    out_buf[5] = (BYTE)j1939_get_sa(raw);
    out_buf[6] = (BYTE)j1939_get_da(raw);
    out_buf[7] = (BYTE)j1939_is_pdu2(raw);
    can_wr_le32(out_buf + 8u, j1939_get_pgn(raw));
    return 12;
}

/* ---- J1939-21 3-byte PGN Request payload encode / decode ---- */

WASM_EXPORT LONG j1939_encode_request_pgn(DWORD pgn, BYTE *out_buf, DWORD out_cap) {
    if (out_buf == NULL) {
        return CAN_ERR_INVALID;
    }
    if (out_cap < 3u) {
        return CAN_ERR_BUFFER_SMALL;
    }
    if (pgn > J1939_MAX_PGN) {
        return CAN_ERR_BAD_PGN;
    }
    out_buf[0] = (BYTE)(pgn & 0xFFu);
    out_buf[1] = (BYTE)((pgn >> 8) & 0xFFu);
    out_buf[2] = (BYTE)((pgn >> 16) & 0xFFu);
    return 3;
}

WASM_EXPORT LONG j1939_decode_request_pgn(const BYTE *buf, DWORD len) {
    DWORD pgn;
    if (buf == NULL) {
        return CAN_ERR_INVALID;
    }
    if (len < 3u) {
        return CAN_ERR_TRUNCATED;
    }
    pgn = ((DWORD)buf[0]) | ((DWORD)buf[1] << 8) | ((DWORD)buf[2] << 16);
    if (pgn > J1939_MAX_PGN) {
        return CAN_ERR_BAD_PGN;
    }
    return (LONG)pgn;
}
