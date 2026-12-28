/*
 * Standalone freestanding C->WASM port of NT 5.1 Cluster DS Role Utility
 * (clusdsrole).
 *
 * Source references:
 *   base/cluster/utils/dsrole/dsrole.c   (RoleNames, FlagData, formatGuid,
 *                                         InterpretFlagData, wmain)
 *   base/cluster/utils/dsrole/dsrole.rc  ("DS Role Dump Utility")
 *   base/cluster/utils/dsrole/sources    (TARGETNAME=dsrole, UMENTRY=wmain)
 *   public/sdk/inc/dsrole.h              (DSROLE_MACHINE_ROLE,
 *                                         DSROLE_SERVER_STATE,
 *                                         DSROLE_PRIMARY_DOMAIN_INFO_LEVEL,
 *                                         DSROLE_PRIMARY_DS_RUNNING,
 *                                         DSROLE_PRIMARY_DS_MIXED_MODE,
 *                                         DSROLE_UPGRADE_IN_PROGRESS,
 *                                         DSROLE_PRIMARY_DOMAIN_GUID_PRESENT,
 *                                         DSROLE_PRIMARY_DOMAIN_INFO_BASIC,
 *                                         DSROLE_UPGRADE_STATUS_INFO,
 *                                         DSROLE_OPERATION_STATE,
 *                                         DSROLE_OPERATION_STATE_INFO)
 *   public/sdk/inc/winerror.h            (ERROR_* status codes)
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* Constants from public/sdk/inc/dsrole.h: DSROLE_MACHINE_ROLE */
#define DSROLE_ROLE_STANDALONE_WORKSTATION  0u
#define DSROLE_ROLE_MEMBER_WORKSTATION      1u
#define DSROLE_ROLE_STANDALONE_SERVER       2u
#define DSROLE_ROLE_MEMBER_SERVER           3u
#define DSROLE_ROLE_BACKUP_DC               4u
#define DSROLE_ROLE_PRIMARY_DC              5u
#define DSROLE_ROLE_COUNT                   6u

/* Constants from public/sdk/inc/dsrole.h: DSROLE_SERVER_STATE */
#define DSROLE_SERVER_UNKNOWN               0u
#define DSROLE_SERVER_PRIMARY               1u
#define DSROLE_SERVER_BACKUP                2u

/* Constants from public/sdk/inc/dsrole.h: DSROLE_PRIMARY_DOMAIN_INFO_LEVEL */
#define DSROLE_LEVEL_BASIC                  1u
#define DSROLE_LEVEL_UPGRADE_STATUS         2u
#define DSROLE_LEVEL_OPERATION_STATE        3u

/* Constants from public/sdk/inc/dsrole.h: DSROLE_OPERATION_STATE */
#define DSROLE_OPERATION_IDLE               0u
#define DSROLE_OPERATION_ACTIVE             1u
#define DSROLE_OPERATION_NEED_REBOOT        2u

/* Flags from public/sdk/inc/dsrole.h */
#define DSROLE_PRIMARY_DS_RUNNING           0x00000001u
#define DSROLE_PRIMARY_DS_MIXED_MODE        0x00000002u
#define DSROLE_UPGRADE_IN_PROGRESS          0x00000004u
#define DSROLE_PRIMARY_DOMAIN_GUID_PRESENT  0x01000000u

#define DSROLE_KNOWN_FLAGS_MASK \
    (DSROLE_PRIMARY_DS_RUNNING | \
     DSROLE_PRIMARY_DS_MIXED_MODE | \
     DSROLE_UPGRADE_IN_PROGRESS | \
     DSROLE_PRIMARY_DOMAIN_GUID_PRESENT)

/* Status codes from public/sdk/inc/winerror.h */
#define DSROLE_ERROR_SUCCESS                0u
#define DSROLE_ERROR_ACCESS_DENIED          5u
#define DSROLE_ERROR_NOT_ENOUGH_MEMORY      8u
#define DSROLE_ERROR_BAD_NETPATH            53u
#define DSROLE_ERROR_INVALID_PARAMETER      87u
#define DSROLE_ERROR_INVALID_LEVEL          124u
#define DSROLE_ERROR_NO_SUCH_DOMAIN         1355u
#define DSROLE_RPC_S_SERVER_UNAVAILABLE     1722u

