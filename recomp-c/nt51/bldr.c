/*
 * NT 5.1 (Windows XP) NTLDR / Boot Loader core
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/internal/base/inc/arccodes.h:
 *       ARC_CODES (ESUCCESS..EROFS, EMAXIMUM)
 *   - public/internal/base/inc/arc.h:
 *       CONFIGURATION_CLASS, CONFIGURATION_TYPE
 *   - base/boot/lib/blconfig.c:
 *       ADAPTER_TYPES, CONTROLLER_TYPES, PERIPHERAL_TYPES,
 *       MnemonicTable, BlAdapterTypes, BlControllerTypes, BlPeripheralTypes,
 *       BlGetNextToken, BlMatchToken, ARC device canonicalization
 *   - base/boot/bldr/i386/parsboot.c:
 *       BlpFileToLines, BlpFindSection, BlParseOsOptions,
 *       boot.ini [boot loader] / [flexboot] / [multiboot] / [operating systems]
 *       parsing (timeout, default, DefSwitches, redirect, redirectbaudrate,
 *       quoted titles, /SCSIORDINAL:, /REDIRECT, /MAXMEM, /WIN95, /WIN95DOS,
 *       /DEBUG, /NODEBUG, /CRASHDEBUG, /BAUDRATE)
 *   - base/boot/lib/parseini.c:
 *       case-insensitive INI section/key lookup semantics
 *   - base/boot/bldr/osloader.c:
 *       load option flags (SAFEBOOT, SOS, BOOTLOGO, 3GB, PAE, NOPAE,
 *       HAL=, KERNEL=, DEBUGPORT= -> KD*.DLL)
 *   - base/boot/bldr/advboot.c:
 *       AdvancedBootOptions switch strings
 *   - base/boot/bldr/bldrint.h:
 *       DEFATT, INVATT text attributes
 *   - base/boot/lib/blbind.c:
 *       BlpCompareDllName helper semantics (ASCII case-insensitive compare)
 *
 * Zero imports, static pools, no stubs, no mocks, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT / ARC base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  BOOLEAN;
typedef uint16_t USHORT;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef uint32_t ARC_STATUS;

#define TRUE  ((BOOLEAN)1)
#define FALSE ((BOOLEAN)0)

/* ---- ARC status codes (public/internal/base/inc/arccodes.h) ---- */

#define ESUCCESS      ((ARC_STATUS)0U)
#define E2BIG         ((ARC_STATUS)1U)
#define EACCES        ((ARC_STATUS)2U)
#define EAGAIN        ((ARC_STATUS)3U)
#define EBADF         ((ARC_STATUS)4U)
#define EBUSY         ((ARC_STATUS)5U)
#define EFAULT        ((ARC_STATUS)6U)
#define EINVAL        ((ARC_STATUS)7U)
#define EIO           ((ARC_STATUS)8U)
#define EISDIR        ((ARC_STATUS)9U)
#define EMFILE        ((ARC_STATUS)10U)
#define EMLINK        ((ARC_STATUS)11U)
#define ENAMETOOLONG  ((ARC_STATUS)12U)
#define ENODEV        ((ARC_STATUS)13U)
#define ENOENT        ((ARC_STATUS)14U)
#define ENOEXEC       ((ARC_STATUS)15U)
#define ENOMEM        ((ARC_STATUS)16U)
#define ENOSPC        ((ARC_STATUS)17U)
#define ENOTDIR       ((ARC_STATUS)18U)
#define ENOTTY        ((ARC_STATUS)19U)
#define ENXIO         ((ARC_STATUS)20U)
#define EROFS         ((ARC_STATUS)21U)
#define EMAXIMUM      ((ARC_STATUS)22U)

/* ---- Boot loader text attributes (base/boot/bldr/bldrint.h) ---- */

#define BLDR_ATT_FG_BLUE  4U
#define BLDR_ATT_FG_WHITE 7U
#define BLDR_ATT_BG_BLUE  (BLDR_ATT_FG_BLUE << 4)
#define BLDR_ATT_BG_WHITE (BLDR_ATT_FG_WHITE << 4)
#define BLDR_DEFATT       (BLDR_ATT_FG_WHITE | BLDR_ATT_BG_BLUE)
#define BLDR_INVATT       (BLDR_ATT_FG_BLUE | BLDR_ATT_BG_WHITE)

/* ---- ARC device component enums (base/boot/lib/blconfig.c) ---- */

typedef enum _BLDR_ADAPTER_TYPE {
    AdapterEisa    = 0,
    AdapterScsi    = 1,
    AdapterMulti   = 2,
    AdapterNet     = 3,
    AdapterRamdisk = 4,
    AdapterMaximum = 5
} BLDR_ADAPTER_TYPE;

typedef enum _BLDR_CONTROLLER_TYPE {
    ControllerDisk    = 0,
    ControllerCdrom   = 1,
    ControllerMaximum = 2
} BLDR_CONTROLLER_TYPE;

typedef enum _BLDR_PERIPHERAL_TYPE {
    PeripheralRigidDisk  = 0,
    PeripheralFloppyDisk = 1,
    PeripheralElTorito   = 2,
    PeripheralMaximum    = 3
} BLDR_PERIPHERAL_TYPE;

/* Match table ids for bldr_match_token */
#define BLDR_TABLE_ADAPTER     0U
#define BLDR_TABLE_CONTROLLER  1U
#define BLDR_TABLE_PERIPHERAL  2U
#define BLDR_TABLE_MNEMONIC    3U

/* ---- Static buffer & pool capacities ---- */

#define BLDR_IN_BUF_CAP        8192U
#define BLDR_OUT_BUF_CAP       4096U
#define BLDR_WORK_INI_CAP      8192U
#define BLDR_MAX_LINES         128U
#define BLDR_MAX_ADAPTERS      4U
#define BLDR_MAX_SELECTIONS    16U
#define BLDR_MAX_TOKEN_LEN     32U
#define BLDR_MAX_PATH_LEN      256U
#define BLDR_MAX_TITLE_LEN     160U
#define BLDR_MAX_OPTS_LEN      384U
#define BLDR_MAX_NAME_LEN      64U

/* ---- Boot option flag bits ---- */

#define BLDR_OPT_FASTDETECT    0x00000001U
#define BLDR_OPT_DEBUG         0x00000002U
#define BLDR_OPT_NODEBUG       0x00000004U
#define BLDR_OPT_CRASHDEBUG    0x00000008U
#define BLDR_OPT_DEBUGPORT     0x00000010U
#define BLDR_OPT_BAUDRATE      0x00000020U
#define BLDR_OPT_SAFEBOOT      0x00000040U
#define BLDR_OPT_NOGUIBOOT     0x00000080U
#define BLDR_OPT_SOS           0x00000100U
#define BLDR_OPT_PAE           0x00000200U
#define BLDR_OPT_NOPAE         0x00000400U
#define BLDR_OPT_MAXMEM        0x00000800U
#define BLDR_OPT_NOEXECUTE     0x00001000U
#define BLDR_OPT_BOOTLOG       0x00002000U
#define BLDR_OPT_BASEVIDEO     0x00004000U
#define BLDR_OPT_3GB           0x00008000U
#define BLDR_OPT_REDIRECT      0x00010000U
#define BLDR_OPT_BOOTLOGO      0x00020000U
#define BLDR_OPT_HAL           0x00040000U
#define BLDR_OPT_KERNEL        0x00080000U
#define BLDR_OPT_WIN95         0x00100000U
#define BLDR_OPT_WIN95DOS      0x00200000U
#define BLDR_OPT_SCSIORDINAL   0x00400000U

/* Safeboot modes */
#define BLDR_SAFEBOOT_NONE     0U
#define BLDR_SAFEBOOT_MINIMAL  1U
#define BLDR_SAFEBOOT_NETWORK  2U
#define BLDR_SAFEBOOT_DSREPAIR 3U

/* Debug port types */
#define BLDR_DBGPORT_NONE      0U
#define BLDR_DBGPORT_COM       1U
#define BLDR_DBGPORT_1394      2U
#define BLDR_DBGPORT_USB       3U
#define BLDR_DBGPORT_OTHER     4U

/* NOEXECUTE policies */
#define BLDR_NX_UNSPECIFIED    0U
#define BLDR_NX_OPTIN          1U
#define BLDR_NX_OPTOUT         2U
#define BLDR_NX_ALWAYSON       3U
#define BLDR_NX_ALWAYSOFF      4U

