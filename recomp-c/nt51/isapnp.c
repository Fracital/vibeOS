/*
 * NT 5.1 (Windows XP SP1) ISA Plug and Play Bus Driver (isapnp.sys /
 * base/busdrv/isapnp) LFSR initiation key generator, 9-byte serial identifier
 * checksum helpers, EISA ID codec, small/large resource data tag stream walker,
 * and IRQ/DMA/IO/Memory descriptor decoders ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/base/busdrv/isapnp/:
 *   - pnpisa.h:
 *       SET_READ_DATA_PORT (0x00), SERIAL_ISOLATION_PORT (0x01),
 *       CONFIG_CONTROL_PORT (0x02), WAKE_CSN_PORT (0x03),
 *       CONFIG_DATA_PORT (0x04), CONFIG_DATA_STATUS_PORT (0x05),
 *       SET_CSN_PORT (0x06), LOGICAL_DEVICE_PORT (0x07),
 *       CONTROL_RESET (0x01), CONTROL_WAIT_FOR_KEY (0x02),
 *       CONTROL_RESET_CSN (0x04),
 *       MIN_READ_DATA_PORT (0x200), MAX_READ_DATA_PORT (0x3FF),
 *       NUMBER_CARD_ID_BYTES (9), NUMBER_CARD_ID_BITS (72),
 *       CHECKSUMED_BITS (64), LFSR_SEED (0x6A),
 *       ISOLATION_TEST_BYTE_1 (0x55), ISOLATION_TEST_BYTE_2 (0xAA)
 *   - data.c:
 *       ADDRESS_PORT (0x0279), COMMAND_PORT (0x0A79),
 *       PipReadDataPortRanges[] ({0x274..0x277}, {0x3E4..0x3E7},
 *       {0x204..0x207}, {0x2E4..0x2E7}, {0x354..0x357}, {0x2F4..0x2F7})
 *   - isolate.c:
 *       PipLFSRInitiation (32-byte key from seed 0x6A, x^8+x^4+x^3+x^2+1),
 *       PipIsolateCards (64-bit LFSR checksum, zero checksum allowed,
 *       non-zero ID and vendor byte checks),
 *       PipReadCardResourceData (small/large tag validation, END/COMPLETE_END),
 *       PipFindNextLogicalDeviceTag,
 *       PipFindIrqInformation, PipFindDmaInformation, PipFindIoPortInformation,
 *       PipIrqLevelRequirementsFromDeviceData
 *   - pbios.h:
 *       SMALL_RESOURCE_TAG (0x00), LARGE_RESOURCE_TAG (0x80),
 *       SMALL_TAG_MASK (0xF8), SMALL_TAG_SIZE_MASK (0x07),
 *       TAG_VERSION (0x08), TAG_LOGICAL_ID (0x10), TAG_COMPATIBLE_ID (0x18),
 *       TAG_IRQ (0x20), TAG_DMA (0x28), TAG_START_DEPEND (0x30),
 *       TAG_END_DEPEND (0x38), TAG_IO (0x40), TAG_IO_FIXED (0x48),
 *       TAG_VENDOR (0x70), TAG_END (0x78), TAG_COMPLETE_END (0x79),
 *       TAG_MEMORY (0x81), TAG_ANSI_ID (0x82), TAG_UNICODE_ID (0x83),
 *       TAG_LVENDOR (0x84), TAG_MEMORY32 (0x85), TAG_MEMORY32_FIXED (0x86),
 *       PNP_IRQ_LEVEL_MASK (0x0C), PNP_IRQ_EDGE_MASK (0x03),
 *       PNP_MEMORY_* masks
 *   - misc.c:
 *       PipDecompressEisaId (3-letter ASCII vendor + 4-hex product ID)
 *   - convert.c:
 *       Includes ..\..\ntos\io\pnpmgr\convert.c for PnP resource translation
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t/uint32_t to avoid signext i8 ABI issues.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Constants from pnpisa.h and data.c ---- */

#define ISAPNP_ADDRESS_PORT         0x0279U
#define ISAPNP_COMMAND_PORT         0x0A79U
#define ISAPNP_MIN_READ_DATA_PORT   0x0200U
#define ISAPNP_MAX_READ_DATA_PORT   0x03FFU

#define ISAPNP_SET_READ_DATA_PORT   0x00U
#define ISAPNP_SERIAL_ISOLATION     0x01U
#define ISAPNP_CONFIG_CONTROL       0x02U
#define ISAPNP_WAKE_CSN             0x03U
#define ISAPNP_CONFIG_DATA          0x04U
#define ISAPNP_CONFIG_DATA_STATUS   0x05U
#define ISAPNP_SET_CSN              0x06U
#define ISAPNP_LOGICAL_DEVICE       0x07U

#define ISAPNP_CONTROL_RESET        0x01U
#define ISAPNP_CONTROL_WAIT_FOR_KEY 0x02U
#define ISAPNP_CONTROL_RESET_CSN    0x04U

#define ISAPNP_LFSR_SEED            0x6AU
#define ISAPNP_LFSR_KEY_LEN         32U
#define ISAPNP_CARD_ID_BYTES        9U
#define ISAPNP_CARD_ID_BITS         72U
#define ISAPNP_CHECKSUMED_BITS      64U
#define ISAPNP_ISOLATION_BYTE_1     0x55U
#define ISAPNP_ISOLATION_BYTE_2     0xAAU

/* ---- Resource tag constants from pbios.h ---- */

#define SMALL_RESOURCE_TAG          0x00U
#define LARGE_RESOURCE_TAG          0x80U
#define SMALL_TAG_MASK              0xF8U
#define SMALL_TAG_SIZE_MASK         0x07U

