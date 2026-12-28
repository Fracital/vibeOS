/*
 * NT 5.1 (Windows XP SP1) WOW16 SHELL.DLL helper core
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/wow16/shell/dragdrop.c:
 *       DragQueryPoint (returns !fNC), DragFinish (GlobalFree), double-NUL
 *       terminated fully qualified file list after drop header.
 *   - base/mvdm/wow16/shell/shell.def:
 *       Ordinals @1..@7 (REGOPENKEY, REGCREATEKEY, REGCLOSEKEY, REGDELETEKEY,
 *       REGSETVALUE, REGQUERYVALUE, REGENUMKEY), @9 DRAGACCEPTFILES,
 *       @11 DRAGQUERYFILE, @12 DRAGFINISH, @13 DRAGQUERYPOINT,
 *       @20 SHELLEXECUTE, @21 FINDEXECUTABLE, @34 EXTRACTICON.
 *   - base/mvdm/wow16/inc/shellapi.h:
 *       ERROR_SUCCESS (0) .. ERROR_ACCESS_DENIED (8), REG_SZ (1),
 *       HKEY_CLASSES_ROOT (0x80000000), DROPFILESTRUCT (8 bytes: WORD pFiles,
 *       POINT pt {int16 x, int16 y}, BOOL fNC), SE_ERR_SHARE (26) ..
 *       SE_ERR_NOASSOC (31).
 *   - base/mvdm/wow32/wshell.c:
 *       DROPFILESTRUCT16 <-> DROPFILESTRUCT (20 bytes: DWORD pFiles,
 *       LONG pt.x, LONG pt.y, BOOL fNC, BOOL fWide) conversion, recursive
 *       WOWRegDeleteKey behavior, WS32DragQueryFile, WS32ShellExecute.
 *   - public/sdk/inc/shellapi.h:
 *       SE_ERR_FNF (2), SE_ERR_PNF (3), SE_ERR_ACCESSDENIED (5),
 *       SE_ERR_OOM (8), SE_ERR_SHARE (26), SE_ERR_ASSOCINCOMPLETE (27),
 *       SE_ERR_DDETIMEOUT (28), SE_ERR_DDEFAIL (29), SE_ERR_DDEBUSY (30),
 *       SE_ERR_NOASSOC (31), SE_ERR_DLLNOTFOUND (32).
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy/memset/__multi3).
 *   - Static byte loops and static pools (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Memory and little-endian helpers ---- */

static void mem_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t read_le16(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8);
}

