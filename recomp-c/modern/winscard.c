/*
 * Modern Windows winscard.dll (Smart Card API) core routines ported to
 * standalone C for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Windows Smart Card SDK headers:
 *     winscard.h, winsmcrd.h, scarderr.h / winerror.h:
 *       SCARDCONTEXT, SCARDHANDLE, SCARD_IO_REQUEST, SCARD_READERSTATEA/W,
 *       SCARD_SCOPE_*, SCARD_SHARE_*, SCARD_PROTOCOL_*, SCARD_LEAVE_CARD..
 *       SCARD_EJECT_CARD, SCARD_UNKNOWN..SCARD_SPECIFIC, SCARD_STATE_*,
 *       SCARD_ATTR_*, SCARD_AUTOALLOCATE, SCARD_* error/warning codes,
 *       SCardEstablishContext, SCardReleaseContext, SCardIsValidContext,
 *       SCardFreeMemory, SCardListReaderGroupsA/W, SCardListReadersA/W,
 *       SCardIntroduceReaderGroupA/W, SCardForgetReaderGroupA/W,
 *       SCardIntroduceReaderA/W, SCardForgetReaderA/W,
 *       SCardAddReaderToGroupA/W, SCardRemoveReaderFromGroupA/W,
 *       SCardConnectA/W, SCardReconnect, SCardDisconnect,
 *       SCardBeginTransaction, SCardEndTransaction,
 *       SCardStatusA/W, SCardGetStatusChangeA/W, SCardCancel,
 *       SCardGetAttrib, SCardTransmit, SCardControl.
 *   - ISO/IEC 7816-4:
 *     Command APDU Cases 1, 2S, 3S, 4S, 2E, 3E, 4E packing, parsing,
 *     and validation; response APDU packing/parsing; SW1/SW2 status word
 *     classification and description.
 *   - ISO/IEC 7816-3:
 *     Answer-To-Reset (ATR) TS/T0/TAi/TBi/TCi/TDi/historical-bytes/TCK
 *     parsing and checksum verification; T=1 LRC (XOR) and CRC-16
 *     (ISO/IEC 13239 reflected polynomial 0x8408, init 0xFFFF, xorout 0xFFFF).
 *   - Repo cross-check: no prior winscard/scard implementation exists in
 *     src/nt/x86hle/.
 *
 * Zero imports, static pools, no fake readers or fake card responses.
 * Plain ASCII only. All 8-bit parameters callable from JS wasm use BYTE.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 base types (wasm32 ILP32 layout matching x86) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef uint32_t ULONG_PTR;
typedef uint32_t SCARDCONTEXT;
typedef uint32_t SCARDHANDLE;

typedef BYTE        *LPBYTE;
typedef const BYTE  *LPCBYTE;
typedef char        *LPSTR;
typedef const char  *LPCSTR;
typedef WCHAR       *LPWSTR;
typedef const WCHAR *LPCWSTR;
typedef DWORD       *LPDWORD;
typedef SCARDCONTEXT *LPSCARDCONTEXT;
typedef SCARDHANDLE  *LPSCARDHANDLE;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Smart Card return codes (scarderr.h / winerror.h) ---- */

#define SCARD_S_SUCCESS                 ((LONG)0x00000000)

#define SCARD_F_INTERNAL_ERROR          ((LONG)0x80100001u)
#define SCARD_E_CANCELLED               ((LONG)0x80100002u)
#define SCARD_E_INVALID_HANDLE          ((LONG)0x80100003u)
#define SCARD_E_INVALID_PARAMETER       ((LONG)0x80100004u)
#define SCARD_E_INVALID_TARGET          ((LONG)0x80100005u)
#define SCARD_E_NO_MEMORY               ((LONG)0x80100006u)
#define SCARD_F_WAITED_TOO_LONG         ((LONG)0x80100007u)
#define SCARD_E_INSUFFICIENT_BUFFER     ((LONG)0x80100008u)
#define SCARD_E_UNKNOWN_READER          ((LONG)0x80100009u)
#define SCARD_E_TIMEOUT                 ((LONG)0x8010000Au)
#define SCARD_E_SHARING_VIOLATION       ((LONG)0x8010000Bu)
#define SCARD_E_NO_SMARTCARD            ((LONG)0x8010000Cu)
#define SCARD_E_UNKNOWN_CARD            ((LONG)0x8010000Du)
#define SCARD_E_CANT_DISPOSE            ((LONG)0x8010000Eu)
#define SCARD_E_PROTO_MISMATCH          ((LONG)0x8010000Fu)
#define SCARD_E_NOT_READY               ((LONG)0x80100010u)
#define SCARD_E_INVALID_VALUE           ((LONG)0x80100011u)
#define SCARD_E_SYSTEM_CANCELLED        ((LONG)0x80100012u)
#define SCARD_F_COMM_ERROR              ((LONG)0x80100013u)
#define SCARD_F_UNKNOWN_ERROR           ((LONG)0x80100014u)
#define SCARD_E_INVALID_ATR             ((LONG)0x80100015u)
#define SCARD_E_NOT_TRANSACTED          ((LONG)0x80100016u)
#define SCARD_E_READER_UNAVAILABLE      ((LONG)0x80100017u)
#define SCARD_P_SHUTDOWN                ((LONG)0x80100018u)
#define SCARD_E_PCI_TOO_SMALL           ((LONG)0x80100019u)
#define SCARD_E_READER_UNSUPPORTED      ((LONG)0x8010001Au)
#define SCARD_E_DUPLICATE_READER        ((LONG)0x8010001Bu)
#define SCARD_E_CARD_UNSUPPORTED        ((LONG)0x8010001Cu)
#define SCARD_E_NO_SERVICE              ((LONG)0x8010001Du)
#define SCARD_E_SERVICE_STOPPED         ((LONG)0x8010001Eu)
#define SCARD_E_UNEXPECTED              ((LONG)0x8010001Fu)
#define SCARD_E_ICC_INSTALLATION        ((LONG)0x80100020u)
#define SCARD_E_ICC_CREATEORDER         ((LONG)0x80100021u)
#define SCARD_E_UNSUPPORTED_FEATURE     ((LONG)0x80100022u)
#define SCARD_E_DIR_NOT_FOUND           ((LONG)0x80100023u)
#define SCARD_E_FILE_NOT_FOUND          ((LONG)0x80100024u)
#define SCARD_E_NO_DIR                  ((LONG)0x80100025u)
#define SCARD_E_NO_FILE                 ((LONG)0x80100026u)
#define SCARD_E_NO_ACCESS               ((LONG)0x80100027u)
#define SCARD_E_WRITE_TOO_MANY          ((LONG)0x80100028u)
#define SCARD_E_BAD_SEEK                ((LONG)0x80100029u)
#define SCARD_E_INVALID_CHV             ((LONG)0x8010002Au)
#define SCARD_E_UNKNOWN_RES_MNG         ((LONG)0x8010002Bu)
#define SCARD_E_NO_SUCH_CERTIFICATE     ((LONG)0x8010002Cu)
#define SCARD_E_CERTIFICATE_UNAVAILABLE ((LONG)0x8010002Du)
#define SCARD_E_NO_READERS_AVAILABLE    ((LONG)0x8010002Eu)
#define SCARD_E_COMM_DATA_LOST          ((LONG)0x8010002Fu)
#define SCARD_E_NO_KEY_CONTAINER        ((LONG)0x80100030u)
#define SCARD_E_SERVER_TOO_BUSY         ((LONG)0x80100031u)

#define SCARD_W_UNSUPPORTED_CARD        ((LONG)0x80100065u)
#define SCARD_W_UNRESPONSIVE_CARD       ((LONG)0x80100066u)
#define SCARD_W_UNPOWERED_CARD          ((LONG)0x80100067u)
#define SCARD_W_RESET_CARD              ((LONG)0x80100068u)
#define SCARD_W_REMOVED_CARD            ((LONG)0x80100069u)
#define SCARD_W_SECURITY_VIOLATION      ((LONG)0x8010006Au)
#define SCARD_W_WRONG_CHV               ((LONG)0x8010006Bu)
#define SCARD_W_CHV_BLOCKED             ((LONG)0x8010006Cu)
#define SCARD_W_EOF                     ((LONG)0x8010006Du)
#define SCARD_W_CANCELLED_BY_USER       ((LONG)0x8010006Eu)
#define SCARD_W_CARD_NOT_AUTHENTICATED  ((LONG)0x8010006Fu)

/* ---- Smart Card constants (winscard.h / winsmcrd.h) ---- */

#define SCARD_AUTOALLOCATE              0xFFFFFFFFu

#define SCARD_SCOPE_USER                0u
#define SCARD_SCOPE_TERMINAL            1u
#define SCARD_SCOPE_SYSTEM              2u

#define SCARD_SHARE_EXCLUSIVE           1u
#define SCARD_SHARE_SHARED              2u
#define SCARD_SHARE_DIRECT              3u

#define SCARD_LEAVE_CARD                0u
#define SCARD_RESET_CARD                1u
#define SCARD_UNPOWER_CARD              2u
#define SCARD_EJECT_CARD                3u

#define SCARD_PROTOCOL_UNDEFINED        0x00000000u
#define SCARD_PROTOCOL_T0               0x00000001u
#define SCARD_PROTOCOL_T1               0x00000002u
#define SCARD_PROTOCOL_RAW              0x00010000u
#define SCARD_PROTOCOL_Tx               (SCARD_PROTOCOL_T0 | SCARD_PROTOCOL_T1)
#define SCARD_PROTOCOL_DEFAULT          0x80000000u
#define SCARD_PROTOCOL_OPTIMAL          0x00000000u

/* Card states for SCardStatus */
#define SCARD_UNKNOWN                   0u
#define SCARD_ABSENT                    1u
#define SCARD_PRESENT                   2u
#define SCARD_SWALLOWED                 3u
#define SCARD_POWERED                   4u
#define SCARD_NEGOTIABLE                5u
#define SCARD_SPECIFIC                  6u

/* Reader state flags for SCardGetStatusChange */
#define SCARD_STATE_UNAWARE             0x00000000u
#define SCARD_STATE_IGNORE              0x00000001u
#define SCARD_STATE_CHANGED             0x00000002u
#define SCARD_STATE_UNKNOWN             0x00000004u
#define SCARD_STATE_UNAVAILABLE         0x00000008u
#define SCARD_STATE_EMPTY               0x00000010u
#define SCARD_STATE_PRESENT             0x00000020u
#define SCARD_STATE_ATRMATCH            0x00000040u
#define SCARD_STATE_EXCLUSIVE           0x00000080u
#define SCARD_STATE_INUSE               0x00000100u
#define SCARD_STATE_MUTE                0x00000200u
#define SCARD_STATE_UNPOWERED           0x00000400u

/* Card attributes (winsmcrd.h) */
#define SCARD_CLASS_VENDOR_INFO         1u
#define SCARD_CLASS_COMMUNICATIONS      2u
#define SCARD_CLASS_PROTOCOL            3u
#define SCARD_CLASS_POWER_MGMT          4u
#define SCARD_CLASS_SECURITY            5u
#define SCARD_CLASS_MECHANICAL          6u
#define SCARD_CLASS_VENDOR_DEFINED      7u
#define SCARD_CLASS_IFD_PROTOCOL        8u
#define SCARD_CLASS_ICC_STATE           9u
#define SCARD_CLASS_SYSTEM              0x7FFFu

#define SCARD_ATTR_VALUE(cls, tag)      ((((DWORD)(cls)) << 16) | ((DWORD)(tag)))

#define SCARD_ATTR_VENDOR_NAME          SCARD_ATTR_VALUE(SCARD_CLASS_VENDOR_INFO, 0x0100u)
#define SCARD_ATTR_VENDOR_IFD_TYPE      SCARD_ATTR_VALUE(SCARD_CLASS_VENDOR_INFO, 0x0101u)
#define SCARD_ATTR_VENDOR_IFD_VERSION   SCARD_ATTR_VALUE(SCARD_CLASS_VENDOR_INFO, 0x0102u)
#define SCARD_ATTR_VENDOR_IFD_SERIAL_NO SCARD_ATTR_VALUE(SCARD_CLASS_VENDOR_INFO, 0x0103u)
#define SCARD_ATTR_CHANNEL_ID           SCARD_ATTR_VALUE(SCARD_CLASS_COMMUNICATIONS, 0x0110u)
#define SCARD_ATTR_CURRENT_PROTOCOL_TYPE SCARD_ATTR_VALUE(SCARD_CLASS_IFD_PROTOCOL, 0x0201u)
#define SCARD_ATTR_ICC_PRESENCE         SCARD_ATTR_VALUE(SCARD_CLASS_ICC_STATE, 0x0300u)
#define SCARD_ATTR_ICC_INTERFACE_STATUS SCARD_ATTR_VALUE(SCARD_CLASS_ICC_STATE, 0x0301u)
#define SCARD_ATTR_ATR_STRING           SCARD_ATTR_VALUE(SCARD_CLASS_ICC_STATE, 0x0303u)
#define SCARD_ATTR_ICC_TYPE_PER_ATR     SCARD_ATTR_VALUE(SCARD_CLASS_ICC_STATE, 0x0304u)
#define SCARD_ATTR_DEVICE_UNIT          SCARD_ATTR_VALUE(SCARD_CLASS_SYSTEM, 0x0001u)
#define SCARD_ATTR_DEVICE_IN_USE        SCARD_ATTR_VALUE(SCARD_CLASS_SYSTEM, 0x0002u)
#define SCARD_ATTR_DEVICE_FRIENDLY_NAME_A SCARD_ATTR_VALUE(SCARD_CLASS_SYSTEM, 0x0003u)
#define SCARD_ATTR_DEVICE_SYSTEM_NAME_A SCARD_ATTR_VALUE(SCARD_CLASS_SYSTEM, 0x0004u)
#define SCARD_ATTR_DEVICE_FRIENDLY_NAME_W SCARD_ATTR_VALUE(SCARD_CLASS_SYSTEM, 0x0005u)
#define SCARD_ATTR_DEVICE_SYSTEM_NAME_W SCARD_ATTR_VALUE(SCARD_CLASS_SYSTEM, 0x0006u)

