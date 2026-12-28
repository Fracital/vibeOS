/*
 * NT 5.1 (Windows XP SP1) lz32.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/lzexpand.h:
 *       LZERROR_* return codes and public API signatures
 *   - base/win32/lz32/lz32_forwarder/lz32.def:
 *       Export names (LZCopy, LZInit, LZSeek, LZRead, LZClose, LZStart,
 *       CopyLZFile, LZDone, GetExpandedNameA, GetExpandedNameW)
 *   - base/win32/lz32/winlza/lz_header.h, header.c:
 *       SZDD header signature ("SZDD\x88\xf0\x27\x33"), ALG_FIRST ('A'),
 *       HEADER_LEN (14), GetHdr, WriteHdr, IsCompressed, MakeHeader
 *   - base/win32/lz32/winlza/lzcommon.h, lzcommon.c:
 *       4096-byte ring buffer, binary search trees for LZSS matching
 *   - base/win32/lz32/winlza/lzexp.c:
 *       LZDecode (4096-byte ring-buffer LZSS decompression)
 *   - base/win32/lz32/winlza/lzcomp.c:
 *       LZEncode (4096-byte ring-buffer LZSS compression)
 *   - base/win32/lz32/winlza/utils.c:
 *       ExtractFileName, ExtractExtension, MakeExpandedName,
 *       ExtractFileNameW, ExtractExtensionW
 *
 * KWAJ signature ("KWAJ\x88\xf0\x27\xd1") header validation is included for
 * format detection and error reporting; unknown compression methods return
 * LZERROR_UNKNOWNALG (-8), and truncated headers return LZERROR_READ (-3).
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / NT base types ---- */

typedef int32_t       BOOL;
typedef uint8_t       BYTE;
typedef char          CHAR;
typedef uint16_t      WORD;
typedef uint16_t      WCHAR;
typedef int32_t       INT;
typedef int32_t       LONG;
typedef uint32_t      DWORD;
typedef char *        LPSTR;
typedef const char *  LPCSTR;
typedef WCHAR *       LPWSTR;
typedef const WCHAR * LPCWSTR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error return codes (public/sdk/inc/lzexpand.h) ---- */

#define LZERROR_BADINHANDLE   (-1)
#define LZERROR_BADOUTHANDLE  (-2)
#define LZERROR_READ          (-3)
#define LZERROR_WRITE         (-4)
#define LZERROR_GLOBALLOC     (-5)
#define LZERROR_GLOBLOCK      (-6)
#define LZERROR_BADVALUE      (-7)
#define LZERROR_UNKNOWNALG    (-8)

/* ---- Header constants (base/win32/lz32/winlza/lz_header.h) ---- */

#define COMP_SIG_LEN          8U
#define HEADER_LEN            14U
#define BYTE_MASK             0xFFU

#define ALG_FIRST             ((BYTE)'A')
#define ALG_LZ                ((BYTE)'B')
#define ALG_LZA               ((BYTE)'C')

#define LZ32_FMT_UNKNOWN      0
#define LZ32_FMT_SZDD         1
#define LZ32_FMT_KWAJ         2

#define KWAJ_METHOD_NONE      0U
#define KWAJ_METHOD_XOR       1U

static const BYTE g_szdd_sig[COMP_SIG_LEN] = {
    'S', 'Z', 'D', 'D', 0x88, 0xF0, 0x27, 0x33
};

static const BYTE g_kwaj_sig[COMP_SIG_LEN] = {
    'K', 'W', 'A', 'J', 0x88, 0xF0, 0x27, 0xD1
};

/* ---- LZSS constants (base/win32/lz32/winlza/lzcommon.h) ---- */

#define RING_BUF_LEN          4096
#define MAX_RING_BUF_LEN      4224
#define NIL                   RING_BUF_LEN
#define BUF_CLEAR_BYTE        ((BYTE)' ')
#define MAX_LITERAL_LEN       2
#define FIRST_MAX_MATCH_LEN   0x10

/* ---- Seek origins ---- */

#define LZ_SEEK_SET           0
#define LZ_SEEK_CUR           1
#define LZ_SEEK_END           2

/* ---- Static handle pool and scratch arena ---- */

#define LZ_MAX_HANDLES        16
#define LZ_SCRATCH_SIZE       (128U * 1024U)

typedef struct {
    BYTE  magic[COMP_SIG_LEN];
    BYTE  algorithm;
    BYTE  ext_char;
    WORD  kwaj_method;
    WORD  kwaj_data_offset;
    WORD  kwaj_flags;
    DWORD uncomp_size;
    DWORD comp_size;
    INT   format;
} LZ_HEADER;

typedef struct {
    BOOL        in_use;
    BOOL        is_writer;
    BOOL        is_lz;
    BOOL        is_compressed;
    INT         format;
    BYTE        algorithm;
    BYTE        ext_char;
    WORD        kwaj_method;
    WORD        kwaj_data_offset;
    DWORD       comp_size;
    DWORD       uncomp_size;

    const BYTE *src_buf;
    DWORD       src_len;
    DWORD       src_pos;

    BYTE       *dst_buf;
    DWORD       dst_cap;
    DWORD       dst_len;

    DWORD       out_pos;
    DWORD       flags;
    INT         ring_pos;
    INT         match_off;
    INT         match_rem;
    BOOL        eof;
    BYTE        ring_buf[MAX_RING_BUF_LEN];
} LZ_HANDLE;

