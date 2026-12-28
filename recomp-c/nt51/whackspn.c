/*
 * Standalone freestanding C->WASM port of NT 5.1 Cluster SPN Utility (whackspn).
 *
 * Source reference:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/utils/whackspn/whackspn.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/utils/whackspn/sources
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/utils/whackspn/whackspn.rc
 *
 * Header constant references:
 *   public/sdk/inc/winldap.h   (LDAP_PORT, LDAP_SUCCESS, LDAP_RES_MODIFY,
 *                               LDAP_TIMEOUT, LDAP_SERVER_DOWN, LDAP_AUTH_*,
 *                               LDAP_MOD_*, LDAP_OPT_*, LDAP_MSG_ALL)
 *   public/sdk/inc/ntldap.h    (LDAP_SERVER_PERMISSIVE_MODIFY_OID)
 *   public/sdk/inc/dsgetdc.h   (DS_DIRECTORY_SERVICE_REQUIRED, DS_RETURN_DNS_NAME)
 *   public/sdk/inc/ntdsapi.h   (DS_FQDN_1779_NAME, DS_NT4_ACCOUNT_NAME,
 *                               DS_NAME_*, DS_SPN_*)
 *   public/sdk/inc/lmaccess.h  (UF_NORMAL_ACCOUNT, UF_MACHINE_ACCOUNT_MASK)
 *   public/sdk/inc/lmcons.h    (CNLEN, DNLEN)
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* NT 5.1 winldap.h constants */
#define LDAP_PORT                   389u
#define LDAP_SUCCESS                0x00u
#define LDAP_SERVER_DOWN            0x51u
#define LDAP_TIMEOUT                0x55u
#define LDAP_RES_MODIFY             0x67u
#define LDAP_AUTH_OTHERKIND         0x86u
#define LDAP_AUTH_NEGOTIATE         (LDAP_AUTH_OTHERKIND | 0x0400u)
#define LDAP_MOD_ADD                0x00u
#define LDAP_MOD_REPLACE            0x02u
#define LDAP_OPT_TIMELIMIT          0x04u
#define LDAP_OPT_REFERRALS          0x08u
#define LDAP_OPT_OFF                0u
#define LDAP_OPT_ON                 1u
#define LDAP_MSG_ALL                1u
#define LDAP_DEFAULT_TIMELIMIT_SEC  30u

/* NT 5.1 dsgetdc.h constants */
#define DS_DIRECTORY_SERVICE_REQUIRED  0x00000010u
#define DS_RETURN_DNS_NAME             0x40000000u

/* NT 5.1 ntdsapi.h constants */
#define DS_FQDN_1779_NAME           1u
#define DS_NT4_ACCOUNT_NAME         2u
#define DS_NAME_NO_ERROR            0u
#define DS_NAME_ERROR_RESOLVING     1u
#define DS_NAME_ERROR_NOT_FOUND     2u
#define DS_NAME_ERROR_NOT_UNIQUE    3u
#define DS_NAME_ERROR_NO_MAPPING    4u
#define DS_NAME_ERROR_DOMAIN_ONLY   5u
#define DS_SPN_ADD_SPN_OP           0u
#define DS_SPN_REPLACE_SPN_OP       1u
#define DS_SPN_DELETE_SPN_OP        2u

/* NT 5.1 lmaccess.h constants */
#define UF_NORMAL_ACCOUNT              0x0200u
#define UF_INTERDOMAIN_TRUST_ACCOUNT   0x0800u
#define UF_WORKSTATION_TRUST_ACCOUNT   0x1000u
#define UF_SERVER_TRUST_ACCOUNT        0x2000u
#define UF_MACHINE_ACCOUNT_MASK \
    (UF_INTERDOMAIN_TRUST_ACCOUNT | UF_WORKSTATION_TRUST_ACCOUNT | UF_SERVER_TRUST_ACCOUNT)

/* NT 5.1 lmcons.h and whackspn.c buffer sizes */
#define CNLEN                       15u
#define DNLEN                       15u
#define MAX_PATH_LEN                260u
#define LOCAL_SERVER_CAP            64u
#define HOST_SPN_CAP                64u
#define FLAT_NAME_CAP               64u
#define SAM_NAME_CAP                (DNLEN + 1u + CNLEN + 1u + 1u)
#define NAME_BUFFER_CAP             256u
#define ARG_CAP                     64u
#define DN_BUF_CAP                  256u
#define STATUS_MSG_CAP              128u

/* Evaluation return codes for whackspn_eval_ldap_result */
#define WHACK_EVAL_OK               0u
#define WHACK_EVAL_ERR_TRANSPORT    1u
#define WHACK_EVAL_ERR_TIMEOUT      2u
#define WHACK_EVAL_ERR_MODIFY_CODE  3u
#define WHACK_EVAL_ERR_UNEXPECTED   4u