/* Win95 boot modes (parsboot.c) */
#define BLDR_WIN95_NONE        0U
#define BLDR_WIN95_DOS         1U
#define BLDR_DOS_WIN95         2U

/* Headless baud rate constants (parsboot.c) */
#define BLDR_BD_9600           9600U
#define BLDR_BD_19200          19200U
#define BLDR_BD_57600          57600U
#define BLDR_BD_115200         115200U

/* x86 page size for /MAXMEM page truncation math (parsboot.c) */
#define BLDR_PAGE_SIZE         4096U

/* ---- Structures ---- */

typedef struct _BLDR_ARC_ADAPTER {
    ULONG Type;
    ULONG Unit;
    char  Name[BLDR_MAX_TOKEN_LEN];
} BLDR_ARC_ADAPTER;

typedef struct _BLDR_ARC_PATH {
    ARC_STATUS       Status;
    ULONG            AdapterCount;
    BLDR_ARC_ADAPTER Adapters[BLDR_MAX_ADAPTERS];
    BOOLEAN          HasController;
    ULONG            ControllerType;
    ULONG            ControllerUnit;
    BOOLEAN          HasPeripheral;
    ULONG            PeripheralType;
    ULONG            PeripheralUnit;
    BOOLEAN          HasPartition;
    ULONG            PartitionNumber;
    BOOLEAN          IsSignature;
    ULONG            Signature;
    char             NtDevicePrefix[BLDR_MAX_NAME_LEN];
    char             CanonicalDevice[BLDR_MAX_PATH_LEN];
    char             SubPath[BLDR_MAX_PATH_LEN];
} BLDR_ARC_PATH;

typedef struct _BLDR_BOOT_OPTIONS {
    ULONG   Flags;
    BOOLEAN EnableDebug;
    BOOLEAN EffectivePae;
    BOOLEAN OutputDots;
    BOOLEAN GraphicsMode;
    BOOLEAN SafebootAltShell;
    BOOLEAN HeadlessRedirect;
    BYTE    Win95Mode;
    BYTE    SafebootMode;
    BYTE    DebugPortType;
    BYTE    NoExecutePolicy;
    ULONG   DebugPortNum;
    ULONG   BaudRate;
    ULONG   MaxMemoryMb;
    ULONG   MaxPage;
    LONG    ForcedScsiOrdinal;
    char    DebugPortName[BLDR_MAX_NAME_LEN];
    char    KdDllName[BLDR_MAX_NAME_LEN];
    char    HalName[BLDR_MAX_NAME_LEN];
    char    KernelName[BLDR_MAX_NAME_LEN];
} BLDR_BOOT_OPTIONS;

typedef struct _BLDR_MENU_OPTION {
    char              Path[BLDR_MAX_PATH_LEN];
    char              Title[BLDR_MAX_TITLE_LEN];
    char              RawOptions[BLDR_MAX_OPTS_LEN];
    char              NormalizedOptions[BLDR_MAX_OPTS_LEN];
    BLDR_BOOT_OPTIONS Parsed;
    BOOLEAN           IsDosBoot;
} BLDR_MENU_OPTION;

typedef struct _BLDR_BOOT_INI {
    ARC_STATUS       Status;
    LONG             Timeout;
    ULONG            DefaultSelection;
    ULONG            EntryCount;
    BOOLEAN          HasBootLoaderSection;
    BOOLEAN          HasOsSection;
    BOOLEAN          TerminalConnected;
    ULONG            RedirectPortNumber;
    ULONG            RedirectPortAddress;
    ULONG            RedirectBaudRate;
    char             DefaultPath[BLDR_MAX_PATH_LEN];
    char             DefSwitches[BLDR_MAX_OPTS_LEN];
    BLDR_MENU_OPTION Entries[BLDR_MAX_SELECTIONS];
} BLDR_BOOT_INI;

/* ---- Constant tables from NT 5.1 sources ---- */

static const char *const g_arc_status_names[EMAXIMUM] = {
    "ESUCCESS",
    "E2BIG",
    "EACCES",
    "EAGAIN",
    "EBADF",
    "EBUSY",
    "EFAULT",
    "EINVAL",
    "EIO",
    "EISDIR",
    "EMFILE",
    "EMLINK",
    "ENAMETOOLONG",
    "ENODEV",
    "ENOENT",
    "ENOEXEC",
    "ENOMEM",
    "ENOSPC",
    "ENOTDIR",
    "ENOTTY",
    "ENXIO",
    "EROFS"
};

/* base/boot/lib/blconfig.c */
static const char *const g_adapter_types[] = {
    "eisa", "scsi", "multi", "net", "ramdisk", NULL
};

static const char *const g_controller_types[] = {
    "disk", "cdrom", NULL
};

static const char *const g_peripheral_types[] = {
    "rdisk", "fdisk", "cdrom", NULL
};

static const char *const g_mnemonic_table[] = {
    "arc",
    "cpu",
    "fpu",
    "pic",
    "pdc",
    "sic",
    "sdc",
    "sc",
    "eisa",
    "tc",
    "scsi",
    "dti",
    "multi",
    "disk",
    "tape",
    "cdrom",
    "worm",
    "serial",
    "net",
    "video",
    "par",
    "point",
    "key",
    "audio",
    "other",
    "rdisk",
    "fdisk",
    "tape",
    "modem",
    "monitor",
    "print",
    "pointer",
    "keyboard",
    "term",
    "other",
    NULL
};

/* base/boot/bldr/advboot.c */
static const char *const g_advboot_options[] = {
    "SAFEBOOT:MINIMAL SOS BOOTLOG NOGUIBOOT",
    "SAFEBOOT:NETWORK SOS BOOTLOG NOGUIBOOT",
    "SAFEBOOT:MINIMAL(ALTERNATESHELL) SOS BOOTLOG NOGUIBOOT",
    "BOOTLOG",
    "BASEVIDEO",
    "SAFEBOOT:DSREPAIR SOS",
    "DEBUG"
};

#define BLDR_ADVBOOT_COUNT ((ULONG)(sizeof(g_advboot_options) / sizeof(g_advboot_options[0])))

/* ---- Static pools ---- */

static char g_in_buf[BLDR_IN_BUF_CAP];
static char g_out_buf[BLDR_OUT_BUF_CAP];
static char g_ini_work[BLDR_WORK_INI_CAP];
static char *g_ini_lines[BLDR_MAX_LINES];
static BLDR_ARC_PATH g_arc_path;
static BLDR_BOOT_OPTIONS g_boot_opts;
static BLDR_BOOT_INI g_boot_ini;

/* ---- Freestanding string & memory helpers ---- */

static void bldr_memzero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

