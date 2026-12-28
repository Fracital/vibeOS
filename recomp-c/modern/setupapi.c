/*
 * Modern Windows setupapi.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows NT 5.1 (XPSP1) source tree:
 *       base/pnp/setupapi/inf*.c, devinfo.c, devclass.c, devreg.c
 *         (INF section/line iteration, device info set lifecycle,
 *          class GUID lookup, device registry property storage)
 *   - Windows SDK contracts:
 *       setupapi.h (INFCONTEXT, SP_DEVINFO_DATA, INF_STYLE_*,
 *                   DIBCI_NODISPLAYCLASS, DICD_GENERATE_ID,
 *                   SPDRP_*, SetupOpenInfFileA, SetupCloseInfFile,
 *                   SetupFindFirstLineA, SetupFindNextLine,
 *                   SetupFindNextMatchLineA, SetupGetLineByIndexA,
 *                   SetupGetLineCountA, SetupGetFieldCount,
 *                   SetupGetStringFieldA, SetupGetMultiSzFieldA,
 *                   SetupGetIntField, SetupGetBinaryField,
 *                   SetupGetLineTextA, SetupDiCreateDeviceInfoList,
 *                   SetupDiDestroyDeviceInfoList, SetupDiCreateDeviceInfoA,
 *                   SetupDiOpenDeviceInfoA, SetupDiDeleteDeviceInfo,
 *                   SetupDiEnumDeviceInfo, SetupDiGetDeviceInstanceIdA,
 *                   SetupDiGetDeviceRegistryPropertyA,
 *                   SetupDiSetDeviceRegistryPropertyA,
 *                   SetupDiClassGuidsFromNameA, SetupDiClassNameFromGuidA,
 *                   SetupDiGetClassDescriptionA, SetupDiBuildClassInfoList,
 *                   SetupDiGetINFClassA, SetupDiGetActualSectionToInstallA)
 *       infstr.h   (INF section/key/comment/quote/continuation syntax)
 *       winerror.h (ERROR_SUCCESS, ERROR_INVALID_HANDLE,
 *                   ERROR_OUTOFMEMORY, ERROR_INVALID_PARAMETER,
 *                   ERROR_INSUFFICIENT_BUFFER, ERROR_NO_MORE_ITEMS,
 *                   ERROR_NOT_FOUND, ERROR_LINE_NOT_FOUND,
 *                   ERROR_SECTION_NOT_FOUND, ERROR_WRONG_INF_STYLE,
 *                   ERROR_INVALID_CLASS, ERROR_NO_ASSOCIATED_CLASS,
 *                   ERROR_INVALID_DATA, ERROR_DEVINST_ALREADY_EXISTS,
 *                   ERROR_INVALID_DEVINST_NAME, ERROR_NO_SUCH_DEVINST,
 *                   ERROR_INVALID_REG_PROPERTY)
 *   - Repo overlapping contracts:
 *       src/nt/x86hle/setupapiInf.ts
 *       src/nt/x86hle/coverageSetupapi.ts
 *       rust/crates/vibe-win/src/setup/inf.rs
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  INT;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error codes (winerror.h) ---- */

#define ERROR_SUCCESS               0u
#define ERROR_INVALID_HANDLE        6u
#define ERROR_OUTOFMEMORY           14u
#define ERROR_INVALID_DATA          13u
#define ERROR_INVALID_PARAMETER     87u
#define ERROR_INSUFFICIENT_BUFFER   122u
#define ERROR_NO_MORE_ITEMS         259u
#define ERROR_NOT_FOUND             1168u

#define ERROR_WRONG_INF_STYLE       0xE0000100u
#define ERROR_SECTION_NOT_FOUND     0xE0000101u
#define ERROR_LINE_NOT_FOUND        0xE0000102u
#define ERROR_NO_ASSOCIATED_CLASS   0xE0000200u
#define ERROR_INVALID_CLASS         0xE0000206u
#define ERROR_DEVINST_ALREADY_EXISTS 0xE0000201u
#define ERROR_INVALID_DEVINST_NAME  0xE0000202u
#define ERROR_NO_SUCH_DEVINST       0xE000020Bu
#define ERROR_INVALID_REG_PROPERTY  0xE000020Du

/* ---- SetupAPI constants (setupapi.h) ---- */

#define INF_STYLE_NONE              0x00000000u
#define INF_STYLE_OLDNT             0x00000001u
#define INF_STYLE_WIN4              0x00000002u

#define DIBCI_NOINSTALLCLASS        0x00000001u
#define DIBCI_NODISPLAYCLASS        0x00000002u

#define DICD_GENERATE_ID            0x00000001u
#define DICD_INHERIT_CLASSDRVS      0x00000002u

#define REG_NONE                    0u
#define REG_SZ                      1u
#define REG_EXPAND_SZ               2u
#define REG_BINARY                  3u
#define REG_DWORD                   4u
#define REG_MULTI_SZ                7u

#define SPDRP_DEVICEDESC            0x00000000u
#define SPDRP_HARDWAREID            0x00000001u
#define SPDRP_COMPATIBLEIDS         0x00000002u
#define SPDRP_SERVICE               0x00000004u
#define SPDRP_CLASS                 0x00000007u
#define SPDRP_CLASSGUID             0x00000008u
#define SPDRP_DRIVER                0x00000009u
#define SPDRP_CONFIGFLAGS           0x0000000Au
#define SPDRP_MFG                   0x0000000Bu
#define SPDRP_FRIENDLYNAME          0x0000000Cu
#define SPDRP_LOCATION_INFORMATION  0x0000000Du
#define SPDRP_PHYSICAL_DEVICE_OBJECT_NAME 0x0000000Eu
#define SPDRP_CAPABILITIES          0x0000000Fu
#define SPDRP_ENUMERATOR_NAME       0x00000016u
#define SPDRP_MAXIMUM_PROPERTY      0x00000024u

/* ---- ABI structures ---- */

typedef struct {
    DWORD Data1;
    WORD  Data2;
    WORD  Data3;
    BYTE  Data4[8];
} SETUP_GUID;

typedef struct {
    INT   Inf;
    INT   CurrentInf;
    DWORD Section;
    DWORD Line;
} SETUP_INFCONTEXT;

typedef struct {
    DWORD      cbSize;
    SETUP_GUID ClassGuid;
    DWORD      DevInst;
    DWORD      Reserved;
} SETUP_SP_DEVINFO_DATA;

/* ---- Static pool capacities ---- */

#define SCRATCH_SIZE                16384u

#define MAX_INF_HANDLES             8u
#define MAX_INF_SECTIONS            64u
#define MAX_INF_LINES               512u
#define MAX_INF_FIELDS              2048u
#define INF_STR_POOL_SIZE           65536u

#define MAX_CUSTOM_CLASSES          32u
#define MAX_CLASS_NAME              48u
#define MAX_CLASS_DESC              96u

#define MAX_DEVINFO_SETS            8u
#define MAX_DEVICES_PER_SET         32u
#define MAX_INSTANCE_ID             160u
#define MAX_DEVICE_PROPS            12u
#define MAX_PROP_DATA               256u

/* ---- Thread-local equivalent state ---- */

static DWORD g_last_error = ERROR_SUCCESS;
static BYTE  g_scratch[SCRATCH_SIZE];

/* ---- Freestanding memory/string helpers ---- */

static void mem_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    while (n > 0) {
        *p++ = 0;
        n--;
    }
}

static void mem_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    while (n > 0) {
        *d++ = *s++;
        n--;
    }
}

static size_t str_len(const char *s) {
    size_t n = 0;
    if (!s) return 0;
    while (s[n] != '\0') n++;
    return n;
}

static BYTE ascii_lower(BYTE c) {
    if (c >= 'A' && c <= 'Z') return (BYTE)(c + ('a' - 'A'));
    return c;
}

static BYTE ascii_upper(BYTE c) {
    if (c >= 'a' && c <= 'z') return (BYTE)(c - ('a' - 'A'));
    return c;
}

static BOOL is_space(BYTE c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n');
}

static BOOL is_hex(BYTE c) {
    return (c >= '0' && c <= '9') ||
           (c >= 'a' && c <= 'f') ||
           (c >= 'A' && c <= 'F');
}

static DWORD hex_val(BYTE c) {
    if (c >= '0' && c <= '9') return (DWORD)(c - '0');
    if (c >= 'a' && c <= 'f') return (DWORD)(10 + (c - 'a'));
    if (c >= 'A' && c <= 'F') return (DWORD)(10 + (c - 'A'));
    return 0;
}

static BOOL str_eq_ci(const char *a, const char *b) {
    if (!a || !b) return FALSE;
    while (*a && *b) {
        if (ascii_lower((BYTE)*a) != ascii_lower((BYTE)*b)) return FALSE;
        a++;
        b++;
    }
    return (*a == '\0' && *b == '\0');
}

static BOOL str_eq_ci_n(const char *a, size_t a_len, const char *b, size_t b_len) {
    size_t i;
    if (a_len != b_len) return FALSE;
    for (i = 0; i < a_len; i++) {
        if (ascii_lower((BYTE)a[i]) != ascii_lower((BYTE)b[i])) return FALSE;
    }
    return TRUE;
}

static DWORD copy_out_str(const char *src, char *buf, DWORD buf_size, DWORD *req_size) {
    DWORD len = (DWORD)str_len(src);
    DWORD need = len + 1u;
    if (req_size) *req_size = need;
    if (!buf || buf_size == 0) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0;
    }
    if (buf_size < need) {
        DWORD cp = buf_size - 1u;
        if (cp > 0) mem_copy(buf, src, cp);
        buf[cp] = '\0';
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0;
    }
    mem_copy(buf, src, len);
    buf[len] = '\0';
    g_last_error = ERROR_SUCCESS;
    return 1;
}

static void str_copy_fixed(char *dst, DWORD cap, const char *src) {
    DWORD i = 0;
    if (!dst || cap == 0) return;
    if (src) {
        while (i + 1u < cap && src[i] != '\0') {
            dst[i] = src[i];
            i++;
        }
    }
    dst[i] = '\0';
}

/* ---- Last error & scratch exports ---- */

WASM_EXPORT DWORD GetLastError(void) {
    return g_last_error;
}

WASM_EXPORT void SetLastError(DWORD err) {
    g_last_error = err;
}

WASM_EXPORT BYTE *SetupScratchBuffer(void) {
    return g_scratch;
}

WASM_EXPORT DWORD SetupScratchSize(void) {
    return SCRATCH_SIZE;
}

/* ---- GUID helpers ---- */

static const SETUP_GUID g_null_guid = { 0, 0, 0, { 0, 0, 0, 0, 0, 0, 0, 0 } };