#define SCARD_MAX_ATR_SIZE              36u
#define SCARD_READER_NAME_MAX           128u
#define SCARD_GROUP_NAME_MAX            64u

/* ---- ISO/IEC 7816-4 APDU Case codes ---- */

#define SCARD_APDU_CASE_INVALID         0u
#define SCARD_APDU_CASE_1               1u
#define SCARD_APDU_CASE_2S              2u
#define SCARD_APDU_CASE_3S              3u
#define SCARD_APDU_CASE_4S              4u
#define SCARD_APDU_CASE_2E              5u
#define SCARD_APDU_CASE_3E              6u
#define SCARD_APDU_CASE_4E              7u

/* ---- ISO/IEC 7816-4 SW1/SW2 classification codes ---- */

#define SCARD_SW_UNKNOWN                0u
#define SCARD_SW_NORMAL                 1u
#define SCARD_SW_NORMAL_MORE_DATA       2u
#define SCARD_SW_WARNING_NV_UNCHANGED   3u
#define SCARD_SW_WARNING_NV_CHANGED     4u
#define SCARD_SW_ERROR_NV_UNCHANGED     5u
#define SCARD_SW_ERROR_NV_CHANGED       6u
#define SCARD_SW_WRONG_LENGTH           7u
#define SCARD_SW_CLA_NOT_SUPPORTED_SUB  8u
#define SCARD_SW_COMMAND_NOT_ALLOWED    9u
#define SCARD_SW_WRONG_PARAMETERS       10u
#define SCARD_SW_WRONG_P1P2             11u
#define SCARD_SW_WRONG_LE               12u
#define SCARD_SW_INS_NOT_SUPPORTED      13u
#define SCARD_SW_CLA_NOT_SUPPORTED      14u
#define SCARD_SW_NO_PRECISE_DIAGNOSIS   15u

/* ---- SDK structs (wasm32 ILP32 layout) ---- */

typedef struct {
    DWORD dwProtocol;
    DWORD cbPciLength;
} SCARD_IO_REQUEST;

typedef SCARD_IO_REQUEST       *LPSCARD_IO_REQUEST;
typedef const SCARD_IO_REQUEST *LPCSCARD_IO_REQUEST;

typedef struct {
    LPCSTR  szReader;
    void   *pvUserData;
    DWORD   dwCurrentState;
    DWORD   dwEventState;
    DWORD   cbAtr;
    BYTE    rgbAtr[SCARD_MAX_ATR_SIZE];
} SCARD_READERSTATEA;

typedef SCARD_READERSTATEA *LPSCARD_READERSTATEA;

typedef struct {
    LPCWSTR szReader;
    void   *pvUserData;
    DWORD   dwCurrentState;
    DWORD   dwEventState;
    DWORD   cbAtr;
    BYTE    rgbAtr[SCARD_MAX_ATR_SIZE];
} SCARD_READERSTATEW;

typedef SCARD_READERSTATEW *LPSCARD_READERSTATEW;

typedef struct {
    DWORD apdu_case;
    DWORD data_offset;
    DWORD lc;
    DWORD le;
    BYTE  cla;
    BYTE  ins;
    BYTE  p1;
    BYTE  p2;
    BYTE  is_extended;
    BYTE  has_le;
    BYTE  reserved[2];
    DWORD total_len;
} SCARD_APDU_PARSED;

typedef struct {
    BYTE  ts;
    BYTE  t0;
    BYTE  convention;       /* 0=invalid, 1=direct (0x3B), 2=inverse (0x3F) */
    BYTE  hist_len;
    BYTE  hist_offset;
    BYTE  has_tck;
    BYTE  tck_valid;
    BYTE  reserved;
    DWORD protocol_mask;    /* bit i set if T=i is indicated in TD */
    DWORD atr_expected_len;
    BYTE  ta1;
    BYTE  tb1;
    BYTE  tc1;
    BYTE  has_ta1;
    BYTE  has_tb1;
    BYTE  has_tc1;
    BYTE  tck_byte;
    BYTE  tck_computed;
} SCARD_ATR_INFO;

/* ---- Static pools ---- */

#define MAX_CONTEXTS      16u
#define MAX_READERS       16u
#define MAX_GROUPS        16u
#define MAX_CARDS         32u
#define MAX_ALLOC_SLOTS   64u
#define ALLOC_ARENA_SIZE  32768u

#define HANDLE_CTX_TAG    0xC5000000u
#define HANDLE_CARD_TAG   0xCA000000u

typedef struct {
    BOOL  used;
    WORD  gen;
    DWORD scope;
    BOOL  cancelled;
} SCardCtxSlot;

typedef struct {
    BOOL  used;
    char  name[SCARD_GROUP_NAME_MAX];
} SCardGroupSlot;

typedef struct {
    BOOL  used;
    char  name[SCARD_READER_NAME_MAX];
    DWORD group_mask;          /* bit g set if member of g_groups[g] */
    DWORD card_state;          /* SCARD_ABSENT..SCARD_SPECIFIC */
    DWORD protocol_mask;       /* supported/negotiable protocols */
    DWORD active_protocol;
    DWORD atr_len;
    BYTE  atr[SCARD_MAX_ATR_SIZE];
    BOOL  exclusive_locked;
    DWORD shared_count;
    DWORD tx_owner_card_idx;   /* 1-based card slot index, 0 if none */
    DWORD event_count;
    BOOL  mute;
    BOOL  unpowered;
} SCardReaderSlot;

typedef struct {
    BOOL  used;
    WORD  gen;
    DWORD ctx_idx;
    DWORD reader_idx;
    DWORD share_mode;
    DWORD active_protocol;
    BOOL  in_transaction;
    BOOL  reset_pending;
} SCardCardSlot;

typedef struct {
    BOOL  used;
    DWORD owner_ctx;           /* 0 for scratch allocations */
    DWORD offset;
    DWORD size;
} SCardAllocSlot;

static SCardCtxSlot    g_ctxs[MAX_CONTEXTS];
static SCardGroupSlot  g_groups[MAX_GROUPS];
static SCardReaderSlot g_readers[MAX_READERS];
static SCardCardSlot   g_cards[MAX_CARDS];
static SCardAllocSlot  g_allocs[MAX_ALLOC_SLOTS];
static BYTE            g_arena[ALLOC_ARENA_SIZE];
static WORD            g_next_gen = 1u;

static const SCARD_IO_REQUEST g_pci_t0  = { SCARD_PROTOCOL_T0,  sizeof(SCARD_IO_REQUEST) };
static const SCARD_IO_REQUEST g_pci_t1  = { SCARD_PROTOCOL_T1,  sizeof(SCARD_IO_REQUEST) };
static const SCARD_IO_REQUEST g_pci_raw = { SCARD_PROTOCOL_RAW, sizeof(SCARD_IO_REQUEST) };

/* ---- Freestanding memory/string helpers ---- */

static void sc_memzero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    while (n > 0u) {
        *p++ = 0u;
        n--;
    }
}

static void sc_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    while (n > 0u) {
        *d++ = *s++;
        n--;
    }
}

static size_t sc_strlen_a(const char *s) {
    size_t n = 0u;
    if (!s) return 0u;
    while (s[n] != '\0') n++;
    return n;
}

static char sc_tolower_a(char c) {
    if (c >= 'A' && c <= 'Z') return (char)(c + ('a' - 'A'));
    return c;
}

static BOOL sc_strieq_a(const char *a, const char *b) {
    size_t i = 0u;
    if (!a || !b) return FALSE;
    while (a[i] != '\0' && b[i] != '\0') {
        if (sc_tolower_a(a[i]) != sc_tolower_a(b[i])) return FALSE;
        i++;
    }
    return (a[i] == '\0' && b[i] == '\0') ? TRUE : FALSE;
}

static BOOL sc_copy_a_to_buf(const char *src, char *dst, size_t cap) {
    size_t len;
    if (!src || !dst || cap == 0u) return FALSE;
    len = sc_strlen_a(src);
    if (len == 0u || len >= cap) return FALSE;
    sc_memcpy(dst, src, len);
    dst[len] = '\0';
    return TRUE;
}

static BOOL sc_w_to_a(const WCHAR *src, char *dst, size_t cap) {
    size_t i = 0u;
    if (!src || !dst || cap == 0u) return FALSE;
    while (src[i] != 0u) {
        if (i + 1u >= cap) return FALSE;
        dst[i] = (src[i] <= 0x7Fu) ? (char)src[i] : '?';
        i++;
    }
    if (i == 0u) return FALSE;
    dst[i] = '\0';
    return TRUE;
}

/* ---- Arena allocator for SCARD_AUTOALLOCATE and scratch buffers ---- */

static void *sc_arena_alloc(DWORD owner_ctx, DWORD size) {
    DWORD aligned;
    DWORD slot = MAX_ALLOC_SLOTS;
    DWORD best_off = 0u;
    DWORD i;

    if (size == 0u) return NULL;
    aligned = (size + 3u) & ~3u;
    if (aligned > ALLOC_ARENA_SIZE) return NULL;

    for (i = 0u; i < MAX_ALLOC_SLOTS; i++) {
        if (!g_allocs[i].used) {
            slot = i;
            break;
        }
    }
    if (slot == MAX_ALLOC_SLOTS) return NULL;

    /* First-fit linear scan across existing live blocks */
    for (;;) {
        BOOL overlap = FALSE;
        DWORD next_off = best_off;
        if (best_off + aligned > ALLOC_ARENA_SIZE) return NULL;
        for (i = 0u; i < MAX_ALLOC_SLOTS; i++) {
            if (!g_allocs[i].used) continue;
            DWORD a0 = g_allocs[i].offset;
            DWORD a1 = a0 + g_allocs[i].size;
            if (best_off < a1 && (best_off + aligned) > a0) {
                overlap = TRUE;
                if (a1 > next_off) next_off = a1;
            }
        }
        if (!overlap) break;
        best_off = (next_off + 3u) & ~3u;
    }

    g_allocs[slot].used = TRUE;
    g_allocs[slot].owner_ctx = owner_ctx;
    g_allocs[slot].offset = best_off;
    g_allocs[slot].size = aligned;
    sc_memzero(&g_arena[best_off], aligned);
    return (void *)&g_arena[best_off];
}

static BOOL sc_arena_free(DWORD owner_ctx, const void *ptr, BOOL check_owner) {
    ULONG_PTR p = (ULONG_PTR)ptr;
    ULONG_PTR base = (ULONG_PTR)&g_arena[0];
    DWORD off;
    DWORD i;

    if (!ptr) return FALSE;
    if (p < base || p >= base + ALLOC_ARENA_SIZE) return FALSE;
    off = (DWORD)(p - base);

    for (i = 0u; i < MAX_ALLOC_SLOTS; i++) {
        if (g_allocs[i].used && g_allocs[i].offset == off) {
            if (check_owner && g_allocs[i].owner_ctx != owner_ctx) {
                return FALSE;
            }
            sc_memzero(&g_arena[off], g_allocs[i].size);
            g_allocs[i].used = FALSE;
            g_allocs[i].owner_ctx = 0u;
            g_allocs[i].offset = 0u;
            g_allocs[i].size = 0u;
            return TRUE;
        }
    }
    return FALSE;
}

static void sc_arena_free_ctx(DWORD owner_ctx) {
    DWORD i;
    for (i = 0u; i < MAX_ALLOC_SLOTS; i++) {
        if (g_allocs[i].used && g_allocs[i].owner_ctx == owner_ctx) {
            sc_memzero(&g_arena[g_allocs[i].offset], g_allocs[i].size);
            g_allocs[i].used = FALSE;
            g_allocs[i].owner_ctx = 0u;
            g_allocs[i].offset = 0u;
            g_allocs[i].size = 0u;
        }
    }
}

/* ---- Handle validation helpers ---- */

static WORD sc_alloc_gen(void) {
    WORD g = g_next_gen++;
    if (g == 0u) {
        g = 1u;
        g_next_gen = 2u;
    }
    return g;
}

static SCARDHANDLE sc_make_card(DWORD idx, WORD gen) {
    return HANDLE_CARD_TAG | (((DWORD)gen) << 8) | (idx & 0xFFu);
}

