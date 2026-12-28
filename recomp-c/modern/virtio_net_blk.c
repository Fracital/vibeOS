/*
 * Standalone freestanding wasm32 OASIS VirtIO 1.2 virtio-net and virtio-blk
 * header, config space, feature/status, and partial checksum codec.
 *
 * Specifications:
 *   - OASIS Virtual I/O Device (VIRTIO) Version 1.2:
 *       Section 2.1   Device Status Field
 *       Section 2.2   Feature Bits
 *       Section 5.1.3 Network Device Feature Bits
 *       Section 5.1.4 Network Device Configuration Layout
 *       Section 5.1.6 Network Device Operation (virtio_net_hdr)
 *       Section 5.2.4 Block Device Configuration Layout
 *       Section 5.2.6 Block Device Operation (virtio_blk_req,
 *                     virtio_blk_discard_write_zeroes)
 *   - RFC 1071 Computing the Internet Checksum
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - Exported integer params use uint8_t / uint32_t / int32_t to avoid
 *     signext i8 ABI issues from JavaScript callers.
 *   - No 64-bit multiplication that could emit __multi3.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module metadata and static scratch buffers ---- */

#define VIRTIO_MODULE_VERSION           0x00010200u /* VirtIO 1.2.0 */
#define VIRTIO_SCRATCH_SIZE             4096u
#define VIRTIO_OUT_SIZE                 4096u

static uint8_t g_virtio_scratch[VIRTIO_SCRATCH_SIZE];
static uint8_t g_virtio_out[VIRTIO_OUT_SIZE];

/* ---- Return / error codes ---- */

#define VIRTIO_OK                       0
#define VIRTIO_ERR_NULL                 (-1)
#define VIRTIO_ERR_SIZE                 (-2)
#define VIRTIO_ERR_PARAM                (-3)
#define VIRTIO_ERR_STATUS               (-4)
#define VIRTIO_ERR_FEATURE              (-5)
#define VIRTIO_ERR_OVERFLOW             (-6)

/* ---- VirtIO PCI/MMIO common status bits (Section 2.1) ---- */

#define VIRTIO_STATUS_ACKNOWLEDGE       0x01u
#define VIRTIO_STATUS_DRIVER            0x02u
#define VIRTIO_STATUS_DRIVER_OK         0x04u
#define VIRTIO_STATUS_FEATURES_OK       0x08u
#define VIRTIO_STATUS_DEVICE_NEEDS_RESET 0x40u
#define VIRTIO_STATUS_FAILED            0x80u

#define VIRTIO_STATUS_VALID_MASK        (VIRTIO_STATUS_ACKNOWLEDGE | \
                                         VIRTIO_STATUS_DRIVER | \
                                         VIRTIO_STATUS_DRIVER_OK | \
                                         VIRTIO_STATUS_FEATURES_OK | \
                                         VIRTIO_STATUS_DEVICE_NEEDS_RESET | \
                                         VIRTIO_STATUS_FAILED)

/* ---- Device type IDs ---- */

#define VIRTIO_ID_NET                   1u
#define VIRTIO_ID_BLOCK                 2u

/* ---- virtio-net header constants (Section 5.1.6) ---- */

#define VIRTIO_NET_HDR_LEN              12u
#define VIRTIO_NET_HDR_LEGACY_LEN       10u

#define VIRTIO_NET_HDR_F_NEEDS_CSUM     0x01u
#define VIRTIO_NET_HDR_F_DATA_VALID     0x02u
#define VIRTIO_NET_HDR_F_RSC_INFO       0x04u
#define VIRTIO_NET_HDR_F_VALID_MASK     (VIRTIO_NET_HDR_F_NEEDS_CSUM | \
                                         VIRTIO_NET_HDR_F_DATA_VALID | \
                                         VIRTIO_NET_HDR_F_RSC_INFO)

#define VIRTIO_NET_HDR_GSO_NONE         0x00u
#define VIRTIO_NET_HDR_GSO_TCPV4        0x01u
#define VIRTIO_NET_HDR_GSO_UDP          0x03u
#define VIRTIO_NET_HDR_GSO_TCPV6        0x04u
#define VIRTIO_NET_HDR_GSO_ECN          0x80u

/* ---- virtio-net config space constants (Section 5.1.4) ---- */

#define VIRTIO_NET_CFG_BASE_LEN         16u
#define VIRTIO_NET_CFG_FULL_LEN         17u
#define VIRTIO_NET_MAC_LEN              6u

#define VIRTIO_NET_S_LINK_UP            0x0001u
#define VIRTIO_NET_S_ANNOUNCE           0x0002u
#define VIRTIO_NET_S_VALID_MASK         (VIRTIO_NET_S_LINK_UP | \
                                         VIRTIO_NET_S_ANNOUNCE)

