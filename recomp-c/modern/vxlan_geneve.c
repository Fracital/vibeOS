/*
 * Standalone VXLAN (RFC 7348), Geneve (RFC 8926), GRE (RFC 2784/2890),
 * and NVGRE (RFC 7637) tunnel header codec for wasm32-freestanding.
 *
 * Specifications:
 *   - IETF RFC 7348: Virtual eXtensible Local Area Network (VXLAN)
 *       8-byte big-endian header: Flags (I-bit 0x08), Reserved (24b),
 *       VNI (24b), Reserved (8b). Default UDP destination port 4789.
 *   - IETF RFC 8926: Geneve: Generic Network Virtualization Encapsulation
 *       8-byte base header (Ver=0, Opt Len in 4B words, O/C flags, Rsvd,
 *       Protocol Type EtherType, 24b VNI, Rsvd) + TLV options (Option Class
 *       16b, Type 8b, R/Length 5b in 4B words). Default UDP port 6081.
 *   - IETF RFC 2784 / RFC 2890: Generic Routing Encapsulation (GRE)
 *       C/R/K/S flags, Ver=0, Protocol Type, optional Checksum+Reserved1,
 *       optional Key, optional Sequence Number, RFC 1071 ones-complement
 *       header+payload checksum.
 *   - IETF RFC 7637: NVGRE (Network Virtualization using GRE)
 *       GRE with K=1, C=0, S=0, Ver=0, Protocol Type 0x6558 (TEB),
 *       24-bit VSID and 8-bit FlowID packed in the 32-bit GRE Key.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - Unsigned uint32_t / uint8_t* ABI parameters to avoid signext i8.
 *   - No 64-bit multiplies that emit __multi3.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- ABI version and status codes ---- */

#define VXG_ABI_VERSION          0x00010000u

#define VXG_OK                    0
#define VXG_ERR_NULL             (-1)
#define VXG_ERR_SHORT            (-2)
#define VXG_ERR_FLAGS            (-3)
#define VXG_ERR_RESERVED         (-4)
#define VXG_ERR_VERSION          (-5)
#define VXG_ERR_RANGE            (-6)
#define VXG_ERR_CHECKSUM         (-7)
#define VXG_ERR_OPTION           (-8)
#define VXG_ERR_NOT_FOUND        (-9)
#define VXG_ERR_PROTO            (-10)
#define VXG_ERR_ALIGN            (-11)

/* ---- Protocol constants ---- */

#define VXLAN_DEFAULT_PORT       4789u
#define VXLAN_HEADER_SIZE        8u
#define VXLAN_FLAG_I             0x08u
#define VXLAN_VNI_MAX            0x00FFFFFFu

#define GENEVE_DEFAULT_PORT      6081u
#define GENEVE_BASE_HEADER_SIZE  8u
#define GENEVE_MAX_OPT_WORDS     63u
#define GENEVE_MAX_OPT_BYTES     252u
#define GENEVE_MAX_HEADER_SIZE   260u
#define GENEVE_VERSION_0         0u
#define GENEVE_FLAG_O            0x80u
#define GENEVE_FLAG_C            0x40u
#define GENEVE_FLAG_RSVD_MASK    0x3Fu
#define GENEVE_OPT_HDR_SIZE      4u
#define GENEVE_OPT_MAX_WORDS     31u
#define GENEVE_OPT_MAX_DATA      124u
#define GENEVE_OPT_RSVD_MASK     0xE0u
#define GENEVE_OPT_LEN_MASK      0x1Fu
#define GENEVE_OPT_CRITICAL_BIT  0x80u

#define GRE_MIN_HEADER_SIZE      4u
#define GRE_MAX_HEADER_SIZE      16u
#define GRE_FLAG_C               0x8000u
#define GRE_FLAG_R               0x4000u
#define GRE_FLAG_K               0x2000u
#define GRE_FLAG_S               0x1000u
#define GRE_RSVD0_MASK           0x0FF8u
#define GRE_VER_MASK             0x0007u
#define GRE_VER_0                0u

#define ETHERTYPE_IPV4           0x0800u
#define ETHERTYPE_IPV6           0x86DDu
#define ETHERTYPE_TEB            0x6558u

#define NVGRE_HEADER_SIZE        8u
#define NVGRE_FLAGS              GRE_FLAG_K
#define NVGRE_PROTO              ETHERTYPE_TEB
#define NVGRE_VSID_MAX           0x00FFFFFFu

/* ---- Static buffers and walker state ---- */

#define VXG_SCRATCH_SIZE         8192u
#define VXG_OUT_SIZE             1024u

static uint8_t  g_vxg_scratch[VXG_SCRATCH_SIZE];
static uint8_t  g_vxg_out[VXG_OUT_SIZE];
static int32_t  g_vxg_last_error = VXG_OK;

typedef struct {
    const uint8_t *buf;
    uint32_t       opts_start;
    uint32_t       opts_end;
    uint32_t       cursor;
    uint32_t       count;
    uint32_t       active;
} geneve_walker_t;

static geneve_walker_t g_geneve_walker;

/* ---- Internal freestanding byte and endian helpers ---- */

INTERNAL void vxg_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void vxg_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

INTERNAL uint32_t vxg_read_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

INTERNAL uint32_t vxg_read_be24(const uint8_t *p) {
    return ((uint32_t)p[0] << 16) |
           ((uint32_t)p[1] << 8) |
           (uint32_t)p[2];
}