static uint32_t read_le32(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void write_le16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t str_len_bounded(const uint8_t *s, uint32_t max_len) {
    uint32_t i = 0u;
    if (!s) {
        return 0u;
    }
    while (i < max_len && s[i] != 0u) {
        i++;
    }
    return i;
}

static uint32_t str_eq_ci(const uint8_t *a, uint32_t alen,
                          const uint8_t *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0u; i < alen; i++) {
        if (ascii_lower(a[i]) != ascii_lower(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t str_copy_bounded(uint8_t *dst, uint32_t dst_cap,
                                 const uint8_t *src, uint32_t src_len) {
    uint32_t n;
    uint32_t i;
    if (!dst || dst_cap == 0u) {
        return 0u;
    }
    n = src_len;
    if (n >= dst_cap) {
        n = dst_cap - 1u;
    }
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
    dst[n] = 0u;
    return n;
}

/* ---- Static scratch buffer for JS linear-memory interop ---- */

#define WOW16SHELL_SCRATCH_SIZE 4096u
static uint8_t g_scratch[WOW16SHELL_SCRATCH_SIZE];

WASM_EXPORT uint32_t wow16shell_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t wow16shell_get_scratch_size(void) {
    return WOW16SHELL_SCRATCH_SIZE;
}

/* ============================================================================
 * 1. DROPFILES (20B) / DROPFILESTRUCT16 (8B) and DragQueryFile / DragQueryPoint
 *    Source: base/mvdm/wow16/shell/dragdrop.c,
 *            base/mvdm/wow16/inc/shellapi.h,
 *            base/mvdm/wow32/wshell.c
 * ============================================================================ */

#define DROPFILES_HDR_SIZE     20u
#define DROPFILESTRUCT16_SIZE   8u
#define DRAGQUERY_COUNT        0xFFFFFFFFu

/*
 * Encode a 20-byte DROPFILES header (pFiles, pt.x, pt.y, fNC, fWide).
 * x_bits and y_bits carry signed 32-bit coordinates in two's complement.
 * Returns DROPFILES_HDR_SIZE (20) on success, 0 if buffer is too small.
 */
WASM_EXPORT uint32_t wow16shell_dropfiles_encode(
    uint32_t buf_ptr,
    uint32_t buf_cap,
    uint32_t pfiles_offset,
    uint32_t x_bits,
    uint32_t y_bits,
    uint32_t fnc,
    uint32_t fwide) {
    uint8_t *buf = (uint8_t *)(uintptr_t)buf_ptr;
    if (!buf || buf_cap < DROPFILES_HDR_SIZE) {
        return 0u;
    }
    write_le32(buf + 0u, pfiles_offset);
    write_le32(buf + 4u, x_bits);
    write_le32(buf + 8u, y_bits);
    write_le32(buf + 12u, fnc ? 1u : 0u);
    write_le32(buf + 16u, fwide ? 1u : 0u);
    return DROPFILES_HDR_SIZE;
}

/*
 * Decode a 20-byte DROPFILES header into five uint32_t output slots:
 *   out[0] = pFiles offset
 *   out[1] = pt.x (int32 bit pattern)
 *   out[2] = pt.y (int32 bit pattern)
 *   out[3] = fNC (0 or 1)
 *   out[4] = fWide (0 or 1)
 * Returns 1 on success, 0 on invalid buffer or pFiles < 20.
 */
WASM_EXPORT uint32_t wow16shell_dropfiles_decode(
    uint32_t buf_ptr,
    uint32_t buf_len,
    uint32_t out_ptr) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)buf_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t pfiles;
    if (!buf || !out || buf_len < DROPFILES_HDR_SIZE) {
        return 0u;
    }
    pfiles = read_le32(buf + 0u);
    if (pfiles < DROPFILES_HDR_SIZE || pfiles > buf_len) {
        return 0u;
    }
    write_le32(out + 0u, pfiles);
    write_le32(out + 4u, read_le32(buf + 4u));
    write_le32(out + 8u, read_le32(buf + 8u));
    write_le32(out + 12u, read_le32(buf + 12u) ? 1u : 0u);
    write_le32(out + 16u, read_le32(buf + 16u) ? 1u : 0u);
    return 1u;
}

/*
 * Encode an 8-byte Win16 DROPFILESTRUCT16 header (shellapi.h / wshell.c):
 *   WORD pFiles, int16 x, int16 y, WORD fNC
 */
WASM_EXPORT uint32_t wow16shell_dropfiles16_encode(
    uint32_t buf_ptr,
    uint32_t buf_cap,
    uint32_t pfiles_offset,
    uint32_t x_bits,
    uint32_t y_bits,
    uint32_t fnc) {
    uint8_t *buf = (uint8_t *)(uintptr_t)buf_ptr;
    if (!buf || buf_cap < DROPFILESTRUCT16_SIZE) {
        return 0u;
    }
    write_le16(buf + 0u, pfiles_offset & 0xFFFFu);
    write_le16(buf + 2u, x_bits & 0xFFFFu);
    write_le16(buf + 4u, y_bits & 0xFFFFu);
    write_le16(buf + 6u, fnc ? 1u : 0u);
    return DROPFILESTRUCT16_SIZE;
}

/*
 * Decode an 8-byte Win16 DROPFILESTRUCT16 header into out[0..3] (uint32_t LE),
 * sign-extending pt.x and pt.y from 16-bit to 32-bit.
 */
WASM_EXPORT uint32_t wow16shell_dropfiles16_decode(
    uint32_t buf_ptr,
    uint32_t buf_len,
    uint32_t out_ptr) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)buf_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t pfiles;
    uint32_t x16;
    uint32_t y16;
    if (!buf || !out || buf_len < DROPFILESTRUCT16_SIZE) {
        return 0u;
    }
    pfiles = read_le16(buf + 0u);
    if (pfiles < DROPFILESTRUCT16_SIZE || pfiles > buf_len) {
        return 0u;
    }
    x16 = read_le16(buf + 2u);
    y16 = read_le16(buf + 4u);
    if (x16 & 0x8000u) {
        x16 |= 0xFFFF0000u;
    }
    if (y16 & 0x8000u) {
        y16 |= 0xFFFF0000u;
    }
    write_le32(out + 0u, pfiles);
    write_le32(out + 4u, x16);
    write_le32(out + 8u, y16);
    write_le32(out + 12u, read_le16(buf + 6u) ? 1u : 0u);
    return 1u;
}

/*
 * DragQueryPoint equivalent from base/mvdm/wow16/shell/dragdrop.c.
 * Writes pt.x and pt.y (two uint32_t LE) to pt_out_ptr and returns !fNC.
 */
WASM_EXPORT uint32_t wow16shell_drag_query_point(
    uint32_t buf_ptr,
    uint32_t buf_len,
    uint32_t pt_out_ptr) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)buf_ptr;
    uint8_t *pt_out = (uint8_t *)(uintptr_t)pt_out_ptr;
    uint32_t fnc;
    if (!buf || !pt_out || buf_len < DROPFILES_HDR_SIZE) {
        return 0u;
    }
    write_le32(pt_out + 0u, read_le32(buf + 4u));
    write_le32(pt_out + 4u, read_le32(buf + 8u));
    fnc = read_le32(buf + 12u);
    return fnc ? 0u : 1u;
}

/*
 * Walk double-NUL terminated file list inside a 20-byte DROPFILES buffer.
 * Supports both ANSI (fWide == 0) and UTF-16LE (fWide != 0).
 * When index == 0xFFFFFFFFu, returns total count of files.
 * Otherwise writes the file at `index` as NUL-terminated ANSI to dst_ptr
 * (up to dst_cap bytes) and returns the number of characters copied
 * (excluding NUL). If dst_ptr == 0 or dst_cap == 0, returns the required
 * character length (excluding NUL).
 */
