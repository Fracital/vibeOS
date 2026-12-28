/*
 * Standalone freestanding C -> WASM port of NT 5.1 Remote Boot ClearACL Utility.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/remoteboot/clearacl/clearacl.c
 *   base/remoteboot/clearacl/sources
 *   public/sdk/inc/winnt.h
 *   public/sdk/inc/ntdef.h
 *   public/sdk/inc/ntstatus.h
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef unsigned long uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Constants from base/remoteboot/clearacl/clearacl.c and NT 5.1 headers. */
#define MAX_PATH                        260u
#define CLEARACL_SD_BUFFER_SIZE         512u
#define CLEARACL_NT_PATH_CAP            512u
#define CLEARACL_SID_CAP                68u
#define CLEARACL_OUT_CAP                1024u

/* Access, share, object attribute, and security info flags (clearacl.c). */
#define READ_CONTROL                    0x00020000u
#define WRITE_DAC                       0x00040000u
#define CLEARACL_DESIRED_ACCESS         (READ_CONTROL | WRITE_DAC)

#define FILE_SHARE_READ                 0x00000001u
#define FILE_SHARE_WRITE                0x00000002u
#define CLEARACL_SHARE_ACCESS           (FILE_SHARE_READ | FILE_SHARE_WRITE)

#define OBJ_CASE_INSENSITIVE            0x00000040u

#define OWNER_SECURITY_INFORMATION      0x00000001u
#define GROUP_SECURITY_INFORMATION      0x00000002u
#define DACL_SECURITY_INFORMATION       0x00000004u
#define SACL_SECURITY_INFORMATION       0x00000008u

/* SECURITY_DESCRIPTOR constants from public/sdk/inc/winnt.h. */
#define SECURITY_DESCRIPTOR_REVISION    1u
#define SECURITY_DESCRIPTOR_REL_SIZE    20u
#define SE_DACL_PRESENT                 0x0004u
#define SE_DACL_DEFAULTED               0x0008u
#define SE_DACL_AUTO_INHERITED          0x0400u
#define SE_DACL_PROTECTED               0x1000u
#define SE_SELF_RELATIVE                0x8000u

/* ACL / ACE constants from public/sdk/inc/winnt.h. */
#define ACL_HEADER_SIZE                 8u
#define ACL_REVISION                    2u
#define ACL_REVISION_DS                 4u
#define MIN_ACL_REVISION                2u
#define MAX_ACL_REVISION                4u

#define ACE_HEADER_SIZE                 4u
#define ACCESS_ALLOWED_ACE_TYPE         0x00u
#define ACCESS_DENIED_ACE_TYPE          0x01u
#define SYSTEM_AUDIT_ACE_TYPE           0x02u
#define SYSTEM_ALARM_ACE_TYPE           0x03u

/* NTSTATUS codes from public/sdk/inc/ntstatus.h. */
#define STATUS_SUCCESS                  0x00000000u
#define STATUS_INVALID_PARAMETER        0xC000000Du
#define STATUS_ACCESS_DENIED            0xC0000022u
#define STATUS_BUFFER_TOO_SMALL         0xC0000023u
#define STATUS_OBJECT_NAME_NOT_FOUND    0xC0000034u
#define STATUS_INVALID_SECURITY_DESCR   0xC0000079u
#define STATUS_NO_SECURITY_ON_OBJECT    0xC00000D7u
#define STATUS_BAD_DESCRIPTOR_FORMAT    0xC00000E7u

#define NT_SUCCESS(s)                   (((uint32_t)(s) & 0x80000000u) == 0u)

/* State machine values mirroring main() in base/remoteboot/clearacl/clearacl.c. */
#define CLEARACL_STATE_INIT             0u
#define CLEARACL_STATE_CHECK_ARGC       1u
#define CLEARACL_STATE_CONVERT_PATH     2u
#define CLEARACL_STATE_OPEN_FILE        3u
#define CLEARACL_STATE_QUERY_SD         4u
#define CLEARACL_STATE_CLEAR_DACL       5u
#define CLEARACL_STATE_SET_SD           6u
#define CLEARACL_STATE_DONE             7u
#define CLEARACL_STATE_FAILED           8u

