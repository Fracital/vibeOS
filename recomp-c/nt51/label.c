/*
 * Standalone freestanding C -> WASM port of NT 5.1 label.exe command-line
 * parser, FAT/NTFS volume label validator, NTSTATUS mapper, and volume
 * serial formatter.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/label/label.cxx      (MaxLabelLength, main, GetLabelInput, SetLabel)
 *   base/fs/fastfat/volinfo.c          (FatSetFsLabelInfo: 11-char FAT label rules)
 *   base/fs/utils/untfs/src/ntfssa.cxx (NTFS_SA::IsValidLabel)
 *   base/ntos/fsrtl/fsrtlpc.c          (LocalLegalAnsiCharacterArray / FSRTL_FAT_LEGAL)
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* label.cxx: CONST MaxLabelLength = 1024; */
#define LABEL_MAX_LABEL_LEN         1024u
/* fastfat/volinfo.c: UnicodeString.Length > 11*sizeof(WCHAR) */
#define LABEL_FAT_MAX_LEN           11u
/* NTFS volume label maximum length in characters */
#define LABEL_NTFS_MAX_LEN          32u

#define LABEL_DRIVE_CAP             260u
#define LABEL_OUTPUT_CAP            256u
#define LABEL_INVALID_CAP           128u

/* Filesystem selector for label_validate_for_fs */
#define LABEL_FS_FAT                0u
#define LABEL_FS_NTFS               1u

/* Parsed command-line flags */
#define LABEL_FLAG_HELP             0x00000001u /* /? */
#define LABEL_FLAG_MP               0x00000002u /* /MP */
#define LABEL_FLAG_HAS_DRIVE        0x00000004u
#define LABEL_FLAG_HAS_LABEL        0x00000008u
#define LABEL_FLAG_IS_GUID_VOL      0x00000010u
#define LABEL_FLAG_DEFAULT_DRIVE    0x00000020u
#define LABEL_FLAG_MOUNT_DOT        0x00000040u /* /MP fallback to "." */

/* Status codes returned by parse and validate routines */
#define LABEL_OK                    0u
#define LABEL_ERR_INVALID_PARAM     1u
#define LABEL_ERR_INVALID_DRIVE     2u
#define LABEL_ERR_NO_MOUNT_POINT    3u
#define LABEL_ERR_TOO_LONG          4u
#define LABEL_ERR_ILLEGAL_CHAR      5u
#define LABEL_ERR_EMPTY             6u
#define LABEL_ERR_UNKNOWN_FS        7u

/* NTSTATUS values handled in SetLabel (base/fs/utils/label/label.cxx) */
#define NTSTATUS_SUCCESS                0x00000000u
#define NTSTATUS_INVALID_DEVICE_REQUEST 0xC0000010u
#define NTSTATUS_ACCESS_DENIED          0xC0000022u
#define NTSTATUS_DISK_FULL              0xC000007Fu
#define NTSTATUS_INVALID_VOLUME_LABEL   0xC0000086u
#define NTSTATUS_MEDIA_WRITE_PROTECTED  0xC00000A2u
#define NTSTATUS_NOT_SUPPORTED          0xC00000BBu
#define NTSTATUS_CANNOT_MAKE            0xC00002EAu
#define NTSTATUS_REQUEST_ABORTED        0xC0000120u

/* Message IDs matching MSG_* cases in label.cxx */
#define LABEL_MSG_OK                    0u
#define LABEL_MSG_INCOMPATIBLE_PARAMS   1u
#define LABEL_MSG_DASD_ACCESS_DENIED    2u
#define LABEL_MSG_INVALID_LABEL         3u
#define LABEL_MSG_NOT_SUPPORTED         4u
#define LABEL_MSG_INSUFFICIENT_SPACE    5u
#define LABEL_MSG_WRITE_PROTECTED_MEDIA 6u
#define LABEL_MSG_ROOT_DIR_FULL         7u
#define LABEL_MSG_CHANGE_CANCEL         8u
#define LABEL_MSG_INVALID_PARAMETER     9u
#define LABEL_MSG_INVALID_DRIVE_SPEC    10u
#define LABEL_MSG_NO_MOUNT_POINT_GUID   11u
#define LABEL_MSG_DELETE_LABEL          12u

/* Delete-confirmation action codes (label.cxx:651-667) */
#define LABEL_ACTION_SET                0u
#define LABEL_ACTION_PROMPT_DELETE      1u
#define LABEL_ACTION_DELETE             2u
#define LABEL_ACTION_CANCEL             3u
#define LABEL_ACTION_NOOP               4u

/* FsRtl character class bits from base/ntos/fsrtl/fsrtlpc.c */
#define FSRTL_FAT_LEGAL             0x01u
#define FSRTL_HPFS_LEGAL            0x02u
#define FSRTL_NTFS_LEGAL            0x04u
#define FSRTL_WILD_CHARACTER        0x08u
#define FSRTL_OLE_LEGAL             0x10u

#define _F_ FSRTL_FAT_LEGAL
#define _H_ FSRTL_HPFS_LEGAL
#define _N_ FSRTL_NTFS_LEGAL
#define _W_ FSRTL_WILD_CHARACTER
#define _O_ FSRTL_OLE_LEGAL

