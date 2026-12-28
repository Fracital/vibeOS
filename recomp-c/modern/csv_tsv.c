/*
 * RFC 4180 CSV / TSV parser and writer core in standalone wasm32 C.
 *
 * Verified specification origins:
 *   - IETF RFC 4180: Common Format and MIME Type for Comma-Separated Values
 *       (CSV) Files (quoted fields, doubled-quote escaping, embedded CRLF/LF,
 *        trailing empty fields, optional header row, minimal quoting)
 *   - Unicode Standard UTF-8 BOM (EF BB BF) detection and skip/emit
 *   - OWASP CSV Injection mitigation: optional leading apostrophe prefix
 *       for fields beginning with '=', '+', '-', or '@'
 *   - TSV (tab-separated) and custom single-BYTE delimiter support
 *
 * Zero imports, static pools, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  INT;

/* ---- Status / error codes ---- */

#define CSV_OK                    0
#define CSV_ERR_PARAM            (-1)
#define CSV_ERR_HANDLE           (-2)
#define CSV_ERR_NO_FREE_HANDLE   (-3)
#define CSV_ERR_BUF              (-4)
#define CSV_ERR_UNCLOSED_QUOTE   (-5)
#define CSV_ERR_STRAY_CHAR       (-6)
#define CSV_ERR_UNEXPECTED_QUOTE (-7)
#define CSV_ERR_TOO_MANY_COLS    (-8)
#define CSV_ERR_HEADER_TOO_LARGE (-9)
#define CSV_ERR_ROW_TOO_LARGE    (-10)
#define CSV_ERR_BAD_DELIM        (-11)
#define CSV_ERR_FINISHED         (-12)

/* ---- Streaming token codes (positive) ---- */

#define CSV_TOK_EOF               0
#define CSV_TOK_FIELD             1
#define CSV_TOK_ROW_END           2

/* ---- Default delimiters and quote ---- */

#define CSV_DELIM_COMMA           ((BYTE)',')
#define CSV_DELIM_TAB             ((BYTE)'\t')
#define CSV_DELIM_SEMICOLON       ((BYTE)';')
#define CSV_DELIM_PIPE            ((BYTE)'|')
#define CSV_QUOTE_DOUBLE          ((BYTE)'"')

/* ---- Parser flags ---- */

#define CSV_FLAG_SKIP_BOM         0x0001u
#define CSV_FLAG_STRICT           0x0002u
#define CSV_FLAG_SKIP_EMPTY_LINES 0x0004u
#define CSV_FLAG_TRIM_UNQUOTED    0x0008u
#define CSV_FLAG_DEFAULT_PARSE    (CSV_FLAG_SKIP_BOM | CSV_FLAG_STRICT)

/* ---- Field metadata flags ---- */

#define CSV_FIELD_QUOTED          0x0001u
#define CSV_FIELD_TRUNCATED       0x0002u
#define CSV_FIELD_ROW_END         0x0004u
#define CSV_FIELD_HAD_ESCAPES     0x0008u

/* ---- Writer flags ---- */

#define CSV_WR_CRLF               0x0000u
#define CSV_WR_LF                 0x0001u
#define CSV_WR_WRITE_BOM          0x0002u
#define CSV_WR_NEUTRALIZE_FORMULA 0x0004u
#define CSV_WR_FORCE_QUOTE        0x0008u
#define CSV_WR_QUOTE_EMPTY        0x0010u
#define CSV_WR_QUOTE_WS           0x0020u
#define CSV_WR_DEFAULT            (CSV_WR_CRLF)

/* ---- Static pool capacities (no heap, safe for 64 KiB wasm32 stack) ---- */

#define CSV_POOL_CAP              (64u * 1024u)
#define CSV_MAX_PARSERS           4u
#define CSV_MAX_WRITERS           4u
#define CSV_MAX_COLS              128u
#define CSV_HEADER_BUF_CAP        (8u * 1024u)
#define CSV_ROW_BUF_CAP           (16u * 1024u)

/* ---- Freestanding byte helpers (avoid clang libc emission) ---- */

static void csv_zero_bytes(BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; ++i) {
        dst[i] = 0u;
    }
}

static void csv_copy_bytes(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; ++i) {
        dst[i] = src[i];
    }
}

static BYTE csv_ascii_lower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

static INT csv_is_ws(BYTE c) {
    return (c == (BYTE)' ' || c == (BYTE)'\t') ? 1 : 0;
}

static INT csv_bytes_eq(const BYTE *a, DWORD alen, const BYTE *b, DWORD blen, INT ci) {
    DWORD i;
    if (alen != blen) {
        return 0;
    }
    for (i = 0u; i < alen; ++i) {
        BYTE ca = a[i];
        BYTE cb = b[i];
        if (ci) {
            ca = csv_ascii_lower(ca);
            cb = csv_ascii_lower(cb);
        }
        if (ca != cb) {
            return 0;
        }
    }
    return 1;
}

static INT csv_valid_delim_quote(BYTE delim, BYTE quote) {
    if (delim == 0u || delim == (BYTE)'\r' || delim == (BYTE)'\n') {
        return 0;
    }
    if (quote == (BYTE)'\r' || quote == (BYTE)'\n') {
        return 0;
    }
    if (quote != 0u && delim == quote) {
        return 0;
    }
    return 1;
}

/* ---- Global error state and scratch pools ---- */

static BYTE  g_in_pool[CSV_POOL_CAP];
static BYTE  g_out_pool[CSV_POOL_CAP];
static BYTE  g_field_pool[CSV_POOL_CAP];

static INT   g_last_error      = CSV_OK;
static DWORD g_last_error_line = 0u;
static DWORD g_last_error_col  = 0u;

static void csv_set_err(INT err, DWORD line, DWORD col) {
    g_last_error = err;
    g_last_error_line = line;
    g_last_error_col = col;
}

/* ---- Parser state ---- */