/* Small item names: (raw_tag >> 3) & 0x0F */
#define TAG_PNP_VERSION             0x01U
#define TAG_LOGICAL_DEVICE_ID       0x02U
#define TAG_COMPATIBLE_ID           0x03U
#define TAG_IRQ                     0x04U
#define TAG_DMA                     0x05U
#define TAG_START_DEPENDENT         0x06U
#define TAG_END_DEPENDENT           0x07U
#define TAG_IO_PORT                 0x08U
#define TAG_FIXED_IO                0x09U
#define TAG_VENDOR_SMALL            0x0EU
#define TAG_END                     0x0FU

/* Raw small tag bytes (length bits stripped) from pbios.h */
#define RAW_TAG_VERSION             0x08U
#define RAW_TAG_LOGICAL_ID          0x10U
#define RAW_TAG_COMPATIBLE_ID       0x18U
#define RAW_TAG_IRQ                 0x20U
#define RAW_TAG_DMA                 0x28U
#define RAW_TAG_START_DEPEND        0x30U
#define RAW_TAG_END_DEPEND          0x38U
#define RAW_TAG_IO                  0x40U
#define RAW_TAG_IO_FIXED            0x48U
#define RAW_TAG_VENDOR              0x70U
#define RAW_TAG_END                 0x78U
#define RAW_TAG_COMPLETE_END        0x79U

/* Large resource tags (bit 7 set) from pbios.h */
#define TAG_MEM_RANGE               0x81U
#define TAG_ANSI_ID                 0x82U
#define TAG_UNICODE_ID              0x83U
#define TAG_VENDOR_LARGE            0x84U
#define TAG_MEM32_RANGE             0x85U
#define TAG_FIXED_MEM32             0x86U

/* IRQ descriptor flags from pbios.h */
#define PNP_IRQ_EDGE_MASK           0x03U
#define PNP_IRQ_LEVEL_MASK          0x0CU

/* Memory descriptor masks from pbios.h */
#define PNP_MEMORY_ROM_MASK           0x40U
#define PNP_MEMORY_SHADOWABLE_MASK    0x20U
#define PNP_MEMORY_CONTROL_MASK       0x18U
#define PNP_MEMORY_SUPPORT_TYPE_MASK  0x04U
#define PNP_MEMORY_CACHE_SUPPORT_MASK 0x02U
#define PNP_MEMORY_WRITE_STATUS_MASK  0x01U

/* Resource stream walker error codes */
#define ISAPNP_ERR_OK               0U
#define ISAPNP_ERR_NULL             1U
#define ISAPNP_ERR_TRUNCATED        2U
#define ISAPNP_ERR_INVALID_SMALL    3U
#define ISAPNP_ERR_INVALID_LARGE    4U
#define ISAPNP_ERR_NO_END_TAG       5U
#define ISAPNP_ERR_TOO_MANY_TAGS    6U
#define ISAPNP_ERR_BAD_TAG          7U

#define ISAPNP_SCRATCH_SIZE         4096U
#define ISAPNP_MAX_TAGS             128U
#define ISAPNP_RDP_RANGE_COUNT      6U

/* ---- Static buffers (64 KiB wasm32 stack safety, zero malloc) ---- */

static uint8_t g_scratch[ISAPNP_SCRATCH_SIZE];
static uint8_t g_lfsr_key[ISAPNP_LFSR_KEY_LEN];
static uint8_t g_eisa_out[12];

/* PipReadDataPortRanges[] from data.c */
static const uint16_t g_rdp_starts[ISAPNP_RDP_RANGE_COUNT] = {
    0x0274U, 0x03E4U, 0x0204U, 0x02E4U, 0x0354U, 0x02F4U
};
static const uint16_t g_rdp_ends[ISAPNP_RDP_RANGE_COUNT] = {
    0x0277U, 0x03E7U, 0x0207U, 0x02E7U, 0x0357U, 0x02F7U
};

/* Tag table populated by isapnp_walk_resources */
typedef struct {
    uint32_t offset;
    uint32_t payload_len;
    uint32_t total_len;
    uint8_t  raw_tag;
    uint8_t  name;
    uint8_t  is_large;
    uint8_t  reserved;
} isapnp_tag_entry_t;

static isapnp_tag_entry_t g_tags[ISAPNP_MAX_TAGS];
static uint32_t g_walk_error = ISAPNP_ERR_OK;
static uint32_t g_walk_count = 0U;
static uint32_t g_walk_logical_devs = 0U;
static uint32_t g_walk_end_offset = 0U;
static uint32_t g_walk_end_checksum = 0U;

/* Decoded IRQ descriptor state */
static uint32_t g_irq_mask = 0U;
static uint32_t g_irq_info = 0U;
static uint32_t g_irq_has_info = 0U;

/* Decoded DMA descriptor state */
static uint32_t g_dma_mask = 0U;
static uint32_t g_dma_flags = 0U;

/* Decoded I/O port descriptor state */
static uint32_t g_io_info = 0U;
static uint32_t g_io_min = 0U;
static uint32_t g_io_max = 0U;
static uint32_t g_io_align = 0U;
static uint32_t g_io_len = 0U;
static uint32_t g_io_is_16bit = 0U;
static uint32_t g_io_is_fixed = 0U;

/* Decoded memory descriptor state */
static uint32_t g_mem_info = 0U;
static uint32_t g_mem_min = 0U;
static uint32_t g_mem_max = 0U;
static uint32_t g_mem_align = 0U;
static uint32_t g_mem_len = 0U;
static uint32_t g_mem_is_32bit = 0U;
static uint32_t g_mem_is_fixed = 0U;