/* Exact 128-entry LocalLegalAnsiCharacterArray from base/ntos/fsrtl/fsrtlpc.c */
static const uint8_t g_fsrtl_legal_ansi[128] = {
    0,                     /* 0x00 ^@ */
    _O_,                   /* 0x01 ^A */
    _O_,                   /* 0x02 ^B */
    _O_,                   /* 0x03 ^C */
    _O_,                   /* 0x04 ^D */
    _O_,                   /* 0x05 ^E */
    _O_,                   /* 0x06 ^F */
    _O_,                   /* 0x07 ^G */
    _O_,                   /* 0x08 ^H */
    _O_,                   /* 0x09 ^I */
    _O_,                   /* 0x0A ^J */
    _O_,                   /* 0x0B ^K */
    _O_,                   /* 0x0C ^L */
    _O_,                   /* 0x0D ^M */
    _O_,                   /* 0x0E ^N */
    _O_,                   /* 0x0F ^O */
    _O_,                   /* 0x10 ^P */
    _O_,                   /* 0x11 ^Q */
    _O_,                   /* 0x12 ^R */
    _O_,                   /* 0x13 ^S */
    _O_,                   /* 0x14 ^T */
    _O_,                   /* 0x15 ^U */
    _O_,                   /* 0x16 ^V */
    _O_,                   /* 0x17 ^W */
    _O_,                   /* 0x18 ^X */
    _O_,                   /* 0x19 ^Y */
    _O_,                   /* 0x1A ^Z */
    _O_,                   /* 0x1B ESC */
    _O_,                   /* 0x1C FS */
    _O_,                   /* 0x1D GS */
    _O_,                   /* 0x1E RS */
    _O_,                   /* 0x1F US */
    _F_|_H_|_N_|_O_,       /* 0x20 space */
    _F_|_H_|_N_,           /* 0x21 ! */
    _W_|_O_,               /* 0x22 " */
    _F_|_H_|_N_|_O_,       /* 0x23 # */
    _F_|_H_|_N_|_O_,       /* 0x24 $ */
    _F_|_H_|_N_|_O_,       /* 0x25 % */
    _F_|_H_|_N_|_O_,       /* 0x26 & */
    _F_|_H_|_N_|_O_,       /* 0x27 ' */
    _F_|_H_|_N_|_O_,       /* 0x28 ( */
    _F_|_H_|_N_|_O_,       /* 0x29 ) */
    _W_|_O_,               /* 0x2A * */
    _H_|_N_|_O_,           /* 0x2B + */
    _H_|_N_|_O_,           /* 0x2C , */
    _F_|_H_|_N_|_O_,       /* 0x2D - */
    _F_|_H_|_N_,           /* 0x2E . (rejected for FAT labels by volinfo.c) */
    0,                     /* 0x2F / */
    _F_|_H_|_N_|_O_,       /* 0x30 0 */
    _F_|_H_|_N_|_O_,       /* 0x31 1 */
    _F_|_H_|_N_|_O_,       /* 0x32 2 */
    _F_|_H_|_N_|_O_,       /* 0x33 3 */
    _F_|_H_|_N_|_O_,       /* 0x34 4 */
    _F_|_H_|_N_|_O_,       /* 0x35 5 */
    _F_|_H_|_N_|_O_,       /* 0x36 6 */
    _F_|_H_|_N_|_O_,       /* 0x37 7 */
    _F_|_H_|_N_|_O_,       /* 0x38 8 */
    _F_|_H_|_N_|_O_,       /* 0x39 9 */
    _N_,                   /* 0x3A : */
    _H_|_N_|_O_,           /* 0x3B ; */
    _W_|_O_,               /* 0x3C < */
    _H_|_N_|_O_,           /* 0x3D = */
    _W_|_O_,               /* 0x3E > */
    _W_|_O_,               /* 0x3F ? */
    _F_|_H_|_N_|_O_,       /* 0x40 @ */
    _F_|_H_|_N_|_O_,       /* 0x41 A */
    _F_|_H_|_N_|_O_,       /* 0x42 B */
    _F_|_H_|_N_|_O_,       /* 0x43 C */
    _F_|_H_|_N_|_O_,       /* 0x44 D */
    _F_|_H_|_N_|_O_,       /* 0x45 E */
    _F_|_H_|_N_|_O_,       /* 0x46 F */
    _F_|_H_|_N_|_O_,       /* 0x47 G */
    _F_|_H_|_N_|_O_,       /* 0x48 H */
    _F_|_H_|_N_|_O_,       /* 0x49 I */
    _F_|_H_|_N_|_O_,       /* 0x4A J */
    _F_|_H_|_N_|_O_,       /* 0x4B K */
    _F_|_H_|_N_|_O_,       /* 0x4C L */
    _F_|_H_|_N_|_O_,       /* 0x4D M */
    _F_|_H_|_N_|_O_,       /* 0x4E N */
    _F_|_H_|_N_|_O_,       /* 0x4F O */
    _F_|_H_|_N_|_O_,       /* 0x50 P */
    _F_|_H_|_N_|_O_,       /* 0x51 Q */
    _F_|_H_|_N_|_O_,       /* 0x52 R */
    _F_|_H_|_N_|_O_,       /* 0x53 S */
    _F_|_H_|_N_|_O_,       /* 0x54 T */
    _F_|_H_|_N_|_O_,       /* 0x55 U */
    _F_|_H_|_N_|_O_,       /* 0x56 V */
    _F_|_H_|_N_|_O_,       /* 0x57 W */
    _F_|_H_|_N_|_O_,       /* 0x58 X */
    _F_|_H_|_N_|_O_,       /* 0x59 Y */
    _F_|_H_|_N_|_O_,       /* 0x5A Z */
    _H_|_N_|_O_,           /* 0x5B [ */
    0,                     /* 0x5C backslash */
    _H_|_N_|_O_,           /* 0x5D ] */
    _F_|_H_|_N_|_O_,       /* 0x5E ^ */
    _F_|_H_|_N_|_O_,       /* 0x5F _ */
    _F_|_H_|_N_|_O_,       /* 0x60 ` */
    _F_|_H_|_N_|_O_,       /* 0x61 a */
    _F_|_H_|_N_|_O_,       /* 0x62 b */
    _F_|_H_|_N_|_O_,       /* 0x63 c */
    _F_|_H_|_N_|_O_,       /* 0x64 d */
    _F_|_H_|_N_|_O_,       /* 0x65 e */
    _F_|_H_|_N_|_O_,       /* 0x66 f */
    _F_|_H_|_N_|_O_,       /* 0x67 g */
    _F_|_H_|_N_|_O_,       /* 0x68 h */
    _F_|_H_|_N_|_O_,       /* 0x69 i */
    _F_|_H_|_N_|_O_,       /* 0x6A j */
    _F_|_H_|_N_|_O_,       /* 0x6B k */
    _F_|_H_|_N_|_O_,       /* 0x6C l */
    _F_|_H_|_N_|_O_,       /* 0x6D m */
    _F_|_H_|_N_|_O_,       /* 0x6E n */
    _F_|_H_|_N_|_O_,       /* 0x6F o */
    _F_|_H_|_N_|_O_,       /* 0x70 p */
    _F_|_H_|_N_|_O_,       /* 0x71 q */
    _F_|_H_|_N_|_O_,       /* 0x72 r */
    _F_|_H_|_N_|_O_,       /* 0x73 s */
    _F_|_H_|_N_|_O_,       /* 0x74 t */
    _F_|_H_|_N_|_O_,       /* 0x75 u */
    _F_|_H_|_N_|_O_,       /* 0x76 v */
    _F_|_H_|_N_|_O_,       /* 0x77 w */
    _F_|_H_|_N_|_O_,       /* 0x78 x */
    _F_|_H_|_N_|_O_,       /* 0x79 y */
    _F_|_H_|_N_|_O_,       /* 0x7A z */
    _F_|_H_|_N_|_O_,       /* 0x7B { */
    _O_,                   /* 0x7C | */
    _F_|_H_|_N_|_O_,       /* 0x7D } */
    _F_|_H_|_N_|_O_,       /* 0x7E ~ */
    _F_|_H_|_N_|_O_        /* 0x7F DEL */
};

