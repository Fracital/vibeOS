/*
 * Modern Windows wcnapi.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Wi-Fi Alliance Wi-Fi Simple Configuration (WSC / WPS) Technical
 *     Specification v1.0h and v2.0.5:
 *       Data Elements / TLV framing (big-endian 2-byte Type, 2-byte Length,
 *         Value bytes)
 *       Attribute Type IDs (0x1001..0x106A, Vendor Extension 0x1049)
 *       WFA Vendor Extension OUI 00:37:2A and subelements (Version2 0x00,
 *         AuthorizedMACs 0x01, Network Key Shareable 0x02, Request to Enroll
 *         0x03, Settings Delay Time 0x04)
 *       8-digit Device Password PIN checksum algorithm (10 - (sum % 10)) % 10
 *       Authentication, Encryption, Connection, Config Methods, RF Bands,
 *         Device Password ID, Message Type, Configuration State bitfields
 *       Credential (0x100E) container and M7/M8 TLV bundle layout
 *       Primary Device Type 8-byte layout (Category + OUI + Subcategory)
 *   - Windows SDK headers:
 *       wcntypes.h (WCN_ATTRIBUTE_TYPE, WCN_VALUE_TYPE_*, WCN_PASSWORD_TYPE,
 *         WCN_API_MAX_SSID_LEN, WCN_API_MAX_NETWORK_KEY_LEN, WCN_E_* codes)
 *       wcnapi.h   (IWCNDevice / IWCNConnectNotify attribute bag semantics)
 *
 * Zero imports, static pools, honest empty/unavailable wireless state,
 * no fake devices or mocks, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 / WCN types (wasm32 ILP32 ABI) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  HRESULT;
typedef uint32_t BOOL;

#define WCN_TRUE  1u
#define WCN_FALSE 0u

/* ---- Standard HRESULT / WCN error codes (wcntypes.h / winerror.h) ---- */

#define S_OK                         ((HRESULT)0x00000000)
#define S_FALSE                      ((HRESULT)0x00000001)
#define E_NOTIMPL                    ((HRESULT)0x80004001)
#define E_OUTOFMEMORY                ((HRESULT)0x8007000E)
#define E_INVALIDARG                 ((HRESULT)0x80070057)
#define E_FAIL                       ((HRESULT)0x80004005)
#define HRESULT_FROM_INSUFFICIENT    ((HRESULT)0x8007007A)
#define HRESULT_FROM_INVALID_DATA    ((HRESULT)0x8007000D)
#define HRESULT_FROM_NOT_FOUND       ((HRESULT)0x80070490)

#define WCN_E_PEER_NOT_FOUND         ((HRESULT)0x803C0001)
#define WCN_E_AUTHENTICATION_FAILED  ((HRESULT)0x803C0002)
#define WCN_E_CONNECTION_REJECTED    ((HRESULT)0x803C0003)
#define WCN_E_SESSION_TIMEDOUT       ((HRESULT)0x803C0004)
#define WCN_E_PROTOCOL_ERROR         ((HRESULT)0x803C0005)
#define WCN_E_INVALID_DATA           ((HRESULT)0x803C0006)
#define WCN_E_BUFFER_TOO_SMALL       ((HRESULT)0x803C0007)
#define WCN_E_NO_MORE_ITEMS          ((HRESULT)0x803C0008)

/* ---- WSC / WCN structural constants ---- */

#define WCN_TLV_HEADER_LEN           4u
#define WCN_WFA_SUBELEM_HEADER_LEN   2u
#define WCN_WFA_OUI_LEN              3u
#define WCN_WFA_OUI_BYTE0            0x00u
#define WCN_WFA_OUI_BYTE1            0x37u
#define WCN_WFA_OUI_BYTE2            0x2Au

#define WCN_UUID_LEN                 16u
#define WCN_NONCE_LEN                16u
#define WCN_MAC_LEN                  6u
#define WCN_PRIMARY_DEV_TYPE_LEN     8u
#define WCN_MAX_SSID_LEN             32u
#define WCN_MAX_NETWORK_KEY_LEN      64u
#define WCN_MAX_MANUFACTURER_LEN     64u
#define WCN_MAX_MODEL_NAME_LEN       32u
#define WCN_MAX_MODEL_NUMBER_LEN     32u
#define WCN_MAX_SERIAL_NUMBER_LEN    32u
#define WCN_MAX_DEVICE_NAME_LEN      32u
#define WCN_MAX_AUTHORIZED_MACS      5u
#define WCN_MAX_AUTH_MACS_BYTES      (WCN_MAX_AUTHORIZED_MACS * WCN_MAC_LEN)
#define WCN_MAX_PIN_DIGITS           8u
#define WCN_PIN_SHORT_DIGITS         4u

/* ---- WSC 1.0 / 2.0 Attribute Type IDs (wcntypes.h WCN_TYPE_*) ---- */

#define WCN_TYPE_AP_CHANNEL                  0x1001u
#define WCN_TYPE_ASSOCIATION_STATE           0x1002u
#define WCN_TYPE_AUTHENTICATION_TYPE         0x1003u
#define WCN_TYPE_AUTHENTICATION_TYPE_FLAGS   0x1004u
#define WCN_TYPE_AUTHENTICATOR               0x1005u
#define WCN_TYPE_CONFIG_METHODS              0x1008u
#define WCN_TYPE_CONFIGURATION_ERROR         0x1009u
#define WCN_TYPE_CONFIRMATION_URL4           0x100Au
#define WCN_TYPE_CONFIRMATION_URL6           0x100Bu
#define WCN_TYPE_CONNECTION_TYPE             0x100Cu
#define WCN_TYPE_CONNECTION_TYPE_FLAGS       0x100Du
#define WCN_TYPE_CREDENTIAL                  0x100Eu
#define WCN_TYPE_DEVICE_NAME                 0x1011u
#define WCN_TYPE_DEVICE_PASSWORD_ID          0x1012u
#define WCN_TYPE_E_HASH1                     0x1014u
#define WCN_TYPE_E_HASH2                     0x1015u
#define WCN_TYPE_E_SNONCE1                   0x1016u
#define WCN_TYPE_E_SNONCE2                   0x1017u
#define WCN_TYPE_ENCRYPTED_SETTINGS          0x1018u
#define WCN_TYPE_ENCRYPTION_TYPE             0x100Fu
#define WCN_TYPE_ENCRYPTION_TYPE_FLAGS       0x1010u
#define WCN_TYPE_ENROLLEE_NONCE              0x101Au
#define WCN_TYPE_FEATURE_ID                  0x101Bu
#define WCN_TYPE_IDENTITY                    0x101Cu
#define WCN_TYPE_IDENTITY_PROOF              0x101Du
#define WCN_TYPE_KEY_WRAP_AUTHENTICATOR      0x101Eu
#define WCN_TYPE_KEY_IDENTIFIER              0x101Fu
#define WCN_TYPE_MAC_ADDRESS                 0x1020u
#define WCN_TYPE_MANUFACTURER                0x1021u
#define WCN_TYPE_MESSAGE_TYPE                0x1022u
#define WCN_TYPE_MODEL_NAME                  0x1023u
#define WCN_TYPE_MODEL_NUMBER                0x1024u
#define WCN_TYPE_NETWORK_INDEX               0x1026u
#define WCN_TYPE_NETWORK_KEY                 0x1027u
#define WCN_TYPE_NETWORK_KEY_INDEX           0x1028u
#define WCN_TYPE_NEW_DEVICE_NAME             0x1029u
#define WCN_TYPE_NEW_PASSWORD                0x102Au
#define WCN_TYPE_OOB_DEVICE_PASSWORD         0x102Cu
#define WCN_TYPE_OS_VERSION                  0x102Du
#define WCN_TYPE_POWER_LEVEL                 0x102Fu
#define WCN_TYPE_PSK_CURRENT                 0x1030u
#define WCN_TYPE_PSK_MAX                     0x1031u
#define WCN_TYPE_PUBLIC_KEY                  0x1032u
#define WCN_TYPE_RADIO_ENABLED               0x1033u
#define WCN_TYPE_REBOOT                      0x1034u
#define WCN_TYPE_REGISTRAR_CURRENT           0x1035u
#define WCN_TYPE_REGISTRAR_ESTABLISHED       0x1036u
#define WCN_TYPE_REGISTRAR_LIST              0x1037u
#define WCN_TYPE_REGISTRAR_MAX               0x1038u
#define WCN_TYPE_REGISTRAR_NONCE             0x1039u
#define WCN_TYPE_REQUEST_TYPE                0x103Au
#define WCN_TYPE_RESPONSE_TYPE               0x103Bu
#define WCN_TYPE_RF_BANDS                    0x103Cu
#define WCN_TYPE_R_HASH1                     0x103Du
#define WCN_TYPE_R_HASH2                     0x103Eu
#define WCN_TYPE_R_SNONCE1                   0x103Fu
#define WCN_TYPE_R_SNONCE2                   0x1040u
#define WCN_TYPE_SELECTED_REGISTRAR          0x1041u
#define WCN_TYPE_SERIAL_NUMBER               0x1042u
#define WCN_TYPE_WIFI_PROTECTED_SETUP_STATE  0x1044u
#define WCN_TYPE_SSID                        0x1045u
#define WCN_TYPE_TOTAL_NETWORKS              0x1046u
#define WCN_TYPE_UUID_E                      0x1047u
#define WCN_TYPE_UUID_R                      0x1048u
#define WCN_TYPE_VENDOR_EXTENSION            0x1049u
#define WCN_TYPE_VERSION                     0x104Au
#define WCN_TYPE_X509_CERTIFICATE_REQUEST    0x104Bu
#define WCN_TYPE_X509_CERTIFICATE            0x104Cu
#define WCN_TYPE_EAP_IDENTITY                0x104Du
#define WCN_TYPE_MESSAGE_COUNTER             0x104Eu
#define WCN_TYPE_PUBLIC_KEY_HASH             0x104Fu
#define WCN_TYPE_REKEY_KEY                   0x1050u
#define WCN_TYPE_KEY_LIFETIME                0x1051u
#define WCN_TYPE_PERMITTED_CONFIG_METHODS    0x1052u
#define WCN_TYPE_SELECTED_REG_CONFIG_METHODS 0x1053u
#define WCN_TYPE_PRIMARY_DEVICE_TYPE         0x1054u
#define WCN_TYPE_SECONDARY_DEVICE_TYPE_LIST  0x1055u
#define WCN_TYPE_PORTABLE_DEVICE             0x1056u
#define WCN_TYPE_AP_SETUP_LOCKED             0x1057u
#define WCN_TYPE_APPLICATION_EXTENSION       0x1058u
#define WCN_TYPE_EAP_TYPE                    0x1059u
#define WCN_TYPE_INITIALIZATION_VECTOR       0x1060u
#define WCN_TYPE_KEY_PROVIDED_AUTOMATICALLY  0x1061u
#define WCN_TYPE_802_1X_ENABLED              0x1062u
#define WCN_TYPE_APPSESSIONKEY               0x1063u
#define WCN_TYPE_WEPTRANSMITKEY              0x1064u
#define WCN_TYPE_REQUESTED_DEVICE_TYPE       0x106Au

