/*
 * NT 5.1 (XPSP1) shdocvw.dll standalone freestanding C port for wasm32.
 *
 * Source references in /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   shell/shdocvw/tlog.cpp       (CTravelLog, CTravelEntry, _Prune, Travel)
 *   shell/shdocvw/urlhist.cpp    (CUrlHistory, CHistoryData, ClearHistory)
 *   shell/shdocvw/iedisp.cpp     (CIEFrameAuto navigation flag translation, ready state)
 *   shell/shdocvw/basesb.cpp     (CSC_NAVIGATEBACK, CSC_NAVIGATEFORWARD, OnReadyStateChange)
 *   shell/shdocvw/ishcut.h       (ISHCUT_INISTRING_* .url section and key names)
 *   shell/shdocvw/urlprop.cpp    (InternetShortcut property extraction)
 *   public/sdk/inc/exdisp.h      (BrowserNavConstants, CommandStateChangeConstants)
 *   public/sdk/inc/ocidl.h       (tagREADYSTATE)
 *   public/sdk/inc/docobj.h      (OLECMDID_*, OLECMDF_*)
 *   public/sdk/inc/urlhist.h     (STATURL_QUERYFLAG_*, STATURLFLAG_*, ADDURL_*)
 *
 * Freestanding wasm32 rules:
 *   - No libc, no memcpy/memset imports, no __multi3.
 *   - Large tables and scratch buffers are static (64 KiB wasm32 stack limit).
 *   - Exported integer parameters use uint8_t / uint32_t to avoid signext i8.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* -------------------------------------------------------------------------
 * Shared constants and freestanding byte helpers
 * ------------------------------------------------------------------------- */

#define SHD_OK                   0u
#define SHD_E_FAIL               0x80004005u
#define SHD_E_INVALIDARG         0x80070057u
#define SHD_E_OUTOFMEMORY        0x8007000Eu
#define SHD_E_NOTFOUND           0x80070002u

#define SHD_SCRATCH_SIZE         4096u
#define SHD_URL_MAX              256u
#define SHD_TITLE_MAX            128u
#define SHD_ICON_MAX             256u
#define SHD_MODIFIED_MAX         64u

static uint8_t g_scratch[SHD_SCRATCH_SIZE];
static uint8_t g_out_buf[SHD_URL_MAX];

static void shd_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; ++i) {
        dst[i] = 0;
    }
}

static uint32_t shd_str_copy(uint8_t *dst, uint32_t cap, const uint8_t *src, uint32_t max_in) {
    uint32_t i = 0;
    if (cap == 0) {
        return 0;
    }
    while (i + 1 < cap && i < max_in && src[i] != 0) {
        dst[i] = src[i];
        ++i;
    }
    dst[i] = 0;
    return i;
}

static uint32_t shd_str_len_bounded(const uint8_t *s, uint32_t max_len) {
    uint32_t i = 0;
    while (i < max_len && s[i] != 0) {
        ++i;
    }
    return i;
}

static uint8_t shd_ascii_lower(uint8_t c) {
    if (c >= 'A' && c <= 'Z') {
        return (uint8_t)(c + ('a' - 'A'));
    }
    return c;
}

static uint32_t shd_streq_ci(const uint8_t *a, uint32_t alen, const uint8_t *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0;
    }
    for (i = 0; i < alen; ++i) {
        if (shd_ascii_lower(a[i]) != shd_ascii_lower(b[i])) {
            return 0;
        }
    }
    return 1;
}

static uint32_t shd_streq_cs(const uint8_t *a, uint32_t alen, const uint8_t *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0;
    }
    for (i = 0; i < alen; ++i) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

/* FNV-1a 32-bit hash for URL/title slot identity (pure 32-bit multiply, no __multi3). */
static uint32_t shd_hash_bytes(const uint8_t *data, uint32_t len, uint32_t case_insensitive) {
    uint32_t h = 2166136261u;
    uint32_t i;
    for (i = 0; i < len; ++i) {
        uint8_t c = case_insensitive ? shd_ascii_lower(data[i]) : data[i];
        h ^= (uint32_t)c;
        h *= 16777619u;
    }
    return h;
}

static uint32_t shd_is_space(uint8_t c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n');
}