WASM_EXPORT uint32_t wow16shell_drag_query_file(
    uint32_t buf_ptr,
    uint32_t buf_len,
    uint32_t index,
    uint32_t dst_ptr,
    uint32_t dst_cap) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)buf_ptr;
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    uint32_t pfiles;
    uint32_t fwide;
    uint32_t pos;
    uint32_t count = 0u;

    if (!buf || buf_len < DROPFILES_HDR_SIZE) {
        return 0u;
    }
    pfiles = read_le32(buf + 0u);
    fwide = read_le32(buf + 16u);
    if (pfiles < DROPFILES_HDR_SIZE || pfiles >= buf_len) {
        return 0u;
    }

    pos = pfiles;
    if (!fwide) {
        while (pos < buf_len) {
            uint32_t start;
            uint32_t len;
            if (buf[pos] == 0u) {
                break;
            }
            start = pos;
            while (pos < buf_len && buf[pos] != 0u) {
                pos++;
            }
            len = pos - start;
            if (index != DRAGQUERY_COUNT && count == index) {
                if (!dst || dst_cap == 0u) {
                    return len;
                }
                return str_copy_bounded(dst, dst_cap, buf + start, len);
            }
            count++;
            if (pos < buf_len) {
                pos++; /* skip NUL terminator */
            }
        }
    } else {
        while (pos + 1u < buf_len) {
            uint32_t start;
            uint32_t len = 0u;
            uint32_t ch = read_le16(buf + pos);
            if (ch == 0u) {
                break;
            }
            start = pos;
            while (pos + 1u < buf_len) {
                ch = read_le16(buf + pos);
                if (ch == 0u) {
                    break;
                }
                pos += 2u;
                len++;
            }
            if (index != DRAGQUERY_COUNT && count == index) {
                uint32_t i;
                uint32_t copy_n;
                if (!dst || dst_cap == 0u) {
                    return len;
                }
                copy_n = len;
                if (copy_n >= dst_cap) {
                    copy_n = dst_cap - 1u;
                }
                for (i = 0u; i < copy_n; i++) {
                    uint32_t wc = read_le16(buf + start + (i << 1));
                    dst[i] = (wc <= 0xFFu) ? (uint8_t)wc : (uint8_t)'?';
                }
                dst[copy_n] = 0u;
                return copy_n;
            }
            count++;
            if (pos + 1u < buf_len) {
                pos += 2u; /* skip wide NUL terminator */
            }
        }
    }

    if (index == DRAGQUERY_COUNT) {
        return count;
    }
    return 0u;
}

/* ============================================================================
 * 2. ShellExecute return-code (SE_ERR_* / 0..32) classifier
 *    Source: base/mvdm/wow16/inc/shellapi.h, public/sdk/inc/shellapi.h
 * ============================================================================ */

/* Error codes from NT 5.1 shellapi.h */
#define SE_ERR_OOM_ZERO          0u
#define SE_ERR_FNF               2u
#define SE_ERR_PNF               3u
#define SE_ERR_ACCESSDENIED      5u
#define SE_ERR_OOM               8u
#define SE_ERR_BAD_FORMAT       11u
#define SE_ERR_SHARE            26u
#define SE_ERR_ASSOCINCOMPLETE  27u
#define SE_ERR_DDETIMEOUT       28u
#define SE_ERR_DDEFAIL          29u
#define SE_ERR_DDEBUSY          30u
#define SE_ERR_NOASSOC          31u
#define SE_ERR_DLLNOTFOUND      32u

/* High-level error class values returned by wow16shell_classify_se_err */
#define SE_CLASS_SUCCESS         0u
#define SE_CLASS_MEMORY          1u
#define SE_CLASS_PATH_FILE       2u
#define SE_CLASS_ACCESS          3u
#define SE_CLASS_FORMAT          4u
#define SE_CLASS_SHARE           5u
#define SE_CLASS_ASSOC           6u
#define SE_CLASS_DDE             7u
#define SE_CLASS_DLL             8u
#define SE_CLASS_OTHER_ERROR     9u

/*
 * Returns 1 if ShellExecute return value indicates success (> 32), else 0.
 */
WASM_EXPORT uint32_t wow16shell_se_err_is_success(uint32_t code) {
    return (code > 32u) ? 1u : 0u;
}

/*
 * Maps a ShellExecute / WinExec return code to a SE_CLASS_* bucket.
 */
WASM_EXPORT uint32_t wow16shell_classify_se_err(uint32_t code) {
    if (code > 32u) {
        return SE_CLASS_SUCCESS;
    }
    switch (code) {
    case SE_ERR_OOM_ZERO:
    case SE_ERR_OOM:
        return SE_CLASS_MEMORY;
    case SE_ERR_FNF:
    case SE_ERR_PNF:
        return SE_CLASS_PATH_FILE;
    case SE_ERR_ACCESSDENIED:
        return SE_CLASS_ACCESS;
    case SE_ERR_BAD_FORMAT:
        return SE_CLASS_FORMAT;
    case SE_ERR_SHARE:
        return SE_CLASS_SHARE;
    case SE_ERR_ASSOCINCOMPLETE:
    case SE_ERR_NOASSOC:
        return SE_CLASS_ASSOC;
    case SE_ERR_DDETIMEOUT:
    case SE_ERR_DDEFAIL:
    case SE_ERR_DDEBUSY:
        return SE_CLASS_DDE;
    case SE_ERR_DLLNOTFOUND:
        return SE_CLASS_DLL;
    default:
        return SE_CLASS_OTHER_ERROR;
    }
}

/*
 * Copy canonical ASCII symbol name for a ShellExecute return code.
 * Returns length copied (excluding NUL).
 */