/* ---- Internal helpers (no libc, no memset/memcpy) ---- */

static uint32_t read_u16_le(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8);
}

static uint32_t read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static uint8_t popcount_u32(uint32_t x) {
    uint8_t n = 0U;
    while (x != 0U) {
        n = (uint8_t)(n + (uint8_t)(x & 1U));
        x >>= 1;
    }
    return n;
}

static uint32_t lowest_bit(uint32_t x) {
    uint32_t i;
    if (x == 0U) {
        return 0xFFFFFFFFU;
    }
    for (i = 0U; i < 32U; i++) {
        if ((x >> i) & 1U) {
            return i;
        }
    }
    return 0xFFFFFFFFU;
}

static uint32_t highest_bit(uint32_t x) {
    int32_t i;
    if (x == 0U) {
        return 0xFFFFFFFFU;
    }
    for (i = 31; i >= 0; i--) {
        if ((x >> (uint32_t)i) & 1U) {
            return (uint32_t)i;
        }
    }
    return 0xFFFFFFFFU;
}

static uint8_t hex_digit(uint32_t nibble, uint32_t uppercase) {
    nibble &= 0x0FU;
    if (nibble < 10U) {
        return (uint8_t)('0' + nibble);
    }
    return (uint8_t)((uppercase ? 'A' : 'a') + (nibble - 10U));
}

/* ---- 1. Buffer & constant accessors ---- */