/* ---- WFA Vendor Extension (OUI 00:37:2A) Subelement IDs (WSC 2.0) ---- */

#define WCN_WFA_EXT_VERSION2                 0x00u
#define WCN_WFA_EXT_AUTHORIZED_MACS          0x01u
#define WCN_WFA_EXT_NETWORK_KEY_SHAREABLE    0x02u
#define WCN_WFA_EXT_REQUEST_TO_ENROLL        0x03u
#define WCN_WFA_EXT_SETTINGS_DELAY_TIME      0x04u
#define WCN_WFA_EXT_REG_CONFIG_METHODS       0x05u

/* ---- Bitfields and Enumerations (WSC 1.0/2.0 & wcntypes.h) ---- */

#define WCN_VALUE_AUTH_OPEN                  0x0001u
#define WCN_VALUE_AUTH_WPAPSK                0x0002u
#define WCN_VALUE_AUTH_SHARED                0x0004u
#define WCN_VALUE_AUTH_WPA                   0x0008u
#define WCN_VALUE_AUTH_WPA2                  0x0010u
#define WCN_VALUE_AUTH_WPA2PSK               0x0020u
#define WCN_VALUE_AUTH_MIXED_PSK             (WCN_VALUE_AUTH_WPAPSK | WCN_VALUE_AUTH_WPA2PSK)
#define WCN_VALUE_AUTH_MASK_V1               0x003Fu
#define WCN_VALUE_AUTH_MASK_V2               0x003Fu

#define WCN_VALUE_ENCR_NONE                  0x0001u
#define WCN_VALUE_ENCR_WEP                   0x0002u
#define WCN_VALUE_ENCR_TKIP                  0x0004u
#define WCN_VALUE_ENCR_AES                   0x0008u
#define WCN_VALUE_ENCR_MIXED_TKIP_AES        (WCN_VALUE_ENCR_TKIP | WCN_VALUE_ENCR_AES)
#define WCN_VALUE_ENCR_MASK_V1               0x000Fu
#define WCN_VALUE_ENCR_MASK_V2               0x000Fu

#define WCN_VALUE_CONN_ESS                   0x01u
#define WCN_VALUE_CONN_IBSS                  0x02u
#define WCN_VALUE_CONN_MASK                  0x03u

#define WCN_VALUE_CM_USBA                    0x0001u
#define WCN_VALUE_CM_ETHERNET                0x0002u
#define WCN_VALUE_CM_LABEL                   0x0004u
#define WCN_VALUE_CM_DISPLAY                 0x0008u
#define WCN_VALUE_CM_EXTERNAL_NFC            0x0010u
#define WCN_VALUE_CM_INTERNAL_NFC            0x0020u
#define WCN_VALUE_CM_NFC_INTERFACE           0x0040u
#define WCN_VALUE_CM_PUSHBUTTON              0x0080u
#define WCN_VALUE_CM_KEYPAD                  0x0100u
#define WCN_VALUE_CM_VIRT_PUSHBUTTON         0x0200u
#define WCN_VALUE_CM_PHYS_PUSHBUTTON         0x0400u
#define WCN_VALUE_CM_P2P_DISPLAY             0x0800u
#define WCN_VALUE_CM_VIRT_DISPLAY            0x2000u
#define WCN_VALUE_CM_PHYS_DISPLAY            0x4000u
#define WCN_VALUE_CM_MASK_V1                 0x01FFu
#define WCN_VALUE_CM_MASK_V2                 0x6FFFu

#define WCN_VALUE_RF_24GHZ                   0x01u
#define WCN_VALUE_RF_50GHZ                   0x02u
#define WCN_VALUE_RF_60GHZ                   0x04u
#define WCN_VALUE_RF_MASK                    0x07u

#define WCN_VALUE_VERSION_1_0                0x10u
#define WCN_VALUE_VERSION_2_0                0x20u

#define WCN_VALUE_SC_NOT_CONFIGURED          0x01u
#define WCN_VALUE_SC_CONFIGURED              0x02u

#define WCN_VALUE_MT_BEACON                  0x01u
#define WCN_VALUE_MT_PROBE_REQUEST           0x02u
#define WCN_VALUE_MT_PROBE_RESPONSE          0x03u
#define WCN_VALUE_MT_M1                      0x04u
#define WCN_VALUE_MT_M2                      0x05u
#define WCN_VALUE_MT_M2D                     0x06u
#define WCN_VALUE_MT_M3                      0x07u
#define WCN_VALUE_MT_M4                      0x08u
#define WCN_VALUE_MT_M5                      0x09u
#define WCN_VALUE_MT_M6                      0x0Au
#define WCN_VALUE_MT_M7                      0x0Bu
#define WCN_VALUE_MT_M8                      0x0Cu
#define WCN_VALUE_MT_ACK                     0x0Du
#define WCN_VALUE_MT_NACK                    0x0Eu
#define WCN_VALUE_MT_DONE                    0x0Fu

#define WCN_VALUE_PW_DEFAULT                 0x0000u
#define WCN_VALUE_PW_USER_SPECIFIED          0x0001u
#define WCN_VALUE_PW_MACHINE_SPECIFIED       0x0002u
#define WCN_VALUE_PW_REKEY                   0x0003u
#define WCN_VALUE_PW_PUSHBUTTON              0x0004u
#define WCN_VALUE_PW_REGISTRAR_SPECIFIED     0x0005u
#define WCN_VALUE_PW_NFC_HANDOVER            0x0007u

#define WCN_VALUE_ASSOC_NOT_ASSOCIATED       0x0000u
#define WCN_VALUE_ASSOC_CONNECTION_SUCCESS   0x0001u
#define WCN_VALUE_ASSOC_CONFIG_FAILURE       0x0002u
#define WCN_VALUE_ASSOC_IP_FAILURE           0x0003u
#define WCN_VALUE_ASSOC_CONNECTION_FAILURE   0x0004u

/* ---- Parsed TLV descriptor (12 bytes) ---- */

typedef struct {
    WORD  type;
    WORD  length;
    DWORD value_offset;
    DWORD next_offset;
} WcnTlvInfo;

/* ---- Credential structure (M7/M8 / 0x100E container) ---- */

typedef struct {
    BYTE network_index;
    BYTE network_key_index;
    BYTE key_provided_auto;
    BYTE dot1x_enabled;
    BYTE version2;
    BYTE key_shareable;
    BYTE has_mac;
    BYTE has_version2;
    BYTE has_key_shareable;
    BYTE ssid_len;
    BYTE key_len;
    BYTE _pad;
    WORD auth_type;
    WORD encr_type;
    BYTE mac[WCN_MAC_LEN];
    BYTE _pad2[2];
    BYTE ssid[WCN_MAX_SSID_LEN];
    BYTE network_key[WCN_MAX_NETWORK_KEY_LEN];
} WcnCredential;

/* ---- Static attribute bag pool ---- */

#define WCN_MAX_BAGS         8u
#define WCN_MAX_BAG_ATTRS    32u
#define WCN_MAX_ATTR_DATA    256u

typedef struct {
    BYTE in_use;
    BYTE _pad;
    WORD type;
    WORD length;
    WORD _pad2;
    BYTE data[WCN_MAX_ATTR_DATA];
} WcnBagEntry;

typedef struct {
    BYTE        in_use;
    BYTE        _pad[3];
    DWORD       count;
    WcnBagEntry entries[WCN_MAX_BAG_ATTRS];
} WcnBag;

static WcnBag g_bags[WCN_MAX_BAGS];

/* ---- Static scratch buffer for JS <-> wasm calls ---- */

#define WCN_SCRATCH_SIZE     4096u
static BYTE g_scratch[WCN_SCRATCH_SIZE];

