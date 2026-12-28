/*
 * Standalone freestanding C -> WASM port of NT 5.1 Remote Boot ACL Display
 * Utility (showacl.exe).
 *
 * Source references (NT 5.1 XPSP1):
 *   base/remoteboot/showacl/showacl.c
 *   public/sdk/inc/ntseapi.h
 *   public/sdk/inc/ntdef.h
 *   public/sdk/inc/ntioapi.h
 *
 * No heap, no libc, no 64-bit arithmetic, and no struct copies that could
 * lower to memcpy/memset. All state lives in fixed static buffers.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* public/sdk/inc/ntseapi.h */
#define READ_CONTROL                     0x00020000u
#define DELETE_ACCESS                    0x00010000u
#define WRITE_DAC                        0x00040000u
#define WRITE_OWNER                      0x00080000u
#define SYNCHRONIZE                      0x00100000u
#define STANDARD_RIGHTS_ALL              0x001F0000u
#define GENERIC_READ                     0x80000000u
#define GENERIC_WRITE                    0x40000000u
#define GENERIC_EXECUTE                  0x20000000u
#define GENERIC_ALL                      0x10000000u

#define SID_REVISION                     1u
#define SID_MAX_SUB_AUTHORITIES          15u

#define ACL_REVISION                     2u
#define ACL_REVISION_DS                  4u
#define ACL_HEADER_SIZE                  8u

#define ACCESS_ALLOWED_ACE_TYPE          0x0u
#define ACCESS_DENIED_ACE_TYPE           0x1u
#define SYSTEM_AUDIT_ACE_TYPE            0x2u
#define SYSTEM_ALARM_ACE_TYPE            0x3u
#define ACCESS_MAX_MS_V2_ACE_TYPE        0x3u
#define ACCESS_MAX_MS_V4_ACE_TYPE        0x8u

#define OBJECT_INHERIT_ACE               0x01u
#define CONTAINER_INHERIT_ACE            0x02u
#define NO_PROPAGATE_INHERIT_ACE         0x04u
#define INHERIT_ONLY_ACE                 0x08u
#define INHERITED_ACE                    0x10u
#define SUCCESSFUL_ACCESS_ACE_FLAG       0x40u
#define FAILED_ACCESS_ACE_FLAG           0x80u

#define SECURITY_DESCRIPTOR_REVISION     1u
#define SECURITY_DESCRIPTOR_MIN_LENGTH   20u

#define SE_OWNER_DEFAULTED               0x0001u
#define SE_GROUP_DEFAULTED               0x0002u
#define SE_DACL_PRESENT                  0x0004u
#define SE_DACL_DEFAULTED                0x0008u
#define SE_SACL_PRESENT                  0x0010u
#define SE_SACL_DEFAULTED                0x0020u
#define SE_DACL_AUTO_INHERIT_REQ         0x0100u
#define SE_SACL_AUTO_INHERIT_REQ         0x0200u
#define SE_DACL_AUTO_INHERITED           0x0400u
#define SE_SACL_AUTO_INHERITED           0x0800u
#define SE_DACL_PROTECTED                0x1000u
#define SE_SACL_PROTECTED                0x2000u
#define SE_RM_CONTROL_VALID              0x4000u
#define SE_SELF_RELATIVE                 0x8000u

#define OWNER_SECURITY_INFORMATION       0x00000001u
#define GROUP_SECURITY_INFORMATION       0x00000002u
#define DACL_SECURITY_INFORMATION        0x00000004u
#define SACL_SECURITY_INFORMATION        0x00000008u

/* public/sdk/inc/ntdef.h and public/sdk/inc/ntioapi.h */
#define OBJ_CASE_INSENSITIVE             0x00000040u
#define FILE_SHARE_READ                  0x00000001u
#define FILE_SHARE_WRITE                 0x00000002u

/* base/remoteboot/showacl/showacl.c: SecurityDescriptorBuffer[512] */
#define SHOWACL_SD_BUF_CAP               512u
#define SHOWACL_OUT_BUF_CAP              4096u
#define SHOWACL_IN_BUF_CAP               512u
#define SHOWACL_ARGV0_CAP                64u
#define SHOWACL_PATH_CAP                 260u

/* FIELD_OFFSET(ACCESS_ALLOWED_ACE, SidStart) == 8 */
#define SHOWACL_ACE_HEADER_SIZE          4u
#define SHOWACL_ACE_SID_START_OFFSET     8u

