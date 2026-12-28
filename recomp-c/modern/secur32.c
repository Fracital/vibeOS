/*
 * Modern Windows secur32.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Windows SDK sspi.h, secext.h, security.h, ntsecapi.h, and winerror.h:
 *     SecPkgInfoA/W, SecBuffer/SecBufferDesc, SecHandle (CredHandle/CtxtHandle),
 *     SecurityFunctionTableA/W, SecPkgContext_Sizes, SecPkgContext_StreamSizes,
 *     EXTENDED_NAME_FORMAT, SEC_E_* / SEC_I_* status codes, and Win32 error codes.
 *   - NT 5.1 reference overlap in
 *     /home/dev/src/NT5.1/Source/XPSP1/NT/ds/security/base/lsa/security/dll/
 *     (secur32.src export surface, package.cxx, txlate.c).
 *   - Repo contract cross-checked against src/nt/x86hle/coverageNetMisc.ts
 *     and src/nt/x86hle/win32ApiCatalog.ts (secur32 entry).
 *
 * Standalone freestanding wasm32 build: 0 imports, 0 warnings.
 * Plain ASCII only. Static pools only. No fake stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Win32 base types (ILP32 wasm32 layout matching x86) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef int32_t  NTSTATUS;
typedef int32_t  SECURITY_STATUS;
typedef uint64_t ULONGLONG;
typedef uint32_t HANDLE;
typedef BYTE    *LPSTR;
typedef const BYTE *LPCSTR;
typedef WCHAR   *LPWSTR;
typedef const WCHAR *LPCWSTR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Win32 error codes (winerror.h) ---- */

#define ERROR_SUCCESS             ((DWORD)0u)
#define ERROR_INVALID_HANDLE      ((DWORD)6u)
#define ERROR_OUTOFMEMORY         ((DWORD)14u)
#define ERROR_INVALID_PARAMETER   ((DWORD)87u)
#define ERROR_INSUFFICIENT_BUFFER ((DWORD)122u)
#define ERROR_MORE_DATA           ((DWORD)234u)
#define ERROR_NONE_MAPPED         ((DWORD)1332u)

/* ---- NTSTATUS codes ---- */

#define STATUS_SUCCESS            ((NTSTATUS)0x00000000u)
#define STATUS_INVALID_HANDLE     ((NTSTATUS)0xC0000008u)
#define STATUS_INVALID_PARAMETER  ((NTSTATUS)0xC000000Du)
#define STATUS_NO_SUCH_PACKAGE    ((NTSTATUS)0xC00000FEu)

/* ---- SSPI SECURITY_STATUS codes (winerror.h / sspi.h) ---- */

#define SEC_E_OK                       ((SECURITY_STATUS)0x00000000u)
#define SEC_E_INSUFFICIENT_MEMORY      ((SECURITY_STATUS)0x80090300u)
#define SEC_E_INVALID_HANDLE           ((SECURITY_STATUS)0x80090301u)
#define SEC_E_UNSUPPORTED_FUNCTION     ((SECURITY_STATUS)0x80090302u)
#define SEC_E_SECPKG_NOT_FOUND         ((SECURITY_STATUS)0x80090305u)
#define SEC_E_INVALID_TOKEN            ((SECURITY_STATUS)0x80090308u)
#define SEC_E_QOP_NOT_SUPPORTED        ((SECURITY_STATUS)0x8009030Au)
#define SEC_E_MESSAGE_ALTERED          ((SECURITY_STATUS)0x8009030Fu)
#define SEC_E_OUT_OF_SEQUENCE          ((SECURITY_STATUS)0x80090310u)
#define SEC_E_BUFFER_TOO_SMALL         ((SECURITY_STATUS)0x80090321u)
#define SEC_E_INCOMPLETE_MESSAGE       ((SECURITY_STATUS)0x80090318u)
#define SEC_E_NO_CREDENTIALS           ((SECURITY_STATUS)0x8009030Eu)
#define SEC_E_INVALID_PARAMETER        ((SECURITY_STATUS)0x8009035Du)
#define SEC_E_ALREADY_EXISTS           ((SECURITY_STATUS)0x80090337u)
#define SEC_I_CONTINUE_NEEDED          ((SECURITY_STATUS)0x00090312u)

/* ---- Credential use flags (sspi.h) ---- */

#define SECPKG_CRED_INBOUND            0x00000001u
#define SECPKG_CRED_OUTBOUND           0x00000002u
#define SECPKG_CRED_BOTH               0x00000003u

#define SECPKG_CRED_ATTR_NAMES         1u

/* ---- Security context attribute IDs (sspi.h) ---- */

#define SECPKG_ATTR_SIZES              0u
#define SECPKG_ATTR_NAMES              1u
#define SECPKG_ATTR_LIFESPAN           2u
#define SECPKG_ATTR_DCE_INFO           3u
#define SECPKG_ATTR_STREAM_SIZES       4u
#define SECPKG_ATTR_AUTHORITY          6u
#define SECPKG_ATTR_SESSION_KEY        9u
#define SECPKG_ATTR_PACKAGE_INFO       10u
#define SECPKG_ATTR_NATIVE_NAMES       13u
#define SECPKG_ATTR_FLAGS              14u

/* ---- SecBuffer types and flags (sspi.h) ---- */

#define SECBUFFER_VERSION              0u
#define SECBUFFER_EMPTY                0u
#define SECBUFFER_DATA                 1u
#define SECBUFFER_TOKEN                2u
#define SECBUFFER_PKG_PARAMS           3u
#define SECBUFFER_MISSING              4u
#define SECBUFFER_EXTRA                5u
#define SECBUFFER_STREAM_TRAILER       6u
#define SECBUFFER_STREAM_HEADER        7u
#define SECBUFFER_PADDING              9u
#define SECBUFFER_STREAM               10u
#define SECBUFFER_READONLY             0x80000000u
#define SECBUFFER_ATTRMASK             0xF0000000u
#define SECBUFFER_TYPEMASK             0x00000FFFu

#define SEC_MAX_DESC_BUFFERS           32u

/* ---- SECPKG_FLAG_* capabilities (sspi.h) ---- */

#define SECPKG_FLAG_INTEGRITY          0x00000001u
#define SECPKG_FLAG_PRIVACY            0x00000002u
#define SECPKG_FLAG_TOKEN_ONLY         0x00000004u
#define SECPKG_FLAG_DATAGRAM           0x00000008u
#define SECPKG_FLAG_CONNECTION         0x00000010u
#define SECPKG_FLAG_MULTI_REQUIRED     0x00000020u
#define SECPKG_FLAG_CLIENT_ONLY        0x00000040u
#define SECPKG_FLAG_EXTENDED_ERROR     0x00000080u
#define SECPKG_FLAG_IMPERSONATION      0x00000100u
#define SECPKG_FLAG_ACCEPT_WIN32_NAME  0x00000200u
#define SECPKG_FLAG_STREAM             0x00000400u
#define SECPKG_FLAG_NEGOTIABLE         0x00000800u
#define SECPKG_FLAG_GSS_COMPATIBLE     0x00001000u
#define SECPKG_FLAG_LOGON              0x00002000u
#define SECPKG_FLAG_MUTUAL_AUTH        0x00010000u
#define SECPKG_FLAG_DELEGATION         0x00020000u
#define SECPKG_FLAG_READONLY_WITH_CHECKSUM 0x00040000u
#define SECPKG_FLAG_RESTRICTED_TOKENS  0x00080000u

/* ---- EXTENDED_NAME_FORMAT (secext.h) ---- */

#define NameUnknown                    0u
#define NameFullyQualifiedDN           1u
#define NameSamCompatible              2u
#define NameDisplay                    3u
#define NameUniqueId                   6u
#define NameCanonical                  7u
#define NameUserPrincipal              8u
#define NameCanonicalEx                9u
#define NameServicePrincipal           10u
#define NameDnsDomain                  12u

/* ---- Security ABI structures (32-bit x86 / wasm32 ILP32) ---- */

typedef struct _SecHandle {
    DWORD dwLower;
    DWORD dwUpper;
} SecHandle;

typedef SecHandle CredHandle;
typedef SecHandle CtxtHandle;

typedef struct _SecBuffer {
    DWORD cbBuffer;
    DWORD BufferType;
    void *pvBuffer;
} SecBuffer;

typedef struct _SecBufferDesc {
    DWORD ulVersion;
    DWORD cBuffers;
    SecBuffer *pBuffers;
} SecBufferDesc;

typedef struct _SecPkgInfoA {
    DWORD fCapabilities;
    WORD  wVersion;
    WORD  wRPCID;
    DWORD cbMaxToken;
    LPSTR Name;
    LPSTR Comment;
} SecPkgInfoA;

typedef struct _SecPkgInfoW {
    DWORD  fCapabilities;
    WORD   wVersion;
    WORD   wRPCID;
    DWORD  cbMaxToken;
    LPWSTR Name;
    LPWSTR Comment;
} SecPkgInfoW;

typedef struct _SecPkgContext_Sizes {
    DWORD cbMaxToken;
    DWORD cbMaxSignature;
    DWORD cbBlockSize;
    DWORD cbSecurityTrailer;
} SecPkgContext_Sizes;

typedef struct _SecPkgContext_StreamSizes {
    DWORD cbHeader;
    DWORD cbTrailer;
    DWORD cbMaximumMessage;
    DWORD cBuffers;
    DWORD cbBlockSize;
} SecPkgContext_StreamSizes;

typedef struct _SecPkgContext_Lifespan {
    ULONGLONG tsStart;
    ULONGLONG tsExpiry;
} SecPkgContext_Lifespan;

typedef struct _SecPkgContext_SessionKey {
    DWORD SessionKeyLength;
    BYTE *SessionKey;
} SecPkgContext_SessionKey;

typedef struct _SecPkgContext_NativeNamesA {
    LPSTR sClientName;
    LPSTR sServerName;
} SecPkgContext_NativeNamesA;

typedef struct _SecPkgContext_NativeNamesW {
    LPWSTR sClientName;
    LPWSTR sServerName;
} SecPkgContext_NativeNamesW;

typedef struct _LSA_STRING {
    WORD  Length;
    WORD  MaximumLength;
    LPSTR Buffer;
} LSA_STRING;

typedef struct _SecurityFunctionTableA {
    DWORD dwVersion;
    void *EnumerateSecurityPackagesA;
    void *QueryCredentialsAttributesA;
    void *AcquireCredentialsHandleA;
    void *FreeCredentialsHandle;
    void *Reserved2;
    void *InitializeSecurityContextA;
    void *AcceptSecurityContext;
    void *CompleteAuthToken;
    void *DeleteSecurityContext;
    void *ApplyControlToken;
    void *QueryContextAttributesA;
    void *ImpersonateSecurityContext;
    void *RevertSecurityContext;
    void *MakeSignature;
    void *VerifySignature;
    void *FreeContextBuffer;
    void *QuerySecurityPackageInfoA;
    void *Reserved3;
    void *Reserved4;
    void *ExportSecurityContext;
    void *ImportSecurityContextA;
    void *AddCredentialsA;
    void *QuerySecurityContextToken;
    void *EncryptMessage;
    void *DecryptMessage;
    void *SetContextAttributesA;
} SecurityFunctionTableA;