INTERNAL uint32_t vxg_read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
           (uint32_t)p[3];
}

INTERNAL void vxg_write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

INTERNAL void vxg_write_be24(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 16) & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)(v & 0xFFu);
}

INTERNAL void vxg_write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

INTERNAL int32_t vxg_set_err(int32_t err) {
    g_vxg_last_error = err;
    return err;
}

/* ---- Module ABI exports ---- */

WASM_EXPORT uint32_t vxg_abi_version(void) {
    return VXG_ABI_VERSION;
}

WASM_EXPORT uint8_t *vxg_scratch_ptr(void) {
    return g_vxg_scratch;
}

WASM_EXPORT uint32_t vxg_scratch_size(void) {
    return VXG_SCRATCH_SIZE;
}

WASM_EXPORT uint8_t *vxg_out_ptr(void) {
    return g_vxg_out;
}

WASM_EXPORT uint32_t vxg_out_size(void) {
    return VXG_OUT_SIZE;
}

WASM_EXPORT int32_t vxg_last_error(void) {
    return g_vxg_last_error;
}

WASM_EXPORT void vxg_reset(void) {
    vxg_zero_bytes(g_vxg_scratch, VXG_SCRATCH_SIZE);
    vxg_zero_bytes(g_vxg_out, VXG_OUT_SIZE);
    g_geneve_walker.buf = NULL;
    g_geneve_walker.opts_start = 0u;
    g_geneve_walker.opts_end = 0u;
    g_geneve_walker.cursor = 0u;
    g_geneve_walker.count = 0u;
    g_geneve_walker.active = 0u;
    g_vxg_last_error = VXG_OK;
}

/* ============================================================================
 * VXLAN (RFC 7348)
 * ============================================================================ */

WASM_EXPORT uint32_t vxlan_default_port(void) {
    return VXLAN_DEFAULT_PORT;
}

WASM_EXPORT uint32_t vxlan_header_size(void) {
    return VXLAN_HEADER_SIZE;
}

WASM_EXPORT uint32_t vxlan_is_default_port(uint32_t port) {
    return (port == VXLAN_DEFAULT_PORT) ? 1u : 0u;
}

/*
 * Encodes a standard RFC 7348 VXLAN header with flags=0x08 (I bit set)
 * and all reserved fields zeroed. Returns 8 on success or negative error.
 */
WASM_EXPORT int32_t vxlan_encode(uint8_t *out, uint32_t out_cap, uint32_t vni) {
    if (out == NULL) {
        return vxg_set_err(VXG_ERR_NULL);
    }
    if (out_cap < VXLAN_HEADER_SIZE) {
        return vxg_set_err(VXG_ERR_SHORT);
    }
    if (vni > VXLAN_VNI_MAX) {
        return vxg_set_err(VXG_ERR_RANGE);
    }
    out[0] = (uint8_t)VXLAN_FLAG_I;
    out[1] = 0u;
    out[2] = 0u;
    out[3] = 0u;
    vxg_write_be24(&out[4], vni);
    out[7] = 0u;
    g_vxg_last_error = VXG_OK;
    return (int32_t)VXLAN_HEADER_SIZE;
}

/*
 * Encodes a VXLAN header with explicit flags byte (for extensions or
 * negative testing). Returns 8 on success or negative error.
 */
WASM_EXPORT int32_t vxlan_encode_flags(uint8_t *out, uint32_t out_cap,
                                       uint32_t flags, uint32_t vni) {
    if (out == NULL) {
        return vxg_set_err(VXG_ERR_NULL);
    }
    if (out_cap < VXLAN_HEADER_SIZE) {
        return vxg_set_err(VXG_ERR_SHORT);
    }
    if (flags > 0xFFu || vni > VXLAN_VNI_MAX) {
        return vxg_set_err(VXG_ERR_RANGE);
    }
    out[0] = (uint8_t)(flags & 0xFFu);
    out[1] = 0u;
    out[2] = 0u;
    out[3] = 0u;
    vxg_write_be24(&out[4], vni);
    out[7] = 0u;
    g_vxg_last_error = VXG_OK;
    return (int32_t)VXLAN_HEADER_SIZE;
}

/*
 * Validates an RFC 7348 VXLAN header.
 * strict=0: requires len >= 8 and I bit (0x08) set; ignores R bits.
 * strict=1: requires flags == 0x08 and all reserved bytes == 0.
 * Returns VXG_OK (0) on success or negative error code.
 */
WASM_EXPORT int32_t vxlan_validate(const uint8_t *buf, uint32_t len, uint32_t strict) {
    if (buf == NULL) {
        return vxg_set_err(VXG_ERR_NULL);
    }
    if (len < VXLAN_HEADER_SIZE) {
        return vxg_set_err(VXG_ERR_SHORT);
    }
    if ((buf[0] & VXLAN_FLAG_I) == 0u) {
        return vxg_set_err(VXG_ERR_FLAGS);
    }
    if (strict != 0u) {
        if (buf[0] != VXLAN_FLAG_I) {
            return vxg_set_err(VXG_ERR_FLAGS);
        }
        if (buf[1] != 0u || buf[2] != 0u || buf[3] != 0u || buf[7] != 0u) {
            return vxg_set_err(VXG_ERR_RESERVED);
        }
    }
    g_vxg_last_error = VXG_OK;
    return VXG_OK;
}

/*
 * Decodes a VXLAN header into out_flags and out_vni (either may be NULL).
 * Returns 8 on success or negative error code.
 */