typedef struct {
    BYTE  used;
    BYTE  delim;
    BYTE  quote;
    BYTE  eof;
    BYTE  in_row;
    BYTE  pending_empty_field;
    BYTE  has_header;
    BYTE  pad;

    DWORD flags;
    const BYTE *src;
    DWORD src_len;
    DWORD start_pos;
    DWORD pos;
    DWORD line;
    DWORD col;

    DWORD row_index;
    DWORD cur_col;

    DWORD last_field_len;
    DWORD last_field_flags;
    DWORD last_field_line;
    DWORD last_field_col;

    /* Header storage */
    DWORD header_count;
    DWORD header_used;
    DWORD header_off[CSV_MAX_COLS];
    DWORD header_len[CSV_MAX_COLS];
    BYTE  header_buf[CSV_HEADER_BUF_CAP];

    /* Current row storage (for csv_parser_next_row + header lookup) */
    DWORD row_field_count;
    DWORD row_buf_used;
    DWORD row_off[CSV_MAX_COLS];
    DWORD row_len[CSV_MAX_COLS];
    BYTE  row_flags[CSV_MAX_COLS];
    BYTE  row_buf[CSV_ROW_BUF_CAP];
} CsvParser;

static CsvParser g_parsers[CSV_MAX_PARSERS];

/* ---- Writer state ---- */

typedef struct {
    BYTE  used;
    BYTE  delim;
    BYTE  quote;
    BYTE  finished;
    BYTE  bom_written;
    BYTE  pad[3];

    DWORD flags;
    BYTE *out;
    DWORD cap;
    DWORD pos;
    DWORD row_count;
    DWORD col_count;
} CsvWriter;

static CsvWriter g_writers[CSV_MAX_WRITERS];

/* ---- Scratch buffer exports ---- */

WASM_EXPORT BYTE *csv_in_buf(void) {
    return g_in_pool;
}

WASM_EXPORT BYTE *csv_out_buf(void) {
    return g_out_pool;
}

WASM_EXPORT BYTE *csv_field_buf(void) {
    return g_field_pool;
}

WASM_EXPORT DWORD csv_pool_cap(void) {
    return CSV_POOL_CAP;
}

WASM_EXPORT DWORD csv_max_cols(void) {
    return CSV_MAX_COLS;
}

WASM_EXPORT DWORD csv_version(void) {
    return 100u;
}

WASM_EXPORT INT csv_last_error(void) {
    return g_last_error;
}

WASM_EXPORT DWORD csv_last_error_line(void) {
    return g_last_error_line;
}

WASM_EXPORT DWORD csv_last_error_col(void) {
    return g_last_error_col;
}

/* ---- UTF-8 BOM helpers ---- */

WASM_EXPORT INT csv_has_utf8_bom(const BYTE *src, DWORD len) {
    if (!src || len < 3u) {
        return 0;
    }
    return (src[0] == 0xEFu && src[1] == 0xBBu && src[2] == 0xBFu) ? 1 : 0;
}

WASM_EXPORT DWORD csv_skip_utf8_bom(const BYTE *src, DWORD len) {
    return csv_has_utf8_bom(src, len) ? 3u : 0u;
}

/* ---- Internal cursor helpers ---- */

static void csv_reset_parser_state(CsvParser *p) {
    p->start_pos = (p->flags & CSV_FLAG_SKIP_BOM) ? csv_skip_utf8_bom(p->src, p->src_len) : 0u;
    p->pos = p->start_pos;
    p->line = 1u;
    p->col = 1u;
    p->row_index = 0u;
    p->cur_col = 0u;
    p->eof = (p->pos >= p->src_len) ? 1u : 0u;
    p->in_row = 0u;
    p->pending_empty_field = 0u;
    p->last_field_len = 0u;
    p->last_field_flags = 0u;
    p->last_field_line = 1u;
    p->last_field_col = 1u;
    p->has_header = 0u;
    p->header_count = 0u;
    p->header_used = 0u;
    p->row_field_count = 0u;
    p->row_buf_used = 0u;
}

static CsvParser *csv_get_parser(INT handle) {
    if (handle < 0 || (DWORD)handle >= CSV_MAX_PARSERS) {
        csv_set_err(CSV_ERR_HANDLE, 0u, 0u);
        return (CsvParser *)0;
    }
    if (!g_parsers[handle].used) {
        csv_set_err(CSV_ERR_HANDLE, 0u, 0u);
        return (CsvParser *)0;
    }
    return &g_parsers[handle];
}

static CsvWriter *csv_get_writer(INT handle) {
    if (handle < 0 || (DWORD)handle >= CSV_MAX_WRITERS) {
        csv_set_err(CSV_ERR_HANDLE, 0u, 0u);
        return (CsvWriter *)0;
    }
    if (!g_writers[handle].used) {
        csv_set_err(CSV_ERR_HANDLE, 0u, 0u);
        return (CsvWriter *)0;
    }
    return &g_writers[handle];
}

static void csv_advance_nl(CsvParser *p) {
    if (p->pos < p->src_len) {
        if (p->src[p->pos] == (BYTE)'\r') {
            p->pos++;
            if (p->pos < p->src_len && p->src[p->pos] == (BYTE)'\n') {
                p->pos++;
            }
        } else if (p->src[p->pos] == (BYTE)'\n') {
            p->pos++;
        }
        p->line++;
        p->col = 1u;
    }
}

static void csv_emit_byte(BYTE *out_buf, DWORD out_cap, DWORD *out_len, BYTE b, DWORD *meta_flags) {
    if (out_buf && *out_len < out_cap) {
        out_buf[*out_len] = b;
    } else if (out_buf) {
        *meta_flags |= CSV_FIELD_TRUNCATED;
    }
    (*out_len)++;
}

/* ---- Core single-field parser ---- */