/* Option parse return codes for whackspn_parse_arg */
#define WHACK_ARG_MISSING           1u
#define WHACK_ARG_BAD_OPTION        2u
#define WHACK_ARG_OPTION_NO_DOLLAR  0u
#define WHACK_ARG_MACHINE_NAME      3u

/* IO buffer slot ids */
#define SLOT_SERVER                 0u
#define SLOT_DOMAIN                 1u
#define SLOT_ARG                    2u
#define SLOT_LOCAL_SERVER           3u
#define SLOT_SAM_NAME               4u
#define SLOT_FLAT_NAME              5u
#define SLOT_DNS_HOSTNAME           6u
#define SLOT_NETBIOS_SPN            7u
#define SLOT_DNS_SPN                8u
#define SLOT_DN_BUF                 9u
#define SLOT_PERMISSIVE_OID         10u
#define SLOT_MOD_ATTR_TYPE          11u
#define SLOT_STATUS_MSG             12u

/* Static read-only constants from ntldap.h and whackspn.c */
static const uint8_t k_permissive_modify_oid[] = "1.2.840.113556.1.4.1413";
static const uint8_t k_mod_attr_type[] = "DnsHostName";
static const uint8_t k_host_prefix[] = "HOST/";
static const uint8_t k_cn_prefix[] = "CN=";
static const uint8_t k_cn_computers[] = ",CN=Computers";
static const uint8_t k_dc_prefix[] = ",DC=";

/* Static buffers (zero heap) */
static uint8_t g_server[LOCAL_SERVER_CAP];
static uint8_t g_domain[MAX_PATH_LEN];
static uint8_t g_arg[ARG_CAP];
static uint8_t g_local_server[LOCAL_SERVER_CAP];
static uint8_t g_sam_name[SAM_NAME_CAP];
static uint8_t g_flat_name[FLAT_NAME_CAP];
static uint8_t g_dns_hostname[NAME_BUFFER_CAP];
static uint8_t g_netbios_spn[HOST_SPN_CAP];
static uint8_t g_dns_spn[NAME_BUFFER_CAP];
static uint8_t g_dn_buf[DN_BUF_CAP];
static uint8_t g_status_msg[STATUS_MSG_CAP];

/* Tracked lengths */
static uint32_t g_local_server_len;
static uint32_t g_sam_name_len;
static uint32_t g_flat_name_len;
static uint32_t g_dns_hostname_len;
static uint32_t g_netbios_spn_len;
static uint32_t g_dns_spn_len;
static uint32_t g_dn_len;

/* State mirroring whackspn.c globals and LDAP/DS parameters */
static uint32_t g_add_dollar = 1u;
static uint32_t g_ldap_port = LDAP_PORT;
static uint32_t g_ldap_timelimit = LDAP_DEFAULT_TIMELIMIT_SEC;
static uint32_t g_ldap_referrals = LDAP_OPT_OFF;
static uint32_t g_ldap_auth_method = LDAP_AUTH_NEGOTIATE;
static uint32_t g_ldap_mod_op = LDAP_MOD_ADD;
static uint32_t g_ldap_msg_all = LDAP_MSG_ALL;
static uint32_t g_dc_flags = DS_DIRECTORY_SERVICE_REQUIRED | DS_RETURN_DNS_NAME;
static uint32_t g_account_flags = UF_MACHINE_ACCOUNT_MASK;
static uint32_t g_spn_op = DS_SPN_ADD_SPN_OP;
static uint32_t g_crack_status = DS_NAME_NO_ERROR;
static uint32_t g_net_status = 0u;
static uint32_t g_ldap_status = LDAP_SUCCESS;
static uint32_t g_spn_port = 0u;
static uint32_t g_spn_is_fqdn = 0u;
static uint32_t g_spn_has_service_name = 0u;

static void buf_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; ++i) {
        dst[i] = 0u;
    }
}

static uint32_t buf_copy(uint8_t *dst, uint32_t dst_cap, const uint8_t *src, uint32_t src_len) {
    uint32_t i;
    uint32_t limit;
    if (dst_cap == 0u) {
        return 0u;
    }
    limit = dst_cap - 1u;
    if (src_len > limit) {
        src_len = limit;
    }
    for (i = 0u; i < src_len; ++i) {
        dst[i] = src[i];
    }
    dst[src_len] = 0u;
    return src_len;
}

static uint32_t buf_append(uint8_t *dst, uint32_t dst_len, uint32_t dst_cap,
                           const uint8_t *src, uint32_t src_len) {
    uint32_t i;
    uint32_t avail;
    if (dst_cap == 0u || dst_len >= dst_cap - 1u) {
        return dst_len;
    }
    avail = (dst_cap - 1u) - dst_len;
    if (src_len > avail) {
        src_len = avail;
    }
    for (i = 0u; i < src_len; ++i) {
        dst[dst_len + i] = src[i];
    }
    dst_len += src_len;
    dst[dst_len] = 0u;
    return dst_len;
}