/* Error codes returned by showacl exports */
#define SHOWACL_ERR_NONE                 0u
#define SHOWACL_ERR_USAGE                1u
#define SHOWACL_ERR_TRUNCATED_SD         2u
#define SHOWACL_ERR_BAD_REVISION         3u
#define SHOWACL_ERR_NOT_SELF_RELATIVE    4u
#define SHOWACL_ERR_BAD_DACL_OFFSET      5u
#define SHOWACL_ERR_BAD_SACL_OFFSET      6u
#define SHOWACL_ERR_BAD_ACE_SIZE         7u
#define SHOWACL_ERR_BAD_OWNER_SID        8u
#define SHOWACL_ERR_BAD_GROUP_SID        9u
#define SHOWACL_ERR_OPEN_FAILED          10u
#define SHOWACL_ERR_QUERY_FAILED         11u
#define SHOWACL_ERR_BUFFER_TOO_LARGE     12u

/* Constant selector IDs for showacl_get_constant */
#define SHOWACL_CONST_SD_BUF_CAP         0u
#define SHOWACL_CONST_READ_CONTROL       1u
#define SHOWACL_CONST_OBJ_CASE_INSENS    2u
#define SHOWACL_CONST_FILE_SHARE_RW      3u
#define SHOWACL_CONST_DACL_SEC_INFO      4u
#define SHOWACL_CONST_SACL_SEC_INFO      5u
#define SHOWACL_CONST_OWNER_SEC_INFO     6u
#define SHOWACL_CONST_GROUP_SEC_INFO     7u
#define SHOWACL_CONST_MAX_V2_ACE_TYPE    8u
#define SHOWACL_CONST_SE_SELF_RELATIVE   9u
#define SHOWACL_CONST_SE_DACL_PRESENT    10u
#define SHOWACL_CONST_SE_SACL_PRESENT    11u

static uint8_t g_sd_buf[SHOWACL_SD_BUF_CAP];
static uint32_t g_sd_len = 0u;
static uint8_t g_in_buf[SHOWACL_IN_BUF_CAP];
static uint8_t g_out_buf[SHOWACL_OUT_BUF_CAP];
static uint32_t g_out_len = 0u;
static uint8_t g_argv0[SHOWACL_ARGV0_CAP];
static uint32_t g_argv0_len = 0u;
static uint8_t g_path[SHOWACL_PATH_CAP];
static uint32_t g_path_len = 0u;

static uint32_t g_last_error = SHOWACL_ERR_NONE;
static uint32_t g_sd_revision = 0u;
static uint32_t g_sd_control = 0u;
static uint32_t g_sd_owner_off = 0u;
static uint32_t g_sd_group_off = 0u;
static uint32_t g_sd_sacl_off = 0u;
static uint32_t g_sd_dacl_off = 0u;
static uint32_t g_dacl_ace_count = 0u;
static uint32_t g_sacl_ace_count = 0u;
static uint32_t g_owner_subauth_count = 0u;
static uint32_t g_group_subauth_count = 0u;
static uint32_t g_computed_sd_len = 0u;

/* Static byte loop helpers (no libc memcpy/memset). */
static void zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = src[i];
    }
}

static uint16_t read_u16_le(const uint8_t *p) {
    return (uint16_t)((uint32_t)p[0] | ((uint32_t)p[1] << 8u));
}

static uint32_t read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0]
        | ((uint32_t)p[1] << 8u)
        | ((uint32_t)p[2] << 16u)
        | ((uint32_t)p[3] << 24u);
}

static void out_clear(void) {
    g_out_len = 0u;
    g_out_buf[0] = 0u;
}

static void out_ch(uint8_t c) {
    if (g_out_len + 1u < SHOWACL_OUT_BUF_CAP) {
        g_out_buf[g_out_len] = c;
        g_out_len++;
        g_out_buf[g_out_len] = 0u;
    }
}

static void out_cstr(const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0') {
        out_ch((uint8_t)s[i]);
        i++;
    }
}

static void out_bytes(const uint8_t *s, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        out_ch(s[i]);
    }
}

static uint8_t hex_digit(uint32_t nibble) {
    nibble &= 0xFu;
    if (nibble < 10u) {
        return (uint8_t)('0' + nibble);
    }
    return (uint8_t)('a' + (nibble - 10u));
}

/* Matches printf("%x") lowercase hex with no leading zeros. */
static void out_hex(uint32_t val) {
    uint8_t tmp[8];
    uint32_t n = 0u;
    if (val == 0u) {
        out_ch('0');
        return;
    }
    while (val != 0u && n < 8u) {
        tmp[n] = hex_digit(val & 0xFu);
        val >>= 4u;
        n++;
    }
    while (n > 0u) {
        n--;
        out_ch(tmp[n]);
    }
}