/* ---- Internal freestanding memory helpers ---- */

INTERNAL void wcn_memcpy(void *dst, const void *src, DWORD n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    DWORD i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL void wcn_memset(void *dst, BYTE val, DWORD n) {
    BYTE *d = (BYTE *)dst;
    DWORD i;
    for (i = 0u; i < n; i++) {
        d[i] = val;
    }
}

INTERNAL int wcn_memcmp(const void *a, const void *b, DWORD n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    DWORD i;
    for (i = 0u; i < n; i++) {
        if (pa[i] != pb[i]) {
            return (int)pa[i] - (int)pb[i];
        }
    }
    return 0;
}

INTERNAL DWORD wcn_strlen(const char *s) {
    DWORD n = 0u;
    if (!s) {
        return 0u;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL WORD wcn_read_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL void wcn_write_be16(BYTE *p, WORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

INTERNAL DWORD wcn_read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8) |
           (DWORD)p[3];
}

INTERNAL void wcn_write_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL BOOL wcn_is_ascii_digit(BYTE c) {
    return (c >= (BYTE)'0' && c <= (BYTE)'9') ? WCN_TRUE : WCN_FALSE;
}

INTERNAL BOOL wcn_is_hex_ascii(const BYTE *buf, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        BYTE c = buf[i];
        BOOL ok = (c >= (BYTE)'0' && c <= (BYTE)'9') ||
                  (c >= (BYTE)'a' && c <= (BYTE)'f') ||
                  (c >= (BYTE)'A' && c <= (BYTE)'F');
        if (!ok) {
            return WCN_FALSE;
        }
    }
    return WCN_TRUE;
}

INTERNAL int wcn_is_printable_ascii(const BYTE *buf, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        if (buf[i] < 0x20u || buf[i] > 0x7Eu) {
            return 0;
        }
    }
    return 1;
}

/* ---- Scratch pool accessors ---- */

WASM_EXPORT BYTE *WcnScratchPtr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD WcnScratchSize(void) {
    return WCN_SCRATCH_SIZE;
}

/* ---- Big-endian integer helpers ---- */

WASM_EXPORT WORD WcnReadBe16(const BYTE *buf) {
    if (!buf) {
        return 0u;
    }
    return wcn_read_be16(buf);
}

WASM_EXPORT void WcnWriteBe16(BYTE *buf, WORD value) {
    if (!buf) {
        return;
    }
    wcn_write_be16(buf, value);
}

WASM_EXPORT DWORD WcnReadBe32(const BYTE *buf) {
    if (!buf) {
        return 0u;
    }
    return wcn_read_be32(buf);
}

WASM_EXPORT void WcnWriteBe32(BYTE *buf, DWORD value) {
    if (!buf) {
        return;
    }
    wcn_write_be32(buf, value);
}

/* ---- WSC 8-digit PIN checksum compute, validate, format ---- */

WASM_EXPORT DWORD WcnPinComputeChecksum(DWORD pin7) {
    DWORD accum = 0u;
    DWORD v = pin7 % 10000000u;
    while (v > 0u) {
        accum += 3u * (v % 10u);
        v /= 10u;
        accum += 1u * (v % 10u);
        v /= 10u;
    }
    return (10u - (accum % 10u)) % 10u;
}

WASM_EXPORT DWORD WcnPinMake8(DWORD pin7) {
    DWORD base = pin7 % 10000000u;
    return base * 10u + WcnPinComputeChecksum(base);
}

WASM_EXPORT BOOL WcnPinValidate(DWORD pin8) {
    DWORD base;
    DWORD check;
    if (pin8 > 99999999u) {
        return WCN_FALSE;
    }
    base = pin8 / 10u;
    check = pin8 % 10u;
    return (WcnPinComputeChecksum(base) == check) ? WCN_TRUE : WCN_FALSE;
}

/*
 * Parse a PIN string containing digits and optional '-' or ' ' separators.
 * Returns:
 *   1 if valid 8-digit PIN (checksum passes)
 *   2 if valid legacy 4-digit PIN (no checksum)
 *   0 if invalid format or bad checksum
 */
WASM_EXPORT DWORD WcnPinValidateString(const BYTE *str, DWORD len) {
    DWORD digits = 0u;
    DWORD value = 0u;
    DWORD i;
    if (!str || len == 0u) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        BYTE c = str[i];
        if (wcn_is_ascii_digit(c)) {
            if (digits >= WCN_MAX_PIN_DIGITS) {
                return 0u;
            }
            value = value * 10u + (DWORD)(c - (BYTE)'0');
            digits++;
        } else if (c == (BYTE)'-' || c == (BYTE)' ') {
            continue;
        } else {
            return 0u;
        }
    }
    if (digits == WCN_MAX_PIN_DIGITS) {
        return WcnPinValidate(value) ? 1u : 0u;
    }
    if (digits == WCN_PIN_SHORT_DIGITS) {
        return 2u;
    }
    return 0u;
}

/*
 * Formats an 8-digit PIN (including checksum) into ASCII buffer.
 * Returns bytes written (8 without dash, 9 with dash) or 0 on error.
 */
WASM_EXPORT DWORD WcnPinFormatString(DWORD pin8, BYTE with_dash, BYTE *out, DWORD out_cap) {
    DWORD needed = with_dash ? 9u : 8u;
    DWORD v;
    BYTE digits[8];
    DWORD i;
    DWORD pos = 0u;
    if (!out || out_cap < needed || pin8 > 99999999u) {
        return 0u;
    }
    v = pin8;
    for (i = 0u; i < 8u; i++) {
        digits[7u - i] = (BYTE)((BYTE)'0' + (BYTE)(v % 10u));
        v /= 10u;
    }
    for (i = 0u; i < 8u; i++) {
        if (with_dash && i == 4u) {
            out[pos++] = (BYTE)'-';
        }
        out[pos++] = digits[i];
    }
    return pos;
}

/* ---- Attribute type validation and naming ---- */

WASM_EXPORT BOOL WcnIsKnownAttributeType(WORD type) {
    switch (type) {
        case WCN_TYPE_AP_CHANNEL:
        case WCN_TYPE_ASSOCIATION_STATE:
        case WCN_TYPE_AUTHENTICATION_TYPE:
        case WCN_TYPE_AUTHENTICATION_TYPE_FLAGS:
        case WCN_TYPE_AUTHENTICATOR:
        case WCN_TYPE_CONFIG_METHODS:
        case WCN_TYPE_CONFIGURATION_ERROR:
        case WCN_TYPE_CONFIRMATION_URL4:
        case WCN_TYPE_CONFIRMATION_URL6:
        case WCN_TYPE_CONNECTION_TYPE:
        case WCN_TYPE_CONNECTION_TYPE_FLAGS:
        case WCN_TYPE_CREDENTIAL:
        case WCN_TYPE_DEVICE_NAME:
        case WCN_TYPE_DEVICE_PASSWORD_ID:
        case WCN_TYPE_E_HASH1:
        case WCN_TYPE_E_HASH2:
        case WCN_TYPE_E_SNONCE1:
        case WCN_TYPE_E_SNONCE2:
        case WCN_TYPE_ENCRYPTED_SETTINGS:
        case WCN_TYPE_ENCRYPTION_TYPE:
        case WCN_TYPE_ENCRYPTION_TYPE_FLAGS:
        case WCN_TYPE_ENROLLEE_NONCE:
        case WCN_TYPE_FEATURE_ID:
        case WCN_TYPE_IDENTITY:
        case WCN_TYPE_IDENTITY_PROOF:
        case WCN_TYPE_KEY_WRAP_AUTHENTICATOR:
        case WCN_TYPE_KEY_IDENTIFIER:
        case WCN_TYPE_MAC_ADDRESS:
        case WCN_TYPE_MANUFACTURER:
        case WCN_TYPE_MESSAGE_TYPE:
        case WCN_TYPE_MODEL_NAME:
        case WCN_TYPE_MODEL_NUMBER:
        case WCN_TYPE_NETWORK_INDEX:
        case WCN_TYPE_NETWORK_KEY:
        case WCN_TYPE_NETWORK_KEY_INDEX:
        case WCN_TYPE_NEW_DEVICE_NAME:
        case WCN_TYPE_NEW_PASSWORD:
        case WCN_TYPE_OOB_DEVICE_PASSWORD:
        case WCN_TYPE_OS_VERSION:
        case WCN_TYPE_POWER_LEVEL:
        case WCN_TYPE_PSK_CURRENT:
        case WCN_TYPE_PSK_MAX:
        case WCN_TYPE_PUBLIC_KEY:
        case WCN_TYPE_RADIO_ENABLED:
        case WCN_TYPE_REBOOT:
        case WCN_TYPE_REGISTRAR_CURRENT:
        case WCN_TYPE_REGISTRAR_ESTABLISHED:
        case WCN_TYPE_REGISTRAR_LIST:
        case WCN_TYPE_REGISTRAR_MAX:
        case WCN_TYPE_REGISTRAR_NONCE:
        case WCN_TYPE_REQUEST_TYPE:
        case WCN_TYPE_RESPONSE_TYPE:
        case WCN_TYPE_RF_BANDS:
        case WCN_TYPE_R_HASH1:
        case WCN_TYPE_R_HASH2:
        case WCN_TYPE_R_SNONCE1:
        case WCN_TYPE_R_SNONCE2:
        case WCN_TYPE_SELECTED_REGISTRAR:
        case WCN_TYPE_SERIAL_NUMBER:
        case WCN_TYPE_WIFI_PROTECTED_SETUP_STATE:
        case WCN_TYPE_SSID:
        case WCN_TYPE_TOTAL_NETWORKS:
        case WCN_TYPE_UUID_E:
        case WCN_TYPE_UUID_R:
        case WCN_TYPE_VENDOR_EXTENSION:
        case WCN_TYPE_VERSION:
        case WCN_TYPE_X509_CERTIFICATE_REQUEST:
        case WCN_TYPE_X509_CERTIFICATE:
        case WCN_TYPE_EAP_IDENTITY:
        case WCN_TYPE_MESSAGE_COUNTER:
        case WCN_TYPE_PUBLIC_KEY_HASH:
        case WCN_TYPE_REKEY_KEY:
        case WCN_TYPE_KEY_LIFETIME:
        case WCN_TYPE_PERMITTED_CONFIG_METHODS:
        case WCN_TYPE_SELECTED_REG_CONFIG_METHODS:
        case WCN_TYPE_PRIMARY_DEVICE_TYPE:
        case WCN_TYPE_SECONDARY_DEVICE_TYPE_LIST:
        case WCN_TYPE_PORTABLE_DEVICE:
        case WCN_TYPE_AP_SETUP_LOCKED:
        case WCN_TYPE_APPLICATION_EXTENSION:
        case WCN_TYPE_EAP_TYPE:
        case WCN_TYPE_INITIALIZATION_VECTOR:
        case WCN_TYPE_KEY_PROVIDED_AUTOMATICALLY:
        case WCN_TYPE_802_1X_ENABLED:
        case WCN_TYPE_APPSESSIONKEY:
        case WCN_TYPE_WEPTRANSMITKEY:
        case WCN_TYPE_REQUESTED_DEVICE_TYPE:
            return WCN_TRUE;
        default:
            return WCN_FALSE;
    }
}