/* Role classification bitmask returned by clusdsrole_classify_role */
#define DSROLE_CLASS_VALID                  0x01u
#define DSROLE_CLASS_WORKSTATION            0x02u
#define DSROLE_CLASS_SERVER                 0x04u
#define DSROLE_CLASS_STANDALONE             0x08u
#define DSROLE_CLASS_MEMBER                 0x10u
#define DSROLE_CLASS_DOMAIN_JOINED          0x20u
#define DSROLE_CLASS_DC                     0x40u
#define DSROLE_CLASS_PRIMARY_DC             0x80u
#define DSROLE_CLASS_BACKUP_DC              0x100u

/* Static buffer capacities (no heap allocation in freestanding WASM) */
#define DSROLE_IN_BUF_CAP                   512u
#define DSROLE_OUT_BUF_CAP                  4096u
#define DSROLE_NAME_CAP                     256u
#define DSROLE_GUID_STR_LEN                 36u
#define DSROLE_FLAG_DATA_COUNT              4u

typedef struct dsrole_guid {
    uint32_t data1;
    uint16_t data2;
    uint16_t data3;
    uint8_t  data4[8];
} dsrole_guid_t;

typedef struct dsrole_flag_entry {
    uint32_t    flag;
    const char *name;
} dsrole_flag_entry_t;

/* Mirror of DSROLE_PRIMARY_DOMAIN_INFO_BASIC plus upgrade/operation state */
typedef struct dsrole_state {
    uint32_t      machine_role;
    uint32_t      flags;
    uint8_t       flat_name[DSROLE_NAME_CAP];
    uint32_t      flat_name_len;
    uint8_t       dns_name[DSROLE_NAME_CAP];
    uint32_t      dns_name_len;
    uint8_t       forest_name[DSROLE_NAME_CAP];
    uint32_t      forest_name_len;
    dsrole_guid_t domain_guid;
    uint32_t      upgrade_op_state;
    uint32_t      prev_server_state;
    uint32_t      operation_state;
    uint32_t      injected_status;
    uint32_t      last_status;
} dsrole_state_t;

/* RoleNames table from base/cluster/utils/dsrole/dsrole.c */
static const char *const g_role_names[DSROLE_ROLE_COUNT] = {
    "StandaloneWorkstation",
    "MemberWorkstation",
    "StandaloneServer",
    "MemberServer",
    "BackupDomainController",
    "PrimaryDomainController"
};

/* FlagData table from base/cluster/utils/dsrole/dsrole.c */
static const dsrole_flag_entry_t g_flag_data[DSROLE_FLAG_DATA_COUNT] = {
    { DSROLE_PRIMARY_DS_RUNNING,           "DS running on this node" },
    { DSROLE_PRIMARY_DS_MIXED_MODE,        "DS running in mixed mode" },
    { DSROLE_UPGRADE_IN_PROGRESS,          "Node is upgrading" },
    { DSROLE_PRIMARY_DOMAIN_GUID_PRESENT,  "Valid GUID" }
};

static const char g_hex_upper[16] = {
    '0', '1', '2', '3', '4', '5', '6', '7',
    '8', '9', 'A', 'B', 'C', 'D', 'E', 'F'
};

static uint8_t        g_in_buf[DSROLE_IN_BUF_CAP];
static uint8_t        g_out_buf[DSROLE_OUT_BUF_CAP];
static uint32_t       g_out_len;
static dsrole_state_t g_state;

/* Freestanding byte loops (avoid compiler-emitted memcpy/memset) */
static void ds_zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

static void ds_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = src[i];
    }
}