/* Exported scratch buffer accessors for JS callers. */
WASM_EXPORT uint32_t shdocvw_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t shdocvw_scratch_size(void) {
    return SHD_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t shdocvw_out_ptr(void) {
    return (uint32_t)(uintptr_t)&g_out_buf[0];
}

WASM_EXPORT uint32_t shdocvw_out_size(void) {
    return SHD_URL_MAX;
}

/* -------------------------------------------------------------------------
 * 1. Travel log / history navigation stack (shell/shdocvw/tlog.cpp)
 *
 * Matches CTravelEntry::TET_* types and CTravelLog AddEntry (truncating
 * forward entries), Travel(iOffset), _Prune(), CountEntries, and
 * CSC_NAVIGATEBACK / CSC_NAVIGATEFORWARD state.
 * ------------------------------------------------------------------------- */

#define TET_EMPTY                0u
#define TET_DEFAULT              1u
#define TET_LOCALANCHOR          2u
#define TET_EXTERNALNAV          3u

#define TLOG_MAX_ENTRIES         64u
#define TLOG_DEFAULT_MAX_BYTES   (1024u * 1024u) /* tlog.cpp CTravelLog ctor default */

typedef struct {
    uint32_t in_use;
    uint32_t type;          /* TET_* */
    uint32_t url_hash;
    uint32_t url_len;
    uint32_t title_len;
    uint32_t byte_size;
    uint32_t cookie;
    uint8_t  url[SHD_URL_MAX];
    uint8_t  title[SHD_TITLE_MAX];
} shd_tlog_entry_t;

static shd_tlog_entry_t g_tlog[TLOG_MAX_ENTRIES];
static uint32_t g_tlog_count = 0;
static uint32_t g_tlog_cur = 0;       /* valid when g_tlog_count > 0 */
static uint32_t g_tlog_max_entries = TLOG_MAX_ENTRIES;
static uint32_t g_tlog_max_bytes = TLOG_DEFAULT_MAX_BYTES;
static uint32_t g_tlog_total_bytes = 0;
static uint32_t g_tlog_next_cookie = 1;

static void shd_tlog_clear_slot(uint32_t idx) {
    g_tlog[idx].in_use = 0;
    g_tlog[idx].type = TET_EMPTY;
    g_tlog[idx].url_hash = 0;
    g_tlog[idx].url_len = 0;
    g_tlog[idx].title_len = 0;
    g_tlog[idx].byte_size = 0;
    g_tlog[idx].cookie = 0;
    g_tlog[idx].url[0] = 0;
    g_tlog[idx].title[0] = 0;
}

static void shd_tlog_shift_drop_oldest(void) {
    uint32_t i;
    if (g_tlog_count == 0) {
        return;
    }
    if (g_tlog_total_bytes >= g_tlog[0].byte_size) {
        g_tlog_total_bytes -= g_tlog[0].byte_size;
    } else {
        g_tlog_total_bytes = 0;
    }
    for (i = 1; i < g_tlog_count; ++i) {
        g_tlog[i - 1].in_use = g_tlog[i].in_use;
        g_tlog[i - 1].type = g_tlog[i].type;
        g_tlog[i - 1].url_hash = g_tlog[i].url_hash;
        g_tlog[i - 1].url_len = g_tlog[i].url_len;
        g_tlog[i - 1].title_len = g_tlog[i].title_len;
        g_tlog[i - 1].byte_size = g_tlog[i].byte_size;
        g_tlog[i - 1].cookie = g_tlog[i].cookie;
        shd_str_copy(g_tlog[i - 1].url, SHD_URL_MAX, g_tlog[i].url, g_tlog[i].url_len);
        shd_str_copy(g_tlog[i - 1].title, SHD_TITLE_MAX, g_tlog[i].title, g_tlog[i].title_len);
    }
    --g_tlog_count;
    shd_tlog_clear_slot(g_tlog_count);
    if (g_tlog_cur > 0) {
        --g_tlog_cur;
    }
}

static void shd_tlog_prune(void) {
    while (g_tlog_total_bytes > g_tlog_max_bytes && g_tlog_cur > 0 && g_tlog_count > 1) {
        shd_tlog_shift_drop_oldest();
    }
}

WASM_EXPORT void shdocvw_tlog_reset(void) {
    uint32_t i;
    for (i = 0; i < TLOG_MAX_ENTRIES; ++i) {
        shd_tlog_clear_slot(i);
    }
    g_tlog_count = 0;
    g_tlog_cur = 0;
    g_tlog_max_entries = TLOG_MAX_ENTRIES;
    g_tlog_max_bytes = TLOG_DEFAULT_MAX_BYTES;
    g_tlog_total_bytes = 0;
    g_tlog_next_cookie = 1;
}

WASM_EXPORT uint32_t shdocvw_tlog_set_max_entries(uint32_t max_entries) {
    if (max_entries == 0 || max_entries > TLOG_MAX_ENTRIES) {
        return SHD_E_INVALIDARG;
    }
    g_tlog_max_entries = max_entries;
    while (g_tlog_count > g_tlog_max_entries && g_tlog_cur > 0) {
        shd_tlog_shift_drop_oldest();
    }
    while (g_tlog_count > g_tlog_max_entries) {
        uint32_t last = g_tlog_count - 1;
        if (g_tlog_total_bytes >= g_tlog[last].byte_size) {
            g_tlog_total_bytes -= g_tlog[last].byte_size;
        }
        shd_tlog_clear_slot(last);
        --g_tlog_count;
    }
    return SHD_OK;
}

/*
 * Push a navigation entry from g_scratch:
 *   url at g_scratch[0 .. url_len), title at g_scratch[url_len .. url_len + title_len).
 * Truncates all forward entries past g_tlog_cur, matching CTravelLog::AddEntry.
 */
WASM_EXPORT uint32_t shdocvw_tlog_navigate(uint32_t url_len, uint32_t title_len, uint32_t entry_type) {
    uint32_t idx;
    uint32_t i;
    uint32_t ulen;
    uint32_t tlen;
    uint32_t sz;

    if (url_len > SHD_SCRATCH_SIZE || title_len > SHD_SCRATCH_SIZE - url_len) {
        return SHD_E_INVALIDARG;
    }
    if (entry_type == TET_EMPTY || entry_type > TET_EXTERNALNAV) {
        entry_type = TET_DEFAULT;
    }

    /* Truncate forward entries if currently behind the tail. */
    if (g_tlog_count > 0 && g_tlog_cur + 1 < g_tlog_count) {
        for (i = g_tlog_cur + 1; i < g_tlog_count; ++i) {
            if (g_tlog_total_bytes >= g_tlog[i].byte_size) {
                g_tlog_total_bytes -= g_tlog[i].byte_size;
            } else {
                g_tlog_total_bytes = 0;
            }
            shd_tlog_clear_slot(i);
        }
        g_tlog_count = g_tlog_cur + 1;
    }

    /* Evict oldest entries if at capacity. */
    while (g_tlog_count >= g_tlog_max_entries && g_tlog_count > 0) {
        shd_tlog_shift_drop_oldest();
    }

    idx = g_tlog_count;
    ulen = shd_str_copy(g_tlog[idx].url, SHD_URL_MAX, g_scratch, url_len);
    tlen = shd_str_copy(g_tlog[idx].title, SHD_TITLE_MAX, g_scratch + url_len, title_len);
    sz = ulen + tlen + 32u;

    g_tlog[idx].in_use = 1;
    g_tlog[idx].type = entry_type;
    g_tlog[idx].url_len = ulen;
    g_tlog[idx].title_len = tlen;
    g_tlog[idx].url_hash = shd_hash_bytes(g_tlog[idx].url, ulen, 1);
    g_tlog[idx].byte_size = sz;
    g_tlog[idx].cookie = g_tlog_next_cookie++;

    g_tlog_total_bytes += sz;
    g_tlog_count = idx + 1;
    g_tlog_cur = idx;

    shd_tlog_prune();
    return g_tlog[g_tlog_cur].cookie;
}

WASM_EXPORT uint32_t shdocvw_tlog_can_go_back(void) {
    return (g_tlog_count > 0 && g_tlog_cur > 0) ? 1u : 0u;
}

WASM_EXPORT uint32_t shdocvw_tlog_can_go_forward(void) {
    return (g_tlog_count > 0 && g_tlog_cur + 1 < g_tlog_count) ? 1u : 0u;
}

WASM_EXPORT uint32_t shdocvw_tlog_go_back(void) {
    if (!shdocvw_tlog_can_go_back()) {
        return SHD_E_FAIL;
    }
    --g_tlog_cur;
    return SHD_OK;
}

WASM_EXPORT uint32_t shdocvw_tlog_go_forward(void) {
    if (!shdocvw_tlog_can_go_forward()) {
        return SHD_E_FAIL;
    }
    ++g_tlog_cur;
    return SHD_OK;
}

WASM_EXPORT uint32_t shdocvw_tlog_count(void) {
    return g_tlog_count;
}

WASM_EXPORT uint32_t shdocvw_tlog_current_index(void) {
    return (g_tlog_count > 0) ? g_tlog_cur : 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t shdocvw_tlog_total_bytes(void) {
    return g_tlog_total_bytes;
}

WASM_EXPORT uint32_t shdocvw_tlog_entry_hash(uint32_t index) {
    if (index >= g_tlog_count || !g_tlog[index].in_use) {
        return 0;
    }
    return g_tlog[index].url_hash;
}

WASM_EXPORT uint32_t shdocvw_tlog_entry_type(uint32_t index) {
    if (index >= g_tlog_count || !g_tlog[index].in_use) {
        return TET_EMPTY;
    }
    return g_tlog[index].type;
}

/* Copies entry URL to g_out_buf and returns copied length (0 on invalid index). */
WASM_EXPORT uint32_t shdocvw_tlog_get_url(uint32_t index) {
    if (index >= g_tlog_count || !g_tlog[index].in_use) {
        g_out_buf[0] = 0;
        return 0;
    }
    return shd_str_copy(g_out_buf, SHD_URL_MAX, g_tlog[index].url, g_tlog[index].url_len);
}

/* Copies entry title to g_out_buf and returns copied length (0 on invalid index). */
WASM_EXPORT uint32_t shdocvw_tlog_get_title(uint32_t index) {
    if (index >= g_tlog_count || !g_tlog[index].in_use) {
        g_out_buf[0] = 0;
        return 0;
    }
    return shd_str_copy(g_out_buf, SHD_URL_MAX, g_tlog[index].title, g_tlog[index].title_len);
}

/* -------------------------------------------------------------------------
 * 2. URL History hash table & expiration/LRU eviction (urlhist.cpp)
 *
 * Constants from shell/shdocvw/urlhist.cpp and public/sdk/inc/urlhist.h:
 *   DW_FOREVERLOW  = 0xFFFFFFFF
 *   DW_FOREVERHIGH = 0x7FFFFFFF
 *   HISTDATA_VER   = 2
 *   ADDURL_ADDTOHISTORYANDCACHE = 0
 *   ADDURL_ADDTOCACHE           = 1
 *   STATURL_QUERYFLAG_ISCACHED  = 0x00010000
 *   STATURL_QUERYFLAG_NOURL     = 0x00020000
 *   STATURL_QUERYFLAG_NOTITLE   = 0x00040000
 *   STATURL_QUERYFLAG_TOPLEVEL  = 0x00080000
 *   STATURLFLAG_ISCACHED        = 0x00000001
 *   STATURLFLAG_ISTOPLEVEL      = 0x00000002
 * ------------------------------------------------------------------------- */

#define DW_FOREVERLOW                0xFFFFFFFFu
#define DW_FOREVERHIGH               0x7FFFFFFFu
#define HISTDATA_VER                 2u

#define ADDURL_ADDTOHISTORYANDCACHE  0u
#define ADDURL_ADDTOCACHE            1u

#define STATURL_QUERYFLAG_ISCACHED   0x00010000u
#define STATURL_QUERYFLAG_NOURL      0x00020000u
#define STATURL_QUERYFLAG_NOTITLE    0x00040000u
#define STATURL_QUERYFLAG_TOPLEVEL   0x00080000u
#define STATURLFLAG_ISCACHED         0x00000001u
#define STATURLFLAG_ISTOPLEVEL       0x00000002u

#define URLHIST_CAP                  64u  /* power of two for linear probing */
#define URLHIST_MASK                 (URLHIST_CAP - 1u)

#define UH_EMPTY                     0u
#define UH_USED                      1u
#define UH_TOMBSTONE                 2u

typedef struct {
    uint32_t state;         /* UH_* */
    uint32_t url_hash;
    uint32_t url_len;
    uint32_t title_len;
    uint32_t visits;
    uint32_t flags;         /* STATURLFLAG_* */
    uint32_t last_visit_lo;
    uint32_t last_visit_hi;
    uint32_t expires_lo;
    uint32_t expires_hi;
    uint8_t  url[SHD_URL_MAX];
    uint8_t  title[SHD_TITLE_MAX];
} shd_urlhist_entry_t;

static shd_urlhist_entry_t g_urlhist[URLHIST_CAP];
static uint32_t g_urlhist_count = 0;

static int32_t shd_ft_cmp(uint32_t a_lo, uint32_t a_hi, uint32_t b_lo, uint32_t b_hi) {
    if (a_hi < b_hi) return -1;
    if (a_hi > b_hi) return 1;
    if (a_lo < b_lo) return -1;
    if (a_lo > b_lo) return 1;
    return 0;
}

static void shd_uh_clear_slot(uint32_t idx) {
    g_urlhist[idx].state = UH_EMPTY;
    g_urlhist[idx].url_hash = 0;
    g_urlhist[idx].url_len = 0;
    g_urlhist[idx].title_len = 0;
    g_urlhist[idx].visits = 0;
    g_urlhist[idx].flags = 0;
    g_urlhist[idx].last_visit_lo = 0;
    g_urlhist[idx].last_visit_hi = 0;
    g_urlhist[idx].expires_lo = DW_FOREVERLOW;
    g_urlhist[idx].expires_hi = DW_FOREVERHIGH;
    g_urlhist[idx].url[0] = 0;
    g_urlhist[idx].title[0] = 0;
}

static uint32_t shd_uh_find_slot(const uint8_t *url, uint32_t url_len, uint32_t hash) {
    uint32_t start = hash & URLHIST_MASK;
    uint32_t i;
    for (i = 0; i < URLHIST_CAP; ++i) {
        uint32_t idx = (start + i) & URLHIST_MASK;
        if (g_urlhist[idx].state == UH_EMPTY) {
            return URLHIST_CAP;
        }
        if (g_urlhist[idx].state == UH_USED &&
            g_urlhist[idx].url_hash == hash &&
            shd_streq_ci(g_urlhist[idx].url, g_urlhist[idx].url_len, url, url_len)) {
            return idx;
        }
    }
    return URLHIST_CAP;
}

/* Evicts the entry with the oldest (last_visit_hi, last_visit_lo). */
static uint32_t shd_uh_evict_lru(void) {
    uint32_t i;
    uint32_t victim = URLHIST_CAP;
    for (i = 0; i < URLHIST_CAP; ++i) {
        if (g_urlhist[i].state != UH_USED) {
            continue;
        }
        if (victim == URLHIST_CAP ||
            shd_ft_cmp(g_urlhist[i].last_visit_lo, g_urlhist[i].last_visit_hi,
                       g_urlhist[victim].last_visit_lo, g_urlhist[victim].last_visit_hi) < 0) {
            victim = i;
        }
    }
    if (victim < URLHIST_CAP) {
        g_urlhist[victim].state = UH_TOMBSTONE;
        g_urlhist[victim].url[0] = 0;
        g_urlhist[victim].title[0] = 0;
        if (g_urlhist_count > 0) {
            --g_urlhist_count;
        }
        return victim;
    }
    return URLHIST_CAP;
}

WASM_EXPORT void shdocvw_urlhist_clear(void) {
    uint32_t i;
    for (i = 0; i < URLHIST_CAP; ++i) {
        shd_uh_clear_slot(i);
    }
    g_urlhist_count = 0;
}

WASM_EXPORT uint32_t shdocvw_urlhist_count(void) {
    return g_urlhist_count;
}

/*
 * Add or update URL in g_urlhist.
 * Reads URL from g_scratch[0 .. url_len) and title from g_scratch[url_len .. url_len + title_len).
 * Returns slot index (< URLHIST_CAP) on success, or 0xFFFFFFFF on error.
 */
WASM_EXPORT uint32_t shdocvw_urlhist_add(uint32_t url_len, uint32_t title_len,
                             uint32_t now_lo, uint32_t now_hi, uint32_t add_flags) {
    uint32_t hash;
    uint32_t existing;
    uint32_t start;
    uint32_t i;
    uint32_t dst = URLHIST_CAP;

    if (url_len == 0 || url_len > SHD_SCRATCH_SIZE || title_len > SHD_SCRATCH_SIZE - url_len) {
        return 0xFFFFFFFFu;
    }
    if (url_len >= SHD_URL_MAX) {
        url_len = SHD_URL_MAX - 1u;
    }

    hash = shd_hash_bytes(g_scratch, url_len, 1);
    existing = shd_uh_find_slot(g_scratch, url_len, hash);
    if (existing < URLHIST_CAP) {
        g_urlhist[existing].visits += 1u;
        g_urlhist[existing].last_visit_lo = now_lo;
        g_urlhist[existing].last_visit_hi = now_hi;
        if (title_len > 0) {
            g_urlhist[existing].title_len =
                shd_str_copy(g_urlhist[existing].title, SHD_TITLE_MAX, g_scratch + url_len, title_len);
        }
        if (add_flags == ADDURL_ADDTOCACHE) {
            g_urlhist[existing].flags |= STATURLFLAG_ISCACHED;
        }
        return existing;
    }

    if (g_urlhist_count >= URLHIST_CAP) {
        dst = shd_uh_evict_lru();
    }

    if (dst == URLHIST_CAP) {
        start = hash & URLHIST_MASK;
        for (i = 0; i < URLHIST_CAP; ++i) {
            uint32_t idx = (start + i) & URLHIST_MASK;
            if (g_urlhist[idx].state == UH_EMPTY || g_urlhist[idx].state == UH_TOMBSTONE) {
                dst = idx;
                break;
            }
        }
    }
    if (dst >= URLHIST_CAP) {
        return 0xFFFFFFFFu;
    }

    g_urlhist[dst].state = UH_USED;
    g_urlhist[dst].url_hash = hash;
    g_urlhist[dst].url_len = shd_str_copy(g_urlhist[dst].url, SHD_URL_MAX, g_scratch, url_len);
    g_urlhist[dst].title_len = shd_str_copy(g_urlhist[dst].title, SHD_TITLE_MAX, g_scratch + url_len, title_len);
    g_urlhist[dst].visits = 1u;
    g_urlhist[dst].flags = STATURLFLAG_ISTOPLEVEL | ((add_flags == ADDURL_ADDTOCACHE) ? STATURLFLAG_ISCACHED : 0u);
    g_urlhist[dst].last_visit_lo = now_lo;
    g_urlhist[dst].last_visit_hi = now_hi;
    g_urlhist[dst].expires_lo = DW_FOREVERLOW;
    g_urlhist[dst].expires_hi = DW_FOREVERHIGH;
    ++g_urlhist_count;
    return dst;
}

WASM_EXPORT uint32_t shdocvw_urlhist_find(uint32_t url_len) {
    uint32_t hash;
    uint32_t slot;
    if (url_len == 0 || url_len > SHD_SCRATCH_SIZE) {
        return 0xFFFFFFFFu;
    }
    if (url_len >= SHD_URL_MAX) {
        url_len = SHD_URL_MAX - 1u;
    }
    hash = shd_hash_bytes(g_scratch, url_len, 1);
    slot = shd_uh_find_slot(g_scratch, url_len, hash);
    return (slot < URLHIST_CAP) ? slot : 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t shdocvw_urlhist_delete(uint32_t url_len) {
    uint32_t slot = shdocvw_urlhist_find(url_len);
    if (slot >= URLHIST_CAP) {
        return SHD_E_NOTFOUND;
    }
    g_urlhist[slot].state = UH_TOMBSTONE;
    g_urlhist[slot].url[0] = 0;
    g_urlhist[slot].title[0] = 0;
    if (g_urlhist_count > 0) {
        --g_urlhist_count;
    }
    return SHD_OK;
}

WASM_EXPORT uint32_t shdocvw_urlhist_get_visits(uint32_t slot) {
    if (slot >= URLHIST_CAP || g_urlhist[slot].state != UH_USED) {
        return 0;
    }
    return g_urlhist[slot].visits;
}

WASM_EXPORT uint32_t shdocvw_urlhist_get_last_visit_lo(uint32_t slot) {
    if (slot >= URLHIST_CAP || g_urlhist[slot].state != UH_USED) {
        return 0;
    }
    return g_urlhist[slot].last_visit_lo;
}

WASM_EXPORT uint32_t shdocvw_urlhist_get_last_visit_hi(uint32_t slot) {
    if (slot >= URLHIST_CAP || g_urlhist[slot].state != UH_USED) {
        return 0;
    }
    return g_urlhist[slot].last_visit_hi;
}

WASM_EXPORT uint32_t shdocvw_urlhist_get_flags(uint32_t slot) {
    if (slot >= URLHIST_CAP || g_urlhist[slot].state != UH_USED) {
        return 0;
    }
    return g_urlhist[slot].flags;
}

/* Evicts every entry whose last_visit timestamp is strictly older than (cutoff_lo, cutoff_hi). */
WASM_EXPORT uint32_t shdocvw_urlhist_expire_older_than(uint32_t cutoff_lo, uint32_t cutoff_hi) {
    uint32_t i;
    uint32_t evicted = 0;
    for (i = 0; i < URLHIST_CAP; ++i) {
        if (g_urlhist[i].state != UH_USED) {
            continue;
        }
        if (shd_ft_cmp(g_urlhist[i].last_visit_lo, g_urlhist[i].last_visit_hi,
                       cutoff_lo, cutoff_hi) < 0) {
            g_urlhist[i].state = UH_TOMBSTONE;
            g_urlhist[i].url[0] = 0;
            g_urlhist[i].title[0] = 0;
            if (g_urlhist_count > 0) {
                --g_urlhist_count;
            }
            ++evicted;
        }
    }
    return evicted;
}

/* -------------------------------------------------------------------------
 * 3. WebBrowser READYSTATE / OLECMDID / OLECMDF / CSC_* state helpers
 *
 * From public/sdk/inc/ocidl.h, docobj.h, exdisp.h, and basesb.cpp.
 * ------------------------------------------------------------------------- */

#define READYSTATE_UNINITIALIZED     0u
#define READYSTATE_LOADING           1u
#define READYSTATE_LOADED            2u
#define READYSTATE_INTERACTIVE       3u
#define READYSTATE_COMPLETE          4u

#define CSC_UPDATECOMMANDS           0xFFFFFFFFu
#define CSC_NAVIGATEFORWARD          0x00000001u
#define CSC_NAVIGATEBACK             0x00000002u

#define OLECMDF_SUPPORTED            0x01u
#define OLECMDF_ENABLED              0x02u
#define OLECMDF_LATCHED              0x04u
#define OLECMDF_NINCHED              0x08u
#define OLECMDF_INVISIBLE            0x10u
#define OLECMDF_DEFHIDEONCTXTMENU    0x20u

#define OLECMDID_OPEN                1u
#define OLECMDID_SAVE                3u
#define OLECMDID_SAVEAS              4u
#define OLECMDID_PRINT               6u
#define OLECMDID_PRINTPREVIEW        7u
#define OLECMDID_PAGESETUP           8u
#define OLECMDID_PROPERTIES          10u
#define OLECMDID_CUT                 11u
#define OLECMDID_COPY                12u
#define OLECMDID_PASTE               13u
#define OLECMDID_UNDO                15u
#define OLECMDID_REDO                16u
#define OLECMDID_SELECTALL           17u
#define OLECMDID_ZOOM                19u
#define OLECMDID_GETZOOMRANGE        20u
#define OLECMDID_UPDATECOMMANDS      21u
#define OLECMDID_REFRESH             22u
#define OLECMDID_STOP                23u
#define OLECMDID_FIND                32u

WASM_EXPORT uint32_t shdocvw_readystate_is_valid(uint32_t state) {
    return (state <= READYSTATE_COMPLETE) ? 1u : 0u;
}

/*
 * Validates transitions matching shdocvw/dochost.cpp & basesb.cpp:
 *   - Forward monotonic progression (UNINITIALIZED -> LOADING -> LOADED -> INTERACTIVE -> COMPLETE)
 *   - New navigation restart (any valid state -> LOADING or UNINITIALIZED)
 *   - document.open() fallback (COMPLETE -> INTERACTIVE, noted in dochost.cpp:8438)
 *   - Self-transition (no-op)
 */
WASM_EXPORT uint32_t shdocvw_readystate_can_transition(uint32_t from_state, uint32_t to_state) {
    if (from_state > READYSTATE_COMPLETE || to_state > READYSTATE_COMPLETE) {
        return 0;
    }
    if (from_state == to_state) {
        return 1;
    }
    if (to_state > from_state) {
        return 1;
    }
    if (to_state == READYSTATE_UNINITIALIZED || to_state == READYSTATE_LOADING) {
        return 1;
    }
    if (from_state == READYSTATE_COMPLETE && to_state == READYSTATE_INTERACTIVE) {
        return 1;
    }
    return 0;
}

WASM_EXPORT uint32_t shdocvw_csc_state_from_tlog(void) {
    uint32_t mask = 0;
    if (shdocvw_tlog_can_go_back()) {
        mask |= CSC_NAVIGATEBACK;
    }
    if (shdocvw_tlog_can_go_forward()) {
        mask |= CSC_NAVIGATEFORWARD;
    }
    return mask;
}

/* Returns OLECMDF_* flags for common WebBrowser command IDs given READYSTATE. */
WASM_EXPORT uint32_t shdocvw_olecmd_query_status(uint32_t cmd_id, uint32_t ready_state) {
    if (ready_state > READYSTATE_COMPLETE) {
        return 0;
    }
    switch (cmd_id) {
    case OLECMDID_STOP:
        return OLECMDF_SUPPORTED |
               ((ready_state == READYSTATE_LOADING || ready_state == READYSTATE_LOADED ||
                 ready_state == READYSTATE_INTERACTIVE) ? OLECMDF_ENABLED : 0u);
    case OLECMDID_REFRESH:
        return OLECMDF_SUPPORTED |
               ((ready_state != READYSTATE_UNINITIALIZED) ? OLECMDF_ENABLED : 0u);
    case OLECMDID_PRINT:
    case OLECMDID_PRINTPREVIEW:
    case OLECMDID_PAGESETUP:
    case OLECMDID_SAVEAS:
    case OLECMDID_FIND:
    case OLECMDID_SELECTALL:
        return OLECMDF_SUPPORTED |
               ((ready_state >= READYSTATE_INTERACTIVE) ? OLECMDF_ENABLED : 0u);
    case OLECMDID_COPY:
    case OLECMDID_CUT:
    case OLECMDID_PASTE:
    case OLECMDID_UNDO:
    case OLECMDID_REDO:
    case OLECMDID_PROPERTIES:
    case OLECMDID_OPEN:
    case OLECMDID_SAVE:
    case OLECMDID_ZOOM:
    case OLECMDID_GETZOOMRANGE:
    case OLECMDID_UPDATECOMMANDS:
        return OLECMDF_SUPPORTED | OLECMDF_ENABLED;
    default:
        return 0;
    }
}

/* -------------------------------------------------------------------------
 * 4. Navigation flags decoder/validator (exdisp.h & iedisp.cpp:1295-1345)
 * ------------------------------------------------------------------------- */

#define NAV_OPEN_IN_NEW_WINDOW       0x00000001u
#define NAV_NO_HISTORY               0x00000002u
#define NAV_NO_READ_FROM_CACHE       0x00000004u
#define NAV_NO_WRITE_TO_CACHE        0x00000008u
#define NAV_ALLOW_AUTOSEARCH         0x00000010u
#define NAV_BROWSER_BAR              0x00000020u
#define NAV_HYPERLINK                0x00000040u
#define NAV_ENFORCE_RESTRICTED       0x00000080u
#define NAV_KNOWN_MASK               0x000000FFu

/* Translated HLNF_* flags (iedisp.cpp) */
#define HLNF_OPENINNEWWINDOW         0x00000001u
#define HLNF_CREATENOHISTORY         0x00000002u
#define HLNF_ALLOW_AUTONAVIGATE      0x00000004u
#define HLNF_BROWSERBAR              0x00000008u

/* Translated BINDF_* flags (iedisp.cpp) */
#define BINDF_RESYNCHRONIZE          0x00000200u
#define BINDF_PRAGMA_NO_CACHE        0x00002000u
#define BINDF_NOWRITECACHE           0x00000020u
#define BINDF_HYPERLINK              0x00000040u
#define BINDF_ENFORCERESTRICTED      0x00100000u

WASM_EXPORT uint32_t shdocvw_navflags_is_valid(uint32_t nav_flags) {
    return ((nav_flags & ~NAV_KNOWN_MASK) == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t shdocvw_navflags_to_hlnf(uint32_t nav_flags) {
    uint32_t hlnf = 0;
    if (nav_flags & NAV_OPEN_IN_NEW_WINDOW) hlnf |= HLNF_OPENINNEWWINDOW;
    if (nav_flags & NAV_NO_HISTORY)         hlnf |= HLNF_CREATENOHISTORY;
    if (nav_flags & NAV_ALLOW_AUTOSEARCH)   hlnf |= HLNF_ALLOW_AUTONAVIGATE;
    if (nav_flags & NAV_BROWSER_BAR)        hlnf |= HLNF_BROWSERBAR;
    return hlnf;
}

WASM_EXPORT uint32_t shdocvw_navflags_to_bindf(uint32_t nav_flags) {
    uint32_t bindf = 0;
    if (nav_flags & NAV_NO_READ_FROM_CACHE) bindf |= (BINDF_RESYNCHRONIZE | BINDF_PRAGMA_NO_CACHE);
    if (nav_flags & NAV_NO_WRITE_TO_CACHE)  bindf |= BINDF_NOWRITECACHE;
    if (nav_flags & NAV_HYPERLINK)          bindf |= BINDF_HYPERLINK;
    if (nav_flags & NAV_ENFORCE_RESTRICTED) bindf |= BINDF_ENFORCERESTRICTED;
    return bindf;
}

/* -------------------------------------------------------------------------
 * 5. Internet Shortcut (.url) parser (ishcut.h & urlprop.cpp)
 *
 * Parses [InternetShortcut] sections from g_scratch[0 .. text_len) and
 * extracts URL=, IconFile=, IconIndex=, Modified=.
 * ------------------------------------------------------------------------- */

typedef struct {
    uint32_t found_section;
    uint32_t has_url;
    uint32_t has_icon_file;
    uint32_t has_icon_index;
    uint32_t has_modified;
    int32_t  icon_index;
    uint32_t url_len;
    uint32_t icon_file_len;
    uint32_t modified_len;
    uint8_t  url[SHD_URL_MAX];
    uint8_t  icon_file[SHD_ICON_MAX];
    uint8_t  modified[SHD_MODIFIED_MAX];
} shd_shortcut_t;

static shd_shortcut_t g_shortcut;

static int32_t shd_parse_i32(const uint8_t *s, uint32_t len) {
    uint32_t i = 0;
    uint32_t neg = 0;
    uint32_t val = 0;
    while (i < len && shd_is_space(s[i])) {
        ++i;
    }
    if (i < len && s[i] == '-') {
        neg = 1;
        ++i;
    } else if (i < len && s[i] == '+') {
        ++i;
    }
    while (i < len && s[i] >= '0' && s[i] <= '9') {
        val = val * 10u + (uint32_t)(s[i] - '0');
        ++i;
    }
    return neg ? -(int32_t)val : (int32_t)val;
}

static void shd_shortcut_reset(void) {
    shd_zero((uint8_t *)&g_shortcut, (uint32_t)sizeof(g_shortcut));
}

WASM_EXPORT uint32_t shdocvw_urlfile_parse(uint32_t text_len) {
    static const uint8_t k_section[]  = "InternetShortcut";
    static const uint8_t k_url[]      = "URL";
    static const uint8_t k_iconfile[] = "IconFile";
    static const uint8_t k_iconidx[]  = "IconIndex";
    static const uint8_t k_modified[] = "Modified";

    uint32_t pos = 0;
    uint32_t in_section = 0;

    shd_shortcut_reset();
    if (text_len > SHD_SCRATCH_SIZE) {
        return SHD_E_INVALIDARG;
    }

    while (pos < text_len) {
        uint32_t line_start = pos;
        uint32_t line_end;
        uint32_t s;
        uint32_t e;

        while (pos < text_len && g_scratch[pos] != '\n' && g_scratch[pos] != '\r') {
            ++pos;
        }
        line_end = pos;
        while (pos < text_len && (g_scratch[pos] == '\n' || g_scratch[pos] == '\r')) {
            ++pos;
        }

        s = line_start;
        e = line_end;
        while (s < e && (g_scratch[s] == ' ' || g_scratch[s] == '\t')) ++s;
        while (e > s && (g_scratch[e - 1] == ' ' || g_scratch[e - 1] == '\t')) --e;

        if (s >= e || g_scratch[s] == ';' || g_scratch[s] == '#') {
            continue;
        }

        if (g_scratch[s] == '[' && g_scratch[e - 1] == ']') {
            uint32_t name_s = s + 1;
            uint32_t name_e = e - 1;
            while (name_s < name_e && (g_scratch[name_s] == ' ' || g_scratch[name_s] == '\t')) ++name_s;
            while (name_e > name_s && (g_scratch[name_e - 1] == ' ' || g_scratch[name_e - 1] == '\t')) --name_e;
            in_section = shd_streq_ci(g_scratch + name_s, name_e - name_s,
                                      k_section, (uint32_t)(sizeof(k_section) - 1));
            if (in_section) {
                g_shortcut.found_section = 1;
            }
            continue;
        }

        if (!in_section) {
            continue;
        }

        {
            uint32_t eq = s;
            uint32_t ks, ke, vs, ve;
            while (eq < e && g_scratch[eq] != '=') ++eq;
            if (eq >= e) {
                continue;
            }
            ks = s;
            ke = eq;
            while (ke > ks && (g_scratch[ke - 1] == ' ' || g_scratch[ke - 1] == '\t')) --ke;
            vs = eq + 1;
            ve = e;
            while (vs < ve && (g_scratch[vs] == ' ' || g_scratch[vs] == '\t')) ++vs;

            if (shd_streq_ci(g_scratch + ks, ke - ks, k_url, (uint32_t)(sizeof(k_url) - 1))) {
                g_shortcut.url_len = shd_str_copy(g_shortcut.url, SHD_URL_MAX, g_scratch + vs, ve - vs);
                g_shortcut.has_url = 1;
            } else if (shd_streq_ci(g_scratch + ks, ke - ks, k_iconfile, (uint32_t)(sizeof(k_iconfile) - 1))) {
                g_shortcut.icon_file_len = shd_str_copy(g_shortcut.icon_file, SHD_ICON_MAX, g_scratch + vs, ve - vs);
                g_shortcut.has_icon_file = 1;
            } else if (shd_streq_ci(g_scratch + ks, ke - ks, k_iconidx, (uint32_t)(sizeof(k_iconidx) - 1))) {
                g_shortcut.icon_index = shd_parse_i32(g_scratch + vs, ve - vs);
                g_shortcut.has_icon_index = 1;
            } else if (shd_streq_ci(g_scratch + ks, ke - ks, k_modified, (uint32_t)(sizeof(k_modified) - 1))) {
                g_shortcut.modified_len = shd_str_copy(g_shortcut.modified, SHD_MODIFIED_MAX, g_scratch + vs, ve - vs);
                g_shortcut.has_modified = 1;
            }
        }
    }

    return (g_shortcut.found_section && g_shortcut.has_url) ? SHD_OK : SHD_E_NOTFOUND;
}

WASM_EXPORT uint32_t shdocvw_urlfile_found_section(void) {
    return g_shortcut.found_section;
}

WASM_EXPORT uint32_t shdocvw_urlfile_get_url(void) {
    if (!g_shortcut.has_url) {
        g_out_buf[0] = 0;
        return 0;
    }
    return shd_str_copy(g_out_buf, SHD_URL_MAX, g_shortcut.url, g_shortcut.url_len);
}

WASM_EXPORT uint32_t shdocvw_urlfile_get_icon_file(void) {
    if (!g_shortcut.has_icon_file) {
        g_out_buf[0] = 0;
        return 0;
    }
    return shd_str_copy(g_out_buf, SHD_URL_MAX, g_shortcut.icon_file, g_shortcut.icon_file_len);
}

WASM_EXPORT uint32_t shdocvw_urlfile_get_icon_index(void) {
    return (uint32_t)g_shortcut.icon_index;
}

WASM_EXPORT uint32_t shdocvw_urlfile_get_modified(void) {
    if (!g_shortcut.has_modified) {
        g_out_buf[0] = 0;
        return 0;
    }
    return shd_str_copy(g_out_buf, SHD_URL_MAX, g_shortcut.modified, g_shortcut.modified_len);
}

WASM_EXPORT uint32_t shdocvw_urlfile_has_field(uint32_t field_id) {
    switch (field_id) {
    case 0: return g_shortcut.has_url;
    case 1: return g_shortcut.has_icon_file;
    case 2: return g_shortcut.has_icon_index;
    case 3: return g_shortcut.has_modified;
    default: return 0;
    }
}

WASM_EXPORT uint32_t shdocvw_url_hash_cs(uint32_t len) {
    uint32_t n = shd_str_len_bounded(g_scratch, (len <= SHD_SCRATCH_SIZE) ? len : SHD_SCRATCH_SIZE);
    return shd_hash_bytes(g_scratch, n, 0) | (shd_streq_cs(g_scratch, n, g_scratch, n) ? 0u : 0u);
}
