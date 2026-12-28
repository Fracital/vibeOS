/*
 * Standalone freestanding wasm32 UEFI 2.10 Capsule Header, FMP Capsule
 * Image Header, and ESRT (EFI System Resource Table) codec.
 *
 * Implements UEFI Specification 2.10 Chapters 8 and 23 (little-endian):
 *   1. EFI_CAPSULE_HEADER (28 bytes): CapsuleGuid, HeaderSize, Flags
 *      (PERSIST_ACROSS_RESET, POPULATE_SYSTEM_TABLE, INITIATE_RESET),
 *      CapsuleImageSize encode/decode/validate.
 *   2. Well-known capsule GUID matchers and getters:
 *      gEfiFmpCapsuleGuid, gWindowsUxCapsuleGuid, gEfiCapsuleReportGuid.
 *   3. EFI_FIRMWARE_MANAGEMENT_CAPSULE_HEADER (Version, EmbeddedDriverCount,
 *      PayloadItemCount, ItemOffsetList[]) and
 *      EFI_FIRMWARE_MANAGEMENT_CAPSULE_IMAGE_HEADER (V1 32B / V2 40B / V3 48B:
 *      Version, UpdateImageTypeId, UpdateImageIndex, reserved,
 *      UpdateImageSize, UpdateVendorCodeSize, UpdateHardwareInstance lo/hi,
 *      ImageCapsuleSupport lo/hi) encode/decode/validate/walk.
 *   4. EFI_SYSTEM_RESOURCE_TABLE (ESRT header 16 bytes: FwResourceCount,
 *      FwResourceCountMax, FwResourceVersion=1) and
 *      EFI_SYSTEM_RESOURCE_ENTRY (40 bytes: FwClass, FwType, FwVersion,
 *      LowestSupportedFwVersion, CapsuleFlags, LastAttemptVersion,
 *      LastAttemptStatus) encode/decode/validate/lookup.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + byte loops).
 *   - No 64-bit patterns that trigger __multi3.
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - uint8_t/uint32_t exported params to avoid signext i8 ABI issues.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

#define EFI_CAPSULE_MODULE_VERSION 0x00021000u /* UEFI 2.10 */

/* ---- Error / status codes ---- */

#define EFI_CAP_OK                 0
#define EFI_CAP_ERR_NULL           (-1)
#define EFI_CAP_ERR_SIZE           (-2)
#define EFI_CAP_ERR_HEADER_SIZE    (-3)
#define EFI_CAP_ERR_IMAGE_SIZE     (-4)
#define EFI_CAP_ERR_FLAGS          (-5)
#define EFI_CAP_ERR_GUID           (-6)
#define EFI_CAP_ERR_VERSION        (-7)
#define EFI_CAP_ERR_OVERFLOW       (-8)
#define EFI_CAP_ERR_OFFSET         (-9)
#define EFI_CAP_ERR_INDEX          (-10)
#define EFI_CAP_ERR_COUNT          (-11)
#define EFI_CAP_ERR_TYPE           (-12)
#define EFI_CAP_ERR_STATUS         (-13)
#define EFI_CAP_ERR_NOT_FOUND      (-14)
#define EFI_CAP_ERR_PARAM          (-15)
#define EFI_CAP_ERR_RESERVED       (-16)

/* ---- Wire sizes ---- */

#define EFI_GUID_SIZE              16u
#define EFI_CAPSULE_HDR_SIZE       28u
#define EFI_FMP_HDR_FIXED_SIZE     8u
#define EFI_FMP_OFFSET_ENTRY_SIZE  8u
#define EFI_FMP_IMG_HDR_V1_SIZE    32u
#define EFI_FMP_IMG_HDR_V2_SIZE    40u
#define EFI_FMP_IMG_HDR_V3_SIZE    48u
#define EFI_ESRT_HDR_SIZE          16u
#define EFI_ESRT_ENTRY_SIZE        40u

/* ---- Capsule header flags (UEFI 2.10 Section 8.5.3) ---- */

#define EFI_CAPSULE_FLAGS_PERSIST_ACROSS_RESET  0x00010000u
#define EFI_CAPSULE_FLAGS_POPULATE_SYSTEM_TABLE 0x00020000u
#define EFI_CAPSULE_FLAGS_INITIATE_RESET        0x00040000u
#define EFI_CAPSULE_FLAGS_KNOWN_MASK            0x00070000u

/* ---- Capsule GUID classifications ---- */

#define EFI_CAP_GUID_UNKNOWN       0u
#define EFI_CAP_GUID_FMP           1u
#define EFI_CAP_GUID_WINDOWS_UX    2u
#define EFI_CAP_GUID_REPORT        3u

/* ---- FMP capsule versions & flags (UEFI 2.10 Section 23.3) ---- */

#define EFI_FMP_CAPSULE_HDR_VERSION       0x00000001u
#define EFI_FMP_IMG_HDR_VERSION_1         0x00000001u
#define EFI_FMP_IMG_HDR_VERSION_2         0x00000002u
#define EFI_FMP_IMG_HDR_VERSION_3         0x00000003u
#define EFI_FMP_IMG_SUPPORT_AUTH_LO       0x00000001u

/* ---- ESRT constants (UEFI 2.10 Section 23.4) ---- */

#define EFI_ESRT_FW_RESOURCE_VERSION      1u

#define EFI_ESRT_FW_TYPE_UNKNOWN          0u
#define EFI_ESRT_FW_TYPE_SYSTEMFIRMWARE   1u
#define EFI_ESRT_FW_TYPE_DEVICEFIRMWARE   2u
#define EFI_ESRT_FW_TYPE_UEFIDRIVER       3u

