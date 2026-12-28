/*
 * Modern Windows bcd.dll (Boot Configuration Data) core routines ported
 * to standalone C for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Windows BCD WMI Provider and API specification (bcd.dll / ntstatus.h):
 *     Well-known BCD object GUIDs ({bootmgr}, {fwbootmgr}, {memdiag},
 *     {ntldr}, {current}, {globalsettings}, {bootloadersettings},
 *     {resumeloadersettings}, {dbgsettings}, {emssettings}, {badmemory},
 *     {hypervisorsettings}, {ramdiskoptions}).
 *   - BCD 32-bit element data type bitfield:
 *     bits [31:28] class (library=1, application=2, device=3, template=4, oem=5),
 *     bits [27:24] format (device=1, string=2, object=3, object_list=4,
 *     integer=5, boolean=6, binary=7, integer_list=8),
 *     bits [23:0] subtype.
 *   - BCD 32-bit object type bitfield:
 *     bits [31:28] object class (application=1, inheritable=2, device=3),
 *     bits [23:20] image type (firmware=1, boot=2, legacy=3, realmode=4),
 *     bits [19:0] application or subtype id.
 *   - BcdCreateStore, BcdOpenStore, BcdOpenSystemStore, BcdCloseStore,
 *     BcdCreateObject, BcdOpenObject, BcdDeleteObject, BcdCloseObject,
 *     BcdCopyObject, BcdEnumerateObjects, BcdGetElementData,
 *     BcdSetElementData, BcdDeleteElement, BcdEnumerateElements,
 *     BcdEnumerateElementTypes.
 *
 * Standalone freestanding wasm32 build: 0 imports, 0 warnings.
 * Plain ASCII only. Static pools only. No fake UI or placeholder stubs.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (ILP32 wasm32 layout matching x86) ---- */

typedef int32_t     BOOL;
typedef uint8_t     BYTE;
typedef uint16_t    WORD;
typedef uint32_t    DWORD;
typedef int32_t     LONG;
typedef int32_t     NTSTATUS;
typedef uint64_t    ULONGLONG;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- NTSTATUS codes (ntstatus.h) ---- */

#define STATUS_SUCCESS                ((NTSTATUS)0x00000000)
#define STATUS_BUFFER_OVERFLOW        ((NTSTATUS)0x80000005)
#define STATUS_NO_MORE_ENTRIES        ((NTSTATUS)0x8000001A)
#define STATUS_UNSUCCESSFUL           ((NTSTATUS)0xC0000001)
#define STATUS_INVALID_HANDLE         ((NTSTATUS)0xC0000008)
#define STATUS_INVALID_PARAMETER      ((NTSTATUS)0xC000000D)
#define STATUS_NO_MEMORY              ((NTSTATUS)0xC0000017)
#define STATUS_ACCESS_DENIED          ((NTSTATUS)0xC0000022)
#define STATUS_BUFFER_TOO_SMALL       ((NTSTATUS)0xC0000023)
#define STATUS_OBJECT_TYPE_MISMATCH   ((NTSTATUS)0xC0000024)
#define STATUS_OBJECT_NAME_NOT_FOUND  ((NTSTATUS)0xC0000034)
#define STATUS_OBJECT_NAME_COLLISION  ((NTSTATUS)0xC0000035)
#define STATUS_INSUFFICIENT_RESOURCES ((NTSTATUS)0xC000009A)
#define STATUS_INVALID_BUFFER_SIZE    ((NTSTATUS)0xC0000206)
#define STATUS_NOT_FOUND              ((NTSTATUS)0xC0000225)

/* ---- BCD element type bitfield ---- */

#define BCDE_CLASS_LIBRARY     1u
#define BCDE_CLASS_APPLICATION 2u
#define BCDE_CLASS_DEVICE      3u
#define BCDE_CLASS_TEMPLATE    4u
#define BCDE_CLASS_OEM         5u

#define BCDE_FORMAT_DEVICE       1u
#define BCDE_FORMAT_STRING       2u
#define BCDE_FORMAT_OBJECT       3u
#define BCDE_FORMAT_OBJECT_LIST  4u
#define BCDE_FORMAT_INTEGER      5u
#define BCDE_FORMAT_BOOLEAN      6u
#define BCDE_FORMAT_BINARY       7u
#define BCDE_FORMAT_INTEGER_LIST 8u

#define MAKE_BCDE_DATA_TYPE(cls, fmt, sub) \
    ((((DWORD)(cls) & 0xFu) << 28) |       \
     (((DWORD)(fmt) & 0xFu) << 24) |       \
     ((DWORD)(sub) & 0x00FFFFFFu))

#define BCDE_GET_CLASS(t)   (((DWORD)(t) >> 28) & 0xFu)
#define BCDE_GET_FORMAT(t)  (((DWORD)(t) >> 24) & 0xFu)
#define BCDE_GET_SUBTYPE(t) ((DWORD)(t) & 0x00FFFFFFu)

/* ---- BCD object type bitfield ---- */

#define BCD_OBJ_CLASS_APPLICATION 1u
#define BCD_OBJ_CLASS_INHERITABLE 2u
#define BCD_OBJ_CLASS_DEVICE      3u

#define BCD_IMAGE_TYPE_FIRMWARE 1u
#define BCD_IMAGE_TYPE_BOOT     2u
#define BCD_IMAGE_TYPE_LEGACY   3u
#define BCD_IMAGE_TYPE_REALMODE 4u

#define MAKE_BCD_OBJECT_TYPE(cls, img, app) \
    ((((DWORD)(cls) & 0xFu) << 28) |        \
     (((DWORD)(img) & 0xFu) << 20) |        \
     ((DWORD)(app) & 0x000FFFFFu))

#define BCD_OBJ_GET_CLASS(t)      (((DWORD)(t) >> 28) & 0xFu)
#define BCD_OBJ_GET_IMAGE_TYPE(t) (((DWORD)(t) >> 20) & 0xFu)
#define BCD_OBJ_GET_APP_TYPE(t)   ((DWORD)(t) & 0x000FFFFFu)

#define BCD_OBJECT_TYPE_FWBOOTMGR   0x10100001u
#define BCD_OBJECT_TYPE_BOOTMGR     0x10100002u
#define BCD_OBJECT_TYPE_OSLOADER    0x10200003u
#define BCD_OBJECT_TYPE_RESUME      0x10200004u
#define BCD_OBJECT_TYPE_MEMTEST     0x10200005u
#define BCD_OBJECT_TYPE_NTLDR       0x10300006u
#define BCD_OBJECT_TYPE_SETUPLDR    0x10300007u
#define BCD_OBJECT_TYPE_BOOTSECTOR  0x10400008u
#define BCD_OBJECT_TYPE_STARTUP     0x10400009u
#define BCD_OBJECT_TYPE_BOOTAPP     0x1020000Au
#define BCD_OBJECT_TYPE_INHERIT_ANY 0x20100000u
#define BCD_OBJECT_TYPE_INHERIT_APP 0x20200000u
#define BCD_OBJECT_TYPE_INHERIT_DEV 0x20300000u
#define BCD_OBJECT_TYPE_DEVICE      0x30000000u

/* ---- Well-known BCD element types ---- */

/* Library class (0x1xxxxxxx) */
#define BCDE_LIBRARY_APPLICATION_DEVICE            0x11000001u
#define BCDE_LIBRARY_APPLICATION_PATH              0x12000002u
#define BCDE_LIBRARY_DESCRIPTION                   0x12000004u
#define BCDE_LIBRARY_PREFERRED_LOCALE              0x12000005u
#define BCDE_LIBRARY_INHERITED_OBJECTS             0x14000006u
#define BCDE_LIBRARY_TRUNCATE_PHYSICAL_MEMORY      0x15000007u
#define BCDE_LIBRARY_RECOVERY_SEQUENCE             0x14000008u
#define BCDE_LIBRARY_AUTO_RECOVERY_ENABLED         0x16000009u
#define BCDE_LIBRARY_BAD_MEMORY_LIST               0x1800000Au
#define BCDE_LIBRARY_ALLOW_BAD_MEMORY_ACCESS       0x1600000Bu
#define BCDE_LIBRARY_FIRST_MEGABYTE_POLICY         0x1500000Cu
#define BCDE_LIBRARY_RELOCATE_PHYSICAL_MEMORY      0x1500000Du
#define BCDE_LIBRARY_AVOID_LOW_PHYSICAL_MEMORY     0x1500000Eu
#define BCDE_LIBRARY_TRADITIONAL_KSEG_MAPPINGS     0x1600000Fu
#define BCDE_LIBRARY_DEBUGGER_ENABLED              0x16000010u
#define BCDE_LIBRARY_DEBUGGER_TYPE                 0x15000011u
#define BCDE_LIBRARY_SERIAL_DEBUGGER_PORT_ADDRESS  0x15000012u
#define BCDE_LIBRARY_SERIAL_DEBUGGER_PORT          0x15000013u
#define BCDE_LIBRARY_SERIAL_DEBUGGER_BAUD_RATE     0x15000014u
#define BCDE_LIBRARY_1394_DEBUGGER_CHANNEL         0x15000015u
#define BCDE_LIBRARY_USB_DEBUGGER_TARGET_NAME      0x12000016u
#define BCDE_LIBRARY_DEBUGGER_IGNORE_USERMODE_EXC  0x16000017u
#define BCDE_LIBRARY_DEBUGGER_START_POLICY         0x15000018u
#define BCDE_LIBRARY_DEBUGGER_BUS_PARAMETERS       0x12000019u
#define BCDE_LIBRARY_DEBUGGER_NET_HOST_IP          0x1500001Au
#define BCDE_LIBRARY_DEBUGGER_NET_PORT             0x1500001Bu
#define BCDE_LIBRARY_DEBUGGER_NET_DHCP             0x1600001Cu
#define BCDE_LIBRARY_DEBUGGER_NET_KEY              0x1200001Du
#define BCDE_LIBRARY_EMS_ENABLED                   0x16000020u
#define BCDE_LIBRARY_EMS_PORT_NUMBER               0x15000022u
#define BCDE_LIBRARY_EMS_BAUD_RATE                 0x15000023u
#define BCDE_LIBRARY_LOAD_OPTIONS_STRING           0x12000030u
#define BCDE_LIBRARY_DISPLAY_ADVANCED_OPTIONS      0x16000040u
#define BCDE_LIBRARY_DISPLAY_OPTIONS_EDIT          0x16000041u
#define BCDE_LIBRARY_GRAPHICS_MODE_DISABLED        0x16000046u
#define BCDE_LIBRARY_CONFIG_ACCESS_POLICY          0x15000047u
#define BCDE_LIBRARY_DISABLE_INTEGRITY_CHECKS      0x16000048u
#define BCDE_LIBRARY_ALLOW_PRERELEASE_SIGNATURES   0x16000049u
#define BCDE_LIBRARY_FONT_PATH                     0x1200004Au
#define BCDE_LIBRARY_SI_POLICY                     0x1500004Bu
#define BCDE_LIBRARY_GRAPHICS_RESOLUTION           0x15000050u
#define BCDE_LIBRARY_RESET_BOOT_STATUS_DATA        0x16000051u
#define BCDE_LIBRARY_ISOLATED_CONTEXT              0x16000060u
#define BCDE_LIBRARY_BOOT_UX_DISABLE               0x16000068u
#define BCDE_LIBRARY_BOOT_SHUTDOWN_DISABLED        0x16000074u
#define BCDE_LIBRARY_ALLOWED_IN_MEMORY_SETTINGS    0x15000077u
#define BCDE_LIBRARY_LINEAR_ADDRESS_57             0x1500007Fu