static INT csv_parse_one_field(CsvParser *p, BYTE *out_buf, DWORD out_cap) {
    DWORD flen = 0u;
    DWORD fflags = 0u;
    DWORD start_line;
    DWORD start_col;
    BYTE c;

    p->last_field_len = 0u;
    p->last_field_flags = 0u;

    /* Emit deferred trailing empty field after a delimiter at EOF or EOL. */
    if (p->pending_empty_field) {
        p->pending_empty_field = 0u;
        p->last_field_line = p->line;
        p->last_field_col = p->col;
        p->last_field_len = 0u;
        fflags = CSV_FIELD_ROW_END;
        p->last_field_flags = fflags;
        p->in_row = 0u;
        p->cur_col = 0u;
        p->row_index++;
        if (p->pos >= p->src_len) {
            p->eof = 1u;
        } else {
            csv_advance_nl(p);
            if (p->pos >= p->src_len) {
                p->eof = 1u;
            }
        }
        csv_set_err(CSV_OK, p->last_field_line, p->last_field_col);
        return CSV_TOK_FIELD;
    }

    if (p->eof || p->pos >= p->src_len) {
        p->eof = 1u;
        csv_set_err(CSV_OK, p->line, p->col);
        return CSV_TOK_EOF;
    }

    /* Skip empty lines if configured and not inside a row. */
    while (!p->in_row && (p->flags & CSV_FLAG_SKIP_EMPTY_LINES) && p->pos < p->src_len) {
        BYTE peek = p->src[p->pos];
        if (peek == (BYTE)'\r' || peek == (BYTE)'\n') {
            csv_advance_nl(p);
        } else {
            break;
        }
    }

    if (p->pos >= p->src_len) {
        p->eof = 1u;
        csv_set_err(CSV_OK, p->line, p->col);
        return CSV_TOK_EOF;
    }

    start_line = p->line;
    start_col = p->col;
    p->last_field_line = start_line;
    p->last_field_col = start_col;
    p->in_row = 1u;

    /* Optional leading whitespace trim for unquoted fields. */
    if (p->flags & CSV_FLAG_TRIM_UNQUOTED) {
        DWORD scan = p->pos;
        DWORD scan_col = p->col;
        while (scan < p->src_len && csv_is_ws(p->src[scan]) && p->src[scan] != p->delim) {
            scan++;
            scan_col++;
        }
        if (scan < p->src_len && p->quote != 0u && p->src[scan] == p->quote) {
            p->pos = scan;
            p->col = scan_col;
        } else {
            p->pos = scan;
            p->col = scan_col;
        }
    }

    if (p->pos >= p->src_len) {
        /* Input ended after whitespace at start of a field. */
        fflags |= CSV_FIELD_ROW_END;
        p->last_field_len = 0u;
        p->last_field_flags = fflags;
        p->in_row = 0u;
        p->cur_col = 0u;
        p->row_index++;
        p->eof = 1u;
        csv_set_err(CSV_OK, start_line, start_col);
        return CSV_TOK_FIELD;
    }

    c = p->src[p->pos];

    /* Quoted field */
    if (p->quote != 0u && c == p->quote) {
        INT closed = 0;
        fflags |= CSV_FIELD_QUOTED;
        p->pos++;
        p->col++;

        while (p->pos < p->src_len) {
            BYTE ch = p->src[p->pos];
            if (ch == p->quote) {
                if (p->pos + 1u < p->src_len && p->src[p->pos + 1u] == p->quote) {
                    /* Doubled quote -> single literal quote. */
                    csv_emit_byte(out_buf, out_cap, &flen, p->quote, &fflags);
                    fflags |= CSV_FIELD_HAD_ESCAPES;
                    p->pos += 2u;
                    p->col += 2u;
                } else {
                    /* Closing quote. */
                    p->pos++;
                    p->col++;
                    closed = 1;
                    break;
                }
            } else if (ch == (BYTE)'\r') {
                csv_emit_byte(out_buf, out_cap, &flen, (BYTE)'\r', &fflags);
                p->pos++;
                if (p->pos < p->src_len && p->src[p->pos] == (BYTE)'\n') {
                    csv_emit_byte(out_buf, out_cap, &flen, (BYTE)'\n', &fflags);
                    p->pos++;
                }
                p->line++;
                p->col = 1u;
            } else if (ch == (BYTE)'\n') {
                csv_emit_byte(out_buf, out_cap, &flen, (BYTE)'\n', &fflags);
                p->pos++;
                p->line++;
                p->col = 1u;
            } else {
                csv_emit_byte(out_buf, out_cap, &flen, ch, &fflags);
                p->pos++;
                p->col++;
            }
        }

        if (!closed) {
            csv_set_err(CSV_ERR_UNCLOSED_QUOTE, start_line, start_col);
            p->eof = 1u;
            return CSV_ERR_UNCLOSED_QUOTE;
        }

        /* Allow optional trailing whitespace after closing quote if trimming. */
        if (p->flags & CSV_FLAG_TRIM_UNQUOTED) {
            while (p->pos < p->src_len && csv_is_ws(p->src[p->pos]) && p->src[p->pos] != p->delim) {
                p->pos++;
                p->col++;
            }
        }

        /* After closing quote, only delimiter, CR, LF, or EOF are valid. */
        if (p->pos >= p->src_len) {
            fflags |= CSV_FIELD_ROW_END;
            p->in_row = 0u;
            p->cur_col = 0u;
            p->row_index++;
            p->eof = 1u;
        } else if (p->src[p->pos] == p->delim) {
            p->pos++;
            p->col++;
            p->cur_col++;
            if (p->pos >= p->src_len || p->src[p->pos] == (BYTE)'\r' || p->src[p->pos] == (BYTE)'\n') {
                p->pending_empty_field = 1u;
            }
        } else if (p->src[p->pos] == (BYTE)'\r' || p->src[p->pos] == (BYTE)'\n') {
            csv_advance_nl(p);
            fflags |= CSV_FIELD_ROW_END;
            p->in_row = 0u;
            p->cur_col = 0u;
            p->row_index++;
            if (p->pos >= p->src_len) {
                p->eof = 1u;
            }
        } else {
            if (p->flags & CSV_FLAG_STRICT) {
                csv_set_err(CSV_ERR_STRAY_CHAR, p->line, p->col);
                return CSV_ERR_STRAY_CHAR;
            }
            /* Lenient mode: consume until delimiter or newline. */
            while (p->pos < p->src_len) {
                BYTE ch = p->src[p->pos];
                if (ch == p->delim || ch == (BYTE)'\r' || ch == (BYTE)'\n') {
                    break;
                }
                csv_emit_byte(out_buf, out_cap, &flen, ch, &fflags);
                p->pos++;
                p->col++;
            }
            if (p->pos >= p->src_len) {
                fflags |= CSV_FIELD_ROW_END;
                p->in_row = 0u;
                p->cur_col = 0u;
                p->row_index++;
                p->eof = 1u;
            } else if (p->src[p->pos] == p->delim) {
                p->pos++;
                p->col++;
                p->cur_col++;
                if (p->pos >= p->src_len || p->src[p->pos] == (BYTE)'\r' || p->src[p->pos] == (BYTE)'\n') {
                    p->pending_empty_field = 1u;
                }
            } else {
                csv_advance_nl(p);
                fflags |= CSV_FIELD_ROW_END;
                p->in_row = 0u;
                p->cur_col = 0u;
                p->row_index++;
                if (p->pos >= p->src_len) {
                    p->eof = 1u;
                }
            }
        }
    } else {
        /* Unquoted field */
        while (p->pos < p->src_len) {
            BYTE ch = p->src[p->pos];
            if (ch == p->delim) {
                p->pos++;
                p->col++;
                p->cur_col++;
                if (p->pos >= p->src_len || p->src[p->pos] == (BYTE)'\r' || p->src[p->pos] == (BYTE)'\n') {
                    p->pending_empty_field = 1u;
                }
                break;
            }
            if (ch == (BYTE)'\r' || ch == (BYTE)'\n') {
                csv_advance_nl(p);
                fflags |= CSV_FIELD_ROW_END;
                p->in_row = 0u;
                p->cur_col = 0u;
                p->row_index++;
                if (p->pos >= p->src_len) {
                    p->eof = 1u;
                }
                break;
            }
            if (p->quote != 0u && ch == p->quote && (p->flags & CSV_FLAG_STRICT)) {
                csv_set_err(CSV_ERR_UNEXPECTED_QUOTE, p->line, p->col);
                return CSV_ERR_UNEXPECTED_QUOTE;
            }
            csv_emit_byte(out_buf, out_cap, &flen, ch, &fflags);
            p->pos++;
            p->col++;
            if (p->pos >= p->src_len) {
                fflags |= CSV_FIELD_ROW_END;
                p->in_row = 0u;
                p->cur_col = 0u;
                p->row_index++;
                p->eof = 1u;
                break;
            }
        }

        /* Handle empty unquoted field at EOF after trailing delimiter/newline. */
        if (flen == 0u && p->pos >= p->src_len && p->in_row && !p->pending_empty_field) {
            fflags |= CSV_FIELD_ROW_END;
            p->in_row = 0u;
            p->cur_col = 0u;
            p->row_index++;
            p->eof = 1u;
        }

        /* Trim trailing ASCII whitespace on unquoted field if requested. */
        if ((p->flags & CSV_FLAG_TRIM_UNQUOTED) && out_buf && flen > 0u) {
            DWORD stored = (flen <= out_cap) ? flen : out_cap;
            while (stored > 0u && csv_is_ws(out_buf[stored - 1u])) {
                stored--;
                flen--;
            }
        }
    }

    p->last_field_len = flen;
    p->last_field_flags = fflags;
    csv_set_err(CSV_OK, start_line, start_col);
    return CSV_TOK_FIELD;
}

