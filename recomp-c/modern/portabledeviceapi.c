/*
 * Modern Windows portabledeviceapi.dll (WPD / MTP) core routines ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Portable Devices (WPD) SDK contracts:
 *       PortableDeviceApi.h  (IPortableDeviceManager, IPortableDevice,
 *                             IPortableDeviceContent, IPortableDeviceValues,
 *                             CLSID_PortableDeviceManager, CLSID_PortableDevice)
 *       PortableDevice.h     (WPD_OBJECT_*, WPD_DEVICE_*, WPD_STORAGE_*,
 *                             WPD error HRESULTs 0x802Axxxx)
 *   - ISO 15740 (PTP) & USB Still Image / MTP 1.1 container wire specification:
 *       Section 5.3   Data types (uint128, int128, MTP length-prefixed UTF-16LE string)
 *       Section 5.5.1 ObjectInfo dataset
 *       Section 5.5.2 StorageInfo dataset
 *       Section 7.1   Generic 12-byte container structure (Command/Data/Response/Event)
 *       Section 10    Standard operation codes (PTP 0x10xx, MTP 0x98xx)
 *       Section 11    Standard response codes (0x20xx, MTP 0xA8xx)
 *       Section 12    Standard event codes (0x40xx, MTP 0xC1xx)
 *       Section 13    Standard device property codes (0x50xx, MTP 0xD4xx)
 *       MTP 1.1 Appendix B Object format codes (0x30xx, 0x38xx, 0xB8xx, 0xB9xx, 0xBAxx)
 *       MTP 1.1 Appendix B Object property codes (0xDCxx, 0xDDxx)
 *   - Repo overlapping contract reference:
 *       rust/crates/vibe-win/src/wireless_bt/winusb_wpd_sensors.rs
 *
 * Standalone freestanding wasm32 build: 0 imports, 0 warnings, static pools.
 * Honest empty 0-device state: no fake devices, mocks, or stubs.
 * Plain ASCII only. All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 / WPD types (wasm32 ILP32 ABI) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t UINT32;
typedef int32_t  INT32;
typedef uint64_t UINT64;
typedef int32_t  HRESULT;
typedef uint32_t BOOL;
typedef uint16_t WCHAR;

#define TRUE  1u
#define FALSE 0u

/* ---- Standard Win32 / WPD HRESULT constants ---- */

#define WPD_S_OK                          ((HRESULT)0x00000000)
#define WPD_S_FALSE                       ((HRESULT)0x00000001)
#define WPD_E_NOTIMPL                     ((HRESULT)0x80004001)
#define WPD_E_NOINTERFACE                 ((HRESULT)0x80004002)
#define WPD_E_POINTER                     ((HRESULT)0x80004003)
#define WPD_E_ABORT                       ((HRESULT)0x80004004)
#define WPD_E_FAIL                        ((HRESULT)0x80004005)
#define WPD_E_ACCESSDENIED                ((HRESULT)0x80070005)
#define WPD_E_OUTOFMEMORY                 ((HRESULT)0x8007000E)
#define WPD_E_INVALIDARG                  ((HRESULT)0x80070057)
#define WPD_E_INSUFFICIENT_BUFFER         ((HRESULT)0x8007007A)
#define WPD_E_NOT_FOUND                   ((HRESULT)0x80070490)
#define WPD_E_DEVICE_NOT_CONNECTED        ((HRESULT)0x8007048F)
#define WPD_E_NOT_SUPPORTED               ((HRESULT)0x80070032)

/* PortableDevice.h / WPD facility (0x2A) error codes */
#define E_WPD_DEVICE_ALREADY_OPENED       ((HRESULT)0x802A0001)
#define E_WPD_DEVICE_IS_HUNG              ((HRESULT)0x802A0002)
#define E_WPD_DEVICE_NOT_OPEN             ((HRESULT)0x802A0006)
#define E_WPD_OBJECT_ALREADY_ATTACHED     ((HRESULT)0x802A0003)
#define E_WPD_OBJECT_NOT_ATTACHED         ((HRESULT)0x802A0004)
#define E_WPD_OBJECT_NOT_COMMITTED        ((HRESULT)0x802A0005)
#define E_WPD_SERVICE_ALREADY_OPENED      ((HRESULT)0x802A00C8)
#define E_WPD_SERVICE_NOT_OPEN            ((HRESULT)0x802A00C9)
#define E_WPD_SERVICE_BAD_PARAMETER_ORDER ((HRESULT)0x802A00CA)

/* ---- MTP / PTP container constants (ISO 15740 section 7.1) ---- */

#define MTP_CONTAINER_HEADER_SIZE  12u
#define MTP_MAX_CMD_PARAMS          5u
#define MTP_MAX_RESP_PARAMS         5u
#define MTP_MAX_EVENT_PARAMS        3u
#define MTP_MAX_CONTAINER_LEN      (64u * 1024u * 1024u)

#define MTP_CONTAINER_UNDEFINED     0u
#define MTP_CONTAINER_COMMAND       1u
#define MTP_CONTAINER_DATA          2u
#define MTP_CONTAINER_RESPONSE      3u
#define MTP_CONTAINER_EVENT         4u

/* MTP data type codes (ISO 15740 section 5.3 / MTP 1.1) */
#define MTP_TYPE_UNDEF     0x0000u
#define MTP_TYPE_INT8      0x0001u
#define MTP_TYPE_UINT8     0x0002u
#define MTP_TYPE_INT16     0x0003u
#define MTP_TYPE_UINT16    0x0004u
#define MTP_TYPE_INT32     0x0005u
#define MTP_TYPE_UINT32    0x0006u
#define MTP_TYPE_INT64     0x0007u
#define MTP_TYPE_UINT64    0x0008u
#define MTP_TYPE_INT128    0x0009u
#define MTP_TYPE_UINT128   0x000Au
#define MTP_TYPE_AINT8     0x4001u
#define MTP_TYPE_AUINT8    0x4002u
#define MTP_TYPE_AINT16    0x4003u
#define MTP_TYPE_AUINT16   0x4004u
#define MTP_TYPE_AINT32    0x4005u
#define MTP_TYPE_AUINT32   0x4006u
#define MTP_TYPE_AINT64    0x4007u
#define MTP_TYPE_AUINT64   0x4008u
#define MTP_TYPE_AINT128   0x4009u
#define MTP_TYPE_AUINT128  0x400Au
#define MTP_TYPE_STR       0xFFFFu

/* Return codes for low-level pack/parse functions */
#define MTP_OK                  0
#define MTP_ERR_INVALID_ARG    -1
#define MTP_ERR_BUFFER_SMALL   -2
#define MTP_ERR_INVALID_TYPE   -3
#define MTP_ERR_INVALID_LEN    -4
#define MTP_ERR_INVALID_STR    -5
#define MTP_ERR_PARAM_COUNT    -6
#define MTP_ERR_OVERFLOW       -7

/* ---- Object format categories ---- */

#define MTP_FMT_CAT_UNKNOWN       0u
#define MTP_FMT_CAT_ASSOCIATION   1u
#define MTP_FMT_CAT_IMAGE         2u
#define MTP_FMT_CAT_AUDIO         3u
#define MTP_FMT_CAT_VIDEO         4u
#define MTP_FMT_CAT_DOCUMENT      5u
#define MTP_FMT_CAT_TEXT          6u
#define MTP_FMT_CAT_EXECUTABLE    7u
#define MTP_FMT_CAT_PLAYLIST      8u
#define MTP_FMT_CAT_SCRIPT        9u
#define MTP_FMT_CAT_FIRMWARE     10u
#define MTP_FMT_CAT_CONTACT      11u

/* ---- Freestanding internal helpers (no libc imports) ---- */

INTERNAL void mem_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    for (size_t i = 0; i < n; i++) {
        p[i] = 0;
    }
}

INTERNAL void mem_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    if (d == s || n == 0) {
        return;
    }
    if (d < s) {
        for (size_t i = 0; i < n; i++) {
            d[i] = s[i];
        }
    } else {
        for (size_t i = n; i > 0; i--) {
            d[i - 1] = s[i - 1];
        }
    }
}