/* Path classification flags. */
#define CLEARACL_PATH_INVALID           0u
#define CLEARACL_PATH_DRIVE_ABS         1u
#define CLEARACL_PATH_UNC               2u
#define CLEARACL_PATH_NT_NATIVE         3u
#define CLEARACL_PATH_RELATIVE          4u

#define CLEARACL_ANY_ACE_TYPE           0xFFFFFFFFu
#define CLEARACL_INVALID_COUNT          0xFFFFFFFFu

/* Static buffers: no heap, minimal stack usage. */
static uint8_t g_arg_buf[MAX_PATH];
static uint8_t g_nt_path_buf[CLEARACL_NT_PATH_CAP];
static uint8_t g_sd_buf[CLEARACL_SD_BUFFER_SIZE];
static uint8_t g_sid_buf[CLEARACL_SID_CAP];
static uint8_t g_out_buf[CLEARACL_OUT_CAP];

static uint32_t g_state;
static uint32_t g_last_status;
static uint32_t g_last_io_status;
static uint32_t g_last_length_needed;
static uint32_t g_nt_path_len;
static uint32_t g_out_len;

static uint32_t g_sd_valid;
static uint32_t g_sd_control;
static uint32_t g_owner_offset;
static uint32_t g_group_offset;
static uint32_t g_sacl_offset;
static uint32_t g_dacl_offset;
static uint32_t g_dacl_revision;
static uint32_t g_dacl_size;
static uint32_t g_dacl_ace_count;
static uint32_t g_aces_matched;
static uint32_t g_aces_removed;

/* Manual byte loops avoid emitting libc memcpy/memset imports. */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    if (dst == src || n == 0u) {
        return;
    }
    if (dst < src) {
        for (i = 0u; i < n; i++) {
            dst[i] = src[i];
        }
    } else {
        for (i = n; i > 0u; i--) {
            dst[i - 1u] = src[i - 1u];
        }
    }
}

static uint32_t bytes_equal(const uint8_t *a, const uint8_t *b, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static uint16_t read_u16_le(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | (uint16_t)((uint16_t)p[1] << 8));
}

static uint32_t read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void write_u16_le(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static uint32_t is_ascii_alpha(uint8_t c) {
    return ((c >= (uint8_t)'A' && c <= (uint8_t)'Z') ||
            (c >= (uint8_t)'a' && c <= (uint8_t)'z')) ? 1u : 0u;
}

static uint32_t is_invalid_win32_path_char(uint8_t c) {
    if (c < 0x20u) {
        return 1u;
    }
    if (c == (uint8_t)'<' || c == (uint8_t)'>' || c == (uint8_t)'"' ||
        c == (uint8_t)'|' || c == (uint8_t)'?' || c == (uint8_t)'*') {
        return 1u;
    }
    return 0u;
}

static void out_clear(void) {
    g_out_len = 0u;
    g_out_buf[0] = 0u;
}

static void out_append_byte(uint8_t c) {
    if (g_out_len + 1u < CLEARACL_OUT_CAP) {
        g_out_buf[g_out_len] = c;
        g_out_len++;
        g_out_buf[g_out_len] = 0u;
    }
}

static void out_append_cstr(const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0') {
        out_append_byte((uint8_t)s[i]);
        i++;
    }
}

static void out_append_buf(const uint8_t *buf, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        out_append_byte(buf[i]);
    }
}

static void out_append_hex32(uint32_t v) {
    static const char hex[] = "0123456789abcdef";
    uint32_t started = 0u;
    uint32_t shift = 28u;
    for (;;) {
        uint32_t nib = (v >> shift) & 0xFu;
        if (nib != 0u || started != 0u || shift == 0u) {
            started = 1u;
            out_append_byte((uint8_t)hex[nib]);
        }
        if (shift == 0u) {
            break;
        }
        shift -= 4u;
    }
}

static uint32_t nt_path_append_byte(uint32_t pos, uint8_t c) {
    if (pos + 1u >= CLEARACL_NT_PATH_CAP) {
        return 0u;
    }
    g_nt_path_buf[pos] = c;
    return pos + 1u;
}