/* ---- Parser public API ---- */

WASM_EXPORT INT csv_parser_init(const BYTE *src, DWORD src_len, BYTE delim, BYTE quote, DWORD flags) {
    DWORD i;
    if (!src && src_len > 0u) {
        csv_set_err(CSV_ERR_PARAM, 0u, 0u);
        return CSV_ERR_PARAM;
    }
    if (!csv_valid_delim_quote(delim, quote)) {
        csv_set_err(CSV_ERR_BAD_DELIM, 0u, 0u);
        return CSV_ERR_BAD_DELIM;
    }
    for (i = 0u; i < CSV_MAX_PARSERS; ++i) {
        if (!g_parsers[i].used) {
            CsvParser *p = &g_parsers[i];
            csv_zero_bytes((BYTE *)p, (DWORD)sizeof(CsvParser));
            p->used = 1u;
            p->delim = delim;
            p->quote = quote;
            p->flags = flags;
            p->src = src;
            p->src_len = src_len;
            csv_reset_parser_state(p);
            csv_set_err(CSV_OK, 1u, 1u);
            return (INT)i;
        }
    }
    csv_set_err(CSV_ERR_NO_FREE_HANDLE, 0u, 0u);
    return CSV_ERR_NO_FREE_HANDLE;
}

WASM_EXPORT INT csv_parser_reset(INT handle) {
    CsvParser *p = csv_get_parser(handle);
    if (!p) {
        return CSV_ERR_HANDLE;
    }
    csv_reset_parser_state(p);
    csv_set_err(CSV_OK, 1u, 1u);
    return CSV_OK;
}

WASM_EXPORT INT csv_parser_free(INT handle) {
    CsvParser *p = csv_get_parser(handle);
    if (!p) {
        return CSV_ERR_HANDLE;
    }
    p->used = 0u;
    csv_set_err(CSV_OK, 0u, 0u);
    return CSV_OK;
}

