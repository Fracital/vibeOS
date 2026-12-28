/*
 * NT 5.1 (Windows XP SP1) dnsapi.dll core ported to standalone wasm32 C.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/windns.h:
 *       DNS_HEADER, DNS_WIRE_QUESTION, DNS_WIRE_RECORD, DNS_TYPE_*,
 *       DNS_CLASS_*, DNS_OPCODE_*, DNS_RCODE_*, DNS_NAME_FORMAT,
 *       DNS_MAX_NAME_LENGTH (255), DNS_MAX_LABEL_LENGTH (63),
 *       DNS_RFC_MAX_UDP_PACKET_LENGTH (512), DNS_PORT_HOST_ORDER (53),
 *       inline byte-flip helpers.
 *   - public/sdk/inc/winerror.h:
 *       ERROR_SUCCESS, ERROR_INVALID_DATA, ERROR_INVALID_PARAMETER,
 *       ERROR_INSUFFICIENT_BUFFER, ERROR_INVALID_NAME, ERROR_MORE_DATA,
 *       ERROR_NOT_FOUND, DNS_INFO_NO_RECORDS, DNS_ERROR_BAD_PACKET,
 *       DNS_ERROR_NON_RFC_NAME, DNS_ERROR_INVALID_NAME_CHAR,
 *       DNS_ERROR_NUMERIC_NAME, DNS_ERROR_RECORD_DOES_NOT_EXIST,
 *       DNS_ERROR_RECORD_FORMAT, DNS_ERROR_RECORD_ALREADY_EXISTS.
 *   - ds/dns/dnslib/name.c:
 *       DnsCharPropertyTable[256], Dns_ValidateUtf8Byte,
 *       validateDnsNamePrivate, DnsValidateName_UTF8/A/W,
 *       DnsNameCompare_A/W/UTF8, Dns_DowncaseNameLabel.
 *   - ds/dns/dnslib/packet.c:
 *       Dns_WriteDottedNameToPacket (with suffix compression),
 *       Dns_ReadPacketName (with RFC 1035 compression pointer handling
 *       and cycle/bounds checks), Dns_SkipPacketName,
 *       DnsWriteQuestionToBuffer_UTF8/W, gwTransactionId.
 *   - ds/dns/dnslib/rrread.c, rrwrite.c, rrcomp.c, rrlist.c:
 *       A, AAAA, NS, CNAME, PTR, MX, TXT, SRV wire parse/marshal,
 *       record comparison, and record list helpers.
 *   - ds/dns/dnsapi/dnsapi.c, dnsapi.def:
 *       Resolver cache pool (TTL expiry, lookup, add, flush all/entry),
 *       DnsExtractRecordsFromMessage_UTF8, DnsRecordListFree.
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / NT types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef int32_t  DNS_STATUS;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Win32 / DNS status codes (public/sdk/inc/winerror.h) ---- */

#define ERROR_SUCCESS                   0u
#define ERROR_OUTOFMEMORY               14u
#define ERROR_INVALID_DATA              13u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_INSUFFICIENT_BUFFER       122u
#define ERROR_INVALID_NAME              123u
#define ERROR_MORE_DATA                 234u
#define ERROR_NOT_FOUND                 1168u

#define DNS_INFO_NO_RECORDS             9501u
#define DNS_ERROR_BAD_PACKET            9502u
#define DNS_ERROR_NON_RFC_NAME          9556u
#define DNS_ERROR_INVALID_NAME_CHAR     9560u
#define DNS_ERROR_NUMERIC_NAME          9561u
#define DNS_ERROR_RECORD_DOES_NOT_EXIST 9701u
#define DNS_ERROR_RECORD_FORMAT         9702u
#define DNS_ERROR_RECORD_ALREADY_EXISTS 9711u

/* ---- Basic DNS constants (public/sdk/inc/windns.h) ---- */

#define DNS_PORT_HOST_ORDER             53u
#define DNS_RFC_MAX_UDP_PACKET_LENGTH   512u
#define DNS_MAX_NAME_LENGTH             255u
#define DNS_MAX_LABEL_LENGTH            63u
#define DNS_MAX_NAME_BUFFER_LENGTH      256u
#define DNS_MAX_LABEL_BUFFER_LENGTH     64u
#define DNS_MAX_TEXT_STRING_LENGTH      255u
#define DNS_HEADER_SIZE                 12u
#define DNS_COMPRESSED_QUESTION_NAME    0xC00Cu
#define DNS_COMPRESSION_MASK            0xC0u
#define DNS_COMPRESSION_OFFSET_MASK     0x3FFFu
#define DNS_MAX_COMPRESSION_HOPS        64u

/* ---- DNS Opcodes ---- */

#define DNS_OPCODE_QUERY                0u
#define DNS_OPCODE_IQUERY               1u
#define DNS_OPCODE_SERVER_STATUS        2u
#define DNS_OPCODE_NOTIFY               4u
#define DNS_OPCODE_UPDATE               5u

/* ---- DNS Response Codes ---- */

#define DNS_RCODE_NOERROR               0u
#define DNS_RCODE_FORMERR               1u
#define DNS_RCODE_SERVFAIL              2u
#define DNS_RCODE_NXDOMAIN              3u
#define DNS_RCODE_NOTIMPL               4u
#define DNS_RCODE_REFUSED               5u
#define DNS_RCODE_YXDOMAIN              6u
#define DNS_RCODE_YXRRSET               7u
#define DNS_RCODE_NXRRSET               8u
#define DNS_RCODE_NOTAUTH               9u
#define DNS_RCODE_NOTZONE               10u

/* ---- DNS Classes ---- */

#define DNS_CLASS_INTERNET              1u
#define DNS_CLASS_CSNET                 2u
#define DNS_CLASS_CHAOS                 3u
#define DNS_CLASS_HESIOD                4u
#define DNS_CLASS_NONE                  254u
#define DNS_CLASS_ANY                   255u

/* ---- DNS Record Types ---- */

#define DNS_TYPE_ZERO                   0u
#define DNS_TYPE_A                      1u
#define DNS_TYPE_NS                     2u
#define DNS_TYPE_CNAME                  5u
#define DNS_TYPE_SOA                    6u
#define DNS_TYPE_PTR                    12u
#define DNS_TYPE_MX                     15u
#define DNS_TYPE_TEXT                   16u
#define DNS_TYPE_AAAA                   28u
#define DNS_TYPE_SRV                    33u
#define DNS_TYPE_OPT                    41u
#define DNS_TYPE_ANY                    255u

/* ---- DNS_NAME_FORMAT enum (windns.h) ---- */

#define DnsNameDomain                   0u
#define DnsNameDomainLabel              1u
#define DnsNameHostnameFull             2u
#define DnsNameHostnameLabel            3u
#define DnsNameWildcard                 4u
#define DnsNameSrvRecord                5u

/* ---- DNS section values ---- */

#define DNS_SECTION_QUESTION            0u
#define DNS_SECTION_ANSWER              1u
#define DNS_SECTION_AUTHORITY           2u
#define DNS_SECTION_ADDITIONAL          3u

/* ---- Character property bits (ds/dns/dnslib/name.c) ---- */

#define B_RFC                           0x00000001u
#define B_NUMBER                        0x00000002u
#define B_UPPER                         0x00000004u
#define B_NON_RFC                       0x00000008u
#define B_UTF8_TRAIL                    0x00000010u
#define B_UTF8_FIRST_TWO                0x00000020u
#define B_UTF8_FIRST_THREE              0x00000040u
#define B_DOT                           0x00000800u
#define B_SPECIAL                       0x00001000u
#define B_LEADING_ONLY                  0x00004000u

#define DC_RFC                          (B_RFC)
#define DC_LOWER                        (B_RFC)
#define DC_UPPER                        (B_UPPER | B_RFC)
#define DC_NUMBER                       (B_NUMBER | B_RFC)
#define DC_NON_RFC                      (B_NON_RFC)
#define DC_UTF8_TRAIL                   (B_UTF8_TRAIL)
#define DC_UTF8_1ST_2                   (B_UTF8_FIRST_TWO)
#define DC_UTF8_1ST_3                   (B_UTF8_FIRST_THREE)
#define DC_DOT                          (B_SPECIAL | B_DOT)
#define DC_ASTERISK                     (B_SPECIAL | B_LEADING_ONLY)
#define DC_UNDERSCORE                   (B_SPECIAL | B_LEADING_ONLY)
#define DC_BACKSLASH                    (B_SPECIAL)
#define DC_NULL                         (0u)
#define DC_OCTAL                        (B_NON_RFC)
#define DC_RETURN                       (B_NON_RFC)
#define DC_NEWLINE                      (B_NON_RFC)
#define DC_TAB                          (B_NON_RFC)
#define DC_BLANK                        (B_NON_RFC)
#define DC_QUOTE                        (B_NON_RFC)
#define DC_SLASH                        (B_NON_RFC)
#define DC_OPEN_PAREN                   (B_NON_RFC)
#define DC_CLOSE_PAREN                  (B_NON_RFC)
#define DC_COMMENT                      (B_NON_RFC)

#define DNSVAL_ALLOW_LEADING_UNDERSCORE 0x00010000u
#define DNSVAL_ALLOW_ASTERISK           0x00020000u
#define DNSVAL_ALLOW_BACKSLASH          0x00040000u

#define DNS_BIT_NAME_FQDN                   0x00000001u
#define DNS_BIT_NAME_NUMERIC                0x00000100u
#define DNS_BIT_NAME_NUMERIC_FIRST_LABEL    0x00000400u
#define DNS_BIT_NAME_UNDERSCORE             0x00001000u
#define DNS_BIT_NAME_MULTIBYTE              0x00010000u
#define DNS_BIT_NAME_BINARY_LABEL           0x00020000u