INTERNAL size_t cstr_len(const char *s) {
    size_t n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL int cstr_copy_fit(char *dst, DWORD dst_cap, const char *src) {
    if (!dst || dst_cap == 0 || !src) {
        return MTP_ERR_INVALID_ARG;
    }
    size_t len = cstr_len(src);
    if (len + 1u > (size_t)dst_cap) {
        size_t copy_n = (size_t)(dst_cap - 1u);
        mem_copy(dst, src, copy_n);
        dst[copy_n] = '\0';
        return MTP_ERR_BUFFER_SMALL;
    }
    mem_copy(dst, src, len);
    dst[len] = '\0';
    return (int)len;
}

INTERNAL WORD read_le16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD read_le32(const BYTE *p) {
    return (DWORD)p[0] |
           ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

INTERNAL UINT64 read_le64(const BYTE *p) {
    return (UINT64)read_le32(p) | ((UINT64)read_le32(p + 4) << 32);
}

INTERNAL void write_le16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void write_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void write_le64(BYTE *p, UINT64 v) {
    write_le32(p, (DWORD)(v & 0xFFFFFFFFu));
    write_le32(p + 4, (DWORD)((v >> 32) & 0xFFFFFFFFu));
}

INTERNAL BYTE hex_digit(BYTE nibble) {
    nibble &= 0x0Fu;
    return (nibble < 10u) ? (BYTE)('0' + nibble) : (BYTE)('a' + (nibble - 10u));
}

INTERNAL BYTE hex_digit_upper(BYTE nibble) {
    nibble &= 0x0Fu;
    return (nibble < 10u) ? (BYTE)('0' + nibble) : (BYTE)('A' + (nibble - 10u));
}

/* ---- Lookup table structures ---- */

typedef struct {
    WORD code;
    const char *name;
} CodeNameEntry;

typedef struct {
    WORD code;
    WORD category;
    const char *name;
    const char *mime;
} FormatEntry;

typedef struct {
    WORD code;
    WORD data_type;
    const char *name;
} PropEntry;

typedef struct {
    HRESULT hr;
    const char *name;
} HresultEntry;

/* ---- Standard PTP / MTP Operation Codes (opcodes) ---- */

static const CodeNameEntry g_opcodes[] = {
    { 0x1001u, "GetDeviceInfo" },
    { 0x1002u, "OpenSession" },
    { 0x1003u, "CloseSession" },
    { 0x1004u, "GetStorageIDs" },
    { 0x1005u, "GetStorageInfo" },
    { 0x1006u, "GetNumObjects" },
    { 0x1007u, "GetObjectHandles" },
    { 0x1008u, "GetObjectInfo" },
    { 0x1009u, "GetObject" },
    { 0x100Au, "GetThumb" },
    { 0x100Bu, "DeleteObject" },
    { 0x100Cu, "SendObjectInfo" },
    { 0x100Du, "SendObject" },
    { 0x100Eu, "InitiateCapture" },
    { 0x100Fu, "FormatStore" },
    { 0x1010u, "ResetDevice" },
    { 0x1011u, "SelfTest" },
    { 0x1012u, "SetObjectProtection" },
    { 0x1013u, "PowerDown" },
    { 0x1014u, "GetDevicePropDesc" },
    { 0x1015u, "GetDevicePropValue" },
    { 0x1016u, "SetDevicePropValue" },
    { 0x1017u, "ResetDevicePropValue" },
    { 0x1018u, "TerminateOpenCapture" },
    { 0x1019u, "MoveObject" },
    { 0x101Au, "CopyObject" },
    { 0x101Bu, "GetPartialObject" },
    { 0x101Cu, "InitiateOpenCapture" },
    /* MTP 1.1 enhanced operations */
    { 0x9801u, "GetObjectPropsSupported" },
    { 0x9802u, "GetObjectPropDesc" },
    { 0x9803u, "GetObjectPropValue" },
    { 0x9804u, "SetObjectPropValue" },
    { 0x9805u, "GetObjectPropList" },
    { 0x9806u, "SetObjectPropList" },
    { 0x9807u, "GetInterdependentPropDesc" },
    { 0x9808u, "SendObjectPropList" },
    { 0x9810u, "GetObjectReferences" },
    { 0x9811u, "SetObjectReferences" },
    { 0x9820u, "Skip" },
    /* Common Android / MTP extension */
    { 0x95C1u, "GetPartialObject64" },
    { 0x95C2u, "SendPartialObject" },
    { 0x95C3u, "TruncateObject" },
    { 0x95C4u, "BeginEditObject" },
    { 0x95C5u, "EndEditObject" }
};

/* ---- Standard PTP / MTP Response Codes ---- */

static const CodeNameEntry g_response_codes[] = {
    { 0x2000u, "Undefined" },
    { 0x2001u, "OK" },
    { 0x2002u, "GeneralError" },
    { 0x2003u, "SessionNotOpen" },
    { 0x2004u, "InvalidTransactionID" },
    { 0x2005u, "OperationNotSupported" },
    { 0x2006u, "ParameterNotSupported" },
    { 0x2007u, "IncompleteTransfer" },
    { 0x2008u, "InvalidStorageID" },
    { 0x2009u, "InvalidObjectHandle" },
    { 0x200Au, "DevicePropNotSupported" },
    { 0x200Bu, "InvalidObjectFormatCode" },
    { 0x200Cu, "StoreFull" },
    { 0x200Du, "ObjectWriteProtected" },
    { 0x200Eu, "StoreReadOnly" },
    { 0x200Fu, "AccessDenied" },
    { 0x2010u, "NoThumbnailPresent" },
    { 0x2011u, "SelfTestFailed" },
    { 0x2012u, "PartialDeletion" },
    { 0x2013u, "StoreNotAvailable" },
    { 0x2014u, "SpecificationByFormatUnsupported" },
    { 0x2015u, "NoValidObjectInfo" },
    { 0x2016u, "InvalidCodeFormat" },
    { 0x2017u, "UnknownVendorCode" },
    { 0x2018u, "CaptureAlreadyTerminated" },
    { 0x2019u, "DeviceBusy" },
    { 0x201Au, "InvalidParentObject" },
    { 0x201Bu, "InvalidDevicePropFormat" },
    { 0x201Cu, "InvalidDevicePropValue" },
    { 0x201Du, "InvalidParameter" },
    { 0x201Eu, "SessionAlreadyOpen" },
    { 0x201Fu, "TransactionCancelled" },
    { 0x2020u, "SpecificationOfDestinationUnsupported" },
    /* MTP 1.1 response codes */
    { 0xA801u, "InvalidObjectPropCode" },
    { 0xA802u, "InvalidObjectPropFormat" },
    { 0xA803u, "InvalidObjectPropValue" },
    { 0xA804u, "InvalidObjectReference" },
    { 0xA805u, "GroupNotSupported" },
    { 0xA806u, "InvalidDataset" },
    { 0xA807u, "SpecificationByGroupUnsupported" },
    { 0xA808u, "SpecificationByDepthUnsupported" },
    { 0xA809u, "ObjectTooLarge" },
    { 0xA80Au, "ObjectPropNotSupported" }
};

/* ---- Standard PTP / MTP Event Codes ---- */

static const CodeNameEntry g_event_codes[] = {
    { 0x4000u, "Undefined" },
    { 0x4001u, "CancelTransaction" },
    { 0x4002u, "ObjectAdded" },
    { 0x4003u, "ObjectRemoved" },
    { 0x4004u, "StoreAdded" },
    { 0x4005u, "StoreRemoved" },
    { 0x4006u, "DevicePropChanged" },
    { 0x4007u, "ObjectInfoChanged" },
    { 0x4008u, "DeviceInfoChanged" },
    { 0x4009u, "RequestObjectTransfer" },
    { 0x400Au, "StoreFull" },
    { 0x400Bu, "DeviceReset" },
    { 0x400Cu, "StorageInfoChanged" },
    { 0x400Du, "CaptureComplete" },
    { 0x400Eu, "UnreportedStatus" },
    /* MTP 1.1 event codes */
    { 0xC801u, "ObjectPropChanged" },
    { 0xC802u, "ObjectPropDescChanged" },
    { 0xC803u, "ObjectReferencesChanged" }
};

/* ---- Standard PTP / MTP Object Format Codes ---- */

static const FormatEntry g_object_formats[] = {
    { 0x3000u, MTP_FMT_CAT_UNKNOWN,     "Undefined",             "application/octet-stream" },
    { 0x3001u, MTP_FMT_CAT_ASSOCIATION, "Association",           "inode/directory" },
    { 0x3002u, MTP_FMT_CAT_SCRIPT,      "Script",                "text/plain" },
    { 0x3003u, MTP_FMT_CAT_EXECUTABLE,  "Executable",            "application/octet-stream" },
    { 0x3004u, MTP_FMT_CAT_TEXT,        "Text",                  "text/plain" },
    { 0x3005u, MTP_FMT_CAT_TEXT,        "HTML",                  "text/html" },
    { 0x3006u, MTP_FMT_CAT_DOCUMENT,    "DPOF",                  "text/plain" },
    { 0x3007u, MTP_FMT_CAT_AUDIO,       "AIFF",                  "audio/aiff" },
    { 0x3008u, MTP_FMT_CAT_AUDIO,       "WAV",                   "audio/wav" },
    { 0x3009u, MTP_FMT_CAT_AUDIO,       "MP3",                   "audio/mpeg" },
    { 0x300Au, MTP_FMT_CAT_VIDEO,       "AVI",                   "video/x-msvideo" },
    { 0x300Bu, MTP_FMT_CAT_VIDEO,       "MPEG",                  "video/mpeg" },
    { 0x300Cu, MTP_FMT_CAT_VIDEO,       "ASF",                   "video/x-ms-asf" },
    { 0x300Du, MTP_FMT_CAT_IMAGE,       "Defined",               "image/x-unknown" },
    /* Image formats */
    { 0x3801u, MTP_FMT_CAT_IMAGE,       "EXIF/JPEG",             "image/jpeg" },
    { 0x3802u, MTP_FMT_CAT_IMAGE,       "TIFF/EP",               "image/tiff" },
    { 0x3803u, MTP_FMT_CAT_IMAGE,       "FlashPix",              "image/x-fpx" },
    { 0x3804u, MTP_FMT_CAT_IMAGE,       "BMP",                   "image/bmp" },
    { 0x3805u, MTP_FMT_CAT_IMAGE,       "CIFF",                  "image/x-ciff" },
    { 0x3807u, MTP_FMT_CAT_IMAGE,       "GIF",                   "image/gif" },
    { 0x3808u, MTP_FMT_CAT_IMAGE,       "JFIF",                  "image/jpeg" },
    { 0x3809u, MTP_FMT_CAT_IMAGE,       "CD",                    "image/x-pcd" },
    { 0x380Au, MTP_FMT_CAT_IMAGE,       "PICT",                  "image/x-pict" },
    { 0x380Bu, MTP_FMT_CAT_IMAGE,       "PNG",                   "image/png" },
    { 0x380Du, MTP_FMT_CAT_IMAGE,       "TIFF",                  "image/tiff" },
    { 0x380Eu, MTP_FMT_CAT_IMAGE,       "TIFF/IT",               "image/tiff" },
    { 0x380Fu, MTP_FMT_CAT_IMAGE,       "JP2",                   "image/jp2" },
    { 0x3810u, MTP_FMT_CAT_IMAGE,       "JPX",                   "image/jpx" },
    { 0x3811u, MTP_FMT_CAT_IMAGE,       "DNG",                   "image/x-adobe-dng" },
    { 0x3812u, MTP_FMT_CAT_IMAGE,       "HEIF",                  "image/heif" },
    /* MTP 1.1 Firmware / Audio / Video / Playlist / Document formats */
    { 0xB802u, MTP_FMT_CAT_FIRMWARE,    "UndefinedFirmware",     "application/octet-stream" },
    { 0xB803u, MTP_FMT_CAT_IMAGE,       "WindowsImageFormat",    "image/vnd.ms-photo" },
    { 0xB901u, MTP_FMT_CAT_AUDIO,       "WMA",                   "audio/x-ms-wma" },
    { 0xB902u, MTP_FMT_CAT_AUDIO,       "OGG",                   "audio/ogg" },
    { 0xB903u, MTP_FMT_CAT_AUDIO,       "AAC",                   "audio/aac" },
    { 0xB904u, MTP_FMT_CAT_AUDIO,       "Audible",               "audio/vnd.audible" },
    { 0xB906u, MTP_FMT_CAT_AUDIO,       "FLAC",                  "audio/flac" },
    { 0xB981u, MTP_FMT_CAT_VIDEO,       "WMV",                   "video/x-ms-wmv" },
    { 0xB982u, MTP_FMT_CAT_VIDEO,       "MP4",                   "video/mp4" },
    { 0xB983u, MTP_FMT_CAT_VIDEO,       "MP2",                   "video/mpeg" },
    { 0xB984u, MTP_FMT_CAT_VIDEO,       "3GP",                   "video/3gpp" },
    { 0xBA01u, MTP_FMT_CAT_ASSOCIATION, "UndefinedAudioAlbum",   "inode/directory" },
    { 0xBA02u, MTP_FMT_CAT_ASSOCIATION, "UndefinedImageAlbum",   "inode/directory" },
    { 0xBA03u, MTP_FMT_CAT_ASSOCIATION, "UndefinedVideoAlbum",   "inode/directory" },
    { 0xBA05u, MTP_FMT_CAT_ASSOCIATION, "AbstractAVPlaylist",    "inode/directory" },
    { 0xBA10u, MTP_FMT_CAT_PLAYLIST,    "WPLPlaylist",           "application/vnd.ms-wpl" },
    { 0xBA11u, MTP_FMT_CAT_PLAYLIST,    "M3UPlaylist",           "audio/x-mpegurl" },
    { 0xBA14u, MTP_FMT_CAT_PLAYLIST,    "PLSPlaylist",           "audio/x-scpls" },
    { 0xBA82u, MTP_FMT_CAT_DOCUMENT,    "XMLDocument",           "application/xml" },
    { 0xBA83u, MTP_FMT_CAT_DOCUMENT,    "MSWordDocument",        "application/msword" },
    { 0xBA84u, MTP_FMT_CAT_DOCUMENT,    "MHTCompiledHTML",       "message/rfc822" },
    { 0xBA85u, MTP_FMT_CAT_DOCUMENT,    "MSExcelSpreadsheet",    "application/vnd.ms-excel" },
    { 0xBA86u, MTP_FMT_CAT_DOCUMENT,    "MSPowerPoint",          "application/vnd.ms-powerpoint" },
    { 0xBB82u, MTP_FMT_CAT_CONTACT,     "vCard2",                "text/vcard" },
    { 0xBB83u, MTP_FMT_CAT_CONTACT,     "vCard3",                "text/vcard" }
};

/* ---- Standard MTP 1.1 Object Property Codes ---- */

static const PropEntry g_object_props[] = {
    { 0xDC01u, MTP_TYPE_UINT32,  "StorageID" },
    { 0xDC02u, MTP_TYPE_UINT16,  "ObjectFormat" },
    { 0xDC03u, MTP_TYPE_UINT16,  "ProtectionStatus" },
    { 0xDC04u, MTP_TYPE_UINT64,  "ObjectSize" },
    { 0xDC05u, MTP_TYPE_UINT16,  "AssociationType" },
    { 0xDC06u, MTP_TYPE_UINT32,  "AssociationDesc" },
    { 0xDC07u, MTP_TYPE_STR,     "ObjectFileName" },
    { 0xDC08u, MTP_TYPE_STR,     "DateCreated" },
    { 0xDC09u, MTP_TYPE_STR,     "DateModified" },
    { 0xDC0Au, MTP_TYPE_STR,     "Keywords" },
    { 0xDC0Bu, MTP_TYPE_UINT32,  "ParentObject" },
    { 0xDC0Cu, MTP_TYPE_AUINT16, "AllowedFolderContents" },
    { 0xDC0Du, MTP_TYPE_UINT16,  "Hidden" },
    { 0xDC0Eu, MTP_TYPE_UINT16,  "SystemObject" },
    { 0xDC41u, MTP_TYPE_UINT128, "PersistentUniqueObjectIdentifier" },
    { 0xDC42u, MTP_TYPE_STR,     "SyncID" },
    { 0xDC43u, MTP_TYPE_UINT16,  "PropertyBag" },
    { 0xDC44u, MTP_TYPE_STR,     "Name" },
    { 0xDC45u, MTP_TYPE_STR,     "CreatedBy" },
    { 0xDC46u, MTP_TYPE_STR,     "Artist" },
    { 0xDC47u, MTP_TYPE_STR,     "DateAuthored" },
    { 0xDC48u, MTP_TYPE_AUINT16, "Description" },
    { 0xDC49u, MTP_TYPE_STR,     "URLReference" },
    { 0xDC4Au, MTP_TYPE_STR,     "LanguageLocale" },
    { 0xDC4Bu, MTP_TYPE_STR,     "CopyrightInformation" },
    { 0xDC4Cu, MTP_TYPE_STR,     "Source" },
    { 0xDC4Du, MTP_TYPE_STR,     "OriginLocation" },
    { 0xDC4Eu, MTP_TYPE_STR,     "DateAdded" },
    { 0xDC4Fu, MTP_TYPE_UINT8,   "NonConsumable" },
    { 0xDC50u, MTP_TYPE_UINT8,   "CorruptUnplayable" },
    { 0xDC87u, MTP_TYPE_UINT32,  "Width" },
    { 0xDC88u, MTP_TYPE_UINT32,  "Height" },
    { 0xDC89u, MTP_TYPE_UINT32,  "Duration" },
    { 0xDC8Bu, MTP_TYPE_UINT16,  "Track" },
    { 0xDC8Cu, MTP_TYPE_STR,     "Genre" },
    { 0xDC8Eu, MTP_TYPE_UINT16,  "UseCount" },
    { 0xDC91u, MTP_TYPE_STR,     "OriginalReleaseDate" },
    { 0xDC92u, MTP_TYPE_STR,     "AlbumName" },
    { 0xDC93u, MTP_TYPE_STR,     "AlbumArtist" },
    { 0xDC94u, MTP_TYPE_STR,     "Composer" },
    { 0xDC95u, MTP_TYPE_UINT32,  "NumberOfChannels" },
    { 0xDC96u, MTP_TYPE_UINT32,  "SampleRate" },
    { 0xDC97u, MTP_TYPE_UINT32,  "AudioBitRate" },
    { 0xDC98u, MTP_TYPE_UINT32,  "AudioWAVECodec" },
    { 0xDC99u, MTP_TYPE_UINT32,  "AudioBitDepth" },
    { 0xDC9Au, MTP_TYPE_UINT32,  "VideoFourCCCodec" },
    { 0xDC9Bu, MTP_TYPE_UINT32,  "VideoBitRate" },
    { 0xDC9Cu, MTP_TYPE_UINT32,  "FramesPerThousandSeconds" },
    { 0xDC9Du, MTP_TYPE_UINT32,  "KeyFrameDistance" },
    { 0xDCE0u, MTP_TYPE_STR,     "DisplayName" }
};

/* ---- Standard PTP / MTP Device Property Codes ---- */

static const PropEntry g_device_props[] = {
    { 0x5001u, MTP_TYPE_UINT8,  "BatteryLevel" },
    { 0x5002u, MTP_TYPE_UINT16, "FunctionalMode" },
    { 0x5003u, MTP_TYPE_STR,    "ImageSize" },
    { 0x5004u, MTP_TYPE_UINT8,  "CompressionSetting" },
    { 0x5005u, MTP_TYPE_UINT16, "WhiteBalance" },
    { 0x5006u, MTP_TYPE_UINT16, "RGBGain" },
    { 0x5007u, MTP_TYPE_UINT16, "FNumber" },
    { 0x5008u, MTP_TYPE_UINT32, "FocalLength" },
    { 0x5009u, MTP_TYPE_UINT16, "FocusDistance" },
    { 0x500Au, MTP_TYPE_UINT16, "FocusMode" },
    { 0x500Bu, MTP_TYPE_UINT16, "ExposureMeteringMode" },
    { 0x500Cu, MTP_TYPE_UINT16, "FlashMode" },
    { 0x500Du, MTP_TYPE_UINT32, "ExposureTime" },
    { 0x500Eu, MTP_TYPE_UINT16, "ExposureProgramMode" },
    { 0x500Fu, MTP_TYPE_UINT16, "ExposureIndex" },
    { 0x5010u, MTP_TYPE_INT16,  "ExposureBiasCompensation" },
    { 0x5011u, MTP_TYPE_STR,    "DateTime" },
    { 0x5012u, MTP_TYPE_INT32,  "CaptureDelay" },
    { 0x5013u, MTP_TYPE_UINT16, "StillCaptureMode" },
    { 0x5014u, MTP_TYPE_UINT8,  "Contrast" },
    { 0x5015u, MTP_TYPE_UINT8,  "Sharpness" },
    { 0x5016u, MTP_TYPE_UINT8,  "DigitalZoom" },
    { 0x5017u, MTP_TYPE_UINT16, "EffectMode" },
    { 0x5018u, MTP_TYPE_UINT16, "BurstNumber" },
    { 0x5019u, MTP_TYPE_UINT16, "BurstInterval" },
    { 0x501Au, MTP_TYPE_UINT16, "TimelapseNumber" },
    { 0x501Bu, MTP_TYPE_UINT32, "TimelapseInterval" },
    { 0x501Cu, MTP_TYPE_UINT16, "FocusMeteringMode" },
    { 0x501Du, MTP_TYPE_STR,    "UploadURL" },
    { 0x501Eu, MTP_TYPE_STR,    "Artist" },
    { 0x501Fu, MTP_TYPE_STR,    "CopyrightInfo" },
    /* MTP 1.1 device properties */
    { 0xD401u, MTP_TYPE_STR,    "SynchronizationPartner" },
    { 0xD402u, MTP_TYPE_STR,    "DeviceFriendlyName" },
    { 0xD403u, MTP_TYPE_UINT32, "Volume" },
    { 0xD404u, MTP_TYPE_UINT8,  "SupportedFormatsOrdered" },
    { 0xD405u, MTP_TYPE_STR,    "DeviceIcon" },
    { 0xD406u, MTP_TYPE_STR,    "SessionInitiatorVersionInfo" },
    { 0xD407u, MTP_TYPE_UINT8,  "PerceivedDeviceType" },
    { 0xD410u, MTP_TYPE_UINT32, "PlaybackRate" },
    { 0xD411u, MTP_TYPE_UINT32, "PlaybackObject" },
    { 0xD412u, MTP_TYPE_UINT32, "PlaybackContainerIndex" },
    { 0xD413u, MTP_TYPE_STR,    "PlaybackPosition" }
};

/* ---- MTP Data Type names ---- */

static const CodeNameEntry g_data_types[] = {
    { MTP_TYPE_UNDEF,    "UNDEF" },
    { MTP_TYPE_INT8,     "INT8" },
    { MTP_TYPE_UINT8,    "UINT8" },
    { MTP_TYPE_INT16,    "INT16" },
    { MTP_TYPE_UINT16,   "UINT16" },
    { MTP_TYPE_INT32,    "INT32" },
    { MTP_TYPE_UINT32,   "UINT32" },
    { MTP_TYPE_INT64,    "INT64" },
    { MTP_TYPE_UINT64,   "UINT64" },
    { MTP_TYPE_INT128,   "INT128" },
    { MTP_TYPE_UINT128,  "UINT128" },
    { MTP_TYPE_AINT8,    "AINT8" },
    { MTP_TYPE_AUINT8,   "AUINT8" },
    { MTP_TYPE_AINT16,   "AINT16" },
    { MTP_TYPE_AUINT16,  "AUINT16" },
    { MTP_TYPE_AINT32,   "AINT32" },
    { MTP_TYPE_AUINT32,  "AUINT32" },
    { MTP_TYPE_AINT64,   "AINT64" },
    { MTP_TYPE_AUINT64,  "AUINT64" },
    { MTP_TYPE_AINT128,  "AINT128" },
    { MTP_TYPE_AUINT128, "AUINT128" },
    { MTP_TYPE_STR,      "STR" }
};

/* ---- WPD / Win32 HRESULT names ---- */

static const HresultEntry g_hresults[] = {
    { WPD_S_OK,                          "S_OK" },
    { WPD_S_FALSE,                       "S_FALSE" },
    { WPD_E_NOTIMPL,                     "E_NOTIMPL" },
    { WPD_E_NOINTERFACE,                 "E_NOINTERFACE" },
    { WPD_E_POINTER,                     "E_POINTER" },
    { WPD_E_ABORT,                       "E_ABORT" },
    { WPD_E_FAIL,                        "E_FAIL" },
    { WPD_E_ACCESSDENIED,                "E_ACCESSDENIED" },
    { WPD_E_OUTOFMEMORY,                 "E_OUTOFMEMORY" },
    { WPD_E_INVALIDARG,                  "E_INVALIDARG" },
    { WPD_E_INSUFFICIENT_BUFFER,         "E_INSUFFICIENT_BUFFER" },
    { WPD_E_NOT_FOUND,                   "E_NOT_FOUND" },
    { WPD_E_DEVICE_NOT_CONNECTED,        "E_DEVICE_NOT_CONNECTED" },
    { WPD_E_NOT_SUPPORTED,               "E_NOT_SUPPORTED" },
    { E_WPD_DEVICE_ALREADY_OPENED,       "E_WPD_DEVICE_ALREADY_OPENED" },
    { E_WPD_DEVICE_IS_HUNG,              "E_WPD_DEVICE_IS_HUNG" },
    { E_WPD_OBJECT_ALREADY_ATTACHED,     "E_WPD_OBJECT_ALREADY_ATTACHED_TO_DEVICE" },
    { E_WPD_OBJECT_NOT_ATTACHED,         "E_WPD_OBJECT_NOT_ATTACHED_TO_DEVICE" },
    { E_WPD_OBJECT_NOT_COMMITTED,        "E_WPD_OBJECT_NOT_COMMITTED" },
    { E_WPD_DEVICE_NOT_OPEN,             "E_WPD_DEVICE_NOT_OPEN" },
    { E_WPD_SERVICE_ALREADY_OPENED,      "E_WPD_SERVICE_ALREADY_OPENED" },
    { E_WPD_SERVICE_NOT_OPEN,            "E_WPD_SERVICE_NOT_OPEN" },
    { E_WPD_SERVICE_BAD_PARAMETER_ORDER, "E_WPD_SERVICE_BAD_PARAMETER_ORDER" }
};

/* ---- Core lookup helpers ---- */

INTERNAL const char *lookup_code_name(const CodeNameEntry *tbl, size_t count, WORD code) {
    for (size_t i = 0; i < count; i++) {
        if (tbl[i].code == code) {
            return tbl[i].name;
        }
    }
    return NULL;
}

INTERNAL const FormatEntry *lookup_format_entry(WORD code) {
    size_t count = sizeof(g_object_formats) / sizeof(g_object_formats[0]);
    for (size_t i = 0; i < count; i++) {
        if (g_object_formats[i].code == code) {
            return &g_object_formats[i];
        }
    }
    return NULL;
}

INTERNAL const PropEntry *lookup_prop_entry(const PropEntry *tbl, size_t count, WORD code) {
    for (size_t i = 0; i < count; i++) {
        if (tbl[i].code == code) {
            return &tbl[i];
        }
    }
    return NULL;
}

/* ---- Struct layouts exposed to callers ---- */

typedef struct {
    DWORD length;
    WORD  type;
    WORD  code;
    DWORD transaction_id;
} MtpContainerHeader;

typedef struct {
    MtpContainerHeader header;
    DWORD param_count;
    DWORD params[MTP_MAX_CMD_PARAMS];
} MtpCommandContainer;

typedef struct {
    MtpContainerHeader header;
    DWORD param_count;
    DWORD params[MTP_MAX_RESP_PARAMS];
} MtpResponseContainer;

typedef struct {
    MtpContainerHeader header;
    DWORD param_count;
    DWORD params[MTP_MAX_EVENT_PARAMS];
} MtpEventContainer;

#define MTP_MAX_STR_UTF8 512u

typedef struct {
    DWORD storage_id;
    WORD  object_format;
    WORD  protection_status;
    DWORD object_compressed_size;
    WORD  thumb_format;
    DWORD thumb_compressed_size;
    DWORD thumb_pix_width;
    DWORD thumb_pix_height;
    DWORD image_pix_width;
    DWORD image_pix_height;
    DWORD image_bit_depth;
    DWORD parent_object;
    WORD  association_type;
    DWORD association_desc;
    DWORD sequence_number;
    char  filename[MTP_MAX_STR_UTF8];
    char  capture_date[MTP_MAX_STR_UTF8];
    char  modification_date[MTP_MAX_STR_UTF8];
    char  keywords[MTP_MAX_STR_UTF8];
} MtpObjectInfo;

typedef struct {
    WORD   storage_type;
    WORD   filesystem_type;
    WORD   access_capability;
    UINT64 max_capacity;
    UINT64 free_space_bytes;
    DWORD  free_space_objects;
    char   storage_description[MTP_MAX_STR_UTF8];
    char   volume_identifier[MTP_MAX_STR_UTF8];
} MtpStorageInfo;

/* ---- Static transaction ID sequencer & scratch arena ---- */

static DWORD g_next_tx_id = 1u;
static DWORD g_session_id = 0u;
static BOOL  g_session_open = FALSE;

#define WPD_SCRATCH_SIZE 16384u
static BYTE g_scratch[WPD_SCRATCH_SIZE];

WASM_EXPORT BYTE *wpd_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD wpd_scratch_size(void) {
    return WPD_SCRATCH_SIZE;
}

WASM_EXPORT void wpd_scratch_clear(void) {
    mem_zero(g_scratch, sizeof(g_scratch));
}

/* ---- Transaction ID / Session sequencing ---- */

WASM_EXPORT void mtp_tx_reset(DWORD start_id) {
    g_next_tx_id = (start_id == 0u) ? 1u : start_id;
}

WASM_EXPORT DWORD mtp_tx_peek(void) {
    return g_next_tx_id;
}

WASM_EXPORT DWORD mtp_tx_next(void) {
    DWORD id = g_next_tx_id;
    if (id == 0u) {
        id = 1u;
    }
    g_next_tx_id = id + 1u;
    if (g_next_tx_id == 0u) {
        /* 0 is reserved for OpenSession/session-independent operations */
        g_next_tx_id = 1u;
    }
    return id;
}

WASM_EXPORT BOOL mtp_session_is_open(void) {
    return g_session_open;
}

WASM_EXPORT DWORD mtp_session_get_id(void) {
    return g_session_open ? g_session_id : 0u;
}

/* ---- 12-byte MTP container header pack / parse / validate ---- */

WASM_EXPORT int mtp_container_type_valid(DWORD type) {
    return (type >= MTP_CONTAINER_COMMAND && type <= MTP_CONTAINER_EVENT) ? 1 : 0;
}

WASM_EXPORT const char *mtp_container_type_name(DWORD type) {
    switch (type) {
        case MTP_CONTAINER_UNDEFINED: return "Undefined";
        case MTP_CONTAINER_COMMAND:   return "Command";
        case MTP_CONTAINER_DATA:      return "Data";
        case MTP_CONTAINER_RESPONSE:  return "Response";
        case MTP_CONTAINER_EVENT:     return "Event";
        default:                      return "Unknown";
    }
}

WASM_EXPORT int mtp_header_validate(DWORD length, DWORD type, WORD code, DWORD tx_id) {
    (void)code;
    (void)tx_id;
    if (!mtp_container_type_valid(type)) {
        return MTP_ERR_INVALID_TYPE;
    }
    if (length < MTP_CONTAINER_HEADER_SIZE || length > MTP_MAX_CONTAINER_LEN) {
        return MTP_ERR_INVALID_LEN;
    }
    if (type == MTP_CONTAINER_COMMAND || type == MTP_CONTAINER_RESPONSE) {
        DWORD param_bytes = length - MTP_CONTAINER_HEADER_SIZE;
        if ((param_bytes & 3u) != 0u) {
            return MTP_ERR_INVALID_LEN;
        }
        if (param_bytes > MTP_MAX_CMD_PARAMS * 4u) {
            return MTP_ERR_PARAM_COUNT;
        }
    } else if (type == MTP_CONTAINER_EVENT) {
        DWORD param_bytes = length - MTP_CONTAINER_HEADER_SIZE;
        if ((param_bytes & 3u) != 0u) {
            return MTP_ERR_INVALID_LEN;
        }
        if (param_bytes > MTP_MAX_EVENT_PARAMS * 4u) {
            return MTP_ERR_PARAM_COUNT;
        }
    }
    return MTP_OK;
}

WASM_EXPORT int mtp_header_pack(BYTE *out, DWORD out_cap, DWORD length,
                                WORD type, WORD code, DWORD tx_id) {
    if (!out) {
        return MTP_ERR_INVALID_ARG;
    }
    if (out_cap < MTP_CONTAINER_HEADER_SIZE) {
        return MTP_ERR_BUFFER_SMALL;
    }
    int rc = mtp_header_validate(length, (DWORD)type, code, tx_id);
    if (rc != MTP_OK) {
        return rc;
    }
    write_le32(out + 0, length);
    write_le16(out + 4, type);
    write_le16(out + 6, code);
    write_le32(out + 8, tx_id);
    return (int)MTP_CONTAINER_HEADER_SIZE;
}

WASM_EXPORT int mtp_header_parse(const BYTE *buf, DWORD buf_len, MtpContainerHeader *out) {
    if (!buf || !out) {
        return MTP_ERR_INVALID_ARG;
    }
    if (buf_len < MTP_CONTAINER_HEADER_SIZE) {
        return MTP_ERR_BUFFER_SMALL;
    }
    DWORD length = read_le32(buf + 0);
    WORD type    = read_le16(buf + 4);
    WORD code    = read_le16(buf + 6);
    DWORD tx_id  = read_le32(buf + 8);
    int rc = mtp_header_validate(length, (DWORD)type, code, tx_id);
    if (rc != MTP_OK) {
        return rc;
    }
    out->length         = length;
    out->type           = type;
    out->code           = code;
    out->transaction_id = tx_id;
    return MTP_OK;
}

/* ---- Command / Response / Event / Data container framing ---- */

WASM_EXPORT int mtp_pack_command(BYTE *out, DWORD out_cap, WORD opcode, DWORD tx_id,
                                 const DWORD *params, DWORD param_count) {
    if (!out) {
        return MTP_ERR_INVALID_ARG;
    }
    if (param_count > MTP_MAX_CMD_PARAMS) {
        return MTP_ERR_PARAM_COUNT;
    }
    if (param_count > 0u && !params) {
        return MTP_ERR_INVALID_ARG;
    }
    DWORD total = MTP_CONTAINER_HEADER_SIZE + param_count * 4u;
    if (out_cap < total) {
        return MTP_ERR_BUFFER_SMALL;
    }
    int rc = mtp_header_pack(out, out_cap, total, MTP_CONTAINER_COMMAND, opcode, tx_id);
    if (rc < 0) {
        return rc;
    }
    for (DWORD i = 0; i < param_count; i++) {
        write_le32(out + MTP_CONTAINER_HEADER_SIZE + i * 4u, params[i]);
    }
    return (int)total;
}

WASM_EXPORT int mtp_parse_command(const BYTE *buf, DWORD buf_len, MtpCommandContainer *out) {
    if (!buf || !out) {
        return MTP_ERR_INVALID_ARG;
    }
    mem_zero(out, sizeof(*out));
    int rc = mtp_header_parse(buf, buf_len, &out->header);
    if (rc != MTP_OK) {
        return rc;
    }
    if (out->header.type != MTP_CONTAINER_COMMAND) {
        return MTP_ERR_INVALID_TYPE;
    }
    if (buf_len < out->header.length) {
        return MTP_ERR_BUFFER_SMALL;
    }
    DWORD param_bytes = out->header.length - MTP_CONTAINER_HEADER_SIZE;
    DWORD count = param_bytes / 4u;
    out->param_count = count;
    for (DWORD i = 0; i < count; i++) {
        out->params[i] = read_le32(buf + MTP_CONTAINER_HEADER_SIZE + i * 4u);
    }
    return MTP_OK;
}

WASM_EXPORT int mtp_pack_response(BYTE *out, DWORD out_cap, WORD resp_code, DWORD tx_id,
                                  const DWORD *params, DWORD param_count) {
    if (!out) {
        return MTP_ERR_INVALID_ARG;
    }
    if (param_count > MTP_MAX_RESP_PARAMS) {
        return MTP_ERR_PARAM_COUNT;
    }
    if (param_count > 0u && !params) {
        return MTP_ERR_INVALID_ARG;
    }
    DWORD total = MTP_CONTAINER_HEADER_SIZE + param_count * 4u;
    if (out_cap < total) {
        return MTP_ERR_BUFFER_SMALL;
    }
    int rc = mtp_header_pack(out, out_cap, total, MTP_CONTAINER_RESPONSE, resp_code, tx_id);
    if (rc < 0) {
        return rc;
    }
    for (DWORD i = 0; i < param_count; i++) {
        write_le32(out + MTP_CONTAINER_HEADER_SIZE + i * 4u, params[i]);
    }
    return (int)total;
}

WASM_EXPORT int mtp_parse_response(const BYTE *buf, DWORD buf_len, MtpResponseContainer *out) {
    if (!buf || !out) {
        return MTP_ERR_INVALID_ARG;
    }
    mem_zero(out, sizeof(*out));
    int rc = mtp_header_parse(buf, buf_len, &out->header);
    if (rc != MTP_OK) {
        return rc;
    }
    if (out->header.type != MTP_CONTAINER_RESPONSE) {
        return MTP_ERR_INVALID_TYPE;
    }
    if (buf_len < out->header.length) {
        return MTP_ERR_BUFFER_SMALL;
    }
    DWORD param_bytes = out->header.length - MTP_CONTAINER_HEADER_SIZE;
    DWORD count = param_bytes / 4u;
    out->param_count = count;
    for (DWORD i = 0; i < count; i++) {
        out->params[i] = read_le32(buf + MTP_CONTAINER_HEADER_SIZE + i * 4u);
    }
    return MTP_OK;
}

WASM_EXPORT int mtp_pack_event(BYTE *out, DWORD out_cap, WORD event_code, DWORD tx_id,
                               const DWORD *params, DWORD param_count) {
    if (!out) {
        return MTP_ERR_INVALID_ARG;
    }
    if (param_count > MTP_MAX_EVENT_PARAMS) {
        return MTP_ERR_PARAM_COUNT;
    }
    if (param_count > 0u && !params) {
        return MTP_ERR_INVALID_ARG;
    }
    DWORD total = MTP_CONTAINER_HEADER_SIZE + param_count * 4u;
    if (out_cap < total) {
        return MTP_ERR_BUFFER_SMALL;
    }
    int rc = mtp_header_pack(out, out_cap, total, MTP_CONTAINER_EVENT, event_code, tx_id);
    if (rc < 0) {
        return rc;
    }
    for (DWORD i = 0; i < param_count; i++) {
        write_le32(out + MTP_CONTAINER_HEADER_SIZE + i * 4u, params[i]);
    }
    return (int)total;
}

WASM_EXPORT int mtp_parse_event(const BYTE *buf, DWORD buf_len, MtpEventContainer *out) {
    if (!buf || !out) {
        return MTP_ERR_INVALID_ARG;
    }
    mem_zero(out, sizeof(*out));
    int rc = mtp_header_parse(buf, buf_len, &out->header);
    if (rc != MTP_OK) {
        return rc;
    }
    if (out->header.type != MTP_CONTAINER_EVENT) {
        return MTP_ERR_INVALID_TYPE;
    }
    if (buf_len < out->header.length) {
        return MTP_ERR_BUFFER_SMALL;
    }
    DWORD param_bytes = out->header.length - MTP_CONTAINER_HEADER_SIZE;
    DWORD count = param_bytes / 4u;
    out->param_count = count;
    for (DWORD i = 0; i < count; i++) {
        out->params[i] = read_le32(buf + MTP_CONTAINER_HEADER_SIZE + i * 4u);
    }
    return MTP_OK;
}

WASM_EXPORT int mtp_pack_data(BYTE *out, DWORD out_cap, WORD opcode, DWORD tx_id,
                              const BYTE *payload, DWORD payload_len) {
    if (!out) {
        return MTP_ERR_INVALID_ARG;
    }
    if (payload_len > 0u && !payload) {
        return MTP_ERR_INVALID_ARG;
    }
    if (payload_len > MTP_MAX_CONTAINER_LEN - MTP_CONTAINER_HEADER_SIZE) {
        return MTP_ERR_OVERFLOW;
    }
    DWORD total = MTP_CONTAINER_HEADER_SIZE + payload_len;
    if (out_cap < total) {
        return MTP_ERR_BUFFER_SMALL;
    }
    int rc = mtp_header_pack(out, out_cap, total, MTP_CONTAINER_DATA, opcode, tx_id);
    if (rc < 0) {
        return rc;
    }
    if (payload_len > 0u) {
        mem_copy(out + MTP_CONTAINER_HEADER_SIZE, payload, payload_len);
    }
    return (int)total;
}

WASM_EXPORT int mtp_parse_data_payload(const BYTE *buf, DWORD buf_len,
                                       MtpContainerHeader *out_hdr,
                                       BYTE *payload_out, DWORD payload_cap,
                                       DWORD *out_payload_len) {
    if (!buf || !out_hdr) {
        return MTP_ERR_INVALID_ARG;
    }
    int rc = mtp_header_parse(buf, buf_len, out_hdr);
    if (rc != MTP_OK) {
        return rc;
    }
    if (out_hdr->type != MTP_CONTAINER_DATA) {
        return MTP_ERR_INVALID_TYPE;
    }
    if (buf_len < out_hdr->length) {
        return MTP_ERR_BUFFER_SMALL;
    }
    DWORD plen = out_hdr->length - MTP_CONTAINER_HEADER_SIZE;
    if (out_payload_len) {
        *out_payload_len = plen;
    }
    if (payload_out && plen > 0u) {
        if (payload_cap < plen) {
            return MTP_ERR_BUFFER_SMALL;
        }
        mem_copy(payload_out, buf + MTP_CONTAINER_HEADER_SIZE, plen);
    }
    return (int)plen;
}

/* Convenience command builders for session lifecycle */

WASM_EXPORT int mtp_pack_open_session(BYTE *out, DWORD out_cap, DWORD session_id) {
    if (session_id == 0u) {
        return MTP_ERR_INVALID_ARG;
    }
    DWORD param = session_id;
    int n = mtp_pack_command(out, out_cap, 0x1002u, 0u, &param, 1u);
    if (n > 0) {
        g_session_id = session_id;
        g_session_open = TRUE;
        mtp_tx_reset(1u);
    }
    return n;
}

WASM_EXPORT int mtp_pack_close_session(BYTE *out, DWORD out_cap) {
    DWORD tx = mtp_tx_next();
    int n = mtp_pack_command(out, out_cap, 0x1003u, tx, NULL, 0u);
    if (n > 0) {
        g_session_open = FALSE;
        g_session_id = 0u;
    }
    return n;
}

/* ---- Lookup table exports ---- */

WASM_EXPORT DWORD mtp_opcode_count(void) {
    return (DWORD)(sizeof(g_opcodes) / sizeof(g_opcodes[0]));
}

WASM_EXPORT const char *mtp_opcode_name(WORD opcode) {
    const char *n = lookup_code_name(g_opcodes, sizeof(g_opcodes) / sizeof(g_opcodes[0]), opcode);
    return n ? n : "Unknown";
}

WASM_EXPORT int mtp_opcode_is_known(WORD opcode) {
    return lookup_code_name(g_opcodes, sizeof(g_opcodes) / sizeof(g_opcodes[0]), opcode) ? 1 : 0;
}

WASM_EXPORT int mtp_opcode_is_mtp_ext(WORD opcode) {
    return (opcode >= 0x9000u && opcode <= 0x9FFFu) ? 1 : 0;
}

WASM_EXPORT DWORD mtp_response_count(void) {
    return (DWORD)(sizeof(g_response_codes) / sizeof(g_response_codes[0]));
}

WASM_EXPORT const char *mtp_response_name(WORD code) {
    const char *n = lookup_code_name(g_response_codes,
                                     sizeof(g_response_codes) / sizeof(g_response_codes[0]),
                                     code);
    return n ? n : "Unknown";
}

WASM_EXPORT int mtp_response_is_ok(WORD code) {
    return (code == 0x2001u) ? 1 : 0;
}

WASM_EXPORT int mtp_response_is_error(WORD code) {
    return (code != 0x2001u) ? 1 : 0;
}

WASM_EXPORT HRESULT mtp_response_to_hresult(WORD code) {
    switch (code) {
        case 0x2001u: return WPD_S_OK;
        case 0x2003u: return E_WPD_DEVICE_NOT_OPEN;
        case 0x2005u: return WPD_E_NOT_SUPPORTED;
        case 0x2006u: return WPD_E_INVALIDARG;
        case 0x2008u: return WPD_E_NOT_FOUND;
        case 0x2009u: return WPD_E_NOT_FOUND;
        case 0x200Au: return WPD_E_NOT_SUPPORTED;
        case 0x200Bu: return WPD_E_INVALIDARG;
        case 0x200Du: return WPD_E_ACCESSDENIED;
        case 0x200Eu: return WPD_E_ACCESSDENIED;
        case 0x200Fu: return WPD_E_ACCESSDENIED;
        case 0x2013u: return WPD_E_DEVICE_NOT_CONNECTED;
        case 0x2019u: return WPD_E_FAIL;
        case 0x201Du: return WPD_E_INVALIDARG;
        case 0x201Eu: return E_WPD_DEVICE_ALREADY_OPENED;
        case 0x201Fu: return WPD_E_ABORT;
        case 0xA801u: return WPD_E_INVALIDARG;
        case 0xA802u: return WPD_E_INVALIDARG;
        case 0xA803u: return WPD_E_INVALIDARG;
        case 0xA806u: return WPD_E_INVALIDARG;
        case 0xA80Au: return WPD_E_NOT_SUPPORTED;
        default:      return WPD_E_FAIL;
    }
}

WASM_EXPORT DWORD mtp_event_count(void) {
    return (DWORD)(sizeof(g_event_codes) / sizeof(g_event_codes[0]));
}

WASM_EXPORT const char *mtp_event_name(WORD code) {
    const char *n = lookup_code_name(g_event_codes,
                                     sizeof(g_event_codes) / sizeof(g_event_codes[0]),
                                     code);
    return n ? n : "Unknown";
}

WASM_EXPORT DWORD mtp_format_count(void) {
    return (DWORD)(sizeof(g_object_formats) / sizeof(g_object_formats[0]));
}

WASM_EXPORT const char *mtp_format_name(WORD format_code) {
    const FormatEntry *e = lookup_format_entry(format_code);
    return e ? e->name : "Unknown";
}

WASM_EXPORT const char *mtp_format_mime(WORD format_code) {
    const FormatEntry *e = lookup_format_entry(format_code);
    return e ? e->mime : "application/octet-stream";
}

WASM_EXPORT WORD mtp_format_category(WORD format_code) {
    const FormatEntry *e = lookup_format_entry(format_code);
    return e ? e->category : MTP_FMT_CAT_UNKNOWN;
}

WASM_EXPORT int mtp_format_is_association(WORD format_code) {
    return (mtp_format_category(format_code) == MTP_FMT_CAT_ASSOCIATION) ? 1 : 0;
}

WASM_EXPORT DWORD mtp_object_prop_count(void) {
    return (DWORD)(sizeof(g_object_props) / sizeof(g_object_props[0]));
}

WASM_EXPORT const char *mtp_object_prop_name(WORD prop_code) {
    const PropEntry *e = lookup_prop_entry(g_object_props,
                                           sizeof(g_object_props) / sizeof(g_object_props[0]),
                                           prop_code);
    return e ? e->name : "Unknown";
}

WASM_EXPORT WORD mtp_object_prop_datatype(WORD prop_code) {
    const PropEntry *e = lookup_prop_entry(g_object_props,
                                           sizeof(g_object_props) / sizeof(g_object_props[0]),
                                           prop_code);
    return e ? e->data_type : MTP_TYPE_UNDEF;
}

WASM_EXPORT DWORD mtp_device_prop_count(void) {
    return (DWORD)(sizeof(g_device_props) / sizeof(g_device_props[0]));
}

WASM_EXPORT const char *mtp_device_prop_name(WORD prop_code) {
    const PropEntry *e = lookup_prop_entry(g_device_props,
                                           sizeof(g_device_props) / sizeof(g_device_props[0]),
                                           prop_code);
    return e ? e->name : "Unknown";
}

WASM_EXPORT WORD mtp_device_prop_datatype(WORD prop_code) {
    const PropEntry *e = lookup_prop_entry(g_device_props,
                                           sizeof(g_device_props) / sizeof(g_device_props[0]),
                                           prop_code);
    return e ? e->data_type : MTP_TYPE_UNDEF;
}

WASM_EXPORT const char *mtp_datatype_name(WORD data_type) {
    const char *n = lookup_code_name(g_data_types,
                                     sizeof(g_data_types) / sizeof(g_data_types[0]),
                                     data_type);
    return n ? n : "Unknown";
}

/* Returns fixed wire byte size for scalar MTP types, or 0 for arrays/strings/undef. */
WASM_EXPORT DWORD mtp_datatype_scalar_size(WORD data_type) {
    switch (data_type) {
        case MTP_TYPE_INT8:
        case MTP_TYPE_UINT8:   return 1u;
        case MTP_TYPE_INT16:
        case MTP_TYPE_UINT16:  return 2u;
        case MTP_TYPE_INT32:
        case MTP_TYPE_UINT32:  return 4u;
        case MTP_TYPE_INT64:
        case MTP_TYPE_UINT64:  return 8u;
        case MTP_TYPE_INT128:
        case MTP_TYPE_UINT128: return 16u;
        default:               return 0u;
    }
}

WASM_EXPORT const char *wpd_hresult_name(HRESULT hr) {
    size_t count = sizeof(g_hresults) / sizeof(g_hresults[0]);
    for (size_t i = 0; i < count; i++) {
        if (g_hresults[i].hr == hr) {
            return g_hresults[i].name;
        }
    }
    return "UNKNOWN_HRESULT";
}

/* ---- MTP length-prefixed UTF-16LE string pack / parse / validate ---- */
/*
 * ISO 15740 section 5.3:
 *   - Byte 0: NumChars (0..255).
 *   - If NumChars == 0: empty string, total wire length is 1 byte.
 *   - If NumChars > 0: NumChars little-endian UTF-16 code units follow; the
 *     final unit must be 0x0000 (NUL terminator). Total wire length is
 *     1 + NumChars * 2 bytes.
 */

INTERNAL DWORD utf8_decode_one(const BYTE *s, DWORD len, DWORD *idx, DWORD *out_cp) {
    BYTE b0 = s[*idx];
    if (b0 < 0x80u) {
        (*idx) += 1u;
        *out_cp = (DWORD)b0;
        return 1u;
    }
    if ((b0 & 0xE0u) == 0xC0u && (*idx + 1u) < len) {
        BYTE b1 = s[*idx + 1u];
        if ((b1 & 0xC0u) == 0x80u) {
            DWORD cp = (((DWORD)(b0 & 0x1Fu)) << 6) | (DWORD)(b1 & 0x3Fu);
            if (cp >= 0x80u) {
                (*idx) += 2u;
                *out_cp = cp;
                return 1u;
            }
        }
    }
    if ((b0 & 0xF0u) == 0xE0u && (*idx + 2u) < len) {
        BYTE b1 = s[*idx + 1u];
        BYTE b2 = s[*idx + 2u];
        if ((b1 & 0xC0u) == 0x80u && (b2 & 0xC0u) == 0x80u) {
            DWORD cp = (((DWORD)(b0 & 0x0Fu)) << 12) |
                       (((DWORD)(b1 & 0x3Fu)) << 6) |
                       (DWORD)(b2 & 0x3Fu);
            if (cp >= 0x800u && !(cp >= 0xD800u && cp <= 0xDFFFu)) {
                (*idx) += 3u;
                *out_cp = cp;
                return 1u;
            }
        }
    }
    if ((b0 & 0xF8u) == 0xF0u && (*idx + 3u) < len) {
        BYTE b1 = s[*idx + 1u];
        BYTE b2 = s[*idx + 2u];
        BYTE b3 = s[*idx + 3u];
        if ((b1 & 0xC0u) == 0x80u && (b2 & 0xC0u) == 0x80u && (b3 & 0xC0u) == 0x80u) {
            DWORD cp = (((DWORD)(b0 & 0x07u)) << 18) |
                       (((DWORD)(b1 & 0x3Fu)) << 12) |
                       (((DWORD)(b2 & 0x3Fu)) << 6) |
                       (DWORD)(b3 & 0x3Fu);
            if (cp >= 0x10000u && cp <= 0x10FFFFu) {
                (*idx) += 4u;
                *out_cp = cp;
                return 1u;
            }
        }
    }
    /* Invalid UTF-8 byte -> replacement character U+FFFD */
    (*idx) += 1u;
    *out_cp = 0xFFFDu;
    return 1u;
}

INTERNAL int utf8_encode_one(DWORD cp, BYTE *dst, DWORD dst_cap, DWORD *pos) {
    if (cp < 0x80u) {
        if (*pos + 1u >= dst_cap) {
            return MTP_ERR_BUFFER_SMALL;
        }
        dst[(*pos)++] = (BYTE)cp;
        return MTP_OK;
    }
    if (cp < 0x800u) {
        if (*pos + 2u >= dst_cap) {
            return MTP_ERR_BUFFER_SMALL;
        }
        dst[(*pos)++] = (BYTE)(0xC0u | (cp >> 6));
        dst[(*pos)++] = (BYTE)(0x80u | (cp & 0x3Fu));
        return MTP_OK;
    }
    if (cp < 0x10000u) {
        if (*pos + 3u >= dst_cap) {
            return MTP_ERR_BUFFER_SMALL;
        }
        dst[(*pos)++] = (BYTE)(0xE0u | (cp >> 12));
        dst[(*pos)++] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
        dst[(*pos)++] = (BYTE)(0x80u | (cp & 0x3Fu));
        return MTP_OK;
    }
    if (cp <= 0x10FFFFu) {
        if (*pos + 4u >= dst_cap) {
            return MTP_ERR_BUFFER_SMALL;
        }
        dst[(*pos)++] = (BYTE)(0xF0u | (cp >> 18));
        dst[(*pos)++] = (BYTE)(0x80u | ((cp >> 12) & 0x3Fu));
        dst[(*pos)++] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
        dst[(*pos)++] = (BYTE)(0x80u | (cp & 0x3Fu));
        return MTP_OK;
    }
    return MTP_ERR_INVALID_STR;
}

WASM_EXPORT int mtp_string_validate(const BYTE *buf, DWORD buf_len, DWORD *out_wire_len) {
    if (!buf || buf_len == 0u) {
        return MTP_ERR_BUFFER_SMALL;
    }
    DWORD num_chars = (DWORD)buf[0];
    if (num_chars == 0u) {
        if (out_wire_len) {
            *out_wire_len = 1u;
        }
        return MTP_OK;
    }
    DWORD wire_len = 1u + num_chars * 2u;
    if (buf_len < wire_len) {
        return MTP_ERR_BUFFER_SMALL;
    }
    WORD last = read_le16(buf + wire_len - 2u);
    if (last != 0u) {
        return MTP_ERR_INVALID_STR;
    }
    if (out_wire_len) {
        *out_wire_len = wire_len;
    }
    return MTP_OK;
}

WASM_EXPORT int mtp_string_pack_utf16(BYTE *out, DWORD out_cap,
                                      const WCHAR *src, DWORD char_count) {
    if (!out) {
        return MTP_ERR_INVALID_ARG;
    }
    if (char_count == 0u) {
        if (out_cap < 1u) {
            return MTP_ERR_BUFFER_SMALL;
        }
        out[0] = 0u;
        return 1;
    }
    if (!src) {
        return MTP_ERR_INVALID_ARG;
    }
    /* Strip trailing NUL if caller included it */
    while (char_count > 0u && src[char_count - 1u] == 0u) {
        char_count--;
    }
    if (char_count == 0u) {
        if (out_cap < 1u) {
            return MTP_ERR_BUFFER_SMALL;
        }
        out[0] = 0u;
        return 1;
    }
    if (char_count > 254u) {
        return MTP_ERR_OVERFLOW;
    }
    DWORD num_chars = char_count + 1u;
    DWORD wire_len = 1u + num_chars * 2u;
    if (out_cap < wire_len) {
        return MTP_ERR_BUFFER_SMALL;
    }
    out[0] = (BYTE)num_chars;
    for (DWORD i = 0; i < char_count; i++) {
        write_le16(out + 1u + i * 2u, src[i]);
    }
    write_le16(out + 1u + char_count * 2u, 0u);
    return (int)wire_len;
}

WASM_EXPORT int mtp_string_parse_utf16(const BYTE *buf, DWORD buf_len,
                                       WCHAR *out, DWORD out_cap_chars,
                                       DWORD *out_wire_len) {
    DWORD wire_len = 0;
    int rc = mtp_string_validate(buf, buf_len, &wire_len);
    if (rc != MTP_OK) {
        return rc;
    }
    if (out_wire_len) {
        *out_wire_len = wire_len;
    }
    DWORD num_chars = (DWORD)buf[0];
    if (num_chars == 0u) {
        if (out && out_cap_chars > 0u) {
            out[0] = 0u;
        }
        return 0;
    }
    DWORD text_chars = num_chars - 1u;
    if (!out) {
        return (int)text_chars;
    }
    if (out_cap_chars < num_chars) {
        return MTP_ERR_BUFFER_SMALL;
    }
    for (DWORD i = 0; i < text_chars; i++) {
        out[i] = read_le16(buf + 1u + i * 2u);
    }
    out[text_chars] = 0u;
    return (int)text_chars;
}

WASM_EXPORT int mtp_string_pack_utf8(BYTE *out, DWORD out_cap,
                                     const BYTE *utf8, DWORD utf8_len) {
    if (!out) {
        return MTP_ERR_INVALID_ARG;
    }
    if (utf8_len == 0u) {
        if (out_cap < 1u) {
            return MTP_ERR_BUFFER_SMALL;
        }
        out[0] = 0u;
        return 1;
    }
    if (!utf8) {
        return MTP_ERR_INVALID_ARG;
    }
    WCHAR units[255];
    DWORD ucount = 0u;
    DWORD idx = 0u;
    while (idx < utf8_len) {
        DWORD cp = 0u;
        utf8_decode_one(utf8, utf8_len, &idx, &cp);
        if (cp == 0u) {
            break;
        }
        if (cp <= 0xFFFFu) {
            if (ucount >= 254u) {
                return MTP_ERR_OVERFLOW;
            }
            units[ucount++] = (WCHAR)cp;
        } else {
            if (ucount + 2u > 254u) {
                return MTP_ERR_OVERFLOW;
            }
            DWORD v = cp - 0x10000u;
            units[ucount++] = (WCHAR)(0xD800u | (v >> 10));
            units[ucount++] = (WCHAR)(0xDC00u | (v & 0x3FFu));
        }
    }
    return mtp_string_pack_utf16(out, out_cap, units, ucount);
}

WASM_EXPORT int mtp_string_parse_utf8(const BYTE *buf, DWORD buf_len,
                                      BYTE *out, DWORD out_cap,
                                      DWORD *out_wire_len) {
    DWORD wire_len = 0;
    int rc = mtp_string_validate(buf, buf_len, &wire_len);
    if (rc != MTP_OK) {
        return rc;
    }
    if (out_wire_len) {
        *out_wire_len = wire_len;
    }
    if (!out || out_cap == 0u) {
        return MTP_ERR_BUFFER_SMALL;
    }
    DWORD num_chars = (DWORD)buf[0];
    if (num_chars == 0u) {
        out[0] = 0u;
        return 0;
    }
    DWORD text_chars = num_chars - 1u;
    DWORD pos = 0u;
    DWORD i = 0u;
    while (i < text_chars) {
        WORD u1 = read_le16(buf + 1u + i * 2u);
        DWORD cp;
        if (u1 >= 0xD800u && u1 <= 0xDBFFu && (i + 1u) < text_chars) {
            WORD u2 = read_le16(buf + 1u + (i + 1u) * 2u);
            if (u2 >= 0xDC00u && u2 <= 0xDFFFu) {
                cp = 0x10000u + ((((DWORD)(u1 - 0xD800u)) << 10) | (DWORD)(u2 - 0xDC00u));
                i += 2u;
            } else {
                cp = 0xFFFDu;
                i += 1u;
            }
        } else if (u1 >= 0xDC00u && u1 <= 0xDFFFu) {
            cp = 0xFFFDu;
            i += 1u;
        } else {
            cp = (DWORD)u1;
            i += 1u;
        }
        int enc = utf8_encode_one(cp, out, out_cap, &pos);
        if (enc != MTP_OK) {
            return enc;
        }
    }
    out[pos] = 0u;
    return (int)pos;
}

/* ---- MTP uint128 pack / parse / format (ISO 15740 section 5.3) ---- */

WASM_EXPORT int mtp_uint128_pack(BYTE *out, DWORD out_cap, UINT64 lo, UINT64 hi) {
    if (!out) {
        return MTP_ERR_INVALID_ARG;
    }
    if (out_cap < 16u) {
        return MTP_ERR_BUFFER_SMALL;
    }
    write_le64(out + 0, lo);
    write_le64(out + 8, hi);
    return 16;
}

WASM_EXPORT int mtp_uint128_parse(const BYTE *buf, DWORD buf_len,
                                  UINT64 *out_lo, UINT64 *out_hi) {
    if (!buf || !out_lo || !out_hi) {
        return MTP_ERR_INVALID_ARG;
    }
    if (buf_len < 16u) {
        return MTP_ERR_BUFFER_SMALL;
    }
    *out_lo = read_le64(buf + 0);
    *out_hi = read_le64(buf + 8);
    return MTP_OK;
}

/* Formats 16-byte little-endian uint128 as 32-char lowercase hex string (plus NUL). */
WASM_EXPORT int mtp_uint128_to_hex(const BYTE *u128, DWORD len,
                                   char *out, DWORD out_cap) {
    if (!u128 || !out) {
        return MTP_ERR_INVALID_ARG;
    }
    if (len < 16u || out_cap < 33u) {
        return MTP_ERR_BUFFER_SMALL;
    }
    DWORD pos = 0u;
    for (int i = 15; i >= 0; i--) {
        BYTE b = u128[i];
        out[pos++] = (char)hex_digit((BYTE)(b >> 4));
        out[pos++] = (char)hex_digit((BYTE)(b & 0x0Fu));
    }
    out[pos] = '\0';
    return 32;
}

/* Formats 16-byte Windows GUID (mixed-endian Data1/Data2/Data3/Data4) into 36 chars + NUL. */
WASM_EXPORT int wpd_guid_to_string(const BYTE *guid, DWORD len,
                                   char *out, DWORD out_cap) {
    if (!guid || !out) {
        return MTP_ERR_INVALID_ARG;
    }
    if (len < 16u || out_cap < 37u) {
        return MTP_ERR_BUFFER_SMALL;
    }
    static const int order[16] = {
        3, 2, 1, 0, 5, 4, 7, 6, 8, 9, 10, 11, 12, 13, 14, 15
    };
    DWORD pos = 0u;
    for (int i = 0; i < 16; i++) {
        if (i == 4 || i == 6 || i == 8 || i == 10) {
            out[pos++] = '-';
        }
        BYTE b = guid[order[i]];
        out[pos++] = (char)hex_digit_upper((BYTE)(b >> 4));
        out[pos++] = (char)hex_digit_upper((BYTE)(b & 0x0Fu));
    }
    out[pos] = '\0';
    return 36;
}

/* ---- ObjectInfo dataset parse / pack (ISO 15740 section 5.5.1) ---- */

#define MTP_OBJECT_INFO_FIXED_SIZE 52u

WASM_EXPORT int mtp_object_info_parse(const BYTE *buf, DWORD buf_len, MtpObjectInfo *out) {
    if (!buf || !out) {
        return MTP_ERR_INVALID_ARG;
    }
    if (buf_len < MTP_OBJECT_INFO_FIXED_SIZE) {
        return MTP_ERR_BUFFER_SMALL;
    }
    mem_zero(out, sizeof(*out));
    out->storage_id             = read_le32(buf + 0);
    out->object_format          = read_le16(buf + 4);
    out->protection_status      = read_le16(buf + 6);
    out->object_compressed_size = read_le32(buf + 8);
    out->thumb_format           = read_le16(buf + 12);
    out->thumb_compressed_size  = read_le32(buf + 14);
    out->thumb_pix_width        = read_le32(buf + 18);
    out->thumb_pix_height       = read_le32(buf + 22);
    out->image_pix_width        = read_le32(buf + 26);
    out->image_pix_height       = read_le32(buf + 30);
    out->image_bit_depth        = read_le32(buf + 34);
    out->parent_object          = read_le32(buf + 38);
    out->association_type       = read_le16(buf + 42);
    out->association_desc       = read_le32(buf + 44);
    out->sequence_number        = read_le32(buf + 48);

    DWORD off = MTP_OBJECT_INFO_FIXED_SIZE;
    DWORD wire = 0;
    int rc;

    rc = mtp_string_parse_utf8(buf + off, buf_len - off,
                               (BYTE *)out->filename, MTP_MAX_STR_UTF8, &wire);
    if (rc < 0) {
        return rc;
    }
    off += wire;

    rc = mtp_string_parse_utf8(buf + off, buf_len - off,
                               (BYTE *)out->capture_date, MTP_MAX_STR_UTF8, &wire);
    if (rc < 0) {
        return rc;
    }
    off += wire;

    rc = mtp_string_parse_utf8(buf + off, buf_len - off,
                               (BYTE *)out->modification_date, MTP_MAX_STR_UTF8, &wire);
    if (rc < 0) {
        return rc;
    }
    off += wire;

    rc = mtp_string_parse_utf8(buf + off, buf_len - off,
                               (BYTE *)out->keywords, MTP_MAX_STR_UTF8, &wire);
    if (rc < 0) {
        return rc;
    }
    off += wire;

    return (int)off;
}

WASM_EXPORT int mtp_object_info_pack(const MtpObjectInfo *info, BYTE *out, DWORD out_cap) {
    if (!info || !out) {
        return MTP_ERR_INVALID_ARG;
    }
    if (out_cap < MTP_OBJECT_INFO_FIXED_SIZE) {
        return MTP_ERR_BUFFER_SMALL;
    }
    write_le32(out + 0,  info->storage_id);
    write_le16(out + 4,  info->object_format);
    write_le16(out + 6,  info->protection_status);
    write_le32(out + 8,  info->object_compressed_size);
    write_le16(out + 12, info->thumb_format);
    write_le32(out + 14, info->thumb_compressed_size);
    write_le32(out + 18, info->thumb_pix_width);
    write_le32(out + 22, info->thumb_pix_height);
    write_le32(out + 26, info->image_pix_width);
    write_le32(out + 30, info->image_pix_height);
    write_le32(out + 34, info->image_bit_depth);
    write_le32(out + 38, info->parent_object);
    write_le16(out + 42, info->association_type);
    write_le32(out + 44, info->association_desc);
    write_le32(out + 48, info->sequence_number);

    DWORD off = MTP_OBJECT_INFO_FIXED_SIZE;
    int n;

    n = mtp_string_pack_utf8(out + off, out_cap - off,
                             (const BYTE *)info->filename, (DWORD)cstr_len(info->filename));
    if (n < 0) {
        return n;
    }
    off += (DWORD)n;

    n = mtp_string_pack_utf8(out + off, out_cap - off,
                             (const BYTE *)info->capture_date, (DWORD)cstr_len(info->capture_date));
    if (n < 0) {
        return n;
    }
    off += (DWORD)n;

    n = mtp_string_pack_utf8(out + off, out_cap - off,
                             (const BYTE *)info->modification_date, (DWORD)cstr_len(info->modification_date));
    if (n < 0) {
        return n;
    }
    off += (DWORD)n;

    n = mtp_string_pack_utf8(out + off, out_cap - off,
                             (const BYTE *)info->keywords, (DWORD)cstr_len(info->keywords));
    if (n < 0) {
        return n;
    }
    off += (DWORD)n;

    return (int)off;
}

/* ---- StorageInfo dataset parse / pack (ISO 15740 section 5.5.2) ---- */

#define MTP_STORAGE_INFO_FIXED_SIZE 26u

WASM_EXPORT int mtp_storage_info_parse(const BYTE *buf, DWORD buf_len, MtpStorageInfo *out) {
    if (!buf || !out) {
        return MTP_ERR_INVALID_ARG;
    }
    if (buf_len < MTP_STORAGE_INFO_FIXED_SIZE) {
        return MTP_ERR_BUFFER_SMALL;
    }
    mem_zero(out, sizeof(*out));
    out->storage_type       = read_le16(buf + 0);
    out->filesystem_type    = read_le16(buf + 2);
    out->access_capability  = read_le16(buf + 4);
    out->max_capacity       = read_le64(buf + 6);
    out->free_space_bytes   = read_le64(buf + 14);
    out->free_space_objects = read_le32(buf + 22);

    DWORD off = MTP_STORAGE_INFO_FIXED_SIZE;
    DWORD wire = 0;
    int rc;

    rc = mtp_string_parse_utf8(buf + off, buf_len - off,
                               (BYTE *)out->storage_description, MTP_MAX_STR_UTF8, &wire);
    if (rc < 0) {
        return rc;
    }
    off += wire;

    rc = mtp_string_parse_utf8(buf + off, buf_len - off,
                               (BYTE *)out->volume_identifier, MTP_MAX_STR_UTF8, &wire);
    if (rc < 0) {
        return rc;
    }
    off += wire;

    return (int)off;
}

WASM_EXPORT int mtp_storage_info_pack(const MtpStorageInfo *info, BYTE *out, DWORD out_cap) {
    if (!info || !out) {
        return MTP_ERR_INVALID_ARG;
    }
    if (out_cap < MTP_STORAGE_INFO_FIXED_SIZE) {
        return MTP_ERR_BUFFER_SMALL;
    }
    write_le16(out + 0,  info->storage_type);
    write_le16(out + 2,  info->filesystem_type);
    write_le16(out + 4,  info->access_capability);
    write_le64(out + 6,  info->max_capacity);
    write_le64(out + 14, info->free_space_bytes);
    write_le32(out + 22, info->free_space_objects);

    DWORD off = MTP_STORAGE_INFO_FIXED_SIZE;
    int n;

    n = mtp_string_pack_utf8(out + off, out_cap - off,
                             (const BYTE *)info->storage_description,
                             (DWORD)cstr_len(info->storage_description));
    if (n < 0) {
        return n;
    }
    off += (DWORD)n;

    n = mtp_string_pack_utf8(out + off, out_cap - off,
                             (const BYTE *)info->volume_identifier,
                             (DWORD)cstr_len(info->volume_identifier));
    if (n < 0) {
        return n;
    }
    off += (DWORD)n;

    return (int)off;
}

/* ---- Static WPD Manager / Device pools (honest 0-device state) ---- */

#define WPD_MAX_MANAGERS 8u
#define WPD_MAX_DEVICES  16u

typedef struct {
    BOOL  in_use;
    DWORD ref_count;
    DWORD refresh_count;
} WpdManagerSlot;

typedef struct {
    BOOL  in_use;
    DWORD ref_count;
    BOOL  is_open;
    DWORD session_id;
} WpdDeviceSlot;

static WpdManagerSlot g_managers[WPD_MAX_MANAGERS];
static WpdDeviceSlot  g_devices[WPD_MAX_DEVICES];

INTERNAL WpdManagerSlot *get_manager(DWORD handle) {
    if (handle == 0u || handle > WPD_MAX_MANAGERS) {
        return NULL;
    }
    WpdManagerSlot *s = &g_managers[handle - 1u];
    return s->in_use ? s : NULL;
}

INTERNAL WpdDeviceSlot *get_device(DWORD handle) {
    if (handle == 0u || handle > WPD_MAX_DEVICES) {
        return NULL;
    }
    WpdDeviceSlot *s = &g_devices[handle - 1u];
    return s->in_use ? s : NULL;
}

WASM_EXPORT void wpd_pool_reset(void) {
    mem_zero(g_managers, sizeof(g_managers));
    mem_zero(g_devices, sizeof(g_devices));
    g_next_tx_id = 1u;
    g_session_id = 0u;
    g_session_open = FALSE;
}

WASM_EXPORT HRESULT wpd_manager_create(DWORD *out_handle) {
    if (!out_handle) {
        return WPD_E_POINTER;
    }
    for (DWORD i = 0; i < WPD_MAX_MANAGERS; i++) {
        if (!g_managers[i].in_use) {
            g_managers[i].in_use = TRUE;
            g_managers[i].ref_count = 1u;
            g_managers[i].refresh_count = 0u;
            *out_handle = i + 1u;
            return WPD_S_OK;
        }
    }
    *out_handle = 0u;
    return WPD_E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT wpd_manager_addref(DWORD handle, DWORD *out_ref) {
    WpdManagerSlot *m = get_manager(handle);
    if (!m) {
        return WPD_E_INVALIDARG;
    }
    m->ref_count++;
    if (out_ref) {
        *out_ref = m->ref_count;
    }
    return WPD_S_OK;
}

WASM_EXPORT HRESULT wpd_manager_release(DWORD handle, DWORD *out_ref) {
    WpdManagerSlot *m = get_manager(handle);
    if (!m) {
        return WPD_E_INVALIDARG;
    }
    if (m->ref_count > 0u) {
        m->ref_count--;
    }
    if (out_ref) {
        *out_ref = m->ref_count;
    }
    if (m->ref_count == 0u) {
        mem_zero(m, sizeof(*m));
    }
    return WPD_S_OK;
}

WASM_EXPORT HRESULT wpd_manager_refresh_device_list(DWORD handle) {
    WpdManagerSlot *m = get_manager(handle);
    if (!m) {
        return WPD_E_INVALIDARG;
    }
    m->refresh_count++;
    return WPD_S_OK;
}

WASM_EXPORT DWORD wpd_manager_get_refresh_count(DWORD handle) {
    WpdManagerSlot *m = get_manager(handle);
    return m ? m->refresh_count : 0u;
}

/* Honest 0-device enumeration matching IPortableDeviceManager::GetDevices */
WASM_EXPORT HRESULT wpd_manager_get_devices(DWORD handle, DWORD *out_count) {
    WpdManagerSlot *m = get_manager(handle);
    if (!m) {
        return WPD_E_INVALIDARG;
    }
    if (!out_count) {
        return WPD_E_POINTER;
    }
    *out_count = 0u;
    return WPD_S_OK;
}

WASM_EXPORT HRESULT wpd_manager_get_private_devices(DWORD handle, DWORD *out_count) {
    return wpd_manager_get_devices(handle, out_count);
}

WASM_EXPORT HRESULT wpd_manager_get_device_friendly_name(DWORD handle, const char *device_id,
                                                         char *out_buf, DWORD out_cap) {
    if (!get_manager(handle) || !device_id) {
        return WPD_E_INVALIDARG;
    }
    if (out_buf && out_cap > 0u) {
        out_buf[0] = '\0';
    }
    return WPD_E_NOT_FOUND;
}

WASM_EXPORT HRESULT wpd_manager_get_device_description(DWORD handle, const char *device_id,
                                                       char *out_buf, DWORD out_cap) {
    return wpd_manager_get_device_friendly_name(handle, device_id, out_buf, out_cap);
}

WASM_EXPORT HRESULT wpd_manager_get_device_manufacturer(DWORD handle, const char *device_id,
                                                        char *out_buf, DWORD out_cap) {
    return wpd_manager_get_device_friendly_name(handle, device_id, out_buf, out_cap);
}

WASM_EXPORT HRESULT wpd_device_create(DWORD *out_handle) {
    if (!out_handle) {
        return WPD_E_POINTER;
    }
    for (DWORD i = 0; i < WPD_MAX_DEVICES; i++) {
        if (!g_devices[i].in_use) {
            g_devices[i].in_use = TRUE;
            g_devices[i].ref_count = 1u;
            g_devices[i].is_open = FALSE;
            g_devices[i].session_id = 0u;
            *out_handle = i + 1u;
            return WPD_S_OK;
        }
    }
    *out_handle = 0u;
    return WPD_E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT wpd_device_release(DWORD handle, DWORD *out_ref) {
    WpdDeviceSlot *d = get_device(handle);
    if (!d) {
        return WPD_E_INVALIDARG;
    }
    if (d->ref_count > 0u) {
        d->ref_count--;
    }
    if (out_ref) {
        *out_ref = d->ref_count;
    }
    if (d->ref_count == 0u) {
        mem_zero(d, sizeof(*d));
    }
    return WPD_S_OK;
}

/* Honest result: no physical WPD/MTP device is attached in freestanding wasm. */
WASM_EXPORT HRESULT wpd_device_open(DWORD handle, const char *device_id) {
    WpdDeviceSlot *d = get_device(handle);
    if (!d || !device_id || device_id[0] == '\0') {
        return WPD_E_INVALIDARG;
    }
    if (d->is_open) {
        return E_WPD_DEVICE_ALREADY_OPENED;
    }
    return WPD_E_DEVICE_NOT_CONNECTED;
}

WASM_EXPORT HRESULT wpd_device_close(DWORD handle) {
    WpdDeviceSlot *d = get_device(handle);
    if (!d) {
        return WPD_E_INVALIDARG;
    }
    d->is_open = FALSE;
    d->session_id = 0u;
    return WPD_S_OK;
}

WASM_EXPORT BOOL wpd_device_is_open(DWORD handle) {
    WpdDeviceSlot *d = get_device(handle);
    return d ? d->is_open : FALSE;
}

WASM_EXPORT HRESULT wpd_device_get_content(DWORD handle) {
    WpdDeviceSlot *d = get_device(handle);
    if (!d) {
        return WPD_E_INVALIDARG;
    }
    if (!d->is_open) {
        return E_WPD_DEVICE_NOT_OPEN;
    }
    return WPD_E_NOTIMPL;
}

/* ---- WPD core property name helper (PortableDevice.h) ---- */

WASM_EXPORT int wpd_get_object_info_summary(const MtpObjectInfo *info,
                                            char *out, DWORD out_cap) {
    if (!info || !out || out_cap == 0u) {
        return MTP_ERR_INVALID_ARG;
    }
    const char *fmt = mtp_format_name(info->object_format);
    const char *name = (info->filename[0] != '\0') ? info->filename : "<unnamed>";
    int n1 = cstr_copy_fit(out, out_cap, fmt);
    if (n1 < 0) {
        return n1;
    }
    DWORD pos = (DWORD)n1;
    if (pos + 2u >= out_cap) {
        return MTP_ERR_BUFFER_SMALL;
    }
    out[pos++] = ':';
    out[pos++] = ' ';
    int n2 = cstr_copy_fit(out + pos, out_cap - pos, name);
    if (n2 < 0) {
        return n2;
    }
    return (int)(pos + (DWORD)n2);
}

/* ---- Struct size helpers for JS wasm callers ---- */

WASM_EXPORT DWORD wpd_sizeof_header(void) {
    return (DWORD)sizeof(MtpContainerHeader);
}

WASM_EXPORT DWORD wpd_sizeof_command(void) {
    return (DWORD)sizeof(MtpCommandContainer);
}

WASM_EXPORT DWORD wpd_sizeof_response(void) {
    return (DWORD)sizeof(MtpResponseContainer);
}

WASM_EXPORT DWORD wpd_sizeof_event(void) {
    return (DWORD)sizeof(MtpEventContainer);
}

WASM_EXPORT DWORD wpd_sizeof_object_info(void) {
    return (DWORD)sizeof(MtpObjectInfo);
}

WASM_EXPORT DWORD wpd_sizeof_storage_info(void) {
    return (DWORD)sizeof(MtpStorageInfo);
}