#undef _F_
#undef _H_
#undef _N_
#undef _W_
#undef _O_

static const uint8_t g_hex_upper[16] = {
    '0','1','2','3','4','5','6','7',
    '8','9','A','B','C','D','E','F'
};

/* Static buffers keep usage off the 64 KiB wasm stack. */
static uint8_t g_input_buf[LABEL_MAX_LABEL_LEN];
static uint8_t g_drive_buf[LABEL_DRIVE_CAP];
static uint8_t g_label_buf[LABEL_MAX_LABEL_LEN];
static uint8_t g_normalized_buf[LABEL_MAX_LABEL_LEN];
static uint8_t g_output_buf[LABEL_OUTPUT_CAP];
static uint8_t g_invalid_arg_buf[LABEL_INVALID_CAP];

static uint32_t g_flags;
static uint32_t g_last_status;
static uint32_t g_drive_len;
static uint32_t g_label_len;
static uint32_t g_normalized_len;
static uint32_t g_output_len;
static uint32_t g_invalid_arg_len;
static uint32_t g_last_error_pos;
static uint32_t g_last_error_char;

/* Cumulative statistics */
static uint32_t g_stat_parsed;
static uint32_t g_stat_help;
static uint32_t g_stat_mp;
static uint32_t g_stat_valid_fat;
static uint32_t g_stat_invalid_fat;
static uint32_t g_stat_valid_ntfs;
static uint32_t g_stat_invalid_ntfs;
static uint32_t g_stat_trimmed_spaces;
static uint32_t g_stat_illegal_chars;
static uint32_t g_stat_too_long;

