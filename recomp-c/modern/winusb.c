/*
 * Modern Windows winusb.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows WinUSB SDK contracts:
 *       winusb.h   (WINUSB_INTERFACE_HANDLE, WINUSB_SETUP_PACKET,
 *                   WinUsb_Initialize, WinUsb_Free,
 *                   WinUsb_GetAssociatedInterface, WinUsb_GetDescriptor,
 *                   WinUsb_QueryInterfaceSettings,
 *                   WinUsb_QueryDeviceInformation,
 *                   WinUsb_SetCurrentAlternateSetting,
 *                   WinUsb_GetCurrentAlternateSetting,
 *                   WinUsb_QueryPipe, WinUsb_QueryPipeEx,
 *                   WinUsb_SetPipePolicy, WinUsb_GetPipePolicy,
 *                   WinUsb_SetPowerPolicy, WinUsb_GetPowerPolicy,
 *                   WinUsb_ControlTransfer, WinUsb_ParseDescriptors,
 *                   WinUsb_ParseConfigurationDescriptor)
 *       winusbio.h (WINUSB_PIPE_INFORMATION, WINUSB_PIPE_INFORMATION_EX,
 *                   SHORT_PACKET_TERMINATE, AUTO_CLEAR_STALL,
 *                   PIPE_TRANSFER_TIMEOUT, IGNORE_SHORT_PACKETS,
 *                   ALLOW_PARTIAL_READS, AUTO_FLUSH, RAW_IO,
 *                   MAXIMUM_TRANSFER_SIZE, RESET_PIPE_ON_RESUME,
 *                   AUTO_SUSPEND, SUSPEND_DELAY, DEVICE_SPEED,
 *                   UsbLowSpeed, UsbFullSpeed, UsbHighSpeed, UsbSuperSpeed)
 *       usbspec.h  (USB_DEVICE_DESCRIPTOR, USB_CONFIGURATION_DESCRIPTOR,
 *                   USB_INTERFACE_DESCRIPTOR, USB_ENDPOINT_DESCRIPTOR,
 *                   USB_INTERFACE_ASSOCIATION_DESCRIPTOR,
 *                   USB_STRING_DESCRIPTOR, USB_BOS_DESCRIPTOR,
 *                   USB_DEVICE_CAPABILITY_DESCRIPTOR,
 *                   USB_DEVICE_CAPABILITY_USB20_EXTENSION_DESCRIPTOR,
 *                   USB_DEVICE_CAPABILITY_SUPERSPEED_USB_DESCRIPTOR,
 *                   USB_SUPERSPEED_ENDPOINT_COMPANION_DESCRIPTOR,
 *                   USB_SUPERSPEEDPLUS_ISOCH_ENDPOINT_COMPANION_DESCRIPTOR,
 *                   descriptor type and capability type constants)
 *   - USB 2.0 Specification (Section 9.3, 9.4, 9.6) and
 *     USB 3.2 Specification (Section 9.6.2 BOS, 9.6.7 SS Endpoint Companion,
 *     9.6.8 SSP Isochronous Endpoint Companion).
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 / USB types (wasm32 ILP32 ABI matching x86) ---- */

typedef uint8_t  BYTE;
typedef uint8_t  BOOLEAN;
typedef uint8_t  UCHAR;
typedef uint16_t USHORT;
typedef uint16_t WORD;
typedef uint32_t ULONG;
typedef uint32_t DWORD;
typedef int32_t  LONG;
typedef int32_t  BOOL;

#define TRUE  1
#define FALSE 0

/* ---- Win32 error codes ---- */

#define ERROR_SUCCESS              0u
#define ERROR_INVALID_FUNCTION     1u
#define ERROR_FILE_NOT_FOUND       2u
#define ERROR_INVALID_HANDLE       6u
#define ERROR_NOT_ENOUGH_MEMORY    8u
#define ERROR_INVALID_DATA        13u
#define ERROR_BAD_LENGTH          24u
#define ERROR_GEN_FAILURE         31u
#define ERROR_NOT_SUPPORTED       50u
#define ERROR_INVALID_PARAMETER   87u
#define ERROR_INSUFFICIENT_BUFFER 122u
#define ERROR_NO_MORE_ITEMS       259u
#define ERROR_NOT_FOUND           1168u

/* ---- USB descriptor type codes (usbspec.h) ---- */

#define USB_DEVICE_DESCRIPTOR_TYPE                         0x01u
#define USB_CONFIGURATION_DESCRIPTOR_TYPE                  0x02u
#define USB_STRING_DESCRIPTOR_TYPE                         0x03u
#define USB_INTERFACE_DESCRIPTOR_TYPE                      0x04u
#define USB_ENDPOINT_DESCRIPTOR_TYPE                       0x05u
#define USB_DEVICE_QUALIFIER_DESCRIPTOR_TYPE               0x06u
#define USB_OTHER_SPEED_CONFIGURATION_DESCRIPTOR_TYPE      0x07u
#define USB_INTERFACE_POWER_DESCRIPTOR_TYPE                0x08u
#define USB_OTG_DESCRIPTOR_TYPE                            0x09u
#define USB_DEBUG_DESCRIPTOR_TYPE                          0x0Au
#define USB_INTERFACE_ASSOCIATION_DESCRIPTOR_TYPE          0x0Bu
#define USB_BOS_DESCRIPTOR_TYPE                            0x0Fu
#define USB_DEVICE_CAPABILITY_DESCRIPTOR_TYPE              0x10u
#define USB_SUPERSPEED_ENDPOINT_COMPANION_DESCRIPTOR_TYPE  0x30u
#define USB_SUPERSPEEDPLUS_ISOCH_ENDPOINT_COMPANION_TYPE   0x31u

/* ---- USB descriptor minimum/exact lengths ---- */

#define USB_COMMON_DESC_LEN                2u
#define USB_DEVICE_DESC_LEN                18u
#define USB_CONFIGURATION_DESC_LEN         9u
#define USB_INTERFACE_DESC_LEN             9u
#define USB_ENDPOINT_DESC_LEN              7u
#define USB_IAD_DESC_LEN                   8u
#define USB_BOS_DESC_LEN                   5u
#define USB_DEV_CAP_HEADER_LEN             3u
#define USB_DEV_CAP_USB20_EXT_LEN          7u
#define USB_DEV_CAP_SUPERSPEED_LEN         10u
#define USB_SS_EP_COMPANION_LEN            6u
#define USB_SSP_ISOCH_EP_COMPANION_LEN     8u
#define USB_SETUP_PACKET_LEN               8u

/* ---- USB Device Capability Types (usbspec.h / USB 3.2 Table 9-14) ---- */

#define USB_DEVICE_CAPABILITY_WIRELESS_USB                 0x01u
#define USB_DEVICE_CAPABILITY_USB20_EXTENSION              0x02u
#define USB_DEVICE_CAPABILITY_SUPERSPEED_USB               0x03u
#define USB_DEVICE_CAPABILITY_CONTAINER_ID                 0x04u
#define USB_DEVICE_CAPABILITY_PLATFORM                     0x05u
#define USB_DEVICE_CAPABILITY_POWER_DELIVERY               0x06u
#define USB_DEVICE_CAPABILITY_BATTERY_INFO                 0x07u
#define USB_DEVICE_CAPABILITY_PD_CONSUMER_PORT             0x08u
#define USB_DEVICE_CAPABILITY_PD_PROVIDER_PORT             0x09u
#define USB_DEVICE_CAPABILITY_SUPERSPEEDPLUS_USB           0x0Au
#define USB_DEVICE_CAPABILITY_PRECISION_TIME_MEASUREMENT   0x0Bu
#define USB_DEVICE_CAPABILITY_BILLBOARD                    0x0Du

/* ---- USB speeds (winusbio.h) ---- */

#define WINUSB_SPEED_LOW        0x01u
#define WINUSB_SPEED_FULL       0x02u
#define WINUSB_SPEED_HIGH       0x03u
#define WINUSB_SPEED_SUPER      0x04u

/* ---- USBD_PIPE_TYPE ---- */

#define UsbdPipeTypeControl      0u
#define UsbdPipeTypeIsochronous  1u
#define UsbdPipeTypeBulk         2u
#define UsbdPipeTypeInterrupt    3u

/* ---- Endpoint bitmasks ---- */

#define USB_ENDPOINT_DIRECTION_MASK  0x80u
#define USB_ENDPOINT_ADDRESS_MASK    0x0Fu
#define USB_ENDPOINT_TYPE_MASK       0x03u

/* ---- Device information type (winusbio.h) ---- */

#define DEVICE_SPEED                 0x01u

/* ---- Pipe policy types (winusbio.h) ---- */