INTERNAL const char *wcn_attr_name_internal(WORD type) {
    switch (type) {
        case WCN_TYPE_AP_CHANNEL:                  return "AP_CHANNEL";
        case WCN_TYPE_ASSOCIATION_STATE:           return "ASSOCIATION_STATE";
        case WCN_TYPE_AUTHENTICATION_TYPE:         return "AUTHENTICATION_TYPE";
        case WCN_TYPE_AUTHENTICATION_TYPE_FLAGS:   return "AUTHENTICATION_TYPE_FLAGS";
        case WCN_TYPE_AUTHENTICATOR:               return "AUTHENTICATOR";
        case WCN_TYPE_CONFIG_METHODS:              return "CONFIG_METHODS";
        case WCN_TYPE_CONFIGURATION_ERROR:         return "CONFIGURATION_ERROR";
        case WCN_TYPE_CONNECTION_TYPE:             return "CONNECTION_TYPE";
        case WCN_TYPE_CONNECTION_TYPE_FLAGS:       return "CONNECTION_TYPE_FLAGS";
        case WCN_TYPE_CREDENTIAL:                  return "CREDENTIAL";
        case WCN_TYPE_DEVICE_NAME:                 return "DEVICE_NAME";
        case WCN_TYPE_DEVICE_PASSWORD_ID:          return "DEVICE_PASSWORD_ID";
        case WCN_TYPE_ENCRYPTED_SETTINGS:          return "ENCRYPTED_SETTINGS";
        case WCN_TYPE_ENCRYPTION_TYPE:             return "ENCRYPTION_TYPE";
        case WCN_TYPE_ENCRYPTION_TYPE_FLAGS:       return "ENCRYPTION_TYPE_FLAGS";
        case WCN_TYPE_ENROLLEE_NONCE:              return "ENROLLEE_NONCE";
        case WCN_TYPE_KEY_WRAP_AUTHENTICATOR:      return "KEY_WRAP_AUTHENTICATOR";
        case WCN_TYPE_MAC_ADDRESS:                 return "MAC_ADDRESS";
        case WCN_TYPE_MANUFACTURER:                return "MANUFACTURER";
        case WCN_TYPE_MESSAGE_TYPE:                return "MESSAGE_TYPE";
        case WCN_TYPE_MODEL_NAME:                  return "MODEL_NAME";
        case WCN_TYPE_MODEL_NUMBER:                return "MODEL_NUMBER";
        case WCN_TYPE_NETWORK_INDEX:               return "NETWORK_INDEX";
        case WCN_TYPE_NETWORK_KEY:                 return "NETWORK_KEY";
        case WCN_TYPE_NETWORK_KEY_INDEX:           return "NETWORK_KEY_INDEX";
        case WCN_TYPE_OS_VERSION:                  return "OS_VERSION";
        case WCN_TYPE_PRIMARY_DEVICE_TYPE:         return "PRIMARY_DEVICE_TYPE";
        case WCN_TYPE_PUBLIC_KEY:                  return "PUBLIC_KEY";
        case WCN_TYPE_REGISTRAR_NONCE:             return "REGISTRAR_NONCE";
        case WCN_TYPE_REQUEST_TYPE:                return "REQUEST_TYPE";
        case WCN_TYPE_RESPONSE_TYPE:               return "RESPONSE_TYPE";
        case WCN_TYPE_RF_BANDS:                    return "RF_BANDS";
        case WCN_TYPE_SELECTED_REGISTRAR:          return "SELECTED_REGISTRAR";
        case WCN_TYPE_SERIAL_NUMBER:               return "SERIAL_NUMBER";
        case WCN_TYPE_WIFI_PROTECTED_SETUP_STATE:  return "WPS_STATE";
        case WCN_TYPE_SSID:                        return "SSID";
        case WCN_TYPE_UUID_E:                      return "UUID_E";
        case WCN_TYPE_UUID_R:                      return "UUID_R";
        case WCN_TYPE_VENDOR_EXTENSION:            return "VENDOR_EXTENSION";
        case WCN_TYPE_VERSION:                     return "VERSION";
        case WCN_TYPE_KEY_PROVIDED_AUTOMATICALLY:  return "KEY_PROVIDED_AUTOMATICALLY";
        case WCN_TYPE_802_1X_ENABLED:              return "802_1X_ENABLED";
        case WCN_TYPE_WEPTRANSMITKEY:              return "WEP_TRANSMIT_KEY";
        case WCN_TYPE_REQUESTED_DEVICE_TYPE:       return "REQUESTED_DEVICE_TYPE";
        default:                                   return "UNKNOWN";
    }
}

WASM_EXPORT DWORD WcnGetAttributeName(WORD type, BYTE *out, DWORD out_cap) {
    const char *name = wcn_attr_name_internal(type);
    DWORD len = wcn_strlen(name);
    if (!out || out_cap == 0u) {
        return len;
    }
    if (out_cap <= len) {
        return 0u;
    }
    wcn_memcpy(out, name, len);
    out[len] = 0u;
    return len;
}

/* ---- Bitfield / value validation helpers ---- */

WASM_EXPORT BOOL WcnValidateAuthType(WORD auth_type) {
    if (auth_type == 0u) {
        return WCN_FALSE;
    }
    if ((auth_type & (WORD)(~WCN_VALUE_AUTH_MASK_V2)) != 0u) {
        return WCN_FALSE;
    }
    /* Single bit or standard WPAPSK|WPA2PSK mixed mode */
    if ((auth_type & (auth_type - 1u)) == 0u) {
        return WCN_TRUE;
    }
    return (auth_type == WCN_VALUE_AUTH_MIXED_PSK) ? WCN_TRUE : WCN_FALSE;
}

WASM_EXPORT BOOL WcnValidateAuthFlags(WORD flags) {
    return (flags != 0u && (flags & (WORD)(~WCN_VALUE_AUTH_MASK_V2)) == 0u)
               ? WCN_TRUE
               : WCN_FALSE;
}

WASM_EXPORT BOOL WcnValidateEncryptionType(WORD encr_type) {
    if (encr_type == 0u) {
        return WCN_FALSE;
    }
    if ((encr_type & (WORD)(~WCN_VALUE_ENCR_MASK_V2)) != 0u) {
        return WCN_FALSE;
    }
    if ((encr_type & (encr_type - 1u)) == 0u) {
        return WCN_TRUE;
    }
    return (encr_type == WCN_VALUE_ENCR_MIXED_TKIP_AES) ? WCN_TRUE : WCN_FALSE;
}

WASM_EXPORT BOOL WcnValidateEncryptionFlags(WORD flags) {
    return (flags != 0u && (flags & (WORD)(~WCN_VALUE_ENCR_MASK_V2)) == 0u)
               ? WCN_TRUE
               : WCN_FALSE;
}

WASM_EXPORT BOOL WcnValidateConfigMethods(WORD methods, BYTE is_v2) {
    WORD mask = is_v2 ? (WORD)WCN_VALUE_CM_MASK_V2 : (WORD)WCN_VALUE_CM_MASK_V1;
    return ((methods & (WORD)(~mask)) == 0u) ? WCN_TRUE : WCN_FALSE;
}

