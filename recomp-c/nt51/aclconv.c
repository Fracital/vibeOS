/*
 * Standalone freestanding C -> WASM port of NT 5.1 aclconv.exe command-line
 * parser, Lanman 2.x BackAcc revision detector, LM2/HPFS access-bit to NT
 * ACCESS_MASK mapper, ACE type/inheritance helpers, ACE formatter, and stats.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/aclconv/aclconv.cxx
 *   public/sdk/inc/lmaccess.h
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Lanman 2.x access flags from public/sdk/inc/lmaccess.h */
#define LM_ACCESS_READ              0x00000001u
#define LM_ACCESS_WRITE             0x00000002u
#define LM_ACCESS_CREATE            0x00000004u
#define LM_ACCESS_EXEC              0x00000008u
#define LM_ACCESS_DELETE            0x00000010u
#define LM_ACCESS_ATRIB             0x00000020u
#define LM_ACCESS_PERM              0x00000040u
#define LM_ACCESS_ALL               0x0000007Fu
#define LM_ACCESS_GROUP             0x00008000u

/* NT ACCESS_MASK flags for files and directories (winnt.h) */
#define FILE_READ_DATA              0x00000001u
#define FILE_LIST_DIRECTORY         0x00000001u
#define FILE_WRITE_DATA             0x00000002u
#define FILE_ADD_FILE               0x00000002u
#define FILE_APPEND_DATA            0x00000004u
#define FILE_ADD_SUBDIRECTORY       0x00000004u
#define FILE_READ_EA                0x00000008u
#define FILE_WRITE_EA               0x00000010u
#define FILE_EXECUTE                0x00000020u
#define FILE_TRAVERSE               0x00000020u
#define FILE_DELETE_CHILD           0x00000040u
#define FILE_READ_ATTRIBUTES        0x00000080u
#define FILE_WRITE_ATTRIBUTES       0x00000100u
#define NT_DELETE                   0x00010000u
#define NT_READ_CONTROL             0x00020000u
#define NT_WRITE_DAC                0x00040000u
#define NT_WRITE_OWNER              0x00080000u
#define NT_SYNCHRONIZE              0x00100000u

/* NT ACE types (winnt.h) */
#define ACCESS_ALLOWED_ACE_TYPE     0x00000000u
#define ACCESS_DENIED_ACE_TYPE      0x00000001u
#define SYSTEM_AUDIT_ACE_TYPE       0x00000002u

/* NT ACE inheritance and audit flags (winnt.h) */
#define OBJECT_INHERIT_ACE          0x00000001u
#define CONTAINER_INHERIT_ACE       0x00000002u
#define NO_PROPAGATE_INHERIT_ACE    0x00000004u
#define INHERIT_ONLY_ACE            0x00000008u
#define SUCCESSFUL_ACCESS_ACE_FLAG  0x00000040u
#define FAILED_ACCESS_ACE_FLAG      0x00000080u

/* LM2.x audit mask bits (lmaccess.h aa_audit values) */
#define LM_AUDIT_OPEN               0x0001u
#define LM_AUDIT_WRITE              0x0002u
#define LM_AUDIT_DELETE             0x0004u
#define LM_AUDIT_ACL                0x0008u
#define LM_AUDIT_SUCCESS_SHIFT      0u
#define LM_AUDIT_FAILURE_SHIFT      8u

/* Conversion result codes referenced in ACLCONV::DisplayAce (aclconv.cxx) */
#define ACL_CONVERT_SUCCESS             0u
#define ACL_CONVERT_RESOURCE_NOT_FOUND  1u
#define ACL_CONVERT_ERROR               2u

#define ACE_CONVERT_SUCCESS             0u
#define ACE_CONVERT_DROPPED             1u
#define ACE_CONVERT_SID_NOT_FOUND       2u
#define ACE_CONVERT_ERROR               3u

/* BackAcc data file revision enum (ACLCONV::DetermineDataFileRevision) */
#define DATAFILE_REV_UNKNOWN        0u
#define DATAFILE_REV_LANMAN20       1u
#define DATAFILE_REV_LANMAN21       2u