WASM_EXPORT int32_t vxlan_decode(const uint8_t *buf, uint32_t len,
                                 uint32_t *out_flags, uint32_t *out_vni) {
    int32_t rc = vxlan_validate(buf, len, 0u);
    if (rc != VXG_OK) {
        return rc;
    }
    if (out_flags != NULL) {
        *out_flags = (uint32_t)buf[0];
    }
    if (out_vni != NULL) {
        *out_vni = vxg_read_be24(&buf[4]);
    }
    return (int32_t)VXLAN_HEADER_SIZE;
}

WASM_EXPORT uint32_t vxlan_get_vni(const uint8_t *buf, uint32_t len) {
    if (buf == NULL || len < VXLAN_HEADER_SIZE) {
        g_vxg_last_error = (buf == NULL) ? VXG_ERR_NULL : VXG_ERR_SHORT;
        return 0xFFFFFFFFu;
    }
    if ((buf[0] & VXLAN_FLAG_I) == 0u) {
        g_vxg_last_error = VXG_ERR_FLAGS;
        return 0xFFFFFFFFu;
    }
    g_vxg_last_error = VXG_OK;
    return vxg_read_be24(&buf[4]);
}

WASM_EXPORT int32_t vxlan_get_flags(const uint8_t *buf, uint32_t len) {
    if (buf == NULL) {
        return vxg_set_err(VXG_ERR_NULL);
    }
    if (len < VXLAN_HEADER_SIZE) {
        return vxg_set_err(VXG_ERR_SHORT);
    }
    g_vxg_last_error = VXG_OK;
    return (int32_t)buf[0];
}

WASM_EXPORT uint32_t vxlan_has_i_flag(const uint8_t *buf, uint32_t len) {
    if (buf == NULL || len < VXLAN_HEADER_SIZE) {
        return 0u;
    }
    return ((buf[0] & VXLAN_FLAG_I) != 0u) ? 1u : 0u;
}

/* ============================================================================
 * Geneve (RFC 8926)
 * ============================================================================ */

WASM_EXPORT uint32_t geneve_default_port(void) {
    return GENEVE_DEFAULT_PORT;
}

WASM_EXPORT uint32_t geneve_base_header_size(void) {
    return GENEVE_BASE_HEADER_SIZE;
}

WASM_EXPORT uint32_t geneve_max_header_size(void) {
    return GENEVE_MAX_HEADER_SIZE;
}

WASM_EXPORT uint32_t geneve_opt_is_critical(uint32_t opt_type) {
    return ((opt_type & GENEVE_OPT_CRITICAL_BIT) != 0u) ? 1u : 0u;
}

/*
 * Encodes the 8-byte Geneve base header.
 * opt_len_words is the total options length in 4-byte words (0..63).
 * flags holds O (0x80) and C (0x40); reserved bits (0x3F) must be 0.
 * Returns 8 on success or negative error code.
 */
WASM_EXPORT int32_t geneve_encode_base(uint8_t *out, uint32_t out_cap,
                                       uint32_t opt_len_words, uint32_t flags,
                                       uint32_t proto_type, uint32_t vni) {
    if (out == NULL) {
        return vxg_set_err(VXG_ERR_NULL);
    }
    if (out_cap < GENEVE_BASE_HEADER_SIZE) {
        return vxg_set_err(VXG_ERR_SHORT);
    }
    if (opt_len_words > GENEVE_MAX_OPT_WORDS) {
        return vxg_set_err(VXG_ERR_RANGE);
    }
    if (proto_type > 0xFFFFu || vni > VXLAN_VNI_MAX) {
        return vxg_set_err(VXG_ERR_RANGE);
    }
    if ((flags & ~0xFFu) != 0u || (flags & GENEVE_FLAG_RSVD_MASK) != 0u) {
        return vxg_set_err(VXG_ERR_FLAGS);
    }
    out[0] = (uint8_t)(opt_len_words & GENEVE_MAX_OPT_WORDS); /* Ver = 0 */
    out[1] = (uint8_t)(flags & (GENEVE_FLAG_O | GENEVE_FLAG_C));
    vxg_write_be16(&out[2], proto_type);
    vxg_write_be24(&out[4], vni);
    out[7] = 0u;
    g_vxg_last_error = VXG_OK;
    return (int32_t)GENEVE_BASE_HEADER_SIZE;
}

/*
 * Encodes a single Geneve TLV option at out[0..].
 * data_len must be a multiple of 4 and <= 124 bytes.
 * data may be NULL only when data_len == 0.
 * Returns total option size in bytes (4 + data_len) or negative error code.
 */
WASM_EXPORT int32_t geneve_option_encode(uint8_t *out, uint32_t out_cap,
                                         uint32_t opt_class, uint32_t opt_type,
                                         const uint8_t *data, uint32_t data_len) {
    uint32_t len_words;
    uint32_t total;

    if (out == NULL || (data == NULL && data_len > 0u)) {
        return vxg_set_err(VXG_ERR_NULL);
    }
    if (opt_class > 0xFFFFu || opt_type > 0xFFu) {
        return vxg_set_err(VXG_ERR_RANGE);
    }
    if ((data_len & 3u) != 0u) {
        return vxg_set_err(VXG_ERR_ALIGN);
    }
    len_words = data_len >> 2;
    if (len_words > GENEVE_OPT_MAX_WORDS) {
        return vxg_set_err(VXG_ERR_RANGE);
    }
    total = GENEVE_OPT_HDR_SIZE + data_len;
    if (out_cap < total) {
        return vxg_set_err(VXG_ERR_SHORT);
    }
    vxg_write_be16(&out[0], opt_class);
    out[2] = (uint8_t)(opt_type & 0xFFu);
    out[3] = (uint8_t)(len_words & GENEVE_OPT_LEN_MASK); /* R bits = 0 */
    if (data_len > 0u) {
        vxg_copy_bytes(&out[4], data, data_len);
    }
    g_vxg_last_error = VXG_OK;
    return (int32_t)total;
}

