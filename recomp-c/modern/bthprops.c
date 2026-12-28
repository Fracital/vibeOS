/*
 * Modern Windows bthprops.cpl / bluetoothapis.dll core routines ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Bluetooth SDK contracts:
 *       bluetoothapis.h (BluetoothAddressToString, BluetoothFindFirstRadio,
 *                        BluetoothFindNextRadio, BluetoothFindRadioClose,
 *                        BluetoothFindFirstDevice, BluetoothFindNextDevice,
 *                        BluetoothFindDeviceClose, BluetoothGetRadioInfo,
 *                        BluetoothGetDeviceInfo, BluetoothRemoveDevice,
 *                        BluetoothIsConnectable, BluetoothIsDiscoverable,
 *                        BluetoothIsVersionAvailable,
 *                        BluetoothSdpGetElementData,
 *                        BthpTranspose16Bits, BthpTranspose32Bits)
 *       bthsdpdef.h     (SDP_TYPE, SDP_SPECIFICTYPE, SDP_ELEMENT_DATA)
 *       bthdef.h        (BTH_ADDR, COD_* masks and shifts,
 *                        GET_COD_FORMAT/MINOR/MAJOR/SERVICE,
 *                        Bluetooth Base UUID)
 *   - Bluetooth Core Specification v5.x:
 *       Vol 3, Part B, Section 2.5.1 (UUID-16 / UUID-32 -> UUID-128 expansion)
 *       Vol 3, Part B, Section 3     (Data Element type/size descriptors)
 *       Vol 3, Part B, Section 4     (SDP PDU header format and IDs)
 *   - Bluetooth Assigned Numbers (Class of Device major/minor/service fields,
 *     common 16-bit protocol/service/GATT UUID names)
 *   - Repo catalog reference:
 *       src/nt/x86hle/win32ApiCatalog.ts (bluetoothapis)
 *
 * Zero imports, static pools, honest empty/unavailable radio/device state,
 * no fake devices or mocks, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 / Bluetooth types (wasm32 ILP32 ABI) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef uint32_t BOOL;
typedef uint16_t USHORT;
typedef int32_t  LONG;
typedef uint64_t BTH_ADDR;

#define BTH_TRUE  1u
#define BTH_FALSE 0u

/* ---- Win32 error codes ---- */

#define ERROR_SUCCESS              0u
#define ERROR_INVALID_HANDLE       6u
#define ERROR_INSUFFICIENT_BUFFER  122u
#define ERROR_INVALID_PARAMETER    87u
#define ERROR_MORE_DATA            234u
#define ERROR_NO_MORE_ITEMS        259u
#define ERROR_INVALID_DATA         13u
#define ERROR_NOT_FOUND            1168u
#define ERROR_DEVICE_NOT_CONNECTED 1167u
#define ERROR_OUTOFMEMORY          14u

/* ---- Class of Device (CoD) bitfield constants (bthdef.h) ---- */

#define COD_FORMAT_BIT_OFFSET   0u
#define COD_MINOR_BIT_OFFSET    2u
#define COD_MAJOR_BIT_OFFSET    8u
#define COD_SERVICE_BIT_OFFSET  13u

#define COD_FORMAT_MASK         0x000003u
#define COD_MINOR_MASK          0x0000FCu
#define COD_MAJOR_MASK          0x001F00u
#define COD_SERVICE_MASK        0xFFE000u

#define COD_VERSION             0x0u

/* Major device classes (bits 12..8 shifted right by 8) */
#define COD_MAJOR_MISCELLANEOUS 0x00u
#define COD_MAJOR_COMPUTER      0x01u
#define COD_MAJOR_PHONE         0x02u
#define COD_MAJOR_LAN_ACCESS    0x03u
#define COD_MAJOR_AUDIO         0x04u
#define COD_MAJOR_PERIPHERAL    0x05u
#define COD_MAJOR_IMAGING       0x06u
#define COD_MAJOR_WEARABLE      0x07u
#define COD_MAJOR_TOY           0x08u
#define COD_MAJOR_HEALTH        0x09u
#define COD_MAJOR_UNCLASSIFIED  0x1Fu

/* Service class bits (11-bit value after shifting right by 13) */
#define COD_SVC_LIMITED_BIT         0x0001u /* bit 13 */
#define COD_SVC_POSITIONING_BIT     0x0008u /* bit 16 */
#define COD_SVC_NETWORKING_BIT      0x0010u /* bit 17 */
#define COD_SVC_RENDERING_BIT       0x0020u /* bit 18 */
#define COD_SVC_CAPTURING_BIT       0x0040u /* bit 19 */
#define COD_SVC_OBJECT_TRANSFER_BIT 0x0080u /* bit 20 */
#define COD_SVC_AUDIO_BIT           0x0100u /* bit 21 */
#define COD_SVC_TELEPHONY_BIT       0x0200u /* bit 22 */
#define COD_SVC_INFORMATION_BIT     0x0400u /* bit 23 */

/* ---- SDP Data Element types (bthsdpdef.h / Core Spec Vol 3 Part B 3.2) ---- */

#define SDP_TYPE_NIL         0u
#define SDP_TYPE_UINT        1u
#define SDP_TYPE_INT         2u
#define SDP_TYPE_UUID        3u
#define SDP_TYPE_STRING      4u
#define SDP_TYPE_BOOLEAN     5u
#define SDP_TYPE_SEQUENCE    6u
#define SDP_TYPE_ALTERNATIVE 7u
#define SDP_TYPE_URL         8u

/* SDP PDU IDs (Core Spec Vol 3 Part B 4.2) */
#define SDP_PDU_ERROR_RESPONSE                  0x01u
#define SDP_PDU_SERVICE_SEARCH_REQUEST          0x02u
#define SDP_PDU_SERVICE_SEARCH_RESPONSE         0x03u
#define SDP_PDU_SERVICE_ATTRIBUTE_REQUEST       0x04u
#define SDP_PDU_SERVICE_ATTRIBUTE_RESPONSE      0x05u
#define SDP_PDU_SERVICE_SEARCH_ATTR_REQUEST     0x06u
#define SDP_PDU_SERVICE_SEARCH_ATTR_RESPONSE    0x07u

#define SDP_PDU_HEADER_LEN 5u
#define SDP_MAX_DEPTH      16u

/* ---- Bluetooth Base UUID: 00000000-0000-1000-8000-00805F9B34FB ---- */

/* Big-endian wire representation */
INTERNAL const uint8_t BT_BASE_UUID_BE[16] = {
    0x00, 0x00, 0x00, 0x00,
    0x00, 0x00,
    0x10, 0x00,
    0x80, 0x00,
    0x00, 0x80, 0x5F, 0x9B, 0x34, 0xFB
};

/* Win32 GUID layout (Data1 LE32, Data2 LE16, Data3 LE16, Data4[8] raw) */
INTERNAL const uint8_t BT_BASE_UUID_GUID[16] = {
    0x00, 0x00, 0x00, 0x00,
    0x00, 0x00,
    0x00, 0x10,
    0x80, 0x00,
    0x00, 0x80, 0x5F, 0x9B, 0x34, 0xFB
};

/* ---- Static pools (zero imports, no heap) ---- */

#define BTH_SCRATCH_SIZE     4096u
#define BTH_MAX_RADIOS       4u
#define BTH_MAX_DEVICES      32u
#define BTH_MAX_FIND_HANDLES 16u

typedef struct {
    uint8_t  in_use;
    uint8_t  connectable;
    uint8_t  discoverable;
    uint8_t  reserved;
    uint8_t  addr_be[6];
    uint8_t  pad[2];
    uint32_t class_of_device;
} BthRadioSlot;

typedef struct {
    uint8_t  in_use;
    uint8_t  connected;
    uint8_t  remembered;
    uint8_t  authenticated;
    uint8_t  addr_be[6];
    uint8_t  pad[2];
    uint32_t class_of_device;
} BthDeviceSlot;