/* Matches printf("%02x") and printf("%08x"). */
static void out_hex_fixed(uint32_t val, uint32_t digits) {
    uint32_t shift;
    uint32_t i;
    for (i = 0u; i < digits; i++) {
        shift = (digits - 1u - i) * 4u;
        out_ch(hex_digit((val >> shift) & 0xFu));
    }
}

/* Matches printf("%d") / printf("%u"). */
static void out_dec(uint32_t val) {
    uint8_t tmp[10];
    uint32_t n = 0u;
    if (val == 0u) {
        out_ch('0');
        return;
    }
    while (val != 0u && n < 10u) {
        tmp[n] = (uint8_t)('0' + (val % 10u));
        val /= 10u;
        n++;
    }
    while (n > 0u) {
        n--;
        out_ch(tmp[n]);
    }
}

static void reset_parsed_state(void) {
    g_last_error = SHOWACL_ERR_NONE;
    g_sd_revision = 0u;
    g_sd_control = 0u;
    g_sd_owner_off = 0u;
    g_sd_group_off = 0u;
    g_sd_sacl_off = 0u;
    g_sd_dacl_off = 0u;
    g_dacl_ace_count = 0u;
    g_sacl_ace_count = 0u;
    g_owner_subauth_count = 0u;
    g_group_subauth_count = 0u;
    g_computed_sd_len = 0u;
}

static uint32_t is_space(uint8_t c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n') ? 1u : 0u;
}

static uint32_t validate_sid(uint32_t offset, uint32_t sd_len, uint32_t *out_end) {
    uint32_t rev;
    uint32_t sub_count;
    uint32_t sid_len;
    if (offset > sd_len || sd_len - offset < 8u) {
        return 0u;
    }
    rev = g_sd_buf[offset];
    sub_count = g_sd_buf[offset + 1u];
    if (rev != SID_REVISION || sub_count > SID_MAX_SUB_AUTHORITIES) {
        return 0u;
    }
    sid_len = 8u + (sub_count * 4u);
    if (sid_len > sd_len - offset) {
        return 0u;
    }
    *out_end = offset + sid_len;
    return 1u;
}

static uint32_t validate_acl(uint32_t offset, uint32_t sd_len, uint32_t *out_end, uint32_t *out_ace_count) {
    uint32_t acl_size;
    uint32_t ace_count;
    uint32_t pos;
    uint32_t i;
    uint32_t ace_size;
    if (offset > sd_len || sd_len - offset < ACL_HEADER_SIZE) {
        return 0u;
    }
    acl_size = (uint32_t)read_u16_le(&g_sd_buf[offset + 2u]);
    ace_count = (uint32_t)read_u16_le(&g_sd_buf[offset + 4u]);
    if (acl_size < ACL_HEADER_SIZE || acl_size > sd_len - offset) {
        return 0u;
    }
    pos = ACL_HEADER_SIZE;
    for (i = 0u; i < ace_count; i++) {
        if (acl_size - pos < SHOWACL_ACE_HEADER_SIZE) {
            return 0u;
        }
        ace_size = (uint32_t)read_u16_le(&g_sd_buf[offset + pos + 2u]);
        if (ace_size < SHOWACL_ACE_HEADER_SIZE || ace_size > acl_size - pos) {
            return 0u;
        }
        pos += ace_size;
    }
    *out_end = offset + acl_size;
    *out_ace_count = ace_count;
    return 1u;
}

/*
 * Computes total self-relative SD length, matching the role of
 * RtlLengthSecurityDescriptor in base/remoteboot/showacl/showacl.c:18.
 */
static uint32_t compute_sd_length(uint32_t sd_len) {
    uint32_t max_end = SECURITY_DESCRIPTOR_MIN_LENGTH;
    uint32_t end = 0u;
    uint32_t ace_count = 0u;
    uint32_t owner_off;
    uint32_t group_off;
    uint32_t sacl_off;
    uint32_t dacl_off;
    uint32_t control;

    if (sd_len < SECURITY_DESCRIPTOR_MIN_LENGTH) {
        return 0u;
    }
    control = (uint32_t)read_u16_le(&g_sd_buf[2u]);
    if ((control & SE_SELF_RELATIVE) == 0u) {
        return 0u;
    }
    owner_off = read_u32_le(&g_sd_buf[4u]);
    group_off = read_u32_le(&g_sd_buf[8u]);
    sacl_off = read_u32_le(&g_sd_buf[12u]);
    dacl_off = read_u32_le(&g_sd_buf[16u]);

    if (owner_off != 0u && validate_sid(owner_off, sd_len, &end)) {
        if (end > max_end) {
            max_end = end;
        }
    }
    if (group_off != 0u && validate_sid(group_off, sd_len, &end)) {
        if (end > max_end) {
            max_end = end;
        }
    }
    if ((control & SE_SACL_PRESENT) != 0u && sacl_off != 0u &&
        validate_acl(sacl_off, sd_len, &end, &ace_count)) {
        if (end > max_end) {
            max_end = end;
        }
    }
    if ((control & SE_DACL_PRESENT) != 0u && dacl_off != 0u &&
        validate_acl(dacl_off, sd_len, &end, &ace_count)) {
        if (end > max_end) {
            max_end = end;
        }
    }
    return max_end;
}