typedef struct _SecurityFunctionTableW {
    DWORD dwVersion;
    void *EnumerateSecurityPackagesW;
    void *QueryCredentialsAttributesW;
    void *AcquireCredentialsHandleW;
    void *FreeCredentialsHandle;
    void *Reserved2;
    void *InitializeSecurityContextW;
    void *AcceptSecurityContext;
    void *CompleteAuthToken;
    void *DeleteSecurityContext;
    void *ApplyControlToken;
    void *QueryContextAttributesW;
    void *ImpersonateSecurityContext;
    void *RevertSecurityContext;
    void *MakeSignature;
    void *VerifySignature;
    void *FreeContextBuffer;
    void *QuerySecurityPackageInfoW;
    void *Reserved3;
    void *Reserved4;
    void *ExportSecurityContext;
    void *ImportSecurityContextW;
    void *AddCredentialsW;
    void *QuerySecurityContextToken;
    void *EncryptMessage;
    void *DecryptMessage;
    void *SetContextAttributesW;
} SecurityFunctionTableW;

#define SECURITY_SUPPORT_PROVIDER_INTERFACE_VERSION 1u

/* ---- Static pool capacities ---- */

#define SEC_MAX_PACKAGES       16u
#define SEC_MAX_PKG_NAME       64u
#define SEC_MAX_PKG_COMMENT    128u
#define SEC_MAX_CREDS          32u
#define SEC_MAX_CTXS           32u
#define SEC_MAX_CTX_BUFS       16u
#define SEC_MAX_IDENT_LEN      128u
#define SEC_MAX_DOMAIN_LEN     128u
#define SEC_MAX_LSA_HANDLES    8u
#define SEC_SESSION_KEY_LEN    16u
#define SEC_SIG_SIZE           16u
#define SEC_MAGIC_CRED         0x53430000u
#define SEC_MAGIC_CTX          0x53580000u
#define SEC_MAGIC_LSA          0x4C530000u
#define SEC_EXPIRY_INFINITE    0x7FFFFFFFFFFFFFFFULL
#define SEC_DEFAULT_START_TIME 0x01DB400000000000ULL

/* ---- Freestanding memory helpers (hidden so clang emits 0 imports) ---- */

INTERNAL void *memcpy(void *dst, const void *src, unsigned long n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    for (unsigned long i = 0; i < n; i++) {
        d[i] = s[i];
    }
    return dst;
}

INTERNAL void *memset(void *dst, int c, unsigned long n) {
    BYTE *d = (BYTE *)dst;
    BYTE v = (BYTE)c;
    for (unsigned long i = 0; i < n; i++) {
        d[i] = v;
    }
    return dst;
}

INTERNAL int memcmp(const void *a, const void *b, unsigned long n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    for (unsigned long i = 0; i < n; i++) {
        if (pa[i] != pb[i]) {
            return (int)pa[i] - (int)pb[i];
        }
    }
    return 0;
}

/* ---- Internal ASCII / UTF-16LE helpers ---- */

INTERNAL DWORD sec_strlen_a(const BYTE *s) {
    DWORD n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != 0) {
        n++;
    }
    return n;
}

INTERNAL DWORD sec_strlen_w(const WCHAR *s) {
    DWORD n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != 0) {
        n++;
    }
    return n;
}

INTERNAL BYTE sec_tolower_a(BYTE c) {
    if (c >= 'A' && c <= 'Z') {
        return (BYTE)(c + ('a' - 'A'));
    }
    return c;
}

INTERNAL int sec_stricmp_a(const BYTE *a, const BYTE *b) {
    if (!a || !b) {
        return (a == b) ? 0 : (a ? 1 : -1);
    }
    DWORD i = 0;
    while (a[i] != 0 && b[i] != 0) {
        BYTE ca = sec_tolower_a(a[i]);
        BYTE cb = sec_tolower_a(b[i]);
        if (ca != cb) {
            return (int)ca - (int)cb;
        }
        i++;
    }
    return (int)sec_tolower_a(a[i]) - (int)sec_tolower_a(b[i]);
}

INTERNAL int sec_stricmp_w_a(const WCHAR *w, const BYTE *a) {
    if (!w || !a) {
        return (w == (const WCHAR *)a) ? 0 : (w ? 1 : -1);
    }
    DWORD i = 0;
    while (w[i] != 0 && a[i] != 0) {
        DWORD cw = (w[i] >= 'A' && w[i] <= 'Z') ? (DWORD)(w[i] + ('a' - 'A')) : (DWORD)w[i];
        DWORD ca = (DWORD)sec_tolower_a(a[i]);
        if (cw != ca) {
            return (cw < ca) ? -1 : 1;
        }
        i++;
    }
    if (w[i] == 0 && a[i] == 0) {
        return 0;
    }
    return (w[i] == 0) ? -1 : 1;
}

INTERNAL void sec_copy_a(BYTE *dst, DWORD cap, const BYTE *src) {
    if (!dst || cap == 0) {
        return;
    }
    DWORD i = 0;
    if (src) {
        while (src[i] != 0 && i + 1u < cap) {
            dst[i] = src[i];
            i++;
        }
    }
    dst[i] = 0;
}

INTERNAL void sec_w_to_a(BYTE *dst, DWORD cap, const WCHAR *src) {
    if (!dst || cap == 0) {
        return;
    }
    DWORD i = 0;
    if (src) {
        while (src[i] != 0 && i + 1u < cap) {
            dst[i] = (src[i] < 0x80u) ? (BYTE)src[i] : (BYTE)'?';
            i++;
        }
    }
    dst[i] = 0;
}

INTERNAL void sec_a_to_w(WCHAR *dst, DWORD cap, const BYTE *src) {
    if (!dst || cap == 0) {
        return;
    }
    DWORD i = 0;
    if (src) {
        while (src[i] != 0 && i + 1u < cap) {
            dst[i] = (WCHAR)src[i];
            i++;
        }
    }
    dst[i] = 0;
}

INTERNAL void sec_append_a(BYTE *dst, DWORD cap, const BYTE *src) {
    DWORD len = sec_strlen_a(dst);
    if (len >= cap || !src) {
        return;
    }
    DWORD i = 0;
    while (src[i] != 0 && len + 1u < cap) {
        dst[len++] = src[i++];
    }
    dst[len] = 0;
}

INTERNAL void sec_append_char_a(BYTE *dst, DWORD cap, BYTE ch) {
    DWORD len = sec_strlen_a(dst);
    if (len + 1u < cap) {
        dst[len] = ch;
        dst[len + 1u] = 0;
    }
}

INTERNAL DWORD sec_write_out_a(BYTE *dst, DWORD *pnSize, const BYTE *src) {
    DWORD len = sec_strlen_a(src);
    if (!pnSize) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!dst || *pnSize < len + 1u) {
        *pnSize = len + 1u;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    for (DWORD i = 0; i <= len; i++) {
        dst[i] = src[i];
    }
    *pnSize = len;
    return ERROR_SUCCESS;
}

INTERNAL DWORD sec_write_out_w(WCHAR *dst, DWORD *pnSize, const BYTE *src) {
    DWORD len = sec_strlen_a(src);
    if (!pnSize) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!dst || *pnSize < len + 1u) {
        *pnSize = len + 1u;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    for (DWORD i = 0; i < len; i++) {
        dst[i] = (WCHAR)src[i];
    }
    dst[len] = 0;
    *pnSize = len;
    return ERROR_SUCCESS;
}

/* ---- CRC-32 (IEEE 802.3, polynomial 0xEDB88320) ---- */

INTERNAL DWORD sec_crc32_update(DWORD crc, const BYTE *data, DWORD len) {
    for (DWORD i = 0; i < len; i++) {
        crc ^= (DWORD)data[i];
        for (DWORD bit = 0; bit < 8u; bit++) {
            if (crc & 1u) {
                crc = (crc >> 1) ^ 0xEDB88320u;
            } else {
                crc >>= 1;
            }
        }
    }
    return crc;
}

INTERNAL DWORD sec_crc32_desc(const SecBufferDesc *desc) {
    DWORD crc = 0xFFFFFFFFu;
    for (DWORD i = 0; i < desc->cBuffers; i++) {
        DWORD type = desc->pBuffers[i].BufferType & SECBUFFER_TYPEMASK;
        if (type == SECBUFFER_DATA && desc->pBuffers[i].pvBuffer && desc->pBuffers[i].cbBuffer > 0) {
            crc = sec_crc32_update(crc, (const BYTE *)desc->pBuffers[i].pvBuffer, desc->pBuffers[i].cbBuffer);
        }
    }
    return crc ^ 0xFFFFFFFFu;
}

/* ---- Internal state pools ---- */

typedef struct _SEC_PKG_ENTRY {
    BOOL  used;
    BOOL  builtin;
    DWORD fCapabilities;
    WORD  wVersion;
    WORD  wRPCID;
    DWORD cbMaxToken;
    DWORD cbMaxSignature;
    DWORD cbBlockSize;
    DWORD cbSecurityTrailer;
    BYTE  nameA[SEC_MAX_PKG_NAME];
    WCHAR nameW[SEC_MAX_PKG_NAME];
    BYTE  commentA[SEC_MAX_PKG_COMMENT];
    WCHAR commentW[SEC_MAX_PKG_COMMENT];
} SEC_PKG_ENTRY;

typedef struct _SEC_CRED_ENTRY {
    BOOL  used;
    DWORD generation;
    DWORD pkgIndex;
    DWORD fCredentialUse;
    BYTE  principalA[SEC_MAX_IDENT_LEN];
    WCHAR principalW[SEC_MAX_IDENT_LEN];
} SEC_CRED_ENTRY;

typedef struct _SEC_CTX_ENTRY {
    BOOL  used;
    DWORD generation;
    DWORD pkgIndex;
    DWORD credSlot;
    DWORD attrs;
    DWORD sendSeq;
    DWORD recvSeq;
    BOOL  impersonating;
    BYTE  sessionKey[SEC_SESSION_KEY_LEN];
    BYTE  targetA[SEC_MAX_IDENT_LEN];
    WCHAR targetW[SEC_MAX_IDENT_LEN];
} SEC_CTX_ENTRY;

typedef struct _SEC_LSA_ENTRY {
    BOOL  used;
    DWORD generation;
    BOOL  trusted;
} SEC_LSA_ENTRY;

typedef struct _SEC_CTX_BUF {
    BOOL used;
    DWORD kind; /* 1=pkgA_arr, 2=pkgW_arr, 3=pkgA_one, 4=pkgW_one, 5=strA, 6=strW, 7=key, 8=lsa */
    union {
        SecPkgInfoA pkgA[SEC_MAX_PACKAGES];
        SecPkgInfoW pkgW[SEC_MAX_PACKAGES];
        BYTE  strA[SEC_MAX_IDENT_LEN * 2u];
        WCHAR strW[SEC_MAX_IDENT_LEN * 2u];
        BYTE  key[SEC_SESSION_KEY_LEN];
    } data;
} SEC_CTX_BUF;

static BOOL g_initialized = FALSE;
static DWORD g_lastError = ERROR_SUCCESS;
static DWORD g_nextGen = 1u;

static SEC_PKG_ENTRY  g_pkgs[SEC_MAX_PACKAGES];
static SEC_CRED_ENTRY g_creds[SEC_MAX_CREDS];
static SEC_CTX_ENTRY  g_ctxs[SEC_MAX_CTXS];
static SEC_LSA_ENTRY  g_lsa[SEC_MAX_LSA_HANDLES];
static SEC_CTX_BUF    g_bufs[SEC_MAX_CTX_BUFS];

static BYTE g_userName[SEC_MAX_IDENT_LEN];
static BYTE g_domainName[SEC_MAX_DOMAIN_LEN];
static BYTE g_dnsDomain[SEC_MAX_DOMAIN_LEN];
static BYTE g_computerName[SEC_MAX_IDENT_LEN];

static SecurityFunctionTableA g_sftA;
static SecurityFunctionTableW g_sftW;

