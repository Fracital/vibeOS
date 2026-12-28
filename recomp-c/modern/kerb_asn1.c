/*
 * Standalone wasm32 RFC 4120 Kerberos v5 ASN.1 DER wire-format codec
 * (backing kerberos.dll / secur32.dll).
 *
 * Specifications implemented:
 *   - ITU-T X.690: ASN.1 Distinguished Encoding Rules (DER)
 *       Universal tags, context-specific [0]..[31], APPLICATION [1..30],
 *       definite-length only, minimal length/tag/integer/bitstring checks.
 *   - IETF RFC 4120 (The Kerberos Network Authentication Service (V5)):
 *       Section 5.2.2: PrincipalName, Realm, KerberosString
 *       Section 5.2.3: KerberosTime (GeneralizedTime YYYYMMDDHHMMSSZ)
 *       Section 5.2.5: HostAddress, HostAddresses
 *       Section 5.2.7: PA-DATA
 *       Section 5.2.9: EncryptedData
 *       Section 5.3:   Ticket [APPLICATION 1]
 *       Section 5.4.1: KDC-REQ (AS-REQ [APPLICATION 10], TGS-REQ [APPLICATION 12])
 *       Section 5.4.2: KDC-REP (AS-REP [APPLICATION 11], TGS-REP [APPLICATION 13])
 *       Section 5.5.1: AP-REQ [APPLICATION 14]
 *       Section 5.5.2: AP-REP [APPLICATION 15]
 *       Section 5.9.1: KRB-ERROR [APPLICATION 30]
 *       Section 7.5.9: Error Codes (complete RFC 4120 error-code name table)
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No signed char ABI parameters (BYTE / uint8_t only).
 *   - Plain ASCII only. No stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (ILP32 wasm32 layout) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI version and limits ---- */

#define KERB_ABI_VERSION        0x00010000u
#define KERB_SCRATCH_SIZE       16384u
#define KERB_IO_BUF_SIZE        8192u
#define KERB_TEMP_BUF_SIZE      8192u
#define KERB_BODY_BUF_SIZE      8192u
#define KERB_MAX_DEPTH          32u

#define KERB_MAX_NAME_PARTS     8u
#define KERB_MAX_NAME_PART_LEN  128u
#define KERB_MAX_REALM_LEN      255u
#define KERB_MAX_CIPHER_LEN     4096u
#define KERB_MAX_PADATA         8u
#define KERB_MAX_PADATA_LEN     512u
#define KERB_MAX_ETYPES         16u
#define KERB_MAX_ADDRESSES      8u
#define KERB_MAX_ADDR_LEN       64u
#define KERB_MAX_ADD_TICKETS    2u
#define KERB_MAX_ETEXT_LEN      256u
#define KERB_MAX_EDATA_LEN      2048u

#define KERB_PROTOCOL_VERSION   5

/* ---- Status / error codes ---- */

#define KERB_OK                 0
#define KERB_ERR_INVALID        -1
#define KERB_ERR_BUFFER_SMALL   -2
#define KERB_ERR_TRUNCATED      -3
#define KERB_ERR_BAD_TAG        -4
#define KERB_ERR_BAD_LENGTH     -5
#define KERB_ERR_NON_DER        -6
#define KERB_ERR_TRAILING       -7
#define KERB_ERR_OVERFLOW       -8
#define KERB_ERR_DEPTH          -9
#define KERB_ERR_BAD_VERSION    -10
#define KERB_ERR_BAD_MSG_TYPE   -11
#define KERB_ERR_BAD_TIME       -12
#define KERB_ERR_BAD_STRING     -13
#define KERB_ERR_BAD_BITSTRING  -14
#define KERB_ERR_MISSING_FIELD  -15
#define KERB_ERR_TOO_MANY       -16
#define KERB_ERR_UNSUPPORTED    -17

/* ---- ASN.1 DER classes and tags ---- */

#define ASN1_CLASS_UNIV         0x00u
#define ASN1_CLASS_APP          0x40u
#define ASN1_CLASS_CTX          0x80u
#define ASN1_CLASS_PRIV         0xC0u
#define ASN1_CLASS_MASK         0xC0u
#define ASN1_CONSTRUCTED        0x20u
#define ASN1_TAG_NUM_MASK       0x1Fu

#define ASN1_TAG_BOOLEAN        1u
#define ASN1_TAG_INTEGER        2u
#define ASN1_TAG_BIT_STRING     3u
#define ASN1_TAG_OCTET_STRING   4u
#define ASN1_TAG_NULL           5u
#define ASN1_TAG_OID            6u
#define ASN1_TAG_SEQUENCE       16u
#define ASN1_TAG_SET            17u
#define ASN1_TAG_PRINTABLE_STR  19u
#define ASN1_TAG_IA5_STR        22u
#define ASN1_TAG_UTC_TIME       23u
#define ASN1_TAG_GEN_TIME       24u
#define ASN1_TAG_GENERAL_STR    27u

/* ---- RFC 4120 APPLICATION message tags ---- */

#define KRB_APP_TICKET          1u
#define KRB_APP_AUTHENTICATOR   2u
#define KRB_APP_ENC_TICKET_PART 3u
#define KRB_APP_AS_REQ          10u
#define KRB_APP_AS_REP          11u
#define KRB_APP_TGS_REQ         12u
#define KRB_APP_TGS_REP         13u
#define KRB_APP_AP_REQ          14u
#define KRB_APP_AP_REP          15u
#define KRB_APP_KRB_SAFE        20u
#define KRB_APP_KRB_PRIV        21u
#define KRB_APP_KRB_CRED        22u
#define KRB_APP_ENC_AS_REP_PART 25u
#define KRB_APP_ENC_TGS_REP_PART 26u
#define KRB_APP_ENC_AP_REP_PART 27u
#define KRB_APP_ENC_KRB_PRIV_PART 28u
#define KRB_APP_ENC_KRB_CRED_PART 29u
#define KRB_APP_KRB_ERROR       30u

/* ---- RFC 4120 Principal name types ---- */

#define KRB_NT_UNKNOWN          0
#define KRB_NT_PRINCIPAL        1
#define KRB_NT_SRV_INST         2
#define KRB_NT_SRV_HST          3
#define KRB_NT_SRV_XHST         4
#define KRB_NT_UID              5
#define KRB_NT_X500_PRINCIPAL   6
#define KRB_NT_SMTP_NAME        7
#define KRB_NT_ENTERPRISE       10

/* ---- Common RFC 4120 / RFC 3961 / RFC 8009 encryption types ---- */

#define ETYPE_DES_CBC_CRC                1
#define ETYPE_DES_CBC_MD4                2
#define ETYPE_DES_CBC_MD5                3
#define ETYPE_DES3_CBC_SHA1              16
#define ETYPE_AES128_CTS_HMAC_SHA1_96    17
#define ETYPE_AES256_CTS_HMAC_SHA1_96    18
#define ETYPE_AES128_CTS_HMAC_SHA256_128 19
#define ETYPE_AES256_CTS_HMAC_SHA384_192 20
#define ETYPE_ARCFOUR_HMAC               23
#define ETYPE_ARCFOUR_HMAC_EXP           24

/* ---- Freestanding memory helpers (avoid libc imports) ---- */

INTERNAL void krb_copy_bytes(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    if (dst == NULL || src == NULL || len == 0u) {
        return;
    }
    if (dst < src) {
        for (i = 0u; i < len; i++) {
            dst[i] = src[i];
        }
    } else if (dst > src) {
        for (i = len; i > 0u; i--) {
            dst[i - 1u] = src[i - 1u];
        }
    }
}