static BOOL sc_resolve_card(SCARDHANDLE hCard, DWORD *out_idx) {
    DWORD idx = hCard & 0xFFu;
    WORD gen = (WORD)((hCard >> 8) & 0xFFFFu);
    if ((hCard & 0xFF000000u) != HANDLE_CARD_TAG) return FALSE;
    if (idx >= MAX_CARDS || gen == 0u) return FALSE;
    if (!g_cards[idx].used || g_cards[idx].gen != gen) return FALSE;
    if (out_idx) *out_idx = idx;
    return TRUE;
}

static SCARDCONTEXT sc_ctx_handle_encode(DWORD idx, WORD gen) {
    return HANDLE_CTX_TAG | (((DWORD)gen) << 8) | (idx & 0xFFu);
}

static BOOL sc_ctx_handle_decode(SCARDCONTEXT hContext, DWORD *out_idx) {
    DWORD idx = hContext & 0xFFu;
    WORD gen = (WORD)((hContext >> 8) & 0xFFFFu);
    if ((hContext & 0xFF000000u) != HANDLE_CTX_TAG) return FALSE;
    if (idx >= MAX_CONTEXTS || gen == 0u) return FALSE;
    if (!g_ctxs[idx].used || g_ctxs[idx].gen != gen) return FALSE;
    if (out_idx) *out_idx = idx;
    return TRUE;
}

static BOOL sc_find_group(const char *name, DWORD *out_idx) {
    DWORD i;
    for (i = 0u; i < MAX_GROUPS; i++) {
        if (g_groups[i].used && sc_strieq_a(g_groups[i].name, name)) {
            if (out_idx) *out_idx = i;
            return TRUE;
        }
    }
    return FALSE;
}

static BOOL sc_find_reader(const char *name, DWORD *out_idx) {
    DWORD i;
    for (i = 0u; i < MAX_READERS; i++) {
        if (g_readers[i].used && sc_strieq_a(g_readers[i].name, name)) {
            if (out_idx) *out_idx = i;
            return TRUE;
        }
    }
    return FALSE;
}

static DWORD sc_pick_protocol(DWORD preferred, DWORD supported) {
    if (preferred == SCARD_PROTOCOL_DEFAULT || preferred == SCARD_PROTOCOL_OPTIMAL) {
        if (supported & SCARD_PROTOCOL_T1) return SCARD_PROTOCOL_T1;
        if (supported & SCARD_PROTOCOL_T0) return SCARD_PROTOCOL_T0;
        if (supported & SCARD_PROTOCOL_RAW) return SCARD_PROTOCOL_RAW;
        return SCARD_PROTOCOL_UNDEFINED;
    }
    if ((preferred & SCARD_PROTOCOL_T1) && (supported & SCARD_PROTOCOL_T1)) return SCARD_PROTOCOL_T1;
    if ((preferred & SCARD_PROTOCOL_T0) && (supported & SCARD_PROTOCOL_T0)) return SCARD_PROTOCOL_T0;
    if ((preferred & SCARD_PROTOCOL_RAW) && (supported & SCARD_PROTOCOL_RAW)) return SCARD_PROTOCOL_RAW;
    return SCARD_PROTOCOL_UNDEFINED;
}

static BOOL sc_reader_matches_groups_a(const SCardReaderSlot *r, LPCSTR mszGroups) {
    LPCSTR p;
    if (!mszGroups || mszGroups[0] == '\0') return TRUE;
    p = mszGroups;
    while (*p != '\0') {
        size_t len = sc_strlen_a(p);
        DWORD g_idx;
        if (sc_strieq_a(p, "SCard$AllReaders") || sc_strieq_a(p, "SCard$DefaultReaders") ||
            sc_strieq_a(p, "SCard$LocalReaders") || sc_strieq_a(p, "SCard$SystemReaders")) {
            return TRUE;
        }
        if (sc_find_group(p, &g_idx)) {
            if (r->group_mask & (1u << g_idx)) return TRUE;
        }
        p += len + 1u;
    }
    return FALSE;
}

static void sc_card_release_slot(DWORD c_idx, DWORD dwDisposition) {
    SCardCardSlot *card = &g_cards[c_idx];
    SCardReaderSlot *r = &g_readers[card->reader_idx];

    if (r->tx_owner_card_idx == c_idx + 1u) {
        r->tx_owner_card_idx = 0u;
    }
    if (card->share_mode == SCARD_SHARE_EXCLUSIVE || card->share_mode == SCARD_SHARE_DIRECT) {
        r->exclusive_locked = FALSE;
    } else if (card->share_mode == SCARD_SHARE_SHARED && r->shared_count > 0u) {
        r->shared_count--;
    }

    if (dwDisposition == SCARD_RESET_CARD) {
        if (r->card_state >= SCARD_PRESENT) {
            r->card_state = SCARD_SPECIFIC;
            r->unpowered = FALSE;
            r->event_count++;
        }
    } else if (dwDisposition == SCARD_UNPOWER_CARD) {
        if (r->card_state >= SCARD_PRESENT) {
            r->card_state = SCARD_PRESENT;
            r->unpowered = TRUE;
            r->active_protocol = SCARD_PROTOCOL_UNDEFINED;
            r->event_count++;
        }
    } else if (dwDisposition == SCARD_EJECT_CARD) {
        r->card_state = SCARD_ABSENT;
        r->unpowered = FALSE;
        r->active_protocol = SCARD_PROTOCOL_UNDEFINED;
        r->atr_len = 0u;
        sc_memzero(r->atr, sizeof(r->atr));
        r->event_count++;
    }

    sc_memzero(card, sizeof(*card));
}

/* ---- Diagnostics / test helpers ---- */

WASM_EXPORT void SCardResetState(void) {
    sc_memzero(g_ctxs, sizeof(g_ctxs));
    sc_memzero(g_groups, sizeof(g_groups));
    sc_memzero(g_readers, sizeof(g_readers));
    sc_memzero(g_cards, sizeof(g_cards));
    sc_memzero(g_allocs, sizeof(g_allocs));
    sc_memzero(g_arena, sizeof(g_arena));
    g_next_gen = 1u;
}

WASM_EXPORT void *SCardAllocScratch(DWORD size) {
    return sc_arena_alloc(0u, size);
}

WASM_EXPORT void SCardFreeScratch(void *ptr) {
    (void)sc_arena_free(0u, ptr, TRUE);
}

WASM_EXPORT void SCardGetPoolUsage(
    LPDWORD out_contexts,
    LPDWORD out_cards,
    LPDWORD out_readers,
    LPDWORD out_groups,
    LPDWORD out_alloc_bytes
) {
    DWORD i, c = 0u, cd = 0u, r = 0u, g = 0u, ab = 0u;
    for (i = 0u; i < MAX_CONTEXTS; i++) if (g_ctxs[i].used) c++;
    for (i = 0u; i < MAX_CARDS; i++) if (g_cards[i].used) cd++;
    for (i = 0u; i < MAX_READERS; i++) if (g_readers[i].used) r++;
    for (i = 0u; i < MAX_GROUPS; i++) if (g_groups[i].used) g++;
    for (i = 0u; i < MAX_ALLOC_SLOTS; i++) if (g_allocs[i].used) ab += g_allocs[i].size;
    if (out_contexts) *out_contexts = c;
    if (out_cards) *out_cards = cd;
    if (out_readers) *out_readers = r;
    if (out_groups) *out_groups = g;
    if (out_alloc_bytes) *out_alloc_bytes = ab;
}

WASM_EXPORT LPCSCARD_IO_REQUEST SCardGetPciT0(void) {
    return &g_pci_t0;
}

WASM_EXPORT LPCSCARD_IO_REQUEST SCardGetPciT1(void) {
    return &g_pci_t1;
}

WASM_EXPORT LPCSCARD_IO_REQUEST SCardGetPciRaw(void) {
    return &g_pci_raw;
}

/*
 * Explicit hardware-state setter for a registered reader (used by a real
 * CCID/WebUSB backend or unit tests). Never creates fake readers implicitly.
 */
WASM_EXPORT LONG SCardSetReaderCardState(
    SCARDCONTEXT hContext,
    LPCSTR szReaderName,
    DWORD dwCardState,
    DWORD dwSupportedProtocols,
    LPCBYTE pbAtr,
    DWORD cbAtrLen
) {
    DWORD ctx_idx, r_idx;
    if (!sc_ctx_handle_decode(hContext, &ctx_idx)) return SCARD_E_INVALID_HANDLE;
    if (!szReaderName || szReaderName[0] == '\0') return SCARD_E_INVALID_PARAMETER;
    if (dwCardState > SCARD_SPECIFIC) return SCARD_E_INVALID_VALUE;
    if (cbAtrLen > SCARD_MAX_ATR_SIZE) return SCARD_E_INVALID_ATR;
    if (cbAtrLen > 0u && !pbAtr) return SCARD_E_INVALID_PARAMETER;
    if (!sc_find_reader(szReaderName, &r_idx)) return SCARD_E_UNKNOWN_READER;

    g_readers[r_idx].card_state = dwCardState;
    g_readers[r_idx].protocol_mask = dwSupportedProtocols;
    g_readers[r_idx].unpowered = (dwCardState == SCARD_PRESENT);
    g_readers[r_idx].mute = (dwCardState == SCARD_SWALLOWED);
    g_readers[r_idx].atr_len = cbAtrLen;
    sc_memzero(g_readers[r_idx].atr, sizeof(g_readers[r_idx].atr));
    if (cbAtrLen > 0u) sc_memcpy(g_readers[r_idx].atr, pbAtr, cbAtrLen);
    g_readers[r_idx].event_count++;
    return SCARD_S_SUCCESS;
}

/* ---- Context lifecycle ---- */

WASM_EXPORT LONG SCardEstablishContext(
    DWORD dwScope,
    const void *pvReserved1,
    const void *pvReserved2,
    LPSCARDCONTEXT phContext
) {
    DWORD i;
    (void)pvReserved1;
    (void)pvReserved2;

    if (!phContext) return SCARD_E_INVALID_PARAMETER;
    if (dwScope != SCARD_SCOPE_USER &&
        dwScope != SCARD_SCOPE_TERMINAL &&
        dwScope != SCARD_SCOPE_SYSTEM) {
        return SCARD_E_INVALID_VALUE;
    }

    for (i = 0u; i < MAX_CONTEXTS; i++) {
        if (!g_ctxs[i].used) {
            WORD gen = sc_alloc_gen();
            g_ctxs[i].used = TRUE;
            g_ctxs[i].gen = gen;
            g_ctxs[i].scope = dwScope;
            g_ctxs[i].cancelled = FALSE;
            *phContext = sc_ctx_handle_encode(i, gen);
            return SCARD_S_SUCCESS;
        }
    }
    return SCARD_E_NO_MEMORY;
}

WASM_EXPORT LONG SCardReleaseContext(SCARDCONTEXT hContext) {
    DWORD ctx_idx, i;
    if (!sc_ctx_handle_decode(hContext, &ctx_idx)) return SCARD_E_INVALID_HANDLE;

    /* Release any card handles owned by this context */
    for (i = 0u; i < MAX_CARDS; i++) {
        if (g_cards[i].used && g_cards[i].ctx_idx == ctx_idx) {
            sc_card_release_slot(i, SCARD_LEAVE_CARD);
        }
    }
    sc_arena_free_ctx(hContext);
    sc_memzero(&g_ctxs[ctx_idx], sizeof(g_ctxs[ctx_idx]));
    return SCARD_S_SUCCESS;
}

WASM_EXPORT LONG SCardIsValidContext(SCARDCONTEXT hContext) {
    if (!sc_ctx_handle_decode(hContext, NULL)) return SCARD_E_INVALID_HANDLE;
    return SCARD_S_SUCCESS;
}

WASM_EXPORT LONG SCardFreeMemory(SCARDCONTEXT hContext, const void *pvMem) {
    if (!sc_ctx_handle_decode(hContext, NULL)) return SCARD_E_INVALID_HANDLE;
    if (!pvMem) return SCARD_E_INVALID_PARAMETER;
    if (!sc_arena_free(hContext, pvMem, TRUE)) return SCARD_E_INVALID_PARAMETER;
    return SCARD_S_SUCCESS;
}

WASM_EXPORT LONG SCardCancel(SCARDCONTEXT hContext) {
    DWORD ctx_idx;
    if (!sc_ctx_handle_decode(hContext, &ctx_idx)) return SCARD_E_INVALID_HANDLE;
    g_ctxs[ctx_idx].cancelled = TRUE;
    return SCARD_S_SUCCESS;
}

/* ---- Reader and group management ---- */

WASM_EXPORT LONG SCardIntroduceReaderGroupA(SCARDCONTEXT hContext, LPCSTR szGroupName) {
    DWORD i;
    if (!sc_ctx_handle_decode(hContext, NULL)) return SCARD_E_INVALID_HANDLE;
    if (!szGroupName || szGroupName[0] == '\0') return SCARD_E_INVALID_PARAMETER;
    if (sc_strlen_a(szGroupName) >= SCARD_GROUP_NAME_MAX) return SCARD_E_INVALID_VALUE;
    if (sc_find_group(szGroupName, NULL)) return SCARD_E_INVALID_VALUE;

    for (i = 0u; i < MAX_GROUPS; i++) {
        if (!g_groups[i].used) {
            g_groups[i].used = TRUE;
            (void)sc_copy_a_to_buf(szGroupName, g_groups[i].name, SCARD_GROUP_NAME_MAX);
            return SCARD_S_SUCCESS;
        }
    }
    return SCARD_E_NO_MEMORY;
}