#define DNS_ALLOW_RFC_NAMES_ONLY        0u
#define DNS_ALLOW_NONRFC_NAMES          1u
#define DNS_ALLOW_MULTIBYTE_NAMES       2u
#define DNS_ALLOW_ALL_NAMES             3u

/* ---- Exact NT 5.1 DnsCharPropertyTable (ds/dns/dnslib/name.c) ---- */

static const DWORD g_char_prop[256] = {
    DC_NULL,
    DC_OCTAL, DC_OCTAL, DC_OCTAL, DC_OCTAL,
    DC_OCTAL, DC_OCTAL, DC_OCTAL, DC_OCTAL,
    DC_TAB, DC_NEWLINE, DC_OCTAL, DC_OCTAL,
    DC_RETURN, DC_OCTAL, DC_OCTAL,
    DC_OCTAL, DC_OCTAL, DC_OCTAL, DC_OCTAL,
    DC_OCTAL, DC_OCTAL, DC_OCTAL, DC_OCTAL,
    DC_OCTAL, DC_OCTAL, DC_OCTAL, DC_OCTAL,
    DC_OCTAL, DC_OCTAL, DC_OCTAL, DC_OCTAL,
    DC_BLANK,
    DC_NON_RFC, DC_QUOTE, DC_NON_RFC, DC_NON_RFC,
    DC_NON_RFC, DC_NON_RFC, DC_NON_RFC,
    DC_OPEN_PAREN, DC_CLOSE_PAREN, DC_ASTERISK, DC_NON_RFC,
    DC_NON_RFC, DC_RFC, DC_DOT, DC_BACKSLASH,
    /* 0 - 9 */
    DC_NUMBER, DC_NUMBER, DC_NUMBER, DC_NUMBER, DC_NUMBER,
    DC_NUMBER, DC_NUMBER, DC_NUMBER, DC_NUMBER, DC_NUMBER,
    DC_NON_RFC, DC_COMMENT, DC_NON_RFC, DC_NON_RFC,
    DC_NON_RFC, DC_NON_RFC, DC_NON_RFC,
    /* A - Z */
    DC_UPPER, DC_UPPER, DC_UPPER, DC_UPPER, DC_UPPER, DC_UPPER, DC_UPPER,
    DC_UPPER, DC_UPPER, DC_UPPER, DC_UPPER, DC_UPPER, DC_UPPER, DC_UPPER,
    DC_UPPER, DC_UPPER, DC_UPPER, DC_UPPER, DC_UPPER, DC_UPPER, DC_UPPER,
    DC_UPPER, DC_UPPER, DC_UPPER, DC_UPPER, DC_UPPER,
    DC_NON_RFC, DC_SLASH, DC_NON_RFC, DC_NON_RFC, DC_UNDERSCORE, DC_NON_RFC,
    /* a - z */
    DC_LOWER, DC_LOWER, DC_LOWER, DC_LOWER, DC_LOWER, DC_LOWER, DC_LOWER,
    DC_LOWER, DC_LOWER, DC_LOWER, DC_LOWER, DC_LOWER, DC_LOWER, DC_LOWER,
    DC_LOWER, DC_LOWER, DC_LOWER, DC_LOWER, DC_LOWER, DC_LOWER, DC_LOWER,
    DC_LOWER, DC_LOWER, DC_LOWER, DC_LOWER, DC_LOWER,
    DC_NON_RFC, DC_NON_RFC, DC_NON_RFC, DC_NON_RFC, DC_OCTAL,
    /* 0x80 - 0xBF: UTF-8 trail bytes */
    DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL,
    DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL,
    DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL,
    DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL,
    DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL,
    DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL,
    DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL,
    DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL,
    DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL,
    DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL,
    DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL,
    DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL,
    DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL,
    DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL,
    DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL,
    DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL, DC_UTF8_TRAIL,
    /* 0xC0 - 0xDF: UTF-8 first of 2 */
    DC_UTF8_1ST_2, DC_UTF8_1ST_2, DC_UTF8_1ST_2, DC_UTF8_1ST_2,
    DC_UTF8_1ST_2, DC_UTF8_1ST_2, DC_UTF8_1ST_2, DC_UTF8_1ST_2,
    DC_UTF8_1ST_2, DC_UTF8_1ST_2, DC_UTF8_1ST_2, DC_UTF8_1ST_2,
    DC_UTF8_1ST_2, DC_UTF8_1ST_2, DC_UTF8_1ST_2, DC_UTF8_1ST_2,
    DC_UTF8_1ST_2, DC_UTF8_1ST_2, DC_UTF8_1ST_2, DC_UTF8_1ST_2,
    DC_UTF8_1ST_2, DC_UTF8_1ST_2, DC_UTF8_1ST_2, DC_UTF8_1ST_2,
    DC_UTF8_1ST_2, DC_UTF8_1ST_2, DC_UTF8_1ST_2, DC_UTF8_1ST_2,
    DC_UTF8_1ST_2, DC_UTF8_1ST_2, DC_UTF8_1ST_2, DC_UTF8_1ST_2,
    /* 0xE0 - 0xFF: UTF-8 first of 3 */
    DC_UTF8_1ST_3, DC_UTF8_1ST_3, DC_UTF8_1ST_3, DC_UTF8_1ST_3,
    DC_UTF8_1ST_3, DC_UTF8_1ST_3, DC_UTF8_1ST_3, DC_UTF8_1ST_3,
    DC_UTF8_1ST_3, DC_UTF8_1ST_3, DC_UTF8_1ST_3, DC_UTF8_1ST_3,
    DC_UTF8_1ST_3, DC_UTF8_1ST_3, DC_UTF8_1ST_3, DC_UTF8_1ST_3,
    DC_UTF8_1ST_3, DC_UTF8_1ST_3, DC_UTF8_1ST_3, DC_UTF8_1ST_3,
    DC_UTF8_1ST_3, DC_UTF8_1ST_3, DC_UTF8_1ST_3, DC_UTF8_1ST_3,
    DC_UTF8_1ST_3, DC_UTF8_1ST_3, DC_UTF8_1ST_3, DC_UTF8_1ST_3,
    DC_UTF8_1ST_3, DC_UTF8_1ST_3, DC_UTF8_1ST_3, DC_UTF8_1ST_3
};

/* ---- Static freestanding memory helpers ---- */

static void dns_memzero(void *dst, uint32_t len) {
    BYTE *p = (BYTE *)dst;
    uint32_t i;
    for (i = 0; i < len; i++) {
        p[i] = 0;
    }
}

static void dns_memcpy(void *dst, const void *src, uint32_t len) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    uint32_t i;
    for (i = 0; i < len; i++) {
        d[i] = s[i];
    }
}

static int dns_memcmp(const void *a, const void *b, uint32_t len) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    uint32_t i;
    for (i = 0; i < len; i++) {
        if (pa[i] != pb[i]) {
            return (pa[i] < pb[i]) ? -1 : 1;
        }
    }
    return 0;
}

static uint32_t dns_strlen(const char *s) {
    uint32_t n = 0;
    if (!s) return 0;
    while (s[n] != 0) n++;
    return n;
}

static uint32_t dns_wcslen(const WCHAR *s) {
    uint32_t n = 0;
    if (!s) return 0;
    while (s[n] != 0) n++;
    return n;
}

static BYTE dns_tolower_ascii(BYTE c) {
    if (c >= 'A' && c <= 'Z') {
        return (BYTE)(c + 0x20u);
    }
    return c;
}