WASM_EXPORT BOOL WcnValidateAuthEncrPair(WORD auth_type, WORD encr_type) {
    if (!WcnValidateAuthType(auth_type) || !WcnValidateEncryptionType(encr_type)) {
        return WCN_FALSE;
    }
    if (auth_type == WCN_VALUE_AUTH_OPEN) {
        return (encr_type == WCN_VALUE_ENCR_NONE || encr_type == WCN_VALUE_ENCR_WEP)
                   ? WCN_TRUE
                   : WCN_FALSE;
    }
    if (auth_type == WCN_VALUE_AUTH_SHARED) {
        return (encr_type == WCN_VALUE_ENCR_WEP) ? WCN_TRUE : WCN_FALSE;
    }
    if (auth_type == WCN_VALUE_AUTH_WPAPSK || auth_type == WCN_VALUE_AUTH_WPA) {
        return (encr_type == WCN_VALUE_ENCR_TKIP ||
                encr_type == WCN_VALUE_ENCR_AES ||
                encr_type == WCN_VALUE_ENCR_MIXED_TKIP_AES)
                   ? WCN_TRUE
                   : WCN_FALSE;
    }
    if (auth_type == WCN_VALUE_AUTH_WPA2PSK ||
        auth_type == WCN_VALUE_AUTH_WPA2 ||
        auth_type == WCN_VALUE_AUTH_MIXED_PSK) {
        return (encr_type == WCN_VALUE_ENCR_AES ||
                encr_type == WCN_VALUE_ENCR_TKIP ||
                encr_type == WCN_VALUE_ENCR_MIXED_TKIP_AES)
                   ? WCN_TRUE
                   : WCN_FALSE;
    }
    return WCN_FALSE;
}

WASM_EXPORT BOOL WcnValidateNetworkKey(WORD auth_type, WORD encr_type,
                                       const BYTE *key, DWORD key_len) {
    if (encr_type == WCN_VALUE_ENCR_NONE) {
        return (key_len == 0u) ? WCN_TRUE : WCN_FALSE;
    }
    if (!key) {
        return WCN_FALSE;
    }
    if (encr_type == WCN_VALUE_ENCR_WEP) {
        /* WEP-40: 5 raw or 10 hex; WEP-104: 13 raw or 26 hex */
        if (key_len == 5u || key_len == 13u) {
            return WCN_TRUE;
        }
        if ((key_len == 10u || key_len == 26u) && wcn_is_hex_ascii(key, key_len)) {
            return WCN_TRUE;
        }
        return WCN_FALSE;
    }
    if (auth_type == WCN_VALUE_AUTH_WPAPSK ||
        auth_type == WCN_VALUE_AUTH_WPA2PSK ||
        auth_type == WCN_VALUE_AUTH_MIXED_PSK) {
        if (key_len >= 8u && key_len <= 63u) {
            return wcn_is_printable_ascii(key, key_len) ? WCN_TRUE : WCN_FALSE;
        }
        if (key_len == 64u) {
            return wcn_is_hex_ascii(key, 64u);
        }
        return WCN_FALSE;
    }
    return (key_len <= WCN_MAX_NETWORK_KEY_LEN) ? WCN_TRUE : WCN_FALSE;
}

WASM_EXPORT BOOL WcnValidateRfBands(BYTE bands) {
    return (bands != 0u && (bands & (BYTE)(~WCN_VALUE_RF_MASK)) == 0u)
               ? WCN_TRUE
               : WCN_FALSE;
}

WASM_EXPORT BOOL WcnValidateVersion(BYTE version) {
    return (version == WCN_VALUE_VERSION_1_0 || version == WCN_VALUE_VERSION_2_0)
               ? WCN_TRUE
               : WCN_FALSE;
}

WASM_EXPORT BOOL WcnValidateMessageType(BYTE msg_type) {
    return (msg_type >= WCN_VALUE_MT_BEACON && msg_type <= WCN_VALUE_MT_DONE)
               ? WCN_TRUE
               : WCN_FALSE;
}

/* ---- Single TLV attribute validation ---- */

WASM_EXPORT HRESULT WcnValidateAttribute(WORD type, const BYTE *val, DWORD len) {
    if (len > 0xFFFFu) {
        return WCN_E_INVALID_DATA;
    }
    if (len > 0u && !val) {
        return E_INVALIDARG;
    }
    switch (type) {
        case WCN_TYPE_VERSION:
            if (len != 1u || !WcnValidateVersion(val[0])) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        case WCN_TYPE_MESSAGE_TYPE:
            if (len != 1u || !WcnValidateMessageType(val[0])) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        case WCN_TYPE_WIFI_PROTECTED_SETUP_STATE:
            if (len != 1u ||
                (val[0] != WCN_VALUE_SC_NOT_CONFIGURED &&
                 val[0] != WCN_VALUE_SC_CONFIGURED)) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        case WCN_TYPE_RF_BANDS:
            if (len != 1u || !WcnValidateRfBands(val[0])) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        case WCN_TYPE_CONNECTION_TYPE:
        case WCN_TYPE_CONNECTION_TYPE_FLAGS:
            if (len != 1u || val[0] == 0u || (val[0] & (BYTE)(~WCN_VALUE_CONN_MASK)) != 0u) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        case WCN_TYPE_NETWORK_INDEX:
        case WCN_TYPE_NETWORK_KEY_INDEX:
        case WCN_TYPE_WEPTRANSMITKEY:
            if (len != 1u || val[0] == 0u) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        case WCN_TYPE_KEY_PROVIDED_AUTOMATICALLY:
        case WCN_TYPE_802_1X_ENABLED:
        case WCN_TYPE_SELECTED_REGISTRAR:
        case WCN_TYPE_AP_SETUP_LOCKED:
        case WCN_TYPE_PORTABLE_DEVICE:
            if (len != 1u || val[0] > 1u) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        case WCN_TYPE_AUTHENTICATION_TYPE:
            if (len != 2u || !WcnValidateAuthType(wcn_read_be16(val))) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        case WCN_TYPE_AUTHENTICATION_TYPE_FLAGS:
            if (len != 2u || !WcnValidateAuthFlags(wcn_read_be16(val))) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        case WCN_TYPE_ENCRYPTION_TYPE:
            if (len != 2u || !WcnValidateEncryptionType(wcn_read_be16(val))) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        case WCN_TYPE_ENCRYPTION_TYPE_FLAGS:
            if (len != 2u || !WcnValidateEncryptionFlags(wcn_read_be16(val))) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        case WCN_TYPE_CONFIG_METHODS:
        case WCN_TYPE_PERMITTED_CONFIG_METHODS:
        case WCN_TYPE_SELECTED_REG_CONFIG_METHODS:
            if (len != 2u || !WcnValidateConfigMethods(wcn_read_be16(val), 1u)) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        case WCN_TYPE_DEVICE_PASSWORD_ID:
        case WCN_TYPE_AP_CHANNEL:
        case WCN_TYPE_CONFIGURATION_ERROR:
            if (len != 2u) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        case WCN_TYPE_ASSOCIATION_STATE:
            if (len != 2u || wcn_read_be16(val) > WCN_VALUE_ASSOC_CONNECTION_FAILURE) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        case WCN_TYPE_OS_VERSION:
        case WCN_TYPE_FEATURE_ID:
        case WCN_TYPE_KEY_LIFETIME:
            if (len != 4u) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        case WCN_TYPE_MAC_ADDRESS:
            if (len != WCN_MAC_LEN) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        case WCN_TYPE_PRIMARY_DEVICE_TYPE:
        case WCN_TYPE_REQUESTED_DEVICE_TYPE:
        case WCN_TYPE_AUTHENTICATOR:
        case WCN_TYPE_KEY_WRAP_AUTHENTICATOR:
        case WCN_TYPE_MESSAGE_COUNTER:
            if (len != 8u) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        case WCN_TYPE_UUID_E:
        case WCN_TYPE_UUID_R:
        case WCN_TYPE_ENROLLEE_NONCE:
        case WCN_TYPE_REGISTRAR_NONCE:
        case WCN_TYPE_KEY_IDENTIFIER:
        case WCN_TYPE_INITIALIZATION_VECTOR:
        case WCN_TYPE_E_SNONCE1:
        case WCN_TYPE_E_SNONCE2:
        case WCN_TYPE_R_SNONCE1:
        case WCN_TYPE_R_SNONCE2:
            if (len != WCN_UUID_LEN) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        case WCN_TYPE_SSID:
            if (len == 0u || len > WCN_MAX_SSID_LEN) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        case WCN_TYPE_NETWORK_KEY:
            if (len > WCN_MAX_NETWORK_KEY_LEN) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        case WCN_TYPE_MANUFACTURER:
            if (len > WCN_MAX_MANUFACTURER_LEN) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        case WCN_TYPE_MODEL_NAME:
        case WCN_TYPE_MODEL_NUMBER:
        case WCN_TYPE_SERIAL_NUMBER:
        case WCN_TYPE_DEVICE_NAME:
        case WCN_TYPE_NEW_DEVICE_NAME:
            if (len > WCN_MAX_DEVICE_NAME_LEN) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        case WCN_TYPE_VENDOR_EXTENSION:
            if (len < WCN_WFA_OUI_LEN) {
                return WCN_E_INVALID_DATA;
            }
            return S_OK;
        default:
            return S_OK;
    }
}

/* ---- Big-endian TLV encode / decode / walk / find / validate ---- */

WASM_EXPORT DWORD WcnTlvEncode(BYTE *out, DWORD out_cap, DWORD offset,
                               WORD type, const BYTE *val, DWORD val_len) {
    DWORD needed;
    if (!out || val_len > 0xFFFFu) {
        return 0u;
    }
    if (val_len > 0u && !val) {
        return 0u;
    }
    needed = WCN_TLV_HEADER_LEN + val_len;
    if (offset > out_cap || needed > out_cap - offset) {
        return 0u;
    }
    wcn_write_be16(out + offset, type);
    wcn_write_be16(out + offset + 2u, (WORD)val_len);
    if (val_len > 0u) {
        wcn_memcpy(out + offset + WCN_TLV_HEADER_LEN, val, val_len);
    }
    return offset + needed;
}