WASM_EXPORT LONG SCardIntroduceReaderGroupW(SCARDCONTEXT hContext, LPCWSTR szGroupName) {
    char buf[SCARD_GROUP_NAME_MAX];
    if (!szGroupName || !sc_w_to_a(szGroupName, buf, sizeof(buf))) return SCARD_E_INVALID_PARAMETER;
    return SCardIntroduceReaderGroupA(hContext, buf);
}

WASM_EXPORT LONG SCardForgetReaderGroupA(SCARDCONTEXT hContext, LPCSTR szGroupName) {
    DWORD g_idx, i;
    if (!sc_ctx_handle_decode(hContext, NULL)) return SCARD_E_INVALID_HANDLE;
    if (!szGroupName || szGroupName[0] == '\0') return SCARD_E_INVALID_PARAMETER;
    if (!sc_find_group(szGroupName, &g_idx)) return SCARD_E_INVALID_VALUE;

    for (i = 0u; i < MAX_READERS; i++) {
        if (g_readers[i].used) {
            g_readers[i].group_mask &= ~(1u << g_idx);
        }
    }
    sc_memzero(&g_groups[g_idx], sizeof(g_groups[g_idx]));
    return SCARD_S_SUCCESS;
}

WASM_EXPORT LONG SCardForgetReaderGroupW(SCARDCONTEXT hContext, LPCWSTR szGroupName) {
    char buf[SCARD_GROUP_NAME_MAX];
    if (!szGroupName || !sc_w_to_a(szGroupName, buf, sizeof(buf))) return SCARD_E_INVALID_PARAMETER;
    return SCardForgetReaderGroupA(hContext, buf);
}

WASM_EXPORT LONG SCardIntroduceReaderA(
    SCARDCONTEXT hContext,
    LPCSTR szReaderName,
    LPCSTR szDeviceName
) {
    DWORD i;
    (void)szDeviceName;
    if (!sc_ctx_handle_decode(hContext, NULL)) return SCARD_E_INVALID_HANDLE;
    if (!szReaderName || szReaderName[0] == '\0') return SCARD_E_INVALID_PARAMETER;
    if (sc_strlen_a(szReaderName) >= SCARD_READER_NAME_MAX) return SCARD_E_INVALID_VALUE;
    if (sc_find_reader(szReaderName, NULL)) return SCARD_E_DUPLICATE_READER;

    for (i = 0u; i < MAX_READERS; i++) {
        if (!g_readers[i].used) {
            g_readers[i].used = TRUE;
            (void)sc_copy_a_to_buf(szReaderName, g_readers[i].name, SCARD_READER_NAME_MAX);
            g_readers[i].card_state = SCARD_ABSENT;
            g_readers[i].protocol_mask = SCARD_PROTOCOL_Tx;
            g_readers[i].active_protocol = SCARD_PROTOCOL_UNDEFINED;
            g_readers[i].event_count = 1u;
            return SCARD_S_SUCCESS;
        }
    }
    return SCARD_E_NO_MEMORY;
}

WASM_EXPORT LONG SCardIntroduceReaderW(
    SCARDCONTEXT hContext,
    LPCWSTR szReaderName,
    LPCWSTR szDeviceName
) {
    char rbuf[SCARD_READER_NAME_MAX];
    char dbuf[SCARD_READER_NAME_MAX];
    if (!szReaderName || !sc_w_to_a(szReaderName, rbuf, sizeof(rbuf))) return SCARD_E_INVALID_PARAMETER;
    if (szDeviceName && szDeviceName[0] != 0u) {
        if (!sc_w_to_a(szDeviceName, dbuf, sizeof(dbuf))) return SCARD_E_INVALID_PARAMETER;
        return SCardIntroduceReaderA(hContext, rbuf, dbuf);
    }
    return SCardIntroduceReaderA(hContext, rbuf, NULL);
}

WASM_EXPORT LONG SCardForgetReaderA(SCARDCONTEXT hContext, LPCSTR szReaderName) {
    DWORD r_idx, i;
    if (!sc_ctx_handle_decode(hContext, NULL)) return SCARD_E_INVALID_HANDLE;
    if (!szReaderName || szReaderName[0] == '\0') return SCARD_E_INVALID_PARAMETER;
    if (!sc_find_reader(szReaderName, &r_idx)) return SCARD_E_UNKNOWN_READER;

    for (i = 0u; i < MAX_CARDS; i++) {
        if (g_cards[i].used && g_cards[i].reader_idx == r_idx) {
            return SCARD_E_SHARING_VIOLATION;
        }
    }
    sc_memzero(&g_readers[r_idx], sizeof(g_readers[r_idx]));
    return SCARD_S_SUCCESS;
}

WASM_EXPORT LONG SCardForgetReaderW(SCARDCONTEXT hContext, LPCWSTR szReaderName) {
    char buf[SCARD_READER_NAME_MAX];
    if (!szReaderName || !sc_w_to_a(szReaderName, buf, sizeof(buf))) return SCARD_E_INVALID_PARAMETER;
    return SCardForgetReaderA(hContext, buf);
}

WASM_EXPORT LONG SCardAddReaderToGroupA(
    SCARDCONTEXT hContext,
    LPCSTR szReaderName,
    LPCSTR szGroupName
) {
    DWORD r_idx, g_idx;
    if (!sc_ctx_handle_decode(hContext, NULL)) return SCARD_E_INVALID_HANDLE;
    if (!szReaderName || !szGroupName) return SCARD_E_INVALID_PARAMETER;
    if (!sc_find_reader(szReaderName, &r_idx)) return SCARD_E_UNKNOWN_READER;
    if (!sc_find_group(szGroupName, &g_idx)) return SCARD_E_INVALID_VALUE;
    g_readers[r_idx].group_mask |= (1u << g_idx);
    return SCARD_S_SUCCESS;
}

WASM_EXPORT LONG SCardAddReaderToGroupW(
    SCARDCONTEXT hContext,
    LPCWSTR szReaderName,
    LPCWSTR szGroupName
) {
    char rbuf[SCARD_READER_NAME_MAX];
    char gbuf[SCARD_GROUP_NAME_MAX];
    if (!szReaderName || !szGroupName) return SCARD_E_INVALID_PARAMETER;
    if (!sc_w_to_a(szReaderName, rbuf, sizeof(rbuf))) return SCARD_E_INVALID_PARAMETER;
    if (!sc_w_to_a(szGroupName, gbuf, sizeof(gbuf))) return SCARD_E_INVALID_PARAMETER;
    return SCardAddReaderToGroupA(hContext, rbuf, gbuf);
}

WASM_EXPORT LONG SCardRemoveReaderFromGroupA(
    SCARDCONTEXT hContext,
    LPCSTR szReaderName,
    LPCSTR szGroupName
) {
    DWORD r_idx, g_idx;
    if (!sc_ctx_handle_decode(hContext, NULL)) return SCARD_E_INVALID_HANDLE;
    if (!szReaderName || !szGroupName) return SCARD_E_INVALID_PARAMETER;
    if (!sc_find_reader(szReaderName, &r_idx)) return SCARD_E_UNKNOWN_READER;
    if (!sc_find_group(szGroupName, &g_idx)) return SCARD_E_INVALID_VALUE;
    g_readers[r_idx].group_mask &= ~(1u << g_idx);
    return SCARD_S_SUCCESS;
}

WASM_EXPORT LONG SCardRemoveReaderFromGroupW(
    SCARDCONTEXT hContext,
    LPCWSTR szReaderName,
    LPCWSTR szGroupName
) {
    char rbuf[SCARD_READER_NAME_MAX];
    char gbuf[SCARD_GROUP_NAME_MAX];
    if (!szReaderName || !szGroupName) return SCARD_E_INVALID_PARAMETER;
    if (!sc_w_to_a(szReaderName, rbuf, sizeof(rbuf))) return SCARD_E_INVALID_PARAMETER;
    if (!sc_w_to_a(szGroupName, gbuf, sizeof(gbuf))) return SCARD_E_INVALID_PARAMETER;
    return SCardRemoveReaderFromGroupA(hContext, rbuf, gbuf);
}

/* ---- List reader groups / readers (supports SCARD_AUTOALLOCATE) ---- */

WASM_EXPORT LONG SCardListReaderGroupsA(
    SCARDCONTEXT hContext,
    LPSTR mszGroups,
    LPDWORD pcchGroups
) {
    DWORD needed = 1u; /* trailing double-null */
    DWORD i, count = 0u;
    LPSTR out;

    if (!sc_ctx_handle_decode(hContext, NULL)) return SCARD_E_INVALID_HANDLE;
    if (!pcchGroups) return SCARD_E_INVALID_PARAMETER;

    for (i = 0u; i < MAX_GROUPS; i++) {
        if (g_groups[i].used) {
            needed += (DWORD)sc_strlen_a(g_groups[i].name) + 1u;
            count++;
        }
    }
    if (count == 0u) needed = 2u; /* "\0\0" */

    if (!mszGroups) {
        *pcchGroups = needed;
        return SCARD_S_SUCCESS;
    }

    if (*pcchGroups == SCARD_AUTOALLOCATE) {
        char **pp = (char **)mszGroups;
        out = (LPSTR)sc_arena_alloc(hContext, needed);
        if (!out) return SCARD_E_NO_MEMORY;
        *pp = out;
    } else {
        if (*pcchGroups < needed) {
            *pcchGroups = needed;
            return SCARD_E_INSUFFICIENT_BUFFER;
        }
        out = mszGroups;
    }

    if (count == 0u) {
        out[0] = '\0';
        out[1] = '\0';
        *pcchGroups = 2u;
        return SCARD_S_SUCCESS;
    }

    {
        DWORD pos = 0u;
        for (i = 0u; i < MAX_GROUPS; i++) {
            if (g_groups[i].used) {
                DWORD len = (DWORD)sc_strlen_a(g_groups[i].name);
                sc_memcpy(&out[pos], g_groups[i].name, len);
                pos += len;
                out[pos++] = '\0';
            }
        }
        out[pos++] = '\0';
        *pcchGroups = pos;
    }
    return SCARD_S_SUCCESS;
}

WASM_EXPORT LONG SCardListReaderGroupsW(
    SCARDCONTEXT hContext,
    LPWSTR mszGroups,
    LPDWORD pcchGroups
) {
    DWORD needed = 1u;
    DWORD i, count = 0u;
    LPWSTR out;

    if (!sc_ctx_handle_decode(hContext, NULL)) return SCARD_E_INVALID_HANDLE;
    if (!pcchGroups) return SCARD_E_INVALID_PARAMETER;

    for (i = 0u; i < MAX_GROUPS; i++) {
        if (g_groups[i].used) {
            needed += (DWORD)sc_strlen_a(g_groups[i].name) + 1u;
            count++;
        }
    }
    if (count == 0u) needed = 2u;

    if (!mszGroups) {
        *pcchGroups = needed;
        return SCARD_S_SUCCESS;
    }

    if (*pcchGroups == SCARD_AUTOALLOCATE) {
        WCHAR **pp = (WCHAR **)mszGroups;
        out = (LPWSTR)sc_arena_alloc(hContext, needed * sizeof(WCHAR));
        if (!out) return SCARD_E_NO_MEMORY;
        *pp = out;
    } else {
        if (*pcchGroups < needed) {
            *pcchGroups = needed;
            return SCARD_E_INSUFFICIENT_BUFFER;
        }
        out = mszGroups;
    }

    if (count == 0u) {
        out[0] = 0u;
        out[1] = 0u;
        *pcchGroups = 2u;
        return SCARD_S_SUCCESS;
    }

    {
        DWORD pos = 0u, j;
        for (i = 0u; i < MAX_GROUPS; i++) {
            if (g_groups[i].used) {
                DWORD len = (DWORD)sc_strlen_a(g_groups[i].name);
                for (j = 0u; j < len; j++) {
                    out[pos++] = (WCHAR)(BYTE)g_groups[i].name[j];
                }
                out[pos++] = 0u;
            }
        }
        out[pos++] = 0u;
        *pcchGroups = pos;
    }
    return SCARD_S_SUCCESS;
}