WASM_EXPORT uint32_t wow16shell_se_err_name(
    uint32_t code,
    uint32_t dst_ptr,
    uint32_t dst_cap) {
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    const char *name;
    uint32_t len = 0u;
    if (!dst || dst_cap == 0u) {
        return 0u;
    }
    if (code > 32u) {
        name = "SE_SUCCESS";
    } else {
        switch (code) {
        case SE_ERR_OOM_ZERO:        name = "ERROR_OUTOFMEMORY"; break;
        case SE_ERR_FNF:             name = "SE_ERR_FNF"; break;
        case SE_ERR_PNF:             name = "SE_ERR_PNF"; break;
        case SE_ERR_ACCESSDENIED:    name = "SE_ERR_ACCESSDENIED"; break;
        case SE_ERR_OOM:             name = "SE_ERR_OOM"; break;
        case SE_ERR_BAD_FORMAT:      name = "ERROR_BAD_FORMAT"; break;
        case SE_ERR_SHARE:           name = "SE_ERR_SHARE"; break;
        case SE_ERR_ASSOCINCOMPLETE: name = "SE_ERR_ASSOCINCOMPLETE"; break;
        case SE_ERR_DDETIMEOUT:      name = "SE_ERR_DDETIMEOUT"; break;
        case SE_ERR_DDEFAIL:         name = "SE_ERR_DDEFAIL"; break;
        case SE_ERR_DDEBUSY:         name = "SE_ERR_DDEBUSY"; break;
        case SE_ERR_NOASSOC:         name = "SE_ERR_NOASSOC"; break;
        case SE_ERR_DLLNOTFOUND:     name = "SE_ERR_DLLNOTFOUND"; break;
        default:                     name = "SE_ERR_UNKNOWN"; break;
        }
    }
    while (name[len] != '\0') {
        len++;
    }
    return str_copy_bounded(dst, dst_cap, (const uint8_t *)name, len);
}

/* ============================================================================
 * 3. File extension association command-line expander
 *    Replaces "%1" / "%L" / %1 / %L with quoted or unquoted target path.
 * ============================================================================ */

static uint32_t has_space(const uint8_t *s, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (s[i] == (uint8_t)' ' || s[i] == (uint8_t)'\t') {
            return 1u;
        }
    }
    return 0u;
}

static uint32_t emit_byte(uint8_t *dst, uint32_t dst_cap, uint32_t pos, uint8_t b) {
    if (pos + 1u < dst_cap) {
        dst[pos] = b;
        return 1u;
    }
    return 0u;
}

/*
 * Expand a shell open command template (e.g. "notepad.exe \"%1\"" or
 * "wordpad.exe %L") using target_ptr.
 * Flags:
 *   quote_mode = 0: auto-quote unquoted %1/%L only if target contains spaces
 *   quote_mode = 1: always quote %1/%L (avoiding double quotes if already quoted)
 *   quote_mode = 2: never add extra quotes (keep template quotes as-is)
 *
 * Returns output length (excluding NUL) on success, or 0xFFFFFFFFu on
 * truncation (still NUL-terminates dst when dst_cap > 0).
 */
WASM_EXPORT uint32_t wow16shell_expand_assoc_cmd(
    uint32_t tmpl_ptr,
    uint32_t tmpl_len,
    uint32_t target_ptr,
    uint32_t target_len,
    uint32_t quote_mode,
    uint32_t dst_ptr,
    uint32_t dst_cap) {
    const uint8_t *tmpl = (const uint8_t *)(uintptr_t)tmpl_ptr;
    const uint8_t *target = (const uint8_t *)(uintptr_t)target_ptr;
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    uint32_t tlen;
    uint32_t plen;
    uint32_t i = 0u;
    uint32_t out = 0u;
    uint32_t truncated = 0u;
    uint32_t need_quote;

    if (!tmpl || !dst || dst_cap == 0u) {
        return 0xFFFFFFFFu;
    }
    tlen = str_len_bounded(tmpl, tmpl_len);
    plen = target ? str_len_bounded(target, target_len) : 0u;
    need_quote = (quote_mode == 1u) ||
                 (quote_mode == 0u && has_space(target, plen));

    while (i < tlen) {
        /* Quoted "%1" or "%L" (case-insensitive for L) */
        if (i + 3u < tlen &&
            tmpl[i] == (uint8_t)'"' &&
            tmpl[i + 1u] == (uint8_t)'%' &&
            (tmpl[i + 2u] == (uint8_t)'1' ||
             ascii_lower(tmpl[i + 2u]) == (uint8_t)'l') &&
            tmpl[i + 3u] == (uint8_t)'"') {
            uint32_t k;
            if (!emit_byte(dst, dst_cap, out, (uint8_t)'"')) { truncated = 1u; break; }
            out++;
            for (k = 0u; k < plen; k++) {
                if (!emit_byte(dst, dst_cap, out, target[k])) { truncated = 1u; break; }
                out++;
            }
            if (truncated) { break; }
            if (!emit_byte(dst, dst_cap, out, (uint8_t)'"')) { truncated = 1u; break; }
            out++;
            i += 4u;
            continue;
        }

        /* Unquoted %1 or %L */
        if (i + 1u < tlen &&
            tmpl[i] == (uint8_t)'%' &&
            (tmpl[i + 1u] == (uint8_t)'1' ||
             ascii_lower(tmpl[i + 1u]) == (uint8_t)'l')) {
            uint32_t k;
            if (need_quote) {
                if (!emit_byte(dst, dst_cap, out, (uint8_t)'"')) { truncated = 1u; break; }
                out++;
            }
            for (k = 0u; k < plen; k++) {
                if (!emit_byte(dst, dst_cap, out, target[k])) { truncated = 1u; break; }
                out++;
            }
            if (truncated) { break; }
            if (need_quote) {
                if (!emit_byte(dst, dst_cap, out, (uint8_t)'"')) { truncated = 1u; break; }
                out++;
            }
            i += 2u;
            continue;
        }

        /* Escaped %% -> % */
        if (i + 1u < tlen && tmpl[i] == (uint8_t)'%' && tmpl[i + 1u] == (uint8_t)'%') {
            if (!emit_byte(dst, dst_cap, out, (uint8_t)'%')) { truncated = 1u; break; }
            out++;
            i += 2u;
            continue;
        }

        if (!emit_byte(dst, dst_cap, out, tmpl[i])) { truncated = 1u; break; }
        out++;
        i++;
    }

    dst[out] = 0u;
    return truncated ? 0xFFFFFFFFu : out;
}

