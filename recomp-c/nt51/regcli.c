/*
 * Standalone freestanding C -> WASM port of Windows NT 5.1 reg.exe CLI
 * parser and validator.
 *
 * Source references:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/reg/appvars.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/reg/reg.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/reg/reg.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/reg/add.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/reg/compare.h
 */

#include <stdint.h>

#ifdef __wasm__
#define REGCLI_EXPORT __attribute__((used, visibility("default")))
#else
#define REGCLI_EXPORT
#endif

/* Win32 error success code */
#define REGCLI_ERROR_SUCCESS 0u

/* Operation flags from appvars.h (note: 3 is intentionally unused in NT 5.1) */
#define REGCLI_OP_NOOPERATION 0u  /* REG_NOOPERATION */
#define REGCLI_OP_QUERY       1u  /* REG_QUERY */
#define REGCLI_OP_ADD         2u  /* REG_ADD */
#define REGCLI_OP_DELETE      4u  /* REG_DELETE */
#define REGCLI_OP_COPY        5u  /* REG_COPY */
#define REGCLI_OP_SAVE        6u  /* REG_SAVE */
#define REGCLI_OP_RESTORE     7u  /* REG_RESTORE */
#define REGCLI_OP_LOAD        8u  /* REG_LOAD */
#define REGCLI_OP_UNLOAD      9u  /* REG_UNLOAD */
#define REGCLI_OP_COMPARE     10u /* REG_COMPARE */
#define REGCLI_OP_EXPORT      11u /* REG_EXPORT */
#define REGCLI_OP_IMPORT      12u /* REG_IMPORT */

/* REG_STATUS return codes from appvars.h */
#define REGCLI_STATUS_TOMANYPARAMS     50000u /* REG_STATUS_TOMANYPARAMS */
#define REGCLI_STATUS_TOFEWPARAMS      50001u /* REG_STATUS_TOFEWPARAMS */
#define REGCLI_STATUS_INVALIDPARAMS    50002u /* REG_STATUS_INVALIDPARAMS */
#define REGCLI_STATUS_BADOPERATION     50003u /* REG_STATUS_BADOPERATION */
#define REGCLI_STATUS_HELP             50004u /* REG_STATUS_HELP */
#define REGCLI_STATUS_NONREMOTABLEROOT 50005u /* REG_STATUS_NONREMOTABLEROOT */
#define REGCLI_STATUS_NONLOADABLEROOT  50006u /* REG_STATUS_NONLOADABLEROOT */
#define REGCLI_STATUS_COPYTOSELF       50007u /* REG_STATUS_COPYTOSELF */
#define REGCLI_STATUS_BADKEYNAME       50008u /* REG_STATUS_BADKEYNAME */
#define REGCLI_STATUS_NOKEYNAME        50009u /* REG_STATUS_NOKEYNAME */
#define REGCLI_STATUS_COMPARESELF      50010u /* REG_STATUS_COMPARESELF */
#define REGCLI_STATUS_BADFILEFORMAT    50011u /* REG_STATUS_BADFILEFORMAT */
#define REGCLI_STATUS_NONREMOTABLE     50012u /* REG_STATUS_NONREMOTABLE */

/* Compare print/output types from appvars.h */
#define REGCLI_PRINTTYPE_SAME  0u /* PRINTTYPE_SAME */
#define REGCLI_PRINTTYPE_LEFT  1u /* PRINTTYPE_LEFT */
#define REGCLI_PRINTTYPE_RIGHT 2u /* PRINTTYPE_RIGHT */

#define REGCLI_OUTPUTTYPE_NONE 0u /* OUTPUTTYPE_NONE */
#define REGCLI_OUTPUTTYPE_DIFF 1u /* OUTPUTTYPE_DIFF */
#define REGCLI_OUTPUTTYPE_SAME 2u /* OUTPUTTYPE_SAME */
#define REGCLI_OUTPUTTYPE_ALL  3u /* OUTPUTTYPE_ALL */

/* Predefined Win32 root key handles used in ParseKeyName (reg.c) */
#define REGCLI_HKEY_CLASSES_ROOT   0x80000000u /* HKEY_CLASSES_ROOT */
#define REGCLI_HKEY_CURRENT_USER   0x80000001u /* HKEY_CURRENT_USER */
#define REGCLI_HKEY_LOCAL_MACHINE  0x80000002u /* HKEY_LOCAL_MACHINE */
#define REGCLI_HKEY_USERS          0x80000003u /* HKEY_USERS */
#define REGCLI_HKEY_CURRENT_CONFIG 0x80000005u /* HKEY_CURRENT_CONFIG */