/* LM2.0 and LM2.1 BackAcc recognition constants (aclconv.cxx) */
#define LM20_BACKACC_SIG_BYTE0      0x00u
#define LM20_BACKACC_SIG_BYTE1      0x00u
#define LM20_BACKACC_SIG_BYTE2      0x41u
#define LM20_BACKACC_SIG_BYTE3      0x54u
#define LM21_BACKACC_SIG_OFFSET     4u
#define LM21_BACKACC_SIG_LEN        13u
#define LM_RECOGNITION_SIZE         17u

/* On-disk record sizes used by ACLCONV::LogConversion / ReadNextAcl */
#define ACLCONV_LOG_REC_HDR_SIZE    10u
#define LM20_RES_INFO_HDR_SIZE      4u
#define LM_ACCESS_LIST_SIZE         24u

/* Switch bitmask matching ACLCONV::ParseArguments in aclconv.cxx */
#define ACLCONV_SW_HELP             0x00000001u
#define ACLCONV_SW_LIST             0x00000002u
#define ACLCONV_SW_DATA             0x00000004u
#define ACLCONV_SW_LOG              0x00000008u
#define ACLCONV_SW_NEWDRIVE         0x00000010u
#define ACLCONV_SW_DOMAIN           0x00000020u
#define ACLCONV_SW_CODEPAGE         0x00000040u
#define ACLCONV_SW_SIDLOOKUP        0x00000080u
#define ACLCONV_SW_VERBOSE          0x00000100u
#define ACLCONV_SW_RECURSE          0x00000200u

/* Parse/validation error codes */
#define ACLCONV_ERR_NONE            0u
#define ACLCONV_ERR_INVALID_SWITCH  1u
#define ACLCONV_ERR_MISSING_LOG     2u
#define ACLCONV_ERR_NEED_DATA_OR_LIST 3u
#define ACLCONV_ERR_BOTH_DATA_AND_LIST 4u
#define ACLCONV_ERR_BAD_CODEPAGE    5u
#define ACLCONV_ERR_MISSING_VALUE   6u

/* Value selector IDs for aclconv_get_value_len / aclconv_copy_value */
#define ACLCONV_VAL_DATA            0u
#define ACLCONV_VAL_LOG             1u
#define ACLCONV_VAL_NEWDRIVE        2u
#define ACLCONV_VAL_DOMAIN          3u
#define ACLCONV_VAL_SIDLOOKUP       4u

#define ACLCONV_IO_CAP              1024u
#define ACLCONV_VAL_CAP             256u
#define ACLCONV_DEFAULT_CODEPAGE    437u

static uint8_t g_io_buf[ACLCONV_IO_CAP];
static uint8_t g_data_path[ACLCONV_VAL_CAP];
static uint8_t g_log_path[ACLCONV_VAL_CAP];
static uint8_t g_new_drive[ACLCONV_VAL_CAP];
static uint8_t g_domain[ACLCONV_VAL_CAP];
static uint8_t g_sid_lookup[ACLCONV_VAL_CAP];

static uint32_t g_data_len;
static uint32_t g_log_len;
static uint32_t g_new_drive_len;
static uint32_t g_domain_len;
static uint32_t g_sid_lookup_len;

static uint32_t g_flags;
static uint32_t g_error_code;
static uint32_t g_codepage;
static uint32_t g_revision;

/* Conversion statistics counters */
static uint32_t g_stat_resources;
static uint32_t g_stat_aces;
static uint32_t g_stat_converted;
static uint32_t g_stat_denied;
static uint32_t g_stat_dropped;
static uint32_t g_stat_sid_missing;
static uint32_t g_stat_errors;
static uint32_t g_stat_groups;
static uint32_t g_stat_users;

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint32_t copy_bytes(uint8_t *dst, uint32_t dst_cap, const uint8_t *src, uint32_t n) {
    uint32_t i;
    uint32_t count = (n < dst_cap) ? n : dst_cap;
    for (i = 0u; i < count; i++) {
        dst[i] = src[i];
    }
    return count;
}