WASM_EXPORT INT csv_parser_next_field(INT handle, BYTE *out_buf, DWORD out_cap) {
    CsvParser *p = csv_get_parser(handle);
    if (!p) {
        return CSV_ERR_HANDLE;
    }
    return csv_parse_one_field(p, out_buf, out_cap);
}

WASM_EXPORT DWORD csv_parser_last_field_len(INT handle) {
    CsvParser *p = csv_get_parser(handle);
    return p ? p->last_field_len : 0u;
}

WASM_EXPORT DWORD csv_parser_last_field_flags(INT handle) {
    CsvParser *p = csv_get_parser(handle);
    return p ? p->last_field_flags : 0u;
}

WASM_EXPORT DWORD csv_parser_last_field_line(INT handle) {
    CsvParser *p = csv_get_parser(handle);
    return p ? p->last_field_line : 0u;
}

WASM_EXPORT DWORD csv_parser_last_field_col(INT handle) {
    CsvParser *p = csv_get_parser(handle);
    return p ? p->last_field_col : 0u;
}

WASM_EXPORT DWORD csv_parser_pos(INT handle) {
    CsvParser *p = csv_get_parser(handle);
    return p ? p->pos : 0u;
}

WASM_EXPORT DWORD csv_parser_line(INT handle) {
    CsvParser *p = csv_get_parser(handle);
    return p ? p->line : 0u;
}

WASM_EXPORT DWORD csv_parser_row_index(INT handle) {
    CsvParser *p = csv_get_parser(handle);
    return p ? p->row_index : 0u;
}

WASM_EXPORT INT csv_parser_eof(INT handle) {
    CsvParser *p = csv_get_parser(handle);
    return p ? (INT)p->eof : 1;
}

/* ---- Row streaming + header lookup API ---- */

WASM_EXPORT INT csv_parser_next_row(INT handle) {
    CsvParser *p = csv_get_parser(handle);
    DWORD count = 0u;
    DWORD used = 0u;
    if (!p) {
        return CSV_ERR_HANDLE;
    }
    p->row_field_count = 0u;
    p->row_buf_used = 0u;

    for (;;) {
        DWORD avail = (used < CSV_ROW_BUF_CAP) ? (CSV_ROW_BUF_CAP - used) : 0u;
        BYTE *dst = p->row_buf + used;
        INT tok = csv_parse_one_field(p, dst, avail);
        if (tok < 0) {
            return tok;
        }
        if (tok == CSV_TOK_EOF) {
            if (count == 0u) {
                return 0;
            }
            break;
        }
        if (count >= CSV_MAX_COLS) {
            csv_set_err(CSV_ERR_TOO_MANY_COLS, p->last_field_line, p->last_field_col);
            return CSV_ERR_TOO_MANY_COLS;
        }
        if (p->last_field_flags & CSV_FIELD_TRUNCATED) {
            csv_set_err(CSV_ERR_ROW_TOO_LARGE, p->last_field_line, p->last_field_col);
            return CSV_ERR_ROW_TOO_LARGE;
        }
        p->row_off[count] = used;
        p->row_len[count] = p->last_field_len;
        p->row_flags[count] = (BYTE)(p->last_field_flags & 0xFFu);
        used += p->last_field_len;
        count++;
        if (p->last_field_flags & CSV_FIELD_ROW_END) {
            break;
        }
    }

    p->row_field_count = count;
    p->row_buf_used = used;
    csv_set_err(CSV_OK, p->line, p->col);
    return (INT)count;
}

WASM_EXPORT INT csv_parser_read_header(INT handle) {
    CsvParser *p = csv_get_parser(handle);
    DWORD count = 0u;
    DWORD used = 0u;
    if (!p) {
        return CSV_ERR_HANDLE;
    }
    p->has_header = 0u;
    p->header_count = 0u;
    p->header_used = 0u;

    for (;;) {
        DWORD avail = (used < CSV_HEADER_BUF_CAP) ? (CSV_HEADER_BUF_CAP - used) : 0u;
        BYTE *dst = p->header_buf + used;
        INT tok = csv_parse_one_field(p, dst, avail);
        if (tok < 0) {
            return tok;
        }
        if (tok == CSV_TOK_EOF) {
            break;
        }
        if (count >= CSV_MAX_COLS) {
            csv_set_err(CSV_ERR_TOO_MANY_COLS, p->last_field_line, p->last_field_col);
            return CSV_ERR_TOO_MANY_COLS;
        }
        if (p->last_field_flags & CSV_FIELD_TRUNCATED) {
            csv_set_err(CSV_ERR_HEADER_TOO_LARGE, p->last_field_line, p->last_field_col);
            return CSV_ERR_HEADER_TOO_LARGE;
        }
        p->header_off[count] = used;
        p->header_len[count] = p->last_field_len;
        used += p->last_field_len;
        count++;
        if (p->last_field_flags & CSV_FIELD_ROW_END) {
            break;
        }
    }

    p->header_count = count;
    p->header_used = used;
    p->has_header = (count > 0u) ? 1u : 0u;
    csv_set_err(CSV_OK, p->line, p->col);
    return (INT)count;
}

WASM_EXPORT DWORD csv_header_count(INT handle) {
    CsvParser *p = csv_get_parser(handle);
    return p ? p->header_count : 0u;
}

WASM_EXPORT const BYTE *csv_header_name_ptr(INT handle, DWORD col_idx) {
    CsvParser *p = csv_get_parser(handle);
    if (!p || col_idx >= p->header_count) {
        return (const BYTE *)0;
    }
    return p->header_buf + p->header_off[col_idx];
}

WASM_EXPORT DWORD csv_header_name_len(INT handle, DWORD col_idx) {
    CsvParser *p = csv_get_parser(handle);
    if (!p || col_idx >= p->header_count) {
        return 0u;
    }
    return p->header_len[col_idx];
}