/*
 * Extract file extension (including leading '.') from a path.
 * Returns length written to dst (excluding NUL), or 0 if no extension.
 */
WASM_EXPORT uint32_t wow16shell_get_file_ext(
    uint32_t path_ptr,
    uint32_t path_len,
    uint32_t dst_ptr,
    uint32_t dst_cap) {
    const uint8_t *path = (const uint8_t *)(uintptr_t)path_ptr;
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    uint32_t len;
    uint32_t i;
    uint32_t dot = 0xFFFFFFFFu;
    if (!path || !dst || dst_cap == 0u) {
        return 0u;
    }
    len = str_len_bounded(path, path_len);
    for (i = len; i > 0u; i--) {
        uint8_t c = path[i - 1u];
        if (c == (uint8_t)'\\' || c == (uint8_t)'/' || c == (uint8_t)':') {
            break;
        }
        if (c == (uint8_t)'.') {
            dot = i - 1u;
            break;
        }
    }
    if (dot == 0xFFFFFFFFu || dot + 1u >= len) {
        dst[0] = 0u;
        return 0u;
    }
    return str_copy_bounded(dst, dst_cap, path + dot, len - dot);
}

/* ============================================================================
 * 4. Win16 Registration Database (reg.dat) simple key/value slot table
 *    Source: base/mvdm/wow16/inc/shellapi.h, base/mvdm/wow16/shell/shell.def,
 *            base/mvdm/wow32/wshell.c
 * ============================================================================ */

#define REG_ERROR_SUCCESS            0u
#define REG_ERROR_BADDB              1u
#define REG_ERROR_BADKEY             2u
#define REG_ERROR_CANTOPEN           3u
#define REG_ERROR_CANTREAD           4u
#define REG_ERROR_CANTWRITE          5u
#define REG_ERROR_OUTOFMEMORY        6u
#define REG_ERROR_INVALID_PARAMETER  7u
#define REG_ERROR_ACCESS_DENIED      8u

#define REG_SZ_TYPE                  1u
#define HKEY_CLASSES_ROOT_VAL        0x80000000u

#define REG_MAX_KEYS                32u
#define REG_MAX_KEY_LEN             96u
#define REG_MAX_VAL_LEN            160u

typedef struct {
    uint8_t  used;
    uint8_t  pad[3];
    uint32_t key_len;
    uint32_t val_len;
    uint8_t  key[REG_MAX_KEY_LEN];
    uint8_t  val[REG_MAX_VAL_LEN];
} RegSlot;

static RegSlot g_reg_table[REG_MAX_KEYS];

WASM_EXPORT uint32_t wow16shell_reg_reset(void) {
    uint32_t i;
    for (i = 0u; i < REG_MAX_KEYS; i++) {
        g_reg_table[i].used = 0u;
        g_reg_table[i].key_len = 0u;
        g_reg_table[i].val_len = 0u;
        mem_zero(g_reg_table[i].key, REG_MAX_KEY_LEN);
        mem_zero(g_reg_table[i].val, REG_MAX_VAL_LEN);
    }
    return REG_ERROR_SUCCESS;
}

static uint32_t reg_normalize_key(const uint8_t *in, uint32_t in_len,
                                  uint8_t *out, uint32_t out_cap) {
    uint32_t len = str_len_bounded(in, in_len);
    uint32_t start = 0u;
    uint32_t end = len;
    uint32_t n;
    uint32_t i;
    while (start < end && in[start] == (uint8_t)'\\') {
        start++;
    }
    while (end > start && in[end - 1u] == (uint8_t)'\\') {
        end--;
    }
    n = end - start;
    if (n >= out_cap) {
        return 0xFFFFFFFFu;
    }
    for (i = 0u; i < n; i++) {
        out[i] = in[start + i];
    }
    out[n] = 0u;
    return n;
}

static int32_t reg_find_slot(const uint8_t *key, uint32_t klen) {
    uint32_t i;
    for (i = 0u; i < REG_MAX_KEYS; i++) {
        if (g_reg_table[i].used &&
            str_eq_ci(g_reg_table[i].key, g_reg_table[i].key_len, key, klen)) {
            return (int32_t)i;
        }
    }
    return -1;
}