WASM_EXPORT LONG SCardListReadersA(
    SCARDCONTEXT hContext,
    LPCSTR mszGroups,
    LPSTR mszReaders,
    LPDWORD pcchReaders
) {
    DWORD needed = 1u;
    DWORD i, count = 0u;
    LPSTR out;

    if (!sc_ctx_handle_decode(hContext, NULL)) return SCARD_E_INVALID_HANDLE;
    if (!pcchReaders) return SCARD_E_INVALID_PARAMETER;

    for (i = 0u; i < MAX_READERS; i++) {
        if (g_readers[i].used && sc_reader_matches_groups_a(&g_readers[i], mszGroups)) {
            needed += (DWORD)sc_strlen_a(g_readers[i].name) + 1u;
            count++;
        }
    }
    if (count == 0u) {
        *pcchReaders = 0u;
        return SCARD_E_NO_READERS_AVAILABLE;
    }

    if (!mszReaders) {
        *pcchReaders = needed;
        return SCARD_S_SUCCESS;
    }

    if (*pcchReaders == SCARD_AUTOALLOCATE) {
        char **pp = (char **)mszReaders;
        out = (LPSTR)sc_arena_alloc(hContext, needed);
        if (!out) return SCARD_E_NO_MEMORY;
        *pp = out;
    } else {
        if (*pcchReaders < needed) {
            *pcchReaders = needed;
            return SCARD_E_INSUFFICIENT_BUFFER;
        }
        out = mszReaders;
    }

    {
        DWORD pos = 0u;
        for (i = 0u; i < MAX_READERS; i++) {
            if (g_readers[i].used && sc_reader_matches_groups_a(&g_readers[i], mszGroups)) {
                DWORD len = (DWORD)sc_strlen_a(g_readers[i].name);
                sc_memcpy(&out[pos], g_readers[i].name, len);
                pos += len;
                out[pos++] = '\0';
            }
        }
        out[pos++] = '\0';
        *pcchReaders = pos;
    }
    return SCARD_S_SUCCESS;
}

WASM_EXPORT LONG SCardListReadersW(
    SCARDCONTEXT hContext,
    LPCWSTR mszGroups,
    LPWSTR mszReaders,
    LPDWORD pcchReaders
) {
    char groups_a[256];
    LPCSTR groups_ptr = NULL;
    DWORD needed = 1u;
    DWORD i, count = 0u;
    LPWSTR out;

    if (!sc_ctx_handle_decode(hContext, NULL)) return SCARD_E_INVALID_HANDLE;
    if (!pcchReaders) return SCARD_E_INVALID_PARAMETER;

    if (mszGroups && mszGroups[0] != 0u) {
        DWORD src = 0u, dst = 0u;
        while (!(mszGroups[src] == 0u && (src == 0u || mszGroups[src - 1u] == 0u))) {
            if (dst + 2u >= sizeof(groups_a)) return SCARD_E_INVALID_PARAMETER;
            groups_a[dst++] = (mszGroups[src] <= 0x7Fu) ? (char)mszGroups[src] : '?';
            src++;
            if (mszGroups[src - 1u] == 0u && mszGroups[src] == 0u) break;
        }
        groups_a[dst++] = '\0';
        groups_a[dst] = '\0';
        groups_ptr = groups_a;
    }

    for (i = 0u; i < MAX_READERS; i++) {
        if (g_readers[i].used && sc_reader_matches_groups_a(&g_readers[i], groups_ptr)) {
            needed += (DWORD)sc_strlen_a(g_readers[i].name) + 1u;
            count++;
        }
    }
    if (count == 0u) {
        *pcchReaders = 0u;
        return SCARD_E_NO_READERS_AVAILABLE;
    }

    if (!mszReaders) {
        *pcchReaders = needed;
        return SCARD_S_SUCCESS;
    }

    if (*pcchReaders == SCARD_AUTOALLOCATE) {
        WCHAR **pp = (WCHAR **)mszReaders;
        out = (LPWSTR)sc_arena_alloc(hContext, needed * sizeof(WCHAR));
        if (!out) return SCARD_E_NO_MEMORY;
        *pp = out;
    } else {
        if (*pcchReaders < needed) {
            *pcchReaders = needed;
            return SCARD_E_INSUFFICIENT_BUFFER;
        }
        out = mszReaders;
    }

    {
        DWORD pos = 0u, j;
        for (i = 0u; i < MAX_READERS; i++) {
            if (g_readers[i].used && sc_reader_matches_groups_a(&g_readers[i], groups_ptr)) {
                DWORD len = (DWORD)sc_strlen_a(g_readers[i].name);
                for (j = 0u; j < len; j++) {
                    out[pos++] = (WCHAR)(BYTE)g_readers[i].name[j];
                }
                out[pos++] = 0u;
            }
        }
        out[pos++] = 0u;
        *pcchReaders = pos;
    }
    return SCARD_S_SUCCESS;
}

/* ---- Card connection, transaction, status, attributes, transmit ---- */

WASM_EXPORT LONG SCardConnectA(
    SCARDCONTEXT hContext,
    LPCSTR szReader,
    DWORD dwShareMode,
    DWORD dwPreferredProtocols,
    LPSCARDHANDLE phCard,
    LPDWORD pdwActiveProtocol
) {
    DWORD ctx_idx, r_idx, c_slot = MAX_CARDS, i;
    SCardReaderSlot *r;
    DWORD proto = SCARD_PROTOCOL_UNDEFINED;

    if (!sc_ctx_handle_decode(hContext, &ctx_idx)) return SCARD_E_INVALID_HANDLE;
    if (!szReader || szReader[0] == '\0' || !phCard || !pdwActiveProtocol) {
        return SCARD_E_INVALID_PARAMETER;
    }
    if (dwShareMode != SCARD_SHARE_EXCLUSIVE &&
        dwShareMode != SCARD_SHARE_SHARED &&
        dwShareMode != SCARD_SHARE_DIRECT) {
        return SCARD_E_INVALID_VALUE;
    }
    if (!sc_find_reader(szReader, &r_idx)) return SCARD_E_UNKNOWN_READER;

    r = &g_readers[r_idx];
    if (dwShareMode != SCARD_SHARE_DIRECT) {
        if (r->card_state == SCARD_ABSENT || r->card_state == SCARD_UNKNOWN) {
            return SCARD_E_NO_SMARTCARD;
        }
        if (r->mute) return SCARD_W_UNRESPONSIVE_CARD;
        proto = sc_pick_protocol(dwPreferredProtocols, r->protocol_mask);
        if (proto == SCARD_PROTOCOL_UNDEFINED) return SCARD_E_PROTO_MISMATCH;
    }

    if (dwShareMode == SCARD_SHARE_EXCLUSIVE || dwShareMode == SCARD_SHARE_DIRECT) {
        if (r->exclusive_locked || r->shared_count > 0u) return SCARD_E_SHARING_VIOLATION;
    } else {
        if (r->exclusive_locked) return SCARD_E_SHARING_VIOLATION;
    }

    for (i = 0u; i < MAX_CARDS; i++) {
        if (!g_cards[i].used) {
            c_slot = i;
            break;
        }
    }
    if (c_slot == MAX_CARDS) return SCARD_E_NO_MEMORY;

    {
        WORD gen = sc_alloc_gen();
        g_cards[c_slot].used = TRUE;
        g_cards[c_slot].gen = gen;
        g_cards[c_slot].ctx_idx = ctx_idx;
        g_cards[c_slot].reader_idx = r_idx;
        g_cards[c_slot].share_mode = dwShareMode;
        g_cards[c_slot].active_protocol = proto;
        g_cards[c_slot].in_transaction = FALSE;
        g_cards[c_slot].reset_pending = FALSE;

        if (dwShareMode == SCARD_SHARE_EXCLUSIVE || dwShareMode == SCARD_SHARE_DIRECT) {
            r->exclusive_locked = TRUE;
        } else {
            r->shared_count++;
        }
        if (dwShareMode != SCARD_SHARE_DIRECT) {
            r->card_state = SCARD_SPECIFIC;
            r->active_protocol = proto;
            r->unpowered = FALSE;
        }
        *phCard = sc_make_card(c_slot, gen);
        *pdwActiveProtocol = proto;
    }
    return SCARD_S_SUCCESS;
}

WASM_EXPORT LONG SCardConnectW(
    SCARDCONTEXT hContext,
    LPCWSTR szReader,
    DWORD dwShareMode,
    DWORD dwPreferredProtocols,
    LPSCARDHANDLE phCard,
    LPDWORD pdwActiveProtocol
) {
    char rbuf[SCARD_READER_NAME_MAX];
    if (!szReader || !sc_w_to_a(szReader, rbuf, sizeof(rbuf))) return SCARD_E_INVALID_PARAMETER;
    return SCardConnectA(hContext, rbuf, dwShareMode, dwPreferredProtocols, phCard, pdwActiveProtocol);
}

WASM_EXPORT LONG SCardReconnect(
    SCARDHANDLE hCard,
    DWORD dwShareMode,
    DWORD dwPreferredProtocols,
    DWORD dwInitialization,
    LPDWORD pdwActiveProtocol
) {
    DWORD c_idx;
    SCardCardSlot *card;
    SCardReaderSlot *r;
    DWORD proto = SCARD_PROTOCOL_UNDEFINED;

    if (!sc_resolve_card(hCard, &c_idx)) return SCARD_E_INVALID_HANDLE;
    if (!pdwActiveProtocol) return SCARD_E_INVALID_PARAMETER;
    if (dwShareMode != SCARD_SHARE_EXCLUSIVE &&
        dwShareMode != SCARD_SHARE_SHARED &&
        dwShareMode != SCARD_SHARE_DIRECT) {
        return SCARD_E_INVALID_VALUE;
    }
    if (dwInitialization > SCARD_EJECT_CARD) return SCARD_E_INVALID_VALUE;

    card = &g_cards[c_idx];
    r = &g_readers[card->reader_idx];

    if (dwInitialization == SCARD_EJECT_CARD) {
        r->card_state = SCARD_ABSENT;
        r->active_protocol = SCARD_PROTOCOL_UNDEFINED;
        r->event_count++;
        *pdwActiveProtocol = SCARD_PROTOCOL_UNDEFINED;
        return SCARD_W_REMOVED_CARD;
    }

    if (dwShareMode != SCARD_SHARE_DIRECT) {
        if (r->card_state == SCARD_ABSENT || r->card_state == SCARD_UNKNOWN) {
            return SCARD_E_NO_SMARTCARD;
        }
        proto = sc_pick_protocol(dwPreferredProtocols, r->protocol_mask);
        if (proto == SCARD_PROTOCOL_UNDEFINED) return SCARD_E_PROTO_MISMATCH;
    }

    /* Check sharing conflict excluding this card's existing share */
    if (dwShareMode == SCARD_SHARE_EXCLUSIVE || dwShareMode == SCARD_SHARE_DIRECT) {
        if (card->share_mode == SCARD_SHARE_SHARED && r->shared_count > 1u) {
            return SCARD_E_SHARING_VIOLATION;
        }
    }

    if (card->share_mode == SCARD_SHARE_SHARED && r->shared_count > 0u) r->shared_count--;
    if (card->share_mode == SCARD_SHARE_EXCLUSIVE || card->share_mode == SCARD_SHARE_DIRECT) {
        r->exclusive_locked = FALSE;
    }

    card->share_mode = dwShareMode;
    card->active_protocol = proto;
    if (dwShareMode == SCARD_SHARE_EXCLUSIVE || dwShareMode == SCARD_SHARE_DIRECT) {
        r->exclusive_locked = TRUE;
    } else {
        r->shared_count++;
    }

    if (dwInitialization == SCARD_UNPOWER_CARD) {
        r->card_state = SCARD_PRESENT;
        r->unpowered = TRUE;
    } else if (dwShareMode != SCARD_SHARE_DIRECT) {
        r->card_state = SCARD_SPECIFIC;
        r->unpowered = FALSE;
        r->active_protocol = proto;
    }
    r->event_count++;
    *pdwActiveProtocol = proto;
    return SCARD_S_SUCCESS;
}

WASM_EXPORT LONG SCardDisconnect(SCARDHANDLE hCard, DWORD dwDisposition) {
    DWORD c_idx;
    if (!sc_resolve_card(hCard, &c_idx)) return SCARD_E_INVALID_HANDLE;
    if (dwDisposition > SCARD_EJECT_CARD) return SCARD_E_INVALID_VALUE;
    sc_card_release_slot(c_idx, dwDisposition);
    return SCARD_S_SUCCESS;
}

WASM_EXPORT LONG SCardBeginTransaction(SCARDHANDLE hCard) {
    DWORD c_idx;
    SCardCardSlot *card;
    SCardReaderSlot *r;

    if (!sc_resolve_card(hCard, &c_idx)) return SCARD_E_INVALID_HANDLE;
    card = &g_cards[c_idx];
    r = &g_readers[card->reader_idx];

    if (r->tx_owner_card_idx != 0u && r->tx_owner_card_idx != c_idx + 1u) {
        return SCARD_E_SHARING_VIOLATION;
    }
    r->tx_owner_card_idx = c_idx + 1u;
    card->in_transaction = TRUE;
    return SCARD_S_SUCCESS;
}