static uint16_t dns_read_be16(const BYTE *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

static uint32_t dns_read_be32(const BYTE *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           (uint32_t)p[3];
}

static void dns_write_be16(BYTE *p, uint16_t v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

static void dns_write_be32(BYTE *p, uint32_t v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

/* ---- Global state & static pools ---- */

static DWORD g_last_error = ERROR_SUCCESS;
static WORD  g_xid_counter = 1u;

/* Scratch buffer exposed for JS callers (4 KiB) */
#define DNS_SCRATCH_SIZE 4096u
static BYTE g_scratch[DNS_SCRATCH_SIZE];

/* Compression table for packet encoding */
#define DNS_COMP_MAX_ENTRIES 32u
typedef struct {
    WORD offset;
    char name[DNS_MAX_NAME_BUFFER_LENGTH];
} DNS_COMP_ENTRY;

static DNS_COMP_ENTRY g_comp_table[DNS_COMP_MAX_ENTRIES];
static DWORD          g_comp_count = 0;

/* Static parsed record pool */
#define DNS_RECORD_POOL_SIZE 64u
#define DNS_RR_DATA_MAX      256u

typedef struct {
    BOOL  in_use;
    WORD  type;
    WORD  cls;
    DWORD ttl;
    BYTE  section;
    WORD  data_len;
    WORD  preference;    /* MX preference or SRV priority */
    WORD  weight;        /* SRV weight */
    WORD  port;          /* SRV port */
    int32_t next_index;  /* linked list index, -1 for end */
    char  name[DNS_MAX_NAME_BUFFER_LENGTH];
    BYTE  data[DNS_RR_DATA_MAX]; /* raw IP4/IP6, dotted target name, or TXT */
} DNS_POOL_RECORD;

static DNS_POOL_RECORD g_record_pool[DNS_RECORD_POOL_SIZE];

/* Static resolver cache pool */
#define DNS_CACHE_POOL_SIZE 64u

typedef struct {
    BOOL  in_use;
    WORD  type;
    WORD  cls;
    DWORD ttl;
    DWORD insert_time;
    DWORD expire_time;
    WORD  data_len;
    char  name[DNS_MAX_NAME_BUFFER_LENGTH];
    BYTE  data[DNS_RR_DATA_MAX];
} DNS_CACHE_ENTRY;

static DNS_CACHE_ENTRY g_cache_pool[DNS_CACHE_POOL_SIZE];

/* ---- Scratch & state exports ---- */

WASM_EXPORT BYTE *dns_get_scratch_buf(void) {
    return g_scratch;
}

WASM_EXPORT DWORD dns_get_scratch_size(void) {
    return DNS_SCRATCH_SIZE;
}

WASM_EXPORT DWORD Dns_GetLastError(void) {
    return g_last_error;
}

WASM_EXPORT WORD Dns_NextXid(void) {
    WORD x = g_xid_counter++;
    if (g_xid_counter == 0) g_xid_counter = 1u;
    return x;
}

WASM_EXPORT void dns_reset_state(void) {
    g_last_error = ERROR_SUCCESS;
    g_xid_counter = 1u;
    g_comp_count = 0;
    dns_memzero(g_scratch, DNS_SCRATCH_SIZE);
    dns_memzero(g_record_pool, sizeof(g_record_pool));
    dns_memzero(g_cache_pool, sizeof(g_cache_pool));
    dns_memzero(g_comp_table, sizeof(g_comp_table));
}

/* ---- Byte-flip helpers (windns.h) ---- */

WASM_EXPORT WORD Dns_Htons(WORD v) {
    return (WORD)((v << 8) | (v >> 8));
}

WASM_EXPORT DWORD Dns_Htonl(DWORD v) {
    return ((v << 8) & 0x00FF0000u) |
           (v << 24) |
           ((v >> 8) & 0x0000FF00u) |
           (v >> 24);
}

/* ---- UTF-8 / UTF-16 helpers (ds/dns/dnslib/name.c) ---- */

static DNS_STATUS dns_validate_utf8_byte(BYTE ch, DWORD *trail_count) {
    DWORD prop = g_char_prop[ch];
    if (*trail_count > 0) {
        if (prop & B_UTF8_TRAIL) {
            (*trail_count)--;
            return ERROR_SUCCESS;
        }
        return ERROR_INVALID_DATA;
    }
    if (prop & B_UTF8_TRAIL) {
        return ERROR_INVALID_DATA;
    }
    if (prop & B_UTF8_FIRST_TWO) {
        if (ch < 0xC2u) {
            /* Overlong 2-byte UTF-8 sequence */
            return ERROR_INVALID_DATA;
        }
        *trail_count = 1u;
        return ERROR_SUCCESS;
    }
    if (prop & B_UTF8_FIRST_THREE) {
        if (ch >= 0xF0u) {
            /* Reject 4-byte+ sequences in NT 5.1 dnslib table */
            return ERROR_INVALID_DATA;
        }
        *trail_count = 2u;
        return ERROR_SUCCESS;
    }
    return ERROR_INVALID_DATA;
}

static BOOL dns_wide_to_utf8(const WCHAR *src, char *dst, DWORD dst_cap) {
    DWORD out = 0;
    DWORD i = 0;
    if (!src || !dst || dst_cap == 0) return FALSE;
    while (src[i] != 0) {
        WCHAR wc = src[i++];
        if (wc < 0x80u) {
            if (out + 1u >= dst_cap) return FALSE;
            dst[out++] = (char)(BYTE)wc;
        } else if (wc < 0x800u) {
            if (out + 2u >= dst_cap) return FALSE;
            dst[out++] = (char)(BYTE)(0xC0u | (wc >> 6));
            dst[out++] = (char)(BYTE)(0x80u | (wc & 0x3Fu));
        } else {
            if (out + 3u >= dst_cap) return FALSE;
            dst[out++] = (char)(BYTE)(0xE0u | (wc >> 12));
            dst[out++] = (char)(BYTE)(0x80u | ((wc >> 6) & 0x3Fu));
            dst[out++] = (char)(BYTE)(0x80u | (wc & 0x3Fu));
        }
    }
    dst[out] = 0;
    return TRUE;
}

/* ---- DnsCharPropertyTable lookup export ---- */

WASM_EXPORT DWORD Dns_GetCharProperty(BYTE ch) {
    return g_char_prop[ch];
}

/* ---- Name validation (ds/dns/dnslib/name.c: validateDnsNamePrivate) ---- */

static DNS_STATUS validate_dns_name_private(
    const char *pszName,
    DWORD dwFlag,
    DWORD *pLabelCount,
    DWORD *pResultFlag
) {
    const BYTE *pch = (const BYTE *)pszName;
    BYTE ch;
    DWORD charProp;
    DWORD labelCount = 0;
    DWORD trailCount = 0;
    int32_t labelCharCount = 0;
    int32_t labelNumberCount = 0;
    DWORD flag = 0;
    BOOL fqdn = FALSE;
    BOOL fnonRfc = FALSE;
    BOOL finvalidChar = FALSE;
    BOOL fnameNonNumeric = FALSE;
    BOOL flabelNonNumeric = FALSE;
    int32_t totalLen;

    if (!pch) {
        goto invalid_name;
    }

    for (;;) {
        ch = *pch++;
        charProp = g_char_prop[ch];
        labelCharCount++;

        if (ch >= 0x80u) {
            if (dns_validate_utf8_byte(ch, &trailCount) != ERROR_SUCCESS) {
                goto invalid_name;
            }
            fnonRfc = TRUE;
            continue;
        }

        if (trailCount != 0) {
            goto invalid_name;
        }

        if (charProp & B_RFC) {
            if (charProp & B_NUMBER) {
                labelNumberCount++;
            }
            continue;
        }

        if (ch == '.' || ch == 0) {
            labelCharCount--;
            if (labelCharCount == 0) {
                fqdn = TRUE;
                if (ch == 0) {
                    if (labelCount > 0) {
                        break;
                    }
                } else if (pch == (const BYTE *)pszName + 1 && *pch == 0) {
                    /* Root "." */
                    fnameNonNumeric = TRUE;
                    flabelNonNumeric = TRUE;
                    *pLabelCount = 0;
                    *pResultFlag = DNS_BIT_NAME_FQDN;
                    return ERROR_SUCCESS;
                }
                goto invalid_name;
            }

            if (labelCharCount > (int32_t)DNS_MAX_LABEL_LENGTH) {
                goto invalid_name;
            }

            if (labelNumberCount != labelCharCount) {
                fnameNonNumeric = TRUE;
                if (labelCount == 0) {
                    flabelNonNumeric = TRUE;
                }
            }

            labelCount++;
            if (ch == 0) {
                break;
            }
            labelCharCount = 0;
            labelNumberCount = 0;
            continue;
        }

        if (ch == '_') {
            if (labelCharCount == 1 &&
                (*pch != 0 && *pch != '.') &&
                (dwFlag & DNSVAL_ALLOW_LEADING_UNDERSCORE)) {
                continue;
            }
            fnonRfc = TRUE;
            continue;
        } else if (ch == '/') {
            if (dwFlag & DNSVAL_ALLOW_BACKSLASH) {
                continue;
            }
        } else if (ch == '*') {
            if (labelCount == 0 &&
                labelCharCount == 1 &&
                (*pch == 0 || *pch == '.') &&
                (dwFlag & DNSVAL_ALLOW_ASTERISK)) {
                continue;
            }
        }

        fnonRfc = TRUE;
        finvalidChar = TRUE;
    }

    /* Final wire length check: FQDN <= 254, non-FQDN <= 253 */
    pch--;
    totalLen = (int32_t)(pch - (const BYTE *)pszName);
    if (!fqdn) {
        totalLen++;
    }
    if (totalLen >= (int32_t)DNS_MAX_NAME_LENGTH) {
        goto invalid_name;
    }

    *pLabelCount = labelCount;
    flag = 0;
    if (fqdn) {
        flag |= DNS_BIT_NAME_FQDN;
    }
    if (!fnameNonNumeric) {
        flag |= DNS_BIT_NAME_NUMERIC;
    }
    if (!flabelNonNumeric) {
        flag |= DNS_BIT_NAME_NUMERIC_FIRST_LABEL;
    }
    *pResultFlag = flag;

    if (finvalidChar) {
        return DNS_ERROR_INVALID_NAME_CHAR;
    }
    if (fnonRfc) {
        return DNS_ERROR_NON_RFC_NAME;
    }
    return ERROR_SUCCESS;

invalid_name:
    *pLabelCount = 0;
    *pResultFlag = 0;
    return ERROR_INVALID_NAME;
}

WASM_EXPORT DNS_STATUS DnsValidateName_UTF8(const char *pszName, DWORD Format) {
    DNS_STATUS status;
    DWORD labelCount = 0;
    DWORD flag = 0;
    DWORD resultFlag = 0;

    if (!pszName) {
        return ERROR_INVALID_NAME;
    }

    switch (Format) {
    case DnsNameWildcard:
        flag = DNSVAL_ALLOW_ASTERISK;
        break;
    case DnsNameSrvRecord:
        flag = DNSVAL_ALLOW_LEADING_UNDERSCORE;
        break;
    default:
        break;
    }

    status = validate_dns_name_private(pszName, flag, &labelCount, &resultFlag);
    if (status == ERROR_INVALID_NAME) {
        return status;
    }

    switch (Format) {
    case DnsNameDomain:
        if (resultFlag & DNS_BIT_NAME_NUMERIC) {
            return DNS_ERROR_NUMERIC_NAME;
        }
        return status;

    case DnsNameDomainLabel:
        if (labelCount != 1u || (resultFlag & DNS_BIT_NAME_FQDN)) {
            return ERROR_INVALID_NAME;
        }
        return status;

    case DnsNameHostnameFull:
        if (resultFlag & DNS_BIT_NAME_NUMERIC_FIRST_LABEL) {
            return DNS_ERROR_NUMERIC_NAME;
        }
        return status;

    case DnsNameHostnameLabel:
        if (labelCount != 1u || (resultFlag & DNS_BIT_NAME_FQDN)) {
            return ERROR_INVALID_NAME;
        }
        if (resultFlag & DNS_BIT_NAME_NUMERIC_FIRST_LABEL) {
            return DNS_ERROR_NUMERIC_NAME;
        }
        return status;

    case DnsNameWildcard:
        if (pszName[0] == '*') {
            return status;
        }
        return ERROR_INVALID_NAME;

    case DnsNameSrvRecord:
        if (pszName[0] == '_') {
            return status;
        }
        return ERROR_INVALID_NAME;

    default:
        return ERROR_INVALID_PARAMETER;
    }
}

WASM_EXPORT DNS_STATUS DnsValidateName_A(const char *pszName, DWORD Format) {
    return DnsValidateName_UTF8(pszName, Format);
}

WASM_EXPORT DNS_STATUS DnsValidateName_W(const WCHAR *pwszName, DWORD Format) {
    char nameBuf[DNS_MAX_NAME_BUFFER_LENGTH + 4];
    if (!pwszName) {
        return ERROR_INVALID_NAME;
    }
    if (!dns_wide_to_utf8(pwszName, nameBuf, sizeof(nameBuf))) {
        return ERROR_INVALID_NAME;
    }
    return DnsValidateName_UTF8(nameBuf, Format);
}

/* ---- Label downcase (ds/dns/dnslib/name.c: Dns_DowncaseNameLabel) ---- */

WASM_EXPORT int32_t Dns_DowncaseNameLabel(
    char *pchResult,
    const char *pchLabel,
    DWORD cchLabel,
    DWORD dwFlag
) {
    DWORD i;
    DWORD trailCount = 0;
    DWORD property = 0;

    if (!pchResult || !pchLabel || cchLabel == 0 || cchLabel > DNS_MAX_LABEL_LENGTH) {
        return -1;
    }

    for (i = 0; i < cchLabel; i++) {
        BYTE ch = (BYTE)pchLabel[i];
        DWORD prop = g_char_prop[ch];
        pchResult[i] = (char)ch;

        if (trailCount > 0) {
            if (prop & B_UTF8_TRAIL) {
                trailCount--;
                continue;
            }
            property |= DNS_BIT_NAME_BINARY_LABEL;
        }

        if (prop & B_RFC) {
            if (prop & B_UPPER) {
                pchResult[i] = (char)(BYTE)(ch + 0x20u);
            }
            continue;
        }

        if (ch >= 0x80u) {
            if (dns_validate_utf8_byte(ch, &trailCount) != ERROR_SUCCESS) {
                return -1;
            }
            property |= DNS_BIT_NAME_MULTIBYTE;
            continue;
        }

        if (ch == '_') {
            if (i == 0) continue;
            property |= DNS_BIT_NAME_UNDERSCORE;
            continue;
        }
        if (ch == '/') {
            if (i != 0 && i != cchLabel - 1u) continue;
        }
        if (ch == '*') {
            if (i == 0 && cchLabel == 1u) continue;
        }

        property |= DNS_BIT_NAME_BINARY_LABEL;
    }

    if (trailCount != 0) {
        return -1;
    }
    if ((property & DNS_BIT_NAME_BINARY_LABEL) && dwFlag != DNS_ALLOW_ALL_NAMES) {
        return -1;
    }
    if ((property & DNS_BIT_NAME_MULTIBYTE) &&
        dwFlag != DNS_ALLOW_MULTIBYTE_NAMES &&
        dwFlag != DNS_ALLOW_ALL_NAMES) {
        return -1;
    }
    if ((property & DNS_BIT_NAME_UNDERSCORE) && dwFlag == DNS_ALLOW_RFC_NAMES_ONLY) {
        return -1;
    }

    pchResult[cchLabel] = 0;
    return (int32_t)cchLabel;
}

/* ---- Name comparison (ds/dns/dnslib/name.c: Dns_NameCompare_*) ---- */

WASM_EXPORT BOOL DnsNameCompare_A(const char *pName1, const char *pName2) {
    DWORD len1, len2, cmpLen, i;
    if (pName1 == pName2) return TRUE;
    if (!pName1 || !pName2) return FALSE;

    len1 = dns_strlen(pName1);
    len2 = dns_strlen(pName2);

    if (len1 != len2) {
        if (len2 == len1 + 1u) {
            if (pName2[len1] != '.') return FALSE;
            cmpLen = len1;
        } else if (len1 == len2 + 1u) {
            if (pName1[len2] != '.') return FALSE;
            cmpLen = len2;
        } else {
            return FALSE;
        }
    } else {
        cmpLen = len1;
    }

    for (i = 0; i < cmpLen; i++) {
        if (dns_tolower_ascii((BYTE)pName1[i]) != dns_tolower_ascii((BYTE)pName2[i])) {
            return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT BOOL DnsNameCompare_UTF8(const char *pName1, const char *pName2) {
    return DnsNameCompare_A(pName1, pName2);
}

WASM_EXPORT BOOL DnsNameCompare_W(const WCHAR *pName1, const WCHAR *pName2) {
    DWORD len1, len2, cmpLen, i;
    if (pName1 == pName2) return TRUE;
    if (!pName1 || !pName2) return FALSE;

    len1 = dns_wcslen(pName1);
    len2 = dns_wcslen(pName2);

    if (len1 != len2) {
        if (len2 == len1 + 1u) {
            if (pName2[len1] != (WCHAR)'.') return FALSE;
            cmpLen = len1;
        } else if (len1 == len2 + 1u) {
            if (pName1[len2] != (WCHAR)'.') return FALSE;
            cmpLen = len2;
        } else {
            return FALSE;
        }
    } else {
        cmpLen = len1;
    }

    for (i = 0; i < cmpLen; i++) {
        WCHAR c1 = pName1[i];
        WCHAR c2 = pName2[i];
        if (c1 >= 'A' && c1 <= 'Z') c1 = (WCHAR)(c1 + 0x20u);
        if (c2 >= 'A' && c2 <= 'Z') c2 = (WCHAR)(c2 + 0x20u);
        if (c1 != c2) return FALSE;
    }
    return TRUE;
}

/* ---- Compression table helpers for packet writing ---- */

WASM_EXPORT void Dns_CompTableReset(void) {
    g_comp_count = 0;
}

static void comp_table_record(const char *suffix, DWORD offset) {
    DWORD len;
    if (!suffix || suffix[0] == 0 || suffix[0] == '.') return;
    if (offset > DNS_COMPRESSION_OFFSET_MASK) return;
    if (g_comp_count >= DNS_COMP_MAX_ENTRIES) return;
    len = dns_strlen(suffix);
    if (len >= DNS_MAX_NAME_BUFFER_LENGTH) return;
    g_comp_table[g_comp_count].offset = (WORD)offset;
    dns_memcpy(g_comp_table[g_comp_count].name, suffix, len + 1u);
    g_comp_count++;
}

static BOOL comp_table_find(const char *suffix, WORD *out_offset) {
    DWORD i;
    for (i = 0; i < g_comp_count; i++) {
        if (DnsNameCompare_A(g_comp_table[i].name, suffix)) {
            *out_offset = g_comp_table[i].offset;
            return TRUE;
        }
    }
    return FALSE;
}

/* ---- Wire name encode (ds/dns/dnslib/packet.c: Dns_WriteDottedNameToPacket) ---- */

WASM_EXPORT DWORD Dns_WriteDottedNameToPacket(
    BYTE *pktBuf,
    DWORD pktCap,
    DWORD curOff,
    const char *pszName,
    const char *pszDomain,
    WORD wDomainOffset
) {
    DWORD pos = curOff;
    DWORD labelStart;
    BYTE countLabel = 0;
    DWORD countName = 0;
    const char *p = pszName;

    if (!pktBuf || pos >= pktCap) {
        g_last_error = ERROR_MORE_DATA;
        return 0;
    }

    if (!p || p[0] == 0) {
        pktBuf[pos++] = 0;
        return pos;
    }

    /* Special case "." root name */
    if (p[0] == '.') {
        if (p[1] != 0) {
            g_last_error = ERROR_INVALID_NAME;
            return 0;
        }
        pktBuf[pos++] = 0;
        return pos;
    }

    /* Check if full name equals domain suffix */
    if (pszDomain && p == pszDomain && wDomainOffset <= DNS_COMPRESSION_OFFSET_MASK) {
        if (pos + 2u > pktCap) {
            g_last_error = ERROR_MORE_DATA;
            return 0;
        }
        dns_write_be16(&pktBuf[pos], (WORD)(0xC000u | wDomainOffset));
        return pos + 2u;
    }

    labelStart = pos++;
    while (*p != 0) {
        BYTE ch = (BYTE)*p++;
        if (pos >= pktCap) {
            g_last_error = ERROR_MORE_DATA;
            return 0;
        }

        if (ch != '.') {
            if (countLabel >= DNS_MAX_LABEL_LENGTH || countName >= DNS_MAX_NAME_LENGTH) {
                g_last_error = ERROR_INVALID_NAME;
                return 0;
            }
            pktBuf[pos++] = ch;
            countLabel++;
            countName++;
            continue;
        }

        if (countLabel == 0 || countLabel > DNS_MAX_LABEL_LENGTH || countName >= DNS_MAX_NAME_LENGTH) {
            g_last_error = ERROR_INVALID_NAME;
            return 0;
        }
        pktBuf[labelStart] = countLabel;
        countLabel = 0;
        countName++;

        if (pszDomain && p == pszDomain && wDomainOffset <= DNS_COMPRESSION_OFFSET_MASK) {
            if (pos + 2u > pktCap) {
                g_last_error = ERROR_MORE_DATA;
                return 0;
            }
            dns_write_be16(&pktBuf[pos], (WORD)(0xC000u | wDomainOffset));
            return pos + 2u;
        }

        labelStart = pos++;
    }

    if (countLabel > 0) {
        if (countLabel > DNS_MAX_LABEL_LENGTH || countName >= DNS_MAX_NAME_LENGTH) {
            g_last_error = ERROR_INVALID_NAME;
            return 0;
        }
        pktBuf[labelStart] = countLabel;
        if (pos >= pktCap) {
            g_last_error = ERROR_MORE_DATA;
            return 0;
        }
        pktBuf[pos++] = 0;
    } else {
        /* Trailing dot already placed labelStart at the terminator slot */
        pktBuf[labelStart] = 0;
    }
    return pos;
}

/* Encode name using global suffix compression table (RFC 1035 section 4.1.4) */
WASM_EXPORT DWORD Dns_WriteNameCompressed(
    BYTE *pktBuf,
    DWORD pktCap,
    DWORD curOff,
    const char *pszName
) {
    DWORD pos = curOff;
    const char *p = pszName;
    DWORD totalWire = 0;

    if (!pktBuf || pos >= pktCap) {
        g_last_error = ERROR_MORE_DATA;
        return 0;
    }
    if (!p || p[0] == 0 || (p[0] == '.' && p[1] == 0)) {
        pktBuf[pos++] = 0;
        return pos;
    }

    while (*p != 0) {
        WORD compOff = 0;
        DWORD labelLen = 0;
        if (comp_table_find(p, &compOff)) {
            if (pos + 2u > pktCap) {
                g_last_error = ERROR_MORE_DATA;
                return 0;
            }
            dns_write_be16(&pktBuf[pos], (WORD)(0xC000u | compOff));
            return pos + 2u;
        }

        while (p[labelLen] != 0 && p[labelLen] != '.') {
            labelLen++;
        }
        if (labelLen == 0 || labelLen > DNS_MAX_LABEL_LENGTH) {
            g_last_error = ERROR_INVALID_NAME;
            return 0;
        }
        if (totalWire + labelLen + 1u >= DNS_MAX_NAME_LENGTH) {
            g_last_error = ERROR_INVALID_NAME;
            return 0;
        }
        if (pos + 1u + labelLen >= pktCap) {
            g_last_error = ERROR_MORE_DATA;
            return 0;
        }

        comp_table_record(p, pos);
        pktBuf[pos++] = (BYTE)labelLen;
        dns_memcpy(&pktBuf[pos], p, labelLen);
        pos += labelLen;
        totalWire += labelLen + 1u;

        p += labelLen;
        if (*p == '.') {
            p++;
        }
    }

    if (pos >= pktCap) {
        g_last_error = ERROR_MORE_DATA;
        return 0;
    }
    pktBuf[pos++] = 0;
    return pos;
}

/* ---- Wire name skip (ds/dns/dnslib/packet.c: Dns_SkipPacketName) ---- */

WASM_EXPORT DWORD Dns_SkipPacketName(
    const BYTE *pktBuf,
    DWORD pktLen,
    DWORD nameOff
) {
    DWORD pos = nameOff;
    if (!pktBuf || pos >= pktLen) {
        return 0;
    }
    while (pos < pktLen) {
        BYTE c = pktBuf[pos++];
        BYTE flag = (BYTE)(c & DNS_COMPRESSION_MASK);
        if (c == 0) {
            return pos;
        }
        if (flag == 0xC0u) {
            if (pos >= pktLen) {
                return 0;
            }
            return pos + 1u;
        }
        if (flag != 0) {
            /* Invalid reserved label type 0x40 or 0x80 */
            return 0;
        }
        if (pos + c > pktLen) {
            return 0;
        }
        pos += c;
    }
    return 0;
}

/* ---- Wire name decode with compression & loop detection (ds/dns/dnslib/packet.c) ---- */

WASM_EXPORT DWORD Dns_ReadPacketName(
    const BYTE *pktBuf,
    DWORD pktLen,
    DWORD nameOff,
    char *outName,
    DWORD outCap,
    WORD *outNameLen
) {
    DWORD pos = nameOff;
    DWORD outPos = 0;
    DWORD retPos = 0;
    DWORD hops = 0;
    DWORD visited[16];
    DWORD visitedCount = 0;

    if (!pktBuf || !outName || outCap == 0 || nameOff >= pktLen) {
        g_last_error = DNS_ERROR_BAD_PACKET;
        return 0;
    }

    while (pos < pktLen) {
        BYTE cch = pktBuf[pos++];
        BYTE cflag = (BYTE)(cch & DNS_COMPRESSION_MASK);

        if (cch == 0) {
            if (outPos == 0) {
                if (outPos + 1u >= outCap) {
                    g_last_error = ERROR_INSUFFICIENT_BUFFER;
                    return 0;
                }
                outName[outPos++] = '.';
            } else {
                outPos--; /* Strip trailing dot */
            }
            outName[outPos] = 0;
            if (outNameLen) {
                *outNameLen = (WORD)outPos;
            }
            return (retPos != 0) ? retPos : pos;
        }

        if (cflag == 0) {
            if (pos + cch > pktLen) {
                g_last_error = DNS_ERROR_BAD_PACKET;
                return 0;
            }
            if (outPos + cch + 1u >= outCap || outPos + cch >= DNS_MAX_NAME_LENGTH) {
                g_last_error = DNS_ERROR_BAD_PACKET;
                return 0;
            }
            dns_memcpy(&outName[outPos], &pktBuf[pos], cch);
            outPos += cch;
            outName[outPos++] = '.';
            pos += cch;
            continue;
        }

        if (cflag == 0xC0u) {
            DWORD ptrOff;
            DWORD ptrLoc = pos - 1u;
            DWORD j;

            if (pos >= pktLen) {
                g_last_error = DNS_ERROR_BAD_PACKET;
                return 0;
            }
            ptrOff = (((DWORD)(cch & 0x3Fu)) << 8) | (DWORD)pktBuf[pos];
            if (retPos == 0) {
                retPos = pos + 1u;
            }
            if (ptrOff >= pktLen || ptrOff == ptrLoc) {
                g_last_error = DNS_ERROR_BAD_PACKET;
                return 0;
            }
            for (j = 0; j < visitedCount; j++) {
                if (visited[j] == ptrOff) {
                    g_last_error = DNS_ERROR_BAD_PACKET;
                    return 0;
                }
            }
            if (visitedCount < 16u) {
                visited[visitedCount++] = ptrOff;
            }
            hops++;
            if (hops > DNS_MAX_COMPRESSION_HOPS) {
                g_last_error = DNS_ERROR_BAD_PACKET;
                return 0;
            }
            pos = ptrOff;
            continue;
        }

        /* Invalid label flag (0x40 or 0x80) */
        g_last_error = DNS_ERROR_BAD_PACKET;
        return 0;
    }

    g_last_error = DNS_ERROR_BAD_PACKET;
    return 0;
}

/* ---- DNS header marshal / parse (public/sdk/inc/windns.h) ---- */

WASM_EXPORT DWORD Dns_WriteHeader(
    BYTE *pktBuf,
    DWORD pktCap,
    WORD xid,
    WORD flags,
    WORD qdcount,
    WORD ancount,
    WORD nscount,
    WORD arcount
) {
    if (!pktBuf || pktCap < DNS_HEADER_SIZE) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0;
    }
    dns_write_be16(&pktBuf[0], xid);
    dns_write_be16(&pktBuf[2], flags);
    dns_write_be16(&pktBuf[4], qdcount);
    dns_write_be16(&pktBuf[6], ancount);
    dns_write_be16(&pktBuf[8], nscount);
    dns_write_be16(&pktBuf[10], arcount);
    return DNS_HEADER_SIZE;
}

WASM_EXPORT BOOL Dns_ParseHeader(
    const BYTE *pktBuf,
    DWORD pktLen,
    WORD *outFields
) {
    /* outFields[6]: xid, flags, qdcount, ancount, nscount, arcount */
    if (!pktBuf || !outFields || pktLen < DNS_HEADER_SIZE) {
        g_last_error = DNS_ERROR_BAD_PACKET;
        return FALSE;
    }
    outFields[0] = dns_read_be16(&pktBuf[0]);
    outFields[1] = dns_read_be16(&pktBuf[2]);
    outFields[2] = dns_read_be16(&pktBuf[4]);
    outFields[3] = dns_read_be16(&pktBuf[6]);
    outFields[4] = dns_read_be16(&pktBuf[8]);
    outFields[5] = dns_read_be16(&pktBuf[10]);
    return TRUE;
}

/* Build flags WORD from fields (RFC 1035 / windns.h DNS_HEADER) */
WASM_EXPORT WORD Dns_MakeFlags(
    BYTE qr,
    BYTE opcode,
    BYTE aa,
    BYTE tc,
    BYTE rd,
    BYTE ra,
    BYTE rcode
) {
    WORD f = 0;
    f |= (WORD)((qr & 1u) << 15);
    f |= (WORD)((opcode & 0x0Fu) << 11);
    f |= (WORD)((aa & 1u) << 10);
    f |= (WORD)((tc & 1u) << 9);
    f |= (WORD)((rd & 1u) << 8);
    f |= (WORD)((ra & 1u) << 7);
    f |= (WORD)(rcode & 0x0Fu);
    return f;
}

WASM_EXPORT BYTE Dns_HeaderGetRcode(WORD flags) {
    return (BYTE)(flags & 0x0Fu);
}

WASM_EXPORT BYTE Dns_HeaderIsResponse(WORD flags) {
    return (BYTE)((flags >> 15) & 1u);
}

WASM_EXPORT BYTE Dns_HeaderIsTruncated(WORD flags) {
    return (BYTE)((flags >> 9) & 1u);
}

/* ---- DnsWriteQuestionToBuffer_UTF8 / _W (windns.h / dnslib/packet.c) ---- */

WASM_EXPORT BOOL DnsWriteQuestionToBuffer_UTF8(
    BYTE *pDnsBuffer,
    DWORD *pdwBufferSize,
    const char *pszName,
    WORD wType,
    WORD Xid,
    BOOL fRecursionDesired
) {
    DWORD cap;
    DWORD pos;
    WORD flags;

    if (!pDnsBuffer || !pdwBufferSize || !pszName) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    cap = *pdwBufferSize;
    if (cap < DNS_HEADER_SIZE + 6u) {
        *pdwBufferSize = DNS_RFC_MAX_UDP_PACKET_LENGTH;
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }

    Dns_CompTableReset();
    flags = Dns_MakeFlags(0, (BYTE)DNS_OPCODE_QUERY, 0, 0, fRecursionDesired ? 1u : 0u, 0, 0);
    pos = Dns_WriteHeader(pDnsBuffer, cap, Xid, flags, 1u, 0, 0, 0);
    if (pos == 0) {
        return FALSE;
    }

    pos = Dns_WriteNameCompressed(pDnsBuffer, cap, pos, pszName);
    if (pos == 0 || pos + 4u > cap) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }

    dns_write_be16(&pDnsBuffer[pos], wType);
    dns_write_be16(&pDnsBuffer[pos + 2u], (WORD)DNS_CLASS_INTERNET);
    pos += 4u;

    *pdwBufferSize = pos;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL DnsWriteQuestionToBuffer_W(
    BYTE *pDnsBuffer,
    DWORD *pdwBufferSize,
    const WCHAR *pwszName,
    WORD wType,
    WORD Xid,
    BOOL fRecursionDesired
) {
    char nameBuf[DNS_MAX_NAME_BUFFER_LENGTH + 4];
    if (!pwszName) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!dns_wide_to_utf8(pwszName, nameBuf, sizeof(nameBuf))) {
        g_last_error = ERROR_INVALID_NAME;
        return FALSE;
    }
    return DnsWriteQuestionToBuffer_UTF8(pDnsBuffer, pdwBufferSize, nameBuf, wType, Xid, fRecursionDesired);
}

/* ---- Resource record wire writers (ds/dns/dnslib/rrwrite.c) ---- */

static DWORD rr_write_begin(
    BYTE *pktBuf,
    DWORD pktCap,
    DWORD curOff,
    const char *owner,
    WORD rrType,
    WORD rrClass,
    DWORD ttl,
    DWORD *rdlenOff
) {
    DWORD pos = Dns_WriteNameCompressed(pktBuf, pktCap, curOff, owner);
    if (pos == 0 || pos + 10u > pktCap) {
        g_last_error = ERROR_MORE_DATA;
        return 0;
    }
    dns_write_be16(&pktBuf[pos], rrType);
    dns_write_be16(&pktBuf[pos + 2u], rrClass);
    dns_write_be32(&pktBuf[pos + 4u], ttl);
    *rdlenOff = pos + 8u;
    dns_write_be16(&pktBuf[pos + 8u], 0);
    return pos + 10u;
}

WASM_EXPORT DWORD Dns_WriteRecordA(
    BYTE *pktBuf,
    DWORD pktCap,
    DWORD curOff,
    const char *owner,
    DWORD ttl,
    const BYTE *ip4
) {
    DWORD rdlenOff = 0;
    DWORD pos;
    if (!pktBuf || !owner || !ip4) return 0;
    pos = rr_write_begin(pktBuf, pktCap, curOff, owner, DNS_TYPE_A, DNS_CLASS_INTERNET, ttl, &rdlenOff);
    if (pos == 0 || pos + 4u > pktCap) return 0;
    dns_memcpy(&pktBuf[pos], ip4, 4u);
    dns_write_be16(&pktBuf[rdlenOff], 4u);
    return pos + 4u;
}

WASM_EXPORT DWORD Dns_WriteRecordAAAA(
    BYTE *pktBuf,
    DWORD pktCap,
    DWORD curOff,
    const char *owner,
    DWORD ttl,
    const BYTE *ip6
) {
    DWORD rdlenOff = 0;
    DWORD pos;
    if (!pktBuf || !owner || !ip6) return 0;
    pos = rr_write_begin(pktBuf, pktCap, curOff, owner, DNS_TYPE_AAAA, DNS_CLASS_INTERNET, ttl, &rdlenOff);
    if (pos == 0 || pos + 16u > pktCap) return 0;
    dns_memcpy(&pktBuf[pos], ip6, 16u);
    dns_write_be16(&pktBuf[rdlenOff], 16u);
    return pos + 16u;
}

WASM_EXPORT DWORD Dns_WriteRecordNameType(
    BYTE *pktBuf,
    DWORD pktCap,
    DWORD curOff,
    const char *owner,
    WORD rrType,
    DWORD ttl,
    const char *target
) {
    DWORD rdlenOff = 0;
    DWORD rdataStart, pos;
    if (!pktBuf || !owner || !target) return 0;
    if (rrType != DNS_TYPE_CNAME && rrType != DNS_TYPE_NS && rrType != DNS_TYPE_PTR) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0;
    }
    rdataStart = rr_write_begin(pktBuf, pktCap, curOff, owner, rrType, DNS_CLASS_INTERNET, ttl, &rdlenOff);
    if (rdataStart == 0) return 0;
    pos = Dns_WriteNameCompressed(pktBuf, pktCap, rdataStart, target);
    if (pos == 0) return 0;
    dns_write_be16(&pktBuf[rdlenOff], (WORD)(pos - rdataStart));
    return pos;
}

WASM_EXPORT DWORD Dns_WriteRecordMX(
    BYTE *pktBuf,
    DWORD pktCap,
    DWORD curOff,
    const char *owner,
    DWORD ttl,
    WORD preference,
    const char *exchange
) {
    DWORD rdlenOff = 0;
    DWORD rdataStart, pos;
    if (!pktBuf || !owner || !exchange) return 0;
    rdataStart = rr_write_begin(pktBuf, pktCap, curOff, owner, DNS_TYPE_MX, DNS_CLASS_INTERNET, ttl, &rdlenOff);
    if (rdataStart == 0 || rdataStart + 2u > pktCap) return 0;
    dns_write_be16(&pktBuf[rdataStart], preference);
    pos = Dns_WriteNameCompressed(pktBuf, pktCap, rdataStart + 2u, exchange);
    if (pos == 0) return 0;
    dns_write_be16(&pktBuf[rdlenOff], (WORD)(pos - rdataStart));
    return pos;
}

WASM_EXPORT DWORD Dns_WriteRecordTXT(
    BYTE *pktBuf,
    DWORD pktCap,
    DWORD curOff,
    const char *owner,
    DWORD ttl,
    const char *text,
    DWORD textLen
) {
    DWORD rdlenOff = 0;
    DWORD rdataStart, pos;
    if (!pktBuf || !owner || (!text && textLen > 0) || textLen > DNS_MAX_TEXT_STRING_LENGTH) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0;
    }
    rdataStart = rr_write_begin(pktBuf, pktCap, curOff, owner, DNS_TYPE_TEXT, DNS_CLASS_INTERNET, ttl, &rdlenOff);
    if (rdataStart == 0 || rdataStart + 1u + textLen > pktCap) return 0;
    pos = rdataStart;
    pktBuf[pos++] = (BYTE)textLen;
    if (textLen > 0) {
        dns_memcpy(&pktBuf[pos], text, textLen);
        pos += textLen;
    }
    dns_write_be16(&pktBuf[rdlenOff], (WORD)(pos - rdataStart));
    return pos;
}

WASM_EXPORT DWORD Dns_WriteRecordSRV(
    BYTE *pktBuf,
    DWORD pktCap,
    DWORD curOff,
    const char *owner,
    DWORD ttl,
    WORD priority,
    WORD weight,
    WORD port,
    const char *target
) {
    DWORD rdlenOff = 0;
    DWORD rdataStart, pos;
    if (!pktBuf || !owner || !target) return 0;
    rdataStart = rr_write_begin(pktBuf, pktCap, curOff, owner, DNS_TYPE_SRV, DNS_CLASS_INTERNET, ttl, &rdlenOff);
    if (rdataStart == 0 || rdataStart + 6u > pktCap) return 0;
    dns_write_be16(&pktBuf[rdataStart], priority);
    dns_write_be16(&pktBuf[rdataStart + 2u], weight);
    dns_write_be16(&pktBuf[rdataStart + 4u], port);
    pos = Dns_WriteNameCompressed(pktBuf, pktCap, rdataStart + 6u, target);
    if (pos == 0) return 0;
    dns_write_be16(&pktBuf[rdlenOff], (WORD)(pos - rdataStart));
    return pos;
}

/* ---- Record pool helpers (ds/dns/dnslib/rrlist.c, rrread.c, rrcomp.c) ---- */

static int32_t pool_alloc_record(void) {
    DWORD i;
    for (i = 0; i < DNS_RECORD_POOL_SIZE; i++) {
        if (!g_record_pool[i].in_use) {
            dns_memzero(&g_record_pool[i], sizeof(DNS_POOL_RECORD));
            g_record_pool[i].in_use = TRUE;
            g_record_pool[i].next_index = -1;
            return (int32_t)i;
        }
    }
    return -1;
}

WASM_EXPORT void DnsRecordListFree(int32_t headIdx) {
    int32_t cur = headIdx;
    DWORD guard = 0;
    while (cur >= 0 && cur < (int32_t)DNS_RECORD_POOL_SIZE && guard < DNS_RECORD_POOL_SIZE) {
        int32_t nxt = g_record_pool[cur].next_index;
        g_record_pool[cur].in_use = FALSE;
        g_record_pool[cur].next_index = -1;
        cur = nxt;
        guard++;
    }
}

WASM_EXPORT DWORD Dns_RecordPoolCount(void) {
    DWORD i, count = 0;
    for (i = 0; i < DNS_RECORD_POOL_SIZE; i++) {
        if (g_record_pool[i].in_use) count++;
    }
    return count;
}

WASM_EXPORT WORD Dns_RecordGetType(int32_t idx) {
    if (idx < 0 || idx >= (int32_t)DNS_RECORD_POOL_SIZE || !g_record_pool[idx].in_use) return 0;
    return g_record_pool[idx].type;
}

WASM_EXPORT DWORD Dns_RecordGetTtl(int32_t idx) {
    if (idx < 0 || idx >= (int32_t)DNS_RECORD_POOL_SIZE || !g_record_pool[idx].in_use) return 0;
    return g_record_pool[idx].ttl;
}

WASM_EXPORT BYTE Dns_RecordGetSection(int32_t idx) {
    if (idx < 0 || idx >= (int32_t)DNS_RECORD_POOL_SIZE || !g_record_pool[idx].in_use) return 0;
    return g_record_pool[idx].section;
}

WASM_EXPORT WORD Dns_RecordGetDataLen(int32_t idx) {
    if (idx < 0 || idx >= (int32_t)DNS_RECORD_POOL_SIZE || !g_record_pool[idx].in_use) return 0;
    return g_record_pool[idx].data_len;
}

WASM_EXPORT WORD Dns_RecordGetPref(int32_t idx) {
    if (idx < 0 || idx >= (int32_t)DNS_RECORD_POOL_SIZE || !g_record_pool[idx].in_use) return 0;
    return g_record_pool[idx].preference;
}

WASM_EXPORT WORD Dns_RecordGetWeight(int32_t idx) {
    if (idx < 0 || idx >= (int32_t)DNS_RECORD_POOL_SIZE || !g_record_pool[idx].in_use) return 0;
    return g_record_pool[idx].weight;
}

WASM_EXPORT WORD Dns_RecordGetPort(int32_t idx) {
    if (idx < 0 || idx >= (int32_t)DNS_RECORD_POOL_SIZE || !g_record_pool[idx].in_use) return 0;
    return g_record_pool[idx].port;
}

WASM_EXPORT int32_t Dns_RecordGetNext(int32_t idx) {
    if (idx < 0 || idx >= (int32_t)DNS_RECORD_POOL_SIZE || !g_record_pool[idx].in_use) return -1;
    return g_record_pool[idx].next_index;
}

WASM_EXPORT const char *Dns_RecordGetName(int32_t idx) {
    if (idx < 0 || idx >= (int32_t)DNS_RECORD_POOL_SIZE || !g_record_pool[idx].in_use) return NULL;
    return g_record_pool[idx].name;
}

WASM_EXPORT const BYTE *Dns_RecordGetData(int32_t idx) {
    if (idx < 0 || idx >= (int32_t)DNS_RECORD_POOL_SIZE || !g_record_pool[idx].in_use) return NULL;
    return g_record_pool[idx].data;
}

WASM_EXPORT BOOL DnsRecordCompare(int32_t idx1, int32_t idx2) {
    const DNS_POOL_RECORD *r1, *r2;
    if (idx1 < 0 || idx1 >= (int32_t)DNS_RECORD_POOL_SIZE ||
        idx2 < 0 || idx2 >= (int32_t)DNS_RECORD_POOL_SIZE) {
        return FALSE;
    }
    r1 = &g_record_pool[idx1];
    r2 = &g_record_pool[idx2];
    if (!r1->in_use || !r2->in_use) return FALSE;
    if (r1->type != r2->type || r1->cls != r2->cls) return FALSE;
    if (!DnsNameCompare_A(r1->name, r2->name)) return FALSE;

    switch (r1->type) {
    case DNS_TYPE_A:
    case DNS_TYPE_AAAA:
        if (r1->data_len != r2->data_len) return FALSE;
        return dns_memcmp(r1->data, r2->data, r1->data_len) == 0;
    case DNS_TYPE_NS:
    case DNS_TYPE_CNAME:
    case DNS_TYPE_PTR:
        return DnsNameCompare_A((const char *)r1->data, (const char *)r2->data);
    case DNS_TYPE_MX:
        if (r1->preference != r2->preference) return FALSE;
        return DnsNameCompare_A((const char *)r1->data, (const char *)r2->data);
    case DNS_TYPE_SRV:
        if (r1->preference != r2->preference ||
            r1->weight != r2->weight ||
            r1->port != r2->port) {
            return FALSE;
        }
        return DnsNameCompare_A((const char *)r1->data, (const char *)r2->data);
    default:
        if (r1->data_len != r2->data_len) return FALSE;
        return dns_memcmp(r1->data, r2->data, r1->data_len) == 0;
    }
}

/* ---- Message parser (ds/dns/dnslib/rrread.c, packet.c) ---- */

static BOOL parse_one_rr_data(
    const BYTE *pktBuf,
    DWORD pktLen,
    DWORD rdataOff,
    WORD rdlen,
    DNS_POOL_RECORD *rec
) {
    DWORD rdataEnd = rdataOff + rdlen;
    WORD nameLen = 0;

    if (rdataEnd > pktLen) {
        return FALSE;
    }

    switch (rec->type) {
    case DNS_TYPE_A:
        if (rdlen != 4u) return FALSE;
        dns_memcpy(rec->data, &pktBuf[rdataOff], 4u);
        rec->data_len = 4u;
        return TRUE;

    case DNS_TYPE_AAAA:
        if (rdlen != 16u) return FALSE;
        dns_memcpy(rec->data, &pktBuf[rdataOff], 16u);
        rec->data_len = 16u;
        return TRUE;

    case DNS_TYPE_NS:
    case DNS_TYPE_CNAME:
    case DNS_TYPE_PTR: {
        DWORD after = Dns_ReadPacketName(pktBuf, rdataEnd, rdataOff,
                                         (char *)rec->data, DNS_RR_DATA_MAX, &nameLen);
        if (after == 0) {
            /* Allow compression pointer referring earlier in the full packet */
            after = Dns_ReadPacketName(pktBuf, pktLen, rdataOff,
                                       (char *)rec->data, DNS_RR_DATA_MAX, &nameLen);
            if (after == 0) return FALSE;
        }
        rec->data_len = nameLen;
        return TRUE;
    }

    case DNS_TYPE_MX: {
        DWORD after;
        if (rdlen < 3u) return FALSE;
        rec->preference = dns_read_be16(&pktBuf[rdataOff]);
        after = Dns_ReadPacketName(pktBuf, pktLen, rdataOff + 2u,
                                   (char *)rec->data, DNS_RR_DATA_MAX, &nameLen);
        if (after == 0) return FALSE;
        rec->data_len = nameLen;
        return TRUE;
    }

    case DNS_TYPE_SRV: {
        DWORD after;
        if (rdlen < 7u) return FALSE;
        rec->preference = dns_read_be16(&pktBuf[rdataOff]);
        rec->weight = dns_read_be16(&pktBuf[rdataOff + 2u]);
        rec->port = dns_read_be16(&pktBuf[rdataOff + 4u]);
        after = Dns_ReadPacketName(pktBuf, pktLen, rdataOff + 6u,
                                   (char *)rec->data, DNS_RR_DATA_MAX, &nameLen);
        if (after == 0) return FALSE;
        rec->data_len = nameLen;
        return TRUE;
    }

    case DNS_TYPE_TEXT: {
        DWORD p = rdataOff;
        DWORD out = 0;
        while (p < rdataEnd) {
            BYTE slen = pktBuf[p++];
            if (p + slen > rdataEnd) return FALSE;
            if (out + slen >= DNS_RR_DATA_MAX) return FALSE;
            dns_memcpy(&rec->data[out], &pktBuf[p], slen);
            out += slen;
            p += slen;
        }
        rec->data[out] = 0;
        rec->data_len = (WORD)out;
        return TRUE;
    }

    default: {
        WORD copyLen = (rdlen < DNS_RR_DATA_MAX) ? rdlen : (WORD)DNS_RR_DATA_MAX;
        dns_memcpy(rec->data, &pktBuf[rdataOff], copyLen);
        rec->data_len = copyLen;
        return TRUE;
    }
    }
}

WASM_EXPORT DNS_STATUS DnsExtractRecordsFromMessage_UTF8(
    const BYTE *pktBuf,
    DWORD pktLen,
    int32_t *outHeadIdx
) {
    WORD hdr[6];
    DWORD pos;
    DWORD i;
    DWORD totalRRs;
    DWORD anEnd, nsEnd;
    int32_t head = -1;
    int32_t tail = -1;

    if (!pktBuf || !outHeadIdx) {
        return ERROR_INVALID_PARAMETER;
    }
    *outHeadIdx = -1;

    if (!Dns_ParseHeader(pktBuf, pktLen, hdr)) {
        return DNS_ERROR_BAD_PACKET;
    }

    pos = DNS_HEADER_SIZE;
    /* Skip question section */
    for (i = 0; i < hdr[2]; i++) {
        pos = Dns_SkipPacketName(pktBuf, pktLen, pos);
        if (pos == 0 || pos + 4u > pktLen) {
            return DNS_ERROR_BAD_PACKET;
        }
        pos += 4u;
    }

    anEnd = hdr[3];
    nsEnd = anEnd + hdr[4];
    totalRRs = nsEnd + hdr[5];

    for (i = 0; i < totalRRs; i++) {
        char owner[DNS_MAX_NAME_BUFFER_LENGTH];
        WORD ownerLen = 0;
        WORD rrType, rrClass, rdlen;
        DWORD ttl, nextPos;
        int32_t idx;
        DNS_POOL_RECORD *rec;

        pos = Dns_ReadPacketName(pktBuf, pktLen, pos, owner, sizeof(owner), &ownerLen);
        if (pos == 0 || pos + 10u > pktLen) {
            DnsRecordListFree(head);
            return DNS_ERROR_BAD_PACKET;
        }
        rrType = dns_read_be16(&pktBuf[pos]);
        rrClass = dns_read_be16(&pktBuf[pos + 2u]);
        ttl = dns_read_be32(&pktBuf[pos + 4u]);
        rdlen = dns_read_be16(&pktBuf[pos + 8u]);
        pos += 10u;

        nextPos = pos + rdlen;
        if (nextPos > pktLen) {
            DnsRecordListFree(head);
            return DNS_ERROR_BAD_PACKET;
        }

        idx = pool_alloc_record();
        if (idx < 0) {
            DnsRecordListFree(head);
            return ERROR_OUTOFMEMORY;
        }
        rec = &g_record_pool[idx];
        rec->type = rrType;
        rec->cls = rrClass;
        rec->ttl = ttl;
        if (i < anEnd) {
            rec->section = (BYTE)DNS_SECTION_ANSWER;
        } else if (i < nsEnd) {
            rec->section = (BYTE)DNS_SECTION_AUTHORITY;
        } else {
            rec->section = (BYTE)DNS_SECTION_ADDITIONAL;
        }
        dns_memcpy(rec->name, owner, ownerLen + 1u);

        if (!parse_one_rr_data(pktBuf, pktLen, pos, rdlen, rec)) {
            rec->in_use = FALSE;
            DnsRecordListFree(head);
            return DNS_ERROR_BAD_PACKET;
        }

        if (head < 0) {
            head = idx;
            tail = idx;
        } else {
            g_record_pool[tail].next_index = idx;
            tail = idx;
        }
        pos = nextPos;
    }

    *outHeadIdx = head;
    if (head < 0) {
        return DNS_INFO_NO_RECORDS;
    }
    return ERROR_SUCCESS;
}

/* ---- Resolver cache pool with TTL expiry (dnsapi.dll) ---- */

WASM_EXPORT DWORD Dns_CachePurgeExpired(DWORD nowSec) {
    DWORD i, purged = 0;
    for (i = 0; i < DNS_CACHE_POOL_SIZE; i++) {
        if (!g_cache_pool[i].in_use) continue;
        if (g_cache_pool[i].ttl == 0 ||
            (int32_t)(nowSec - g_cache_pool[i].expire_time) >= 0) {
            g_cache_pool[i].in_use = FALSE;
            purged++;
        }
    }
    return purged;
}

WASM_EXPORT DNS_STATUS Dns_CacheAdd(
    const char *name,
    WORD rrType,
    WORD rrClass,
    DWORD ttl,
    DWORD nowSec,
    const BYTE *data,
    WORD dataLen
) {
    DWORD nameLen;
    DWORD i;
    int32_t slot = -1;

    if (!name || (!data && dataLen > 0) || dataLen > DNS_RR_DATA_MAX) {
        return ERROR_INVALID_PARAMETER;
    }
    nameLen = dns_strlen(name);
    if (nameLen == 0 || nameLen >= DNS_MAX_NAME_BUFFER_LENGTH) {
        return ERROR_INVALID_NAME;
    }

    /* Update existing matching entry if present */
    for (i = 0; i < DNS_CACHE_POOL_SIZE; i++) {
        if (g_cache_pool[i].in_use &&
            g_cache_pool[i].type == rrType &&
            g_cache_pool[i].cls == rrClass &&
            DnsNameCompare_A(g_cache_pool[i].name, name)) {
            slot = (int32_t)i;
            break;
        }
        if (!g_cache_pool[i].in_use && slot < 0) {
            slot = (int32_t)i;
        }
    }

    if (slot < 0) {
        Dns_CachePurgeExpired(nowSec);
        for (i = 0; i < DNS_CACHE_POOL_SIZE; i++) {
            if (!g_cache_pool[i].in_use) {
                slot = (int32_t)i;
                break;
            }
        }
    }
    if (slot < 0) {
        return ERROR_OUTOFMEMORY;
    }

    dns_memzero(&g_cache_pool[slot], sizeof(DNS_CACHE_ENTRY));
    g_cache_pool[slot].in_use = TRUE;
    g_cache_pool[slot].type = rrType;
    g_cache_pool[slot].cls = rrClass;
    g_cache_pool[slot].ttl = ttl;
    g_cache_pool[slot].insert_time = nowSec;
    g_cache_pool[slot].expire_time = nowSec + ttl;
    g_cache_pool[slot].data_len = dataLen;
    dns_memcpy(g_cache_pool[slot].name, name, nameLen + 1u);
    if (dataLen > 0) {
        dns_memcpy(g_cache_pool[slot].data, data, dataLen);
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT int32_t Dns_CacheLookup(
    const char *name,
    WORD rrType,
    DWORD nowSec
) {
    DWORD i;
    if (!name) return -1;
    for (i = 0; i < DNS_CACHE_POOL_SIZE; i++) {
        if (!g_cache_pool[i].in_use) continue;
        if (g_cache_pool[i].type != rrType && rrType != DNS_TYPE_ANY) continue;
        if (!DnsNameCompare_A(g_cache_pool[i].name, name)) continue;
        if (g_cache_pool[i].ttl == 0 ||
            (int32_t)(nowSec - g_cache_pool[i].expire_time) >= 0) {
            g_cache_pool[i].in_use = FALSE;
            continue;
        }
        return (int32_t)i;
    }
    return -1;
}

WASM_EXPORT DWORD Dns_CacheGetRemainingTtl(int32_t idx, DWORD nowSec) {
    int32_t rem;
    if (idx < 0 || idx >= (int32_t)DNS_CACHE_POOL_SIZE || !g_cache_pool[idx].in_use) {
        return 0;
    }
    rem = (int32_t)(g_cache_pool[idx].expire_time - nowSec);
    return (rem > 0) ? (DWORD)rem : 0;
}

WASM_EXPORT WORD Dns_CacheGetDataLen(int32_t idx) {
    if (idx < 0 || idx >= (int32_t)DNS_CACHE_POOL_SIZE || !g_cache_pool[idx].in_use) return 0;
    return g_cache_pool[idx].data_len;
}

WASM_EXPORT const BYTE *Dns_CacheGetData(int32_t idx) {
    if (idx < 0 || idx >= (int32_t)DNS_CACHE_POOL_SIZE || !g_cache_pool[idx].in_use) return NULL;
    return g_cache_pool[idx].data;
}

WASM_EXPORT DWORD Dns_CacheGetCount(void) {
    DWORD i, count = 0;
    for (i = 0; i < DNS_CACHE_POOL_SIZE; i++) {
        if (g_cache_pool[i].in_use) count++;
    }
    return count;
}

WASM_EXPORT BOOL DnsFlushResolverCache(void) {
    dns_memzero(g_cache_pool, sizeof(g_cache_pool));
    return TRUE;
}

WASM_EXPORT BOOL DnsFlushResolverCacheEntry_UTF8(const char *pszName) {
    DWORD i;
    BOOL removed = FALSE;
    if (!pszName) return FALSE;
    for (i = 0; i < DNS_CACHE_POOL_SIZE; i++) {
        if (g_cache_pool[i].in_use && DnsNameCompare_A(g_cache_pool[i].name, pszName)) {
            g_cache_pool[i].in_use = FALSE;
            removed = TRUE;
        }
    }
    return removed;
}

WASM_EXPORT BOOL DnsFlushResolverCacheEntry_A(const char *pszName) {
    return DnsFlushResolverCacheEntry_UTF8(pszName);
}

WASM_EXPORT BOOL DnsFlushResolverCacheEntry_W(const WCHAR *pwszName) {
    char nameBuf[DNS_MAX_NAME_BUFFER_LENGTH + 4];
    if (!pwszName) return FALSE;
    if (!dns_wide_to_utf8(pwszName, nameBuf, sizeof(nameBuf))) return FALSE;
    return DnsFlushResolverCacheEntry_UTF8(nameBuf);
}