static uint32_t reg_is_parent_prefix(const uint8_t *key, uint32_t klen,
                                     const uint8_t *parent, uint32_t plen) {
    uint32_t i;
    if (plen == 0u) {
        return (klen > 0u) ? 1u : 0u;
    }
    if (klen <= plen) {
        return 0u;
    }
    if (key[plen] != (uint8_t)'\\') {
        return 0u;
    }
    for (i = 0u; i < plen; i++) {
        if (ascii_lower(key[i]) != ascii_lower(parent[i])) {
            return 0u;
        }
    }
    return 1u;
}

/*
 * Check if key path is a valid handle (HKEY_CLASSES_ROOT or slot handle 1..32).
 */
static uint32_t reg_resolve_parent(uint32_t hkey, uint8_t *out, uint32_t out_cap) {
    if (hkey == HKEY_CLASSES_ROOT_VAL) {
        out[0] = 0u;
        return 0u;
    }
    if (hkey >= 1u && hkey <= REG_MAX_KEYS) {
        RegSlot *slot = &g_reg_table[hkey - 1u];
        if (!slot->used) {
            return 0xFFFFFFFFu;
        }
        return str_copy_bounded(out, out_cap, slot->key, slot->key_len);
    }
    return 0xFFFFFFFFu;
}

static uint32_t reg_join_path(const uint8_t *parent, uint32_t plen,
                              const uint8_t *sub, uint32_t slen,
                              uint8_t *out, uint32_t out_cap) {
    uint32_t i;
    uint32_t pos = 0u;
    if (plen > 0u && slen > 0u) {
        if (plen + 1u + slen >= out_cap) {
            return 0xFFFFFFFFu;
        }
        for (i = 0u; i < plen; i++) {
            out[pos++] = parent[i];
        }
        out[pos++] = (uint8_t)'\\';
        for (i = 0u; i < slen; i++) {
            out[pos++] = sub[i];
        }
        out[pos] = 0u;
        return pos;
    }
    if (plen > 0u) {
        if (plen >= out_cap) {
            return 0xFFFFFFFFu;
        }
        for (i = 0u; i < plen; i++) {
            out[pos++] = parent[i];
        }
        out[pos] = 0u;
        return pos;
    }
    if (slen >= out_cap) {
        return 0xFFFFFFFFu;
    }
    for (i = 0u; i < slen; i++) {
        out[pos++] = sub[i];
    }
    out[pos] = 0u;
    return pos;
}

/* Static temporary path buffers (avoid 64 KiB wasm32 stack pressure). */
static uint8_t g_reg_parent[REG_MAX_KEY_LEN];
static uint8_t g_reg_sub[REG_MAX_KEY_LEN];
static uint8_t g_reg_full[REG_MAX_KEY_LEN];