WASM_EXPORT LONG SCardEndTransaction(SCARDHANDLE hCard, DWORD dwDisposition) {
    DWORD c_idx;
    SCardCardSlot *card;
    SCardReaderSlot *r;

    if (!sc_resolve_card(hCard, &c_idx)) return SCARD_E_INVALID_HANDLE;
    if (dwDisposition > SCARD_EJECT_CARD) return SCARD_E_INVALID_VALUE;
    card = &g_cards[c_idx];
    r = &g_readers[card->reader_idx];

    if (!card->in_transaction || r->tx_owner_card_idx != c_idx + 1u) {
        return SCARD_E_NOT_TRANSACTED;
    }
    card->in_transaction = FALSE;
    r->tx_owner_card_idx = 0u;

    if (dwDisposition == SCARD_RESET_CARD && r->card_state >= SCARD_PRESENT) {
        r->card_state = SCARD_SPECIFIC;
        r->unpowered = FALSE;
        r->event_count++;
    } else if (dwDisposition == SCARD_UNPOWER_CARD && r->card_state >= SCARD_PRESENT) {
        r->card_state = SCARD_PRESENT;
        r->unpowered = TRUE;
        r->event_count++;
    } else if (dwDisposition == SCARD_EJECT_CARD) {
        r->card_state = SCARD_ABSENT;
        r->active_protocol = SCARD_PROTOCOL_UNDEFINED;
        r->atr_len = 0u;
        r->event_count++;
    }
    return SCARD_S_SUCCESS;
}

WASM_EXPORT LONG SCardStatusA(
    SCARDHANDLE hCard,
    LPSTR mszReaderNames,
    LPDWORD pcchReaderLen,
    LPDWORD pdwState,
    LPDWORD pdwProtocol,
    LPBYTE pbAtr,
    LPDWORD pcbAtrLen
) {
    DWORD c_idx;
    SCardCardSlot *card;
    SCardReaderSlot *r;
    DWORD name_needed;
    SCARDCONTEXT ctx_handle;

    if (!sc_resolve_card(hCard, &c_idx)) return SCARD_E_INVALID_HANDLE;
    card = &g_cards[c_idx];
    r = &g_readers[card->reader_idx];
    ctx_handle = sc_ctx_handle_encode(card->ctx_idx, g_ctxs[card->ctx_idx].gen);

    name_needed = (DWORD)sc_strlen_a(r->name) + 2u; /* double-null */

    if (pcchReaderLen) {
        if (!mszReaderNames) {
            *pcchReaderLen = name_needed;
        } else if (*pcchReaderLen == SCARD_AUTOALLOCATE) {
            char **pp = (char **)mszReaderNames;
            LPSTR out = (LPSTR)sc_arena_alloc(ctx_handle, name_needed);
            if (!out) return SCARD_E_NO_MEMORY;
            sc_memcpy(out, r->name, name_needed - 2u);
            out[name_needed - 2u] = '\0';
            out[name_needed - 1u] = '\0';
            *pp = out;
            *pcchReaderLen = name_needed;
        } else if (*pcchReaderLen < name_needed) {
            *pcchReaderLen = name_needed;
            return SCARD_E_INSUFFICIENT_BUFFER;
        } else {
            sc_memcpy(mszReaderNames, r->name, name_needed - 2u);
            mszReaderNames[name_needed - 2u] = '\0';
            mszReaderNames[name_needed - 1u] = '\0';
            *pcchReaderLen = name_needed;
        }
    }

    if (pdwState) *pdwState = r->card_state;
    if (pdwProtocol) *pdwProtocol = card->active_protocol;

    if (pcbAtrLen) {
        if (!pbAtr) {
            *pcbAtrLen = r->atr_len;
        } else if (*pcbAtrLen == SCARD_AUTOALLOCATE) {
            BYTE **pp = (BYTE **)pbAtr;
            BYTE *out = (BYTE *)sc_arena_alloc(ctx_handle, r->atr_len > 0u ? r->atr_len : 1u);
            if (!out) return SCARD_E_NO_MEMORY;
            if (r->atr_len > 0u) sc_memcpy(out, r->atr, r->atr_len);
            *pp = out;
            *pcbAtrLen = r->atr_len;
        } else if (*pcbAtrLen < r->atr_len) {
            *pcbAtrLen = r->atr_len;
            return SCARD_E_INSUFFICIENT_BUFFER;
        } else {
            if (r->atr_len > 0u) sc_memcpy(pbAtr, r->atr, r->atr_len);
            *pcbAtrLen = r->atr_len;
        }
    }
    return SCARD_S_SUCCESS;
}

WASM_EXPORT LONG SCardStatusW(
    SCARDHANDLE hCard,
    LPWSTR mszReaderNames,
    LPDWORD pcchReaderLen,
    LPDWORD pdwState,
    LPDWORD pdwProtocol,
    LPBYTE pbAtr,
    LPDWORD pcbAtrLen
) {
    DWORD c_idx;
    SCardCardSlot *card;
    SCardReaderSlot *r;
    DWORD name_len, name_needed, j;
    SCARDCONTEXT ctx_handle;

    if (!sc_resolve_card(hCard, &c_idx)) return SCARD_E_INVALID_HANDLE;
    card = &g_cards[c_idx];
    r = &g_readers[card->reader_idx];
    ctx_handle = sc_ctx_handle_encode(card->ctx_idx, g_ctxs[card->ctx_idx].gen);

    name_len = (DWORD)sc_strlen_a(r->name);
    name_needed = name_len + 2u;

    if (pcchReaderLen) {
        if (!mszReaderNames) {
            *pcchReaderLen = name_needed;
        } else if (*pcchReaderLen == SCARD_AUTOALLOCATE) {
            WCHAR **pp = (WCHAR **)mszReaderNames;
            LPWSTR out = (LPWSTR)sc_arena_alloc(ctx_handle, name_needed * sizeof(WCHAR));
            if (!out) return SCARD_E_NO_MEMORY;
            for (j = 0u; j < name_len; j++) out[j] = (WCHAR)(BYTE)r->name[j];
            out[name_len] = 0u;
            out[name_len + 1u] = 0u;
            *pp = out;
            *pcchReaderLen = name_needed;
        } else if (*pcchReaderLen < name_needed) {
            *pcchReaderLen = name_needed;
            return SCARD_E_INSUFFICIENT_BUFFER;
        } else {
            for (j = 0u; j < name_len; j++) mszReaderNames[j] = (WCHAR)(BYTE)r->name[j];
            mszReaderNames[name_len] = 0u;
            mszReaderNames[name_len + 1u] = 0u;
            *pcchReaderLen = name_needed;
        }
    }

    if (pdwState) *pdwState = r->card_state;
    if (pdwProtocol) *pdwProtocol = card->active_protocol;

    if (pcbAtrLen) {
        if (!pbAtr) {
            *pcbAtrLen = r->atr_len;
        } else if (*pcbAtrLen == SCARD_AUTOALLOCATE) {
            BYTE **pp = (BYTE **)pbAtr;
            BYTE *out = (BYTE *)sc_arena_alloc(ctx_handle, r->atr_len > 0u ? r->atr_len : 1u);
            if (!out) return SCARD_E_NO_MEMORY;
            if (r->atr_len > 0u) sc_memcpy(out, r->atr, r->atr_len);
            *pp = out;
            *pcbAtrLen = r->atr_len;
        } else if (*pcbAtrLen < r->atr_len) {
            *pcbAtrLen = r->atr_len;
            return SCARD_E_INSUFFICIENT_BUFFER;
        } else {
            if (r->atr_len > 0u) sc_memcpy(pbAtr, r->atr, r->atr_len);
            *pcbAtrLen = r->atr_len;
        }
    }
    return SCARD_S_SUCCESS;
}

static DWORD sc_build_reader_event_state(const SCardReaderSlot *r) {
    DWORD st = (r->event_count & 0xFFFFu) << 16;
    if (r->card_state == SCARD_ABSENT || r->card_state == SCARD_UNKNOWN) {
        st |= SCARD_STATE_EMPTY;
    } else {
        st |= SCARD_STATE_PRESENT;
        if (r->mute) st |= SCARD_STATE_MUTE;
        if (r->unpowered) st |= SCARD_STATE_UNPOWERED;
    }
    if (r->exclusive_locked) st |= SCARD_STATE_EXCLUSIVE | SCARD_STATE_INUSE;
    else if (r->shared_count > 0u) st |= SCARD_STATE_INUSE;
    return st;
}

WASM_EXPORT LONG SCardGetStatusChangeA(
    SCARDCONTEXT hContext,
    DWORD dwTimeout,
    LPSCARD_READERSTATEA rgReaderStates,
    DWORD cReaders
) {
    DWORD ctx_idx, i;
    (void)dwTimeout;

    if (!sc_ctx_handle_decode(hContext, &ctx_idx)) return SCARD_E_INVALID_HANDLE;
    if (g_ctxs[ctx_idx].cancelled) {
        g_ctxs[ctx_idx].cancelled = FALSE;
        return SCARD_E_CANCELLED;
    }
    if (cReaders > 0u && !rgReaderStates) return SCARD_E_INVALID_PARAMETER;

    for (i = 0u; i < cReaders; i++) {
        SCARD_READERSTATEA *rs = &rgReaderStates[i];
        DWORD r_idx;
        if (rs->dwCurrentState & SCARD_STATE_IGNORE) {
            rs->dwEventState = SCARD_STATE_IGNORE;
            continue;
        }
        if (!rs->szReader || !sc_find_reader(rs->szReader, &r_idx)) {
            rs->dwEventState = SCARD_STATE_UNKNOWN | SCARD_STATE_UNAVAILABLE;
            rs->cbAtr = 0u;
            if ((rs->dwCurrentState & ~SCARD_STATE_CHANGED) != rs->dwEventState) {
                rs->dwEventState |= SCARD_STATE_CHANGED;
            }
            continue;
        }
        {
            SCardReaderSlot *r = &g_readers[r_idx];
            DWORD ev = sc_build_reader_event_state(r);
            rs->cbAtr = r->atr_len;
            sc_memzero(rs->rgbAtr, sizeof(rs->rgbAtr));
            if (r->atr_len > 0u) sc_memcpy(rs->rgbAtr, r->atr, r->atr_len);
            if ((rs->dwCurrentState & ~SCARD_STATE_CHANGED) != ev) {
                ev |= SCARD_STATE_CHANGED;
            }
            rs->dwEventState = ev;
        }
    }
    return SCARD_S_SUCCESS;
}

WASM_EXPORT LONG SCardGetStatusChangeW(
    SCARDCONTEXT hContext,
    DWORD dwTimeout,
    LPSCARD_READERSTATEW rgReaderStates,
    DWORD cReaders
) {
    DWORD ctx_idx, i;
    (void)dwTimeout;

    if (!sc_ctx_handle_decode(hContext, &ctx_idx)) return SCARD_E_INVALID_HANDLE;
    if (g_ctxs[ctx_idx].cancelled) {
        g_ctxs[ctx_idx].cancelled = FALSE;
        return SCARD_E_CANCELLED;
    }
    if (cReaders > 0u && !rgReaderStates) return SCARD_E_INVALID_PARAMETER;

    for (i = 0u; i < cReaders; i++) {
        SCARD_READERSTATEW *rs = &rgReaderStates[i];
        char rbuf[SCARD_READER_NAME_MAX];
        DWORD r_idx;
        if (rs->dwCurrentState & SCARD_STATE_IGNORE) {
            rs->dwEventState = SCARD_STATE_IGNORE;
            continue;
        }
        if (!rs->szReader || !sc_w_to_a(rs->szReader, rbuf, sizeof(rbuf)) ||
            !sc_find_reader(rbuf, &r_idx)) {
            rs->dwEventState = SCARD_STATE_UNKNOWN | SCARD_STATE_UNAVAILABLE;
            rs->cbAtr = 0u;
            if ((rs->dwCurrentState & ~SCARD_STATE_CHANGED) != rs->dwEventState) {
                rs->dwEventState |= SCARD_STATE_CHANGED;
            }
            continue;
        }
        {
            SCardReaderSlot *r = &g_readers[r_idx];
            DWORD ev = sc_build_reader_event_state(r);
            rs->cbAtr = r->atr_len;
            sc_memzero(rs->rgbAtr, sizeof(rs->rgbAtr));
            if (r->atr_len > 0u) sc_memcpy(rs->rgbAtr, r->atr, r->atr_len);
            if ((rs->dwCurrentState & ~SCARD_STATE_CHANGED) != ev) {
                ev |= SCARD_STATE_CHANGED;
            }
            rs->dwEventState = ev;
        }
    }
    return SCARD_S_SUCCESS;
}