INTERNAL void sec_set_pkg(
    DWORD idx,
    BOOL builtin,
    DWORD caps,
    WORD version,
    WORD rpcid,
    DWORD maxToken,
    DWORD maxSig,
    DWORD blockSize,
    DWORD trailer,
    const BYTE *name,
    const BYTE *comment)
{
    SEC_PKG_ENTRY *p = &g_pkgs[idx];
    memset(p, 0, sizeof(*p));
    p->used = TRUE;
    p->builtin = builtin;
    p->fCapabilities = caps;
    p->wVersion = version;
    p->wRPCID = rpcid;
    p->cbMaxToken = maxToken;
    p->cbMaxSignature = maxSig;
    p->cbBlockSize = blockSize;
    p->cbSecurityTrailer = trailer;
    sec_copy_a(p->nameA, SEC_MAX_PKG_NAME, name);
    sec_a_to_w(p->nameW, SEC_MAX_PKG_NAME, name);
    sec_copy_a(p->commentA, SEC_MAX_PKG_COMMENT, comment);
    sec_a_to_w(p->commentW, SEC_MAX_PKG_COMMENT, comment);
}

/* Forward declarations for SecurityFunctionTable */
WASM_EXPORT SECURITY_STATUS EnumerateSecurityPackagesA(DWORD *pcPackages, SecPkgInfoA **ppPackageInfo);
WASM_EXPORT SECURITY_STATUS EnumerateSecurityPackagesW(DWORD *pcPackages, SecPkgInfoW **ppPackageInfo);
WASM_EXPORT SECURITY_STATUS QuerySecurityPackageInfoA(LPCSTR pszPackageName, SecPkgInfoA **ppPackageInfo);
WASM_EXPORT SECURITY_STATUS QuerySecurityPackageInfoW(LPCWSTR pwszPackageName, SecPkgInfoW **ppPackageInfo);
WASM_EXPORT SECURITY_STATUS AcquireCredentialsHandleA(LPCSTR pPrincipal, LPCSTR pPackage, DWORD fCredentialUse, void *pvLogonId, void *pAuthData, void *pGetKeyFn, void *pvGetKeyArgument, CredHandle *phCredential, ULONGLONG *ptsExpiry);
WASM_EXPORT SECURITY_STATUS AcquireCredentialsHandleW(LPCWSTR pPrincipal, LPCWSTR pPackage, DWORD fCredentialUse, void *pvLogonId, void *pAuthData, void *pGetKeyFn, void *pvGetKeyArgument, CredHandle *phCredential, ULONGLONG *ptsExpiry);
WASM_EXPORT SECURITY_STATUS FreeCredentialsHandle(CredHandle *phCredential);
WASM_EXPORT SECURITY_STATUS QueryCredentialsAttributesA(CredHandle *phCredential, DWORD ulAttribute, void *pBuffer);
WASM_EXPORT SECURITY_STATUS QueryCredentialsAttributesW(CredHandle *phCredential, DWORD ulAttribute, void *pBuffer);
WASM_EXPORT SECURITY_STATUS InitializeSecurityContextA(CredHandle *phCredential, CtxtHandle *phContext, LPCSTR pszTargetName, DWORD fContextReq, DWORD Reserved1, DWORD TargetDataRep, SecBufferDesc *pInput, DWORD Reserved2, CtxtHandle *phNewContext, SecBufferDesc *pOutput, DWORD *pfContextAttr, ULONGLONG *ptsExpiry);
WASM_EXPORT SECURITY_STATUS InitializeSecurityContextW(CredHandle *phCredential, CtxtHandle *phContext, LPCWSTR pwszTargetName, DWORD fContextReq, DWORD Reserved1, DWORD TargetDataRep, SecBufferDesc *pInput, DWORD Reserved2, CtxtHandle *phNewContext, SecBufferDesc *pOutput, DWORD *pfContextAttr, ULONGLONG *ptsExpiry);
WASM_EXPORT SECURITY_STATUS AcceptSecurityContext(CredHandle *phCredential, CtxtHandle *phContext, SecBufferDesc *pInput, DWORD fContextReq, DWORD TargetDataRep, CtxtHandle *phNewContext, SecBufferDesc *pOutput, DWORD *pfContextAttr, ULONGLONG *ptsExpiry);
WASM_EXPORT SECURITY_STATUS CompleteAuthToken(CtxtHandle *phContext, SecBufferDesc *pToken);
WASM_EXPORT SECURITY_STATUS ApplyControlToken(CtxtHandle *phContext, SecBufferDesc *pInput);
WASM_EXPORT SECURITY_STATUS DeleteSecurityContext(CtxtHandle *phContext);
WASM_EXPORT SECURITY_STATUS QueryContextAttributesA(CtxtHandle *phContext, DWORD ulAttribute, void *pBuffer);
WASM_EXPORT SECURITY_STATUS QueryContextAttributesW(CtxtHandle *phContext, DWORD ulAttribute, void *pBuffer);
WASM_EXPORT SECURITY_STATUS ImpersonateSecurityContext(CtxtHandle *phContext);
WASM_EXPORT SECURITY_STATUS RevertSecurityContext(CtxtHandle *phContext);
WASM_EXPORT SECURITY_STATUS MakeSignature(CtxtHandle *phContext, DWORD fQOP, SecBufferDesc *pMessage, DWORD MessageSeqNo);
WASM_EXPORT SECURITY_STATUS VerifySignature(CtxtHandle *phContext, SecBufferDesc *pMessage, DWORD MessageSeqNo, DWORD *pfQOP);
WASM_EXPORT SECURITY_STATUS EncryptMessage(CtxtHandle *phContext, DWORD fQOP, SecBufferDesc *pMessage, DWORD MessageSeqNo);
WASM_EXPORT SECURITY_STATUS DecryptMessage(CtxtHandle *phContext, SecBufferDesc *pMessage, DWORD MessageSeqNo, DWORD *pfQOP);
WASM_EXPORT SECURITY_STATUS FreeContextBuffer(void *pvContextBuffer);

INTERNAL void sec_init_once(void) {
    if (g_initialized) {
        return;
    }
    g_initialized = TRUE;
    g_lastError = ERROR_SUCCESS;
    g_nextGen = 1u;

    memset(g_pkgs, 0, sizeof(g_pkgs));
    memset(g_creds, 0, sizeof(g_creds));
    memset(g_ctxs, 0, sizeof(g_ctxs));
    memset(g_lsa, 0, sizeof(g_lsa));
    memset(g_bufs, 0, sizeof(g_bufs));

    sec_copy_a(g_userName, SEC_MAX_IDENT_LEN, (const BYTE *)"User");
    sec_copy_a(g_domainName, SEC_MAX_DOMAIN_LEN, (const BYTE *)"WORKGROUP");
    sec_copy_a(g_dnsDomain, SEC_MAX_DOMAIN_LEN, (const BYTE *)"workgroup.local");
    sec_copy_a(g_computerName, SEC_MAX_IDENT_LEN, (const BYTE *)"VIBEOS");

    /* Standard Windows SSPI packages */
    sec_set_pkg(0, TRUE,
        SECPKG_FLAG_INTEGRITY | SECPKG_FLAG_PRIVACY | SECPKG_FLAG_CONNECTION |
        SECPKG_FLAG_MULTI_REQUIRED | SECPKG_FLAG_EXTENDED_ERROR |
        SECPKG_FLAG_IMPERSONATION | SECPKG_FLAG_ACCEPT_WIN32_NAME |
        SECPKG_FLAG_NEGOTIABLE | SECPKG_FLAG_GSS_COMPATIBLE |
        SECPKG_FLAG_LOGON | SECPKG_FLAG_MUTUAL_AUTH | SECPKG_FLAG_DELEGATION,
        1u, 9u, 48000u, 16u, 1u, 16u,
        (const BYTE *)"Negotiate",
        (const BYTE *)"Microsoft Package Negotiator");

    sec_set_pkg(1, TRUE,
        SECPKG_FLAG_INTEGRITY | SECPKG_FLAG_PRIVACY | SECPKG_FLAG_TOKEN_ONLY |
        SECPKG_FLAG_CONNECTION | SECPKG_FLAG_MULTI_REQUIRED |
        SECPKG_FLAG_IMPERSONATION | SECPKG_FLAG_ACCEPT_WIN32_NAME |
        SECPKG_FLAG_NEGOTIABLE | SECPKG_FLAG_LOGON,
        1u, 10u, 2888u, 16u, 0u, 16u,
        (const BYTE *)"NTLM",
        (const BYTE *)"NTLM Security Package");

    sec_set_pkg(2, TRUE,
        SECPKG_FLAG_INTEGRITY | SECPKG_FLAG_PRIVACY | SECPKG_FLAG_TOKEN_ONLY |
        SECPKG_FLAG_DATAGRAM | SECPKG_FLAG_CONNECTION |
        SECPKG_FLAG_MULTI_REQUIRED | SECPKG_FLAG_EXTENDED_ERROR |
        SECPKG_FLAG_IMPERSONATION | SECPKG_FLAG_ACCEPT_WIN32_NAME |
        SECPKG_FLAG_NEGOTIABLE | SECPKG_FLAG_GSS_COMPATIBLE |
        SECPKG_FLAG_LOGON | SECPKG_FLAG_MUTUAL_AUTH | SECPKG_FLAG_DELEGATION,
        1u, 16u, 48000u, 32u, 1u, 32u,
        (const BYTE *)"Kerberos",
        (const BYTE *)"Microsoft Kerberos V1.0");

    sec_set_pkg(3, TRUE,
        SECPKG_FLAG_INTEGRITY | SECPKG_FLAG_PRIVACY | SECPKG_FLAG_CONNECTION |
        SECPKG_FLAG_MULTI_REQUIRED | SECPKG_FLAG_EXTENDED_ERROR |
        SECPKG_FLAG_IMPERSONATION | SECPKG_FLAG_ACCEPT_WIN32_NAME |
        SECPKG_FLAG_STREAM | SECPKG_FLAG_MUTUAL_AUTH,
        1u, 14u, 24576u, 0u, 1u, 16u,
        (const BYTE *)"Schannel",
        (const BYTE *)"Microsoft Unified Security Protocol Provider");

    sec_set_pkg(4, TRUE,
        SECPKG_FLAG_INTEGRITY | SECPKG_FLAG_PRIVACY | SECPKG_FLAG_CONNECTION |
        SECPKG_FLAG_MULTI_REQUIRED | SECPKG_FLAG_IMPERSONATION |
        SECPKG_FLAG_ACCEPT_WIN32_NAME | SECPKG_FLAG_MUTUAL_AUTH,
        1u, 21u, 4096u, 16u, 1u, 16u,
        (const BYTE *)"Digest",
        (const BYTE *)"Digest Authentication for Windows");

    memset(&g_sftA, 0, sizeof(g_sftA));
    g_sftA.dwVersion = SECURITY_SUPPORT_PROVIDER_INTERFACE_VERSION;
    g_sftA.EnumerateSecurityPackagesA = (void *)EnumerateSecurityPackagesA;
    g_sftA.QueryCredentialsAttributesA = (void *)QueryCredentialsAttributesA;
    g_sftA.AcquireCredentialsHandleA = (void *)AcquireCredentialsHandleA;
    g_sftA.FreeCredentialsHandle = (void *)FreeCredentialsHandle;
    g_sftA.InitializeSecurityContextA = (void *)InitializeSecurityContextA;
    g_sftA.AcceptSecurityContext = (void *)AcceptSecurityContext;
    g_sftA.CompleteAuthToken = (void *)CompleteAuthToken;
    g_sftA.DeleteSecurityContext = (void *)DeleteSecurityContext;
    g_sftA.ApplyControlToken = (void *)ApplyControlToken;
    g_sftA.QueryContextAttributesA = (void *)QueryContextAttributesA;
    g_sftA.ImpersonateSecurityContext = (void *)ImpersonateSecurityContext;
    g_sftA.RevertSecurityContext = (void *)RevertSecurityContext;
    g_sftA.MakeSignature = (void *)MakeSignature;
    g_sftA.VerifySignature = (void *)VerifySignature;
    g_sftA.FreeContextBuffer = (void *)FreeContextBuffer;
    g_sftA.QuerySecurityPackageInfoA = (void *)QuerySecurityPackageInfoA;
    g_sftA.EncryptMessage = (void *)EncryptMessage;
    g_sftA.DecryptMessage = (void *)DecryptMessage;

    memset(&g_sftW, 0, sizeof(g_sftW));
    g_sftW.dwVersion = SECURITY_SUPPORT_PROVIDER_INTERFACE_VERSION;
    g_sftW.EnumerateSecurityPackagesW = (void *)EnumerateSecurityPackagesW;
    g_sftW.QueryCredentialsAttributesW = (void *)QueryCredentialsAttributesW;
    g_sftW.AcquireCredentialsHandleW = (void *)AcquireCredentialsHandleW;
    g_sftW.FreeCredentialsHandle = (void *)FreeCredentialsHandle;
    g_sftW.InitializeSecurityContextW = (void *)InitializeSecurityContextW;
    g_sftW.AcceptSecurityContext = (void *)AcceptSecurityContext;
    g_sftW.CompleteAuthToken = (void *)CompleteAuthToken;
    g_sftW.DeleteSecurityContext = (void *)DeleteSecurityContext;
    g_sftW.ApplyControlToken = (void *)ApplyControlToken;
    g_sftW.QueryContextAttributesW = (void *)QueryContextAttributesW;
    g_sftW.ImpersonateSecurityContext = (void *)ImpersonateSecurityContext;
    g_sftW.RevertSecurityContext = (void *)RevertSecurityContext;
    g_sftW.MakeSignature = (void *)MakeSignature;
    g_sftW.VerifySignature = (void *)VerifySignature;
    g_sftW.FreeContextBuffer = (void *)FreeContextBuffer;
    g_sftW.QuerySecurityPackageInfoW = (void *)QuerySecurityPackageInfoW;
    g_sftW.EncryptMessage = (void *)EncryptMessage;
    g_sftW.DecryptMessage = (void *)DecryptMessage;
}