#define EFI_LAST_ATTEMPT_SUCCESS          0u
#define EFI_LAST_ATTEMPT_ERR_UNSUCCESSFUL 1u
#define EFI_LAST_ATTEMPT_ERR_RESOURCES    2u
#define EFI_LAST_ATTEMPT_ERR_VERSION      3u
#define EFI_LAST_ATTEMPT_ERR_FORMAT       4u
#define EFI_LAST_ATTEMPT_ERR_AUTH         5u
#define EFI_LAST_ATTEMPT_ERR_PWR_AC       6u
#define EFI_LAST_ATTEMPT_ERR_PWR_BATT     7u
#define EFI_LAST_ATTEMPT_ERR_DEPENDENCY   8u
#define EFI_LAST_ATTEMPT_MAX_SPEC         8u

/* ---- Static scratch buffer (keeps stack usage minimal) ---- */

#define EFI_CAP_SCRATCH_SIZE 4096u
static uint8_t g_cap_scratch[EFI_CAP_SCRATCH_SIZE];

/* ---- Well-known capsule GUIDs (mixed-endian wire bytes) ---- */

/* {6dcbd5ed-e82d-4c44-bda1-7194199ad92a} */
static const uint8_t g_efi_fmp_capsule_guid[EFI_GUID_SIZE] = {
    0xEDu, 0xD5u, 0xCBu, 0x6Du,
    0x2Du, 0xE8u,
    0x44u, 0x4Cu,
    0xBDu, 0xA1u, 0x71u, 0x94u, 0x19u, 0x9Au, 0xD9u, 0x2Au
};

/* {3b8c8162-188c-46a4-aec9-be43f1d65697} */
static const uint8_t g_windows_ux_capsule_guid[EFI_GUID_SIZE] = {
    0x62u, 0x81u, 0x8Cu, 0x3Bu,
    0x8Cu, 0x18u,
    0xA4u, 0x46u,
    0xAEu, 0xC9u, 0xBEu, 0x43u, 0xF1u, 0xD6u, 0x56u, 0x97u
};

/* {39b68c46-f7fb-441b-b6ec-16b0f69821f3} */
static const uint8_t g_efi_capsule_report_guid[EFI_GUID_SIZE] = {
    0x46u, 0x8Cu, 0xB6u, 0x39u,
    0xFBu, 0xF7u,
    0x1Bu, 0x44u,
    0xB6u, 0xECu, 0x16u, 0xB0u, 0xF6u, 0x98u, 0x21u, 0xF3u
};

/* ---- Freestanding byte and LE helpers (no libc imports) ---- */

INTERNAL void cap_zero_bytes(uint8_t *dst, uint32_t len) {
    volatile uint8_t *v = (volatile uint8_t *)dst;
    uint32_t i;
    for (i = 0; i < len; i++) {
        v[i] = 0u;
    }
}

INTERNAL void cap_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    volatile uint8_t *vd = (volatile uint8_t *)dst;
    uint32_t i;
    for (i = 0; i < len; i++) {
        vd[i] = src[i];
    }
}

INTERNAL uint32_t cap_equal_bytes(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t diff = 0u;
    uint32_t i;
    for (i = 0; i < len; i++) {
        diff |= (uint32_t)(a[i] ^ b[i]);
    }
    return diff == 0u ? 1u : 0u;
}

INTERNAL uint32_t cap_is_zero_bytes(const uint8_t *a, uint32_t len) {
    uint32_t acc = 0u;
    uint32_t i;
    for (i = 0; i < len; i++) {
        acc |= (uint32_t)a[i];
    }
    return acc == 0u ? 1u : 0u;
}

INTERNAL uint16_t rd_le16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