/*
 * Encodes a complete Geneve header (8-byte base + pre-encoded TLV options).
 * opts_len must be a multiple of 4 and <= 252 bytes.
 * If any option has the critical bit set, caller may pass C flag or
 * set auto_critical=1 to set GENEVE_FLAG_C automatically.
 * Returns total header length (8 + opts_len) or negative error code.
 */
WASM_EXPORT int32_t geneve_encode(uint8_t *out, uint32_t out_cap,
                                  uint32_t flags, uint32_t proto_type,
                                  uint32_t vni,
                                  const uint8_t *opts, uint32_t opts_len) {
    uint32_t opt_len_words;
    uint32_t total;
    int32_t  rc;

    if (out == NULL || (opts == NULL && opts_len > 0u)) {
        return vxg_set_err(VXG_ERR_NULL);
    }
    if ((opts_len & 3u) != 0u) {
        return vxg_set_err(VXG_ERR_ALIGN);
    }
    opt_len_words = opts_len >> 2;
    if (opt_len_words > GENEVE_MAX_OPT_WORDS) {
        return vxg_set_err(VXG_ERR_RANGE);
    }
    total = GENEVE_BASE_HEADER_SIZE + opts_len;
    if (out_cap < total) {
        return vxg_set_err(VXG_ERR_SHORT);
    }
    rc = geneve_encode_base(out, out_cap, opt_len_words, flags, proto_type, vni);
    if (rc < 0) {
        return rc;
    }
    if (opts_len > 0u) {
        vxg_copy_bytes(&out[GENEVE_BASE_HEADER_SIZE], opts, opts_len);
    }
    g_vxg_last_error = VXG_OK;
    return (int32_t)total;
}

/*
 * Returns total Geneve header length in bytes (8 + opt_len*4), or negative error.
 */
WASM_EXPORT int32_t geneve_header_len(const uint8_t *buf, uint32_t len) {
    uint32_t ver;
    uint32_t total;

    if (buf == NULL) {
        return vxg_set_err(VXG_ERR_NULL);
    }
    if (len < GENEVE_BASE_HEADER_SIZE) {
        return vxg_set_err(VXG_ERR_SHORT);
    }
    ver = ((uint32_t)buf[0] >> 6) & 0x03u;
    if (ver != GENEVE_VERSION_0) {
        return vxg_set_err(VXG_ERR_VERSION);
    }
    total = GENEVE_BASE_HEADER_SIZE + (((uint32_t)buf[0] & GENEVE_MAX_OPT_WORDS) << 2);
    if (len < total) {
        return vxg_set_err(VXG_ERR_SHORT);
    }
    g_vxg_last_error = VXG_OK;
    return (int32_t)total;
}

/*
 * Validates a Geneve base header and walks all TLV options to verify exact
 * framing. In strict mode, verifies reserved bits are zero (both base header
 * and option R bits) and that the C flag is set if any critical option exists.
 * Returns VXG_OK (0) on success or negative error code.
 */
WASM_EXPORT int32_t geneve_validate(const uint8_t *buf, uint32_t len, uint32_t strict) {
    int32_t  hdr_len_i;
    uint32_t hdr_len;
    uint32_t pos;
    uint32_t found_critical = 0u;

    hdr_len_i = geneve_header_len(buf, len);
    if (hdr_len_i < 0) {
        return hdr_len_i;
    }
    hdr_len = (uint32_t)hdr_len_i;

    if (strict != 0u) {
        if ((buf[1] & GENEVE_FLAG_RSVD_MASK) != 0u || buf[7] != 0u) {
            return vxg_set_err(VXG_ERR_RESERVED);
        }
    }

    pos = GENEVE_BASE_HEADER_SIZE;
    while (pos < hdr_len) {
        uint32_t opt_len_words;
        uint32_t opt_total;
        uint32_t opt_type;

        if (hdr_len - pos < GENEVE_OPT_HDR_SIZE) {
            return vxg_set_err(VXG_ERR_OPTION);
        }
        if (strict != 0u && (buf[pos + 3u] & GENEVE_OPT_RSVD_MASK) != 0u) {
            return vxg_set_err(VXG_ERR_RESERVED);
        }
        opt_type = (uint32_t)buf[pos + 2u];
        if ((opt_type & GENEVE_OPT_CRITICAL_BIT) != 0u) {
            found_critical = 1u;
        }
        opt_len_words = (uint32_t)buf[pos + 3u] & GENEVE_OPT_LEN_MASK;
        opt_total = GENEVE_OPT_HDR_SIZE + (opt_len_words << 2);
        if (hdr_len - pos < opt_total) {
            return vxg_set_err(VXG_ERR_OPTION);
        }
        pos += opt_total;
    }

    if (strict != 0u && found_critical != 0u && (buf[1] & GENEVE_FLAG_C) == 0u) {
        return vxg_set_err(VXG_ERR_FLAGS);
    }

    g_vxg_last_error = VXG_OK;
    return VXG_OK;
}