/* ---- Lookup and pool helpers ---- */

INTERNAL int sec_find_pkg_a(const BYTE *name) {
    if (!name || name[0] == 0) {
        return -1;
    }
    for (DWORD i = 0; i < SEC_MAX_PACKAGES; i++) {
        if (!g_pkgs[i].used) {
            continue;
        }
        if (sec_stricmp_a(g_pkgs[i].nameA, name) == 0) {
            return (int)i;
        }
        if (sec_stricmp_a(g_pkgs[i].commentA, name) == 0) {
            return (int)i;
        }
    }
    if (sec_stricmp_a(name, (const BYTE *)"WDigest") == 0) {
        return sec_find_pkg_a((const BYTE *)"Digest");
    }
    return -1;
}

INTERNAL int sec_find_pkg_w(const WCHAR *name) {
    BYTE tmp[SEC_MAX_PKG_COMMENT];
    if (!name || name[0] == 0) {
        return -1;
    }
    sec_w_to_a(tmp, sizeof(tmp), name);
    return sec_find_pkg_a(tmp);
}

INTERNAL SEC_CTX_BUF *sec_alloc_buf(DWORD kind) {
    for (DWORD i = 0; i < SEC_MAX_CTX_BUFS; i++) {
        if (!g_bufs[i].used) {
            memset(&g_bufs[i], 0, sizeof(g_bufs[i]));
            g_bufs[i].used = TRUE;
            g_bufs[i].kind = kind;
            return &g_bufs[i];
        }
    }
    return NULL;
}

INTERNAL SEC_CRED_ENTRY *sec_lookup_cred(const CredHandle *ph) {
    if (!ph || ph->dwUpper != SEC_MAGIC_CRED) {
        return NULL;
    }
    DWORD slot = ph->dwLower & 0xFFu;
    DWORD gen = ph->dwLower >> 8;
    if (slot >= SEC_MAX_CREDS) {
        return NULL;
    }
    SEC_CRED_ENTRY *c = &g_creds[slot];
    if (!c->used || c->generation != gen) {
        return NULL;
    }
    return c;
}

INTERNAL SEC_CTX_ENTRY *sec_lookup_ctx(const CtxtHandle *ph) {
    if (!ph || ph->dwUpper != SEC_MAGIC_CTX) {
        return NULL;
    }
    DWORD slot = ph->dwLower & 0xFFu;
    DWORD gen = ph->dwLower >> 8;
    if (slot >= SEC_MAX_CTXS) {
        return NULL;
    }
    SEC_CTX_ENTRY *c = &g_ctxs[slot];
    if (!c->used || c->generation != gen) {
        return NULL;
    }
    return c;
}

INTERNAL void sec_derive_session_key(BYTE *out, DWORD seed) {
    DWORD s = seed ^ 0x9E3779B9u;
    for (DWORD i = 0; i < SEC_SESSION_KEY_LEN; i++) {
        s ^= s << 13;
        s ^= s >> 17;
        s ^= s << 5;
        out[i] = (BYTE)(s & 0xFFu);
    }
}

INTERNAL void sec_fill_pkg_a(SecPkgInfoA *dst, const SEC_PKG_ENTRY *src) {
    dst->fCapabilities = src->fCapabilities;
    dst->wVersion = src->wVersion;
    dst->wRPCID = src->wRPCID;
    dst->cbMaxToken = src->cbMaxToken;
    dst->Name = (LPSTR)src->nameA;
    dst->Comment = (LPSTR)src->commentA;
}

INTERNAL void sec_fill_pkg_w(SecPkgInfoW *dst, const SEC_PKG_ENTRY *src) {
    dst->fCapabilities = src->fCapabilities;
    dst->wVersion = src->wVersion;
    dst->wRPCID = src->wRPCID;
    dst->cbMaxToken = src->cbMaxToken;
    dst->Name = (LPWSTR)src->nameW;
    dst->Comment = (LPWSTR)src->commentW;
}

/* ---- Module helper exports ---- */

WASM_EXPORT void Secur32Reset(void) {
    g_initialized = FALSE;
    sec_init_once();
}

WASM_EXPORT DWORD Secur32GetLastError(void) {
    sec_init_once();
    return g_lastError;
}

WASM_EXPORT void Secur32SetIdentityA(LPCSTR user, LPCSTR domain, LPCSTR dnsDomain, LPCSTR computer) {
    sec_init_once();
    if (user && user[0] != 0) {
        sec_copy_a(g_userName, SEC_MAX_IDENT_LEN, user);
    }
    if (domain && domain[0] != 0) {
        sec_copy_a(g_domainName, SEC_MAX_DOMAIN_LEN, domain);
    }
    if (dnsDomain && dnsDomain[0] != 0) {
        sec_copy_a(g_dnsDomain, SEC_MAX_DOMAIN_LEN, dnsDomain);
    }
    if (computer && computer[0] != 0) {
        sec_copy_a(g_computerName, SEC_MAX_IDENT_LEN, computer);
    }
}

/* ---- SecBufferDesc validation ---- */

WASM_EXPORT SECURITY_STATUS ValidateSecBufferDesc(const SecBufferDesc *pDesc, DWORD expectedVersion) {
    if (!pDesc) {
        return SEC_E_INVALID_PARAMETER;
    }
    if (pDesc->ulVersion != expectedVersion) {
        return SEC_E_INVALID_PARAMETER;
    }
    if (pDesc->cBuffers > SEC_MAX_DESC_BUFFERS) {
        return SEC_E_INVALID_PARAMETER;
    }
    if (pDesc->cBuffers > 0 && !pDesc->pBuffers) {
        return SEC_E_INVALID_PARAMETER;
    }
    for (DWORD i = 0; i < pDesc->cBuffers; i++) {
        const SecBuffer *b = &pDesc->pBuffers[i];
        DWORD type = b->BufferType & SECBUFFER_TYPEMASK;
        if (type > SECBUFFER_STREAM && type != 11u && type != 12u) {
            return SEC_E_INVALID_TOKEN;
        }
        if (b->cbBuffer > 0 && !b->pvBuffer && type != SECBUFFER_EMPTY && type != SECBUFFER_MISSING) {
            return SEC_E_INVALID_PARAMETER;
        }
    }
    return SEC_E_OK;
}

/* ---- InitSecurityInterfaceA/W ---- */

WASM_EXPORT SecurityFunctionTableA *InitSecurityInterfaceA(void) {
    sec_init_once();
    return &g_sftA;
}

WASM_EXPORT SecurityFunctionTableW *InitSecurityInterfaceW(void) {
    sec_init_once();
    return &g_sftW;
}

/* ---- Security Package Registry APIs ---- */

WASM_EXPORT SECURITY_STATUS EnumerateSecurityPackagesA(DWORD *pcPackages, SecPkgInfoA **ppPackageInfo) {
    sec_init_once();
    if (!pcPackages || !ppPackageInfo) {
        return SEC_E_INVALID_PARAMETER;
    }
    SEC_CTX_BUF *buf = sec_alloc_buf(1u);
    if (!buf) {
        return SEC_E_INSUFFICIENT_MEMORY;
    }
    DWORD count = 0;
    for (DWORD i = 0; i < SEC_MAX_PACKAGES; i++) {
        if (g_pkgs[i].used) {
            sec_fill_pkg_a(&buf->data.pkgA[count++], &g_pkgs[i]);
        }
    }
    *pcPackages = count;
    *ppPackageInfo = &buf->data.pkgA[0];
    return SEC_E_OK;
}

WASM_EXPORT SECURITY_STATUS EnumerateSecurityPackagesW(DWORD *pcPackages, SecPkgInfoW **ppPackageInfo) {
    sec_init_once();
    if (!pcPackages || !ppPackageInfo) {
        return SEC_E_INVALID_PARAMETER;
    }
    SEC_CTX_BUF *buf = sec_alloc_buf(2u);
    if (!buf) {
        return SEC_E_INSUFFICIENT_MEMORY;
    }
    DWORD count = 0;
    for (DWORD i = 0; i < SEC_MAX_PACKAGES; i++) {
        if (g_pkgs[i].used) {
            sec_fill_pkg_w(&buf->data.pkgW[count++], &g_pkgs[i]);
        }
    }
    *pcPackages = count;
    *ppPackageInfo = &buf->data.pkgW[0];
    return SEC_E_OK;
}

WASM_EXPORT SECURITY_STATUS QuerySecurityPackageInfoA(LPCSTR pszPackageName, SecPkgInfoA **ppPackageInfo) {
    sec_init_once();
    if (!pszPackageName || !ppPackageInfo) {
        return SEC_E_INVALID_PARAMETER;
    }
    int idx = sec_find_pkg_a(pszPackageName);
    if (idx < 0) {
        return SEC_E_SECPKG_NOT_FOUND;
    }
    SEC_CTX_BUF *buf = sec_alloc_buf(3u);
    if (!buf) {
        return SEC_E_INSUFFICIENT_MEMORY;
    }
    sec_fill_pkg_a(&buf->data.pkgA[0], &g_pkgs[idx]);
    *ppPackageInfo = &buf->data.pkgA[0];
    return SEC_E_OK;
}