static uint32_t nt_path_append_cstr(uint32_t pos, const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0') {
        pos = nt_path_append_byte(pos, (uint8_t)s[i]);
        if (pos == 0u) {
            return 0u;
        }
        i++;
    }
    return pos;
}

static uint32_t validate_sid_buf(const uint8_t *sid, uint32_t sid_len) {
    uint8_t rev;
    uint8_t sub_count;
    uint32_t expected_len;
    if (sid_len < 8u || sid_len > CLEARACL_SID_CAP) {
        return 0u;
    }
    rev = sid[0];
    sub_count = sid[1];
    if (rev != 1u || sub_count > 15u) {
        return 0u;
    }
    expected_len = 8u + ((uint32_t)sub_count * 4u);
    if (expected_len > sid_len) {
        return 0u;
    }
    return expected_len;
}

static uint32_t parse_sd_internal(uint32_t len) {
    uint8_t rev;
    uint16_t control;
    uint32_t owner_off;
    uint32_t group_off;
    uint32_t sacl_off;
    uint32_t dacl_off;

    g_sd_valid = 0u;
    g_sd_control = 0u;
    g_owner_offset = 0u;
    g_group_offset = 0u;
    g_sacl_offset = 0u;
    g_dacl_offset = 0u;
    g_dacl_revision = 0u;
    g_dacl_size = 0u;
    g_dacl_ace_count = 0u;

    if (len < SECURITY_DESCRIPTOR_REL_SIZE || len > CLEARACL_SD_BUFFER_SIZE) {
        return STATUS_INVALID_SECURITY_DESCR;
    }

    rev = g_sd_buf[0];
    control = read_u16_le(&g_sd_buf[2]);
    if (rev != SECURITY_DESCRIPTOR_REVISION) {
        return STATUS_INVALID_SECURITY_DESCR;
    }
    if ((control & SE_SELF_RELATIVE) == 0u) {
        return STATUS_BAD_DESCRIPTOR_FORMAT;
    }

    owner_off = read_u32_le(&g_sd_buf[4]);
    group_off = read_u32_le(&g_sd_buf[8]);
    sacl_off = read_u32_le(&g_sd_buf[12]);
    dacl_off = read_u32_le(&g_sd_buf[16]);

    if (owner_off != 0u && (owner_off < SECURITY_DESCRIPTOR_REL_SIZE || owner_off + 8u > len)) {
        return STATUS_INVALID_SECURITY_DESCR;
    }
    if (group_off != 0u && (group_off < SECURITY_DESCRIPTOR_REL_SIZE || group_off + 8u > len)) {
        return STATUS_INVALID_SECURITY_DESCR;
    }
    if (sacl_off != 0u && (sacl_off < SECURITY_DESCRIPTOR_REL_SIZE || sacl_off + ACL_HEADER_SIZE > len)) {
        return STATUS_INVALID_SECURITY_DESCR;
    }

    if ((control & SE_DACL_PRESENT) != 0u && dacl_off != 0u) {
        uint8_t acl_rev;
        uint16_t acl_size;
        uint16_t ace_count;
        uint32_t ace_pos;
        uint32_t ace_end;
        uint32_t i;

        if (dacl_off < SECURITY_DESCRIPTOR_REL_SIZE || dacl_off + ACL_HEADER_SIZE > len) {
            return STATUS_INVALID_SECURITY_DESCR;
        }
        acl_rev = g_sd_buf[dacl_off];
        acl_size = read_u16_le(&g_sd_buf[dacl_off + 2u]);
        ace_count = read_u16_le(&g_sd_buf[dacl_off + 4u]);
        if (acl_rev < MIN_ACL_REVISION || acl_rev > MAX_ACL_REVISION) {
            return STATUS_INVALID_SECURITY_DESCR;
        }
        if ((uint32_t)acl_size < ACL_HEADER_SIZE || dacl_off + (uint32_t)acl_size > len) {
            return STATUS_INVALID_SECURITY_DESCR;
        }
        ace_pos = dacl_off + ACL_HEADER_SIZE;
        ace_end = dacl_off + (uint32_t)acl_size;
        for (i = 0u; i < (uint32_t)ace_count; i++) {
            uint16_t ace_size;
            if (ace_pos + ACE_HEADER_SIZE > ace_end) {
                return STATUS_INVALID_SECURITY_DESCR;
            }
            ace_size = read_u16_le(&g_sd_buf[ace_pos + 2u]);
            if ((uint32_t)ace_size < ACE_HEADER_SIZE || ace_pos + (uint32_t)ace_size > ace_end) {
                return STATUS_INVALID_SECURITY_DESCR;
            }
            ace_pos += (uint32_t)ace_size;
        }
        g_dacl_revision = (uint32_t)acl_rev;
        g_dacl_size = (uint32_t)acl_size;
        g_dacl_ace_count = (uint32_t)ace_count;
    }

    g_sd_valid = 1u;
    g_sd_control = (uint32_t)control;
    g_owner_offset = owner_off;
    g_group_offset = group_off;
    g_sacl_offset = sacl_off;
    g_dacl_offset = dacl_off;
    return STATUS_SUCCESS;
}