static LZ_HANDLE g_handles[LZ_MAX_HANDLES];
static BOOL      g_pool_initialized = FALSE;

/* Static compressor state (matches winlza/lzcommon.c binary search trees). */
static BYTE g_comp_ring[RING_BUF_LEN + FIRST_MAX_MATCH_LEN];
static INT  g_left_child[RING_BUF_LEN + 1];
static INT  g_right_child[RING_BUF_LEN + 257];
static INT  g_parent[RING_BUF_LEN + 1];
static INT  g_cur_match;
static INT  g_cb_cur_match;

/* Static scratch arena for JS wasm callers. */
static BYTE g_scratch[LZ_SCRATCH_SIZE];

/* ---- Freestanding helpers ---- */

static void lz_zero(void *ptr, DWORD len) {
    BYTE *p = (BYTE *)ptr;
    DWORD i;
    for (i = 0; i < len; i++) {
        p[i] = 0;
    }
}

static void lz_memset(BYTE *dst, BYTE val, DWORD len) {
    DWORD i;
    for (i = 0; i < len; i++) {
        dst[i] = val;
    }
}

static void lz_memcpy(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

static BOOL lz_sig_eq(const BYTE *a, const BYTE *b, DWORD len) {
    DWORD i;
    for (i = 0; i < len; i++) {
        if (a[i] != b[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

static BOOL lz_is_ascii_lower(BYTE c) {
    return (c >= (BYTE)'a' && c <= (BYTE)'z') ? TRUE : FALSE;
}

static BOOL lz_is_ascii_upper(BYTE c) {
    return (c >= (BYTE)'A' && c <= (BYTE)'Z') ? TRUE : FALSE;
}

static BOOL lz_is_ascii_letter(BYTE c) {
    return (lz_is_ascii_lower(c) || lz_is_ascii_upper(c)) ? TRUE : FALSE;
}

static BYTE lz_to_lower(BYTE c) {
    return lz_is_ascii_upper(c) ? (BYTE)(c + 32) : c;
}

static BYTE lz_to_upper(BYTE c) {
    return lz_is_ascii_lower(c) ? (BYTE)(c - 32) : c;
}

static DWORD lz_read_u16_le(const BYTE *p) {
    return (DWORD)p[0] | ((DWORD)p[1] << 8);
}

static DWORD lz_read_u32_le(const BYTE *p) {
    return (DWORD)p[0]
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

static void lz_write_u32_le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & BYTE_MASK);
    p[1] = (BYTE)((v >> 8) & BYTE_MASK);
    p[2] = (BYTE)((v >> 16) & BYTE_MASK);
    p[3] = (BYTE)((v >> 24) & BYTE_MASK);
}

static void ensure_pool_init(void) {
    if (!g_pool_initialized) {
        lz_zero(g_handles, (DWORD)sizeof(g_handles));
        g_pool_initialized = TRUE;
    }
}

static LZ_HANDLE *get_handle(INT hf) {
    INT idx;
    ensure_pool_init();
    idx = hf - 1;
    if (idx < 0 || idx >= LZ_MAX_HANDLES) {
        return NULL;
    }
    if (!g_handles[idx].in_use) {
        return NULL;
    }
    return &g_handles[idx];
}

static INT alloc_handle_slot(void) {
    INT i;
    ensure_pool_init();
    for (i = 0; i < LZ_MAX_HANDLES; i++) {
        if (!g_handles[i].in_use) {
            lz_zero(&g_handles[i], (DWORD)sizeof(LZ_HANDLE));
            g_handles[i].in_use = TRUE;
            return i + 1;
        }
    }
    return LZERROR_GLOBALLOC;
}

/* ---- Header parsing & validation ---- */

static INT parse_header_internal(const BYTE *buf, DWORD len, LZ_HEADER *hdr) {
    DWORD i;
    lz_zero(hdr, (DWORD)sizeof(LZ_HEADER));
    hdr->comp_size = len;
    hdr->format = LZ32_FMT_UNKNOWN;

    if (!buf) {
        return LZERROR_BADVALUE;
    }
    if (len < HEADER_LEN) {
        /* If it starts with a partial SZDD or KWAJ magic, flag corrupt header. */
        if (len >= 4U && (lz_sig_eq(buf, g_szdd_sig, 4U) || lz_sig_eq(buf, g_kwaj_sig, 4U))) {
            return LZERROR_READ;
        }
        return LZERROR_READ;
    }

    for (i = 0; i < COMP_SIG_LEN; i++) {
        hdr->magic[i] = buf[i];
    }

    if (lz_sig_eq(buf, g_szdd_sig, COMP_SIG_LEN)) {
        hdr->format = LZ32_FMT_SZDD;
        hdr->algorithm = buf[8];
        hdr->ext_char = buf[9];
        hdr->uncomp_size = lz_read_u32_le(&buf[10]);
        return TRUE;
    }

    if (lz_sig_eq(buf, g_kwaj_sig, COMP_SIG_LEN)) {
        WORD method = (WORD)lz_read_u16_le(&buf[8]);
        WORD data_off = (WORD)lz_read_u16_le(&buf[10]);
        WORD flags = (WORD)lz_read_u16_le(&buf[12]);

        hdr->format = LZ32_FMT_KWAJ;
        hdr->kwaj_method = method;
        hdr->kwaj_data_offset = data_off;
        hdr->kwaj_flags = flags;
        if (data_off < HEADER_LEN || (DWORD)data_off > len) {
            return LZERROR_READ;
        }
        hdr->uncomp_size = len - (DWORD)data_off;
        return TRUE;
    }

    return FALSE;
}

/* ---- LZSS decoder state reset (matches winlza/lzexp.c) ---- */

static void reset_decoder(LZ_HANDLE *h) {
    INT init_len = RING_BUF_LEN - FIRST_MAX_MATCH_LEN;
    lz_memset(h->ring_buf, BUF_CLEAR_BYTE, (DWORD)init_len);
    h->ring_pos = init_len;
    h->flags = 0U;
    h->src_pos = HEADER_LEN;
    h->out_pos = 0U;
    h->match_off = 0;
    h->match_rem = 0;
    h->eof = FALSE;
}

static INT decode_step_read(LZ_HANDLE *h, BYTE *dst, INT cb_read) {
    INT written = 0;
    BYTE byte1, byte2;

    if (cb_read < 0) {
        return LZERROR_BADVALUE;
    }
    if (cb_read == 0) {
        return 0;
    }

    while (written < cb_read) {
        if (h->format == LZ32_FMT_SZDD && h->out_pos >= h->uncomp_size) {
            h->eof = TRUE;
            break;
        }

        if (h->match_rem > 0) {
            byte1 = h->ring_buf[h->match_off & (RING_BUF_LEN - 1)];
            h->match_off = (h->match_off + 1) & (RING_BUF_LEN - 1);
            h->match_rem--;
            dst[written++] = byte1;
            h->out_pos++;
            h->ring_buf[h->ring_pos++] = byte1;
            h->ring_pos &= (RING_BUF_LEN - 1);
            continue;
        }

        if (h->eof) {
            break;
        }

        if (h->src_pos >= h->src_len) {
            h->eof = TRUE;
            break;
        }

        byte1 = h->src_buf[h->src_pos++];

        if (((h->flags >>= 1) & 0x100U) == 0U) {
            h->flags = ((DWORD)byte1) | 0xFF00U;
            if (h->src_pos >= h->src_len) {
                return LZERROR_READ;
            }
            byte1 = h->src_buf[h->src_pos++];
        }

        if (h->flags & 1U) {
            dst[written++] = byte1;
            h->out_pos++;
            h->ring_buf[h->ring_pos++] = byte1;
            h->ring_pos &= (RING_BUF_LEN - 1);
        } else {
            if (h->src_pos >= h->src_len) {
                return LZERROR_READ;
            }
            byte2 = h->src_buf[h->src_pos++];
            h->match_off = (((INT)byte2 & 0xF0) << 4) | (INT)byte1;
            h->match_rem = ((INT)byte2 & 0x0F) + MAX_LITERAL_LEN + 1;
        }
    }

    return written;
}

static INT decode_discard(LZ_HANDLE *h, DWORD count) {
    BYTE sink[256];
    DWORD remaining = count;
    while (remaining > 0U) {
        INT chunk = (remaining > (DWORD)sizeof(sink)) ? (INT)sizeof(sink) : (INT)remaining;
        INT n = decode_step_read(h, sink, chunk);
        if (n < 0) {
            return n;
        }
        if (n == 0) {
            break;
        }
        remaining -= (DWORD)n;
    }
    return TRUE;
}

/* ---- LZSS binary search tree encoder (winlza/lzcommon.c + lzcomp.c) ---- */

static void lz_init_tree(void) {
    INT i;
    for (i = RING_BUF_LEN + 1; i <= RING_BUF_LEN + 256; i++) {
        g_right_child[i] = NIL;
    }
    for (i = 0; i < RING_BUF_LEN; i++) {
        g_parent[i] = NIL;
    }
}

static void lz_insert_node(INT node_to_insert) {
    INT i, p, cmp;
    BYTE *key = &g_comp_ring[node_to_insert];

    cmp = 1;
    p = RING_BUF_LEN + 1 + (INT)key[0];
    g_right_child[node_to_insert] = NIL;
    g_left_child[node_to_insert] = NIL;
    g_cb_cur_match = 0;

    for (;;) {
        if (cmp >= 0) {
            if (g_right_child[p] != NIL) {
                p = g_right_child[p];
            } else {
                g_right_child[p] = node_to_insert;
                g_parent[node_to_insert] = p;
                return;
            }
        } else {
            if (g_left_child[p] != NIL) {
                p = g_left_child[p];
            } else {
                g_left_child[p] = node_to_insert;
                g_parent[node_to_insert] = p;
                return;
            }
        }

        for (i = 1; i < FIRST_MAX_MATCH_LEN; i++) {
            cmp = (INT)key[i] - (INT)g_comp_ring[p + i];
            if (cmp != 0) {
                break;
            }
        }

        if (i > g_cb_cur_match) {
            g_cur_match = p;
            g_cb_cur_match = i;
            if (i >= FIRST_MAX_MATCH_LEN) {
                break;
            }
        }
    }

    g_parent[node_to_insert] = g_parent[p];
    g_left_child[node_to_insert] = g_left_child[p];
    g_right_child[node_to_insert] = g_right_child[p];
    g_parent[g_left_child[p]] = node_to_insert;
    g_parent[g_right_child[p]] = node_to_insert;

    if (g_right_child[g_parent[p]] == p) {
        g_right_child[g_parent[p]] = node_to_insert;
    } else {
        g_left_child[g_parent[p]] = node_to_insert;
    }
    g_parent[p] = NIL;
}

static void lz_delete_node(INT node_to_delete) {
    INT q;
    if (g_parent[node_to_delete] == NIL) {
        return;
    }

    if (g_right_child[node_to_delete] == NIL) {
        q = g_left_child[node_to_delete];
    } else if (g_left_child[node_to_delete] == NIL) {
        q = g_right_child[node_to_delete];
    } else {
        q = g_left_child[node_to_delete];
        if (g_right_child[q] != NIL) {
            do {
                q = g_right_child[q];
            } while (g_right_child[q] != NIL);
            g_right_child[g_parent[q]] = g_left_child[q];
            g_parent[g_left_child[q]] = g_parent[q];
            g_left_child[q] = g_left_child[node_to_delete];
            g_parent[g_left_child[node_to_delete]] = q;
        }
        g_right_child[q] = g_right_child[node_to_delete];
        g_parent[g_right_child[node_to_delete]] = q;
    }

    g_parent[q] = g_parent[node_to_delete];
    if (g_right_child[g_parent[node_to_delete]] == node_to_delete) {
        g_right_child[g_parent[node_to_delete]] = q;
    } else {
        g_left_child[g_parent[node_to_delete]] = q;
    }
    g_parent[node_to_delete] = NIL;
}

/* ---- Filename helpers (base/win32/lz32/winlza/utils.c) ---- */

static LPSTR extract_file_name_a(LPSTR path) {
    LPSTR last = path;
    LPSTR p = path;
    while (*p != '\0') {
        if (*p == '\\' || *p == '/' || *p == ':') {
            last = p + 1;
        }
        p++;
    }
    return last;
}

static LPSTR extract_extension_a(LPSTR path) {
    LPSTR p = extract_file_name_a(path);
    while (*p != '\0' && *p != '.') {
        p++;
    }
    return (*p == '.') ? (p + 1) : NULL;
}

static LPWSTR extract_file_name_w(LPWSTR path) {
    LPWSTR last = path;
    LPWSTR p = path;
    while (*p != 0) {
        if (*p == (WCHAR)'\\' || *p == (WCHAR)'/' || *p == (WCHAR)':') {
            last = p + 1;
        }
        p++;
    }
    return last;
}

static LPWSTR extract_extension_w(LPWSTR path) {
    LPWSTR p = extract_file_name_w(path);
    while (*p != 0 && *p != (WCHAR)'.') {
        p++;
    }
    return (*p == (WCHAR)'.') ? (p + 1) : NULL;
}

static void make_expanded_name_a(LPSTR filename, BYTE ext_char) {
    LPSTR ext = extract_extension_a(filename);
    if (!ext) {
        return;
    }

    if (lz_is_ascii_letter(ext_char)) {
        LPSTR p = filename;
        while (*p != '\0') {
            if (lz_is_ascii_letter((BYTE)*p)) {
                break;
            }
            p++;
        }
        if (lz_is_ascii_lower((BYTE)*p)) {
            ext_char = lz_to_lower(ext_char);
        } else if (lz_is_ascii_upper((BYTE)*p)) {
            ext_char = lz_to_upper(ext_char);
        }
    }

    if (*ext != '\0') {
        LPSTR p = ext;
        LPSTR prev = ext;
        while (*p != '\0') {
            prev = p;
            p++;
        }
        if (*prev == '_') {
            *prev = (CHAR)ext_char;
        }
    }

    if (*ext == '\0' && *(ext - 1) == '.') {
        *(ext - 1) = '\0';
    }
}

static void make_expanded_name_w(LPWSTR filename, BYTE ext_char) {
    LPWSTR ext = extract_extension_w(filename);
    if (!ext) {
        return;
    }

    if (lz_is_ascii_letter(ext_char)) {
        LPWSTR p = filename;
        while (*p != 0) {
            if (*p < 0x80U && lz_is_ascii_letter((BYTE)*p)) {
                break;
            }
            p++;
        }
        if (*p < 0x80U && lz_is_ascii_lower((BYTE)*p)) {
            ext_char = lz_to_lower(ext_char);
        } else if (*p < 0x80U && lz_is_ascii_upper((BYTE)*p)) {
            ext_char = lz_to_upper(ext_char);
        }
    }

    if (*ext != 0) {
        LPWSTR p = ext;
        LPWSTR prev = ext;
        while (*p != 0) {
            prev = p;
            p++;
        }
        if (*prev == (WCHAR)'_') {
            *prev = (WCHAR)ext_char;
        }
    }

    if (*ext == 0 && *(ext - 1) == (WCHAR)'.') {
        *(ext - 1) = 0;
    }
}

/* ============================================================================
 * Public NT 5.1 LZ32 API exports
 * ============================================================================ */

WASM_EXPORT INT LZStart(void) {
    ensure_pool_init();
    return TRUE;
}

WASM_EXPORT void LZDone(void) {
    lz_zero(g_handles, (DWORD)sizeof(g_handles));
    g_pool_initialized = TRUE;
}

WASM_EXPORT void LZClose(INT hf) {
    LZ_HANDLE *h = get_handle(hf);
    if (!h) {
        return;
    }
    lz_zero(h, (DWORD)sizeof(LZ_HANDLE));
}

WASM_EXPORT INT LZInit(INT hfSource) {
    LZ_HANDLE *h = get_handle(hfSource);
    LZ_HEADER hdr;
    INT rc;

    if (!h || h->is_writer || !h->src_buf) {
        return LZERROR_BADINHANDLE;
    }

    rc = parse_header_internal(h->src_buf, h->src_len, &hdr);
    if (rc == LZERROR_READ && h->src_len >= 4U &&
        (lz_sig_eq(h->src_buf, g_szdd_sig, 4U) || lz_sig_eq(h->src_buf, g_kwaj_sig, 4U))) {
        return LZERROR_READ;
    }

    if (rc == TRUE && hdr.format == LZ32_FMT_SZDD) {
        if (hdr.algorithm != ALG_FIRST) {
            return LZERROR_UNKNOWNALG;
        }
        h->is_lz = TRUE;
        h->is_compressed = TRUE;
        h->format = LZ32_FMT_SZDD;
        h->algorithm = hdr.algorithm;
        h->ext_char = hdr.ext_char;
        h->comp_size = hdr.comp_size;
        h->uncomp_size = hdr.uncomp_size;
        reset_decoder(h);
        return hfSource;
    }

    if (rc == TRUE && hdr.format == LZ32_FMT_KWAJ) {
        if (hdr.kwaj_method == KWAJ_METHOD_NONE || hdr.kwaj_method == KWAJ_METHOD_XOR) {
            h->is_lz = TRUE;
            h->is_compressed = TRUE;
            h->format = LZ32_FMT_KWAJ;
            h->kwaj_method = hdr.kwaj_method;
            h->kwaj_data_offset = hdr.kwaj_data_offset;
            h->comp_size = hdr.comp_size;
            h->uncomp_size = hdr.uncomp_size;
            h->src_pos = hdr.kwaj_data_offset;
            h->out_pos = 0U;
            h->eof = FALSE;
            return hfSource;
        }
        return LZERROR_UNKNOWNALG;
    }

    /* Uncompressed raw input. */
    h->is_lz = TRUE;
    h->is_compressed = FALSE;
    h->format = LZ32_FMT_UNKNOWN;
    h->comp_size = h->src_len;
    h->uncomp_size = h->src_len;
    h->src_pos = 0U;
    h->out_pos = 0U;
    h->eof = FALSE;
    return hfSource;
}

WASM_EXPORT INT LZRead(INT hfSource, LPSTR lpvBuf, INT cbRead) {
    LZ_HANDLE *h = get_handle(hfSource);
    BYTE *dst = (BYTE *)lpvBuf;
    INT i;

    if (!h || h->is_writer || !h->src_buf) {
        return LZERROR_BADINHANDLE;
    }
    if (!dst || cbRead < 0) {
        return LZERROR_BADVALUE;
    }
    if (cbRead == 0) {
        return 0;
    }

    if (!h->is_compressed) {
        DWORD avail = (h->src_pos < h->src_len) ? (h->src_len - h->src_pos) : 0U;
        DWORD n = ((DWORD)cbRead < avail) ? (DWORD)cbRead : avail;
        if (n > 0U) {
            lz_memcpy(dst, h->src_buf + h->src_pos, n);
            h->src_pos += n;
            h->out_pos += n;
        } else {
            h->eof = TRUE;
        }
        return (INT)n;
    }

    if (h->format == LZ32_FMT_KWAJ) {
        DWORD avail = (h->src_pos < h->src_len) ? (h->src_len - h->src_pos) : 0U;
        DWORD n = ((DWORD)cbRead < avail) ? (DWORD)cbRead : avail;
        for (i = 0; i < (INT)n; i++) {
            BYTE b = h->src_buf[h->src_pos + (DWORD)i];
            if (h->kwaj_method == KWAJ_METHOD_XOR) {
                b ^= 0xFFU;
            }
            dst[i] = b;
        }
        h->src_pos += n;
        h->out_pos += n;
        if (h->src_pos >= h->src_len) {
            h->eof = TRUE;
        }
        return (INT)n;
    }

    return decode_step_read(h, dst, cbRead);
}

WASM_EXPORT LONG LZSeek(INT hfSource, LONG lOffset, INT iOrigin) {
    LZ_HANDLE *h = get_handle(hfSource);
    LONG base;
    LONG target;

    if (!h || h->is_writer || !h->src_buf) {
        return LZERROR_BADINHANDLE;
    }

    if (iOrigin == LZ_SEEK_SET) {
        base = 0;
    } else if (iOrigin == LZ_SEEK_CUR) {
        base = (LONG)h->out_pos;
    } else if (iOrigin == LZ_SEEK_END) {
        base = (LONG)h->uncomp_size;
    } else {
        return LZERROR_BADVALUE;
    }

    target = base + lOffset;
    if (target < 0) {
        return LZERROR_BADVALUE;
    }

    if (!h->is_compressed) {
        if ((DWORD)target > h->src_len) {
            target = (LONG)h->src_len;
        }
        h->src_pos = (DWORD)target;
        h->out_pos = (DWORD)target;
        h->eof = (h->src_pos >= h->src_len) ? TRUE : FALSE;
        return target;
    }

    if (h->format == LZ32_FMT_KWAJ) {
        if ((DWORD)target > h->uncomp_size) {
            target = (LONG)h->uncomp_size;
        }
        h->src_pos = (DWORD)h->kwaj_data_offset + (DWORD)target;
        h->out_pos = (DWORD)target;
        h->eof = (h->src_pos >= h->src_len) ? TRUE : FALSE;
        return target;
    }

    if ((DWORD)target == h->out_pos) {
        return target;
    }

    if ((DWORD)target < h->out_pos) {
        reset_decoder(h);
    }

    if ((DWORD)target > h->out_pos) {
        INT rc = decode_discard(h, (DWORD)target - h->out_pos);
        if (rc < 0) {
            return rc;
        }
    }

    return (LONG)h->out_pos;
}

WASM_EXPORT LONG LZCopy(INT hfSource, INT hfDest) {
    LZ_HANDLE *src = get_handle(hfSource);
    LZ_HANDLE *dst = get_handle(hfDest);
    INT rc;
    BYTE chunk[512];
    DWORD total = 0U;

    if (!src || src->is_writer || !src->src_buf) {
        return LZERROR_BADINHANDLE;
    }
    if (!dst || !dst->is_writer || !dst->dst_buf) {
        return LZERROR_BADOUTHANDLE;
    }

    if (!src->is_lz) {
        rc = LZInit(hfSource);
        if (rc < 0) {
            return rc;
        }
    } else if (LZSeek(hfSource, 0, LZ_SEEK_SET) < 0) {
        return LZERROR_BADINHANDLE;
    }

    dst->dst_len = 0U;

    for (;;) {
        INT n = LZRead(hfSource, (LPSTR)chunk, (INT)sizeof(chunk));
        if (n < 0) {
            return n;
        }
        if (n == 0) {
            break;
        }
        if (dst->dst_len + (DWORD)n > dst->dst_cap) {
            return LZERROR_WRITE;
        }
        lz_memcpy(dst->dst_buf + dst->dst_len, chunk, (DWORD)n);
        dst->dst_len += (DWORD)n;
        total += (DWORD)n;
    }

    if (src->is_compressed && src->format == LZ32_FMT_SZDD && total != src->uncomp_size) {
        return LZERROR_READ;
    }

    return (LONG)total;
}

WASM_EXPORT LONG CopyLZFile(INT hfSource, INT hfDest) {
    return LZCopy(hfSource, hfDest);
}

WASM_EXPORT INT GetExpandedNameA(LPSTR lpszSource, LPSTR lpszBuffer) {
    LPSTR s = lpszSource;
    LPSTR d = lpszBuffer;
    if (!lpszSource || !lpszBuffer) {
        return LZERROR_BADVALUE;
    }
    while (*s != '\0') {
        *d++ = *s++;
    }
    *d = '\0';
    make_expanded_name_a(lpszBuffer, 0U);
    return 1;
}

WASM_EXPORT INT GetExpandedNameW(LPWSTR lpszSource, LPWSTR lpszBuffer) {
    LPWSTR s = lpszSource;
    LPWSTR d = lpszBuffer;
    if (!lpszSource || !lpszBuffer) {
        return LZERROR_BADVALUE;
    }
    while (*s != 0) {
        *d++ = *s++;
    }
    *d = 0;
    make_expanded_name_w(lpszBuffer, 0U);
    return 1;
}

/* ============================================================================
 * Standalone memory-handle, header-validation, and SZDD round-trip helpers
 * ============================================================================ */

WASM_EXPORT DWORD LZ32_GetScratchPtr(void) {
    return (DWORD)(uintptr_t)g_scratch;
}

WASM_EXPORT DWORD LZ32_GetScratchSize(void) {
    return (DWORD)sizeof(g_scratch);
}

WASM_EXPORT INT LZ32_OpenMemReader(const BYTE *buf, DWORD len) {
    INT hf;
    LZ_HANDLE *h;
    if (!buf) {
        return LZERROR_BADVALUE;
    }
    hf = alloc_handle_slot();
    if (hf < 0) {
        return hf;
    }
    h = &g_handles[hf - 1];
    h->is_writer = FALSE;
    h->src_buf = buf;
    h->src_len = len;
    h->uncomp_size = len;
    h->comp_size = len;
    return hf;
}

WASM_EXPORT INT LZ32_OpenMemWriter(BYTE *buf, DWORD cap) {
    INT hf;
    LZ_HANDLE *h;
    if (!buf) {
        return LZERROR_BADVALUE;
    }
    hf = alloc_handle_slot();
    if (hf < 0) {
        return hf;
    }
    h = &g_handles[hf - 1];
    h->is_writer = TRUE;
    h->dst_buf = buf;
    h->dst_cap = cap;
    h->dst_len = 0U;
    return hf;
}

WASM_EXPORT INT LZ32_GetHandleBytesWritten(INT hf) {
    LZ_HANDLE *h = get_handle(hf);
    if (!h || !h->is_writer) {
        return LZERROR_BADOUTHANDLE;
    }
    return (INT)h->dst_len;
}

WASM_EXPORT INT LZ32_GetHandleSize(INT hf) {
    LZ_HANDLE *h = get_handle(hf);
    if (!h || h->is_writer) {
        return LZERROR_BADINHANDLE;
    }
    return (INT)h->uncomp_size;
}

WASM_EXPORT INT LZ32_GetExpandedNameWithExtA(LPSTR lpszSource, LPSTR lpszBuffer, BYTE ext_char) {
    LPSTR s = lpszSource;
    LPSTR d = lpszBuffer;
    if (!lpszSource || !lpszBuffer) {
        return LZERROR_BADVALUE;
    }
    while (*s != '\0') {
        *d++ = *s++;
    }
    *d = '\0';
    make_expanded_name_a(lpszBuffer, ext_char);
    return 1;
}

WASM_EXPORT INT LZ32_GetExpandedNameWithExtW(LPWSTR lpszSource, LPWSTR lpszBuffer, BYTE ext_char) {
    LPWSTR s = lpszSource;
    LPWSTR d = lpszBuffer;
    if (!lpszSource || !lpszBuffer) {
        return LZERROR_BADVALUE;
    }
    while (*s != 0) {
        *d++ = *s++;
    }
    *d = 0;
    make_expanded_name_w(lpszBuffer, ext_char);
    return 1;
}

WASM_EXPORT INT LZ32_GetExpandedNameFromBufferA(const BYTE *src, DWORD src_len,
                                                LPSTR lpszSource, LPSTR lpszBuffer) {
    LZ_HEADER hdr;
    BYTE ext_char = 0U;
    if (parse_header_internal(src, src_len, &hdr) == TRUE && hdr.format == LZ32_FMT_SZDD) {
        ext_char = hdr.ext_char;
    }
    return LZ32_GetExpandedNameWithExtA(lpszSource, lpszBuffer, ext_char);
}

WASM_EXPORT INT LZ32_GetExpandedNameFromBufferW(const BYTE *src, DWORD src_len,
                                                LPWSTR lpszSource, LPWSTR lpszBuffer) {
    LZ_HEADER hdr;
    BYTE ext_char = 0U;
    if (parse_header_internal(src, src_len, &hdr) == TRUE && hdr.format == LZ32_FMT_SZDD) {
        ext_char = hdr.ext_char;
    }
    return LZ32_GetExpandedNameWithExtW(lpszSource, lpszBuffer, ext_char);
}

/*
 * Validates an SZDD or KWAJ header.
 * Returns:
 *   LZ32_FMT_SZDD (1) for valid SZDD header
 *   LZ32_FMT_KWAJ (2) for valid KWAJ header
 *   0 for non-compressed data
 *   LZERROR_* (< 0) on error / truncated header
 * If out_uncomp_size != NULL, stores uncompressed size (SZDD) or payload size (KWAJ).
 * If out_alg_or_method != NULL, stores algorithm byte (SZDD) or method word (KWAJ).
 * If out_ext_char != NULL, stores extension character (SZDD) or 0.
 */
WASM_EXPORT INT LZ32_ValidateHeader(const BYTE *buf, DWORD len,
                                    DWORD *out_uncomp_size,
                                    DWORD *out_alg_or_method,
                                    DWORD *out_ext_char) {
    LZ_HEADER hdr;
    INT rc = parse_header_internal(buf, len, &hdr);
    if (rc < 0) {
        return rc;
    }
    if (rc == FALSE) {
        return LZ32_FMT_UNKNOWN;
    }
    if (out_uncomp_size) {
        *out_uncomp_size = hdr.uncomp_size;
    }
    if (out_alg_or_method) {
        *out_alg_or_method = (hdr.format == LZ32_FMT_SZDD)
            ? (DWORD)hdr.algorithm
            : (DWORD)hdr.kwaj_method;
    }
    if (out_ext_char) {
        *out_ext_char = (hdr.format == LZ32_FMT_SZDD) ? (DWORD)hdr.ext_char : 0U;
    }
    return hdr.format;
}

WASM_EXPORT INT LZ32_DecompressBuffer(const BYTE *src, DWORD src_len,
                                      BYTE *dst, DWORD dst_cap) {
    INT h_in, h_out, h_lz;
    LONG copied;

    if (!src || !dst) {
        return LZERROR_BADVALUE;
    }
    h_in = LZ32_OpenMemReader(src, src_len);
    if (h_in < 0) {
        return h_in;
    }
    h_lz = LZInit(h_in);
    if (h_lz < 0) {
        LZClose(h_in);
        return h_lz;
    }
    h_out = LZ32_OpenMemWriter(dst, dst_cap);
    if (h_out < 0) {
        LZClose(h_in);
        return h_out;
    }
    copied = LZCopy(h_lz, h_out);
    LZClose(h_out);
    LZClose(h_in);
    return (INT)copied;
}

WASM_EXPORT INT LZ32_CompressBuffer(const BYTE *src, DWORD src_len,
                                    BYTE *dst, DWORD dst_cap, BYTE ext_char) {
    DWORD out_pos = 0U;
    DWORD in_pos = 0U;
    INT i, len, cur_char, cur_string, code_buf_idx, last_match;
    BYTE byte, mask;
    BYTE code_buf[1 + 8 * MAX_LITERAL_LEN];

    if (!src || !dst) {
        return LZERROR_BADVALUE;
    }
    if (dst_cap < HEADER_LEN) {
        return LZERROR_WRITE;
    }

    /* Write exact NT 5.1 14-byte SZDD header. */
    lz_memcpy(dst, g_szdd_sig, COMP_SIG_LEN);
    dst[8] = ALG_FIRST;
    dst[9] = ext_char;
    lz_write_u32_le(&dst[10], src_len);
    out_pos = HEADER_LEN;

    if (src_len == 0U) {
        return (INT)out_pos;
    }

    lz_init_tree();

    code_buf[0] = 0U;
    mask = 1U;
    code_buf_idx = 1;

    cur_string = 0;
    cur_char = RING_BUF_LEN - FIRST_MAX_MATCH_LEN;

    lz_memset(g_comp_ring, BUF_CLEAR_BYTE, (DWORD)cur_char);

    for (len = 0; len < FIRST_MAX_MATCH_LEN && in_pos < src_len; len++) {
        g_comp_ring[cur_char + len] = src[in_pos++];
    }

    for (i = 1; i <= FIRST_MAX_MATCH_LEN; i++) {
        lz_insert_node(cur_char - i);
    }
    lz_insert_node(cur_char);

    do {
        if (g_cb_cur_match > len) {
            g_cb_cur_match = len;
        }

        if (g_cb_cur_match <= MAX_LITERAL_LEN) {
            g_cb_cur_match = 1;
            code_buf[0] |= mask;
            code_buf[code_buf_idx++] = g_comp_ring[cur_char];
        } else {
            code_buf[code_buf_idx++] = (BYTE)(g_cur_match & BYTE_MASK);
            code_buf[code_buf_idx++] = (BYTE)(((g_cur_match >> 4) & 0xF0) |
                                              (g_cb_cur_match - (MAX_LITERAL_LEN + 1)));
        }

        mask = (BYTE)(mask << 1);
        if (mask == 0U) {
            if (out_pos + (DWORD)code_buf_idx > dst_cap) {
                return LZERROR_WRITE;
            }
            lz_memcpy(dst + out_pos, code_buf, (DWORD)code_buf_idx);
            out_pos += (DWORD)code_buf_idx;
            code_buf[0] = 0U;
            mask = 1U;
            code_buf_idx = 1;
        }

        last_match = g_cb_cur_match;

        for (i = 0; i < last_match && in_pos < src_len; i++) {
            byte = src[in_pos++];
            lz_delete_node(cur_string);
            g_comp_ring[cur_string] = byte;
            if (cur_string < FIRST_MAX_MATCH_LEN - 1) {
                g_comp_ring[cur_string + RING_BUF_LEN] = byte;
            }
            cur_string = (cur_string + 1) & (RING_BUF_LEN - 1);
            cur_char = (cur_char + 1) & (RING_BUF_LEN - 1);
            lz_insert_node(cur_char);
        }

        while (i++ < last_match) {
            lz_delete_node(cur_string);
            cur_string = (cur_string + 1) & (RING_BUF_LEN - 1);
            cur_char = (cur_char + 1) & (RING_BUF_LEN - 1);
            if (--len) {
                lz_insert_node(cur_char);
            }
        }
    } while (len > 0);

    if (code_buf_idx > 1) {
        if (out_pos + (DWORD)code_buf_idx > dst_cap) {
            return LZERROR_WRITE;
        }
        lz_memcpy(dst + out_pos, code_buf, (DWORD)code_buf_idx);
        out_pos += (DWORD)code_buf_idx;
    }

    return (INT)out_pos;
}