/* Win32 registry data types referenced by appvars.h and IsRegDataType (reg.c) */
#define REGCLI_TYPE_NONE                0u  /* REG_NONE */
#define REGCLI_TYPE_SZ                  1u  /* REG_SZ */
#define REGCLI_TYPE_EXPAND_SZ           2u  /* REG_EXPAND_SZ */
#define REGCLI_TYPE_BINARY              3u  /* REG_BINARY */
#define REGCLI_TYPE_DWORD               4u  /* REG_DWORD */
#define REGCLI_TYPE_DWORD_LITTLE_ENDIAN 4u  /* REG_DWORD_LITTLE_ENDIAN */
#define REGCLI_TYPE_DWORD_BIG_ENDIAN    5u  /* REG_DWORD_BIG_ENDIAN */
#define REGCLI_TYPE_LINK                6u  /* REG_LINK */
#define REGCLI_TYPE_MULTI_SZ            7u  /* REG_MULTI_SZ */
#define REGCLI_TYPE_RESOURCE_LIST       8u  /* REG_RESOURCE_LIST */
#define REGCLI_TYPE_INVALID             0xFFFFFFFFu

/* Static linear-memory buffers (keeps wasm stack well under 64 KiB) */
#define REGCLI_BUF_CAP 2048u /* matches LENGTH_USAGE in appvars.h */
#define REGCLI_OUT_CAP 1024u

static uint8_t g_in_buf[REGCLI_BUF_CAP];
static uint8_t g_out_buf[REGCLI_OUT_CAP];
static uint32_t g_out_len;

/* Last parsed state mirroring APPVARS fields from appvars.h */
static uint32_t g_last_op;
static uint32_t g_last_status;
static uint32_t g_last_root;
static uint32_t g_last_remote;
static uint32_t g_last_machine_len;
static uint32_t g_last_subkey_len;
static uint32_t g_last_type;
static uint32_t g_last_dword;
static uint32_t g_last_multi_sz_count;

/* Cumulative validation statistics */
static uint32_t g_stat_ops;
static uint32_t g_stat_keys_ok;
static uint32_t g_stat_keys_err;
static uint32_t g_stat_data_ok;
static uint32_t g_stat_data_err;
static uint32_t g_stat_hex_bytes;