static uint32_t ace_sid_matches(const uint8_t *ace, uint32_t ace_size,
                                const uint8_t *sid, uint32_t sid_len,
                                uint32_t ace_type_filter) {
    uint8_t ace_type = ace[0];
    uint32_t ace_sid_len;
    if (ace_type_filter != CLEARACL_ANY_ACE_TYPE && (uint32_t)ace_type != ace_type_filter) {
        return 0u;
    }
    /* Standard ACEs (allow/deny/audit/alarm) store SID at offset 8 after header + ACCESS_MASK. */
    if (ace_type != ACCESS_ALLOWED_ACE_TYPE &&
        ace_type != ACCESS_DENIED_ACE_TYPE &&
        ace_type != SYSTEM_AUDIT_ACE_TYPE &&
        ace_type != SYSTEM_ALARM_ACE_TYPE) {
        return 0u;
    }
    if (ace_size < 8u + sid_len) {
        return 0u;
    }
    ace_sid_len = validate_sid_buf(&ace[8], ace_size - 8u);
    if (ace_sid_len != sid_len) {
        return 0u;
    }
    return bytes_equal(&ace[8], sid, sid_len);
}

WASM_EXPORT uint32_t clearacl_get_arg_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_arg_buf[0];
}

WASM_EXPORT uint32_t clearacl_get_nt_path_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_nt_path_buf[0];
}

WASM_EXPORT uint32_t clearacl_get_sd_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_sd_buf[0];
}

WASM_EXPORT uint32_t clearacl_get_sid_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_sid_buf[0];
}

WASM_EXPORT uint32_t clearacl_get_out_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_out_buf[0];
}

WASM_EXPORT void clearacl_reset(void) {
    zero_bytes(g_arg_buf, MAX_PATH);
    zero_bytes(g_nt_path_buf, CLEARACL_NT_PATH_CAP);
    zero_bytes(g_sd_buf, CLEARACL_SD_BUFFER_SIZE);
    zero_bytes(g_sid_buf, CLEARACL_SID_CAP);
    zero_bytes(g_out_buf, CLEARACL_OUT_CAP);

    g_state = CLEARACL_STATE_INIT;
    g_last_status = STATUS_SUCCESS;
    g_last_io_status = STATUS_SUCCESS;
    g_last_length_needed = 0u;
    g_nt_path_len = 0u;
    g_out_len = 0u;

    g_sd_valid = 0u;
    g_sd_control = 0u;
    g_owner_offset = 0u;
    g_group_offset = 0u;
    g_sacl_offset = 0u;
    g_dacl_offset = 0u;
    g_dacl_revision = 0u;
    g_dacl_size = 0u;
    g_dacl_ace_count = 0u;
    g_aces_matched = 0u;
    g_aces_removed = 0u;
}