/*
 * Decodes Geneve base header fields into output pointers (any may be NULL).
 * Returns total header length (8 + opt_len*4) or negative error code.
 */
WASM_EXPORT int32_t geneve_decode(const uint8_t *buf, uint32_t len,
                                  uint32_t *out_ver,
                                  uint32_t *out_opt_len_bytes,
                                  uint32_t *out_flags,
                                  uint32_t *out_proto,
                                  uint32_t *out_vni) {
    int32_t hdr_len_i = geneve_header_len(buf, len);
    if (hdr_len_i < 0) {
        return hdr_len_i;
    }
    if (out_ver != NULL) {
        *out_ver = ((uint32_t)buf[0] >> 6) & 0x03u;
    }
    if (out_opt_len_bytes != NULL) {
        *out_opt_len_bytes = ((uint32_t)buf[0] & GENEVE_MAX_OPT_WORDS) << 2;
    }
    if (out_flags != NULL) {
        *out_flags = (uint32_t)buf[1];
    }
    if (out_proto != NULL) {
        *out_proto = vxg_read_be16(&buf[2]);
    }
    if (out_vni != NULL) {
        *out_vni = vxg_read_be24(&buf[4]);
    }
    return hdr_len_i;
}

/*
 * Initializes the static Geneve TLV option walker over buf[0..len-1].
 * Validates TLV boundaries and returns the number of options found,
 * or negative error code on malformed header/options.
 */
WASM_EXPORT int32_t geneve_option_walk_init(const uint8_t *buf, uint32_t len) {
    int32_t  hdr_len_i;
    uint32_t hdr_len;
    uint32_t pos;
    uint32_t count = 0u;

    g_geneve_walker.active = 0u;
    hdr_len_i = geneve_header_len(buf, len);
    if (hdr_len_i < 0) {
        return hdr_len_i;
    }
    hdr_len = (uint32_t)hdr_len_i;
    pos = GENEVE_BASE_HEADER_SIZE;
    while (pos < hdr_len) {
        uint32_t opt_len_words;
        uint32_t opt_total;

        if (hdr_len - pos < GENEVE_OPT_HDR_SIZE) {
            return vxg_set_err(VXG_ERR_OPTION);
        }
        opt_len_words = (uint32_t)buf[pos + 3u] & GENEVE_OPT_LEN_MASK;
        opt_total = GENEVE_OPT_HDR_SIZE + (opt_len_words << 2);
        if (hdr_len - pos < opt_total) {
            return vxg_set_err(VXG_ERR_OPTION);
        }
        pos += opt_total;
        count++;
    }

    g_geneve_walker.buf = buf;
    g_geneve_walker.opts_start = GENEVE_BASE_HEADER_SIZE;
    g_geneve_walker.opts_end = hdr_len;
    g_geneve_walker.cursor = GENEVE_BASE_HEADER_SIZE;
    g_geneve_walker.count = count;
    g_geneve_walker.active = 1u;
    g_vxg_last_error = VXG_OK;
    return (int32_t)count;
}

/*
 * Advances the static Geneve TLV option walker.
 * Returns 1 if an option was read, 0 when no more options remain,
 * or negative error code if the walker is not active.
 */
WASM_EXPORT int32_t geneve_option_walk_next(uint32_t *out_class,
                                            uint32_t *out_type,
                                            uint32_t *out_data_off,
                                            uint32_t *out_data_len) {
    uint32_t pos;
    uint32_t opt_len_words;
    uint32_t opt_data_len;
    const uint8_t *buf;

    if (g_geneve_walker.active == 0u || g_geneve_walker.buf == NULL) {
        return vxg_set_err(VXG_ERR_NULL);
    }
    pos = g_geneve_walker.cursor;
    if (pos >= g_geneve_walker.opts_end) {
        g_vxg_last_error = VXG_OK;
        return 0;
    }
    buf = g_geneve_walker.buf;
    if (g_geneve_walker.opts_end - pos < GENEVE_OPT_HDR_SIZE) {
        return vxg_set_err(VXG_ERR_OPTION);
    }
    opt_len_words = (uint32_t)buf[pos + 3u] & GENEVE_OPT_LEN_MASK;
    opt_data_len = opt_len_words << 2;
    if (g_geneve_walker.opts_end - pos < GENEVE_OPT_HDR_SIZE + opt_data_len) {
        return vxg_set_err(VXG_ERR_OPTION);
    }

    if (out_class != NULL) {
        *out_class = vxg_read_be16(&buf[pos]);
    }
    if (out_type != NULL) {
        *out_type = (uint32_t)buf[pos + 2u];
    }
    if (out_data_off != NULL) {
        *out_data_off = pos + GENEVE_OPT_HDR_SIZE;
    }
    if (out_data_len != NULL) {
        *out_data_len = opt_data_len;
    }

    g_geneve_walker.cursor = pos + GENEVE_OPT_HDR_SIZE + opt_data_len;
    g_vxg_last_error = VXG_OK;
    return 1;
}

WASM_EXPORT int32_t geneve_option_count(const uint8_t *buf, uint32_t len) {
    return geneve_option_walk_init(buf, len);
}

/*
 * Finds the first Geneve TLV option matching target_class and target_type.
 * On hit, writes option data offset and length and returns the option header
 * offset inside buf. Returns VXG_ERR_NOT_FOUND if absent or negative error.
 */