WASM_EXPORT BOOL SetupGuidEqual(const SETUP_GUID *a, const SETUP_GUID *b) {
    DWORD i;
    if (!a || !b) return FALSE;
    if (a->Data1 != b->Data1 || a->Data2 != b->Data2 || a->Data3 != b->Data3) return FALSE;
    for (i = 0; i < 8; i++) {
        if (a->Data4[i] != b->Data4[i]) return FALSE;
    }
    return TRUE;
}

static BOOL parse_hex_run(const char *s, DWORD count, DWORD *out) {
    DWORD v = 0;
    DWORD i;
    for (i = 0; i < count; i++) {
        BYTE c = (BYTE)s[i];
        if (!is_hex(c)) return FALSE;
        v = (v << 4) | hex_val(c);
    }
    *out = v;
    return TRUE;
}

WASM_EXPORT BOOL SetupParseGuidA(const char *str, SETUP_GUID *out) {
    const char *p = str;
    DWORD d1, d2, d3, hi, b;
    DWORD i;
    if (!str || !out) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (*p == '{') p++;
    if (!parse_hex_run(p, 8, &d1)) { g_last_error = ERROR_INVALID_DATA; return FALSE; }
    p += 8;
    if (*p++ != '-') { g_last_error = ERROR_INVALID_DATA; return FALSE; }
    if (!parse_hex_run(p, 4, &d2)) { g_last_error = ERROR_INVALID_DATA; return FALSE; }
    p += 4;
    if (*p++ != '-') { g_last_error = ERROR_INVALID_DATA; return FALSE; }
    if (!parse_hex_run(p, 4, &d3)) { g_last_error = ERROR_INVALID_DATA; return FALSE; }
    p += 4;
    if (*p++ != '-') { g_last_error = ERROR_INVALID_DATA; return FALSE; }
    if (!parse_hex_run(p, 4, &hi)) { g_last_error = ERROR_INVALID_DATA; return FALSE; }
    p += 4;
    if (*p++ != '-') { g_last_error = ERROR_INVALID_DATA; return FALSE; }
    out->Data1 = d1;
    out->Data2 = (WORD)d2;
    out->Data3 = (WORD)d3;
    out->Data4[0] = (BYTE)((hi >> 8) & 0xFFu);
    out->Data4[1] = (BYTE)(hi & 0xFFu);
    for (i = 0; i < 6; i++) {
        if (!parse_hex_run(p + i * 2u, 2, &b)) {
            g_last_error = ERROR_INVALID_DATA;
            return FALSE;
        }
        out->Data4[2 + i] = (BYTE)(b & 0xFFu);
    }
    p += 12;
    if (*str == '{') {
        if (*p != '}') { g_last_error = ERROR_INVALID_DATA; return FALSE; }
        p++;
    }
    if (*p != '\0') { g_last_error = ERROR_INVALID_DATA; return FALSE; }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

static char hex_digit_upper(DWORD n) {
    static const char digits[] = "0123456789ABCDEF";
    return digits[n & 0xFu];
}

static void write_hex_bytes(char *dst, DWORD val, DWORD digits) {
    DWORD i;
    for (i = 0; i < digits; i++) {
        DWORD shift = (digits - 1u - i) * 4u;
        dst[i] = hex_digit_upper((val >> shift) & 0xFu);
    }
}

WASM_EXPORT BOOL SetupFormatGuidA(const SETUP_GUID *guid, char *buf, DWORD buf_size) {
    DWORD i;
    if (!guid || !buf || buf_size < 39u) {
        g_last_error = buf_size < 39u ? ERROR_INSUFFICIENT_BUFFER : ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    buf[0] = '{';
    write_hex_bytes(buf + 1, guid->Data1, 8);
    buf[9] = '-';
    write_hex_bytes(buf + 10, guid->Data2, 4);
    buf[14] = '-';
    write_hex_bytes(buf + 15, guid->Data3, 4);
    buf[19] = '-';
    write_hex_bytes(buf + 20, guid->Data4[0], 2);
    write_hex_bytes(buf + 22, guid->Data4[1], 2);
    buf[24] = '-';
    for (i = 0; i < 6; i++) {
        write_hex_bytes(buf + 25 + i * 2u, guid->Data4[2 + i], 2);
    }
    buf[37] = '}';
    buf[38] = '\0';
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- Standard Setup Class GUID Registry ---- */

typedef struct {
    const char *name;
    SETUP_GUID  guid;
    const char *desc;
} BUILTIN_CLASS;

static const BUILTIN_CLASS g_builtin_classes[] = {
    { "Battery",         { 0x72631E54u, 0x78A4u, 0x11D0u, { 0xBC,0xF7,0x00,0xAA,0x00,0xB7,0xB3,0x2A } }, "Batteries" },
    { "Bluetooth",       { 0xE0CBF06Cu, 0xCD8Bu, 0x4647u, { 0xBB,0x8A,0x26,0x3B,0x43,0xF0,0xF9,0x74 } }, "Bluetooth Radios" },
    { "CDROM",           { 0x4D36E965u, 0xE325u, 0x11CEu, { 0xBF,0xC1,0x08,0x00,0x2B,0xE1,0x03,0x18 } }, "DVD/CD-ROM drives" },
    { "DiskDrive",       { 0x4D36E967u, 0xE325u, 0x11CEu, { 0xBF,0xC1,0x08,0x00,0x2B,0xE1,0x03,0x18 } }, "Disk drives" },
    { "Display",         { 0x4D36E968u, 0xE325u, 0x11CEu, { 0xBF,0xC1,0x08,0x00,0x2B,0xE1,0x03,0x18 } }, "Display adapters" },
    { "fdc",             { 0x4D36E969u, 0xE325u, 0x11CEu, { 0xBF,0xC1,0x08,0x00,0x2B,0xE1,0x03,0x18 } }, "Floppy disk controllers" },
    { "FloppyDisk",      { 0x4D36E980u, 0xE325u, 0x11CEu, { 0xBF,0xC1,0x08,0x00,0x2B,0xE1,0x03,0x18 } }, "Floppy disk drives" },
    { "hdc",             { 0x4D36E96Au, 0xE325u, 0x11CEu, { 0xBF,0xC1,0x08,0x00,0x2B,0xE1,0x03,0x18 } }, "IDE ATA/ATAPI controllers" },
    { "HIDClass",        { 0x745A17A0u, 0x74D3u, 0x11D0u, { 0xB6,0xFE,0x00,0xA0,0xC9,0x0F,0x57,0xDA } }, "Human Interface Devices" },
    { "Image",           { 0x6BDD1FC6u, 0x810Fu, 0x11D0u, { 0xBE,0xC7,0x08,0x00,0x2B,0xE2,0x09,0x2F } }, "Imaging devices" },
    { "Keyboard",        { 0x4D36E96Bu, 0xE325u, 0x11CEu, { 0xBF,0xC1,0x08,0x00,0x2B,0xE1,0x03,0x18 } }, "Keyboards" },
    { "LegacyDriver",    { 0x8ECC055Du, 0x047Fu, 0x11D1u, { 0xA5,0x37,0x00,0x00,0xF8,0x75,0x3E,0xD1 } }, "Non-Plug and Play Drivers" },
    { "Media",           { 0x4D36E96Cu, 0xE325u, 0x11CEu, { 0xBF,0xC1,0x08,0x00,0x2B,0xE1,0x03,0x18 } }, "Sound, video and game controllers" },
    { "Modem",           { 0x4D36E96Du, 0xE325u, 0x11CEu, { 0xBF,0xC1,0x08,0x00,0x2B,0xE1,0x03,0x18 } }, "Modems" },
    { "Monitor",         { 0x4D36E96Eu, 0xE325u, 0x11CEu, { 0xBF,0xC1,0x08,0x00,0x2B,0xE1,0x03,0x18 } }, "Monitors" },
    { "Mouse",           { 0x4D36E96Fu, 0xE325u, 0x11CEu, { 0xBF,0xC1,0x08,0x00,0x2B,0xE1,0x03,0x18 } }, "Mice and other pointing devices" },
    { "Net",             { 0x4D36E972u, 0xE325u, 0x11CEu, { 0xBF,0xC1,0x08,0x00,0x2B,0xE1,0x03,0x18 } }, "Network adapters" },
    { "Ports",           { 0x4D36E978u, 0xE325u, 0x11CEu, { 0xBF,0xC1,0x08,0x00,0x2B,0xE1,0x03,0x18 } }, "Ports (COM & LPT)" },
    { "Printer",         { 0x4D36E979u, 0xE325u, 0x11CEu, { 0xBF,0xC1,0x08,0x00,0x2B,0xE1,0x03,0x18 } }, "Printers" },
    { "Processor",       { 0x50127DC3u, 0x0F36u, 0x415Eu, { 0xA6,0xCC,0x4C,0xB3,0xBE,0x91,0x0B,0x65 } }, "Processors" },
    { "SCSIAdapter",     { 0x4D36E97Bu, 0xE325u, 0x11CEu, { 0xBF,0xC1,0x08,0x00,0x2B,0xE1,0x03,0x18 } }, "SCSI and RAID controllers" },
    { "SmartCardReader", { 0x50DD5230u, 0xBA8Au, 0x11D1u, { 0xBF,0x5D,0x00,0x00,0xF8,0x05,0xF5,0x30 } }, "Smart card readers" },
    { "System",          { 0x4D36E97Du, 0xE325u, 0x11CEu, { 0xBF,0xC1,0x08,0x00,0x2B,0xE1,0x03,0x18 } }, "System devices" },
    { "Unknown",         { 0x4D36E97Eu, 0xE325u, 0x11CEu, { 0xBF,0xC1,0x08,0x00,0x2B,0xE1,0x03,0x18 } }, "Other devices" },
    { "USB",             { 0x36FC9E60u, 0xC465u, 0x11CFu, { 0x80,0x56,0x44,0x45,0x53,0x54,0x00,0x00 } }, "Universal Serial Bus controllers" },
    { "Volume",          { 0x71A27CDDu, 0x812Au, 0x11D0u, { 0xBE,0xC7,0x08,0x00,0x2B,0xE2,0x09,0x2F } }, "Storage volumes" }
};

#define BUILTIN_CLASS_COUNT (sizeof(g_builtin_classes) / sizeof(g_builtin_classes[0]))

typedef struct {
    BOOL       in_use;
    char       name[MAX_CLASS_NAME];
    SETUP_GUID guid;
    char       desc[MAX_CLASS_DESC];
} CUSTOM_CLASS;

static CUSTOM_CLASS g_custom_classes[MAX_CUSTOM_CLASSES];

static BOOL find_class_by_guid(const SETUP_GUID *guid, const char **name_out, const char **desc_out) {
    DWORD i;
    if (!guid) return FALSE;
    for (i = 0; i < BUILTIN_CLASS_COUNT; i++) {
        if (SetupGuidEqual(&g_builtin_classes[i].guid, guid)) {
            if (name_out) *name_out = g_builtin_classes[i].name;
            if (desc_out) *desc_out = g_builtin_classes[i].desc;
            return TRUE;
        }
    }
    for (i = 0; i < MAX_CUSTOM_CLASSES; i++) {
        if (g_custom_classes[i].in_use && SetupGuidEqual(&g_custom_classes[i].guid, guid)) {
            if (name_out) *name_out = g_custom_classes[i].name;
            if (desc_out) *desc_out = g_custom_classes[i].desc;
            return TRUE;
        }
    }
    return FALSE;
}

WASM_EXPORT BOOL SetupDiRegisterClassA(const char *class_name, const SETUP_GUID *class_guid, const char *description) {
    DWORD i;
    if (!class_name || class_name[0] == '\0' || !class_guid) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (i = 0; i < MAX_CUSTOM_CLASSES; i++) {
        if (g_custom_classes[i].in_use && SetupGuidEqual(&g_custom_classes[i].guid, class_guid)) {
            str_copy_fixed(g_custom_classes[i].name, MAX_CLASS_NAME, class_name);
            str_copy_fixed(g_custom_classes[i].desc, MAX_CLASS_DESC, description ? description : class_name);
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }
    for (i = 0; i < MAX_CUSTOM_CLASSES; i++) {
        if (!g_custom_classes[i].in_use) {
            g_custom_classes[i].in_use = TRUE;
            str_copy_fixed(g_custom_classes[i].name, MAX_CLASS_NAME, class_name);
            g_custom_classes[i].guid = *class_guid;
            str_copy_fixed(g_custom_classes[i].desc, MAX_CLASS_DESC, description ? description : class_name);
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }
    g_last_error = ERROR_OUTOFMEMORY;
    return FALSE;
}

WASM_EXPORT BOOL SetupDiClassGuidsFromNameA(const char *class_name, SETUP_GUID *guid_list, DWORD list_size, DWORD *req_size) {
    DWORD i;
    DWORD count = 0;
    if (!class_name) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (i = 0; i < BUILTIN_CLASS_COUNT; i++) {
        if (str_eq_ci(g_builtin_classes[i].name, class_name)) {
            if (guid_list && count < list_size) {
                guid_list[count] = g_builtin_classes[i].guid;
            }
            count++;
        }
    }
    for (i = 0; i < MAX_CUSTOM_CLASSES; i++) {
        if (g_custom_classes[i].in_use && str_eq_ci(g_custom_classes[i].name, class_name)) {
            if (guid_list && count < list_size) {
                guid_list[count] = g_custom_classes[i].guid;
            }
            count++;
        }
    }
    if (req_size) *req_size = count;
    if (!guid_list || list_size < count) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL SetupDiClassNameFromGuidA(const SETUP_GUID *class_guid, char *name_buf, DWORD name_size, DWORD *req_size) {
    const char *name = NULL;
    if (!class_guid) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!find_class_by_guid(class_guid, &name, NULL)) {
        g_last_error = ERROR_INVALID_CLASS;
        return FALSE;
    }
    return (BOOL)copy_out_str(name, name_buf, name_size, req_size);
}

WASM_EXPORT BOOL SetupDiGetClassDescriptionA(const SETUP_GUID *class_guid, char *desc_buf, DWORD desc_size, DWORD *req_size) {
    const char *desc = NULL;
    if (!class_guid) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!find_class_by_guid(class_guid, NULL, &desc)) {
        g_last_error = ERROR_INVALID_CLASS;
        return FALSE;
    }
    return (BOOL)copy_out_str(desc, desc_buf, desc_size, req_size);
}

WASM_EXPORT BOOL SetupDiBuildClassInfoList(DWORD flags, SETUP_GUID *guid_list, DWORD list_size, DWORD *req_size) {
    DWORD i;
    DWORD count = 0;
    BOOL skip_display_skip = (flags & DIBCI_NODISPLAYCLASS) != 0;
    for (i = 0; i < BUILTIN_CLASS_COUNT; i++) {
        if (skip_display_skip && str_eq_ci(g_builtin_classes[i].name, "LegacyDriver")) {
            continue;
        }
        if (guid_list && count < list_size) {
            guid_list[count] = g_builtin_classes[i].guid;
        }
        count++;
    }
    for (i = 0; i < MAX_CUSTOM_CLASSES; i++) {
        if (!g_custom_classes[i].in_use) continue;
        if (skip_display_skip && str_eq_ci(g_custom_classes[i].name, "LegacyDriver")) {
            continue;
        }
        if (guid_list && count < list_size) {
            guid_list[count] = g_custom_classes[i].guid;
        }
        count++;
    }
    if (req_size) *req_size = count;
    if (!guid_list || list_size < count) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- INF parser static pool ---- */

typedef struct {
    DWORD name_off;
    DWORD name_len;
    DWORD first_line; /* index into inf->lines */
    DWORD line_count;
} INF_SECTION;

typedef struct {
    BOOL  has_key;
    DWORD key_off;
    DWORD key_len;
    DWORD first_field; /* index into inf->fields */
    DWORD field_count;
    DWORD next_in_sec; /* linked list within section, 0xFFFFFFFFu = end */
} INF_LINE;

typedef struct {
    DWORD off;
    DWORD len;
} INF_FIELD;

typedef struct {
    BOOL        in_use;
    DWORD       style;
    DWORD       sec_count;
    DWORD       line_count;
    DWORD       field_count;
    DWORD       str_used;
    INF_SECTION sections[MAX_INF_SECTIONS];
    INF_LINE    lines[MAX_INF_LINES];
    INF_FIELD   fields[MAX_INF_FIELDS];
    char        strings[INF_STR_POOL_SIZE];
} INF_HANDLE_OBJ;

static INF_HANDLE_OBJ g_infs[MAX_INF_HANDLES];

static INF_HANDLE_OBJ *get_inf_obj(INT hinf) {
    if (hinf <= 0 || (DWORD)hinf > MAX_INF_HANDLES) return NULL;
    if (!g_infs[hinf - 1].in_use) return NULL;
    return &g_infs[hinf - 1];
}

static DWORD inf_intern(INF_HANDLE_OBJ *inf, const char *data, DWORD len) {
    DWORD off;
    if (inf->str_used + len + 1u > INF_STR_POOL_SIZE) return 0xFFFFFFFFu;
    off = inf->str_used;
    if (len > 0) mem_copy(inf->strings + off, data, len);
    inf->strings[off + len] = '\0';
    inf->str_used += len + 1u;
    return off;
}

static INT inf_find_section(const INF_HANDLE_OBJ *inf, const char *name, DWORD name_len) {
    DWORD i;
    for (i = 0; i < inf->sec_count; i++) {
        if (str_eq_ci_n(inf->strings + inf->sections[i].name_off, inf->sections[i].name_len, name, name_len)) {
            return (INT)i;
        }
    }
    return -1;
}

static INT inf_add_or_get_section(INF_HANDLE_OBJ *inf, const char *name, DWORD name_len) {
    INT idx = inf_find_section(inf, name, name_len);
    DWORD off;
    if (idx >= 0) return idx;
    if (inf->sec_count >= MAX_INF_SECTIONS) return -1;
    off = inf_intern(inf, name, name_len);
    if (off == 0xFFFFFFFFu) return -1;
    idx = (INT)inf->sec_count++;
    inf->sections[idx].name_off = off;
    inf->sections[idx].name_len = name_len;
    inf->sections[idx].first_line = 0xFFFFFFFFu;
    inf->sections[idx].line_count = 0;
    return idx;
}

static DWORD trim_bounds(const char *s, DWORD len, DWORD *start_out) {
    DWORD start = 0;
    DWORD end = len;
    while (start < end && is_space((BYTE)s[start])) start++;
    while (end > start && is_space((BYTE)s[end - 1])) end--;
    *start_out = start;
    return end - start;
}

static BOOL parse_inf_line_into(INF_HANDLE_OBJ *inf, DWORD sec_idx, const char *line, DWORD line_len) {
    INF_LINE *ln;
    char cur[1024];
    DWORD cur_len = 0;
    BOOL in_quote = FALSE;
    BOOL quoted = FALSE;
    char pending_sp[256];
    DWORD pending_sp_len = 0;
    BOOL has_key = FALSE;
    DWORD key_off = 0;
    DWORD key_len = 0;
    DWORD first_field = inf->field_count;
    DWORD field_count = 0;
    DWORD i;
    DWORD line_idx;

    if (inf->line_count >= MAX_INF_LINES) return FALSE;

    for (i = 0; i < line_len; i++) {
        BYTE ch = (BYTE)line[i];
        if (in_quote) {
            if (ch == '"') {
                if (i + 1u < line_len && line[i + 1u] == '"') {
                    if (cur_len + 1u < sizeof(cur)) cur[cur_len++] = '"';
                    i++;
                } else {
                    in_quote = FALSE;
                }
            } else {
                if (cur_len + 1u < sizeof(cur)) cur[cur_len++] = (char)ch;
            }
            continue;
        }
        if (ch == '"') {
            DWORD ts = 0;
            DWORD tl = trim_bounds(cur, cur_len, &ts);
            if (!quoted && tl == 0) {
                cur_len = 0;
            } else {
                DWORD j;
                for (j = 0; j < pending_sp_len && cur_len + 1u < sizeof(cur); j++) {
                    cur[cur_len++] = pending_sp[j];
                }
            }
            pending_sp_len = 0;
            in_quote = TRUE;
            quoted = TRUE;
        } else if (ch == ',') {
            DWORD f_start = 0;
            DWORD f_len;
            DWORD f_off;
            if (quoted) {
                f_start = 0;
                f_len = cur_len;
            } else {
                f_len = trim_bounds(cur, cur_len, &f_start);
            }
            if (inf->field_count >= MAX_INF_FIELDS) return FALSE;
            f_off = inf_intern(inf, cur + f_start, f_len);
            if (f_off == 0xFFFFFFFFu) return FALSE;
            inf->fields[inf->field_count].off = f_off;
            inf->fields[inf->field_count].len = f_len;
            inf->field_count++;
            field_count++;
            cur_len = 0;
            quoted = FALSE;
            pending_sp_len = 0;
        } else if (ch == '=' && !has_key && field_count == 0) {
            DWORD k_start = 0;
            DWORD k_len;
            if (quoted) {
                k_start = 0;
                k_len = cur_len;
            } else {
                k_len = trim_bounds(cur, cur_len, &k_start);
            }
            key_off = inf_intern(inf, cur + k_start, k_len);
            if (key_off == 0xFFFFFFFFu) return FALSE;
            key_len = k_len;
            has_key = TRUE;
            cur_len = 0;
            quoted = FALSE;
            pending_sp_len = 0;
        } else if (ch == ' ' || ch == '\t') {
            if (quoted) {
                if (pending_sp_len < sizeof(pending_sp)) pending_sp[pending_sp_len++] = (char)ch;
            } else {
                if (cur_len + 1u < sizeof(cur)) cur[cur_len++] = (char)ch;
            }
        } else {
            DWORD j;
            for (j = 0; j < pending_sp_len && cur_len + 1u < sizeof(cur); j++) {
                cur[cur_len++] = pending_sp[j];
            }
            pending_sp_len = 0;
            if (cur_len + 1u < sizeof(cur)) cur[cur_len++] = (char)ch;
        }
    }

    {
        DWORD ts = 0;
        DWORD tl = trim_bounds(cur, cur_len, &ts);
        if (tl > 0 || quoted || field_count > 0) {
            DWORD f_start = quoted ? 0u : ts;
            DWORD f_len = quoted ? cur_len : tl;
            DWORD f_off;
            if (inf->field_count >= MAX_INF_FIELDS) return FALSE;
            f_off = inf_intern(inf, cur + f_start, f_len);
            if (f_off == 0xFFFFFFFFu) return FALSE;
            inf->fields[inf->field_count].off = f_off;
            inf->fields[inf->field_count].len = f_len;
            inf->field_count++;
            field_count++;
        }
    }

    line_idx = inf->line_count++;
    ln = &inf->lines[line_idx];
    ln->has_key = has_key;
    ln->key_off = key_off;
    ln->key_len = key_len;
    ln->first_field = first_field;
    ln->field_count = field_count;
    ln->next_in_sec = 0xFFFFFFFFu;

    {
        INF_SECTION *sec = &inf->sections[sec_idx];
        if (sec->first_line == 0xFFFFFFFFu) {
            sec->first_line = line_idx;
        } else {
            DWORD cur_l = sec->first_line;
            while (inf->lines[cur_l].next_in_sec != 0xFFFFFFFFu) {
                cur_l = inf->lines[cur_l].next_in_sec;
            }
            inf->lines[cur_l].next_in_sec = line_idx;
        }
        sec->line_count++;
    }

    return TRUE;
}

static BOOL get_inf_version_raw(const INF_HANDLE_OBJ *inf, const char *key, const char **val_out, DWORD *len_out) {
    INT sec_idx = inf_find_section(inf, "Version", 7);
    DWORD cur;
    DWORD key_len = (DWORD)str_len(key);
    if (sec_idx < 0) return FALSE;
    cur = inf->sections[sec_idx].first_line;
    while (cur != 0xFFFFFFFFu) {
        const INF_LINE *ln = &inf->lines[cur];
        if (ln->has_key && str_eq_ci_n(inf->strings + ln->key_off, ln->key_len, key, key_len)) {
            if (ln->field_count > 0) {
                const INF_FIELD *f = &inf->fields[ln->first_field];
                *val_out = inf->strings + f->off;
                *len_out = f->len;
                return TRUE;
            }
            return FALSE;
        }
        cur = ln->next_in_sec;
    }
    return FALSE;
}

static BOOL detect_inf_win4(const INF_HANDLE_OBJ *inf) {
    const char *sig = NULL;
    DWORD len = 0;
    if (!get_inf_version_raw(inf, "Signature", &sig, &len)) return FALSE;
    if (str_eq_ci_n(sig, len, "$chicago$", 9)) return TRUE;
    if (str_eq_ci_n(sig, len, "$windows nt$", 12)) return TRUE;
    if (str_eq_ci_n(sig, len, "$windows 95$", 12)) return TRUE;
    return FALSE;
}

static BOOL lookup_string_token(const INF_HANDLE_OBJ *inf, const char *tok, DWORD tok_len, const char **val_out, DWORD *len_out) {
    /* First search [Strings] and then any [Strings.<lang>] section overrides. */
    DWORD i;
    BOOL found = FALSE;
    for (i = 0; i < inf->sec_count; i++) {
        const char *sname = inf->strings + inf->sections[i].name_off;
        DWORD slen = inf->sections[i].name_len;
        if (slen == 7 && str_eq_ci_n(sname, slen, "Strings", 7)) {
            DWORD cur = inf->sections[i].first_line;
            while (cur != 0xFFFFFFFFu) {
                const INF_LINE *ln = &inf->lines[cur];
                if (ln->has_key && str_eq_ci_n(inf->strings + ln->key_off, ln->key_len, tok, tok_len)) {
                    if (ln->field_count > 0) {
                        const INF_FIELD *f = &inf->fields[ln->first_field];
                        *val_out = inf->strings + f->off;
                        *len_out = f->len;
                        found = TRUE;
                    }
                }
                cur = ln->next_in_sec;
            }
        }
    }
    for (i = 0; i < inf->sec_count; i++) {
        const char *sname = inf->strings + inf->sections[i].name_off;
        DWORD slen = inf->sections[i].name_len;
        if (slen > 8 && str_eq_ci_n(sname, 8, "Strings.", 8)) {
            DWORD cur = inf->sections[i].first_line;
            while (cur != 0xFFFFFFFFu) {
                const INF_LINE *ln = &inf->lines[cur];
                if (ln->has_key && str_eq_ci_n(inf->strings + ln->key_off, ln->key_len, tok, tok_len)) {
                    if (ln->field_count > 0) {
                        const INF_FIELD *f = &inf->fields[ln->first_field];
                        *val_out = inf->strings + f->off;
                        *len_out = f->len;
                        found = TRUE;
                    }
                }
                cur = ln->next_in_sec;
            }
        }
    }
    return found;
}

static DWORD expand_inf_tokens(const INF_HANDLE_OBJ *inf, const char *src, DWORD src_len, char *dst, DWORD dst_cap) {
    DWORD i = 0;
    DWORD out = 0;
    while (i < src_len) {
        if (src[i] == '%') {
            DWORD j = i + 1u;
            while (j < src_len && src[j] != '%') j++;
            if (j < src_len) {
                DWORD tlen = j - (i + 1u);
                if (tlen == 0) {
                    if (dst && out + 1u < dst_cap) dst[out] = '%';
                    out++;
                } else {
                    const char *val = NULL;
                    DWORD vlen = 0;
                    if (inf && lookup_string_token(inf, src + i + 1u, tlen, &val, &vlen)) {
                        DWORD k;
                        for (k = 0; k < vlen; k++) {
                            if (dst && out + 1u < dst_cap) dst[out] = val[k];
                            out++;
                        }
                    } else {
                        DWORD k;
                        for (k = i; k <= j; k++) {
                            if (dst && out + 1u < dst_cap) dst[out] = src[k];
                            out++;
                        }
                    }
                }
                i = j + 1u;
                continue;
            }
        }
        if (dst && out + 1u < dst_cap) dst[out] = src[i];
        out++;
        i++;
    }
    if (dst && dst_cap > 0) {
        DWORD term = out < dst_cap ? out : dst_cap - 1u;
        dst[term] = '\0';
    }
    return out;
}

WASM_EXPORT INT SetupOpenInfBufferA(const char *text, DWORD text_len, DWORD inf_style, DWORD *error_line) {
    DWORD slot;
    INF_HANDLE_OBJ *inf;
    INT cur_sec = -1;
    DWORD pos = 0;
    DWORD line_num = 0;
    char pending[2048];
    DWORD pending_len = 0;

    if (error_line) *error_line = 0;
    if (!text) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0;
    }

    for (slot = 0; slot < MAX_INF_HANDLES; slot++) {
        if (!g_infs[slot].in_use) break;
    }
    if (slot == MAX_INF_HANDLES) {
        g_last_error = ERROR_OUTOFMEMORY;
        return 0;
    }

    inf = &g_infs[slot];
    mem_zero(inf, sizeof(*inf));
    inf->in_use = TRUE;

    /* Skip UTF-8 BOM if present. */
    if (text_len >= 3 && (BYTE)text[0] == 0xEF && (BYTE)text[1] == 0xBB && (BYTE)text[2] == 0xBF) {
        pos = 3;
    }

    while (pos <= text_len) {
        DWORD start = pos;
        DWORD raw_len;
        BOOL in_quote = FALSE;
        DWORD body_end;
        DWORD i;
        BOOL continued = FALSE;
        DWORD ts = 0;
        DWORD tl;

        if (pos == text_len && pending_len == 0) break;
        line_num++;
        while (pos < text_len && text[pos] != '\n' && text[pos] != '\r') pos++;
        raw_len = pos - start;
        if (pos < text_len) {
            if (text[pos] == '\r' && pos + 1u < text_len && text[pos + 1u] == '\n') pos += 2;
            else pos += 1;
        }

        for (i = 0; i < raw_len && pending_len + 1u < sizeof(pending); i++) {
            pending[pending_len++] = text[start + i];
        }

        body_end = pending_len;
        for (i = 0; i < pending_len; i++) {
            if (pending[i] == '"') in_quote = !in_quote;
            else if (pending[i] == ';' && !in_quote) {
                body_end = i;
                break;
            }
        }
        while (body_end > 0 && is_space((BYTE)pending[body_end - 1])) body_end--;

        if (!in_quote && body_end > 0 && pending[body_end - 1] == '\\' && pos < text_len) {
            pending_len = body_end - 1u;
            continued = TRUE;
        }
        if (continued) continue;

        tl = trim_bounds(pending, body_end, &ts);
        if (tl > 0) {
            const char *line = pending + ts;
            if (line[0] == '[') {
                DWORD end_b = 1;
                DWORD ns = 0;
                DWORD nl;
                while (end_b < tl && line[end_b] != ']') end_b++;
                nl = trim_bounds(line + 1, end_b - 1u, &ns);
                cur_sec = inf_add_or_get_section(inf, line + 1 + ns, nl);
                if (cur_sec < 0) {
                    inf->in_use = FALSE;
                    if (error_line) *error_line = line_num;
                    g_last_error = ERROR_OUTOFMEMORY;
                    return 0;
                }
            } else if (cur_sec >= 0) {
                if (!parse_inf_line_into(inf, (DWORD)cur_sec, line, tl)) {
                    inf->in_use = FALSE;
                    if (error_line) *error_line = line_num;
                    g_last_error = ERROR_OUTOFMEMORY;
                    return 0;
                }
            }
        }
        pending_len = 0;
        if (pos == text_len) break;
    }

    inf->style = detect_inf_win4(inf) ? INF_STYLE_WIN4 : INF_STYLE_OLDNT;
    if (inf_style != INF_STYLE_NONE && (inf_style & inf->style) == 0) {
        inf->in_use = FALSE;
        g_last_error = ERROR_WRONG_INF_STYLE;
        return 0;
    }

    g_last_error = ERROR_SUCCESS;
    return (INT)(slot + 1u);
}

WASM_EXPORT INT SetupOpenInfFileA(const char *inf_text, const char *inf_class, DWORD inf_style, DWORD *error_line) {
    INT hinf;
    INF_HANDLE_OBJ *inf;
    if (!inf_text) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0;
    }
    hinf = SetupOpenInfBufferA(inf_text, (DWORD)str_len(inf_text), inf_style, error_line);
    if (hinf <= 0) return 0;
    if (inf_class && inf_class[0] != '\0') {
        const char *cls = NULL;
        DWORD cls_len = 0;
        inf = get_inf_obj(hinf);
        if (!inf || !get_inf_version_raw(inf, "Class", &cls, &cls_len) ||
            !str_eq_ci_n(cls, cls_len, inf_class, (DWORD)str_len(inf_class))) {
            if (inf) inf->in_use = FALSE;
            g_last_error = ERROR_WRONG_INF_STYLE;
            return 0;
        }
    }
    return hinf;
}

WASM_EXPORT BOOL SetupCloseInfFile(INT hinf) {
    INF_HANDLE_OBJ *inf = get_inf_obj(hinf);
    if (!inf) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    inf->in_use = FALSE;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT DWORD SetupGetInfStyle(INT hinf) {
    const INF_HANDLE_OBJ *inf = get_inf_obj(hinf);
    if (!inf) {
        g_last_error = ERROR_INVALID_HANDLE;
        return INF_STYLE_NONE;
    }
    g_last_error = ERROR_SUCCESS;
    return inf->style;
}

WASM_EXPORT DWORD SetupGetInfSectionCount(INT hinf) {
    const INF_HANDLE_OBJ *inf = get_inf_obj(hinf);
    if (!inf) {
        g_last_error = ERROR_INVALID_HANDLE;
        return 0;
    }
    g_last_error = ERROR_SUCCESS;
    return inf->sec_count;
}

WASM_EXPORT BOOL SetupGetInfSectionNameA(INT hinf, DWORD index, char *buf, DWORD buf_size, DWORD *req_size) {
    const INF_HANDLE_OBJ *inf = get_inf_obj(hinf);
    if (!inf) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (index >= inf->sec_count) {
        g_last_error = ERROR_NO_MORE_ITEMS;
        return FALSE;
    }
    return (BOOL)copy_out_str(inf->strings + inf->sections[index].name_off, buf, buf_size, req_size);
}

WASM_EXPORT INT SetupGetLineCountA(INT hinf, const char *section) {
    const INF_HANDLE_OBJ *inf = get_inf_obj(hinf);
    INT sec_idx;
    if (!inf || !section) {
        g_last_error = inf ? ERROR_INVALID_PARAMETER : ERROR_INVALID_HANDLE;
        return -1;
    }
    sec_idx = inf_find_section(inf, section, (DWORD)str_len(section));
    if (sec_idx < 0) {
        g_last_error = ERROR_SECTION_NOT_FOUND;
        return -1;
    }
    g_last_error = ERROR_SUCCESS;
    return (INT)inf->sections[sec_idx].line_count;
}

static const INF_LINE *get_context_line(const SETUP_INFCONTEXT *ctx, const INF_HANDLE_OBJ **inf_out) {
    const INF_HANDLE_OBJ *inf;
    if (!ctx) return NULL;
    inf = get_inf_obj(ctx->Inf);
    if (!inf) return NULL;
    if (ctx->Section >= inf->sec_count) return NULL;
    if (ctx->Line >= inf->line_count) return NULL;
    if (inf_out) *inf_out = inf;
    return &inf->lines[ctx->Line];
}

static BOOL line_matches_key(const INF_HANDLE_OBJ *inf, const INF_LINE *ln, const char *key, DWORD key_len) {
    if (ln->has_key) {
        return str_eq_ci_n(inf->strings + ln->key_off, ln->key_len, key, key_len);
    }
    if (ln->field_count == 1) {
        const INF_FIELD *f = &inf->fields[ln->first_field];
        return str_eq_ci_n(inf->strings + f->off, f->len, key, key_len);
    }
    return FALSE;
}

WASM_EXPORT BOOL SetupFindFirstLineA(INT hinf, const char *section, const char *key, SETUP_INFCONTEXT *ctx) {
    const INF_HANDLE_OBJ *inf = get_inf_obj(hinf);
    INT sec_idx;
    DWORD cur;
    DWORD key_len = key ? (DWORD)str_len(key) : 0;
    if (!inf || !section || !ctx) {
        g_last_error = inf ? ERROR_INVALID_PARAMETER : ERROR_INVALID_HANDLE;
        return FALSE;
    }
    sec_idx = inf_find_section(inf, section, (DWORD)str_len(section));
    if (sec_idx < 0) {
        g_last_error = ERROR_SECTION_NOT_FOUND;
        return FALSE;
    }
    cur = inf->sections[sec_idx].first_line;
    while (cur != 0xFFFFFFFFu) {
        const INF_LINE *ln = &inf->lines[cur];
        if (!key || line_matches_key(inf, ln, key, key_len)) {
            ctx->Inf = hinf;
            ctx->CurrentInf = hinf;
            ctx->Section = (DWORD)sec_idx;
            ctx->Line = cur;
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
        cur = ln->next_in_sec;
    }
    g_last_error = ERROR_LINE_NOT_FOUND;
    return FALSE;
}

WASM_EXPORT BOOL SetupFindNextLine(const SETUP_INFCONTEXT *ctx_in, SETUP_INFCONTEXT *ctx_out) {
    const INF_HANDLE_OBJ *inf = NULL;
    const INF_LINE *ln = get_context_line(ctx_in, &inf);
    if (!ln || !ctx_out) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (ln->next_in_sec == 0xFFFFFFFFu) {
        g_last_error = ERROR_NO_MORE_ITEMS;
        return FALSE;
    }
    ctx_out->Inf = ctx_in->Inf;
    ctx_out->CurrentInf = ctx_in->CurrentInf;
    ctx_out->Section = ctx_in->Section;
    ctx_out->Line = ln->next_in_sec;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL SetupFindNextMatchLineA(const SETUP_INFCONTEXT *ctx_in, const char *key, SETUP_INFCONTEXT *ctx_out) {
    const INF_HANDLE_OBJ *inf = NULL;
    const INF_LINE *ln = get_context_line(ctx_in, &inf);
    DWORD cur;
    DWORD key_len = key ? (DWORD)str_len(key) : 0;
    if (!ln || !ctx_out) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    cur = ln->next_in_sec;
    while (cur != 0xFFFFFFFFu) {
        const INF_LINE *cand = &inf->lines[cur];
        if (!key || line_matches_key(inf, cand, key, key_len)) {
            ctx_out->Inf = ctx_in->Inf;
            ctx_out->CurrentInf = ctx_in->CurrentInf;
            ctx_out->Section = ctx_in->Section;
            ctx_out->Line = cur;
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
        cur = cand->next_in_sec;
    }
    g_last_error = ERROR_NO_MORE_ITEMS;
    return FALSE;
}

WASM_EXPORT BOOL SetupGetLineByIndexA(INT hinf, const char *section, DWORD index, SETUP_INFCONTEXT *ctx) {
    const INF_HANDLE_OBJ *inf = get_inf_obj(hinf);
    INT sec_idx;
    DWORD cur;
    DWORD i = 0;
    if (!inf || !section || !ctx) {
        g_last_error = inf ? ERROR_INVALID_PARAMETER : ERROR_INVALID_HANDLE;
        return FALSE;
    }
    sec_idx = inf_find_section(inf, section, (DWORD)str_len(section));
    if (sec_idx < 0) {
        g_last_error = ERROR_SECTION_NOT_FOUND;
        return FALSE;
    }
    cur = inf->sections[sec_idx].first_line;
    while (cur != 0xFFFFFFFFu) {
        if (i == index) {
            ctx->Inf = hinf;
            ctx->CurrentInf = hinf;
            ctx->Section = (DWORD)sec_idx;
            ctx->Line = cur;
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
        cur = inf->lines[cur].next_in_sec;
        i++;
    }
    g_last_error = ERROR_LINE_NOT_FOUND;
    return FALSE;
}

WASM_EXPORT DWORD SetupGetFieldCount(const SETUP_INFCONTEXT *ctx) {
    const INF_HANDLE_OBJ *inf = NULL;
    const INF_LINE *ln = get_context_line(ctx, &inf);
    if (!ln) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0;
    }
    g_last_error = ERROR_SUCCESS;
    return ln->field_count;
}

static BOOL get_raw_field(const INF_HANDLE_OBJ *inf, const INF_LINE *ln, DWORD field_index, const char **ptr_out, DWORD *len_out) {
    if (field_index == 0) {
        if (ln->has_key) {
            *ptr_out = inf->strings + ln->key_off;
            *len_out = ln->key_len;
            return TRUE;
        }
        if (ln->field_count == 1) {
            const INF_FIELD *f = &inf->fields[ln->first_field];
            *ptr_out = inf->strings + f->off;
            *len_out = f->len;
            return TRUE;
        }
        return FALSE;
    }
    if (field_index - 1u >= ln->field_count) return FALSE;
    {
        const INF_FIELD *f = &inf->fields[ln->first_field + (field_index - 1u)];
        *ptr_out = inf->strings + f->off;
        *len_out = f->len;
        return TRUE;
    }
}

WASM_EXPORT BOOL SetupGetStringFieldA(const SETUP_INFCONTEXT *ctx, DWORD field_index, char *buf, DWORD buf_size, DWORD *req_size) {
    const INF_HANDLE_OBJ *inf = NULL;
    const INF_LINE *ln = get_context_line(ctx, &inf);
    const char *raw = NULL;
    DWORD raw_len = 0;
    DWORD expanded_len;
    DWORD need;
    if (!ln) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!get_raw_field(inf, ln, field_index, &raw, &raw_len)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    expanded_len = expand_inf_tokens(inf, raw, raw_len, NULL, 0);
    need = expanded_len + 1u;
    if (req_size) *req_size = need;
    if (!buf || buf_size < need) {
        if (buf && buf_size > 0) expand_inf_tokens(inf, raw, raw_len, buf, buf_size);
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    expand_inf_tokens(inf, raw, raw_len, buf, buf_size);
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL SetupGetMultiSzFieldA(const SETUP_INFCONTEXT *ctx, DWORD field_index, char *buf, DWORD buf_size, DWORD *req_size) {
    const INF_HANDLE_OBJ *inf = NULL;
    const INF_LINE *ln = get_context_line(ctx, &inf);
    DWORD fi;
    DWORD pos = 0;
    DWORD need = 0;
    if (!ln || field_index == 0 || field_index - 1u >= ln->field_count) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (fi = field_index; fi <= ln->field_count; fi++) {
        const char *raw = NULL;
        DWORD raw_len = 0;
        if (!get_raw_field(inf, ln, fi, &raw, &raw_len)) break;
        need += expand_inf_tokens(inf, raw, raw_len, NULL, 0) + 1u;
    }
    need += 1u; /* double NUL terminator */
    if (req_size) *req_size = need;
    if (!buf || buf_size < need) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    for (fi = field_index; fi <= ln->field_count; fi++) {
        const char *raw = NULL;
        DWORD raw_len = 0;
        DWORD w;
        if (!get_raw_field(inf, ln, fi, &raw, &raw_len)) break;
        w = expand_inf_tokens(inf, raw, raw_len, buf + pos, buf_size - pos);
        pos += w + 1u;
    }
    buf[pos] = '\0';
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

static BOOL parse_int_str(const char *s, INT *out) {
    BOOL neg = FALSE;
    DWORD val = 0;
    DWORD i = 0;
    if (!s || !out) return FALSE;
    while (is_space((BYTE)s[i])) i++;
    if (s[i] == '-') { neg = TRUE; i++; }
    else if (s[i] == '+') { i++; }
    if (s[i] == '0' && (s[i + 1] == 'x' || s[i + 1] == 'X')) {
        i += 2;
        if (!is_hex((BYTE)s[i])) return FALSE;
        while (is_hex((BYTE)s[i])) {
            val = (val << 4) | hex_val((BYTE)s[i]);
            i++;
        }
    } else {
        if (s[i] < '0' || s[i] > '9') return FALSE;
        while (s[i] >= '0' && s[i] <= '9') {
            val = val * 10u + (DWORD)(s[i] - '0');
            i++;
        }
    }
    while (is_space((BYTE)s[i])) i++;
    if (s[i] != '\0') return FALSE;
    *out = neg ? -(INT)val : (INT)val;
    return TRUE;
}

WASM_EXPORT BOOL SetupGetIntField(const SETUP_INFCONTEXT *ctx, DWORD field_index, INT *int_val) {
    char tmp[64];
    DWORD req = 0;
    if (!int_val) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!SetupGetStringFieldA(ctx, field_index, tmp, sizeof(tmp), &req)) {
        return FALSE;
    }
    if (!parse_int_str(tmp, int_val)) {
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL SetupGetBinaryField(const SETUP_INFCONTEXT *ctx, DWORD field_index, BYTE *buf, DWORD buf_size, DWORD *req_size) {
    const INF_HANDLE_OBJ *inf = NULL;
    const INF_LINE *ln = get_context_line(ctx, &inf);
    DWORD count;
    DWORD i;
    if (!ln || field_index == 0 || field_index - 1u >= ln->field_count) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    count = ln->field_count - (field_index - 1u);
    if (req_size) *req_size = count;
    if (buf && buf_size < count) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    if (!buf) {
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    for (i = 0; i < count; i++) {
        const char *raw = NULL;
        DWORD raw_len = 0;
        DWORD val = 0;
        DWORD j;
        get_raw_field(inf, ln, field_index + i, &raw, &raw_len);
        if (raw_len == 0 || raw_len > 2) {
            g_last_error = ERROR_INVALID_DATA;
            return FALSE;
        }
        for (j = 0; j < raw_len; j++) {
            if (!is_hex((BYTE)raw[j])) {
                g_last_error = ERROR_INVALID_DATA;
                return FALSE;
            }
            val = (val << 4) | hex_val((BYTE)raw[j]);
        }
        buf[i] = (BYTE)(val & 0xFFu);
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL SetupGetLineTextA(const SETUP_INFCONTEXT *ctx, INT hinf, const char *section, const char *key, char *buf, DWORD buf_size, DWORD *req_size) {
    SETUP_INFCONTEXT local_ctx;
    const SETUP_INFCONTEXT *use_ctx = ctx;
    const INF_HANDLE_OBJ *inf = NULL;
    const INF_LINE *ln;
    char tmp[2048];
    DWORD pos = 0;
    DWORD i;

    if (!use_ctx) {
        if (!SetupFindFirstLineA(hinf, section, key, &local_ctx)) return FALSE;
        use_ctx = &local_ctx;
    }
    ln = get_context_line(use_ctx, &inf);
    if (!ln) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (i = 0; i < ln->field_count; i++) {
        const char *raw = NULL;
        DWORD raw_len = 0;
        DWORD w;
        if (i > 0 && pos + 1u < sizeof(tmp)) tmp[pos++] = ',';
        get_raw_field(inf, ln, i + 1u, &raw, &raw_len);
        w = expand_inf_tokens(inf, raw, raw_len, tmp + pos, (DWORD)(sizeof(tmp) - pos));
        if (pos + w < sizeof(tmp)) pos += w;
        else pos = (DWORD)sizeof(tmp) - 1u;
    }
    tmp[pos] = '\0';
    return (BOOL)copy_out_str(tmp, buf, buf_size, req_size);
}

WASM_EXPORT BOOL SetupGetInfVersionValueA(INT hinf, const char *key, char *buf, DWORD buf_size, DWORD *req_size) {
    const INF_HANDLE_OBJ *inf = get_inf_obj(hinf);
    const char *raw = NULL;
    DWORD raw_len = 0;
    DWORD expanded_len;
    DWORD need;
    if (!inf || !key) {
        g_last_error = inf ? ERROR_INVALID_PARAMETER : ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (!get_inf_version_raw(inf, key, &raw, &raw_len)) {
        g_last_error = ERROR_NOT_FOUND;
        return FALSE;
    }
    expanded_len = expand_inf_tokens(inf, raw, raw_len, NULL, 0);
    need = expanded_len + 1u;
    if (req_size) *req_size = need;
    if (!buf || buf_size < need) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    expand_inf_tokens(inf, raw, raw_len, buf, buf_size);
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL SetupGetStringTableEntryA(INT hinf, const char *token, char *buf, DWORD buf_size, DWORD *req_size) {
    const INF_HANDLE_OBJ *inf = get_inf_obj(hinf);
    const char *val = NULL;
    DWORD vlen = 0;
    DWORD need;
    if (!inf || !token) {
        g_last_error = inf ? ERROR_INVALID_PARAMETER : ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (!lookup_string_token(inf, token, (DWORD)str_len(token), &val, &vlen)) {
        g_last_error = ERROR_NOT_FOUND;
        return FALSE;
    }
    need = vlen + 1u;
    if (req_size) *req_size = need;
    if (!buf || buf_size < need) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    mem_copy(buf, val, vlen);
    buf[vlen] = '\0';
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL SetupExpandStringA(INT hinf, const char *src, char *buf, DWORD buf_size, DWORD *req_size) {
    const INF_HANDLE_OBJ *inf = hinf > 0 ? get_inf_obj(hinf) : NULL;
    DWORD len;
    DWORD expanded;
    DWORD need;
    if (!src) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    len = (DWORD)str_len(src);
    expanded = expand_inf_tokens(inf, src, len, NULL, 0);
    need = expanded + 1u;
    if (req_size) *req_size = need;
    if (!buf || buf_size < need) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    expand_inf_tokens(inf, src, len, buf, buf_size);
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL SetupDiGetActualSectionToInstallA(INT hinf, const char *section, char *buf, DWORD buf_size, DWORD *req_size, DWORD *ext_offset) {
    const INF_HANDLE_OBJ *inf = get_inf_obj(hinf);
    static const char *const suffixes[] = { ".NTamd64", ".NTx86", ".NT", "" };
    char candidate[256];
    DWORD base_len;
    DWORD s_idx;
    if (!inf || !section) {
        g_last_error = inf ? ERROR_INVALID_PARAMETER : ERROR_INVALID_HANDLE;
        return FALSE;
    }
    base_len = (DWORD)str_len(section);
    if (base_len + 16u >= sizeof(candidate)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (s_idx = 0; s_idx < 4; s_idx++) {
        DWORD suf_len = (DWORD)str_len(suffixes[s_idx]);
        mem_copy(candidate, section, base_len);
        if (suf_len > 0) mem_copy(candidate + base_len, suffixes[s_idx], suf_len);
        candidate[base_len + suf_len] = '\0';
        if (s_idx == 3 || inf_find_section(inf, candidate, base_len + suf_len) >= 0) {
            if (ext_offset) *ext_offset = base_len;
            return (BOOL)copy_out_str(candidate, buf, buf_size, req_size);
        }
    }
    g_last_error = ERROR_SECTION_NOT_FOUND;
    return FALSE;
}

WASM_EXPORT BOOL SetupDiGetINFClassA(const char *inf_text, SETUP_GUID *class_guid, char *class_name, DWORD name_size, DWORD *req_size) {
    INT hinf;
    char guid_str[64];
    char name_str[MAX_CLASS_NAME];
    BOOL has_guid = FALSE;
    BOOL has_name = FALSE;
    SETUP_GUID parsed = g_null_guid;
    DWORD r = 0;

    if (!inf_text) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    hinf = SetupOpenInfBufferA(inf_text, (DWORD)str_len(inf_text), INF_STYLE_NONE, NULL);
    if (hinf <= 0) return FALSE;

    has_guid = SetupGetInfVersionValueA(hinf, "ClassGUID", guid_str, sizeof(guid_str), &r);
    has_name = SetupGetInfVersionValueA(hinf, "Class", name_str, sizeof(name_str), &r);
    SetupCloseInfFile(hinf);

    if (!has_guid && !has_name) {
        g_last_error = ERROR_NO_ASSOCIATED_CLASS;
        return FALSE;
    }
    if (has_guid) {
        if (!SetupParseGuidA(guid_str, &parsed)) parsed = g_null_guid;
    } else {
        DWORD need = 0;
        if (!SetupDiClassGuidsFromNameA(name_str, &parsed, 1, &need)) parsed = g_null_guid;
    }
    if (!has_name) {
        const char *found_name = NULL;
        if (find_class_by_guid(&parsed, &found_name, NULL)) {
            str_copy_fixed(name_str, sizeof(name_str), found_name);
        } else {
            name_str[0] = '\0';
        }
    }
    if (class_guid) *class_guid = parsed;
    return (BOOL)copy_out_str(name_str, class_name, name_size, req_size);
}

/* ---- Hardware-ID wildcard matching ---- */

static BOOL match_wildcard_ci(const char *pat, const char *str, DWORD *score_out) {
    const char *p = pat;
    const char *s = str;
    const char *star_p = NULL;
    const char *star_s = NULL;
    BOOL used_wild = FALSE;
    DWORD lit_matched = 0;

    while (*s != '\0') {
        if (*p == '*') {
            used_wild = TRUE;
            star_p = p++;
            star_s = s;
        } else if (*p == '?') {
            used_wild = TRUE;
            p++;
            s++;
        } else if (ascii_lower((BYTE)*p) == ascii_lower((BYTE)*s)) {
            lit_matched++;
            p++;
            s++;
        } else if (star_p != NULL) {
            p = star_p + 1;
            s = ++star_s;
        } else {
            return FALSE;
        }
    }
    while (*p == '*') {
        used_wild = TRUE;
        p++;
    }
    if (*p != '\0') return FALSE;
    if (score_out) {
        *score_out = used_wild ? (500u + lit_matched) : (1000u + lit_matched);
    }
    return TRUE;
}

WASM_EXPORT BOOL SetupMatchHardwareIdA(const char *pattern, const char *hardware_id) {
    if (!pattern || !hardware_id) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return match_wildcard_ci(pattern, hardware_id, NULL);
}

WASM_EXPORT BOOL SetupFindBestHardwareIdMatchA(
    INT hinf,
    const char *model_section,
    const char *hw_id,
    char *install_section_out,
    DWORD sec_buf_size,
    char *desc_out,
    DWORD desc_buf_size,
    DWORD *match_score
) {
    SETUP_INFCONTEXT ctx;
    DWORD best_score = 0;
    BOOL found = FALSE;
    char best_sec[128];
    char best_desc[256];

    if (!model_section || !hw_id) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!SetupFindFirstLineA(hinf, model_section, NULL, &ctx)) {
        return FALSE;
    }

    best_sec[0] = '\0';
    best_desc[0] = '\0';

    do {
        DWORD fcount = SetupGetFieldCount(&ctx);
        DWORD fi;
        for (fi = 2; fi <= fcount; fi++) {
            char cand_id[256];
            DWORD req = 0;
            DWORD score = 0;
            if (!SetupGetStringFieldA(&ctx, fi, cand_id, sizeof(cand_id), &req)) continue;
            if (match_wildcard_ci(cand_id, hw_id, &score)) {
                if (!found || score > best_score) {
                    found = TRUE;
                    best_score = score;
                    SetupGetStringFieldA(&ctx, 1, best_sec, sizeof(best_sec), &req);
                    SetupGetStringFieldA(&ctx, 0, best_desc, sizeof(best_desc), &req);
                }
            }
        }
    } while (SetupFindNextLine(&ctx, &ctx));

    if (!found) {
        g_last_error = ERROR_NOT_FOUND;
        return FALSE;
    }
    if (match_score) *match_score = best_score;
    if (install_section_out && sec_buf_size > 0) {
        str_copy_fixed(install_section_out, sec_buf_size, best_sec);
    }
    if (desc_out && desc_buf_size > 0) {
        str_copy_fixed(desc_out, desc_buf_size, best_desc);
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- SetupDi device info set pool ---- */

typedef struct {
    BOOL  in_use;
    DWORD prop_id;
    DWORD reg_type;
    DWORD data_len;
    BYTE  data[MAX_PROP_DATA];
} DEV_PROP;

typedef struct {
    BOOL       in_use;
    DWORD      dev_inst;
    SETUP_GUID class_guid;
    char       instance_id[MAX_INSTANCE_ID];
    DEV_PROP   props[MAX_DEVICE_PROPS];
} DEV_ENTRY;

typedef struct {
    BOOL       in_use;
    BOOL       has_class;
    SETUP_GUID class_guid;
    DWORD      next_dev_inst;
    DWORD      gen_counter;
    DEV_ENTRY  devices[MAX_DEVICES_PER_SET];
} DEVINFO_SET;

static DEVINFO_SET g_devsets[MAX_DEVINFO_SETS];

static DEVINFO_SET *get_devset(INT hdevinfo) {
    if (hdevinfo <= 0 || (DWORD)hdevinfo > MAX_DEVINFO_SETS) return NULL;
    if (!g_devsets[hdevinfo - 1].in_use) return NULL;
    return &g_devsets[hdevinfo - 1];
}

static DEV_ENTRY *find_dev_by_inst(DEVINFO_SET *set, DWORD dev_inst) {
    DWORD i;
    if (!set || dev_inst == 0) return NULL;
    for (i = 0; i < MAX_DEVICES_PER_SET; i++) {
        if (set->devices[i].in_use && set->devices[i].dev_inst == dev_inst) {
            return &set->devices[i];
        }
    }
    return NULL;
}

static DWORD infer_reg_type(DWORD prop_id) {
    switch (prop_id) {
        case SPDRP_HARDWAREID:
        case SPDRP_COMPATIBLEIDS:
            return REG_MULTI_SZ;
        case SPDRP_CONFIGFLAGS:
        case SPDRP_CAPABILITIES:
            return REG_DWORD;
        default:
            return REG_SZ;
    }
}

static void u32_to_dec(DWORD v, char *out) {
    char rev[16];
    DWORD n = 0;
    DWORD i;
    if (v == 0) {
        out[0] = '0';
        out[1] = '\0';
        return;
    }
    while (v > 0 && n < sizeof(rev)) {
        rev[n++] = (char)('0' + (v % 10u));
        v /= 10u;
    }
    for (i = 0; i < n; i++) out[i] = rev[n - 1u - i];
    out[n] = '\0';
}

WASM_EXPORT INT SetupDiCreateDeviceInfoList(const SETUP_GUID *class_guid, DWORD hwnd_parent) {
    DWORD i;
    (void)hwnd_parent;
    for (i = 0; i < MAX_DEVINFO_SETS; i++) {
        if (!g_devsets[i].in_use) {
            mem_zero(&g_devsets[i], sizeof(DEVINFO_SET));
            g_devsets[i].in_use = TRUE;
            g_devsets[i].next_dev_inst = 100u + i * 1000u;
            g_devsets[i].gen_counter = 1u;
            if (class_guid && !SetupGuidEqual(class_guid, &g_null_guid)) {
                g_devsets[i].has_class = TRUE;
                g_devsets[i].class_guid = *class_guid;
            }
            g_last_error = ERROR_SUCCESS;
            return (INT)(i + 1u);
        }
    }
    g_last_error = ERROR_OUTOFMEMORY;
    return -1;
}

WASM_EXPORT BOOL SetupDiDestroyDeviceInfoList(INT hdevinfo) {
    DEVINFO_SET *set = get_devset(hdevinfo);
    if (!set) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    set->in_use = FALSE;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL SetupDiGetDeviceInfoListClass(INT hdevinfo, SETUP_GUID *class_guid) {
    DEVINFO_SET *set = get_devset(hdevinfo);
    if (!set) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (!class_guid) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!set->has_class) {
        g_last_error = ERROR_NO_ASSOCIATED_CLASS;
        return FALSE;
    }
    *class_guid = set->class_guid;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

static BOOL set_prop_internal(DEV_ENTRY *dev, DWORD prop_id, DWORD reg_type, const BYTE *data, DWORD data_len) {
    DWORD i;
    if (data_len > MAX_PROP_DATA) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    for (i = 0; i < MAX_DEVICE_PROPS; i++) {
        if (dev->props[i].in_use && dev->props[i].prop_id == prop_id) {
            dev->props[i].reg_type = reg_type;
            dev->props[i].data_len = data_len;
            if (data_len > 0 && data) mem_copy(dev->props[i].data, data, data_len);
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }
    for (i = 0; i < MAX_DEVICE_PROPS; i++) {
        if (!dev->props[i].in_use) {
            dev->props[i].in_use = TRUE;
            dev->props[i].prop_id = prop_id;
            dev->props[i].reg_type = reg_type;
            dev->props[i].data_len = data_len;
            if (data_len > 0 && data) mem_copy(dev->props[i].data, data, data_len);
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }
    g_last_error = ERROR_OUTOFMEMORY;
    return FALSE;
}

WASM_EXPORT BOOL SetupDiCreateDeviceInfoA(
    INT hdevinfo,
    const char *device_name,
    const SETUP_GUID *class_guid,
    const char *description,
    DWORD hwnd_parent,
    DWORD creation_flags,
    SETUP_SP_DEVINFO_DATA *dev_info_data
) {
    DEVINFO_SET *set = get_devset(hdevinfo);
    SETUP_GUID use_guid;
    char inst_id[MAX_INSTANCE_ID];
    DWORD i;
    (void)hwnd_parent;

    if (!set) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (!device_name || device_name[0] == '\0') {
        g_last_error = ERROR_INVALID_DEVINST_NAME;
        return FALSE;
    }
    if (class_guid) use_guid = *class_guid;
    else if (set->has_class) use_guid = set->class_guid;
    else use_guid = g_null_guid;

    if (set->has_class && !SetupGuidEqual(&set->class_guid, &use_guid)) {
        g_last_error = ERROR_INVALID_CLASS;
        return FALSE;
    }

    if (creation_flags & DICD_GENERATE_ID) {
        char num[16];
        const char *cls_name = NULL;
        DWORD p = 0;
        const char *prefix = "ROOT\\";
        DWORD k;
        for (k = 0; prefix[k] && p + 1u < sizeof(inst_id); k++) inst_id[p++] = prefix[k];
        if (find_class_by_guid(&use_guid, &cls_name, NULL)) {
            for (k = 0; cls_name[k] && p + 1u < sizeof(inst_id); k++) inst_id[p++] = (char)ascii_upper((BYTE)cls_name[k]);
        } else {
            for (k = 0; device_name[k] && p + 1u < sizeof(inst_id); k++) inst_id[p++] = (char)ascii_upper((BYTE)device_name[k]);
        }
        if (p + 1u < sizeof(inst_id)) inst_id[p++] = '\\';
        u32_to_dec(set->gen_counter++, num);
        for (k = 0; num[k] && p + 1u < sizeof(inst_id); k++) inst_id[p++] = num[k];
        inst_id[p] = '\0';
    } else {
        DWORD k;
        for (k = 0; device_name[k] && k + 1u < sizeof(inst_id); k++) {
            inst_id[k] = (char)ascii_upper((BYTE)device_name[k]);
        }
        inst_id[k] = '\0';
    }

    for (i = 0; i < MAX_DEVICES_PER_SET; i++) {
        if (set->devices[i].in_use && str_eq_ci(set->devices[i].instance_id, inst_id)) {
            g_last_error = ERROR_DEVINST_ALREADY_EXISTS;
            return FALSE;
        }
    }

    for (i = 0; i < MAX_DEVICES_PER_SET; i++) {
        if (!set->devices[i].in_use) {
            DEV_ENTRY *dev = &set->devices[i];
            mem_zero(dev, sizeof(*dev));
            dev->in_use = TRUE;
            dev->dev_inst = set->next_dev_inst++;
            dev->class_guid = use_guid;
            str_copy_fixed(dev->instance_id, MAX_INSTANCE_ID, inst_id);
            if (description && description[0] != '\0') {
                set_prop_internal(dev, SPDRP_DEVICEDESC, REG_SZ, (const BYTE *)description, (DWORD)(str_len(description) + 1u));
            }
            if (dev_info_data) {
                dev_info_data->cbSize = (DWORD)sizeof(SETUP_SP_DEVINFO_DATA);
                dev_info_data->ClassGuid = use_guid;
                dev_info_data->DevInst = dev->dev_inst;
                dev_info_data->Reserved = 0;
            }
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }

    g_last_error = ERROR_OUTOFMEMORY;
    return FALSE;
}

WASM_EXPORT BOOL SetupDiOpenDeviceInfoA(
    INT hdevinfo,
    const char *instance_id,
    DWORD hwnd_parent,
    DWORD open_flags,
    SETUP_SP_DEVINFO_DATA *dev_info_data
) {
    DEVINFO_SET *set = get_devset(hdevinfo);
    DWORD i;
    (void)hwnd_parent;
    (void)open_flags;
    if (!set) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (!instance_id || instance_id[0] == '\0') {
        g_last_error = ERROR_INVALID_DEVINST_NAME;
        return FALSE;
    }
    for (i = 0; i < MAX_DEVICES_PER_SET; i++) {
        if (set->devices[i].in_use && str_eq_ci(set->devices[i].instance_id, instance_id)) {
            if (dev_info_data) {
                dev_info_data->cbSize = (DWORD)sizeof(SETUP_SP_DEVINFO_DATA);
                dev_info_data->ClassGuid = set->devices[i].class_guid;
                dev_info_data->DevInst = set->devices[i].dev_inst;
                dev_info_data->Reserved = 0;
            }
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }
    g_last_error = ERROR_NO_SUCH_DEVINST;
    return FALSE;
}

WASM_EXPORT BOOL SetupDiDeleteDeviceInfo(INT hdevinfo, const SETUP_SP_DEVINFO_DATA *dev_info_data) {
    DEVINFO_SET *set = get_devset(hdevinfo);
    DEV_ENTRY *dev;
    if (!set) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (!dev_info_data) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    dev = find_dev_by_inst(set, dev_info_data->DevInst);
    if (!dev) {
        g_last_error = ERROR_NO_SUCH_DEVINST;
        return FALSE;
    }
    dev->in_use = FALSE;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL SetupDiEnumDeviceInfo(INT hdevinfo, DWORD member_index, SETUP_SP_DEVINFO_DATA *dev_info_data) {
    DEVINFO_SET *set = get_devset(hdevinfo);
    DWORD i;
    DWORD seen = 0;
    if (!set) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (!dev_info_data) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (i = 0; i < MAX_DEVICES_PER_SET; i++) {
        if (set->devices[i].in_use) {
            if (seen == member_index) {
                dev_info_data->cbSize = (DWORD)sizeof(SETUP_SP_DEVINFO_DATA);
                dev_info_data->ClassGuid = set->devices[i].class_guid;
                dev_info_data->DevInst = set->devices[i].dev_inst;
                dev_info_data->Reserved = 0;
                g_last_error = ERROR_SUCCESS;
                return TRUE;
            }
            seen++;
        }
    }
    g_last_error = ERROR_NO_MORE_ITEMS;
    return FALSE;
}

WASM_EXPORT BOOL SetupDiGetDeviceInstanceIdA(INT hdevinfo, const SETUP_SP_DEVINFO_DATA *dev_info_data, char *buf, DWORD buf_size, DWORD *req_size) {
    DEVINFO_SET *set = get_devset(hdevinfo);
    DEV_ENTRY *dev;
    if (!set) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (!dev_info_data) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    dev = find_dev_by_inst(set, dev_info_data->DevInst);
    if (!dev) {
        g_last_error = ERROR_NO_SUCH_DEVINST;
        return FALSE;
    }
    return (BOOL)copy_out_str(dev->instance_id, buf, buf_size, req_size);
}

WASM_EXPORT BOOL SetupDiSetDeviceRegistryPropertyA(
    INT hdevinfo,
    const SETUP_SP_DEVINFO_DATA *dev_info_data,
    DWORD prop_id,
    const BYTE *prop_buf,
    DWORD prop_size
) {
    DEVINFO_SET *set = get_devset(hdevinfo);
    DEV_ENTRY *dev;
    DWORD i;
    if (!set) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (!dev_info_data) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (prop_id >= SPDRP_MAXIMUM_PROPERTY) {
        g_last_error = ERROR_INVALID_REG_PROPERTY;
        return FALSE;
    }
    dev = find_dev_by_inst(set, dev_info_data->DevInst);
    if (!dev) {
        g_last_error = ERROR_NO_SUCH_DEVINST;
        return FALSE;
    }
    if (!prop_buf || prop_size == 0) {
        for (i = 0; i < MAX_DEVICE_PROPS; i++) {
            if (dev->props[i].in_use && dev->props[i].prop_id == prop_id) {
                dev->props[i].in_use = FALSE;
                g_last_error = ERROR_SUCCESS;
                return TRUE;
            }
        }
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    return set_prop_internal(dev, prop_id, infer_reg_type(prop_id), prop_buf, prop_size);
}

WASM_EXPORT BOOL SetupDiGetDeviceRegistryPropertyA(
    INT hdevinfo,
    const SETUP_SP_DEVINFO_DATA *dev_info_data,
    DWORD prop_id,
    DWORD *reg_type,
    BYTE *prop_buf,
    DWORD prop_size,
    DWORD *req_size
) {
    DEVINFO_SET *set = get_devset(hdevinfo);
    DEV_ENTRY *dev;
    DWORD i;
    if (!set) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (!dev_info_data) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (prop_id >= SPDRP_MAXIMUM_PROPERTY) {
        g_last_error = ERROR_INVALID_REG_PROPERTY;
        return FALSE;
    }
    dev = find_dev_by_inst(set, dev_info_data->DevInst);
    if (!dev) {
        g_last_error = ERROR_NO_SUCH_DEVINST;
        return FALSE;
    }
    for (i = 0; i < MAX_DEVICE_PROPS; i++) {
        if (dev->props[i].in_use && dev->props[i].prop_id == prop_id) {
            if (reg_type) *reg_type = dev->props[i].reg_type;
            if (req_size) *req_size = dev->props[i].data_len;
            if (!prop_buf || prop_size < dev->props[i].data_len) {
                g_last_error = ERROR_INSUFFICIENT_BUFFER;
                return FALSE;
            }
            if (dev->props[i].data_len > 0) {
                mem_copy(prop_buf, dev->props[i].data, dev->props[i].data_len);
            }
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }
    /* Synthesize class name, class GUID string, or enumerator name when requested. */
    if (prop_id == SPDRP_CLASS) {
        const char *cls_name = NULL;
        if (find_class_by_guid(&dev->class_guid, &cls_name, NULL)) {
            if (reg_type) *reg_type = REG_SZ;
            return (BOOL)copy_out_str(cls_name, (char *)prop_buf, prop_size, req_size);
        }
    } else if (prop_id == SPDRP_CLASSGUID) {
        char gbuf[40];
        if (SetupFormatGuidA(&dev->class_guid, gbuf, sizeof(gbuf))) {
            if (reg_type) *reg_type = REG_SZ;
            return (BOOL)copy_out_str(gbuf, (char *)prop_buf, prop_size, req_size);
        }
    } else if (prop_id == SPDRP_ENUMERATOR_NAME) {
        char enum_buf[64];
        DWORD k = 0;
        while (dev->instance_id[k] && dev->instance_id[k] != '\\' && k + 1u < sizeof(enum_buf)) {
            enum_buf[k] = dev->instance_id[k];
            k++;
        }
        if (k > 0) {
            enum_buf[k] = '\0';
            if (reg_type) *reg_type = REG_SZ;
            return (BOOL)copy_out_str(enum_buf, (char *)prop_buf, prop_size, req_size);
        }
    }
    g_last_error = ERROR_INVALID_DATA;
    return FALSE;
}

static BOOL match_multisz_prop(const DEV_ENTRY *dev, DWORD prop_id, const char *target_hwid) {
    DWORD i;
    for (i = 0; i < MAX_DEVICE_PROPS; i++) {
        if (dev->props[i].in_use && dev->props[i].prop_id == prop_id) {
            const char *p = (const char *)dev->props[i].data;
            DWORD len = dev->props[i].data_len;
            DWORD off = 0;
            while (off < len && p[off] != '\0') {
                if (match_wildcard_ci(p + off, target_hwid, NULL) ||
                    match_wildcard_ci(target_hwid, p + off, NULL)) {
                    return TRUE;
                }
                while (off < len && p[off] != '\0') off++;
                off++;
            }
        }
    }
    return FALSE;
}

WASM_EXPORT BOOL SetupDiMatchDeviceHardwareIdA(INT hdevinfo, const SETUP_SP_DEVINFO_DATA *dev_info_data, const char *target_hwid) {
    DEVINFO_SET *set = get_devset(hdevinfo);
    DEV_ENTRY *dev;
    if (!set) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (!dev_info_data || !target_hwid) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    dev = find_dev_by_inst(set, dev_info_data->DevInst);
    if (!dev) {
        g_last_error = ERROR_NO_SUCH_DEVINST;
        return FALSE;
    }
    if (match_multisz_prop(dev, SPDRP_HARDWAREID, target_hwid) ||
        match_multisz_prop(dev, SPDRP_COMPATIBLEIDS, target_hwid)) {
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    g_last_error = ERROR_NOT_FOUND;
    return FALSE;
}

WASM_EXPORT void SetupResetAll(void) {
    mem_zero(g_infs, sizeof(g_infs));
    mem_zero(g_custom_classes, sizeof(g_custom_classes));
    mem_zero(g_devsets, sizeof(g_devsets));
    g_last_error = ERROR_SUCCESS;
}