WASM_EXPORT uint32_t clearacl_validate_dos_path(uint32_t len) {
    uint32_t i;
    if (len == 0u || len >= MAX_PATH) {
        return CLEARACL_PATH_INVALID;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = g_arg_buf[i];
        if (is_invalid_win32_path_char(c)) {
            return CLEARACL_PATH_INVALID;
        }
        /* Reject ':' anywhere except drive letter position 1. */
        if (c == (uint8_t)':' && i != 1u) {
            return CLEARACL_PATH_INVALID;
        }
    }
    if (len >= 4u &&
        g_arg_buf[0] == (uint8_t)'\\' &&
        g_arg_buf[1] == (uint8_t)'?' &&
        g_arg_buf[2] == (uint8_t)'?' &&
        g_arg_buf[3] == (uint8_t)'\\') {
        return CLEARACL_PATH_NT_NATIVE;
    }
    if (len >= 8u &&
        g_arg_buf[0] == (uint8_t)'\\' &&
        g_arg_buf[1] == (uint8_t)'D' &&
        g_arg_buf[2] == (uint8_t)'e' &&
        g_arg_buf[3] == (uint8_t)'v' &&
        g_arg_buf[4] == (uint8_t)'i' &&
        g_arg_buf[5] == (uint8_t)'c' &&
        g_arg_buf[6] == (uint8_t)'e' &&
        g_arg_buf[7] == (uint8_t)'\\') {
        return CLEARACL_PATH_NT_NATIVE;
    }
    if (len >= 2u &&
        (g_arg_buf[0] == (uint8_t)'\\' || g_arg_buf[0] == (uint8_t)'/') &&
        (g_arg_buf[1] == (uint8_t)'\\' || g_arg_buf[1] == (uint8_t)'/')) {
        if (len < 5u) {
            return CLEARACL_PATH_INVALID;
        }
        return CLEARACL_PATH_UNC;
    }
    if (len >= 3u && is_ascii_alpha(g_arg_buf[0]) && g_arg_buf[1] == (uint8_t)':' &&
        (g_arg_buf[2] == (uint8_t)'\\' || g_arg_buf[2] == (uint8_t)'/')) {
        return CLEARACL_PATH_DRIVE_ABS;
    }
    if (len >= 2u && g_arg_buf[1] == (uint8_t)':') {
        return CLEARACL_PATH_INVALID;
    }
    return CLEARACL_PATH_RELATIVE;
}

WASM_EXPORT uint32_t clearacl_dos_to_nt_path(uint32_t len) {
    uint32_t kind;
    uint32_t pos = 0u;
    uint32_t start = 0u;
    uint32_t i;

    zero_bytes(g_nt_path_buf, CLEARACL_NT_PATH_CAP);
    g_nt_path_len = 0u;

    kind = clearacl_validate_dos_path(len);
    if (kind == CLEARACL_PATH_INVALID) {
        return 0u;
    }

    if (kind == CLEARACL_PATH_DRIVE_ABS) {
        pos = nt_path_append_cstr(pos, "\\??\\");
        start = 0u;
    } else if (kind == CLEARACL_PATH_UNC) {
        pos = nt_path_append_cstr(pos, "\\??\\UNC\\");
        start = 2u;
    } else if (kind == CLEARACL_PATH_RELATIVE) {
        pos = nt_path_append_cstr(pos, "\\??\\");
        start = 0u;
    } else {
        start = 0u;
    }

    if (kind != CLEARACL_PATH_NT_NATIVE && pos == 0u) {
        return 0u;
    }

    for (i = start; i < len; i++) {
        uint8_t c = g_arg_buf[i];
        if (c == (uint8_t)'/') {
            c = (uint8_t)'\\';
        }
        pos = nt_path_append_byte(pos, c);
        if (pos == 0u) {
            return 0u;
        }
    }

    g_nt_path_buf[pos] = 0u;
    g_nt_path_len = pos;
    return pos;
}

WASM_EXPORT uint32_t clearacl_parse_sd(uint32_t len) {
    uint32_t status = parse_sd_internal(len);
    g_last_status = status;
    return status;
}

/*
 * Implements clearacl.c DACL clearing:
 *   use_rtl_mode == 0 (#else branch actually compiled in clearacl.c line 84):
 *     ((PISECURITY_DESCRIPTOR)SecurityDescriptorBuffer)->Control &= ~SE_DACL_PRESENT;
 *   use_rtl_mode != 0 (#if 0 branch in clearacl.c line 71):
 *     RtlSetDaclSecurityDescriptor(sd, FALSE, NULL, FALSE);
 */