WASM_EXPORT uint32_t wow16shell_reg_set_value(
    uint32_t hkey,
    uint32_t subkey_ptr,
    uint32_t subkey_len,
    uint32_t val_type,
    uint32_t val_ptr,
    uint32_t val_len) {
    const uint8_t *sub = (const uint8_t *)(uintptr_t)subkey_ptr;
    const uint8_t *val = (const uint8_t *)(uintptr_t)val_ptr;
    uint32_t plen;
    uint32_t slen = 0u;
    uint32_t flen;
    uint32_t vlen;
    int32_t slot_idx;
    uint32_t i;

    if (val_type != REG_SZ_TYPE) {
        return REG_ERROR_INVALID_PARAMETER;
    }
    plen = reg_resolve_parent(hkey, g_reg_parent, REG_MAX_KEY_LEN);
    if (plen == 0xFFFFFFFFu) {
        return REG_ERROR_BADKEY;
    }
    if (sub && subkey_len > 0u) {
        slen = reg_normalize_key(sub, subkey_len, g_reg_sub, REG_MAX_KEY_LEN);
        if (slen == 0xFFFFFFFFu) {
            return REG_ERROR_INVALID_PARAMETER;
        }
    }
    flen = reg_join_path(g_reg_parent, plen, g_reg_sub, slen, g_reg_full, REG_MAX_KEY_LEN);
    if (flen == 0xFFFFFFFFu || flen == 0u) {
        return REG_ERROR_BADKEY;
    }
    vlen = val ? str_len_bounded(val, val_len) : 0u;
    if (vlen >= REG_MAX_VAL_LEN) {
        return REG_ERROR_CANTWRITE;
    }

    slot_idx = reg_find_slot(g_reg_full, flen);
    if (slot_idx < 0) {
        for (i = 0u; i < REG_MAX_KEYS; i++) {
            if (!g_reg_table[i].used) {
                slot_idx = (int32_t)i;
                break;
            }
        }
        if (slot_idx < 0) {
            return REG_ERROR_OUTOFMEMORY;
        }
    }

    g_reg_table[slot_idx].used = 1u;
    g_reg_table[slot_idx].key_len = flen;
    for (i = 0u; i < flen; i++) {
        g_reg_table[slot_idx].key[i] = g_reg_full[i];
    }
    g_reg_table[slot_idx].key[flen] = 0u;
    g_reg_table[slot_idx].val_len = vlen;
    for (i = 0u; i < vlen; i++) {
        g_reg_table[slot_idx].val[i] = val[i];
    }
    g_reg_table[slot_idx].val[vlen] = 0u;
    return REG_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t wow16shell_reg_query_value(
    uint32_t hkey,
    uint32_t subkey_ptr,
    uint32_t subkey_len,
    uint32_t dst_ptr,
    uint32_t dst_cap_ptr) {
    const uint8_t *sub = (const uint8_t *)(uintptr_t)subkey_ptr;
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    uint8_t *cap_bytes = (uint8_t *)(uintptr_t)dst_cap_ptr;
    uint32_t plen;
    uint32_t slen = 0u;
    uint32_t flen;
    int32_t slot_idx;
    uint32_t need;
    uint32_t cap;

    plen = reg_resolve_parent(hkey, g_reg_parent, REG_MAX_KEY_LEN);
    if (plen == 0xFFFFFFFFu) {
        return REG_ERROR_BADKEY;
    }
    if (sub && subkey_len > 0u) {
        slen = reg_normalize_key(sub, subkey_len, g_reg_sub, REG_MAX_KEY_LEN);
        if (slen == 0xFFFFFFFFu) {
            return REG_ERROR_INVALID_PARAMETER;
        }
    }
    flen = reg_join_path(g_reg_parent, plen, g_reg_sub, slen, g_reg_full, REG_MAX_KEY_LEN);
    if (flen == 0xFFFFFFFFu || flen == 0u) {
        return REG_ERROR_BADKEY;
    }

    slot_idx = reg_find_slot(g_reg_full, flen);
    if (slot_idx < 0) {
        return REG_ERROR_BADKEY;
    }

    need = g_reg_table[slot_idx].val_len + 1u;
    if (cap_bytes) {
        cap = read_le32(cap_bytes);
        write_le32(cap_bytes, need);
    } else {
        cap = 0u;
    }
    if (!dst || cap == 0u) {
        return REG_ERROR_SUCCESS;
    }
    if (cap < need) {
        return REG_ERROR_CANTREAD;
    }
    (void)str_copy_bounded(dst, cap, g_reg_table[slot_idx].val, g_reg_table[slot_idx].val_len);
    return REG_ERROR_SUCCESS;
}

/*
 * Win16 RegDeleteKey deletes the named key and all its subkeys
 * (see WOWRegDeleteKey comment in base/mvdm/wow32/wshell.c).
 */
WASM_EXPORT uint32_t wow16shell_reg_delete_key(
    uint32_t hkey,
    uint32_t subkey_ptr,
    uint32_t subkey_len) {
    const uint8_t *sub = (const uint8_t *)(uintptr_t)subkey_ptr;
    uint32_t plen;
    uint32_t slen = 0u;
    uint32_t flen;
    uint32_t removed = 0u;
    uint32_t i;

    if (!sub || subkey_len == 0u) {
        return REG_ERROR_BADKEY;
    }
    plen = reg_resolve_parent(hkey, g_reg_parent, REG_MAX_KEY_LEN);
    if (plen == 0xFFFFFFFFu) {
        return REG_ERROR_BADKEY;
    }
    slen = reg_normalize_key(sub, subkey_len, g_reg_sub, REG_MAX_KEY_LEN);
    if (slen == 0xFFFFFFFFu || slen == 0u) {
        return REG_ERROR_BADKEY;
    }
    flen = reg_join_path(g_reg_parent, plen, g_reg_sub, slen, g_reg_full, REG_MAX_KEY_LEN);
    if (flen == 0xFFFFFFFFu || flen == 0u) {
        return REG_ERROR_BADKEY;
    }

    for (i = 0u; i < REG_MAX_KEYS; i++) {
        if (!g_reg_table[i].used) {
            continue;
        }
        if (str_eq_ci(g_reg_table[i].key, g_reg_table[i].key_len, g_reg_full, flen) ||
            reg_is_parent_prefix(g_reg_table[i].key, g_reg_table[i].key_len, g_reg_full, flen)) {
            g_reg_table[i].used = 0u;
            g_reg_table[i].key_len = 0u;
            g_reg_table[i].val_len = 0u;
            removed++;
        }
    }
    return removed ? REG_ERROR_SUCCESS : REG_ERROR_BADKEY;
}

/*
 * Enumerate direct child subkey names under `hkey` by 0-based `index`.
 * Deduplicates sibling subkeys that share the same first path component.
 */
static uint8_t g_enum_seen[REG_MAX_KEYS][REG_MAX_KEY_LEN];
static uint32_t g_enum_seen_len[REG_MAX_KEYS];

WASM_EXPORT uint32_t wow16shell_reg_enum_key(
    uint32_t hkey,
    uint32_t index,
    uint32_t dst_ptr,
    uint32_t dst_cap) {
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    uint32_t plen;
    uint32_t seen_count = 0u;
    uint32_t i;

    if (!dst || dst_cap == 0u) {
        return REG_ERROR_INVALID_PARAMETER;
    }
    plen = reg_resolve_parent(hkey, g_reg_parent, REG_MAX_KEY_LEN);
    if (plen == 0xFFFFFFFFu) {
        return REG_ERROR_BADKEY;
    }

    for (i = 0u; i < REG_MAX_KEYS; i++) {
        uint32_t off;
        uint32_t seg_len = 0u;
        uint32_t dup = 0u;
        uint32_t j;
        const uint8_t *seg;
        if (!g_reg_table[i].used) {
            continue;
        }
        if (!reg_is_parent_prefix(g_reg_table[i].key, g_reg_table[i].key_len,
                                  g_reg_parent, plen)) {
            continue;
        }
        off = (plen == 0u) ? 0u : (plen + 1u);
        seg = g_reg_table[i].key + off;
        while (off + seg_len < g_reg_table[i].key_len && seg[seg_len] != (uint8_t)'\\') {
            seg_len++;
        }
        if (seg_len == 0u) {
            continue;
        }
        for (j = 0u; j < seen_count; j++) {
            if (str_eq_ci(g_enum_seen[j], g_enum_seen_len[j], seg, seg_len)) {
                dup = 1u;
                break;
            }
        }
        if (dup) {
            continue;
        }
        if (seen_count == index) {
            if (seg_len >= dst_cap) {
                return REG_ERROR_CANTREAD;
            }
            (void)str_copy_bounded(dst, dst_cap, seg, seg_len);
            return REG_ERROR_SUCCESS;
        }
        for (j = 0u; j < seg_len; j++) {
            g_enum_seen[seen_count][j] = seg[j];
        }
        g_enum_seen_len[seen_count] = seg_len;
        seen_count++;
    }
    return REG_ERROR_BADKEY;
}

/* ============================================================================
 * 5. Icon resource index / file-name parser
 *    Example: "C:\\WINDOWS\\SHELL.DLL,3" -> path + signed int icon index (3)
 *             "\"C:\\APP\\PROG.EXE\", -102" -> path + signed int index (-102)
 *             "C:\\APP\\PLAIN.ICO" -> path + 0
 * ============================================================================ */

/*
 * Parse icon location string into NUL-terminated path and signed int32 index.
 * Writes the icon index as a 32-bit little-endian two's complement integer
 * to icon_idx_out_ptr. Returns length of parsed path (excluding NUL),
 * or 0 on invalid parameters.
 */
WASM_EXPORT uint32_t wow16shell_parse_icon_location(
    uint32_t spec_ptr,
    uint32_t spec_len,
    uint32_t path_out_ptr,
    uint32_t path_out_cap,
    uint32_t icon_idx_out_ptr) {
    const uint8_t *spec = (const uint8_t *)(uintptr_t)spec_ptr;
    uint8_t *path_out = (uint8_t *)(uintptr_t)path_out_ptr;
    uint8_t *idx_out = (uint8_t *)(uintptr_t)icon_idx_out_ptr;
    uint32_t len;
    uint32_t start = 0u;
    uint32_t end;
    uint32_t comma = 0xFFFFFFFFu;
    uint32_t i;
    uint32_t path_start;
    uint32_t path_end;
    uint32_t idx_val = 0u;
    uint32_t neg = 0u;

    if (!spec || !path_out || path_out_cap == 0u || !idx_out) {
        return 0u;
    }
    len = str_len_bounded(spec, spec_len);
    end = len;

    /* Trim leading/trailing ASCII whitespace */
    while (start < end && (spec[start] == (uint8_t)' ' || spec[start] == (uint8_t)'\t')) {
        start++;
    }
    while (end > start && (spec[end - 1u] == (uint8_t)' ' || spec[end - 1u] == (uint8_t)'\t')) {
        end--;
    }

    /* Find last comma outside quotes */
    {
        uint32_t in_quote = 0u;
        for (i = start; i < end; i++) {
            if (spec[i] == (uint8_t)'"') {
                in_quote = !in_quote;
            } else if (spec[i] == (uint8_t)',' && !in_quote) {
                comma = i;
            }
        }
    }

    path_start = start;
    path_end = (comma != 0xFFFFFFFFu) ? comma : end;

    /* Trim whitespace around path */
    while (path_start < path_end &&
           (spec[path_start] == (uint8_t)' ' || spec[path_start] == (uint8_t)'\t')) {
        path_start++;
    }
    while (path_end > path_start &&
           (spec[path_end - 1u] == (uint8_t)' ' || spec[path_end - 1u] == (uint8_t)'\t')) {
        path_end--;
    }

    /* Strip one pair of surrounding double quotes if present */
    if (path_end - path_start >= 2u &&
        spec[path_start] == (uint8_t)'"' &&
        spec[path_end - 1u] == (uint8_t)'"') {
        path_start++;
        path_end--;
    }

    /* Parse optional signed decimal icon index after comma */
    if (comma != 0xFFFFFFFFu) {
        uint32_t p = comma + 1u;
        while (p < end && (spec[p] == (uint8_t)' ' || spec[p] == (uint8_t)'\t')) {
            p++;
        }
        if (p < end && spec[p] == (uint8_t)'-') {
            neg = 1u;
            p++;
        } else if (p < end && spec[p] == (uint8_t)'+') {
            p++;
        }
        while (p < end && spec[p] >= (uint8_t)'0' && spec[p] <= (uint8_t)'9') {
            uint32_t d = (uint32_t)(spec[p] - (uint8_t)'0');
            idx_val = idx_val * 10u + d;
            p++;
        }
        if (neg) {
            idx_val = (uint32_t)(0u - idx_val);
        }
    }

    write_le32(idx_out, idx_val);
    return str_copy_bounded(path_out, path_out_cap,
                            spec + path_start, path_end - path_start);
}
