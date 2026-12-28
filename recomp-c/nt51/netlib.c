/*
 * NT 5.1 (Windows XP SP1) netlib / netapi32 core helpers ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/lmcons.h:
 *       CNLEN, LM20_CNLEN, DNLEN, LM20_DNLEN, UNCLEN, NNLEN, LM20_NNLEN,
 *       RMLEN, SNLEN, LM20_SNLEN, PATHLEN, EVLEN, UNLEN, LM20_UNLEN,
 *       GNLEN, LM20_GNLEN, PWLEN, LM20_PWLEN, SHPWLEN, QNLEN,
 *       NETBIOS_NAME_LEN.
 *   - public/sdk/inc/lmerr.h & winerror.h:
 *       NERR_Success, NERR_BufTooSmall, NERR_InternalError,
 *       NERR_InvalidComputer, ERROR_NOT_ENOUGH_MEMORY,
 *       ERROR_INVALID_PARAMETER, ERROR_INVALID_NAME.
 *   - public/internal/net/inc/icanon.h:
 *       NAMETYPE_* (1..13), LM2X_COMPATIBLE, INNV_FLAGS_RESERVED,
 *       INNCA_FLAGS_FULL_BUFLEN, INNCA_FLAGS_RESERVED,
 *       INNC_FLAGS_NAMES_CANONICALIZED, INNC_FLAGS_RESERVED,
 *       ISLOCAL, ISREMOTE, NIRFLAG_MAPLOCAL.
 *   - ds/netapi/netlib/nameval.c:
 *       NetpwNameValidate, illegal character sets (matches validc.h /
 *       ds/netapi/svcdlls/lls/server/pack.c ILLEGAL_NAME_CHARS_STR).
 *   - ds/netapi/netlib/namecan.c:
 *       NetpwNameCanonicalize.
 *   - ds/netapi/netlib/namecmp.c:
 *       NetpwNameCompare, CompareOemNames (ASCII/OEM fold).
 *   - ds/netapi/netlib/names.c:
 *       NetpGetPrimaryGroupFromMacField, NetpIsComputerNameValid,
 *       NetpIsDomainNameValid, NetpIsShareNameValid, NetpIsGroupNameValid,
 *       NetpIsMacPrimaryGroupFieldValid, NetpIsPrintQueueNameValid,
 *       NetpIsRemoteNameValid, NetpIsUncComputerNameValid,
 *       NetpIsUserNameValid.
 *   - ds/netapi/netlib/strtail.c:
 *       strtail, ReverseString.
 *   - ds/netapi/netlib/memalloc.c:
 *       NetpMemoryAllocate, NetpMemoryFree, NetpMemoryReallocate.
 *   - ds/netapi/api/apibuff.c:
 *       NetApiBufferAllocate, NetApiBufferFree, NetApiBufferReallocate,
 *       NetApiBufferSize, NetapipBufferAllocate.
 *   - ds/netapi/api/isremote.c:
 *       NetpIsRemote.
 *   - ds/netapi/netlib/time.c:
 *       net_gmtime, NetpGmtTimeToLocalTime, NetpLocalTimeToGmtTime,
 *       NetpSystemTimeToGmtTime.
 *   - ds/netapi/netlib/allocstr.c & copystr.c:
 *       NetpCopyWStrToStr, NetpCopyStrToWStr, NetpAllocStrFromWStr,
 *       NetpAllocWStrFromStr, NetpAllocWStrFromWStr.
 *   - ds/netapi/netlib/ultow.c:
 *       ultow.
 *
 * Additional standalone helpers requested for netlib parity:
 *   - NetpGetComputerName / NetpSetLocalComputerName
 *   - NetpSplitUserName
 *   - NetpIsPrintDest
 *   - NetpNameValidate / NetpNameCanonicalize / NetpNameCompare wrappers
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / NT base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef char     CHAR;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef int32_t  INT;
typedef int32_t  LONG;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef uint32_t NET_API_STATUS;
typedef void    *LPVOID;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

#define UNREFERENCED_PARAMETER(p) ((void)(p))

/* ---- LanMan string lengths (public/sdk/inc/lmcons.h) ---- */

#define CNLEN            15
#define LM20_CNLEN       15
#define DNLEN            CNLEN
#define LM20_DNLEN       LM20_CNLEN
#define UNCLEN           (CNLEN + 2)
#define LM20_UNCLEN      (LM20_CNLEN + 2)
#define NNLEN            80
#define LM20_NNLEN       12
#define RMLEN            (UNCLEN + 1 + NNLEN)
#define LM20_RMLEN       (LM20_UNCLEN + 1 + LM20_NNLEN)
#define SNLEN            80
#define LM20_SNLEN       15
#define PATHLEN          256
#define EVLEN            16
#define UNLEN            256
#define LM20_UNLEN       20
#define GNLEN            UNLEN
#define LM20_GNLEN       LM20_UNLEN
#define PWLEN            256
#define LM20_PWLEN       14
#define SHPWLEN          8
#define QNLEN            NNLEN
#define NETBIOS_NAME_LEN 16
#define MAX_PATH         260

/* ---- Error codes (lmerr.h / winerror.h) ---- */

#define NERR_Success            0u
#define NERR_BASE               2100u
#define NERR_BufTooSmall        (NERR_BASE + 23u)   /* 2123 */
#define NERR_InternalError      (NERR_BASE + 40u)   /* 2140 */
#define NERR_InvalidComputer    (NERR_BASE + 251u)  /* 2351 */

#define NO_ERROR                0u
#define ERROR_NOT_ENOUGH_MEMORY 8u
#define ERROR_INVALID_PARAMETER 87u
#define ERROR_INVALID_NAME      123u

/* ---- Canonicalization constants (public/internal/net/inc/icanon.h) ---- */

#define LM2X_COMPATIBLE                 0x80000000u
#define GLOBAL_CANON_FLAGS              (LM2X_COMPATIBLE)

#define ISREMOTE                        (-1)
#define ISLOCAL                         0

#define NIRFLAG_MAPLOCAL                0x00000001u

#define INNCA_FLAGS_FULL_BUFLEN         0x00000001u
#define INNCA_FLAGS_RESERVED            (~(GLOBAL_CANON_FLAGS | INNCA_FLAGS_FULL_BUFLEN))

#define INNC_FLAGS_NAMES_CANONICALIZED  0x00000001u
#define INNC_FLAGS_RESERVED             (~(GLOBAL_CANON_FLAGS | INNC_FLAGS_NAMES_CANONICALIZED))

#define INNV_FLAGS_RESERVED             (~GLOBAL_CANON_FLAGS)

#define NAMETYPE_USER                   1u
#define NAMETYPE_PASSWORD               2u
#define NAMETYPE_GROUP                  3u
#define NAMETYPE_COMPUTER               4u
#define NAMETYPE_EVENT                  5u
#define NAMETYPE_DOMAIN                 6u
#define NAMETYPE_SERVICE                7u
#define NAMETYPE_NET                    8u
#define NAMETYPE_SHARE                  9u
#define NAMETYPE_MESSAGE                10u
#define NAMETYPE_MESSAGEDEST            11u
#define NAMETYPE_SHAREPASSWORD          12u
#define NAMETYPE_WORKGROUP              13u
#define NAMETYPE_PRINTQ                 NAMETYPE_SHARE

#define IS_PATH_SEPARATOR(ch)           ((ch) == (WCHAR)'\\' || (ch) == (WCHAR)'/')

/* ---- Illegal character tables (nameval.c / validc.h) ---- */

/* ILLEGAL_NAME_CHARS_STR: "/\[]:|<>+=;,?" + ctrl chars 0x01..0x1F */
static const WCHAR szIllegalBase[] = {
    '"', '/', '\\', '[', ']', ':', '|', '<', '>', '+', '=', ';', ',', '?',
    0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
    0x08, 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x0E, 0x0F,
    0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17,
    0x18, 0x19, 0x1A, 0x1B, 0x1C, 0x1D, 0x1E, 0x1F,
    0
};