WASM_EXPORT INT csv_header_find(INT handle, const BYTE *name, DWORD name_len, INT case_insensitive) {
    CsvParser *p = csv_get_parser(handle);
    DWORD i;
    if (!p || !name) {
        return -1;
    }
    for (i = 0u; i < p->header_count; ++i) {
        if (csv_bytes_eq(p->header_buf + p->header_off[i], p->header_len[i],
                         name, name_len, case_insensitive)) {
            return (INT)i;
        }
    }
    return -1;
}

WASM_EXPORT DWORD csv_row_field_count(INT handle) {
    CsvParser *p = csv_get_parser(handle);
    return p ? p->row_field_count : 0u;
}

WASM_EXPORT const BYTE *csv_row_field_ptr(INT handle, DWORD col_idx) {
    CsvParser *p = csv_get_parser(handle);
    if (!p || col_idx >= p->row_field_count) {
        return (const BYTE *)0;
    }
    return p->row_buf + p->row_off[col_idx];
}

WASM_EXPORT DWORD csv_row_field_len(INT handle, DWORD col_idx) {
    CsvParser *p = csv_get_parser(handle);
    if (!p || col_idx >= p->row_field_count) {
        return 0u;
    }
    return p->row_len[col_idx];
}

WASM_EXPORT DWORD csv_row_field_flags(INT handle, DWORD col_idx) {
    CsvParser *p = csv_get_parser(handle);
    if (!p || col_idx >= p->row_field_count) {
        return 0u;
    }
    return (DWORD)p->row_flags[col_idx];
}

WASM_EXPORT INT csv_row_get_by_name(INT handle, const BYTE *name, DWORD name_len, INT case_insensitive) {
    INT idx = csv_header_find(handle, name, name_len, case_insensitive);
    CsvParser *p;
    if (idx < 0) {
        return -1;
    }
    p = csv_get_parser(handle);
    if (!p || (DWORD)idx >= p->row_field_count) {
        return -1;
    }
    return idx;
}

WASM_EXPORT INT csv_row_copy_by_name(INT handle, const BYTE *name, DWORD name_len,
                                     INT case_insensitive, BYTE *out_buf, DWORD out_cap) {
    INT idx = csv_row_get_by_name(handle, name, name_len, case_insensitive);
    CsvParser *p;
    DWORD flen;
    if (idx < 0) {
        return -1;
    }
    p = csv_get_parser(handle);
    flen = p->row_len[idx];
    if (!out_buf || flen > out_cap) {
        csv_set_err(CSV_ERR_BUF, p->line, p->col);
        return CSV_ERR_BUF;
    }
    csv_copy_bytes(out_buf, p->row_buf + p->row_off[idx], flen);
    return (INT)flen;
}

/* ---- Formula-injection neutralization helpers ---- */

WASM_EXPORT INT csv_is_formula_injection(const BYTE *src, DWORD len) {
    BYTE c;
    if (!src || len == 0u) {
        return 0;
    }
    c = src[0];
    return (c == (BYTE)'=' || c == (BYTE)'+' || c == (BYTE)'-' || c == (BYTE)'@') ? 1 : 0;
}

/* ---- RFC 4180 field serializer (minimal quoting) ---- */

WASM_EXPORT INT csv_field_needs_quoting(const BYTE *src, DWORD len, BYTE delim, BYTE quote, DWORD flags) {
    DWORD i;
    if (flags & CSV_WR_FORCE_QUOTE) {
        return 1;
    }
    if (len == 0u) {
        return (flags & CSV_WR_QUOTE_EMPTY) ? 1 : 0;
    }
    if (!src) {
        return 0;
    }
    if ((flags & CSV_WR_QUOTE_WS) && (csv_is_ws(src[0]) || csv_is_ws(src[len - 1u]))) {
        return 1;
    }
    for (i = 0u; i < len; ++i) {
        BYTE c = src[i];
        if (c == delim || c == (BYTE)'\r' || c == (BYTE)'\n' || (quote != 0u && c == quote)) {
            return 1;
        }
    }
    return 0;
}

WASM_EXPORT INT csv_write_field_size(const BYTE *src, DWORD len, BYTE delim, BYTE quote, DWORD flags) {
    DWORD i;
    DWORD need_prefix = 0u;
    DWORD size = 0u;
    INT do_quote;

    if (!csv_valid_delim_quote(delim, quote)) {
        return CSV_ERR_BAD_DELIM;
    }
    if (!src && len > 0u) {
        return CSV_ERR_PARAM;
    }
    if ((flags & CSV_WR_NEUTRALIZE_FORMULA) && csv_is_formula_injection(src, len)) {
        need_prefix = 1u;
    }
    do_quote = csv_field_needs_quoting(src, len, delim, quote, flags);
    if (do_quote && quote == 0u) {
        do_quote = 0;
    }
    if (do_quote) {
        size += 2u;
    }
    size += need_prefix;
    for (i = 0u; i < len; ++i) {
        if (do_quote && src[i] == quote) {
            size += 2u;
        } else {
            size += 1u;
        }
    }
    return (INT)size;
}