WASM_EXPORT DWORD WcnTlvEncodeU8(BYTE *out, DWORD out_cap, DWORD offset,
                                 WORD type, BYTE value) {
    return WcnTlvEncode(out, out_cap, offset, type, &value, 1u);
}

WASM_EXPORT DWORD WcnTlvEncodeBe16(BYTE *out, DWORD out_cap, DWORD offset,
                                   WORD type, WORD value) {
    BYTE tmp[2];
    wcn_write_be16(tmp, value);
    return WcnTlvEncode(out, out_cap, offset, type, tmp, 2u);
}

WASM_EXPORT DWORD WcnTlvEncodeBe32(BYTE *out, DWORD out_cap, DWORD offset,
                                   WORD type, DWORD value) {
    BYTE tmp[4];
    wcn_write_be32(tmp, value);
    return WcnTlvEncode(out, out_cap, offset, type, tmp, 4u);
}

WASM_EXPORT HRESULT WcnTlvDecodeAt(const BYTE *buf, DWORD buf_len,
                                   DWORD offset, WcnTlvInfo *info) {
    WORD type;
    WORD length;
    DWORD val_off;
    if (!buf || !info) {
        return E_INVALIDARG;
    }
    if (offset == buf_len) {
        return WCN_E_NO_MORE_ITEMS;
    }
    if (offset > buf_len || (buf_len - offset) < WCN_TLV_HEADER_LEN) {
        return WCN_E_INVALID_DATA;
    }
    type = wcn_read_be16(buf + offset);
    length = wcn_read_be16(buf + offset + 2u);
    val_off = offset + WCN_TLV_HEADER_LEN;
    if ((DWORD)length > (buf_len - val_off)) {
        return WCN_E_INVALID_DATA;
    }
    info->type = type;
    info->length = length;
    info->value_offset = val_off;
    info->next_offset = val_off + (DWORD)length;
    return S_OK;
}

WASM_EXPORT HRESULT WcnTlvValidateBuffer(const BYTE *buf, DWORD buf_len,
                                         DWORD *out_count) {
    DWORD offset = 0u;
    DWORD count = 0u;
    WcnTlvInfo info;
    if (!buf && buf_len > 0u) {
        return E_INVALIDARG;
    }
    while (offset < buf_len) {
        HRESULT hr = WcnTlvDecodeAt(buf, buf_len, offset, &info);
        if (hr != S_OK) {
            return hr;
        }
        hr = WcnValidateAttribute(info.type, buf + info.value_offset, info.length);
        if (hr != S_OK) {
            return hr;
        }
        offset = info.next_offset;
        count++;
    }
    if (out_count) {
        *out_count = count;
    }
    return S_OK;
}

WASM_EXPORT HRESULT WcnTlvFind(const BYTE *buf, DWORD buf_len,
                               WORD target_type, DWORD occurrence,
                               WcnTlvInfo *info) {
    DWORD offset = 0u;
    DWORD seen = 0u;
    WcnTlvInfo cur;
    if (!buf || !info) {
        return E_INVALIDARG;
    }
    while (offset < buf_len) {
        HRESULT hr = WcnTlvDecodeAt(buf, buf_len, offset, &cur);
        if (hr != S_OK) {
            return hr;
        }
        if (cur.type == target_type) {
            if (seen == occurrence) {
                *info = cur;
                return S_OK;
            }
            seen++;
        }
        offset = cur.next_offset;
    }
    return HRESULT_FROM_NOT_FOUND;
}

WASM_EXPORT DWORD WcnTlvCount(const BYTE *buf, DWORD buf_len) {
    DWORD offset = 0u;
    DWORD count = 0u;
    WcnTlvInfo info;
    if (!buf) {
        return 0u;
    }
    while (offset < buf_len) {
        if (WcnTlvDecodeAt(buf, buf_len, offset, &info) != S_OK) {
            return 0u;
        }
        offset = info.next_offset;
        count++;
    }
    return count;
}

/* ---- WFA Vendor Extension (00:37:2A) pack / parse ---- */

WASM_EXPORT DWORD WcnWfaExtEncode(BYTE *out, DWORD out_cap,
                                  BYTE has_version2, BYTE version2,
                                  BYTE has_key_shareable, BYTE key_shareable,
                                  const BYTE *auth_macs, DWORD auth_mac_count,
                                  BYTE has_req_enroll, BYTE req_enroll) {
    BYTE payload[64];
    DWORD plen = 0u;
    payload[plen++] = WCN_WFA_OUI_BYTE0;
    payload[plen++] = WCN_WFA_OUI_BYTE1;
    payload[plen++] = WCN_WFA_OUI_BYTE2;

    if (has_version2) {
        payload[plen++] = WCN_WFA_EXT_VERSION2;
        payload[plen++] = 1u;
        payload[plen++] = version2;
    }
    if (auth_macs && auth_mac_count > 0u) {
        DWORD count = auth_mac_count > WCN_MAX_AUTHORIZED_MACS
                          ? WCN_MAX_AUTHORIZED_MACS
                          : auth_mac_count;
        DWORD mbytes = count * WCN_MAC_LEN;
        if (plen + WCN_WFA_SUBELEM_HEADER_LEN + mbytes > sizeof(payload)) {
            return 0u;
        }
        payload[plen++] = WCN_WFA_EXT_AUTHORIZED_MACS;
        payload[plen++] = (BYTE)mbytes;
        wcn_memcpy(payload + plen, auth_macs, mbytes);
        plen += mbytes;
    }
    if (has_key_shareable) {
        payload[plen++] = WCN_WFA_EXT_NETWORK_KEY_SHAREABLE;
        payload[plen++] = 1u;
        payload[plen++] = key_shareable ? 1u : 0u;
    }
    if (has_req_enroll) {
        payload[plen++] = WCN_WFA_EXT_REQUEST_TO_ENROLL;
        payload[plen++] = 1u;
        payload[plen++] = req_enroll ? 1u : 0u;
    }
    return WcnTlvEncode(out, out_cap, 0u, WCN_TYPE_VENDOR_EXTENSION, payload, plen);
}

WASM_EXPORT HRESULT WcnWfaExtFindSubElem(const BYTE *ext_val, DWORD ext_len,
                                         BYTE sub_id, DWORD *out_val_off,
                                         DWORD *out_val_len) {
    DWORD pos = WCN_WFA_OUI_LEN;
    if (!ext_val || !out_val_off || !out_val_len) {
        return E_INVALIDARG;
    }
    if (ext_len < WCN_WFA_OUI_LEN ||
        ext_val[0] != WCN_WFA_OUI_BYTE0 ||
        ext_val[1] != WCN_WFA_OUI_BYTE1 ||
        ext_val[2] != WCN_WFA_OUI_BYTE2) {
        return HRESULT_FROM_NOT_FOUND;
    }
    while (pos < ext_len) {
        BYTE id;
        BYTE slen;
        if ((ext_len - pos) < WCN_WFA_SUBELEM_HEADER_LEN) {
            return WCN_E_INVALID_DATA;
        }
        id = ext_val[pos];
        slen = ext_val[pos + 1u];
        pos += WCN_WFA_SUBELEM_HEADER_LEN;
        if ((DWORD)slen > (ext_len - pos)) {
            return WCN_E_INVALID_DATA;
        }
        if (id == sub_id) {
            *out_val_off = pos;
            *out_val_len = (DWORD)slen;
            return S_OK;
        }
        pos += (DWORD)slen;
    }
    return HRESULT_FROM_NOT_FOUND;
}

/* ---- Primary Device Type 8-byte helper ---- */

WASM_EXPORT DWORD WcnEncodePrimaryDeviceType(BYTE *out, DWORD out_cap,
                                             WORD category,
                                             DWORD oui_be,
                                             WORD subcategory) {
    if (!out || out_cap < WCN_PRIMARY_DEV_TYPE_LEN) {
        return 0u;
    }
    wcn_write_be16(out, category);
    wcn_write_be32(out + 2u, oui_be);
    wcn_write_be16(out + 6u, subcategory);
    return WCN_PRIMARY_DEV_TYPE_LEN;
}

/* ---- UUID-E deterministic formatting helper ---- */

WASM_EXPORT HRESULT WcnFormatUuid(const BYTE *uuid16, BYTE *out, DWORD out_cap) {
    static const BYTE hex[16] = "0123456789abcdef";
    DWORD i;
    DWORD pos = 0u;
    if (!uuid16 || !out || out_cap < 36u) {
        return E_INVALIDARG;
    }
    for (i = 0u; i < 16u; i++) {
        if (i == 4u || i == 6u || i == 8u || i == 10u) {
            out[pos++] = (BYTE)'-';
        }
        out[pos++] = hex[(uuid16[i] >> 4) & 0x0Fu];
        out[pos++] = hex[uuid16[i] & 0x0Fu];
    }
    if (out_cap >= 37u) {
        out[pos] = 0u;
    }
    return S_OK;
}

/* ---- Credential (0x100E) and M7/M8 TLV bundle builder & parser ---- */

WASM_EXPORT void WcnCredentialInit(WcnCredential *cred) {
    if (!cred) {
        return;
    }
    wcn_memset(cred, 0u, (DWORD)sizeof(WcnCredential));
    cred->network_index = 1u;
    cred->network_key_index = 1u;
    cred->auth_type = WCN_VALUE_AUTH_WPA2PSK;
    cred->encr_type = WCN_VALUE_ENCR_AES;
}