/* Boot Manager application elements (0x2xxxxxxx) */
#define BCDE_BOOTMGR_DISPLAY_ORDER                 0x24000001u
#define BCDE_BOOTMGR_BOOT_SEQUENCE                 0x24000002u
#define BCDE_BOOTMGR_DEFAULT_OBJECT                0x23000003u
#define BCDE_BOOTMGR_TIMEOUT                       0x25000004u
#define BCDE_BOOTMGR_ATTEMPT_RESUME                0x26000005u
#define BCDE_BOOTMGR_RESUME_OBJECT                 0x23000006u
#define BCDE_BOOTMGR_TOOLS_DISPLAY_ORDER           0x24000010u
#define BCDE_BOOTMGR_DISPLAY_BOOT_MENU             0x26000020u
#define BCDE_BOOTMGR_NO_ERROR_DISPLAY              0x26000021u
#define BCDE_BOOTMGR_BCD_DEVICE                    0x21000022u
#define BCDE_BOOTMGR_BCD_FILE_PATH                 0x22000023u
#define BCDE_BOOTMGR_PROCESS_CUSTOM_ACTIONS_FIRST  0x26000028u
#define BCDE_BOOTMGR_PERSIST_BOOT_SEQUENCE         0x26000031u
#define BCDE_BOOTMGR_BOOT_MENU_POLICY              0x25000032u
#define BCDE_BOOTMGR_SKIP_BOOTMGR                  0x26000033u

/* OS Loader application elements (0x2xxxxxxx) */
#define BCDE_OSLOADER_OS_DEVICE                    0x21000001u
#define BCDE_OSLOADER_SYSTEM_ROOT                  0x22000002u
#define BCDE_OSLOADER_ASSOCIATED_RESUME_OBJECT     0x23000003u
#define BCDE_OSLOADER_DETECT_KERNEL_AND_HAL        0x26000010u
#define BCDE_OSLOADER_KERNEL_PATH                  0x22000011u
#define BCDE_OSLOADER_HAL_PATH                     0x22000012u
#define BCDE_OSLOADER_DBG_TRANSPORT_PATH           0x22000013u
#define BCDE_OSLOADER_NX_POLICY                    0x25000020u
#define BCDE_OSLOADER_PAE_POLICY                   0x25000021u
#define BCDE_OSLOADER_WINPE_MODE                   0x26000022u
#define BCDE_OSLOADER_DISABLE_CRASH_AUTO_REBOOT    0x26000024u
#define BCDE_OSLOADER_USE_LAST_GOOD_SETTINGS       0x26000025u
#define BCDE_OSLOADER_DISABLE_CODE_INTEGRITY       0x26000026u
#define BCDE_OSLOADER_ALLOW_PRERELEASE_SIGNATURES  0x26000027u
#define BCDE_OSLOADER_NO_LOW_MEMORY                0x26000030u
#define BCDE_OSLOADER_REMOVE_MEMORY                0x25000031u
#define BCDE_OSLOADER_INCREASE_USER_VA             0x25000032u
#define BCDE_OSLOADER_USE_VGA_DRIVER               0x26000040u
#define BCDE_OSLOADER_DISABLE_QUIET_BOOT           0x26000041u
#define BCDE_OSLOADER_USE_NEW_PXE_SETTINGS         0x26000042u
#define BCDE_OSLOADER_SAFEBOOT                     0x25000080u
#define BCDE_OSLOADER_SAFEBOOT_ALTERNATE_SHELL     0x26000081u
#define BCDE_OSLOADER_BOOT_LOG_INITIALIZATION      0x26000090u
#define BCDE_OSLOADER_VERBOSE_OBJECT_LOAD_MODE     0x26000091u
#define BCDE_OSLOADER_KERNEL_DEBUGGER_ENABLED      0x260000A0u
#define BCDE_OSLOADER_HAL_BREAKPOINT               0x260000A1u
#define BCDE_OSLOADER_USE_PLATFORM_CLOCK           0x260000A2u
#define BCDE_OSLOADER_EMS_ENABLED                  0x260000B0u
#define BCDE_OSLOADER_FORCE_FAILURE                0x250000C0u
#define BCDE_OSLOADER_DRIVER_LOAD_FAILURE_POLICY   0x250000C1u
#define BCDE_OSLOADER_BOOT_MENU_POLICY             0x250000C2u
#define BCDE_OSLOADER_ADVANCED_OPTIONS_ONE_TIME    0x260000C3u
#define BCDE_OSLOADER_HYPERVISOR_LAUNCH_TYPE       0x250000F0u
#define BCDE_OSLOADER_HYPERVISOR_PATH              0x220000F1u
#define BCDE_OSLOADER_HYPERVISOR_DEBUGGER_ENABLED  0x260000F2u
#define BCDE_OSLOADER_HYPERVISOR_DEBUGGER_TYPE     0x250000F3u
#define BCDE_OSLOADER_TPM_BOOT_ENTROPY_POLICY      0x25000120u

/* Memory Tester application elements (0x2xxxxxxx) */
#define BCDE_MEMDIAG_PASS_COUNT                    0x25000001u
#define BCDE_MEMDIAG_TEST_MIX                      0x25000002u
#define BCDE_MEMDIAG_FAILURE_COUNT                 0x25000003u
#define BCDE_MEMDIAG_EXTENDED_TESTS                0x26000004u
#define BCDE_MEMDIAG_CACHE_ENABLED                 0x26000005u

/* ---- Static pool capacities ---- */

#define BCD_GUID_SIZE        16u
#define BCD_GUID_STR_SIZE    39u /* "{xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}\0" */
#define BCD_MAX_PATH         128u
#define BCD_MAX_STORES       8u
#define BCD_MAX_OBJECTS      64u
#define BCD_MAX_ELEMENTS     256u
#define BCD_MAX_STRING       256u
#define BCD_MAX_OBJLIST      16u
#define BCD_MAX_BINARY       128u
#define BCD_MAX_INTLIST      16u
#define BCD_MAX_ELEM_DATA    (BCD_MAX_OBJLIST * BCD_GUID_SIZE) /* 256 bytes */
#define BCD_SCRATCH_SIZE     1024u

#define BCD_STORE_HANDLE_BASE  0x42010000u
#define BCD_OBJECT_HANDLE_BASE 0x42020000u

/* ---- Freestanding string and memory helpers ---- */

INTERNAL void bcd_memset(void *dst, BYTE val, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = val;
    }
}