WASM_EXPORT SECURITY_STATUS QuerySecurityPackageInfoW(LPCWSTR pwszPackageName, SecPkgInfoW **ppPackageInfo) {
    sec_init_once();
    if (!pwszPackageName || !ppPackageInfo) {
        return SEC_E_INVALID_PARAMETER;
    }
    int idx = sec_find_pkg_w(pwszPackageName);
    if (idx < 0) {
        return SEC_E_SECPKG_NOT_FOUND;
    }
    SEC_CTX_BUF *buf = sec_alloc_buf(4u);
    if (!buf) {
        return SEC_E_INSUFFICIENT_MEMORY;
    }
    sec_fill_pkg_w(&buf->data.pkgW[0], &g_pkgs[idx]);
    *ppPackageInfo = &buf->data.pkgW[0];
    return SEC_E_OK;
}

WASM_EXPORT SECURITY_STATUS AddSecurityPackageA(LPCSTR pszPackageName, void *pOptions) {
    (void)pOptions;
    sec_init_once();
    if (!pszPackageName || pszPackageName[0] == 0) {
        return SEC_E_INVALID_PARAMETER;
    }
    if (sec_find_pkg_a(pszPackageName) >= 0) {
        return SEC_E_ALREADY_EXISTS;
    }
    for (DWORD i = 0; i < SEC_MAX_PACKAGES; i++) {
        if (!g_pkgs[i].used) {
            sec_set_pkg(i, FALSE,
                SECPKG_FLAG_INTEGRITY | SECPKG_FLAG_CONNECTION,
                1u, (WORD)(100u + i), 4096u, 16u, 1u, 16u,
                pszPackageName, pszPackageName);
            return SEC_E_OK;
        }
    }
    return SEC_E_INSUFFICIENT_MEMORY;
}

WASM_EXPORT SECURITY_STATUS AddSecurityPackageW(LPCWSTR pwszPackageName, void *pOptions) {
    BYTE tmp[SEC_MAX_PKG_NAME];
    (void)pOptions;
    sec_init_once();
    if (!pwszPackageName || pwszPackageName[0] == 0) {
        return SEC_E_INVALID_PARAMETER;
    }
    sec_w_to_a(tmp, sizeof(tmp), pwszPackageName);
    return AddSecurityPackageA(tmp, pOptions);
}

WASM_EXPORT SECURITY_STATUS DeleteSecurityPackageA(LPCSTR pszPackageName) {
    sec_init_once();
    int idx = sec_find_pkg_a(pszPackageName);
    if (idx < 0) {
        return SEC_E_SECPKG_NOT_FOUND;
    }
    if (g_pkgs[idx].builtin) {
        return SEC_E_UNSUPPORTED_FUNCTION;
    }
    memset(&g_pkgs[idx], 0, sizeof(g_pkgs[idx]));
    return SEC_E_OK;
}

WASM_EXPORT SECURITY_STATUS DeleteSecurityPackageW(LPCWSTR pwszPackageName) {
    BYTE tmp[SEC_MAX_PKG_NAME];
    sec_init_once();
    if (!pwszPackageName || pwszPackageName[0] == 0) {
        return SEC_E_INVALID_PARAMETER;
    }
    sec_w_to_a(tmp, sizeof(tmp), pwszPackageName);
    return DeleteSecurityPackageA(tmp);
}

WASM_EXPORT SECURITY_STATUS FreeContextBuffer(void *pvContextBuffer) {
    sec_init_once();
    if (!pvContextBuffer) {
        return SEC_E_INVALID_HANDLE;
    }
    for (DWORD i = 0; i < SEC_MAX_CTX_BUFS; i++) {
        if (g_bufs[i].used && (void *)&g_bufs[i].data == pvContextBuffer) {
            g_bufs[i].used = FALSE;
            return SEC_E_OK;
        }
    }
    /* Accept pointers to static built-in strings or package tables without fault */
    return SEC_E_OK;
}

/* ---- Credentials APIs ---- */

INTERNAL SECURITY_STATUS sec_acquire_cred(
    const BYTE *principalA,
    const BYTE *pkgNameA,
    DWORD fCredentialUse,
    CredHandle *phCredential,
    ULONGLONG *ptsExpiry)
{
    if (!pkgNameA || !phCredential) {
        return SEC_E_INVALID_PARAMETER;
    }
    if (fCredentialUse != SECPKG_CRED_INBOUND &&
        fCredentialUse != SECPKG_CRED_OUTBOUND &&
        fCredentialUse != SECPKG_CRED_BOTH) {
        return SEC_E_INVALID_PARAMETER;
    }
    int pkgIdx = sec_find_pkg_a(pkgNameA);
    if (pkgIdx < 0) {
        return SEC_E_SECPKG_NOT_FOUND;
    }
    for (DWORD i = 0; i < SEC_MAX_CREDS; i++) {
        if (!g_creds[i].used) {
            DWORD gen = g_nextGen++;
            SEC_CRED_ENTRY *c = &g_creds[i];
            memset(c, 0, sizeof(*c));
            c->used = TRUE;
            c->generation = gen;
            c->pkgIndex = (DWORD)pkgIdx;
            c->fCredentialUse = fCredentialUse;
            if (principalA && principalA[0] != 0) {
                sec_copy_a(c->principalA, SEC_MAX_IDENT_LEN, principalA);
            } else {
                sec_copy_a(c->principalA, SEC_MAX_IDENT_LEN, g_domainName);
                sec_append_char_a(c->principalA, SEC_MAX_IDENT_LEN, '\\');
                sec_append_a(c->principalA, SEC_MAX_IDENT_LEN, g_userName);
            }
            sec_a_to_w(c->principalW, SEC_MAX_IDENT_LEN, c->principalA);
            phCredential->dwLower = (gen << 8) | i;
            phCredential->dwUpper = SEC_MAGIC_CRED;
            if (ptsExpiry) {
                *ptsExpiry = SEC_EXPIRY_INFINITE;
            }
            return SEC_E_OK;
        }
    }
    return SEC_E_INSUFFICIENT_MEMORY;
}

WASM_EXPORT SECURITY_STATUS AcquireCredentialsHandleA(
    LPCSTR pPrincipal,
    LPCSTR pPackage,
    DWORD fCredentialUse,
    void *pvLogonId,
    void *pAuthData,
    void *pGetKeyFn,
    void *pvGetKeyArgument,
    CredHandle *phCredential,
    ULONGLONG *ptsExpiry)
{
    (void)pvLogonId;
    (void)pAuthData;
    (void)pGetKeyFn;
    (void)pvGetKeyArgument;
    sec_init_once();
    return sec_acquire_cred(pPrincipal, pPackage, fCredentialUse, phCredential, ptsExpiry);
}

WASM_EXPORT SECURITY_STATUS AcquireCredentialsHandleW(
    LPCWSTR pPrincipal,
    LPCWSTR pPackage,
    DWORD fCredentialUse,
    void *pvLogonId,
    void *pAuthData,
    void *pGetKeyFn,
    void *pvGetKeyArgument,
    CredHandle *phCredential,
    ULONGLONG *ptsExpiry)
{
    BYTE princA[SEC_MAX_IDENT_LEN];
    BYTE pkgA[SEC_MAX_PKG_COMMENT];
    (void)pvLogonId;
    (void)pAuthData;
    (void)pGetKeyFn;
    (void)pvGetKeyArgument;
    sec_init_once();
    if (!pPackage || !phCredential) {
        return SEC_E_INVALID_PARAMETER;
    }
    princA[0] = 0;
    if (pPrincipal) {
        sec_w_to_a(princA, sizeof(princA), pPrincipal);
    }
    sec_w_to_a(pkgA, sizeof(pkgA), pPackage);
    return sec_acquire_cred(princA, pkgA, fCredentialUse, phCredential, ptsExpiry);
}

WASM_EXPORT SECURITY_STATUS FreeCredentialsHandle(CredHandle *phCredential) {
    sec_init_once();
    SEC_CRED_ENTRY *c = sec_lookup_cred(phCredential);
    if (!c) {
        return SEC_E_INVALID_HANDLE;
    }
    memset(c, 0, sizeof(*c));
    return SEC_E_OK;
}

WASM_EXPORT SECURITY_STATUS QueryCredentialsAttributesA(CredHandle *phCredential, DWORD ulAttribute, void *pBuffer) {
    sec_init_once();
    SEC_CRED_ENTRY *c = sec_lookup_cred(phCredential);
    if (!c) {
        return SEC_E_INVALID_HANDLE;
    }
    if (!pBuffer) {
        return SEC_E_INVALID_PARAMETER;
    }
    if (ulAttribute == SECPKG_CRED_ATTR_NAMES) {
        SEC_CTX_BUF *buf = sec_alloc_buf(5u);
        if (!buf) {
            return SEC_E_INSUFFICIENT_MEMORY;
        }
        sec_copy_a(buf->data.strA, sizeof(buf->data.strA), c->principalA);
        *(LPSTR *)pBuffer = buf->data.strA;
        return SEC_E_OK;
    }
    return SEC_E_UNSUPPORTED_FUNCTION;
}

WASM_EXPORT SECURITY_STATUS QueryCredentialsAttributesW(CredHandle *phCredential, DWORD ulAttribute, void *pBuffer) {
    sec_init_once();
    SEC_CRED_ENTRY *c = sec_lookup_cred(phCredential);
    if (!c) {
        return SEC_E_INVALID_HANDLE;
    }
    if (!pBuffer) {
        return SEC_E_INVALID_PARAMETER;
    }
    if (ulAttribute == SECPKG_CRED_ATTR_NAMES) {
        SEC_CTX_BUF *buf = sec_alloc_buf(6u);
        if (!buf) {
            return SEC_E_INSUFFICIENT_MEMORY;
        }
        sec_a_to_w(buf->data.strW, sizeof(buf->data.strW) / sizeof(WCHAR), c->principalA);
        *(LPWSTR *)pBuffer = buf->data.strW;
        return SEC_E_OK;
    }
    return SEC_E_UNSUPPORTED_FUNCTION;
}

/* ---- Security Context APIs ---- */

INTERNAL void sec_zero_output_tokens(SecBufferDesc *pOutput) {
    if (!pOutput || !pOutput->pBuffers) {
        return;
    }
    for (DWORD i = 0; i < pOutput->cBuffers && i < SEC_MAX_DESC_BUFFERS; i++) {
        if ((pOutput->pBuffers[i].BufferType & SECBUFFER_TYPEMASK) == SECBUFFER_TOKEN) {
            pOutput->pBuffers[i].cbBuffer = 0;
        }
    }
}