static void dump_acl_section(const char *label, uint32_t acl_off, uint32_t sd_len, uint32_t *out_ace_count) {
    uint32_t acl_rev;
    uint32_t acl_size;
    uint32_t ace_count;
    uint32_t pos;
    uint32_t i;
    uint32_t j;
    uint32_t ace_type;
    uint32_t ace_flags;
    uint32_t ace_size;
    uint32_t mask;
    uint32_t end = 0u;

    if (!validate_acl(acl_off, sd_len, &end, &ace_count)) {
        g_last_error = SHOWACL_ERR_BAD_ACE_SIZE;
        return;
    }
    acl_rev = g_sd_buf[acl_off];
    acl_size = (uint32_t)read_u16_le(&g_sd_buf[acl_off + 2u]);
    *out_ace_count = ace_count;

    out_cstr("  ");
    out_cstr(label);
    out_cstr(":\n");
    out_cstr("    AclRevision = ");
    out_hex(acl_rev);
    out_cstr(", AclSize = ");
    out_hex(acl_size);
    out_cstr(", AceCount = ");
    out_hex(ace_count);
    out_ch('\n');

    pos = acl_off + ACL_HEADER_SIZE;
    for (i = 0u; i < ace_count; i++) {
        ace_type = g_sd_buf[pos];
        ace_flags = g_sd_buf[pos + 1u];
        ace_size = (uint32_t)read_u16_le(&g_sd_buf[pos + 2u]);

        out_cstr("    ACE ");
        out_dec(i);
        out_cstr(":\n");
        out_cstr("      AceType = ");
        out_hex(ace_type);
        out_cstr(", AceFlags = ");
        out_hex(ace_flags);
        out_cstr(", AceSize = ");
        out_hex(ace_size);
        out_ch('\n');

        /* showacl.c:44: if (ace->Header.AceType < ACCESS_MAX_MS_V2_ACE_TYPE) */
        if (ace_type < ACCESS_MAX_MS_V2_ACE_TYPE && ace_size >= SHOWACL_ACE_SID_START_OFFSET) {
            mask = read_u32_le(&g_sd_buf[pos + 4u]);
            out_cstr("      Mask = ");
            out_hex_fixed(mask, 8u);
            out_cstr(", Sid = ");
            for (j = SHOWACL_ACE_SID_START_OFFSET; j < ace_size; j++) {
                out_hex_fixed(g_sd_buf[pos + j], 2u);
                out_ch(' ');
            }
            out_ch('\n');
        }
        pos += ace_size;
    }
}

static void dump_sid_section(const char *label, uint32_t sid_off, uint32_t sd_len, uint32_t *out_sub_count) {
    uint32_t rev;
    uint32_t sub_count;
    uint32_t end = 0u;
    uint32_t i;
    uint32_t j;
    uint32_t sub_off;

    if (!validate_sid(sid_off, sd_len, &end)) {
        return;
    }
    rev = g_sd_buf[sid_off];
    sub_count = g_sd_buf[sid_off + 1u];
    *out_sub_count = sub_count;

    out_cstr("  ");
    out_cstr(label);
    out_cstr(" SID:\n");
    out_cstr("    Revision = ");
    out_hex(rev);
    out_cstr(", SubAuthorityCount = ");
    out_hex(sub_count);
    out_ch('\n');
    out_cstr("    IdentifierAuthority = ");
    for (j = 0u; j < 6u; j++) {
        out_hex_fixed(g_sd_buf[sid_off + 2u + j], 2u);
        out_ch(' ');
    }
    out_ch('\n');
    for (i = 0u; i < sub_count; i++) {
        sub_off = sid_off + 8u + (i * 4u);
        out_cstr("      SubAuthority ");
        out_dec(i);
        out_cstr(" = ");
        for (j = 0u; j < 4u; j++) {
            out_hex_fixed(g_sd_buf[sub_off + j], 2u);
            out_ch(' ');
        }
        out_ch('\n');
    }
}

/* Public WASM API */