WASM_EXPORT LONG SCardGetAttrib(
    SCARDHANDLE hCard,
    DWORD dwAttrId,
    LPBYTE pbAttr,
    LPDWORD pcbAttrLen
) {
    DWORD c_idx;
    SCardCardSlot *card;
    SCardReaderSlot *r;
    DWORD val = 0u;
    const BYTE *src = NULL;
    DWORD src_len = 0u;
    WCHAR wname[SCARD_READER_NAME_MAX];

    if (!sc_resolve_card(hCard, &c_idx)) return SCARD_E_INVALID_HANDLE;
    if (!pcbAttrLen) return SCARD_E_INVALID_PARAMETER;
    card = &g_cards[c_idx];
    r = &g_readers[card->reader_idx];

    switch (dwAttrId) {
        case SCARD_ATTR_ATR_STRING:
            src = r->atr;
            src_len = r->atr_len;
            break;
        case SCARD_ATTR_CURRENT_PROTOCOL_TYPE:
            val = card->active_protocol;
            src = (const BYTE *)&val;
            src_len = sizeof(DWORD);
            break;
        case SCARD_ATTR_ICC_PRESENCE: {
            BYTE p = (r->card_state >= SCARD_PRESENT) ? 2u : 0u;
            if (!pbAttr) { *pcbAttrLen = 1u; return SCARD_S_SUCCESS; }
            if (*pcbAttrLen < 1u) { *pcbAttrLen = 1u; return SCARD_E_INSUFFICIENT_BUFFER; }
            pbAttr[0] = p;
            *pcbAttrLen = 1u;
            return SCARD_S_SUCCESS;
        }
        case SCARD_ATTR_DEVICE_IN_USE:
            val = (r->exclusive_locked || r->shared_count > 0u) ? 1u : 0u;
            src = (const BYTE *)&val;
            src_len = sizeof(DWORD);
            break;
        case SCARD_ATTR_DEVICE_UNIT:
            val = card->reader_idx;
            src = (const BYTE *)&val;
            src_len = sizeof(DWORD);
            break;
        case SCARD_ATTR_DEVICE_FRIENDLY_NAME_A:
        case SCARD_ATTR_DEVICE_SYSTEM_NAME_A:
            src = (const BYTE *)r->name;
            src_len = (DWORD)sc_strlen_a(r->name) + 1u;
            break;
        case SCARD_ATTR_DEVICE_FRIENDLY_NAME_W:
        case SCARD_ATTR_DEVICE_SYSTEM_NAME_W: {
            DWORD len = (DWORD)sc_strlen_a(r->name);
            DWORD j;
            for (j = 0u; j < len; j++) wname[j] = (WCHAR)(BYTE)r->name[j];
            wname[len] = 0u;
            src = (const BYTE *)wname;
            src_len = (len + 1u) * sizeof(WCHAR);
            break;
        }
        default:
            return SCARD_E_UNSUPPORTED_FEATURE;
    }

    if (!pbAttr) {
        *pcbAttrLen = src_len;
        return SCARD_S_SUCCESS;
    }
    if (*pcbAttrLen < src_len) {
        *pcbAttrLen = src_len;
        return SCARD_E_INSUFFICIENT_BUFFER;
    }
    if (src_len > 0u) sc_memcpy(pbAttr, src, src_len);
    *pcbAttrLen = src_len;
    return SCARD_S_SUCCESS;
}

/* ---- ISO/IEC 7816-4 APDU framing ---- */

WASM_EXPORT DWORD SCardApduValidate(const BYTE *buf, DWORD buf_len) {
    DWORD ext_len;
    if (!buf || buf_len < 4u) return SCARD_APDU_CASE_INVALID;
    /* Case 1: CLA INS P1 P2 */
    if (buf_len == 4u) return SCARD_APDU_CASE_1;
    /* Case 2S: CLA INS P1 P2 Le */
    if (buf_len == 5u) return SCARD_APDU_CASE_2S;

    if (buf[4] != 0u) {
        /* Short form with Lc = buf[4] (1..255) */
        DWORD lc = (DWORD)buf[4];
        if (buf_len == 5u + lc) return SCARD_APDU_CASE_3S;
        if (buf_len == 6u + lc) return SCARD_APDU_CASE_4S;
        return SCARD_APDU_CASE_INVALID;
    }

    /* Extended form: byte 4 is 0x00, requires at least 7 bytes */
    if (buf_len < 7u) return SCARD_APDU_CASE_INVALID;
    ext_len = ((DWORD)buf[5] << 8) | (DWORD)buf[6];
    if (buf_len == 7u) return SCARD_APDU_CASE_2E;
    if (ext_len == 0u) return SCARD_APDU_CASE_INVALID;
    if (buf_len == 7u + ext_len) return SCARD_APDU_CASE_3E;
    if (buf_len == 9u + ext_len) return SCARD_APDU_CASE_4E;
    return SCARD_APDU_CASE_INVALID;
}

WASM_EXPORT LONG SCardApduParse(const BYTE *buf, DWORD buf_len, SCARD_APDU_PARSED *out) {
    DWORD apdu_case;
    if (!buf || !out) return SCARD_E_INVALID_PARAMETER;
    apdu_case = SCardApduValidate(buf, buf_len);
    if (apdu_case == SCARD_APDU_CASE_INVALID) return SCARD_E_INVALID_PARAMETER;

    sc_memzero(out, sizeof(*out));
    out->apdu_case = apdu_case;
    out->cla = buf[0];
    out->ins = buf[1];
    out->p1  = buf[2];
    out->p2  = buf[3];
    out->total_len = buf_len;

    switch (apdu_case) {
        case SCARD_APDU_CASE_1:
            break;
        case SCARD_APDU_CASE_2S:
            out->has_le = 1u;
            out->le = (buf[4] == 0u) ? 256u : (DWORD)buf[4];
            break;
        case SCARD_APDU_CASE_3S:
            out->data_offset = 5u;
            out->lc = (DWORD)buf[4];
            break;
        case SCARD_APDU_CASE_4S:
            out->data_offset = 5u;
            out->lc = (DWORD)buf[4];
            out->has_le = 1u;
            out->le = (buf[5u + out->lc] == 0u) ? 256u : (DWORD)buf[5u + out->lc];
            break;
        case SCARD_APDU_CASE_2E: {
            DWORD raw_le = ((DWORD)buf[5] << 8) | (DWORD)buf[6];
            out->is_extended = 1u;
            out->has_le = 1u;
            out->le = (raw_le == 0u) ? 65536u : raw_le;
            break;
        }
        case SCARD_APDU_CASE_3E:
            out->is_extended = 1u;
            out->data_offset = 7u;
            out->lc = ((DWORD)buf[5] << 8) | (DWORD)buf[6];
            break;
        case SCARD_APDU_CASE_4E: {
            DWORD lc = ((DWORD)buf[5] << 8) | (DWORD)buf[6];
            DWORD raw_le = ((DWORD)buf[7u + lc] << 8) | (DWORD)buf[8u + lc];
            out->is_extended = 1u;
            out->data_offset = 7u;
            out->lc = lc;
            out->has_le = 1u;
            out->le = (raw_le == 0u) ? 65536u : raw_le;
            break;
        }
        default:
            return SCARD_E_INVALID_PARAMETER;
    }
    return SCARD_S_SUCCESS;
}

WASM_EXPORT LONG SCardApduPack(
    BYTE cla,
    BYTE ins,
    BYTE p1,
    BYTE p2,
    const BYTE *data,
    DWORD lc,
    DWORD le,
    BYTE has_le,
    BYTE force_extended,
    BYTE *out_buf,
    DWORD out_cap,
    LPDWORD out_len
) {
    BOOL ext = FALSE;
    DWORD needed = 4u;
    DWORD pos = 0u;

    if (!out_len) return SCARD_E_INVALID_PARAMETER;
    if (lc > 65535u) return SCARD_E_INVALID_PARAMETER;
    if (lc > 0u && !data) return SCARD_E_INVALID_PARAMETER;
    if (has_le && (le == 0u || le > 65536u)) return SCARD_E_INVALID_PARAMETER;

    if (force_extended || lc > 255u || (has_le && le > 256u)) {
        ext = TRUE;
    }

    if (lc == 0u && !has_le) {
        needed = 4u;
    } else if (lc == 0u && has_le) {
        needed = ext ? 7u : 5u;
    } else if (lc > 0u && !has_le) {
        needed = (ext ? 7u : 5u) + lc;
    } else {
        needed = (ext ? 9u : 6u) + lc;
    }

    if (!out_buf) {
        *out_len = needed;
        return SCARD_S_SUCCESS;
    }
    if (out_cap < needed) {
        *out_len = needed;
        return SCARD_E_INSUFFICIENT_BUFFER;
    }

    out_buf[pos++] = cla;
    out_buf[pos++] = ins;
    out_buf[pos++] = p1;
    out_buf[pos++] = p2;

    if (lc == 0u && has_le) {
        if (ext) {
            WORD le_enc = (le == 65536u) ? 0u : (WORD)le;
            out_buf[pos++] = 0u;
            out_buf[pos++] = (BYTE)((le_enc >> 8) & 0xFFu);
            out_buf[pos++] = (BYTE)(le_enc & 0xFFu);
        } else {
            out_buf[pos++] = (le == 256u) ? 0u : (BYTE)le;
        }
    } else if (lc > 0u) {
        if (ext) {
            out_buf[pos++] = 0u;
            out_buf[pos++] = (BYTE)((lc >> 8) & 0xFFu);
            out_buf[pos++] = (BYTE)(lc & 0xFFu);
            sc_memcpy(&out_buf[pos], data, lc);
            pos += lc;
            if (has_le) {
                WORD le_enc = (le == 65536u) ? 0u : (WORD)le;
                out_buf[pos++] = (BYTE)((le_enc >> 8) & 0xFFu);
                out_buf[pos++] = (BYTE)(le_enc & 0xFFu);
            }
        } else {
            out_buf[pos++] = (BYTE)lc;
            sc_memcpy(&out_buf[pos], data, lc);
            pos += lc;
            if (has_le) {
                out_buf[pos++] = (le == 256u) ? 0u : (BYTE)le;
            }
        }
    }

    *out_len = pos;
    return SCARD_S_SUCCESS;
}

WASM_EXPORT LONG SCardApduPackResponse(
    const BYTE *data,
    DWORD data_len,
    BYTE sw1,
    BYTE sw2,
    BYTE *out_buf,
    DWORD out_cap,
    LPDWORD out_len
) {
    DWORD needed = data_len + 2u;
    if (!out_len) return SCARD_E_INVALID_PARAMETER;
    if (data_len > 0u && !data) return SCARD_E_INVALID_PARAMETER;
    if (needed < data_len) return SCARD_E_INVALID_PARAMETER;

    if (!out_buf) {
        *out_len = needed;
        return SCARD_S_SUCCESS;
    }
    if (out_cap < needed) {
        *out_len = needed;
        return SCARD_E_INSUFFICIENT_BUFFER;
    }

    if (data_len > 0u) sc_memcpy(out_buf, data, data_len);
    out_buf[data_len] = sw1;
    out_buf[data_len + 1u] = sw2;
    *out_len = needed;
    return SCARD_S_SUCCESS;
}

WASM_EXPORT LONG SCardApduParseResponse(
    const BYTE *buf,
    DWORD buf_len,
    LPDWORD data_len,
    BYTE *out_sw1,
    BYTE *out_sw2
) {
    if (!buf || buf_len < 2u || !data_len || !out_sw1 || !out_sw2) {
        return SCARD_E_INVALID_PARAMETER;
    }
    *data_len = buf_len - 2u;
    *out_sw1 = buf[buf_len - 2u];
    *out_sw2 = buf[buf_len - 1u];
    return SCARD_S_SUCCESS;
}

WASM_EXPORT DWORD SCardApduClassifySW(BYTE sw1, BYTE sw2) {
    if (sw1 == 0x90u && sw2 == 0x00u) return SCARD_SW_NORMAL;
    if (sw1 == 0x61u) return SCARD_SW_NORMAL_MORE_DATA;
    if (sw1 == 0x62u) return SCARD_SW_WARNING_NV_UNCHANGED;
    if (sw1 == 0x63u) return SCARD_SW_WARNING_NV_CHANGED;
    if (sw1 == 0x64u) return SCARD_SW_ERROR_NV_UNCHANGED;
    if (sw1 == 0x65u) return SCARD_SW_ERROR_NV_CHANGED;
    if (sw1 == 0x67u && sw2 == 0x00u) return SCARD_SW_WRONG_LENGTH;
    if (sw1 == 0x68u) return SCARD_SW_CLA_NOT_SUPPORTED_SUB;
    if (sw1 == 0x69u) return SCARD_SW_COMMAND_NOT_ALLOWED;
    if (sw1 == 0x6Au) return SCARD_SW_WRONG_PARAMETERS;
    if (sw1 == 0x6Bu && sw2 == 0x00u) return SCARD_SW_WRONG_P1P2;
    if (sw1 == 0x6Cu) return SCARD_SW_WRONG_LE;
    if (sw1 == 0x6Du && sw2 == 0x00u) return SCARD_SW_INS_NOT_SUPPORTED;
    if (sw1 == 0x6Eu && sw2 == 0x00u) return SCARD_SW_CLA_NOT_SUPPORTED;
    if (sw1 == 0x6Fu && sw2 == 0x00u) return SCARD_SW_NO_PRECISE_DIAGNOSIS;
    return SCARD_SW_UNKNOWN;
}