static const WCHAR szStandardIllegalChars[] = {
    '"', '/', '\\', '[', ']', ':', '|', '<', '>', '+', '=', ';', ',', '?',
    0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
    0x08, 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x0E, 0x0F,
    0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17,
    0x18, 0x19, 0x1A, 0x1B, 0x1C, 0x1D, 0x1E, 0x1F,
    '*',
    0
};

static const WCHAR szDomainIllegalChars[] = {
    '"', '/', '\\', '[', ']', ':', '|', '<', '>', '+', '=', ';', ',', '?',
    0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
    0x08, 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x0E, 0x0F,
    0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17,
    0x18, 0x19, 0x1A, 0x1B, 0x1C, 0x1D, 0x1E, 0x1F,
    '*', ' ',
    0
};

static const WCHAR szNull[] = { 0 };
static const WCHAR szDotAndSpace[] = { '.', ' ', 0 };
static const WCHAR szShareTrailChars[] = { '.', ' ', 0 };

/* ---- Static pools ---- */

#define NETLIB_SCRATCH_SIZE 16384u
static BYTE g_scratch[NETLIB_SCRATCH_SIZE];

WASM_EXPORT BYTE *netlib_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD netlib_get_scratch_size(void) {
    return NETLIB_SCRATCH_SIZE;
}

/*
 * Static heap pool for NetApiBufferAllocate / Free / Reallocate / Size
 * and NetpMemoryAllocate / Free / Reallocate.
 * 256 KiB arena with 8-byte aligned block headers (magic, size, in_use, pad).
 */

#define NETAPI_POOL_SIZE      (256u * 1024u)
#define NETAPI_ALIGN          8u
#define NETAPI_BLOCK_MAGIC    0x4E414250u /* "NABP" */

typedef struct NETAPI_BLOCK_HDR {
    DWORD Magic;
    DWORD Size;     /* user-requested size in bytes */
    DWORD Cap;      /* aligned payload capacity in bytes */
    DWORD InUse;    /* 1 = allocated, 0 = free */
} NETAPI_BLOCK_HDR;

#define NETAPI_HDR_SIZE ((DWORD)sizeof(NETAPI_BLOCK_HDR))

static BYTE __attribute__((aligned(8))) g_pool[NETAPI_POOL_SIZE];
static BOOL g_pool_inited = FALSE;

static DWORD nl_align_up(DWORD n) {
    DWORD rem = n & (NETAPI_ALIGN - 1u);
    if (rem != 0u) {
        return n + (NETAPI_ALIGN - rem);
    }
    return n;
}

static void nl_pool_init(void) {
    NETAPI_BLOCK_HDR *hdr = (NETAPI_BLOCK_HDR *)g_pool;
    hdr->Magic = NETAPI_BLOCK_MAGIC;
    hdr->Size  = 0u;
    hdr->Cap   = NETAPI_POOL_SIZE - NETAPI_HDR_SIZE;
    hdr->InUse = 0u;
    g_pool_inited = TRUE;
}

WASM_EXPORT void NetApiBufferPoolReset(void) {
    nl_pool_init();
}