WASM_EXPORT INT csv_write_field(BYTE *out_buf, DWORD out_cap, const BYTE *src, DWORD len,
                                BYTE delim, BYTE quote, DWORD flags) {
    DWORD i;
    DWORD pos = 0u;
    INT need_prefix = 0;
    INT do_quote;

    if (!csv_valid_delim_quote(delim, quote)) {
        csv_set_err(CSV_ERR_BAD_DELIM, 0u, 0u);
        return CSV_ERR_BAD_DELIM;
    }
    if ((!src && len > 0u) || (!out_buf && out_cap > 0u)) {
        csv_set_err(CSV_ERR_PARAM, 0u, 0u);
        return CSV_ERR_PARAM;
    }
    if ((flags & CSV_WR_NEUTRALIZE_FORMULA) && csv_is_formula_injection(src, len)) {
        need_prefix = 1;
    }
    do_quote = csv_field_needs_quoting(src, len, delim, quote, flags);
    if (do_quote && quote == 0u) {
        do_quote = 0;
    }

    if (do_quote) {
        if (pos >= out_cap) {
            csv_set_err(CSV_ERR_BUF, 0u, 0u);
            return CSV_ERR_BUF;
        }
        out_buf[pos++] = quote;
    }
    if (need_prefix) {
        if (pos >= out_cap) {
            csv_set_err(CSV_ERR_BUF, 0u, 0u);
            return CSV_ERR_BUF;
        }
        out_buf[pos++] = (BYTE)'\'';
    }
    for (i = 0u; i < len; ++i) {
        BYTE c = src[i];
        if (do_quote && c == quote) {
            if (pos + 2u > out_cap) {
                csv_set_err(CSV_ERR_BUF, 0u, 0u);
                return CSV_ERR_BUF;
            }
            out_buf[pos++] = quote;
            out_buf[pos++] = quote;
        } else {
            if (pos >= out_cap) {
                csv_set_err(CSV_ERR_BUF, 0u, 0u);
                return CSV_ERR_BUF;
            }
            out_buf[pos++] = c;
        }
    }
    if (do_quote) {
        if (pos >= out_cap) {
            csv_set_err(CSV_ERR_BUF, 0u, 0u);
            return CSV_ERR_BUF;
        }
        out_buf[pos++] = quote;
    }

    csv_set_err(CSV_OK, 0u, 0u);
    return (INT)pos;
}

/* ---- Streaming writer API ---- */

WASM_EXPORT INT csv_writer_init(BYTE *out_buf, DWORD out_cap, BYTE delim, BYTE quote, DWORD flags) {
    DWORD i;
    if (!out_buf && out_cap > 0u) {
        csv_set_err(CSV_ERR_PARAM, 0u, 0u);
        return CSV_ERR_PARAM;
    }
    if (!csv_valid_delim_quote(delim, quote)) {
        csv_set_err(CSV_ERR_BAD_DELIM, 0u, 0u);
        return CSV_ERR_BAD_DELIM;
    }
    for (i = 0u; i < CSV_MAX_WRITERS; ++i) {
        if (!g_writers[i].used) {
            CsvWriter *w = &g_writers[i];
            csv_zero_bytes((BYTE *)w, (DWORD)sizeof(CsvWriter));
            w->used = 1u;
            w->delim = delim;
            w->quote = quote;
            w->flags = flags;
            w->out = out_buf;
            w->cap = out_cap;
            if (flags & CSV_WR_WRITE_BOM) {
                if (out_cap < 3u) {
                    w->used = 0u;
                    csv_set_err(CSV_ERR_BUF, 0u, 0u);
                    return CSV_ERR_BUF;
                }
                w->out[0] = 0xEFu;
                w->out[1] = 0xBBu;
                w->out[2] = 0xBFu;
                w->pos = 3u;
                w->bom_written = 1u;
            }
            csv_set_err(CSV_OK, 0u, 0u);
            return (INT)i;
        }
    }
    csv_set_err(CSV_ERR_NO_FREE_HANDLE, 0u, 0u);
    return CSV_ERR_NO_FREE_HANDLE;
}

WASM_EXPORT INT csv_writer_field(INT handle, const BYTE *src, DWORD len) {
    CsvWriter *w = csv_get_writer(handle);
    INT n;
    if (!w) {
        return CSV_ERR_HANDLE;
    }
    if (w->finished) {
        csv_set_err(CSV_ERR_FINISHED, w->row_count, w->col_count);
        return CSV_ERR_FINISHED;
    }
    if (w->col_count > 0u) {
        if (w->pos >= w->cap) {
            csv_set_err(CSV_ERR_BUF, w->row_count, w->col_count);
            return CSV_ERR_BUF;
        }
        w->out[w->pos++] = w->delim;
    }
    n = csv_write_field(w->out + w->pos, w->cap - w->pos, src, len,
                        w->delim, w->quote, w->flags);
    if (n < 0) {
        return n;
    }
    w->pos += (DWORD)n;
    w->col_count++;
    return n;
}

WASM_EXPORT INT csv_writer_end_row(INT handle) {
    CsvWriter *w = csv_get_writer(handle);
    if (!w) {
        return CSV_ERR_HANDLE;
    }
    if (w->finished) {
        csv_set_err(CSV_ERR_FINISHED, w->row_count, w->col_count);
        return CSV_ERR_FINISHED;
    }
    if (w->flags & CSV_WR_LF) {
        if (w->pos >= w->cap) {
            csv_set_err(CSV_ERR_BUF, w->row_count, w->col_count);
            return CSV_ERR_BUF;
        }
        w->out[w->pos++] = (BYTE)'\n';
    } else {
        if (w->pos + 2u > w->cap) {
            csv_set_err(CSV_ERR_BUF, w->row_count, w->col_count);
            return CSV_ERR_BUF;
        }
        w->out[w->pos++] = (BYTE)'\r';
        w->out[w->pos++] = (BYTE)'\n';
    }
    w->row_count++;
    w->col_count = 0u;
    csv_set_err(CSV_OK, w->row_count, 0u);
    return CSV_OK;
}

WASM_EXPORT INT csv_writer_finish(INT handle) {
    CsvWriter *w = csv_get_writer(handle);
    if (!w) {
        return CSV_ERR_HANDLE;
    }
    w->finished = 1u;
    csv_set_err(CSV_OK, w->row_count, w->col_count);
    return (INT)w->pos;
}

WASM_EXPORT DWORD csv_writer_bytes_written(INT handle) {
    CsvWriter *w = csv_get_writer(handle);
    return w ? w->pos : 0u;
}

WASM_EXPORT DWORD csv_writer_row_count(INT handle) {
    CsvWriter *w = csv_get_writer(handle);
    return w ? w->row_count : 0u;
}

