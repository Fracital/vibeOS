/*
 * NT 5.1 (Windows XP SP1) WOW16 DDEML (base/mvdm/wow16/ddeml)
 * HSZ string handle table, XTYP_* transaction classifier, DDE conversation
 * state machine, DMLERR_* error classifier, DDEACK status word codec, and
 * CF_* clipboard format validator ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/wow16/inc/ddeml.h:
 *       XST_* conversation states (0..16), ST_* conversation status flags,
 *       CP_WINANSI (1004), XTYPF_NOBLOCK/NODATA/ACKREQ, XCLASS_MASK/BOOL/
 *       DATA/FLAGS/NOTIFICATION, XTYP_* transaction types (0x00..0xF0),
 *       XTYP_MASK (0x00F0), XTYP_SHIFT (4), EC_ENABLEALL/ENABLEONE/DISABLE/
 *       QUERYWAITING, DMLERR_NO_ERROR (0), DMLERR_FIRST (0x4000) ..
 *       DMLERR_LAST (0x4011), DDE_FACK/FBUSY/FAPPSTATUS.
 *   - base/mvdm/wow16/inc/dde.h:
 *       WM_DDE_FIRST (0x03E0) .. WM_DDE_LAST (0x03E8),
 *       tagDDEACK bitfield layout (bAppReturnCode:8, reserved:6, fBusy:1,
 *       fAck:1).
 *   - base/mvdm/wow16/inc/windows.h:
 *       CF_TEXT (1) .. CF_WAVE (12), CF_OWNERDISPLAY (0x0080) ..
 *       CF_DSPMETAFILEPICT (0x0083), CF_PRIVATEFIRST..LAST (0x0200..0x02FF),
 *       CF_GDIOBJFIRST..LAST (0x0300..0x03FF).
 *   - base/mvdm/wow16/ddeml/ddemlp.h:
 *       Private constants, ST_TERM_WAITING/DISC_ATTEMPTED, MH_INTCREATE/
 *       MH_INTKEEP/MH_INTDELETE, XADATA/COMMONINFO state concepts.
 *   - base/mvdm/wow16/ddeml/dmghsz.c:
 *       FindAddHsz, FreeHsz, IncHszCount, QueryHszLength, QueryHszName
 *       (255-byte atom buffer, 0 for NULL/empty HSZ, HIWORD instance suffix).
 *   - base/mvdm/wow16/ddeml/ddeml.c:
 *       DdeCreateStringHandle (codepage check: 0 or CP_WINANSI),
 *       DdeFreeStringHandle, DdeKeepStringHandle, DdeQueryString,
 *       DdeCmpStringHandles (-1 if hsz2 > hsz1, 1 if hsz2 < hsz1, 0 if equal).
 *   - base/mvdm/wow16/ddeml/dmgdde.c:
 *       timeout(), MakeCallback(), PostDdeMessage(), DDE message queueing
 *       and DMLERR_REENTRANCY / DMLERR_MEMORY_ERROR / DMLERR_SYS_ERROR paths.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- Constants from base/mvdm/wow16/inc/ddeml.h --- */

#define CP_WINANSI              1004u

#define HSZ_MAX_ENTRIES         64u
#define HSZ_MAX_LEN             255u
#define HSZ_ATOM_BASE           0xC000u

#define CONV_MAX_ENTRIES        16u
#define CONV_HANDLE_BASE        0x0100u

#define SCRATCH_SIZE            512u

/* Conversation status bits (ST_* in ddeml.h) */
#define ST_CONNECTED            0x0001u
#define ST_ADVISE               0x0002u
#define ST_ISLOCAL              0x0004u
#define ST_BLOCKED              0x0008u
#define ST_CLIENT               0x0010u
#define ST_TERMINATED           0x0020u
#define ST_INLIST               0x0040u
#define ST_BLOCKNEXT            0x0080u
#define ST_ISSELF               0x0100u

/* EnableCallback commands (EC_* in ddeml.h) */
#define EC_ENABLEALL            0u
#define EC_ENABLEONE            ST_BLOCKNEXT
#define EC_DISABLE              ST_BLOCKED
#define EC_QUERYWAITING         2u

/* NT 5.1 XST_* conversation states (ddeml.h) */
#define XST_NULL                0u
#define XST_INCOMPLETE          1u
#define XST_CONNECTED           2u
#define XST_INIT1               3u
#define XST_INIT2               4u
#define XST_REQSENT             5u
#define XST_DATARCVD            6u
#define XST_POKESENT            7u
#define XST_POKEACKRCVD         8u
#define XST_EXECSENT            9u
#define XST_EXECACKRCVD         10u
#define XST_ADVSENT             11u
#define XST_UNADVSENT           12u
#define XST_ADVACKRCVD          13u
#define XST_UNADVACKRCVD        14u
#define XST_ADVDATASENT         15u
#define XST_ADVDATAACKRCVD      16u

/* High-level DDEML conversation FSM states */
#define CONV_ST_DISCONNECTED    0u
#define CONV_ST_CONNECTING      1u
#define CONV_ST_CONNECTED       2u
#define CONV_ST_ADVISE_ACTIVE   3u
#define CONV_ST_REQUEST_PENDING 4u
#define CONV_ST_POKE_PENDING    5u
#define CONV_ST_EXEC_PENDING    6u
#define CONV_ST_DISCONNECTING   7u

/* Conversation FSM events */
#define CONV_EV_CONNECT         1u
#define CONV_EV_CONNECT_ACK     2u
#define CONV_EV_CONNECT_FAIL    3u
#define CONV_EV_ADV_START       4u
#define CONV_EV_ADV_STOP        5u
#define CONV_EV_REQUEST         6u
#define CONV_EV_REQUEST_ACK     7u
#define CONV_EV_POKE            8u
#define CONV_EV_POKE_ACK        9u
#define CONV_EV_EXEC            10u
#define CONV_EV_EXEC_ACK        11u
#define CONV_EV_DISCONNECT      12u
#define CONV_EV_DISCONNECT_ACK  13u
#define CONV_EV_SERVER_DIED     14u
#define CONV_EV_TIMEOUT         15u

/* XTYP_* transaction flags and classes (ddeml.h) */
#define XTYPF_NOBLOCK           0x0002u
#define XTYPF_NODATA            0x0004u
#define XTYPF_ACKREQ            0x0008u
#define XTYPF_MASK              (XTYPF_NOBLOCK | XTYPF_NODATA | XTYPF_ACKREQ)