WASM_EXPORT LONG SCardApduSWToSCardError(BYTE sw1, BYTE sw2) {
    if (sw1 == 0x90u && sw2 == 0x00u) return SCARD_S_SUCCESS;
    if (sw1 == 0x61u) return SCARD_S_SUCCESS;
    if (sw1 == 0x62u && sw2 == 0x82u) return SCARD_W_EOF;
    if (sw1 == 0x63u && sw2 == 0xC0u) return SCARD_W_CHV_BLOCKED;
    if (sw1 == 0x63u && (sw2 & 0xF0u) == 0xC0u) return SCARD_W_WRONG_CHV;
    if (sw1 == 0x67u && sw2 == 0x00u) return SCARD_E_INVALID_PARAMETER;
    if (sw1 == 0x69u && sw2 == 0x82u) return SCARD_W_SECURITY_VIOLATION;
    if (sw1 == 0x69u && sw2 == 0x83u) return SCARD_W_CHV_BLOCKED;
    if (sw1 == 0x69u && sw2 == 0x84u) return SCARD_E_INVALID_VALUE;
    if (sw1 == 0x69u && sw2 == 0x85u) return SCARD_E_UNEXPECTED;
    if (sw1 == 0x6Au && sw2 == 0x80u) return SCARD_E_INVALID_VALUE;
    if (sw1 == 0x6Au && sw2 == 0x81u) return SCARD_E_UNSUPPORTED_FEATURE;
    if (sw1 == 0x6Au && sw2 == 0x82u) return SCARD_E_FILE_NOT_FOUND;
    if (sw1 == 0x6Au && sw2 == 0x83u) return SCARD_E_DIR_NOT_FOUND;
    if (sw1 == 0x6Au && sw2 == 0x84u) return SCARD_E_WRITE_TOO_MANY;
    if (sw1 == 0x6Au && sw2 == 0x86u) return SCARD_E_INVALID_PARAMETER;
    if (sw1 == 0x6Au && sw2 == 0x88u) return SCARD_E_FILE_NOT_FOUND;
    if (sw1 == 0x6Bu && sw2 == 0x00u) return SCARD_E_INVALID_PARAMETER;
    if (sw1 == 0x6Cu) return SCARD_E_INSUFFICIENT_BUFFER;
    if (sw1 == 0x6Du && sw2 == 0x00u) return SCARD_E_UNSUPPORTED_FEATURE;
    if (sw1 == 0x6Eu && sw2 == 0x00u) return SCARD_E_UNSUPPORTED_FEATURE;
    if (sw1 == 0x6Fu && sw2 == 0x00u) return SCARD_E_UNEXPECTED;
    return SCARD_F_UNKNOWN_ERROR;
}

WASM_EXPORT LONG SCardApduSWDescriptionA(
    BYTE sw1,
    BYTE sw2,
    LPSTR out_buf,
    DWORD out_cap,
    LPDWORD out_len
) {
    const char *msg = "Unknown status word";
    DWORD len;

    if (!out_len) return SCARD_E_INVALID_PARAMETER;

    if (sw1 == 0x90u && sw2 == 0x00u) msg = "Normal processing";
    else if (sw1 == 0x61u) msg = "More response bytes available";
    else if (sw1 == 0x62u && sw2 == 0x82u) msg = "End of file or record reached before Le bytes";
    else if (sw1 == 0x62u) msg = "Warning: state of non-volatile memory unchanged";
    else if (sw1 == 0x63u && sw2 == 0xC0u) msg = "Warning: counter exhausted";
    else if (sw1 == 0x63u && (sw2 & 0xF0u) == 0xC0u) msg = "Warning: verification failed with retries remaining";
    else if (sw1 == 0x63u) msg = "Warning: state of non-volatile memory changed";
    else if (sw1 == 0x64u) msg = "Execution error: non-volatile memory unchanged";
    else if (sw1 == 0x65u) msg = "Execution error: non-volatile memory changed";
    else if (sw1 == 0x67u && sw2 == 0x00u) msg = "Wrong length";
    else if (sw1 == 0x68u && sw2 == 0x81u) msg = "Logical channel not supported";
    else if (sw1 == 0x68u && sw2 == 0x82u) msg = "Secure messaging not supported";
    else if (sw1 == 0x68u) msg = "Functions in CLA not supported";
    else if (sw1 == 0x69u && sw2 == 0x82u) msg = "Security status not satisfied";
    else if (sw1 == 0x69u && sw2 == 0x83u) msg = "Authentication method blocked";
    else if (sw1 == 0x69u && sw2 == 0x84u) msg = "Reference data not usable";
    else if (sw1 == 0x69u && sw2 == 0x85u) msg = "Conditions of use not satisfied";
    else if (sw1 == 0x69u && sw2 == 0x86u) msg = "Command not allowed (no current EF)";
    else if (sw1 == 0x69u) msg = "Command not allowed";
    else if (sw1 == 0x6Au && sw2 == 0x80u) msg = "Incorrect parameters in command data field";
    else if (sw1 == 0x6Au && sw2 == 0x81u) msg = "Function not supported";
    else if (sw1 == 0x6Au && sw2 == 0x82u) msg = "File or application not found";
    else if (sw1 == 0x6Au && sw2 == 0x83u) msg = "Record not found";
    else if (sw1 == 0x6Au && sw2 == 0x84u) msg = "Not enough memory space in file";
    else if (sw1 == 0x6Au && sw2 == 0x86u) msg = "Incorrect parameters P1-P2";
    else if (sw1 == 0x6Au && sw2 == 0x88u) msg = "Referenced data or reference data not found";
    else if (sw1 == 0x6Au) msg = "Wrong parameters P1-P2";
    else if (sw1 == 0x6Bu && sw2 == 0x00u) msg = "Wrong parameters P1-P2";
    else if (sw1 == 0x6Cu) msg = "Wrong Le field";
    else if (sw1 == 0x6Du && sw2 == 0x00u) msg = "Instruction code not supported or invalid";
    else if (sw1 == 0x6Eu && sw2 == 0x00u) msg = "Class not supported";
    else if (sw1 == 0x6Fu && sw2 == 0x00u) msg = "No precise diagnosis";

    len = (DWORD)sc_strlen_a(msg) + 1u;
    if (!out_buf) {
        *out_len = len;
        return SCARD_S_SUCCESS;
    }
    if (out_cap < len) {
        *out_len = len;
        return SCARD_E_INSUFFICIENT_BUFFER;
    }
    sc_memcpy(out_buf, msg, len);
    *out_len = len;
    return SCARD_S_SUCCESS;
}

/* ---- ISO/IEC 7816-3 ATR parsing and T=1 checksums ---- */

WASM_EXPORT LONG SCardApduParseAtr(const BYTE *atr, DWORD atr_len, SCARD_ATR_INFO *out) {
    DWORD pos, y, k, proto_mask = 0u;
    BOOL first_td = TRUE;
    BOOL needs_tck = FALSE;

    if (!atr || !out || atr_len < 2u || atr_len > SCARD_MAX_ATR_SIZE) {
        return SCARD_E_INVALID_ATR;
    }
    sc_memzero(out, sizeof(*out));
    out->ts = atr[0];
    if (atr[0] == 0x3Bu) out->convention = 1u;
    else if (atr[0] == 0x3Fu) out->convention = 2u;
    else return SCARD_E_INVALID_ATR;

    out->t0 = atr[1];
    k = (DWORD)(atr[1] & 0x0Fu);
    y = (DWORD)((atr[1] >> 4) & 0x0Fu);
    pos = 2u;

    /* Walk interface byte groups TAi, TBi, TCi, TDi */
    while (y != 0u) {
        if (y & 0x01u) {
            if (pos >= atr_len) return SCARD_E_INVALID_ATR;
            if (first_td) { out->has_ta1 = 1u; out->ta1 = atr[pos]; }
            pos++;
        }
        if (y & 0x02u) {
            if (pos >= atr_len) return SCARD_E_INVALID_ATR;
            if (first_td) { out->has_tb1 = 1u; out->tb1 = atr[pos]; }
            pos++;
        }
        if (y & 0x04u) {
            if (pos >= atr_len) return SCARD_E_INVALID_ATR;
            if (first_td) { out->has_tc1 = 1u; out->tc1 = atr[pos]; }
            pos++;
        }
        if (y & 0x08u) {
            BYTE td;
            DWORD t;
            if (pos >= atr_len) return SCARD_E_INVALID_ATR;
            td = atr[pos++];
            t = (DWORD)(td & 0x0Fu);
            proto_mask |= (1u << t);
            if (t != 0u) needs_tck = TRUE;
            y = (DWORD)((td >> 4) & 0x0Fu);
            first_td = FALSE;
        } else {
            break;
        }
    }

    if (proto_mask == 0u) proto_mask = 1u; /* Default T=0 per ISO/IEC 7816-3 */
    out->protocol_mask = proto_mask;
    out->hist_offset = (BYTE)pos;
    out->hist_len = (BYTE)k;

    if (pos + k > atr_len) return SCARD_E_INVALID_ATR;
    pos += k;

    if (needs_tck) {
        BYTE x = 0u;
        DWORD i;
        if (pos >= atr_len) return SCARD_E_INVALID_ATR;
        out->has_tck = 1u;
        out->tck_byte = atr[pos];
        for (i = 1u; i < pos; i++) x ^= atr[i];
        out->tck_computed = x;
        out->tck_valid = (x == atr[pos]) ? 1u : 0u;
        pos++;
    } else {
        out->tck_valid = 1u;
    }

    out->atr_expected_len = pos;
    return SCARD_S_SUCCESS;
}

WASM_EXPORT BYTE SCardApduCalcT1Lrc(const BYTE *buf, DWORD len) {
    BYTE lrc = 0u;
    DWORD i;
    if (!buf) return 0u;
    for (i = 0u; i < len; i++) lrc ^= buf[i];
    return lrc;
}

/*
 * ISO/IEC 7816-3 T=1 CRC-16 (ISO/IEC 13239 reflected polynomial 0x8408,
 * initial value 0xFFFF, final XOR 0xFFFF; check("123456789") = 0x906E).
 */
WASM_EXPORT WORD SCardApduCalcT1Crc(const BYTE *buf, DWORD len) {
    WORD crc = 0xFFFFu;
    DWORD i, b;
    if (!buf) return 0u;
    for (i = 0u; i < len; i++) {
        crc ^= (WORD)buf[i];
        for (b = 0u; b < 8u; b++) {
            if (crc & 1u) crc = (WORD)((crc >> 1) ^ 0x8408u);
            else crc = (WORD)(crc >> 1);
        }
    }
    return (WORD)(crc ^ 0xFFFFu);
}

/* ---- Transmit and control ---- */

WASM_EXPORT LONG SCardTransmit(
    SCARDHANDLE hCard,
    LPCSCARD_IO_REQUEST pioSendPci,
    LPCBYTE pbSendBuffer,
    DWORD cbSendLength,
    LPSCARD_IO_REQUEST pioRecvPci,
    LPBYTE pbRecvBuffer,
    LPDWORD pcbRecvLength
) {
    DWORD c_idx;
    SCardCardSlot *card;
    SCardReaderSlot *r;

    if (!sc_resolve_card(hCard, &c_idx)) return SCARD_E_INVALID_HANDLE;
    if (!pioSendPci || !pbSendBuffer || !pcbRecvLength) return SCARD_E_INVALID_PARAMETER;
    if (pioSendPci->cbPciLength < sizeof(SCARD_IO_REQUEST)) return SCARD_E_PCI_TOO_SMALL;
    if (cbSendLength == 0u) return SCARD_E_INVALID_PARAMETER;

    card = &g_cards[c_idx];
    r = &g_readers[card->reader_idx];

    if (r->tx_owner_card_idx != 0u && r->tx_owner_card_idx != c_idx + 1u) {
        return SCARD_E_SHARING_VIOLATION;
    }
    if (r->card_state == SCARD_ABSENT || r->card_state == SCARD_UNKNOWN) {
        return SCARD_W_REMOVED_CARD;
    }
    if (r->mute) return SCARD_W_UNRESPONSIVE_CARD;
    if (r->unpowered) return SCARD_W_UNPOWERED_CARD;
    if (card->active_protocol == SCARD_PROTOCOL_UNDEFINED ||
        pioSendPci->dwProtocol != card->active_protocol) {
        return SCARD_E_PROTO_MISMATCH;
    }

    if (card->active_protocol == SCARD_PROTOCOL_T0 ||
        card->active_protocol == SCARD_PROTOCOL_T1) {
        if (SCardApduValidate(pbSendBuffer, cbSendLength) == SCARD_APDU_CASE_INVALID) {
            return SCARD_E_INVALID_PARAMETER;
        }
    }

    if (pioRecvPci) {
        if (pioRecvPci->cbPciLength < sizeof(SCARD_IO_REQUEST)) return SCARD_E_PCI_TOO_SMALL;
        pioRecvPci->dwProtocol = card->active_protocol;
        pioRecvPci->cbPciLength = sizeof(SCARD_IO_REQUEST);
    }

    (void)pbRecvBuffer;
    *pcbRecvLength = 0u;
    /* No physical smart card / CCID transport attached in freestanding wasm. */
    return SCARD_E_READER_UNAVAILABLE;
}

WASM_EXPORT LONG SCardControl(
    SCARDHANDLE hCard,
    DWORD dwControlCode,
    const void *lpInBuffer,
    DWORD cbInBufferSize,
    void *lpOutBuffer,
    DWORD cbOutBufferSize,
    LPDWORD lpBytesReturned
) {
    DWORD c_idx;
    (void)dwControlCode;
    (void)lpInBuffer;
    (void)cbInBufferSize;
    (void)lpOutBuffer;
    (void)cbOutBufferSize;

    if (!sc_resolve_card(hCard, &c_idx)) return SCARD_E_INVALID_HANDLE;
    if (lpBytesReturned) *lpBytesReturned = 0u;
    return SCARD_E_UNSUPPORTED_FEATURE;
}