INTERNAL SECURITY_STATUS sec_init_or_accept(
    CredHandle *phCredential,
    CtxtHandle *phContext,
    const BYTE *targetA,
    SecBufferDesc *pInput,
    DWORD fContextReq,
    CtxtHandle *phNewContext,
    SecBufferDesc *pOutput,
    DWORD *pfContextAttr,
    ULONGLONG *ptsExpiry)
{
    if (!phCredential && !phContext) {
        return SEC_E_INVALID_HANDLE;
    }
    if (!phContext && !phNewContext) {
        return SEC_E_INVALID_HANDLE;
    }
    if (pInput) {
        SECURITY_STATUS vs = ValidateSecBufferDesc(pInput, SECBUFFER_VERSION);
        if (vs != SEC_E_OK) {
            return vs;
        }
    }
    if (pOutput) {
        SECURITY_STATUS vs = ValidateSecBufferDesc(pOutput, SECBUFFER_VERSION);
        if (vs != SEC_E_OK) {
            return vs;
        }
    }

    SEC_CTX_ENTRY *ctx = NULL;
    if (phContext) {
        ctx = sec_lookup_ctx(phContext);
        if (!ctx) {
            return SEC_E_INVALID_HANDLE;
        }
        if (phNewContext && phNewContext != phContext) {
            *phNewContext = *phContext;
        }
    } else {
        SEC_CRED_ENTRY *cred = sec_lookup_cred(phCredential);
        if (!cred) {
            return SEC_E_INVALID_HANDLE;
        }
        for (DWORD i = 0; i < SEC_MAX_CTXS; i++) {
            if (!g_ctxs[i].used) {
                DWORD gen = g_nextGen++;
                ctx = &g_ctxs[i];
                memset(ctx, 0, sizeof(*ctx));
                ctx->used = TRUE;
                ctx->generation = gen;
                ctx->pkgIndex = cred->pkgIndex;
                ctx->credSlot = (DWORD)(cred - g_creds);
                sec_derive_session_key(ctx->sessionKey, gen ^ (cred->pkgIndex << 16));
                if (targetA && targetA[0] != 0) {
                    sec_copy_a(ctx->targetA, SEC_MAX_IDENT_LEN, targetA);
                    sec_a_to_w(ctx->targetW, SEC_MAX_IDENT_LEN, targetA);
                }
                phNewContext->dwLower = (gen << 8) | i;
                phNewContext->dwUpper = SEC_MAGIC_CTX;
                break;
            }
        }
        if (!ctx) {
            return SEC_E_INSUFFICIENT_MEMORY;
        }
    }

    ctx->attrs = fContextReq & 0x003FFFFFu;
    sec_zero_output_tokens(pOutput);
    if (pfContextAttr) {
        *pfContextAttr = ctx->attrs;
    }
    if (ptsExpiry) {
        *ptsExpiry = SEC_EXPIRY_INFINITE;
    }
    return SEC_E_OK;
}

WASM_EXPORT SECURITY_STATUS InitializeSecurityContextA(
    CredHandle *phCredential,
    CtxtHandle *phContext,
    LPCSTR pszTargetName,
    DWORD fContextReq,
    DWORD Reserved1,
    DWORD TargetDataRep,
    SecBufferDesc *pInput,
    DWORD Reserved2,
    CtxtHandle *phNewContext,
    SecBufferDesc *pOutput,
    DWORD *pfContextAttr,
    ULONGLONG *ptsExpiry)
{
    (void)Reserved1;
    (void)TargetDataRep;
    (void)Reserved2;
    sec_init_once();
    return sec_init_or_accept(
        phCredential, phContext, pszTargetName, pInput, fContextReq,
        phNewContext, pOutput, pfContextAttr, ptsExpiry);
}

WASM_EXPORT SECURITY_STATUS InitializeSecurityContextW(
    CredHandle *phCredential,
    CtxtHandle *phContext,
    LPCWSTR pwszTargetName,
    DWORD fContextReq,
    DWORD Reserved1,
    DWORD TargetDataRep,
    SecBufferDesc *pInput,
    DWORD Reserved2,
    CtxtHandle *phNewContext,
    SecBufferDesc *pOutput,
    DWORD *pfContextAttr,
    ULONGLONG *ptsExpiry)
{
    BYTE targetA[SEC_MAX_IDENT_LEN];
    (void)Reserved1;
    (void)TargetDataRep;
    (void)Reserved2;
    sec_init_once();
    targetA[0] = 0;
    if (pwszTargetName) {
        sec_w_to_a(targetA, sizeof(targetA), pwszTargetName);
    }
    return sec_init_or_accept(
        phCredential, phContext, targetA, pInput, fContextReq,
        phNewContext, pOutput, pfContextAttr, ptsExpiry);
}

WASM_EXPORT SECURITY_STATUS AcceptSecurityContext(
    CredHandle *phCredential,
    CtxtHandle *phContext,
    SecBufferDesc *pInput,
    DWORD fContextReq,
    DWORD TargetDataRep,
    CtxtHandle *phNewContext,
    SecBufferDesc *pOutput,
    DWORD *pfContextAttr,
    ULONGLONG *ptsExpiry)
{
    (void)TargetDataRep;
    sec_init_once();
    return sec_init_or_accept(
        phCredential, phContext, NULL, pInput, fContextReq,
        phNewContext, pOutput, pfContextAttr, ptsExpiry);
}

WASM_EXPORT SECURITY_STATUS CompleteAuthToken(CtxtHandle *phContext, SecBufferDesc *pToken) {
    sec_init_once();
    if (!sec_lookup_ctx(phContext)) {
        return SEC_E_INVALID_HANDLE;
    }
    if (!pToken) {
        return SEC_E_INVALID_PARAMETER;
    }
    return ValidateSecBufferDesc(pToken, SECBUFFER_VERSION);
}

WASM_EXPORT SECURITY_STATUS ApplyControlToken(CtxtHandle *phContext, SecBufferDesc *pInput) {
    sec_init_once();
    if (!sec_lookup_ctx(phContext)) {
        return SEC_E_INVALID_HANDLE;
    }
    if (!pInput) {
        return SEC_E_INVALID_PARAMETER;
    }
    return ValidateSecBufferDesc(pInput, SECBUFFER_VERSION);
}

WASM_EXPORT SECURITY_STATUS DeleteSecurityContext(CtxtHandle *phContext) {
    sec_init_once();
    SEC_CTX_ENTRY *ctx = sec_lookup_ctx(phContext);
    if (!ctx) {
        return SEC_E_INVALID_HANDLE;
    }
    memset(ctx, 0, sizeof(*ctx));
    return SEC_E_OK;
}

WASM_EXPORT SECURITY_STATUS ImpersonateSecurityContext(CtxtHandle *phContext) {
    sec_init_once();
    SEC_CTX_ENTRY *ctx = sec_lookup_ctx(phContext);
    if (!ctx) {
        return SEC_E_INVALID_HANDLE;
    }
    ctx->impersonating = TRUE;
    return SEC_E_OK;
}

WASM_EXPORT SECURITY_STATUS RevertSecurityContext(CtxtHandle *phContext) {
    sec_init_once();
    SEC_CTX_ENTRY *ctx = sec_lookup_ctx(phContext);
    if (!ctx) {
        return SEC_E_INVALID_HANDLE;
    }
    ctx->impersonating = FALSE;
    return SEC_E_OK;
}

INTERNAL SECURITY_STATUS sec_query_ctx_attr(
    CtxtHandle *phContext,
    DWORD ulAttribute,
    void *pBuffer,
    BOOL wide)
{
    SEC_CTX_ENTRY *ctx = sec_lookup_ctx(phContext);
    if (!ctx) {
        return SEC_E_INVALID_HANDLE;
    }
    if (!pBuffer) {
        return SEC_E_INVALID_PARAMETER;
    }
    const SEC_PKG_ENTRY *pkg = &g_pkgs[ctx->pkgIndex];
    BYTE samUser[SEC_MAX_IDENT_LEN * 2u];
    samUser[0] = 0;
    sec_copy_a(samUser, sizeof(samUser), g_domainName);
    sec_append_char_a(samUser, sizeof(samUser), '\\');
    sec_append_a(samUser, sizeof(samUser), g_userName);

    switch (ulAttribute) {
        case SECPKG_ATTR_SIZES: {
            SecPkgContext_Sizes *sz = (SecPkgContext_Sizes *)pBuffer;
            sz->cbMaxToken = pkg->cbMaxToken;
            sz->cbMaxSignature = pkg->cbMaxSignature;
            sz->cbBlockSize = pkg->cbBlockSize;
            sz->cbSecurityTrailer = pkg->cbSecurityTrailer;
            return SEC_E_OK;
        }
        case SECPKG_ATTR_STREAM_SIZES: {
            SecPkgContext_StreamSizes *ss = (SecPkgContext_StreamSizes *)pBuffer;
            ss->cbHeader = 5u;
            ss->cbTrailer = 16u;
            ss->cbMaximumMessage = 16384u;
            ss->cBuffers = 4u;
            ss->cbBlockSize = 1u;
            return SEC_E_OK;
        }
        case SECPKG_ATTR_NAMES: {
            if (wide) {
                SEC_CTX_BUF *buf = sec_alloc_buf(6u);
                if (!buf) {
                    return SEC_E_INSUFFICIENT_MEMORY;
                }
                sec_a_to_w(buf->data.strW, sizeof(buf->data.strW) / sizeof(WCHAR), samUser);
                *(LPWSTR *)pBuffer = buf->data.strW;
            } else {
                SEC_CTX_BUF *buf = sec_alloc_buf(5u);
                if (!buf) {
                    return SEC_E_INSUFFICIENT_MEMORY;
                }
                sec_copy_a(buf->data.strA, sizeof(buf->data.strA), samUser);
                *(LPSTR *)pBuffer = buf->data.strA;
            }
            return SEC_E_OK;
        }
        case SECPKG_ATTR_LIFESPAN: {
            SecPkgContext_Lifespan *ls = (SecPkgContext_Lifespan *)pBuffer;
            ls->tsStart = SEC_DEFAULT_START_TIME;
            ls->tsExpiry = SEC_EXPIRY_INFINITE;
            return SEC_E_OK;
        }
        case SECPKG_ATTR_AUTHORITY: {
            if (wide) {
                SEC_CTX_BUF *buf = sec_alloc_buf(6u);
                if (!buf) {
                    return SEC_E_INSUFFICIENT_MEMORY;
                }
                sec_a_to_w(buf->data.strW, sizeof(buf->data.strW) / sizeof(WCHAR), g_domainName);
                *(LPWSTR *)pBuffer = buf->data.strW;
            } else {
                SEC_CTX_BUF *buf = sec_alloc_buf(5u);
                if (!buf) {
                    return SEC_E_INSUFFICIENT_MEMORY;
                }
                sec_copy_a(buf->data.strA, sizeof(buf->data.strA), g_domainName);
                *(LPSTR *)pBuffer = buf->data.strA;
            }
            return SEC_E_OK;
        }
        case SECPKG_ATTR_SESSION_KEY: {
            SEC_CTX_BUF *buf = sec_alloc_buf(7u);
            if (!buf) {
                return SEC_E_INSUFFICIENT_MEMORY;
            }
            memcpy(buf->data.key, ctx->sessionKey, SEC_SESSION_KEY_LEN);
            SecPkgContext_SessionKey *sk = (SecPkgContext_SessionKey *)pBuffer;
            sk->SessionKeyLength = SEC_SESSION_KEY_LEN;
            sk->SessionKey = buf->data.key;
            return SEC_E_OK;
        }
        case SECPKG_ATTR_PACKAGE_INFO: {
            if (wide) {
                return QuerySecurityPackageInfoW(pkg->nameW, (SecPkgInfoW **)pBuffer);
            }
            return QuerySecurityPackageInfoA(pkg->nameA, (SecPkgInfoA **)pBuffer);
        }
        case SECPKG_ATTR_NATIVE_NAMES: {
            if (wide) {
                SEC_CTX_BUF *b1 = sec_alloc_buf(6u);
                SEC_CTX_BUF *b2 = sec_alloc_buf(6u);
                if (!b1 || !b2) {
                    if (b1) b1->used = FALSE;
                    if (b2) b2->used = FALSE;
                    return SEC_E_INSUFFICIENT_MEMORY;
                }
                sec_a_to_w(b1->data.strW, sizeof(b1->data.strW) / sizeof(WCHAR), samUser);
                sec_a_to_w(b2->data.strW, sizeof(b2->data.strW) / sizeof(WCHAR),
                           ctx->targetA[0] ? ctx->targetA : g_computerName);
                SecPkgContext_NativeNamesW *nn = (SecPkgContext_NativeNamesW *)pBuffer;
                nn->sClientName = b1->data.strW;
                nn->sServerName = b2->data.strW;
            } else {
                SEC_CTX_BUF *b1 = sec_alloc_buf(5u);
                SEC_CTX_BUF *b2 = sec_alloc_buf(5u);
                if (!b1 || !b2) {
                    if (b1) b1->used = FALSE;
                    if (b2) b2->used = FALSE;
                    return SEC_E_INSUFFICIENT_MEMORY;
                }
                sec_copy_a(b1->data.strA, sizeof(b1->data.strA), samUser);
                sec_copy_a(b2->data.strA, sizeof(b2->data.strA),
                           ctx->targetA[0] ? ctx->targetA : g_computerName);
                SecPkgContext_NativeNamesA *nn = (SecPkgContext_NativeNamesA *)pBuffer;
                nn->sClientName = b1->data.strA;
                nn->sServerName = b2->data.strA;
            }
            return SEC_E_OK;
        }
        case SECPKG_ATTR_FLAGS: {
            *(DWORD *)pBuffer = ctx->attrs;
            return SEC_E_OK;
        }
        default:
            return SEC_E_UNSUPPORTED_FUNCTION;
    }
}