#define XCLASS_MASK             0xFC00u
#define XCLASS_BOOL             0x1000u
#define XCLASS_DATA             0x2000u
#define XCLASS_FLAGS            0x4000u
#define XCLASS_NOTIFICATION     0x8000u

#define XTYP_ERROR              (0x0000u | XCLASS_NOTIFICATION | XTYPF_NOBLOCK)
#define XTYP_ADVDATA            (0x0010u | XCLASS_FLAGS)
#define XTYP_ADVREQ             (0x0020u | XCLASS_DATA | XTYPF_NOBLOCK)
#define XTYP_ADVSTART           (0x0030u | XCLASS_BOOL)
#define XTYP_ADVSTOP            (0x0040u | XCLASS_NOTIFICATION)
#define XTYP_EXECUTE            (0x0050u | XCLASS_FLAGS)
#define XTYP_CONNECT            (0x0060u | XCLASS_BOOL | XTYPF_NOBLOCK)
#define XTYP_CONNECT_CONFIRM    (0x0070u | XCLASS_NOTIFICATION | XTYPF_NOBLOCK)
#define XTYP_XACT_COMPLETE      (0x0080u | XCLASS_NOTIFICATION)
#define XTYP_POKE               (0x0090u | XCLASS_FLAGS)
#define XTYP_REGISTER           (0x00A0u | XCLASS_NOTIFICATION | XTYPF_NOBLOCK)
#define XTYP_REQUEST            (0x00B0u | XCLASS_DATA)
#define XTYP_DISCONNECT         (0x00C0u | XCLASS_NOTIFICATION | XTYPF_NOBLOCK)
#define XTYP_UNREGISTER         (0x00D0u | XCLASS_NOTIFICATION | XTYPF_NOBLOCK)
#define XTYP_WILDCONNECT        (0x00E0u | XCLASS_DATA | XTYPF_NOBLOCK)
#define XTYP_MONITOR            (0x00F0u | XCLASS_NOTIFICATION | XTYPF_NOBLOCK)

#define XTYP_MASK               0x00F0u
#define XTYP_SHIFT              4u

/* DMLERR_* error codes (ddeml.h) */
#define DMLERR_NO_ERROR             0x0000u
#define DMLERR_FIRST                0x4000u
#define DMLERR_ADVACKTIMEOUT        0x4000u
#define DMLERR_BUSY                 0x4001u
#define DMLERR_DATAACKTIMEOUT       0x4002u
#define DMLERR_DLL_NOT_INITIALIZED  0x4003u
#define DMLERR_DLL_USAGE            0x4004u
#define DMLERR_EXECACKTIMEOUT       0x4005u
#define DMLERR_INVALIDPARAMETER     0x4006u
#define DMLERR_LOW_MEMORY           0x4007u
#define DMLERR_MEMORY_ERROR         0x4008u
#define DMLERR_NOTPROCESSED         0x4009u
#define DMLERR_NO_CONV_ESTABLISHED  0x400Au
#define DMLERR_POKEACKTIMEOUT       0x400Bu
#define DMLERR_POSTMSG_FAILED       0x400Cu
#define DMLERR_REENTRANCY           0x400Du
#define DMLERR_SERVER_DIED          0x400Eu
#define DMLERR_SYS_ERROR            0x400Fu
#define DMLERR_UNADVACKTIMEOUT      0x4010u
#define DMLERR_UNFOUND_QUEUE_ID     0x4011u
#define DMLERR_LAST                 0x4011u

/* DDEACK flags (ddeml.h / dde.h tagDDEACK) */
#define DDE_FAPPSTATUS          0x00FFu
#define DDE_FACKRESERVED        0x3F00u
#define DDE_FBUSY               0x4000u
#define DDE_FACK                0x8000u

/* CF_* clipboard formats (base/mvdm/wow16/inc/windows.h + NT5.1 extensions) */
#define CF_TEXT                 1u
#define CF_BITMAP               2u
#define CF_METAFILEPICT         3u
#define CF_SYLK                 4u
#define CF_DIF                  5u
#define CF_TIFF                 6u
#define CF_OEMTEXT              7u
#define CF_DIB                  8u
#define CF_PALETTE              9u
#define CF_PENDATA              10u
#define CF_RIFF                 11u
#define CF_WAVE                 12u
#define CF_UNICODETEXT          13u
#define CF_ENHMETAFILE          14u
#define CF_HDROP                15u
#define CF_LOCALE               16u
#define CF_DIBV5                17u
#define CF_OWNERDISPLAY         0x0080u
#define CF_DSPTEXT              0x0081u
#define CF_DSPBITMAP            0x0082u
#define CF_DSPMETAFILEPICT      0x0083u
#define CF_DSPENHMETAFILE       0x008Eu
#define CF_PRIVATEFIRST         0x0200u
#define CF_PRIVATELAST          0x02FFu
#define CF_GDIOBJFIRST          0x0300u
#define CF_GDIOBJLAST           0x03FFu
#define CF_REGFIRST             0xC000u
#define CF_REGLAST              0xFFFFu

/* Error categories returned by ddeml_err_category */
#define ERR_CAT_NONE            0u
#define ERR_CAT_TIMEOUT         1u
#define ERR_CAT_MEMORY          2u
#define ERR_CAT_PROTOCOL        3u
#define ERR_CAT_USAGE           4u
#define ERR_CAT_SYSTEM          5u
#define ERR_CAT_UNKNOWN         0xFFu

/* Clipboard format classes returned by ddeml_cf_class */
#define CF_CLASS_INVALID        0u
#define CF_CLASS_STANDARD       1u
#define CF_CLASS_DISPLAY        2u
#define CF_CLASS_PRIVATE        3u
#define CF_CLASS_GDIOBJ         4u
#define CF_CLASS_REGISTERED     5u

/* --- Freestanding byte helpers (no libc memcpy/memset imports) --- */