static uint32_t ds_cstr_len(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static void ds_out_reset(void) {
    g_out_len = 0u;
    g_out_buf[0] = 0u;
}

static void ds_out_putc(uint8_t c) {
    if (g_out_len + 1u < DSROLE_OUT_BUF_CAP) {
        g_out_buf[g_out_len] = c;
        g_out_len++;
        g_out_buf[g_out_len] = 0u;
    }
}

static void ds_out_bytes(const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        ds_out_putc(src[i]);
    }
}

static void ds_out_cstr(const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0') {
        ds_out_putc((uint8_t)s[i]);
        i++;
    }
}

static void ds_out_u32_dec(uint32_t v) {
    uint8_t digits[10];
    uint32_t n = 0u;
    if (v == 0u) {
        ds_out_putc((uint8_t)'0');
        return;
    }
    while (v > 0u) {
        digits[n] = (uint8_t)('0' + (v % 10u));
        v /= 10u;
        n++;
    }
    while (n > 0u) {
        n--;
        ds_out_putc(digits[n]);
    }
}

static void ds_out_hex_fixed(uint32_t v, uint32_t width) {
    uint32_t i;
    for (i = 0u; i < width; i++) {
        uint32_t shift = (width - 1u - i) * 4u;
        ds_out_putc((uint8_t)g_hex_upper[(v >> shift) & 0xFu]);
    }
}

/* Format GUID as %08X-%04X-%04X-%02X%02X-%02X%02X%02X%02X%02X%02X (dsrole.c) */
static void ds_out_guid(const dsrole_guid_t *g) {
    ds_out_hex_fixed(g->data1, 8u);
    ds_out_putc((uint8_t)'-');
    ds_out_hex_fixed((uint32_t)g->data2, 4u);
    ds_out_putc((uint8_t)'-');
    ds_out_hex_fixed((uint32_t)g->data3, 4u);
    ds_out_putc((uint8_t)'-');
    ds_out_hex_fixed((uint32_t)g->data4[0], 2u);
    ds_out_hex_fixed((uint32_t)g->data4[1], 2u);
    ds_out_putc((uint8_t)'-');
    ds_out_hex_fixed((uint32_t)g->data4[2], 2u);
    ds_out_hex_fixed((uint32_t)g->data4[3], 2u);
    ds_out_hex_fixed((uint32_t)g->data4[4], 2u);
    ds_out_hex_fixed((uint32_t)g->data4[5], 2u);
    ds_out_hex_fixed((uint32_t)g->data4[6], 2u);
    ds_out_hex_fixed((uint32_t)g->data4[7], 2u);
}

/* Port of InterpretFlagData from base/cluster/utils/dsrole/dsrole.c.
 * Unlike the single-shot original wmain, caller resets g_out_buf first. */
static void ds_out_interpret_flags(uint32_t flags) {
    uint32_t i;
    uint8_t add_comma = 0u;
    for (i = 0u; i < DSROLE_FLAG_DATA_COUNT; i++) {
        if ((g_flag_data[i].flag & flags) != 0u) {
            if (add_comma != 0u) {
                ds_out_cstr(", ");
            }
            ds_out_cstr(g_flag_data[i].name);
            add_comma = 1u;
        }
    }
}

static uint32_t ds_copy_name_from_in(uint8_t *dst, uint32_t len) {
    uint32_t n = len;
    if (n > DSROLE_IN_BUF_CAP) {
        n = DSROLE_IN_BUF_CAP;
    }
    if (n >= DSROLE_NAME_CAP) {
        n = DSROLE_NAME_CAP - 1u;
    }
    ds_zero_bytes(dst, DSROLE_NAME_CAP);
    if (n > 0u) {
        ds_copy_bytes(dst, g_in_buf, n);
    }
    dst[n] = 0u;
    return n;
}

static const char *ds_prev_server_state_name(uint32_t prev_state) {
    switch (prev_state) {
        case DSROLE_SERVER_UNKNOWN: return "DsRoleServerUnknown";
        case DSROLE_SERVER_PRIMARY: return "DsRoleServerPrimary";
        case DSROLE_SERVER_BACKUP:  return "DsRoleServerBackup";
        default:                    return "UnknownServerState";
    }
}