INTERNAL void krb_zero_bytes(BYTE *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    if (dst == NULL) {
        return;
    }
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL DWORD krb_cstr_len(const BYTE *s) {
    DWORD n = 0u;
    if (s == NULL) {
        return 0u;
    }
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

/* ---- Core data structures ---- */

typedef struct {
    BYTE  tag_class;
    BYTE  constructed;
    BYTE  pad0;
    BYTE  pad1;
    DWORD tag_num;
    DWORD hdr_len;
    DWORD val_off;
    DWORD val_len;
    DWORD total_len;
} kerb_tlv_t;

typedef struct {
    WORD year;
    BYTE month;
    BYTE day;
    BYTE hour;
    BYTE minute;
    BYTE second;
    BYTE valid;
} kerb_time_t;

typedef struct {
    LONG  name_type;
    DWORD count;
    DWORD lens[KERB_MAX_NAME_PARTS];
    BYTE  parts[KERB_MAX_NAME_PARTS][KERB_MAX_NAME_PART_LEN];
} kerb_principal_t;

typedef struct {
    DWORD len;
    BYTE  data[KERB_MAX_REALM_LEN];
} kerb_realm_t;

typedef struct {
    LONG  etype;
    BYTE  has_kvno;
    BYTE  pad0;
    BYTE  pad1;
    BYTE  pad2;
    DWORD kvno;
    DWORD cipher_len;
    BYTE  cipher[KERB_MAX_CIPHER_LEN];
} kerb_enc_data_t;

typedef struct {
    LONG  addr_type;
    DWORD len;
    BYTE  data[KERB_MAX_ADDR_LEN];
} kerb_address_t;

typedef struct {
    LONG  padata_type;
    DWORD len;
    BYTE  data[KERB_MAX_PADATA_LEN];
} kerb_padata_t;

typedef struct {
    LONG             tkt_vno;
    kerb_realm_t     realm;
    kerb_principal_t sname;
    kerb_enc_data_t  enc_part;
} kerb_ticket_t;

typedef struct {
    DWORD            kdc_options;
    BYTE             has_cname;
    BYTE             has_sname;
    BYTE             has_from;
    BYTE             has_rtime;
    kerb_principal_t cname;
    kerb_realm_t     realm;
    kerb_principal_t sname;
    kerb_time_t      from;
    kerb_time_t      till;
    kerb_time_t      rtime;
    DWORD            nonce;
    DWORD            etype_count;
    LONG             etypes[KERB_MAX_ETYPES];
    DWORD            addr_count;
    kerb_address_t   addresses[KERB_MAX_ADDRESSES];
    BYTE             has_enc_auth_data;
    BYTE             pad0;
    BYTE             pad1;
    BYTE             pad2;
    kerb_enc_data_t  enc_auth_data;
    DWORD            add_ticket_count;
    kerb_ticket_t    add_tickets[KERB_MAX_ADD_TICKETS];
} kerb_kdc_req_body_t;

typedef struct {
    LONG                pvno;
    LONG                msg_type;
    DWORD               padata_count;
    kerb_padata_t       padata[KERB_MAX_PADATA];
    kerb_kdc_req_body_t req_body;
} kerb_kdc_req_t;

typedef struct {
    LONG             pvno;
    LONG             msg_type;
    DWORD            padata_count;
    kerb_padata_t    padata[KERB_MAX_PADATA];
    kerb_realm_t     crealm;
    kerb_principal_t cname;
    kerb_ticket_t    ticket;
    kerb_enc_data_t  enc_part;
} kerb_kdc_rep_t;

typedef struct {
    LONG            pvno;
    LONG            msg_type;
    DWORD           ap_options;
    kerb_ticket_t   ticket;
    kerb_enc_data_t authenticator;
} kerb_ap_req_t;

typedef struct {
    LONG            pvno;
    LONG            msg_type;
    kerb_enc_data_t enc_part;
} kerb_ap_rep_t;

typedef struct {
    LONG             pvno;
    LONG             msg_type;
    BYTE             has_ctime;
    BYTE             has_cusec;
    BYTE             has_crealm;
    BYTE             has_cname;
    kerb_time_t      ctime;
    LONG             cusec;
    kerb_time_t      stime;
    LONG             susec;
    LONG             error_code;
    kerb_realm_t     crealm;
    kerb_principal_t cname;
    kerb_realm_t     realm;
    kerb_principal_t sname;
    BYTE             has_etext;
    BYTE             has_edata;
    BYTE             pad0;
    BYTE             pad1;
    DWORD            etext_len;
    BYTE             etext[KERB_MAX_ETEXT_LEN];
    DWORD            edata_len;
    BYTE             edata[KERB_MAX_EDATA_LEN];
} kerb_error_t;

/* ---- Static scratch & working state (64 KiB wasm32 stack limit) ---- */

static BYTE g_kerb_scratch[KERB_SCRATCH_SIZE];
static BYTE g_kerb_io_buf[KERB_IO_BUF_SIZE];
static BYTE g_kerb_temp_buf[KERB_TEMP_BUF_SIZE];
static BYTE g_kerb_body_buf[KERB_BODY_BUF_SIZE];

static kerb_ticket_t   g_kerb_ticket;
static kerb_kdc_req_t  g_kerb_kdc_req;
static kerb_kdc_rep_t  g_kerb_kdc_rep;
static kerb_ap_req_t   g_kerb_ap_req;
static kerb_ap_rep_t   g_kerb_ap_rep;
static kerb_error_t    g_kerb_error;
static kerb_tlv_t      g_kerb_last_tlv;
static kerb_time_t     g_kerb_last_time;
static kerb_principal_t g_kerb_principal;
static kerb_enc_data_t g_kerb_enc_data;
static kerb_ticket_t   g_kerb_nested_ticket;
static BYTE            g_kerb_nested_buf[KERB_TEMP_BUF_SIZE];
static DWORD           g_kerb_last_consumed;

/* ---- ABI discovery & scratch accessors ---- */

WASM_EXPORT DWORD kerb_abi_version(void) {
    return KERB_ABI_VERSION;
}

WASM_EXPORT BYTE *kerb_get_scratch_ptr(void) {
    return g_kerb_scratch;
}

WASM_EXPORT DWORD kerb_get_scratch_size(void) {
    return KERB_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *kerb_get_io_buf_ptr(void) {
    return g_kerb_io_buf;
}

WASM_EXPORT DWORD kerb_get_io_buf_size(void) {
    return KERB_IO_BUF_SIZE;
}

WASM_EXPORT DWORD kerb_get_last_consumed(void) {
    return g_kerb_last_consumed;
}

WASM_EXPORT const kerb_tlv_t *kerb_get_last_tlv(void) {
    return &g_kerb_last_tlv;
}

WASM_EXPORT const kerb_time_t *kerb_get_last_time(void) {
    return &g_kerb_last_time;
}

WASM_EXPORT const kerb_ticket_t *kerb_get_ticket(void) {
    return &g_kerb_ticket;
}

WASM_EXPORT const kerb_kdc_req_t *kerb_get_kdc_req(void) {
    return &g_kerb_kdc_req;
}

WASM_EXPORT const kerb_kdc_rep_t *kerb_get_kdc_rep(void) {
    return &g_kerb_kdc_rep;
}

WASM_EXPORT const kerb_ap_req_t *kerb_get_ap_req(void) {
    return &g_kerb_ap_req;
}

WASM_EXPORT const kerb_ap_rep_t *kerb_get_ap_rep(void) {
    return &g_kerb_ap_rep;
}

WASM_EXPORT const kerb_error_t *kerb_get_error(void) {
    return &g_kerb_error;
}

WASM_EXPORT void kerb_reset(void) {
    krb_zero_bytes(g_kerb_scratch, sizeof(g_kerb_scratch));
    krb_zero_bytes(g_kerb_io_buf, sizeof(g_kerb_io_buf));
    krb_zero_bytes((BYTE *)&g_kerb_ticket, sizeof(g_kerb_ticket));
    krb_zero_bytes((BYTE *)&g_kerb_kdc_req, sizeof(g_kerb_kdc_req));
    krb_zero_bytes((BYTE *)&g_kerb_kdc_rep, sizeof(g_kerb_kdc_rep));
    krb_zero_bytes((BYTE *)&g_kerb_ap_req, sizeof(g_kerb_ap_req));
    krb_zero_bytes((BYTE *)&g_kerb_ap_rep, sizeof(g_kerb_ap_rep));
    krb_zero_bytes((BYTE *)&g_kerb_error, sizeof(g_kerb_error));
    krb_zero_bytes((BYTE *)&g_kerb_last_tlv, sizeof(g_kerb_last_tlv));
    krb_zero_bytes((BYTE *)&g_kerb_last_time, sizeof(g_kerb_last_time));
    g_kerb_last_consumed = 0u;
}

/* ---- Lookup tables: msg-type, etype, RFC 4120 error codes ---- */

WASM_EXPORT const BYTE *kerb_msg_type_name(DWORD msg_type) {
    switch (msg_type) {
        case KRB_APP_TICKET:            return (const BYTE *)"TICKET";
        case KRB_APP_AUTHENTICATOR:     return (const BYTE *)"AUTHENTICATOR";
        case KRB_APP_ENC_TICKET_PART:   return (const BYTE *)"ENC-TICKET-PART";
        case KRB_APP_AS_REQ:            return (const BYTE *)"AS-REQ";
        case KRB_APP_AS_REP:            return (const BYTE *)"AS-REP";
        case KRB_APP_TGS_REQ:           return (const BYTE *)"TGS-REQ";
        case KRB_APP_TGS_REP:           return (const BYTE *)"TGS-REP";
        case KRB_APP_AP_REQ:            return (const BYTE *)"AP-REQ";
        case KRB_APP_AP_REP:            return (const BYTE *)"AP-REP";
        case KRB_APP_KRB_SAFE:          return (const BYTE *)"KRB-SAFE";
        case KRB_APP_KRB_PRIV:          return (const BYTE *)"KRB-PRIV";
        case KRB_APP_KRB_CRED:          return (const BYTE *)"KRB-CRED";
        case KRB_APP_ENC_AS_REP_PART:   return (const BYTE *)"ENC-AS-REP-PART";
        case KRB_APP_ENC_TGS_REP_PART:  return (const BYTE *)"ENC-TGS-REP-PART";
        case KRB_APP_ENC_AP_REP_PART:   return (const BYTE *)"ENC-AP-REP-PART";
        case KRB_APP_ENC_KRB_PRIV_PART: return (const BYTE *)"ENC-KRB-PRIV-PART";
        case KRB_APP_ENC_KRB_CRED_PART: return (const BYTE *)"ENC-KRB-CRED-PART";
        case KRB_APP_KRB_ERROR:         return (const BYTE *)"KRB-ERROR";
        default:                        return (const BYTE *)"UNKNOWN";
    }
}

WASM_EXPORT const BYTE *kerb_etype_name(LONG etype) {
    switch (etype) {
        case ETYPE_DES_CBC_CRC:                return (const BYTE *)"des-cbc-crc";
        case ETYPE_DES_CBC_MD4:                return (const BYTE *)"des-cbc-md4";
        case ETYPE_DES_CBC_MD5:                return (const BYTE *)"des-cbc-md5";
        case ETYPE_DES3_CBC_SHA1:              return (const BYTE *)"des3-cbc-sha1";
        case ETYPE_AES128_CTS_HMAC_SHA1_96:    return (const BYTE *)"aes128-cts-hmac-sha1-96";
        case ETYPE_AES256_CTS_HMAC_SHA1_96:    return (const BYTE *)"aes256-cts-hmac-sha1-96";
        case ETYPE_AES128_CTS_HMAC_SHA256_128: return (const BYTE *)"aes128-cts-hmac-sha256-128";
        case ETYPE_AES256_CTS_HMAC_SHA384_192: return (const BYTE *)"aes256-cts-hmac-sha384-192";
        case ETYPE_ARCFOUR_HMAC:               return (const BYTE *)"arcfour-hmac";
        case ETYPE_ARCFOUR_HMAC_EXP:           return (const BYTE *)"arcfour-hmac-exp";
        default:                               return (const BYTE *)"unknown-etype";
    }
}

/* Complete RFC 4120 Section 7.5.9 error code names (0..69) */
WASM_EXPORT const BYTE *kerb_error_code_name(LONG code) {
    switch (code) {
        case 0:  return (const BYTE *)"KDC_ERR_NONE";
        case 1:  return (const BYTE *)"KDC_ERR_NAME_EXP";
        case 2:  return (const BYTE *)"KDC_ERR_SERVICE_EXP";
        case 3:  return (const BYTE *)"KDC_ERR_BAD_PVNO";
        case 4:  return (const BYTE *)"KDC_ERR_C_OLD_MAST_KVNO";
        case 5:  return (const BYTE *)"KDC_ERR_S_OLD_MAST_KVNO";
        case 6:  return (const BYTE *)"KDC_ERR_C_PRINCIPAL_UNKNOWN";
        case 7:  return (const BYTE *)"KDC_ERR_S_PRINCIPAL_UNKNOWN";
        case 8:  return (const BYTE *)"KDC_ERR_PRINCIPAL_NOT_UNIQUE";
        case 9:  return (const BYTE *)"KDC_ERR_NULL_KEY";
        case 10: return (const BYTE *)"KDC_ERR_CANNOT_POSTDATE";
        case 11: return (const BYTE *)"KDC_ERR_NEVER_VALID";
        case 12: return (const BYTE *)"KDC_ERR_POLICY";
        case 13: return (const BYTE *)"KDC_ERR_BADOPTION";
        case 14: return (const BYTE *)"KDC_ERR_ETYPE_NOSUPP";
        case 15: return (const BYTE *)"KDC_ERR_SUMTYPE_NOSUPP";
        case 16: return (const BYTE *)"KDC_ERR_PADATA_TYPE_NOSUPP";
        case 17: return (const BYTE *)"KDC_ERR_TRTYPE_NOSUPP";
        case 18: return (const BYTE *)"KDC_ERR_CLIENT_REVOKED";
        case 19: return (const BYTE *)"KDC_ERR_SERVICE_REVOKED";
        case 20: return (const BYTE *)"KDC_ERR_TGT_REVOKED";
        case 21: return (const BYTE *)"KDC_ERR_CLIENT_NOTYET";
        case 22: return (const BYTE *)"KDC_ERR_SERVICE_NOTYET";
        case 23: return (const BYTE *)"KDC_ERR_KEY_EXPIRED";
        case 24: return (const BYTE *)"KDC_ERR_PREAUTH_FAILED";
        case 25: return (const BYTE *)"KDC_ERR_PREAUTH_REQUIRED";
        case 26: return (const BYTE *)"KDC_ERR_SERVER_NOMATCH";
        case 27: return (const BYTE *)"KDC_ERR_MUST_USE_USER2USER";
        case 28: return (const BYTE *)"KDC_ERR_PATH_NOT_ACCEPTED";
        case 29: return (const BYTE *)"KDC_ERR_SVC_UNAVAILABLE";
        case 31: return (const BYTE *)"KRB_AP_ERR_BAD_INTEGRITY";
        case 32: return (const BYTE *)"KRB_AP_ERR_TKT_EXPIRED";
        case 33: return (const BYTE *)"KRB_AP_ERR_TKT_NYV";
        case 34: return (const BYTE *)"KRB_AP_ERR_REPEAT";
        case 35: return (const BYTE *)"KRB_AP_ERR_NOT_US";
        case 36: return (const BYTE *)"KRB_AP_ERR_BADMATCH";
        case 37: return (const BYTE *)"KRB_AP_ERR_SKEW";
        case 38: return (const BYTE *)"KRB_AP_ERR_BADADDR";
        case 39: return (const BYTE *)"KRB_AP_ERR_BADVERSION";
        case 40: return (const BYTE *)"KRB_AP_ERR_MSG_TYPE";
        case 41: return (const BYTE *)"KRB_AP_ERR_MODIFIED";
        case 42: return (const BYTE *)"KRB_AP_ERR_BADORDER";
        case 44: return (const BYTE *)"KRB_AP_ERR_BADKEYVER";
        case 45: return (const BYTE *)"KRB_AP_ERR_NOKEY";
        case 46: return (const BYTE *)"KRB_AP_ERR_MUT_FAIL";
        case 47: return (const BYTE *)"KRB_AP_ERR_BADDIRECTION";
        case 48: return (const BYTE *)"KRB_AP_ERR_METHOD";
        case 49: return (const BYTE *)"KRB_AP_ERR_BADSEQ";
        case 50: return (const BYTE *)"KRB_AP_ERR_INAPP_CKSUM";
        case 51: return (const BYTE *)"KRB_AP_PATH_NOT_ACCEPTED";
        case 52: return (const BYTE *)"KRB_ERR_RESPONSE_TOO_BIG";
        case 60: return (const BYTE *)"KRB_ERR_GENERIC";
        case 61: return (const BYTE *)"KRB_ERR_FIELD_TOOLONG";
        case 62: return (const BYTE *)"KDC_ERROR_CLIENT_NOT_TRUSTED";
        case 63: return (const BYTE *)"KDC_ERROR_KDC_NOT_TRUSTED";
        case 64: return (const BYTE *)"KDC_ERROR_INVALID_SIG";
        case 65: return (const BYTE *)"KDC_ERR_KEY_TOO_WEAK";
        case 66: return (const BYTE *)"KDC_ERR_CERTIFICATE_MISMATCH";
        case 67: return (const BYTE *)"KRB_AP_ERR_NO_TGT";
        case 68: return (const BYTE *)"KDC_ERR_WRONG_REALM";
        case 69: return (const BYTE *)"KRB_AP_ERR_USER_TO_USER_REQUIRED";
        default: return (const BYTE *)"KRB_ERR_UNKNOWN";
    }
}

WASM_EXPORT DWORD kerb_error_code_name_len(LONG code) {
    return krb_cstr_len(kerb_error_code_name(code));
}

/* ---- Strict ASN.1 DER TLV encoder & decoder ---- */

WASM_EXPORT LONG kerb_der_decode_tlv(const BYTE *buf, DWORD len, DWORD off, kerb_tlv_t *out) {
    BYTE  b0;
    BYTE  tag_class;
    BYTE  constructed;
    DWORD tag_num;
    DWORD pos;
    BYTE  len_b;
    DWORD val_len;
    DWORD num_len_bytes;
    DWORD i;

    if (buf == NULL || out == NULL) {
        return KERB_ERR_INVALID;
    }
    if (off >= len) {
        return KERB_ERR_TRUNCATED;
    }

    pos = off;
    b0 = buf[pos++];
    tag_class = b0 & ASN1_CLASS_MASK;
    constructed = (b0 & ASN1_CONSTRUCTED) ? 1u : 0u;
    tag_num = b0 & ASN1_TAG_NUM_MASK;

    if (tag_num == 31u) {
        /* High-tag-number form (base-128 big-endian, minimal DER encoding) */
        BYTE  tb;
        DWORD shifts = 0u;
        tag_num = 0u;
        if (pos >= len) {
            return KERB_ERR_TRUNCATED;
        }
        if (buf[pos] == 0x80u) {
            /* Leading zero septet violates DER minimal encoding */
            return KERB_ERR_NON_DER;
        }
        do {
            if (pos >= len) {
                return KERB_ERR_TRUNCATED;
            }
            if (shifts >= 4u) {
                return KERB_ERR_OVERFLOW;
            }
            tb = buf[pos++];
            tag_num = (tag_num << 7) | (DWORD)(tb & 0x7Fu);
            shifts++;
        } while ((tb & 0x80u) != 0u);
        if (tag_num < 31u) {
            /* Must use low-tag-number form for tags < 31 */
            return KERB_ERR_NON_DER;
        }
    }

    if (pos >= len) {
        return KERB_ERR_TRUNCATED;
    }

    len_b = buf[pos++];
    if ((len_b & 0x80u) == 0u) {
        val_len = (DWORD)len_b;
    } else if (len_b == 0x80u || len_b == 0xFFu) {
        /* Indefinite length and 0xFF are forbidden in DER */
        return KERB_ERR_NON_DER;
    } else {
        num_len_bytes = (DWORD)(len_b & 0x7Fu);
        if (num_len_bytes > 4u) {
            return KERB_ERR_OVERFLOW;
        }
        if (pos + num_len_bytes > len) {
            return KERB_ERR_TRUNCATED;
        }
        if (buf[pos] == 0u) {
            /* Non-minimal leading zero length octet */
            return KERB_ERR_NON_DER;
        }
        val_len = 0u;
        for (i = 0u; i < num_len_bytes; i++) {
            val_len = (val_len << 8) | (DWORD)buf[pos++];
        }
        if (val_len < 128u) {
            /* Lengths < 128 must use short form in DER */
            return KERB_ERR_NON_DER;
        }
    }

    if (val_len > len - pos) {
        return KERB_ERR_TRUNCATED;
    }

    out->tag_class = tag_class;
    out->constructed = constructed;
    out->pad0 = 0u;
    out->pad1 = 0u;
    out->tag_num = tag_num;
    out->hdr_len = pos - off;
    out->val_off = pos;
    out->val_len = val_len;
    out->total_len = (pos - off) + val_len;
    g_kerb_last_tlv = *out;
    return KERB_OK;
}

WASM_EXPORT LONG kerb_der_decode_tlv_to_last(const BYTE *buf, DWORD len, DWORD off) {
    return kerb_der_decode_tlv(buf, len, off, &g_kerb_last_tlv);
}

INTERNAL LONG der_encode_tag_len(
    BYTE *out, DWORD out_cap, DWORD off,
    BYTE tag_class, BYTE constructed, DWORD tag_num, DWORD val_len,
    DWORD *out_written
) {
    BYTE  hdr[16];
    DWORD h = 0u;
    BYTE  lead = (BYTE)((tag_class & ASN1_CLASS_MASK) | (constructed ? ASN1_CONSTRUCTED : 0u));

    if (tag_num < 31u) {
        hdr[h++] = (BYTE)(lead | (BYTE)tag_num);
    } else {
        BYTE  tmp[6];
        DWORD t = 0u;
        DWORD v = tag_num;
        hdr[h++] = (BYTE)(lead | 0x1Fu);
        while (v > 0u) {
            tmp[t++] = (BYTE)(v & 0x7Fu);
            v >>= 7;
        }
        while (t > 0u) {
            t--;
            hdr[h++] = (BYTE)(tmp[t] | (t > 0u ? 0x80u : 0x00u));
        }
    }

    if (val_len < 128u) {
        hdr[h++] = (BYTE)val_len;
    } else {
        BYTE  lb[4];
        DWORD n = 0u;
        DWORD v = val_len;
        while (v > 0u) {
            lb[n++] = (BYTE)(v & 0xFFu);
            v >>= 8;
        }
        hdr[h++] = (BYTE)(0x80u | n);
        while (n > 0u) {
            n--;
            hdr[h++] = lb[n];
        }
    }

    if (off > out_cap || h > out_cap - off) {
        return KERB_ERR_BUFFER_SMALL;
    }
    krb_copy_bytes(out + off, hdr, h);
    *out_written = h;
    return KERB_OK;
}

WASM_EXPORT LONG kerb_der_encode_tlv(
    BYTE *out, DWORD out_cap,
    BYTE tag_class, BYTE constructed, DWORD tag_num,
    const BYTE *val, DWORD val_len
) {
    DWORD hlen = 0u;
    LONG  rc;

    if (out == NULL) {
        return KERB_ERR_INVALID;
    }
    if (val_len > 0u && val == NULL) {
        return KERB_ERR_INVALID;
    }
    rc = der_encode_tag_len(out, out_cap, 0u, tag_class, constructed, tag_num, val_len, &hlen);
    if (rc != KERB_OK) {
        return rc;
    }
    if (val_len > out_cap - hlen) {
        return KERB_ERR_BUFFER_SMALL;
    }
    if (val_len > 0u) {
        krb_copy_bytes(out + hlen, val, val_len);
    }
    return (LONG)(hlen + val_len);
}

INTERNAL LONG der_wrap_tag(
    BYTE *out, DWORD out_cap, DWORD off,
    BYTE tag_class, BYTE constructed, DWORD tag_num,
    const BYTE *val, DWORD val_len, DWORD *out_next
) {
    DWORD hlen = 0u;
    LONG  rc = der_encode_tag_len(out, out_cap, off, tag_class, constructed, tag_num, val_len, &hlen);
    if (rc != KERB_OK) {
        return rc;
    }
    if (val_len > out_cap - (off + hlen)) {
        return KERB_ERR_BUFFER_SMALL;
    }
    if (val_len > 0u) {
        krb_copy_bytes(out + off + hlen, val, val_len);
    }
    *out_next = off + hlen + val_len;
    return KERB_OK;
}

/* ---- Strict DER INTEGER helpers ---- */

INTERNAL LONG der_encode_i32_at(BYTE *out, DWORD out_cap, DWORD off, LONG val, DWORD *out_next) {
    BYTE  b[4];
    DWORD start = 0u;
    DWORD u = (DWORD)val;

    b[0] = (BYTE)((u >> 24) & 0xFFu);
    b[1] = (BYTE)((u >> 16) & 0xFFu);
    b[2] = (BYTE)((u >> 8) & 0xFFu);
    b[3] = (BYTE)(u & 0xFFu);

    while (start < 3u) {
        if ((b[start] == 0x00u && (b[start + 1u] & 0x80u) == 0u) ||
            (b[start] == 0xFFu && (b[start + 1u] & 0x80u) != 0u)) {
            start++;
        } else {
            break;
        }
    }
    return der_wrap_tag(out, out_cap, off, ASN1_CLASS_UNIV, 0u, ASN1_TAG_INTEGER,
                        b + start, 4u - start, out_next);
}

INTERNAL LONG der_encode_u32_at(BYTE *out, DWORD out_cap, DWORD off, DWORD val, DWORD *out_next) {
    BYTE  b[5];
    DWORD start = 0u;

    b[0] = 0x00u;
    b[1] = (BYTE)((val >> 24) & 0xFFu);
    b[2] = (BYTE)((val >> 16) & 0xFFu);
    b[3] = (BYTE)((val >> 8) & 0xFFu);
    b[4] = (BYTE)(val & 0xFFu);

    while (start < 4u && b[start] == 0x00u && (b[start + 1u] & 0x80u) == 0u) {
        start++;
    }
    return der_wrap_tag(out, out_cap, off, ASN1_CLASS_UNIV, 0u, ASN1_TAG_INTEGER,
                        b + start, 5u - start, out_next);
}

INTERNAL LONG der_decode_i32_tlv(const BYTE *buf, const kerb_tlv_t *tlv, LONG *out_val) {
    const BYTE *v;
    DWORD n;
    DWORD acc;
    DWORD i;

    if (tlv->tag_class != ASN1_CLASS_UNIV || tlv->constructed != 0u ||
        tlv->tag_num != ASN1_TAG_INTEGER) {
        return KERB_ERR_BAD_TAG;
    }
    if (tlv->val_len == 0u) {
        return KERB_ERR_NON_DER;
    }
    v = buf + tlv->val_off;
    n = tlv->val_len;
    if (n > 1u) {
        if ((v[0] == 0x00u && (v[1] & 0x80u) == 0u) ||
            (v[0] == 0xFFu && (v[1] & 0x80u) != 0u)) {
            return KERB_ERR_NON_DER;
        }
    }
    if (n > 4u) {
        return KERB_ERR_OVERFLOW;
    }
    acc = (v[0] & 0x80u) ? 0xFFFFFFFFu : 0u;
    for (i = 0u; i < n; i++) {
        acc = (acc << 8) | (DWORD)v[i];
    }
    *out_val = (LONG)acc;
    return KERB_OK;
}

INTERNAL LONG der_decode_u32_tlv(const BYTE *buf, const kerb_tlv_t *tlv, DWORD *out_val) {
    const BYTE *v;
    DWORD n;
    DWORD acc = 0u;
    DWORD i;

    if (tlv->tag_class != ASN1_CLASS_UNIV || tlv->constructed != 0u ||
        tlv->tag_num != ASN1_TAG_INTEGER) {
        return KERB_ERR_BAD_TAG;
    }
    if (tlv->val_len == 0u) {
        return KERB_ERR_NON_DER;
    }
    v = buf + tlv->val_off;
    n = tlv->val_len;
    if (n > 1u) {
        if ((v[0] == 0x00u && (v[1] & 0x80u) == 0u) ||
            (v[0] == 0xFFu && (v[1] & 0x80u) != 0u)) {
            return KERB_ERR_NON_DER;
        }
    }
    if (v[0] & 0x80u) {
        /* Negative integer rejected for UInt32 */
        return KERB_ERR_OVERFLOW;
    }
    if (n > 5u || (n == 5u && v[0] != 0x00u)) {
        return KERB_ERR_OVERFLOW;
    }
    for (i = 0u; i < n; i++) {
        acc = (acc << 8) | (DWORD)v[i];
    }
    *out_val = acc;
    return KERB_OK;
}

WASM_EXPORT LONG kerb_der_encode_i32(BYTE *out, DWORD out_cap, LONG val) {
    DWORD next = 0u;
    LONG  rc;
    if (out == NULL) {
        return KERB_ERR_INVALID;
    }
    rc = der_encode_i32_at(out, out_cap, 0u, val, &next);
    return (rc == KERB_OK) ? (LONG)next : rc;
}

WASM_EXPORT LONG kerb_der_decode_i32(const BYTE *buf, DWORD len, LONG *out_val) {
    kerb_tlv_t tlv;
    LONG rc;
    if (buf == NULL || out_val == NULL) {
        return KERB_ERR_INVALID;
    }
    rc = kerb_der_decode_tlv(buf, len, 0u, &tlv);
    if (rc != KERB_OK) {
        return rc;
    }
    return der_decode_i32_tlv(buf, &tlv, out_val);
}

/* ---- Strict DER BIT STRING (KerberosFlags 32-bit) ---- */

INTERNAL LONG der_encode_flags32_at(BYTE *out, DWORD out_cap, DWORD off, DWORD flags, DWORD *out_next) {
    BYTE val[5];
    val[0] = 0u; /* 0 unused bits */
    val[1] = (BYTE)((flags >> 24) & 0xFFu);
    val[2] = (BYTE)((flags >> 16) & 0xFFu);
    val[3] = (BYTE)((flags >> 8) & 0xFFu);
    val[4] = (BYTE)(flags & 0xFFu);
    return der_wrap_tag(out, out_cap, off, ASN1_CLASS_UNIV, 0u, ASN1_TAG_BIT_STRING,
                        val, 5u, out_next);
}

INTERNAL LONG der_decode_flags32_tlv(const BYTE *buf, const kerb_tlv_t *tlv, DWORD *out_flags) {
    const BYTE *v;
    BYTE  unused;
    DWORD i;
    DWORD acc = 0u;

    if (tlv->tag_class != ASN1_CLASS_UNIV || tlv->constructed != 0u ||
        tlv->tag_num != ASN1_TAG_BIT_STRING) {
        return KERB_ERR_BAD_TAG;
    }
    if (tlv->val_len < 1u) {
        return KERB_ERR_BAD_BITSTRING;
    }
    v = buf + tlv->val_off;
    unused = v[0];
    if (unused > 7u) {
        return KERB_ERR_BAD_BITSTRING;
    }
    if (tlv->val_len == 1u) {
        if (unused != 0u) {
            return KERB_ERR_NON_DER;
        }
        *out_flags = 0u;
        return KERB_OK;
    }
    if (unused > 0u) {
        BYTE mask = (BYTE)((1u << unused) - 1u);
        if ((v[tlv->val_len - 1u] & mask) != 0u) {
            return KERB_ERR_NON_DER;
        }
    }
    for (i = 1u; i < tlv->val_len && i <= 4u; i++) {
        acc = (acc << 8) | (DWORD)v[i];
    }
    if (tlv->val_len < 5u) {
        acc <<= (8u * (5u - tlv->val_len));
    }
    *out_flags = acc;
    return KERB_OK;
}

/* ---- Strict recursive DER validator ---- */

INTERNAL LONG der_validate_rec(const BYTE *buf, DWORD len, DWORD off, DWORD end, DWORD depth) {
    kerb_tlv_t tlv;
    LONG rc;

    if (depth > KERB_MAX_DEPTH) {
        return KERB_ERR_DEPTH;
    }
    while (off < end) {
        rc = kerb_der_decode_tlv(buf, end, off, &tlv);
        if (rc != KERB_OK) {
            return rc;
        }
        if (tlv.constructed) {
            rc = der_validate_rec(buf, len, tlv.val_off, tlv.val_off + tlv.val_len, depth + 1u);
            if (rc != KERB_OK) {
                return rc;
            }
        } else if (tlv.tag_class == ASN1_CLASS_UNIV) {
            const BYTE *v = buf + tlv.val_off;
            if (tlv.tag_num == ASN1_TAG_BOOLEAN) {
                if (tlv.val_len != 1u || (v[0] != 0x00u && v[0] != 0xFFu)) {
                    return KERB_ERR_NON_DER;
                }
            } else if (tlv.tag_num == ASN1_TAG_INTEGER) {
                if (tlv.val_len == 0u) {
                    return KERB_ERR_NON_DER;
                }
                if (tlv.val_len > 1u &&
                    ((v[0] == 0x00u && (v[1] & 0x80u) == 0u) ||
                     (v[0] == 0xFFu && (v[1] & 0x80u) != 0u))) {
                    return KERB_ERR_NON_DER;
                }
            } else if (tlv.tag_num == ASN1_TAG_NULL) {
                if (tlv.val_len != 0u) {
                    return KERB_ERR_NON_DER;
                }
            } else if (tlv.tag_num == ASN1_TAG_BIT_STRING) {
                if (tlv.val_len == 0u || v[0] > 7u) {
                    return KERB_ERR_NON_DER;
                }
                if (tlv.val_len == 1u && v[0] != 0u) {
                    return KERB_ERR_NON_DER;
                }
                if (v[0] > 0u && (v[tlv.val_len - 1u] & (BYTE)((1u << v[0]) - 1u)) != 0u) {
                    return KERB_ERR_NON_DER;
                }
            }
        }
        off += tlv.total_len;
    }
    return KERB_OK;
}

WASM_EXPORT LONG kerb_der_validate(const BYTE *buf, DWORD len) {
    kerb_tlv_t tlv;
    LONG rc;
    if (buf == NULL || len == 0u) {
        return KERB_ERR_INVALID;
    }
    rc = kerb_der_decode_tlv(buf, len, 0u, &tlv);
    if (rc != KERB_OK) {
        return rc;
    }
    if (tlv.total_len != len) {
        return KERB_ERR_TRAILING;
    }
    return der_validate_rec(buf, len, 0u, len, 0u);
}

/* ---- KerberosTime GeneralizedTime (RFC 4120 Section 5.2.3) ---- */

INTERNAL BYTE is_leap_year(WORD y) {
    if ((y % 400u) == 0u) return 1u;
    if ((y % 100u) == 0u) return 0u;
    return ((y % 4u) == 0u) ? 1u : 0u;
}

INTERNAL BYTE days_in_month(WORD y, BYTE m) {
    static const BYTE mdays[12] = { 31u, 28u, 31u, 30u, 31u, 30u, 31u, 31u, 30u, 31u, 30u, 31u };
    if (m < 1u || m > 12u) return 0u;
    if (m == 2u && is_leap_year(y)) return 29u;
    return mdays[m - 1u];
}

INTERNAL LONG parse_digits(const BYTE *s, DWORD count, DWORD *out_val) {
    DWORD i;
    DWORD acc = 0u;
    for (i = 0u; i < count; i++) {
        BYTE c = s[i];
        if (c < '0' || c > '9') {
            return KERB_ERR_BAD_TIME;
        }
        acc = acc * 10u + (DWORD)(c - '0');
    }
    *out_val = acc;
    return KERB_OK;
}

WASM_EXPORT LONG kerb_time_parse(const BYTE *s, DWORD len, kerb_time_t *out) {
    DWORD year = 0u, mon = 0u, day = 0u, hour = 0u, min = 0u, sec = 0u;
    if (s == NULL || out == NULL) {
        return KERB_ERR_INVALID;
    }
    /* RFC 4120 KerberosTime: exact 15-byte UTC GeneralizedTime YYYYMMDDHHMMSSZ */
    if (len != 15u || s[14] != 'Z') {
        return KERB_ERR_BAD_TIME;
    }
    if (parse_digits(s + 0, 4u, &year) != KERB_OK ||
        parse_digits(s + 4, 2u, &mon) != KERB_OK ||
        parse_digits(s + 6, 2u, &day) != KERB_OK ||
        parse_digits(s + 8, 2u, &hour) != KERB_OK ||
        parse_digits(s + 10, 2u, &min) != KERB_OK ||
        parse_digits(s + 12, 2u, &sec) != KERB_OK) {
        return KERB_ERR_BAD_TIME;
    }
    if (year < 1u || mon < 1u || mon > 12u) {
        return KERB_ERR_BAD_TIME;
    }
    if (day < 1u || day > (DWORD)days_in_month((WORD)year, (BYTE)mon)) {
        return KERB_ERR_BAD_TIME;
    }
    if (hour > 23u || min > 59u || sec > 59u) {
        return KERB_ERR_BAD_TIME;
    }
    out->year = (WORD)year;
    out->month = (BYTE)mon;
    out->day = (BYTE)day;
    out->hour = (BYTE)hour;
    out->minute = (BYTE)min;
    out->second = (BYTE)sec;
    out->valid = 1u;
    g_kerb_last_time = *out;
    return KERB_OK;
}

WASM_EXPORT LONG kerb_time_parse_to_last(const BYTE *s, DWORD len) {
    return kerb_time_parse(s, len, &g_kerb_last_time);
}

INTERNAL void write_digits(BYTE *dst, DWORD val, DWORD width) {
    DWORD i;
    for (i = width; i > 0u; i--) {
        dst[i - 1u] = (BYTE)('0' + (val % 10u));
        val /= 10u;
    }
}

WASM_EXPORT LONG kerb_time_format(const kerb_time_t *t, BYTE *out, DWORD out_cap) {
    if (t == NULL || out == NULL) {
        return KERB_ERR_INVALID;
    }
    if (out_cap < 15u) {
        return KERB_ERR_BUFFER_SMALL;
    }
    if (t->year < 1u || t->month < 1u || t->month > 12u ||
        t->day < 1u || t->day > days_in_month(t->year, t->month) ||
        t->hour > 23u || t->minute > 59u || t->second > 59u) {
        return KERB_ERR_BAD_TIME;
    }
    write_digits(out + 0, t->year, 4u);
    write_digits(out + 4, t->month, 2u);
    write_digits(out + 6, t->day, 2u);
    write_digits(out + 8, t->hour, 2u);
    write_digits(out + 10, t->minute, 2u);
    write_digits(out + 12, t->second, 2u);
    out[14] = 'Z';
    return 15;
}

/* Howard Hinnant civil-from-days / days-from-civil algorithm (exact Gregorian) */
WASM_EXPORT LONG kerb_time_to_unix_low(const kerb_time_t *t) {
    int64_t y, m, d, era, yoe, doy, doe, days, secs;
    if (t == NULL || !t->valid) {
        return 0;
    }
    y = (int64_t)t->year;
    m = (int64_t)t->month;
    d = (int64_t)t->day;
    y -= (m <= 2) ? 1 : 0;
    era = (y >= 0 ? y : y - 399) / 400;
    yoe = y - era * 400;
    doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
    doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    days = era * 146097 + doe - 719468;
    secs = days * 86400 + (int64_t)t->hour * 3600 + (int64_t)t->minute * 60 + (int64_t)t->second;
    return (LONG)(uint32_t)((uint64_t)secs & 0xFFFFFFFFu);
}

WASM_EXPORT DWORD kerb_time_to_unix_high(const kerb_time_t *t) {
    int64_t y, m, d, era, yoe, doy, doe, days, secs;
    if (t == NULL || !t->valid) {
        return 0u;
    }
    y = (int64_t)t->year;
    m = (int64_t)t->month;
    d = (int64_t)t->day;
    y -= (m <= 2) ? 1 : 0;
    era = (y >= 0 ? y : y - 399) / 400;
    yoe = y - era * 400;
    doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
    doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    days = era * 146097 + doe - 719468;
    secs = days * 86400 + (int64_t)t->hour * 3600 + (int64_t)t->minute * 60 + (int64_t)t->second;
    return (DWORD)(((uint64_t)secs >> 32) & 0xFFFFFFFFu);
}

INTERNAL LONG der_decode_time_tlv(const BYTE *buf, const kerb_tlv_t *tlv, kerb_time_t *out) {
    if (tlv->tag_class != ASN1_CLASS_UNIV || tlv->constructed != 0u ||
        tlv->tag_num != ASN1_TAG_GEN_TIME) {
        return KERB_ERR_BAD_TAG;
    }
    return kerb_time_parse(buf + tlv->val_off, tlv->val_len, out);
}

INTERNAL LONG der_encode_time_at(BYTE *out, DWORD out_cap, DWORD off, const kerb_time_t *t, DWORD *out_next) {
    BYTE str[15];
    LONG rc = kerb_time_format(t, str, sizeof(str));
    if (rc != 15) {
        return rc;
    }
    return der_wrap_tag(out, out_cap, off, ASN1_CLASS_UNIV, 0u, ASN1_TAG_GEN_TIME,
                        str, 15u, out_next);
}

/* ---- Context-specific explicit tag wrapper helper ---- */

INTERNAL LONG der_wrap_ctx(
    BYTE *out, DWORD out_cap, DWORD off,
    DWORD ctx_num, const BYTE *inner, DWORD inner_len, DWORD *out_next
) {
    return der_wrap_tag(out, out_cap, off, ASN1_CLASS_CTX, 1u, ctx_num,
                        inner, inner_len, out_next);
}

INTERNAL LONG der_unwrap_ctx(
    const BYTE *buf, const kerb_tlv_t *outer,
    DWORD expected_ctx, kerb_tlv_t *inner_out
) {
    kerb_tlv_t inner;
    LONG rc;
    if (outer->tag_class != ASN1_CLASS_CTX || outer->constructed != 1u ||
        outer->tag_num != expected_ctx) {
        return KERB_ERR_BAD_TAG;
    }
    rc = kerb_der_decode_tlv(buf, outer->val_off + outer->val_len, outer->val_off, &inner);
    if (rc != KERB_OK) {
        return rc;
    }
    if (inner.total_len != outer->val_len) {
        return KERB_ERR_TRAILING;
    }
    *inner_out = inner;
    return KERB_OK;
}

/* ---- KerberosString / Realm helpers ---- */

INTERNAL LONG check_kerb_string(const BYTE *s, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        if (s[i] < 0x20u || s[i] > 0x7Eu) {
            return KERB_ERR_BAD_STRING;
        }
    }
    return KERB_OK;
}

INTERNAL LONG der_decode_realm_tlv(const BYTE *buf, const kerb_tlv_t *tlv, kerb_realm_t *out) {
    if (tlv->tag_class != ASN1_CLASS_UNIV || tlv->constructed != 0u ||
        tlv->tag_num != ASN1_TAG_GENERAL_STR) {
        return KERB_ERR_BAD_TAG;
    }
    if (tlv->val_len > KERB_MAX_REALM_LEN) {
        return KERB_ERR_OVERFLOW;
    }
    if (check_kerb_string(buf + tlv->val_off, tlv->val_len) != KERB_OK) {
        return KERB_ERR_BAD_STRING;
    }
    out->len = tlv->val_len;
    krb_copy_bytes(out->data, buf + tlv->val_off, tlv->val_len);
    return KERB_OK;
}

INTERNAL LONG der_encode_realm_at(BYTE *out, DWORD out_cap, DWORD off, const kerb_realm_t *r, DWORD *out_next) {
    if (r->len > KERB_MAX_REALM_LEN) {
        return KERB_ERR_OVERFLOW;
    }
    if (check_kerb_string(r->data, r->len) != KERB_OK) {
        return KERB_ERR_BAD_STRING;
    }
    return der_wrap_tag(out, out_cap, off, ASN1_CLASS_UNIV, 0u, ASN1_TAG_GENERAL_STR,
                        r->data, r->len, out_next);
}

/* ---- PrincipalName (RFC 4120 Section 5.2.2) ---- */

INTERNAL LONG der_decode_principal_tlv(const BYTE *buf, const kerb_tlv_t *tlv, kerb_principal_t *out) {
    DWORD off, end;
    kerb_tlv_t f, inner, str_tlv;
    BYTE has_type = 0u, has_name = 0u;
    LONG rc;

    if (tlv->tag_class != ASN1_CLASS_UNIV || tlv->constructed != 1u ||
        tlv->tag_num != ASN1_TAG_SEQUENCE) {
        return KERB_ERR_BAD_TAG;
    }
    krb_zero_bytes((BYTE *)out, sizeof(*out));
    off = tlv->val_off;
    end = tlv->val_off + tlv->val_len;

    while (off < end) {
        rc = kerb_der_decode_tlv(buf, end, off, &f);
        if (rc != KERB_OK) return rc;
        off += f.total_len;

        if (f.tag_class != ASN1_CLASS_CTX || f.constructed != 1u) {
            return KERB_ERR_BAD_TAG;
        }
        if (f.tag_num == 0u && !has_type && !has_name) {
            rc = der_unwrap_ctx(buf, &f, 0u, &inner);
            if (rc != KERB_OK) return rc;
            rc = der_decode_i32_tlv(buf, &inner, &out->name_type);
            if (rc != KERB_OK) return rc;
            has_type = 1u;
        } else if (f.tag_num == 1u && has_type && !has_name) {
            DWORD soff, send;
            rc = der_unwrap_ctx(buf, &f, 1u, &inner);
            if (rc != KERB_OK) return rc;
            if (inner.tag_class != ASN1_CLASS_UNIV || inner.constructed != 1u ||
                inner.tag_num != ASN1_TAG_SEQUENCE) {
                return KERB_ERR_BAD_TAG;
            }
            soff = inner.val_off;
            send = inner.val_off + inner.val_len;
            while (soff < send) {
                if (out->count >= KERB_MAX_NAME_PARTS) return KERB_ERR_TOO_MANY;
                rc = kerb_der_decode_tlv(buf, send, soff, &str_tlv);
                if (rc != KERB_OK) return rc;
                soff += str_tlv.total_len;
                if (str_tlv.tag_class != ASN1_CLASS_UNIV || str_tlv.constructed != 0u ||
                    str_tlv.tag_num != ASN1_TAG_GENERAL_STR) {
                    return KERB_ERR_BAD_TAG;
                }
                if (str_tlv.val_len > KERB_MAX_NAME_PART_LEN) return KERB_ERR_OVERFLOW;
                rc = check_kerb_string(buf + str_tlv.val_off, str_tlv.val_len);
                if (rc != KERB_OK) return rc;
                out->lens[out->count] = str_tlv.val_len;
                krb_copy_bytes(out->parts[out->count], buf + str_tlv.val_off, str_tlv.val_len);
                out->count++;
            }
            has_name = 1u;
        } else {
            return KERB_ERR_BAD_TAG;
        }
    }
    if (!has_type || !has_name) {
        return KERB_ERR_MISSING_FIELD;
    }
    return KERB_OK;
}

INTERNAL LONG der_encode_principal_at(
    BYTE *out, DWORD out_cap, DWORD off, const kerb_principal_t *p, DWORD *out_next
) {
    BYTE  seq[1280];
    BYTE  strs[1152];
    BYTE  tmp[16];
    DWORD slen = 0u, stlen = 0u, tlen = 0u, i;
    LONG  rc;

    if (p->count > KERB_MAX_NAME_PARTS) {
        return KERB_ERR_TOO_MANY;
    }
    rc = der_encode_i32_at(tmp, sizeof(tmp), 0u, p->name_type, &tlen);
    if (rc != KERB_OK) return rc;
    rc = der_wrap_ctx(seq, sizeof(seq), slen, 0u, tmp, tlen, &slen);
    if (rc != KERB_OK) return rc;

    for (i = 0u; i < p->count; i++) {
        if (p->lens[i] > KERB_MAX_NAME_PART_LEN) return KERB_ERR_OVERFLOW;
        rc = check_kerb_string(p->parts[i], p->lens[i]);
        if (rc != KERB_OK) return rc;
        rc = der_wrap_tag(strs, sizeof(strs), stlen, ASN1_CLASS_UNIV, 0u, ASN1_TAG_GENERAL_STR,
                          p->parts[i], p->lens[i], &stlen);
        if (rc != KERB_OK) return rc;
    }

    {
        BYTE names_seq[1200];
        DWORD nslen = 0u;
        rc = der_wrap_tag(names_seq, sizeof(names_seq), 0u, ASN1_CLASS_UNIV, 1u, ASN1_TAG_SEQUENCE,
                          strs, stlen, &nslen);
        if (rc != KERB_OK) return rc;
        rc = der_wrap_ctx(seq, sizeof(seq), slen, 1u, names_seq, nslen, &slen);
        if (rc != KERB_OK) return rc;
    }
    return der_wrap_tag(out, out_cap, off, ASN1_CLASS_UNIV, 1u, ASN1_TAG_SEQUENCE,
                        seq, slen, out_next);
}

WASM_EXPORT LONG kerb_decode_principal(const BYTE *buf, DWORD len) {
    kerb_tlv_t tlv;
    LONG rc;
    if (buf == NULL || len == 0u) return KERB_ERR_INVALID;
    rc = kerb_der_decode_tlv(buf, len, 0u, &tlv);
    if (rc != KERB_OK) return rc;
    if (tlv.total_len != len) return KERB_ERR_TRAILING;
    return der_decode_principal_tlv(buf, &tlv, &g_kerb_principal);
}

WASM_EXPORT LONG kerb_encode_principal(
    LONG name_type, const BYTE *part0, DWORD len0, const BYTE *part1, DWORD len1,
    BYTE *out, DWORD out_cap
) {
    DWORD next = 0u;
    LONG rc;
    if (out == NULL) return KERB_ERR_INVALID;
    krb_zero_bytes((BYTE *)&g_kerb_principal, sizeof(g_kerb_principal));
    g_kerb_principal.name_type = name_type;
    if (part0 != NULL && len0 > 0u) {
        if (len0 > KERB_MAX_NAME_PART_LEN) return KERB_ERR_OVERFLOW;
        g_kerb_principal.lens[0] = len0;
        krb_copy_bytes(g_kerb_principal.parts[0], part0, len0);
        g_kerb_principal.count = 1u;
    }
    if (part1 != NULL && len1 > 0u) {
        if (len1 > KERB_MAX_NAME_PART_LEN) return KERB_ERR_OVERFLOW;
        g_kerb_principal.lens[g_kerb_principal.count] = len1;
        krb_copy_bytes(g_kerb_principal.parts[g_kerb_principal.count], part1, len1);
        g_kerb_principal.count++;
    }
    rc = der_encode_principal_at(out, out_cap, 0u, &g_kerb_principal, &next);
    return (rc == KERB_OK) ? (LONG)next : rc;
}

WASM_EXPORT const kerb_principal_t *kerb_get_principal(void) {
    return &g_kerb_principal;
}

/* ---- EncryptedData (RFC 4120 Section 5.2.9) ---- */

INTERNAL LONG der_decode_enc_data_tlv(const BYTE *buf, const kerb_tlv_t *tlv, kerb_enc_data_t *out) {
    DWORD off, end;
    kerb_tlv_t f, inner;
    BYTE has_etype = 0u, has_kvno = 0u, has_cipher = 0u;
    LONG rc;

    if (tlv->tag_class != ASN1_CLASS_UNIV || tlv->constructed != 1u ||
        tlv->tag_num != ASN1_TAG_SEQUENCE) {
        return KERB_ERR_BAD_TAG;
    }
    krb_zero_bytes((BYTE *)out, sizeof(*out));
    off = tlv->val_off;
    end = tlv->val_off + tlv->val_len;

    while (off < end) {
        rc = kerb_der_decode_tlv(buf, end, off, &f);
        if (rc != KERB_OK) return rc;
        off += f.total_len;

        if (f.tag_class != ASN1_CLASS_CTX || f.constructed != 1u) {
            return KERB_ERR_BAD_TAG;
        }
        if (f.tag_num == 0u && !has_etype && !has_kvno && !has_cipher) {
            rc = der_unwrap_ctx(buf, &f, 0u, &inner);
            if (rc != KERB_OK) return rc;
            rc = der_decode_i32_tlv(buf, &inner, &out->etype);
            if (rc != KERB_OK) return rc;
            has_etype = 1u;
        } else if (f.tag_num == 1u && has_etype && !has_kvno && !has_cipher) {
            rc = der_unwrap_ctx(buf, &f, 1u, &inner);
            if (rc != KERB_OK) return rc;
            rc = der_decode_u32_tlv(buf, &inner, &out->kvno);
            if (rc != KERB_OK) return rc;
            out->has_kvno = 1u;
            has_kvno = 1u;
        } else if (f.tag_num == 2u && has_etype && !has_cipher) {
            rc = der_unwrap_ctx(buf, &f, 2u, &inner);
            if (rc != KERB_OK) return rc;
            if (inner.tag_class != ASN1_CLASS_UNIV || inner.constructed != 0u ||
                inner.tag_num != ASN1_TAG_OCTET_STRING) {
                return KERB_ERR_BAD_TAG;
            }
            if (inner.val_len > KERB_MAX_CIPHER_LEN) return KERB_ERR_OVERFLOW;
            out->cipher_len = inner.val_len;
            krb_copy_bytes(out->cipher, buf + inner.val_off, inner.val_len);
            has_cipher = 1u;
        } else {
            return KERB_ERR_BAD_TAG;
        }
    }
    if (!has_etype || !has_cipher) {
        return KERB_ERR_MISSING_FIELD;
    }
    return KERB_OK;
}

INTERNAL LONG der_encode_enc_data_at(
    BYTE *out, DWORD out_cap, DWORD off, const kerb_enc_data_t *ed, DWORD *out_next
) {
    BYTE  tmp[16];
    DWORD tlen = 0u, slen = 0u;
    LONG  rc;
    BYTE *seq = g_kerb_nested_buf;

    if (ed->cipher_len > KERB_MAX_CIPHER_LEN) return KERB_ERR_OVERFLOW;
    rc = der_encode_i32_at(tmp, sizeof(tmp), 0u, ed->etype, &tlen);
    if (rc != KERB_OK) return rc;
    rc = der_wrap_ctx(seq, KERB_TEMP_BUF_SIZE, slen, 0u, tmp, tlen, &slen);
    if (rc != KERB_OK) return rc;

    if (ed->has_kvno) {
        tlen = 0u;
        rc = der_encode_u32_at(tmp, sizeof(tmp), 0u, ed->kvno, &tlen);
        if (rc != KERB_OK) return rc;
        rc = der_wrap_ctx(seq, KERB_TEMP_BUF_SIZE, slen, 1u, tmp, tlen, &slen);
        if (rc != KERB_OK) return rc;
    }

    {
        DWORD os_hdr = 0u;
        rc = der_encode_tag_len(seq, KERB_TEMP_BUF_SIZE, slen, ASN1_CLASS_CTX, 1u, 2u,
                                0u, &os_hdr);
        (void)rc;
        /* Encode OCTET STRING at temp offset after slen using g_kerb_temp_buf tail */
        if (ed->cipher_len + 8u > KERB_TEMP_BUF_SIZE - slen) {
            return KERB_ERR_BUFFER_SMALL;
        }
        {
            DWORD inner_cap = KERB_TEMP_BUF_SIZE - slen;
            BYTE *inner_ptr = seq + slen;
            DWORD inner_len = 0u;
            DWORD ctx_hdr = 0u;
            rc = der_wrap_tag(inner_ptr, inner_cap, 0u, ASN1_CLASS_UNIV, 0u,
                              ASN1_TAG_OCTET_STRING, ed->cipher, ed->cipher_len, &inner_len);
            if (rc != KERB_OK) return rc;
            /* Compute context header size and shift inner right in place */
            rc = der_encode_tag_len(tmp, sizeof(tmp), 0u, ASN1_CLASS_CTX, 1u, 2u, inner_len, &ctx_hdr);
            if (rc != KERB_OK) return rc;
            if (inner_len + ctx_hdr > inner_cap) return KERB_ERR_BUFFER_SMALL;
            krb_copy_bytes(inner_ptr + ctx_hdr, inner_ptr, inner_len);
            krb_copy_bytes(inner_ptr, tmp, ctx_hdr);
            slen += ctx_hdr + inner_len;
        }
    }
    return der_wrap_tag(out, out_cap, off, ASN1_CLASS_UNIV, 1u, ASN1_TAG_SEQUENCE,
                        seq, slen, out_next);
}

WASM_EXPORT LONG kerb_encode_enc_data(
    LONG etype, DWORD has_kvno, DWORD kvno,
    const BYTE *cipher, DWORD cipher_len, BYTE *out, DWORD out_cap
) {
    DWORD next = 0u;
    LONG rc;
    if (out == NULL || (cipher_len > 0u && cipher == NULL)) return KERB_ERR_INVALID;
    if (cipher_len > KERB_MAX_CIPHER_LEN) return KERB_ERR_OVERFLOW;
    krb_zero_bytes((BYTE *)&g_kerb_enc_data, sizeof(g_kerb_enc_data));
    g_kerb_enc_data.etype = etype;
    g_kerb_enc_data.has_kvno = has_kvno ? 1u : 0u;
    g_kerb_enc_data.kvno = kvno;
    g_kerb_enc_data.cipher_len = cipher_len;
    krb_copy_bytes(g_kerb_enc_data.cipher, cipher, cipher_len);
    rc = der_encode_enc_data_at(out, out_cap, 0u, &g_kerb_enc_data, &next);
    return (rc == KERB_OK) ? (LONG)next : rc;
}

WASM_EXPORT LONG kerb_decode_enc_data(const BYTE *buf, DWORD len) {
    kerb_tlv_t tlv;
    LONG rc;
    if (buf == NULL || len == 0u) return KERB_ERR_INVALID;
    rc = kerb_der_decode_tlv(buf, len, 0u, &tlv);
    if (rc != KERB_OK) return rc;
    if (tlv.total_len != len) return KERB_ERR_TRAILING;
    return der_decode_enc_data_tlv(buf, &tlv, &g_kerb_enc_data);
}

WASM_EXPORT const kerb_enc_data_t *kerb_get_enc_data(void) {
    return &g_kerb_enc_data;
}

/* ---- HostAddress / PA-DATA helpers ---- */

INTERNAL LONG der_decode_address_tlv(const BYTE *buf, const kerb_tlv_t *tlv, kerb_address_t *out) {
    DWORD off, end;
    kerb_tlv_t f, inner;
    BYTE has_type = 0u, has_addr = 0u;
    LONG rc;

    if (tlv->tag_class != ASN1_CLASS_UNIV || tlv->constructed != 1u ||
        tlv->tag_num != ASN1_TAG_SEQUENCE) {
        return KERB_ERR_BAD_TAG;
    }
    krb_zero_bytes((BYTE *)out, sizeof(*out));
    off = tlv->val_off;
    end = tlv->val_off + tlv->val_len;

    while (off < end) {
        rc = kerb_der_decode_tlv(buf, end, off, &f);
        if (rc != KERB_OK) return rc;
        off += f.total_len;
        if (f.tag_num == 0u && !has_type && !has_addr) {
            rc = der_unwrap_ctx(buf, &f, 0u, &inner);
            if (rc != KERB_OK) return rc;
            rc = der_decode_i32_tlv(buf, &inner, &out->addr_type);
            if (rc != KERB_OK) return rc;
            has_type = 1u;
        } else if (f.tag_num == 1u && has_type && !has_addr) {
            rc = der_unwrap_ctx(buf, &f, 1u, &inner);
            if (rc != KERB_OK) return rc;
            if (inner.tag_class != ASN1_CLASS_UNIV || inner.constructed != 0u ||
                inner.tag_num != ASN1_TAG_OCTET_STRING) {
                return KERB_ERR_BAD_TAG;
            }
            if (inner.val_len > KERB_MAX_ADDR_LEN) return KERB_ERR_OVERFLOW;
            out->len = inner.val_len;
            krb_copy_bytes(out->data, buf + inner.val_off, inner.val_len);
            has_addr = 1u;
        } else {
            return KERB_ERR_BAD_TAG;
        }
    }
    if (!has_type || !has_addr) return KERB_ERR_MISSING_FIELD;
    return KERB_OK;
}

INTERNAL LONG der_decode_padata_tlv(const BYTE *buf, const kerb_tlv_t *tlv, kerb_padata_t *out) {
    DWORD off, end;
    kerb_tlv_t f, inner;
    BYTE has_type = 0u, has_val = 0u;
    LONG rc;

    if (tlv->tag_class != ASN1_CLASS_UNIV || tlv->constructed != 1u ||
        tlv->tag_num != ASN1_TAG_SEQUENCE) {
        return KERB_ERR_BAD_TAG;
    }
    krb_zero_bytes((BYTE *)out, sizeof(*out));
    off = tlv->val_off;
    end = tlv->val_off + tlv->val_len;

    while (off < end) {
        rc = kerb_der_decode_tlv(buf, end, off, &f);
        if (rc != KERB_OK) return rc;
        off += f.total_len;
        if (f.tag_num == 1u && !has_type && !has_val) {
            rc = der_unwrap_ctx(buf, &f, 1u, &inner);
            if (rc != KERB_OK) return rc;
            rc = der_decode_i32_tlv(buf, &inner, &out->padata_type);
            if (rc != KERB_OK) return rc;
            has_type = 1u;
        } else if (f.tag_num == 2u && has_type && !has_val) {
            rc = der_unwrap_ctx(buf, &f, 2u, &inner);
            if (rc != KERB_OK) return rc;
            if (inner.tag_class != ASN1_CLASS_UNIV || inner.constructed != 0u ||
                inner.tag_num != ASN1_TAG_OCTET_STRING) {
                return KERB_ERR_BAD_TAG;
            }
            if (inner.val_len > KERB_MAX_PADATA_LEN) return KERB_ERR_OVERFLOW;
            out->len = inner.val_len;
            krb_copy_bytes(out->data, buf + inner.val_off, inner.val_len);
            has_val = 1u;
        } else {
            return KERB_ERR_BAD_TAG;
        }
    }
    if (!has_type || !has_val) return KERB_ERR_MISSING_FIELD;
    return KERB_OK;
}

/* ---- Ticket [APPLICATION 1] (RFC 4120 Section 5.3) ---- */

INTERNAL LONG der_decode_ticket_tlv(const BYTE *buf, const kerb_tlv_t *app, kerb_ticket_t *out) {
    kerb_tlv_t seq, f, inner;
    DWORD off, end;
    BYTE has_vno = 0u, has_realm = 0u, has_sname = 0u, has_enc = 0u;
    LONG rc;

    if (app->tag_class != ASN1_CLASS_APP || app->constructed != 1u ||
        app->tag_num != KRB_APP_TICKET) {
        return KERB_ERR_BAD_TAG;
    }
    rc = kerb_der_decode_tlv(buf, app->val_off + app->val_len, app->val_off, &seq);
    if (rc != KERB_OK) return rc;
    if (seq.total_len != app->val_len) return KERB_ERR_TRAILING;
    if (seq.tag_class != ASN1_CLASS_UNIV || seq.constructed != 1u ||
        seq.tag_num != ASN1_TAG_SEQUENCE) {
        return KERB_ERR_BAD_TAG;
    }

    krb_zero_bytes((BYTE *)out, sizeof(*out));
    off = seq.val_off;
    end = seq.val_off + seq.val_len;

    while (off < end) {
        rc = kerb_der_decode_tlv(buf, end, off, &f);
        if (rc != KERB_OK) return rc;
        off += f.total_len;

        if (f.tag_class != ASN1_CLASS_CTX || f.constructed != 1u) {
            return KERB_ERR_BAD_TAG;
        }
        if (f.tag_num == 0u && !has_vno) {
            rc = der_unwrap_ctx(buf, &f, 0u, &inner);
            if (rc != KERB_OK) return rc;
            rc = der_decode_i32_tlv(buf, &inner, &out->tkt_vno);
            if (rc != KERB_OK) return rc;
            if (out->tkt_vno != KERB_PROTOCOL_VERSION) return KERB_ERR_BAD_VERSION;
            has_vno = 1u;
        } else if (f.tag_num == 1u && has_vno && !has_realm) {
            rc = der_unwrap_ctx(buf, &f, 1u, &inner);
            if (rc != KERB_OK) return rc;
            rc = der_decode_realm_tlv(buf, &inner, &out->realm);
            if (rc != KERB_OK) return rc;
            has_realm = 1u;
        } else if (f.tag_num == 2u && has_realm && !has_sname) {
            rc = der_unwrap_ctx(buf, &f, 2u, &inner);
            if (rc != KERB_OK) return rc;
            rc = der_decode_principal_tlv(buf, &inner, &out->sname);
            if (rc != KERB_OK) return rc;
            has_sname = 1u;
        } else if (f.tag_num == 3u && has_sname && !has_enc) {
            rc = der_unwrap_ctx(buf, &f, 3u, &inner);
            if (rc != KERB_OK) return rc;
            rc = der_decode_enc_data_tlv(buf, &inner, &out->enc_part);
            if (rc != KERB_OK) return rc;
            has_enc = 1u;
        } else {
            return KERB_ERR_BAD_TAG;
        }
    }
    if (!has_vno || !has_realm || !has_sname || !has_enc) {
        return KERB_ERR_MISSING_FIELD;
    }
    return KERB_OK;
}

INTERNAL LONG der_encode_ticket_at(
    BYTE *out, DWORD out_cap, DWORD off, const kerb_ticket_t *tkt, DWORD *out_next
) {
    BYTE  tmp[1536];
    BYTE  seq[4608];
    DWORD tlen = 0u, slen = 0u, seq_len = 0u;
    LONG  rc;

    if (tkt->tkt_vno != KERB_PROTOCOL_VERSION) return KERB_ERR_BAD_VERSION;

    rc = der_encode_i32_at(tmp, sizeof(tmp), 0u, tkt->tkt_vno, &tlen);
    if (rc != KERB_OK) return rc;
    rc = der_wrap_ctx(seq, sizeof(seq), slen, 0u, tmp, tlen, &slen);
    if (rc != KERB_OK) return rc;

    tlen = 0u;
    rc = der_encode_realm_at(tmp, sizeof(tmp), 0u, &tkt->realm, &tlen);
    if (rc != KERB_OK) return rc;
    rc = der_wrap_ctx(seq, sizeof(seq), slen, 1u, tmp, tlen, &slen);
    if (rc != KERB_OK) return rc;

    tlen = 0u;
    rc = der_encode_principal_at(tmp, sizeof(tmp), 0u, &tkt->sname, &tlen);
    if (rc != KERB_OK) return rc;
    rc = der_wrap_ctx(seq, sizeof(seq), slen, 2u, tmp, tlen, &slen);
    if (rc != KERB_OK) return rc;

    /* Encode enc-part into g_kerb_temp_buf to avoid blowing stack or seq */
    tlen = 0u;
    rc = der_encode_enc_data_at(g_kerb_temp_buf, KERB_TEMP_BUF_SIZE, 0u, &tkt->enc_part, &tlen);
    if (rc != KERB_OK) return rc;
    rc = der_wrap_ctx(seq, sizeof(seq), slen, 3u, g_kerb_temp_buf, tlen, &slen);
    if (rc != KERB_OK) return rc;

    rc = der_wrap_tag(g_kerb_temp_buf, KERB_TEMP_BUF_SIZE, 0u,
                      ASN1_CLASS_UNIV, 1u, ASN1_TAG_SEQUENCE, seq, slen, &seq_len);
    if (rc != KERB_OK) return rc;

    return der_wrap_tag(out, out_cap, off, ASN1_CLASS_APP, 1u, KRB_APP_TICKET,
                        g_kerb_temp_buf, seq_len, out_next);
}

WASM_EXPORT LONG kerb_decode_ticket(const BYTE *buf, DWORD len) {
    kerb_tlv_t tlv;
    LONG rc;
    if (buf == NULL || len == 0u) return KERB_ERR_INVALID;
    rc = kerb_der_decode_tlv(buf, len, 0u, &tlv);
    if (rc != KERB_OK) return rc;
    if (tlv.total_len != len) return KERB_ERR_TRAILING;
    g_kerb_last_consumed = tlv.total_len;
    return der_decode_ticket_tlv(buf, &tlv, &g_kerb_ticket);
}

WASM_EXPORT LONG kerb_encode_ticket(
    const BYTE *realm, DWORD realm_len,
    LONG sname_type, const BYTE *spart0, DWORD slen0, const BYTE *spart1, DWORD slen1,
    LONG etype, DWORD has_kvno, DWORD kvno,
    const BYTE *cipher, DWORD cipher_len,
    BYTE *out, DWORD out_cap
) {
    DWORD next = 0u;
    LONG rc;
    if (out == NULL || realm == NULL) return KERB_ERR_INVALID;
    if (realm_len > KERB_MAX_REALM_LEN || cipher_len > KERB_MAX_CIPHER_LEN) return KERB_ERR_OVERFLOW;
    krb_zero_bytes((BYTE *)&g_kerb_ticket, sizeof(g_kerb_ticket));
    g_kerb_ticket.tkt_vno = KERB_PROTOCOL_VERSION;
    g_kerb_ticket.realm.len = realm_len;
    krb_copy_bytes(g_kerb_ticket.realm.data, realm, realm_len);
    g_kerb_ticket.sname.name_type = sname_type;
    if (spart0 != NULL && slen0 > 0u) {
        if (slen0 > KERB_MAX_NAME_PART_LEN) return KERB_ERR_OVERFLOW;
        g_kerb_ticket.sname.lens[0] = slen0;
        krb_copy_bytes(g_kerb_ticket.sname.parts[0], spart0, slen0);
        g_kerb_ticket.sname.count = 1u;
    }
    if (spart1 != NULL && slen1 > 0u) {
        if (slen1 > KERB_MAX_NAME_PART_LEN) return KERB_ERR_OVERFLOW;
        g_kerb_ticket.sname.lens[g_kerb_ticket.sname.count] = slen1;
        krb_copy_bytes(g_kerb_ticket.sname.parts[g_kerb_ticket.sname.count], spart1, slen1);
        g_kerb_ticket.sname.count++;
    }
    g_kerb_ticket.enc_part.etype = etype;
    g_kerb_ticket.enc_part.has_kvno = has_kvno ? 1u : 0u;
    g_kerb_ticket.enc_part.kvno = kvno;
    g_kerb_ticket.enc_part.cipher_len = cipher_len;
    krb_copy_bytes(g_kerb_ticket.enc_part.cipher, cipher, cipher_len);

    rc = der_encode_ticket_at(out, out_cap, 0u, &g_kerb_ticket, &next);
    return (rc == KERB_OK) ? (LONG)next : rc;
}

/* ---- KDC-REQ (AS-REQ [APPLICATION 10] / TGS-REQ [APPLICATION 12]) ---- */

INTERNAL LONG der_decode_kdc_req_body_tlv(const BYTE *buf, const kerb_tlv_t *tlv, kerb_kdc_req_body_t *out) {
    DWORD off, end;
    kerb_tlv_t f, inner, item;
    LONG  last_tag = -1;
    BYTE  has_opts = 0u, has_realm = 0u, has_till = 0u, has_nonce = 0u, has_etype = 0u;
    LONG  rc;

    if (tlv->tag_class != ASN1_CLASS_UNIV || tlv->constructed != 1u ||
        tlv->tag_num != ASN1_TAG_SEQUENCE) {
        return KERB_ERR_BAD_TAG;
    }
    krb_zero_bytes((BYTE *)out, sizeof(*out));
    off = tlv->val_off;
    end = tlv->val_off + tlv->val_len;

    while (off < end) {
        rc = kerb_der_decode_tlv(buf, end, off, &f);
        if (rc != KERB_OK) return rc;
        off += f.total_len;

        if (f.tag_class != ASN1_CLASS_CTX || f.constructed != 1u) {
            return KERB_ERR_BAD_TAG;
        }
        if ((LONG)f.tag_num <= last_tag) {
            /* SEQUENCE fields must appear in strictly ascending tag order */
            return KERB_ERR_NON_DER;
        }
        last_tag = (LONG)f.tag_num;

        rc = der_unwrap_ctx(buf, &f, f.tag_num, &inner);
        if (rc != KERB_OK) return rc;

        switch (f.tag_num) {
            case 0u:
                rc = der_decode_flags32_tlv(buf, &inner, &out->kdc_options);
                if (rc != KERB_OK) return rc;
                has_opts = 1u;
                break;
            case 1u:
                rc = der_decode_principal_tlv(buf, &inner, &out->cname);
                if (rc != KERB_OK) return rc;
                out->has_cname = 1u;
                break;
            case 2u:
                rc = der_decode_realm_tlv(buf, &inner, &out->realm);
                if (rc != KERB_OK) return rc;
                has_realm = 1u;
                break;
            case 3u:
                rc = der_decode_principal_tlv(buf, &inner, &out->sname);
                if (rc != KERB_OK) return rc;
                out->has_sname = 1u;
                break;
            case 4u:
                rc = der_decode_time_tlv(buf, &inner, &out->from);
                if (rc != KERB_OK) return rc;
                out->has_from = 1u;
                break;
            case 5u:
                rc = der_decode_time_tlv(buf, &inner, &out->till);
                if (rc != KERB_OK) return rc;
                has_till = 1u;
                break;
            case 6u:
                rc = der_decode_time_tlv(buf, &inner, &out->rtime);
                if (rc != KERB_OK) return rc;
                out->has_rtime = 1u;
                break;
            case 7u:
                rc = der_decode_u32_tlv(buf, &inner, &out->nonce);
                if (rc != KERB_OK) return rc;
                has_nonce = 1u;
                break;
            case 8u: {
                DWORD eoff, eend;
                if (inner.tag_class != ASN1_CLASS_UNIV || inner.constructed != 1u ||
                    inner.tag_num != ASN1_TAG_SEQUENCE) {
                    return KERB_ERR_BAD_TAG;
                }
                eoff = inner.val_off;
                eend = inner.val_off + inner.val_len;
                while (eoff < eend) {
                    if (out->etype_count >= KERB_MAX_ETYPES) return KERB_ERR_TOO_MANY;
                    rc = kerb_der_decode_tlv(buf, eend, eoff, &item);
                    if (rc != KERB_OK) return rc;
                    eoff += item.total_len;
                    rc = der_decode_i32_tlv(buf, &item, &out->etypes[out->etype_count]);
                    if (rc != KERB_OK) return rc;
                    out->etype_count++;
                }
                has_etype = 1u;
                break;
            }
            case 9u: {
                DWORD aoff, aend;
                if (inner.tag_class != ASN1_CLASS_UNIV || inner.constructed != 1u ||
                    inner.tag_num != ASN1_TAG_SEQUENCE) {
                    return KERB_ERR_BAD_TAG;
                }
                aoff = inner.val_off;
                aend = inner.val_off + inner.val_len;
                while (aoff < aend) {
                    if (out->addr_count >= KERB_MAX_ADDRESSES) return KERB_ERR_TOO_MANY;
                    rc = kerb_der_decode_tlv(buf, aend, aoff, &item);
                    if (rc != KERB_OK) return rc;
                    aoff += item.total_len;
                    rc = der_decode_address_tlv(buf, &item, &out->addresses[out->addr_count]);
                    if (rc != KERB_OK) return rc;
                    out->addr_count++;
                }
                break;
            }
            case 10u:
                rc = der_decode_enc_data_tlv(buf, &inner, &out->enc_auth_data);
                if (rc != KERB_OK) return rc;
                out->has_enc_auth_data = 1u;
                break;
            case 11u: {
                DWORD toff, tend;
                if (inner.tag_class != ASN1_CLASS_UNIV || inner.constructed != 1u ||
                    inner.tag_num != ASN1_TAG_SEQUENCE) {
                    return KERB_ERR_BAD_TAG;
                }
                toff = inner.val_off;
                tend = inner.val_off + inner.val_len;
                while (toff < tend) {
                    if (out->add_ticket_count >= KERB_MAX_ADD_TICKETS) return KERB_ERR_TOO_MANY;
                    rc = kerb_der_decode_tlv(buf, tend, toff, &item);
                    if (rc != KERB_OK) return rc;
                    toff += item.total_len;
                    rc = der_decode_ticket_tlv(buf, &item, &out->add_tickets[out->add_ticket_count]);
                    if (rc != KERB_OK) return rc;
                    out->add_ticket_count++;
                }
                break;
            }
            default:
                return KERB_ERR_BAD_TAG;
        }
    }
    if (!has_opts || !has_realm || !has_till || !has_nonce || !has_etype) {
        return KERB_ERR_MISSING_FIELD;
    }
    return KERB_OK;
}

WASM_EXPORT LONG kerb_decode_kdc_req(const BYTE *buf, DWORD len) {
    kerb_tlv_t app, seq, f, inner, pa_item;
    DWORD off, end;
    LONG  last_tag = -1;
    BYTE  has_pvno = 0u, has_type = 0u, has_body = 0u;
    LONG  rc;

    if (buf == NULL || len == 0u) return KERB_ERR_INVALID;
    rc = kerb_der_decode_tlv(buf, len, 0u, &app);
    if (rc != KERB_OK) return rc;
    if (app.total_len != len) return KERB_ERR_TRAILING;
    if (app.tag_class != ASN1_CLASS_APP || app.constructed != 1u ||
        (app.tag_num != KRB_APP_AS_REQ && app.tag_num != KRB_APP_TGS_REQ)) {
        return KERB_ERR_BAD_MSG_TYPE;
    }
    rc = kerb_der_decode_tlv(buf, app.val_off + app.val_len, app.val_off, &seq);
    if (rc != KERB_OK) return rc;
    if (seq.total_len != app.val_len) return KERB_ERR_TRAILING;
    if (seq.tag_class != ASN1_CLASS_UNIV || seq.constructed != 1u ||
        seq.tag_num != ASN1_TAG_SEQUENCE) {
        return KERB_ERR_BAD_TAG;
    }

    krb_zero_bytes((BYTE *)&g_kerb_kdc_req, sizeof(g_kerb_kdc_req));
    off = seq.val_off;
    end = seq.val_off + seq.val_len;

    while (off < end) {
        rc = kerb_der_decode_tlv(buf, end, off, &f);
        if (rc != KERB_OK) return rc;
        off += f.total_len;

        if (f.tag_class != ASN1_CLASS_CTX || f.constructed != 1u) {
            return KERB_ERR_BAD_TAG;
        }
        if ((LONG)f.tag_num <= last_tag) {
            return KERB_ERR_NON_DER;
        }
        last_tag = (LONG)f.tag_num;

        rc = der_unwrap_ctx(buf, &f, f.tag_num, &inner);
        if (rc != KERB_OK) return rc;

        if (f.tag_num == 1u) {
            rc = der_decode_i32_tlv(buf, &inner, &g_kerb_kdc_req.pvno);
            if (rc != KERB_OK) return rc;
            if (g_kerb_kdc_req.pvno != KERB_PROTOCOL_VERSION) return KERB_ERR_BAD_VERSION;
            has_pvno = 1u;
        } else if (f.tag_num == 2u) {
            rc = der_decode_i32_tlv(buf, &inner, &g_kerb_kdc_req.msg_type);
            if (rc != KERB_OK) return rc;
            if ((DWORD)g_kerb_kdc_req.msg_type != app.tag_num) return KERB_ERR_BAD_MSG_TYPE;
            has_type = 1u;
        } else if (f.tag_num == 3u) {
            DWORD poff, pend;
            if (inner.tag_class != ASN1_CLASS_UNIV || inner.constructed != 1u ||
                inner.tag_num != ASN1_TAG_SEQUENCE) {
                return KERB_ERR_BAD_TAG;
            }
            poff = inner.val_off;
            pend = inner.val_off + inner.val_len;
            while (poff < pend) {
                if (g_kerb_kdc_req.padata_count >= KERB_MAX_PADATA) return KERB_ERR_TOO_MANY;
                rc = kerb_der_decode_tlv(buf, pend, poff, &pa_item);
                if (rc != KERB_OK) return rc;
                poff += pa_item.total_len;
                rc = der_decode_padata_tlv(buf, &pa_item,
                                           &g_kerb_kdc_req.padata[g_kerb_kdc_req.padata_count]);
                if (rc != KERB_OK) return rc;
                g_kerb_kdc_req.padata_count++;
            }
        } else if (f.tag_num == 4u) {
            rc = der_decode_kdc_req_body_tlv(buf, &inner, &g_kerb_kdc_req.req_body);
            if (rc != KERB_OK) return rc;
            has_body = 1u;
        } else {
            return KERB_ERR_BAD_TAG;
        }
    }
    if (!has_pvno || !has_type || !has_body) {
        return KERB_ERR_MISSING_FIELD;
    }
    g_kerb_last_consumed = app.total_len;
    return KERB_OK;
}

WASM_EXPORT LONG kerb_encode_kdc_req(
    DWORD msg_type, DWORD kdc_options,
    const BYTE *cname0, DWORD cname0_len,
    const BYTE *realm, DWORD realm_len,
    const BYTE *sname0, DWORD sname0_len,
    const BYTE *sname1, DWORD sname1_len,
    const BYTE *till_str, DWORD till_len,
    DWORD nonce, LONG etype,
    BYTE *out, DWORD out_cap
) {
    BYTE  tmp[1536];
    BYTE *body = g_kerb_body_buf;
    BYTE *seq = g_kerb_temp_buf;
    DWORD tlen = 0u, blen = 0u, slen = 0u, body_seq_len = 0u, req_seq_len = 0u, out_len = 0u;
    kerb_time_t till;
    LONG rc;

    if (out == NULL || realm == NULL || till_str == NULL) return KERB_ERR_INVALID;
    if (msg_type != KRB_APP_AS_REQ && msg_type != KRB_APP_TGS_REQ) return KERB_ERR_BAD_MSG_TYPE;
    if (realm_len > KERB_MAX_REALM_LEN) return KERB_ERR_OVERFLOW;

    rc = kerb_time_parse(till_str, till_len, &till);
    if (rc != KERB_OK) return rc;

    /* [0] kdc-options */
    rc = der_encode_flags32_at(tmp, sizeof(tmp), 0u, kdc_options, &tlen);
    if (rc != KERB_OK) return rc;
    rc = der_wrap_ctx(body, KERB_BODY_BUF_SIZE, blen, 0u, tmp, tlen, &blen);
    if (rc != KERB_OK) return rc;

    /* [1] cname OPTIONAL */
    if (cname0 != NULL && cname0_len > 0u) {
        if (cname0_len > KERB_MAX_NAME_PART_LEN) return KERB_ERR_OVERFLOW;
        krb_zero_bytes((BYTE *)&g_kerb_principal, sizeof(g_kerb_principal));
        g_kerb_principal.name_type = KRB_NT_PRINCIPAL;
        g_kerb_principal.count = 1u;
        g_kerb_principal.lens[0] = cname0_len;
        krb_copy_bytes(g_kerb_principal.parts[0], cname0, cname0_len);
        tlen = 0u;
        rc = der_encode_principal_at(tmp, sizeof(tmp), 0u, &g_kerb_principal, &tlen);
        if (rc != KERB_OK) return rc;
        rc = der_wrap_ctx(body, KERB_BODY_BUF_SIZE, blen, 1u, tmp, tlen, &blen);
        if (rc != KERB_OK) return rc;
    }

    /* [2] realm */
    {
        kerb_realm_t r;
        r.len = realm_len;
        krb_copy_bytes(r.data, realm, realm_len);
        tlen = 0u;
        rc = der_encode_realm_at(tmp, sizeof(tmp), 0u, &r, &tlen);
        if (rc != KERB_OK) return rc;
        rc = der_wrap_ctx(body, KERB_BODY_BUF_SIZE, blen, 2u, tmp, tlen, &blen);
        if (rc != KERB_OK) return rc;
    }

    /* [3] sname OPTIONAL */
    if (sname0 != NULL && sname0_len > 0u) {
        if (sname0_len > KERB_MAX_NAME_PART_LEN) return KERB_ERR_OVERFLOW;
        krb_zero_bytes((BYTE *)&g_kerb_principal, sizeof(g_kerb_principal));
        g_kerb_principal.name_type = KRB_NT_SRV_INST;
        g_kerb_principal.count = 1u;
        g_kerb_principal.lens[0] = sname0_len;
        krb_copy_bytes(g_kerb_principal.parts[0], sname0, sname0_len);
        if (sname1 != NULL && sname1_len > 0u) {
            if (sname1_len > KERB_MAX_NAME_PART_LEN) return KERB_ERR_OVERFLOW;
            g_kerb_principal.lens[1] = sname1_len;
            krb_copy_bytes(g_kerb_principal.parts[1], sname1, sname1_len);
            g_kerb_principal.count = 2u;
        }
        tlen = 0u;
        rc = der_encode_principal_at(tmp, sizeof(tmp), 0u, &g_kerb_principal, &tlen);
        if (rc != KERB_OK) return rc;
        rc = der_wrap_ctx(body, KERB_BODY_BUF_SIZE, blen, 3u, tmp, tlen, &blen);
        if (rc != KERB_OK) return rc;
    }

    /* [5] till */
    tlen = 0u;
    rc = der_encode_time_at(tmp, sizeof(tmp), 0u, &till, &tlen);
    if (rc != KERB_OK) return rc;
    rc = der_wrap_ctx(body, KERB_BODY_BUF_SIZE, blen, 5u, tmp, tlen, &blen);
    if (rc != KERB_OK) return rc;

    /* [7] nonce */
    tlen = 0u;
    rc = der_encode_u32_at(tmp, sizeof(tmp), 0u, nonce, &tlen);
    if (rc != KERB_OK) return rc;
    rc = der_wrap_ctx(body, KERB_BODY_BUF_SIZE, blen, 7u, tmp, tlen, &blen);
    if (rc != KERB_OK) return rc;

    /* [8] etype SEQUENCE OF Int32 */
    {
        BYTE  et_elem[16];
        BYTE  et_seq[32];
        DWORD elen = 0u, eslen = 0u;
        rc = der_encode_i32_at(et_elem, sizeof(et_elem), 0u, etype, &elen);
        if (rc != KERB_OK) return rc;
        rc = der_wrap_tag(et_seq, sizeof(et_seq), 0u, ASN1_CLASS_UNIV, 1u,
                          ASN1_TAG_SEQUENCE, et_elem, elen, &eslen);
        if (rc != KERB_OK) return rc;
        rc = der_wrap_ctx(body, KERB_BODY_BUF_SIZE, blen, 8u, et_seq, eslen, &blen);
        if (rc != KERB_OK) return rc;
    }

    /* Wrap KDC-REQ-BODY */
    rc = der_wrap_tag(tmp, sizeof(tmp), 0u, ASN1_CLASS_UNIV, 1u,
                      ASN1_TAG_SEQUENCE, body, blen, &body_seq_len);
    if (rc != KERB_OK) return rc;

    /* KDC-REQ SEQUENCE: [1] pvno, [2] msg-type, [4] req-body */
    {
        BYTE  vtmp[16];
        DWORD vlen = 0u;
        rc = der_encode_i32_at(vtmp, sizeof(vtmp), 0u, KERB_PROTOCOL_VERSION, &vlen);
        if (rc != KERB_OK) return rc;
        rc = der_wrap_ctx(seq, KERB_TEMP_BUF_SIZE, slen, 1u, vtmp, vlen, &slen);
        if (rc != KERB_OK) return rc;

        vlen = 0u;
        rc = der_encode_i32_at(vtmp, sizeof(vtmp), 0u, (LONG)msg_type, &vlen);
        if (rc != KERB_OK) return rc;
        rc = der_wrap_ctx(seq, KERB_TEMP_BUF_SIZE, slen, 2u, vtmp, vlen, &slen);
        if (rc != KERB_OK) return rc;

        rc = der_wrap_ctx(seq, KERB_TEMP_BUF_SIZE, slen, 4u, tmp, body_seq_len, &slen);
        if (rc != KERB_OK) return rc;
    }

    rc = der_wrap_tag(body, KERB_BODY_BUF_SIZE, 0u, ASN1_CLASS_UNIV, 1u,
                      ASN1_TAG_SEQUENCE, seq, slen, &req_seq_len);
    if (rc != KERB_OK) return rc;

    rc = der_wrap_tag(out, out_cap, 0u, ASN1_CLASS_APP, 1u, msg_type,
                      body, req_seq_len, &out_len);
    return (rc == KERB_OK) ? (LONG)out_len : rc;
}

/* ---- KDC-REP (AS-REP [APPLICATION 11] / TGS-REP [APPLICATION 13]) ---- */

WASM_EXPORT LONG kerb_decode_kdc_rep(const BYTE *buf, DWORD len) {
    kerb_tlv_t app, seq, f, inner, pa_item;
    DWORD off, end;
    LONG  last_tag = -1;
    BYTE  has_pvno = 0u, has_type = 0u, has_crealm = 0u, has_cname = 0u;
    BYTE  has_ticket = 0u, has_enc = 0u;
    LONG  rc;

    if (buf == NULL || len == 0u) return KERB_ERR_INVALID;
    rc = kerb_der_decode_tlv(buf, len, 0u, &app);
    if (rc != KERB_OK) return rc;
    if (app.total_len != len) return KERB_ERR_TRAILING;
    if (app.tag_class != ASN1_CLASS_APP || app.constructed != 1u ||
        (app.tag_num != KRB_APP_AS_REP && app.tag_num != KRB_APP_TGS_REP)) {
        return KERB_ERR_BAD_MSG_TYPE;
    }
    rc = kerb_der_decode_tlv(buf, app.val_off + app.val_len, app.val_off, &seq);
    if (rc != KERB_OK) return rc;
    if (seq.total_len != app.val_len) return KERB_ERR_TRAILING;
    if (seq.tag_class != ASN1_CLASS_UNIV || seq.constructed != 1u ||
        seq.tag_num != ASN1_TAG_SEQUENCE) {
        return KERB_ERR_BAD_TAG;
    }

    krb_zero_bytes((BYTE *)&g_kerb_kdc_rep, sizeof(g_kerb_kdc_rep));
    off = seq.val_off;
    end = seq.val_off + seq.val_len;

    while (off < end) {
        rc = kerb_der_decode_tlv(buf, end, off, &f);
        if (rc != KERB_OK) return rc;
        off += f.total_len;

        if (f.tag_class != ASN1_CLASS_CTX || f.constructed != 1u) {
            return KERB_ERR_BAD_TAG;
        }
        if ((LONG)f.tag_num <= last_tag) {
            return KERB_ERR_NON_DER;
        }
        last_tag = (LONG)f.tag_num;

        rc = der_unwrap_ctx(buf, &f, f.tag_num, &inner);
        if (rc != KERB_OK) return rc;

        switch (f.tag_num) {
            case 0u:
                rc = der_decode_i32_tlv(buf, &inner, &g_kerb_kdc_rep.pvno);
                if (rc != KERB_OK) return rc;
                if (g_kerb_kdc_rep.pvno != KERB_PROTOCOL_VERSION) return KERB_ERR_BAD_VERSION;
                has_pvno = 1u;
                break;
            case 1u:
                rc = der_decode_i32_tlv(buf, &inner, &g_kerb_kdc_rep.msg_type);
                if (rc != KERB_OK) return rc;
                if ((DWORD)g_kerb_kdc_rep.msg_type != app.tag_num) return KERB_ERR_BAD_MSG_TYPE;
                has_type = 1u;
                break;
            case 2u: {
                DWORD poff, pend;
                if (inner.tag_class != ASN1_CLASS_UNIV || inner.constructed != 1u ||
                    inner.tag_num != ASN1_TAG_SEQUENCE) {
                    return KERB_ERR_BAD_TAG;
                }
                poff = inner.val_off;
                pend = inner.val_off + inner.val_len;
                while (poff < pend) {
                    if (g_kerb_kdc_rep.padata_count >= KERB_MAX_PADATA) return KERB_ERR_TOO_MANY;
                    rc = kerb_der_decode_tlv(buf, pend, poff, &pa_item);
                    if (rc != KERB_OK) return rc;
                    poff += pa_item.total_len;
                    rc = der_decode_padata_tlv(buf, &pa_item,
                                               &g_kerb_kdc_rep.padata[g_kerb_kdc_rep.padata_count]);
                    if (rc != KERB_OK) return rc;
                    g_kerb_kdc_rep.padata_count++;
                }
                break;
            }
            case 3u:
                rc = der_decode_realm_tlv(buf, &inner, &g_kerb_kdc_rep.crealm);
                if (rc != KERB_OK) return rc;
                has_crealm = 1u;
                break;
            case 4u:
                rc = der_decode_principal_tlv(buf, &inner, &g_kerb_kdc_rep.cname);
                if (rc != KERB_OK) return rc;
                has_cname = 1u;
                break;
            case 5u:
                rc = der_decode_ticket_tlv(buf, &inner, &g_kerb_kdc_rep.ticket);
                if (rc != KERB_OK) return rc;
                has_ticket = 1u;
                break;
            case 6u:
                rc = der_decode_enc_data_tlv(buf, &inner, &g_kerb_kdc_rep.enc_part);
                if (rc != KERB_OK) return rc;
                has_enc = 1u;
                break;
            default:
                return KERB_ERR_BAD_TAG;
        }
    }
    if (!has_pvno || !has_type || !has_crealm || !has_cname || !has_ticket || !has_enc) {
        return KERB_ERR_MISSING_FIELD;
    }
    g_kerb_last_consumed = app.total_len;
    return KERB_OK;
}

/* ---- AP-REQ [APPLICATION 14] & AP-REP [APPLICATION 15] ---- */

WASM_EXPORT LONG kerb_decode_ap_req(const BYTE *buf, DWORD len) {
    kerb_tlv_t app, seq, f, inner;
    DWORD off, end;
    LONG  last_tag = -1;
    BYTE  has_pvno = 0u, has_type = 0u, has_opts = 0u, has_tkt = 0u, has_auth = 0u;
    LONG  rc;

    if (buf == NULL || len == 0u) return KERB_ERR_INVALID;
    rc = kerb_der_decode_tlv(buf, len, 0u, &app);
    if (rc != KERB_OK) return rc;
    if (app.total_len != len) return KERB_ERR_TRAILING;
    if (app.tag_class != ASN1_CLASS_APP || app.constructed != 1u || app.tag_num != KRB_APP_AP_REQ) {
        return KERB_ERR_BAD_MSG_TYPE;
    }
    rc = kerb_der_decode_tlv(buf, app.val_off + app.val_len, app.val_off, &seq);
    if (rc != KERB_OK) return rc;
    if (seq.total_len != app.val_len) return KERB_ERR_TRAILING;
    if (seq.tag_class != ASN1_CLASS_UNIV || seq.constructed != 1u || seq.tag_num != ASN1_TAG_SEQUENCE) {
        return KERB_ERR_BAD_TAG;
    }

    krb_zero_bytes((BYTE *)&g_kerb_ap_req, sizeof(g_kerb_ap_req));
    off = seq.val_off;
    end = seq.val_off + seq.val_len;

    while (off < end) {
        rc = kerb_der_decode_tlv(buf, end, off, &f);
        if (rc != KERB_OK) return rc;
        off += f.total_len;
        if (f.tag_class != ASN1_CLASS_CTX || f.constructed != 1u) return KERB_ERR_BAD_TAG;
        if ((LONG)f.tag_num <= last_tag) return KERB_ERR_NON_DER;
        last_tag = (LONG)f.tag_num;
        rc = der_unwrap_ctx(buf, &f, f.tag_num, &inner);
        if (rc != KERB_OK) return rc;

        switch (f.tag_num) {
            case 0u:
                rc = der_decode_i32_tlv(buf, &inner, &g_kerb_ap_req.pvno);
                if (rc != KERB_OK) return rc;
                if (g_kerb_ap_req.pvno != KERB_PROTOCOL_VERSION) return KERB_ERR_BAD_VERSION;
                has_pvno = 1u;
                break;
            case 1u:
                rc = der_decode_i32_tlv(buf, &inner, &g_kerb_ap_req.msg_type);
                if (rc != KERB_OK) return rc;
                if ((DWORD)g_kerb_ap_req.msg_type != KRB_APP_AP_REQ) return KERB_ERR_BAD_MSG_TYPE;
                has_type = 1u;
                break;
            case 2u:
                rc = der_decode_flags32_tlv(buf, &inner, &g_kerb_ap_req.ap_options);
                if (rc != KERB_OK) return rc;
                has_opts = 1u;
                break;
            case 3u:
                rc = der_decode_ticket_tlv(buf, &inner, &g_kerb_ap_req.ticket);
                if (rc != KERB_OK) return rc;
                has_tkt = 1u;
                break;
            case 4u:
                rc = der_decode_enc_data_tlv(buf, &inner, &g_kerb_ap_req.authenticator);
                if (rc != KERB_OK) return rc;
                has_auth = 1u;
                break;
            default:
                return KERB_ERR_BAD_TAG;
        }
    }
    if (!has_pvno || !has_type || !has_opts || !has_tkt || !has_auth) {
        return KERB_ERR_MISSING_FIELD;
    }
    g_kerb_last_consumed = app.total_len;
    return KERB_OK;
}

WASM_EXPORT LONG kerb_encode_ap_req(
    DWORD ap_options,
    const BYTE *ticket_der, DWORD ticket_der_len,
    LONG auth_etype, const BYTE *auth_cipher, DWORD auth_cipher_len,
    BYTE *out, DWORD out_cap
) {
    BYTE  tmp[32];
    BYTE *seq = g_kerb_body_buf;
    DWORD tlen = 0u, slen = 0u, req_seq_len = 0u, out_len = 0u;
    LONG  rc;

    if (out == NULL || ticket_der == NULL) return KERB_ERR_INVALID;
    /* Verify supplied ticket bytes are valid Ticket [APPLICATION 1] */
    {
        kerb_tlv_t tlv;
        rc = kerb_der_decode_tlv(ticket_der, ticket_der_len, 0u, &tlv);
        if (rc != KERB_OK) return rc;
        if (tlv.total_len != ticket_der_len) return KERB_ERR_TRAILING;
        rc = der_decode_ticket_tlv(ticket_der, &tlv, &g_kerb_nested_ticket);
        if (rc != KERB_OK) return rc;
    }

    rc = der_encode_i32_at(tmp, sizeof(tmp), 0u, KERB_PROTOCOL_VERSION, &tlen);
    if (rc != KERB_OK) return rc;
    rc = der_wrap_ctx(seq, KERB_BODY_BUF_SIZE, slen, 0u, tmp, tlen, &slen);
    if (rc != KERB_OK) return rc;

    tlen = 0u;
    rc = der_encode_i32_at(tmp, sizeof(tmp), 0u, KRB_APP_AP_REQ, &tlen);
    if (rc != KERB_OK) return rc;
    rc = der_wrap_ctx(seq, KERB_BODY_BUF_SIZE, slen, 1u, tmp, tlen, &slen);
    if (rc != KERB_OK) return rc;

    tlen = 0u;
    rc = der_encode_flags32_at(tmp, sizeof(tmp), 0u, ap_options, &tlen);
    if (rc != KERB_OK) return rc;
    rc = der_wrap_ctx(seq, KERB_BODY_BUF_SIZE, slen, 2u, tmp, tlen, &slen);
    if (rc != KERB_OK) return rc;

    rc = der_wrap_ctx(seq, KERB_BODY_BUF_SIZE, slen, 3u, ticket_der, ticket_der_len, &slen);
    if (rc != KERB_OK) return rc;

    krb_zero_bytes((BYTE *)&g_kerb_enc_data, sizeof(g_kerb_enc_data));
    g_kerb_enc_data.etype = auth_etype;
    g_kerb_enc_data.cipher_len = auth_cipher_len;
    if (auth_cipher_len > KERB_MAX_CIPHER_LEN) return KERB_ERR_OVERFLOW;
    krb_copy_bytes(g_kerb_enc_data.cipher, auth_cipher, auth_cipher_len);

    tlen = 0u;
    rc = der_encode_enc_data_at(g_kerb_temp_buf, KERB_TEMP_BUF_SIZE, 0u, &g_kerb_enc_data, &tlen);
    if (rc != KERB_OK) return rc;
    rc = der_wrap_ctx(seq, KERB_BODY_BUF_SIZE, slen, 4u, g_kerb_temp_buf, tlen, &slen);
    if (rc != KERB_OK) return rc;

    rc = der_wrap_tag(g_kerb_temp_buf, KERB_TEMP_BUF_SIZE, 0u,
                      ASN1_CLASS_UNIV, 1u, ASN1_TAG_SEQUENCE, seq, slen, &req_seq_len);
    if (rc != KERB_OK) return rc;

    rc = der_wrap_tag(out, out_cap, 0u, ASN1_CLASS_APP, 1u, KRB_APP_AP_REQ,
                      g_kerb_temp_buf, req_seq_len, &out_len);
    return (rc == KERB_OK) ? (LONG)out_len : rc;
}

WASM_EXPORT LONG kerb_decode_ap_rep(const BYTE *buf, DWORD len) {
    kerb_tlv_t app, seq, f, inner;
    DWORD off, end;
    LONG  last_tag = -1;
    BYTE  has_pvno = 0u, has_type = 0u, has_enc = 0u;
    LONG  rc;

    if (buf == NULL || len == 0u) return KERB_ERR_INVALID;
    rc = kerb_der_decode_tlv(buf, len, 0u, &app);
    if (rc != KERB_OK) return rc;
    if (app.total_len != len) return KERB_ERR_TRAILING;
    if (app.tag_class != ASN1_CLASS_APP || app.constructed != 1u || app.tag_num != KRB_APP_AP_REP) {
        return KERB_ERR_BAD_MSG_TYPE;
    }
    rc = kerb_der_decode_tlv(buf, app.val_off + app.val_len, app.val_off, &seq);
    if (rc != KERB_OK) return rc;
    if (seq.total_len != app.val_len) return KERB_ERR_TRAILING;
    if (seq.tag_class != ASN1_CLASS_UNIV || seq.constructed != 1u || seq.tag_num != ASN1_TAG_SEQUENCE) {
        return KERB_ERR_BAD_TAG;
    }

    krb_zero_bytes((BYTE *)&g_kerb_ap_rep, sizeof(g_kerb_ap_rep));
    off = seq.val_off;
    end = seq.val_off + seq.val_len;

    while (off < end) {
        rc = kerb_der_decode_tlv(buf, end, off, &f);
        if (rc != KERB_OK) return rc;
        off += f.total_len;
        if (f.tag_class != ASN1_CLASS_CTX || f.constructed != 1u) return KERB_ERR_BAD_TAG;
        if ((LONG)f.tag_num <= last_tag) return KERB_ERR_NON_DER;
        last_tag = (LONG)f.tag_num;
        rc = der_unwrap_ctx(buf, &f, f.tag_num, &inner);
        if (rc != KERB_OK) return rc;

        switch (f.tag_num) {
            case 0u:
                rc = der_decode_i32_tlv(buf, &inner, &g_kerb_ap_rep.pvno);
                if (rc != KERB_OK) return rc;
                if (g_kerb_ap_rep.pvno != KERB_PROTOCOL_VERSION) return KERB_ERR_BAD_VERSION;
                has_pvno = 1u;
                break;
            case 1u:
                rc = der_decode_i32_tlv(buf, &inner, &g_kerb_ap_rep.msg_type);
                if (rc != KERB_OK) return rc;
                if ((DWORD)g_kerb_ap_rep.msg_type != KRB_APP_AP_REP) return KERB_ERR_BAD_MSG_TYPE;
                has_type = 1u;
                break;
            case 2u:
                rc = der_decode_enc_data_tlv(buf, &inner, &g_kerb_ap_rep.enc_part);
                if (rc != KERB_OK) return rc;
                has_enc = 1u;
                break;
            default:
                return KERB_ERR_BAD_TAG;
        }
    }
    if (!has_pvno || !has_type || !has_enc) return KERB_ERR_MISSING_FIELD;
    g_kerb_last_consumed = app.total_len;
    return KERB_OK;
}

WASM_EXPORT LONG kerb_encode_ap_rep(
    LONG etype, const BYTE *cipher, DWORD cipher_len, BYTE *out, DWORD out_cap
) {
    BYTE  tmp[32];
    BYTE *seq = g_kerb_body_buf;
    DWORD tlen = 0u, slen = 0u, seq_len = 0u, out_len = 0u;
    LONG  rc;

    if (out == NULL || (cipher_len > 0u && cipher == NULL)) return KERB_ERR_INVALID;
    if (cipher_len > KERB_MAX_CIPHER_LEN) return KERB_ERR_OVERFLOW;

    rc = der_encode_i32_at(tmp, sizeof(tmp), 0u, KERB_PROTOCOL_VERSION, &tlen);
    if (rc != KERB_OK) return rc;
    rc = der_wrap_ctx(seq, KERB_BODY_BUF_SIZE, slen, 0u, tmp, tlen, &slen);
    if (rc != KERB_OK) return rc;

    tlen = 0u;
    rc = der_encode_i32_at(tmp, sizeof(tmp), 0u, KRB_APP_AP_REP, &tlen);
    if (rc != KERB_OK) return rc;
    rc = der_wrap_ctx(seq, KERB_BODY_BUF_SIZE, slen, 1u, tmp, tlen, &slen);
    if (rc != KERB_OK) return rc;

    krb_zero_bytes((BYTE *)&g_kerb_enc_data, sizeof(g_kerb_enc_data));
    g_kerb_enc_data.etype = etype;
    g_kerb_enc_data.cipher_len = cipher_len;
    krb_copy_bytes(g_kerb_enc_data.cipher, cipher, cipher_len);

    tlen = 0u;
    rc = der_encode_enc_data_at(g_kerb_temp_buf, KERB_TEMP_BUF_SIZE, 0u, &g_kerb_enc_data, &tlen);
    if (rc != KERB_OK) return rc;
    rc = der_wrap_ctx(seq, KERB_BODY_BUF_SIZE, slen, 2u, g_kerb_temp_buf, tlen, &slen);
    if (rc != KERB_OK) return rc;

    rc = der_wrap_tag(g_kerb_temp_buf, KERB_TEMP_BUF_SIZE, 0u,
                      ASN1_CLASS_UNIV, 1u, ASN1_TAG_SEQUENCE, seq, slen, &seq_len);
    if (rc != KERB_OK) return rc;

    rc = der_wrap_tag(out, out_cap, 0u, ASN1_CLASS_APP, 1u, KRB_APP_AP_REP,
                      g_kerb_temp_buf, seq_len, &out_len);
    return (rc == KERB_OK) ? (LONG)out_len : rc;
}

/* ---- KRB-ERROR [APPLICATION 30] (RFC 4120 Section 5.9.1) ---- */

WASM_EXPORT LONG kerb_decode_error(const BYTE *buf, DWORD len) {
    kerb_tlv_t app, seq, f, inner;
    DWORD off, end;
    LONG  last_tag = -1;
    BYTE  has_pvno = 0u, has_type = 0u, has_stime = 0u, has_susec = 0u;
    BYTE  has_err = 0u, has_realm = 0u, has_sname = 0u;
    LONG  rc;

    if (buf == NULL || len == 0u) return KERB_ERR_INVALID;
    rc = kerb_der_decode_tlv(buf, len, 0u, &app);
    if (rc != KERB_OK) return rc;
    if (app.total_len != len) return KERB_ERR_TRAILING;
    if (app.tag_class != ASN1_CLASS_APP || app.constructed != 1u || app.tag_num != KRB_APP_KRB_ERROR) {
        return KERB_ERR_BAD_MSG_TYPE;
    }
    rc = kerb_der_decode_tlv(buf, app.val_off + app.val_len, app.val_off, &seq);
    if (rc != KERB_OK) return rc;
    if (seq.total_len != app.val_len) return KERB_ERR_TRAILING;
    if (seq.tag_class != ASN1_CLASS_UNIV || seq.constructed != 1u || seq.tag_num != ASN1_TAG_SEQUENCE) {
        return KERB_ERR_BAD_TAG;
    }

    krb_zero_bytes((BYTE *)&g_kerb_error, sizeof(g_kerb_error));
    off = seq.val_off;
    end = seq.val_off + seq.val_len;

    while (off < end) {
        rc = kerb_der_decode_tlv(buf, end, off, &f);
        if (rc != KERB_OK) return rc;
        off += f.total_len;
        if (f.tag_class != ASN1_CLASS_CTX || f.constructed != 1u) return KERB_ERR_BAD_TAG;
        if ((LONG)f.tag_num <= last_tag) return KERB_ERR_NON_DER;
        last_tag = (LONG)f.tag_num;
        rc = der_unwrap_ctx(buf, &f, f.tag_num, &inner);
        if (rc != KERB_OK) return rc;

        switch (f.tag_num) {
            case 0u:
                rc = der_decode_i32_tlv(buf, &inner, &g_kerb_error.pvno);
                if (rc != KERB_OK) return rc;
                if (g_kerb_error.pvno != KERB_PROTOCOL_VERSION) return KERB_ERR_BAD_VERSION;
                has_pvno = 1u;
                break;
            case 1u:
                rc = der_decode_i32_tlv(buf, &inner, &g_kerb_error.msg_type);
                if (rc != KERB_OK) return rc;
                if ((DWORD)g_kerb_error.msg_type != KRB_APP_KRB_ERROR) return KERB_ERR_BAD_MSG_TYPE;
                has_type = 1u;
                break;
            case 2u:
                rc = der_decode_time_tlv(buf, &inner, &g_kerb_error.ctime);
                if (rc != KERB_OK) return rc;
                g_kerb_error.has_ctime = 1u;
                break;
            case 3u:
                rc = der_decode_i32_tlv(buf, &inner, &g_kerb_error.cusec);
                if (rc != KERB_OK) return rc;
                g_kerb_error.has_cusec = 1u;
                break;
            case 4u:
                rc = der_decode_time_tlv(buf, &inner, &g_kerb_error.stime);
                if (rc != KERB_OK) return rc;
                has_stime = 1u;
                break;
            case 5u:
                rc = der_decode_i32_tlv(buf, &inner, &g_kerb_error.susec);
                if (rc != KERB_OK) return rc;
                has_susec = 1u;
                break;
            case 6u:
                rc = der_decode_i32_tlv(buf, &inner, &g_kerb_error.error_code);
                if (rc != KERB_OK) return rc;
                has_err = 1u;
                break;
            case 7u:
                rc = der_decode_realm_tlv(buf, &inner, &g_kerb_error.crealm);
                if (rc != KERB_OK) return rc;
                g_kerb_error.has_crealm = 1u;
                break;
            case 8u:
                rc = der_decode_principal_tlv(buf, &inner, &g_kerb_error.cname);
                if (rc != KERB_OK) return rc;
                g_kerb_error.has_cname = 1u;
                break;
            case 9u:
                rc = der_decode_realm_tlv(buf, &inner, &g_kerb_error.realm);
                if (rc != KERB_OK) return rc;
                has_realm = 1u;
                break;
            case 10u:
                rc = der_decode_principal_tlv(buf, &inner, &g_kerb_error.sname);
                if (rc != KERB_OK) return rc;
                has_sname = 1u;
                break;
            case 11u:
                if (inner.tag_class != ASN1_CLASS_UNIV || inner.constructed != 0u ||
                    inner.tag_num != ASN1_TAG_GENERAL_STR) {
                    return KERB_ERR_BAD_TAG;
                }
                if (inner.val_len > KERB_MAX_ETEXT_LEN) return KERB_ERR_OVERFLOW;
                rc = check_kerb_string(buf + inner.val_off, inner.val_len);
                if (rc != KERB_OK) return rc;
                g_kerb_error.etext_len = inner.val_len;
                krb_copy_bytes(g_kerb_error.etext, buf + inner.val_off, inner.val_len);
                g_kerb_error.has_etext = 1u;
                break;
            case 12u:
                if (inner.tag_class != ASN1_CLASS_UNIV || inner.constructed != 0u ||
                    inner.tag_num != ASN1_TAG_OCTET_STRING) {
                    return KERB_ERR_BAD_TAG;
                }
                if (inner.val_len > KERB_MAX_EDATA_LEN) return KERB_ERR_OVERFLOW;
                g_kerb_error.edata_len = inner.val_len;
                krb_copy_bytes(g_kerb_error.edata, buf + inner.val_off, inner.val_len);
                g_kerb_error.has_edata = 1u;
                break;
            default:
                return KERB_ERR_BAD_TAG;
        }
    }
    if (!has_pvno || !has_type || !has_stime || !has_susec || !has_err || !has_realm || !has_sname) {
        return KERB_ERR_MISSING_FIELD;
    }
    g_kerb_last_consumed = app.total_len;
    return KERB_OK;
}

WASM_EXPORT LONG kerb_encode_error(
    const BYTE *stime_str, DWORD stime_len, LONG susec,
    LONG error_code,
    const BYTE *realm, DWORD realm_len,
    const BYTE *sname0, DWORD sname0_len,
    const BYTE *sname1, DWORD sname1_len,
    const BYTE *etext, DWORD etext_len,
    BYTE *out, DWORD out_cap
) {
    BYTE  tmp[1536];
    BYTE *seq = g_kerb_body_buf;
    DWORD tlen = 0u, slen = 0u, seq_len = 0u, out_len = 0u;
    kerb_time_t stime;
    LONG  rc;

    if (out == NULL || stime_str == NULL || realm == NULL) return KERB_ERR_INVALID;
    if (realm_len > KERB_MAX_REALM_LEN || etext_len > KERB_MAX_ETEXT_LEN) return KERB_ERR_OVERFLOW;
    rc = kerb_time_parse(stime_str, stime_len, &stime);
    if (rc != KERB_OK) return rc;

    rc = der_encode_i32_at(tmp, sizeof(tmp), 0u, KERB_PROTOCOL_VERSION, &tlen);
    if (rc != KERB_OK) return rc;
    rc = der_wrap_ctx(seq, KERB_BODY_BUF_SIZE, slen, 0u, tmp, tlen, &slen);
    if (rc != KERB_OK) return rc;

    tlen = 0u;
    rc = der_encode_i32_at(tmp, sizeof(tmp), 0u, KRB_APP_KRB_ERROR, &tlen);
    if (rc != KERB_OK) return rc;
    rc = der_wrap_ctx(seq, KERB_BODY_BUF_SIZE, slen, 1u, tmp, tlen, &slen);
    if (rc != KERB_OK) return rc;

    tlen = 0u;
    rc = der_encode_time_at(tmp, sizeof(tmp), 0u, &stime, &tlen);
    if (rc != KERB_OK) return rc;
    rc = der_wrap_ctx(seq, KERB_BODY_BUF_SIZE, slen, 4u, tmp, tlen, &slen);
    if (rc != KERB_OK) return rc;

    tlen = 0u;
    rc = der_encode_i32_at(tmp, sizeof(tmp), 0u, susec, &tlen);
    if (rc != KERB_OK) return rc;
    rc = der_wrap_ctx(seq, KERB_BODY_BUF_SIZE, slen, 5u, tmp, tlen, &slen);
    if (rc != KERB_OK) return rc;

    tlen = 0u;
    rc = der_encode_i32_at(tmp, sizeof(tmp), 0u, error_code, &tlen);
    if (rc != KERB_OK) return rc;
    rc = der_wrap_ctx(seq, KERB_BODY_BUF_SIZE, slen, 6u, tmp, tlen, &slen);
    if (rc != KERB_OK) return rc;

    {
        kerb_realm_t r;
        r.len = realm_len;
        krb_copy_bytes(r.data, realm, realm_len);
        tlen = 0u;
        rc = der_encode_realm_at(tmp, sizeof(tmp), 0u, &r, &tlen);
        if (rc != KERB_OK) return rc;
        rc = der_wrap_ctx(seq, KERB_BODY_BUF_SIZE, slen, 9u, tmp, tlen, &slen);
        if (rc != KERB_OK) return rc;
    }

    krb_zero_bytes((BYTE *)&g_kerb_principal, sizeof(g_kerb_principal));
    g_kerb_principal.name_type = KRB_NT_SRV_INST;
    if (sname0 != NULL && sname0_len > 0u) {
        if (sname0_len > KERB_MAX_NAME_PART_LEN) return KERB_ERR_OVERFLOW;
        g_kerb_principal.lens[0] = sname0_len;
        krb_copy_bytes(g_kerb_principal.parts[0], sname0, sname0_len);
        g_kerb_principal.count = 1u;
    }
    if (sname1 != NULL && sname1_len > 0u) {
        if (sname1_len > KERB_MAX_NAME_PART_LEN) return KERB_ERR_OVERFLOW;
        g_kerb_principal.lens[g_kerb_principal.count] = sname1_len;
        krb_copy_bytes(g_kerb_principal.parts[g_kerb_principal.count], sname1, sname1_len);
        g_kerb_principal.count++;
    }
    tlen = 0u;
    rc = der_encode_principal_at(tmp, sizeof(tmp), 0u, &g_kerb_principal, &tlen);
    if (rc != KERB_OK) return rc;
    rc = der_wrap_ctx(seq, KERB_BODY_BUF_SIZE, slen, 10u, tmp, tlen, &slen);
    if (rc != KERB_OK) return rc;

    if (etext != NULL && etext_len > 0u) {
        rc = check_kerb_string(etext, etext_len);
        if (rc != KERB_OK) return rc;
        tlen = 0u;
        rc = der_wrap_tag(tmp, sizeof(tmp), 0u, ASN1_CLASS_UNIV, 0u,
                          ASN1_TAG_GENERAL_STR, etext, etext_len, &tlen);
        if (rc != KERB_OK) return rc;
        rc = der_wrap_ctx(seq, KERB_BODY_BUF_SIZE, slen, 11u, tmp, tlen, &slen);
        if (rc != KERB_OK) return rc;
    }

    rc = der_wrap_tag(g_kerb_temp_buf, KERB_TEMP_BUF_SIZE, 0u,
                      ASN1_CLASS_UNIV, 1u, ASN1_TAG_SEQUENCE, seq, slen, &seq_len);
    if (rc != KERB_OK) return rc;

    rc = der_wrap_tag(out, out_cap, 0u, ASN1_CLASS_APP, 1u, KRB_APP_KRB_ERROR,
                      g_kerb_temp_buf, seq_len, &out_len);
    return (rc == KERB_OK) ? (LONG)out_len : rc;
}

/* ---- Message inspector & convenience accessors ---- */

WASM_EXPORT LONG kerb_peek_message_type(const BYTE *buf, DWORD len) {
    kerb_tlv_t tlv;
    LONG rc;
    if (buf == NULL || len == 0u) return KERB_ERR_INVALID;
    rc = kerb_der_decode_tlv(buf, len, 0u, &tlv);
    if (rc != KERB_OK) return rc;
    if (tlv.tag_class != ASN1_CLASS_APP) return KERB_ERR_BAD_TAG;
    return (LONG)tlv.tag_num;
}

WASM_EXPORT LONG kerb_get_ticket_vno(void) {
    return g_kerb_ticket.tkt_vno;
}

WASM_EXPORT LONG kerb_get_ticket_etype(void) {
    return g_kerb_ticket.enc_part.etype;
}

WASM_EXPORT DWORD kerb_get_ticket_kvno(void) {
    return g_kerb_ticket.enc_part.has_kvno ? g_kerb_ticket.enc_part.kvno : 0u;
}

WASM_EXPORT DWORD kerb_get_ticket_cipher_len(void) {
    return g_kerb_ticket.enc_part.cipher_len;
}

WASM_EXPORT LONG kerb_get_kdc_req_type(void) {
    return g_kerb_kdc_req.msg_type;
}

WASM_EXPORT DWORD kerb_get_kdc_req_options(void) {
    return g_kerb_kdc_req.req_body.kdc_options;
}

WASM_EXPORT DWORD kerb_get_kdc_req_nonce(void) {
    return g_kerb_kdc_req.req_body.nonce;
}

WASM_EXPORT DWORD kerb_get_kdc_req_etype_count(void) {
    return g_kerb_kdc_req.req_body.etype_count;
}

WASM_EXPORT LONG kerb_get_kdc_req_etype(DWORD idx) {
    if (idx >= g_kerb_kdc_req.req_body.etype_count) return -1;
    return g_kerb_kdc_req.req_body.etypes[idx];
}

WASM_EXPORT LONG kerb_get_kdc_rep_type(void) {
    return g_kerb_kdc_rep.msg_type;
}

WASM_EXPORT LONG kerb_get_ap_req_options(void) {
    return (LONG)g_kerb_ap_req.ap_options;
}

WASM_EXPORT LONG kerb_get_ap_rep_etype(void) {
    return g_kerb_ap_rep.enc_part.etype;
}

WASM_EXPORT LONG kerb_get_error_code(void) {
    return g_kerb_error.error_code;
}

WASM_EXPORT LONG kerb_get_error_susec(void) {
    return g_kerb_error.susec;
}

WASM_EXPORT DWORD kerb_get_error_etext_len(void) {
    return g_kerb_error.etext_len;
}

WASM_EXPORT const BYTE *kerb_get_error_etext_ptr(void) {
    return g_kerb_error.etext;
}