WASM_EXPORT void showacl_reset(void) {
    zero_bytes(g_sd_buf, SHOWACL_SD_BUF_CAP);
    zero_bytes(g_in_buf, SHOWACL_IN_BUF_CAP);
    zero_bytes(g_argv0, SHOWACL_ARGV0_CAP);
    zero_bytes(g_path, SHOWACL_PATH_CAP);
    g_sd_len = 0u;
    g_argv0_len = 0u;
    g_path_len = 0u;
    out_clear();
    reset_parsed_state();
}

WASM_EXPORT uint32_t showacl_get_in_ptr(void) {
    return (uint32_t)(unsigned long)g_in_buf;
}

WASM_EXPORT uint32_t showacl_get_in_cap(void) {
    return SHOWACL_IN_BUF_CAP;
}

WASM_EXPORT uint32_t showacl_get_sd_buf_ptr(void) {
    return (uint32_t)(unsigned long)g_sd_buf;
}

WASM_EXPORT uint32_t showacl_get_sd_buf_cap(void) {
    return SHOWACL_SD_BUF_CAP;
}

WASM_EXPORT uint32_t showacl_get_out_ptr(void) {
    return (uint32_t)(unsigned long)g_out_buf;
}

WASM_EXPORT uint32_t showacl_get_out_len(void) {
    return g_out_len;
}

WASM_EXPORT uint32_t showacl_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT uint32_t showacl_get_sd_revision(void) {
    return g_sd_revision;
}

WASM_EXPORT uint32_t showacl_get_sd_control(void) {
    return g_sd_control;
}

WASM_EXPORT uint32_t showacl_get_dacl_ace_count(void) {
    return g_dacl_ace_count;
}

WASM_EXPORT uint32_t showacl_get_sacl_ace_count(void) {
    return g_sacl_ace_count;
}

WASM_EXPORT uint32_t showacl_get_owner_subauth_count(void) {
    return g_owner_subauth_count;
}

WASM_EXPORT uint32_t showacl_get_group_subauth_count(void) {
    return g_group_subauth_count;
}

WASM_EXPORT uint32_t showacl_get_sd_length(void) {
    return g_computed_sd_len;
}

WASM_EXPORT uint32_t showacl_get_constant(uint32_t id) {
    switch (id) {
        case SHOWACL_CONST_SD_BUF_CAP:      return SHOWACL_SD_BUF_CAP;
        case SHOWACL_CONST_READ_CONTROL:    return READ_CONTROL;
        case SHOWACL_CONST_OBJ_CASE_INSENS: return OBJ_CASE_INSENSITIVE;
        case SHOWACL_CONST_FILE_SHARE_RW:   return FILE_SHARE_READ | FILE_SHARE_WRITE;
        case SHOWACL_CONST_DACL_SEC_INFO:   return DACL_SECURITY_INFORMATION;
        case SHOWACL_CONST_SACL_SEC_INFO:   return SACL_SECURITY_INFORMATION;
        case SHOWACL_CONST_OWNER_SEC_INFO:  return OWNER_SECURITY_INFORMATION;
        case SHOWACL_CONST_GROUP_SEC_INFO:  return GROUP_SECURITY_INFORMATION;
        case SHOWACL_CONST_MAX_V2_ACE_TYPE: return ACCESS_MAX_MS_V2_ACE_TYPE;
        case SHOWACL_CONST_SE_SELF_RELATIVE:return SE_SELF_RELATIVE;
        case SHOWACL_CONST_SE_DACL_PRESENT: return SE_DACL_PRESENT;
        case SHOWACL_CONST_SE_SACL_PRESENT: return SE_SACL_PRESENT;
        default:                            return 0u;
    }
}

/*
 * Copies bytes from g_in_buf into g_sd_buf (SecurityDescriptorBuffer[512]).
 * Returns SHOWACL_ERR_NONE on success or SHOWACL_ERR_BUFFER_TOO_LARGE.
 */
WASM_EXPORT uint32_t showacl_load_sd(uint32_t len) {
    if (len > SHOWACL_SD_BUF_CAP || len > SHOWACL_IN_BUF_CAP) {
        g_last_error = SHOWACL_ERR_BUFFER_TOO_LARGE;
        return SHOWACL_ERR_BUFFER_TOO_LARGE;
    }
    zero_bytes(g_sd_buf, SHOWACL_SD_BUF_CAP);
    copy_bytes(g_sd_buf, g_in_buf, len);
    g_sd_len = len;
    g_last_error = SHOWACL_ERR_NONE;
    return SHOWACL_ERR_NONE;
}

/*
 * Parses argv[0] and argv[1] from g_in_buf[0..cmd_len).
 * Matches showacl.c:89-92: if (argc < 2) printf("usage: %s file\n", argv[0]);
 */