WASM_EXPORT int32_t geneve_option_find(const uint8_t *buf, uint32_t len,
                                       uint32_t target_class,
                                       uint32_t target_type,
                                       uint32_t *out_data_off,
                                       uint32_t *out_data_len) {
    int32_t  hdr_len_i;
    uint32_t hdr_len;
    uint32_t pos;

    hdr_len_i = geneve_header_len(buf, len);
    if (hdr_len_i < 0) {
        return hdr_len_i;
    }
    hdr_len = (uint32_t)hdr_len_i;
    pos = GENEVE_BASE_HEADER_SIZE;
    while (pos < hdr_len) {
        uint32_t opt_class;
        uint32_t opt_type;
        uint32_t opt_data_len;
        uint32_t opt_total;

        if (hdr_len - pos < GENEVE_OPT_HDR_SIZE) {
            return vxg_set_err(VXG_ERR_OPTION);
        }
        opt_class = vxg_read_be16(&buf[pos]);
        opt_type = (uint32_t)buf[pos + 2u];
        opt_data_len = ((uint32_t)buf[pos + 3u] & GENEVE_OPT_LEN_MASK) << 2;
        opt_total = GENEVE_OPT_HDR_SIZE + opt_data_len;
        if (hdr_len - pos < opt_total) {
            return vxg_set_err(VXG_ERR_OPTION);
        }
        if (opt_class == target_class && opt_type == target_type) {
            if (out_data_off != NULL) {
                *out_data_off = pos + GENEVE_OPT_HDR_SIZE;
            }
            if (out_data_len != NULL) {
                *out_data_len = opt_data_len;
            }
            g_vxg_last_error = VXG_OK;
            return (int32_t)pos;
        }
        pos += opt_total;
    }
    return vxg_set_err(VXG_ERR_NOT_FOUND);
}

WASM_EXPORT int32_t geneve_option_has_critical(const uint8_t *buf, uint32_t len) {
    int32_t  hdr_len_i;
    uint32_t hdr_len;
    uint32_t pos;

    hdr_len_i = geneve_header_len(buf, len);
    if (hdr_len_i < 0) {
        return hdr_len_i;
    }
    hdr_len = (uint32_t)hdr_len_i;
    pos = GENEVE_BASE_HEADER_SIZE;
    while (pos < hdr_len) {
        uint32_t opt_data_len;
        uint32_t opt_total;

        if (hdr_len - pos < GENEVE_OPT_HDR_SIZE) {
            return vxg_set_err(VXG_ERR_OPTION);
        }
        if (((uint32_t)buf[pos + 2u] & GENEVE_OPT_CRITICAL_BIT) != 0u) {
            g_vxg_last_error = VXG_OK;
            return 1;
        }
        opt_data_len = ((uint32_t)buf[pos + 3u] & GENEVE_OPT_LEN_MASK) << 2;
        opt_total = GENEVE_OPT_HDR_SIZE + opt_data_len;
        if (hdr_len - pos < opt_total) {
            return vxg_set_err(VXG_ERR_OPTION);
        }
        pos += opt_total;
    }
    g_vxg_last_error = VXG_OK;
    return 0;
}

/* ============================================================================
 * GRE (RFC 2784 / RFC 2890)
 * ============================================================================ */

/*
 * Computes GRE header size in bytes from the 16-bit Flags+Version word.
 * Per RFC 2784 Section 2.1, Checksum and Reserved1 are both present when
 * either C (0x8000) or legacy R (0x4000) is set.
 */
WASM_EXPORT uint32_t gre_header_size(uint32_t flags) {
    uint32_t size = GRE_MIN_HEADER_SIZE;
    if ((flags & (GRE_FLAG_C | GRE_FLAG_R)) != 0u) {
        size += 4u;
    }
    if ((flags & GRE_FLAG_K) != 0u) {
        size += 4u;
    }
    if ((flags & GRE_FLAG_S) != 0u) {
        size += 4u;
    }
    return size;
}

/*
 * Computes RFC 1071 ones-complement Internet checksum over buf[0..len-1].
 * Returns 16-bit checksum in host byte order (0..0xFFFF).
 */
WASM_EXPORT uint32_t gre_checksum_compute(const uint8_t *buf, uint32_t len) {
    uint32_t sum = 0u;
    uint32_t i = 0u;

    if (buf == NULL) {
        g_vxg_last_error = VXG_ERR_NULL;
        return 0u;
    }
    while (i + 1u < len) {
        sum += ((uint32_t)buf[i] << 8) | (uint32_t)buf[i + 1u];
        i += 2u;
    }
    if (i < len) {
        sum += (uint32_t)buf[i] << 8;
    }
    while ((sum >> 16) != 0u) {
        sum = (sum & 0xFFFFu) + (sum >> 16);
    }
    g_vxg_last_error = VXG_OK;
    return (~sum) & 0xFFFFu;
}

/*
 * Verifies the RFC 1071 checksum of a GRE packet (header + payload).
 * Requires C bit (or legacy R bit) to be set and total_len >= header size.
 * Returns 1 if valid, 0 if checksum mismatch, or negative error code.
 */