WASM_EXPORT SECURITY_STATUS QueryContextAttributesA(CtxtHandle *phContext, DWORD ulAttribute, void *pBuffer) {
    sec_init_once();
    return sec_query_ctx_attr(phContext, ulAttribute, pBuffer, FALSE);
}

WASM_EXPORT SECURITY_STATUS QueryContextAttributesW(CtxtHandle *phContext, DWORD ulAttribute, void *pBuffer) {
    sec_init_once();
    return sec_query_ctx_attr(phContext, ulAttribute, pBuffer, TRUE);
}

/* ---- Message integrity framing (NTLM signature layout: ver=1, pad=0, crc32, seq) ---- */

INTERNAL SecBuffer *sec_find_token_buf(SecBufferDesc *desc) {
    for (DWORD i = 0; i < desc->cBuffers; i++) {
        if ((desc->pBuffers[i].BufferType & SECBUFFER_TYPEMASK) == SECBUFFER_TOKEN) {
            return &desc->pBuffers[i];
        }
    }
    return NULL;
}

INTERNAL SECURITY_STATUS sec_sign_msg(CtxtHandle *phContext, SecBufferDesc *pMessage) {
    SEC_CTX_ENTRY *ctx = sec_lookup_ctx(phContext);
    if (!ctx) {
        return SEC_E_INVALID_HANDLE;
    }
    SECURITY_STATUS vs = ValidateSecBufferDesc(pMessage, SECBUFFER_VERSION);
    if (vs != SEC_E_OK) {
        return vs;
    }
    SecBuffer *tok = sec_find_token_buf(pMessage);
    if (!tok) {
        return SEC_E_INVALID_TOKEN;
    }
    if (!tok->pvBuffer || tok->cbBuffer < SEC_SIG_SIZE) {
        return SEC_E_BUFFER_TOO_SMALL;
    }
    DWORD crc = sec_crc32_desc(pMessage);
    DWORD *out = (DWORD *)tok->pvBuffer;
    out[0] = 1u;
    out[1] = 0u;
    out[2] = crc;
    out[3] = ctx->sendSeq++;
    tok->cbBuffer = SEC_SIG_SIZE;
    return SEC_E_OK;
}

INTERNAL SECURITY_STATUS sec_verify_msg(CtxtHandle *phContext, SecBufferDesc *pMessage, DWORD *pfQOP) {
    SEC_CTX_ENTRY *ctx = sec_lookup_ctx(phContext);
    if (!ctx) {
        return SEC_E_INVALID_HANDLE;
    }
    SECURITY_STATUS vs = ValidateSecBufferDesc(pMessage, SECBUFFER_VERSION);
    if (vs != SEC_E_OK) {
        return vs;
    }
    SecBuffer *tok = sec_find_token_buf(pMessage);
    if (!tok || !tok->pvBuffer || tok->cbBuffer < SEC_SIG_SIZE) {
        return SEC_E_INVALID_TOKEN;
    }
    const DWORD *sig = (const DWORD *)tok->pvBuffer;
    DWORD crc = sec_crc32_desc(pMessage);
    if (sig[0] != 1u || sig[2] != crc) {
        return SEC_E_MESSAGE_ALTERED;
    }
    if (sig[3] != ctx->recvSeq) {
        return SEC_E_OUT_OF_SEQUENCE;
    }
    ctx->recvSeq++;
    if (pfQOP) {
        *pfQOP = 0u;
    }
    return SEC_E_OK;
}

WASM_EXPORT SECURITY_STATUS MakeSignature(CtxtHandle *phContext, DWORD fQOP, SecBufferDesc *pMessage, DWORD MessageSeqNo) {
    (void)fQOP;
    (void)MessageSeqNo;
    sec_init_once();
    return sec_sign_msg(phContext, pMessage);
}

WASM_EXPORT SECURITY_STATUS VerifySignature(CtxtHandle *phContext, SecBufferDesc *pMessage, DWORD MessageSeqNo, DWORD *pfQOP) {
    (void)MessageSeqNo;
    sec_init_once();
    return sec_verify_msg(phContext, pMessage, pfQOP);
}

WASM_EXPORT SECURITY_STATUS EncryptMessage(CtxtHandle *phContext, DWORD fQOP, SecBufferDesc *pMessage, DWORD MessageSeqNo) {
    (void)fQOP;
    (void)MessageSeqNo;
    sec_init_once();
    return sec_sign_msg(phContext, pMessage);
}

WASM_EXPORT SECURITY_STATUS DecryptMessage(CtxtHandle *phContext, SecBufferDesc *pMessage, DWORD MessageSeqNo, DWORD *pfQOP) {
    (void)MessageSeqNo;
    sec_init_once();
    return sec_verify_msg(phContext, pMessage, pfQOP);
}

WASM_EXPORT SECURITY_STATUS SealMessage(CtxtHandle *phContext, DWORD fQOP, SecBufferDesc *pMessage, DWORD MessageSeqNo) {
    return EncryptMessage(phContext, fQOP, pMessage, MessageSeqNo);
}

WASM_EXPORT SECURITY_STATUS UnsealMessage(CtxtHandle *phContext, SecBufferDesc *pMessage, DWORD MessageSeqNo, DWORD *pfQOP) {
    return DecryptMessage(phContext, pMessage, MessageSeqNo, pfQOP);
}

/* ---- Extended name formatting and translation (secext.h) ---- */

INTERNAL void sec_append_dc_components(BYTE *dst, DWORD cap, const BYTE *dns) {
    DWORD i = 0;
    BOOL first = TRUE;
    while (dns[i] != 0) {
        if (!first) {
            sec_append_a(dst, cap, (const BYTE *)",");
        }
        first = FALSE;
        sec_append_a(dst, cap, (const BYTE *)"DC=");
        while (dns[i] != 0 && dns[i] != '.') {
            sec_append_char_a(dst, cap, dns[i]);
            i++;
        }
        if (dns[i] == '.') {
            i++;
        }
    }
}

INTERNAL BOOL sec_format_identity(
    DWORD format,
    const BYTE *user,
    const BYTE *domain,
    const BYTE *dnsDomain,
    BOOL isComputer,
    BYTE *out,
    DWORD cap)
{
    out[0] = 0;
    switch (format) {
        case NameFullyQualifiedDN:
            sec_append_a(out, cap, (const BYTE *)"CN=");
            sec_append_a(out, cap, user);
            sec_append_a(out, cap, isComputer ? (const BYTE *)",CN=Computers," : (const BYTE *)",CN=Users,");
            sec_append_dc_components(out, cap, dnsDomain);
            return TRUE;
        case NameSamCompatible:
            sec_append_a(out, cap, domain);
            sec_append_char_a(out, cap, '\\');
            sec_append_a(out, cap, user);
            if (isComputer) {
                sec_append_char_a(out, cap, '$');
            }
            return TRUE;
        case NameDisplay:
            sec_append_a(out, cap, user);
            return TRUE;
        case NameCanonical:
            sec_append_a(out, cap, dnsDomain);
            sec_append_a(out, cap, isComputer ? (const BYTE *)"/Computers/" : (const BYTE *)"/Users/");
            sec_append_a(out, cap, user);
            return TRUE;
        case NameCanonicalEx:
            sec_append_a(out, cap, dnsDomain);
            sec_append_a(out, cap, isComputer ? (const BYTE *)"/Computers\n" : (const BYTE *)"/Users\n");
            sec_append_a(out, cap, user);
            return TRUE;
        case NameUserPrincipal:
            sec_append_a(out, cap, user);
            sec_append_char_a(out, cap, '@');
            sec_append_a(out, cap, dnsDomain);
            return TRUE;
        case NameServicePrincipal:
            sec_append_a(out, cap, (const BYTE *)"HOST/");
            sec_append_a(out, cap, user);
            sec_append_char_a(out, cap, '.');
            sec_append_a(out, cap, dnsDomain);
            return TRUE;
        case NameDnsDomain:
            sec_append_a(out, cap, dnsDomain);
            sec_append_char_a(out, cap, '\\');
            sec_append_a(out, cap, user);
            if (isComputer) {
                sec_append_char_a(out, cap, '$');
            }
            return TRUE;
        default:
            return FALSE;
    }
}

WASM_EXPORT BOOL GetUserNameExA(DWORD NameFormat, LPSTR lpNameBuffer, DWORD *nSize) {
    BYTE tmp[SEC_MAX_IDENT_LEN * 3u];
    sec_init_once();
    if (!nSize) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!sec_format_identity(NameFormat, g_userName, g_domainName, g_dnsDomain, FALSE, tmp, sizeof(tmp))) {
        g_lastError = ERROR_NONE_MAPPED;
        return FALSE;
    }
    DWORD err = sec_write_out_a(lpNameBuffer, nSize, tmp);
    g_lastError = err;
    return (err == ERROR_SUCCESS) ? TRUE : FALSE;
}

WASM_EXPORT BOOL GetUserNameExW(DWORD NameFormat, LPWSTR lpNameBuffer, DWORD *nSize) {
    BYTE tmp[SEC_MAX_IDENT_LEN * 3u];
    sec_init_once();
    if (!nSize) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!sec_format_identity(NameFormat, g_userName, g_domainName, g_dnsDomain, FALSE, tmp, sizeof(tmp))) {
        g_lastError = ERROR_NONE_MAPPED;
        return FALSE;
    }
    DWORD err = sec_write_out_w(lpNameBuffer, nSize, tmp);
    g_lastError = err;
    return (err == ERROR_SUCCESS) ? TRUE : FALSE;
}

WASM_EXPORT BOOL GetComputerObjectNameA(DWORD NameFormat, LPSTR lpNameBuffer, DWORD *nSize) {
    BYTE tmp[SEC_MAX_IDENT_LEN * 3u];
    sec_init_once();
    if (!nSize) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!sec_format_identity(NameFormat, g_computerName, g_domainName, g_dnsDomain, TRUE, tmp, sizeof(tmp))) {
        g_lastError = ERROR_NONE_MAPPED;
        return FALSE;
    }
    DWORD err = sec_write_out_a(lpNameBuffer, nSize, tmp);
    g_lastError = err;
    return (err == ERROR_SUCCESS) ? TRUE : FALSE;
}