#define SHORT_PACKET_TERMINATE       0x01u
#define AUTO_CLEAR_STALL             0x02u
#define PIPE_TRANSFER_TIMEOUT        0x03u
#define IGNORE_SHORT_PACKETS         0x04u
#define ALLOW_PARTIAL_READS          0x05u
#define AUTO_FLUSH                   0x06u
#define RAW_IO                       0x07u
#define MAXIMUM_TRANSFER_SIZE        0x08u
#define RESET_PIPE_ON_RESUME         0x09u

/* ---- Power policy types (winusbio.h) ---- */

#define AUTO_SUSPEND                 0x81u
#define SUSPEND_DELAY                0x83u

/* ---- Policy validation bounds ---- */

#define WINUSB_DEFAULT_MAX_TRANSFER_SIZE  (262144u)   /* 256 KiB */
#define WINUSB_MAX_ALLOWED_TRANSFER_SIZE  (2097152u)  /* 2 MiB */
#define WINUSB_MAX_TIMEOUT_MS             (300000u)   /* 5 minutes */
#define WINUSB_MAX_SUSPEND_DELAY_MS       (600000u)   /* 10 minutes */

/* ---- Standard USB request codes (USB 2.0 Table 9-4) ---- */

#define USB_REQUEST_GET_STATUS         0x00u
#define USB_REQUEST_CLEAR_FEATURE      0x01u
#define USB_REQUEST_SET_FEATURE        0x03u
#define USB_REQUEST_SET_ADDRESS        0x05u
#define USB_REQUEST_GET_DESCRIPTOR     0x06u
#define USB_REQUEST_SET_DESCRIPTOR     0x07u
#define USB_REQUEST_GET_CONFIGURATION  0x08u
#define USB_REQUEST_SET_CONFIGURATION  0x09u
#define USB_REQUEST_GET_INTERFACE      0x0Au
#define USB_REQUEST_SET_INTERFACE      0x0Bu
#define USB_REQUEST_SYNCH_FRAME        0x0Cu

/* ---- Static pool capacities ---- */

#define WINUSB_MAX_HANDLES        32u
#define WINUSB_MAX_CONFIG_LEN     1024u
#define WINUSB_MAX_BOS_LEN        256u
#define WINUSB_MAX_PIPES          32u
#define WINUSB_SCRATCH_SIZE       2048u

#define WINUSB_HANDLE_TAG         0x57550000u

/* ---- Internal freestanding helpers ---- */

static DWORD g_last_error = ERROR_SUCCESS;
static BYTE  g_scratch[WINUSB_SCRATCH_SIZE];