WASM_EXPORT DWORD WcnCredentialEncodeBody(const WcnCredential *cred,
                                          BYTE *out, DWORD out_cap) {
    DWORD off = 0u;
    if (!cred || !out) {
        return 0u;
    }
    if (cred->ssid_len == 0u || cred->ssid_len > WCN_MAX_SSID_LEN) {
        return 0u;
    }
    if (cred->key_len > WCN_MAX_NETWORK_KEY_LEN) {
        return 0u;
    }
    if (!WcnValidateAuthEncrPair(cred->auth_type, cred->encr_type)) {
        return 0u;
    }
    if (!WcnValidateNetworkKey(cred->auth_type, cred->encr_type,
                               cred->network_key, cred->key_len)) {
        return 0u;
    }

    off = WcnTlvEncodeU8(out, out_cap, off, WCN_TYPE_NETWORK_INDEX,
                         cred->network_index ? cred->network_index : 1u);
    if (off == 0u) return 0u;

    off = WcnTlvEncode(out, out_cap, off, WCN_TYPE_SSID,
                       cred->ssid, cred->ssid_len);
    if (off == 0u) return 0u;

    off = WcnTlvEncodeBe16(out, out_cap, off, WCN_TYPE_AUTHENTICATION_TYPE,
                           cred->auth_type);
    if (off == 0u) return 0u;

    off = WcnTlvEncodeBe16(out, out_cap, off, WCN_TYPE_ENCRYPTION_TYPE,
                           cred->encr_type);
    if (off == 0u) return 0u;

    if (cred->network_key_index != 0u) {
        off = WcnTlvEncodeU8(out, out_cap, off, WCN_TYPE_NETWORK_KEY_INDEX,
                             cred->network_key_index);
        if (off == 0u) return 0u;
    }

    off = WcnTlvEncode(out, out_cap, off, WCN_TYPE_NETWORK_KEY,
                       cred->network_key, cred->key_len);
    if (off == 0u) return 0u;

    if (cred->has_mac) {
        off = WcnTlvEncode(out, out_cap, off, WCN_TYPE_MAC_ADDRESS,
                           cred->mac, WCN_MAC_LEN);
        if (off == 0u) return 0u;
    }

    if (cred->key_provided_auto) {
        off = WcnTlvEncodeU8(out, out_cap, off, WCN_TYPE_KEY_PROVIDED_AUTOMATICALLY, 1u);
        if (off == 0u) return 0u;
    }

    if (cred->dot1x_enabled) {
        off = WcnTlvEncodeU8(out, out_cap, off, WCN_TYPE_802_1X_ENABLED, 1u);
        if (off == 0u) return 0u;
    }

    if (cred->has_version2 || cred->has_key_shareable) {
        BYTE ext_buf[32];
        DWORD ext_len = WcnWfaExtEncode(ext_buf, (DWORD)sizeof(ext_buf),
                                        cred->has_version2, cred->version2,
                                        cred->has_key_shareable, cred->key_shareable,
                                        NULL, 0u, 0u, 0u);
        if (ext_len == 0u || ext_len > out_cap - off) {
            return 0u;
        }
        wcn_memcpy(out + off, ext_buf, ext_len);
        off += ext_len;
    }
    return off;
}

WASM_EXPORT DWORD WcnCredentialEncodeTlv(const WcnCredential *cred,
                                         BYTE *out, DWORD out_cap) {
    BYTE body[256];
    DWORD body_len = WcnCredentialEncodeBody(cred, body, (DWORD)sizeof(body));
    if (body_len == 0u) {
        return 0u;
    }
    return WcnTlvEncode(out, out_cap, 0u, WCN_TYPE_CREDENTIAL, body, body_len);
}

WASM_EXPORT HRESULT WcnCredentialDecodeBody(const BYTE *buf, DWORD buf_len,
                                            WcnCredential *cred) {
    DWORD off = 0u;
    BYTE saw_ssid = 0u;
    BYTE saw_auth = 0u;
    BYTE saw_encr = 0u;
    WcnTlvInfo info;

    if (!buf || !cred) {
        return E_INVALIDARG;
    }
    WcnCredentialInit(cred);

    while (off < buf_len) {
        HRESULT hr = WcnTlvDecodeAt(buf, buf_len, off, &info);
        if (hr != S_OK) {
            return hr;
        }
        hr = WcnValidateAttribute(info.type, buf + info.value_offset, info.length);
        if (hr != S_OK) {
            return hr;
        }
        switch (info.type) {
            case WCN_TYPE_NETWORK_INDEX:
                cred->network_index = buf[info.value_offset];
                break;
            case WCN_TYPE_SSID:
                wcn_memcpy(cred->ssid, buf + info.value_offset, info.length);
                cred->ssid_len = (BYTE)info.length;
                saw_ssid = 1u;
                break;
            case WCN_TYPE_AUTHENTICATION_TYPE:
                cred->auth_type = wcn_read_be16(buf + info.value_offset);
                saw_auth = 1u;
                break;
            case WCN_TYPE_ENCRYPTION_TYPE:
                cred->encr_type = wcn_read_be16(buf + info.value_offset);
                saw_encr = 1u;
                break;
            case WCN_TYPE_NETWORK_KEY_INDEX:
                cred->network_key_index = buf[info.value_offset];
                break;
            case WCN_TYPE_NETWORK_KEY:
                wcn_memcpy(cred->network_key, buf + info.value_offset, info.length);
                cred->key_len = (BYTE)info.length;
                break;
            case WCN_TYPE_MAC_ADDRESS:
                wcn_memcpy(cred->mac, buf + info.value_offset, WCN_MAC_LEN);
                cred->has_mac = 1u;
                break;
            case WCN_TYPE_KEY_PROVIDED_AUTOMATICALLY:
                cred->key_provided_auto = buf[info.value_offset];
                break;
            case WCN_TYPE_802_1X_ENABLED:
                cred->dot1x_enabled = buf[info.value_offset];
                break;
            case WCN_TYPE_VENDOR_EXTENSION: {
                DWORD sub_off = 0u;
                DWORD sub_len = 0u;
                if (WcnWfaExtFindSubElem(buf + info.value_offset, info.length,
                                         WCN_WFA_EXT_VERSION2, &sub_off, &sub_len) == S_OK &&
                    sub_len == 1u) {
                    cred->has_version2 = 1u;
                    cred->version2 = buf[info.value_offset + sub_off];
                }
                if (WcnWfaExtFindSubElem(buf + info.value_offset, info.length,
                                         WCN_WFA_EXT_NETWORK_KEY_SHAREABLE, &sub_off, &sub_len) == S_OK &&
                    sub_len == 1u) {
                    cred->has_key_shareable = 1u;
                    cred->key_shareable = buf[info.value_offset + sub_off];
                }
                break;
            }
            default:
                break;
        }
        off = info.next_offset;
    }

    if (!saw_ssid || !saw_auth || !saw_encr) {
        return WCN_E_INVALID_DATA;
    }
    if (!WcnValidateAuthEncrPair(cred->auth_type, cred->encr_type)) {
        return WCN_E_INVALID_DATA;
    }
    if (!WcnValidateNetworkKey(cred->auth_type, cred->encr_type,
                               cred->network_key, cred->key_len)) {
        return WCN_E_INVALID_DATA;
    }
    return S_OK;
}

/*
 * Build an M7 (msg_type = WCN_VALUE_MT_M7) or M8 (msg_type = WCN_VALUE_MT_M8)
 * TLV bundle containing Version, Message Type, Enrollee/Registrar Nonce,
 * Credential container (0x100E), and optional WFA Vendor Extension (Version2).
 */
WASM_EXPORT DWORD WcnBuildM7M8Bundle(BYTE msg_type,
                                     BYTE version2,
                                     const BYTE *nonce16,
                                     const WcnCredential *cred,
                                     BYTE *out, DWORD out_cap) {
    DWORD off = 0u;
    BYTE cred_tlv[260];
    DWORD cred_len;
    if (!nonce16 || !cred || !out) {
        return 0u;
    }
    if (msg_type != WCN_VALUE_MT_M7 && msg_type != WCN_VALUE_MT_M8) {
        return 0u;
    }
    off = WcnTlvEncodeU8(out, out_cap, off, WCN_TYPE_VERSION, WCN_VALUE_VERSION_1_0);
    if (off == 0u) return 0u;

    off = WcnTlvEncodeU8(out, out_cap, off, WCN_TYPE_MESSAGE_TYPE, msg_type);
    if (off == 0u) return 0u;

    off = WcnTlvEncode(out, out_cap, off,
                       msg_type == WCN_VALUE_MT_M7 ? WCN_TYPE_REGISTRAR_NONCE
                                                   : WCN_TYPE_ENROLLEE_NONCE,
                       nonce16, WCN_NONCE_LEN);
    if (off == 0u) return 0u;

    cred_len = WcnCredentialEncodeTlv(cred, cred_tlv, (DWORD)sizeof(cred_tlv));
    if (cred_len == 0u || cred_len > out_cap - off) {
        return 0u;
    }
    wcn_memcpy(out + off, cred_tlv, cred_len);
    off += cred_len;

    if (version2 != 0u) {
        BYTE ext_buf[32];
        DWORD ext_len = WcnWfaExtEncode(ext_buf, (DWORD)sizeof(ext_buf),
                                        1u, version2, 0u, 0u, NULL, 0u, 0u, 0u);
        if (ext_len == 0u || ext_len > out_cap - off) {
            return 0u;
        }
        wcn_memcpy(out + off, ext_buf, ext_len);
        off += ext_len;
    }
    return off;
}