static const char *ds_operation_state_name(uint32_t op_state) {
    switch (op_state) {
        case DSROLE_OPERATION_IDLE:        return "DsRoleOperationIdle";
        case DSROLE_OPERATION_ACTIVE:      return "DsRoleOperationActive";
        case DSROLE_OPERATION_NEED_REBOOT: return "DsRoleOperationNeedReboot";
        default:                           return "UnknownOperationState";
    }
}

static const char *ds_status_name(uint32_t status) {
    switch (status) {
        case DSROLE_ERROR_SUCCESS:            return "ERROR_SUCCESS";
        case DSROLE_ERROR_ACCESS_DENIED:      return "ERROR_ACCESS_DENIED";
        case DSROLE_ERROR_NOT_ENOUGH_MEMORY:  return "ERROR_NOT_ENOUGH_MEMORY";
        case DSROLE_ERROR_BAD_NETPATH:        return "ERROR_BAD_NETPATH";
        case DSROLE_ERROR_INVALID_PARAMETER:  return "ERROR_INVALID_PARAMETER";
        case DSROLE_ERROR_INVALID_LEVEL:      return "ERROR_INVALID_LEVEL";
        case DSROLE_ERROR_NO_SUCH_DOMAIN:     return "ERROR_NO_SUCH_DOMAIN";
        case DSROLE_RPC_S_SERVER_UNAVAILABLE: return "RPC_S_SERVER_UNAVAILABLE";
        default:                              return "ERROR_UNKNOWN";
    }
}

/* Buffer and lifecycle exports */

WASM_EXPORT void clusdsrole_reset(void) {
    ds_zero_bytes(g_in_buf, DSROLE_IN_BUF_CAP);
    ds_zero_bytes(g_out_buf, DSROLE_OUT_BUF_CAP);
    g_out_len = 0u;
    g_state.machine_role = DSROLE_ROLE_STANDALONE_WORKSTATION;
    g_state.flags = 0u;
    ds_zero_bytes(g_state.flat_name, DSROLE_NAME_CAP);
    g_state.flat_name_len = 0u;
    ds_zero_bytes(g_state.dns_name, DSROLE_NAME_CAP);
    g_state.dns_name_len = 0u;
    ds_zero_bytes(g_state.forest_name, DSROLE_NAME_CAP);
    g_state.forest_name_len = 0u;
    g_state.domain_guid.data1 = 0u;
    g_state.domain_guid.data2 = 0u;
    g_state.domain_guid.data3 = 0u;
    ds_zero_bytes(g_state.domain_guid.data4, 8u);
    g_state.upgrade_op_state = DSROLE_OPERATION_IDLE;
    g_state.prev_server_state = DSROLE_SERVER_UNKNOWN;
    g_state.operation_state = DSROLE_OPERATION_IDLE;
    g_state.injected_status = DSROLE_ERROR_SUCCESS;
    g_state.last_status = DSROLE_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clusdsrole_in_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_in_buf;
}

WASM_EXPORT uint32_t clusdsrole_in_buf_cap(void) {
    return DSROLE_IN_BUF_CAP;
}

WASM_EXPORT uint32_t clusdsrole_out_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_out_buf;
}

WASM_EXPORT uint32_t clusdsrole_out_buf_cap(void) {
    return DSROLE_OUT_BUF_CAP;
}

WASM_EXPORT uint32_t clusdsrole_out_len(void) {
    return g_out_len;
}

/* State configuration exports */

WASM_EXPORT uint32_t clusdsrole_set_machine_role(uint32_t role) {
    if (role >= DSROLE_ROLE_COUNT) {
        g_state.last_status = DSROLE_ERROR_INVALID_PARAMETER;
        return DSROLE_ERROR_INVALID_PARAMETER;
    }
    g_state.machine_role = role;
    return DSROLE_ERROR_SUCCESS;
}

WASM_EXPORT void clusdsrole_set_flags(uint32_t flags) {
    g_state.flags = flags;
}