INTERNAL void bcd_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL size_t bcd_strlen(const char *s) {
    size_t n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL char bcd_tolower(char c) {
    if (c >= 'A' && c <= 'Z') {
        return (char)(c - 'A' + 'a');
    }
    return c;
}

INTERNAL int bcd_strcmp(const char *a, const char *b) {
    size_t i = 0;
    if (!a && !b) {
        return 0;
    }
    if (!a) {
        return -1;
    }
    if (!b) {
        return 1;
    }
    while (a[i] != '\0' && b[i] != '\0') {
        if (a[i] != b[i]) {
            return (int)((BYTE)a[i]) - (int)((BYTE)b[i]);
        }
        i++;
    }
    return (int)((BYTE)a[i]) - (int)((BYTE)b[i]);
}

INTERNAL int bcd_stricmp(const char *a, const char *b) {
    size_t i = 0;
    if (!a && !b) {
        return 0;
    }
    if (!a) {
        return -1;
    }
    if (!b) {
        return 1;
    }
    while (a[i] != '\0' && b[i] != '\0') {
        char ca = bcd_tolower(a[i]);
        char cb = bcd_tolower(b[i]);
        if (ca != cb) {
            return (int)((BYTE)ca) - (int)((BYTE)cb);
        }
        i++;
    }
    return (int)((BYTE)bcd_tolower(a[i])) - (int)((BYTE)bcd_tolower(b[i]));
}

INTERNAL NTSTATUS bcd_strcopy(char *dst, DWORD cap, const char *src) {
    size_t len;
    if (!dst || cap == 0) {
        return STATUS_INVALID_PARAMETER;
    }
    if (!src) {
        dst[0] = '\0';
        return STATUS_SUCCESS;
    }
    len = bcd_strlen(src);
    if (len + 1u > (size_t)cap) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    bcd_memcpy(dst, src, len + 1u);
    return STATUS_SUCCESS;
}

INTERNAL int bcd_hex_nibble(char c) {
    if (c >= '0' && c <= '9') {
        return c - '0';
    }
    if (c >= 'a' && c <= 'f') {
        return 10 + (c - 'a');
    }
    if (c >= 'A' && c <= 'F') {
        return 10 + (c - 'A');
    }
    return -1;
}

INTERNAL char bcd_nibble_hex(BYTE n) {
    static const char kHex[] = "0123456789abcdef";
    return kHex[n & 0xFu];
}

INTERNAL BOOL guid_eq_internal(const BYTE *a, const BYTE *b) {
    size_t i;
    for (i = 0; i < BCD_GUID_SIZE; i++) {
        if (a[i] != b[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

/* ---- Well-known BCD object GUIDs (little-endian Windows GUID layout) ---- */

typedef struct BcdWellKnownEntry {
    const char *alias;
    DWORD       obj_type;
    BYTE        guid[BCD_GUID_SIZE];
} BcdWellKnownEntry;

static const BcdWellKnownEntry kWellKnownGuids[] = {
    {
        /* {9dea862c-5cdd-4e70-acc1-f32b344d4795} */
        "{bootmgr}",
        BCD_OBJECT_TYPE_BOOTMGR,
        { 0x2C, 0x86, 0xEA, 0x9D, 0xDD, 0x5C, 0x70, 0x4E,
          0xAC, 0xC1, 0xF3, 0x2B, 0x34, 0x4D, 0x47, 0x95 }
    },
    {
        /* {a5a30fa2-3d06-4e9f-b5f4-a01df9d1fcba} */
        "{fwbootmgr}",
        BCD_OBJECT_TYPE_FWBOOTMGR,
        { 0xA2, 0x0F, 0xA3, 0xA5, 0x06, 0x3D, 0x9F, 0x4E,
          0xB5, 0xF4, 0xA0, 0x1D, 0xF9, 0xD1, 0xFC, 0xBA }
    },
    {
        /* {b2721d73-1db4-4c62-bf78-c548a880142d} */
        "{memdiag}",
        BCD_OBJECT_TYPE_MEMTEST,
        { 0x73, 0x1D, 0x72, 0xB2, 0xB4, 0x1D, 0x62, 0x4C,
          0xBF, 0x78, 0xC5, 0x48, 0xA8, 0x80, 0x14, 0x2D }
    },
    {
        /* {466f5a88-0af2-4f76-9038-095b170dc21c} */
        "{ntldr}",
        BCD_OBJECT_TYPE_NTLDR,
        { 0x88, 0x5A, 0x6F, 0x46, 0xF2, 0x0A, 0x76, 0x4F,
          0x90, 0x38, 0x09, 0x5B, 0x17, 0x0D, 0xC2, 0x1C }
    },
    {
        /* {fa926493-6f1c-4193-a414-58f0b2456d1e} */
        "{current}",
        BCD_OBJECT_TYPE_OSLOADER,
        { 0x93, 0x64, 0x92, 0xFA, 0x1C, 0x6F, 0x93, 0x41,
          0xA4, 0x14, 0x58, 0xF0, 0xB2, 0x45, 0x6D, 0x1E }
    },
    {
        /* {7ea2e1ac-2e61-4728-aaa3-896d9d0a9f0e} */
        "{globalsettings}",
        BCD_OBJECT_TYPE_INHERIT_ANY,
        { 0xAC, 0xE1, 0xA2, 0x7E, 0x61, 0x2E, 0x28, 0x47,
          0xAA, 0xA3, 0x89, 0x6D, 0x9D, 0x0A, 0x9F, 0x0E }
    },
    {
        /* {6efb52bf-1766-41db-a6b3-0ee5eff72bd7} */
        "{bootloadersettings}",
        BCD_OBJECT_TYPE_INHERIT_APP,
        { 0xBF, 0x52, 0xFB, 0x6E, 0x66, 0x17, 0xDB, 0x41,
          0xA6, 0xB3, 0x0E, 0xE5, 0xEF, 0xF7, 0x2B, 0xD7 }
    },
    {
        /* {1afa9c49-16ab-4a5c-901b-212802da9460} */
        "{resumeloadersettings}",
        BCD_OBJECT_TYPE_INHERIT_APP,
        { 0x49, 0x9C, 0xFA, 0x1A, 0xAB, 0x16, 0x5C, 0x4A,
          0x90, 0x1B, 0x21, 0x28, 0x02, 0xDA, 0x94, 0x60 }
    },
    {
        /* {4636856e-540f-4170-a130-a84776f4c654} */
        "{dbgsettings}",
        BCD_OBJECT_TYPE_INHERIT_ANY,
        { 0x6E, 0x85, 0x36, 0x46, 0x0F, 0x54, 0x70, 0x41,
          0xA1, 0x30, 0xA8, 0x47, 0x76, 0xF4, 0xC6, 0x54 }
    },
    {
        /* {0ce4991b-e6b3-4b16-b23c-5e0d9250e5d9} */
        "{emssettings}",
        BCD_OBJECT_TYPE_INHERIT_ANY,
        { 0x1B, 0x99, 0xE4, 0x0C, 0xB3, 0xE6, 0x16, 0x4B,
          0xB2, 0x3C, 0x5E, 0x0D, 0x92, 0x50, 0xE5, 0xD9 }
    },
    {
        /* {5189b25c-5558-4bf2-bca4-289b11bd29e2} */
        "{badmemory}",
        BCD_OBJECT_TYPE_INHERIT_ANY,
        { 0x5C, 0xB2, 0x89, 0x51, 0x58, 0x55, 0xF2, 0x4B,
          0xBC, 0xA4, 0x28, 0x9B, 0x11, 0xBD, 0x29, 0xE2 }
    },
    {
        /* {7ff607e0-4395-11db-b0de-0800200c9a66} */
        "{hypervisorsettings}",
        BCD_OBJECT_TYPE_INHERIT_APP,
        { 0xE0, 0x07, 0xF6, 0x7F, 0x95, 0x43, 0xDB, 0x11,
          0xB0, 0xDE, 0x08, 0x00, 0x20, 0x0C, 0x9A, 0x66 }
    },
    {
        /* {ae5534e0-a924-466c-b836-758539a3ee3a} */
        "{ramdiskoptions}",
        BCD_OBJECT_TYPE_DEVICE,
        { 0xE0, 0x34, 0x55, 0xAE, 0x24, 0xA9, 0x6C, 0x46,
          0xB8, 0x36, 0x75, 0x85, 0x39, 0xA3, 0xEE, 0x3A }
    }
};

#define WELL_KNOWN_GUID_COUNT ((DWORD)(sizeof(kWellKnownGuids) / sizeof(kWellKnownGuids[0])))

/* ---- Element type name table ---- */

typedef struct BcdElemNameEntry {
    DWORD       elem_type;
    DWORD       obj_type_hint; /* 0 = any / library */
    const char *name;
} BcdElemNameEntry;

static const BcdElemNameEntry kElemNames[] = {
    /* Library elements */
    { BCDE_LIBRARY_APPLICATION_DEVICE,           0, "BcdLibraryDevice_ApplicationDevice" },
    { BCDE_LIBRARY_APPLICATION_PATH,             0, "BcdLibraryString_ApplicationPath" },
    { BCDE_LIBRARY_DESCRIPTION,                  0, "BcdLibraryString_Description" },
    { BCDE_LIBRARY_PREFERRED_LOCALE,             0, "BcdLibraryString_PreferredLocale" },
    { BCDE_LIBRARY_INHERITED_OBJECTS,            0, "BcdLibraryObjectList_InheritedObjects" },
    { BCDE_LIBRARY_TRUNCATE_PHYSICAL_MEMORY,     0, "BcdLibraryInteger_TruncatePhysicalMemory" },
    { BCDE_LIBRARY_RECOVERY_SEQUENCE,            0, "BcdLibraryObjectList_RecoverySequence" },
    { BCDE_LIBRARY_AUTO_RECOVERY_ENABLED,        0, "BcdLibraryBoolean_AutoRecoveryEnabled" },
    { BCDE_LIBRARY_BAD_MEMORY_LIST,              0, "BcdLibraryIntegerList_BadMemoryList" },
    { BCDE_LIBRARY_ALLOW_BAD_MEMORY_ACCESS,      0, "BcdLibraryBoolean_AllowBadMemoryAccess" },
    { BCDE_LIBRARY_FIRST_MEGABYTE_POLICY,        0, "BcdLibraryInteger_FirstMegabytePolicy" },
    { BCDE_LIBRARY_RELOCATE_PHYSICAL_MEMORY,     0, "BcdLibraryInteger_RelocatePhysicalMemory" },
    { BCDE_LIBRARY_AVOID_LOW_PHYSICAL_MEMORY,    0, "BcdLibraryInteger_AvoidLowPhysicalMemory" },
    { BCDE_LIBRARY_TRADITIONAL_KSEG_MAPPINGS,    0, "BcdLibraryBoolean_TraditionalKsegMappings" },
    { BCDE_LIBRARY_DEBUGGER_ENABLED,             0, "BcdLibraryBoolean_DebuggerEnabled" },
    { BCDE_LIBRARY_DEBUGGER_TYPE,                0, "BcdLibraryInteger_DebuggerType" },
    { BCDE_LIBRARY_SERIAL_DEBUGGER_PORT_ADDRESS, 0, "BcdLibraryInteger_SerialDebuggerPortAddress" },
    { BCDE_LIBRARY_SERIAL_DEBUGGER_PORT,         0, "BcdLibraryInteger_SerialDebuggerPort" },
    { BCDE_LIBRARY_SERIAL_DEBUGGER_BAUD_RATE,    0, "BcdLibraryInteger_SerialDebuggerBaudRate" },
    { BCDE_LIBRARY_1394_DEBUGGER_CHANNEL,        0, "BcdLibraryInteger_1394DebuggerChannel" },
    { BCDE_LIBRARY_USB_DEBUGGER_TARGET_NAME,     0, "BcdLibraryString_UsbDebuggerTargetName" },
    { BCDE_LIBRARY_DEBUGGER_IGNORE_USERMODE_EXC, 0, "BcdLibraryBoolean_DebuggerIgnoreUsermodeExceptions" },
    { BCDE_LIBRARY_DEBUGGER_START_POLICY,        0, "BcdLibraryInteger_DebuggerStartPolicy" },
    { BCDE_LIBRARY_DEBUGGER_BUS_PARAMETERS,      0, "BcdLibraryString_DebuggerBusParameters" },
    { BCDE_LIBRARY_DEBUGGER_NET_HOST_IP,         0, "BcdLibraryInteger_DebuggerNetHostIP" },
    { BCDE_LIBRARY_DEBUGGER_NET_PORT,            0, "BcdLibraryInteger_DebuggerNetPort" },
    { BCDE_LIBRARY_DEBUGGER_NET_DHCP,            0, "BcdLibraryBoolean_DebuggerNetDhcp" },
    { BCDE_LIBRARY_DEBUGGER_NET_KEY,             0, "BcdLibraryString_DebuggerNetKey" },
    { BCDE_LIBRARY_EMS_ENABLED,                  0, "BcdLibraryBoolean_EmsEnabled" },
    { BCDE_LIBRARY_EMS_PORT_NUMBER,              0, "BcdLibraryInteger_EmsPortNumber" },
    { BCDE_LIBRARY_EMS_BAUD_RATE,                0, "BcdLibraryInteger_EmsBaudRate" },
    { BCDE_LIBRARY_LOAD_OPTIONS_STRING,          0, "BcdLibraryString_LoadOptionsString" },
    { BCDE_LIBRARY_DISPLAY_ADVANCED_OPTIONS,     0, "BcdLibraryBoolean_DisplayAdvancedOptions" },
    { BCDE_LIBRARY_DISPLAY_OPTIONS_EDIT,         0, "BcdLibraryBoolean_DisplayOptionsEdit" },
    { BCDE_LIBRARY_GRAPHICS_MODE_DISABLED,       0, "BcdLibraryBoolean_GraphicsModeDisabled" },
    { BCDE_LIBRARY_CONFIG_ACCESS_POLICY,         0, "BcdLibraryInteger_ConfigAccessPolicy" },
    { BCDE_LIBRARY_DISABLE_INTEGRITY_CHECKS,     0, "BcdLibraryBoolean_DisableIntegrityChecks" },
    { BCDE_LIBRARY_ALLOW_PRERELEASE_SIGNATURES,  0, "BcdLibraryBoolean_AllowPrereleaseSignatures" },
    { BCDE_LIBRARY_FONT_PATH,                    0, "BcdLibraryString_FontPath" },
    { BCDE_LIBRARY_SI_POLICY,                    0, "BcdLibraryInteger_SiPolicy" },
    { BCDE_LIBRARY_GRAPHICS_RESOLUTION,          0, "BcdLibraryInteger_GraphicsResolution" },
    { BCDE_LIBRARY_RESET_BOOT_STATUS_DATA,       0, "BcdLibraryBoolean_ResetBootStatusData" },
    { BCDE_LIBRARY_ISOLATED_CONTEXT,             0, "BcdLibraryBoolean_IsolatedContext" },
    { BCDE_LIBRARY_BOOT_UX_DISABLE,              0, "BcdLibraryBoolean_BootUxDisable" },
    { BCDE_LIBRARY_BOOT_SHUTDOWN_DISABLED,       0, "BcdLibraryBoolean_BootShutdownDisabled" },
    { BCDE_LIBRARY_ALLOWED_IN_MEMORY_SETTINGS,   0, "BcdLibraryInteger_AllowedInMemorySettings" },
    { BCDE_LIBRARY_LINEAR_ADDRESS_57,            0, "BcdLibraryInteger_LinearAddress57" },

    /* BootMgr elements */
    { BCDE_BOOTMGR_DISPLAY_ORDER,                BCD_OBJECT_TYPE_BOOTMGR, "BcdBootMgrObjectList_DisplayOrder" },
    { BCDE_BOOTMGR_BOOT_SEQUENCE,                BCD_OBJECT_TYPE_BOOTMGR, "BcdBootMgrObjectList_BootSequence" },
    { BCDE_BOOTMGR_DEFAULT_OBJECT,               BCD_OBJECT_TYPE_BOOTMGR, "BcdBootMgrObject_DefaultObject" },
    { BCDE_BOOTMGR_TIMEOUT,                      BCD_OBJECT_TYPE_BOOTMGR, "BcdBootMgrInteger_Timeout" },
    { BCDE_BOOTMGR_ATTEMPT_RESUME,               BCD_OBJECT_TYPE_BOOTMGR, "BcdBootMgrBoolean_AttemptResume" },
    { BCDE_BOOTMGR_RESUME_OBJECT,                BCD_OBJECT_TYPE_BOOTMGR, "BcdBootMgrObject_ResumeObject" },
    { BCDE_BOOTMGR_TOOLS_DISPLAY_ORDER,          BCD_OBJECT_TYPE_BOOTMGR, "BcdBootMgrObjectList_ToolsDisplayOrder" },
    { BCDE_BOOTMGR_DISPLAY_BOOT_MENU,            BCD_OBJECT_TYPE_BOOTMGR, "BcdBootMgrBoolean_DisplayBootMenu" },
    { BCDE_BOOTMGR_NO_ERROR_DISPLAY,             BCD_OBJECT_TYPE_BOOTMGR, "BcdBootMgrBoolean_NoErrorDisplay" },
    { BCDE_BOOTMGR_BCD_DEVICE,                   BCD_OBJECT_TYPE_BOOTMGR, "BcdBootMgrDevice_BcdDevice" },
    { BCDE_BOOTMGR_BCD_FILE_PATH,                BCD_OBJECT_TYPE_BOOTMGR, "BcdBootMgrString_BcdFilePath" },
    { BCDE_BOOTMGR_PROCESS_CUSTOM_ACTIONS_FIRST, BCD_OBJECT_TYPE_BOOTMGR, "BcdBootMgrBoolean_ProcessCustomActionsFirst" },
    { BCDE_BOOTMGR_PERSIST_BOOT_SEQUENCE,        BCD_OBJECT_TYPE_BOOTMGR, "BcdBootMgrBoolean_PersistBootSequence" },
    { BCDE_BOOTMGR_BOOT_MENU_POLICY,             BCD_OBJECT_TYPE_BOOTMGR, "BcdBootMgrInteger_BootMenuPolicy" },
    { BCDE_BOOTMGR_SKIP_BOOTMGR,                 BCD_OBJECT_TYPE_BOOTMGR, "BcdBootMgrBoolean_SkipBootMgr" },

    /* OSLoader elements */
    { BCDE_OSLOADER_OS_DEVICE,                   BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderDevice_OSDevice" },
    { BCDE_OSLOADER_SYSTEM_ROOT,                 BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderString_SystemRoot" },
    { BCDE_OSLOADER_ASSOCIATED_RESUME_OBJECT,    BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderObject_AssociatedResumeObject" },
    { BCDE_OSLOADER_DETECT_KERNEL_AND_HAL,       BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderBoolean_DetectKernelAndHal" },
    { BCDE_OSLOADER_KERNEL_PATH,                 BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderString_KernelPath" },
    { BCDE_OSLOADER_HAL_PATH,                    BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderString_HalPath" },
    { BCDE_OSLOADER_DBG_TRANSPORT_PATH,          BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderString_DbgTransportPath" },
    { BCDE_OSLOADER_NX_POLICY,                   BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderInteger_NxPolicy" },
    { BCDE_OSLOADER_PAE_POLICY,                  BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderInteger_PAEPolicy" },
    { BCDE_OSLOADER_WINPE_MODE,                  BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderBoolean_WinPEMode" },
    { BCDE_OSLOADER_DISABLE_CRASH_AUTO_REBOOT,   BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderBoolean_DisableCrashAutoReboot" },
    { BCDE_OSLOADER_USE_LAST_GOOD_SETTINGS,      BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderBoolean_UseLastGoodSettings" },
    { BCDE_OSLOADER_DISABLE_CODE_INTEGRITY,      BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderBoolean_DisableCodeIntegrityChecks" },
    { BCDE_OSLOADER_ALLOW_PRERELEASE_SIGNATURES, BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderBoolean_AllowPrereleaseSignatures" },
    { BCDE_OSLOADER_NO_LOW_MEMORY,               BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderBoolean_NoLowMemory" },
    { BCDE_OSLOADER_REMOVE_MEMORY,               BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderInteger_RemoveMemory" },
    { BCDE_OSLOADER_INCREASE_USER_VA,            BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderInteger_IncreaseUserVa" },
    { BCDE_OSLOADER_USE_VGA_DRIVER,              BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderBoolean_UseVgaDriver" },
    { BCDE_OSLOADER_DISABLE_QUIET_BOOT,          BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderBoolean_DisableQuietBoot" },
    { BCDE_OSLOADER_USE_NEW_PXE_SETTINGS,        BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderBoolean_UseNewPxeSettings" },
    { BCDE_OSLOADER_SAFEBOOT,                    BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderInteger_SafeBoot" },
    { BCDE_OSLOADER_SAFEBOOT_ALTERNATE_SHELL,    BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderBoolean_SafeBootAlternateShell" },
    { BCDE_OSLOADER_BOOT_LOG_INITIALIZATION,     BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderBoolean_BootLogInitialization" },
    { BCDE_OSLOADER_VERBOSE_OBJECT_LOAD_MODE,    BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderBoolean_VerboseObjectLoadMode" },
    { BCDE_OSLOADER_KERNEL_DEBUGGER_ENABLED,     BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderBoolean_KernelDebuggerEnabled" },
    { BCDE_OSLOADER_HAL_BREAKPOINT,              BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderBoolean_HalBreakpoint" },
    { BCDE_OSLOADER_USE_PLATFORM_CLOCK,          BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderBoolean_UsePlatformClock" },
    { BCDE_OSLOADER_EMS_ENABLED,                 BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderBoolean_EmsEnabled" },
    { BCDE_OSLOADER_FORCE_FAILURE,               BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderInteger_ForceFailure" },
    { BCDE_OSLOADER_DRIVER_LOAD_FAILURE_POLICY,  BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderInteger_DriverLoadFailurePolicy" },
    { BCDE_OSLOADER_BOOT_MENU_POLICY,            BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderInteger_BootMenuPolicy" },
    { BCDE_OSLOADER_ADVANCED_OPTIONS_ONE_TIME,   BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderBoolean_AdvancedOptionsOneTime" },
    { BCDE_OSLOADER_HYPERVISOR_LAUNCH_TYPE,      BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderInteger_HypervisorLaunchType" },
    { BCDE_OSLOADER_HYPERVISOR_PATH,             BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderString_HypervisorPath" },
    { BCDE_OSLOADER_HYPERVISOR_DEBUGGER_ENABLED, BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderBoolean_HypervisorDebuggerEnabled" },
    { BCDE_OSLOADER_HYPERVISOR_DEBUGGER_TYPE,    BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderInteger_HypervisorDebuggerType" },
    { BCDE_OSLOADER_TPM_BOOT_ENTROPY_POLICY,     BCD_OBJECT_TYPE_OSLOADER, "BcdOSLoaderInteger_TpmBootEntropyPolicy" },

    /* MemDiag elements */
    { BCDE_MEMDIAG_PASS_COUNT,                   BCD_OBJECT_TYPE_MEMTEST, "BcdMemDiagInteger_PassCount" },
    { BCDE_MEMDIAG_TEST_MIX,                     BCD_OBJECT_TYPE_MEMTEST, "BcdMemDiagInteger_TestMix" },
    { BCDE_MEMDIAG_FAILURE_COUNT,                BCD_OBJECT_TYPE_MEMTEST, "BcdMemDiagInteger_FailureCount" },
    { BCDE_MEMDIAG_EXTENDED_TESTS,               BCD_OBJECT_TYPE_MEMTEST, "BcdMemDiagBoolean_ExtendedTests" },
    { BCDE_MEMDIAG_CACHE_ENABLED,                BCD_OBJECT_TYPE_MEMTEST, "BcdMemDiagBoolean_CacheEnabled" }
};

#define ELEM_NAME_COUNT ((DWORD)(sizeof(kElemNames) / sizeof(kElemNames[0])))

/* ---- Static pools ---- */

typedef struct BcdStoreSlot {
    BOOL  in_use;
    BOOL  is_system;
    DWORD generation;
    DWORD open_refs;
    char  path[BCD_MAX_PATH];
} BcdStoreSlot;

typedef struct BcdObjectSlot {
    BOOL  in_use;
    DWORD store_idx;
    DWORD generation;
    DWORD open_refs;
    DWORD obj_type;
    BYTE  guid[BCD_GUID_SIZE];
} BcdObjectSlot;

typedef struct BcdElementSlot {
    BOOL  in_use;
    DWORD obj_idx;
    DWORD elem_type;
    DWORD data_size;
    BYTE  data[BCD_MAX_ELEM_DATA];
} BcdElementSlot;

static BcdStoreSlot   g_stores[BCD_MAX_STORES];
static BcdObjectSlot  g_objects[BCD_MAX_OBJECTS];
static BcdElementSlot g_elements[BCD_MAX_ELEMENTS];
static DWORD          g_store_gen_seq = 1u;
static DWORD          g_obj_gen_seq = 1u;
static BYTE           g_scratch[BCD_SCRATCH_SIZE];

/* ---- Handle validation helpers ---- */

INTERNAL DWORD make_store_handle(DWORD idx, DWORD gen) {
    return BCD_STORE_HANDLE_BASE | ((gen & 0xFFu) << 8) | (idx & 0xFFu);
}

INTERNAL BOOL resolve_store_handle(DWORD handle, DWORD *out_idx) {
    DWORD idx;
    DWORD gen;
    if ((handle & 0xFFFF0000u) != BCD_STORE_HANDLE_BASE) {
        return FALSE;
    }
    idx = handle & 0xFFu;
    gen = (handle >> 8) & 0xFFu;
    if (idx >= BCD_MAX_STORES || !g_stores[idx].in_use) {
        return FALSE;
    }
    if ((g_stores[idx].generation & 0xFFu) != gen) {
        return FALSE;
    }
    *out_idx = idx;
    return TRUE;
}

INTERNAL DWORD make_obj_handle(DWORD idx, DWORD gen) {
    return BCD_OBJECT_HANDLE_BASE | ((gen & 0xFFu) << 8) | (idx & 0xFFu);
}

INTERNAL BOOL resolve_obj_handle(DWORD handle, DWORD *out_idx) {
    DWORD idx;
    DWORD gen;
    if ((handle & 0xFFFF0000u) != BCD_OBJECT_HANDLE_BASE) {
        return FALSE;
    }
    idx = handle & 0xFFu;
    gen = (handle >> 8) & 0xFFu;
    if (idx >= BCD_MAX_OBJECTS || !g_objects[idx].in_use) {
        return FALSE;
    }
    if ((g_objects[idx].generation & 0xFFu) != gen) {
        return FALSE;
    }
    *out_idx = idx;
    return TRUE;
}

INTERNAL LONG find_object_in_store(DWORD store_idx, const BYTE *guid16) {
    DWORD i;
    for (i = 0; i < BCD_MAX_OBJECTS; i++) {
        if (g_objects[i].in_use &&
            g_objects[i].store_idx == store_idx &&
            guid_eq_internal(g_objects[i].guid, guid16)) {
            return (LONG)i;
        }
    }
    return -1;
}

INTERNAL LONG find_element_in_object(DWORD obj_idx, DWORD elem_type) {
    DWORD i;
    for (i = 0; i < BCD_MAX_ELEMENTS; i++) {
        if (g_elements[i].in_use &&
            g_elements[i].obj_idx == obj_idx &&
            g_elements[i].elem_type == elem_type) {
            return (LONG)i;
        }
    }
    return -1;
}

INTERNAL NTSTATUS set_element_raw(DWORD obj_idx, DWORD elem_type, const BYTE *data, DWORD size) {
    LONG slot;
    DWORD i;
    if (size > BCD_MAX_ELEM_DATA) {
        return STATUS_INVALID_BUFFER_SIZE;
    }
    slot = find_element_in_object(obj_idx, elem_type);
    if (slot < 0) {
        for (i = 0; i < BCD_MAX_ELEMENTS; i++) {
            if (!g_elements[i].in_use) {
                slot = (LONG)i;
                break;
            }
        }
        if (slot < 0) {
            return STATUS_INSUFFICIENT_RESOURCES;
        }
        g_elements[slot].in_use = TRUE;
        g_elements[slot].obj_idx = obj_idx;
        g_elements[slot].elem_type = elem_type;
    }
    if (size > 0 && data) {
        bcd_memcpy(g_elements[slot].data, data, size);
    }
    g_elements[slot].data_size = size;
    return STATUS_SUCCESS;
}

/* ---- Scratch buffer and pool management ---- */

WASM_EXPORT BYTE *bcd_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD bcd_scratch_size(void) {
    return BCD_SCRATCH_SIZE;
}

WASM_EXPORT void bcd_reset_all(void) {
    bcd_memset(g_stores, 0, sizeof(g_stores));
    bcd_memset(g_objects, 0, sizeof(g_objects));
    bcd_memset(g_elements, 0, sizeof(g_elements));
    bcd_memset(g_scratch, 0, sizeof(g_scratch));
    g_store_gen_seq = 1u;
    g_obj_gen_seq = 1u;
}

WASM_EXPORT DWORD bcd_get_store_count(void) {
    DWORD i;
    DWORD count = 0;
    for (i = 0; i < BCD_MAX_STORES; i++) {
        if (g_stores[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT DWORD bcd_get_object_count(DWORD store_handle) {
    DWORD store_idx;
    DWORD i;
    DWORD count = 0;
    if (!resolve_store_handle(store_handle, &store_idx)) {
        return 0;
    }
    for (i = 0; i < BCD_MAX_OBJECTS; i++) {
        if (g_objects[i].in_use && g_objects[i].store_idx == store_idx) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT DWORD bcd_get_element_count(DWORD store_handle, DWORD obj_handle) {
    DWORD store_idx;
    DWORD obj_idx;
    DWORD i;
    DWORD count = 0;
    if (!resolve_store_handle(store_handle, &store_idx)) {
        return 0;
    }
    if (!resolve_obj_handle(obj_handle, &obj_idx)) {
        return 0;
    }
    if (g_objects[obj_idx].store_idx != store_idx) {
        return 0;
    }
    for (i = 0; i < BCD_MAX_ELEMENTS; i++) {
        if (g_elements[i].in_use && g_elements[i].obj_idx == obj_idx) {
            count++;
        }
    }
    return count;
}

/* ---- Element type bitfield helpers ---- */

WASM_EXPORT DWORD BcdElementTypePack(DWORD elem_class, DWORD elem_format, DWORD subtype) {
    return MAKE_BCDE_DATA_TYPE(elem_class, elem_format, subtype);
}

WASM_EXPORT DWORD BcdElementTypeGetClass(DWORD elem_type) {
    return BCDE_GET_CLASS(elem_type);
}

WASM_EXPORT DWORD BcdElementTypeGetFormat(DWORD elem_type) {
    return BCDE_GET_FORMAT(elem_type);
}

WASM_EXPORT DWORD BcdElementTypeGetSubtype(DWORD elem_type) {
    return BCDE_GET_SUBTYPE(elem_type);
}

WASM_EXPORT BOOL BcdElementTypeIsValid(DWORD elem_type) {
    DWORD cls = BCDE_GET_CLASS(elem_type);
    DWORD fmt = BCDE_GET_FORMAT(elem_type);
    if (cls < BCDE_CLASS_LIBRARY || cls > BCDE_CLASS_OEM) {
        return FALSE;
    }
    if (fmt < BCDE_FORMAT_DEVICE || fmt > BCDE_FORMAT_INTEGER_LIST) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT const char *BcdElementClassName(DWORD elem_class) {
    switch (elem_class) {
        case BCDE_CLASS_LIBRARY:     return "Library";
        case BCDE_CLASS_APPLICATION: return "Application";
        case BCDE_CLASS_DEVICE:      return "Device";
        case BCDE_CLASS_TEMPLATE:    return "Template";
        case BCDE_CLASS_OEM:         return "Oem";
        default:                     return "Unknown";
    }
}

WASM_EXPORT const char *BcdElementFormatName(DWORD elem_format) {
    switch (elem_format) {
        case BCDE_FORMAT_DEVICE:       return "Device";
        case BCDE_FORMAT_STRING:       return "String";
        case BCDE_FORMAT_OBJECT:       return "Object";
        case BCDE_FORMAT_OBJECT_LIST:  return "ObjectList";
        case BCDE_FORMAT_INTEGER:      return "Integer";
        case BCDE_FORMAT_BOOLEAN:      return "Boolean";
        case BCDE_FORMAT_BINARY:       return "Binary";
        case BCDE_FORMAT_INTEGER_LIST: return "IntegerList";
        default:                       return "Unknown";
    }
}

WASM_EXPORT const char *BcdElementTypeNameEx(DWORD elem_type, DWORD obj_type) {
    DWORD i;
    if (obj_type != 0) {
        for (i = 0; i < ELEM_NAME_COUNT; i++) {
            if (kElemNames[i].elem_type == elem_type &&
                kElemNames[i].obj_type_hint == obj_type) {
                return kElemNames[i].name;
            }
        }
    }
    for (i = 0; i < ELEM_NAME_COUNT; i++) {
        if (kElemNames[i].elem_type == elem_type) {
            return kElemNames[i].name;
        }
    }
    return "Unknown";
}

WASM_EXPORT const char *BcdElementTypeName(DWORD elem_type) {
    return BcdElementTypeNameEx(elem_type, 0);
}

WASM_EXPORT DWORD BcdElementTypeFromName(const char *name) {
    DWORD i;
    if (!name || name[0] == '\0') {
        return 0;
    }
    for (i = 0; i < ELEM_NAME_COUNT; i++) {
        if (bcd_stricmp(kElemNames[i].name, name) == 0) {
            return kElemNames[i].elem_type;
        }
    }
    return 0;
}

/* ---- Object type bitfield helpers ---- */

WASM_EXPORT DWORD BcdObjectTypePack(DWORD obj_class, DWORD image_type, DWORD app_type) {
    return MAKE_BCD_OBJECT_TYPE(obj_class, image_type, app_type);
}

WASM_EXPORT DWORD BcdObjectTypeGetClass(DWORD obj_type) {
    return BCD_OBJ_GET_CLASS(obj_type);
}

WASM_EXPORT DWORD BcdObjectTypeGetImageType(DWORD obj_type) {
    return BCD_OBJ_GET_IMAGE_TYPE(obj_type);
}

WASM_EXPORT DWORD BcdObjectTypeGetAppType(DWORD obj_type) {
    return BCD_OBJ_GET_APP_TYPE(obj_type);
}

/* ---- GUID formatting, parsing, comparison, and well-known lookup ---- */

WASM_EXPORT BOOL BcdGuidEqual(const BYTE *a16, const BYTE *b16) {
    if (!a16 || !b16) {
        return FALSE;
    }
    return guid_eq_internal(a16, b16);
}

WASM_EXPORT NTSTATUS BcdFormatGuid(const BYTE *guid16, char *out_buf, DWORD buf_cap) {
    DWORD d1;
    WORD d2;
    WORD d3;
    DWORD pos = 0;
    int i;
    if (!guid16 || !out_buf) {
        return STATUS_INVALID_PARAMETER;
    }
    if (buf_cap < BCD_GUID_STR_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    d1 = (DWORD)guid16[0] | ((DWORD)guid16[1] << 8) |
         ((DWORD)guid16[2] << 16) | ((DWORD)guid16[3] << 24);
    d2 = (WORD)((WORD)guid16[4] | ((WORD)guid16[5] << 8));
    d3 = (WORD)((WORD)guid16[6] | ((WORD)guid16[7] << 8));

    out_buf[pos++] = '{';
    for (i = 7; i >= 0; i--) {
        out_buf[pos++] = bcd_nibble_hex((BYTE)((d1 >> (i * 4)) & 0xFu));
    }
    out_buf[pos++] = '-';
    for (i = 3; i >= 0; i--) {
        out_buf[pos++] = bcd_nibble_hex((BYTE)((d2 >> (i * 4)) & 0xFu));
    }
    out_buf[pos++] = '-';
    for (i = 3; i >= 0; i--) {
        out_buf[pos++] = bcd_nibble_hex((BYTE)((d3 >> (i * 4)) & 0xFu));
    }
    out_buf[pos++] = '-';
    out_buf[pos++] = bcd_nibble_hex((BYTE)(guid16[8] >> 4));
    out_buf[pos++] = bcd_nibble_hex((BYTE)(guid16[8] & 0xFu));
    out_buf[pos++] = bcd_nibble_hex((BYTE)(guid16[9] >> 4));
    out_buf[pos++] = bcd_nibble_hex((BYTE)(guid16[9] & 0xFu));
    out_buf[pos++] = '-';
    for (i = 10; i < 16; i++) {
        out_buf[pos++] = bcd_nibble_hex((BYTE)(guid16[i] >> 4));
        out_buf[pos++] = bcd_nibble_hex((BYTE)(guid16[i] & 0xFu));
    }
    out_buf[pos++] = '}';
    out_buf[pos] = '\0';
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS BcdParseGuid(const char *str, BYTE *out_guid16) {
    const char *p = str;
    BOOL has_brace = FALSE;
    DWORD d1 = 0;
    DWORD d2 = 0;
    DWORD d3 = 0;
    BYTE g[BCD_GUID_SIZE];
    int i;
    int hi;
    int lo;

    if (!str || !out_guid16) {
        return STATUS_INVALID_PARAMETER;
    }
    if (*p == '{') {
        has_brace = TRUE;
        p++;
    }
    for (i = 0; i < 8; i++) {
        int v = bcd_hex_nibble(p[i]);
        if (v < 0) {
            return STATUS_INVALID_PARAMETER;
        }
        d1 = (d1 << 4) | (DWORD)v;
    }
    p += 8;
    if (*p++ != '-') {
        return STATUS_INVALID_PARAMETER;
    }
    for (i = 0; i < 4; i++) {
        int v = bcd_hex_nibble(p[i]);
        if (v < 0) {
            return STATUS_INVALID_PARAMETER;
        }
        d2 = (d2 << 4) | (DWORD)v;
    }
    p += 4;
    if (*p++ != '-') {
        return STATUS_INVALID_PARAMETER;
    }
    for (i = 0; i < 4; i++) {
        int v = bcd_hex_nibble(p[i]);
        if (v < 0) {
            return STATUS_INVALID_PARAMETER;
        }
        d3 = (d3 << 4) | (DWORD)v;
    }
    p += 4;
    if (*p++ != '-') {
        return STATUS_INVALID_PARAMETER;
    }

    g[0] = (BYTE)(d1 & 0xFFu);
    g[1] = (BYTE)((d1 >> 8) & 0xFFu);
    g[2] = (BYTE)((d1 >> 16) & 0xFFu);
    g[3] = (BYTE)((d1 >> 24) & 0xFFu);
    g[4] = (BYTE)(d2 & 0xFFu);
    g[5] = (BYTE)((d2 >> 8) & 0xFFu);
    g[6] = (BYTE)(d3 & 0xFFu);
    g[7] = (BYTE)((d3 >> 8) & 0xFFu);

    for (i = 8; i < 10; i++) {
        hi = bcd_hex_nibble(*p++);
        lo = bcd_hex_nibble(*p++);
        if (hi < 0 || lo < 0) {
            return STATUS_INVALID_PARAMETER;
        }
        g[i] = (BYTE)((hi << 4) | lo);
    }
    if (*p++ != '-') {
        return STATUS_INVALID_PARAMETER;
    }
    for (i = 10; i < 16; i++) {
        hi = bcd_hex_nibble(*p++);
        lo = bcd_hex_nibble(*p++);
        if (hi < 0 || lo < 0) {
            return STATUS_INVALID_PARAMETER;
        }
        g[i] = (BYTE)((hi << 4) | lo);
    }
    if (has_brace) {
        if (*p++ != '}') {
            return STATUS_INVALID_PARAMETER;
        }
    }
    if (*p != '\0') {
        return STATUS_INVALID_PARAMETER;
    }
    bcd_memcpy(out_guid16, g, BCD_GUID_SIZE);
    return STATUS_SUCCESS;
}

WASM_EXPORT DWORD BcdWellKnownGuidCount(void) {
    return WELL_KNOWN_GUID_COUNT;
}

WASM_EXPORT NTSTATUS BcdWellKnownGuidByAlias(const char *alias, BYTE *out_guid16, DWORD *out_obj_type) {
    DWORD i;
    if (!alias || !out_guid16) {
        return STATUS_INVALID_PARAMETER;
    }
    for (i = 0; i < WELL_KNOWN_GUID_COUNT; i++) {
        if (bcd_stricmp(kWellKnownGuids[i].alias, alias) == 0) {
            bcd_memcpy(out_guid16, kWellKnownGuids[i].guid, BCD_GUID_SIZE);
            if (out_obj_type) {
                *out_obj_type = kWellKnownGuids[i].obj_type;
            }
            return STATUS_SUCCESS;
        }
    }
    return STATUS_NOT_FOUND;
}

WASM_EXPORT NTSTATUS BcdWellKnownGuidByIndex(
    DWORD index,
    BYTE *out_guid16,
    DWORD *out_obj_type,
    char *out_alias,
    DWORD alias_cap
) {
    if (index >= WELL_KNOWN_GUID_COUNT) {
        return STATUS_NO_MORE_ENTRIES;
    }
    if (out_guid16) {
        bcd_memcpy(out_guid16, kWellKnownGuids[index].guid, BCD_GUID_SIZE);
    }
    if (out_obj_type) {
        *out_obj_type = kWellKnownGuids[index].obj_type;
    }
    if (out_alias) {
        NTSTATUS st = bcd_strcopy(out_alias, alias_cap, kWellKnownGuids[index].alias);
        if (st != STATUS_SUCCESS) {
            return st;
        }
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS BcdWellKnownAliasByGuid(const BYTE *guid16, char *out_alias, DWORD alias_cap) {
    DWORD i;
    if (!guid16 || !out_alias) {
        return STATUS_INVALID_PARAMETER;
    }
    for (i = 0; i < WELL_KNOWN_GUID_COUNT; i++) {
        if (guid_eq_internal(kWellKnownGuids[i].guid, guid16)) {
            return bcd_strcopy(out_alias, alias_cap, kWellKnownGuids[i].alias);
        }
    }
    return STATUS_NOT_FOUND;
}

/* ---- Store lifecycle ---- */

WASM_EXPORT NTSTATUS BcdCreateStore(const char *path, DWORD *out_store_handle) {
    DWORD i;
    LONG free_slot = -1;
    NTSTATUS st;
    if (!path || path[0] == '\0' || !out_store_handle) {
        return STATUS_INVALID_PARAMETER;
    }
    for (i = 0; i < BCD_MAX_STORES; i++) {
        if (g_stores[i].in_use) {
            if (bcd_stricmp(g_stores[i].path, path) == 0) {
                return STATUS_OBJECT_NAME_COLLISION;
            }
        } else if (free_slot < 0) {
            free_slot = (LONG)i;
        }
    }
    if (free_slot < 0) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    bcd_memset(&g_stores[free_slot], 0, sizeof(g_stores[free_slot]));
    st = bcd_strcopy(g_stores[free_slot].path, BCD_MAX_PATH, path);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    g_stores[free_slot].in_use = TRUE;
    g_stores[free_slot].is_system = FALSE;
    g_stores[free_slot].generation = g_store_gen_seq++;
    if (g_store_gen_seq == 0) {
        g_store_gen_seq = 1u;
    }
    g_stores[free_slot].open_refs = 1u;
    *out_store_handle = make_store_handle((DWORD)free_slot, g_stores[free_slot].generation);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS BcdOpenStore(const char *path, DWORD *out_store_handle) {
    DWORD i;
    if (!path || path[0] == '\0' || !out_store_handle) {
        return STATUS_INVALID_PARAMETER;
    }
    for (i = 0; i < BCD_MAX_STORES; i++) {
        if (g_stores[i].in_use && bcd_stricmp(g_stores[i].path, path) == 0) {
            g_stores[i].open_refs++;
            *out_store_handle = make_store_handle(i, g_stores[i].generation);
            return STATUS_SUCCESS;
        }
    }
    return STATUS_OBJECT_NAME_NOT_FOUND;
}

WASM_EXPORT NTSTATUS BcdOpenSystemStore(DWORD *out_store_handle) {
    DWORD i;
    if (!out_store_handle) {
        return STATUS_INVALID_PARAMETER;
    }
    for (i = 0; i < BCD_MAX_STORES; i++) {
        if (g_stores[i].in_use && g_stores[i].is_system) {
            g_stores[i].open_refs++;
            *out_store_handle = make_store_handle(i, g_stores[i].generation);
            return STATUS_SUCCESS;
        }
    }
    return STATUS_OBJECT_NAME_NOT_FOUND;
}

WASM_EXPORT NTSTATUS BcdCloseStore(DWORD store_handle) {
    DWORD idx;
    if (!resolve_store_handle(store_handle, &idx)) {
        return STATUS_INVALID_HANDLE;
    }
    if (g_stores[idx].open_refs > 0) {
        g_stores[idx].open_refs--;
    }
    return STATUS_SUCCESS;
}

/* ---- Object lifecycle ---- */

WASM_EXPORT NTSTATUS BcdCreateObject(
    DWORD store_handle,
    const BYTE *guid16,
    DWORD obj_type,
    DWORD *out_obj_handle
) {
    DWORD store_idx;
    DWORD i;
    LONG free_slot = -1;
    if (!guid16 || !out_obj_handle) {
        return STATUS_INVALID_PARAMETER;
    }
    if (!resolve_store_handle(store_handle, &store_idx)) {
        return STATUS_INVALID_HANDLE;
    }
    if (find_object_in_store(store_idx, guid16) >= 0) {
        return STATUS_OBJECT_NAME_COLLISION;
    }
    for (i = 0; i < BCD_MAX_OBJECTS; i++) {
        if (!g_objects[i].in_use) {
            free_slot = (LONG)i;
            break;
        }
    }
    if (free_slot < 0) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    g_objects[free_slot].in_use = TRUE;
    g_objects[free_slot].store_idx = store_idx;
    g_objects[free_slot].generation = g_obj_gen_seq++;
    if (g_obj_gen_seq == 0) {
        g_obj_gen_seq = 1u;
    }
    g_objects[free_slot].open_refs = 1u;
    g_objects[free_slot].obj_type = obj_type;
    bcd_memcpy(g_objects[free_slot].guid, guid16, BCD_GUID_SIZE);
    *out_obj_handle = make_obj_handle((DWORD)free_slot, g_objects[free_slot].generation);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS BcdOpenObject(
    DWORD store_handle,
    const BYTE *guid16,
    DWORD *out_obj_handle
) {
    DWORD store_idx;
    LONG obj_idx;
    if (!guid16 || !out_obj_handle) {
        return STATUS_INVALID_PARAMETER;
    }
    if (!resolve_store_handle(store_handle, &store_idx)) {
        return STATUS_INVALID_HANDLE;
    }
    obj_idx = find_object_in_store(store_idx, guid16);
    if (obj_idx < 0) {
        return STATUS_NOT_FOUND;
    }
    g_objects[obj_idx].open_refs++;
    *out_obj_handle = make_obj_handle((DWORD)obj_idx, g_objects[obj_idx].generation);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS BcdOpenObjectByName(
    DWORD store_handle,
    const char *alias_or_guid_str,
    DWORD *out_obj_handle
) {
    BYTE guid[BCD_GUID_SIZE];
    NTSTATUS st;
    if (!alias_or_guid_str || !out_obj_handle) {
        return STATUS_INVALID_PARAMETER;
    }
    st = BcdWellKnownGuidByAlias(alias_or_guid_str, guid, NULL);
    if (st != STATUS_SUCCESS) {
        st = BcdParseGuid(alias_or_guid_str, guid);
        if (st != STATUS_SUCCESS) {
            return st;
        }
    }
    return BcdOpenObject(store_handle, guid, out_obj_handle);
}

WASM_EXPORT NTSTATUS BcdCloseObject(DWORD obj_handle) {
    DWORD obj_idx;
    if (!resolve_obj_handle(obj_handle, &obj_idx)) {
        return STATUS_INVALID_HANDLE;
    }
    if (g_objects[obj_idx].open_refs > 0) {
        g_objects[obj_idx].open_refs--;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS BcdDeleteObject(DWORD obj_handle) {
    DWORD obj_idx;
    DWORD i;
    if (!resolve_obj_handle(obj_handle, &obj_idx)) {
        return STATUS_INVALID_HANDLE;
    }
    for (i = 0; i < BCD_MAX_ELEMENTS; i++) {
        if (g_elements[i].in_use && g_elements[i].obj_idx == obj_idx) {
            bcd_memset(&g_elements[i], 0, sizeof(g_elements[i]));
        }
    }
    bcd_memset(&g_objects[obj_idx], 0, sizeof(g_objects[obj_idx]));
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS BcdCopyObject(
    DWORD store_handle,
    DWORD src_obj_handle,
    const BYTE *new_guid16,
    DWORD flags,
    DWORD *out_obj_handle
) {
    DWORD dst_store_idx;
    DWORD src_obj_idx;
    DWORD dst_obj_handle = 0;
    DWORD dst_obj_idx = 0;
    DWORD i;
    NTSTATUS st;
    (void)flags;

    if (!new_guid16 || !out_obj_handle) {
        return STATUS_INVALID_PARAMETER;
    }
    if (!resolve_store_handle(store_handle, &dst_store_idx)) {
        return STATUS_INVALID_HANDLE;
    }
    if (!resolve_obj_handle(src_obj_handle, &src_obj_idx)) {
        return STATUS_INVALID_HANDLE;
    }
    st = BcdCreateObject(store_handle, new_guid16, g_objects[src_obj_idx].obj_type, &dst_obj_handle);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    if (!resolve_obj_handle(dst_obj_handle, &dst_obj_idx)) {
        return STATUS_UNSUCCESSFUL;
    }
    for (i = 0; i < BCD_MAX_ELEMENTS; i++) {
        if (g_elements[i].in_use && g_elements[i].obj_idx == src_obj_idx) {
            st = set_element_raw(dst_obj_idx, g_elements[i].elem_type, g_elements[i].data, g_elements[i].data_size);
            if (st != STATUS_SUCCESS) {
                (void)BcdDeleteObject(dst_obj_handle);
                return st;
            }
        }
    }
    *out_obj_handle = dst_obj_handle;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS BcdEnumerateObjects(
    DWORD store_handle,
    DWORD type_filter,
    DWORD *out_handles,
    DWORD max_count,
    DWORD *out_count
) {
    DWORD store_idx;
    DWORD i;
    DWORD found = 0;
    if (!out_count) {
        return STATUS_INVALID_PARAMETER;
    }
    if (!resolve_store_handle(store_handle, &store_idx)) {
        return STATUS_INVALID_HANDLE;
    }
    for (i = 0; i < BCD_MAX_OBJECTS; i++) {
        if (!g_objects[i].in_use || g_objects[i].store_idx != store_idx) {
            continue;
        }
        if (type_filter != 0 && g_objects[i].obj_type != type_filter) {
            continue;
        }
        if (out_handles && found < max_count) {
            out_handles[found] = make_obj_handle(i, g_objects[i].generation);
        }
        found++;
    }
    *out_count = found;
    if (out_handles && found > max_count) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS BcdGetObjectInfo(
    DWORD obj_handle,
    BYTE *out_guid16,
    DWORD *out_obj_type,
    DWORD *out_element_count
) {
    DWORD obj_idx;
    DWORD i;
    DWORD count = 0;
    if (!resolve_obj_handle(obj_handle, &obj_idx)) {
        return STATUS_INVALID_HANDLE;
    }
    if (out_guid16) {
        bcd_memcpy(out_guid16, g_objects[obj_idx].guid, BCD_GUID_SIZE);
    }
    if (out_obj_type) {
        *out_obj_type = g_objects[obj_idx].obj_type;
    }
    if (out_element_count) {
        for (i = 0; i < BCD_MAX_ELEMENTS; i++) {
            if (g_elements[i].in_use && g_elements[i].obj_idx == obj_idx) {
                count++;
            }
        }
        *out_element_count = count;
    }
    return STATUS_SUCCESS;
}

/* ---- Element CRUD (generic + typed) ---- */

WASM_EXPORT NTSTATUS BcdSetElementData(
    DWORD obj_handle,
    DWORD elem_type,
    const BYTE *data,
    DWORD size
) {
    DWORD obj_idx;
    if (!resolve_obj_handle(obj_handle, &obj_idx)) {
        return STATUS_INVALID_HANDLE;
    }
    if (!BcdElementTypeIsValid(elem_type)) {
        return STATUS_INVALID_PARAMETER;
    }
    if (size > 0 && !data) {
        return STATUS_INVALID_PARAMETER;
    }
    return set_element_raw(obj_idx, elem_type, data, size);
}

WASM_EXPORT NTSTATUS BcdGetElementData(
    DWORD obj_handle,
    DWORD elem_type,
    BYTE *out_data,
    DWORD *in_out_size
) {
    DWORD obj_idx;
    LONG slot;
    if (!in_out_size) {
        return STATUS_INVALID_PARAMETER;
    }
    if (!resolve_obj_handle(obj_handle, &obj_idx)) {
        return STATUS_INVALID_HANDLE;
    }
    slot = find_element_in_object(obj_idx, elem_type);
    if (slot < 0) {
        return STATUS_NOT_FOUND;
    }
    if (!out_data || *in_out_size < g_elements[slot].data_size) {
        *in_out_size = g_elements[slot].data_size;
        return STATUS_BUFFER_TOO_SMALL;
    }
    if (g_elements[slot].data_size > 0) {
        bcd_memcpy(out_data, g_elements[slot].data, g_elements[slot].data_size);
    }
    *in_out_size = g_elements[slot].data_size;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS BcdSetElementInteger(DWORD obj_handle, DWORD elem_type, uint64_t value) {
    BYTE raw[8];
    int i;
    if (BCDE_GET_FORMAT(elem_type) != BCDE_FORMAT_INTEGER) {
        return STATUS_OBJECT_TYPE_MISMATCH;
    }
    for (i = 0; i < 8; i++) {
        raw[i] = (BYTE)((value >> (i * 8)) & 0xFFu);
    }
    return BcdSetElementData(obj_handle, elem_type, raw, 8u);
}

WASM_EXPORT NTSTATUS BcdGetElementInteger(DWORD obj_handle, DWORD elem_type, uint64_t *out_value) {
    BYTE raw[8];
    DWORD sz = 8u;
    NTSTATUS st;
    uint64_t val = 0;
    int i;
    if (!out_value) {
        return STATUS_INVALID_PARAMETER;
    }
    if (BCDE_GET_FORMAT(elem_type) != BCDE_FORMAT_INTEGER) {
        return STATUS_OBJECT_TYPE_MISMATCH;
    }
    st = BcdGetElementData(obj_handle, elem_type, raw, &sz);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    if (sz != 8u) {
        return STATUS_INVALID_BUFFER_SIZE;
    }
    for (i = 0; i < 8; i++) {
        val |= ((uint64_t)raw[i]) << (i * 8);
    }
    *out_value = val;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS BcdSetElementBoolean(DWORD obj_handle, DWORD elem_type, BYTE value) {
    BYTE b = value ? 1u : 0u;
    if (BCDE_GET_FORMAT(elem_type) != BCDE_FORMAT_BOOLEAN) {
        return STATUS_OBJECT_TYPE_MISMATCH;
    }
    return BcdSetElementData(obj_handle, elem_type, &b, 1u);
}

WASM_EXPORT NTSTATUS BcdGetElementBoolean(DWORD obj_handle, DWORD elem_type, BYTE *out_value) {
    BYTE b = 0;
    DWORD sz = 1u;
    NTSTATUS st;
    if (!out_value) {
        return STATUS_INVALID_PARAMETER;
    }
    if (BCDE_GET_FORMAT(elem_type) != BCDE_FORMAT_BOOLEAN) {
        return STATUS_OBJECT_TYPE_MISMATCH;
    }
    st = BcdGetElementData(obj_handle, elem_type, &b, &sz);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    if (sz != 1u) {
        return STATUS_INVALID_BUFFER_SIZE;
    }
    *out_value = b ? 1u : 0u;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS BcdSetElementString(DWORD obj_handle, DWORD elem_type, const char *str) {
    size_t len;
    if (!str) {
        return STATUS_INVALID_PARAMETER;
    }
    if (BCDE_GET_FORMAT(elem_type) != BCDE_FORMAT_STRING) {
        return STATUS_OBJECT_TYPE_MISMATCH;
    }
    len = bcd_strlen(str);
    if (len + 1u > BCD_MAX_STRING) {
        return STATUS_INVALID_BUFFER_SIZE;
    }
    return BcdSetElementData(obj_handle, elem_type, (const BYTE *)str, (DWORD)(len + 1u));
}

WASM_EXPORT NTSTATUS BcdGetElementString(
    DWORD obj_handle,
    DWORD elem_type,
    char *out_buf,
    DWORD buf_cap,
    DWORD *out_len
) {
    DWORD obj_idx;
    LONG slot;
    if (BCDE_GET_FORMAT(elem_type) != BCDE_FORMAT_STRING) {
        return STATUS_OBJECT_TYPE_MISMATCH;
    }
    if (!resolve_obj_handle(obj_handle, &obj_idx)) {
        return STATUS_INVALID_HANDLE;
    }
    slot = find_element_in_object(obj_idx, elem_type);
    if (slot < 0) {
        return STATUS_NOT_FOUND;
    }
    if (out_len) {
        *out_len = g_elements[slot].data_size > 0 ? (g_elements[slot].data_size - 1u) : 0u;
    }
    if (!out_buf || buf_cap < g_elements[slot].data_size) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    if (g_elements[slot].data_size > 0) {
        bcd_memcpy(out_buf, g_elements[slot].data, g_elements[slot].data_size);
    } else if (buf_cap > 0) {
        out_buf[0] = '\0';
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS BcdSetElementObject(DWORD obj_handle, DWORD elem_type, const BYTE *guid16) {
    if (!guid16) {
        return STATUS_INVALID_PARAMETER;
    }
    if (BCDE_GET_FORMAT(elem_type) != BCDE_FORMAT_OBJECT) {
        return STATUS_OBJECT_TYPE_MISMATCH;
    }
    return BcdSetElementData(obj_handle, elem_type, guid16, BCD_GUID_SIZE);
}

WASM_EXPORT NTSTATUS BcdGetElementObject(DWORD obj_handle, DWORD elem_type, BYTE *out_guid16) {
    DWORD sz = BCD_GUID_SIZE;
    NTSTATUS st;
    if (!out_guid16) {
        return STATUS_INVALID_PARAMETER;
    }
    if (BCDE_GET_FORMAT(elem_type) != BCDE_FORMAT_OBJECT) {
        return STATUS_OBJECT_TYPE_MISMATCH;
    }
    st = BcdGetElementData(obj_handle, elem_type, out_guid16, &sz);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    return (sz == BCD_GUID_SIZE) ? STATUS_SUCCESS : STATUS_INVALID_BUFFER_SIZE;
}

WASM_EXPORT NTSTATUS BcdSetElementObjectList(
    DWORD obj_handle,
    DWORD elem_type,
    const BYTE *guids16,
    DWORD count
) {
    if (BCDE_GET_FORMAT(elem_type) != BCDE_FORMAT_OBJECT_LIST) {
        return STATUS_OBJECT_TYPE_MISMATCH;
    }
    if (count > BCD_MAX_OBJLIST) {
        return STATUS_INVALID_BUFFER_SIZE;
    }
    if (count > 0 && !guids16) {
        return STATUS_INVALID_PARAMETER;
    }
    return BcdSetElementData(obj_handle, elem_type, guids16, count * BCD_GUID_SIZE);
}

WASM_EXPORT NTSTATUS BcdGetElementObjectList(
    DWORD obj_handle,
    DWORD elem_type,
    BYTE *out_guids16,
    DWORD max_count,
    DWORD *out_count
) {
    DWORD obj_idx;
    LONG slot;
    DWORD count;
    if (!out_count) {
        return STATUS_INVALID_PARAMETER;
    }
    if (BCDE_GET_FORMAT(elem_type) != BCDE_FORMAT_OBJECT_LIST) {
        return STATUS_OBJECT_TYPE_MISMATCH;
    }
    if (!resolve_obj_handle(obj_handle, &obj_idx)) {
        return STATUS_INVALID_HANDLE;
    }
    slot = find_element_in_object(obj_idx, elem_type);
    if (slot < 0) {
        return STATUS_NOT_FOUND;
    }
    count = g_elements[slot].data_size / BCD_GUID_SIZE;
    *out_count = count;
    if (!out_guids16 || max_count < count) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    if (count > 0) {
        bcd_memcpy(out_guids16, g_elements[slot].data, count * BCD_GUID_SIZE);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS BcdSetElementBinary(
    DWORD obj_handle,
    DWORD elem_type,
    const BYTE *data,
    DWORD size
) {
    if (BCDE_GET_FORMAT(elem_type) != BCDE_FORMAT_BINARY) {
        return STATUS_OBJECT_TYPE_MISMATCH;
    }
    if (size > BCD_MAX_BINARY) {
        return STATUS_INVALID_BUFFER_SIZE;
    }
    return BcdSetElementData(obj_handle, elem_type, data, size);
}

WASM_EXPORT NTSTATUS BcdGetElementBinary(
    DWORD obj_handle,
    DWORD elem_type,
    BYTE *out_data,
    DWORD max_size,
    DWORD *out_size
) {
    DWORD sz = max_size;
    NTSTATUS st;
    if (!out_size) {
        return STATUS_INVALID_PARAMETER;
    }
    if (BCDE_GET_FORMAT(elem_type) != BCDE_FORMAT_BINARY) {
        return STATUS_OBJECT_TYPE_MISMATCH;
    }
    st = BcdGetElementData(obj_handle, elem_type, out_data, &sz);
    *out_size = sz;
    return st;
}

WASM_EXPORT NTSTATUS BcdSetElementIntegerList(
    DWORD obj_handle,
    DWORD elem_type,
    const uint64_t *values,
    DWORD count
) {
    BYTE raw[BCD_MAX_INTLIST * 8u];
    DWORD i;
    int b;
    if (BCDE_GET_FORMAT(elem_type) != BCDE_FORMAT_INTEGER_LIST) {
        return STATUS_OBJECT_TYPE_MISMATCH;
    }
    if (count > BCD_MAX_INTLIST) {
        return STATUS_INVALID_BUFFER_SIZE;
    }
    if (count > 0 && !values) {
        return STATUS_INVALID_PARAMETER;
    }
    for (i = 0; i < count; i++) {
        uint64_t v = values[i];
        for (b = 0; b < 8; b++) {
            raw[i * 8u + (DWORD)b] = (BYTE)((v >> (b * 8)) & 0xFFu);
        }
    }
    return BcdSetElementData(obj_handle, elem_type, raw, count * 8u);
}

WASM_EXPORT NTSTATUS BcdGetElementIntegerList(
    DWORD obj_handle,
    DWORD elem_type,
    uint64_t *out_values,
    DWORD max_count,
    DWORD *out_count
) {
    DWORD obj_idx;
    LONG slot;
    DWORD count;
    DWORD i;
    int b;
    if (!out_count) {
        return STATUS_INVALID_PARAMETER;
    }
    if (BCDE_GET_FORMAT(elem_type) != BCDE_FORMAT_INTEGER_LIST) {
        return STATUS_OBJECT_TYPE_MISMATCH;
    }
    if (!resolve_obj_handle(obj_handle, &obj_idx)) {
        return STATUS_INVALID_HANDLE;
    }
    slot = find_element_in_object(obj_idx, elem_type);
    if (slot < 0) {
        return STATUS_NOT_FOUND;
    }
    count = g_elements[slot].data_size / 8u;
    *out_count = count;
    if (!out_values || max_count < count) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    for (i = 0; i < count; i++) {
        uint64_t v = 0;
        for (b = 0; b < 8; b++) {
            v |= ((uint64_t)g_elements[slot].data[i * 8u + (DWORD)b]) << (b * 8);
        }
        out_values[i] = v;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS BcdDeleteElement(DWORD obj_handle, DWORD elem_type) {
    DWORD obj_idx;
    LONG slot;
    if (!resolve_obj_handle(obj_handle, &obj_idx)) {
        return STATUS_INVALID_HANDLE;
    }
    slot = find_element_in_object(obj_idx, elem_type);
    if (slot < 0) {
        return STATUS_NOT_FOUND;
    }
    bcd_memset(&g_elements[slot], 0, sizeof(g_elements[slot]));
    return STATUS_SUCCESS;
}

WASM_EXPORT BOOL BcdHasElement(DWORD obj_handle, DWORD elem_type) {
    DWORD obj_idx;
    if (!resolve_obj_handle(obj_handle, &obj_idx)) {
        return FALSE;
    }
    return find_element_in_object(obj_idx, elem_type) >= 0;
}

WASM_EXPORT NTSTATUS BcdEnumerateElementTypes(
    DWORD obj_handle,
    DWORD *out_types,
    DWORD max_count,
    DWORD *out_count
) {
    DWORD obj_idx;
    DWORD i;
    DWORD found = 0;
    if (!out_count) {
        return STATUS_INVALID_PARAMETER;
    }
    if (!resolve_obj_handle(obj_handle, &obj_idx)) {
        return STATUS_INVALID_HANDLE;
    }
    for (i = 0; i < BCD_MAX_ELEMENTS; i++) {
        if (!g_elements[i].in_use || g_elements[i].obj_idx != obj_idx) {
            continue;
        }
        if (out_types && found < max_count) {
            out_types[found] = g_elements[i].elem_type;
        }
        found++;
    }
    *out_count = found;
    if (out_types && found > max_count) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS BcdEnumerateElements(
    DWORD obj_handle,
    DWORD index,
    DWORD *out_elem_type,
    DWORD *out_data_size
) {
    DWORD obj_idx;
    DWORD i;
    DWORD seen = 0;
    if (!resolve_obj_handle(obj_handle, &obj_idx)) {
        return STATUS_INVALID_HANDLE;
    }
    for (i = 0; i < BCD_MAX_ELEMENTS; i++) {
        if (!g_elements[i].in_use || g_elements[i].obj_idx != obj_idx) {
            continue;
        }
        if (seen == index) {
            if (out_elem_type) {
                *out_elem_type = g_elements[i].elem_type;
            }
            if (out_data_size) {
                *out_data_size = g_elements[i].data_size;
            }
            return STATUS_SUCCESS;
        }
        seen++;
    }
    return STATUS_NO_MORE_ENTRIES;
}

/* ---- Default system store initializer ---- */

WASM_EXPORT NTSTATUS BcdInitDefaultSystemStore(DWORD *out_store_handle) {
    DWORD store_handle = 0;
    DWORD store_idx = 0;
    DWORD h_bootmgr = 0;
    DWORD h_global = 0;
    DWORD h_loaders = 0;
    DWORD h_memdiag = 0;
    DWORD h_dbg = 0;
    DWORD h_ems = 0;
    BYTE g_bootmgr[BCD_GUID_SIZE];
    BYTE g_global[BCD_GUID_SIZE];
    BYTE g_loaders[BCD_GUID_SIZE];
    BYTE g_memdiag[BCD_GUID_SIZE];
    BYTE g_dbg[BCD_GUID_SIZE];
    BYTE g_ems[BCD_GUID_SIZE];
    BYTE inherit_list[BCD_GUID_SIZE * 2u];
    BYTE tools_list[BCD_GUID_SIZE];
    NTSTATUS st;

    if (!out_store_handle) {
        return STATUS_INVALID_PARAMETER;
    }
    st = BcdOpenSystemStore(&store_handle);
    if (st == STATUS_SUCCESS) {
        *out_store_handle = store_handle;
        return STATUS_SUCCESS;
    }
    st = BcdCreateStore("\\Boot\\BCD", &store_handle);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    if (!resolve_store_handle(store_handle, &store_idx)) {
        return STATUS_UNSUCCESSFUL;
    }
    g_stores[store_idx].is_system = TRUE;

    (void)BcdWellKnownGuidByAlias("{bootmgr}", g_bootmgr, NULL);
    (void)BcdWellKnownGuidByAlias("{globalsettings}", g_global, NULL);
    (void)BcdWellKnownGuidByAlias("{bootloadersettings}", g_loaders, NULL);
    (void)BcdWellKnownGuidByAlias("{memdiag}", g_memdiag, NULL);
    (void)BcdWellKnownGuidByAlias("{dbgsettings}", g_dbg, NULL);
    (void)BcdWellKnownGuidByAlias("{emssettings}", g_ems, NULL);

    (void)BcdCreateObject(store_handle, g_dbg, BCD_OBJECT_TYPE_INHERIT_ANY, &h_dbg);
    (void)BcdSetElementInteger(h_dbg, BCDE_LIBRARY_DEBUGGER_TYPE, 0u);
    (void)BcdSetElementInteger(h_dbg, BCDE_LIBRARY_SERIAL_DEBUGGER_PORT, 1u);
    (void)BcdSetElementInteger(h_dbg, BCDE_LIBRARY_SERIAL_DEBUGGER_BAUD_RATE, 115200u);

    (void)BcdCreateObject(store_handle, g_ems, BCD_OBJECT_TYPE_INHERIT_ANY, &h_ems);
    (void)BcdSetElementBoolean(h_ems, BCDE_LIBRARY_EMS_ENABLED, 0u);

    (void)BcdCreateObject(store_handle, g_global, BCD_OBJECT_TYPE_INHERIT_ANY, &h_global);
    bcd_memcpy(inherit_list, g_dbg, BCD_GUID_SIZE);
    bcd_memcpy(inherit_list + BCD_GUID_SIZE, g_ems, BCD_GUID_SIZE);
    (void)BcdSetElementObjectList(h_global, BCDE_LIBRARY_INHERITED_OBJECTS, inherit_list, 2u);

    (void)BcdCreateObject(store_handle, g_loaders, BCD_OBJECT_TYPE_INHERIT_APP, &h_loaders);
    (void)BcdSetElementObjectList(h_loaders, BCDE_LIBRARY_INHERITED_OBJECTS, g_global, 1u);

    (void)BcdCreateObject(store_handle, g_memdiag, BCD_OBJECT_TYPE_MEMTEST, &h_memdiag);
    (void)BcdSetElementString(h_memdiag, BCDE_LIBRARY_DESCRIPTION, "Windows Memory Diagnostic");
    (void)BcdSetElementString(h_memdiag, BCDE_LIBRARY_APPLICATION_PATH, "\\boot\\memtest.exe");
    (void)BcdSetElementObjectList(h_memdiag, BCDE_LIBRARY_INHERITED_OBJECTS, g_global, 1u);

    (void)BcdCreateObject(store_handle, g_bootmgr, BCD_OBJECT_TYPE_BOOTMGR, &h_bootmgr);
    (void)BcdSetElementString(h_bootmgr, BCDE_LIBRARY_DESCRIPTION, "Windows Boot Manager");
    (void)BcdSetElementString(h_bootmgr, BCDE_LIBRARY_PREFERRED_LOCALE, "en-US");
    (void)BcdSetElementInteger(h_bootmgr, BCDE_BOOTMGR_TIMEOUT, 30u);
    (void)BcdSetElementBoolean(h_bootmgr, BCDE_BOOTMGR_DISPLAY_BOOT_MENU, 1u);
    bcd_memcpy(tools_list, g_memdiag, BCD_GUID_SIZE);
    (void)BcdSetElementObjectList(h_bootmgr, BCDE_BOOTMGR_TOOLS_DISPLAY_ORDER, tools_list, 1u);
    (void)BcdSetElementObjectList(h_bootmgr, BCDE_LIBRARY_INHERITED_OBJECTS, g_global, 1u);

    *out_store_handle = store_handle;
    return STATUS_SUCCESS;
}