WASM_EXPORT uint32_t showacl_parse_cmdline(uint32_t cmd_len) {
    uint32_t i = 0u;
    uint32_t start;
    uint32_t len;

    if (cmd_len > SHOWACL_IN_BUF_CAP) {
        cmd_len = SHOWACL_IN_BUF_CAP;
    }
    out_clear();
    g_argv0_len = 0u;
    g_path_len = 0u;
    g_argv0[0] = 0u;
    g_path[0] = 0u;

    while (i < cmd_len && is_space(g_in_buf[i])) {
        i++;
    }
    start = i;
    while (i < cmd_len && !is_space(g_in_buf[i])) {
        i++;
    }
    len = i - start;
    if (len == 0u) {
        copy_bytes(g_argv0, (const uint8_t *)"showacl", 7u);
        g_argv0_len = 7u;
        g_argv0[7u] = 0u;
    } else {
        if (len >= SHOWACL_ARGV0_CAP) {
            len = SHOWACL_ARGV0_CAP - 1u;
        }
        copy_bytes(g_argv0, &g_in_buf[start], len);
        g_argv0_len = len;
        g_argv0[len] = 0u;
    }

    while (i < cmd_len && is_space(g_in_buf[i])) {
        i++;
    }
    start = i;
    while (i < cmd_len && !is_space(g_in_buf[i])) {
        i++;
    }
    len = i - start;
    if (len == 0u) {
        g_last_error = SHOWACL_ERR_USAGE;
        out_cstr("usage: ");
        out_bytes(g_argv0, g_argv0_len);
        out_cstr(" file\n");
        return SHOWACL_ERR_USAGE;
    }

    if (len >= SHOWACL_PATH_CAP) {
        len = SHOWACL_PATH_CAP - 1u;
    }
    copy_bytes(g_path, &g_in_buf[start], len);
    g_path_len = len;
    g_path[len] = 0u;
    g_last_error = SHOWACL_ERR_NONE;
    return SHOWACL_ERR_NONE;
}

/* Matches showacl.c:118-120 NtOpenFile failure formatting. */
WASM_EXPORT uint32_t showacl_format_open_error(uint32_t status, uint32_t io_status) {
    out_clear();
    if (g_argv0_len == 0u) {
        out_cstr("showacl");
    } else {
        out_bytes(g_argv0, g_argv0_len);
    }
    out_cstr(": NtOpenFile on ");
    out_bytes(g_path, g_path_len);
    out_cstr(" failed ");
    out_hex(status);
    out_ch(' ');
    out_hex(io_status);
    out_ch('\n');
    g_last_error = SHOWACL_ERR_OPEN_FAILED;
    return g_out_len;
}

/* Matches showacl.c:134-136 NtQuerySecurityObject failure formatting. */
WASM_EXPORT uint32_t showacl_format_query_error(uint32_t status, uint32_t length_needed) {
    out_clear();
    if (g_argv0_len == 0u) {
        out_cstr("showacl");
    } else {
        out_bytes(g_argv0, g_argv0_len);
    }
    out_cstr(": NtQuerySecurityObject on ");
    out_bytes(g_path, g_path_len);
    out_cstr(" failed ");
    out_hex(status);
    out_ch(' ');
    out_hex(length_needed);
    out_ch('\n');
    g_last_error = SHOWACL_ERR_QUERY_FAILED;
    return g_out_len;
}

/*
 * Faithfully ports DumpSecurityDescriptor() from base/remoteboot/showacl/showacl.c:12-77,
 * plus SACL and Group SID formatting with full bounds validation.
 */