WASM_EXPORT uint32_t clusdsrole_set_flat_name(uint32_t len) {
    g_state.flat_name_len = ds_copy_name_from_in(g_state.flat_name, len);
    return g_state.flat_name_len;
}

WASM_EXPORT uint32_t clusdsrole_set_dns_name(uint32_t len) {
    g_state.dns_name_len = ds_copy_name_from_in(g_state.dns_name, len);
    return g_state.dns_name_len;
}

WASM_EXPORT uint32_t clusdsrole_set_forest_name(uint32_t len) {
    g_state.forest_name_len = ds_copy_name_from_in(g_state.forest_name, len);
    return g_state.forest_name_len;
}

WASM_EXPORT void clusdsrole_set_domain_guid(
    uint32_t data1,
    uint32_t data2,
    uint32_t data3,
    uint32_t d4_0,
    uint32_t d4_1,
    uint32_t d4_2,
    uint32_t d4_3,
    uint32_t d4_4,
    uint32_t d4_5,
    uint32_t d4_6,
    uint32_t d4_7
) {
    g_state.domain_guid.data1 = data1;
    g_state.domain_guid.data2 = (uint16_t)(data2 & 0xFFFFu);
    g_state.domain_guid.data3 = (uint16_t)(data3 & 0xFFFFu);
    g_state.domain_guid.data4[0] = (uint8_t)(d4_0 & 0xFFu);
    g_state.domain_guid.data4[1] = (uint8_t)(d4_1 & 0xFFu);
    g_state.domain_guid.data4[2] = (uint8_t)(d4_2 & 0xFFu);
    g_state.domain_guid.data4[3] = (uint8_t)(d4_3 & 0xFFu);
    g_state.domain_guid.data4[4] = (uint8_t)(d4_4 & 0xFFu);
    g_state.domain_guid.data4[5] = (uint8_t)(d4_5 & 0xFFu);
    g_state.domain_guid.data4[6] = (uint8_t)(d4_6 & 0xFFu);
    g_state.domain_guid.data4[7] = (uint8_t)(d4_7 & 0xFFu);
}

/* Read 16-byte little-endian Windows GUID from g_in_buf */
WASM_EXPORT uint32_t clusdsrole_set_domain_guid_bytes(uint32_t len) {
    uint32_t i;
    if (len < 16u) {
        return DSROLE_ERROR_INVALID_PARAMETER;
    }
    g_state.domain_guid.data1 =
        (uint32_t)g_in_buf[0] |
        ((uint32_t)g_in_buf[1] << 8u) |
        ((uint32_t)g_in_buf[2] << 16u) |
        ((uint32_t)g_in_buf[3] << 24u);
    g_state.domain_guid.data2 = (uint16_t)(
        (uint32_t)g_in_buf[4] |
        ((uint32_t)g_in_buf[5] << 8u));
    g_state.domain_guid.data3 = (uint16_t)(
        (uint32_t)g_in_buf[6] |
        ((uint32_t)g_in_buf[7] << 8u));
    for (i = 0u; i < 8u; i++) {
        g_state.domain_guid.data4[i] = g_in_buf[8u + i];
    }
    return DSROLE_ERROR_SUCCESS;
}

WASM_EXPORT void clusdsrole_set_upgrade_status(
    uint32_t operation_state,
    uint32_t prev_server_state
) {
    g_state.upgrade_op_state = operation_state;
    g_state.prev_server_state = prev_server_state;
}

WASM_EXPORT void clusdsrole_set_operation_state(uint32_t op_state) {
    g_state.operation_state = op_state;
}

WASM_EXPORT void clusdsrole_set_status(uint32_t status) {
    g_state.injected_status = status;
}

/* Classification and decoding exports */

WASM_EXPORT uint32_t clusdsrole_is_valid_role(uint32_t role) {
    return (role < DSROLE_ROLE_COUNT) ? 1u : 0u;
}