/* Manual byte loops prevent llvm from emitting memcpy/memset imports. */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint8_t to_upper_ascii(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t is_alpha_ascii(uint8_t c) {
    uint8_t u = to_upper_ascii(c);
    return (u >= (uint8_t)'A' && u <= (uint8_t)'Z') ? 1u : 0u;
}

static uint32_t is_hex_digit(uint8_t c) {
    return ((c >= (uint8_t)'0' && c <= (uint8_t)'9') ||
            (c >= (uint8_t)'a' && c <= (uint8_t)'f') ||
            (c >= (uint8_t)'A' && c <= (uint8_t)'F')) ? 1u : 0u;
}

static uint32_t starts_with_ci(const uint8_t *buf, uint32_t pos, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (pos + i >= len) {
            return 0u;
        }
        if (to_upper_ascii(buf[pos + i]) != to_upper_ascii((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return 1u;
}

/*
 * Check whether buf[pos..len) starts with a GUID volume name:
 *   \\?\Volume{xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}
 * followed optionally by a trailing backslash.
 * Returns the length of the GUID volume name prefix (48 or 49), or 0.
 */
static uint32_t match_guid_vol_name(const uint8_t *buf, uint32_t pos, uint32_t len) {
    uint32_t i;
    uint32_t avail = (pos < len) ? (len - pos) : 0u;
    /* "\\?\Volume{" (11) + 36 GUID chars + "}" (1) = 48 */
    if (avail < 48u) {
        return 0u;
    }
    if (!starts_with_ci(buf, pos, len, "\\\\?\\Volume{")) {
        return 0u;
    }
    for (i = 0u; i < 36u; i++) {
        uint8_t c = buf[pos + 11u + i];
        if (i == 8u || i == 13u || i == 18u || i == 23u) {
            if (c != (uint8_t)'-') {
                return 0u;
            }
        } else {
            if (!is_hex_digit(c)) {
                return 0u;
            }
        }
    }
    if (buf[pos + 47u] != (uint8_t)'}') {
        return 0u;
    }
    if (avail >= 49u && buf[pos + 48u] == (uint8_t)'\\') {
        return 49u;
    }
    return 48u;
}

static void append_byte(uint8_t c) {
    if (g_output_len < LABEL_OUTPUT_CAP) {
        g_output_buf[g_output_len++] = c;
    }
}

static void append_cstr(const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0') {
        append_byte((uint8_t)s[i]);
        i++;
    }
}

static void append_bytes(const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        append_byte(src[i]);
    }
}

static void append_hex16(uint32_t val) {
    append_byte(g_hex_upper[(val >> 12) & 0xFu]);
    append_byte(g_hex_upper[(val >> 8) & 0xFu]);
    append_byte(g_hex_upper[(val >> 4) & 0xFu]);
    append_byte(g_hex_upper[val & 0xFu]);
}

static void clear_parse_outputs(void) {
    g_flags = 0u;
    g_last_status = LABEL_OK;
    g_drive_len = 0u;
    g_label_len = 0u;
    g_normalized_len = 0u;
    g_output_len = 0u;
    g_invalid_arg_len = 0u;
    g_last_error_pos = 0u;
    g_last_error_char = 0u;
    g_drive_buf[0] = 0u;
    g_label_buf[0] = 0u;
    g_normalized_buf[0] = 0u;
    g_output_buf[0] = 0u;
    g_invalid_arg_buf[0] = 0u;
}

static void set_invalid_arg(const uint8_t *src, uint32_t start, uint32_t end) {
    uint32_t n = (end > start) ? (end - start) : 0u;
    if (n >= LABEL_INVALID_CAP) {
        n = LABEL_INVALID_CAP - 1u;
    }
    copy_bytes(g_invalid_arg_buf, src + start, n);
    g_invalid_arg_buf[n] = 0u;
    g_invalid_arg_len = n;
}

static void set_drive_slice(const uint8_t *src, uint32_t start, uint32_t len) {
    if (len >= LABEL_DRIVE_CAP) {
        len = LABEL_DRIVE_CAP - 1u;
    }
    copy_bytes(g_drive_buf, src + start, len);
    g_drive_buf[len] = 0u;
    g_drive_len = len;
}

static void set_label_slice(const uint8_t *src, uint32_t start, uint32_t len) {
    if (len >= LABEL_MAX_LABEL_LEN) {
        len = LABEL_MAX_LABEL_LEN - 1u;
    }
    copy_bytes(g_label_buf, src + start, len);
    g_label_buf[len] = 0u;
    g_label_len = len;
}

WASM_EXPORT void label_reset(void) {
    zero_bytes(g_input_buf, LABEL_MAX_LABEL_LEN);
    zero_bytes(g_drive_buf, LABEL_DRIVE_CAP);
    zero_bytes(g_label_buf, LABEL_MAX_LABEL_LEN);
    zero_bytes(g_normalized_buf, LABEL_MAX_LABEL_LEN);
    zero_bytes(g_output_buf, LABEL_OUTPUT_CAP);
    zero_bytes(g_invalid_arg_buf, LABEL_INVALID_CAP);
    clear_parse_outputs();
    g_stat_parsed = 0u;
    g_stat_help = 0u;
    g_stat_mp = 0u;
    g_stat_valid_fat = 0u;
    g_stat_invalid_fat = 0u;
    g_stat_valid_ntfs = 0u;
    g_stat_invalid_ntfs = 0u;
    g_stat_trimmed_spaces = 0u;
    g_stat_illegal_chars = 0u;
    g_stat_too_long = 0u;
}

WASM_EXPORT uint32_t label_get_input_ptr(void) {
    return (uint32_t)(unsigned long)g_input_buf;
}

WASM_EXPORT uint32_t label_get_input_cap(void) {
    return LABEL_MAX_LABEL_LEN;
}

WASM_EXPORT uint32_t label_get_drive_ptr(void) {
    return (uint32_t)(unsigned long)g_drive_buf;
}

WASM_EXPORT uint32_t label_get_drive_len(void) {
    return g_drive_len;
}

WASM_EXPORT uint32_t label_get_label_ptr(void) {
    return (uint32_t)(unsigned long)g_label_buf;
}

WASM_EXPORT uint32_t label_get_label_len(void) {
    return g_label_len;
}

WASM_EXPORT uint32_t label_get_normalized_ptr(void) {
    return (uint32_t)(unsigned long)g_normalized_buf;
}

WASM_EXPORT uint32_t label_get_normalized_len(void) {
    return g_normalized_len;
}

WASM_EXPORT uint32_t label_get_output_ptr(void) {
    return (uint32_t)(unsigned long)g_output_buf;
}

WASM_EXPORT uint32_t label_get_output_len(void) {
    return g_output_len;
}

WASM_EXPORT uint32_t label_get_invalid_arg_ptr(void) {
    return (uint32_t)(unsigned long)g_invalid_arg_buf;
}

WASM_EXPORT uint32_t label_get_invalid_arg_len(void) {
    return g_invalid_arg_len;
}

WASM_EXPORT uint32_t label_get_flags(void) {
    return g_flags;
}

WASM_EXPORT uint32_t label_get_last_status(void) {
    return g_last_status;
}

WASM_EXPORT uint32_t label_get_last_error_pos(void) {
    return g_last_error_pos;
}

WASM_EXPORT uint32_t label_get_last_error_char(void) {
    return g_last_error_char;
}

/*
 * Check if g_input_buf[0..len) is a GUID volume name.
 * Returns 1 if valid, 0 otherwise.
 */
WASM_EXPORT uint32_t label_is_guid_vol_name(uint32_t len) {
    uint32_t matched;
    if (len > LABEL_MAX_LABEL_LEN) {
        len = LABEL_MAX_LABEL_LEN;
    }
    matched = match_guid_vol_name(g_input_buf, 0u, len);
    return (matched != 0u && matched == len) ? 1u : 0u;
}

/*
 * Parse command-line arguments in g_input_buf[0..len) following
 * main() in base/fs/utils/label/label.cxx:472-648:
 *   LABEL [drive:][label]
 *   LABEL [/MP] [volume] [label]
 *   LABEL /?
 */
WASM_EXPORT uint32_t label_parse_cmdline(uint32_t len) {
    uint32_t pos = 0u;
    uint32_t tok_start;
    uint32_t tok_end;
    uint32_t guid_len;
    uint32_t rest_len;

    if (len > LABEL_MAX_LABEL_LEN) {
        len = LABEL_MAX_LABEL_LEN;
    }

    clear_parse_outputs();
    g_stat_parsed++;

    /* Trim trailing CR/LF/spaces for clean parsing. */
    while (len > 0u && (g_input_buf[len - 1u] == (uint8_t)'\r' ||
                        g_input_buf[len - 1u] == (uint8_t)'\n')) {
        len--;
    }

    /* Consume leading switches (/? and /MP, case-insensitive). */
    while (pos < len) {
        while (pos < len && is_space(g_input_buf[pos])) {
            pos++;
        }
        if (pos >= len) {
            break;
        }
        if (g_input_buf[pos] != (uint8_t)'/') {
            break;
        }
        tok_start = pos;
        tok_end = pos;
        while (tok_end < len && !is_space(g_input_buf[tok_end])) {
            tok_end++;
        }
        if (tok_end - tok_start == 2u && g_input_buf[tok_start + 1u] == (uint8_t)'?') {
            g_flags |= LABEL_FLAG_HELP;
            g_stat_help++;
            g_last_status = LABEL_OK;
            return LABEL_OK;
        }
        if (tok_end - tok_start == 3u &&
            to_upper_ascii(g_input_buf[tok_start + 1u]) == (uint8_t)'M' &&
            to_upper_ascii(g_input_buf[tok_start + 2u]) == (uint8_t)'P') {
            g_flags |= LABEL_FLAG_MP;
            g_stat_mp++;
            pos = tok_end;
            continue;
        }
        set_invalid_arg(g_input_buf, tok_start, tok_end);
        g_last_status = LABEL_ERR_INVALID_PARAM;
        return LABEL_ERR_INVALID_PARAM;
    }

    /* Skip spaces before positional rest-of-line argument. */
    while (pos < len && is_space(g_input_buf[pos])) {
        pos++;
    }

    /* No positional argument left. */
    if (pos >= len) {
        if ((g_flags & LABEL_FLAG_MP) != 0u) {
            g_drive_buf[0] = (uint8_t)'.';
            g_drive_buf[1] = 0u;
            g_drive_len = 1u;
            g_flags |= LABEL_FLAG_MOUNT_DOT;
        } else {
            g_flags |= LABEL_FLAG_DEFAULT_DRIVE;
        }
        g_last_status = LABEL_OK;
        return LABEL_OK;
    }

    rest_len = len - pos;
    guid_len = match_guid_vol_name(g_input_buf, pos, len);

    if ((g_flags & LABEL_FLAG_MP) != 0u) {
        /* /MP mode: drive_string[1] == ':' or IsGuidVolName() splits on first space. */
        if (rest_len >= 2u && g_input_buf[pos + 1u] == (uint8_t)':') {
            if (!is_alpha_ascii(g_input_buf[pos])) {
                set_invalid_arg(g_input_buf, pos, pos + 2u);
                g_last_status = LABEL_ERR_INVALID_DRIVE;
                return LABEL_ERR_INVALID_DRIVE;
            }
            tok_end = pos;
            while (tok_end < len && g_input_buf[tok_end] != (uint8_t)' ') {
                tok_end++;
            }
            set_drive_slice(g_input_buf, pos, tok_end - pos);
            /* Uppercase drive letter when it is a plain X: spec. */
            if (g_drive_len == 2u && g_drive_buf[1] == (uint8_t)':') {
                g_drive_buf[0] = to_upper_ascii(g_drive_buf[0]);
            }
            g_flags |= LABEL_FLAG_HAS_DRIVE;
            if (tok_end < len) {
                while (tok_end < len && g_input_buf[tok_end] == (uint8_t)' ') {
                    tok_end++;
                }
                if (tok_end < len) {
                    set_label_slice(g_input_buf, tok_end, len - tok_end);
                    g_flags |= LABEL_FLAG_HAS_LABEL;
                }
            }
        } else if (guid_len != 0u) {
            uint32_t after = pos + guid_len;
            set_drive_slice(g_input_buf, pos, guid_len);
            g_flags |= LABEL_FLAG_HAS_DRIVE | LABEL_FLAG_IS_GUID_VOL;
            if (after < len) {
                if (g_input_buf[after] != (uint8_t)' ') {
                    set_invalid_arg(g_input_buf, pos, len);
                    g_last_status = LABEL_ERR_INVALID_DRIVE;
                    return LABEL_ERR_INVALID_DRIVE;
                }
                while (after < len && g_input_buf[after] == (uint8_t)' ') {
                    after++;
                }
                if (after < len) {
                    set_label_slice(g_input_buf, after, len - after);
                    g_flags |= LABEL_FLAG_HAS_LABEL;
                }
            }
        } else {
            /* No drive or GUID: label applies to mount point ".". */
            set_label_slice(g_input_buf, pos, rest_len);
            g_drive_buf[0] = (uint8_t)'.';
            g_drive_buf[1] = 0u;
            g_drive_len = 1u;
            g_flags |= LABEL_FLAG_HAS_LABEL | LABEL_FLAG_MOUNT_DOT;
        }
        g_last_status = LABEL_OK;
        return LABEL_OK;
    }

    /* Standard mode: label [<driveletter>:][...label...] or GUID volume name. */
    if (rest_len >= 2u && g_input_buf[pos + 1u] == (uint8_t)':') {
        if (!is_alpha_ascii(g_input_buf[pos])) {
            set_invalid_arg(g_input_buf, pos, pos + 2u);
            g_last_status = LABEL_ERR_INVALID_DRIVE;
            return LABEL_ERR_INVALID_DRIVE;
        }
        g_drive_buf[0] = to_upper_ascii(g_input_buf[pos]);
        g_drive_buf[1] = (uint8_t)':';
        g_drive_buf[2] = 0u;
        g_drive_len = 2u;
        g_flags |= LABEL_FLAG_HAS_DRIVE;

        pos += 2u;
        /* label.cxx: while (label_string.QueryChAt(0) == ' ') DeleteChAt(0); */
        while (pos < len && g_input_buf[pos] == (uint8_t)' ') {
            pos++;
        }
        if (pos < len) {
            set_label_slice(g_input_buf, pos, len - pos);
            g_flags |= LABEL_FLAG_HAS_LABEL;
        }
    } else if (guid_len != 0u) {
        uint32_t after = pos + guid_len;
        set_drive_slice(g_input_buf, pos, guid_len);
        g_flags |= LABEL_FLAG_HAS_DRIVE | LABEL_FLAG_IS_GUID_VOL;
        if (after < len) {
            if (g_input_buf[after] != (uint8_t)' ') {
                set_invalid_arg(g_input_buf, pos, len);
                g_last_status = LABEL_ERR_INVALID_DRIVE;
                return LABEL_ERR_INVALID_DRIVE;
            }
            while (after < len && g_input_buf[after] == (uint8_t)' ') {
                after++;
            }
            if (after < len) {
                set_label_slice(g_input_buf, after, len - after);
                g_flags |= LABEL_FLAG_HAS_LABEL;
            }
        }
    } else {
        /* label.cxx: treat rest of line as label for current DOS drive. */
        set_label_slice(g_input_buf, pos, rest_len);
        g_flags |= LABEL_FLAG_HAS_LABEL | LABEL_FLAG_DEFAULT_DRIVE;
    }

    g_last_status = LABEL_OK;
    return LABEL_OK;
}

/*
 * Check FAT volume label character legality per fastfat/volinfo.c:
 *   !FsRtlIsAnsiCharacterLegalFat(c, FALSE) || (c == '.')
 * Characters >= 0x80 are permitted as extended OEM characters.
 */
WASM_EXPORT uint32_t label_is_char_legal_fat(uint8_t ch) {
    if (ch == (uint8_t)'.') {
        return 0u;
    }
    if (ch < 128u) {
        return ((g_fsrtl_legal_ansi[ch] & FSRTL_FAT_LEGAL) != 0u) ? 1u : 0u;
    }
    return 1u;
}

/*
 * Check NTFS volume label character legality per NTFS_SA::IsValidLabel
 * (base/fs/utils/untfs/src/ntfssa.cxx:1373-1416):
 *   Rejects ch < 32 and * ? / \ | < > "
 */
WASM_EXPORT uint32_t label_is_char_legal_ntfs(uint8_t ch) {
    if (ch < 32u) {
        return 0u;
    }
    if (ch == (uint8_t)'*' || ch == (uint8_t)'?' || ch == (uint8_t)'/' ||
        ch == (uint8_t)'\\' || ch == (uint8_t)'|' || ch == (uint8_t)'<' ||
        ch == (uint8_t)'>' || ch == (uint8_t)'"') {
        return 0u;
    }
    return 1u;
}

/*
 * Validate FAT/FAT32 volume label in g_input_buf[0..len).
 * Matches FatSetFsLabelInfo (base/fs/fastfat/volinfo.c:1010-1080):
 *   - max 11 characters
 *   - each character must be FAT-legal and not '.'
 *   - ASCII letters are upcased
 *   - trailing spaces are stripped into g_normalized_buf
 */
WASM_EXPORT uint32_t label_validate_fat(uint32_t len) {
    uint32_t i;
    uint32_t out_len;

    if (len > LABEL_MAX_LABEL_LEN) {
        len = LABEL_MAX_LABEL_LEN;
    }

    g_normalized_len = 0u;
    g_normalized_buf[0] = 0u;
    g_last_error_pos = 0u;
    g_last_error_char = 0u;

    if (len > LABEL_FAT_MAX_LEN) {
        g_stat_invalid_fat++;
        g_stat_too_long++;
        g_last_error_pos = LABEL_FAT_MAX_LEN;
        g_last_error_char = g_input_buf[LABEL_FAT_MAX_LEN];
        g_last_status = LABEL_ERR_TOO_LONG;
        return LABEL_ERR_TOO_LONG;
    }

    for (i = 0u; i < len; i++) {
        uint8_t c = g_input_buf[i];
        if (!label_is_char_legal_fat(c)) {
            g_stat_invalid_fat++;
            g_stat_illegal_chars++;
            g_last_error_pos = i;
            g_last_error_char = c;
            g_last_status = LABEL_ERR_ILLEGAL_CHAR;
            return LABEL_ERR_ILLEGAL_CHAR;
        }
        g_normalized_buf[i] = to_upper_ascii(c);
    }

    out_len = len;
    while (out_len > 0u && g_normalized_buf[out_len - 1u] == (uint8_t)' ') {
        out_len--;
        g_stat_trimmed_spaces++;
    }
    g_normalized_buf[out_len] = 0u;
    g_normalized_len = out_len;

    g_stat_valid_fat++;
    g_last_status = LABEL_OK;
    return LABEL_OK;
}

/*
 * Validate NTFS volume label in g_input_buf[0..len).
 * Matches NTFS_SA::IsValidLabel (base/fs/utils/untfs/src/ntfssa.cxx:1373-1416)
 * with the 32-character NTFS volume label limit.
 */
WASM_EXPORT uint32_t label_validate_ntfs(uint32_t len) {
    uint32_t i;

    if (len > LABEL_MAX_LABEL_LEN) {
        len = LABEL_MAX_LABEL_LEN;
    }

    g_normalized_len = 0u;
    g_normalized_buf[0] = 0u;
    g_last_error_pos = 0u;
    g_last_error_char = 0u;

    if (len > LABEL_NTFS_MAX_LEN) {
        g_stat_invalid_ntfs++;
        g_stat_too_long++;
        g_last_error_pos = LABEL_NTFS_MAX_LEN;
        g_last_error_char = g_input_buf[LABEL_NTFS_MAX_LEN];
        g_last_status = LABEL_ERR_TOO_LONG;
        return LABEL_ERR_TOO_LONG;
    }

    for (i = 0u; i < len; i++) {
        uint8_t c = g_input_buf[i];
        if (!label_is_char_legal_ntfs(c)) {
            g_stat_invalid_ntfs++;
            g_stat_illegal_chars++;
            g_last_error_pos = i;
            g_last_error_char = c;
            g_last_status = LABEL_ERR_ILLEGAL_CHAR;
            return LABEL_ERR_ILLEGAL_CHAR;
        }
        g_normalized_buf[i] = c;
    }

    g_normalized_buf[len] = 0u;
    g_normalized_len = len;

    g_stat_valid_ntfs++;
    g_last_status = LABEL_OK;
    return LABEL_OK;
}

WASM_EXPORT uint32_t label_validate_for_fs(uint32_t fs_type, uint32_t len) {
    if (fs_type == LABEL_FS_FAT) {
        return label_validate_fat(len);
    }
    if (fs_type == LABEL_FS_NTFS) {
        return label_validate_ntfs(len);
    }
    g_last_status = LABEL_ERR_UNKNOWN_FS;
    return LABEL_ERR_UNKNOWN_FS;
}

/*
 * Map NTSTATUS returned by NtSetVolumeInformationFile(FileFsLabelInformation)
 * to the message ID used by SetLabel() in base/fs/utils/label/label.cxx:387-436.
 */
WASM_EXPORT uint32_t label_ntstatus_to_msg(uint32_t status) {
    switch (status) {
        case NTSTATUS_SUCCESS:
            return LABEL_MSG_OK;
        case NTSTATUS_ACCESS_DENIED:
            return LABEL_MSG_DASD_ACCESS_DENIED;
        case NTSTATUS_INVALID_VOLUME_LABEL:
            return LABEL_MSG_INVALID_LABEL;
        case NTSTATUS_NOT_SUPPORTED:
        case NTSTATUS_INVALID_DEVICE_REQUEST:
            return LABEL_MSG_NOT_SUPPORTED;
        case NTSTATUS_DISK_FULL:
            return LABEL_MSG_INSUFFICIENT_SPACE;
        case NTSTATUS_MEDIA_WRITE_PROTECTED:
            return LABEL_MSG_WRITE_PROTECTED_MEDIA;
        case NTSTATUS_CANNOT_MAKE:
            return LABEL_MSG_ROOT_DIR_FULL;
        case NTSTATUS_REQUEST_ABORTED:
            return LABEL_MSG_CHANGE_CANCEL;
        default:
            return LABEL_MSG_INCOMPATIBLE_PARAMS;
    }
}

/*
 * Format 32-bit volume serial number into g_output_buf.
 * dashed != 0 writes "XXXX-XXXX"; dashed == 0 writes "XXXXXXXX"
 * (label.cxx:283-287 displays "%04X%04X").
 */
WASM_EXPORT uint32_t label_format_serial(uint32_t serial, uint32_t dashed) {
    uint32_t hi = (serial >> 16) & 0xFFFFu;
    uint32_t lo = serial & 0xFFFFu;
    g_output_len = 0u;
    append_hex16(hi);
    if (dashed != 0u) {
        append_byte((uint8_t)'-');
    }
    append_hex16(lo);
    if (g_output_len < LABEL_OUTPUT_CAP) {
        g_output_buf[g_output_len] = 0u;
    }
    return g_output_len;
}

/*
 * Format the GetLabelInput() display banner lines into g_output_buf:
 *   "Volume in drive <drive> is <label>\n"  (or "has no label")
 *   "Volume Serial Number is XXXX-XXXX\n"   (when serial != 0)
 */
WASM_EXPORT uint32_t label_format_volume_line(uint32_t has_label, uint32_t serial) {
    uint32_t hi = (serial >> 16) & 0xFFFFu;
    uint32_t lo = serial & 0xFFFFu;

    g_output_len = 0u;
    append_cstr("Volume in drive ");
    if (g_drive_len > 0u) {
        append_bytes(g_drive_buf, g_drive_len);
    } else {
        append_cstr("C:");
    }
    if (has_label != 0u && g_normalized_len > 0u) {
        append_cstr(" is ");
        append_bytes(g_normalized_buf, g_normalized_len);
    } else {
        append_cstr(" has no label");
    }
    if (serial != 0u) {
        append_cstr("\nVolume Serial Number is ");
        append_hex16(hi);
        append_byte((uint8_t)'-');
        append_hex16(lo);
    }
    if (g_output_len < LABEL_OUTPUT_CAP) {
        g_output_buf[g_output_len] = 0u;
    }
    return g_output_len;
}

/*
 * Evaluate the empty-label delete confirmation branch in label.cxx:651-667.
 * response_ch: 0 means caller has not prompted yet; 'Y'/'y' confirms delete.
 */
WASM_EXPORT uint32_t label_eval_delete_confirm(uint32_t new_label_len,
                                               uint32_t label_exists,
                                               uint8_t response_ch) {
    if (new_label_len != 0u) {
        return LABEL_ACTION_SET;
    }
    if (label_exists == 0u) {
        return LABEL_ACTION_NOOP;
    }
    if (response_ch == 0u) {
        return LABEL_ACTION_PROMPT_DELETE;
    }
    if (to_upper_ascii(response_ch) == (uint8_t)'Y') {
        return LABEL_ACTION_DELETE;
    }
    return LABEL_ACTION_CANCEL;
}

WASM_EXPORT uint32_t label_get_stat_parsed(void) { return g_stat_parsed; }
WASM_EXPORT uint32_t label_get_stat_help(void) { return g_stat_help; }
WASM_EXPORT uint32_t label_get_stat_mp(void) { return g_stat_mp; }
WASM_EXPORT uint32_t label_get_stat_valid_fat(void) { return g_stat_valid_fat; }
WASM_EXPORT uint32_t label_get_stat_invalid_fat(void) { return g_stat_invalid_fat; }
WASM_EXPORT uint32_t label_get_stat_valid_ntfs(void) { return g_stat_valid_ntfs; }
WASM_EXPORT uint32_t label_get_stat_invalid_ntfs(void) { return g_stat_invalid_ntfs; }
WASM_EXPORT uint32_t label_get_stat_trimmed_spaces(void) { return g_stat_trimmed_spaces; }
WASM_EXPORT uint32_t label_get_stat_illegal_chars(void) { return g_stat_illegal_chars; }
WASM_EXPORT uint32_t label_get_stat_too_long(void) { return g_stat_too_long; }

/* Deterministic internal self-test; returns 0 on pass or failing check bit. */
WASM_EXPORT uint32_t label_self_test(void) {
    const char *cmd = "c:  MyLabel";
    const char *fat_ok = "my vol  ";
    const char *fat_bad_dot = "BAD.NAME";
    const char *fat_too_long = "123456789012";
    const char *ntfs_ok = "My.NTFS:Volume+Name,1";
    const char *ntfs_bad = "bad*name";
    uint32_t fail = 0u;
    uint32_t i;

    label_reset();

    for (i = 0u; cmd[i] != '\0'; i++) {
        g_input_buf[i] = (uint8_t)cmd[i];
    }
    if (label_parse_cmdline(i) != LABEL_OK ||
        g_drive_len != 2u || g_drive_buf[0] != (uint8_t)'C' ||
        g_label_len != 7u || g_label_buf[0] != (uint8_t)'M') {
        fail |= 1u;
    }

    for (i = 0u; fat_ok[i] != '\0'; i++) {
        g_input_buf[i] = (uint8_t)fat_ok[i];
    }
    if (label_validate_fat(i) != LABEL_OK ||
        g_normalized_len != 6u || g_normalized_buf[0] != (uint8_t)'M') {
        fail |= 2u;
    }

    for (i = 0u; fat_bad_dot[i] != '\0'; i++) {
        g_input_buf[i] = (uint8_t)fat_bad_dot[i];
    }
    if (label_validate_fat(i) != LABEL_ERR_ILLEGAL_CHAR) {
        fail |= 4u;
    }

    for (i = 0u; fat_too_long[i] != '\0'; i++) {
        g_input_buf[i] = (uint8_t)fat_too_long[i];
    }
    if (label_validate_fat(i) != LABEL_ERR_TOO_LONG) {
        fail |= 8u;
    }

    for (i = 0u; ntfs_ok[i] != '\0'; i++) {
        g_input_buf[i] = (uint8_t)ntfs_ok[i];
    }
    if (label_validate_ntfs(i) != LABEL_OK || g_normalized_len != i) {
        fail |= 16u;
    }

    for (i = 0u; ntfs_bad[i] != '\0'; i++) {
        g_input_buf[i] = (uint8_t)ntfs_bad[i];
    }
    if (label_validate_ntfs(i) != LABEL_ERR_ILLEGAL_CHAR) {
        fail |= 32u;
    }

    if (label_ntstatus_to_msg(NTSTATUS_ACCESS_DENIED) != LABEL_MSG_DASD_ACCESS_DENIED ||
        label_ntstatus_to_msg(NTSTATUS_INVALID_VOLUME_LABEL) != LABEL_MSG_INVALID_LABEL ||
        label_ntstatus_to_msg(NTSTATUS_MEDIA_WRITE_PROTECTED) != LABEL_MSG_WRITE_PROTECTED_MEDIA) {
        fail |= 64u;
    }

    if (label_format_serial(0x1A2B3C4Du, 1u) != 9u ||
        g_output_buf[0] != (uint8_t)'1' || g_output_buf[4] != (uint8_t)'-' ||
        g_output_buf[8] != (uint8_t)'D') {
        fail |= 128u;
    }

    if (label_eval_delete_confirm(0u, 1u, 0u) != LABEL_ACTION_PROMPT_DELETE ||
        label_eval_delete_confirm(0u, 1u, (uint8_t)'y') != LABEL_ACTION_DELETE ||
        label_eval_delete_confirm(0u, 1u, (uint8_t)'n') != LABEL_ACTION_CANCEL) {
        fail |= 256u;
    }

    label_reset();
    return fail;
}