WASM_EXPORT uint32_t clearacl_clear_dacl(uint32_t sd_len, uint32_t use_rtl_mode) {
    uint32_t status = parse_sd_internal(sd_len);
    uint16_t control;

    if (!NT_SUCCESS(status)) {
        g_last_status = status;
        return status;
    }

    control = read_u16_le(&g_sd_buf[2]);
    if (use_rtl_mode == 0u) {
        control = (uint16_t)(control & (uint16_t)(~SE_DACL_PRESENT));
        write_u16_le(&g_sd_buf[2], control);
    } else {
        control = (uint16_t)(control & (uint16_t)(~(SE_DACL_PRESENT | SE_DACL_DEFAULTED)));
        write_u16_le(&g_sd_buf[2], control);
        write_u32_le(&g_sd_buf[16], 0u);
        g_dacl_offset = 0u;
        g_dacl_revision = 0u;
        g_dacl_size = 0u;
        g_dacl_ace_count = 0u;
    }

    g_sd_control = (uint32_t)control;
    g_last_status = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t clearacl_match_sid_in_dacl(uint32_t sd_len, uint32_t sid_len, uint32_t ace_type_filter) {
    uint32_t status;
    uint32_t valid_sid_len;
    uint32_t ace_pos;
    uint32_t ace_end;
    uint32_t i;
    uint32_t matched = 0u;

    g_aces_matched = 0u;
    valid_sid_len = validate_sid_buf(g_sid_buf, sid_len);
    if (valid_sid_len == 0u) {
        g_last_status = STATUS_INVALID_PARAMETER;
        return CLEARACL_INVALID_COUNT;
    }
    status = parse_sd_internal(sd_len);
    if (!NT_SUCCESS(status)) {
        g_last_status = status;
        return CLEARACL_INVALID_COUNT;
    }
    if ((g_sd_control & SE_DACL_PRESENT) == 0u || g_dacl_offset == 0u) {
        g_last_status = STATUS_SUCCESS;
        return 0u;
    }

    ace_pos = g_dacl_offset + ACL_HEADER_SIZE;
    ace_end = g_dacl_offset + g_dacl_size;
    for (i = 0u; i < g_dacl_ace_count; i++) {
        uint16_t ace_size = read_u16_le(&g_sd_buf[ace_pos + 2u]);
        if (ace_sid_matches(&g_sd_buf[ace_pos], (uint32_t)ace_size, g_sid_buf, valid_sid_len, ace_type_filter)) {
            matched++;
        }
        ace_pos += (uint32_t)ace_size;
        if (ace_pos > ace_end) {
            break;
        }
    }

    g_aces_matched = matched;
    g_last_status = STATUS_SUCCESS;
    return matched;
}

WASM_EXPORT uint32_t clearacl_filter_dacl_by_sid(uint32_t sd_len, uint32_t sid_len, uint32_t ace_type_filter) {
    uint32_t status;
    uint32_t valid_sid_len;
    uint32_t read_pos;
    uint32_t write_pos;
    uint32_t ace_end;
    uint32_t i;
    uint32_t kept = 0u;
    uint32_t removed = 0u;
    uint32_t new_acl_size;

    g_aces_removed = 0u;
    valid_sid_len = validate_sid_buf(g_sid_buf, sid_len);
    if (valid_sid_len == 0u) {
        g_last_status = STATUS_INVALID_PARAMETER;
        return CLEARACL_INVALID_COUNT;
    }
    status = parse_sd_internal(sd_len);
    if (!NT_SUCCESS(status)) {
        g_last_status = status;
        return CLEARACL_INVALID_COUNT;
    }
    if ((g_sd_control & SE_DACL_PRESENT) == 0u || g_dacl_offset == 0u) {
        g_last_status = STATUS_SUCCESS;
        return 0u;
    }

    read_pos = g_dacl_offset + ACL_HEADER_SIZE;
    write_pos = read_pos;
    ace_end = g_dacl_offset + g_dacl_size;
    for (i = 0u; i < g_dacl_ace_count; i++) {
        uint16_t ace_size = read_u16_le(&g_sd_buf[read_pos + 2u]);
        if (ace_sid_matches(&g_sd_buf[read_pos], (uint32_t)ace_size, g_sid_buf, valid_sid_len, ace_type_filter)) {
            removed++;
        } else {
            if (write_pos != read_pos) {
                copy_bytes(&g_sd_buf[write_pos], &g_sd_buf[read_pos], (uint32_t)ace_size);
            }
            write_pos += (uint32_t)ace_size;
            kept++;
        }
        read_pos += (uint32_t)ace_size;
    }

    if (write_pos < ace_end) {
        zero_bytes(&g_sd_buf[write_pos], ace_end - write_pos);
    }
    new_acl_size = write_pos - g_dacl_offset;
    write_u16_le(&g_sd_buf[g_dacl_offset + 2u], (uint16_t)new_acl_size);
    write_u16_le(&g_sd_buf[g_dacl_offset + 4u], (uint16_t)kept);

    g_dacl_size = new_acl_size;
    g_dacl_ace_count = kept;
    g_aces_removed = removed;
    g_last_status = STATUS_SUCCESS;
    return removed;
}

WASM_EXPORT uint32_t clearacl_run_pipeline(
    uint32_t arg_len,
    uint32_t sd_len,
    uint32_t open_status,
    uint32_t io_status,
    uint32_t query_status,
    uint32_t set_status,
    uint32_t use_rtl_mode) {
    uint32_t nt_len;
    uint32_t clear_status;

    out_clear();
    g_last_io_status = STATUS_SUCCESS;
    g_last_length_needed = 0u;

    /* State 1: argc < 2 check (clearacl.c line 24). */
    g_state = CLEARACL_STATE_CHECK_ARGC;
    if (arg_len == 0u) {
        out_append_cstr("usage: clearacl file\n");
        g_last_status = STATUS_INVALID_PARAMETER;
        g_state = CLEARACL_STATE_FAILED;
        return g_last_status;
    }

    /* State 2: RtlDosPathNameToNtPathName_U (clearacl.c line 31). */
    g_state = CLEARACL_STATE_CONVERT_PATH;
    nt_len = clearacl_dos_to_nt_path(arg_len);
    if (nt_len == 0u) {
        out_append_cstr("clearacl: invalid path\n");
        g_last_status = STATUS_INVALID_PARAMETER;
        g_state = CLEARACL_STATE_FAILED;
        return g_last_status;
    }

    /* State 3: NtOpenFile with READ_CONTROL | WRITE_DAC, FILE_SHARE_READ | FILE_SHARE_WRITE (clearacl.c line 44). */
    g_state = CLEARACL_STATE_OPEN_FILE;
    g_last_io_status = io_status;
    if (!NT_SUCCESS(open_status) || !NT_SUCCESS(io_status)) {
        out_append_cstr("clearacl: NtOpenFile on ");
        out_append_buf(g_nt_path_buf, g_nt_path_len);
        out_append_cstr(" failed ");
        out_append_hex32(open_status);
        out_append_cstr(" ");
        out_append_hex32(io_status);
        out_append_cstr("\n");
        g_last_status = !NT_SUCCESS(open_status) ? open_status : io_status;
        g_state = CLEARACL_STATE_FAILED;
        return g_last_status;
    }

    /* State 4: NtQuerySecurityObject(DACL_SECURITY_INFORMATION, 512) (clearacl.c line 61). */
    g_state = CLEARACL_STATE_QUERY_SD;
    g_last_length_needed = sd_len;
    if (!NT_SUCCESS(query_status)) {
        out_append_cstr("clearacl: NtQuerySecurityObject on ");
        out_append_buf(g_nt_path_buf, g_nt_path_len);
        out_append_cstr(" failed ");
        out_append_hex32(query_status);
        out_append_cstr(" ");
        out_append_hex32(g_last_length_needed);
        out_append_cstr("\n");
        g_last_status = query_status;
        g_state = CLEARACL_STATE_FAILED;
        return g_last_status;
    }
    if (sd_len > CLEARACL_SD_BUFFER_SIZE) {
        out_append_cstr("clearacl: NtQuerySecurityObject on ");
        out_append_buf(g_nt_path_buf, g_nt_path_len);
        out_append_cstr(" failed ");
        out_append_hex32(STATUS_BUFFER_TOO_SMALL);
        out_append_cstr(" ");
        out_append_hex32(sd_len);
        out_append_cstr("\n");
        g_last_status = STATUS_BUFFER_TOO_SMALL;
        g_state = CLEARACL_STATE_FAILED;
        return g_last_status;
    }

    /* State 5: clear SE_DACL_PRESENT (or RtlSetDaclSecurityDescriptor mode) (clearacl.c lines 71-85). */
    g_state = CLEARACL_STATE_CLEAR_DACL;
    clear_status = clearacl_clear_dacl(sd_len, use_rtl_mode);
    if (!NT_SUCCESS(clear_status)) {
        out_append_cstr("clearacl: RtlSetDaclSecurityDescriptor on ");
        out_append_buf(g_nt_path_buf, g_nt_path_len);
        out_append_cstr(" failed ");
        out_append_hex32(clear_status);
        out_append_cstr("\n");
        g_last_status = clear_status;
        g_state = CLEARACL_STATE_FAILED;
        return g_last_status;
    }

    /* State 6: NtSetSecurityObject(DACL_SECURITY_INFORMATION) (clearacl.c line 87). */
    g_state = CLEARACL_STATE_SET_SD;
    if (!NT_SUCCESS(set_status)) {
        out_append_cstr("clearacl: NtSetSecurityObject on ");
        out_append_buf(g_nt_path_buf, g_nt_path_len);
        out_append_cstr(" failed ");
        out_append_hex32(set_status);
        out_append_cstr(" ");
        out_append_hex32(0u);
        out_append_cstr("\n");
        g_last_status = set_status;
        g_state = CLEARACL_STATE_FAILED;
        return g_last_status;
    }

    /* State 7: done (clearacl.c line 97). */
    g_state = CLEARACL_STATE_DONE;
    g_last_status = STATUS_SUCCESS;
    out_append_cstr("clearacl: DACL successfully cleared on ");
    out_append_buf(g_nt_path_buf, g_nt_path_len);
    out_append_cstr("\n");
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t clearacl_get_state(void) { return g_state; }
WASM_EXPORT uint32_t clearacl_get_last_status(void) { return g_last_status; }
WASM_EXPORT uint32_t clearacl_get_last_io_status(void) { return g_last_io_status; }
WASM_EXPORT uint32_t clearacl_get_last_length_needed(void) { return g_last_length_needed; }
WASM_EXPORT uint32_t clearacl_get_nt_path_len(void) { return g_nt_path_len; }
WASM_EXPORT uint32_t clearacl_get_out_len(void) { return g_out_len; }
WASM_EXPORT uint32_t clearacl_get_sd_valid(void) { return g_sd_valid; }
WASM_EXPORT uint32_t clearacl_get_sd_control(void) { return g_sd_control; }
WASM_EXPORT uint32_t clearacl_get_owner_offset(void) { return g_owner_offset; }
WASM_EXPORT uint32_t clearacl_get_group_offset(void) { return g_group_offset; }
WASM_EXPORT uint32_t clearacl_get_sacl_offset(void) { return g_sacl_offset; }
WASM_EXPORT uint32_t clearacl_get_dacl_offset(void) { return g_dacl_offset; }
WASM_EXPORT uint32_t clearacl_get_dacl_revision(void) { return g_dacl_revision; }
WASM_EXPORT uint32_t clearacl_get_dacl_size(void) { return g_dacl_size; }
WASM_EXPORT uint32_t clearacl_get_dacl_ace_count(void) { return g_dacl_ace_count; }
WASM_EXPORT uint32_t clearacl_get_aces_matched(void) { return g_aces_matched; }
WASM_EXPORT uint32_t clearacl_get_aces_removed(void) { return g_aces_removed; }

WASM_EXPORT uint32_t clearacl_get_desired_access(void) { return CLEARACL_DESIRED_ACCESS; }
WASM_EXPORT uint32_t clearacl_get_share_access(void) { return CLEARACL_SHARE_ACCESS; }
WASM_EXPORT uint32_t clearacl_get_obj_attributes(void) { return OBJ_CASE_INSENSITIVE; }
WASM_EXPORT uint32_t clearacl_get_security_info(void) { return DACL_SECURITY_INFORMATION; }
WASM_EXPORT uint32_t clearacl_get_sd_buffer_size(void) { return CLEARACL_SD_BUFFER_SIZE; }