static uint32_t buf_append_byte(uint8_t *dst, uint32_t dst_len, uint32_t dst_cap, uint8_t b) {
    if (dst_cap == 0u || dst_len >= dst_cap - 1u) {
        return dst_len;
    }
    dst[dst_len] = b;
    dst_len += 1u;
    dst[dst_len] = 0u;
    return dst_len;
}

static uint32_t cstr_len(const uint8_t *s) {
    uint32_t n = 0u;
    while (s[n] != 0u) {
        n += 1u;
    }
    return n;
}

static void set_status_msg(const uint8_t *msg) {
    buf_copy(g_status_msg, STATUS_MSG_CAP, msg, cstr_len(msg));
}

static uint32_t is_alnum_ascii(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return 1u;
    }
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return 1u;
    }
    if (c >= (uint8_t)'0' && c <= (uint8_t)'9') {
        return 1u;
    }
    return 0u;
}

static uint32_t is_valid_host_char(uint8_t c) {
    return is_alnum_ascii(c) || c == (uint8_t)'-' || c == (uint8_t)'_';
}

static uint32_t validate_dns_name(const uint8_t *name, uint32_t len) {
    uint32_t i;
    uint32_t label_len = 0u;
    if (len == 0u || len > 253u) {
        return 0u;
    }
    for (i = 0u; i < len; ++i) {
        uint8_t c = name[i];
        if (c == (uint8_t)'.') {
            if (label_len == 0u || label_len > 63u) {
                return 0u;
            }
            if (name[i - 1u] == (uint8_t)'-') {
                return 0u;
            }
            label_len = 0u;
        } else if (is_valid_host_char(c)) {
            if (label_len == 0u && c == (uint8_t)'-') {
                return 0u;
            }
            label_len += 1u;
        } else {
            return 0u;
        }
    }
    if (label_len == 0u || label_len > 63u) {
        return 0u;
    }
    if (name[len - 1u] == (uint8_t)'-') {
        return 0u;
    }
    return 1u;
}

static uint32_t find_first_byte(const uint8_t *buf, uint32_t len, uint8_t target) {
    uint32_t i;
    for (i = 0u; i < len; ++i) {
        if (buf[i] == target) {
            return i;
        }
    }
    return len;
}

/* Reset all static buffers and restore whackspn.c defaults. */
WASM_EXPORT void whackspn_reset(void) {
    buf_zero(g_server, LOCAL_SERVER_CAP);
    buf_zero(g_domain, MAX_PATH_LEN);
    buf_zero(g_arg, ARG_CAP);
    buf_zero(g_local_server, LOCAL_SERVER_CAP);
    buf_zero(g_sam_name, SAM_NAME_CAP);
    buf_zero(g_flat_name, FLAT_NAME_CAP);
    buf_zero(g_dns_hostname, NAME_BUFFER_CAP);
    buf_zero(g_netbios_spn, HOST_SPN_CAP);
    buf_zero(g_dns_spn, NAME_BUFFER_CAP);
    buf_zero(g_dn_buf, DN_BUF_CAP);
    buf_zero(g_status_msg, STATUS_MSG_CAP);

    g_local_server_len = 0u;
    g_sam_name_len = 0u;
    g_flat_name_len = 0u;
    g_dns_hostname_len = 0u;
    g_netbios_spn_len = 0u;
    g_dns_spn_len = 0u;
    g_dn_len = 0u;

    g_add_dollar = 1u;
    g_ldap_port = LDAP_PORT;
    g_ldap_timelimit = LDAP_DEFAULT_TIMELIMIT_SEC;
    g_ldap_referrals = LDAP_OPT_OFF;
    g_ldap_auth_method = LDAP_AUTH_NEGOTIATE;
    g_ldap_mod_op = LDAP_MOD_ADD;
    g_ldap_msg_all = LDAP_MSG_ALL;
    g_dc_flags = DS_DIRECTORY_SERVICE_REQUIRED | DS_RETURN_DNS_NAME;
    g_account_flags = UF_MACHINE_ACCOUNT_MASK;
    g_spn_op = DS_SPN_ADD_SPN_OP;
    g_crack_status = DS_NAME_NO_ERROR;
    g_net_status = 0u;
    g_ldap_status = LDAP_SUCCESS;
    g_spn_port = 0u;
    g_spn_is_fqdn = 0u;
    g_spn_has_service_name = 0u;
}