#define VIRTIO_NET_SPEED_UNKNOWN        0xFFFFFFFFu
#define VIRTIO_NET_DUPLEX_HALF          0x00u
#define VIRTIO_NET_DUPLEX_FULL          0x01u
#define VIRTIO_NET_DUPLEX_UNKNOWN       0xFFu

/* ---- virtio-net feature bit numbers (Section 5.1.3, Section 6) ---- */

#define VIRTIO_NET_F_CSUM               0u
#define VIRTIO_NET_F_GUEST_CSUM         1u
#define VIRTIO_NET_F_MTU                3u
#define VIRTIO_NET_F_MAC                5u
#define VIRTIO_NET_F_GSO                6u
#define VIRTIO_NET_F_MRG_RXBUF          15u
#define VIRTIO_NET_F_STATUS             16u
#define VIRTIO_NET_F_CTRL_VQ            17u
#define VIRTIO_NET_F_MQ                 22u
#define VIRTIO_F_VERSION_1              32u

/* ---- virtio-blk request and config constants (Section 5.2) ---- */

#define VIRTIO_BLK_REQ_HDR_LEN          16u
#define VIRTIO_BLK_DISCARD_SEG_LEN      16u
#define VIRTIO_BLK_CFG_LEN              48u

#define VIRTIO_BLK_T_IN                 0u
#define VIRTIO_BLK_T_OUT                1u
#define VIRTIO_BLK_T_FLUSH              4u
#define VIRTIO_BLK_T_GET_ID             8u
#define VIRTIO_BLK_T_DISCARD            11u
#define VIRTIO_BLK_T_WRITE_ZEROES       13u
#define VIRTIO_BLK_T_SECURE_ERASE       14u

#define VIRTIO_BLK_S_OK                 0u
#define VIRTIO_BLK_S_IOERR              1u
#define VIRTIO_BLK_S_UNSUPP             2u

#define VIRTIO_BLK_WRITE_ZEROES_FLAG_UNMAP 0x00000001u

/* ---- Decoded structs (internal / caller-provided flat buffers) ---- */

typedef struct {
    uint8_t  flags;
    uint8_t  gso_type;
    uint16_t hdr_len;
    uint16_t gso_size;
    uint16_t csum_start;
    uint16_t csum_offset;
    uint16_t num_buffers;
} virtio_net_hdr_t;

typedef struct {
    uint8_t  mac[VIRTIO_NET_MAC_LEN];
    uint16_t status;
    uint16_t max_virtqueue_pairs;
    uint16_t mtu;
    uint32_t speed;
    uint8_t  duplex;
    uint8_t  has_duplex;
} virtio_net_cfg_t;

typedef struct {
    uint32_t type;
    uint32_t reserved;
    uint32_t sector_lo;
    uint32_t sector_hi;
} virtio_blk_req_hdr_t;

typedef struct {
    uint32_t sector_lo;
    uint32_t sector_hi;
    uint32_t num_sectors;
    uint32_t flags;
} virtio_blk_discard_seg_t;

typedef struct {
    uint32_t capacity_lo;
    uint32_t capacity_hi;
    uint32_t size_max;
    uint32_t seg_max;
    uint16_t cylinders;
    uint8_t  heads;
    uint8_t  sectors;
    uint32_t blk_size;
    uint8_t  physical_block_exp;
    uint8_t  alignment_offset;
    uint16_t min_io_size;
    uint32_t opt_io_size;
    uint8_t  writeback;
    uint8_t  unused0;
    uint16_t num_queues;
    uint32_t max_discard_sectors;
    uint32_t max_discard_seg;
    uint32_t discard_sector_alignment;
} virtio_blk_cfg_t;

/* ---- Internal volatile byte helpers (prevent memset/memcpy emission) ---- */

INTERNAL void v_memzero(uint8_t *dst, uint32_t len)
{
    volatile uint8_t *p = dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void v_memcpy(uint8_t *dst, const uint8_t *src, uint32_t len)
{
    volatile uint8_t *d = dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        d[i] = src[i];
    }
}