WASM_EXPORT DWORD csv_writer_col_count(INT handle) {
    CsvWriter *w = csv_get_writer(handle);
    return w ? w->col_count : 0u;
}

WASM_EXPORT INT csv_writer_free(INT handle) {
    CsvWriter *w = csv_get_writer(handle);
    if (!w) {
        return CSV_ERR_HANDLE;
    }
    w->used = 0u;
    csv_set_err(CSV_OK, 0u, 0u);
    return CSV_OK;
}

WASM_EXPORT INT csv_write_row_slices(BYTE *out_buf, DWORD out_cap,
                                     const BYTE *data_buf,
                                     const DWORD *offsets, const DWORD *lens,
                                     DWORD field_count,
                                     BYTE delim, BYTE quote, DWORD flags) {
    DWORD i;
    DWORD pos = 0u;
    if (!csv_valid_delim_quote(delim, quote)) {
        return CSV_ERR_BAD_DELIM;
    }
    if (!out_buf && out_cap > 0u) {
        return CSV_ERR_PARAM;
    }
    if (field_count > 0u && (!data_buf || !offsets || !lens)) {
        return CSV_ERR_PARAM;
    }
    for (i = 0u; i < field_count; ++i) {
        INT n;
        if (i > 0u) {
            if (pos >= out_cap) {
                csv_set_err(CSV_ERR_BUF, 0u, i);
                return CSV_ERR_BUF;
            }
            out_buf[pos++] = delim;
        }
        n = csv_write_field(out_buf + pos, out_cap - pos,
                            data_buf + offsets[i], lens[i],
                            delim, quote, flags);
        if (n < 0) {
            return n;
        }
        pos += (DWORD)n;
    }
    if (flags & CSV_WR_LF) {
        if (pos >= out_cap) {
            csv_set_err(CSV_ERR_BUF, 0u, field_count);
            return CSV_ERR_BUF;
        }
        out_buf[pos++] = (BYTE)'\n';
    } else {
        if (pos + 2u > out_cap) {
            csv_set_err(CSV_ERR_BUF, 0u, field_count);
            return CSV_ERR_BUF;
        }
        out_buf[pos++] = (BYTE)'\r';
        out_buf[pos++] = (BYTE)'\n';
    }
    csv_set_err(CSV_OK, 0u, field_count);
    return (INT)pos;
}

/* ---- Whole-document helpers (count, validate, delimiter detect) ---- */

WASM_EXPORT INT csv_count_rows(const BYTE *src, DWORD len, BYTE delim, BYTE quote, DWORD flags) {
    INT h = csv_parser_init(src, len, delim, quote, flags);
    CsvParser *p;
    DWORD rows = 0u;
    if (h < 0) {
        return h;
    }
    p = &g_parsers[h];
    for (;;) {
        INT tok = csv_parse_one_field(p, (BYTE *)0, 0u);
        if (tok < 0) {
            p->used = 0u;
            return tok;
        }
        if (tok == CSV_TOK_EOF) {
            break;
        }
        if (p->last_field_flags & CSV_FIELD_ROW_END) {
            rows++;
        }
    }
    p->used = 0u;
    csv_set_err(CSV_OK, 0u, 0u);
    return (INT)rows;
}

WASM_EXPORT INT csv_validate(const BYTE *src, DWORD len, BYTE delim, BYTE quote, DWORD flags) {
    INT rows = csv_count_rows(src, len, delim, quote, flags);
    return (rows < 0) ? rows : CSV_OK;
}

WASM_EXPORT BYTE csv_detect_delimiter(const BYTE *src, DWORD len, DWORD max_lines) {
    static const BYTE candidates[4] = {
        CSV_DELIM_COMMA, CSV_DELIM_TAB, CSV_DELIM_SEMICOLON, CSV_DELIM_PIPE
    };
    DWORD start = csv_skip_utf8_bom(src, len);
    DWORD best_idx = 0u;
    INT best_score = -1;
    DWORD ci;

    if (!src || len == 0u) {
        return CSV_DELIM_COMMA;
    }
    if (max_lines == 0u) {
        max_lines = 10u;
    }

    for (ci = 0u; ci < 4u; ++ci) {
        BYTE delim = candidates[ci];
        DWORD pos = start;
        DWORD lines = 0u;
        DWORD total_hits = 0u;
        DWORD consistent = 0u;
        DWORD prev_hits = 0u;
        DWORD line_hits = 0u;
        INT in_quote = 0;

        while (pos < len && lines < max_lines) {
            BYTE ch = src[pos];
            if (in_quote) {
                if (ch == CSV_QUOTE_DOUBLE) {
                    if (pos + 1u < len && src[pos + 1u] == CSV_QUOTE_DOUBLE) {
                        pos += 2u;
                        continue;
                    }
                    in_quote = 0;
                }
                pos++;
                continue;
            }
            if (ch == CSV_QUOTE_DOUBLE) {
                in_quote = 1;
                pos++;
                continue;
            }
            if (ch == delim) {
                line_hits++;
                pos++;
                continue;
            }
            if (ch == (BYTE)'\r' || ch == (BYTE)'\n') {
                if (ch == (BYTE)'\r' && pos + 1u < len && src[pos + 1u] == (BYTE)'\n') {
                    pos += 2u;
                } else {
                    pos++;
                }
                if (line_hits > 0u) {
                    total_hits += line_hits;
                    if (lines > 0u && line_hits == prev_hits) {
                        consistent++;
                    }
                }
                prev_hits = line_hits;
                line_hits = 0u;
                lines++;
                continue;
            }
            pos++;
        }
        if (pos >= len && line_hits > 0u) {
            total_hits += line_hits;
            if (lines > 0u && line_hits == prev_hits) {
                consistent++;
            }
        }
        {
            INT score = (INT)(total_hits + consistent * 4u);
            if (score > best_score) {
                best_score = score;
                best_idx = ci;
            }
        }
    }

    return candidates[best_idx];
}