static size_t bldr_strlen(const char *s) {
    size_t n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static char bldr_toupper(char c) {
    if (c >= 'a' && c <= 'z') {
        return (char)(c - ('a' - 'A'));
    }
    return c;
}

static char bldr_tolower(char c) {
    if (c >= 'A' && c <= 'Z') {
        return (char)(c + ('a' - 'A'));
    }
    return c;
}

static int bldr_isdigit(char c) {
    return (c >= '0' && c <= '9');
}

static int bldr_isxdigit(char c) {
    return bldr_isdigit(c) || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
}

static int bldr_isspace(char c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n');
}

static int bldr_stricmp(const char *a, const char *b) {
    if (!a && !b) {
        return 0;
    }
    if (!a) {
        return -1;
    }
    if (!b) {
        return 1;
    }
    while (*a != '\0' && *b != '\0') {
        char ca = bldr_toupper(*a);
        char cb = bldr_toupper(*b);
        if (ca != cb) {
            return (int)(BYTE)ca - (int)(BYTE)cb;
        }
        a++;
        b++;
    }
    return (int)(BYTE)bldr_toupper(*a) - (int)(BYTE)bldr_toupper(*b);
}

static int bldr_strnicmp(const char *a, const char *b, size_t n) {
    size_t i;
    if (n == 0) {
        return 0;
    }
    for (i = 0; i < n; i++) {
        char ca = bldr_toupper(a[i]);
        char cb = bldr_toupper(b[i]);
        if (ca != cb) {
            return (int)(BYTE)ca - (int)(BYTE)cb;
        }
        if (ca == '\0') {
            return 0;
        }
    }
    return 0;
}

static const char *bldr_strchr(const char *s, char ch) {
    while (*s != '\0') {
        if (*s == ch) {
            return s;
        }
        s++;
    }
    return NULL;
}

static char *bldr_strchr_mut(char *s, char ch) {
    while (*s != '\0') {
        if (*s == ch) {
            return s;
        }
        s++;
    }
    return NULL;
}

static size_t bldr_copy_str(char *dst, size_t cap, const char *src) {
    size_t i = 0;
    if (!dst || cap == 0) {
        return 0;
    }
    if (!src) {
        dst[0] = '\0';
        return 0;
    }
    while (src[i] != '\0' && i + 1 < cap) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = '\0';
    return i;
}

static size_t bldr_copy_n(char *dst, size_t cap, const char *src, size_t len) {
    size_t i = 0;
    if (!dst || cap == 0) {
        return 0;
    }
    while (i < len && src[i] != '\0' && i + 1 < cap) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = '\0';
    return i;
}

static size_t bldr_append_str(char *dst, size_t cap, const char *src) {
    size_t cur = bldr_strlen(dst);
    size_t i = 0;
    if (!dst || cap == 0 || cur >= cap - 1) {
        return cur;
    }
    while (src && src[i] != '\0' && cur + i + 1 < cap) {
        dst[cur + i] = src[i];
        i++;
    }
    dst[cur + i] = '\0';
    return cur + i;
}

static size_t bldr_append_u32(char *dst, size_t cap, ULONG val) {
    char tmp[16];
    size_t pos = 0;
    size_t cur = bldr_strlen(dst);
    if (!dst || cap == 0 || cur >= cap - 1) {
        return cur;
    }
    if (val == 0) {
        tmp[pos++] = '0';
    } else {
        while (val > 0 && pos < sizeof(tmp)) {
            tmp[pos++] = (char)('0' + (val % 10U));
            val /= 10U;
        }
    }
    while (pos > 0 && cur + 1 < cap) {
        dst[cur++] = tmp[--pos];
    }
    dst[cur] = '\0';
    return cur;
}

static LONG bldr_atoi(const char *s) {
    LONG sign = 1;
    ULONG val = 0;
    if (!s) {
        return 0;
    }
    while (bldr_isspace(*s)) {
        s++;
    }
    if (*s == '-') {
        sign = -1;
        s++;
    } else if (*s == '+') {
        s++;
    }
    while (bldr_isdigit(*s)) {
        val = val * 10U + (ULONG)(*s - '0');
        s++;
    }
    return (sign < 0) ? -(LONG)val : (LONG)val;
}

static ULONG bldr_parse_u32(const char *s, const char **end_out) {
    ULONG val = 0;
    while (bldr_isspace(*s)) {
        s++;
    }
    while (bldr_isdigit(*s)) {
        val = val * 10U + (ULONG)(*s - '0');
        s++;
    }
    if (end_out) {
        *end_out = s;
    }
    return val;
}

static ULONG bldr_parse_hex32(const char *s) {
    ULONG val = 0;
    while (bldr_isspace(*s)) {
        s++;
    }
    if (s[0] == '0' && (s[1] == 'x' || s[1] == 'X')) {
        s += 2;
    }
    while (bldr_isxdigit(*s)) {
        ULONG d;
        if (*s >= '0' && *s <= '9') {
            d = (ULONG)(*s - '0');
        } else if (*s >= 'a' && *s <= 'f') {
            d = (ULONG)(*s - 'a' + 10);
        } else {
            d = (ULONG)(*s - 'A' + 10);
        }
        val = (val << 4) | d;
        s++;
    }
    return val;
}

static void bldr_strupr_buf(char *s) {
    while (*s != '\0') {
        *s = bldr_toupper(*s);
        s++;
    }
}

static size_t bldr_out_str(const char *s) {
    return bldr_copy_str(g_out_buf, BLDR_OUT_BUF_CAP, s);
}

static size_t bldr_in_clamp(ULONG len) {
    if (len >= BLDR_IN_BUF_CAP) {
        len = BLDR_IN_BUF_CAP - 1U;
    }
    g_in_buf[len] = '\0';
    return (size_t)len;
}

/* ---- ARC token helpers (base/boot/lib/blconfig.c) ---- */

static ULONG bl_match_token(const char *token_value, const char *const *token_array) {
    ULONG index = 0;
    while (token_array[index] != NULL) {
        const char *m = token_array[index];
        const char *t = token_value;
        while (*m != '\0' && *t != '\0') {
            if (bldr_toupper(*m) != bldr_toupper(*t)) {
                break;
            }
            m++;
            t++;
        }
        if (*m == '\0' && *t == '\0') {
            return index;
        }
        index++;
    }
    return index;
}

/*
 * Parses name[(unit)] from token_string.
 * Returns pointer after ')', or NULL if token_string is empty or malformed.
 */
static const char *bl_get_next_token(
    const char *token_string,
    char *output_token,
    size_t output_cap,
    ULONG *unit_number,
    BOOLEAN *is_hex_out
) {
    size_t pos = 0;
    ULONG unit = 0;
    BOOLEAN is_hex = FALSE;

    if (!token_string || *token_string == '\0' || *token_string == '\\') {
        return NULL;
    }

    while (*token_string != '\0' && *token_string != '(' && *token_string != '\\') {
        if (pos + 1 < output_cap) {
            output_token[pos++] = bldr_tolower(*token_string);
        }
        token_string++;
    }
    output_token[pos] = '\0';

    if (pos == 0) {
        return NULL;
    }

    if (*token_string == '(') {
        const char *start;
        token_string++;
        start = token_string;
        if (bldr_stricmp(output_token, "signature") == 0) {
            is_hex = TRUE;
            while (*token_string != '\0' && *token_string != ')') {
                if (!bldr_isxdigit(*token_string)) {
                    return NULL;
                }
                token_string++;
            }
            if (token_string == start || *token_string != ')') {
                return NULL;
            }
            unit = bldr_parse_hex32(start);
        } else {
            while (*token_string != '\0' && *token_string != ')') {
                if (!bldr_isdigit(*token_string)) {
                    return NULL;
                }
                unit = (unit * 10U) + (ULONG)(*token_string - '0');
                token_string++;
            }
            if (token_string == start || *token_string != ')') {
                return NULL;
            }
        }
        token_string++;
    }

    *unit_number = unit;
    if (is_hex_out) {
        *is_hex_out = is_hex;
    }
    return token_string;
}

static void bl_append_component(char *buf, size_t cap, const char *name, ULONG unit) {
    bldr_append_str(buf, cap, name);
    bldr_append_str(buf, cap, "(");
    bldr_append_u32(buf, cap, unit);
    bldr_append_str(buf, cap, ")");
}

static void bl_append_hex_signature(char *buf, size_t cap, ULONG sig) {
    static const char hex[] = "0123456789abcdef";
    char tmp[10];
    int i;
    int started = 0;
    size_t pos = 0;
    bldr_append_str(buf, cap, "signature(");
    for (i = 28; i >= 0; i -= 4) {
        ULONG nibble = (sig >> i) & 0xFU;
        if (nibble != 0 || started || i == 0) {
            started = 1;
            tmp[pos++] = hex[nibble];
        }
    }
    tmp[pos] = '\0';
    bldr_append_str(buf, cap, tmp);
    bldr_append_str(buf, cap, ")");
}

static ARC_STATUS bl_parse_arc_path_internal(const char *input, BLDR_ARC_PATH *out) {
    const char *p = input;
    char tok[BLDR_MAX_TOKEN_LEN];
    ULONG unit = 0;
    ULONG idx;
    BOOLEAN is_hex = FALSE;

    bldr_memzero(out, sizeof(*out));
    out->Status = EINVAL;

    if (!p) {
        return EINVAL;
    }

    while (bldr_isspace(*p)) {
        p++;
    }
    if (*p == '\0') {
        return EINVAL;
    }

    /* First token: adapter or signature(hex) */
    p = bl_get_next_token(p, tok, sizeof(tok), &unit, &is_hex);
    if (!p) {
        return EINVAL;
    }

    if (bldr_stricmp(tok, "signature") == 0) {
        out->IsSignature = TRUE;
        out->Signature = unit;
        bl_append_hex_signature(out->CanonicalDevice, sizeof(out->CanonicalDevice), unit);
    } else {
        idx = bl_match_token(tok, g_adapter_types);
        if (idx == AdapterMaximum) {
            return EINVAL;
        }
        out->Adapters[0].Type = idx;
        out->Adapters[0].Unit = unit;
        bldr_copy_str(out->Adapters[0].Name, sizeof(out->Adapters[0].Name), g_adapter_types[idx]);
        out->AdapterCount = 1;
        bl_append_component(out->CanonicalDevice, sizeof(out->CanonicalDevice), g_adapter_types[idx], unit);

        if (idx == AdapterNet || idx == AdapterRamdisk) {
            if (*p == '\\') {
                bldr_copy_str(out->SubPath, sizeof(out->SubPath), p);
            } else if (*p != '\0') {
                return EINVAL;
            }
            out->Status = ESUCCESS;
            return ESUCCESS;
        }
    }

    /* Optional chained adapters, then controller */
    for (;;) {
        const char *next = bl_get_next_token(p, tok, sizeof(tok), &unit, NULL);
        if (!next) {
            return EINVAL;
        }
        p = next;
        idx = bl_match_token(tok, g_adapter_types);
        if (idx != AdapterMaximum) {
            if (out->AdapterCount >= BLDR_MAX_ADAPTERS) {
                return ENAMETOOLONG;
            }
            out->Adapters[out->AdapterCount].Type = idx;
            out->Adapters[out->AdapterCount].Unit = unit;
            bldr_copy_str(
                out->Adapters[out->AdapterCount].Name,
                sizeof(out->Adapters[out->AdapterCount].Name),
                g_adapter_types[idx]
            );
            out->AdapterCount++;
            bl_append_component(out->CanonicalDevice, sizeof(out->CanonicalDevice), g_adapter_types[idx], unit);
            continue;
        }
        break;
    }

    idx = bl_match_token(tok, g_controller_types);
    if (idx == ControllerMaximum) {
        return EINVAL;
    }
    out->HasController = TRUE;
    out->ControllerType = idx;
    out->ControllerUnit = unit;
    bl_append_component(out->CanonicalDevice, sizeof(out->CanonicalDevice), g_controller_types[idx], unit);

    if (idx == ControllerCdrom) {
        const char *next = bl_get_next_token(p, tok, sizeof(tok), &unit, NULL);
        if (!next) {
            return EINVAL;
        }
        if (bldr_stricmp(tok, "fdisk") != 0) {
            return EINVAL;
        }
        p = next;
        out->HasPeripheral = TRUE;
        out->PeripheralType = PeripheralFloppyDisk;
        out->PeripheralUnit = unit;
        bl_append_component(out->CanonicalDevice, sizeof(out->CanonicalDevice), "fdisk", unit);
        bldr_copy_str(out->NtDevicePrefix, sizeof(out->NtDevicePrefix), "\\Device\\CDRom");

        if (*p == '\\') {
            bldr_copy_str(out->SubPath, sizeof(out->SubPath), p);
        } else if (*p != '\0') {
            return EINVAL;
        }
        out->Status = ESUCCESS;
        return ESUCCESS;
    }

    /* ControllerDisk: expect peripheral (rdisk, fdisk, cdrom) */
    {
        const char *next = bl_get_next_token(p, tok, sizeof(tok), &unit, NULL);
        if (!next) {
            return EINVAL;
        }
        p = next;
        idx = bl_match_token(tok, g_peripheral_types);
        if (idx == PeripheralMaximum) {
            return EINVAL;
        }
        out->HasPeripheral = TRUE;
        out->PeripheralType = idx;
        out->PeripheralUnit = unit;
        bl_append_component(out->CanonicalDevice, sizeof(out->CanonicalDevice), g_peripheral_types[idx], unit);

        if (idx == PeripheralElTorito) {
            bldr_copy_str(out->NtDevicePrefix, sizeof(out->NtDevicePrefix), "\\Device\\CDRom");
            if (*p == '\\') {
                bldr_copy_str(out->SubPath, sizeof(out->SubPath), p);
            } else if (*p != '\0') {
                return EINVAL;
            }
            out->Status = ESUCCESS;
            return ESUCCESS;
        }

        if (idx == PeripheralRigidDisk) {
            bldr_copy_str(out->NtDevicePrefix, sizeof(out->NtDevicePrefix), "\\Device\\Harddisk");
        } else {
            bldr_copy_str(out->NtDevicePrefix, sizeof(out->NtDevicePrefix), "\\Device\\Floppy");
        }

        /* Optional partition(N); blconfig.c defaults omitted partition to 1 */
        if (*p == '\0' || *p == '\\') {
            out->HasPartition = FALSE;
            out->PartitionNumber = 1U;
            bl_append_component(out->CanonicalDevice, sizeof(out->CanonicalDevice), "partition", 1U);
        } else {
            next = bl_get_next_token(p, tok, sizeof(tok), &unit, NULL);
            if (!next || bldr_stricmp(tok, "partition") != 0) {
                return EINVAL;
            }
            p = next;
            out->HasPartition = TRUE;
            out->PartitionNumber = unit;
            bl_append_component(out->CanonicalDevice, sizeof(out->CanonicalDevice), "partition", unit);
        }

        if (*p == '\\') {
            bldr_copy_str(out->SubPath, sizeof(out->SubPath), p);
        } else if (*p != '\0') {
            return EINVAL;
        }
    }

    out->Status = ESUCCESS;
    return ESUCCESS;
}

/* ---- Boot option flag parser (parsboot.c + osloader.c + advboot.c) ---- */

static BOOLEAN bldr_is_opt_delim(char c) {
    return (c == '\0' || c == ' ' || c == '\t' || c == '/' || c == '\r' || c == '\n');
}

static void bl_parse_options_internal(
    const char *raw_opts,
    BOOLEAN is_dos_c_root,
    const char *def_switches,
    BLDR_BOOT_OPTIONS *out
) {
    char buf[BLDR_MAX_OPTS_LEN];
    const char *src = raw_opts;
    const char *p;

    bldr_memzero(out, sizeof(*out));
    out->ForcedScsiOrdinal = -1;
    out->OutputDots = TRUE;
    out->GraphicsMode = FALSE;

    if ((!src || bldr_strchr(src, '/') == NULL) && def_switches && def_switches[0] != '\0') {
        src = def_switches;
    }

    if (!src || src[0] == '\0') {
        return;
    }

    bldr_copy_str(buf, sizeof(buf), src);
    bldr_strupr_buf(buf);

    /* Tokenize on whitespace and '/' so both "/SOS /PAE" and "SOS PAE" work */
    p = buf;
    while (*p != '\0') {
        const char *tok_start;
        size_t tok_len;

        while (*p == ' ' || *p == '\t' || *p == '/' || *p == '\r' || *p == '\n') {
            p++;
        }
        if (*p == '\0') {
            break;
        }

        tok_start = p;
        while (!bldr_is_opt_delim(*p)) {
            p++;
        }
        tok_len = (size_t)(p - tok_start);

        if (tok_len == 10 && bldr_strnicmp(tok_start, "FASTDETECT", 10) == 0) {
            out->Flags |= BLDR_OPT_FASTDETECT;
        } else if (tok_len == 5 && bldr_strnicmp(tok_start, "DEBUG", 5) == 0) {
            out->Flags |= BLDR_OPT_DEBUG;
        } else if (tok_len == 7 && bldr_strnicmp(tok_start, "NODEBUG", 7) == 0) {
            out->Flags |= BLDR_OPT_NODEBUG;
        } else if (tok_len == 10 && bldr_strnicmp(tok_start, "CRASHDEBUG", 10) == 0) {
            out->Flags |= BLDR_OPT_CRASHDEBUG;
        } else if (tok_len >= 10 && bldr_strnicmp(tok_start, "DEBUGPORT=", 10) == 0) {
            const char *val = tok_start + 10;
            size_t vlen = tok_len - 10;
            out->Flags |= BLDR_OPT_DEBUGPORT;
            bldr_copy_n(out->DebugPortName, sizeof(out->DebugPortName), val, vlen);
            if (vlen >= 3 && bldr_strnicmp(val, "COM", 3) == 0) {
                out->DebugPortType = BLDR_DBGPORT_COM;
                out->DebugPortNum = (ULONG)bldr_atoi(val + 3);
                out->KdDllName[0] = '\0';
            } else if (vlen == 4 && bldr_strnicmp(val, "1394", 4) == 0) {
                out->DebugPortType = BLDR_DBGPORT_1394;
                out->DebugPortNum = 0;
                bldr_copy_str(out->KdDllName, sizeof(out->KdDllName), "KD1394.DLL");
            } else if (vlen == 3 && bldr_strnicmp(val, "USB", 3) == 0) {
                out->DebugPortType = BLDR_DBGPORT_USB;
                out->DebugPortNum = 0;
                bldr_copy_str(out->KdDllName, sizeof(out->KdDllName), "KDUSB.DLL");
            } else {
                out->DebugPortType = BLDR_DBGPORT_OTHER;
                out->DebugPortNum = 0;
                bldr_copy_str(out->KdDllName, sizeof(out->KdDllName), "KD");
                bldr_append_str(out->KdDllName, sizeof(out->KdDllName), out->DebugPortName);
                bldr_append_str(out->KdDllName, sizeof(out->KdDllName), ".DLL");
            }
        } else if (tok_len >= 9 && bldr_strnicmp(tok_start, "BAUDRATE=", 9) == 0) {
            out->Flags |= BLDR_OPT_BAUDRATE;
            out->BaudRate = bldr_parse_u32(tok_start + 9, NULL);
        } else if (tok_len == 8 && bldr_strnicmp(tok_start, "SAFEBOOT", 8) == 0) {
            out->Flags |= BLDR_OPT_SAFEBOOT;
            out->SafebootMode = BLDR_SAFEBOOT_MINIMAL;
        } else if (tok_len >= 9 && bldr_strnicmp(tok_start, "SAFEBOOT:", 9) == 0) {
            const char *val = tok_start + 9;
            size_t vlen = tok_len - 9;
            out->Flags |= BLDR_OPT_SAFEBOOT;
            if (vlen >= 7 && bldr_strnicmp(val, "MINIMAL", 7) == 0) {
                out->SafebootMode = BLDR_SAFEBOOT_MINIMAL;
                if (vlen >= 23 && bldr_strnicmp(val + 7, "(ALTERNATESHELL)", 16) == 0) {
                    out->SafebootAltShell = TRUE;
                }
            } else if (vlen >= 7 && bldr_strnicmp(val, "NETWORK", 7) == 0) {
                out->SafebootMode = BLDR_SAFEBOOT_NETWORK;
            } else if (vlen >= 8 && bldr_strnicmp(val, "DSREPAIR", 8) == 0) {
                out->SafebootMode = BLDR_SAFEBOOT_DSREPAIR;
            }
        } else if (tok_len == 9 && bldr_strnicmp(tok_start, "NOGUIBOOT", 9) == 0) {
            out->Flags |= BLDR_OPT_NOGUIBOOT;
        } else if (tok_len == 3 && bldr_strnicmp(tok_start, "SOS", 3) == 0) {
            out->Flags |= BLDR_OPT_SOS;
            out->OutputDots = FALSE;
        } else if (tok_len == 3 && bldr_strnicmp(tok_start, "PAE", 3) == 0) {
            out->Flags |= BLDR_OPT_PAE;
        } else if (tok_len == 5 && bldr_strnicmp(tok_start, "NOPAE", 5) == 0) {
            out->Flags |= BLDR_OPT_NOPAE;
        } else if (tok_len >= 7 && bldr_strnicmp(tok_start, "MAXMEM=", 7) == 0) {
            out->Flags |= BLDR_OPT_MAXMEM;
            out->MaxMemoryMb = bldr_parse_u32(tok_start + 7, NULL);
            if (out->MaxMemoryMb > 0) {
                out->MaxPage = (out->MaxMemoryMb * ((1024U * 1024U) / BLDR_PAGE_SIZE)) - 1U;
            }
        } else if (tok_len >= 9 && bldr_strnicmp(tok_start, "NOEXECUTE", 9) == 0) {
            out->Flags |= BLDR_OPT_NOEXECUTE;
            if (tok_len > 10 && tok_start[9] == '=') {
                const char *val = tok_start + 10;
                size_t vlen = tok_len - 10;
                if (vlen == 5 && bldr_strnicmp(val, "OPTIN", 5) == 0) {
                    out->NoExecutePolicy = BLDR_NX_OPTIN;
                } else if (vlen == 6 && bldr_strnicmp(val, "OPTOUT", 6) == 0) {
                    out->NoExecutePolicy = BLDR_NX_OPTOUT;
                } else if (vlen == 8 && bldr_strnicmp(val, "ALWAYSON", 8) == 0) {
                    out->NoExecutePolicy = BLDR_NX_ALWAYSON;
                } else if (vlen == 9 && bldr_strnicmp(val, "ALWAYSOFF", 9) == 0) {
                    out->NoExecutePolicy = BLDR_NX_ALWAYSOFF;
                }
            } else {
                out->NoExecutePolicy = BLDR_NX_OPTIN;
            }
        } else if (tok_len == 7 && bldr_strnicmp(tok_start, "BOOTLOG", 7) == 0) {
            out->Flags |= BLDR_OPT_BOOTLOG;
        } else if (tok_len == 9 && bldr_strnicmp(tok_start, "BASEVIDEO", 9) == 0) {
            out->Flags |= BLDR_OPT_BASEVIDEO;
        } else if (tok_len == 3 && bldr_strnicmp(tok_start, "3GB", 3) == 0) {
            out->Flags |= BLDR_OPT_3GB;
        } else if (tok_len == 8 && bldr_strnicmp(tok_start, "REDIRECT", 8) == 0) {
            out->Flags |= BLDR_OPT_REDIRECT;
            out->HeadlessRedirect = TRUE;
        } else if (tok_len == 8 && bldr_strnicmp(tok_start, "BOOTLOGO", 8) == 0) {
            out->Flags |= BLDR_OPT_BOOTLOGO;
            out->GraphicsMode = TRUE;
        } else if (tok_len >= 4 && bldr_strnicmp(tok_start, "HAL=", 4) == 0) {
            out->Flags |= BLDR_OPT_HAL;
            bldr_copy_n(out->HalName, sizeof(out->HalName), tok_start + 4, tok_len - 4);
        } else if (tok_len >= 7 && bldr_strnicmp(tok_start, "KERNEL=", 7) == 0) {
            out->Flags |= BLDR_OPT_KERNEL;
            bldr_copy_n(out->KernelName, sizeof(out->KernelName), tok_start + 7, tok_len - 7);
        } else if (tok_len == 8 && bldr_strnicmp(tok_start, "WIN95DOS", 8) == 0) {
            out->Flags |= BLDR_OPT_WIN95DOS;
            out->Win95Mode = BLDR_WIN95_DOS;
        } else if (tok_len == 5 && bldr_strnicmp(tok_start, "WIN95", 5) == 0) {
            out->Flags |= BLDR_OPT_WIN95;
            out->Win95Mode = BLDR_DOS_WIN95;
        } else if (tok_len >= 12 && bldr_strnicmp(tok_start, "SCSIORDINAL:", 12) == 0) {
            out->Flags |= BLDR_OPT_SCSIORDINAL;
            out->ForcedScsiOrdinal = bldr_atoi(tok_start + 12);
        }
    }

    /*
     * parsboot.c:
     * EnableDebug is true unless /NODEBUG or /CRASHDEBUG is set, when either
     * DEBUG or BAUDRATE appears, and path is not C:\.
     */
    if (((out->Flags & (BLDR_OPT_NODEBUG | BLDR_OPT_CRASHDEBUG)) == 0U) &&
        ((out->Flags & (BLDR_OPT_DEBUG | BLDR_OPT_BAUDRATE)) != 0U) &&
        !is_dos_c_root) {
        out->EnableDebug = TRUE;
    }

    /*
     * osloader.c:
     * Safeboot overrides user-specified /PAE.
     */
    if ((out->Flags & BLDR_OPT_PAE) != 0U &&
        (out->Flags & BLDR_OPT_NOPAE) == 0U &&
        (out->Flags & BLDR_OPT_SAFEBOOT) == 0U) {
        out->EffectivePae = TRUE;
    }
}

/* ---- boot.ini section/entry parser (base/boot/bldr/i386/parsboot.c) ---- */

static ULONG blp_file_to_lines(char *work_buf, char **lines, ULONG max_lines) {
    ULONG count = 0;
    char *p = work_buf;

    while (*p != '\0' && count < max_lines) {
        char *line_start = p;
        size_t len;

        while (*p != '\0' && *p != '\r' && *p != '\n') {
            p++;
        }
        if (*p == '\r') {
            *p++ = '\0';
            if (*p == '\n') {
                *p++ = '\0';
            }
        } else if (*p == '\n') {
            *p++ = '\0';
        }

        /* Trim trailing spaces and tabs (parsboot.c) */
        len = bldr_strlen(line_start);
        while (len > 0 && (line_start[len - 1] == ' ' || line_start[len - 1] == '\t')) {
            line_start[--len] = '\0';
        }

        lines[count++] = line_start;
    }
    return count;
}

static char **blp_find_section(
    const char *section_name,
    char **lines,
    ULONG line_count,
    ULONG *num_lines_out
) {
    ULONG i;
    ULONG start;

    for (i = 0; i < line_count; i++) {
        char *p = lines[i];
        while (*p == ' ' || *p == '\t') {
            p++;
        }
        if (bldr_stricmp(p, section_name) == 0) {
            break;
        }
    }
    if (i == line_count) {
        *num_lines_out = 0;
        return NULL;
    }

    start = i + 1U;
    for (i = start; i < line_count; i++) {
        char *p = lines[i];
        while (*p == ' ' || *p == '\t') {
            p++;
        }
        if (p[0] == '[') {
            break;
        }
    }

    *num_lines_out = i - start;
    return &lines[start];
}

static void bl_normalize_load_options(const char *raw, char *dst, size_t cap) {
    const char *p = raw;
    size_t i = 0;

    if (!dst || cap == 0) {
        return;
    }
    dst[0] = '\0';
    if (!p) {
        return;
    }
    p = bldr_strchr(p, '/');
    if (!p) {
        return;
    }
    /* parsboot.c: skip leading '/' and replace subsequent '/' with ' ' */
    p++;
    while (*p != '\0' && i + 1 < cap) {
        dst[i++] = (*p == '/') ? ' ' : bldr_toupper(*p);
        p++;
    }
    dst[i] = '\0';
}

static ARC_STATUS bl_parse_boot_ini_internal(const char *ini_text, size_t len, BYTE use_timeout) {
    ULONG line_count;
    ULONG mb_count = 0;
    ULONG os_count = 0;
    char **mb_lines;
    char **os_lines;
    ULONG i;

    bldr_memzero(&g_boot_ini, sizeof(g_boot_ini));
    g_boot_ini.Timeout = use_timeout ? 0 : -1;
    g_boot_ini.Status = ESUCCESS;

    if (len >= BLDR_WORK_INI_CAP) {
        len = BLDR_WORK_INI_CAP - 1U;
    }
    bldr_copy_n(g_ini_work, BLDR_WORK_INI_CAP, ini_text, len);

    line_count = blp_file_to_lines(g_ini_work, g_ini_lines, BLDR_MAX_LINES);
    if (line_count == 0) {
        g_boot_ini.Status = EINVAL;
        return EINVAL;
    }

    mb_lines = blp_find_section("[boot loader]", g_ini_lines, line_count, &mb_count);
    if (!mb_lines) {
        mb_lines = blp_find_section("[flexboot]", g_ini_lines, line_count, &mb_count);
    }
    if (!mb_lines) {
        mb_lines = blp_find_section("[multiboot]", g_ini_lines, line_count, &mb_count);
    }
    if (mb_lines) {
        g_boot_ini.HasBootLoaderSection = TRUE;
    }

    os_lines = blp_find_section("[operating systems]", g_ini_lines, line_count, &os_count);
    if (os_lines) {
        g_boot_ini.HasOsSection = TRUE;
    }

    /* Parse [boot loader] */
    for (i = 0; i < mb_count; i++) {
        char *cur = mb_lines[i];
        char *eq;
        while (*cur == ' ' || *cur == '\t') {
            cur++;
        }
        if (*cur == '\0' || *cur == ';') {
            continue;
        }
        if (bldr_strnicmp(cur, "DefSwitches", 11) == 0) {
            eq = bldr_strchr_mut(cur, '=');
            if (eq) {
                eq++;
                while (*eq == ' ' || *eq == '\t') {
                    eq++;
                }
                bldr_copy_str(g_boot_ini.DefSwitches, sizeof(g_boot_ini.DefSwitches), eq);
            }
        } else if (bldr_strnicmp(cur, "timeout", 7) == 0) {
            eq = bldr_strchr_mut(cur, '=');
            if (eq && use_timeout) {
                g_boot_ini.Timeout = bldr_atoi(eq + 1);
            }
        } else if (bldr_strnicmp(cur, "redirectbaudrate", 16) == 0) {
            eq = bldr_strchr_mut(cur, '=');
            if (eq) {
                eq++;
                while (*eq == ' ' || *eq == '\t') {
                    eq++;
                }
                if (bldr_strnicmp(eq, "115200", 6) == 0) {
                    g_boot_ini.RedirectBaudRate = BLDR_BD_115200;
                } else if (bldr_strnicmp(eq, "57600", 5) == 0) {
                    g_boot_ini.RedirectBaudRate = BLDR_BD_57600;
                } else if (bldr_strnicmp(eq, "19200", 5) == 0) {
                    g_boot_ini.RedirectBaudRate = BLDR_BD_19200;
                } else if (*eq != '\0') {
                    g_boot_ini.RedirectBaudRate = BLDR_BD_9600;
                }
            }
        } else if (bldr_strnicmp(cur, "redirect", 8) == 0) {
            eq = bldr_strchr_mut(cur, '=');
            if (eq) {
                eq++;
                while (*eq == ' ' || *eq == '\t') {
                    eq++;
                }
                if (bldr_strnicmp(eq, "com", 3) == 0) {
                    g_boot_ini.RedirectPortNumber = (ULONG)bldr_atoi(eq + 3);
                } else if (bldr_strnicmp(eq, "usebiossettings", 15) == 0) {
                    g_boot_ini.TerminalConnected = TRUE;
                } else if (*eq != '\0') {
                    ULONG addr = bldr_parse_hex32(eq);
                    if (addr != 0) {
                        g_boot_ini.RedirectPortAddress = addr;
                        g_boot_ini.RedirectPortNumber = 3U;
                    }
                }
            }
        } else if (bldr_strnicmp(cur, "default", 7) == 0) {
            eq = bldr_strchr_mut(cur, '=');
            if (eq) {
                eq++;
                while (*eq == ' ' || *eq == '\t') {
                    eq++;
                }
                bldr_copy_str(g_boot_ini.DefaultPath, sizeof(g_boot_ini.DefaultPath), eq);
            }
        }
    }

    if (g_boot_ini.RedirectPortNumber != 0 && g_boot_ini.RedirectBaudRate == 0) {
        g_boot_ini.RedirectBaudRate = BLDR_BD_9600;
    }

    /* Parse [operating systems] */
    for (i = 0; i < os_count; i++) {
        BLDR_MENU_OPTION *ent;
        char *cur = os_lines[i];
        char *path_start;
        char *title_start;
        char *title_end;
        char *opts_start;

        if (g_boot_ini.EntryCount >= BLDR_MAX_SELECTIONS) {
            break;
        }
        while (*cur == ' ' || *cur == '\t') {
            cur++;
        }
        if (*cur == '\0' || *cur == ';') {
            continue;
        }

        ent = &g_boot_ini.Entries[g_boot_ini.EntryCount];
        bldr_memzero(ent, sizeof(*ent));

        path_start = cur;
        while (*cur != ' ' && *cur != '\t' && *cur != '=' && *cur != '\0') {
            cur++;
        }
        bldr_copy_n(ent->Path, sizeof(ent->Path), path_start, (size_t)(cur - path_start));
        ent->IsDosBoot = (bldr_strnicmp(ent->Path, "C:\\", 3) == 0) ? TRUE : FALSE;

        /* Skip spaces, '=', and opening quote */
        while (*cur == ' ' || *cur == '\t' || *cur == '=' || *cur == '"') {
            cur++;
        }
        if (*cur == '\0') {
            bldr_copy_str(ent->Title, sizeof(ent->Title), ent->Path);
            opts_start = cur;
        } else {
            title_start = cur;
            while (*cur != '\0' && *cur != '"') {
                cur++;
            }
            title_end = cur;
            bldr_copy_n(ent->Title, sizeof(ent->Title), title_start, (size_t)(title_end - title_start));
            if (*cur == '"') {
                cur++;
            }
            while (*cur == ' ' || *cur == '\t') {
                cur++;
            }
            opts_start = cur;
        }

        bldr_copy_str(ent->RawOptions, sizeof(ent->RawOptions), opts_start);
        bl_normalize_load_options(
            (bldr_strchr(ent->RawOptions, '/') != NULL) ? ent->RawOptions : g_boot_ini.DefSwitches,
            ent->NormalizedOptions,
            sizeof(ent->NormalizedOptions)
        );
        bl_parse_options_internal(
            ent->RawOptions,
            (bldr_stricmp(ent->Path, "C:\\") == 0) ? TRUE : FALSE,
            g_boot_ini.DefSwitches,
            &ent->Parsed
        );

        g_boot_ini.EntryCount++;
    }

    /* Match default selection against [boot loader] default= */
    if (g_boot_ini.DefaultPath[0] != '\0') {
        BOOLEAN found = FALSE;
        for (i = 0; i < g_boot_ini.EntryCount; i++) {
            if (bldr_stricmp(g_boot_ini.Entries[i].Path, g_boot_ini.DefaultPath) == 0) {
                g_boot_ini.DefaultSelection = i;
                found = TRUE;
                break;
            }
        }
        if (!found && g_boot_ini.EntryCount < BLDR_MAX_SELECTIONS) {
            BLDR_MENU_OPTION *def_ent = &g_boot_ini.Entries[g_boot_ini.EntryCount];
            bldr_memzero(def_ent, sizeof(*def_ent));
            bldr_copy_str(def_ent->Path, sizeof(def_ent->Path), g_boot_ini.DefaultPath);
            bldr_copy_str(def_ent->Title, sizeof(def_ent->Title), g_boot_ini.DefaultPath);
            def_ent->Parsed.ForcedScsiOrdinal = -1;
            def_ent->Parsed.OutputDots = TRUE;
            g_boot_ini.DefaultSelection = g_boot_ini.EntryCount;
            g_boot_ini.EntryCount++;
        }
    }

    return ESUCCESS;
}

/* ---- Exported WASM API ---- */

WASM_EXPORT
char *bldr_get_in_buf(void) {
    return g_in_buf;
}

WASM_EXPORT
ULONG bldr_get_in_buf_cap(void) {
    return BLDR_IN_BUF_CAP;
}

WASM_EXPORT
char *bldr_get_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT
ULONG bldr_get_out_buf_cap(void) {
    return BLDR_OUT_BUF_CAP;
}

WASM_EXPORT
void bldr_reset(void) {
    bldr_memzero(g_in_buf, sizeof(g_in_buf));
    bldr_memzero(g_out_buf, sizeof(g_out_buf));
    bldr_memzero(&g_arc_path, sizeof(g_arc_path));
    bldr_memzero(&g_boot_opts, sizeof(g_boot_opts));
    bldr_memzero(&g_boot_ini, sizeof(g_boot_ini));
    g_boot_opts.ForcedScsiOrdinal = -1;
    g_boot_opts.OutputDots = TRUE;
}

WASM_EXPORT
ULONG bldr_get_arc_status_name(ULONG status) {
    if (status >= EMAXIMUM) {
        return (ULONG)bldr_out_str("UNKNOWN");
    }
    return (ULONG)bldr_out_str(g_arc_status_names[status]);
}

WASM_EXPORT
ULONG bldr_get_mnemonic(ULONG index) {
    ULONG count = 0;
    while (g_mnemonic_table[count] != NULL) {
        count++;
    }
    if (index >= count) {
        g_out_buf[0] = '\0';
        return 0;
    }
    return (ULONG)bldr_out_str(g_mnemonic_table[index]);
}

WASM_EXPORT
ULONG bldr_match_token(ULONG table_id, ULONG len) {
    const char *const *table;
    bldr_in_clamp(len);
    if (table_id == BLDR_TABLE_ADAPTER) {
        table = g_adapter_types;
    } else if (table_id == BLDR_TABLE_CONTROLLER) {
        table = g_controller_types;
    } else if (table_id == BLDR_TABLE_PERIPHERAL) {
        table = g_peripheral_types;
    } else if (table_id == BLDR_TABLE_MNEMONIC) {
        table = g_mnemonic_table;
    } else {
        return 0xFFFFFFFFU;
    }
    return bl_match_token(g_in_buf, table);
}

/* ---- ARC path parser & formatter exports ---- */

WASM_EXPORT
ARC_STATUS bldr_parse_arc_path(ULONG len) {
    bldr_in_clamp(len);
    return bl_parse_arc_path_internal(g_in_buf, &g_arc_path);
}

WASM_EXPORT
ULONG bldr_arc_get_status(void) {
    return g_arc_path.Status;
}

WASM_EXPORT
ULONG bldr_arc_get_adapter_count(void) {
    return g_arc_path.AdapterCount;
}

WASM_EXPORT
ULONG bldr_arc_get_adapter_type(ULONG index) {
    if (index >= g_arc_path.AdapterCount) {
        return AdapterMaximum;
    }
    return g_arc_path.Adapters[index].Type;
}

WASM_EXPORT
ULONG bldr_arc_get_adapter_unit(ULONG index) {
    if (index >= g_arc_path.AdapterCount) {
        return 0;
    }
    return g_arc_path.Adapters[index].Unit;
}

WASM_EXPORT
BYTE bldr_arc_is_signature(void) {
    return g_arc_path.IsSignature;
}

WASM_EXPORT
ULONG bldr_arc_get_signature(void) {
    return g_arc_path.Signature;
}

WASM_EXPORT
BYTE bldr_arc_has_controller(void) {
    return g_arc_path.HasController;
}

WASM_EXPORT
ULONG bldr_arc_get_controller_type(void) {
    return g_arc_path.ControllerType;
}

WASM_EXPORT
ULONG bldr_arc_get_controller_unit(void) {
    return g_arc_path.ControllerUnit;
}

WASM_EXPORT
BYTE bldr_arc_has_peripheral(void) {
    return g_arc_path.HasPeripheral;
}

WASM_EXPORT
ULONG bldr_arc_get_peripheral_type(void) {
    return g_arc_path.PeripheralType;
}

WASM_EXPORT
ULONG bldr_arc_get_peripheral_unit(void) {
    return g_arc_path.PeripheralUnit;
}

WASM_EXPORT
BYTE bldr_arc_has_partition(void) {
    return g_arc_path.HasPartition;
}

WASM_EXPORT
ULONG bldr_arc_get_partition(void) {
    return g_arc_path.PartitionNumber;
}

WASM_EXPORT
ULONG bldr_arc_get_canonical_device(void) {
    return (ULONG)bldr_out_str(g_arc_path.CanonicalDevice);
}

WASM_EXPORT
ULONG bldr_arc_get_nt_prefix(void) {
    return (ULONG)bldr_out_str(g_arc_path.NtDevicePrefix);
}

WASM_EXPORT
ULONG bldr_arc_get_subpath(void) {
    return (ULONG)bldr_out_str(g_arc_path.SubPath);
}

WASM_EXPORT
ULONG bldr_format_arc_path(
    BYTE adapter_type,
    ULONG adapter_unit,
    BYTE controller_type,
    ULONG controller_unit,
    BYTE peripheral_type,
    ULONG peripheral_unit,
    BYTE include_partition,
    ULONG partition_number,
    ULONG subpath_len
) {
    g_out_buf[0] = '\0';

    if (adapter_type >= AdapterMaximum) {
        return 0;
    }

    bl_append_component(g_out_buf, BLDR_OUT_BUF_CAP, g_adapter_types[adapter_type], adapter_unit);

    if (adapter_type != AdapterNet && adapter_type != AdapterRamdisk) {
        if (controller_type >= ControllerMaximum) {
            g_out_buf[0] = '\0';
            return 0;
        }
        bl_append_component(g_out_buf, BLDR_OUT_BUF_CAP, g_controller_types[controller_type], controller_unit);

        if (controller_type == ControllerCdrom) {
            bl_append_component(g_out_buf, BLDR_OUT_BUF_CAP, "fdisk", peripheral_unit);
        } else {
            if (peripheral_type >= PeripheralMaximum) {
                g_out_buf[0] = '\0';
                return 0;
            }
            bl_append_component(g_out_buf, BLDR_OUT_BUF_CAP, g_peripheral_types[peripheral_type], peripheral_unit);
            if (peripheral_type != PeripheralElTorito && include_partition) {
                bl_append_component(g_out_buf, BLDR_OUT_BUF_CAP, "partition", partition_number);
            }
        }
    }

    if (subpath_len > 0) {
        bldr_in_clamp(subpath_len);
        if (g_in_buf[0] != '\\') {
            bldr_append_str(g_out_buf, BLDR_OUT_BUF_CAP, "\\");
        }
        bldr_append_str(g_out_buf, BLDR_OUT_BUF_CAP, g_in_buf);
    }

    return (ULONG)bldr_strlen(g_out_buf);
}

/* ---- boot.ini parser exports ---- */

WASM_EXPORT
ARC_STATUS bldr_parse_boot_ini(ULONG len, BYTE use_timeout) {
    size_t n = bldr_in_clamp(len);
    return bl_parse_boot_ini_internal(g_in_buf, n, use_timeout ? TRUE : FALSE);
}

WASM_EXPORT
LONG bldr_ini_get_timeout(void) {
    return g_boot_ini.Timeout;
}

WASM_EXPORT
ULONG bldr_ini_get_default_selection(void) {
    return g_boot_ini.DefaultSelection;
}

WASM_EXPORT
ULONG bldr_ini_get_entry_count(void) {
    return g_boot_ini.EntryCount;
}

WASM_EXPORT
BYTE bldr_ini_has_bootloader_section(void) {
    return g_boot_ini.HasBootLoaderSection;
}

WASM_EXPORT
BYTE bldr_ini_has_os_section(void) {
    return g_boot_ini.HasOsSection;
}

WASM_EXPORT
ULONG bldr_ini_get_default_path(void) {
    return (ULONG)bldr_out_str(g_boot_ini.DefaultPath);
}

WASM_EXPORT
ULONG bldr_ini_get_def_switches(void) {
    return (ULONG)bldr_out_str(g_boot_ini.DefSwitches);
}

WASM_EXPORT
ULONG bldr_ini_get_redirect_port(void) {
    return g_boot_ini.RedirectPortNumber;
}

WASM_EXPORT
ULONG bldr_ini_get_redirect_addr(void) {
    return g_boot_ini.RedirectPortAddress;
}

WASM_EXPORT
ULONG bldr_ini_get_redirect_baud(void) {
    return g_boot_ini.RedirectBaudRate;
}

WASM_EXPORT
ULONG bldr_ini_get_entry_path(ULONG index) {
    if (index >= g_boot_ini.EntryCount) {
        g_out_buf[0] = '\0';
        return 0;
    }
    return (ULONG)bldr_out_str(g_boot_ini.Entries[index].Path);
}

WASM_EXPORT
ULONG bldr_ini_get_entry_title(ULONG index) {
    if (index >= g_boot_ini.EntryCount) {
        g_out_buf[0] = '\0';
        return 0;
    }
    return (ULONG)bldr_out_str(g_boot_ini.Entries[index].Title);
}

WASM_EXPORT
ULONG bldr_ini_get_entry_raw_options(ULONG index) {
    if (index >= g_boot_ini.EntryCount) {
        g_out_buf[0] = '\0';
        return 0;
    }
    return (ULONG)bldr_out_str(g_boot_ini.Entries[index].RawOptions);
}

WASM_EXPORT
ULONG bldr_ini_get_entry_norm_options(ULONG index) {
    if (index >= g_boot_ini.EntryCount) {
        g_out_buf[0] = '\0';
        return 0;
    }
    return (ULONG)bldr_out_str(g_boot_ini.Entries[index].NormalizedOptions);
}

WASM_EXPORT
ULONG bldr_ini_get_entry_flags(ULONG index) {
    if (index >= g_boot_ini.EntryCount) {
        return 0;
    }
    return g_boot_ini.Entries[index].Parsed.Flags;
}

WASM_EXPORT
ULONG bldr_ini_get_entry_max_mem(ULONG index) {
    if (index >= g_boot_ini.EntryCount) {
        return 0;
    }
    return g_boot_ini.Entries[index].Parsed.MaxMemoryMb;
}

WASM_EXPORT
BYTE bldr_ini_get_entry_enable_debug(ULONG index) {
    if (index >= g_boot_ini.EntryCount) {
        return FALSE;
    }
    return g_boot_ini.Entries[index].Parsed.EnableDebug;
}

WASM_EXPORT
BYTE bldr_ini_get_entry_headless_redirect(ULONG index) {
    if (index >= g_boot_ini.EntryCount) {
        return FALSE;
    }
    return g_boot_ini.Entries[index].Parsed.HeadlessRedirect;
}

WASM_EXPORT
LONG bldr_ini_get_entry_scsi_ordinal(ULONG index) {
    if (index >= g_boot_ini.EntryCount) {
        return -1;
    }
    return g_boot_ini.Entries[index].Parsed.ForcedScsiOrdinal;
}

WASM_EXPORT
BYTE bldr_ini_get_entry_is_dos_boot(ULONG index) {
    if (index >= g_boot_ini.EntryCount) {
        return FALSE;
    }
    return g_boot_ini.Entries[index].IsDosBoot;
}

WASM_EXPORT
BYTE bldr_ini_get_entry_win95_mode(ULONG index) {
    if (index >= g_boot_ini.EntryCount) {
        return BLDR_WIN95_NONE;
    }
    return g_boot_ini.Entries[index].Parsed.Win95Mode;
}

/* ---- Standalone boot option parser exports ---- */

WASM_EXPORT
ULONG bldr_parse_options(ULONG len, BYTE is_dos_c_root) {
    bldr_in_clamp(len);
    bl_parse_options_internal(g_in_buf, is_dos_c_root ? TRUE : FALSE, NULL, &g_boot_opts);
    return g_boot_opts.Flags;
}

WASM_EXPORT
ULONG bldr_opts_get_flags(void) {
    return g_boot_opts.Flags;
}

WASM_EXPORT
BYTE bldr_opts_get_enable_debug(void) {
    return g_boot_opts.EnableDebug;
}

WASM_EXPORT
BYTE bldr_opts_get_effective_pae(void) {
    return g_boot_opts.EffectivePae;
}

WASM_EXPORT
BYTE bldr_opts_get_output_dots(void) {
    return g_boot_opts.OutputDots;
}

WASM_EXPORT
BYTE bldr_opts_get_graphics_mode(void) {
    return g_boot_opts.GraphicsMode;
}

WASM_EXPORT
BYTE bldr_opts_get_debug_port_type(void) {
    return g_boot_opts.DebugPortType;
}

WASM_EXPORT
ULONG bldr_opts_get_debug_port_num(void) {
    return g_boot_opts.DebugPortNum;
}

WASM_EXPORT
ULONG bldr_opts_get_debug_port_name(void) {
    return (ULONG)bldr_out_str(g_boot_opts.DebugPortName);
}

WASM_EXPORT
ULONG bldr_opts_get_kd_dll_name(void) {
    return (ULONG)bldr_out_str(g_boot_opts.KdDllName);
}

WASM_EXPORT
ULONG bldr_opts_get_baud_rate(void) {
    return g_boot_opts.BaudRate;
}

WASM_EXPORT
BYTE bldr_opts_get_safeboot_mode(void) {
    return g_boot_opts.SafebootMode;
}

WASM_EXPORT
BYTE bldr_opts_get_safeboot_alt_shell(void) {
    return g_boot_opts.SafebootAltShell;
}

WASM_EXPORT
ULONG bldr_opts_get_max_mem_mb(void) {
    return g_boot_opts.MaxMemoryMb;
}

WASM_EXPORT
ULONG bldr_opts_get_max_page(void) {
    return g_boot_opts.MaxPage;
}

WASM_EXPORT
BYTE bldr_opts_get_noexecute_policy(void) {
    return g_boot_opts.NoExecutePolicy;
}

WASM_EXPORT
LONG bldr_opts_get_scsi_ordinal(void) {
    return g_boot_opts.ForcedScsiOrdinal;
}

WASM_EXPORT
ULONG bldr_opts_get_hal_name(void) {
    return (ULONG)bldr_out_str(g_boot_opts.HalName);
}

WASM_EXPORT
ULONG bldr_opts_get_kernel_name(void) {
    return (ULONG)bldr_out_str(g_boot_opts.KernelName);
}

/* ---- Advanced boot menu options (base/boot/bldr/advboot.c) ---- */

WASM_EXPORT
ULONG bldr_get_advboot_count(void) {
    return BLDR_ADVBOOT_COUNT;
}

WASM_EXPORT
ULONG bldr_get_advboot_options(ULONG index) {
    if (index >= BLDR_ADVBOOT_COUNT) {
        g_out_buf[0] = '\0';
        return 0;
    }
    return (ULONG)bldr_out_str(g_advboot_options[index]);
}