INTERNAL uint32_t rd_le32(const uint8_t *p) {
    return ((uint32_t)p[0])
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

INTERNAL void wr_le16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

INTERNAL void wr_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

INTERNAL int32_t validate_capsule_flags(uint32_t flags) {
    uint32_t has_persist = (flags & EFI_CAPSULE_FLAGS_PERSIST_ACROSS_RESET) != 0u ? 1u : 0u;
    if ((flags & EFI_CAPSULE_FLAGS_POPULATE_SYSTEM_TABLE) != 0u && !has_persist) {
        return EFI_CAP_ERR_FLAGS;
    }
    if ((flags & EFI_CAPSULE_FLAGS_INITIATE_RESET) != 0u && !has_persist) {
        return EFI_CAP_ERR_FLAGS;
    }
    return EFI_CAP_OK;
}

INTERNAL uint32_t fmp_img_hdr_size_for_version(uint32_t version) {
    if (version == EFI_FMP_IMG_HDR_VERSION_1) {
        return EFI_FMP_IMG_HDR_V1_SIZE;
    }
    if (version == EFI_FMP_IMG_HDR_VERSION_2) {
        return EFI_FMP_IMG_HDR_V2_SIZE;
    }
    if (version == EFI_FMP_IMG_HDR_VERSION_3) {
        return EFI_FMP_IMG_HDR_V3_SIZE;
    }
    return 0u;
}

/* ---- Module info and scratch buffer access ---- */

WASM_EXPORT uint32_t efi_capsule_module_version(void) {
    return EFI_CAPSULE_MODULE_VERSION;
}

WASM_EXPORT uint8_t *efi_capsule_scratch_ptr(void) {
    return g_cap_scratch;
}

WASM_EXPORT uint32_t efi_capsule_scratch_size(void) {
    return EFI_CAP_SCRATCH_SIZE;
}

WASM_EXPORT void efi_capsule_scratch_clear(void) {
    cap_zero_bytes(g_cap_scratch, EFI_CAP_SCRATCH_SIZE);
}

/* ---- GUID helpers & well-known capsule GUID matchers ---- */

WASM_EXPORT int32_t efi_guid_encode(
    uint8_t *out,
    uint32_t data1,
    uint32_t data2,
    uint32_t data3,
    const uint8_t *data4_8
) {
    if (out == NULL || data4_8 == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    wr_le32(out + 0, data1);
    wr_le16(out + 4, (uint16_t)(data2 & 0xFFFFu));
    wr_le16(out + 6, (uint16_t)(data3 & 0xFFFFu));
    cap_copy_bytes(out + 8, data4_8, 8u);
    return EFI_CAP_OK;
}

WASM_EXPORT int32_t efi_guid_equal(const uint8_t *a, const uint8_t *b) {
    if (a == NULL || b == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    return (int32_t)cap_equal_bytes(a, b, EFI_GUID_SIZE);
}

WASM_EXPORT int32_t efi_guid_is_zero(const uint8_t *guid) {
    if (guid == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    return (int32_t)cap_is_zero_bytes(guid, EFI_GUID_SIZE);
}

WASM_EXPORT int32_t efi_guid_get_fmp_capsule(uint8_t *out) {
    if (out == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    cap_copy_bytes(out, g_efi_fmp_capsule_guid, EFI_GUID_SIZE);
    return EFI_CAP_OK;
}

WASM_EXPORT int32_t efi_guid_get_windows_ux_capsule(uint8_t *out) {
    if (out == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    cap_copy_bytes(out, g_windows_ux_capsule_guid, EFI_GUID_SIZE);
    return EFI_CAP_OK;
}

WASM_EXPORT int32_t efi_guid_get_capsule_report(uint8_t *out) {
    if (out == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    cap_copy_bytes(out, g_efi_capsule_report_guid, EFI_GUID_SIZE);
    return EFI_CAP_OK;
}

WASM_EXPORT int32_t efi_guid_is_fmp_capsule(const uint8_t *guid) {
    if (guid == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    return (int32_t)cap_equal_bytes(guid, g_efi_fmp_capsule_guid, EFI_GUID_SIZE);
}

WASM_EXPORT int32_t efi_guid_is_windows_ux_capsule(const uint8_t *guid) {
    if (guid == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    return (int32_t)cap_equal_bytes(guid, g_windows_ux_capsule_guid, EFI_GUID_SIZE);
}

WASM_EXPORT int32_t efi_guid_is_capsule_report(const uint8_t *guid) {
    if (guid == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    return (int32_t)cap_equal_bytes(guid, g_efi_capsule_report_guid, EFI_GUID_SIZE);
}

WASM_EXPORT uint32_t efi_guid_classify_capsule(const uint8_t *guid) {
    if (guid == NULL) {
        return EFI_CAP_GUID_UNKNOWN;
    }
    if (cap_equal_bytes(guid, g_efi_fmp_capsule_guid, EFI_GUID_SIZE)) {
        return EFI_CAP_GUID_FMP;
    }
    if (cap_equal_bytes(guid, g_windows_ux_capsule_guid, EFI_GUID_SIZE)) {
        return EFI_CAP_GUID_WINDOWS_UX;
    }
    if (cap_equal_bytes(guid, g_efi_capsule_report_guid, EFI_GUID_SIZE)) {
        return EFI_CAP_GUID_REPORT;
    }
    return EFI_CAP_GUID_UNKNOWN;
}

/* ---- EFI_CAPSULE_HEADER (28 bytes) ---- */

WASM_EXPORT uint32_t efi_capsule_header_size(void) {
    return EFI_CAPSULE_HDR_SIZE;
}

WASM_EXPORT int32_t efi_capsule_flags_validate(uint32_t flags) {
    return validate_capsule_flags(flags);
}

WASM_EXPORT int32_t efi_capsule_header_encode(
    uint8_t *out,
    uint32_t out_len,
    const uint8_t *capsule_guid,
    uint32_t header_size,
    uint32_t flags,
    uint32_t capsule_image_size
) {
    int32_t rc;
    if (out == NULL || capsule_guid == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    if (out_len < EFI_CAPSULE_HDR_SIZE) {
        return EFI_CAP_ERR_SIZE;
    }
    if (cap_is_zero_bytes(capsule_guid, EFI_GUID_SIZE)) {
        return EFI_CAP_ERR_GUID;
    }
    if (header_size < EFI_CAPSULE_HDR_SIZE) {
        return EFI_CAP_ERR_HEADER_SIZE;
    }
    if (capsule_image_size < header_size) {
        return EFI_CAP_ERR_IMAGE_SIZE;
    }
    rc = validate_capsule_flags(flags);
    if (rc != EFI_CAP_OK) {
        return rc;
    }
    cap_copy_bytes(out, capsule_guid, EFI_GUID_SIZE);
    wr_le32(out + 16, header_size);
    wr_le32(out + 20, flags);
    wr_le32(out + 24, capsule_image_size);
    return (int32_t)EFI_CAPSULE_HDR_SIZE;
}

/*
 * out_fields layout (3 x uint32_t):
 *   [0] HeaderSize
 *   [1] Flags
 *   [2] CapsuleImageSize
 * out_guid (optional, may be NULL): 16 bytes.
 */
WASM_EXPORT int32_t efi_capsule_header_decode(
    const uint8_t *buf,
    uint32_t buf_len,
    uint8_t *out_guid,
    uint32_t *out_fields
) {
    if (buf == NULL || out_fields == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    if (buf_len < EFI_CAPSULE_HDR_SIZE) {
        return EFI_CAP_ERR_SIZE;
    }
    if (out_guid != NULL) {
        cap_copy_bytes(out_guid, buf, EFI_GUID_SIZE);
    }
    out_fields[0] = rd_le32(buf + 16);
    out_fields[1] = rd_le32(buf + 20);
    out_fields[2] = rd_le32(buf + 24);
    return EFI_CAP_OK;
}

WASM_EXPORT int32_t efi_capsule_header_validate(
    const uint8_t *buf,
    uint32_t buf_len,
    uint32_t require_full_image
) {
    uint32_t header_size;
    uint32_t flags;
    uint32_t image_size;
    int32_t rc;
    if (buf == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    if (buf_len < EFI_CAPSULE_HDR_SIZE) {
        return EFI_CAP_ERR_SIZE;
    }
    if (cap_is_zero_bytes(buf, EFI_GUID_SIZE)) {
        return EFI_CAP_ERR_GUID;
    }
    header_size = rd_le32(buf + 16);
    flags = rd_le32(buf + 20);
    image_size = rd_le32(buf + 24);
    if (header_size < EFI_CAPSULE_HDR_SIZE) {
        return EFI_CAP_ERR_HEADER_SIZE;
    }
    if (buf_len < header_size) {
        return EFI_CAP_ERR_SIZE;
    }
    if (image_size < header_size) {
        return EFI_CAP_ERR_IMAGE_SIZE;
    }
    if (require_full_image != 0u && buf_len < image_size) {
        return EFI_CAP_ERR_IMAGE_SIZE;
    }
    rc = validate_capsule_flags(flags);
    if (rc != EFI_CAP_OK) {
        return rc;
    }
    return EFI_CAP_OK;
}

WASM_EXPORT int32_t efi_capsule_payload_bounds(
    const uint8_t *buf,
    uint32_t buf_len,
    uint32_t *out_offset,
    uint32_t *out_size
) {
    int32_t rc;
    uint32_t header_size;
    uint32_t image_size;
    if (buf == NULL || out_offset == NULL || out_size == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    rc = efi_capsule_header_validate(buf, buf_len, 1u);
    if (rc != EFI_CAP_OK) {
        return rc;
    }
    header_size = rd_le32(buf + 16);
    image_size = rd_le32(buf + 24);
    *out_offset = header_size;
    *out_size = image_size - header_size;
    return EFI_CAP_OK;
}

/* ---- EFI_FIRMWARE_MANAGEMENT_CAPSULE_HEADER ---- */

WASM_EXPORT uint32_t efi_fmp_header_size(uint32_t driver_count, uint32_t payload_count) {
    uint32_t total;
    if (driver_count > 0xFFFFu || payload_count > 0xFFFFu) {
        return 0u;
    }
    total = driver_count + payload_count;
    if (total > (0xFFFFFFFFu - EFI_FMP_HDR_FIXED_SIZE) / EFI_FMP_OFFSET_ENTRY_SIZE) {
        return 0u;
    }
    return EFI_FMP_HDR_FIXED_SIZE + total * EFI_FMP_OFFSET_ENTRY_SIZE;
}

WASM_EXPORT int32_t efi_fmp_header_encode(
    uint8_t *out,
    uint32_t out_len,
    uint32_t version,
    uint32_t driver_count,
    uint32_t payload_count
) {
    uint32_t total_size;
    if (out == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    if (version != EFI_FMP_CAPSULE_HDR_VERSION) {
        return EFI_CAP_ERR_VERSION;
    }
    if (driver_count > 0xFFFFu || payload_count > 0xFFFFu) {
        return EFI_CAP_ERR_COUNT;
    }
    total_size = efi_fmp_header_size(driver_count, payload_count);
    if (total_size == 0u) {
        return EFI_CAP_ERR_OVERFLOW;
    }
    if (out_len < total_size) {
        return EFI_CAP_ERR_SIZE;
    }
    cap_zero_bytes(out, total_size);
    wr_le32(out + 0, version);
    wr_le16(out + 4, (uint16_t)driver_count);
    wr_le16(out + 6, (uint16_t)payload_count);
    return (int32_t)total_size;
}

WASM_EXPORT int32_t efi_fmp_header_set_offset(
    uint8_t *buf,
    uint32_t buf_len,
    uint32_t index,
    uint32_t offset_lo,
    uint32_t offset_hi
) {
    uint32_t drv_cnt;
    uint32_t pay_cnt;
    uint32_t total_items;
    uint32_t pos;
    if (buf == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    if (buf_len < EFI_FMP_HDR_FIXED_SIZE) {
        return EFI_CAP_ERR_SIZE;
    }
    drv_cnt = (uint32_t)rd_le16(buf + 4);
    pay_cnt = (uint32_t)rd_le16(buf + 6);
    total_items = drv_cnt + pay_cnt;
    if (index >= total_items) {
        return EFI_CAP_ERR_INDEX;
    }
    pos = EFI_FMP_HDR_FIXED_SIZE + index * EFI_FMP_OFFSET_ENTRY_SIZE;
    if (pos > buf_len || (buf_len - pos) < EFI_FMP_OFFSET_ENTRY_SIZE) {
        return EFI_CAP_ERR_SIZE;
    }
    wr_le32(buf + pos, offset_lo);
    wr_le32(buf + pos + 4, offset_hi);
    return EFI_CAP_OK;
}

/*
 * out_fields layout (3 x uint32_t):
 *   [0] Version
 *   [1] EmbeddedDriverCount
 *   [2] PayloadItemCount
 */
WASM_EXPORT int32_t efi_fmp_header_decode(
    const uint8_t *buf,
    uint32_t buf_len,
    uint32_t *out_fields
) {
    if (buf == NULL || out_fields == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    if (buf_len < EFI_FMP_HDR_FIXED_SIZE) {
        return EFI_CAP_ERR_SIZE;
    }
    out_fields[0] = rd_le32(buf + 0);
    out_fields[1] = (uint32_t)rd_le16(buf + 4);
    out_fields[2] = (uint32_t)rd_le16(buf + 6);
    return EFI_CAP_OK;
}

WASM_EXPORT int32_t efi_fmp_header_get_offset(
    const uint8_t *buf,
    uint32_t buf_len,
    uint32_t index,
    uint32_t *out_lo,
    uint32_t *out_hi
) {
    uint32_t drv_cnt;
    uint32_t pay_cnt;
    uint32_t total_items;
    uint32_t pos;
    if (buf == NULL || out_lo == NULL || out_hi == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    if (buf_len < EFI_FMP_HDR_FIXED_SIZE) {
        return EFI_CAP_ERR_SIZE;
    }
    drv_cnt = (uint32_t)rd_le16(buf + 4);
    pay_cnt = (uint32_t)rd_le16(buf + 6);
    total_items = drv_cnt + pay_cnt;
    if (index >= total_items) {
        return EFI_CAP_ERR_INDEX;
    }
    pos = EFI_FMP_HDR_FIXED_SIZE + index * EFI_FMP_OFFSET_ENTRY_SIZE;
    if (pos > buf_len || (buf_len - pos) < EFI_FMP_OFFSET_ENTRY_SIZE) {
        return EFI_CAP_ERR_SIZE;
    }
    *out_lo = rd_le32(buf + pos);
    *out_hi = rd_le32(buf + pos + 4);
    return EFI_CAP_OK;
}

WASM_EXPORT int32_t efi_fmp_header_validate(const uint8_t *buf, uint32_t buf_len) {
    uint32_t version;
    uint32_t drv_cnt;
    uint32_t pay_cnt;
    uint32_t total_items;
    uint32_t table_size;
    uint32_t i;
    if (buf == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    if (buf_len < EFI_FMP_HDR_FIXED_SIZE) {
        return EFI_CAP_ERR_SIZE;
    }
    version = rd_le32(buf + 0);
    if (version != EFI_FMP_CAPSULE_HDR_VERSION) {
        return EFI_CAP_ERR_VERSION;
    }
    drv_cnt = (uint32_t)rd_le16(buf + 4);
    pay_cnt = (uint32_t)rd_le16(buf + 6);
    total_items = drv_cnt + pay_cnt;
    table_size = efi_fmp_header_size(drv_cnt, pay_cnt);
    if (table_size == 0u) {
        return EFI_CAP_ERR_OVERFLOW;
    }
    if (buf_len < table_size) {
        return EFI_CAP_ERR_SIZE;
    }
    for (i = 0; i < total_items; i++) {
        uint32_t pos = EFI_FMP_HDR_FIXED_SIZE + i * EFI_FMP_OFFSET_ENTRY_SIZE;
        uint32_t off_lo = rd_le32(buf + pos);
        uint32_t off_hi = rd_le32(buf + pos + 4);
        if (off_hi != 0u) {
            return EFI_CAP_ERR_OFFSET;
        }
        if (off_lo < table_size || off_lo >= buf_len) {
            return EFI_CAP_ERR_OFFSET;
        }
    }
    return EFI_CAP_OK;
}

/* ---- EFI_FIRMWARE_MANAGEMENT_CAPSULE_IMAGE_HEADER ---- */

WASM_EXPORT uint32_t efi_fmp_image_header_size(uint32_t version) {
    return fmp_img_hdr_size_for_version(version);
}

WASM_EXPORT int32_t efi_fmp_image_header_encode(
    uint8_t *out,
    uint32_t out_len,
    uint32_t version,
    const uint8_t *update_image_type_id,
    uint8_t update_image_index,
    uint32_t update_image_size,
    uint32_t update_vendor_code_size,
    uint32_t hw_instance_lo,
    uint32_t hw_instance_hi,
    uint32_t capsule_support_lo,
    uint32_t capsule_support_hi
) {
    uint32_t hdr_size;
    if (out == NULL || update_image_type_id == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    hdr_size = fmp_img_hdr_size_for_version(version);
    if (hdr_size == 0u) {
        return EFI_CAP_ERR_VERSION;
    }
    if (out_len < hdr_size) {
        return EFI_CAP_ERR_SIZE;
    }
    if (cap_is_zero_bytes(update_image_type_id, EFI_GUID_SIZE)) {
        return EFI_CAP_ERR_GUID;
    }
    cap_zero_bytes(out, hdr_size);
    wr_le32(out + 0, version);
    cap_copy_bytes(out + 4, update_image_type_id, EFI_GUID_SIZE);
    out[20] = update_image_index;
    /* out[21..23] remain 0 (reserved_bytes) */
    wr_le32(out + 24, update_image_size);
    wr_le32(out + 28, update_vendor_code_size);
    if (version >= EFI_FMP_IMG_HDR_VERSION_2) {
        wr_le32(out + 32, hw_instance_lo);
        wr_le32(out + 36, hw_instance_hi);
    }
    if (version >= EFI_FMP_IMG_HDR_VERSION_3) {
        wr_le32(out + 40, capsule_support_lo);
        wr_le32(out + 44, capsule_support_hi);
    }
    return (int32_t)hdr_size;
}

/*
 * out_fields layout (8 x uint32_t):
 *   [0] Version
 *   [1] UpdateImageIndex
 *   [2] UpdateImageSize
 *   [3] UpdateVendorCodeSize
 *   [4] UpdateHardwareInstance Lo (0 for V1)
 *   [5] UpdateHardwareInstance Hi (0 for V1)
 *   [6] ImageCapsuleSupport Lo    (0 for V1/V2)
 *   [7] ImageCapsuleSupport Hi    (0 for V1/V2)
 * out_type_guid (optional, may be NULL): 16 bytes.
 */
WASM_EXPORT int32_t efi_fmp_image_header_decode(
    const uint8_t *buf,
    uint32_t buf_len,
    uint8_t *out_type_guid,
    uint32_t *out_fields
) {
    uint32_t version;
    uint32_t hdr_size;
    if (buf == NULL || out_fields == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    if (buf_len < EFI_FMP_IMG_HDR_V1_SIZE) {
        return EFI_CAP_ERR_SIZE;
    }
    version = rd_le32(buf + 0);
    hdr_size = fmp_img_hdr_size_for_version(version);
    if (hdr_size == 0u) {
        return EFI_CAP_ERR_VERSION;
    }
    if (buf_len < hdr_size) {
        return EFI_CAP_ERR_SIZE;
    }
    if (out_type_guid != NULL) {
        cap_copy_bytes(out_type_guid, buf + 4, EFI_GUID_SIZE);
    }
    out_fields[0] = version;
    out_fields[1] = (uint32_t)buf[20];
    out_fields[2] = rd_le32(buf + 24);
    out_fields[3] = rd_le32(buf + 28);
    if (version >= EFI_FMP_IMG_HDR_VERSION_2) {
        out_fields[4] = rd_le32(buf + 32);
        out_fields[5] = rd_le32(buf + 36);
    } else {
        out_fields[4] = 0u;
        out_fields[5] = 0u;
    }
    if (version >= EFI_FMP_IMG_HDR_VERSION_3) {
        out_fields[6] = rd_le32(buf + 40);
        out_fields[7] = rd_le32(buf + 44);
    } else {
        out_fields[6] = 0u;
        out_fields[7] = 0u;
    }
    return EFI_CAP_OK;
}

WASM_EXPORT int32_t efi_fmp_image_header_validate(
    const uint8_t *buf,
    uint32_t buf_len,
    uint32_t require_payload_bounds
) {
    uint32_t version;
    uint32_t hdr_size;
    uint32_t img_size;
    uint32_t vendor_size;
    uint32_t total;
    if (buf == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    if (buf_len < EFI_FMP_IMG_HDR_V1_SIZE) {
        return EFI_CAP_ERR_SIZE;
    }
    version = rd_le32(buf + 0);
    hdr_size = fmp_img_hdr_size_for_version(version);
    if (hdr_size == 0u) {
        return EFI_CAP_ERR_VERSION;
    }
    if (buf_len < hdr_size) {
        return EFI_CAP_ERR_SIZE;
    }
    if (cap_is_zero_bytes(buf + 4, EFI_GUID_SIZE)) {
        return EFI_CAP_ERR_GUID;
    }
    if (buf[21] != 0u || buf[22] != 0u || buf[23] != 0u) {
        return EFI_CAP_ERR_RESERVED;
    }
    img_size = rd_le32(buf + 24);
    vendor_size = rd_le32(buf + 28);
    if (img_size > 0xFFFFFFFFu - hdr_size) {
        return EFI_CAP_ERR_OVERFLOW;
    }
    total = hdr_size + img_size;
    if (vendor_size > 0xFFFFFFFFu - total) {
        return EFI_CAP_ERR_OVERFLOW;
    }
    total += vendor_size;
    if (require_payload_bounds != 0u && buf_len < total) {
        return EFI_CAP_ERR_IMAGE_SIZE;
    }
    return EFI_CAP_OK;
}

/*
 * Walk the payload_index-th FMP payload inside an FMP capsule buffer
 * (starting at EFI_FIRMWARE_MANAGEMENT_CAPSULE_HEADER).
 *
 * out_info layout (6 x uint32_t):
 *   [0] image_header_offset (relative to fmp_buf)
 *   [1] image_header_size
 *   [2] image_data_offset
 *   [3] image_data_size
 *   [4] vendor_code_offset
 *   [5] vendor_code_size
 * out_type_guid (optional, may be NULL): 16 bytes.
 */
WASM_EXPORT int32_t efi_fmp_walk_payload(
    const uint8_t *fmp_buf,
    uint32_t fmp_len,
    uint32_t payload_index,
    uint8_t *out_type_guid,
    uint32_t *out_info
) {
    int32_t rc;
    uint32_t drv_cnt;
    uint32_t pay_cnt;
    uint32_t item_idx;
    uint32_t off_lo = 0u;
    uint32_t off_hi = 0u;
    const uint8_t *img_hdr;
    uint32_t avail;
    uint32_t version;
    uint32_t hdr_size;
    uint32_t img_size;
    uint32_t vendor_size;
    uint32_t data_off;
    uint32_t vendor_off;

    if (fmp_buf == NULL || out_info == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    rc = efi_fmp_header_validate(fmp_buf, fmp_len);
    if (rc != EFI_CAP_OK) {
        return rc;
    }
    drv_cnt = (uint32_t)rd_le16(fmp_buf + 4);
    pay_cnt = (uint32_t)rd_le16(fmp_buf + 6);
    if (payload_index >= pay_cnt) {
        return EFI_CAP_ERR_INDEX;
    }
    item_idx = drv_cnt + payload_index;
    rc = efi_fmp_header_get_offset(fmp_buf, fmp_len, item_idx, &off_lo, &off_hi);
    if (rc != EFI_CAP_OK) {
        return rc;
    }
    if (off_hi != 0u || off_lo >= fmp_len) {
        return EFI_CAP_ERR_OFFSET;
    }
    img_hdr = fmp_buf + off_lo;
    avail = fmp_len - off_lo;
    rc = efi_fmp_image_header_validate(img_hdr, avail, 1u);
    if (rc != EFI_CAP_OK) {
        return rc;
    }
    version = rd_le32(img_hdr + 0);
    hdr_size = fmp_img_hdr_size_for_version(version);
    img_size = rd_le32(img_hdr + 24);
    vendor_size = rd_le32(img_hdr + 28);
    data_off = off_lo + hdr_size;
    vendor_off = data_off + img_size;

    if (out_type_guid != NULL) {
        cap_copy_bytes(out_type_guid, img_hdr + 4, EFI_GUID_SIZE);
    }
    out_info[0] = off_lo;
    out_info[1] = hdr_size;
    out_info[2] = data_off;
    out_info[3] = img_size;
    out_info[4] = vendor_off;
    out_info[5] = vendor_size;
    return EFI_CAP_OK;
}

/* ---- EFI_SYSTEM_RESOURCE_TABLE (ESRT) ---- */

WASM_EXPORT uint32_t efi_esrt_header_size(void) {
    return EFI_ESRT_HDR_SIZE;
}

WASM_EXPORT uint32_t efi_esrt_entry_size(void) {
    return EFI_ESRT_ENTRY_SIZE;
}

WASM_EXPORT uint32_t efi_esrt_total_size(uint32_t count) {
    if (count > (0xFFFFFFFFu - EFI_ESRT_HDR_SIZE) / EFI_ESRT_ENTRY_SIZE) {
        return 0u;
    }
    return EFI_ESRT_HDR_SIZE + count * EFI_ESRT_ENTRY_SIZE;
}

WASM_EXPORT int32_t efi_esrt_header_encode(
    uint8_t *out,
    uint32_t out_len,
    uint32_t fw_resource_count,
    uint32_t fw_resource_count_max,
    uint32_t fw_resource_version
) {
    if (out == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    if (out_len < EFI_ESRT_HDR_SIZE) {
        return EFI_CAP_ERR_SIZE;
    }
    if (fw_resource_version != EFI_ESRT_FW_RESOURCE_VERSION) {
        return EFI_CAP_ERR_VERSION;
    }
    if (fw_resource_count > fw_resource_count_max) {
        return EFI_CAP_ERR_COUNT;
    }
    wr_le32(out + 0, fw_resource_count);
    wr_le32(out + 4, fw_resource_count_max);
    wr_le32(out + 8, fw_resource_version);
    wr_le32(out + 12, 0u);
    return (int32_t)EFI_ESRT_HDR_SIZE;
}

/*
 * out_fields layout (4 x uint32_t):
 *   [0] FwResourceCount
 *   [1] FwResourceCountMax
 *   [2] FwResourceVersion Lo
 *   [3] FwResourceVersion Hi
 */
WASM_EXPORT int32_t efi_esrt_header_decode(
    const uint8_t *buf,
    uint32_t buf_len,
    uint32_t *out_fields
) {
    if (buf == NULL || out_fields == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    if (buf_len < EFI_ESRT_HDR_SIZE) {
        return EFI_CAP_ERR_SIZE;
    }
    out_fields[0] = rd_le32(buf + 0);
    out_fields[1] = rd_le32(buf + 4);
    out_fields[2] = rd_le32(buf + 8);
    out_fields[3] = rd_le32(buf + 12);
    return EFI_CAP_OK;
}

INTERNAL int32_t esrt_entry_validate_raw(const uint8_t *entry) {
    uint32_t fw_type;
    uint32_t cap_flags;
    uint32_t last_status;
    int32_t rc;
    if (cap_is_zero_bytes(entry, EFI_GUID_SIZE)) {
        return EFI_CAP_ERR_GUID;
    }
    fw_type = rd_le32(entry + 16);
    if (fw_type > EFI_ESRT_FW_TYPE_UEFIDRIVER) {
        return EFI_CAP_ERR_TYPE;
    }
    cap_flags = rd_le32(entry + 28);
    rc = validate_capsule_flags(cap_flags);
    if (rc != EFI_CAP_OK) {
        return rc;
    }
    last_status = rd_le32(entry + 36);
    if (last_status > EFI_LAST_ATTEMPT_MAX_SPEC && last_status < 0x1000u) {
        return EFI_CAP_ERR_STATUS;
    }
    return EFI_CAP_OK;
}

WASM_EXPORT int32_t efi_esrt_entry_encode(
    uint8_t *out,
    uint32_t out_len,
    const uint8_t *fw_class,
    uint32_t fw_type,
    uint32_t fw_version,
    uint32_t lowest_supported_fw_version,
    uint32_t capsule_flags,
    uint32_t last_attempt_version,
    uint32_t last_attempt_status
) {
    int32_t rc;
    if (out == NULL || fw_class == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    if (out_len < EFI_ESRT_ENTRY_SIZE) {
        return EFI_CAP_ERR_SIZE;
    }
    if (cap_is_zero_bytes(fw_class, EFI_GUID_SIZE)) {
        return EFI_CAP_ERR_GUID;
    }
    if (fw_type > EFI_ESRT_FW_TYPE_UEFIDRIVER) {
        return EFI_CAP_ERR_TYPE;
    }
    rc = validate_capsule_flags(capsule_flags);
    if (rc != EFI_CAP_OK) {
        return rc;
    }
    if (last_attempt_status > EFI_LAST_ATTEMPT_MAX_SPEC && last_attempt_status < 0x1000u) {
        return EFI_CAP_ERR_STATUS;
    }
    cap_copy_bytes(out + 0, fw_class, EFI_GUID_SIZE);
    wr_le32(out + 16, fw_type);
    wr_le32(out + 20, fw_version);
    wr_le32(out + 24, lowest_supported_fw_version);
    wr_le32(out + 28, capsule_flags);
    wr_le32(out + 32, last_attempt_version);
    wr_le32(out + 36, last_attempt_status);
    return (int32_t)EFI_ESRT_ENTRY_SIZE;
}

/*
 * out_fields layout (6 x uint32_t):
 *   [0] FwType
 *   [1] FwVersion
 *   [2] LowestSupportedFwVersion
 *   [3] CapsuleFlags
 *   [4] LastAttemptVersion
 *   [5] LastAttemptStatus
 * out_fw_class (optional, may be NULL): 16 bytes.
 */
WASM_EXPORT int32_t efi_esrt_entry_decode(
    const uint8_t *buf,
    uint32_t buf_len,
    uint8_t *out_fw_class,
    uint32_t *out_fields
) {
    if (buf == NULL || out_fields == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    if (buf_len < EFI_ESRT_ENTRY_SIZE) {
        return EFI_CAP_ERR_SIZE;
    }
    if (out_fw_class != NULL) {
        cap_copy_bytes(out_fw_class, buf, EFI_GUID_SIZE);
    }
    out_fields[0] = rd_le32(buf + 16);
    out_fields[1] = rd_le32(buf + 20);
    out_fields[2] = rd_le32(buf + 24);
    out_fields[3] = rd_le32(buf + 28);
    out_fields[4] = rd_le32(buf + 32);
    out_fields[5] = rd_le32(buf + 36);
    return EFI_CAP_OK;
}

WASM_EXPORT int32_t efi_esrt_entry_validate(const uint8_t *buf, uint32_t buf_len) {
    if (buf == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    if (buf_len < EFI_ESRT_ENTRY_SIZE) {
        return EFI_CAP_ERR_SIZE;
    }
    return esrt_entry_validate_raw(buf);
}

WASM_EXPORT int32_t efi_esrt_table_validate(const uint8_t *buf, uint32_t buf_len) {
    uint32_t count;
    uint32_t count_max;
    uint32_t ver_lo;
    uint32_t ver_hi;
    uint32_t total_size;
    uint32_t i;
    int32_t rc;
    if (buf == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    if (buf_len < EFI_ESRT_HDR_SIZE) {
        return EFI_CAP_ERR_SIZE;
    }
    count = rd_le32(buf + 0);
    count_max = rd_le32(buf + 4);
    ver_lo = rd_le32(buf + 8);
    ver_hi = rd_le32(buf + 12);
    if (ver_lo != EFI_ESRT_FW_RESOURCE_VERSION || ver_hi != 0u) {
        return EFI_CAP_ERR_VERSION;
    }
    if (count > count_max) {
        return EFI_CAP_ERR_COUNT;
    }
    total_size = efi_esrt_total_size(count);
    if (total_size == 0u) {
        return EFI_CAP_ERR_OVERFLOW;
    }
    if (buf_len < total_size) {
        return EFI_CAP_ERR_SIZE;
    }
    for (i = 0; i < count; i++) {
        rc = esrt_entry_validate_raw(buf + EFI_ESRT_HDR_SIZE + i * EFI_ESRT_ENTRY_SIZE);
        if (rc != EFI_CAP_OK) {
            return rc;
        }
    }
    return EFI_CAP_OK;
}

WASM_EXPORT int32_t efi_esrt_table_get_entry(
    const uint8_t *buf,
    uint32_t buf_len,
    uint32_t index,
    uint8_t *out_fw_class,
    uint32_t *out_fields
) {
    uint32_t count;
    uint32_t pos;
    if (buf == NULL || out_fields == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    if (buf_len < EFI_ESRT_HDR_SIZE) {
        return EFI_CAP_ERR_SIZE;
    }
    count = rd_le32(buf + 0);
    if (index >= count) {
        return EFI_CAP_ERR_INDEX;
    }
    pos = EFI_ESRT_HDR_SIZE + index * EFI_ESRT_ENTRY_SIZE;
    if (pos > buf_len || (buf_len - pos) < EFI_ESRT_ENTRY_SIZE) {
        return EFI_CAP_ERR_SIZE;
    }
    return efi_esrt_entry_decode(buf + pos, EFI_ESRT_ENTRY_SIZE, out_fw_class, out_fields);
}

WASM_EXPORT int32_t efi_esrt_table_find_class(
    const uint8_t *buf,
    uint32_t buf_len,
    const uint8_t *fw_class
) {
    uint32_t count;
    uint32_t i;
    if (buf == NULL || fw_class == NULL) {
        return EFI_CAP_ERR_NULL;
    }
    if (buf_len < EFI_ESRT_HDR_SIZE) {
        return EFI_CAP_ERR_SIZE;
    }
    count = rd_le32(buf + 0);
    for (i = 0; i < count; i++) {
        uint32_t pos = EFI_ESRT_HDR_SIZE + i * EFI_ESRT_ENTRY_SIZE;
        if (pos > buf_len || (buf_len - pos) < EFI_ESRT_ENTRY_SIZE) {
            return EFI_CAP_ERR_SIZE;
        }
        if (cap_equal_bytes(buf + pos, fw_class, EFI_GUID_SIZE)) {
            return (int32_t)i;
        }
    }
    return EFI_CAP_ERR_NOT_FOUND;
}

WASM_EXPORT int32_t efi_esrt_can_update_version(
    uint32_t new_version,
    uint32_t lowest_supported_version
) {
    return new_version >= lowest_supported_version ? 1 : 0;
}