INTERNAL uint16_t read_le16(const uint8_t *p)
{
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

INTERNAL void write_le16(uint8_t *p, uint16_t v)
{
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

INTERNAL uint32_t read_le32(const uint8_t *p)
{
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

INTERNAL void write_le32(uint8_t *p, uint32_t v)
{
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

INTERNAL uint16_t read_be16(const uint8_t *p)
{
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

INTERNAL void write_be16(uint8_t *p, uint16_t v)
{
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

/* ---- Module info and static buffer accessors ---- */

WASM_EXPORT uint32_t virtio_module_version(void)
{
    return VIRTIO_MODULE_VERSION;
}

WASM_EXPORT uint8_t *virtio_scratch_ptr(void)
{
    return g_virtio_scratch;
}

WASM_EXPORT uint32_t virtio_scratch_size(void)
{
    return VIRTIO_SCRATCH_SIZE;
}

WASM_EXPORT uint8_t *virtio_out_ptr(void)
{
    return g_virtio_out;
}

WASM_EXPORT uint32_t virtio_out_size(void)
{
    return VIRTIO_OUT_SIZE;
}

WASM_EXPORT void virtio_reset_buffers(void)
{
    v_memzero(g_virtio_scratch, VIRTIO_SCRATCH_SIZE);
    v_memzero(g_virtio_out, VIRTIO_OUT_SIZE);
}

/* ---- Common device status bit helpers (Section 2.1) ---- */

WASM_EXPORT uint32_t virtio_status_validate(uint8_t status, uint32_t modern)
{
    /* Reject undefined status bits. */
    if ((status & ~VIRTIO_STATUS_VALID_MASK) != 0u) {
        return 0u;
    }

    /* Reset state (0) is always valid. */
    if (status == 0u) {
        return 1u;
    }

    /* DRIVER requires ACKNOWLEDGE (unless FAILED is asserted). */
    if ((status & VIRTIO_STATUS_DRIVER) != 0u &&
        (status & VIRTIO_STATUS_ACKNOWLEDGE) == 0u &&
        (status & VIRTIO_STATUS_FAILED) == 0u) {
        return 0u;
    }

    /* FEATURES_OK requires ACKNOWLEDGE and DRIVER. */
    if ((status & VIRTIO_STATUS_FEATURES_OK) != 0u) {
        if ((status & (VIRTIO_STATUS_ACKNOWLEDGE | VIRTIO_STATUS_DRIVER)) !=
            (VIRTIO_STATUS_ACKNOWLEDGE | VIRTIO_STATUS_DRIVER)) {
            return 0u;
        }
    }

    /* DRIVER_OK requires ACKNOWLEDGE, DRIVER, and (for modern) FEATURES_OK. */
    if ((status & VIRTIO_STATUS_DRIVER_OK) != 0u) {
        uint32_t req = VIRTIO_STATUS_ACKNOWLEDGE | VIRTIO_STATUS_DRIVER;
        if (modern != 0u) {
            req |= VIRTIO_STATUS_FEATURES_OK;
        }
        if ((status & req) != req) {
            return 0u;
        }
        /* Cannot claim DRIVER_OK alongside FAILED. */
        if ((status & VIRTIO_STATUS_FAILED) != 0u) {
            return 0u;
        }
    }

    return 1u;
}

WASM_EXPORT uint32_t virtio_status_transition_valid(uint8_t prev, uint8_t next, uint32_t modern)
{
    /* Reset (next == 0) is always permitted from any valid state. */
    if (next == 0u) {
        return 1u;
    }

    if (virtio_status_validate(next, modern) == 0u) {
        return 0u;
    }

    /* Per VirtIO 1.2 Section 2.1, driver must not clear status bits except on reset. */
    if ((prev & ~next) != 0u) {
        return 0u;
    }

    return 1u;
}

/* ---- Feature bit helpers (Section 2.2, 5.1.3) ---- */

WASM_EXPORT uint32_t virtio_feature_has_bit(uint32_t feat_lo, uint32_t feat_hi, uint32_t bit)
{
    if (bit < 32u) {
        return (feat_lo >> bit) & 1u;
    }
    if (bit < 64u) {
        return (feat_hi >> (bit - 32u)) & 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t virtio_feature_set_lo(uint32_t feat_lo, uint32_t bit)
{
    if (bit < 32u) {
        return feat_lo | (1u << bit);
    }
    return feat_lo;
}

WASM_EXPORT uint32_t virtio_feature_set_hi(uint32_t feat_hi, uint32_t bit)
{
    if (bit >= 32u && bit < 64u) {
        return feat_hi | (1u << (bit - 32u));
    }
    return feat_hi;
}

WASM_EXPORT uint32_t virtio_feature_negotiate_lo(uint32_t dev_lo, uint32_t drv_lo)
{
    return dev_lo & drv_lo;
}

WASM_EXPORT uint32_t virtio_feature_negotiate_hi(uint32_t dev_hi, uint32_t drv_hi)
{
    return dev_hi & drv_hi;
}

WASM_EXPORT uint32_t virtio_net_features_validate(uint32_t feat_lo, uint32_t feat_hi)
{
    /* VIRTIO_NET_F_MQ requires VIRTIO_NET_F_CTRL_VQ. */
    if (virtio_feature_has_bit(feat_lo, feat_hi, VIRTIO_NET_F_MQ) != 0u &&
        virtio_feature_has_bit(feat_lo, feat_hi, VIRTIO_NET_F_CTRL_VQ) == 0u) {
        return 0u;
    }

    /* VIRTIO_NET_F_GSO implies CSUM (or legacy host offload); flag invalid if not. */
    if (virtio_feature_has_bit(feat_lo, feat_hi, VIRTIO_NET_F_GSO) != 0u &&
        virtio_feature_has_bit(feat_lo, feat_hi, VIRTIO_NET_F_CSUM) == 0u) {
        return 0u;
    }

    return 1u;
}

WASM_EXPORT uint32_t virtio_net_features_summary(uint32_t feat_lo, uint32_t feat_hi)
{
    /* Pack named virtio-net feature flags into a compact bitmask for callers. */
    uint32_t s = 0u;
    if (virtio_feature_has_bit(feat_lo, feat_hi, VIRTIO_NET_F_CSUM))       s |= (1u << 0);
    if (virtio_feature_has_bit(feat_lo, feat_hi, VIRTIO_NET_F_GUEST_CSUM)) s |= (1u << 1);
    if (virtio_feature_has_bit(feat_lo, feat_hi, VIRTIO_NET_F_MTU))        s |= (1u << 2);
    if (virtio_feature_has_bit(feat_lo, feat_hi, VIRTIO_NET_F_MAC))        s |= (1u << 3);
    if (virtio_feature_has_bit(feat_lo, feat_hi, VIRTIO_NET_F_GSO))        s |= (1u << 4);
    if (virtio_feature_has_bit(feat_lo, feat_hi, VIRTIO_NET_F_MRG_RXBUF))  s |= (1u << 5);
    if (virtio_feature_has_bit(feat_lo, feat_hi, VIRTIO_NET_F_STATUS))     s |= (1u << 6);
    if (virtio_feature_has_bit(feat_lo, feat_hi, VIRTIO_NET_F_CTRL_VQ))    s |= (1u << 7);
    if (virtio_feature_has_bit(feat_lo, feat_hi, VIRTIO_NET_F_MQ))         s |= (1u << 8);
    if (virtio_feature_has_bit(feat_lo, feat_hi, VIRTIO_F_VERSION_1))      s |= (1u << 9);
    return s;
}

/* ---- virtio-net header codec (Section 5.1.6) ---- */

WASM_EXPORT uint32_t virtio_net_hdr_validate(uint8_t flags, uint8_t gso_type)
{
    uint8_t base_gso;

    if ((flags & ~VIRTIO_NET_HDR_F_VALID_MASK) != 0u) {
        return 0u;
    }

    base_gso = (uint8_t)(gso_type & ~VIRTIO_NET_HDR_GSO_ECN);
    if (base_gso != VIRTIO_NET_HDR_GSO_NONE &&
        base_gso != VIRTIO_NET_HDR_GSO_TCPV4 &&
        base_gso != VIRTIO_NET_HDR_GSO_UDP &&
        base_gso != VIRTIO_NET_HDR_GSO_TCPV6) {
        return 0u;
    }

    /* ECN bit is only meaningful when GSO is active. */
    if ((gso_type & VIRTIO_NET_HDR_GSO_ECN) != 0u &&
        base_gso == VIRTIO_NET_HDR_GSO_NONE) {
        return 0u;
    }

    return 1u;
}

WASM_EXPORT int32_t virtio_net_hdr_encode(
    uint8_t *out,
    uint32_t out_len,
    uint8_t  flags,
    uint8_t  gso_type,
    uint32_t hdr_len,
    uint32_t gso_size,
    uint32_t csum_start,
    uint32_t csum_offset,
    uint32_t num_buffers)
{
    if (out == NULL) {
        return VIRTIO_ERR_NULL;
    }
    if (out_len < VIRTIO_NET_HDR_LEN) {
        return VIRTIO_ERR_SIZE;
    }
    if (virtio_net_hdr_validate(flags, gso_type) == 0u) {
        return VIRTIO_ERR_PARAM;
    }

    out[0] = flags;
    out[1] = gso_type;
    write_le16(out + 2, (uint16_t)(hdr_len & 0xFFFFu));
    write_le16(out + 4, (uint16_t)(gso_size & 0xFFFFu));
    write_le16(out + 6, (uint16_t)(csum_start & 0xFFFFu));
    write_le16(out + 8, (uint16_t)(csum_offset & 0xFFFFu));
    write_le16(out + 10, (uint16_t)(num_buffers & 0xFFFFu));
    return (int32_t)VIRTIO_NET_HDR_LEN;
}

WASM_EXPORT int32_t virtio_net_hdr_encode_legacy(
    uint8_t *out,
    uint32_t out_len,
    uint8_t  flags,
    uint8_t  gso_type,
    uint32_t hdr_len,
    uint32_t gso_size,
    uint32_t csum_start,
    uint32_t csum_offset)
{
    if (out == NULL) {
        return VIRTIO_ERR_NULL;
    }
    if (out_len < VIRTIO_NET_HDR_LEGACY_LEN) {
        return VIRTIO_ERR_SIZE;
    }
    if (virtio_net_hdr_validate(flags, gso_type) == 0u) {
        return VIRTIO_ERR_PARAM;
    }

    out[0] = flags;
    out[1] = gso_type;
    write_le16(out + 2, (uint16_t)(hdr_len & 0xFFFFu));
    write_le16(out + 4, (uint16_t)(gso_size & 0xFFFFu));
    write_le16(out + 6, (uint16_t)(csum_start & 0xFFFFu));
    write_le16(out + 8, (uint16_t)(csum_offset & 0xFFFFu));
    return (int32_t)VIRTIO_NET_HDR_LEGACY_LEN;
}

/*
 * Decode a 12-byte modern (or 10-byte legacy) virtio-net header into a
 * 7 x uint32_t array (28 bytes):
 *   [0] flags
 *   [1] gso_type
 *   [2] hdr_len
 *   [3] gso_size
 *   [4] csum_start
 *   [5] csum_offset
 *   [6] num_buffers (0 for 10-byte legacy header)
 */
WASM_EXPORT int32_t virtio_net_hdr_decode(
    const uint8_t *in,
    uint32_t in_len,
    uint32_t *fields_out)
{
    if (in == NULL || fields_out == NULL) {
        return VIRTIO_ERR_NULL;
    }
    if (in_len < VIRTIO_NET_HDR_LEGACY_LEN) {
        return VIRTIO_ERR_SIZE;
    }

    fields_out[0] = (uint32_t)in[0];
    fields_out[1] = (uint32_t)in[1];
    fields_out[2] = (uint32_t)read_le16(in + 2);
    fields_out[3] = (uint32_t)read_le16(in + 4);
    fields_out[4] = (uint32_t)read_le16(in + 6);
    fields_out[5] = (uint32_t)read_le16(in + 8);
    fields_out[6] = (in_len >= VIRTIO_NET_HDR_LEN)
                  ? (uint32_t)read_le16(in + 10)
                  : 0u;
    return (int32_t)((in_len >= VIRTIO_NET_HDR_LEN)
                     ? VIRTIO_NET_HDR_LEN
                     : VIRTIO_NET_HDR_LEGACY_LEN);
}

/* ---- virtio-net config space codec (Section 5.1.4) ---- */

WASM_EXPORT int32_t virtio_net_cfg_encode(
    uint8_t *out,
    uint32_t out_len,
    const uint8_t *mac6,
    uint32_t status,
    uint32_t max_vq_pairs,
    uint32_t mtu,
    uint32_t speed,
    uint8_t  duplex)
{
    if (out == NULL || mac6 == NULL) {
        return VIRTIO_ERR_NULL;
    }
    if (out_len < VIRTIO_NET_CFG_BASE_LEN) {
        return VIRTIO_ERR_SIZE;
    }

    v_memcpy(out, mac6, VIRTIO_NET_MAC_LEN);
    write_le16(out + 6, (uint16_t)(status & 0xFFFFu));
    write_le16(out + 8, (uint16_t)(max_vq_pairs & 0xFFFFu));
    write_le16(out + 10, (uint16_t)(mtu & 0xFFFFu));
    write_le32(out + 12, speed);
    if (out_len >= VIRTIO_NET_CFG_FULL_LEN) {
        out[16] = duplex;
        return (int32_t)VIRTIO_NET_CFG_FULL_LEN;
    }
    return (int32_t)VIRTIO_NET_CFG_BASE_LEN;
}

/*
 * Decode virtio-net config space (16 bytes base, optional 17th byte duplex).
 * mac_out receives 6 bytes; words_out receives 5 x uint32_t:
 *   [0] status
 *   [1] max_virtqueue_pairs
 *   [2] mtu
 *   [3] speed
 *   [4] duplex (VIRTIO_NET_DUPLEX_UNKNOWN if in_len < 17)
 */
WASM_EXPORT int32_t virtio_net_cfg_decode(
    const uint8_t *in,
    uint32_t in_len,
    uint8_t *mac_out,
    uint32_t *words_out)
{
    if (in == NULL || mac_out == NULL || words_out == NULL) {
        return VIRTIO_ERR_NULL;
    }
    if (in_len < VIRTIO_NET_CFG_BASE_LEN) {
        return VIRTIO_ERR_SIZE;
    }

    v_memcpy(mac_out, in, VIRTIO_NET_MAC_LEN);
    words_out[0] = (uint32_t)read_le16(in + 6);
    words_out[1] = (uint32_t)read_le16(in + 8);
    words_out[2] = (uint32_t)read_le16(in + 10);
    words_out[3] = read_le32(in + 12);
    if (in_len >= VIRTIO_NET_CFG_FULL_LEN) {
        words_out[4] = (uint32_t)in[16];
        return (int32_t)VIRTIO_NET_CFG_FULL_LEN;
    }
    words_out[4] = (uint32_t)VIRTIO_NET_DUPLEX_UNKNOWN;
    return (int32_t)VIRTIO_NET_CFG_BASE_LEN;
}

WASM_EXPORT uint32_t virtio_net_cfg_status_valid(uint32_t status)
{
    return ((status & ~VIRTIO_NET_S_VALID_MASK) == 0u) ? 1u : 0u;
}

/* ---- Partial checksum completion (VIRTIO_NET_HDR_F_NEEDS_CSUM) ---- */

INTERNAL uint16_t fold_ones_complement(uint32_t sum)
{
    while ((sum >> 16) != 0u) {
        sum = (sum & 0xFFFFu) + (sum >> 16);
    }
    return (uint16_t)(~sum & 0xFFFFu);
}

/*
 * Compute RFC 1071 ones-complement checksum over data[0..len).
 * Returns host-order 16-bit value ready to write in big-endian (network) order.
 */
WASM_EXPORT uint32_t virtio_net_csum_compute(const uint8_t *data, uint32_t len)
{
    uint32_t sum = 0u;
    uint32_t i = 0u;

    if (data == NULL) {
        return 0u;
    }

    while (i + 1u < len) {
        sum += (uint32_t)read_be16(data + i);
        i += 2u;
    }
    if (i < len) {
        sum += ((uint32_t)data[i] << 8);
    }

    return (uint32_t)fold_ones_complement(sum);
}

/*
 * Complete a partial checksum in packet[0..pkt_len) for a virtio-net buffer
 * with VIRTIO_NET_HDR_F_NEEDS_CSUM set.
 * Sums packet[csum_start..pkt_len) (which already holds the pseudo-header
 * checksum at csum_start + csum_offset) and writes the folded ones-complement
 * result in big-endian order at csum_start + csum_offset.
 * When zero_to_ffff is non-zero (UDP per RFC 768), a 0x0000 result is written
 * as 0xFFFF.
 * Returns the written 16-bit checksum, or negative VIRTIO_ERR_* on error.
 */
WASM_EXPORT int32_t virtio_net_csum_complete(
    uint8_t *packet,
    uint32_t pkt_len,
    uint32_t csum_start,
    uint32_t csum_offset,
    uint32_t zero_to_ffff)
{
    uint32_t csum_pos;
    uint32_t csum_val;

    if (packet == NULL) {
        return VIRTIO_ERR_NULL;
    }
    if (csum_start >= pkt_len) {
        return VIRTIO_ERR_PARAM;
    }
    if (csum_offset > pkt_len - csum_start) {
        return VIRTIO_ERR_OVERFLOW;
    }
    csum_pos = csum_start + csum_offset;
    if (csum_pos > pkt_len || (pkt_len - csum_pos) < 2u) {
        return VIRTIO_ERR_SIZE;
    }

    csum_val = virtio_net_csum_compute(packet + csum_start, pkt_len - csum_start);
    if (zero_to_ffff != 0u && csum_val == 0u) {
        csum_val = 0xFFFFu;
    }
    write_be16(packet + csum_pos, (uint16_t)csum_val);
    return (int32_t)csum_val;
}

/*
 * Complete partial checksum using a wire virtio-net header buffer (10 or 12 B).
 * If VIRTIO_NET_HDR_F_NEEDS_CSUM is set, completes the checksum on packet[],
 * clears NEEDS_CSUM, and sets DATA_VALID in hdr[].
 * Returns the computed 16-bit checksum, or 0 if NEEDS_CSUM was not set,
 * or negative VIRTIO_ERR_* on error.
 */
WASM_EXPORT int32_t virtio_net_hdr_complete_csum(
    uint8_t *hdr,
    uint32_t hdr_len,
    uint8_t *packet,
    uint32_t pkt_len,
    uint32_t zero_to_ffff)
{
    uint8_t flags;
    uint32_t csum_start;
    uint32_t csum_offset;
    int32_t rc;

    if (hdr == NULL || packet == NULL) {
        return VIRTIO_ERR_NULL;
    }
    if (hdr_len < VIRTIO_NET_HDR_LEGACY_LEN) {
        return VIRTIO_ERR_SIZE;
    }

    flags = hdr[0];
    if ((flags & VIRTIO_NET_HDR_F_NEEDS_CSUM) == 0u) {
        return 0;
    }

    csum_start = (uint32_t)read_le16(hdr + 6);
    csum_offset = (uint32_t)read_le16(hdr + 8);
    rc = virtio_net_csum_complete(packet, pkt_len, csum_start, csum_offset, zero_to_ffff);
    if (rc < 0) {
        return rc;
    }

    flags = (uint8_t)((flags & ~VIRTIO_NET_HDR_F_NEEDS_CSUM) | VIRTIO_NET_HDR_F_DATA_VALID);
    hdr[0] = flags;
    return rc;
}

/* ---- virtio-blk request header and status (Section 5.2.6) ---- */

WASM_EXPORT uint32_t virtio_blk_req_type_valid(uint32_t type)
{
    return (type == VIRTIO_BLK_T_IN ||
            type == VIRTIO_BLK_T_OUT ||
            type == VIRTIO_BLK_T_FLUSH ||
            type == VIRTIO_BLK_T_GET_ID ||
            type == VIRTIO_BLK_T_DISCARD ||
            type == VIRTIO_BLK_T_WRITE_ZEROES ||
            type == VIRTIO_BLK_T_SECURE_ERASE) ? 1u : 0u;
}

WASM_EXPORT uint32_t virtio_blk_status_valid(uint8_t status)
{
    return (status == VIRTIO_BLK_S_OK ||
            status == VIRTIO_BLK_S_IOERR ||
            status == VIRTIO_BLK_S_UNSUPP) ? 1u : 0u;
}

WASM_EXPORT int32_t virtio_blk_req_hdr_encode(
    uint8_t *out,
    uint32_t out_len,
    uint32_t type,
    uint32_t reserved,
    uint32_t sector_lo,
    uint32_t sector_hi)
{
    if (out == NULL) {
        return VIRTIO_ERR_NULL;
    }
    if (out_len < VIRTIO_BLK_REQ_HDR_LEN) {
        return VIRTIO_ERR_SIZE;
    }
    if (virtio_blk_req_type_valid(type) == 0u) {
        return VIRTIO_ERR_PARAM;
    }

    write_le32(out + 0, type);
    write_le32(out + 4, reserved);
    write_le32(out + 8, sector_lo);
    write_le32(out + 12, sector_hi);
    return (int32_t)VIRTIO_BLK_REQ_HDR_LEN;
}

/*
 * Decode 16-byte virtio-blk request header into 4 x uint32_t:
 *   [0] type
 *   [1] reserved
 *   [2] sector_lo
 *   [3] sector_hi
 */
WASM_EXPORT int32_t virtio_blk_req_hdr_decode(
    const uint8_t *in,
    uint32_t in_len,
    uint32_t *fields_out)
{
    if (in == NULL || fields_out == NULL) {
        return VIRTIO_ERR_NULL;
    }
    if (in_len < VIRTIO_BLK_REQ_HDR_LEN) {
        return VIRTIO_ERR_SIZE;
    }

    fields_out[0] = read_le32(in + 0);
    fields_out[1] = read_le32(in + 4);
    fields_out[2] = read_le32(in + 8);
    fields_out[3] = read_le32(in + 12);
    return (int32_t)VIRTIO_BLK_REQ_HDR_LEN;
}

/* ---- virtio-blk discard / write-zeroes segment (Section 5.2.6) ---- */

WASM_EXPORT int32_t virtio_blk_discard_seg_encode(
    uint8_t *out,
    uint32_t out_len,
    uint32_t sector_lo,
    uint32_t sector_hi,
    uint32_t num_sectors,
    uint32_t flags)
{
    if (out == NULL) {
        return VIRTIO_ERR_NULL;
    }
    if (out_len < VIRTIO_BLK_DISCARD_SEG_LEN) {
        return VIRTIO_ERR_SIZE;
    }
    if ((flags & ~VIRTIO_BLK_WRITE_ZEROES_FLAG_UNMAP) != 0u) {
        return VIRTIO_ERR_PARAM;
    }

    write_le32(out + 0, sector_lo);
    write_le32(out + 4, sector_hi);
    write_le32(out + 8, num_sectors);
    write_le32(out + 12, flags);
    return (int32_t)VIRTIO_BLK_DISCARD_SEG_LEN;
}

/*
 * Decode 16-byte virtio-blk discard/write-zeroes segment into 4 x uint32_t:
 *   [0] sector_lo
 *   [1] sector_hi
 *   [2] num_sectors
 *   [3] flags
 */
WASM_EXPORT int32_t virtio_blk_discard_seg_decode(
    const uint8_t *in,
    uint32_t in_len,
    uint32_t *fields_out)
{
    if (in == NULL || fields_out == NULL) {
        return VIRTIO_ERR_NULL;
    }
    if (in_len < VIRTIO_BLK_DISCARD_SEG_LEN) {
        return VIRTIO_ERR_SIZE;
    }

    fields_out[0] = read_le32(in + 0);
    fields_out[1] = read_le32(in + 4);
    fields_out[2] = read_le32(in + 8);
    fields_out[3] = read_le32(in + 12);
    return (int32_t)VIRTIO_BLK_DISCARD_SEG_LEN;
}

/* ---- virtio-blk config space codec (Section 5.2.4, 48 bytes) ---- */

/*
 * Encode virtio-blk config space from 17 x uint32_t words:
 *   [0]  capacity_lo
 *   [1]  capacity_hi
 *   [2]  size_max
 *   [3]  seg_max
 *   [4]  cylinders (u16)
 *   [5]  heads (u8)
 *   [6]  sectors (u8)
 *   [7]  blk_size
 *   [8]  physical_block_exp (u8)
 *   [9]  alignment_offset (u8)
 *   [10] min_io_size (u16)
 *   [11] opt_io_size
 *   [12] writeback (u8)
 *   [13] num_queues (u16)
 *   [14] max_discard_sectors
 *   [15] max_discard_seg
 *   [16] discard_sector_alignment
 */
WASM_EXPORT int32_t virtio_blk_cfg_encode(
    uint8_t *out,
    uint32_t out_len,
    const uint32_t *words)
{
    if (out == NULL || words == NULL) {
        return VIRTIO_ERR_NULL;
    }
    if (out_len < VIRTIO_BLK_CFG_LEN) {
        return VIRTIO_ERR_SIZE;
    }

    write_le32(out + 0, words[0]);                       /* capacity_lo */
    write_le32(out + 4, words[1]);                       /* capacity_hi */
    write_le32(out + 8, words[2]);                       /* size_max */
    write_le32(out + 12, words[3]);                      /* seg_max */
    write_le16(out + 16, (uint16_t)(words[4] & 0xFFFFu));/* cylinders */
    out[18] = (uint8_t)(words[5] & 0xFFu);               /* heads */
    out[19] = (uint8_t)(words[6] & 0xFFu);               /* sectors */
    write_le32(out + 20, words[7]);                      /* blk_size */
    out[24] = (uint8_t)(words[8] & 0xFFu);               /* physical_block_exp */
    out[25] = (uint8_t)(words[9] & 0xFFu);               /* alignment_offset */
    write_le16(out + 26, (uint16_t)(words[10] & 0xFFFFu)); /* min_io_size */
    write_le32(out + 28, words[11]);                     /* opt_io_size */
    out[32] = (uint8_t)(words[12] & 0xFFu);              /* writeback */
    out[33] = 0u;                                        /* unused0 */
    write_le16(out + 34, (uint16_t)(words[13] & 0xFFFFu)); /* num_queues */
    write_le32(out + 36, words[14]);                     /* max_discard_sectors */
    write_le32(out + 40, words[15]);                     /* max_discard_seg */
    write_le32(out + 44, words[16]);                     /* discard_sector_alignment */
    return (int32_t)VIRTIO_BLK_CFG_LEN;
}

/*
 * Decode 48-byte virtio-blk config space into 17 x uint32_t words
 * (same layout as virtio_blk_cfg_encode).
 */
WASM_EXPORT int32_t virtio_blk_cfg_decode(
    const uint8_t *in,
    uint32_t in_len,
    uint32_t *words_out)
{
    if (in == NULL || words_out == NULL) {
        return VIRTIO_ERR_NULL;
    }
    if (in_len < VIRTIO_BLK_CFG_LEN) {
        return VIRTIO_ERR_SIZE;
    }

    words_out[0]  = read_le32(in + 0);
    words_out[1]  = read_le32(in + 4);
    words_out[2]  = read_le32(in + 8);
    words_out[3]  = read_le32(in + 12);
    words_out[4]  = (uint32_t)read_le16(in + 16);
    words_out[5]  = (uint32_t)in[18];
    words_out[6]  = (uint32_t)in[19];
    words_out[7]  = read_le32(in + 20);
    words_out[8]  = (uint32_t)in[24];
    words_out[9]  = (uint32_t)in[25];
    words_out[10] = (uint32_t)read_le16(in + 26);
    words_out[11] = read_le32(in + 28);
    words_out[12] = (uint32_t)in[32];
    words_out[13] = (uint32_t)read_le16(in + 34);
    words_out[14] = read_le32(in + 36);
    words_out[15] = read_le32(in + 40);
    words_out[16] = read_le32(in + 44);
    return (int32_t)VIRTIO_BLK_CFG_LEN;
}