WASM_EXPORT uint32_t showacl_dump_sd(uint32_t sd_len) {
    uint32_t end = 0u;
    uint32_t dummy_count = 0u;

    out_clear();
    reset_parsed_state();

    if (sd_len == 0u) {
        sd_len = g_sd_len;
    }
    if (sd_len > SHOWACL_SD_BUF_CAP) {
        g_last_error = SHOWACL_ERR_BUFFER_TOO_LARGE;
        return SHOWACL_ERR_BUFFER_TOO_LARGE;
    }
    if (sd_len < SECURITY_DESCRIPTOR_MIN_LENGTH) {
        g_last_error = SHOWACL_ERR_TRUNCATED_SD;
        return SHOWACL_ERR_TRUNCATED_SD;
    }

    g_sd_revision = g_sd_buf[0u];
    g_sd_control = (uint32_t)read_u16_le(&g_sd_buf[2u]);
    g_sd_owner_off = read_u32_le(&g_sd_buf[4u]);
    g_sd_group_off = read_u32_le(&g_sd_buf[8u]);
    g_sd_sacl_off = read_u32_le(&g_sd_buf[12u]);
    g_sd_dacl_off = read_u32_le(&g_sd_buf[16u]);

    if (g_sd_revision != SECURITY_DESCRIPTOR_REVISION) {
        g_last_error = SHOWACL_ERR_BAD_REVISION;
        return SHOWACL_ERR_BAD_REVISION;
    }
    if ((g_sd_control & SE_SELF_RELATIVE) == 0u) {
        g_last_error = SHOWACL_ERR_NOT_SELF_RELATIVE;
        return SHOWACL_ERR_NOT_SELF_RELATIVE;
    }

    g_computed_sd_len = compute_sd_length(sd_len);

    out_cstr("  SD:\n");
    out_cstr("  Revision = ");
    out_hex(g_sd_revision);
    out_cstr(", Control = ");
    out_hex(g_sd_control);
    out_ch('\n');
    out_cstr("  Owner = ");
    out_hex(g_sd_owner_off);
    out_cstr(", Group = ");
    out_hex(g_sd_group_off);
    out_ch('\n');
    out_cstr("  Sacl = ");
    out_hex(g_sd_sacl_off);
    out_cstr(", Dacl = ");
    out_hex(g_sd_dacl_off);
    out_ch('\n');

    if ((g_sd_control & SE_DACL_PRESENT) != 0u && g_sd_dacl_off != 0u) {
        if (!validate_acl(g_sd_dacl_off, sd_len, &end, &dummy_count)) {
            g_last_error = SHOWACL_ERR_BAD_DACL_OFFSET;
            return SHOWACL_ERR_BAD_DACL_OFFSET;
        }
        dump_acl_section("DACL", g_sd_dacl_off, sd_len, &g_dacl_ace_count);
    }

    if ((g_sd_control & SE_SACL_PRESENT) != 0u && g_sd_sacl_off != 0u) {
        if (!validate_acl(g_sd_sacl_off, sd_len, &end, &dummy_count)) {
            g_last_error = SHOWACL_ERR_BAD_SACL_OFFSET;
            return SHOWACL_ERR_BAD_SACL_OFFSET;
        }
        dump_acl_section("SACL", g_sd_sacl_off, sd_len, &g_sacl_ace_count);
    }

    if (g_sd_owner_off != 0u) {
        if (!validate_sid(g_sd_owner_off, sd_len, &end)) {
            g_last_error = SHOWACL_ERR_BAD_OWNER_SID;
            return SHOWACL_ERR_BAD_OWNER_SID;
        }
        dump_sid_section("Owner", g_sd_owner_off, sd_len, &g_owner_subauth_count);
    }

    if (g_sd_group_off != 0u) {
        if (!validate_sid(g_sd_group_off, sd_len, &end)) {
            g_last_error = SHOWACL_ERR_BAD_GROUP_SID;
            return SHOWACL_ERR_BAD_GROUP_SID;
        }
        dump_sid_section("Group", g_sd_group_off, sd_len, &g_group_subauth_count);
    }

    return g_last_error;
}

/*
 * Formats a SID at sd_offset in g_sd_buf as canonical S-<rev>-<auth>-<sub0>-...
 * Uses 32-bit arithmetic only (high 2 bytes of IdentifierAuthority formatted as
 * hex when non-zero, low 4 bytes formatted as decimal).
 */
WASM_EXPORT uint32_t showacl_format_sid_string(uint32_t sd_offset, uint32_t sd_len) {
    uint32_t end = 0u;
    uint32_t rev;
    uint32_t sub_count;
    uint32_t auth_hi;
    uint32_t auth_lo;
    uint32_t i;
    uint32_t sub;

    if (sd_len == 0u) {
        sd_len = g_sd_len;
    }
    if (sd_len > SHOWACL_SD_BUF_CAP || !validate_sid(sd_offset, sd_len, &end)) {
        out_clear();
        return 0u;
    }
    out_clear();
    rev = g_sd_buf[sd_offset];
    sub_count = g_sd_buf[sd_offset + 1u];
    auth_hi = ((uint32_t)g_sd_buf[sd_offset + 2u] << 8u) | (uint32_t)g_sd_buf[sd_offset + 3u];
    auth_lo = ((uint32_t)g_sd_buf[sd_offset + 4u] << 24u)
        | ((uint32_t)g_sd_buf[sd_offset + 5u] << 16u)
        | ((uint32_t)g_sd_buf[sd_offset + 6u] << 8u)
        | (uint32_t)g_sd_buf[sd_offset + 7u];

    out_cstr("S-");
    out_dec(rev);
    out_ch('-');
    if (auth_hi != 0u) {
        out_cstr("0x");
        out_hex(auth_hi);
        out_hex_fixed(auth_lo, 8u);
    } else {
        out_dec(auth_lo);
    }
    for (i = 0u; i < sub_count; i++) {
        sub = read_u32_le(&g_sd_buf[sd_offset + 8u + (i * 4u)]);
        out_ch('-');
        out_dec(sub);
    }
    return g_out_len;
}