WASM_EXPORT uint32_t whackspn_get_io_buf(uint32_t slot) {
    switch (slot) {
    case SLOT_SERVER:
        return (uint32_t)(uintptr_t)g_server;
    case SLOT_DOMAIN:
        return (uint32_t)(uintptr_t)g_domain;
    case SLOT_ARG:
        return (uint32_t)(uintptr_t)g_arg;
    case SLOT_LOCAL_SERVER:
        return (uint32_t)(uintptr_t)g_local_server;
    case SLOT_SAM_NAME:
        return (uint32_t)(uintptr_t)g_sam_name;
    case SLOT_FLAT_NAME:
        return (uint32_t)(uintptr_t)g_flat_name;
    case SLOT_DNS_HOSTNAME:
        return (uint32_t)(uintptr_t)g_dns_hostname;
    case SLOT_NETBIOS_SPN:
        return (uint32_t)(uintptr_t)g_netbios_spn;
    case SLOT_DNS_SPN:
        return (uint32_t)(uintptr_t)g_dns_spn;
    case SLOT_DN_BUF:
        return (uint32_t)(uintptr_t)g_dn_buf;
    case SLOT_PERMISSIVE_OID:
        return (uint32_t)(uintptr_t)k_permissive_modify_oid;
    case SLOT_MOD_ATTR_TYPE:
        return (uint32_t)(uintptr_t)k_mod_attr_type;
    case SLOT_STATUS_MSG:
        return (uint32_t)(uintptr_t)g_status_msg;
    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t whackspn_get_io_cap(uint32_t slot) {
    switch (slot) {
    case SLOT_SERVER:
        return LOCAL_SERVER_CAP;
    case SLOT_DOMAIN:
        return MAX_PATH_LEN;
    case SLOT_ARG:
        return ARG_CAP;
    case SLOT_LOCAL_SERVER:
        return LOCAL_SERVER_CAP;
    case SLOT_SAM_NAME:
        return SAM_NAME_CAP;
    case SLOT_FLAT_NAME:
        return FLAT_NAME_CAP;
    case SLOT_DNS_HOSTNAME:
        return NAME_BUFFER_CAP;
    case SLOT_NETBIOS_SPN:
        return HOST_SPN_CAP;
    case SLOT_DNS_SPN:
        return NAME_BUFFER_CAP;
    case SLOT_DN_BUF:
        return DN_BUF_CAP;
    case SLOT_PERMISSIVE_OID:
        return (uint32_t)(sizeof(k_permissive_modify_oid) - 1u);
    case SLOT_MOD_ATTR_TYPE:
        return (uint32_t)(sizeof(k_mod_attr_type) - 1u);
    case SLOT_STATUS_MSG:
        return STATUS_MSG_CAP;
    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t whackspn_get_add_dollar(void) {
    return g_add_dollar;
}

WASM_EXPORT void whackspn_set_add_dollar(uint32_t val) {
    g_add_dollar = (val != 0u) ? 1u : 0u;
    g_account_flags = g_add_dollar ? UF_MACHINE_ACCOUNT_MASK : UF_NORMAL_ACCOUNT;
}

/*
 * Mirrors wmain() option parsing in whackspn.c:
 *   usage: whackspn [-$] machinename
 */
WASM_EXPORT uint32_t whackspn_parse_arg(uint32_t arg_len) {
    if (arg_len >= ARG_CAP) {
        arg_len = ARG_CAP - 1u;
    }
    g_arg[arg_len] = 0u;
    if (arg_len == 0u) {
        set_status_msg((const uint8_t *)"usage: whackspn [-$] machinename");
        return WHACK_ARG_MISSING;
    }
    if (g_arg[0] == (uint8_t)'-') {
        if (arg_len == 2u && g_arg[1] == (uint8_t)'$') {
            whackspn_set_add_dollar(0u);
            set_status_msg((const uint8_t *)"AddDollar=FALSE");
            return WHACK_ARG_OPTION_NO_DOLLAR;
        }
        set_status_msg((const uint8_t *)"unrecognized option");
        return WHACK_ARG_BAD_OPTION;
    }
    buf_copy(g_server, LOCAL_SERVER_CAP, g_arg, arg_len);
    set_status_msg((const uint8_t *)"machine name accepted");
    return WHACK_ARG_MACHINE_NAME;
}

/*
 * Mirrors FindDomainForServer() account name build in whackspn.c:
 *   wcsncpy(LocalServerName, Server, 63); if (AddDollar) wcscat(LocalServerName, L"$");
 */
WASM_EXPORT uint32_t whackspn_build_local_server(uint32_t server_len) {
    uint32_t n;
    if (server_len == 0u) {
        g_local_server[0] = 0u;
        g_local_server_len = 0u;
        return 0u;
    }
    if (server_len >= LOCAL_SERVER_CAP) {
        server_len = LOCAL_SERVER_CAP - 1u;
    }
    buf_zero(g_local_server, LOCAL_SERVER_CAP);
    n = buf_copy(g_local_server, LOCAL_SERVER_CAP, g_server, server_len);
    if (g_add_dollar != 0u) {
        if (n >= LOCAL_SERVER_CAP - 1u) {
            n = LOCAL_SERVER_CAP - 2u;
        }
        n = buf_append_byte(g_local_server, n, LOCAL_SERVER_CAP, (uint8_t)'$');
    }
    g_local_server_len = n;
    return n;
}

/*
 * Mirrors AddDnsHostNameAttribute() nameBuffer preparation in whackspn.c:
 *   <Server>.<DnsDomain>
 */
WASM_EXPORT uint32_t whackspn_build_dns_hostname(uint32_t server_len, uint32_t domain_len) {
    uint32_t n;
    if (server_len == 0u || domain_len == 0u) {
        g_dns_hostname[0] = 0u;
        g_dns_hostname_len = 0u;
        return 0u;
    }
    buf_zero(g_dns_hostname, NAME_BUFFER_CAP);
    n = buf_copy(g_dns_hostname, NAME_BUFFER_CAP, g_server, server_len);
    n = buf_append_byte(g_dns_hostname, n, NAME_BUFFER_CAP, (uint8_t)'.');
    n = buf_append(g_dns_hostname, n, NAME_BUFFER_CAP, g_domain, domain_len);
    g_dns_hostname_len = n;
    return n;
}

/*
 * Mirrors AddDnsHostNameAttribute() SamName construction in whackspn.c:
 *   <NetbiosDomainName>\<NetbiosComputerName>$
 * Returns 0 on failure (sets g_crack_status = DS_NAME_ERROR_NO_MAPPING if no dot).
 * Note: original whackspn.c dereferenced wcschr(SamName, L'.') without NULL check;
 * here a missing dot cleanly sets DS_NAME_ERROR_NO_MAPPING.
 */
WASM_EXPORT uint32_t whackspn_build_sam_name(uint32_t server_len, uint32_t domain_len) {
    uint32_t dot;
    uint32_t n;
    if (server_len == 0u || domain_len == 0u) {
        g_sam_name[0] = 0u;
        g_sam_name_len = 0u;
        g_crack_status = DS_NAME_ERROR_NOT_FOUND;
        return 0u;
    }
    dot = find_first_byte(g_domain, domain_len, (uint8_t)'.');
    if (dot == domain_len || dot == 0u) {
        g_sam_name[0] = 0u;
        g_sam_name_len = 0u;
        g_crack_status = DS_NAME_ERROR_NO_MAPPING;
        set_status_msg((const uint8_t *)"domain missing dot for NetBIOS prefix");
        return 0u;
    }
    if (dot > DNLEN || server_len > CNLEN) {
        g_sam_name[0] = 0u;
        g_sam_name_len = 0u;
        g_crack_status = DS_NAME_ERROR_NO_MAPPING;
        set_status_msg((const uint8_t *)"NetBIOS domain or computer exceeds DNLEN/CNLEN");
        return 0u;
    }
    buf_zero(g_sam_name, SAM_NAME_CAP);
    n = buf_copy(g_sam_name, SAM_NAME_CAP, g_domain, dot);
    n = buf_append_byte(g_sam_name, n, SAM_NAME_CAP, (uint8_t)'\\');
    n = buf_append(g_sam_name, n, SAM_NAME_CAP, g_server, server_len);
    n = buf_append_byte(g_sam_name, n, SAM_NAME_CAP, (uint8_t)'$');
    g_sam_name_len = n;
    g_crack_status = DS_NAME_NO_ERROR;
    return n;
}

/*
 * Mirrors AddHostSpn() FlatName construction in whackspn.c:
 *   <NetbiosDomain>\<Server>[optional '$']
 * Unlike AddDnsHostNameAttribute, AddHostSpn checks if Dot != NULL.
 */
WASM_EXPORT uint32_t whackspn_build_flat_name(uint32_t server_len, uint32_t domain_len) {
    uint32_t dot;
    uint32_t n;
    if (server_len == 0u || domain_len == 0u) {
        g_flat_name[0] = 0u;
        g_flat_name_len = 0u;
        return 0u;
    }
    dot = find_first_byte(g_domain, domain_len, (uint8_t)'.');
    if (dot == 0u) {
        return 0u;
    }
    buf_zero(g_flat_name, FLAT_NAME_CAP);
    n = buf_copy(g_flat_name, FLAT_NAME_CAP, g_domain, dot);
    n = buf_append_byte(g_flat_name, n, FLAT_NAME_CAP, (uint8_t)'\\');
    n = buf_append(g_flat_name, n, FLAT_NAME_CAP, g_server, server_len);
    if (g_add_dollar != 0u) {
        n = buf_append_byte(g_flat_name, n, FLAT_NAME_CAP, (uint8_t)'$');
    }
    g_flat_name_len = n;
    return n;
}

/*
 * Mirrors AddHostSpn() HostSpn construction in whackspn.c:
 *   1. "HOST/<Server>"
 *   2. "HOST/<Server>.<DnsDomain>"
 * Returns bitmask: bit 0 = NetBIOS SPN built, bit 1 = DNS SPN built.
 */
WASM_EXPORT uint32_t whackspn_build_spns(uint32_t server_len, uint32_t domain_len) {
    uint32_t mask = 0u;
    uint32_t n;
    buf_zero(g_netbios_spn, HOST_SPN_CAP);
    buf_zero(g_dns_spn, NAME_BUFFER_CAP);
    g_netbios_spn_len = 0u;
    g_dns_spn_len = 0u;

    if (server_len == 0u) {
        return 0u;
    }
    n = buf_copy(g_netbios_spn, HOST_SPN_CAP, k_host_prefix, 5u);
    n = buf_append(g_netbios_spn, n, HOST_SPN_CAP, g_server, server_len);
    g_netbios_spn_len = n;
    mask |= 1u;

    if (domain_len > 0u) {
        n = buf_copy(g_dns_spn, NAME_BUFFER_CAP, k_host_prefix, 5u);
        n = buf_append(g_dns_spn, n, NAME_BUFFER_CAP, g_server, server_len);
        n = buf_append_byte(g_dns_spn, n, NAME_BUFFER_CAP, (uint8_t)'.');
        n = buf_append(g_dns_spn, n, NAME_BUFFER_CAP, g_domain, domain_len);
        g_dns_spn_len = n;
        mask |= 2u;
    }
    return mask;
}

/*
 * Parse and validate an SPN stored in g_arg:
 *   serviceclass/host[:port][/servicename]
 * Returns 1 if valid, 0 if invalid.
 */
WASM_EXPORT uint32_t whackspn_parse_spn(uint32_t len) {
    uint32_t slash1;
    uint32_t host_start;
    uint32_t host_end;
    uint32_t colon;
    uint32_t i;
    uint32_t port = 0u;
    uint32_t has_dot = 0u;

    g_spn_port = 0u;
    g_spn_is_fqdn = 0u;
    g_spn_has_service_name = 0u;

    if (len < 3u || len >= ARG_CAP) {
        set_status_msg((const uint8_t *)"invalid SPN length");
        return 0u;
    }
    g_arg[len] = 0u;

    slash1 = find_first_byte(g_arg, len, (uint8_t)'/');
    if (slash1 == 0u || slash1 >= len - 1u) {
        set_status_msg((const uint8_t *)"SPN missing serviceclass/host separator");
        return 0u;
    }
    for (i = 0u; i < slash1; ++i) {
        if (!is_alnum_ascii(g_arg[i]) && g_arg[i] != (uint8_t)'-' && g_arg[i] != (uint8_t)'_') {
            set_status_msg((const uint8_t *)"SPN invalid serviceclass char");
            return 0u;
        }
    }

    host_start = slash1 + 1u;
    host_end = host_start;
    colon = len;
    while (host_end < len && g_arg[host_end] != (uint8_t)'/') {
        if (g_arg[host_end] == (uint8_t)':') {
            if (colon != len) {
                set_status_msg((const uint8_t *)"SPN multiple colons in host");
                return 0u;
            }
            colon = host_end;
        }
        host_end += 1u;
    }

    if (host_end < len && g_arg[host_end] == (uint8_t)'/') {
        if (host_end + 1u >= len) {
            set_status_msg((const uint8_t *)"SPN trailing slash with empty servicename");
            return 0u;
        }
        g_spn_has_service_name = 1u;
    }

    if (colon != len) {
        uint32_t port_start = colon + 1u;
        if (port_start >= host_end) {
            set_status_msg((const uint8_t *)"SPN empty port");
            return 0u;
        }
        for (i = port_start; i < host_end; ++i) {
            uint8_t c = g_arg[i];
            if (c < (uint8_t)'0' || c > (uint8_t)'9') {
                set_status_msg((const uint8_t *)"SPN non-numeric port");
                return 0u;
            }
            port = port * 10u + (uint32_t)(c - (uint8_t)'0');
            if (port > 65535u) {
                set_status_msg((const uint8_t *)"SPN port out of range");
                return 0u;
            }
        }
        if (port == 0u) {
            set_status_msg((const uint8_t *)"SPN port must be 1..65535");
            return 0u;
        }
        g_spn_port = port;
        host_end = colon;
    }

    if (host_end <= host_start) {
        set_status_msg((const uint8_t *)"SPN empty host");
        return 0u;
    }
    if (!validate_dns_name(g_arg + host_start, host_end - host_start)) {
        set_status_msg((const uint8_t *)"SPN invalid host syntax");
        return 0u;
    }
    for (i = host_start; i < host_end; ++i) {
        if (g_arg[i] == (uint8_t)'.') {
            has_dot = 1u;
            break;
        }
    }
    g_spn_is_fqdn = has_dot;
    set_status_msg((const uint8_t *)"SPN valid");
    return 1u;
}

WASM_EXPORT uint32_t whackspn_get_spn_port(void) {
    return g_spn_port;
}

WASM_EXPORT uint32_t whackspn_get_spn_is_fqdn(void) {
    return g_spn_is_fqdn;
}

WASM_EXPORT uint32_t whackspn_get_spn_has_service_name(void) {
    return g_spn_has_service_name;
}

/*
 * Build RFC 1779 Distinguished Name for a computer account:
 *   CN=<Server>,CN=Computers,DC=<lbl1>,DC=<lbl2>,...
 * Mirrors DsCrackNamesW(DS_NT4_ACCOUNT_NAME -> DS_FQDN_1779_NAME) output shape.
 */
WASM_EXPORT uint32_t whackspn_build_fqdn_dn(uint32_t server_len, uint32_t domain_len) {
    uint32_t n = 0u;
    uint32_t i = 0u;
    uint32_t lbl_start = 0u;

    buf_zero(g_dn_buf, DN_BUF_CAP);
    g_dn_len = 0u;

    if (server_len == 0u || server_len > CNLEN) {
        set_status_msg((const uint8_t *)"invalid server name for DN");
        return 0u;
    }
    if (!validate_dns_name(g_domain, domain_len)) {
        set_status_msg((const uint8_t *)"invalid DNS domain for DN");
        return 0u;
    }

    n = buf_append(g_dn_buf, n, DN_BUF_CAP, k_cn_prefix, 3u);
    n = buf_append(g_dn_buf, n, DN_BUF_CAP, g_server, server_len);
    n = buf_append(g_dn_buf, n, DN_BUF_CAP, k_cn_computers, 13u);

    for (i = 0u; i <= domain_len; ++i) {
        if (i == domain_len || g_domain[i] == (uint8_t)'.') {
            uint32_t lbl_len = i - lbl_start;
            n = buf_append(g_dn_buf, n, DN_BUF_CAP, k_dc_prefix, 4u);
            n = buf_append(g_dn_buf, n, DN_BUF_CAP, g_domain + lbl_start, lbl_len);
            lbl_start = i + 1u;
        }
    }

    g_dn_len = n;
    return n;
}

/*
 * Validate an RFC 1779 DN in g_dn_buf (comma-separated ATTR=VALUE RDNs).
 * Returns the number of RDNs if valid, 0 if invalid.
 */
WASM_EXPORT uint32_t whackspn_validate_dn(uint32_t dn_len) {
    uint32_t i = 0u;
    uint32_t rdn_count = 0u;
    uint32_t part_start = 0u;

    if (dn_len == 0u || dn_len >= DN_BUF_CAP) {
        return 0u;
    }
    for (i = 0u; i <= dn_len; ++i) {
        if (i == dn_len || g_dn_buf[i] == (uint8_t)',') {
            uint32_t part_len = i - part_start;
            uint32_t eq;
            uint32_t k;
            if (part_len < 3u) {
                return 0u;
            }
            eq = find_first_byte(g_dn_buf + part_start, part_len, (uint8_t)'=');
            if (eq == 0u || eq >= part_len - 1u) {
                return 0u;
            }
            for (k = 0u; k < eq; ++k) {
                if (!is_alnum_ascii(g_dn_buf[part_start + k])) {
                    return 0u;
                }
            }
            rdn_count += 1u;
            part_start = i + 1u;
        }
    }
    return rdn_count;
}

/*
 * Mirrors switch (LdapStatus) in AddDnsHostNameAttribute() (whackspn.c):
 *   case -1:             transport/handle error (ld_errno)
 *   case 0:              timeout (LDAP_TIMEOUT)
 *   case LDAP_RES_MODIFY: check lm_returncode == 0
 *   default:             unexpected LDAP result
 */
WASM_EXPORT uint32_t whackspn_eval_ldap_result(int32_t result_type, uint32_t lm_returncode) {
    if (result_type == -1) {
        g_ldap_status = LDAP_SERVER_DOWN;
        g_net_status = LDAP_SERVER_DOWN;
        set_status_msg((const uint8_t *)"ldap_result error (-1)");
        return WHACK_EVAL_ERR_TRANSPORT;
    }
    if (result_type == 0) {
        g_ldap_status = LDAP_TIMEOUT;
        g_net_status = LDAP_TIMEOUT;
        set_status_msg((const uint8_t *)"ldap_result timeout (0)");
        return WHACK_EVAL_ERR_TIMEOUT;
    }
    if (result_type == (int32_t)LDAP_RES_MODIFY) {
        if (lm_returncode != LDAP_SUCCESS) {
            g_ldap_status = lm_returncode;
            g_net_status = lm_returncode;
            set_status_msg((const uint8_t *)"ldap_result modify failed");
            return WHACK_EVAL_ERR_MODIFY_CODE;
        }
        g_ldap_status = LDAP_SUCCESS;
        g_net_status = 0u;
        set_status_msg((const uint8_t *)"SPN: Set successfully on DC");
        return WHACK_EVAL_OK;
    }
    g_ldap_status = (uint32_t)result_type;
    g_net_status = (uint32_t)result_type;
    set_status_msg((const uint8_t *)"ldap_result unexpected result");
    return WHACK_EVAL_ERR_UNEXPECTED;
}

/*
 * Runs the deterministic preparation pipeline of AddHostSpn() and
 * AddDnsHostNameAttribute() from whackspn.c end-to-end.
 * Returns DS_NAME_NO_ERROR (0) on success or exact failure status code.
 */
WASM_EXPORT uint32_t whackspn_run_pipeline(uint32_t server_len, uint32_t domain_len, uint32_t add_dollar) {
    uint32_t rdn_count;
    whackspn_set_add_dollar(add_dollar);

    if (server_len == 0u || server_len > CNLEN) {
        g_crack_status = DS_NAME_ERROR_NOT_FOUND;
        set_status_msg((const uint8_t *)"invalid server length");
        return g_crack_status;
    }
    if (!validate_dns_name(g_domain, domain_len)) {
        g_crack_status = DS_NAME_ERROR_NO_MAPPING;
        set_status_msg((const uint8_t *)"invalid DNS domain");
        return g_crack_status;
    }
    if (whackspn_build_local_server(server_len) == 0u) {
        g_crack_status = DS_NAME_ERROR_RESOLVING;
        return g_crack_status;
    }
    if (whackspn_build_flat_name(server_len, domain_len) == 0u) {
        g_crack_status = DS_NAME_ERROR_NO_MAPPING;
        return g_crack_status;
    }
    if (whackspn_build_sam_name(server_len, domain_len) == 0u) {
        return g_crack_status;
    }
    if (whackspn_build_dns_hostname(server_len, domain_len) == 0u) {
        g_crack_status = DS_NAME_ERROR_NO_MAPPING;
        return g_crack_status;
    }
    if (whackspn_build_spns(server_len, domain_len) != 3u) {
        g_crack_status = DS_NAME_ERROR_NO_MAPPING;
        return g_crack_status;
    }
    if (whackspn_build_fqdn_dn(server_len, domain_len) == 0u) {
        g_crack_status = DS_NAME_ERROR_NO_MAPPING;
        return g_crack_status;
    }
    rdn_count = whackspn_validate_dn(g_dn_len);
    if (rdn_count < 3u) {
        g_crack_status = DS_NAME_ERROR_RESOLVING;
        set_status_msg((const uint8_t *)"DN validation failed");
        return g_crack_status;
    }

    g_ldap_port = LDAP_PORT;
    g_ldap_timelimit = LDAP_DEFAULT_TIMELIMIT_SEC;
    g_ldap_referrals = LDAP_OPT_OFF;
    g_ldap_auth_method = LDAP_AUTH_NEGOTIATE;
    g_ldap_mod_op = LDAP_MOD_ADD;
    g_ldap_msg_all = LDAP_MSG_ALL;
    g_dc_flags = DS_DIRECTORY_SERVICE_REQUIRED | DS_RETURN_DNS_NAME;
    g_spn_op = DS_SPN_ADD_SPN_OP;

    whackspn_eval_ldap_result((int32_t)LDAP_RES_MODIFY, LDAP_SUCCESS);
    g_crack_status = DS_NAME_NO_ERROR;
    set_status_msg((const uint8_t *)"Updated object");
    return DS_NAME_NO_ERROR;
}

WASM_EXPORT uint32_t whackspn_get_config(uint32_t key) {
    switch (key) {
    case 0u:  return g_ldap_port;
    case 1u:  return g_ldap_timelimit;
    case 2u:  return g_ldap_referrals;
    case 3u:  return g_ldap_auth_method;
    case 4u:  return g_ldap_mod_op;
    case 5u:  return g_dc_flags;
    case 6u:  return g_account_flags;
    case 7u:  return g_spn_op;
    case 8u:  return g_ldap_msg_all;
    case 9u:  return DS_NT4_ACCOUNT_NAME;
    case 10u: return DS_FQDN_1779_NAME;
    case 11u: return g_crack_status;
    case 12u: return g_net_status;
    case 13u: return g_ldap_status;
    case 14u: return g_add_dollar;
    case 15u: return CNLEN;
    case 16u: return DNLEN;
    case 17u: return SAM_NAME_CAP;
    case 18u: return LOCAL_SERVER_CAP;
    case 19u: return NAME_BUFFER_CAP;
    default:  return 0u;
    }
}

WASM_EXPORT uint32_t whackspn_get_local_server_len(void) { return g_local_server_len; }
WASM_EXPORT uint32_t whackspn_get_sam_name_len(void)     { return g_sam_name_len; }
WASM_EXPORT uint32_t whackspn_get_flat_name_len(void)    { return g_flat_name_len; }
WASM_EXPORT uint32_t whackspn_get_dns_hostname_len(void) { return g_dns_hostname_len; }
WASM_EXPORT uint32_t whackspn_get_netbios_spn_len(void)  { return g_netbios_spn_len; }
WASM_EXPORT uint32_t whackspn_get_dns_spn_len(void)      { return g_dns_spn_len; }
WASM_EXPORT uint32_t whackspn_get_dn_len(void)           { return g_dn_len; }