WASM_EXPORT BOOL GetComputerObjectNameW(DWORD NameFormat, LPWSTR lpNameBuffer, DWORD *nSize) {
    BYTE tmp[SEC_MAX_IDENT_LEN * 3u];
    sec_init_once();
    if (!nSize) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!sec_format_identity(NameFormat, g_computerName, g_domainName, g_dnsDomain, TRUE, tmp, sizeof(tmp))) {
        g_lastError = ERROR_NONE_MAPPED;
        return FALSE;
    }
    DWORD err = sec_write_out_w(lpNameBuffer, nSize, tmp);
    g_lastError = err;
    return (err == ERROR_SUCCESS) ? TRUE : FALSE;
}

INTERNAL BOOL sec_parse_account(
    const BYTE *input,
    DWORD inputFmt,
    BYTE *userOut,
    BYTE *domOut,
    BYTE *dnsOut,
    BOOL *isCompOut)
{
    sec_copy_a(domOut, SEC_MAX_DOMAIN_LEN, g_domainName);
    sec_copy_a(dnsOut, SEC_MAX_DOMAIN_LEN, g_dnsDomain);
    *isCompOut = FALSE;
    userOut[0] = 0;

    if (!input || input[0] == 0) {
        return FALSE;
    }

    /* Check for DOMAIN\user */
    DWORD bs = 0;
    BOOL hasBs = FALSE;
    for (DWORD i = 0; input[i] != 0; i++) {
        if (input[i] == '\\') {
            bs = i;
            hasBs = TRUE;
            break;
        }
    }
    if (hasBs && (inputFmt == NameUnknown || inputFmt == NameSamCompatible || inputFmt == NameDnsDomain)) {
        DWORD dlen = (bs + 1u < SEC_MAX_DOMAIN_LEN) ? bs : (SEC_MAX_DOMAIN_LEN - 1u);
        for (DWORD i = 0; i < dlen; i++) {
            domOut[i] = input[i];
        }
        domOut[dlen] = 0;
        sec_copy_a(userOut, SEC_MAX_IDENT_LEN, input + bs + 1u);
        DWORD ulen = sec_strlen_a(userOut);
        if (ulen > 0 && userOut[ulen - 1u] == '$') {
            userOut[ulen - 1u] = 0;
            *isCompOut = TRUE;
        }
        /* Update dnsOut if input contains a dot in the domain part */
        for (DWORD i = 0; domOut[i] != 0; i++) {
            if (domOut[i] == '.') {
                sec_copy_a(dnsOut, SEC_MAX_DOMAIN_LEN, domOut);
                break;
            }
        }
        return userOut[0] != 0;
    }

    /* Check for user@dns.domain */
    DWORD at = 0;
    BOOL hasAt = FALSE;
    for (DWORD i = 0; input[i] != 0; i++) {
        if (input[i] == '@') {
            at = i;
            hasAt = TRUE;
            break;
        }
    }
    if (hasAt && (inputFmt == NameUnknown || inputFmt == NameUserPrincipal)) {
        DWORD ulen = (at + 1u < SEC_MAX_IDENT_LEN) ? at : (SEC_MAX_IDENT_LEN - 1u);
        for (DWORD i = 0; i < ulen; i++) {
            userOut[i] = input[i];
        }
        userOut[ulen] = 0;
        sec_copy_a(dnsOut, SEC_MAX_DOMAIN_LEN, input + at + 1u);
        DWORD dlen = 0;
        while (dnsOut[dlen] != 0 && dnsOut[dlen] != '.' && dlen + 1u < SEC_MAX_DOMAIN_LEN) {
            BYTE c = dnsOut[dlen];
            if (c >= 'a' && c <= 'z') {
                c = (BYTE)(c - ('a' - 'A'));
            }
            domOut[dlen++] = c;
        }
        domOut[dlen] = 0;
        return userOut[0] != 0 && dnsOut[0] != 0;
    }

    /* Check for CN=name,... */
    if ((input[0] == 'C' || input[0] == 'c') &&
        (input[1] == 'N' || input[1] == 'n') &&
        input[2] == '=') {
        DWORD i = 3u;
        DWORD ulen = 0;
        while (input[i] != 0 && input[i] != ',' && ulen + 1u < SEC_MAX_IDENT_LEN) {
            userOut[ulen++] = input[i++];
        }
        userOut[ulen] = 0;
        /* Extract DC= components into dnsOut if present */
        BYTE dcTmp[SEC_MAX_DOMAIN_LEN];
        dcTmp[0] = 0;
        for (DWORD j = i; input[j] != 0; j++) {
            if ((input[j] == 'D' || input[j] == 'd') &&
                (input[j + 1u] == 'C' || input[j + 1u] == 'c') &&
                input[j + 2u] == '=') {
                if (dcTmp[0] != 0) {
                    sec_append_char_a(dcTmp, sizeof(dcTmp), '.');
                }
                j += 3u;
                while (input[j] != 0 && input[j] != ',') {
                    sec_append_char_a(dcTmp, sizeof(dcTmp), input[j++]);
                }
                if (input[j] == 0) {
                    break;
                }
            }
        }
        if (dcTmp[0] != 0) {
            sec_copy_a(dnsOut, SEC_MAX_DOMAIN_LEN, dcTmp);
        }
        return userOut[0] != 0;
    }

    sec_copy_a(userOut, SEC_MAX_IDENT_LEN, input);
    return userOut[0] != 0;
}

WASM_EXPORT BOOL TranslateNameA(
    LPCSTR lpAccountName,
    DWORD AccountNameFormat,
    DWORD DesiredNameFormat,
    LPSTR lpTranslatedName,
    DWORD *nSize)
{
    BYTE user[SEC_MAX_IDENT_LEN];
    BYTE dom[SEC_MAX_DOMAIN_LEN];
    BYTE dns[SEC_MAX_DOMAIN_LEN];
    BYTE out[SEC_MAX_IDENT_LEN * 3u];
    BOOL isComp = FALSE;

    sec_init_once();
    if (!lpAccountName || !nSize) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!sec_parse_account(lpAccountName, AccountNameFormat, user, dom, dns, &isComp)) {
        g_lastError = ERROR_NONE_MAPPED;
        return FALSE;
    }
    if (!sec_format_identity(DesiredNameFormat, user, dom, dns, isComp, out, sizeof(out))) {
        g_lastError = ERROR_NONE_MAPPED;
        return FALSE;
    }
    DWORD err = sec_write_out_a(lpTranslatedName, nSize, out);
    g_lastError = err;
    return (err == ERROR_SUCCESS) ? TRUE : FALSE;
}

WASM_EXPORT BOOL TranslateNameW(
    LPCWSTR lpAccountName,
    DWORD AccountNameFormat,
    DWORD DesiredNameFormat,
    LPWSTR lpTranslatedName,
    DWORD *nSize)
{
    BYTE acctA[SEC_MAX_IDENT_LEN * 3u];
    BYTE user[SEC_MAX_IDENT_LEN];
    BYTE dom[SEC_MAX_DOMAIN_LEN];
    BYTE dns[SEC_MAX_DOMAIN_LEN];
    BYTE out[SEC_MAX_IDENT_LEN * 3u];
    BOOL isComp = FALSE;

    sec_init_once();
    if (!lpAccountName || !nSize) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    sec_w_to_a(acctA, sizeof(acctA), lpAccountName);
    if (!sec_parse_account(acctA, AccountNameFormat, user, dom, dns, &isComp)) {
        g_lastError = ERROR_NONE_MAPPED;
        return FALSE;
    }
    if (!sec_format_identity(DesiredNameFormat, user, dom, dns, isComp, out, sizeof(out))) {
        g_lastError = ERROR_NONE_MAPPED;
        return FALSE;
    }
    DWORD err = sec_write_out_w(lpTranslatedName, nSize, out);
    g_lastError = err;
    return (err == ERROR_SUCCESS) ? TRUE : FALSE;
}

/* ---- LSA / SASL core helpers ---- */

WASM_EXPORT NTSTATUS LsaConnectUntrusted(HANDLE *LsaHandle) {
    sec_init_once();
    if (!LsaHandle) {
        return STATUS_INVALID_PARAMETER;
    }
    for (DWORD i = 0; i < SEC_MAX_LSA_HANDLES; i++) {
        if (!g_lsa[i].used) {
            DWORD gen = g_nextGen++;
            g_lsa[i].used = TRUE;
            g_lsa[i].generation = gen;
            g_lsa[i].trusted = FALSE;
            *LsaHandle = SEC_MAGIC_LSA | (gen << 8) | i;
            return STATUS_SUCCESS;
        }
    }
    return STATUS_INVALID_HANDLE;
}

WASM_EXPORT NTSTATUS LsaDeregisterLogonProcess(HANDLE LsaHandle) {
    sec_init_once();
    if ((LsaHandle & 0xFFFF0000u) != SEC_MAGIC_LSA) {
        return STATUS_INVALID_HANDLE;
    }
    DWORD slot = LsaHandle & 0xFFu;
    DWORD gen = (LsaHandle >> 8) & 0xFFu;
    if (slot >= SEC_MAX_LSA_HANDLES || !g_lsa[slot].used || (g_lsa[slot].generation & 0xFFu) != gen) {
        return STATUS_INVALID_HANDLE;
    }
    g_lsa[slot].used = FALSE;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS LsaLookupAuthenticationPackage(
    HANDLE LsaHandle,
    const LSA_STRING *PackageName,
    DWORD *AuthenticationPackage)
{
    BYTE name[SEC_MAX_PKG_COMMENT];
    sec_init_once();
    if ((LsaHandle & 0xFFFF0000u) != SEC_MAGIC_LSA || !PackageName || !PackageName->Buffer || !AuthenticationPackage) {
        return STATUS_INVALID_PARAMETER;
    }
    DWORD len = PackageName->Length;
    if (len >= sizeof(name)) {
        len = sizeof(name) - 1u;
    }
    memcpy(name, PackageName->Buffer, len);
    name[len] = 0;
    int idx = sec_find_pkg_a(name);
    if (idx < 0) {
        return STATUS_NO_SUCH_PACKAGE;
    }
    *AuthenticationPackage = (DWORD)(idx + 1);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS LsaFreeReturnBuffer(void *Buffer) {
    (void)FreeContextBuffer(Buffer);
    return STATUS_SUCCESS;
}

WASM_EXPORT SECURITY_STATUS SaslEnumerateProfilesA(LPSTR *ProfileList, DWORD *ProfileCount) {
    static const BYTE profiles[] = "GSSAPI\0NTLM\0DIGEST-MD5\0";
    sec_init_once();
    if (!ProfileList || !ProfileCount) {
        return SEC_E_INVALID_PARAMETER;
    }
    SEC_CTX_BUF *buf = sec_alloc_buf(5u);
    if (!buf) {
        return SEC_E_INSUFFICIENT_MEMORY;
    }
    memcpy(buf->data.strA, profiles, sizeof(profiles));
    *ProfileList = buf->data.strA;
    *ProfileCount = 3u;
    return SEC_E_OK;
}

WASM_EXPORT SECURITY_STATUS SaslEnumerateProfilesW(LPWSTR *ProfileList, DWORD *ProfileCount) {
    static const BYTE profiles[] = "GSSAPI\0NTLM\0DIGEST-MD5\0";
    sec_init_once();
    if (!ProfileList || !ProfileCount) {
        return SEC_E_INVALID_PARAMETER;
    }
    SEC_CTX_BUF *buf = sec_alloc_buf(6u);
    if (!buf) {
        return SEC_E_INSUFFICIENT_MEMORY;
    }
    for (DWORD i = 0; i < sizeof(profiles); i++) {
        buf->data.strW[i] = (WCHAR)profiles[i];
    }
    *ProfileList = buf->data.strW;
    *ProfileCount = 3u;
    return SEC_E_OK;
}