typedef struct {
    uint8_t  in_use;
    uint8_t  kind; /* 1 = radio, 2 = device */
    uint16_t cursor;
} BthFindHandle;

INTERNAL uint8_t       g_scratch[BTH_SCRATCH_SIZE];
INTERNAL BthRadioSlot  g_radios[BTH_MAX_RADIOS];
INTERNAL BthDeviceSlot g_devices[BTH_MAX_DEVICES];
INTERNAL BthFindHandle g_find_handles[BTH_MAX_FIND_HANDLES];
INTERNAL DWORD         g_last_error = ERROR_SUCCESS;

/* ---- Freestanding memory/string helpers ---- */

INTERNAL void bth_zero(void *ptr, uint32_t n) {
    uint8_t *p = (uint8_t *)ptr;
    for (uint32_t i = 0; i < n; i++) {
        p[i] = 0;
    }
}

INTERNAL uint32_t bth_cstr_len(const char *s) {
    uint32_t n = 0;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL uint32_t bth_copy_cstr(const char *src, uint8_t *out, uint32_t out_cap) {
    uint32_t len = bth_cstr_len(src);
    if (out == NULL || out_cap == 0u) {
        return 0u;
    }
    uint32_t n = len;
    if (n >= out_cap) {
        n = out_cap - 1u;
    }
    for (uint32_t i = 0; i < n; i++) {
        out[i] = (uint8_t)src[i];
    }
    out[n] = 0;
    return n;
}

INTERNAL uint32_t bth_append_cstr(uint8_t *out, uint32_t out_cap, uint32_t pos, const char *src) {
    if (out == NULL || out_cap == 0u || pos >= out_cap - 1u) {
        return pos;
    }
    for (uint32_t i = 0; src[i] != '\0' && pos < out_cap - 1u; i++) {
        out[pos++] = (uint8_t)src[i];
    }
    out[pos] = 0;
    return pos;
}

INTERNAL uint8_t bth_hex_digit(uint8_t v, uint8_t upper) {
    v &= 0x0Fu;
    if (v < 10u) {
        return (uint8_t)('0' + v);
    }
    return (uint8_t)((upper ? 'A' : 'a') + (v - 10u));
}

INTERNAL int32_t bth_parse_hex_nibble(uint8_t ch) {
    if (ch >= '0' && ch <= '9') {
        return (int32_t)(ch - '0');
    }
    if (ch >= 'A' && ch <= 'F') {
        return (int32_t)(ch - 'A' + 10);
    }
    if (ch >= 'a' && ch <= 'f') {
        return (int32_t)(ch - 'a' + 10);
    }
    return -1;
}

INTERNAL uint16_t bth_read_be16(const uint8_t *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

INTERNAL uint32_t bth_read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           ((uint32_t)p[3]);
}

INTERNAL void bth_write_le16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

INTERNAL void bth_write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

INTERNAL void bth_write_be16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

INTERNAL void bth_write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

INTERNAL uint32_t bth_read_le32(const uint8_t *p) {
    return ((uint32_t)p[0])       |
           ((uint32_t)p[1] << 8)  |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

INTERNAL uint16_t bth_read_le16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

INTERNAL void bth_u64_to_be6(uint64_t addr, uint8_t out6[6]) {
    /* BLUETOOTH_ADDRESS stores rgBytes[0] as LSB and rgBytes[5] as MSB. */
    out6[0] = (uint8_t)((addr >> 40) & 0xFFu);
    out6[1] = (uint8_t)((addr >> 32) & 0xFFu);
    out6[2] = (uint8_t)((addr >> 24) & 0xFFu);
    out6[3] = (uint8_t)((addr >> 16) & 0xFFu);
    out6[4] = (uint8_t)((addr >> 8) & 0xFFu);
    out6[5] = (uint8_t)(addr & 0xFFu);
}

INTERNAL uint64_t bth_be6_to_u64(const uint8_t in6[6]) {
    return ((uint64_t)in6[0] << 40) |
           ((uint64_t)in6[1] << 32) |
           ((uint64_t)in6[2] << 24) |
           ((uint64_t)in6[3] << 16) |
           ((uint64_t)in6[4] << 8)  |
           ((uint64_t)in6[5]);
}

/* ---- Arena / reset / state exports ---- */

WASM_EXPORT void bth_reset(void) {
    bth_zero(g_scratch, sizeof(g_scratch));
    bth_zero(g_radios, sizeof(g_radios));
    bth_zero(g_devices, sizeof(g_devices));
    bth_zero(g_find_handles, sizeof(g_find_handles));
    g_last_error = ERROR_SUCCESS;
}

WASM_EXPORT uint8_t *bth_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t bth_scratch_size(void) {
    return BTH_SCRATCH_SIZE;
}

WASM_EXPORT DWORD bth_get_last_error(void) {
    return g_last_error;
}

/* ---- Byte-swap exports matching bluetoothapis.dll ---- */

WASM_EXPORT uint16_t BthpTranspose16Bits(uint16_t val) {
    return (uint16_t)((val >> 8) | (val << 8));
}

WASM_EXPORT uint32_t BthpTranspose32Bits(uint32_t val) {
    return ((val & 0x000000FFu) << 24) |
           ((val & 0x0000FF00u) << 8)  |
           ((val & 0x00FF0000u) >> 8)  |
           ((val & 0xFF000000u) >> 24);
}

/* ---- BD_ADDR (48-bit Bluetooth Address) parse/format/validate ---- */

WASM_EXPORT uint32_t bth_bdaddr_format_bytes_opt(
    const uint8_t *addr6,
    uint8_t *out,
    uint32_t out_cap,
    BYTE sep,
    BYTE uppercase
) {
    if (addr6 == NULL || out == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    uint32_t need = (sep != 0u) ? 17u : 12u;
    if (out_cap < need + 1u) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }
    uint32_t pos = 0;
    for (uint32_t i = 0; i < 6u; i++) {
        if (sep != 0u && i > 0u) {
            out[pos++] = sep;
        }
        out[pos++] = bth_hex_digit((uint8_t)(addr6[i] >> 4), uppercase);
        out[pos++] = bth_hex_digit(addr6[i], uppercase);
    }
    out[pos] = 0;
    g_last_error = ERROR_SUCCESS;
    return pos;
}

WASM_EXPORT uint32_t bth_bdaddr_format_bytes(
    const uint8_t *addr6,
    uint8_t *out,
    uint32_t out_cap
) {
    return bth_bdaddr_format_bytes_opt(addr6, out, out_cap, (BYTE)':', 1u);
}

WASM_EXPORT uint32_t bth_bdaddr_format_u64(
    uint64_t addr,
    uint8_t *out,
    uint32_t out_cap
) {
    uint8_t be6[6];
    bth_u64_to_be6(addr, be6);
    return bth_bdaddr_format_bytes_opt(be6, out, out_cap, (BYTE)':', 1u);
}

/* Win32 BluetoothAddressToString: formats BTH_ADDR as UTF-16 "XX:XX:XX:XX:XX:XX". */
WASM_EXPORT DWORD BluetoothAddressToString(
    uint64_t addr,
    WCHAR *out_w,
    uint32_t out_cch
) {
    if (out_w == NULL || out_cch == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (out_cch < 18u) {
        g_last_error = ERROR_MORE_DATA;
        return ERROR_MORE_DATA;
    }
    uint8_t be6[6];
    bth_u64_to_be6(addr, be6);
    uint32_t pos = 0;
    for (uint32_t i = 0; i < 6u; i++) {
        if (i > 0u) {
            out_w[pos++] = (WCHAR)':';
        }
        out_w[pos++] = (WCHAR)bth_hex_digit((uint8_t)(be6[i] >> 4), 1u);
        out_w[pos++] = (WCHAR)bth_hex_digit(be6[i], 1u);
    }
    out_w[pos] = 0;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/*
 * Parse BD_ADDR ASCII string in one of:
 *   "XX:XX:XX:XX:XX:XX" (len 17)
 *   "XX-XX-XX-XX-XX-XX" (len 17)
 *   "XXXXXXXXXXXX"      (len 12)
 * Writes 6 bytes MSB-first into out6. Returns 1 on success, 0 on failure.
 */
WASM_EXPORT BOOL bth_bdaddr_parse_a(
    const uint8_t *str,
    uint32_t len,
    uint8_t *out6
) {
    if (str == NULL || out6 == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return BTH_FALSE;
    }
    uint8_t sep = 0;
    if (len == 17u) {
        sep = str[2];
        if (sep != ':' && sep != '-') {
            g_last_error = ERROR_INVALID_DATA;
            return BTH_FALSE;
        }
    } else if (len != 12u) {
        g_last_error = ERROR_INVALID_DATA;
        return BTH_FALSE;
    }

    uint32_t pos = 0;
    uint8_t tmp[6];
    for (uint32_t i = 0; i < 6u; i++) {
        if (sep != 0u && i > 0u) {
            if (str[pos] != sep) {
                g_last_error = ERROR_INVALID_DATA;
                return BTH_FALSE;
            }
            pos++;
        }
        int32_t hi = bth_parse_hex_nibble(str[pos++]);
        int32_t lo = bth_parse_hex_nibble(str[pos++]);
        if (hi < 0 || lo < 0) {
            g_last_error = ERROR_INVALID_DATA;
            return BTH_FALSE;
        }
        tmp[i] = (uint8_t)((hi << 4) | lo);
    }

    for (uint32_t i = 0; i < 6u; i++) {
        out6[i] = tmp[i];
    }
    g_last_error = ERROR_SUCCESS;
    return BTH_TRUE;
}

WASM_EXPORT BOOL bth_bdaddr_parse_u64(
    const uint8_t *str,
    uint32_t len,
    uint64_t *out_addr
) {
    if (out_addr == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return BTH_FALSE;
    }
    uint8_t be6[6];
    if (!bth_bdaddr_parse_a(str, len, be6)) {
        return BTH_FALSE;
    }
    *out_addr = bth_be6_to_u64(be6);
    return BTH_TRUE;
}

WASM_EXPORT BOOL bth_bdaddr_is_zero(const uint8_t *addr6) {
    if (addr6 == NULL) {
        return BTH_TRUE;
    }
    for (uint32_t i = 0; i < 6u; i++) {
        if (addr6[i] != 0u) {
            return BTH_FALSE;
        }
    }
    return BTH_TRUE;
}

WASM_EXPORT BOOL bth_bdaddr_is_valid(const uint8_t *addr6) {
    if (addr6 == NULL) {
        return BTH_FALSE;
    }
    uint32_t all_zero = 1u;
    uint32_t all_ff = 1u;
    for (uint32_t i = 0; i < 6u; i++) {
        if (addr6[i] != 0x00u) {
            all_zero = 0u;
        }
        if (addr6[i] != 0xFFu) {
            all_ff = 0u;
        }
    }
    return (all_zero || all_ff) ? BTH_FALSE : BTH_TRUE;
}

WASM_EXPORT BOOL bth_bdaddr_equal(const uint8_t *a6, const uint8_t *b6) {
    if (a6 == NULL || b6 == NULL) {
        return BTH_FALSE;
    }
    for (uint32_t i = 0; i < 6u; i++) {
        if (a6[i] != b6[i]) {
            return BTH_FALSE;
        }
    }
    return BTH_TRUE;
}

/*
 * BLE random address top-2-bit classification (Core Spec Vol 6 Part B 1.3.2):
 *   0 = non-resolvable private (0b00)
 *   1 = resolvable private     (0b01)
 *   2 = reserved               (0b10)
 *   3 = static random          (0b11)
 */
WASM_EXPORT uint32_t bth_bdaddr_random_subtype(BYTE first_msb) {
    return (uint32_t)((first_msb >> 6) & 0x03u);
}

/* ---- Class of Device (CoD) 24-bit bitfield decode/encode ---- */

WASM_EXPORT uint32_t bth_cod_format_type(uint32_t cod) {
    return (cod & COD_FORMAT_MASK) >> COD_FORMAT_BIT_OFFSET;
}

WASM_EXPORT uint32_t bth_cod_minor(uint32_t cod) {
    return (cod & COD_MINOR_MASK) >> COD_MINOR_BIT_OFFSET;
}

WASM_EXPORT uint32_t bth_cod_major(uint32_t cod) {
    return (cod & COD_MAJOR_MASK) >> COD_MAJOR_BIT_OFFSET;
}

WASM_EXPORT uint32_t bth_cod_service(uint32_t cod) {
    return (cod & COD_SERVICE_MASK) >> COD_SERVICE_BIT_OFFSET;
}

WASM_EXPORT uint32_t bth_cod_encode(
    BYTE format,
    BYTE minor,
    BYTE major,
    uint32_t service_mask
) {
    return (((uint32_t)format << COD_FORMAT_BIT_OFFSET) & COD_FORMAT_MASK) |
           (((uint32_t)minor  << COD_MINOR_BIT_OFFSET)  & COD_MINOR_MASK)  |
           (((uint32_t)major  << COD_MAJOR_BIT_OFFSET)  & COD_MAJOR_MASK)  |
           ((service_mask     << COD_SERVICE_BIT_OFFSET) & COD_SERVICE_MASK);
}

/* Writes [format, minor, major, service_mask] into out4. */
WASM_EXPORT DWORD bth_cod_decode(uint32_t cod, uint32_t *out4) {
    if (out4 == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    out4[0] = bth_cod_format_type(cod);
    out4[1] = bth_cod_minor(cod);
    out4[2] = bth_cod_major(cod);
    out4[3] = bth_cod_service(cod);
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT BOOL bth_cod_has_service(uint32_t cod, uint32_t service_bit) {
    return (bth_cod_service(cod) & service_bit) ? BTH_TRUE : BTH_FALSE;
}

WASM_EXPORT uint32_t bth_cod_major_name_a(BYTE major, uint8_t *out, uint32_t out_cap) {
    const char *name = "Unknown";
    switch (major & 0x1Fu) {
        case COD_MAJOR_MISCELLANEOUS: name = "Miscellaneous"; break;
        case COD_MAJOR_COMPUTER:      name = "Computer"; break;
        case COD_MAJOR_PHONE:         name = "Phone"; break;
        case COD_MAJOR_LAN_ACCESS:    name = "LAN/Network Access Point"; break;
        case COD_MAJOR_AUDIO:         name = "Audio/Video"; break;
        case COD_MAJOR_PERIPHERAL:    name = "Peripheral"; break;
        case COD_MAJOR_IMAGING:       name = "Imaging"; break;
        case COD_MAJOR_WEARABLE:      name = "Wearable"; break;
        case COD_MAJOR_TOY:           name = "Toy"; break;
        case COD_MAJOR_HEALTH:        name = "Health"; break;
        case COD_MAJOR_UNCLASSIFIED:  name = "Uncategorized"; break;
        default:                      name = "Reserved"; break;
    }
    return bth_copy_cstr(name, out, out_cap);
}

WASM_EXPORT uint32_t bth_cod_minor_name_a(
    BYTE major,
    BYTE minor,
    uint8_t *out,
    uint32_t out_cap
) {
    const char *name = "Uncategorized";
    uint32_t m = minor & 0x3Fu;
    switch (major & 0x1Fu) {
        case COD_MAJOR_COMPUTER:
            switch (m) {
                case 0: name = "Uncategorized"; break;
                case 1: name = "Desktop Workstation"; break;
                case 2: name = "Server-class Computer"; break;
                case 3: name = "Laptop"; break;
                case 4: name = "Handheld PC/PDA"; break;
                case 5: name = "Palm-size PC/PDA"; break;
                case 6: name = "Wearable Computer"; break;
                case 7: name = "Tablet"; break;
                default: name = "Reserved"; break;
            }
            break;
        case COD_MAJOR_PHONE:
            switch (m) {
                case 0: name = "Uncategorized"; break;
                case 1: name = "Cellular"; break;
                case 2: name = "Cordless"; break;
                case 3: name = "Smartphone"; break;
                case 4: name = "Wired Modem/Voice Gateway"; break;
                case 5: name = "Common ISDN Access"; break;
                default: name = "Reserved"; break;
            }
            break;
        case COD_MAJOR_AUDIO:
            switch (m) {
                case 0:  name = "Uncategorized"; break;
                case 1:  name = "Wearable Headset"; break;
                case 2:  name = "Hands-free Device"; break;
                case 4:  name = "Microphone"; break;
                case 5:  name = "Loudspeaker"; break;
                case 6:  name = "Headphones"; break;
                case 7:  name = "Portable Audio"; break;
                case 8:  name = "Car Audio"; break;
                case 9:  name = "Set-top Box"; break;
                case 10: name = "HiFi Audio Device"; break;
                case 11: name = "VCR"; break;
                case 12: name = "Video Camera"; break;
                case 13: name = "Camcorder"; break;
                case 14: name = "Video Monitor"; break;
                case 15: name = "Video Display and Loudspeaker"; break;
                case 16: name = "Video Conferencing"; break;
                case 18: name = "Gaming/Toy"; break;
                default: name = "Reserved"; break;
            }
            break;
        case COD_MAJOR_PERIPHERAL: {
            uint32_t hi = (m >> 4) & 0x03u;
            uint32_t lo = m & 0x0Fu;
            if (hi == 1u) {
                name = "Keyboard";
            } else if (hi == 2u) {
                name = "Pointing Device";
            } else if (hi == 3u) {
                name = "Combo Keyboard/Pointing";
            } else {
                switch (lo) {
                    case 0: name = "Uncategorized"; break;
                    case 1: name = "Joystick"; break;
                    case 2: name = "Gamepad"; break;
                    case 3: name = "Remote Control"; break;
                    case 4: name = "Sensing Device"; break;
                    case 5: name = "Digitizer Tablet"; break;
                    case 6: name = "Card Reader"; break;
                    case 7: name = "Digital Pen"; break;
                    case 8: name = "Handheld Scanner"; break;
                    case 9: name = "Handheld Gestural Input"; break;
                    default: name = "Reserved"; break;
                }
            }
            break;
        }
        case COD_MAJOR_WEARABLE:
            switch (m) {
                case 1: name = "Wristwatch"; break;
                case 2: name = "Pager"; break;
                case 3: name = "Jacket"; break;
                case 4: name = "Helmet"; break;
                case 5: name = "Glasses"; break;
                default: name = "Uncategorized"; break;
            }
            break;
        case COD_MAJOR_TOY:
            switch (m) {
                case 1: name = "Robot"; break;
                case 2: name = "Vehicle"; break;
                case 3: name = "Doll/Action Figure"; break;
                case 4: name = "Controller"; break;
                case 5: name = "Game"; break;
                default: name = "Uncategorized"; break;
            }
            break;
        case COD_MAJOR_HEALTH:
            switch (m) {
                case 0:  name = "Undefined"; break;
                case 1:  name = "Blood Pressure Monitor"; break;
                case 2:  name = "Thermometer"; break;
                case 3:  name = "Weighing Scale"; break;
                case 4:  name = "Glucose Meter"; break;
                case 5:  name = "Pulse Oximeter"; break;
                case 6:  name = "Heart/Pulse Rate Monitor"; break;
                case 7:  name = "Health Data Display"; break;
                case 8:  name = "Step Counter"; break;
                case 9:  name = "Body Composition Analyzer"; break;
                case 10: name = "Peak Flow Monitor"; break;
                case 11: name = "Medication Monitor"; break;
                case 12: name = "Knee Prosthesis"; break;
                case 13: name = "Ankle Prosthesis"; break;
                case 14: name = "Generic Health Manager"; break;
                case 15: name = "Personal Mobility Device"; break;
                default: name = "Reserved"; break;
            }
            break;
        default:
            name = "Uncategorized";
            break;
    }
    return bth_copy_cstr(name, out, out_cap);
}

WASM_EXPORT uint32_t bth_cod_service_names_a(
    uint32_t service_mask,
    uint8_t *out,
    uint32_t out_cap
) {
    static const struct {
        uint32_t bit;
        const char *name;
    } k_services[] = {
        { COD_SVC_LIMITED_BIT,         "Limited Discoverable" },
        { COD_SVC_POSITIONING_BIT,     "Positioning" },
        { COD_SVC_NETWORKING_BIT,      "Networking" },
        { COD_SVC_RENDERING_BIT,       "Rendering" },
        { COD_SVC_CAPTURING_BIT,       "Capturing" },
        { COD_SVC_OBJECT_TRANSFER_BIT, "Object Transfer" },
        { COD_SVC_AUDIO_BIT,           "Audio" },
        { COD_SVC_TELEPHONY_BIT,       "Telephony" },
        { COD_SVC_INFORMATION_BIT,     "Information" }
    };

    if (out == NULL || out_cap == 0u) {
        return 0u;
    }
    out[0] = 0;
    uint32_t pos = 0;
    uint32_t count = (uint32_t)(sizeof(k_services) / sizeof(k_services[0]));
    for (uint32_t i = 0; i < count; i++) {
        if ((service_mask & k_services[i].bit) != 0u) {
            if (pos > 0u) {
                pos = bth_append_cstr(out, out_cap, pos, ", ");
            }
            pos = bth_append_cstr(out, out_cap, pos, k_services[i].name);
        }
    }
    return pos;
}

/* ---- UUID-16 / UUID-32 -> UUID-128 expansion & compression ---- */

WASM_EXPORT void bth_get_base_uuid_guid(uint8_t *out16) {
    if (out16 == NULL) {
        return;
    }
    for (uint32_t i = 0; i < 16u; i++) {
        out16[i] = BT_BASE_UUID_GUID[i];
    }
}

WASM_EXPORT void bth_get_base_uuid_be(uint8_t *out16) {
    if (out16 == NULL) {
        return;
    }
    for (uint32_t i = 0; i < 16u; i++) {
        out16[i] = BT_BASE_UUID_BE[i];
    }
}

WASM_EXPORT void bth_uuid32_to_guid(uint32_t uuid32, uint8_t *out16) {
    if (out16 == NULL) {
        return;
    }
    for (uint32_t i = 0; i < 16u; i++) {
        out16[i] = BT_BASE_UUID_GUID[i];
    }
    bth_write_le32(out16, uuid32);
}

WASM_EXPORT void bth_uuid16_to_guid(uint16_t uuid16, uint8_t *out16) {
    bth_uuid32_to_guid((uint32_t)uuid16, out16);
}

WASM_EXPORT void bth_uuid32_to_be128(uint32_t uuid32, uint8_t *out16) {
    if (out16 == NULL) {
        return;
    }
    for (uint32_t i = 0; i < 16u; i++) {
        out16[i] = BT_BASE_UUID_BE[i];
    }
    bth_write_be32(out16, uuid32);
}

WASM_EXPORT void bth_uuid16_to_be128(uint16_t uuid16, uint8_t *out16) {
    bth_uuid32_to_be128((uint32_t)uuid16, out16);
}

WASM_EXPORT BOOL bth_guid_is_bt_base(const uint8_t *guid16) {
    if (guid16 == NULL) {
        return BTH_FALSE;
    }
    for (uint32_t i = 4u; i < 16u; i++) {
        if (guid16[i] != BT_BASE_UUID_GUID[i]) {
            return BTH_FALSE;
        }
    }
    return BTH_TRUE;
}

WASM_EXPORT BOOL bth_be128_is_bt_base(const uint8_t *be16) {
    if (be16 == NULL) {
        return BTH_FALSE;
    }
    for (uint32_t i = 4u; i < 16u; i++) {
        if (be16[i] != BT_BASE_UUID_BE[i]) {
            return BTH_FALSE;
        }
    }
    return BTH_TRUE;
}

WASM_EXPORT BOOL bth_guid_to_uuid32(const uint8_t *guid16, uint32_t *out_u32) {
    if (guid16 == NULL || out_u32 == NULL || !bth_guid_is_bt_base(guid16)) {
        return BTH_FALSE;
    }
    *out_u32 = bth_read_le32(guid16);
    return BTH_TRUE;
}

WASM_EXPORT BOOL bth_guid_to_uuid16(const uint8_t *guid16, uint16_t *out_u16) {
    uint32_t u32 = 0;
    if (out_u16 == NULL || !bth_guid_to_uuid32(guid16, &u32)) {
        return BTH_FALSE;
    }
    if (u32 > 0xFFFFu) {
        return BTH_FALSE;
    }
    *out_u16 = (uint16_t)u32;
    return BTH_TRUE;
}

INTERNAL uint32_t bth_fmt_hex_bytes(
    const uint8_t *src,
    uint32_t count,
    uint8_t *out,
    uint32_t pos,
    BYTE upper
) {
    for (uint32_t i = 0; i < count; i++) {
        out[pos++] = bth_hex_digit((uint8_t)(src[i] >> 4), upper);
        out[pos++] = bth_hex_digit(src[i], upper);
    }
    return pos;
}

/* Format big-endian 128-bit UUID as "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx". */
WASM_EXPORT uint32_t bth_be128_format_a(
    const uint8_t *be16,
    uint8_t *out,
    uint32_t out_cap,
    BYTE uppercase
) {
    if (be16 == NULL || out == NULL || out_cap < 37u) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }
    uint32_t pos = 0;
    pos = bth_fmt_hex_bytes(be16 + 0, 4u, out, pos, uppercase);
    out[pos++] = '-';
    pos = bth_fmt_hex_bytes(be16 + 4, 2u, out, pos, uppercase);
    out[pos++] = '-';
    pos = bth_fmt_hex_bytes(be16 + 6, 2u, out, pos, uppercase);
    out[pos++] = '-';
    pos = bth_fmt_hex_bytes(be16 + 8, 2u, out, pos, uppercase);
    out[pos++] = '-';
    pos = bth_fmt_hex_bytes(be16 + 10, 6u, out, pos, uppercase);
    out[pos] = 0;
    g_last_error = ERROR_SUCCESS;
    return pos;
}

/* Format Win32 GUID as "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx". */
WASM_EXPORT uint32_t bth_guid_format_a(
    const uint8_t *guid16,
    uint8_t *out,
    uint32_t out_cap,
    BYTE uppercase
) {
    if (guid16 == NULL || out == NULL || out_cap < 37u) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }
    uint8_t be16[16];
    bth_write_be32(be16 + 0, bth_read_le32(guid16 + 0));
    bth_write_be16(be16 + 4, bth_read_le16(guid16 + 4));
    bth_write_be16(be16 + 6, bth_read_le16(guid16 + 6));
    for (uint32_t i = 8u; i < 16u; i++) {
        be16[i] = guid16[i];
    }
    return bth_be128_format_a(be16, out, out_cap, uppercase);
}

WASM_EXPORT BOOL bth_uuid_parse_guid(
    const uint8_t *str,
    uint32_t len,
    uint8_t *out16
) {
    if (str == NULL || out16 == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return BTH_FALSE;
    }
    uint32_t off = 0;
    if (len == 38u && str[0] == '{' && str[37] == '}') {
        off = 1u;
        len = 36u;
    }
    if (len != 36u) {
        g_last_error = ERROR_INVALID_DATA;
        return BTH_FALSE;
    }
    const uint8_t *s = str + off;
    if (s[8] != '-' || s[13] != '-' || s[18] != '-' || s[23] != '-') {
        g_last_error = ERROR_INVALID_DATA;
        return BTH_FALSE;
    }
    uint8_t be16[16];
    uint32_t bi = 0;
    for (uint32_t i = 0; i < 36u; i++) {
        if (i == 8u || i == 13u || i == 18u || i == 23u) {
            continue;
        }
        int32_t hi = bth_parse_hex_nibble(s[i]);
        int32_t lo = bth_parse_hex_nibble(s[i + 1u]);
        if (hi < 0 || lo < 0) {
            g_last_error = ERROR_INVALID_DATA;
            return BTH_FALSE;
        }
        be16[bi++] = (uint8_t)((hi << 4) | lo);
        i++;
    }
    bth_write_le32(out16 + 0, bth_read_be32(be16 + 0));
    bth_write_le16(out16 + 4, bth_read_be16(be16 + 4));
    bth_write_le16(out16 + 6, bth_read_be16(be16 + 6));
    for (uint32_t i = 8u; i < 16u; i++) {
        out16[i] = be16[i];
    }
    g_last_error = ERROR_SUCCESS;
    return BTH_TRUE;
}

WASM_EXPORT uint32_t bth_uuid16_name_a(uint16_t uuid16, uint8_t *out, uint32_t out_cap) {
    const char *name = NULL;
    switch (uuid16) {
        /* Protocols */
        case 0x0001u: name = "SDP"; break;
        case 0x0003u: name = "RFCOMM"; break;
        case 0x0007u: name = "ATT"; break;
        case 0x0008u: name = "OBEX"; break;
        case 0x000Fu: name = "BNEP"; break;
        case 0x0017u: name = "AVCTP"; break;
        case 0x0019u: name = "AVDTP"; break;
        case 0x0100u: name = "L2CAP"; break;
        /* Service classes / Profiles */
        case 0x1000u: name = "ServiceDiscoveryServer"; break;
        case 0x1002u: name = "PublicBrowseRoot"; break;
        case 0x1101u: name = "SerialPort"; break;
        case 0x1105u: name = "OBEXObjectPush"; break;
        case 0x1106u: name = "OBEXFileTransfer"; break;
        case 0x1108u: name = "Headset"; break;
        case 0x110Au: name = "AudioSource"; break;
        case 0x110Bu: name = "AudioSink"; break;
        case 0x110Cu: name = "AVRemoteControlTarget"; break;
        case 0x110Du: name = "AdvancedAudioDistribution"; break;
        case 0x110Eu: name = "AVRemoteControl"; break;
        case 0x1115u: name = "PANU"; break;
        case 0x1116u: name = "NAP"; break;
        case 0x111Eu: name = "Handsfree"; break;
        case 0x111Fu: name = "HandsfreeAudioGateway"; break;
        case 0x1124u: name = "HumanInterfaceDevice"; break;
        case 0x112Fu: name = "PhonebookAccessPSE"; break;
        case 0x1200u: name = "PnPInformation"; break;
        /* GATT Services */
        case 0x1800u: name = "GenericAccess"; break;
        case 0x1801u: name = "GenericAttribute"; break;
        case 0x180Au: name = "DeviceInformation"; break;
        case 0x180Du: name = "HeartRate"; break;
        case 0x180Fu: name = "BatteryService"; break;
        case 0x1812u: name = "HumanInterfaceDeviceGATT"; break;
        default:      name = "Unknown"; break;
    }
    return bth_copy_cstr(name, out, out_cap);
}

/* ---- SDP PDU header parser/builder ---- */

WASM_EXPORT BOOL bth_sdp_pdu_is_valid_id(BYTE pdu_id) {
    return (pdu_id >= SDP_PDU_ERROR_RESPONSE &&
            pdu_id <= SDP_PDU_SERVICE_SEARCH_ATTR_RESPONSE) ? BTH_TRUE : BTH_FALSE;
}

/*
 * Parse 5-byte big-endian SDP PDU header.
 * out_hdr4 receives [pdu_id, transaction_id, param_len, payload_complete].
 */
WASM_EXPORT DWORD bth_sdp_parse_pdu_header(
    const uint8_t *buf,
    uint32_t len,
    uint32_t *out_hdr4
) {
    if (buf == NULL || out_hdr4 == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (len < SDP_PDU_HEADER_LEN) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    uint8_t pdu_id = buf[0];
    uint16_t tx_id = bth_read_be16(buf + 1);
    uint16_t param_len = bth_read_be16(buf + 3);
    if (!bth_sdp_pdu_is_valid_id(pdu_id)) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    uint32_t complete = ((uint32_t)SDP_PDU_HEADER_LEN + (uint32_t)param_len <= len) ? 1u : 0u;
    out_hdr4[0] = pdu_id;
    out_hdr4[1] = tx_id;
    out_hdr4[2] = param_len;
    out_hdr4[3] = complete;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD bth_sdp_build_pdu_header(
    BYTE pdu_id,
    uint16_t tx_id,
    uint16_t param_len,
    uint8_t *out,
    uint32_t out_cap
) {
    if (out == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (!bth_sdp_pdu_is_valid_id(pdu_id)) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    if (out_cap < SDP_PDU_HEADER_LEN) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    out[0] = pdu_id;
    bth_write_be16(out + 1, tx_id);
    bth_write_be16(out + 3, param_len);
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* ---- SDP Data Element (DE) TLV parser / walker ---- */

/*
 * Parse a single SDP Data Element header at buf[offset..len).
 * out_info5 receives [de_type, size_desc, data_offset, data_len, next_offset].
 */
WASM_EXPORT DWORD bth_sdp_de_parse(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    uint32_t *out_info5
) {
    if (buf == NULL || out_info5 == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (offset >= len) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }

    uint8_t hdr = buf[offset];
    uint32_t de_type = (uint32_t)((hdr >> 3) & 0x1Fu);
    uint32_t size_desc = (uint32_t)(hdr & 0x07u);
    uint32_t data_off = offset + 1u;
    uint32_t data_len = 0u;

    if (de_type > SDP_TYPE_URL) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }

    if (de_type == SDP_TYPE_NIL) {
        if (size_desc != 0u) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        data_len = 0u;
    } else {
        switch (size_desc) {
            case 0u: data_len = 1u; break;
            case 1u: data_len = 2u; break;
            case 2u: data_len = 4u; break;
            case 3u: data_len = 8u; break;
            case 4u: data_len = 16u; break;
            case 5u:
                if (data_off >= len) {
                    g_last_error = ERROR_INVALID_DATA;
                    return ERROR_INVALID_DATA;
                }
                data_len = (uint32_t)buf[data_off];
                data_off += 1u;
                break;
            case 6u:
                if (len - data_off < 2u) {
                    g_last_error = ERROR_INVALID_DATA;
                    return ERROR_INVALID_DATA;
                }
                data_len = (uint32_t)bth_read_be16(buf + data_off);
                data_off += 2u;
                break;
            case 7u:
                if (len - data_off < 4u) {
                    g_last_error = ERROR_INVALID_DATA;
                    return ERROR_INVALID_DATA;
                }
                data_len = bth_read_be32(buf + data_off);
                data_off += 4u;
                break;
            default:
                g_last_error = ERROR_INVALID_DATA;
                return ERROR_INVALID_DATA;
        }
    }

    if (data_off > len || data_len > len - data_off) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }

    /* Validate fixed-size type constraints from Core Spec Vol 3 Part B 3.2. */
    if (de_type == SDP_TYPE_BOOLEAN && data_len != 1u) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    if (de_type == SDP_TYPE_UUID &&
        data_len != 2u && data_len != 4u && data_len != 16u) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }

    out_info5[0] = de_type;
    out_info5[1] = size_desc;
    out_info5[2] = data_off;
    out_info5[3] = data_len;
    out_info5[4] = data_off + data_len;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD bth_sdp_de_read_uint32(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    uint32_t *out_val
) {
    if (out_val == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    uint32_t info[5];
    DWORD err = bth_sdp_de_parse(buf, len, offset, info);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (info[0] != SDP_TYPE_UINT || (info[3] != 1u && info[3] != 2u && info[3] != 4u)) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    const uint8_t *p = buf + info[2];
    if (info[3] == 1u) {
        *out_val = (uint32_t)p[0];
    } else if (info[3] == 2u) {
        *out_val = (uint32_t)bth_read_be16(p);
    } else {
        *out_val = bth_read_be32(p);
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD bth_sdp_de_read_int32(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    int32_t *out_val
) {
    if (out_val == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    uint32_t info[5];
    DWORD err = bth_sdp_de_parse(buf, len, offset, info);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (info[0] != SDP_TYPE_INT || (info[3] != 1u && info[3] != 2u && info[3] != 4u)) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    const uint8_t *p = buf + info[2];
    if (info[3] == 1u) {
        *out_val = (int32_t)(int8_t)p[0];
    } else if (info[3] == 2u) {
        *out_val = (int32_t)(int16_t)bth_read_be16(p);
    } else {
        *out_val = (int32_t)bth_read_be32(p);
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD bth_sdp_de_read_bool(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    uint32_t *out_val
) {
    if (out_val == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    uint32_t info[5];
    DWORD err = bth_sdp_de_parse(buf, len, offset, info);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (info[0] != SDP_TYPE_BOOLEAN || info[3] != 1u) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    *out_val = (buf[info[2]] != 0u) ? 1u : 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD bth_sdp_de_read_uuid_guid(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    uint8_t *out_guid16
) {
    if (out_guid16 == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    uint32_t info[5];
    DWORD err = bth_sdp_de_parse(buf, len, offset, info);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (info[0] != SDP_TYPE_UUID) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    const uint8_t *p = buf + info[2];
    if (info[3] == 2u) {
        bth_uuid16_to_guid(bth_read_be16(p), out_guid16);
    } else if (info[3] == 4u) {
        bth_uuid32_to_guid(bth_read_be32(p), out_guid16);
    } else if (info[3] == 16u) {
        bth_write_le32(out_guid16 + 0, bth_read_be32(p + 0));
        bth_write_le16(out_guid16 + 4, bth_read_be16(p + 4));
        bth_write_le16(out_guid16 + 6, bth_read_be16(p + 6));
        for (uint32_t i = 8u; i < 16u; i++) {
            out_guid16[i] = p[i];
        }
    } else {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD bth_sdp_de_read_string(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    uint8_t *out,
    uint32_t out_cap,
    uint32_t *out_written
) {
    if (out == NULL || out_written == NULL || out_cap == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    uint32_t info[5];
    DWORD err = bth_sdp_de_parse(buf, len, offset, info);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (info[0] != SDP_TYPE_STRING && info[0] != SDP_TYPE_URL) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    uint32_t n = info[3];
    if (n >= out_cap) {
        n = out_cap - 1u;
    }
    for (uint32_t i = 0; i < n; i++) {
        out[i] = buf[info[2] + i];
    }
    out[n] = 0;
    *out_written = n;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD bth_sdp_seq_count(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    uint32_t *out_count
) {
    if (out_count == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    uint32_t seq[5];
    DWORD err = bth_sdp_de_parse(buf, len, offset, seq);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (seq[0] != SDP_TYPE_SEQUENCE && seq[0] != SDP_TYPE_ALTERNATIVE) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    uint32_t cur = seq[2];
    uint32_t end = seq[4];
    uint32_t count = 0;
    while (cur < end) {
        uint32_t child[5];
        err = bth_sdp_de_parse(buf, end, cur, child);
        if (err != ERROR_SUCCESS) {
            return err;
        }
        cur = child[4];
        count++;
    }
    *out_count = count;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD bth_sdp_seq_get_child(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    uint32_t index,
    uint32_t *out_child_offset
) {
    if (out_child_offset == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    uint32_t seq[5];
    DWORD err = bth_sdp_de_parse(buf, len, offset, seq);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (seq[0] != SDP_TYPE_SEQUENCE && seq[0] != SDP_TYPE_ALTERNATIVE) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    uint32_t cur = seq[2];
    uint32_t end = seq[4];
    uint32_t idx = 0;
    while (cur < end) {
        if (idx == index) {
            *out_child_offset = cur;
            g_last_error = ERROR_SUCCESS;
            return ERROR_SUCCESS;
        }
        uint32_t child[5];
        err = bth_sdp_de_parse(buf, end, cur, child);
        if (err != ERROR_SUCCESS) {
            return err;
        }
        cur = child[4];
        idx++;
    }
    g_last_error = ERROR_NOT_FOUND;
    return ERROR_NOT_FOUND;
}

/*
 * Find an attribute value offset inside an SDP attribute list Sequence:
 *   [ attrId(UINT16), value(DE), attrId(UINT16), value(DE), ... ]
 */
WASM_EXPORT DWORD bth_sdp_find_attribute(
    const uint8_t *buf,
    uint32_t len,
    uint32_t seq_offset,
    uint16_t attr_id,
    uint32_t *out_val_offset
) {
    if (out_val_offset == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    uint32_t seq[5];
    DWORD err = bth_sdp_de_parse(buf, len, seq_offset, seq);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (seq[0] != SDP_TYPE_SEQUENCE) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    uint32_t cur = seq[2];
    uint32_t end = seq[4];
    while (cur < end) {
        uint32_t key[5];
        err = bth_sdp_de_parse(buf, end, cur, key);
        if (err != ERROR_SUCCESS) {
            return err;
        }
        if (key[0] != SDP_TYPE_UINT || key[3] != 2u) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        uint16_t id = bth_read_be16(buf + key[2]);
        uint32_t val_off = key[4];
        uint32_t val[5];
        err = bth_sdp_de_parse(buf, end, val_off, val);
        if (err != ERROR_SUCCESS) {
            return err;
        }
        if (id == attr_id) {
            *out_val_offset = val_off;
            g_last_error = ERROR_SUCCESS;
            return ERROR_SUCCESS;
        }
        cur = val[4];
    }
    g_last_error = ERROR_NOT_FOUND;
    return ERROR_NOT_FOUND;
}

INTERNAL DWORD bth_sdp_validate_rec(
    const uint8_t *buf,
    uint32_t end,
    uint32_t offset,
    uint32_t depth,
    uint32_t max_depth,
    uint32_t *out_next
) {
    if (depth > max_depth) {
        return ERROR_INVALID_DATA;
    }
    uint32_t info[5];
    DWORD err = bth_sdp_de_parse(buf, end, offset, info);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (info[0] == SDP_TYPE_SEQUENCE || info[0] == SDP_TYPE_ALTERNATIVE) {
        uint32_t cur = info[2];
        uint32_t seq_end = info[4];
        while (cur < seq_end) {
            uint32_t next = 0;
            err = bth_sdp_validate_rec(buf, seq_end, cur, depth + 1u, max_depth, &next);
            if (err != ERROR_SUCCESS) {
                return err;
            }
            cur = next;
        }
    }
    *out_next = info[4];
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD bth_sdp_validate_tree(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    uint32_t max_depth
) {
    if (max_depth == 0u || max_depth > SDP_MAX_DEPTH) {
        max_depth = SDP_MAX_DEPTH;
    }
    uint32_t next = 0;
    DWORD err = bth_sdp_validate_rec(buf, len, offset, 0u, max_depth, &next);
    g_last_error = err;
    return err;
}

/*
 * Compact Win32 BluetoothSdpGetElementData wrapper.
 * out_summary6 receives:
 *   [de_type, specific_type_bytes, data_offset, data_len, scalar_lo, scalar_hi]
 */
WASM_EXPORT DWORD BluetoothSdpGetElementData(
    const uint8_t *sdp_stream,
    uint32_t stream_len,
    uint32_t *out_summary6
) {
    if (sdp_stream == NULL || out_summary6 == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    uint32_t info[5];
    DWORD err = bth_sdp_de_parse(sdp_stream, stream_len, 0u, info);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    out_summary6[0] = info[0];
    out_summary6[1] = info[1];
    out_summary6[2] = info[2];
    out_summary6[3] = info[3];
    out_summary6[4] = 0u;
    out_summary6[5] = 0u;

    const uint8_t *p = sdp_stream + info[2];
    if (info[0] == SDP_TYPE_UINT || info[0] == SDP_TYPE_INT || info[0] == SDP_TYPE_BOOLEAN) {
        if (info[3] == 1u) {
            out_summary6[4] = (uint32_t)p[0];
        } else if (info[3] == 2u) {
            out_summary6[4] = (uint32_t)bth_read_be16(p);
        } else if (info[3] == 4u) {
            out_summary6[4] = bth_read_be32(p);
        } else if (info[3] == 8u) {
            out_summary6[4] = bth_read_be32(p + 4);
            out_summary6[5] = bth_read_be32(p);
        }
    } else if (info[0] == SDP_TYPE_UUID) {
        if (info[3] == 2u) {
            out_summary6[4] = (uint32_t)bth_read_be16(p);
        } else if (info[3] == 4u) {
            out_summary6[4] = bth_read_be32(p);
        }
    }
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* ---- Radio / Device static registry pool (honest empty/unavailable) ---- */

WASM_EXPORT uint32_t bth_pool_radio_count(void) {
    uint32_t n = 0;
    for (uint32_t i = 0; i < BTH_MAX_RADIOS; i++) {
        if (g_radios[i].in_use) {
            n++;
        }
    }
    return n;
}

WASM_EXPORT uint32_t bth_pool_device_count(void) {
    uint32_t n = 0;
    for (uint32_t i = 0; i < BTH_MAX_DEVICES; i++) {
        if (g_devices[i].in_use) {
            n++;
        }
    }
    return n;
}

WASM_EXPORT BOOL BthpIsBluetoothServiceRunning(void) {
    g_last_error = ERROR_DEVICE_NOT_CONNECTED;
    return BTH_FALSE;
}

WASM_EXPORT BOOL BthpIsRadioSoftwareEnabled(void) {
    g_last_error = ERROR_DEVICE_NOT_CONNECTED;
    return BTH_FALSE;
}

WASM_EXPORT BOOL BthpIsConnectableByDefault(void) {
    return BTH_FALSE;
}

WASM_EXPORT BOOL BthpIsDiscoverableByDefault(void) {
    return BTH_FALSE;
}

WASM_EXPORT BOOL BluetoothIsConnectable(uint32_t hRadio) {
    if (hRadio == 0u || hRadio > BTH_MAX_RADIOS || !g_radios[hRadio - 1u].in_use) {
        g_last_error = ERROR_INVALID_HANDLE;
        return BTH_FALSE;
    }
    return g_radios[hRadio - 1u].connectable ? BTH_TRUE : BTH_FALSE;
}

WASM_EXPORT BOOL BluetoothIsDiscoverable(uint32_t hRadio) {
    if (hRadio == 0u || hRadio > BTH_MAX_RADIOS || !g_radios[hRadio - 1u].in_use) {
        g_last_error = ERROR_INVALID_HANDLE;
        return BTH_FALSE;
    }
    return g_radios[hRadio - 1u].discoverable ? BTH_TRUE : BTH_FALSE;
}

WASM_EXPORT BOOL BluetoothIsVersionAvailable(BYTE major, BYTE minor) {
    (void)major;
    (void)minor;
    /* No host Bluetooth stack/radio attached in freestanding wasm. */
    g_last_error = ERROR_DEVICE_NOT_CONNECTED;
    return BTH_FALSE;
}

WASM_EXPORT uint32_t BluetoothFindFirstRadio(
    const uint32_t *pbtfrp,
    uint32_t *phRadio
) {
    (void)pbtfrp;
    if (phRadio == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    *phRadio = 0u;
    for (uint32_t i = 0; i < BTH_MAX_RADIOS; i++) {
        if (g_radios[i].in_use) {
            for (uint32_t h = 0; h < BTH_MAX_FIND_HANDLES; h++) {
                if (!g_find_handles[h].in_use) {
                    g_find_handles[h].in_use = 1u;
                    g_find_handles[h].kind = 1u;
                    g_find_handles[h].cursor = (uint16_t)(i + 1u);
                    *phRadio = i + 1u;
                    g_last_error = ERROR_SUCCESS;
                    return h + 1u;
                }
            }
            g_last_error = ERROR_OUTOFMEMORY;
            return 0u;
        }
    }
    g_last_error = ERROR_NO_MORE_ITEMS;
    return 0u;
}

WASM_EXPORT BOOL BluetoothFindNextRadio(uint32_t hFind, uint32_t *phRadio) {
    if (phRadio == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return BTH_FALSE;
    }
    *phRadio = 0u;
    if (hFind == 0u || hFind > BTH_MAX_FIND_HANDLES ||
        !g_find_handles[hFind - 1u].in_use ||
        g_find_handles[hFind - 1u].kind != 1u) {
        g_last_error = ERROR_INVALID_HANDLE;
        return BTH_FALSE;
    }
    BthFindHandle *fh = &g_find_handles[hFind - 1u];
    for (uint32_t i = fh->cursor; i < BTH_MAX_RADIOS; i++) {
        if (g_radios[i].in_use) {
            fh->cursor = (uint16_t)(i + 1u);
            *phRadio = i + 1u;
            g_last_error = ERROR_SUCCESS;
            return BTH_TRUE;
        }
    }
    g_last_error = ERROR_NO_MORE_ITEMS;
    return BTH_FALSE;
}

WASM_EXPORT BOOL BluetoothFindRadioClose(uint32_t hFind) {
    if (hFind == 0u || hFind > BTH_MAX_FIND_HANDLES ||
        !g_find_handles[hFind - 1u].in_use ||
        g_find_handles[hFind - 1u].kind != 1u) {
        g_last_error = ERROR_INVALID_HANDLE;
        return BTH_FALSE;
    }
    g_find_handles[hFind - 1u].in_use = 0u;
    g_find_handles[hFind - 1u].kind = 0u;
    g_find_handles[hFind - 1u].cursor = 0u;
    g_last_error = ERROR_SUCCESS;
    return BTH_TRUE;
}

WASM_EXPORT uint32_t BluetoothFindFirstDevice(
    const uint32_t *pbtsp,
    uint32_t *pbtdi
) {
    (void)pbtsp;
    if (pbtdi == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    for (uint32_t i = 0; i < BTH_MAX_DEVICES; i++) {
        if (g_devices[i].in_use) {
            for (uint32_t h = 0; h < BTH_MAX_FIND_HANDLES; h++) {
                if (!g_find_handles[h].in_use) {
                    g_find_handles[h].in_use = 1u;
                    g_find_handles[h].kind = 2u;
                    g_find_handles[h].cursor = (uint16_t)(i + 1u);
                    pbtdi[0] = (uint32_t)bth_be6_to_u64(g_devices[i].addr_be);
                    pbtdi[1] = (uint32_t)(bth_be6_to_u64(g_devices[i].addr_be) >> 32);
                    pbtdi[2] = g_devices[i].class_of_device;
                    g_last_error = ERROR_SUCCESS;
                    return h + 1u;
                }
            }
            g_last_error = ERROR_OUTOFMEMORY;
            return 0u;
        }
    }
    g_last_error = ERROR_NO_MORE_ITEMS;
    return 0u;
}

WASM_EXPORT BOOL BluetoothFindNextDevice(uint32_t hFind, uint32_t *pbtdi) {
    if (pbtdi == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return BTH_FALSE;
    }
    if (hFind == 0u || hFind > BTH_MAX_FIND_HANDLES ||
        !g_find_handles[hFind - 1u].in_use ||
        g_find_handles[hFind - 1u].kind != 2u) {
        g_last_error = ERROR_INVALID_HANDLE;
        return BTH_FALSE;
    }
    BthFindHandle *fh = &g_find_handles[hFind - 1u];
    for (uint32_t i = fh->cursor; i < BTH_MAX_DEVICES; i++) {
        if (g_devices[i].in_use) {
            fh->cursor = (uint16_t)(i + 1u);
            pbtdi[0] = (uint32_t)bth_be6_to_u64(g_devices[i].addr_be);
            pbtdi[1] = (uint32_t)(bth_be6_to_u64(g_devices[i].addr_be) >> 32);
            pbtdi[2] = g_devices[i].class_of_device;
            g_last_error = ERROR_SUCCESS;
            return BTH_TRUE;
        }
    }
    g_last_error = ERROR_NO_MORE_ITEMS;
    return BTH_FALSE;
}

WASM_EXPORT BOOL BluetoothFindDeviceClose(uint32_t hFind) {
    if (hFind == 0u || hFind > BTH_MAX_FIND_HANDLES ||
        !g_find_handles[hFind - 1u].in_use ||
        g_find_handles[hFind - 1u].kind != 2u) {
        g_last_error = ERROR_INVALID_HANDLE;
        return BTH_FALSE;
    }
    g_find_handles[hFind - 1u].in_use = 0u;
    g_find_handles[hFind - 1u].kind = 0u;
    g_find_handles[hFind - 1u].cursor = 0u;
    g_last_error = ERROR_SUCCESS;
    return BTH_TRUE;
}

WASM_EXPORT DWORD BluetoothGetRadioInfo(uint32_t hRadio, uint32_t *out_info3) {
    if (out_info3 == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (hRadio == 0u || hRadio > BTH_MAX_RADIOS || !g_radios[hRadio - 1u].in_use) {
        g_last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    uint64_t addr = bth_be6_to_u64(g_radios[hRadio - 1u].addr_be);
    out_info3[0] = (uint32_t)addr;
    out_info3[1] = (uint32_t)(addr >> 32);
    out_info3[2] = g_radios[hRadio - 1u].class_of_device;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD BluetoothGetDeviceInfo(uint32_t hRadio, uint32_t *inout_info3) {
    (void)hRadio;
    if (inout_info3 == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    uint64_t query_addr = (uint64_t)inout_info3[0] | ((uint64_t)inout_info3[1] << 32);
    uint8_t query_be[6];
    bth_u64_to_be6(query_addr, query_be);
    for (uint32_t i = 0; i < BTH_MAX_DEVICES; i++) {
        if (g_devices[i].in_use && bth_bdaddr_equal(g_devices[i].addr_be, query_be)) {
            inout_info3[2] = g_devices[i].class_of_device;
            g_last_error = ERROR_SUCCESS;
            return ERROR_SUCCESS;
        }
    }
    g_last_error = ERROR_NOT_FOUND;
    return ERROR_NOT_FOUND;
}

WASM_EXPORT DWORD BluetoothRemoveDevice(const uint64_t *pAddress) {
    if (pAddress == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    uint8_t be6[6];
    bth_u64_to_be6(*pAddress, be6);
    for (uint32_t i = 0; i < BTH_MAX_DEVICES; i++) {
        if (g_devices[i].in_use && bth_bdaddr_equal(g_devices[i].addr_be, be6)) {
            bth_zero(&g_devices[i], sizeof(g_devices[i]));
            g_last_error = ERROR_SUCCESS;
            return ERROR_SUCCESS;
        }
    }
    g_last_error = ERROR_NOT_FOUND;
    return ERROR_NOT_FOUND;
}