INTERNAL void m_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    for (size_t i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL void m_memset(void *dst, BYTE val, size_t n) {
    BYTE *d = (BYTE *)dst;
    for (size_t i = 0; i < n; i++) {
        d[i] = val;
    }
}

INTERNAL uint16_t rd_u16le(const BYTE *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

INTERNAL uint32_t rd_u32le(const BYTE *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

INTERNAL void wr_u16le(BYTE *p, uint16_t v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void wr_u32le(BYTE *p, uint32_t v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

/* ---- Error and scratch buffer exports ---- */

WASM_EXPORT DWORD WinUsb_GetLastError(void) {
    return g_last_error;
}

WASM_EXPORT void WinUsb_SetLastError(DWORD err) {
    g_last_error = err;
}

WASM_EXPORT BYTE *WinUsb_GetScratch(void) {
    return g_scratch;
}

WASM_EXPORT ULONG WinUsb_GetScratchSize(void) {
    return WINUSB_SCRATCH_SIZE;
}

/* ---- Descriptor chain walker (real WinUSB semantics) ---- */

/*
 * WinUsb_ParseDescriptors
 * Walks a contiguous USB descriptor buffer starting at StartPosition,
 * returning the first descriptor whose bDescriptorType matches
 * DescriptorType. Bounds-checked against TotalLength.
 */
WASM_EXPORT const BYTE *WinUsb_ParseDescriptors(
    const BYTE *DescriptorBuffer,
    ULONG TotalLength,
    const BYTE *StartPosition,
    LONG DescriptorType)
{
    if (!DescriptorBuffer || !StartPosition || TotalLength < USB_COMMON_DESC_LEN) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return NULL;
    }
    const BYTE *end = DescriptorBuffer + TotalLength;
    if (StartPosition < DescriptorBuffer || StartPosition >= end) {
        return NULL;
    }

    const BYTE *cur = StartPosition;
    while (cur < end) {
        if ((ULONG)(end - cur) < USB_COMMON_DESC_LEN) {
            return NULL;
        }
        BYTE bLength = cur[0];
        BYTE bType = cur[1];
        if (bLength < USB_COMMON_DESC_LEN || (ULONG)(end - cur) < (ULONG)bLength) {
            g_last_error = ERROR_BAD_LENGTH;
            return NULL;
        }
        if ((LONG)bType == DescriptorType) {
            return cur;
        }
        cur += bLength;
    }
    return NULL;
}

/*
 * WinUsb_ParseConfigurationDescriptor
 * Finds the next USB_INTERFACE_DESCRIPTOR matching all non-(-1) filter
 * criteria inside ConfigurationDescriptor.
 */
WASM_EXPORT const BYTE *WinUsb_ParseConfigurationDescriptor(
    const BYTE *ConfigurationDescriptor,
    const BYTE *StartPosition,
    LONG InterfaceNumber,
    LONG AlternateSetting,
    LONG InterfaceClass,
    LONG InterfaceSubClass,
    LONG InterfaceProtocol)
{
    if (!ConfigurationDescriptor || !StartPosition) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return NULL;
    }
    BYTE cfg_len = ConfigurationDescriptor[0];
    BYTE cfg_type = ConfigurationDescriptor[1];
    if (cfg_len < USB_CONFIGURATION_DESC_LEN ||
        (cfg_type != USB_CONFIGURATION_DESCRIPTOR_TYPE &&
         cfg_type != USB_OTHER_SPEED_CONFIGURATION_DESCRIPTOR_TYPE)) {
        g_last_error = ERROR_INVALID_DATA;
        return NULL;
    }
    ULONG total_len = (ULONG)rd_u16le(ConfigurationDescriptor + 2);
    if (total_len < USB_CONFIGURATION_DESC_LEN) {
        g_last_error = ERROR_BAD_LENGTH;
        return NULL;
    }

    const BYTE *end = ConfigurationDescriptor + total_len;
    const BYTE *cur = StartPosition;
    if (cur < ConfigurationDescriptor || cur >= end) {
        return NULL;
    }

    while (cur < end) {
        const BYTE *found = WinUsb_ParseDescriptors(
            ConfigurationDescriptor,
            total_len,
            cur,
            (LONG)USB_INTERFACE_DESCRIPTOR_TYPE);
        if (!found) {
            return NULL;
        }
        if (found[0] < USB_INTERFACE_DESC_LEN ||
            (ULONG)(end - found) < USB_INTERFACE_DESC_LEN) {
            g_last_error = ERROR_BAD_LENGTH;
            return NULL;
        }
        BYTE i_num   = found[2];
        BYTE i_alt   = found[3];
        BYTE i_class = found[5];
        BYTE i_sub   = found[6];
        BYTE i_proto = found[7];

        if ((InterfaceNumber == -1   || (LONG)i_num   == InterfaceNumber) &&
            (AlternateSetting == -1  || (LONG)i_alt   == AlternateSetting) &&
            (InterfaceClass == -1    || (LONG)i_class == InterfaceClass) &&
            (InterfaceSubClass == -1 || (LONG)i_sub   == InterfaceSubClass) &&
            (InterfaceProtocol == -1 || (LONG)i_proto == InterfaceProtocol)) {
            return found;
        }
        cur = found + found[0];
    }
    return NULL;
}

/*
 * WinUsb_ValidateDescriptorChain
 * Validates every descriptor in [buf, buf + len) has bLength >= 2,
 * stays within len, and that the chain ends exactly at len.
 */
WASM_EXPORT BOOL WinUsb_ValidateDescriptorChain(
    const BYTE *buf,
    ULONG len,
    ULONG *out_count)
{
    if (!buf || len < USB_COMMON_DESC_LEN) {
        if (out_count) *out_count = 0;
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    ULONG pos = 0;
    ULONG count = 0;
    while (pos < len) {
        if (len - pos < USB_COMMON_DESC_LEN) {
            if (out_count) *out_count = count;
            g_last_error = ERROR_BAD_LENGTH;
            return FALSE;
        }
        BYTE bLength = buf[pos];
        if (bLength < USB_COMMON_DESC_LEN || (ULONG)bLength > len - pos) {
            if (out_count) *out_count = count;
            g_last_error = ERROR_BAD_LENGTH;
            return FALSE;
        }
        pos += bLength;
        count++;
    }
    if (out_count) *out_count = count;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- Typed descriptor parsers ---- */

/*
 * USB_DEVICE_DESCRIPTOR (18 bytes)
 * [0] bLength (18)
 * [1] bDescriptorType (0x01)
 * [2..3] bcdUSB
 * [4] bDeviceClass
 * [5] bDeviceSubClass
 * [6] bDeviceProtocol
 * [7] bMaxPacketSize0 (8, 16, 32, 64, or 9 for USB 3.x SuperSpeed 2^9=512)
 * [8..9] idVendor
 * [10..11] idProduct
 * [12..13] bcdDevice
 * [14] iManufacturer
 * [15] iProduct
 * [16] iSerialNumber
 * [17] bNumConfigurations
 */
WASM_EXPORT BOOL WinUsb_ParseDeviceDescriptor(
    const BYTE *buf,
    ULONG len,
    BYTE *out_desc)
{
    if (!buf || len < USB_DEVICE_DESC_LEN) {
        g_last_error = ERROR_BAD_LENGTH;
        return FALSE;
    }
    if (buf[0] != USB_DEVICE_DESC_LEN || buf[1] != USB_DEVICE_DESCRIPTOR_TYPE) {
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }
    BYTE mps0 = buf[7];
    if (mps0 != 8u && mps0 != 16u && mps0 != 32u && mps0 != 64u && mps0 != 9u) {
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }
    if (buf[17] == 0u) {
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }
    if (out_desc) {
        m_memcpy(out_desc, buf, USB_DEVICE_DESC_LEN);
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/*
 * USB_CONFIGURATION_DESCRIPTOR (9 bytes)
 */
WASM_EXPORT BOOL WinUsb_ParseConfigDescriptorHeader(
    const BYTE *buf,
    ULONG len,
    BYTE *out_desc)
{
    if (!buf || len < USB_CONFIGURATION_DESC_LEN) {
        g_last_error = ERROR_BAD_LENGTH;
        return FALSE;
    }
    BYTE bLength = buf[0];
    BYTE bType = buf[1];
    if (bLength < USB_CONFIGURATION_DESC_LEN ||
        (bType != USB_CONFIGURATION_DESCRIPTOR_TYPE &&
         bType != USB_OTHER_SPEED_CONFIGURATION_DESCRIPTOR_TYPE)) {
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }
    uint16_t wTotalLength = rd_u16le(buf + 2);
    if (wTotalLength < USB_CONFIGURATION_DESC_LEN || (ULONG)wTotalLength > len) {
        g_last_error = ERROR_BAD_LENGTH;
        return FALSE;
    }
    if (out_desc) {
        m_memcpy(out_desc, buf, USB_CONFIGURATION_DESC_LEN);
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/*
 * USB_INTERFACE_DESCRIPTOR (9 bytes)
 */
WASM_EXPORT BOOL WinUsb_ParseInterfaceDescriptor(
    const BYTE *buf,
    ULONG len,
    BYTE *out_desc)
{
    if (!buf || len < USB_INTERFACE_DESC_LEN) {
        g_last_error = ERROR_BAD_LENGTH;
        return FALSE;
    }
    if (buf[0] < USB_INTERFACE_DESC_LEN || buf[1] != USB_INTERFACE_DESCRIPTOR_TYPE) {
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }
    if (out_desc) {
        m_memcpy(out_desc, buf, USB_INTERFACE_DESC_LEN);
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/*
 * USB_ENDPOINT_DESCRIPTOR (7 bytes standard; 9 bytes for audio class)
 */
WASM_EXPORT BOOL WinUsb_ParseEndpointDescriptor(
    const BYTE *buf,
    ULONG len,
    BYTE *out_desc)
{
    if (!buf || len < USB_ENDPOINT_DESC_LEN) {
        g_last_error = ERROR_BAD_LENGTH;
        return FALSE;
    }
    if (buf[0] < USB_ENDPOINT_DESC_LEN || buf[1] != USB_ENDPOINT_DESCRIPTOR_TYPE) {
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }
    BYTE ep_addr = buf[2];
    BYTE bmAttr  = buf[3];
    BYTE ep_type = bmAttr & USB_ENDPOINT_TYPE_MASK;
    /* Reserved bits 6..4 of bEndpointAddress must be zero */
    if ((ep_addr & 0x70u) != 0u) {
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }
    /* Control endpoint 0 cannot have a non-zero type in endpoint descriptor */
    if ((ep_addr & USB_ENDPOINT_ADDRESS_MASK) == 0u && ep_type != UsbdPipeTypeControl) {
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }
    if (out_desc) {
        m_memcpy(out_desc, buf, USB_ENDPOINT_DESC_LEN);
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/*
 * USB_INTERFACE_ASSOCIATION_DESCRIPTOR (8 bytes)
 */
WASM_EXPORT BOOL WinUsb_ParseIadDescriptor(
    const BYTE *buf,
    ULONG len,
    BYTE *out_desc)
{
    if (!buf || len < USB_IAD_DESC_LEN) {
        g_last_error = ERROR_BAD_LENGTH;
        return FALSE;
    }
    if (buf[0] != USB_IAD_DESC_LEN ||
        buf[1] != USB_INTERFACE_ASSOCIATION_DESCRIPTOR_TYPE) {
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }
    if (buf[3] == 0u) { /* bInterfaceCount must be > 0 */
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }
    if (out_desc) {
        m_memcpy(out_desc, buf, USB_IAD_DESC_LEN);
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/*
 * USB_BOS_DESCRIPTOR (5 bytes header)
 * [0] bLength (5)
 * [1] bDescriptorType (0x0F)
 * [2..3] wTotalLength
 * [4] bNumDeviceCaps
 */
WASM_EXPORT BOOL WinUsb_ParseBosDescriptor(
    const BYTE *buf,
    ULONG len,
    BYTE *out_desc)
{
    if (!buf || len < USB_BOS_DESC_LEN) {
        g_last_error = ERROR_BAD_LENGTH;
        return FALSE;
    }
    if (buf[0] != USB_BOS_DESC_LEN || buf[1] != USB_BOS_DESCRIPTOR_TYPE) {
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }
    uint16_t wTotalLength = rd_u16le(buf + 2);
    if (wTotalLength < USB_BOS_DESC_LEN || (ULONG)wTotalLength > len) {
        g_last_error = ERROR_BAD_LENGTH;
        return FALSE;
    }
    if (out_desc) {
        m_memcpy(out_desc, buf, USB_BOS_DESC_LEN);
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/*
 * WinUsb_FindDeviceCapability
 * Walks device capability descriptors inside a BOS descriptor buffer
 * starting at start_pos (pass bos_buf + 5 for the first search).
 */
WASM_EXPORT const BYTE *WinUsb_FindDeviceCapability(
    const BYTE *bos_buf,
    ULONG bos_len,
    const BYTE *start_pos,
    BYTE dev_capability_type)
{
    if (!bos_buf || !start_pos || bos_len < USB_BOS_DESC_LEN) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return NULL;
    }
    if (bos_buf[0] != USB_BOS_DESC_LEN || bos_buf[1] != USB_BOS_DESCRIPTOR_TYPE) {
        g_last_error = ERROR_INVALID_DATA;
        return NULL;
    }
    uint16_t total_len = rd_u16le(bos_buf + 2);
    if (total_len < USB_BOS_DESC_LEN || (ULONG)total_len > bos_len) {
        g_last_error = ERROR_BAD_LENGTH;
        return NULL;
    }
    const BYTE *end = bos_buf + total_len;
    const BYTE *cur = start_pos;
    if (cur == bos_buf) {
        cur = bos_buf + USB_BOS_DESC_LEN;
    }
    if (cur < bos_buf + USB_BOS_DESC_LEN || cur >= end) {
        return NULL;
    }
    while (cur < end) {
        if ((ULONG)(end - cur) < USB_DEV_CAP_HEADER_LEN) {
            return NULL;
        }
        BYTE bLength = cur[0];
        BYTE bType   = cur[1];
        BYTE bCap    = cur[2];
        if (bLength < USB_DEV_CAP_HEADER_LEN || (ULONG)bLength > (ULONG)(end - cur)) {
            g_last_error = ERROR_BAD_LENGTH;
            return NULL;
        }
        if (bType == USB_DEVICE_CAPABILITY_DESCRIPTOR_TYPE &&
            (dev_capability_type == 0u || bCap == dev_capability_type)) {
            return cur;
        }
        cur += bLength;
    }
    return NULL;
}

/*
 * USB 2.0 Extension Capability Descriptor (7 bytes)
 */
WASM_EXPORT BOOL WinUsb_ParseUsb20ExtensionCapability(
    const BYTE *buf,
    ULONG len,
    BYTE *out_desc)
{
    if (!buf || len < USB_DEV_CAP_USB20_EXT_LEN) {
        g_last_error = ERROR_BAD_LENGTH;
        return FALSE;
    }
    if (buf[0] < USB_DEV_CAP_USB20_EXT_LEN ||
        buf[1] != USB_DEVICE_CAPABILITY_DESCRIPTOR_TYPE ||
        buf[2] != USB_DEVICE_CAPABILITY_USB20_EXTENSION) {
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }
    if (out_desc) {
        m_memcpy(out_desc, buf, USB_DEV_CAP_USB20_EXT_LEN);
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/*
 * SuperSpeed USB Device Capability Descriptor (10 bytes)
 */
WASM_EXPORT BOOL WinUsb_ParseSuperSpeedUsbCapability(
    const BYTE *buf,
    ULONG len,
    BYTE *out_desc)
{
    if (!buf || len < USB_DEV_CAP_SUPERSPEED_LEN) {
        g_last_error = ERROR_BAD_LENGTH;
        return FALSE;
    }
    if (buf[0] < USB_DEV_CAP_SUPERSPEED_LEN ||
        buf[1] != USB_DEVICE_CAPABILITY_DESCRIPTOR_TYPE ||
        buf[2] != USB_DEVICE_CAPABILITY_SUPERSPEED_USB) {
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }
    if (out_desc) {
        m_memcpy(out_desc, buf, USB_DEV_CAP_SUPERSPEED_LEN);
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/*
 * USB_SUPERSPEED_ENDPOINT_COMPANION_DESCRIPTOR (6 bytes, USB 3.2 Table 9-26)
 * [0] bLength (6)
 * [1] bDescriptorType (0x30)
 * [2] bMaxBurst (0..15)
 * [3] bmAttributes
 * [4..5] wBytesPerInterval
 */
WASM_EXPORT BOOL WinUsb_ParseSuperSpeedEndpointCompanion(
    const BYTE *buf,
    ULONG len,
    BYTE *out_desc)
{
    if (!buf || len < USB_SS_EP_COMPANION_LEN) {
        g_last_error = ERROR_BAD_LENGTH;
        return FALSE;
    }
    if (buf[0] != USB_SS_EP_COMPANION_LEN ||
        buf[1] != USB_SUPERSPEED_ENDPOINT_COMPANION_DESCRIPTOR_TYPE) {
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }
    if (buf[2] > 15u) { /* bMaxBurst is 0..15 */
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }
    if (out_desc) {
        m_memcpy(out_desc, buf, USB_SS_EP_COMPANION_LEN);
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/*
 * USB_SUPERSPEEDPLUS_ISOCH_ENDPOINT_COMPANION_DESCRIPTOR (8 bytes)
 */
WASM_EXPORT BOOL WinUsb_ParseSuperSpeedPlusIsochCompanion(
    const BYTE *buf,
    ULONG len,
    BYTE *out_desc)
{
    if (!buf || len < USB_SSP_ISOCH_EP_COMPANION_LEN) {
        g_last_error = ERROR_BAD_LENGTH;
        return FALSE;
    }
    if (buf[0] != USB_SSP_ISOCH_EP_COMPANION_LEN ||
        buf[1] != USB_SUPERSPEEDPLUS_ISOCH_ENDPOINT_COMPANION_TYPE) {
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }
    if (out_desc) {
        m_memcpy(out_desc, buf, USB_SSP_ISOCH_EP_COMPANION_LEN);
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/*
 * WinUsb_ParseStringDescriptorUtf16
 * Parses a USB UTF-16LE string descriptor (type 0x03).
 * Writes code units to out_utf16 (up to out_max_chars) and reports
 * the number of UTF-16 code units (excluding optional null terminator)
 * in *out_chars.
 */
WASM_EXPORT BOOL WinUsb_ParseStringDescriptorUtf16(
    const BYTE *buf,
    ULONG len,
    uint16_t *out_utf16,
    ULONG out_max_chars,
    ULONG *out_chars)
{
    if (!buf || len < USB_COMMON_DESC_LEN) {
        g_last_error = ERROR_BAD_LENGTH;
        return FALSE;
    }
    BYTE bLength = buf[0];
    BYTE bType = buf[1];
    if (bType != USB_STRING_DESCRIPTOR_TYPE || bLength < USB_COMMON_DESC_LEN ||
        (ULONG)bLength > len || (bLength & 1u) != 0u) {
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }
    ULONG num_chars = (ULONG)(bLength - 2u) / 2u;
    if (out_chars) {
        *out_chars = num_chars;
    }
    if (out_utf16) {
        if (out_max_chars < num_chars) {
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return FALSE;
        }
        for (ULONG i = 0; i < num_chars; i++) {
            out_utf16[i] = rd_u16le(buf + 2u + i * 2u);
        }
        if (out_max_chars > num_chars) {
            out_utf16[num_chars] = 0u;
        }
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/*
 * WinUsb_ParseStringDescriptorAscii
 * Converts a USB UTF-16LE string descriptor to ASCII bytes (non-ASCII -> '?').
 */
WASM_EXPORT BOOL WinUsb_ParseStringDescriptorAscii(
    const BYTE *buf,
    ULONG len,
    BYTE *out_ascii,
    ULONG out_cap,
    ULONG *out_written)
{
    if (!buf || len < USB_COMMON_DESC_LEN) {
        g_last_error = ERROR_BAD_LENGTH;
        return FALSE;
    }
    BYTE bLength = buf[0];
    BYTE bType = buf[1];
    if (bType != USB_STRING_DESCRIPTOR_TYPE || bLength < USB_COMMON_DESC_LEN ||
        (ULONG)bLength > len || (bLength & 1u) != 0u) {
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }
    ULONG num_chars = (ULONG)(bLength - 2u) / 2u;
    if (out_written) {
        *out_written = num_chars;
    }
    if (out_ascii) {
        if (out_cap < num_chars) {
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return FALSE;
        }
        for (ULONG i = 0; i < num_chars; i++) {
            uint16_t ch = rd_u16le(buf + 2u + i * 2u);
            out_ascii[i] = (ch < 0x80u) ? (BYTE)ch : (BYTE)'?';
        }
        if (out_cap > num_chars) {
            out_ascii[num_chars] = 0u;
        }
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/*
 * WinUsb_ParseLangIdDescriptor
 * Parses string descriptor index 0 into an array of uint16_t LANGIDs.
 */
WASM_EXPORT BOOL WinUsb_ParseLangIdDescriptor(
    const BYTE *buf,
    ULONG len,
    uint16_t *out_langids,
    ULONG max_ids,
    ULONG *out_count)
{
    return WinUsb_ParseStringDescriptorUtf16(buf, len, out_langids, max_ids, out_count);
}

/*
 * WinUsb_ComputeEndpointMaxBytesPerInterval
 * Computes max bytes per (micro)frame/service interval using USB 2.0
 * high-bandwidth multiplier or USB 3.x SuperSpeed companion wBytesPerInterval.
 */
WASM_EXPORT ULONG WinUsb_ComputeEndpointMaxBytesPerInterval(
    const BYTE *ep_desc,
    ULONG ep_len,
    const BYTE *ss_comp,
    ULONG ss_len,
    BYTE speed)
{
    if (!ep_desc || ep_len < USB_ENDPOINT_DESC_LEN ||
        ep_desc[0] < USB_ENDPOINT_DESC_LEN ||
        ep_desc[1] != USB_ENDPOINT_DESCRIPTOR_TYPE) {
        return 0u;
    }
    BYTE ep_type = ep_desc[3] & USB_ENDPOINT_TYPE_MASK;
    uint16_t raw_mps = rd_u16le(ep_desc + 4);
    ULONG base_mps = (ULONG)(raw_mps & 0x07FFu);

    if (speed == WINUSB_SPEED_SUPER && ss_comp && ss_len >= USB_SS_EP_COMPANION_LEN &&
        ss_comp[0] == USB_SS_EP_COMPANION_LEN &&
        ss_comp[1] == USB_SUPERSPEED_ENDPOINT_COMPANION_DESCRIPTOR_TYPE) {
        if (ep_type == UsbdPipeTypeIsochronous || ep_type == UsbdPipeTypeInterrupt) {
            return (ULONG)rd_u16le(ss_comp + 4);
        }
        return base_mps * (ULONG)(ss_comp[2] + 1u);
    }

    if (speed == WINUSB_SPEED_HIGH &&
        (ep_type == UsbdPipeTypeIsochronous || ep_type == UsbdPipeTypeInterrupt)) {
        ULONG mult = (ULONG)((raw_mps >> 11) & 0x03u) + 1u;
        if (mult > 3u) mult = 3u;
        return base_mps * mult;
    }

    return base_mps;
}

/* ---- WINUSB_SETUP_PACKET (8 bytes) pack / parse / validate ---- */

WASM_EXPORT BYTE WinUsb_SetupPacketDirection(BYTE request_type) {
    return (BYTE)((request_type >> 7) & 0x01u);
}

WASM_EXPORT BYTE WinUsb_SetupPacketType(BYTE request_type) {
    return (BYTE)((request_type >> 5) & 0x03u);
}

WASM_EXPORT BYTE WinUsb_SetupPacketRecipient(BYTE request_type) {
    return (BYTE)(request_type & 0x1Fu);
}

WASM_EXPORT BOOL WinUsb_PackSetupPacket(
    BYTE request_type,
    BYTE request,
    uint16_t value,
    uint16_t index,
    uint16_t length,
    BYTE *out_8bytes)
{
    if (!out_8bytes) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    out_8bytes[0] = request_type;
    out_8bytes[1] = request;
    wr_u16le(out_8bytes + 2, value);
    wr_u16le(out_8bytes + 4, index);
    wr_u16le(out_8bytes + 6, length);
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WinUsb_ParseSetupPacket(
    const BYTE *in_8bytes,
    ULONG in_len,
    BYTE *out_request_type,
    BYTE *out_request,
    uint16_t *out_value,
    uint16_t *out_index,
    uint16_t *out_length)
{
    if (!in_8bytes || in_len < USB_SETUP_PACKET_LEN) {
        g_last_error = ERROR_BAD_LENGTH;
        return FALSE;
    }
    if (out_request_type) *out_request_type = in_8bytes[0];
    if (out_request)      *out_request      = in_8bytes[1];
    if (out_value)        *out_value        = rd_u16le(in_8bytes + 2);
    if (out_index)        *out_index        = rd_u16le(in_8bytes + 4);
    if (out_length)       *out_length       = rd_u16le(in_8bytes + 6);
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WinUsb_ValidateSetupPacket(
    const BYTE *in_8bytes,
    ULONG in_len)
{
    if (!in_8bytes || in_len < USB_SETUP_PACKET_LEN) {
        g_last_error = ERROR_BAD_LENGTH;
        return FALSE;
    }
    BYTE bmReqType = in_8bytes[0];
    BYTE bRequest  = in_8bytes[1];
    uint16_t wValue  = rd_u16le(in_8bytes + 2);
    uint16_t wIndex  = rd_u16le(in_8bytes + 4);
    uint16_t wLength = rd_u16le(in_8bytes + 6);

    BYTE dir   = (BYTE)((bmReqType >> 7) & 0x01u);
    BYTE type  = (BYTE)((bmReqType >> 5) & 0x03u);
    BYTE recip = (BYTE)(bmReqType & 0x1Fu);

    /* Type 3 is reserved in USB 2.0/3.2 Table 9-2 */
    if (type == 3u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    /* Standard recipient values are 0..3 (Device, Interface, Endpoint, Other) */
    if (type == 0u && recip > 3u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    if (type == 0u) {
        /* Standard request validation (USB 2.0 Table 9-3 / 9-4) */
        switch (bRequest) {
        case USB_REQUEST_GET_STATUS:
            if (dir != 1u || wValue != 0u || wLength != 2u) {
                g_last_error = ERROR_INVALID_PARAMETER;
                return FALSE;
            }
            break;
        case USB_REQUEST_CLEAR_FEATURE:
        case USB_REQUEST_SET_FEATURE:
            if (dir != 0u || wLength != 0u) {
                g_last_error = ERROR_INVALID_PARAMETER;
                return FALSE;
            }
            break;
        case USB_REQUEST_SET_ADDRESS:
            if (dir != 0u || recip != 0u || wValue > 127u || wIndex != 0u || wLength != 0u) {
                g_last_error = ERROR_INVALID_PARAMETER;
                return FALSE;
            }
            break;
        case USB_REQUEST_GET_DESCRIPTOR:
            if (dir != 1u || recip != 0u) {
                g_last_error = ERROR_INVALID_PARAMETER;
                return FALSE;
            }
            break;
        case USB_REQUEST_SET_DESCRIPTOR:
            if (dir != 0u || recip != 0u) {
                g_last_error = ERROR_INVALID_PARAMETER;
                return FALSE;
            }
            break;
        case USB_REQUEST_GET_CONFIGURATION:
            if (dir != 1u || recip != 0u || wValue != 0u || wIndex != 0u || wLength != 1u) {
                g_last_error = ERROR_INVALID_PARAMETER;
                return FALSE;
            }
            break;
        case USB_REQUEST_SET_CONFIGURATION:
            if (dir != 0u || recip != 0u || wIndex != 0u || wLength != 0u) {
                g_last_error = ERROR_INVALID_PARAMETER;
                return FALSE;
            }
            break;
        case USB_REQUEST_GET_INTERFACE:
            if (dir != 1u || recip != 1u || wValue != 0u || wLength != 1u) {
                g_last_error = ERROR_INVALID_PARAMETER;
                return FALSE;
            }
            break;
        case USB_REQUEST_SET_INTERFACE:
            if (dir != 0u || recip != 1u || wLength != 0u) {
                g_last_error = ERROR_INVALID_PARAMETER;
                return FALSE;
            }
            break;
        case USB_REQUEST_SYNCH_FRAME:
            if (dir != 1u || recip != 2u || wValue != 0u || wLength != 2u) {
                g_last_error = ERROR_INVALID_PARAMETER;
                return FALSE;
            }
            break;
        default:
            break;
        }
    }

    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- Pipe policy validation ---- */

WASM_EXPORT BOOL WinUsb_ValidatePipePolicy(
    BYTE pipe_type,
    BYTE pipe_id,
    ULONG policy_type,
    ULONG value_len,
    const BYTE *value)
{
    if (!value) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    BOOL is_in = ((pipe_id & USB_ENDPOINT_DIRECTION_MASK) != 0u);
    BOOL is_bulk_or_int = (pipe_type == UsbdPipeTypeBulk || pipe_type == UsbdPipeTypeInterrupt);

    switch (policy_type) {
    case SHORT_PACKET_TERMINATE:
        if (value_len != 1u || value[0] > 1u || is_in || !is_bulk_or_int) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        return TRUE;

    case AUTO_CLEAR_STALL:
    case IGNORE_SHORT_PACKETS:
    case ALLOW_PARTIAL_READS:
    case AUTO_FLUSH:
    case RAW_IO:
        if (value_len != 1u || value[0] > 1u || !is_in || !is_bulk_or_int) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        return TRUE;

    case PIPE_TRANSFER_TIMEOUT: {
        if (value_len != 4u) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        ULONG timeout_ms = rd_u32le(value);
        if (timeout_ms > WINUSB_MAX_TIMEOUT_MS) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        return TRUE;
    }

    case MAXIMUM_TRANSFER_SIZE: {
        if (value_len != 4u) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        ULONG max_sz = rd_u32le(value);
        if (max_sz == 0u || max_sz > WINUSB_MAX_ALLOWED_TRANSFER_SIZE) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        return TRUE;
    }

    case RESET_PIPE_ON_RESUME:
        if (value_len != 1u || value[0] > 1u || pipe_type == UsbdPipeTypeControl) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        return TRUE;

    default:
        g_last_error = ERROR_NOT_SUPPORTED;
        return FALSE;
    }
}

/* ---- Static handle pool & WinUSB session management ---- */

typedef struct {
    BYTE     pipe_type;
    BYTE     pipe_id;
    uint16_t max_packet_size;
    BYTE     interval;
    ULONG    max_bytes_per_interval;
    BYTE     alt_setting;
    /* Per-pipe policy values */
    BYTE     short_packet_terminate;
    BYTE     auto_clear_stall;
    ULONG    transfer_timeout_ms;
    BYTE     ignore_short_packets;
    BYTE     allow_partial_reads;
    BYTE     auto_flush;
    BYTE     raw_io;
    ULONG    max_transfer_size;
    BYTE     reset_pipe_on_resume;
} WinUsbPipeEntry;

typedef struct {
    BYTE            in_use;
    BYTE            is_associated;
    BYTE            parent_slot;
    BYTE            generation;
    ULONG           device_handle;
    BYTE            speed;
    BYTE            has_device_desc;
    BYTE            device_desc[USB_DEVICE_DESC_LEN];
    ULONG           config_len;
    BYTE            config_desc[WINUSB_MAX_CONFIG_LEN];
    ULONG           bos_len;
    BYTE            bos_desc[WINUSB_MAX_BOS_LEN];
    BYTE            interface_number;
    BYTE            current_alt_setting;
    BYTE            auto_suspend;
    ULONG           suspend_delay_ms;
    ULONG           num_pipes;
    WinUsbPipeEntry pipes[WINUSB_MAX_PIPES];
} WinUsbHandleSlot;

static WinUsbHandleSlot g_handles[WINUSB_MAX_HANDLES];
static BYTE g_next_gen = 1u;

INTERNAL ULONG make_handle(BYTE slot, BYTE gen) {
    return WINUSB_HANDLE_TAG | ((ULONG)gen << 8) | (ULONG)slot;
}

INTERNAL WinUsbHandleSlot *resolve_handle(ULONG handle) {
    if ((handle & 0xFFFF0000u) != WINUSB_HANDLE_TAG) {
        g_last_error = ERROR_INVALID_HANDLE;
        return NULL;
    }
    BYTE slot = (BYTE)(handle & 0xFFu);
    BYTE gen  = (BYTE)((handle >> 8) & 0xFFu);
    if (slot >= WINUSB_MAX_HANDLES || !g_handles[slot].in_use ||
        g_handles[slot].generation != gen) {
        g_last_error = ERROR_INVALID_HANDLE;
        return NULL;
    }
    return &g_handles[slot];
}

INTERNAL void init_pipe_defaults(WinUsbPipeEntry *p) {
    p->short_packet_terminate = 0u;
    p->auto_clear_stall = 0u;
    p->transfer_timeout_ms = 0u; /* 0 = infinite */
    p->ignore_short_packets = 0u;
    p->allow_partial_reads = 1u;
    p->auto_flush = 0u;
    p->raw_io = 0u;
    p->max_transfer_size = WINUSB_DEFAULT_MAX_TRANSFER_SIZE;
    p->reset_pipe_on_resume = 0u;
}

/*
 * Indexes endpoints for every alternate setting of slot->interface_number
 * from slot->config_desc.
 */
INTERNAL void index_interface_pipes(WinUsbHandleSlot *slot) {
    slot->num_pipes = 0u;
    if (slot->config_len < USB_CONFIGURATION_DESC_LEN) {
        return;
    }
    const BYTE *base = slot->config_desc;
    const BYTE *end  = base + slot->config_len;
    const BYTE *cur  = base;
    BYTE cur_iface = 0xFFu;
    BYTE cur_alt   = 0u;

    while (cur < end && (ULONG)(end - cur) >= USB_COMMON_DESC_LEN) {
        BYTE bLength = cur[0];
        BYTE bType   = cur[1];
        if (bLength < USB_COMMON_DESC_LEN || (ULONG)bLength > (ULONG)(end - cur)) {
            break;
        }
        if (bType == USB_INTERFACE_DESCRIPTOR_TYPE && bLength >= USB_INTERFACE_DESC_LEN) {
            cur_iface = cur[2];
            cur_alt   = cur[3];
        } else if (bType == USB_ENDPOINT_DESCRIPTOR_TYPE &&
                   bLength >= USB_ENDPOINT_DESC_LEN &&
                   cur_iface == slot->interface_number &&
                   slot->num_pipes < WINUSB_MAX_PIPES) {
            const BYTE *ss_comp = NULL;
            ULONG ss_len = 0u;
            const BYTE *next = cur + bLength;
            if (next < end && (ULONG)(end - next) >= USB_SS_EP_COMPANION_LEN &&
                next[0] == USB_SS_EP_COMPANION_LEN &&
                next[1] == USB_SUPERSPEED_ENDPOINT_COMPANION_DESCRIPTOR_TYPE) {
                ss_comp = next;
                ss_len  = USB_SS_EP_COMPANION_LEN;
            }
            WinUsbPipeEntry *p = &slot->pipes[slot->num_pipes++];
            m_memset(p, 0, sizeof(*p));
            p->pipe_type = (BYTE)(cur[3] & USB_ENDPOINT_TYPE_MASK);
            p->pipe_id   = cur[2];
            p->max_packet_size = (uint16_t)(rd_u16le(cur + 4) & 0x07FFu);
            p->interval  = cur[6];
            p->alt_setting = cur_alt;
            p->max_bytes_per_interval = WinUsb_ComputeEndpointMaxBytesPerInterval(
                cur, bLength, ss_comp, ss_len, slot->speed);
            init_pipe_defaults(p);
        }
        cur += bLength;
    }
}

INTERNAL WinUsbPipeEntry *find_pipe(WinUsbHandleSlot *slot, BYTE pipe_id) {
    for (ULONG i = 0; i < slot->num_pipes; i++) {
        if (slot->pipes[i].pipe_id == pipe_id &&
            slot->pipes[i].alt_setting == slot->current_alt_setting) {
            return &slot->pipes[i];
        }
    }
    for (ULONG i = 0; i < slot->num_pipes; i++) {
        if (slot->pipes[i].pipe_id == pipe_id) {
            return &slot->pipes[i];
        }
    }
    return NULL;
}

WASM_EXPORT void WinUsb_ResetPool(void) {
    m_memset(g_handles, 0, sizeof(g_handles));
    g_next_gen = 1u;
    g_last_error = ERROR_SUCCESS;
}

WASM_EXPORT ULONG WinUsb_GetActiveHandleCount(void) {
    ULONG count = 0u;
    for (ULONG i = 0; i < WINUSB_MAX_HANDLES; i++) {
        if (g_handles[i].in_use) count++;
    }
    return count;
}

WASM_EXPORT BOOL WinUsb_Initialize(ULONG DeviceHandle, ULONG *InterfaceHandle) {
    if (!InterfaceHandle) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (DeviceHandle == 0u || DeviceHandle == 0xFFFFFFFFu) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    for (BYTE i = 0; i < WINUSB_MAX_HANDLES; i++) {
        if (!g_handles[i].in_use) {
            BYTE gen = g_next_gen++;
            if (g_next_gen == 0u) g_next_gen = 1u;
            m_memset(&g_handles[i], 0, sizeof(g_handles[i]));
            g_handles[i].in_use = 1u;
            g_handles[i].is_associated = 0u;
            g_handles[i].parent_slot = i;
            g_handles[i].generation = gen;
            g_handles[i].device_handle = DeviceHandle;
            g_handles[i].speed = WINUSB_SPEED_HIGH;
            g_handles[i].interface_number = 0u;
            g_handles[i].current_alt_setting = 0u;
            g_handles[i].auto_suspend = 0u;
            g_handles[i].suspend_delay_ms = 5000u;
            *InterfaceHandle = make_handle(i, gen);
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }
    g_last_error = ERROR_NOT_ENOUGH_MEMORY;
    return FALSE;
}

WASM_EXPORT BOOL WinUsb_Free(ULONG InterfaceHandle) {
    WinUsbHandleSlot *slot = resolve_handle(InterfaceHandle);
    if (!slot) {
        return FALSE;
    }
    BYTE slot_idx = (BYTE)(InterfaceHandle & 0xFFu);
    /* If freeing a parent handle, also release any associated child handles */
    if (!slot->is_associated) {
        for (ULONG i = 0; i < WINUSB_MAX_HANDLES; i++) {
            if (g_handles[i].in_use && g_handles[i].is_associated &&
                g_handles[i].parent_slot == slot_idx) {
                m_memset(&g_handles[i], 0, sizeof(g_handles[i]));
            }
        }
    }
    m_memset(slot, 0, sizeof(*slot));
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WinUsb_GetAssociatedInterface(
    ULONG InterfaceHandle,
    BYTE AssociatedInterfaceIndex,
    ULONG *AssociatedInterfaceHandle)
{
    if (!AssociatedInterfaceHandle) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    WinUsbHandleSlot *parent = resolve_handle(InterfaceHandle);
    if (!parent) {
        return FALSE;
    }
    BYTE target_iface = (BYTE)(parent->interface_number + 1u + AssociatedInterfaceIndex);
    if (parent->config_len >= USB_CONFIGURATION_DESC_LEN) {
        const BYTE *iface = WinUsb_ParseConfigurationDescriptor(
            parent->config_desc,
            parent->config_desc,
            (LONG)target_iface,
            0, -1, -1, -1);
        if (!iface) {
            g_last_error = ERROR_NO_MORE_ITEMS;
            return FALSE;
        }
    }
    BYTE parent_slot = (BYTE)(InterfaceHandle & 0xFFu);
    for (BYTE i = 0; i < WINUSB_MAX_HANDLES; i++) {
        if (!g_handles[i].in_use) {
            BYTE gen = g_next_gen++;
            if (g_next_gen == 0u) g_next_gen = 1u;
            m_memcpy(&g_handles[i], parent, sizeof(g_handles[i]));
            g_handles[i].in_use = 1u;
            g_handles[i].is_associated = 1u;
            g_handles[i].parent_slot = parent_slot;
            g_handles[i].generation = gen;
            g_handles[i].interface_number = target_iface;
            g_handles[i].current_alt_setting = 0u;
            index_interface_pipes(&g_handles[i]);
            *AssociatedInterfaceHandle = make_handle(i, gen);
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }
    g_last_error = ERROR_NOT_ENOUGH_MEMORY;
    return FALSE;
}

WASM_EXPORT BOOL WinUsb_SetDeviceSpeed(ULONG InterfaceHandle, BYTE Speed) {
    WinUsbHandleSlot *slot = resolve_handle(InterfaceHandle);
    if (!slot) return FALSE;
    if (Speed < WINUSB_SPEED_LOW || Speed > WINUSB_SPEED_SUPER) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    slot->speed = Speed;
    index_interface_pipes(slot);
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WinUsb_LoadDeviceDescriptor(
    ULONG InterfaceHandle,
    const BYTE *buf,
    ULONG len)
{
    WinUsbHandleSlot *slot = resolve_handle(InterfaceHandle);
    if (!slot) return FALSE;
    if (!WinUsb_ParseDeviceDescriptor(buf, len, slot->device_desc)) {
        return FALSE;
    }
    slot->has_device_desc = 1u;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WinUsb_LoadConfigDescriptor(
    ULONG InterfaceHandle,
    const BYTE *buf,
    ULONG len)
{
    WinUsbHandleSlot *slot = resolve_handle(InterfaceHandle);
    if (!slot) return FALSE;
    if (!buf || len > WINUSB_MAX_CONFIG_LEN) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!WinUsb_ParseConfigDescriptorHeader(buf, len, NULL)) {
        return FALSE;
    }
    ULONG total_len = (ULONG)rd_u16le(buf + 2);
    if (!WinUsb_ValidateDescriptorChain(buf, total_len, NULL)) {
        return FALSE;
    }
    m_memcpy(slot->config_desc, buf, total_len);
    slot->config_len = total_len;
    index_interface_pipes(slot);
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WinUsb_LoadBosDescriptor(
    ULONG InterfaceHandle,
    const BYTE *buf,
    ULONG len)
{
    WinUsbHandleSlot *slot = resolve_handle(InterfaceHandle);
    if (!slot) return FALSE;
    if (!buf || len > WINUSB_MAX_BOS_LEN) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!WinUsb_ParseBosDescriptor(buf, len, NULL)) {
        return FALSE;
    }
    ULONG total_len = (ULONG)rd_u16le(buf + 2);
    if (!WinUsb_ValidateDescriptorChain(buf, total_len, NULL)) {
        return FALSE;
    }
    m_memcpy(slot->bos_desc, buf, total_len);
    slot->bos_len = total_len;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WinUsb_QueryDeviceInformation(
    ULONG InterfaceHandle,
    ULONG InformationType,
    ULONG *BufferLength,
    BYTE *Buffer)
{
    WinUsbHandleSlot *slot = resolve_handle(InterfaceHandle);
    if (!slot) return FALSE;
    if (!BufferLength || !Buffer) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (InformationType != DEVICE_SPEED) {
        g_last_error = ERROR_NOT_SUPPORTED;
        return FALSE;
    }
    if (*BufferLength < 1u) {
        *BufferLength = 1u;
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    Buffer[0] = slot->speed;
    *BufferLength = 1u;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WinUsb_GetDescriptor(
    ULONG InterfaceHandle,
    BYTE DescriptorType,
    BYTE Index,
    uint16_t LanguageID,
    BYTE *Buffer,
    ULONG BufferLength,
    ULONG *LengthTransferred)
{
    (void)LanguageID;
    WinUsbHandleSlot *slot = resolve_handle(InterfaceHandle);
    if (!slot) return FALSE;
    if (!Buffer || !LengthTransferred) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    const BYTE *src = NULL;
    ULONG src_len = 0u;

    if (DescriptorType == USB_DEVICE_DESCRIPTOR_TYPE && Index == 0u) {
        if (!slot->has_device_desc) {
            g_last_error = ERROR_NOT_FOUND;
            return FALSE;
        }
        src = slot->device_desc;
        src_len = USB_DEVICE_DESC_LEN;
    } else if (DescriptorType == USB_CONFIGURATION_DESCRIPTOR_TYPE && Index == 0u) {
        if (slot->config_len == 0u) {
            g_last_error = ERROR_NOT_FOUND;
            return FALSE;
        }
        src = slot->config_desc;
        src_len = slot->config_len;
    } else if (DescriptorType == USB_BOS_DESCRIPTOR_TYPE && Index == 0u) {
        if (slot->bos_len == 0u) {
            g_last_error = ERROR_NOT_FOUND;
            return FALSE;
        }
        src = slot->bos_desc;
        src_len = slot->bos_len;
    } else {
        g_last_error = ERROR_NOT_FOUND;
        return FALSE;
    }

    ULONG copy_len = (BufferLength < src_len) ? BufferLength : src_len;
    m_memcpy(Buffer, src, copy_len);
    *LengthTransferred = copy_len;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WinUsb_QueryInterfaceSettings(
    ULONG InterfaceHandle,
    BYTE AlternateInterfaceNumber,
    BYTE *UsbAltInterfaceDescriptor)
{
    WinUsbHandleSlot *slot = resolve_handle(InterfaceHandle);
    if (!slot) return FALSE;
    if (!UsbAltInterfaceDescriptor) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (slot->config_len < USB_CONFIGURATION_DESC_LEN) {
        g_last_error = ERROR_NOT_FOUND;
        return FALSE;
    }
    const BYTE *iface = WinUsb_ParseConfigurationDescriptor(
        slot->config_desc,
        slot->config_desc,
        (LONG)slot->interface_number,
        (LONG)AlternateInterfaceNumber,
        -1, -1, -1);
    if (!iface) {
        g_last_error = ERROR_NO_MORE_ITEMS;
        return FALSE;
    }
    m_memcpy(UsbAltInterfaceDescriptor, iface, USB_INTERFACE_DESC_LEN);
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WinUsb_SetCurrentAlternateSetting(
    ULONG InterfaceHandle,
    BYTE SettingNumber)
{
    WinUsbHandleSlot *slot = resolve_handle(InterfaceHandle);
    if (!slot) return FALSE;
    if (slot->config_len >= USB_CONFIGURATION_DESC_LEN) {
        const BYTE *iface = WinUsb_ParseConfigurationDescriptor(
            slot->config_desc,
            slot->config_desc,
            (LONG)slot->interface_number,
            (LONG)SettingNumber,
            -1, -1, -1);
        if (!iface) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
    }
    slot->current_alt_setting = SettingNumber;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WinUsb_GetCurrentAlternateSetting(
    ULONG InterfaceHandle,
    BYTE *SettingNumber)
{
    WinUsbHandleSlot *slot = resolve_handle(InterfaceHandle);
    if (!slot) return FALSE;
    if (!SettingNumber) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    *SettingNumber = slot->current_alt_setting;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/*
 * WinUsb_QueryPipe
 * Writes WINUSB_PIPE_INFORMATION (12 bytes):
 *   [0..3] PipeType (ULONG)
 *   [4]    PipeId (UCHAR)
 *   [5]    padding
 *   [6..7] MaximumPacketSize (USHORT)
 *   [8]    Interval (UCHAR)
 *   [9..11] padding
 */
WASM_EXPORT BOOL WinUsb_QueryPipe(
    ULONG InterfaceHandle,
    BYTE AlternateInterfaceNumber,
    BYTE PipeIndex,
    BYTE *PipeInformation)
{
    WinUsbHandleSlot *slot = resolve_handle(InterfaceHandle);
    if (!slot) return FALSE;
    if (!PipeInformation) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    ULONG seen = 0u;
    for (ULONG i = 0; i < slot->num_pipes; i++) {
        if (slot->pipes[i].alt_setting == AlternateInterfaceNumber) {
            if (seen == (ULONG)PipeIndex) {
                const WinUsbPipeEntry *p = &slot->pipes[i];
                m_memset(PipeInformation, 0, 12u);
                wr_u32le(PipeInformation + 0, (ULONG)p->pipe_type);
                PipeInformation[4] = p->pipe_id;
                wr_u16le(PipeInformation + 6, p->max_packet_size);
                PipeInformation[8] = p->interval;
                g_last_error = ERROR_SUCCESS;
                return TRUE;
            }
            seen++;
        }
    }
    g_last_error = ERROR_NO_MORE_ITEMS;
    return FALSE;
}

/*
 * WinUsb_QueryPipeEx
 * Writes WINUSB_PIPE_INFORMATION_EX (16 bytes):
 *   [0..11] WINUSB_PIPE_INFORMATION
 *   [12..15] MaximumBytesPerInterval (ULONG)
 */
WASM_EXPORT BOOL WinUsb_QueryPipeEx(
    ULONG InterfaceHandle,
    BYTE AlternateInterfaceNumber,
    BYTE PipeIndex,
    BYTE *PipeInformationEx)
{
    WinUsbHandleSlot *slot = resolve_handle(InterfaceHandle);
    if (!slot) return FALSE;
    if (!PipeInformationEx) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    ULONG seen = 0u;
    for (ULONG i = 0; i < slot->num_pipes; i++) {
        if (slot->pipes[i].alt_setting == AlternateInterfaceNumber) {
            if (seen == (ULONG)PipeIndex) {
                const WinUsbPipeEntry *p = &slot->pipes[i];
                m_memset(PipeInformationEx, 0, 16u);
                wr_u32le(PipeInformationEx + 0, (ULONG)p->pipe_type);
                PipeInformationEx[4] = p->pipe_id;
                wr_u16le(PipeInformationEx + 6, p->max_packet_size);
                PipeInformationEx[8] = p->interval;
                wr_u32le(PipeInformationEx + 12, p->max_bytes_per_interval);
                g_last_error = ERROR_SUCCESS;
                return TRUE;
            }
            seen++;
        }
    }
    g_last_error = ERROR_NO_MORE_ITEMS;
    return FALSE;
}

WASM_EXPORT BOOL WinUsb_SetPipePolicy(
    ULONG InterfaceHandle,
    BYTE PipeID,
    ULONG PolicyType,
    ULONG ValueLength,
    const BYTE *Value)
{
    WinUsbHandleSlot *slot = resolve_handle(InterfaceHandle);
    if (!slot) return FALSE;
    WinUsbPipeEntry *p = find_pipe(slot, PipeID);
    if (!p) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!WinUsb_ValidatePipePolicy(p->pipe_type, p->pipe_id, PolicyType, ValueLength, Value)) {
        return FALSE;
    }
    switch (PolicyType) {
    case SHORT_PACKET_TERMINATE: p->short_packet_terminate = Value[0]; break;
    case AUTO_CLEAR_STALL:       p->auto_clear_stall = Value[0]; break;
    case PIPE_TRANSFER_TIMEOUT:  p->transfer_timeout_ms = rd_u32le(Value); break;
    case IGNORE_SHORT_PACKETS:   p->ignore_short_packets = Value[0]; break;
    case ALLOW_PARTIAL_READS:    p->allow_partial_reads = Value[0]; break;
    case AUTO_FLUSH:             p->auto_flush = Value[0]; break;
    case RAW_IO:                 p->raw_io = Value[0]; break;
    case MAXIMUM_TRANSFER_SIZE:  p->max_transfer_size = rd_u32le(Value); break;
    case RESET_PIPE_ON_RESUME:   p->reset_pipe_on_resume = Value[0]; break;
    default:
        g_last_error = ERROR_NOT_SUPPORTED;
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WinUsb_GetPipePolicy(
    ULONG InterfaceHandle,
    BYTE PipeID,
    ULONG PolicyType,
    ULONG *ValueLength,
    BYTE *Value)
{
    WinUsbHandleSlot *slot = resolve_handle(InterfaceHandle);
    if (!slot) return FALSE;
    if (!ValueLength || !Value) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    WinUsbPipeEntry *p = find_pipe(slot, PipeID);
    if (!p) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    switch (PolicyType) {
    case SHORT_PACKET_TERMINATE:
    case AUTO_CLEAR_STALL:
    case IGNORE_SHORT_PACKETS:
    case ALLOW_PARTIAL_READS:
    case AUTO_FLUSH:
    case RAW_IO:
    case RESET_PIPE_ON_RESUME:
        if (*ValueLength < 1u) {
            *ValueLength = 1u;
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return FALSE;
        }
        *ValueLength = 1u;
        if (PolicyType == SHORT_PACKET_TERMINATE) Value[0] = p->short_packet_terminate;
        else if (PolicyType == AUTO_CLEAR_STALL)  Value[0] = p->auto_clear_stall;
        else if (PolicyType == IGNORE_SHORT_PACKETS) Value[0] = p->ignore_short_packets;
        else if (PolicyType == ALLOW_PARTIAL_READS)  Value[0] = p->allow_partial_reads;
        else if (PolicyType == AUTO_FLUSH)           Value[0] = p->auto_flush;
        else if (PolicyType == RAW_IO)               Value[0] = p->raw_io;
        else                                         Value[0] = p->reset_pipe_on_resume;
        g_last_error = ERROR_SUCCESS;
        return TRUE;

    case PIPE_TRANSFER_TIMEOUT:
    case MAXIMUM_TRANSFER_SIZE:
        if (*ValueLength < 4u) {
            *ValueLength = 4u;
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return FALSE;
        }
        *ValueLength = 4u;
        wr_u32le(Value, (PolicyType == PIPE_TRANSFER_TIMEOUT)
            ? p->transfer_timeout_ms
            : p->max_transfer_size);
        g_last_error = ERROR_SUCCESS;
        return TRUE;

    default:
        g_last_error = ERROR_NOT_SUPPORTED;
        return FALSE;
    }
}

WASM_EXPORT BOOL WinUsb_SetPowerPolicy(
    ULONG InterfaceHandle,
    ULONG PolicyType,
    ULONG ValueLength,
    const BYTE *Value)
{
    WinUsbHandleSlot *slot = resolve_handle(InterfaceHandle);
    if (!slot) return FALSE;
    if (!Value) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (PolicyType == AUTO_SUSPEND) {
        if (ValueLength != 1u || Value[0] > 1u) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        slot->auto_suspend = Value[0];
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    if (PolicyType == SUSPEND_DELAY) {
        if (ValueLength != 4u) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        ULONG delay_ms = rd_u32le(Value);
        if (delay_ms > WINUSB_MAX_SUSPEND_DELAY_MS) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        slot->suspend_delay_ms = delay_ms;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    g_last_error = ERROR_NOT_SUPPORTED;
    return FALSE;
}

WASM_EXPORT BOOL WinUsb_GetPowerPolicy(
    ULONG InterfaceHandle,
    ULONG PolicyType,
    ULONG *ValueLength,
    BYTE *Value)
{
    WinUsbHandleSlot *slot = resolve_handle(InterfaceHandle);
    if (!slot) return FALSE;
    if (!ValueLength || !Value) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (PolicyType == AUTO_SUSPEND) {
        if (*ValueLength < 1u) {
            *ValueLength = 1u;
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return FALSE;
        }
        *ValueLength = 1u;
        Value[0] = slot->auto_suspend;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    if (PolicyType == SUSPEND_DELAY) {
        if (*ValueLength < 4u) {
            *ValueLength = 4u;
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return FALSE;
        }
        *ValueLength = 4u;
        wr_u32le(Value, slot->suspend_delay_ms);
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    g_last_error = ERROR_NOT_SUPPORTED;
    return FALSE;
}

WASM_EXPORT BOOL WinUsb_ControlTransfer(
    ULONG InterfaceHandle,
    const BYTE *SetupPacket,
    BYTE *Buffer,
    ULONG BufferLength,
    ULONG *LengthTransferred)
{
    WinUsbHandleSlot *slot = resolve_handle(InterfaceHandle);
    if (!slot) return FALSE;
    if (!LengthTransferred) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!WinUsb_ValidateSetupPacket(SetupPacket, USB_SETUP_PACKET_LEN)) {
        return FALSE;
    }
    BYTE bmReqType = SetupPacket[0];
    BYTE bRequest  = SetupPacket[1];
    uint16_t wValue  = rd_u16le(SetupPacket + 2);
    uint16_t wIndex  = rd_u16le(SetupPacket + 4);
    uint16_t wLength = rd_u16le(SetupPacket + 6);

    if ((ULONG)wLength > BufferLength) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (wLength > 0u && !Buffer) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    if (bmReqType == 0x80u && bRequest == USB_REQUEST_GET_DESCRIPTOR) {
        BYTE desc_type = (BYTE)((wValue >> 8) & 0xFFu);
        BYTE desc_idx  = (BYTE)(wValue & 0xFFu);
        return WinUsb_GetDescriptor(
            InterfaceHandle, desc_type, desc_idx, wIndex,
            Buffer, (ULONG)wLength, LengthTransferred);
    }
    if (bmReqType == 0x81u && bRequest == USB_REQUEST_GET_INTERFACE &&
        wIndex == (uint16_t)slot->interface_number) {
        Buffer[0] = slot->current_alt_setting;
        *LengthTransferred = 1u;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    if (bmReqType == 0x01u && bRequest == USB_REQUEST_SET_INTERFACE &&
        wIndex == (uint16_t)slot->interface_number) {
        *LengthTransferred = 0u;
        return WinUsb_SetCurrentAlternateSetting(InterfaceHandle, (BYTE)(wValue & 0xFFu));
    }

    g_last_error = ERROR_NOT_SUPPORTED;
    return FALSE;
}