WASM_EXPORT HRESULT WcnParseM7M8Bundle(const BYTE *buf, DWORD buf_len,
                                       BYTE *out_msg_type,
                                       BYTE *out_nonce16,
                                       WcnCredential *out_cred) {
    WcnTlvInfo info;
    BYTE saw_msg = 0u;
    BYTE saw_nonce = 0u;
    BYTE saw_cred = 0u;
    BYTE msg_type = 0u;
    DWORD off = 0u;

    if (!buf || !out_msg_type || !out_nonce16 || !out_cred) {
        return E_INVALIDARG;
    }

    while (off < buf_len) {
        HRESULT hr = WcnTlvDecodeAt(buf, buf_len, off, &info);
        if (hr != S_OK) {
            return hr;
        }
        if (info.type == WCN_TYPE_MESSAGE_TYPE) {
            if (info.length != 1u) {
                return WCN_E_INVALID_DATA;
            }
            msg_type = buf[info.value_offset];
            if (msg_type != WCN_VALUE_MT_M7 && msg_type != WCN_VALUE_MT_M8) {
                return WCN_E_INVALID_DATA;
            }
            *out_msg_type = msg_type;
            saw_msg = 1u;
        } else if (info.type == WCN_TYPE_REGISTRAR_NONCE ||
                   info.type == WCN_TYPE_ENROLLEE_NONCE) {
            if (info.length != WCN_NONCE_LEN) {
                return WCN_E_INVALID_DATA;
            }
            wcn_memcpy(out_nonce16, buf + info.value_offset, WCN_NONCE_LEN);
            saw_nonce = 1u;
        } else if (info.type == WCN_TYPE_CREDENTIAL) {
            hr = WcnCredentialDecodeBody(buf + info.value_offset, info.length, out_cred);
            if (hr != S_OK) {
                return hr;
            }
            saw_cred = 1u;
        }
        off = info.next_offset;
    }

    if (!saw_msg || !saw_nonce || !saw_cred) {
        return WCN_E_INVALID_DATA;
    }
    return S_OK;
}

/* ---- Static WCN attribute bag pool (IWCNDevice property bag semantics) ---- */

WASM_EXPORT DWORD WcnBagCreate(void) {
    DWORD i;
    for (i = 0u; i < WCN_MAX_BAGS; i++) {
        if (!g_bags[i].in_use) {
            wcn_memset(&g_bags[i], 0u, (DWORD)sizeof(WcnBag));
            g_bags[i].in_use = 1u;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT HRESULT WcnBagDestroy(DWORD handle) {
    DWORD idx;
    if (handle == 0u || handle > WCN_MAX_BAGS) {
        return E_INVALIDARG;
    }
    idx = handle - 1u;
    if (!g_bags[idx].in_use) {
        return E_INVALIDARG;
    }
    wcn_memset(&g_bags[idx], 0u, (DWORD)sizeof(WcnBag));
    return S_OK;
}

WASM_EXPORT HRESULT WcnBagReset(DWORD handle) {
    DWORD idx;
    if (handle == 0u || handle > WCN_MAX_BAGS) {
        return E_INVALIDARG;
    }
    idx = handle - 1u;
    if (!g_bags[idx].in_use) {
        return E_INVALIDARG;
    }
    wcn_memset(&g_bags[idx], 0u, (DWORD)sizeof(WcnBag));
    g_bags[idx].in_use = 1u;
    return S_OK;
}

WASM_EXPORT HRESULT WcnBagPutAttribute(DWORD handle, WORD type,
                                       const BYTE *val, DWORD len) {
    DWORD idx;
    DWORD i;
    int free_slot = -1;
    HRESULT hr;

    if (handle == 0u || handle > WCN_MAX_BAGS) {
        return E_INVALIDARG;
    }
    idx = handle - 1u;
    if (!g_bags[idx].in_use) {
        return E_INVALIDARG;
    }
    if (len > WCN_MAX_ATTR_DATA) {
        return WCN_E_BUFFER_TOO_SMALL;
    }
    hr = WcnValidateAttribute(type, val, len);
    if (hr != S_OK) {
        return hr;
    }
    for (i = 0u; i < WCN_MAX_BAG_ATTRS; i++) {
        if (g_bags[idx].entries[i].in_use) {
            if (g_bags[idx].entries[i].type == type) {
                if (len > 0u) {
                    wcn_memcpy(g_bags[idx].entries[i].data, val, len);
                }
                g_bags[idx].entries[i].length = (WORD)len;
                return S_OK;
            }
        } else if (free_slot < 0) {
            free_slot = (int)i;
        }
    }
    if (free_slot < 0) {
        return E_OUTOFMEMORY;
    }
    g_bags[idx].entries[free_slot].in_use = 1u;
    g_bags[idx].entries[free_slot].type = type;
    g_bags[idx].entries[free_slot].length = (WORD)len;
    if (len > 0u) {
        wcn_memcpy(g_bags[idx].entries[free_slot].data, val, len);
    }
    g_bags[idx].count++;
    return S_OK;
}

WASM_EXPORT HRESULT WcnBagGetAttribute(DWORD handle, WORD type,
                                       BYTE *out, DWORD out_cap,
                                       DWORD *out_len) {
    DWORD idx;
    DWORD i;
    if (handle == 0u || handle > WCN_MAX_BAGS) {
        return E_INVALIDARG;
    }
    idx = handle - 1u;
    if (!g_bags[idx].in_use) {
        return E_INVALIDARG;
    }
    for (i = 0u; i < WCN_MAX_BAG_ATTRS; i++) {
        if (g_bags[idx].entries[i].in_use &&
            g_bags[idx].entries[i].type == type) {
            DWORD len = g_bags[idx].entries[i].length;
            if (out_len) {
                *out_len = len;
            }
            if (!out) {
                return S_OK;
            }
            if (out_cap < len) {
                return HRESULT_FROM_INSUFFICIENT;
            }
            if (len > 0u) {
                wcn_memcpy(out, g_bags[idx].entries[i].data, len);
            }
            return S_OK;
        }
    }
    return HRESULT_FROM_NOT_FOUND;
}

WASM_EXPORT HRESULT WcnBagDeleteAttribute(DWORD handle, WORD type) {
    DWORD idx;
    DWORD i;
    if (handle == 0u || handle > WCN_MAX_BAGS) {
        return E_INVALIDARG;
    }
    idx = handle - 1u;
    if (!g_bags[idx].in_use) {
        return E_INVALIDARG;
    }
    for (i = 0u; i < WCN_MAX_BAG_ATTRS; i++) {
        if (g_bags[idx].entries[i].in_use &&
            g_bags[idx].entries[i].type == type) {
            wcn_memset(&g_bags[idx].entries[i], 0u, (DWORD)sizeof(WcnBagEntry));
            if (g_bags[idx].count > 0u) {
                g_bags[idx].count--;
            }
            return S_OK;
        }
    }
    return HRESULT_FROM_NOT_FOUND;
}

WASM_EXPORT DWORD WcnBagGetCount(DWORD handle) {
    DWORD idx;
    if (handle == 0u || handle > WCN_MAX_BAGS) {
        return 0u;
    }
    idx = handle - 1u;
    if (!g_bags[idx].in_use) {
        return 0u;
    }
    return g_bags[idx].count;
}

WASM_EXPORT DWORD WcnBagSerialize(DWORD handle, BYTE *out, DWORD out_cap) {
    DWORD idx;
    DWORD i;
    DWORD off = 0u;
    if (handle == 0u || handle > WCN_MAX_BAGS || !out) {
        return 0u;
    }
    idx = handle - 1u;
    if (!g_bags[idx].in_use) {
        return 0u;
    }
    for (i = 0u; i < WCN_MAX_BAG_ATTRS; i++) {
        if (g_bags[idx].entries[i].in_use) {
            DWORD next = WcnTlvEncode(out, out_cap, off,
                                      g_bags[idx].entries[i].type,
                                      g_bags[idx].entries[i].data,
                                      g_bags[idx].entries[i].length);
            if (next == 0u) {
                return 0u;
            }
            off = next;
        }
    }
    return off;
}

WASM_EXPORT HRESULT WcnBagDeserialize(DWORD handle, const BYTE *buf, DWORD buf_len) {
    DWORD off = 0u;
    WcnTlvInfo info;
    if (handle == 0u || handle > WCN_MAX_BAGS || (!buf && buf_len > 0u)) {
        return E_INVALIDARG;
    }
    while (off < buf_len) {
        HRESULT hr = WcnTlvDecodeAt(buf, buf_len, off, &info);
        if (hr != S_OK) {
            return hr;
        }
        hr = WcnBagPutAttribute(handle, info.type,
                                buf + info.value_offset, info.length);
        if (hr != S_OK) {
            return hr;
        }
        off = info.next_offset;
    }
    return S_OK;
}

/* ---- Honest discovery status (no fake wireless devices or stubs) ---- */

WASM_EXPORT DWORD WcnGetDeviceCount(void) {
    return 0u;
}

WASM_EXPORT HRESULT WcnCreateInstance(DWORD unused_flags) {
    (void)unused_flags;
    return E_NOTIMPL;
}