WASM_EXPORT int32_t gre_checksum_verify(const uint8_t *buf, uint32_t total_len) {
    uint32_t flags;
    uint32_t hdr_size;
    uint32_t residual;

    if (buf == NULL) {
        return vxg_set_err(VXG_ERR_NULL);
    }
    if (total_len < GRE_MIN_HEADER_SIZE) {
        return vxg_set_err(VXG_ERR_SHORT);
    }
    flags = vxg_read_be16(&buf[0]);
    if ((flags & (GRE_FLAG_C | GRE_FLAG_R)) == 0u) {
        return vxg_set_err(VXG_ERR_FLAGS);
    }
    hdr_size = gre_header_size(flags);
    if (total_len < hdr_size) {
        return vxg_set_err(VXG_ERR_SHORT);
    }
    residual = gre_checksum_compute(buf, total_len);
    g_vxg_last_error = VXG_OK;
    return (residual == 0u) ? 1 : 0;
}

/*
 * Computes and writes the RFC 1071 checksum field into buf[4..5] over
 * buf[0..total_len-1]. Requires C (or R) flag set.
 * Returns the 16-bit checksum on success or negative error code.
 */
WASM_EXPORT int32_t gre_update_checksum(uint8_t *buf, uint32_t total_len) {
    uint32_t flags;
    uint32_t hdr_size;
    uint32_t csum;

    if (buf == NULL) {
        return vxg_set_err(VXG_ERR_NULL);
    }
    if (total_len < GRE_MIN_HEADER_SIZE) {
        return vxg_set_err(VXG_ERR_SHORT);
    }
    flags = vxg_read_be16(&buf[0]);
    if ((flags & (GRE_FLAG_C | GRE_FLAG_R)) == 0u) {
        return vxg_set_err(VXG_ERR_FLAGS);
    }
    hdr_size = gre_header_size(flags);
    if (total_len < hdr_size) {
        return vxg_set_err(VXG_ERR_SHORT);
    }
    buf[4] = 0u;
    buf[5] = 0u;
    csum = gre_checksum_compute(buf, total_len);
    vxg_write_be16(&buf[4], csum);
    g_vxg_last_error = VXG_OK;
    return (int32_t)csum;
}

/*
 * Encodes an RFC 2784/2890 GRE header.
 * Checksum field (when C is set) is initialized to 0 so the caller can append
 * payload and call gre_update_checksum(buf, total_len).
 * Returns header length (4, 8, 12, or 16) or negative error code.
 */
WASM_EXPORT int32_t gre_encode(uint8_t *out, uint32_t out_cap,
                               uint32_t flags, uint32_t proto_type,
                               uint32_t key, uint32_t seq) {
    uint32_t hdr_size;
    uint32_t pos = 4u;

    if (out == NULL) {
        return vxg_set_err(VXG_ERR_NULL);
    }
    if (flags > 0xFFFFu || proto_type > 0xFFFFu) {
        return vxg_set_err(VXG_ERR_RANGE);
    }
    if ((flags & GRE_VER_MASK) != GRE_VER_0) {
        return vxg_set_err(VXG_ERR_VERSION);
    }
    if ((flags & GRE_RSVD0_MASK) != 0u) {
        return vxg_set_err(VXG_ERR_RESERVED);
    }
    hdr_size = gre_header_size(flags);
    if (out_cap < hdr_size) {
        return vxg_set_err(VXG_ERR_SHORT);
    }

    vxg_write_be16(&out[0], flags);
    vxg_write_be16(&out[2], proto_type);

    if ((flags & (GRE_FLAG_C | GRE_FLAG_R)) != 0u) {
        out[pos] = 0u;
        out[pos + 1u] = 0u;
        out[pos + 2u] = 0u;
        out[pos + 3u] = 0u;
        pos += 4u;
    }
    if ((flags & GRE_FLAG_K) != 0u) {
        vxg_write_be32(&out[pos], key);
        pos += 4u;
    }
    if ((flags & GRE_FLAG_S) != 0u) {
        vxg_write_be32(&out[pos], seq);
        pos += 4u;
    }

    g_vxg_last_error = VXG_OK;
    return (int32_t)pos;
}

/*
 * Validates an RFC 2784/2890 GRE header (and checksum if C is set and
 * total_len > 0). In strict mode, rejects non-zero Reserved0/Reserved1
 * and legacy R flag. Returns VXG_OK (0) on success or negative error code.
 */
WASM_EXPORT int32_t gre_validate(const uint8_t *buf, uint32_t hdr_cap,
                                 uint32_t total_len, uint32_t strict) {
    uint32_t flags;
    uint32_t hdr_size;

    if (buf == NULL) {
        return vxg_set_err(VXG_ERR_NULL);
    }
    if (hdr_cap < GRE_MIN_HEADER_SIZE) {
        return vxg_set_err(VXG_ERR_SHORT);
    }
    flags = vxg_read_be16(&buf[0]);
    if ((flags & GRE_VER_MASK) != GRE_VER_0) {
        return vxg_set_err(VXG_ERR_VERSION);
    }
    if (strict != 0u) {
        if ((flags & GRE_FLAG_R) != 0u) {
            return vxg_set_err(VXG_ERR_FLAGS);
        }
        if ((flags & GRE_RSVD0_MASK) != 0u) {
            return vxg_set_err(VXG_ERR_RESERVED);
        }
    }
    hdr_size = gre_header_size(flags);
    if (hdr_cap < hdr_size) {
        return vxg_set_err(VXG_ERR_SHORT);
    }
    if (strict != 0u && (flags & (GRE_FLAG_C | GRE_FLAG_R)) != 0u) {
        if (buf[6] != 0u || buf[7] != 0u) {
            return vxg_set_err(VXG_ERR_RESERVED);
        }
    }
    if ((flags & GRE_FLAG_C) != 0u && total_len > 0u) {
        if (total_len < hdr_size || total_len > hdr_cap) {
            return vxg_set_err(VXG_ERR_SHORT);
        }
        if (gre_checksum_compute(buf, total_len) != 0u) {
            return vxg_set_err(VXG_ERR_CHECKSUM);
        }
    }
    g_vxg_last_error = VXG_OK;
    return VXG_OK;
}