WASM_EXPORT uint32_t isapnp_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t isapnp_scratch_size(void) {
    return ISAPNP_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t isapnp_address_port(void) {
    return ISAPNP_ADDRESS_PORT;
}

WASM_EXPORT uint32_t isapnp_command_port(void) {
    return ISAPNP_COMMAND_PORT;
}

WASM_EXPORT uint32_t isapnp_lfsr_seed(void) {
    return ISAPNP_LFSR_SEED;
}

WASM_EXPORT uint32_t isapnp_rdp_min(void) {
    return ISAPNP_MIN_READ_DATA_PORT;
}

WASM_EXPORT uint32_t isapnp_rdp_max(void) {
    return ISAPNP_MAX_READ_DATA_PORT;
}

WASM_EXPORT uint32_t isapnp_rdp_range_count(void) {
    return ISAPNP_RDP_RANGE_COUNT;
}

WASM_EXPORT uint32_t isapnp_rdp_range_start(uint32_t idx) {
    if (idx >= ISAPNP_RDP_RANGE_COUNT) {
        return 0U;
    }
    return (uint32_t)g_rdp_starts[idx];
}

WASM_EXPORT uint32_t isapnp_rdp_range_end(uint32_t idx) {
    if (idx >= ISAPNP_RDP_RANGE_COUNT) {
        return 0U;
    }
    return (uint32_t)g_rdp_ends[idx];
}

/* ---- 2. 32-byte ISA PnP LFSR Initiation Key (isolate.c: PipLFSRInitiation) ---- */

WASM_EXPORT uint32_t isapnp_lfsr_next(uint8_t seed) {
    uint8_t bit7 = (uint8_t)((((seed & 2U) >> 1) ^ (seed & 1U)) << 7);
    return (uint32_t)((uint8_t)((seed >> 1) | bit7));
}

/*
 * Generates the 32-byte initiation key into g_lfsr_key (and copies into
 * out_ptr if non-zero). Matches PipLFSRInitiation in isolate.c lines 1480-1488.
 * Returns ISAPNP_LFSR_KEY_LEN (32).
 */
WASM_EXPORT uint32_t isapnp_lfsr_generate_key(uint8_t *out_ptr) {
    uint8_t seed = ISAPNP_LFSR_SEED;
    uint32_t i;
    for (i = 0U; i < ISAPNP_LFSR_KEY_LEN; i++) {
        uint8_t bit7;
        g_lfsr_key[i] = seed;
        if (out_ptr != 0) {
            out_ptr[i] = seed;
        }
        bit7 = (uint8_t)((((seed & 2U) >> 1) ^ (seed & 1U)) << 7);
        seed = (uint8_t)((seed >> 1) | bit7);
    }
    return ISAPNP_LFSR_KEY_LEN;
}

WASM_EXPORT uint32_t isapnp_lfsr_key_ptr(void) {
    return (uint32_t)(uintptr_t)&g_lfsr_key[0];
}

WASM_EXPORT uint32_t isapnp_lfsr_key_byte(uint32_t index) {
    if (index >= ISAPNP_LFSR_KEY_LEN) {
        return 0U;
    }
    return (uint32_t)g_lfsr_key[index];
}

/* ---- 3. 9-byte Serial Identifier LFSR checksum (isolate.c: PipIsolateCards) ---- */

WASM_EXPORT uint32_t isapnp_serial_checksum_step(uint8_t checksum, uint8_t bit) {
    uint8_t b = (uint8_t)(bit & 1U);
    uint8_t bit7 = (uint8_t)((((checksum & 2U) >> 1) ^ (checksum & 1U) ^ b) << 7);
    return (uint32_t)((uint8_t)((checksum >> 1) | bit7));
}

/*
 * Computes the 8-bit LFSR checksum over the first 64 bits (8 bytes) of a
 * 9-byte ISA PnP Serial Identifier. Matches isolate.c lines 1615-1628.
 */
WASM_EXPORT uint32_t isapnp_serial_checksum_compute(const uint8_t *card_id) {
    uint8_t checksum = ISAPNP_LFSR_SEED;
    uint32_t j;
    if (card_id == 0) {
        return 0U;
    }
    for (j = 0U; j < ISAPNP_CHECKSUMED_BITS; j++) {
        uint8_t bit = (uint8_t)((card_id[j >> 3] >> (j & 7U)) & 1U);
        uint8_t bit7 = (uint8_t)((((checksum & 2U) >> 1) ^ (checksum & 1U) ^ bit) << 7);
        checksum = (uint8_t)((checksum >> 1) | bit7);
    }
    return (uint32_t)checksum;
}

/*
 * Verifies the checksum byte card_id[8]. Per isolate.c line 1636, a zero
 * checksum byte is also accepted as valid.
 */
WASM_EXPORT uint32_t isapnp_serial_checksum_verify(const uint8_t *card_id) {
    uint32_t expected;
    if (card_id == 0) {
        return 0U;
    }
    expected = isapnp_serial_checksum_compute(card_id);
    if (card_id[8] == 0U || expected == (uint32_t)card_id[8]) {
        return 1U;
    }
    return 0U;
}

/*
 * Full card ID validation matching isolate.c lines 1636-1652:
 *   1. Checksum byte is 0 or matches computed LFSR checksum
 *   2. At least one byte across the 9 bytes is non-zero
 *   3. Vendor EISA ID bytes are non-zero: (card_id[0] & 0x7F) != 0 && card_id[1] != 0
 */
WASM_EXPORT uint32_t isapnp_serial_id_is_valid(const uint8_t *card_id) {
    uint8_t any = 0U;
    uint32_t j;
    if (card_id == 0) {
        return 0U;
    }
    if (!isapnp_serial_checksum_verify(card_id)) {
        return 0U;
    }
    for (j = 0U; j < ISAPNP_CARD_ID_BYTES; j++) {
        any = (uint8_t)(any | card_id[j]);
    }
    if (any == 0U) {
        return 0U;
    }
    if ((card_id[0] & 0x7FU) == 0U || card_id[1] == 0U) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t isapnp_serial_id_vendor_product(const uint8_t *card_id) {
    if (card_id == 0) {
        return 0U;
    }
    return read_u32_le(card_id);
}

WASM_EXPORT uint32_t isapnp_serial_id_serial_number(const uint8_t *card_id) {
    if (card_id == 0) {
        return 0U;
    }
    return read_u32_le(card_id + 4);
}

/* ---- 4. EISA Vendor/Product ID formatter (misc.c: PipDecompressEisaId) ---- */

/*
 * Formats a compressed 32-bit EISA ID into ASCII (e.g. "PNP0501" or "*PNP0501",
 * "CTL0044"). Matches PipDecompressEisaId in misc.c lines 769-814, with
 * optional leading '*' and hex case control. Writes into g_eisa_out and also
 * into out_ptr if non-zero. Returns string length (7, or 8 with '*').
 */
WASM_EXPORT uint32_t isapnp_eisa_format_id(
    uint32_t compressed_id,
    uint8_t *out_ptr,
    uint32_t with_star,
    uint32_t uppercase
) {
    uint32_t id = compressed_id & 0xFFFFFF7FU; /* strip reserved bit 7 of byte 0 */
    uint32_t v = ((id & 0xFFU) << 8) | ((id & 0xFF00U) >> 8);
    uint32_t p = id >> 16;
    uint32_t prod = ((p & 0xFFU) << 8) | ((p & 0xFF00U) >> 8);
    uint32_t pos = 0U;
    uint32_t i;
    int32_t k;

    if (with_star) {
        g_eisa_out[pos++] = '*';
    }
    for (k = 2; k >= 0; k--) {
        g_eisa_out[pos + (uint32_t)k] = (uint8_t)((v & 0x1FU) + 0x40U);
        v >>= 5;
    }
    pos += 3U;
    g_eisa_out[pos++] = hex_digit(prod >> 12, uppercase);
    g_eisa_out[pos++] = hex_digit(prod >> 8, uppercase);
    g_eisa_out[pos++] = hex_digit(prod >> 4, uppercase);
    g_eisa_out[pos++] = hex_digit(prod, uppercase);
    g_eisa_out[pos] = 0U;

    if (out_ptr != 0) {
        for (i = 0U; i <= pos; i++) {
            out_ptr[i] = g_eisa_out[i];
        }
    }
    return pos;
}

/* Exact NT 5.1 PipDecompressEisaId wrapper (7 chars + NUL, lowercase hex). */
WASM_EXPORT uint32_t isapnp_eisa_decompress(uint32_t compressed_id, uint8_t *out_8b) {
    return isapnp_eisa_format_id(compressed_id, out_8b, 0U, 0U);
}

WASM_EXPORT uint32_t isapnp_eisa_out_ptr(void) {
    return (uint32_t)(uintptr_t)&g_eisa_out[0];
}

static uint32_t parse_hex_nibble(uint8_t c, uint32_t *ok) {
    if (c >= '0' && c <= '9') {
        return (uint32_t)(c - '0');
    }
    if (c >= 'A' && c <= 'F') {
        return (uint32_t)(c - 'A' + 10U);
    }
    if (c >= 'a' && c <= 'f') {
        return (uint32_t)(c - 'a' + 10U);
    }
    *ok = 0U;
    return 0U;
}

/* Inverse helper: packs "PNP0501" or "*PNP0501" into 32-bit compressed EISA ID. */
WASM_EXPORT uint32_t isapnp_eisa_compress(const uint8_t *str, uint32_t len) {
    uint32_t off = 0U;
    uint32_t c0, c1, c2;
    uint32_t v_be, p_be;
    uint32_t ok = 1U;
    uint32_t d0, d1, d2, d3;

    if (str == 0 || len == 0U) {
        return 0U;
    }
    if (str[0] == '*') {
        off = 1U;
    }
    if (len < off + 7U) {
        return 0U;
    }
    c0 = (uint32_t)str[off + 0U];
    c1 = (uint32_t)str[off + 1U];
    c2 = (uint32_t)str[off + 2U];
    if (c0 >= 'a' && c0 <= 'z') c0 -= 32U;
    if (c1 >= 'a' && c1 <= 'z') c1 -= 32U;
    if (c2 >= 'a' && c2 <= 'z') c2 -= 32U;
    if (c0 < 'A' || c0 > 'Z' || c1 < 'A' || c1 > 'Z' || c2 < 'A' || c2 > 'Z') {
        return 0U;
    }
    d0 = parse_hex_nibble(str[off + 3U], &ok);
    d1 = parse_hex_nibble(str[off + 4U], &ok);
    d2 = parse_hex_nibble(str[off + 5U], &ok);
    d3 = parse_hex_nibble(str[off + 6U], &ok);
    if (!ok) {
        return 0U;
    }
    v_be = (((c0 - 0x40U) & 0x1FU) << 10) |
           (((c1 - 0x40U) & 0x1FU) << 5) |
           ((c2 - 0x40U) & 0x1FU);
    p_be = (d0 << 12) | (d1 << 8) | (d2 << 4) | d3;
    return (((v_be >> 8) & 0xFFU)) |
           (((v_be & 0xFFU) << 8)) |
           (((p_be >> 8) & 0xFFU) << 16) |
           (((p_be & 0xFFU) << 24));
}

/* ---- 5. Small & Large Resource Data Tag stream walker (isolate.c, pbios.h) ---- */

/*
 * Walks an ISA PnP resource data stream starting at data[0..len-1].
 * Validates small/large tag headers, reserved tag values (per isolate.c
 * lines 572-591), payload bounds, and presence of an END tag (0x78 or 0x79).
 * Returns the parsed tag count on success, or 0 on error (check
 * isapnp_walk_error() for the exact failure code).
 */
WASM_EXPORT uint32_t isapnp_walk_resources(const uint8_t *data, uint32_t len) {
    uint32_t pos = 0U;
    uint32_t saw_end = 0U;

    g_walk_error = ISAPNP_ERR_OK;
    g_walk_count = 0U;
    g_walk_logical_devs = 0U;
    g_walk_end_offset = 0U;
    g_walk_end_checksum = 0U;

    if (data == 0) {
        g_walk_error = ISAPNP_ERR_NULL;
        return 0U;
    }
    if (len == 0U) {
        g_walk_error = ISAPNP_ERR_TRUNCATED;
        return 0U;
    }

    while (pos < len) {
        uint8_t tag = data[pos];
        uint32_t payload_len;
        uint32_t total_len;
        uint8_t is_large;
        uint8_t name;

        if (g_walk_count >= ISAPNP_MAX_TAGS) {
            g_walk_error = ISAPNP_ERR_TOO_MANY_TAGS;
            return 0U;
        }

        if (tag == RAW_TAG_COMPLETE_END) {
            if (len - pos < 2U) {
                g_walk_error = ISAPNP_ERR_TRUNCATED;
                return 0U;
            }
            g_tags[g_walk_count].offset = pos;
            g_tags[g_walk_count].payload_len = 1U;
            g_tags[g_walk_count].total_len = 2U;
            g_tags[g_walk_count].raw_tag = tag;
            g_tags[g_walk_count].name = TAG_END;
            g_tags[g_walk_count].is_large = 0U;
            g_tags[g_walk_count].reserved = 0U;
            g_walk_count++;
            g_walk_end_offset = pos;
            g_walk_end_checksum = (uint32_t)data[pos + 1U];
            saw_end = 1U;
            break;
        }

        if (tag == RAW_TAG_END) {
            g_tags[g_walk_count].offset = pos;
            g_tags[g_walk_count].payload_len = 0U;
            g_tags[g_walk_count].total_len = 1U;
            g_tags[g_walk_count].raw_tag = tag;
            g_tags[g_walk_count].name = TAG_END;
            g_tags[g_walk_count].is_large = 0U;
            g_tags[g_walk_count].reserved = 0U;
            g_walk_count++;
            g_walk_end_offset = pos;
            g_walk_end_checksum = 0U;
            saw_end = 1U;
            break;
        }

        if (tag & LARGE_RESOURCE_TAG) {
            /* isolate.c line 573: reject large tags with reserved bits 6..4 set */
            if (tag & 0x70U) {
                g_walk_error = ISAPNP_ERR_INVALID_LARGE;
                return 0U;
            }
            if (len - pos < 3U) {
                g_walk_error = ISAPNP_ERR_TRUNCATED;
                return 0U;
            }
            payload_len = read_u16_le(data + pos + 1U);
            total_len = payload_len + 3U;
            if (total_len > len - pos) {
                g_walk_error = ISAPNP_ERR_TRUNCATED;
                return 0U;
            }
            is_large = 1U;
            name = tag;
        } else {
            /* isolate.c line 584: reject reserved small tags */
            uint8_t hi = (uint8_t)(tag & 0x70U);
            if (hi == 0x50U || hi == 0x60U || (hi == 0x00U && tag != 0x0AU)) {
                g_walk_error = ISAPNP_ERR_INVALID_SMALL;
                return 0U;
            }
            payload_len = (uint32_t)(tag & SMALL_TAG_SIZE_MASK);
            total_len = payload_len + 1U;
            if (total_len > len - pos) {
                g_walk_error = ISAPNP_ERR_TRUNCATED;
                return 0U;
            }
            is_large = 0U;
            name = (uint8_t)((tag >> 3) & 0x0FU);
            if ((tag & SMALL_TAG_MASK) == RAW_TAG_LOGICAL_ID) {
                g_walk_logical_devs++;
            }
        }

        g_tags[g_walk_count].offset = pos;
        g_tags[g_walk_count].payload_len = payload_len;
        g_tags[g_walk_count].total_len = total_len;
        g_tags[g_walk_count].raw_tag = tag;
        g_tags[g_walk_count].name = name;
        g_tags[g_walk_count].is_large = is_large;
        g_tags[g_walk_count].reserved = 0U;
        g_walk_count++;

        pos += total_len;
    }

    if (!saw_end) {
        g_walk_error = ISAPNP_ERR_NO_END_TAG;
        return 0U;
    }
    return g_walk_count;
}

WASM_EXPORT uint32_t isapnp_walk_error(void) {
    return g_walk_error;
}

WASM_EXPORT uint32_t isapnp_walk_tag_count(void) {
    return g_walk_count;
}

WASM_EXPORT uint32_t isapnp_walk_logical_device_count(void) {
    return g_walk_logical_devs;
}

WASM_EXPORT uint32_t isapnp_walk_end_offset(void) {
    return g_walk_end_offset;
}

WASM_EXPORT uint32_t isapnp_walk_end_checksum(void) {
    return g_walk_end_checksum;
}

WASM_EXPORT uint32_t isapnp_walk_tag_offset(uint32_t idx) {
    return (idx < g_walk_count) ? g_tags[idx].offset : 0U;
}

WASM_EXPORT uint32_t isapnp_walk_tag_payload_len(uint32_t idx) {
    return (idx < g_walk_count) ? g_tags[idx].payload_len : 0U;
}

WASM_EXPORT uint32_t isapnp_walk_tag_total_len(uint32_t idx) {
    return (idx < g_walk_count) ? g_tags[idx].total_len : 0U;
}

WASM_EXPORT uint32_t isapnp_walk_tag_raw_byte(uint32_t idx) {
    return (idx < g_walk_count) ? (uint32_t)g_tags[idx].raw_tag : 0U;
}

WASM_EXPORT uint32_t isapnp_walk_tag_name(uint32_t idx) {
    return (idx < g_walk_count) ? (uint32_t)g_tags[idx].name : 0U;
}

WASM_EXPORT uint32_t isapnp_walk_tag_is_large(uint32_t idx) {
    return (idx < g_walk_count) ? (uint32_t)g_tags[idx].is_large : 0U;
}

/*
 * Matches PipFindNextLogicalDeviceTag in isolate.c lines 1711-1776.
 * Returns offset of the next TAG_LOGICAL_ID starting after start_offset,
 * or 0xFFFFFFFF if none found before END/limit.
 */
WASM_EXPORT uint32_t isapnp_find_next_logical_device(
    const uint8_t *data,
    uint32_t len,
    uint32_t start_offset
) {
    uint32_t pos = start_offset;
    if (data == 0 || start_offset >= len) {
        return 0xFFFFFFFFU;
    }
    while (pos < len) {
        uint8_t tag = data[pos];
        uint32_t step;
        if (tag == RAW_TAG_COMPLETE_END || tag == RAW_TAG_END) {
            return 0xFFFFFFFFU;
        }
        if (tag & LARGE_RESOURCE_TAG) {
            if (len - pos < 3U) {
                return 0xFFFFFFFFU;
            }
            step = read_u16_le(data + pos + 1U) + 3U;
        } else {
            step = (uint32_t)(tag & SMALL_TAG_SIZE_MASK) + 1U;
        }
        if (step > len - pos) {
            return 0xFFFFFFFFU;
        }
        pos += step;
        if (pos < len && (data[pos] & SMALL_TAG_MASK) == RAW_TAG_LOGICAL_ID) {
            return pos;
        }
    }
    return 0xFFFFFFFFU;
}

/* ---- 6. IRQ, DMA, I/O, and Memory descriptor decoders (pbios.h, isolate.c) ---- */

/* Decodes PNP_IRQ_DESCRIPTOR (small tag 0x04, payload len 2 or 3). */
WASM_EXPORT uint32_t isapnp_decode_irq(const uint8_t *desc, uint32_t len) {
    uint8_t tag;
    uint32_t pay_len;

    g_irq_mask = 0U;
    g_irq_info = 0U;
    g_irq_has_info = 0U;

    if (desc == 0 || len < 3U) {
        return ISAPNP_ERR_TRUNCATED;
    }
    tag = desc[0];
    if ((tag & LARGE_RESOURCE_TAG) || ((tag & SMALL_TAG_MASK) != RAW_TAG_IRQ)) {
        return ISAPNP_ERR_BAD_TAG;
    }
    pay_len = (uint32_t)(tag & SMALL_TAG_SIZE_MASK);
    if (pay_len != 2U && pay_len != 3U) {
        return ISAPNP_ERR_TRUNCATED;
    }
    if (len < pay_len + 1U) {
        return ISAPNP_ERR_TRUNCATED;
    }
    g_irq_mask = read_u16_le(desc + 1U);
    if (pay_len == 3U) {
        g_irq_info = (uint32_t)desc[3];
        g_irq_has_info = 1U;
    } else {
        /* isolate.c lines 167-172: missing info byte defaults to 0 (edge) */
        g_irq_info = 0U;
        g_irq_has_info = 0U;
    }
    return ISAPNP_ERR_OK;
}

WASM_EXPORT uint32_t isapnp_irq_mask(void) {
    return g_irq_mask;
}

WASM_EXPORT uint32_t isapnp_irq_info(void) {
    return g_irq_info;
}

WASM_EXPORT uint32_t isapnp_irq_has_info(void) {
    return g_irq_has_info;
}

WASM_EXPORT uint32_t isapnp_irq_count(void) {
    return (uint32_t)popcount_u32(g_irq_mask);
}

WASM_EXPORT uint32_t isapnp_irq_lowest(void) {
    return lowest_bit(g_irq_mask);
}

WASM_EXPORT uint32_t isapnp_irq_highest(void) {
    return highest_bit(g_irq_mask);
}

/*
 * Matches PipIrqLevelRequirementsFromDeviceData in isolate.c lines 1895-1910:
 *   - no info byte -> edge (latched)
 *   - info == 0x0F -> broken register, assume edge
 *   - info & 0x03  -> edge
 *   - info & 0x0C  -> level
 */
WASM_EXPORT uint32_t isapnp_irq_is_level(void) {
    if (!g_irq_has_info) {
        return 0U;
    }
    if (g_irq_info == 0x0FU) {
        return 0U;
    }
    if (g_irq_info & PNP_IRQ_EDGE_MASK) {
        return 0U;
    }
    if (g_irq_info & PNP_IRQ_LEVEL_MASK) {
        return 1U;
    }
    return 0U;
}

WASM_EXPORT uint32_t isapnp_irq_is_edge(void) {
    return isapnp_irq_is_level() ? 0U : 1U;
}

/* Decodes PNP_DMA_DESCRIPTOR (small tag 0x05, payload len 2). */
WASM_EXPORT uint32_t isapnp_decode_dma(const uint8_t *desc, uint32_t len) {
    uint8_t tag;
    uint32_t pay_len;

    g_dma_mask = 0U;
    g_dma_flags = 0U;

    if (desc == 0 || len < 3U) {
        return ISAPNP_ERR_TRUNCATED;
    }
    tag = desc[0];
    if ((tag & LARGE_RESOURCE_TAG) || ((tag & SMALL_TAG_MASK) != RAW_TAG_DMA)) {
        return ISAPNP_ERR_BAD_TAG;
    }
    pay_len = (uint32_t)(tag & SMALL_TAG_SIZE_MASK);
    if (pay_len != 2U) {
        return ISAPNP_ERR_TRUNCATED;
    }
    g_dma_mask = (uint32_t)desc[1];
    g_dma_flags = (uint32_t)desc[2];
    return ISAPNP_ERR_OK;
}

WASM_EXPORT uint32_t isapnp_dma_mask(void) {
    return g_dma_mask;
}

WASM_EXPORT uint32_t isapnp_dma_flags(void) {
    return g_dma_flags;
}

/* Transfer width bits [1:0]: 0=8-bit, 1=8/16-bit, 2=16-bit, 3=reserved. */
WASM_EXPORT uint32_t isapnp_dma_width(void) {
    return g_dma_flags & 0x03U;
}

WASM_EXPORT uint32_t isapnp_dma_is_bus_master(void) {
    return (g_dma_flags >> 2) & 1U;
}

WASM_EXPORT uint32_t isapnp_dma_is_byte_mode(void) {
    return (g_dma_flags >> 3) & 1U;
}

WASM_EXPORT uint32_t isapnp_dma_is_word_mode(void) {
    return (g_dma_flags >> 4) & 1U;
}

/* Speed/type bits [6:5]: 0=compatibility, 1=type A, 2=type B, 3=type F. */
WASM_EXPORT uint32_t isapnp_dma_speed(void) {
    return (g_dma_flags >> 5) & 0x03U;
}

WASM_EXPORT uint32_t isapnp_dma_count(void) {
    return (uint32_t)popcount_u32(g_dma_mask);
}

WASM_EXPORT uint32_t isapnp_dma_lowest(void) {
    return lowest_bit(g_dma_mask);
}

/*
 * Decodes PNP_PORT_DESCRIPTOR (small tag 0x08, payload len 7) and
 * PNP_FIXED_PORT_DESCRIPTOR (small tag 0x09, payload len 3).
 * Matches PipFindIoPortInformation in isolate.c lines 380-401.
 */
WASM_EXPORT uint32_t isapnp_decode_io(const uint8_t *desc, uint32_t len) {
    uint8_t tag;
    uint32_t pay_len;

    g_io_info = 0U;
    g_io_min = 0U;
    g_io_max = 0U;
    g_io_align = 0U;
    g_io_len = 0U;
    g_io_is_16bit = 0U;
    g_io_is_fixed = 0U;

    if (desc == 0 || len < 4U) {
        return ISAPNP_ERR_TRUNCATED;
    }
    tag = desc[0];
    if (tag & LARGE_RESOURCE_TAG) {
        return ISAPNP_ERR_BAD_TAG;
    }
    pay_len = (uint32_t)(tag & SMALL_TAG_SIZE_MASK);
    if ((tag & SMALL_TAG_MASK) == RAW_TAG_IO) {
        if (pay_len != 7U || len < 8U) {
            return ISAPNP_ERR_TRUNCATED;
        }
        g_io_info = (uint32_t)desc[1];
        g_io_min = read_u16_le(desc + 2U);
        g_io_max = read_u16_le(desc + 4U);
        g_io_align = (uint32_t)desc[6];
        g_io_len = (uint32_t)desc[7];
        g_io_is_16bit = (g_io_info & 1U) ? 1U : 0U;
        g_io_is_fixed = 0U;
        return ISAPNP_ERR_OK;
    }
    if ((tag & SMALL_TAG_MASK) == RAW_TAG_IO_FIXED) {
        if (pay_len != 3U || len < 4U) {
            return ISAPNP_ERR_TRUNCATED;
        }
        /* isolate.c lines 395-397: fixed IO is 10-bit decode, alignment 1 */
        g_io_info = 0U;
        g_io_min = read_u16_le(desc + 1U);
        g_io_max = g_io_min;
        g_io_align = 1U;
        g_io_len = (uint32_t)desc[3];
        g_io_is_16bit = 0U;
        g_io_is_fixed = 1U;
        return ISAPNP_ERR_OK;
    }
    return ISAPNP_ERR_BAD_TAG;
}

WASM_EXPORT uint32_t isapnp_io_info(void) {
    return g_io_info;
}

WASM_EXPORT uint32_t isapnp_io_min(void) {
    return g_io_min;
}

WASM_EXPORT uint32_t isapnp_io_max(void) {
    return g_io_max;
}

WASM_EXPORT uint32_t isapnp_io_align(void) {
    return g_io_align;
}

WASM_EXPORT uint32_t isapnp_io_length(void) {
    return g_io_len;
}

WASM_EXPORT uint32_t isapnp_io_is_16bit(void) {
    return g_io_is_16bit;
}

WASM_EXPORT uint32_t isapnp_io_is_fixed(void) {
    return g_io_is_fixed;
}

/* Decodes PNP_MEMORY_DESCRIPTOR (large tag 0x81, payload len 9). */
WASM_EXPORT uint32_t isapnp_decode_mem24(const uint8_t *desc, uint32_t len) {
    uint32_t pay_len;

    g_mem_info = 0U;
    g_mem_min = 0U;
    g_mem_max = 0U;
    g_mem_align = 0U;
    g_mem_len = 0U;
    g_mem_is_32bit = 0U;
    g_mem_is_fixed = 0U;

    if (desc == 0 || len < 12U) {
        return ISAPNP_ERR_TRUNCATED;
    }
    if (desc[0] != TAG_MEM_RANGE) {
        return ISAPNP_ERR_BAD_TAG;
    }
    pay_len = read_u16_le(desc + 1U);
    if (pay_len != 9U) {
        return ISAPNP_ERR_TRUNCATED;
    }
    g_mem_info = (uint32_t)desc[3];
    g_mem_min = read_u16_le(desc + 4U) << 8;
    g_mem_max = read_u16_le(desc + 6U) << 8;
    g_mem_align = read_u16_le(desc + 8U);
    if (g_mem_align == 0U) {
        g_mem_align = 0x10000U; /* pbios.h: 0x0000 = 64KB */
    }
    g_mem_len = read_u16_le(desc + 10U) << 8;
    g_mem_is_32bit = 0U;
    g_mem_is_fixed = 0U;
    return ISAPNP_ERR_OK;
}

/*
 * Decodes PNP_MEMORY32_DESCRIPTOR (large tag 0x85, payload len 17) and
 * PNP_FIXED_MEMORY32_DESCRIPTOR (large tag 0x86, payload len 9).
 */
WASM_EXPORT uint32_t isapnp_decode_mem32(const uint8_t *desc, uint32_t len) {
    uint32_t pay_len;

    g_mem_info = 0U;
    g_mem_min = 0U;
    g_mem_max = 0U;
    g_mem_align = 0U;
    g_mem_len = 0U;
    g_mem_is_32bit = 1U;
    g_mem_is_fixed = 0U;

    if (desc == 0 || len < 12U) {
        return ISAPNP_ERR_TRUNCATED;
    }
    pay_len = read_u16_le(desc + 1U);
    if (desc[0] == TAG_MEM32_RANGE) {
        if (pay_len != 17U || len < 20U) {
            return ISAPNP_ERR_TRUNCATED;
        }
        g_mem_info = (uint32_t)desc[3];
        g_mem_min = read_u32_le(desc + 4U);
        g_mem_max = read_u32_le(desc + 8U);
        g_mem_align = read_u32_le(desc + 12U);
        g_mem_len = read_u32_le(desc + 16U);
        g_mem_is_32bit = 1U;
        g_mem_is_fixed = 0U;
        return ISAPNP_ERR_OK;
    }
    if (desc[0] == TAG_FIXED_MEM32) {
        if (pay_len != 9U || len < 12U) {
            return ISAPNP_ERR_TRUNCATED;
        }
        g_mem_info = (uint32_t)desc[3];
        g_mem_min = read_u32_le(desc + 4U);
        g_mem_max = g_mem_min;
        g_mem_align = 1U;
        g_mem_len = read_u32_le(desc + 8U);
        g_mem_is_32bit = 1U;
        g_mem_is_fixed = 1U;
        return ISAPNP_ERR_OK;
    }
    return ISAPNP_ERR_BAD_TAG;
}

WASM_EXPORT uint32_t isapnp_mem_info(void) { return g_mem_info; }
WASM_EXPORT uint32_t isapnp_mem_min(void) { return g_mem_min; }
WASM_EXPORT uint32_t isapnp_mem_max(void) { return g_mem_max; }
WASM_EXPORT uint32_t isapnp_mem_align(void) { return g_mem_align; }
WASM_EXPORT uint32_t isapnp_mem_length(void) { return g_mem_len; }
WASM_EXPORT uint32_t isapnp_mem_is_32bit(void) { return g_mem_is_32bit; }
WASM_EXPORT uint32_t isapnp_mem_is_fixed(void) { return g_mem_is_fixed; }