/* Decodes NT ACE type (ntseapi.h) into g_out_buf. */
WASM_EXPORT uint32_t showacl_decode_ace_type(uint32_t ace_type) {
    out_clear();
    switch (ace_type) {
        case ACCESS_ALLOWED_ACE_TYPE: out_cstr("ACCESS_ALLOWED_ACE_TYPE"); break;
        case ACCESS_DENIED_ACE_TYPE:  out_cstr("ACCESS_DENIED_ACE_TYPE"); break;
        case SYSTEM_AUDIT_ACE_TYPE:   out_cstr("SYSTEM_AUDIT_ACE_TYPE"); break;
        case SYSTEM_ALARM_ACE_TYPE:   out_cstr("SYSTEM_ALARM_ACE_TYPE"); break;
        default:                      out_cstr("UNKNOWN_ACE_TYPE"); break;
    }
    return g_out_len;
}

/* Decodes NT ACE flags (ntseapi.h) into pipe-delimited names in g_out_buf. */
WASM_EXPORT uint32_t showacl_decode_ace_flags(uint32_t flags) {
    uint32_t first = 1u;
    out_clear();
    if (flags == 0u) {
        out_cstr("NONE");
        return g_out_len;
    }
    if ((flags & OBJECT_INHERIT_ACE) != 0u) {
        out_cstr("OI");
        first = 0u;
    }
    if ((flags & CONTAINER_INHERIT_ACE) != 0u) {
        if (!first) out_ch('|');
        out_cstr("CI");
        first = 0u;
    }
    if ((flags & NO_PROPAGATE_INHERIT_ACE) != 0u) {
        if (!first) out_ch('|');
        out_cstr("NP");
        first = 0u;
    }
    if ((flags & INHERIT_ONLY_ACE) != 0u) {
        if (!first) out_ch('|');
        out_cstr("IO");
        first = 0u;
    }
    if ((flags & INHERITED_ACE) != 0u) {
        if (!first) out_ch('|');
        out_cstr("ID");
        first = 0u;
    }
    if ((flags & SUCCESSFUL_ACCESS_ACE_FLAG) != 0u) {
        if (!first) out_ch('|');
        out_cstr("SA");
        first = 0u;
    }
    if ((flags & FAILED_ACCESS_ACE_FLAG) != 0u) {
        if (!first) out_ch('|');
        out_cstr("FA");
    }
    return g_out_len;
}

/* Decodes NT ACCESS_MASK standard and generic rights (ntseapi.h) into g_out_buf. */
WASM_EXPORT uint32_t showacl_decode_access_mask(uint32_t mask) {
    uint32_t first = 1u;
    out_clear();
    if ((mask & GENERIC_ALL) != 0u) {
        out_cstr("GA");
        first = 0u;
    }
    if ((mask & GENERIC_READ) != 0u) {
        if (!first) out_ch('|');
        out_cstr("GR");
        first = 0u;
    }
    if ((mask & GENERIC_WRITE) != 0u) {
        if (!first) out_ch('|');
        out_cstr("GW");
        first = 0u;
    }
    if ((mask & GENERIC_EXECUTE) != 0u) {
        if (!first) out_ch('|');
        out_cstr("GX");
        first = 0u;
    }
    if ((mask & DELETE_ACCESS) != 0u) {
        if (!first) out_ch('|');
        out_cstr("DELETE");
        first = 0u;
    }
    if ((mask & READ_CONTROL) != 0u) {
        if (!first) out_ch('|');
        out_cstr("READ_CONTROL");
        first = 0u;
    }
    if ((mask & WRITE_DAC) != 0u) {
        if (!first) out_ch('|');
        out_cstr("WRITE_DAC");
        first = 0u;
    }
    if ((mask & WRITE_OWNER) != 0u) {
        if (!first) out_ch('|');
        out_cstr("WRITE_OWNER");
        first = 0u;
    }
    if ((mask & SYNCHRONIZE) != 0u) {
        if (!first) out_ch('|');
        out_cstr("SYNCHRONIZE");
        first = 0u;
    }
    if ((mask & 0x0000FFFFu) != 0u) {
        if (!first) out_ch('|');
        out_cstr("SPEC:0x");
        out_hex_fixed(mask & 0x0000FFFFu, 4u);
        first = 0u;
    }
    if (first) {
        out_cstr("NONE");
    }
    return g_out_len;
}