static uint8_t ascii_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t streq_ci_lit(const uint8_t *s, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (i >= len) {
            return 0u;
        }
        if (ascii_upper(s[i]) != ascii_upper((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == len) ? 1u : 0u;
}

static uint32_t starts_with_ci_lit(const uint8_t *s, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (i >= len) {
            return 0u;
        }
        if (ascii_upper(s[i]) != ascii_upper((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return i;
}

static uint32_t parse_u32(const uint8_t *s, uint32_t len, uint32_t *ok) {
    uint32_t i;
    uint32_t val = 0u;
    if (len == 0u) {
        *ok = 0u;
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = s[i];
        if (c < (uint8_t)'0' || c > (uint8_t)'9') {
            *ok = 0u;
            return 0u;
        }
        val = val * 10u + (uint32_t)(c - (uint8_t)'0');
    }
    *ok = 1u;
    return val;
}

static uint32_t is_valid_codepage(uint32_t cp) {
    if (cp == 437u || cp == 850u || cp == 852u || cp == 866u ||
        cp == 932u || cp == 936u || cp == 949u || cp == 950u ||
        cp == 1250u || cp == 1251u || cp == 1252u || cp == 1253u ||
        cp == 1254u || cp == 1255u || cp == 1256u || cp == 1257u ||
        cp == 1258u || cp == 65001u) {
        return 1u;
    }
    return 0u;
}

static uint32_t append_lit(uint32_t pos, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0' && pos < ACLCONV_IO_CAP) {
        g_io_buf[pos++] = (uint8_t)lit[i++];
    }
    return pos;
}

static uint32_t append_byte(uint32_t pos, uint8_t b) {
    if (pos < ACLCONV_IO_CAP) {
        g_io_buf[pos++] = b;
    }
    return pos;
}

WASM_EXPORT void aclconv_reset(void) {
    zero_bytes(g_io_buf, ACLCONV_IO_CAP);
    zero_bytes(g_data_path, ACLCONV_VAL_CAP);
    zero_bytes(g_log_path, ACLCONV_VAL_CAP);
    zero_bytes(g_new_drive, ACLCONV_VAL_CAP);
    zero_bytes(g_domain, ACLCONV_VAL_CAP);
    zero_bytes(g_sid_lookup, ACLCONV_VAL_CAP);
    g_data_len = 0u;
    g_log_len = 0u;
    g_new_drive_len = 0u;
    g_domain_len = 0u;
    g_sid_lookup_len = 0u;
    g_flags = 0u;
    g_error_code = ACLCONV_ERR_NONE;
    g_codepage = ACLCONV_DEFAULT_CODEPAGE;
    g_revision = DATAFILE_REV_UNKNOWN;
    g_stat_resources = 0u;
    g_stat_aces = 0u;
    g_stat_converted = 0u;
    g_stat_denied = 0u;
    g_stat_dropped = 0u;
    g_stat_sid_missing = 0u;
    g_stat_errors = 0u;
    g_stat_groups = 0u;
    g_stat_users = 0u;
}

WASM_EXPORT uint8_t *aclconv_io_ptr(void) {
    return g_io_buf;
}

WASM_EXPORT uint32_t aclconv_io_cap(void) {
    return ACLCONV_IO_CAP;
}

/*
 * Parse switches from g_io_buf[0..len), matching ACLCONV::ParseArguments in
 * base/fs/utils/aclconv/aclconv.cxx (case-insensitive switches).
 * Returns 1 on valid command line (or /?), 0 on error.
 */
WASM_EXPORT uint32_t aclconv_parse_cmdline(uint32_t len) {
    uint32_t pos = 0u;
    uint32_t prefix;
    uint32_t ok;

    if (len > ACLCONV_IO_CAP) {
        len = ACLCONV_IO_CAP;
    }

    g_flags = 0u;
    g_error_code = ACLCONV_ERR_NONE;
    g_codepage = ACLCONV_DEFAULT_CODEPAGE;
    g_data_len = 0u;
    g_log_len = 0u;
    g_new_drive_len = 0u;
    g_domain_len = 0u;
    g_sid_lookup_len = 0u;

    while (pos < len) {
        uint32_t tok_start;
        uint32_t tok_end;
        uint32_t tok_len;
        const uint8_t *tok;

        while (pos < len && is_space(g_io_buf[pos])) {
            pos++;
        }
        if (pos >= len) {
            break;
        }

        tok_start = pos;
        while (pos < len && !is_space(g_io_buf[pos])) {
            pos++;
        }
        tok_end = pos;
        tok_len = tok_end - tok_start;
        tok = g_io_buf + tok_start;

        if (streq_ci_lit(tok, tok_len, "/?")) {
            g_flags |= ACLCONV_SW_HELP;
        } else if (streq_ci_lit(tok, tok_len, "/LIST")) {
            g_flags |= ACLCONV_SW_LIST;
        } else if (streq_ci_lit(tok, tok_len, "/V")) {
            g_flags |= ACLCONV_SW_VERBOSE;
        } else if (streq_ci_lit(tok, tok_len, "/R")) {
            g_flags |= ACLCONV_SW_RECURSE;
        } else if ((prefix = starts_with_ci_lit(tok, tok_len, "/DATA:")) > 0u) {
            if (tok_len <= prefix) {
                g_error_code = ACLCONV_ERR_MISSING_VALUE;
                return 0u;
            }
            g_flags |= ACLCONV_SW_DATA;
            g_data_len = copy_bytes(g_data_path, ACLCONV_VAL_CAP, tok + prefix, tok_len - prefix);
        } else if ((prefix = starts_with_ci_lit(tok, tok_len, "/LOG:")) > 0u) {
            if (tok_len <= prefix) {
                g_error_code = ACLCONV_ERR_MISSING_VALUE;
                return 0u;
            }
            g_flags |= ACLCONV_SW_LOG;
            g_log_len = copy_bytes(g_log_path, ACLCONV_VAL_CAP, tok + prefix, tok_len - prefix);
        } else if ((prefix = starts_with_ci_lit(tok, tok_len, "/NEWDRIVE:")) > 0u) {
            if (tok_len <= prefix) {
                g_error_code = ACLCONV_ERR_MISSING_VALUE;
                return 0u;
            }
            g_flags |= ACLCONV_SW_NEWDRIVE;
            g_new_drive_len = copy_bytes(g_new_drive, ACLCONV_VAL_CAP, tok + prefix, tok_len - prefix);
        } else if ((prefix = starts_with_ci_lit(tok, tok_len, "/DOMAIN:")) > 0u) {
            if (tok_len <= prefix) {
                g_error_code = ACLCONV_ERR_MISSING_VALUE;
                return 0u;
            }
            g_flags |= ACLCONV_SW_DOMAIN;
            g_domain_len = copy_bytes(g_domain, ACLCONV_VAL_CAP, tok + prefix, tok_len - prefix);
        } else if ((prefix = starts_with_ci_lit(tok, tok_len, "/SIDLOOKUP:")) > 0u) {
            if (tok_len <= prefix) {
                g_error_code = ACLCONV_ERR_MISSING_VALUE;
                return 0u;
            }
            g_flags |= ACLCONV_SW_SIDLOOKUP;
            g_sid_lookup_len = copy_bytes(g_sid_lookup, ACLCONV_VAL_CAP, tok + prefix, tok_len - prefix);
        } else if ((prefix = starts_with_ci_lit(tok, tok_len, "/CODEPAGE:")) > 0u) {
            uint32_t cp;
            if (tok_len <= prefix) {
                g_error_code = ACLCONV_ERR_MISSING_VALUE;
                return 0u;
            }
            cp = parse_u32(tok + prefix, tok_len - prefix, &ok);
            if (!ok || !is_valid_codepage(cp)) {
                g_error_code = ACLCONV_ERR_BAD_CODEPAGE;
                return 0u;
            }
            g_flags |= ACLCONV_SW_CODEPAGE;
            g_codepage = cp;
        } else if (tok[0] == (uint8_t)'/') {
            g_error_code = ACLCONV_ERR_INVALID_SWITCH;
            return 0u;
        }
        /* Non-switch token (program name) is ignored, matching ProgramNameArgument "*". */
    }

    if ((g_flags & ACLCONV_SW_HELP) != 0u) {
        return 1u;
    }

    if ((g_flags & ACLCONV_SW_LOG) == 0u) {
        g_error_code = ACLCONV_ERR_MISSING_LOG;
        return 0u;
    }

    if ((g_flags & ACLCONV_SW_DATA) == 0u && (g_flags & ACLCONV_SW_LIST) == 0u) {
        g_error_code = ACLCONV_ERR_NEED_DATA_OR_LIST;
        return 0u;
    }

    if ((g_flags & ACLCONV_SW_DATA) != 0u && (g_flags & ACLCONV_SW_LIST) != 0u) {
        g_error_code = ACLCONV_ERR_BOTH_DATA_AND_LIST;
        return 0u;
    }

    return 1u;
}

WASM_EXPORT uint32_t aclconv_get_flags(void) {
    return g_flags;
}

WASM_EXPORT uint32_t aclconv_get_error_code(void) {
    return g_error_code;
}

WASM_EXPORT uint32_t aclconv_get_codepage(void) {
    return g_codepage;
}

WASM_EXPORT uint32_t aclconv_is_list_mode(void) {
    return ((g_flags & ACLCONV_SW_LIST) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t aclconv_get_value_len(uint32_t kind) {
    if (kind == ACLCONV_VAL_DATA) return g_data_len;
    if (kind == ACLCONV_VAL_LOG) return g_log_len;
    if (kind == ACLCONV_VAL_NEWDRIVE) return g_new_drive_len;
    if (kind == ACLCONV_VAL_DOMAIN) return g_domain_len;
    if (kind == ACLCONV_VAL_SIDLOOKUP) return g_sid_lookup_len;
    return 0u;
}

WASM_EXPORT uint32_t aclconv_copy_value(uint32_t kind) {
    if (kind == ACLCONV_VAL_DATA) return copy_bytes(g_io_buf, ACLCONV_IO_CAP, g_data_path, g_data_len);
    if (kind == ACLCONV_VAL_LOG) return copy_bytes(g_io_buf, ACLCONV_IO_CAP, g_log_path, g_log_len);
    if (kind == ACLCONV_VAL_NEWDRIVE) return copy_bytes(g_io_buf, ACLCONV_IO_CAP, g_new_drive, g_new_drive_len);
    if (kind == ACLCONV_VAL_DOMAIN) return copy_bytes(g_io_buf, ACLCONV_IO_CAP, g_domain, g_domain_len);
    if (kind == ACLCONV_VAL_SIDLOOKUP) return copy_bytes(g_io_buf, ACLCONV_IO_CAP, g_sid_lookup, g_sid_lookup_len);
    return 0u;
}

/*
 * Detect BackAcc data file revision from header bytes in g_io_buf[0..len),
 * matching ACLCONV::DetermineDataFileRevision in aclconv.cxx.
 */
WASM_EXPORT uint32_t aclconv_detect_revision(uint32_t len) {
    static const char lm21_sig[] = "LM210 BACKACC";
    uint32_t i;
    uint32_t match = 1u;

    g_revision = DATAFILE_REV_UNKNOWN;

    if (len < LM_RECOGNITION_SIZE) {
        return DATAFILE_REV_UNKNOWN;
    }

    if (g_io_buf[0] == LM20_BACKACC_SIG_BYTE0 &&
        g_io_buf[1] == LM20_BACKACC_SIG_BYTE1 &&
        g_io_buf[2] == LM20_BACKACC_SIG_BYTE2 &&
        g_io_buf[3] == LM20_BACKACC_SIG_BYTE3) {
        g_revision = DATAFILE_REV_LANMAN20;
        return g_revision;
    }

    for (i = 0u; i < LM21_BACKACC_SIG_LEN; i++) {
        if (g_io_buf[LM21_BACKACC_SIG_OFFSET + i] != (uint8_t)lm21_sig[i]) {
            match = 0u;
            break;
        }
    }

    if (match != 0u) {
        g_revision = DATAFILE_REV_LANMAN21;
    }

    return g_revision;
}

WASM_EXPORT uint32_t aclconv_get_revision(void) {
    return g_revision;
}

/*
 * Map Lanman 2.x / HPFS access bits (public/sdk/inc/lmaccess.h) to NT
 * ACCESS_MASK rights for a file (is_dir == 0) or directory (is_dir != 0).
 * No-access ACEs ((lm_access & ~LM_ACCESS_GROUP) == 0) return 0.
 */
WASM_EXPORT uint32_t aclconv_lm_to_nt_mask(uint32_t lm_access, uint32_t is_dir) {
    uint32_t rights = lm_access & ~LM_ACCESS_GROUP;
    uint32_t mask = 0u;

    if (rights == 0u) {
        return 0u;
    }

    if ((rights & LM_ACCESS_READ) != 0u) {
        mask |= FILE_READ_DATA | FILE_READ_EA | FILE_READ_ATTRIBUTES |
                NT_READ_CONTROL | NT_SYNCHRONIZE;
    }
    if ((rights & LM_ACCESS_WRITE) != 0u) {
        mask |= FILE_WRITE_DATA | FILE_APPEND_DATA | FILE_WRITE_EA |
                FILE_WRITE_ATTRIBUTES | NT_SYNCHRONIZE;
    }
    if ((rights & LM_ACCESS_CREATE) != 0u && is_dir != 0u) {
        mask |= FILE_ADD_FILE | FILE_ADD_SUBDIRECTORY | FILE_WRITE_EA |
                FILE_WRITE_ATTRIBUTES | NT_SYNCHRONIZE;
    }
    if ((rights & LM_ACCESS_EXEC) != 0u) {
        mask |= FILE_EXECUTE | FILE_READ_ATTRIBUTES | NT_READ_CONTROL |
                NT_SYNCHRONIZE;
    }
    if ((rights & LM_ACCESS_DELETE) != 0u) {
        mask |= NT_DELETE;
        if (is_dir != 0u) {
            mask |= FILE_DELETE_CHILD;
        }
    }
    if ((rights & LM_ACCESS_ATRIB) != 0u) {
        mask |= FILE_WRITE_ATTRIBUTES | FILE_WRITE_EA;
    }
    if ((rights & LM_ACCESS_PERM) != 0u) {
        mask |= NT_WRITE_DAC | NT_WRITE_OWNER | NT_READ_CONTROL;
    }

    return mask;
}

/*
 * Return NT ACE type for a Lanman 2.x acl_access field:
 * no-access entries map to ACCESS_DENIED_ACE_TYPE, others to ACCESS_ALLOWED_ACE_TYPE.
 */
WASM_EXPORT uint32_t aclconv_lm_to_ace_type(uint32_t lm_access) {
    if ((lm_access & ~LM_ACCESS_GROUP) == 0u) {
        return ACCESS_DENIED_ACE_TYPE;
    }
    return ACCESS_ALLOWED_ACE_TYPE;
}

/*
 * Compute NT ACE inheritance flags for container conversion.
 */
WASM_EXPORT uint32_t aclconv_ace_inherit_flags(
    uint32_t is_dir,
    uint32_t inherit_objects,
    uint32_t inherit_containers,
    uint32_t inherit_only,
    uint32_t no_propagate) {
    uint32_t flags = 0u;
    if (is_dir == 0u) {
        return 0u;
    }
    if (inherit_objects != 0u) {
        flags |= OBJECT_INHERIT_ACE;
    }
    if (inherit_containers != 0u) {
        flags |= CONTAINER_INHERIT_ACE;
    }
    if (inherit_only != 0u) {
        flags |= INHERIT_ONLY_ACE;
    }
    if (no_propagate != 0u) {
        flags |= NO_PROPAGATE_INHERIT_ACE;
    }
    return flags;
}

/*
 * Map Lanman 2.x audit bits to NT SYSTEM_AUDIT_ACE header flags.
 */
WASM_EXPORT uint32_t aclconv_lm_audit_to_ace_flags(uint32_t lm_audit_mask) {
    uint32_t flags = 0u;
    uint32_t succ = (lm_audit_mask >> LM_AUDIT_SUCCESS_SHIFT) & 0xFFu;
    uint32_t fail = (lm_audit_mask >> LM_AUDIT_FAILURE_SHIFT) & 0xFFu;

    if (succ != 0u) {
        flags |= SUCCESSFUL_ACCESS_ACE_FLAG;
    }
    if (fail != 0u) {
        flags |= FAILED_ACCESS_ACE_FLAG;
    }
    return flags;
}

/*
 * Map Lanman 2.x audit bits to NT ACCESS_MASK for a SYSTEM_AUDIT_ACE.
 */
WASM_EXPORT uint32_t aclconv_lm_audit_to_nt_mask(uint32_t lm_audit_mask) {
    uint32_t bits = (lm_audit_mask & 0xFFu) | ((lm_audit_mask >> 8u) & 0xFFu);
    uint32_t mask = 0u;

    if ((bits & LM_AUDIT_OPEN) != 0u) {
        mask |= FILE_READ_DATA | FILE_EXECUTE;
    }
    if ((bits & LM_AUDIT_WRITE) != 0u) {
        mask |= FILE_WRITE_DATA | FILE_APPEND_DATA;
    }
    if ((bits & LM_AUDIT_DELETE) != 0u) {
        mask |= NT_DELETE;
    }
    if ((bits & LM_AUDIT_ACL) != 0u) {
        mask |= NT_WRITE_DAC | NT_WRITE_OWNER;
    }
    return mask;
}

/*
 * Format a single ACE conversion result into g_io_buf, matching the fields
 * displayed by ACLCONV::DisplayAce (aclconv.cxx). Caller places the ASCII
 * user/group name in g_io_buf[0..name_len) before calling.
 * Returns formatted byte length.
 */
WASM_EXPORT uint32_t aclconv_format_ace(
    uint32_t acl_code,
    uint32_t ace_code,
    uint32_t lm_access,
    uint32_t name_len) {
    uint8_t name_tmp[ACLCONV_VAL_CAP];
    uint32_t nlen;
    uint32_t pos = 0u;
    uint32_t rights = lm_access & ~LM_ACCESS_GROUP;

    nlen = copy_bytes(name_tmp, ACLCONV_VAL_CAP, g_io_buf, name_len);

    if ((lm_access & LM_ACCESS_GROUP) != 0u) {
        pos = append_byte(pos, (uint8_t)'*');
    }
    pos += copy_bytes(g_io_buf + pos, ACLCONV_IO_CAP - pos, name_tmp, nlen);
    pos = append_byte(pos, (uint8_t)' ');

    if (rights == 0u) {
        pos = append_lit(pos, "NONE");
    } else {
        if ((rights & LM_ACCESS_READ) != 0u)   pos = append_byte(pos, (uint8_t)'R');
        if ((rights & LM_ACCESS_WRITE) != 0u)  pos = append_byte(pos, (uint8_t)'W');
        if ((rights & LM_ACCESS_CREATE) != 0u) pos = append_byte(pos, (uint8_t)'C');
        if ((rights & LM_ACCESS_EXEC) != 0u)   pos = append_byte(pos, (uint8_t)'X');
        if ((rights & LM_ACCESS_DELETE) != 0u) pos = append_byte(pos, (uint8_t)'D');
        if ((rights & LM_ACCESS_ATRIB) != 0u)  pos = append_byte(pos, (uint8_t)'A');
        if ((rights & LM_ACCESS_PERM) != 0u)   pos = append_byte(pos, (uint8_t)'P');
    }

    pos = append_byte(pos, (uint8_t)' ');

    if (acl_code != ACL_CONVERT_SUCCESS) {
        if (acl_code == ACL_CONVERT_RESOURCE_NOT_FOUND) {
            pos = append_lit(pos, "NOT_FOUND");
        } else {
            pos = append_lit(pos, "ERROR");
        }
    } else {
        if (ace_code == ACE_CONVERT_SUCCESS) {
            pos = append_lit(pos, "CONVERTED");
        } else if (ace_code == ACE_CONVERT_DROPPED) {
            pos = append_lit(pos, "DROPPED");
        } else if (ace_code == ACE_CONVERT_SID_NOT_FOUND) {
            pos = append_lit(pos, "SID_NOT_FOUND");
        } else {
            pos = append_lit(pos, "ERROR");
        }
    }

    return pos;
}

/*
 * Record one resource or ACE conversion outcome into the stats counters.
 * If new_resource != 0, increments g_stat_resources.
 */
WASM_EXPORT void aclconv_record_conversion(
    uint32_t new_resource,
    uint32_t acl_code,
    uint32_t ace_code,
    uint32_t lm_access) {
    if (new_resource != 0u) {
        g_stat_resources++;
    }
    g_stat_aces++;

    if ((lm_access & LM_ACCESS_GROUP) != 0u) {
        g_stat_groups++;
    } else {
        g_stat_users++;
    }

    if ((lm_access & ~LM_ACCESS_GROUP) == 0u) {
        g_stat_denied++;
    }

    if (acl_code != ACL_CONVERT_SUCCESS) {
        g_stat_errors++;
    } else if (ace_code == ACE_CONVERT_SUCCESS) {
        g_stat_converted++;
    } else if (ace_code == ACE_CONVERT_DROPPED) {
        g_stat_dropped++;
    } else if (ace_code == ACE_CONVERT_SID_NOT_FOUND) {
        g_stat_sid_missing++;
    } else {
        g_stat_errors++;
    }
}

WASM_EXPORT uint32_t aclconv_stat_resources(void)   { return g_stat_resources; }
WASM_EXPORT uint32_t aclconv_stat_aces(void)        { return g_stat_aces; }
WASM_EXPORT uint32_t aclconv_stat_converted(void)   { return g_stat_converted; }
WASM_EXPORT uint32_t aclconv_stat_denied(void)      { return g_stat_denied; }
WASM_EXPORT uint32_t aclconv_stat_dropped(void)     { return g_stat_dropped; }
WASM_EXPORT uint32_t aclconv_stat_sid_missing(void) { return g_stat_sid_missing; }
WASM_EXPORT uint32_t aclconv_stat_errors(void)      { return g_stat_errors; }
WASM_EXPORT uint32_t aclconv_stat_groups(void)      { return g_stat_groups; }
WASM_EXPORT uint32_t aclconv_stat_users(void)       { return g_stat_users; }

/*
 * Record byte size helpers matching ACLCONV::LogConversion and
 * ACLCONV::ReadNextAcl (LM 2.0 path) in aclconv.cxx.
 */
WASM_EXPORT uint32_t aclconv_log_record_size(uint32_t name_chars, uint32_t ace_count) {
    uint32_t size = ACLCONV_LOG_REC_HDR_SIZE;
    size += (name_chars + 1u) * 2u;
    size += ace_count * (4u + LM_ACCESS_LIST_SIZE);
    return size;
}

WASM_EXPORT uint32_t aclconv_lm20_record_size(uint32_t name_len, uint32_t ace_count) {
    return LM20_RES_INFO_HDR_SIZE + name_len + ace_count * LM_ACCESS_LIST_SIZE;
}