/*
 * Decodes an RFC 2784/2890 GRE header into output pointers (any may be NULL).
 * Absent optional fields are written as 0.
 * Returns header length (4, 8, 12, or 16) or negative error code.
 */
WASM_EXPORT int32_t gre_decode(const uint8_t *buf, uint32_t len,
                               uint32_t *out_flags,
                               uint32_t *out_proto,
                               uint32_t *out_checksum,
                               uint32_t *out_key,
                               uint32_t *out_seq) {
    uint32_t flags;
    uint32_t hdr_size;
    uint32_t pos = 4u;
    uint32_t csum = 0u;
    uint32_t key = 0u;
    uint32_t seq = 0u;

    if (buf == NULL) {
        return vxg_set_err(VXG_ERR_NULL);
    }
    if (len < GRE_MIN_HEADER_SIZE) {
        return vxg_set_err(VXG_ERR_SHORT);
    }
    flags = vxg_read_be16(&buf[0]);
    if ((flags & GRE_VER_MASK) != GRE_VER_0) {
        return vxg_set_err(VXG_ERR_VERSION);
    }
    hdr_size = gre_header_size(flags);
    if (len < hdr_size) {
        return vxg_set_err(VXG_ERR_SHORT);
    }
    if ((flags & (GRE_FLAG_C | GRE_FLAG_R)) != 0u) {
        csum = vxg_read_be16(&buf[pos]);
        pos += 4u;
    }
    if ((flags & GRE_FLAG_K) != 0u) {
        key = vxg_read_be32(&buf[pos]);
        pos += 4u;
    }
    if ((flags & GRE_FLAG_S) != 0u) {
        seq = vxg_read_be32(&buf[pos]);
        pos += 4u;
    }

    if (out_flags != NULL) {
        *out_flags = flags;
    }
    if (out_proto != NULL) {
        *out_proto = vxg_read_be16(&buf[2]);
    }
    if (out_checksum != NULL) {
        *out_checksum = csum;
    }
    if (out_key != NULL) {
        *out_key = key;
    }
    if (out_seq != NULL) {
        *out_seq = seq;
    }
    g_vxg_last_error = VXG_OK;
    return (int32_t)pos;
}

/* ============================================================================
 * NVGRE Compatibility Helpers (RFC 7637)
 * ============================================================================ */

WASM_EXPORT uint32_t nvgre_header_size(void) {
    return NVGRE_HEADER_SIZE;
}

WASM_EXPORT uint32_t nvgre_pack_key(uint32_t vsid, uint32_t flow_id) {
    return ((vsid & NVGRE_VSID_MAX) << 8) | (flow_id & 0xFFu);
}

WASM_EXPORT uint32_t nvgre_unpack_vsid(uint32_t gre_key) {
    return (gre_key >> 8) & NVGRE_VSID_MAX;
}

WASM_EXPORT uint32_t nvgre_unpack_flow_id(uint32_t gre_key) {
    return gre_key & 0xFFu;
}

WASM_EXPORT int32_t nvgre_encode(uint8_t *out, uint32_t out_cap,
                                 uint32_t vsid, uint32_t flow_id) {
    if (vsid > NVGRE_VSID_MAX || flow_id > 0xFFu) {
        return vxg_set_err(VXG_ERR_RANGE);
    }
    return gre_encode(out, out_cap, NVGRE_FLAGS, NVGRE_PROTO,
                      nvgre_pack_key(vsid, flow_id), 0u);
}

WASM_EXPORT int32_t nvgre_validate(const uint8_t *buf, uint32_t len) {
    uint32_t flags;
    uint32_t proto;

    if (buf == NULL) {
        return vxg_set_err(VXG_ERR_NULL);
    }
    if (len < NVGRE_HEADER_SIZE) {
        return vxg_set_err(VXG_ERR_SHORT);
    }
    flags = vxg_read_be16(&buf[0]);
    if (flags != NVGRE_FLAGS) {
        return vxg_set_err(VXG_ERR_FLAGS);
    }
    proto = vxg_read_be16(&buf[2]);
    if (proto != NVGRE_PROTO) {
        return vxg_set_err(VXG_ERR_PROTO);
    }
    g_vxg_last_error = VXG_OK;
    return VXG_OK;
}

WASM_EXPORT int32_t nvgre_decode(const uint8_t *buf, uint32_t len,
                                 uint32_t *out_vsid, uint32_t *out_flow_id) {
    uint32_t key;
    int32_t  rc = nvgre_validate(buf, len);
    if (rc != VXG_OK) {
        return rc;
    }
    key = vxg_read_be32(&buf[4]);
    if (out_vsid != NULL) {
        *out_vsid = nvgre_unpack_vsid(key);
    }
    if (out_flow_id != NULL) {
        *out_flow_id = nvgre_unpack_flow_id(key);
    }
    return (int32_t)NVGRE_HEADER_SIZE;
}