static void nl_memcpy(BYTE *dst, const BYTE *src, DWORD n) {
    DWORD i;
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

static BOOL nl_is_aligned(const void *ptr, DWORD align) {
    return (((uintptr_t)ptr) & (align - 1u)) == 0u;
}

static NETAPI_BLOCK_HDR *nl_ptr_to_hdr(const void *ptr) {
    const BYTE *base = g_pool;
    const BYTE *end  = g_pool + NETAPI_POOL_SIZE;
    const BYTE *p    = (const BYTE *)ptr;
    NETAPI_BLOCK_HDR *hdr;

    if (!g_pool_inited || ptr == NULL) {
        return NULL;
    }
    if (!nl_is_aligned(ptr, NETAPI_ALIGN)) {
        return NULL;
    }
    if (p < base + NETAPI_HDR_SIZE || p >= end) {
        return NULL;
    }
    hdr = (NETAPI_BLOCK_HDR *)(p - NETAPI_HDR_SIZE);
    if (hdr->Magic != NETAPI_BLOCK_MAGIC || hdr->InUse != 1u) {
        return NULL;
    }
    return hdr;
}

static void nl_pool_coalesce(void) {
    DWORD off = 0u;
    while (off + NETAPI_HDR_SIZE <= NETAPI_POOL_SIZE) {
        NETAPI_BLOCK_HDR *hdr = (NETAPI_BLOCK_HDR *)(g_pool + off);
        DWORD next_off;
        if (hdr->Magic != NETAPI_BLOCK_MAGIC) {
            break;
        }
        next_off = off + NETAPI_HDR_SIZE + hdr->Cap;
        if (hdr->InUse == 0u && next_off + NETAPI_HDR_SIZE <= NETAPI_POOL_SIZE) {
            NETAPI_BLOCK_HDR *nxt = (NETAPI_BLOCK_HDR *)(g_pool + next_off);
            if (nxt->Magic == NETAPI_BLOCK_MAGIC && nxt->InUse == 0u) {
                hdr->Cap += NETAPI_HDR_SIZE + nxt->Cap;
                nxt->Magic = 0u;
                continue;
            }
        }
        off = next_off;
    }
}

/* ---- Freestanding string helpers ---- */

static DWORD nl_strlen(const BYTE *s) {
    DWORD n = 0u;
    if (s == NULL) {
        return 0u;
    }
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

static DWORD nl_wcslen(const WCHAR *s) {
    DWORD n = 0u;
    if (s == NULL) {
        return 0u;
    }
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

static const WCHAR *nl_wcschr(const WCHAR *s, WCHAR c) {
    if (s == NULL) {
        return NULL;
    }
    while (*s != 0u) {
        if (*s == c) {
            return s;
        }
        s++;
    }
    return (c == 0u) ? s : NULL;
}

static DWORD nl_wcscspn(const WCHAR *s, const WCHAR *reject) {
    DWORD i = 0u;
    if (s == NULL) {
        return 0u;
    }
    while (s[i] != 0u) {
        DWORD j = 0u;
        while (reject[j] != 0u) {
            if (s[i] == reject[j]) {
                return i;
            }
            j++;
        }
        i++;
    }
    return i;
}

static DWORD nl_wcsspn(const WCHAR *s, const WCHAR *accept) {
    DWORD i = 0u;
    if (s == NULL) {
        return 0u;
    }
    while (s[i] != 0u) {
        DWORD j = 0u;
        BOOL found = FALSE;
        while (accept[j] != 0u) {
            if (s[i] == accept[j]) {
                found = TRUE;
                break;
            }
            j++;
        }
        if (!found) {
            break;
        }
        i++;
    }
    return i;
}

static WCHAR *nl_wcscpy(WCHAR *dst, const WCHAR *src) {
    DWORD i = 0u;
    while (src[i] != 0u) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0u;
    return dst;
}

static WCHAR *nl_wcsncpy(WCHAR *dst, const WCHAR *src, DWORD n) {
    DWORD i = 0u;
    while (i < n && src[i] != 0u) {
        dst[i] = src[i];
        i++;
    }
    while (i < n) {
        dst[i] = 0u;
        i++;
    }
    return dst;
}

static WCHAR *nl_wcscat(WCHAR *dst, const WCHAR *src) {
    DWORD dlen = nl_wcslen(dst);
    nl_wcscpy(dst + dlen, src);
    return dst;
}

static WCHAR nl_towupper(WCHAR c) {
    if (c >= (WCHAR)'a' && c <= (WCHAR)'z') {
        return (WCHAR)(c - ('a' - 'A'));
    }
    if (c >= 0x00E0u && c <= 0x00F6u) {
        return (WCHAR)(c - 0x20u);
    }
    if (c >= 0x00F8u && c <= 0x00FEu) {
        return (WCHAR)(c - 0x20u);
    }
    return c;
}

static WCHAR nl_towlower(WCHAR c) {
    if (c >= (WCHAR)'A' && c <= (WCHAR)'Z') {
        return (WCHAR)(c + ('a' - 'A'));
    }
    if (c >= 0x00C0u && c <= 0x00D6u) {
        return (WCHAR)(c + 0x20u);
    }
    if (c >= 0x00D8u && c <= 0x00DEu) {
        return (WCHAR)(c + 0x20u);
    }
    return c;
}

static LONG nl_wcscmp(const WCHAR *s1, const WCHAR *s2) {
    while (*s1 != 0u && *s1 == *s2) {
        s1++;
        s2++;
    }
    if (*s1 < *s2) {
        return -1;
    }
    if (*s1 > *s2) {
        return 1;
    }
    return 0;
}

static LONG nl_wcsicmp(const WCHAR *s1, const WCHAR *s2) {
    WCHAR c1, c2;
    do {
        c1 = nl_towlower(*s1++);
        c2 = nl_towlower(*s2++);
    } while (c1 != 0u && c1 == c2);
    if (c1 < c2) {
        return -1;
    }
    if (c1 > c2) {
        return 1;
    }
    return 0;
}

static LONG nl_wcsnicmp(const WCHAR *s1, const WCHAR *s2, DWORD n) {
    DWORD i;
    for (i = 0u; i < n; i++) {
        WCHAR c1 = nl_towlower(s1[i]);
        WCHAR c2 = nl_towlower(s2[i]);
        if (c1 != c2) {
            return (c1 < c2) ? -1 : 1;
        }
        if (c1 == 0u) {
            return 0;
        }
    }
    return 0;
}

static BYTE nl_toupper_a(BYTE c) {
    if (c >= 'a' && c <= 'z') {
        return (BYTE)(c - ('a' - 'A'));
    }
    return c;
}

static BYTE nl_tolower_a(BYTE c) {
    if (c >= 'A' && c <= 'Z') {
        return (BYTE)(c + ('a' - 'A'));
    }
    return c;
}

static LONG nl_strcmp_a(const BYTE *s1, const BYTE *s2) {
    while (*s1 != 0u && *s1 == *s2) {
        s1++;
        s2++;
    }
    if (*s1 < *s2) {
        return -1;
    }
    if (*s1 > *s2) {
        return 1;
    }
    return 0;
}

static LONG nl_stricmp_a(const BYTE *s1, const BYTE *s2) {
    BYTE c1, c2;
    do {
        c1 = nl_tolower_a(*s1++);
        c2 = nl_tolower_a(*s2++);
    } while (c1 != 0u && c1 == c2);
    if (c1 < c2) {
        return -1;
    }
    if (c1 > c2) {
        return 1;
    }
    return 0;
}

/* ---- strtail.c: ReverseString & strtail ---- */

WASM_EXPORT WCHAR *netlib_ReverseString(WCHAR *String) {
    DWORD len;
    DWORD i = 0u;
    DWORD j;
    WCHAR tmp;

    if (String == NULL) {
        return NULL;
    }
    len = nl_wcslen(String);
    if (len == 0u) {
        return String;
    }
    j = len - 1u;
    len /= 2u;
    while (len > 0u) {
        tmp = String[i];
        String[i] = String[j];
        String[j] = tmp;
        i++;
        j--;
        len--;
    }
    return String;
}

/* Non-mutating const-safe equivalent of ds/netapi/netlib/strtail.c strtail(). */
static const WCHAR *nl_strtail_const(const WCHAR *str1, const WCHAR *str2) {
    DWORD len;
    DWORD idx;

    if (str1 == NULL) {
        return NULL;
    }
    len = nl_wcslen(str1);
    idx = len;
    while (idx > 0u) {
        WCHAR c = str1[idx - 1u];
        BOOL found = FALSE;
        DWORD k = 0u;
        while (str2[k] != 0u) {
            if (c == str2[k]) {
                found = TRUE;
                break;
            }
            k++;
        }
        if (!found) {
            break;
        }
        idx--;
    }
    return str1 + idx;
}

WASM_EXPORT WCHAR *netlib_strtail(WCHAR *str1, const WCHAR *str2) {
    return (WCHAR *)nl_strtail_const(str1, str2);
}

/* ---- API Buffer & Memory allocation (apibuff.c / memalloc.c) ---- */

static LPVOID nl_pool_alloc_raw(DWORD ByteCount) {
    DWORD req = (ByteCount == 0u) ? 1u : ByteCount;
    DWORD cap = nl_align_up(req);
    DWORD off = 0u;

    if (!g_pool_inited) {
        nl_pool_init();
    }

    if (cap > NETAPI_POOL_SIZE - NETAPI_HDR_SIZE) {
        return NULL;
    }

    while (off + NETAPI_HDR_SIZE <= NETAPI_POOL_SIZE) {
        NETAPI_BLOCK_HDR *hdr = (NETAPI_BLOCK_HDR *)(g_pool + off);
        if (hdr->Magic != NETAPI_BLOCK_MAGIC) {
            return NULL;
        }
        if (hdr->InUse == 0u && hdr->Cap >= cap) {
            DWORD leftover = hdr->Cap - cap;
            if (leftover >= NETAPI_HDR_SIZE + NETAPI_ALIGN) {
                NETAPI_BLOCK_HDR *split = (NETAPI_BLOCK_HDR *)(g_pool + off + NETAPI_HDR_SIZE + cap);
                split->Magic = NETAPI_BLOCK_MAGIC;
                split->Size  = 0u;
                split->Cap   = leftover - NETAPI_HDR_SIZE;
                split->InUse = 0u;
                hdr->Cap = cap;
            }
            hdr->Size  = ByteCount;
            hdr->InUse = 1u;
            return (LPVOID)(g_pool + off + NETAPI_HDR_SIZE);
        }
        off += NETAPI_HDR_SIZE + hdr->Cap;
    }
    return NULL;
}

WASM_EXPORT NET_API_STATUS NetApiBufferAllocate(DWORD ByteCount, LPVOID *Buffer) {
    if (Buffer == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    /* Match apibuff.c RAID 9258: zero-byte allocation returns a non-NULL aligned ptr. */
    *Buffer = nl_pool_alloc_raw(ByteCount);
    if (*Buffer == NULL) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    return NO_ERROR;
}

WASM_EXPORT NET_API_STATUS NetapipBufferAllocate(DWORD ByteCount, LPVOID *Buffer) {
    return NetApiBufferAllocate(ByteCount, Buffer);
}

WASM_EXPORT NET_API_STATUS NetApiBufferFree(LPVOID Buffer) {
    NETAPI_BLOCK_HDR *hdr;
    if (Buffer == NULL) {
        return NO_ERROR;
    }
    if (!nl_is_aligned(Buffer, NETAPI_ALIGN)) {
        return ERROR_INVALID_PARAMETER;
    }
    hdr = nl_ptr_to_hdr(Buffer);
    if (hdr == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    hdr->InUse = 0u;
    hdr->Size  = 0u;
    nl_pool_coalesce();
    return NO_ERROR;
}

WASM_EXPORT NET_API_STATUS NetApiBufferSize(LPVOID Buffer, DWORD *ByteCount) {
    NETAPI_BLOCK_HDR *hdr;
    if (Buffer == NULL || ByteCount == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!nl_is_aligned(ByteCount, 4u)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!nl_is_aligned(Buffer, NETAPI_ALIGN)) {
        return ERROR_INVALID_PARAMETER;
    }
    hdr = nl_ptr_to_hdr(Buffer);
    if (hdr == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    *ByteCount = hdr->Size;
    return NO_ERROR;
}

WASM_EXPORT NET_API_STATUS NetApiBufferReallocate(LPVOID OldBuffer, DWORD NewByteCount, LPVOID *NewBuffer) {
    NETAPI_BLOCK_HDR *old_hdr;
    LPVOID new_ptr;
    DWORD copy_len;

    if (NewBuffer == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (OldBuffer == NULL && NewByteCount == 0u) {
        *NewBuffer = NULL;
        return NO_ERROR;
    }
    if (OldBuffer == NULL) {
        return NetApiBufferAllocate(NewByteCount, NewBuffer);
    }
    if (NewByteCount == 0u) {
        NET_API_STATUS rc = NetApiBufferFree(OldBuffer);
        if (rc != NO_ERROR) {
            return rc;
        }
        *NewBuffer = NULL;
        return NO_ERROR;
    }

    old_hdr = nl_ptr_to_hdr(OldBuffer);
    if (old_hdr == NULL) {
        return ERROR_INVALID_PARAMETER;
    }

    /* Fast path: fits in current block capacity. */
    if (nl_align_up(NewByteCount) <= old_hdr->Cap) {
        old_hdr->Size = NewByteCount;
        *NewBuffer = OldBuffer;
        return NO_ERROR;
    }

    new_ptr = nl_pool_alloc_raw(NewByteCount);
    if (new_ptr == NULL) {
        *NewBuffer = OldBuffer;
        return ERROR_NOT_ENOUGH_MEMORY;
    }

    copy_len = (old_hdr->Size < NewByteCount) ? old_hdr->Size : NewByteCount;
    nl_memcpy((BYTE *)new_ptr, (const BYTE *)OldBuffer, copy_len);
    old_hdr->InUse = 0u;
    old_hdr->Size  = 0u;
    nl_pool_coalesce();

    *NewBuffer = new_ptr;
    return NO_ERROR;
}

WASM_EXPORT LPVOID NetpMemoryAllocate(DWORD Size) {
    if (Size == 0u) {
        return NULL;
    }
    return nl_pool_alloc_raw(Size);
}

WASM_EXPORT void NetpMemoryFree(LPVOID Address) {
    if (Address == NULL) {
        return;
    }
    (void)NetApiBufferFree(Address);
}

WASM_EXPORT LPVOID NetpMemoryReallocate(LPVOID OldAddress, DWORD NewSize) {
    LPVOID new_ptr = NULL;
    NET_API_STATUS rc;
    if (OldAddress == NULL) {
        return NetpMemoryAllocate(NewSize);
    }
    if (NewSize == 0u) {
        NetpMemoryFree(OldAddress);
        return NULL;
    }
    rc = NetApiBufferReallocate(OldAddress, NewSize, &new_ptr);
    if (rc != NO_ERROR) {
        return NULL;
    }
    return new_ptr;
}

/* ---- String conversion / alloc helpers (copystr.c, allocstr.c, ultow.c) ---- */

WASM_EXPORT void NetpCopyWStrToStr(BYTE *Dest, const WCHAR *Src) {
    DWORD i = 0u;
    if (Dest == NULL || Src == NULL) {
        return;
    }
    while (Src[i] != 0u) {
        WCHAR ch = Src[i];
        Dest[i] = (ch <= 0x00FFu) ? (BYTE)ch : (BYTE)'?';
        i++;
    }
    Dest[i] = 0u;
}

WASM_EXPORT void NetpCopyStrToWStr(WCHAR *Dest, const BYTE *Src) {
    DWORD i = 0u;
    if (Dest == NULL || Src == NULL) {
        return;
    }
    while (Src[i] != 0u) {
        Dest[i] = (WCHAR)Src[i];
        i++;
    }
    Dest[i] = 0u;
}

WASM_EXPORT BYTE *NetpAllocStrFromWStr(const WCHAR *Unicode) {
    DWORD len;
    LPVOID buf = NULL;
    if (Unicode == NULL) {
        return NULL;
    }
    len = nl_wcslen(Unicode) + 1u;
    if (NetApiBufferAllocate(len, &buf) != NO_ERROR || buf == NULL) {
        return NULL;
    }
    NetpCopyWStrToStr((BYTE *)buf, Unicode);
    return (BYTE *)buf;
}

WASM_EXPORT WCHAR *NetpAllocWStrFromStr(const BYTE *Ansi) {
    DWORD len;
    LPVOID buf = NULL;
    if (Ansi == NULL) {
        return NULL;
    }
    len = (nl_strlen(Ansi) + 1u) * (DWORD)sizeof(WCHAR);
    if (NetApiBufferAllocate(len, &buf) != NO_ERROR || buf == NULL) {
        return NULL;
    }
    NetpCopyStrToWStr((WCHAR *)buf, Ansi);
    return (WCHAR *)buf;
}

WASM_EXPORT WCHAR *NetpAllocWStrFromWStr(const WCHAR *Unicode) {
    DWORD bytes;
    LPVOID buf = NULL;
    if (Unicode == NULL) {
        return NULL;
    }
    bytes = (nl_wcslen(Unicode) + 1u) * (DWORD)sizeof(WCHAR);
    if (NetApiBufferAllocate(bytes, &buf) != NO_ERROR || buf == NULL) {
        return NULL;
    }
    nl_wcscpy((WCHAR *)buf, Unicode);
    return (WCHAR *)buf;
}

WASM_EXPORT WCHAR *netlib_ultow(DWORD Value, WCHAR *Area, DWORD Radix) {
    BYTE temp[33];
    DWORD i = 0u;
    DWORD j;

    if (Area == NULL || Radix < 2u || Radix > 36u) {
        return NULL;
    }
    if (Value == 0u) {
        Area[0] = (WCHAR)'0';
        Area[1] = 0u;
        return Area;
    }
    while (Value > 0u && i < 32u) {
        DWORD d = Value % Radix;
        temp[i++] = (d < 10u) ? (BYTE)('0' + d) : (BYTE)('a' + (d - 10u));
        Value /= Radix;
    }
    for (j = 0u; j < i; j++) {
        Area[j] = (WCHAR)temp[i - 1u - j];
    }
    Area[i] = 0u;
    return Area;
}

/* ---- Name validation (ds/netapi/netlib/nameval.c) ---- */

WASM_EXPORT NET_API_STATUS NetpwNameValidate(const WCHAR *Name, DWORD NameType, DWORD Flags) {
    DWORD name_len;
    DWORD max_name_len;
    DWORD min_name_len = 1u;
    const WCHAR *illegal_chars = szStandardIllegalChars;
    BOOL fNoDotSpaceOnly = TRUE;
    DWORD oem_name_len;

    if (Name == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (Flags & INNV_FLAGS_RESERVED) {
        return ERROR_INVALID_PARAMETER;
    }

    name_len = nl_wcslen(Name);
    /* In single-byte OEM codepage, each BMP WCHAR maps to 1 OEM byte. */
    oem_name_len = name_len;

    switch (NameType) {
    case NAMETYPE_USER:
        max_name_len = (Flags & LM2X_COMPATIBLE) ? LM20_UNLEN : UNLEN;
        break;

    case NAMETYPE_GROUP:
        max_name_len = (Flags & LM2X_COMPATIBLE) ? LM20_GNLEN : GNLEN;
        break;

    case NAMETYPE_COMPUTER:
        max_name_len = MAX_PATH;
        illegal_chars = szStandardIllegalChars;
        if (name_len > 0u && (Name[0] == (WCHAR)' ' || Name[name_len - 1u] == (WCHAR)' ')) {
            return ERROR_INVALID_NAME;
        }
        break;

    case NAMETYPE_EVENT:
        max_name_len = EVLEN;
        break;

    case NAMETYPE_DOMAIN:
        max_name_len = (Flags & LM2X_COMPATIBLE) ? LM20_DNLEN : DNLEN;
        illegal_chars = szDomainIllegalChars;
        break;

    case NAMETYPE_SERVICE:
        max_name_len = (Flags & LM2X_COMPATIBLE) ? LM20_SNLEN : SNLEN;
        break;

    case NAMETYPE_NET:
        max_name_len = MAX_PATH;
        break;

    case NAMETYPE_SHARE:
        max_name_len = (Flags & LM2X_COMPATIBLE) ? LM20_NNLEN : NNLEN;
        break;

    case NAMETYPE_PASSWORD:
        max_name_len = (Flags & LM2X_COMPATIBLE) ? LM20_PWLEN : PWLEN;
        min_name_len = 0u;
        illegal_chars = szNull;
        fNoDotSpaceOnly = FALSE;
        break;

    case NAMETYPE_SHAREPASSWORD:
        max_name_len = SHPWLEN;
        min_name_len = 0u;
        illegal_chars = szNull;
        fNoDotSpaceOnly = FALSE;
        break;

    case NAMETYPE_MESSAGE:
        max_name_len = NETBIOS_NAME_LEN - 1u;
        break;

    case NAMETYPE_MESSAGEDEST:
        max_name_len = MAX_PATH;
        illegal_chars = szIllegalBase;
        break;

    case NAMETYPE_WORKGROUP:
        max_name_len = (Flags & LM2X_COMPATIBLE) ? LM20_DNLEN : DNLEN;
        break;

    default:
        return ERROR_INVALID_PARAMETER;
    }

    if (oem_name_len < min_name_len || oem_name_len > max_name_len) {
        return ERROR_INVALID_NAME;
    }

    if (NameType != NAMETYPE_NET && nl_wcscspn(Name, illegal_chars) < name_len) {
        return ERROR_INVALID_NAME;
    }

    if (fNoDotSpaceOnly && nl_wcsspn(Name, szDotAndSpace) == name_len) {
        return ERROR_INVALID_NAME;
    }

    if (NameType == NAMETYPE_MESSAGEDEST) {
        const WCHAR *pStar = nl_wcschr(Name, (WCHAR)'*');
        if (pStar != NULL) {
            if ((DWORD)(pStar - Name) != name_len - 1u) {
                return ERROR_INVALID_NAME;
            }
        } else {
            if (oem_name_len == max_name_len) {
                return ERROR_INVALID_NAME;
            }
        }
    }

    return NERR_Success;
}

WASM_EXPORT NET_API_STATUS NetpNameValidate(
    const WCHAR *ServerName,
    const WCHAR *Name,
    DWORD NameType,
    DWORD Flags
) {
    UNREFERENCED_PARAMETER(ServerName);
    return NetpwNameValidate(Name, NameType, Flags);
}

/* ---- Name canonicalization (ds/netapi/netlib/namecan.c) ---- */

WASM_EXPORT NET_API_STATUS NetpwNameCanonicalize(
    const WCHAR *Name,
    WCHAR *Outbuf,
    DWORD OutbufLen,
    DWORD NameType,
    DWORD Flags
) {
    NET_API_STATUS RetVal;
    DWORD NameLen;
    DWORD MaxNameLen;
    DWORD RequiredLen;
    BOOL UpperCase = FALSE;

    if (Name == NULL || Outbuf == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (Flags & INNCA_FLAGS_RESERVED) {
        return ERROR_INVALID_PARAMETER;
    }

    if (NameType == NAMETYPE_SHARE) {
        NameLen = (DWORD)(nl_strtail_const(Name, szShareTrailChars) - Name);
    } else {
        NameLen = nl_wcslen(Name);
    }

    RetVal = NetpwNameValidate(Name, NameType, 0u);
    if (RetVal != NERR_Success) {
        return RetVal;
    }

    switch (NameType) {
    case NAMETYPE_USER:
        if (Flags & LM2X_COMPATIBLE) {
            MaxNameLen = LM20_UNLEN;
            UpperCase = TRUE;
        } else {
            MaxNameLen = UNLEN;
        }
        break;

    case NAMETYPE_GROUP:
        if (Flags & LM2X_COMPATIBLE) {
            MaxNameLen = LM20_GNLEN;
            UpperCase = TRUE;
        } else {
            MaxNameLen = GNLEN;
        }
        break;

    case NAMETYPE_COMPUTER:
        if (Flags & LM2X_COMPATIBLE) {
            MaxNameLen = LM20_CNLEN;
            UpperCase = TRUE;
        } else {
            MaxNameLen = MAX_PATH - 1u;
        }
        break;

    case NAMETYPE_EVENT:
        MaxNameLen = EVLEN;
        UpperCase = TRUE;
        break;

    case NAMETYPE_DOMAIN:
        if (Flags & LM2X_COMPATIBLE) {
            MaxNameLen = LM20_DNLEN;
            UpperCase = TRUE;
        } else {
            MaxNameLen = DNLEN;
        }
        break;

    case NAMETYPE_SERVICE:
        if (Flags & LM2X_COMPATIBLE) {
            MaxNameLen = LM20_SNLEN;
            UpperCase = TRUE;
        } else {
            MaxNameLen = SNLEN;
        }
        break;

    case NAMETYPE_NET:
        MaxNameLen = MAX_PATH - 1u;
        UpperCase = TRUE;
        break;

    case NAMETYPE_SHARE:
        if (Flags & LM2X_COMPATIBLE) {
            MaxNameLen = LM20_NNLEN;
            UpperCase = TRUE;
        } else {
            MaxNameLen = NNLEN;
        }
        break;

    case NAMETYPE_PASSWORD:
        MaxNameLen = (Flags & LM2X_COMPATIBLE) ? LM20_PWLEN : PWLEN;
        break;

    case NAMETYPE_SHAREPASSWORD:
        MaxNameLen = SHPWLEN;
        break;

    case NAMETYPE_MESSAGE:
        MaxNameLen = MAX_PATH - 1u;
        UpperCase = TRUE;
        break;

    case NAMETYPE_MESSAGEDEST:
        MaxNameLen = MAX_PATH - 1u;
        UpperCase = TRUE;
        break;

    case NAMETYPE_WORKGROUP:
        if (Flags & LM2X_COMPATIBLE) {
            MaxNameLen = LM20_DNLEN;
            UpperCase = TRUE;
        } else {
            MaxNameLen = DNLEN;
        }
        break;

    default:
        return ERROR_INVALID_PARAMETER;
    }

    RequiredLen = (Flags & INNCA_FLAGS_FULL_BUFLEN) ? MaxNameLen : NameLen;
    if (OutbufLen < (RequiredLen + 1u) * (DWORD)sizeof(WCHAR)) {
        return NERR_BufTooSmall;
    }

    if (Name != Outbuf) {
        nl_wcsncpy(Outbuf, Name, NameLen);
    }
    Outbuf[NameLen] = 0u;

    if (UpperCase) {
        DWORD i;
        for (i = 0u; i < NameLen; i++) {
            Outbuf[i] = nl_towupper(Outbuf[i]);
        }
    }

    return NERR_Success;
}

WASM_EXPORT NET_API_STATUS NetpNameCanonicalize(
    const WCHAR *ServerName,
    const WCHAR *Name,
    WCHAR *Outbuf,
    DWORD OutbufLen,
    DWORD NameType,
    DWORD Flags
) {
    UNREFERENCED_PARAMETER(ServerName);
    return NetpwNameCanonicalize(Name, Outbuf, OutbufLen, NameType, Flags);
}

/* ---- Name comparison (ds/netapi/netlib/namecmp.c) ---- */

static LONG nl_CompareOemNames(const WCHAR *Name1, const WCHAR *Name2, BOOL CaseInsensitive) {
    BYTE oem1[PATHLEN + 1];
    BYTE oem2[PATHLEN + 1];
    DWORD len1 = nl_wcslen(Name1);
    DWORD len2 = nl_wcslen(Name2);
    DWORD i;

    if (len1 >= sizeof(oem1) || len2 >= sizeof(oem2)) {
        return -1;
    }
    for (i = 0u; i < len1; i++) {
        WCHAR u = nl_towupper(Name1[i]);
        oem1[i] = (u <= 0x00FFu) ? (BYTE)u : (BYTE)'?';
        oem1[i] = nl_toupper_a(oem1[i]);
    }
    oem1[len1] = 0u;
    for (i = 0u; i < len2; i++) {
        WCHAR u = nl_towupper(Name2[i]);
        oem2[i] = (u <= 0x00FFu) ? (BYTE)u : (BYTE)'?';
        oem2[i] = nl_toupper_a(oem2[i]);
    }
    oem2[len2] = 0u;

    if (CaseInsensitive) {
        return nl_stricmp_a(oem1, oem2);
    }
    return nl_strcmp_a(oem1, oem2);
}

WASM_EXPORT LONG NetpwNameCompare(
    const WCHAR *Name1,
    const WCHAR *Name2,
    DWORD NameType,
    DWORD Flags
) {
    NET_API_STATUS rc;
    WCHAR tName1[PATHLEN + 1];
    WCHAR tName2[PATHLEN + 1];

    if (Name1 == NULL || Name2 == NULL) {
        return (LONG)ERROR_INVALID_PARAMETER;
    }
    if (Flags & INNC_FLAGS_RESERVED) {
        return (LONG)ERROR_INVALID_PARAMETER;
    }

    switch (NameType) {
    case NAMETYPE_USER:
    case NAMETYPE_GROUP:
    case NAMETYPE_COMPUTER:
    case NAMETYPE_EVENT:
    case NAMETYPE_DOMAIN:
    case NAMETYPE_SERVICE:
    case NAMETYPE_NET:
    case NAMETYPE_WORKGROUP:
        if (!(Flags & INNC_FLAGS_NAMES_CANONICALIZED)) {
            rc = NetpwNameCanonicalize(Name1, tName1, (DWORD)sizeof(tName1), NameType, Flags & LM2X_COMPATIBLE);
            if (rc != NERR_Success) {
                return (LONG)rc;
            }
            rc = NetpwNameCanonicalize(Name2, tName2, (DWORD)sizeof(tName2), NameType, Flags & LM2X_COMPATIBLE);
            if (rc != NERR_Success) {
                return (LONG)rc;
            }
        } else {
            DWORD len1 = nl_wcslen(Name1);
            DWORD len2 = nl_wcslen(Name2);
            if (len1 > PATHLEN || len2 > PATHLEN) {
                return (LONG)ERROR_INVALID_PARAMETER;
            }
            nl_wcscpy(tName1, Name1);
            nl_wcscpy(tName2, Name2);
        }

        if (Flags & LM2X_COMPATIBLE) {
            if (NameType == NAMETYPE_COMPUTER ||
                NameType == NAMETYPE_DOMAIN ||
                NameType == NAMETYPE_WORKGROUP) {
                return nl_CompareOemNames(tName1, tName2, FALSE);
            }
            return nl_wcscmp(tName1, tName2);
        } else {
            if (NameType == NAMETYPE_COMPUTER ||
                NameType == NAMETYPE_DOMAIN ||
                NameType == NAMETYPE_WORKGROUP) {
                return nl_CompareOemNames(tName1, tName2, TRUE);
            }
            return nl_wcsicmp(tName1, tName2);
        }

    case NAMETYPE_PASSWORD:
    case NAMETYPE_SHAREPASSWORD:
    case NAMETYPE_MESSAGE:
    case NAMETYPE_MESSAGEDEST:
        return nl_wcscmp(Name1, Name2);

    case NAMETYPE_SHARE:
        if (Flags & INNC_FLAGS_NAMES_CANONICALIZED) {
            if (Flags & LM2X_COMPATIBLE) {
                return nl_wcscmp(Name1, Name2);
            }
            return nl_wcsicmp(Name1, Name2);
        } else {
            DWORD real1 = (DWORD)(nl_strtail_const(Name1, szShareTrailChars) - Name1);
            DWORD real2 = (DWORD)(nl_strtail_const(Name2, szShareTrailChars) - Name2);
            if (real1 == real2) {
                return nl_wcsnicmp(Name1, Name2, real1);
            }
            return (real1 > real2) ? 1 : -1;
        }

    default:
        return (LONG)ERROR_INVALID_PARAMETER;
    }
}

WASM_EXPORT LONG NetpNameCompare(
    const WCHAR *ServerName,
    const WCHAR *Name1,
    const WCHAR *Name2,
    DWORD NameType,
    DWORD Flags
) {
    UNREFERENCED_PARAMETER(ServerName);
    return NetpwNameCompare(Name1, Name2, NameType, Flags);
}

/* ---- Network name validation helpers (ds/netapi/netlib/names.c) ---- */

WASM_EXPORT BOOL NetpIsComputerNameValid(const WCHAR *ComputerName) {
    WCHAR canon[MAX_PATH];
    if (ComputerName == NULL || ComputerName[0] == 0u) {
        return FALSE;
    }
    return (NetpNameCanonicalize(NULL, ComputerName, canon, (DWORD)sizeof(canon), NAMETYPE_COMPUTER, 0u) == NO_ERROR);
}

WASM_EXPORT BOOL NetpIsDomainNameValid(const WCHAR *DomainName) {
    WCHAR canon[DNLEN + 1];
    if (DomainName == NULL || DomainName[0] == 0u) {
        return FALSE;
    }
    return (NetpNameCanonicalize(NULL, DomainName, canon, (DWORD)sizeof(canon), NAMETYPE_DOMAIN, 0u) == NO_ERROR);
}

WASM_EXPORT BOOL NetpIsShareNameValid(const WCHAR *ShareName) {
    WCHAR canon[NNLEN + 1];
    if (ShareName == NULL || ShareName[0] == 0u) {
        return FALSE;
    }
    return (NetpNameCanonicalize(NULL, ShareName, canon, (DWORD)sizeof(canon), NAMETYPE_SHARE, 0u) == NO_ERROR);
}

WASM_EXPORT BOOL NetpIsGroupNameValid(const WCHAR *GroupName) {
    WCHAR canon[UNLEN + 1];
    if (GroupName == NULL || GroupName[0] == 0u) {
        return FALSE;
    }
    return (NetpNameCanonicalize(NULL, GroupName, canon, (DWORD)sizeof(canon), NAMETYPE_GROUP, 0u) == NO_ERROR);
}

WASM_EXPORT BOOL NetpIsUserNameValid(const WCHAR *UserName) {
    WCHAR canon[UNLEN + 1];
    if (UserName == NULL || UserName[0] == 0u) {
        return FALSE;
    }
    return (NetpNameCanonicalize(NULL, UserName, canon, (DWORD)sizeof(canon), NAMETYPE_USER, 0u) == NO_ERROR);
}

WASM_EXPORT BOOL NetpIsPrintQueueNameValid(const WCHAR *QueueName) {
    WCHAR canon[MAX_PATH];
    if (QueueName == NULL || QueueName[0] == 0u) {
        return FALSE;
    }
    return (NetpNameCanonicalize(NULL, QueueName, canon, (DWORD)sizeof(canon), NAMETYPE_PRINTQ, 0u) == NO_ERROR);
}

WASM_EXPORT BOOL NetpIsRemoteNameValid(const WCHAR *RemoteName) {
    DWORD len;
    if (RemoteName == NULL) {
        return FALSE;
    }
    len = nl_wcslen(RemoteName);
    if (len < 5u || len > MAX_PATH) {
        return FALSE;
    }
    if (!IS_PATH_SEPARATOR(RemoteName[0]) || !IS_PATH_SEPARATOR(RemoteName[1])) {
        return FALSE;
    }
    if (IS_PATH_SEPARATOR(RemoteName[2])) {
        return FALSE;
    }
    if (nl_wcschr(&RemoteName[2], (WCHAR)'\\') == NULL &&
        nl_wcschr(&RemoteName[2], (WCHAR)'/') == NULL) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT BOOL NetpIsUncComputerNameValid(const WCHAR *ComputerName) {
    if (ComputerName == NULL) {
        return FALSE;
    }
    if (!IS_PATH_SEPARATOR(ComputerName[0]) || !IS_PATH_SEPARATOR(ComputerName[1])) {
        return FALSE;
    }
    return NetpIsComputerNameValid(&ComputerName[2]);
}

WASM_EXPORT BOOL NetpIsMacPrimaryGroupFieldValid(const WCHAR *MacPrimaryField) {
    const WCHAR *colon;
    DWORD group_len;
    WCHAR group[LM20_GNLEN + 1];

    if (MacPrimaryField == NULL || MacPrimaryField[0] != (WCHAR)'m') {
        return FALSE;
    }
    if (nl_wcslen(MacPrimaryField) <= 2u) {
        return FALSE;
    }
    colon = nl_wcschr(MacPrimaryField, (WCHAR)':');
    if (colon == NULL) {
        return FALSE;
    }
    group_len = (DWORD)((colon - MacPrimaryField) - 1);
    if (group_len == 0u || group_len > LM20_GNLEN) {
        return FALSE;
    }
    nl_wcsncpy(group, &MacPrimaryField[1], group_len);
    group[group_len] = 0u;
    return NetpIsGroupNameValid(group);
}

WASM_EXPORT NET_API_STATUS NetpGetPrimaryGroupFromMacField(
    const WCHAR *MacPrimaryField,
    WCHAR **GroupNamePtr
) {
    const WCHAR *colon;
    DWORD group_len;
    WCHAR group[LM20_GNLEN + 1];
    WCHAR *copy;

    if (GroupNamePtr == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    *GroupNamePtr = NULL;

    if (MacPrimaryField == NULL || MacPrimaryField[0] != (WCHAR)'m') {
        return ERROR_INVALID_PARAMETER;
    }
    if (nl_wcslen(MacPrimaryField) <= 2u) {
        return ERROR_INVALID_PARAMETER;
    }
    colon = nl_wcschr(MacPrimaryField, (WCHAR)':');
    if (colon == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    group_len = (DWORD)((colon - MacPrimaryField) - 1);
    if (group_len == 0u || group_len > LM20_GNLEN) {
        return ERROR_INVALID_PARAMETER;
    }
    nl_wcsncpy(group, &MacPrimaryField[1], group_len);
    group[group_len] = 0u;

    if (!NetpIsGroupNameValid(group)) {
        return ERROR_INVALID_PARAMETER;
    }
    copy = NetpAllocWStrFromWStr(group);
    if (copy == NULL) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    *GroupNamePtr = copy;
    return NO_ERROR;
}

/* ---- Local computer name & NetpIsRemote (ds/netapi/api/isremote.c) ---- */

static WCHAR g_local_computer_name[MAX_PATH] = { 'V', 'I', 'B', 'E', 'O', 'S', 0 };

WASM_EXPORT NET_API_STATUS NetpSetLocalComputerName(const WCHAR *ComputerName) {
    if (!NetpIsComputerNameValid(ComputerName)) {
        return NERR_InvalidComputer;
    }
    nl_wcscpy(g_local_computer_name, ComputerName);
    return NERR_Success;
}

WASM_EXPORT NET_API_STATUS NetpGetComputerName(WCHAR **ComputerNamePtr) {
    WCHAR *copy;
    if (ComputerNamePtr == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    *ComputerNamePtr = NULL;
    copy = NetpAllocWStrFromWStr(g_local_computer_name);
    if (copy == NULL) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    *ComputerNamePtr = copy;
    return NERR_Success;
}

WASM_EXPORT NET_API_STATUS NetpIsRemote(
    const WCHAR *ComputerName,
    DWORD *LocalOrRemote,
    WCHAR *CanonicalizedName,
    DWORD Flags
) {
    BOOL map_local_name = FALSE;
    LONG result = 0;
    NET_API_STATUS rc;
    WCHAR name[MAX_PATH];
    WCHAR wksta_name_canon[MAX_PATH];
    const WCHAR *canon_out;

    if (LocalOrRemote == NULL) {
        return ERROR_INVALID_PARAMETER;
    }

    if (ComputerName == NULL || ComputerName[0] == 0u) {
        if (CanonicalizedName == NULL || !(Flags & NIRFLAG_MAPLOCAL)) {
            *LocalOrRemote = (DWORD)ISLOCAL;
            return NERR_Success;
        }
        map_local_name = TRUE;
    } else {
        if (IS_PATH_SEPARATOR(ComputerName[0]) && IS_PATH_SEPARATOR(ComputerName[1])) {
            ComputerName += 2;
        }
        rc = NetpNameCanonicalize(
            NULL,
            ComputerName,
            name,
            (DWORD)sizeof(name),
            NAMETYPE_COMPUTER,
            INNCA_FLAGS_FULL_BUFLEN
        );
        if (rc != NERR_Success) {
            return rc;
        }
        canon_out = name;
    }

    rc = NetpNameCanonicalize(
        NULL,
        g_local_computer_name,
        wksta_name_canon,
        (DWORD)sizeof(wksta_name_canon),
        NAMETYPE_COMPUTER,
        INNCA_FLAGS_FULL_BUFLEN
    );
    if (rc != NERR_Success) {
        return rc;
    }

    if (map_local_name) {
        canon_out = wksta_name_canon;
        result = 0;
    } else {
        result = NetpNameCompare(
            NULL,
            name,
            wksta_name_canon,
            NAMETYPE_COMPUTER,
            INNC_FLAGS_NAMES_CANONICALIZED
        );
    }

    *LocalOrRemote = (result == 0) ? (DWORD)ISLOCAL : (DWORD)ISREMOTE;

    if (CanonicalizedName != NULL) {
        CanonicalizedName[0] = (WCHAR)'\\';
        CanonicalizedName[1] = (WCHAR)'\\';
        CanonicalizedName[2] = 0u;
        nl_wcscat(CanonicalizedName, canon_out);
    }

    return NERR_Success;
}

/* ---- NetpSplitUserName & NetpIsPrintDest ---- */

WASM_EXPORT NET_API_STATUS NetpSplitUserName(
    const WCHAR *FullUserName,
    WCHAR *DomainBuf,
    DWORD DomainBufLen,
    WCHAR *UserBuf,
    DWORD UserBufLen
) {
    const WCHAR *sep;
    DWORD dom_len = 0u;
    DWORD usr_len = 0u;
    const WCHAR *dom_ptr = NULL;
    const WCHAR *usr_ptr = NULL;

    if (FullUserName == NULL || FullUserName[0] == 0u || UserBuf == NULL) {
        return ERROR_INVALID_PARAMETER;
    }

    sep = nl_wcschr(FullUserName, (WCHAR)'\\');
    if (sep != NULL) {
        dom_ptr = FullUserName;
        dom_len = (DWORD)(sep - FullUserName);
        usr_ptr = sep + 1;
        usr_len = nl_wcslen(usr_ptr);
        if (dom_len == 0u || usr_len == 0u) {
            return ERROR_INVALID_NAME;
        }
    } else {
        sep = nl_wcschr(FullUserName, (WCHAR)'@');
        if (sep != NULL) {
            usr_ptr = FullUserName;
            usr_len = (DWORD)(sep - FullUserName);
            dom_ptr = sep + 1;
            dom_len = nl_wcslen(dom_ptr);
            if (dom_len == 0u || usr_len == 0u) {
                return ERROR_INVALID_NAME;
            }
        } else {
            usr_ptr = FullUserName;
            usr_len = nl_wcslen(FullUserName);
        }
    }

    if (UserBufLen < (usr_len + 1u) * (DWORD)sizeof(WCHAR)) {
        return NERR_BufTooSmall;
    }
    if (DomainBuf != NULL) {
        if (DomainBufLen < (dom_len + 1u) * (DWORD)sizeof(WCHAR)) {
            return NERR_BufTooSmall;
        }
        if (dom_len > 0u) {
            nl_wcsncpy(DomainBuf, dom_ptr, dom_len);
        }
        DomainBuf[dom_len] = 0u;
    }
    nl_wcsncpy(UserBuf, usr_ptr, usr_len);
    UserBuf[usr_len] = 0u;
    return NERR_Success;
}

static BOOL nl_is_port_name(const WCHAR *name, const WCHAR *prefix3) {
    if (nl_wcsnicmp(name, prefix3, 3u) != 0) {
        return FALSE;
    }
    if (name[3] < (WCHAR)'1' || name[3] > (WCHAR)'9') {
        return FALSE;
    }
    if (name[4] == 0u || (name[4] == (WCHAR)':' && name[5] == 0u)) {
        return TRUE;
    }
    return FALSE;
}

WASM_EXPORT BOOL NetpIsPrintDest(const WCHAR *DestName) {
    static const WCHAR szLpt[]  = { 'L', 'P', 'T', 0 };
    static const WCHAR szCom[]  = { 'C', 'O', 'M', 0 };
    static const WCHAR szPrn[]  = { 'P', 'R', 'N', 0 };
    static const WCHAR szPrnC[] = { 'P', 'R', 'N', ':', 0 };
    static const WCHAR szAux[]  = { 'A', 'U', 'X', 0 };
    static const WCHAR szAuxC[] = { 'A', 'U', 'X', ':', 0 };
    static const WCHAR szFile[] = { 'F', 'I', 'L', 'E', ':', 0 };

    if (DestName == NULL || DestName[0] == 0u) {
        return FALSE;
    }
    if (nl_is_port_name(DestName, szLpt) || nl_is_port_name(DestName, szCom)) {
        return TRUE;
    }
    if (nl_wcsicmp(DestName, szPrn) == 0 || nl_wcsicmp(DestName, szPrnC) == 0) {
        return TRUE;
    }
    if (nl_wcsicmp(DestName, szAux) == 0 || nl_wcsicmp(DestName, szAuxC) == 0) {
        return TRUE;
    }
    if (nl_wcsicmp(DestName, szFile) == 0) {
        return TRUE;
    }
    if (NetpIsRemoteNameValid(DestName)) {
        return TRUE;
    }
    return FALSE;
}

/* ---- Time helpers (ds/netapi/netlib/time.c) ---- */

static const int32_t g_lpdays[13] = {
    -1, 30, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 365
};

static const int32_t g_days[13] = {
    -1, 30, 58, 89, 119, 150, 180, 211, 242, 272, 303, 333, 364
};

#define NL_DAY_SEC  86400
#define NL_YEAR_SEC (365 * NL_DAY_SEC)
#define NL_DEC_SEC  315532800 /* secs in 1970-1979 */
#define NL_DAY1     4         /* Jan 1, 1970 was Thursday */
#define NL_DAY180   2         /* Jan 1, 1980 was Tuesday */

static int32_t g_tz_offset_sec = 0;

WASM_EXPORT void NetpSetLocalTimeZoneOffset(int32_t OffsetSeconds) {
    g_tz_offset_sec = OffsetSeconds;
}

WASM_EXPORT int32_t NetpLocalTimeZoneOffset(void) {
    return g_tz_offset_sec;
}

/*
 * TimeStruct9 layout matches C struct tm (9 int32 fields):
 * [0] tm_sec, [1] tm_min, [2] tm_hour, [3] tm_mday, [4] tm_mon,
 * [5] tm_year (years since 1900), [6] tm_wday, [7] tm_yday, [8] tm_isdst
 *
 * Returns 1 if date < 1980-01-01 (clamped to 1980-01-01 00:00:00), else 0.
 */
WASM_EXPORT int32_t net_gmtime(const int32_t *Time, int32_t *TimeStruct9) {
    int32_t t;
    int32_t ac;
    const int32_t *mdays;
    int32_t lpcnt;
    int32_t year;
    int32_t mon;

    if (Time == NULL || TimeStruct9 == NULL) {
        return 1;
    }
    t = *Time;
    if (t < NL_DEC_SEC) {
        TimeStruct9[0] = 0;
        TimeStruct9[1] = 0;
        TimeStruct9[2] = 0;
        TimeStruct9[3] = 1;
        TimeStruct9[4] = 0;
        TimeStruct9[5] = 80;
        TimeStruct9[6] = NL_DAY180;
        TimeStruct9[7] = 0;
        TimeStruct9[8] = 0;
        return 1;
    }

    year = t / NL_YEAR_SEC;
    lpcnt = (year + 1) / 4;
    ac = (t % NL_YEAR_SEC) - lpcnt * NL_DAY_SEC;

    while (ac < 0) {
        ac += NL_YEAR_SEC;
        if (((year + 1) % 4) == 0) {
            ac += NL_DAY_SEC;
            lpcnt--;
        }
        year--;
    }

    year += 1970;
    if ((year % 4 == 0) && ((year % 100 != 0) || (year % 400 == 0))) {
        mdays = g_lpdays;
    } else {
        mdays = g_days;
    }

    TimeStruct9[5] = year - 1900;
    TimeStruct9[7] = ac / NL_DAY_SEC;
    ac %= NL_DAY_SEC;
    for (mon = 1; mdays[mon] < TimeStruct9[7]; mon++) {
    }
    TimeStruct9[4] = mon - 1;
    TimeStruct9[3] = TimeStruct9[7] - mdays[mon - 1];
    TimeStruct9[2] = ac / 3600;
    ac %= 3600;
    TimeStruct9[1] = ac / 60;
    TimeStruct9[0] = ac % 60;
    TimeStruct9[6] = ((TimeStruct9[5] - 70) * 365 + lpcnt + TimeStruct9[7] + NL_DAY1) % 7;
    TimeStruct9[8] = 0;
    return 0;
}

WASM_EXPORT void NetpGmtTimeToLocalTime(DWORD GmtTime, DWORD *LocalTime) {
    if (LocalTime == NULL) {
        return;
    }
    if (GmtTime == 0u || GmtTime == 0xFFFFFFFFu) {
        *LocalTime = GmtTime;
    } else {
        *LocalTime = (DWORD)((int32_t)GmtTime - g_tz_offset_sec);
    }
}

WASM_EXPORT void NetpLocalTimeToGmtTime(DWORD LocalTime, DWORD *GmtTime) {
    if (GmtTime == NULL) {
        return;
    }
    if (LocalTime == 0u || LocalTime == 0xFFFFFFFFu) {
        *GmtTime = LocalTime;
    } else {
        *GmtTime = (DWORD)((int32_t)LocalTime + g_tz_offset_sec);
    }
}

static BOOL nl_is_leap_year(int32_t year) {
    return (year % 4 == 0) && ((year % 100 != 0) || (year % 400 == 0));
}

/*
 * SystemTime8 layout matches Win32 SYSTEMTIME (8 WORD fields):
 * [0] wYear, [1] wMonth, [2] wDayOfWeek, [3] wDay,
 * [4] wHour, [5] wMinute, [6] wSecond, [7] wMilliseconds.
 */
WASM_EXPORT NET_API_STATUS NetpSystemTimeToGmtTime(const WORD *SystemTime8, DWORD *GmtTime) {
    static const int32_t dim[12] = { 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31 };
    int32_t year, month, day, hour, minute, second;
    int32_t max_day;
    int64_t days = 0;
    int32_t y, m;

    if (SystemTime8 == NULL || GmtTime == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    year   = (int32_t)SystemTime8[0];
    month  = (int32_t)SystemTime8[1];
    day    = (int32_t)SystemTime8[3];
    hour   = (int32_t)SystemTime8[4];
    minute = (int32_t)SystemTime8[5];
    second = (int32_t)SystemTime8[6];

    if (year < 1970 || year > 2106 || month < 1 || month > 12) {
        return NERR_InternalError;
    }
    max_day = dim[month - 1];
    if (month == 2 && nl_is_leap_year(year)) {
        max_day = 29;
    }
    if (day < 1 || day > max_day || hour > 23 || minute > 59 || second > 59) {
        return NERR_InternalError;
    }

    for (y = 1970; y < year; y++) {
        days += nl_is_leap_year(y) ? 366 : 365;
    }
    for (m = 1; m < month; m++) {
        days += dim[m - 1];
        if (m == 2 && nl_is_leap_year(year)) {
            days += 1;
        }
    }
    days += (day - 1);

    {
        int64_t total = days * 86400LL + (int64_t)hour * 3600LL + (int64_t)minute * 60LL + (int64_t)second;
        if (total < 0 || total > 0xFFFFFFFFLL) {
            return NERR_InternalError;
        }
        *GmtTime = (DWORD)total;
    }
    return NERR_Success;
}