WASM_EXPORT uint32_t clusdsrole_classify_role(uint32_t role) {
    switch (role) {
        case DSROLE_ROLE_STANDALONE_WORKSTATION:
            return DSROLE_CLASS_VALID | DSROLE_CLASS_WORKSTATION | DSROLE_CLASS_STANDALONE;
        case DSROLE_ROLE_MEMBER_WORKSTATION:
            return DSROLE_CLASS_VALID | DSROLE_CLASS_WORKSTATION | DSROLE_CLASS_MEMBER |
                   DSROLE_CLASS_DOMAIN_JOINED;
        case DSROLE_ROLE_STANDALONE_SERVER:
            return DSROLE_CLASS_VALID | DSROLE_CLASS_SERVER | DSROLE_CLASS_STANDALONE;
        case DSROLE_ROLE_MEMBER_SERVER:
            return DSROLE_CLASS_VALID | DSROLE_CLASS_SERVER | DSROLE_CLASS_MEMBER |
                   DSROLE_CLASS_DOMAIN_JOINED;
        case DSROLE_ROLE_BACKUP_DC:
            return DSROLE_CLASS_VALID | DSROLE_CLASS_SERVER | DSROLE_CLASS_DOMAIN_JOINED |
                   DSROLE_CLASS_DC | DSROLE_CLASS_BACKUP_DC;
        case DSROLE_ROLE_PRIMARY_DC:
            return DSROLE_CLASS_VALID | DSROLE_CLASS_SERVER | DSROLE_CLASS_DOMAIN_JOINED |
                   DSROLE_CLASS_DC | DSROLE_CLASS_PRIMARY_DC;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t clusdsrole_is_domain_joined(uint32_t role) {
    return ((clusdsrole_classify_role(role) & DSROLE_CLASS_DOMAIN_JOINED) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t clusdsrole_is_domain_controller(uint32_t role) {
    return ((clusdsrole_classify_role(role) & DSROLE_CLASS_DC) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t clusdsrole_is_server(uint32_t role) {
    return ((clusdsrole_classify_role(role) & DSROLE_CLASS_SERVER) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t clusdsrole_known_flags_mask(void) {
    return DSROLE_KNOWN_FLAGS_MASK;
}

WASM_EXPORT uint32_t clusdsrole_unknown_flags(uint32_t flags) {
    return flags & (~DSROLE_KNOWN_FLAGS_MASK);
}

WASM_EXPORT uint32_t clusdsrole_get_role_name(uint32_t role) {
    ds_out_reset();
    if (role >= DSROLE_ROLE_COUNT) {
        return 0u;
    }
    ds_out_cstr(g_role_names[role]);
    return g_out_len;
}

WASM_EXPORT uint32_t clusdsrole_interpret_flags(uint32_t flags) {
    ds_out_reset();
    ds_out_interpret_flags(flags);
    return g_out_len;
}

WASM_EXPORT uint32_t clusdsrole_format_guid(void) {
    ds_out_reset();
    ds_out_guid(&g_state.domain_guid);
    return g_out_len;
}

WASM_EXPORT uint32_t clusdsrole_get_upgrade_status_name(uint32_t prev_server_state) {
    const char *name = ds_prev_server_state_name(prev_server_state);
    ds_out_reset();
    ds_out_bytes((const uint8_t *)name, ds_cstr_len(name));
    return g_out_len;
}

WASM_EXPORT uint32_t clusdsrole_get_operation_state_name(uint32_t op_state) {
    const char *name = ds_operation_state_name(op_state);
    ds_out_reset();
    ds_out_bytes((const uint8_t *)name, ds_cstr_len(name));
    return g_out_len;
}

WASM_EXPORT uint32_t clusdsrole_get_status_name(uint32_t status) {
    const char *name = ds_status_name(status);
    ds_out_reset();
    ds_out_bytes((const uint8_t *)name, ds_cstr_len(name));
    return g_out_len;
}

/* Query and full formatting exports mirroring dsrole.c wmain */

WASM_EXPORT uint32_t clusdsrole_query_info(uint32_t info_level) {
    if (info_level != DSROLE_LEVEL_BASIC &&
        info_level != DSROLE_LEVEL_UPGRADE_STATUS &&
        info_level != DSROLE_LEVEL_OPERATION_STATE) {
        g_state.last_status = DSROLE_ERROR_INVALID_LEVEL;
        return DSROLE_ERROR_INVALID_LEVEL;
    }
    if (g_state.injected_status != DSROLE_ERROR_SUCCESS) {
        g_state.last_status = g_state.injected_status;
        return g_state.injected_status;
    }
    g_state.last_status = DSROLE_ERROR_SUCCESS;
    return DSROLE_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clusdsrole_format_basic_info(void) {
    ds_out_reset();
    ds_out_cstr("status = ");
    ds_out_u32_dec(g_state.last_status);
    ds_out_putc((uint8_t)'\n');

    ds_out_cstr("machine role = ");
    if (g_state.machine_role < DSROLE_ROLE_COUNT) {
        ds_out_cstr(g_role_names[g_state.machine_role]);
    } else {
        ds_out_cstr("UnknownRole");
    }
    ds_out_putc((uint8_t)'\n');

    ds_out_cstr("flags = ");
    ds_out_hex_fixed(g_state.flags, 8u);
    ds_out_cstr(" (");
    ds_out_interpret_flags(g_state.flags);
    ds_out_cstr(")\n");

    ds_out_cstr("flat name = ");
    ds_out_bytes(g_state.flat_name, g_state.flat_name_len);
    ds_out_putc((uint8_t)'\n');

    ds_out_cstr("dns name = ");
    ds_out_bytes(g_state.dns_name, g_state.dns_name_len);
    ds_out_putc((uint8_t)'\n');

    ds_out_cstr("forest name = ");
    ds_out_bytes(g_state.forest_name, g_state.forest_name_len);
    ds_out_putc((uint8_t)'\n');

    if ((g_state.flags & DSROLE_PRIMARY_DOMAIN_GUID_PRESENT) != 0u) {
        ds_out_cstr("domain Guid = ");
        ds_out_guid(&g_state.domain_guid);
        ds_out_putc((uint8_t)'\n');
    }
    return g_out_len;
}

WASM_EXPORT uint32_t clusdsrole_format_upgrade_status(void) {
    ds_out_reset();
    ds_out_cstr("status = ");
    ds_out_u32_dec(g_state.last_status);
    ds_out_putc((uint8_t)'\n');
    ds_out_cstr("operation state = ");
    ds_out_u32_dec(g_state.upgrade_op_state);
    ds_out_cstr(" (");
    ds_out_cstr(ds_operation_state_name(g_state.upgrade_op_state));
    ds_out_cstr(")\n");
    ds_out_cstr("previous server state = ");
    ds_out_cstr(ds_prev_server_state_name(g_state.prev_server_state));
    ds_out_putc((uint8_t)'\n');
    return g_out_len;
}

WASM_EXPORT uint32_t clusdsrole_format_operation_state(void) {
    ds_out_reset();
    ds_out_cstr("status = ");
    ds_out_u32_dec(g_state.last_status);
    ds_out_putc((uint8_t)'\n');
    ds_out_cstr("operation state = ");
    ds_out_cstr(ds_operation_state_name(g_state.operation_state));
    ds_out_putc((uint8_t)'\n');
    return g_out_len;
}

WASM_EXPORT uint32_t clusdsrole_run(uint32_t info_level) {
    uint32_t status = clusdsrole_query_info(info_level);
    if (status != DSROLE_ERROR_SUCCESS) {
        ds_out_reset();
        ds_out_cstr("status = ");
        ds_out_u32_dec(status);
        ds_out_cstr(" (");
        ds_out_cstr(ds_status_name(status));
        ds_out_cstr(")\n");
        return status;
    }
    if (info_level == DSROLE_LEVEL_BASIC) {
        (void)clusdsrole_format_basic_info();
    } else if (info_level == DSROLE_LEVEL_UPGRADE_STATUS) {
        (void)clusdsrole_format_upgrade_status();
    } else {
        (void)clusdsrole_format_operation_state();
    }
    return DSROLE_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clusdsrole_get_last_status(void) {
    return g_state.last_status;
}