static void dde_zero(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint8_t dde_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t dde_strlen_capped(const uint8_t *s, uint32_t cap) {
    uint32_t len = 0u;
    while (len < cap && s[len] != 0u) {
        len++;
    }
    return len;
}

static int32_t dde_stricmp_len(const uint8_t *a, uint32_t alen, const uint8_t *b, uint32_t blen) {
    uint32_t i;
    uint32_t n = (alen < blen) ? alen : blen;
    for (i = 0; i < n; i++) {
        uint8_t ca = dde_lower(a[i]);
        uint8_t cb = dde_lower(b[i]);
        if (ca != cb) {
            return (int32_t)ca - (int32_t)cb;
        }
    }
    if (alen < blen) {
        return -1;
    }
    if (alen > blen) {
        return 1;
    }
    return 0;
}

static uint32_t dde_write_cstr(uint8_t *dst, uint32_t max_len, const char *src) {
    uint32_t i = 0u;
    if (max_len == 0u) {
        return 0u;
    }
    while (i + 1u < max_len && src[i] != '\0') {
        dst[i] = (uint8_t)src[i];
        i++;
    }
    dst[i] = 0u;
    return i;
}

static uint8_t dde_hex_digit(uint32_t v) {
    v &= 0xFu;
    if (v < 10u) {
        return (uint8_t)('0' + v);
    }
    return (uint8_t)('a' + (v - 10u));
}

/* --- Static state (kept off the 64 KiB wasm32 stack) --- */

typedef struct {
    uint32_t used;
    uint32_t refcount;
    uint32_t len;
    uint8_t  text[HSZ_MAX_LEN + 1u];
} HszEntry;

typedef struct {
    uint32_t used;
    uint32_t state;
    uint32_t xst;
    uint32_t status;
    uint32_t last_error;
    uint32_t hsz_svc;
    uint32_t hsz_topic;
    uint32_t advise_count;
    uint32_t waiting_cb;
    uint32_t generation;
} ConvEntry;

static HszEntry  g_hsz[HSZ_MAX_ENTRIES];
static ConvEntry g_conv[CONV_MAX_ENTRIES];
static uint32_t  g_last_error = DMLERR_NO_ERROR;
static uint32_t  g_conv_gen = 1u;
static uint8_t   g_scratch[SCRATCH_SIZE];

/* Canonical XTYP_* lookup table indexed by (wType & XTYP_MASK) >> XTYP_SHIFT */
static const uint16_t g_xtyp_table[16] = {
    (uint16_t)XTYP_ERROR,           /* 0x0 */
    (uint16_t)XTYP_ADVDATA,         /* 0x1 */
    (uint16_t)XTYP_ADVREQ,          /* 0x2 */
    (uint16_t)XTYP_ADVSTART,        /* 0x3 */
    (uint16_t)XTYP_ADVSTOP,         /* 0x4 */
    (uint16_t)XTYP_EXECUTE,         /* 0x5 */
    (uint16_t)XTYP_CONNECT,         /* 0x6 */
    (uint16_t)XTYP_CONNECT_CONFIRM, /* 0x7 */
    (uint16_t)XTYP_XACT_COMPLETE,   /* 0x8 */
    (uint16_t)XTYP_POKE,            /* 0x9 */
    (uint16_t)XTYP_REGISTER,        /* 0xA */
    (uint16_t)XTYP_REQUEST,         /* 0xB */
    (uint16_t)XTYP_DISCONNECT,      /* 0xC */
    (uint16_t)XTYP_UNREGISTER,      /* 0xD */
    (uint16_t)XTYP_WILDCONNECT,     /* 0xE */
    (uint16_t)XTYP_MONITOR          /* 0xF */
};

/* --- Scratch buffer and lifecycle --- */

WASM_EXPORT uint32_t ddeml_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t ddeml_get_scratch_size(void) {
    return SCRATCH_SIZE;
}

WASM_EXPORT uint32_t ddeml_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT void ddeml_reset(void) {
    uint32_t i;
    for (i = 0; i < HSZ_MAX_ENTRIES; i++) {
        g_hsz[i].used = 0u;
        g_hsz[i].refcount = 0u;
        g_hsz[i].len = 0u;
        dde_zero(g_hsz[i].text, HSZ_MAX_LEN + 1u);
    }
    for (i = 0; i < CONV_MAX_ENTRIES; i++) {
        g_conv[i].used = 0u;
        g_conv[i].state = CONV_ST_DISCONNECTED;
        g_conv[i].xst = XST_NULL;
        g_conv[i].status = 0u;
        g_conv[i].last_error = DMLERR_NO_ERROR;
        g_conv[i].hsz_svc = 0u;
        g_conv[i].hsz_topic = 0u;
        g_conv[i].advise_count = 0u;
        g_conv[i].waiting_cb = 0u;
        g_conv[i].generation = 0u;
    }
    g_last_error = DMLERR_NO_ERROR;
    g_conv_gen = 1u;
    dde_zero(g_scratch, SCRATCH_SIZE);
}

/* --- HSZ string handle table (dmghsz.c / ddeml.c) --- */

static int32_t hsz_slot_from_handle(uint32_t hsz) {
    uint32_t atom = hsz & 0xFFFFu;
    uint32_t slot;
    if (atom < HSZ_ATOM_BASE) {
        return -1;
    }
    slot = atom - HSZ_ATOM_BASE;
    if (slot >= HSZ_MAX_ENTRIES || g_hsz[slot].used == 0u) {
        return -1;
    }
    return (int32_t)slot;
}

static uint32_t hsz_find_slot(const uint8_t *str, uint32_t len) {
    uint32_t i;
    for (i = 0; i < HSZ_MAX_ENTRIES; i++) {
        if (g_hsz[i].used != 0u && dde_stricmp_len(g_hsz[i].text, g_hsz[i].len, str, len) == 0) {
            return i;
        }
    }
    return HSZ_MAX_ENTRIES;
}

static uint32_t hsz_create_impl(const uint8_t *str, uint32_t len, uint32_t iCodePage, uint32_t add) {
    uint32_t i;
    uint32_t found;
    if (iCodePage != 0u && iCodePage != CP_WINANSI) {
        g_last_error = DMLERR_INVALIDPARAMETER;
        return 0u;
    }
    g_last_error = DMLERR_NO_ERROR;
    if (str == 0 || len == 0u) {
        /* FindAddHsz in dmghsz.c returns 0 for NULL or empty strings */
        return 0u;
    }
    if (len > HSZ_MAX_LEN) {
        len = HSZ_MAX_LEN;
    }
    found = hsz_find_slot(str, len);
    if (found < HSZ_MAX_ENTRIES) {
        if (add != 0u) {
            g_hsz[found].refcount++;
        }
        return HSZ_ATOM_BASE + found;
    }
    if (add == 0u) {
        return 0u;
    }
    for (i = 0; i < HSZ_MAX_ENTRIES; i++) {
        if (g_hsz[i].used == 0u) {
            uint32_t j;
            g_hsz[i].used = 1u;
            g_hsz[i].refcount = 1u;
            g_hsz[i].len = len;
            for (j = 0; j < len; j++) {
                g_hsz[i].text[j] = str[j];
            }
            g_hsz[i].text[len] = 0u;
            return HSZ_ATOM_BASE + i;
        }
    }
    g_last_error = DMLERR_MEMORY_ERROR;
    return 0u;
}

WASM_EXPORT uint32_t ddeml_hsz_create(uint32_t ptr, uint32_t len, uint32_t iCodePage) {
    const uint8_t *str = (const uint8_t *)(uintptr_t)ptr;
    uint32_t actual_len;
    if (ptr == 0u) {
        return hsz_create_impl(0, 0u, iCodePage, 1u);
    }
    actual_len = (len == 0u) ? dde_strlen_capped(str, HSZ_MAX_LEN) : len;
    return hsz_create_impl(str, actual_len, iCodePage, 1u);
}

WASM_EXPORT uint32_t ddeml_hsz_find(uint32_t ptr, uint32_t len) {
    const uint8_t *str = (const uint8_t *)(uintptr_t)ptr;
    uint32_t actual_len;
    if (ptr == 0u) {
        return 0u;
    }
    actual_len = (len == 0u) ? dde_strlen_capped(str, HSZ_MAX_LEN) : len;
    return hsz_create_impl(str, actual_len, CP_WINANSI, 0u);
}

WASM_EXPORT uint32_t ddeml_hsz_keep(uint32_t hsz) {
    int32_t slot;
    g_last_error = DMLERR_NO_ERROR;
    if (hsz == 0u) {
        /* IncHszCount in dmghsz.c returns TRUE for NULL */
        return 1u;
    }
    slot = hsz_slot_from_handle(hsz);
    if (slot < 0) {
        g_last_error = DMLERR_INVALIDPARAMETER;
        return 0u;
    }
    g_hsz[slot].refcount++;
    return 1u;
}

WASM_EXPORT uint32_t ddeml_hsz_free(uint32_t hsz) {
    int32_t slot;
    g_last_error = DMLERR_NO_ERROR;
    if (hsz == 0u) {
        /* FreeHsz in dmghsz.c returns TRUE for 0 */
        return 1u;
    }
    slot = hsz_slot_from_handle(hsz);
    if (slot < 0) {
        g_last_error = DMLERR_INVALIDPARAMETER;
        return 0u;
    }
    if (g_hsz[slot].refcount > 0u) {
        g_hsz[slot].refcount--;
    }
    if (g_hsz[slot].refcount == 0u) {
        g_hsz[slot].used = 0u;
        g_hsz[slot].len = 0u;
        dde_zero(g_hsz[slot].text, HSZ_MAX_LEN + 1u);
    }
    return 1u;
}

WASM_EXPORT uint32_t ddeml_hsz_refcount(uint32_t hsz) {
    int32_t slot = hsz_slot_from_handle(hsz);
    if (slot < 0) {
        return 0u;
    }
    return g_hsz[slot].refcount;
}

WASM_EXPORT uint32_t ddeml_hsz_count(void) {
    uint32_t i;
    uint32_t c = 0u;
    for (i = 0; i < HSZ_MAX_ENTRIES; i++) {
        if (g_hsz[i].used != 0u) {
            c++;
        }
    }
    return c;
}

/* QueryHszLength from dmghsz.c: wild HSZ (LOWORD==0) has length 0; HIWORD!=0 adds 7 */
WASM_EXPORT uint32_t ddeml_hsz_query_length(uint32_t hsz) {
    int32_t slot;
    uint32_t hi = (hsz >> 16) & 0xFFFFu;
    uint32_t len;
    if ((hsz & 0xFFFFu) == 0u) {
        return 0u;
    }
    slot = hsz_slot_from_handle(hsz);
    if (slot < 0) {
        return 0u;
    }
    len = g_hsz[slot].len;
    if (hi != 0u) {
        len += 7u; /* ":(xxxx)" suffix from dmghsz.c QueryHszLength */
    }
    return len;
}

/* DdeQueryString / QueryHszName from dmghsz.c */
WASM_EXPORT uint32_t ddeml_hsz_query_string(uint32_t hsz, uint32_t out_ptr, uint32_t cch_max, uint32_t iCodePage) {
    uint8_t *dst = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t hi = (hsz >> 16) & 0xFFFFu;
    int32_t slot;
    uint32_t i;
    uint32_t copy_len;

    if (iCodePage != 0u && iCodePage != CP_WINANSI) {
        g_last_error = DMLERR_INVALIDPARAMETER;
        return 0u;
    }
    g_last_error = DMLERR_NO_ERROR;
    if (out_ptr == 0u) {
        return ddeml_hsz_query_length(hsz);
    }
    if (cch_max == 0u) {
        return 0u;
    }
    if ((hsz & 0xFFFFu) == 0u) {
        dst[0] = 0u;
        return 0u;
    }
    slot = hsz_slot_from_handle(hsz);
    if (slot < 0) {
        dst[0] = 0u;
        return 0u;
    }
    copy_len = g_hsz[slot].len;
    if (copy_len > cch_max - 1u) {
        copy_len = cch_max - 1u;
    }
    for (i = 0; i < copy_len; i++) {
        dst[i] = g_hsz[slot].text[i];
    }
    if (hi != 0u && copy_len + 7u < cch_max) {
        dst[copy_len + 0u] = (uint8_t)':';
        dst[copy_len + 1u] = (uint8_t)'(';
        dst[copy_len + 2u] = dde_hex_digit((hi >> 12) & 0xFu);
        dst[copy_len + 3u] = dde_hex_digit((hi >> 8) & 0xFu);
        dst[copy_len + 4u] = dde_hex_digit((hi >> 4) & 0xFu);
        dst[copy_len + 5u] = dde_hex_digit(hi & 0xFu);
        dst[copy_len + 6u] = (uint8_t)')';
        copy_len += 7u;
    }
    dst[copy_len] = 0u;
    return copy_len;
}

/* DdeCmpStringHandles from base/mvdm/wow16/ddeml/ddeml.c */
WASM_EXPORT int32_t ddeml_hsz_cmp(uint32_t hsz1, uint32_t hsz2) {
    if (hsz2 > hsz1) {
        return -1;
    }
    if (hsz2 < hsz1) {
        return 1;
    }
    return 0;
}

/* --- XTYP_* transaction classifier & flag decoder (ddeml.h) --- */

WASM_EXPORT uint32_t ddeml_xtyp_canonical(uint32_t index) {
    if (index >= 16u) {
        return 0u;
    }
    return (uint32_t)g_xtyp_table[index];
}

WASM_EXPORT uint32_t ddeml_xtyp_index(uint32_t wType) {
    return (wType & XTYP_MASK) >> XTYP_SHIFT;
}

WASM_EXPORT uint32_t ddeml_xtyp_class(uint32_t wType) {
    return wType & XCLASS_MASK;
}

WASM_EXPORT uint32_t ddeml_xtyp_flags(uint32_t wType) {
    return wType & XTYPF_MASK;
}

WASM_EXPORT uint32_t ddeml_xtyp_is_valid(uint32_t wType) {
    uint32_t idx = (wType & XTYP_MASK) >> XTYP_SHIFT;
    uint32_t expected = (uint32_t)g_xtyp_table[idx];
    uint32_t masked_in = wType & ~(XTYPF_NODATA | XTYPF_ACKREQ);
    uint32_t masked_exp = expected;
    if ((wType & 0xFFFF0000u) != 0u) {
        return 0u;
    }
    return (masked_in == masked_exp) ? 1u : 0u;
}

WASM_EXPORT uint32_t ddeml_xtyp_is_noblock(uint32_t wType) {
    return ((wType & XTYPF_NOBLOCK) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t ddeml_xtyp_is_notification(uint32_t wType) {
    return ((wType & XCLASS_MASK) == XCLASS_NOTIFICATION) ? 1u : 0u;
}

/* Returns 1 for client transaction types accepted by DdeClientTransaction */
WASM_EXPORT uint32_t ddeml_xtyp_is_client_xact(uint32_t wType) {
    uint32_t base = wType & (XCLASS_MASK | XTYP_MASK | XTYPF_NOBLOCK);
    switch (base) {
        case XTYP_ADVSTART:
        case XTYP_ADVSTOP:
        case XTYP_EXECUTE:
        case XTYP_POKE:
        case XTYP_REQUEST:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t ddeml_xtyp_name(uint32_t wType) {
    static const char *const names[16] = {
        "XTYP_ERROR",
        "XTYP_ADVDATA",
        "XTYP_ADVREQ",
        "XTYP_ADVSTART",
        "XTYP_ADVSTOP",
        "XTYP_EXECUTE",
        "XTYP_CONNECT",
        "XTYP_CONNECT_CONFIRM",
        "XTYP_XACT_COMPLETE",
        "XTYP_POKE",
        "XTYP_REGISTER",
        "XTYP_REQUEST",
        "XTYP_DISCONNECT",
        "XTYP_UNREGISTER",
        "XTYP_WILDCONNECT",
        "XTYP_MONITOR"
    };
    if (ddeml_xtyp_is_valid(wType) == 0u) {
        return dde_write_cstr(g_scratch, SCRATCH_SIZE, "XTYP_UNKNOWN");
    }
    return dde_write_cstr(g_scratch, SCRATCH_SIZE, names[(wType & XTYP_MASK) >> XTYP_SHIFT]);
}

/* --- DDE conversation state machine (ddeml.h / stdptcl.c) --- */

static int32_t conv_slot_from_handle(uint32_t hConv) {
    uint32_t slot;
    uint32_t gen;
    if (hConv == 0u) {
        return -1;
    }
    slot = (hConv & 0xFFFFu);
    gen = (hConv >> 16) & 0xFFFFu;
    if (slot < CONV_HANDLE_BASE) {
        return -1;
    }
    slot -= CONV_HANDLE_BASE;
    if (slot >= CONV_MAX_ENTRIES || g_conv[slot].used == 0u) {
        return -1;
    }
    if (g_conv[slot].generation != gen) {
        return -1;
    }
    return (int32_t)slot;
}

static uint32_t state_to_xst(uint32_t state) {
    switch (state) {
        case CONV_ST_DISCONNECTED:    return XST_NULL;
        case CONV_ST_CONNECTING:      return XST_INIT1;
        case CONV_ST_CONNECTED:       return XST_CONNECTED;
        case CONV_ST_ADVISE_ACTIVE:   return XST_ADVDATASENT;
        case CONV_ST_REQUEST_PENDING: return XST_REQSENT;
        case CONV_ST_POKE_PENDING:    return XST_POKESENT;
        case CONV_ST_EXEC_PENDING:    return XST_EXECSENT;
        case CONV_ST_DISCONNECTING:   return XST_INCOMPLETE;
        default:                      return XST_NULL;
    }
}

WASM_EXPORT uint32_t ddeml_conv_create(uint32_t hszSvc, uint32_t hszTopic, uint8_t isClient) {
    uint32_t i;
    g_last_error = DMLERR_NO_ERROR;
    for (i = 0; i < CONV_MAX_ENTRIES; i++) {
        if (g_conv[i].used == 0u) {
            uint32_t gen = g_conv_gen & 0xFFFFu;
            if (gen == 0u) {
                gen = 1u;
            }
            g_conv_gen = gen + 1u;
            g_conv[i].used = 1u;
            g_conv[i].state = CONV_ST_DISCONNECTED;
            g_conv[i].xst = XST_NULL;
            g_conv[i].status = (isClient != 0u) ? (ST_CLIENT | ST_ISLOCAL) : ST_ISLOCAL;
            g_conv[i].last_error = DMLERR_NO_ERROR;
            g_conv[i].hsz_svc = hszSvc;
            g_conv[i].hsz_topic = hszTopic;
            g_conv[i].advise_count = 0u;
            g_conv[i].waiting_cb = 0u;
            g_conv[i].generation = gen;
            return (gen << 16) | (CONV_HANDLE_BASE + i);
        }
    }
    g_last_error = DMLERR_MEMORY_ERROR;
    return 0u;
}

WASM_EXPORT uint32_t ddeml_conv_transition(uint32_t hConv, uint32_t event) {
    int32_t slot = conv_slot_from_handle(hConv);
    ConvEntry *c;
    uint32_t st;
    uint32_t err = DMLERR_NO_ERROR;
    uint32_t next;

    if (slot < 0) {
        g_last_error = DMLERR_NO_CONV_ESTABLISHED;
        return 0xFFFFFFFFu;
    }
    c = &g_conv[slot];
    st = c->state;
    next = st;

    switch (event) {
        case CONV_EV_CONNECT:
            if (st == CONV_ST_DISCONNECTED) {
                next = CONV_ST_CONNECTING;
                c->status &= ~ST_TERMINATED;
                c->xst = XST_INIT1;
            } else {
                err = DMLERR_REENTRANCY;
            }
            break;

        case CONV_EV_CONNECT_ACK:
            if (st == CONV_ST_CONNECTING) {
                next = CONV_ST_CONNECTED;
                c->status |= ST_CONNECTED;
                c->xst = XST_CONNECTED;
            } else {
                err = DMLERR_INVALIDPARAMETER;
            }
            break;

        case CONV_EV_CONNECT_FAIL:
            if (st == CONV_ST_CONNECTING) {
                next = CONV_ST_DISCONNECTED;
                c->status &= ~(ST_CONNECTED | ST_ADVISE);
                c->xst = XST_NULL;
                err = DMLERR_NO_CONV_ESTABLISHED;
            } else {
                err = DMLERR_INVALIDPARAMETER;
            }
            break;

        case CONV_EV_ADV_START:
            if (st == CONV_ST_CONNECTED || st == CONV_ST_ADVISE_ACTIVE) {
                c->advise_count++;
                c->status |= ST_ADVISE;
                next = CONV_ST_ADVISE_ACTIVE;
                c->xst = XST_ADVSENT;
            } else if (st == CONV_ST_DISCONNECTED || st == CONV_ST_DISCONNECTING) {
                err = DMLERR_NO_CONV_ESTABLISHED;
            } else {
                err = DMLERR_REENTRANCY;
            }
            break;

        case CONV_EV_ADV_STOP:
            if (st == CONV_ST_ADVISE_ACTIVE) {
                if (c->advise_count > 0u) {
                    c->advise_count--;
                }
                if (c->advise_count == 0u) {
                    c->status &= ~ST_ADVISE;
                    next = CONV_ST_CONNECTED;
                    c->xst = XST_CONNECTED;
                } else {
                    c->xst = XST_UNADVACKRCVD;
                }
            } else if (st == CONV_ST_DISCONNECTED) {
                err = DMLERR_NO_CONV_ESTABLISHED;
            } else {
                err = DMLERR_INVALIDPARAMETER;
            }
            break;

        case CONV_EV_REQUEST:
            if (st == CONV_ST_CONNECTED || st == CONV_ST_ADVISE_ACTIVE) {
                next = CONV_ST_REQUEST_PENDING;
                c->xst = XST_REQSENT;
            } else if (st == CONV_ST_DISCONNECTED || st == CONV_ST_DISCONNECTING) {
                err = DMLERR_NO_CONV_ESTABLISHED;
            } else {
                err = DMLERR_REENTRANCY;
            }
            break;

        case CONV_EV_REQUEST_ACK:
            if (st == CONV_ST_REQUEST_PENDING) {
                next = (c->advise_count > 0u) ? CONV_ST_ADVISE_ACTIVE : CONV_ST_CONNECTED;
                c->xst = XST_DATARCVD;
            } else {
                err = DMLERR_INVALIDPARAMETER;
            }
            break;

        case CONV_EV_POKE:
            if (st == CONV_ST_CONNECTED || st == CONV_ST_ADVISE_ACTIVE) {
                next = CONV_ST_POKE_PENDING;
                c->xst = XST_POKESENT;
            } else if (st == CONV_ST_DISCONNECTED || st == CONV_ST_DISCONNECTING) {
                err = DMLERR_NO_CONV_ESTABLISHED;
            } else {
                err = DMLERR_REENTRANCY;
            }
            break;

        case CONV_EV_POKE_ACK:
            if (st == CONV_ST_POKE_PENDING) {
                next = (c->advise_count > 0u) ? CONV_ST_ADVISE_ACTIVE : CONV_ST_CONNECTED;
                c->xst = XST_POKEACKRCVD;
            } else {
                err = DMLERR_INVALIDPARAMETER;
            }
            break;

        case CONV_EV_EXEC:
            if (st == CONV_ST_CONNECTED || st == CONV_ST_ADVISE_ACTIVE) {
                next = CONV_ST_EXEC_PENDING;
                c->xst = XST_EXECSENT;
            } else if (st == CONV_ST_DISCONNECTED || st == CONV_ST_DISCONNECTING) {
                err = DMLERR_NO_CONV_ESTABLISHED;
            } else {
                err = DMLERR_REENTRANCY;
            }
            break;

        case CONV_EV_EXEC_ACK:
            if (st == CONV_ST_EXEC_PENDING) {
                next = (c->advise_count > 0u) ? CONV_ST_ADVISE_ACTIVE : CONV_ST_CONNECTED;
                c->xst = XST_EXECACKRCVD;
            } else {
                err = DMLERR_INVALIDPARAMETER;
            }
            break;

        case CONV_EV_TIMEOUT:
            if (st == CONV_ST_REQUEST_PENDING) {
                err = DMLERR_DATAACKTIMEOUT;
                next = (c->advise_count > 0u) ? CONV_ST_ADVISE_ACTIVE : CONV_ST_CONNECTED;
                c->xst = XST_INCOMPLETE;
            } else if (st == CONV_ST_POKE_PENDING) {
                err = DMLERR_POKEACKTIMEOUT;
                next = (c->advise_count > 0u) ? CONV_ST_ADVISE_ACTIVE : CONV_ST_CONNECTED;
                c->xst = XST_INCOMPLETE;
            } else if (st == CONV_ST_EXEC_PENDING) {
                err = DMLERR_EXECACKTIMEOUT;
                next = (c->advise_count > 0u) ? CONV_ST_ADVISE_ACTIVE : CONV_ST_CONNECTED;
                c->xst = XST_INCOMPLETE;
            } else {
                err = DMLERR_INVALIDPARAMETER;
            }
            break;

        case CONV_EV_DISCONNECT:
            if (st != CONV_ST_DISCONNECTED && st != CONV_ST_DISCONNECTING) {
                next = CONV_ST_DISCONNECTING;
                c->status |= ST_TERMINATED;
                c->xst = XST_INCOMPLETE;
            } else {
                err = DMLERR_NO_CONV_ESTABLISHED;
            }
            break;

        case CONV_EV_DISCONNECT_ACK:
            if (st == CONV_ST_DISCONNECTING) {
                next = CONV_ST_DISCONNECTED;
                c->advise_count = 0u;
                c->status &= ~(ST_CONNECTED | ST_ADVISE);
                c->status |= ST_TERMINATED;
                c->xst = XST_NULL;
            } else {
                err = DMLERR_INVALIDPARAMETER;
            }
            break;

        case CONV_EV_SERVER_DIED:
            next = CONV_ST_DISCONNECTED;
            c->advise_count = 0u;
            c->status &= ~(ST_CONNECTED | ST_ADVISE);
            c->status |= ST_TERMINATED;
            c->xst = XST_NULL;
            err = DMLERR_SERVER_DIED;
            break;

        default:
            err = DMLERR_INVALIDPARAMETER;
            break;
    }

    c->state = next;
    c->last_error = err;
    g_last_error = err;

    if (err != DMLERR_NO_ERROR &&
        event != CONV_EV_TIMEOUT &&
        event != CONV_EV_SERVER_DIED &&
        event != CONV_EV_CONNECT_FAIL) {
        return 0xFFFFFFFFu;
    }
    if (c->xst == XST_NULL && next != CONV_ST_DISCONNECTED) {
        c->xst = state_to_xst(next);
    }
    return next;
}

WASM_EXPORT uint32_t ddeml_conv_get_state(uint32_t hConv) {
    int32_t slot = conv_slot_from_handle(hConv);
    if (slot < 0) {
        return 0xFFFFFFFFu;
    }
    return g_conv[slot].state;
}

WASM_EXPORT uint32_t ddeml_conv_get_xst(uint32_t hConv) {
    int32_t slot = conv_slot_from_handle(hConv);
    if (slot < 0) {
        return 0xFFFFFFFFu;
    }
    return g_conv[slot].xst;
}

WASM_EXPORT uint32_t ddeml_conv_get_status(uint32_t hConv) {
    int32_t slot = conv_slot_from_handle(hConv);
    if (slot < 0) {
        return 0u;
    }
    return g_conv[slot].status;
}

WASM_EXPORT uint32_t ddeml_conv_get_last_error(uint32_t hConv) {
    int32_t slot = conv_slot_from_handle(hConv);
    if (slot < 0) {
        return DMLERR_NO_CONV_ESTABLISHED;
    }
    return g_conv[slot].last_error;
}

WASM_EXPORT uint32_t ddeml_conv_get_advise_count(uint32_t hConv) {
    int32_t slot = conv_slot_from_handle(hConv);
    if (slot < 0) {
        return 0u;
    }
    return g_conv[slot].advise_count;
}

/* DdeEnableCallback semantics for EC_* commands (ddeml.h) */
WASM_EXPORT uint32_t ddeml_conv_enable_callback(uint32_t hConv, uint32_t wCmd) {
    int32_t slot = conv_slot_from_handle(hConv);
    ConvEntry *c;
    if (slot < 0) {
        g_last_error = DMLERR_NO_CONV_ESTABLISHED;
        return 0u;
    }
    c = &g_conv[slot];
    g_last_error = DMLERR_NO_ERROR;
    switch (wCmd) {
        case EC_ENABLEALL:
            c->status &= ~(ST_BLOCKED | ST_BLOCKNEXT);
            return 1u;
        case EC_ENABLEONE:
            c->status &= ~ST_BLOCKED;
            c->status |= ST_BLOCKNEXT;
            return 1u;
        case EC_DISABLE:
            c->status |= ST_BLOCKED;
            c->status &= ~ST_BLOCKNEXT;
            return 1u;
        case EC_QUERYWAITING:
            return (c->waiting_cb != 0u) ? 1u : 0u;
        default:
            g_last_error = DMLERR_INVALIDPARAMETER;
            c->last_error = DMLERR_INVALIDPARAMETER;
            return 0u;
    }
}

WASM_EXPORT uint32_t ddeml_conv_destroy(uint32_t hConv) {
    int32_t slot = conv_slot_from_handle(hConv);
    if (slot < 0) {
        g_last_error = DMLERR_NO_CONV_ESTABLISHED;
        return 0u;
    }
    g_conv[slot].used = 0u;
    g_conv[slot].state = CONV_ST_DISCONNECTED;
    g_conv[slot].xst = XST_NULL;
    g_conv[slot].status = 0u;
    g_conv[slot].last_error = DMLERR_NO_ERROR;
    g_conv[slot].hsz_svc = 0u;
    g_conv[slot].hsz_topic = 0u;
    g_conv[slot].advise_count = 0u;
    g_conv[slot].waiting_cb = 0u;
    g_conv[slot].generation = 0u;
    g_last_error = DMLERR_NO_ERROR;
    return 1u;
}

WASM_EXPORT uint32_t ddeml_conv_count(void) {
    uint32_t i;
    uint32_t n = 0u;
    for (i = 0; i < CONV_MAX_ENTRIES; i++) {
        if (g_conv[i].used != 0u) {
            n++;
        }
    }
    return n;
}

/* --- DMLERR_* error classifier (0x4000..0x4011, ddeml.h) --- */

WASM_EXPORT uint32_t ddeml_err_is_valid(uint32_t err) {
    if (err == DMLERR_NO_ERROR) {
        return 1u;
    }
    return (err >= DMLERR_FIRST && err <= DMLERR_LAST) ? 1u : 0u;
}

WASM_EXPORT uint32_t ddeml_err_is_timeout(uint32_t err) {
    switch (err) {
        case DMLERR_ADVACKTIMEOUT:
        case DMLERR_DATAACKTIMEOUT:
        case DMLERR_EXECACKTIMEOUT:
        case DMLERR_POKEACKTIMEOUT:
        case DMLERR_UNADVACKTIMEOUT:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t ddeml_err_is_memory(uint32_t err) {
    return (err == DMLERR_LOW_MEMORY || err == DMLERR_MEMORY_ERROR) ? 1u : 0u;
}

WASM_EXPORT uint32_t ddeml_err_is_fatal(uint32_t err) {
    switch (err) {
        case DMLERR_DLL_NOT_INITIALIZED:
        case DMLERR_MEMORY_ERROR:
        case DMLERR_SERVER_DIED:
        case DMLERR_SYS_ERROR:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t ddeml_err_category(uint32_t err) {
    switch (err) {
        case DMLERR_NO_ERROR:
            return ERR_CAT_NONE;
        case DMLERR_ADVACKTIMEOUT:
        case DMLERR_DATAACKTIMEOUT:
        case DMLERR_EXECACKTIMEOUT:
        case DMLERR_POKEACKTIMEOUT:
        case DMLERR_UNADVACKTIMEOUT:
            return ERR_CAT_TIMEOUT;
        case DMLERR_LOW_MEMORY:
        case DMLERR_MEMORY_ERROR:
            return ERR_CAT_MEMORY;
        case DMLERR_BUSY:
        case DMLERR_NOTPROCESSED:
        case DMLERR_NO_CONV_ESTABLISHED:
        case DMLERR_SERVER_DIED:
        case DMLERR_UNFOUND_QUEUE_ID:
            return ERR_CAT_PROTOCOL;
        case DMLERR_DLL_NOT_INITIALIZED:
        case DMLERR_DLL_USAGE:
        case DMLERR_INVALIDPARAMETER:
        case DMLERR_REENTRANCY:
            return ERR_CAT_USAGE;
        case DMLERR_POSTMSG_FAILED:
        case DMLERR_SYS_ERROR:
            return ERR_CAT_SYSTEM;
        default:
            return ERR_CAT_UNKNOWN;
    }
}

WASM_EXPORT uint32_t ddeml_err_name(uint32_t err) {
    static const char *const names[18] = {
        "DMLERR_ADVACKTIMEOUT",       /* 0x4000 */
        "DMLERR_BUSY",                /* 0x4001 */
        "DMLERR_DATAACKTIMEOUT",      /* 0x4002 */
        "DMLERR_DLL_NOT_INITIALIZED", /* 0x4003 */
        "DMLERR_DLL_USAGE",           /* 0x4004 */
        "DMLERR_EXECACKTIMEOUT",      /* 0x4005 */
        "DMLERR_INVALIDPARAMETER",    /* 0x4006 */
        "DMLERR_LOW_MEMORY",          /* 0x4007 */
        "DMLERR_MEMORY_ERROR",        /* 0x4008 */
        "DMLERR_NOTPROCESSED",        /* 0x4009 */
        "DMLERR_NO_CONV_ESTABLISHED", /* 0x400A */
        "DMLERR_POKEACKTIMEOUT",      /* 0x400B */
        "DMLERR_POSTMSG_FAILED",      /* 0x400C */
        "DMLERR_REENTRANCY",          /* 0x400D */
        "DMLERR_SERVER_DIED",         /* 0x400E */
        "DMLERR_SYS_ERROR",           /* 0x400F */
        "DMLERR_UNADVACKTIMEOUT",     /* 0x4010 */
        "DMLERR_UNFOUND_QUEUE_ID"     /* 0x4011 */
    };
    if (err == DMLERR_NO_ERROR) {
        return dde_write_cstr(g_scratch, SCRATCH_SIZE, "DMLERR_NO_ERROR");
    }
    if (err >= DMLERR_FIRST && err <= DMLERR_LAST) {
        return dde_write_cstr(g_scratch, SCRATCH_SIZE, names[err - DMLERR_FIRST]);
    }
    return dde_write_cstr(g_scratch, SCRATCH_SIZE, "DMLERR_UNKNOWN");
}

/* --- DDEACK 16-bit status word pack/unpack (base/mvdm/wow16/inc/dde.h) --- */

WASM_EXPORT uint32_t ddeml_ack_pack(uint8_t bAppReturnCode, uint8_t fBusy, uint8_t fAck) {
    uint32_t w = (uint32_t)bAppReturnCode & DDE_FAPPSTATUS;
    if (fBusy != 0u) {
        w |= DDE_FBUSY;
    }
    if (fAck != 0u) {
        w |= DDE_FACK;
    }
    return w;
}

WASM_EXPORT uint32_t ddeml_ack_unpack_code(uint32_t wStatus) {
    return wStatus & DDE_FAPPSTATUS;
}

WASM_EXPORT uint32_t ddeml_ack_unpack_busy(uint32_t wStatus) {
    return ((wStatus & DDE_FBUSY) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t ddeml_ack_unpack_ack(uint32_t wStatus) {
    return ((wStatus & DDE_FACK) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t ddeml_ack_is_reserved_clean(uint32_t wStatus) {
    return ((wStatus & DDE_FACKRESERVED) == 0u && (wStatus & 0xFFFF0000u) == 0u) ? 1u : 0u;
}

/* --- CF_* clipboard format validator (base/mvdm/wow16/inc/windows.h) --- */

WASM_EXPORT uint32_t ddeml_cf_class(uint32_t cf) {
    if (cf >= CF_TEXT && cf <= CF_DIBV5) {
        return CF_CLASS_STANDARD;
    }
    if ((cf >= CF_OWNERDISPLAY && cf <= CF_DSPMETAFILEPICT) || cf == CF_DSPENHMETAFILE) {
        return CF_CLASS_DISPLAY;
    }
    if (cf >= CF_PRIVATEFIRST && cf <= CF_PRIVATELAST) {
        return CF_CLASS_PRIVATE;
    }
    if (cf >= CF_GDIOBJFIRST && cf <= CF_GDIOBJLAST) {
        return CF_CLASS_GDIOBJ;
    }
    if (cf >= CF_REGFIRST && cf <= CF_REGLAST) {
        return CF_CLASS_REGISTERED;
    }
    return CF_CLASS_INVALID;
}

WASM_EXPORT uint32_t ddeml_cf_is_valid(uint32_t cf) {
    return (ddeml_cf_class(cf) != CF_CLASS_INVALID) ? 1u : 0u;
}

WASM_EXPORT uint32_t ddeml_cf_is_text(uint32_t cf) {
    switch (cf) {
        case CF_TEXT:
        case CF_OEMTEXT:
        case CF_DSPTEXT:
        case CF_UNICODETEXT:
            return 1u;
        default:
            return 0u;
    }
}