static void regcli_zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint8_t regcli_to_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t regcli_str_eq_ci(uint32_t off, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (i < len && lit[i] != '\0') {
        if (regcli_to_upper(g_in_buf[off + i]) != regcli_to_upper((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    if (i == len && lit[i] == '\0') {
        return 1u;
    }
    return 0u;
}

static uint32_t regcli_hex_digit(uint8_t c) {
    if (c >= (uint8_t)'0' && c <= (uint8_t)'9') {
        return (uint32_t)(c - (uint8_t)'0');
    }
    if (c >= (uint8_t)'a' && c <= (uint8_t)'f') {
        return (uint32_t)(c - (uint8_t)'a' + 10u);
    }
    if (c >= (uint8_t)'A' && c <= (uint8_t)'F') {
        return (uint32_t)(c - (uint8_t)'A' + 10u);
    }
    return 0xFFFFFFFFu;
}

REGCLI_EXPORT void regcli_reset(void) {
    regcli_zero_bytes(g_in_buf, REGCLI_BUF_CAP);
    regcli_zero_bytes(g_out_buf, REGCLI_OUT_CAP);
    g_out_len = 0u;
    g_last_op = REGCLI_OP_NOOPERATION;
    g_last_status = REGCLI_ERROR_SUCCESS;
    g_last_root = 0u;
    g_last_remote = 0u;
    g_last_machine_len = 0u;
    g_last_subkey_len = 0u;
    g_last_type = REGCLI_TYPE_SZ; /* InitAppVars default in reg.c */
    g_last_dword = 0u;
    g_last_multi_sz_count = 0u;
    g_stat_ops = 0u;
    g_stat_keys_ok = 0u;
    g_stat_keys_err = 0u;
    g_stat_data_ok = 0u;
    g_stat_data_err = 0u;
    g_stat_hex_bytes = 0u;
}

REGCLI_EXPORT uint32_t regcli_get_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_in_buf;
}

REGCLI_EXPORT uint32_t regcli_get_buf_cap(void) {
    return REGCLI_BUF_CAP;
}

REGCLI_EXPORT uint32_t regcli_get_out_ptr(void) {
    return (uint32_t)(uintptr_t)g_out_buf;
}

REGCLI_EXPORT uint32_t regcli_get_out_len(void) {
    return g_out_len;
}

REGCLI_EXPORT void regcli_set_buf_byte(uint32_t idx, uint8_t val) {
    if (idx < REGCLI_BUF_CAP) {
        g_in_buf[idx] = val;
    }
}

REGCLI_EXPORT uint32_t regcli_get_out_byte(uint32_t idx) {
    if (idx < REGCLI_OUT_CAP) {
        return (uint32_t)g_out_buf[idx];
    }
    return 0u;
}

/* Matches help checks in ParseRegCmdLine (reg.c): -?, /?, -h, /h */
REGCLI_EXPORT uint32_t regcli_is_help_flag(uint32_t len) {
    if (len != 2u || len > REGCLI_BUF_CAP) {
        return 0u;
    }
    if (g_in_buf[0] == (uint8_t)'-' || g_in_buf[0] == (uint8_t)'/') {
        uint8_t c = regcli_to_upper(g_in_buf[1]);
        if (c == (uint8_t)'?' || c == (uint8_t)'H') {
            return 1u;
        }
    }
    return 0u;
}

/*
 * Matches ParseRegCmdLine (reg.c) operation classification against STR_*
 * constants in appvars.h. Returns REG_QUERY..REG_IMPORT, REG_STATUS_HELP,
 * or REG_STATUS_BADOPERATION.
 */
REGCLI_EXPORT uint32_t regcli_classify_op(uint32_t len) {
    uint32_t op = REGCLI_STATUS_BADOPERATION;

    if (len > REGCLI_BUF_CAP) {
        g_last_op = REGCLI_OP_NOOPERATION;
        g_last_status = REGCLI_STATUS_INVALIDPARAMS;
        return REGCLI_STATUS_INVALIDPARAMS;
    }

    g_stat_ops++;

    if (len == 0u) {
        g_last_op = REGCLI_OP_NOOPERATION;
        g_last_status = REGCLI_STATUS_HELP;
        return REGCLI_STATUS_HELP;
    }

    if (regcli_str_eq_ci(0u, len, "QUERY")) {
        op = REGCLI_OP_QUERY;
    } else if (regcli_str_eq_ci(0u, len, "ADD")) {
        op = REGCLI_OP_ADD;
    } else if (regcli_str_eq_ci(0u, len, "DELETE")) {
        op = REGCLI_OP_DELETE;
    } else if (regcli_str_eq_ci(0u, len, "COPY")) {
        op = REGCLI_OP_COPY;
    } else if (regcli_str_eq_ci(0u, len, "SAVE")) {
        op = REGCLI_OP_SAVE;
    } else if (regcli_str_eq_ci(0u, len, "RESTORE")) {
        op = REGCLI_OP_RESTORE;
    } else if (regcli_str_eq_ci(0u, len, "LOAD")) {
        op = REGCLI_OP_LOAD;
    } else if (regcli_str_eq_ci(0u, len, "UNLOAD")) {
        op = REGCLI_OP_UNLOAD;
    } else if (regcli_str_eq_ci(0u, len, "COMPARE")) {
        op = REGCLI_OP_COMPARE;
    } else if (regcli_str_eq_ci(0u, len, "EXPORT")) {
        op = REGCLI_OP_EXPORT;
    } else if (regcli_str_eq_ci(0u, len, "IMPORT")) {
        op = REGCLI_OP_IMPORT;
    } else if (regcli_is_help_flag(len)) {
        g_last_op = REGCLI_OP_NOOPERATION;
        g_last_status = REGCLI_STATUS_HELP;
        return REGCLI_STATUS_HELP;
    } else {
        g_last_op = REGCLI_OP_NOOPERATION;
        g_last_status = REGCLI_STATUS_BADOPERATION;
        return REGCLI_STATUS_BADOPERATION;
    }

    g_last_op = op;
    g_last_status = REGCLI_ERROR_SUCCESS;
    return op;
}

static uint32_t regcli_parse_root_slice(uint32_t off, uint32_t len) {
    if (regcli_str_eq_ci(off, len, "HKLM") ||
        regcli_str_eq_ci(off, len, "HKEY_LOCAL_MACHINE")) {
        return REGCLI_HKEY_LOCAL_MACHINE;
    }
    if (regcli_str_eq_ci(off, len, "HKCU") ||
        regcli_str_eq_ci(off, len, "HKEY_CURRENT_USER")) {
        return REGCLI_HKEY_CURRENT_USER;
    }
    if (regcli_str_eq_ci(off, len, "HKCR") ||
        regcli_str_eq_ci(off, len, "HKEY_CLASSES_ROOT")) {
        return REGCLI_HKEY_CLASSES_ROOT;
    }
    if (regcli_str_eq_ci(off, len, "HKU") ||
        regcli_str_eq_ci(off, len, "HKEY_USERS")) {
        return REGCLI_HKEY_USERS;
    }
    if (regcli_str_eq_ci(off, len, "HKCC") ||
        regcli_str_eq_ci(off, len, "HKEY_CURRENT_CONFIG")) {
        return REGCLI_HKEY_CURRENT_CONFIG;
    }
    return 0u;
}

/* Matches STR_HK* / STR_HKEY_* parsing in ParseKeyName (reg.c) */
REGCLI_EXPORT uint32_t regcli_parse_root_key(uint32_t len) {
    if (len == 0u || len > REGCLI_BUF_CAP) {
        return 0u;
    }
    return regcli_parse_root_slice(0u, len);
}

/*
 * Matches remotable/loadable checks in ParseKeyName (reg.c):
 * only HKLM and HKU are allowed on remote machines or with LOAD/UNLOAD.
 */
REGCLI_EXPORT uint32_t regcli_is_root_remotable(uint32_t hkey) {
    if (hkey == REGCLI_HKEY_LOCAL_MACHINE || hkey == REGCLI_HKEY_USERS) {
        return 1u;
    }
    return 0u;
}

REGCLI_EXPORT uint32_t regcli_is_root_loadable(uint32_t hkey) {
    if (hkey == REGCLI_HKEY_LOCAL_MACHINE || hkey == REGCLI_HKEY_USERS) {
        return 1u;
    }
    return 0u;
}

/*
 * Matches IsRegDataType (reg.c).
 * Note: appvars.h defines STR_REG_LINK and STR_REG_RESOURCE_LIST, while
 * IsRegDataType in NT 5.1 reg.c accepts the 8 types below and returns -1
 * for everything else.
 */
REGCLI_EXPORT uint32_t regcli_parse_data_type(uint32_t len) {
    uint32_t t = REGCLI_TYPE_INVALID;

    if (len == 0u || len > REGCLI_BUF_CAP) {
        g_last_type = REGCLI_TYPE_INVALID;
        return REGCLI_TYPE_INVALID;
    }

    if (regcli_str_eq_ci(0u, len, "REG_SZ")) {
        t = REGCLI_TYPE_SZ;
    } else if (regcli_str_eq_ci(0u, len, "REG_EXPAND_SZ")) {
        t = REGCLI_TYPE_EXPAND_SZ;
    } else if (regcli_str_eq_ci(0u, len, "REG_MULTI_SZ")) {
        t = REGCLI_TYPE_MULTI_SZ;
    } else if (regcli_str_eq_ci(0u, len, "REG_BINARY")) {
        t = REGCLI_TYPE_BINARY;
    } else if (regcli_str_eq_ci(0u, len, "REG_DWORD")) {
        t = REGCLI_TYPE_DWORD;
    } else if (regcli_str_eq_ci(0u, len, "REG_DWORD_LITTLE_ENDIAN")) {
        t = REGCLI_TYPE_DWORD_LITTLE_ENDIAN;
    } else if (regcli_str_eq_ci(0u, len, "REG_DWORD_BIG_ENDIAN")) {
        t = REGCLI_TYPE_DWORD_BIG_ENDIAN;
    } else if (regcli_str_eq_ci(0u, len, "REG_NONE")) {
        t = REGCLI_TYPE_NONE;
    }

    g_last_type = t;
    return t;
}

/* Matches switch(dwRegDataType) in AddRegistry (add.c) */
REGCLI_EXPORT uint32_t regcli_is_supported_add_type(uint32_t dw_type) {
    switch (dw_type) {
    case REGCLI_TYPE_DWORD:
    case REGCLI_TYPE_DWORD_BIG_ENDIAN:
    case REGCLI_TYPE_BINARY:
    case REGCLI_TYPE_SZ:
    case REGCLI_TYPE_EXPAND_SZ:
    case REGCLI_TYPE_NONE:
    case REGCLI_TYPE_MULTI_SZ:
        return 1u;
    default:
        return 0u;
    }
}

/*
 * Parses [\\MachineName\]Root[\SubKey] matching BreakDownKeyString,
 * ParseKeyName, and AdjustKeyName in reg.c.
 */
REGCLI_EXPORT uint32_t regcli_validate_key_path(uint32_t len, uint32_t op, uint32_t allow_remote) {
    uint32_t pos = 0u;
    uint32_t is_remote = 0u;
    uint32_t machine_len = 0u;
    uint32_t root_end = 0u;
    uint32_t subkey_len = 0u;
    uint32_t hkey = 0u;
    uint32_t status = REGCLI_ERROR_SUCCESS;

    g_last_op = op;
    g_last_root = 0u;
    g_last_remote = 0u;
    g_last_machine_len = 0u;
    g_last_subkey_len = 0u;

    if (len == 0u || len > REGCLI_BUF_CAP) {
        g_last_status = REGCLI_STATUS_NOKEYNAME;
        g_stat_keys_err++;
        return REGCLI_STATUS_NOKEYNAME;
    }

    /* Leading \\MachineName\ prefix from BreakDownKeyString (reg.c) */
    if (len >= 2u && g_in_buf[0] == (uint8_t)'\\' && g_in_buf[1] == (uint8_t)'\\') {
        uint32_t sep = 2u;
        while (sep < len && g_in_buf[sep] != (uint8_t)'\\') {
            sep++;
        }
        machine_len = sep - 2u;
        if (machine_len == 0u) {
            g_last_status = REGCLI_STATUS_BADKEYNAME;
            g_stat_keys_err++;
            return REGCLI_STATUS_BADKEYNAME;
        }
        if (!allow_remote) {
            g_last_status = REGCLI_STATUS_NONREMOTABLE;
            g_stat_keys_err++;
            return REGCLI_STATUS_NONREMOTABLE;
        }
        if (sep >= len) {
            g_last_status = REGCLI_STATUS_NOKEYNAME;
            g_stat_keys_err++;
            return REGCLI_STATUS_NOKEYNAME;
        }
        is_remote = 1u;
        pos = sep + 1u;
    }

    if (pos >= len) {
        g_last_status = REGCLI_STATUS_NOKEYNAME;
        g_stat_keys_err++;
        return REGCLI_STATUS_NOKEYNAME;
    }

    /* Optional leading quote check from ParseKeyName (reg.c) */
    if (g_in_buf[pos] == (uint8_t)'\"') {
        pos++;
    }

    root_end = pos;
    while (root_end < len && g_in_buf[root_end] != (uint8_t)'\\') {
        root_end++;
    }

    hkey = regcli_parse_root_slice(pos, root_end - pos);
    if (hkey == 0u) {
        g_last_status = REGCLI_STATUS_BADKEYNAME;
        g_stat_keys_err++;
        return REGCLI_STATUS_BADKEYNAME;
    }

    if (is_remote && !regcli_is_root_remotable(hkey)) {
        status = REGCLI_STATUS_NONREMOTABLEROOT;
    } else if ((op == REGCLI_OP_LOAD || op == REGCLI_OP_UNLOAD) &&
               !regcli_is_root_loadable(hkey)) {
        status = REGCLI_STATUS_NONLOADABLEROOT;
    }

    if (root_end < len) {
        uint32_t sub_start = root_end + 1u;
        uint32_t sub_end = sub_start;
        /* AdjustKeyName (reg.c) truncates at '"' or '/' */
        while (sub_end < len &&
               g_in_buf[sub_end] != (uint8_t)'\"' &&
               g_in_buf[sub_end] != (uint8_t)'/') {
            sub_end++;
        }
        subkey_len = sub_end - sub_start;
    }

    g_last_root = hkey;
    g_last_remote = is_remote;
    g_last_machine_len = machine_len;
    g_last_subkey_len = subkey_len;
    g_last_status = status;

    if (status == REGCLI_ERROR_SUCCESS) {
        g_stat_keys_ok++;
    } else {
        g_stat_keys_err++;
    }
    return status;
}

/*
 * Validates and parses REG_DWORD / REG_DWORD_BIG_ENDIAN value data matching
 * _tcstoul(szValue, &szStop, 0) in AddRegistry (add.c): accepts 0x hex,
 * leading-0 octal, or decimal unsigned 32-bit integers without trailing junk.
 */
REGCLI_EXPORT uint32_t regcli_validate_dword_data(uint32_t len) {
    uint32_t i = 0u;
    uint32_t base = 10u;
    uint32_t val = 0u;
    uint32_t digits = 0u;

    g_last_dword = 0u;

    if (len == 0u || len > REGCLI_BUF_CAP) {
        g_last_status = REGCLI_STATUS_INVALIDPARAMS;
        g_stat_data_err++;
        return REGCLI_STATUS_INVALIDPARAMS;
    }

    if (g_in_buf[0] == (uint8_t)'0') {
        if (len >= 2u && (g_in_buf[1] == (uint8_t)'x' || g_in_buf[1] == (uint8_t)'X')) {
            base = 16u;
            i = 2u;
        } else {
            base = 8u;
            i = 1u;
            digits = 1u; /* single '0' is valid */
        }
    }

    while (i < len) {
        uint32_t d = regcli_hex_digit(g_in_buf[i]);
        if (d == 0xFFFFFFFFu || d >= base) {
            g_last_status = REGCLI_STATUS_INVALIDPARAMS;
            g_stat_data_err++;
            return REGCLI_STATUS_INVALIDPARAMS;
        }
        /* Reject 32-bit unsigned overflow */
        if (val > (0xFFFFFFFFu - d) / base) {
            g_last_status = REGCLI_STATUS_INVALIDPARAMS;
            g_stat_data_err++;
            return REGCLI_STATUS_INVALIDPARAMS;
        }
        val = val * base + d;
        digits++;
        i++;
    }

    if (digits == 0u) {
        g_last_status = REGCLI_STATUS_INVALIDPARAMS;
        g_stat_data_err++;
        return REGCLI_STATUS_INVALIDPARAMS;
    }

    g_last_dword = val;
    g_last_status = REGCLI_ERROR_SUCCESS;
    g_stat_data_ok++;
    return REGCLI_ERROR_SUCCESS;
}

/*
 * Validates and decodes REG_BINARY hex string into g_out_buf matching
 * AddRegistry (add.c): if length is odd, appends '0' as the low nibble of
 * the final byte.
 */
REGCLI_EXPORT uint32_t regcli_validate_hex_binary(uint32_t len) {
    uint32_t i = 0u;
    uint32_t count = 0u;

    g_out_len = 0u;

    if (len > REGCLI_BUF_CAP) {
        g_last_status = REGCLI_STATUS_INVALIDPARAMS;
        g_stat_data_err++;
        return REGCLI_STATUS_INVALIDPARAMS;
    }

    while (i < len) {
        uint32_t hi = regcli_hex_digit(g_in_buf[i]);
        uint32_t lo = 0u;
        i++;
        if (hi == 0xFFFFFFFFu) {
            g_out_len = 0u;
            g_last_status = REGCLI_STATUS_INVALIDPARAMS;
            g_stat_data_err++;
            return REGCLI_STATUS_INVALIDPARAMS;
        }
        if (i < len) {
            lo = regcli_hex_digit(g_in_buf[i]);
            if (lo == 0xFFFFFFFFu) {
                g_out_len = 0u;
                g_last_status = REGCLI_STATUS_INVALIDPARAMS;
                g_stat_data_err++;
                return REGCLI_STATUS_INVALIDPARAMS;
            }
            i++;
        }
        if (count >= REGCLI_OUT_CAP) {
            g_out_len = 0u;
            g_last_status = REGCLI_STATUS_INVALIDPARAMS;
            g_stat_data_err++;
            return REGCLI_STATUS_INVALIDPARAMS;
        }
        g_out_buf[count] = (uint8_t)((hi << 4) | lo);
        count++;
    }

    g_out_len = count;
    g_last_status = REGCLI_ERROR_SUCCESS;
    g_stat_data_ok++;
    g_stat_hex_bytes += count;
    return REGCLI_ERROR_SUCCESS;
}

/*
 * Validates REG_MULTI_SZ separator rules from AddRegistry (add.c):
 * rejects two adjacent separators (empty interior item), allows a single
 * trailing separator, and counts resulting string items.
 */
REGCLI_EXPORT uint32_t regcli_validate_multi_sz(uint32_t len, uint8_t sep) {
    uint32_t i;
    uint32_t items = 0u;
    uint32_t item_len = 0u;

    g_last_multi_sz_count = 0u;

    if (len > REGCLI_BUF_CAP || sep == 0u) {
        g_last_status = REGCLI_STATUS_INVALIDPARAMS;
        g_stat_data_err++;
        return REGCLI_STATUS_INVALIDPARAMS;
    }

    if (len == 0u) {
        g_last_status = REGCLI_ERROR_SUCCESS;
        g_stat_data_ok++;
        return REGCLI_ERROR_SUCCESS;
    }

    if (len == 1u && g_in_buf[0] == sep) {
        g_last_status = REGCLI_ERROR_SUCCESS;
        g_stat_data_ok++;
        return REGCLI_ERROR_SUCCESS;
    }

    for (i = 0u; i < len; i++) {
        if (g_in_buf[i] == sep) {
            if (item_len == 0u) {
                g_last_status = REGCLI_STATUS_INVALIDPARAMS;
                g_stat_data_err++;
                return REGCLI_STATUS_INVALIDPARAMS;
            }
            items++;
            item_len = 0u;
        } else {
            item_len++;
        }
    }

    if (item_len > 0u) {
        items++;
    }

    g_last_multi_sz_count = items;
    g_last_status = REGCLI_ERROR_SUCCESS;
    g_stat_data_ok++;
    return REGCLI_ERROR_SUCCESS;
}

/* Matches CompareByteData declared in compare.h */
REGCLI_EXPORT uint32_t regcli_compare_bytes(uint32_t off_a, uint32_t off_b, uint32_t len) {
    uint32_t i;
    if (off_a > REGCLI_BUF_CAP || off_b > REGCLI_BUF_CAP) {
        return 0u;
    }
    if (len > REGCLI_BUF_CAP - off_a || len > REGCLI_BUF_CAP - off_b) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        if (g_in_buf[off_a + i] != g_in_buf[off_b + i]) {
            return 0u;
        }
    }
    return 1u;
}

REGCLI_EXPORT uint32_t regcli_get_last_op(void) {
    return g_last_op;
}

REGCLI_EXPORT uint32_t regcli_get_last_status(void) {
    return g_last_status;
}

REGCLI_EXPORT uint32_t regcli_get_last_root(void) {
    return g_last_root;
}

REGCLI_EXPORT uint32_t regcli_get_last_remote(void) {
    return g_last_remote;
}

REGCLI_EXPORT uint32_t regcli_get_last_subkey_len(void) {
    return g_last_subkey_len;
}

REGCLI_EXPORT uint32_t regcli_get_last_machine_len(void) {
    return g_last_machine_len;
}

REGCLI_EXPORT uint32_t regcli_get_last_type(void) {
    return g_last_type;
}

REGCLI_EXPORT uint32_t regcli_get_last_dword(void) {
    return g_last_dword;
}

REGCLI_EXPORT uint32_t regcli_get_last_multi_sz_count(void) {
    return g_last_multi_sz_count;
}

REGCLI_EXPORT uint32_t regcli_get_stat_ops(void) {
    return g_stat_ops;
}

REGCLI_EXPORT uint32_t regcli_get_stat_keys_ok(void) {
    return g_stat_keys_ok;
}

REGCLI_EXPORT uint32_t regcli_get_stat_keys_err(void) {
    return g_stat_keys_err;
}

REGCLI_EXPORT uint32_t regcli_get_stat_data_ok(void) {
    return g_stat_data_ok;
}

REGCLI_EXPORT uint32_t regcli_get_stat_data_err(void) {
    return g_stat_data_err;
}

REGCLI_EXPORT uint32_t regcli_get_stat_hex_bytes(void) {
    return g_stat_hex_bytes;
}
