/*
 * Standalone freestanding wasm32 linear-time Thompson NFA regular expression
 * engine (no backtracking ReDoS; O(text_len * state_count) worst-case).
 *
 * Backing use:
 *   - findstr.exe / script engine regular expression matching
 *
 * Supported syntax:
 *   - Literals (8-bit bytes)
 *   - Dot wildcard: '.' (matches any byte except '\n', or any byte with
 *     RX_FLAG_DOTALL)
 *   - Escapes: \., \\, \d, \D, \w, \W, \s, \S, \n, \r, \t, \f, \v, \0,
 *     and escaped metacharacters (\^, \$, \*, \+, \?, \(, \), \[, \], \{, \}, \|)
 *   - Character classes: [abc], [a-z], [^...], leading ']' or '-', trailing '-',
 *     and escapes inside classes (\d, \D, \w, \W, \s, \S, \n, \r, \t, \f, \v,
 *     \0, \\, \], \-, \^)
 *   - Anchors: ^, $ (with optional RX_FLAG_MULTILINE for '\n' line boundaries)
 *   - Quantifiers: *, +, ?, {m}, {m,}, {m,n} (and optional lazy '?' suffix)
 *   - Alternation: |
 *   - Grouping: (...) and non-capturing (?:...)
 *   - Case-insensitive matching: RX_FLAG_ICASE (ASCII A-Z / a-z)
 *
 * Algorithm:
 *   - Recursive-descent parser compiling directly into Thompson NFA bytecode.
 *   - Bounded {m}/{m,}/{m,n} quantifiers emit fresh atom fragments by
 *     re-parsing the atom slice, avoiding graph-cloning bugs.
 *   - Single-pass Thompson NFA simulation using two static generation-stamped
 *     state lists and an explicit iterative epsilon-closure stack.
 *   - Because active states stay ordered by ascending start_pos, every state
 *     is visited at most once per input byte, guaranteeing O(n * m) time and
 *     exact leftmost-longest (start, length) results.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - All 8-bit character parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;

/* ---- Status / error codes ---- */

#define RX_OK               0
#define RX_NO_MATCH         0
#define RX_MATCH            1

#define RX_ERR_INVALID      (-1)
#define RX_ERR_SYNTAX       (-2)
#define RX_ERR_TOO_COMPLEX  (-3)
#define RX_ERR_UNTERM_CLASS (-4)
#define RX_ERR_UNTERM_GROUP (-5)
#define RX_ERR_BAD_ESCAPE   (-6)
#define RX_ERR_BAD_QUANT    (-7)
#define RX_ERR_BAD_RANGE    (-8)
#define RX_ERR_NO_MEM       (-9)
#define RX_ERR_NOT_COMPILED (-10)

/* ---- Compile flags ---- */

#define RX_FLAG_NONE        0x00u
#define RX_FLAG_ICASE       0x01u
#define RX_FLAG_MULTILINE   0x02u
#define RX_FLAG_DOTALL      0x04u
#define RX_FLAG_FULL_MATCH  0x08u

/* ---- Limits ---- */

#define RX_MAX_STATES       2048u
#define RX_MAX_CLASSES      128u
#define RX_MAX_PAT_LEN      4096u
#define RX_MAX_REPEAT       64u
#define RX_MAX_DEPTH        48u
#define RX_SCRATCH_SIZE     65536u
#define RX_NONE             0xFFFFFFFFu

/* ---- NFA opcodes ---- */

#define OP_MATCH            0u
#define OP_LIT              1u
#define OP_DOT              2u
#define OP_CLASS            3u
#define OP_SPLIT            4u
#define OP_JMP              5u
#define OP_BOL              6u
#define OP_EOL              7u
#define OP_NOP              8u

/* ---- Internal structures ---- */

typedef struct {
    DWORD op;
    DWORD data;  /* literal byte for OP_LIT, class index for OP_CLASS */
    DWORD out;
    DWORD out1;
} RX_STATE;

typedef struct {
    BYTE bits[32];
} RX_CLASS;

typedef struct {
    DWORD start;
    DWORD patch; /* linked list of state indices/slots? Use explicit patch pool */
} RX_FRAG;

typedef struct {
    DWORD state_idx;
    DWORD field; /* 0 = out, 1 = out1 */
    DWORD next;  /* next patch entry, or RX_NONE */
} RX_PATCH;

#define RX_MAX_PATCHES      4096u

typedef struct {
    DWORD states[RX_MAX_STATES];
    DWORD start_pos[RX_MAX_STATES];
    DWORD gen[RX_MAX_STATES];
    DWORD count;
} RX_LIST;

typedef struct {
    DWORD state;
    DWORD start_pos;
} RX_EPS_ITEM;

typedef struct {
    const BYTE *pat;
    DWORD len;
    DWORD pos;
    DWORD flags;
    DWORD depth;
    int32_t err;
} RX_PARSER;

/* ---- Static state (avoids wasm32 64 KiB stack pressure) ---- */

static BYTE        g_scratch[RX_SCRATCH_SIZE];
static BYTE        g_pat_buf[RX_MAX_PAT_LEN];
static RX_STATE    g_states[RX_MAX_STATES];
static RX_CLASS    g_classes[RX_MAX_CLASSES];
static RX_PATCH    g_patches[RX_MAX_PATCHES];

static RX_LIST     g_list_a;
static RX_LIST     g_list_b;
static RX_LIST     g_active;
static RX_EPS_ITEM g_eps_stack[RX_MAX_STATES];
static DWORD       g_eps_gen[RX_MAX_STATES];

static DWORD       g_state_count = 0u;
static DWORD       g_class_count = 0u;
static DWORD       g_patch_count = 0u;
static DWORD       g_start_state = RX_NONE;
static DWORD       g_compiled = 0u;
static DWORD       g_compile_flags = 0u;
static DWORD       g_cur_gen = 1u;

static DWORD       g_last_start = 0u;
static DWORD       g_last_length = 0u;
static DWORD       g_last_steps = 0u;
static int32_t     g_last_error = RX_OK;

/* ---- Freestanding byte helpers ---- */

INTERNAL BYTE rx_to_lower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

INTERNAL BYTE rx_to_upper(BYTE c) {
    if (c >= (BYTE)'a' && c <= (BYTE)'z') {
        return (BYTE)(c - 32u);
    }
    return c;
}

INTERNAL int rx_is_digit(BYTE c) {
    return (c >= (BYTE)'0' && c <= (BYTE)'9');
}

INTERNAL int rx_is_word(BYTE c) {
    return ((c >= (BYTE)'a' && c <= (BYTE)'z') ||
            (c >= (BYTE)'A' && c <= (BYTE)'Z') ||
            (c >= (BYTE)'0' && c <= (BYTE)'9') ||
            c == (BYTE)'_');
}

INTERNAL int rx_is_space(BYTE c) {
    return (c == (BYTE)' ' || c == (BYTE)'\t' || c == (BYTE)'\n' ||
            c == (BYTE)'\r' || c == (BYTE)'\f' || c == (BYTE)'\v');
}

INTERNAL void rx_zero_bytes(BYTE *dst, DWORD n) {
    DWORD i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void rx_copy_bytes(BYTE *dst, const BYTE *src, DWORD n) {
    DWORD i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

INTERNAL void rx_class_set(RX_CLASS *cls, BYTE c, DWORD icase) {
    cls->bits[c >> 3u] |= (BYTE)(1u << (c & 7u));
    if (icase) {
        BYTE lo = rx_to_lower(c);
        BYTE hi = rx_to_upper(c);
        cls->bits[lo >> 3u] |= (BYTE)(1u << (lo & 7u));
        cls->bits[hi >> 3u] |= (BYTE)(1u << (hi & 7u));
    }
}

INTERNAL int rx_class_test(const RX_CLASS *cls, BYTE c) {
    return (cls->bits[c >> 3u] & (BYTE)(1u << (c & 7u))) != 0;
}

INTERNAL void rx_class_invert(RX_CLASS *cls) {
    DWORD i;
    for (i = 0u; i < 32u; i++) {
        cls->bits[i] = (BYTE)(~cls->bits[i]);
    }
}

INTERNAL void rx_class_add_shorthand(RX_CLASS *cls, BYTE code) {
    DWORD b;
    for (b = 0u; b < 256u; b++) {
        BYTE c = (BYTE)b;
        int match = 0;
        switch (code) {
            case 'd': match = rx_is_digit(c); break;
            case 'D': match = !rx_is_digit(c); break;
            case 'w': match = rx_is_word(c); break;
            case 'W': match = !rx_is_word(c); break;
            case 's': match = rx_is_space(c); break;
            case 'S': match = !rx_is_space(c); break;
            default: break;
        }
        if (match) {
            cls->bits[b >> 3u] |= (BYTE)(1u << (b & 7u));
        }
    }
}

/* ---- NFA builder helpers ---- */

INTERNAL DWORD rx_alloc_state(RX_PARSER *p, DWORD op, DWORD data) {
    DWORD idx;
    if (g_state_count >= RX_MAX_STATES) {
        p->err = RX_ERR_TOO_COMPLEX;
        return RX_NONE;
    }
    idx = g_state_count++;
    g_states[idx].op = op;
    g_states[idx].data = data;
    g_states[idx].out = RX_NONE;
    g_states[idx].out1 = RX_NONE;
    return idx;
}

INTERNAL DWORD rx_alloc_class(RX_PARSER *p) {
    DWORD idx;
    if (g_class_count >= RX_MAX_CLASSES) {
        p->err = RX_ERR_TOO_COMPLEX;
        return RX_NONE;
    }
    idx = g_class_count++;
    rx_zero_bytes(g_classes[idx].bits, 32u);
    return idx;
}

INTERNAL DWORD rx_patch_list1(RX_PARSER *p, DWORD state_idx, DWORD field) {
    DWORD idx;
    if (g_patch_count >= RX_MAX_PATCHES) {
        p->err = RX_ERR_TOO_COMPLEX;
        return RX_NONE;
    }
    idx = g_patch_count++;
    g_patches[idx].state_idx = state_idx;
    g_patches[idx].field = field;
    g_patches[idx].next = RX_NONE;
    return idx;
}

INTERNAL DWORD rx_patch_append(DWORD a, DWORD b) {
    DWORD cur;
    if (a == RX_NONE) {
        return b;
    }
    if (b == RX_NONE) {
        return a;
    }
    cur = a;
    while (g_patches[cur].next != RX_NONE) {
        cur = g_patches[cur].next;
    }
    g_patches[cur].next = b;
    return a;
}

INTERNAL void rx_patch(DWORD list, DWORD target) {
    DWORD cur = list;
    while (cur != RX_NONE) {
        DWORD s = g_patches[cur].state_idx;
        if (g_patches[cur].field == 0u) {
            g_states[s].out = target;
        } else {
            g_states[s].out1 = target;
        }
        cur = g_patches[cur].next;
    }
}

/* ---- Forward declarations for recursive-descent parser ---- */

INTERNAL RX_FRAG rx_parse_alt(RX_PARSER *p);
INTERNAL RX_FRAG rx_parse_concat(RX_PARSER *p);
INTERNAL RX_FRAG rx_parse_atom(RX_PARSER *p);

INTERNAL RX_FRAG rx_empty_frag(RX_PARSER *p) {
    RX_FRAG f;
    DWORD s = rx_alloc_state(p, OP_NOP, 0u);
    f.start = s;
    f.patch = (s == RX_NONE) ? RX_NONE : rx_patch_list1(p, s, 0u);
    return f;
}

INTERNAL int rx_is_shorthand(BYTE c) {
    return (c == (BYTE)'d' || c == (BYTE)'D' ||
            c == (BYTE)'w' || c == (BYTE)'W' ||
            c == (BYTE)'s' || c == (BYTE)'S');
}

INTERNAL int rx_decode_escape(BYTE esc, BYTE *out_byte) {
    switch (esc) {
        case 'n': *out_byte = (BYTE)'\n'; return 1;
        case 'r': *out_byte = (BYTE)'\r'; return 1;
        case 't': *out_byte = (BYTE)'\t'; return 1;
        case 'f': *out_byte = (BYTE)'\f'; return 1;
        case 'v': *out_byte = (BYTE)'\v'; return 1;
        case '0': *out_byte = 0u; return 1;
        case '\\': case '.': case '^': case '$':
        case '*': case '+': case '?':
        case '(': case ')': case '[': case ']':
        case '{': case '}': case '|': case '-':
            *out_byte = esc;
            return 1;
        default:
            return 0;
    }
}

INTERNAL RX_FRAG rx_parse_class(RX_PARSER *p) {
    RX_FRAG f;
    DWORD cls_idx;
    DWORD s;
    int negated = 0;
    int first = 1;
    DWORD icase = (p->flags & RX_FLAG_ICASE) ? 1u : 0u;

    f.start = RX_NONE;
    f.patch = RX_NONE;

    if (p->pos >= p->len || p->pat[p->pos] != (BYTE)'[') {
        p->err = RX_ERR_SYNTAX;
        return f;
    }
    p->pos++; /* skip '[' */

    cls_idx = rx_alloc_class(p);
    if (cls_idx == RX_NONE) {
        return f;
    }

    if (p->pos < p->len && p->pat[p->pos] == (BYTE)'^') {
        negated = 1;
        p->pos++;
    }

    while (p->pos < p->len) {
        BYTE c = p->pat[p->pos];
        BYTE ch = 0u;
        int is_shorthand = 0;
        BYTE shorthand = 0u;

        if (c == (BYTE)']' && !first) {
            p->pos++; /* skip ']' */
            if (negated) {
                rx_class_invert(&g_classes[cls_idx]);
            }
            s = rx_alloc_state(p, OP_CLASS, cls_idx);
            f.start = s;
            f.patch = (s == RX_NONE) ? RX_NONE : rx_patch_list1(p, s, 0u);
            return f;
        }
        first = 0;

        if (c == (BYTE)'\\') {
            p->pos++;
            if (p->pos >= p->len) {
                p->err = RX_ERR_UNTERM_CLASS;
                return f;
            }
            c = p->pat[p->pos++];
            if (rx_is_shorthand(c)) {
                is_shorthand = 1;
                shorthand = c;
            } else if (!rx_decode_escape(c, &ch)) {
                p->err = RX_ERR_BAD_ESCAPE;
                return f;
            }
        } else {
            ch = c;
            p->pos++;
        }

        if (is_shorthand) {
            rx_class_add_shorthand(&g_classes[cls_idx], shorthand);
            continue;
        }

        /* Check for range a-z (only when next is '-' and char after '-' is not ']') */
        if (p->pos + 1u < p->len && p->pat[p->pos] == (BYTE)'-' &&
            p->pat[p->pos + 1u] != (BYTE)']') {
            BYTE end_ch = 0u;
            DWORD v;
            p->pos++; /* skip '-' */
            if (p->pat[p->pos] == (BYTE)'\\') {
                BYTE esc;
                p->pos++;
                if (p->pos >= p->len) {
                    p->err = RX_ERR_UNTERM_CLASS;
                    return f;
                }
                esc = p->pat[p->pos++];
                if (rx_is_shorthand(esc) || !rx_decode_escape(esc, &end_ch)) {
                    p->err = RX_ERR_BAD_RANGE;
                    return f;
                }
            } else {
                end_ch = p->pat[p->pos++];
            }
            if (end_ch < ch) {
                p->err = RX_ERR_BAD_RANGE;
                return f;
            }
            for (v = (DWORD)ch; v <= (DWORD)end_ch; v++) {
                rx_class_set(&g_classes[cls_idx], (BYTE)v, icase);
            }
        } else {
            rx_class_set(&g_classes[cls_idx], ch, icase);
        }
    }

    p->err = RX_ERR_UNTERM_CLASS;
    return f;
}

INTERNAL RX_FRAG rx_parse_escape(RX_PARSER *p) {
    RX_FRAG f;
    BYTE esc;
    BYTE ch = 0u;
    DWORD s;

    f.start = RX_NONE;
    f.patch = RX_NONE;

    p->pos++; /* skip '\\' */
    if (p->pos >= p->len) {
        p->err = RX_ERR_BAD_ESCAPE;
        return f;
    }
    esc = p->pat[p->pos++];

    if (rx_is_shorthand(esc)) {
        DWORD cls_idx = rx_alloc_class(p);
        if (cls_idx == RX_NONE) {
            return f;
        }
        rx_class_add_shorthand(&g_classes[cls_idx], esc);
        s = rx_alloc_state(p, OP_CLASS, cls_idx);
        f.start = s;
        f.patch = (s == RX_NONE) ? RX_NONE : rx_patch_list1(p, s, 0u);
        return f;
    }

    if (!rx_decode_escape(esc, &ch)) {
        p->err = RX_ERR_BAD_ESCAPE;
        return f;
    }

    if (p->flags & RX_FLAG_ICASE) {
        ch = rx_to_lower(ch);
    }
    s = rx_alloc_state(p, OP_LIT, (DWORD)ch);
    f.start = s;
    f.patch = (s == RX_NONE) ? RX_NONE : rx_patch_list1(p, s, 0u);
    return f;
}

INTERNAL RX_FRAG rx_parse_atom(RX_PARSER *p) {
    RX_FRAG f;
    BYTE c;
    DWORD s;

    f.start = RX_NONE;
    f.patch = RX_NONE;

    if (p->pos >= p->len) {
        p->err = RX_ERR_SYNTAX;
        return f;
    }

    c = p->pat[p->pos];
    switch (c) {
        case '(':
            if (p->depth >= RX_MAX_DEPTH) {
                p->err = RX_ERR_TOO_COMPLEX;
                return f;
            }
            p->pos++; /* skip '(' */
            if (p->pos + 1u < p->len && p->pat[p->pos] == (BYTE)'?' &&
                p->pat[p->pos + 1u] == (BYTE)':') {
                p->pos += 2u; /* skip '?:' */
            }
            p->depth++;
            f = rx_parse_alt(p);
            p->depth--;
            if (p->err != RX_OK) {
                return f;
            }
            if (p->pos >= p->len || p->pat[p->pos] != (BYTE)')') {
                p->err = RX_ERR_UNTERM_GROUP;
                return f;
            }
            p->pos++; /* skip ')' */
            return f;

        case '[':
            return rx_parse_class(p);

        case '\\':
            return rx_parse_escape(p);

        case '.':
            p->pos++;
            s = rx_alloc_state(p, OP_DOT, 0u);
            f.start = s;
            f.patch = (s == RX_NONE) ? RX_NONE : rx_patch_list1(p, s, 0u);
            return f;

        case '^':
            p->pos++;
            s = rx_alloc_state(p, OP_BOL, 0u);
            f.start = s;
            f.patch = (s == RX_NONE) ? RX_NONE : rx_patch_list1(p, s, 0u);
            return f;

        case '$':
            p->pos++;
            s = rx_alloc_state(p, OP_EOL, 0u);
            f.start = s;
            f.patch = (s == RX_NONE) ? RX_NONE : rx_patch_list1(p, s, 0u);
            return f;

        case '*':
        case '+':
        case '?':
        case ')':
        case '|':
            p->err = RX_ERR_SYNTAX;
            return f;

        default:
            p->pos++;
            if (p->flags & RX_FLAG_ICASE) {
                c = rx_to_lower(c);
            }
            s = rx_alloc_state(p, OP_LIT, (DWORD)c);
            f.start = s;
            f.patch = (s == RX_NONE) ? RX_NONE : rx_patch_list1(p, s, 0u);
            return f;
    }
}

INTERNAL RX_FRAG rx_apply_star(RX_PARSER *p, RX_FRAG atom) {
    RX_FRAG f;
    DWORD s = rx_alloc_state(p, OP_SPLIT, 0u);
    if (s == RX_NONE) {
        f.start = RX_NONE;
        f.patch = RX_NONE;
        return f;
    }
    g_states[s].out = atom.start;
    rx_patch(atom.patch, s);
    f.start = s;
    f.patch = rx_patch_list1(p, s, 1u);
    return f;
}

INTERNAL RX_FRAG rx_apply_plus(RX_PARSER *p, RX_FRAG atom) {
    RX_FRAG f;
    DWORD s = rx_alloc_state(p, OP_SPLIT, 0u);
    if (s == RX_NONE) {
        f.start = RX_NONE;
        f.patch = RX_NONE;
        return f;
    }
    g_states[s].out = atom.start;
    rx_patch(atom.patch, s);
    f.start = atom.start;
    f.patch = rx_patch_list1(p, s, 1u);
    return f;
}

INTERNAL RX_FRAG rx_apply_quest(RX_PARSER *p, RX_FRAG atom) {
    RX_FRAG f;
    DWORD s = rx_alloc_state(p, OP_SPLIT, 0u);
    if (s == RX_NONE) {
        f.start = RX_NONE;
        f.patch = RX_NONE;
        return f;
    }
    g_states[s].out = atom.start;
    f.start = s;
    f.patch = rx_patch_append(atom.patch, rx_patch_list1(p, s, 1u));
    return f;
}

INTERNAL RX_FRAG rx_concat_frags(RX_FRAG a, RX_FRAG b) {
    RX_FRAG f;
    if (a.start == RX_NONE) {
        return b;
    }
    if (b.start == RX_NONE) {
        return a;
    }
    rx_patch(a.patch, b.start);
    f.start = a.start;
    f.patch = b.patch;
    return f;
}

/* Parse {m}, {m,}, or {m,n}. Returns 1 if valid quantifier parsed, 0 if literal '{'. */
INTERNAL int rx_try_parse_brace(RX_PARSER *p, DWORD *out_min, DWORD *out_max, int *out_unbounded) {
    DWORD save_pos = p->pos;
    DWORD min_v = 0u;
    DWORD max_v = 0u;
    int has_min = 0;
    int has_max = 0;
    int unbounded = 0;

    if (p->pos >= p->len || p->pat[p->pos] != (BYTE)'{') {
        return 0;
    }
    p->pos++; /* skip '{' */

    while (p->pos < p->len && rx_is_digit(p->pat[p->pos])) {
        has_min = 1;
        min_v = min_v * 10u + (DWORD)(p->pat[p->pos] - (BYTE)'0');
        if (min_v > RX_MAX_REPEAT) {
            p->err = RX_ERR_BAD_QUANT;
            return 0;
        }
        p->pos++;
    }
    if (!has_min) {
        /* Treat as literal '{' */
        p->pos = save_pos;
        return 0;
    }

    if (p->pos < p->len && p->pat[p->pos] == (BYTE)',') {
        p->pos++;
        while (p->pos < p->len && rx_is_digit(p->pat[p->pos])) {
            has_max = 1;
            max_v = max_v * 10u + (DWORD)(p->pat[p->pos] - (BYTE)'0');
            if (max_v > RX_MAX_REPEAT) {
                p->err = RX_ERR_BAD_QUANT;
                return 0;
            }
            p->pos++;
        }
        if (!has_max) {
            unbounded = 1;
        }
    } else {
        max_v = min_v;
    }

    if (p->pos >= p->len || p->pat[p->pos] != (BYTE)'}') {
        p->pos = save_pos;
        return 0;
    }
    p->pos++; /* skip '}' */

    if (!unbounded && max_v < min_v) {
        p->err = RX_ERR_BAD_QUANT;
        return 0;
    }

    *out_min = min_v;
    *out_max = max_v;
    *out_unbounded = unbounded;
    return 1;
}

INTERNAL RX_FRAG rx_reparse_atom(RX_PARSER *p, DWORD atom_start, DWORD atom_end) {
    RX_PARSER sub;
    sub.pat = p->pat;
    sub.len = atom_end;
    sub.pos = atom_start;
    sub.flags = p->flags;
    sub.depth = p->depth;
    sub.err = RX_OK;
    RX_FRAG f = rx_parse_atom(&sub);
    if (sub.err != RX_OK) {
        p->err = sub.err;
    }
    return f;
}

INTERNAL RX_FRAG rx_parse_piece(RX_PARSER *p) {
    DWORD atom_start = p->pos;
    DWORD atom_end;
    RX_FRAG atom = rx_parse_atom(p);
    if (p->err != RX_OK) {
        return atom;
    }
    atom_end = p->pos;

    if (p->pos < p->len) {
        BYTE q = p->pat[p->pos];
        if (q == (BYTE)'*') {
            p->pos++;
            if (p->pos < p->len && p->pat[p->pos] == (BYTE)'?') {
                p->pos++; /* accept lazy suffix */
            }
            return rx_apply_star(p, atom);
        }
        if (q == (BYTE)'+') {
            p->pos++;
            if (p->pos < p->len && p->pat[p->pos] == (BYTE)'?') {
                p->pos++;
            }
            return rx_apply_plus(p, atom);
        }
        if (q == (BYTE)'?') {
            p->pos++;
            if (p->pos < p->len && p->pat[p->pos] == (BYTE)'?') {
                p->pos++;
            }
            return rx_apply_quest(p, atom);
        }
        if (q == (BYTE)'{') {
            DWORD min_v = 0u;
            DWORD max_v = 0u;
            int unbounded = 0;
            if (rx_try_parse_brace(p, &min_v, &max_v, &unbounded)) {
                RX_FRAG acc;
                DWORD i;
                if (p->pos < p->len && p->pat[p->pos] == (BYTE)'?') {
                    p->pos++; /* accept lazy suffix */
                }
                if (unbounded) {
                    if (min_v == 0u) {
                        return rx_apply_star(p, atom);
                    }
                    acc = atom;
                    for (i = 1u; i < min_v; i++) {
                        RX_FRAG copy = rx_reparse_atom(p, atom_start, atom_end);
                        if (p->err != RX_OK) {
                            return copy;
                        }
                        if (i == min_v - 1u) {
                            copy = rx_apply_plus(p, copy);
                            if (p->err != RX_OK) {
                                return copy;
                            }
                        }
                        acc = rx_concat_frags(acc, copy);
                    }
                    if (min_v == 1u) {
                        return rx_apply_plus(p, acc);
                    }
                    return acc;
                }
                if (max_v == 0u) {
                    /* {0} or {0,0}: emit empty fragment */
                    return rx_empty_frag(p);
                }
                if (min_v == 0u) {
                    acc = rx_apply_quest(p, atom);
                    if (p->err != RX_OK) {
                        return acc;
                    }
                    for (i = 1u; i < max_v; i++) {
                        RX_FRAG copy = rx_reparse_atom(p, atom_start, atom_end);
                        if (p->err != RX_OK) {
                            return copy;
                        }
                        copy = rx_apply_quest(p, copy);
                        if (p->err != RX_OK) {
                            return copy;
                        }
                        acc = rx_concat_frags(acc, copy);
                    }
                    return acc;
                }
                acc = atom;
                for (i = 1u; i < min_v; i++) {
                    RX_FRAG copy = rx_reparse_atom(p, atom_start, atom_end);
                    if (p->err != RX_OK) {
                        return copy;
                    }
                    acc = rx_concat_frags(acc, copy);
                }
                for (i = min_v; i < max_v; i++) {
                    RX_FRAG copy = rx_reparse_atom(p, atom_start, atom_end);
                    if (p->err != RX_OK) {
                        return copy;
                    }
                    copy = rx_apply_quest(p, copy);
                    if (p->err != RX_OK) {
                        return copy;
                    }
                    acc = rx_concat_frags(acc, copy);
                }
                return acc;
            }
            if (p->err != RX_OK) {
                return atom;
            }
        }
    }

    return atom;
}

INTERNAL RX_FRAG rx_parse_concat(RX_PARSER *p) {
    RX_FRAG acc;
    int have = 0;

    acc.start = RX_NONE;
    acc.patch = RX_NONE;

    while (p->pos < p->len) {
        BYTE c = p->pat[p->pos];
        RX_FRAG piece;
        if (c == (BYTE)'|' || c == (BYTE)')') {
            break;
        }
        piece = rx_parse_piece(p);
        if (p->err != RX_OK) {
            return piece;
        }
        if (!have) {
            acc = piece;
            have = 1;
        } else {
            acc = rx_concat_frags(acc, piece);
        }
    }

    if (!have) {
        return rx_empty_frag(p);
    }
    return acc;
}

INTERNAL RX_FRAG rx_parse_alt(RX_PARSER *p) {
    RX_FRAG lhs = rx_parse_concat(p);
    if (p->err != RX_OK) {
        return lhs;
    }

    while (p->pos < p->len && p->pat[p->pos] == (BYTE)'|') {
        RX_FRAG rhs;
        DWORD s;
        p->pos++; /* skip '|' */
        rhs = rx_parse_concat(p);
        if (p->err != RX_OK) {
            return rhs;
        }
        s = rx_alloc_state(p, OP_SPLIT, 0u);
        if (s == RX_NONE) {
            return rhs;
        }
        g_states[s].out = lhs.start;
        g_states[s].out1 = rhs.start;
        lhs.start = s;
        lhs.patch = rx_patch_append(lhs.patch, rhs.patch);
    }

    return lhs;
}

/* ---- Thompson NFA simulation ---- */

INTERNAL DWORD rx_next_gen(void) {
    g_cur_gen++;
    if (g_cur_gen == 0u) {
        DWORD i;
        for (i = 0u; i < RX_MAX_STATES; i++) {
            g_list_a.gen[i] = 0u;
            g_list_b.gen[i] = 0u;
            g_active.gen[i] = 0u;
            g_eps_gen[i] = 0u;
        }
        g_cur_gen = 1u;
    }
    return g_cur_gen;
}

INTERNAL int rx_check_bol(const BYTE *text, DWORD pos, DWORD flags) {
    if (pos == 0u) {
        return 1;
    }
    if ((flags & RX_FLAG_MULTILINE) && text[pos - 1u] == (BYTE)'\n') {
        return 1;
    }
    return 0;
}

INTERNAL int rx_check_eol(const BYTE *text, DWORD text_len, DWORD pos, DWORD flags) {
    if (pos == text_len) {
        return 1;
    }
    if ((flags & RX_FLAG_MULTILINE) && text[pos] == (BYTE)'\n') {
        return 1;
    }
    return 0;
}

INTERNAL void rx_add_raw(RX_LIST *dst, DWORD state, DWORD start_pos, DWORD gen) {
    if (state == RX_NONE) {
        return;
    }
    if (dst->gen[state] == gen) {
        return;
    }
    dst->gen[state] = gen;
    dst->start_pos[state] = start_pos;
    dst->states[dst->count++] = state;
}

/*
 * Expand epsilon transitions starting from (seed_state, seed_start) at byte
 * position `pos`. Appends reachable consuming states to `active` and updates
 * best match coordinates if OP_MATCH is reached.
 *
 * Caller must expand seeds in ascending start_pos order so deduplication
 * preserves the smallest start_pos for every state in O(m) time.
 */
INTERNAL void rx_expand_eps(
    const BYTE *text,
    DWORD text_len,
    DWORD pos,
    DWORD seed_state,
    DWORD seed_start,
    DWORD gen,
    RX_LIST *active,
    int *have_match,
    DWORD *best_start,
    DWORD *best_end
) {
    DWORD sp = 0u;
    if (seed_state == RX_NONE) {
        return;
    }
    if (g_eps_gen[seed_state] == gen) {
        return;
    }
    g_eps_gen[seed_state] = gen;
    g_eps_stack[sp].state = seed_state;
    g_eps_stack[sp].start_pos = seed_start;
    sp++;

    while (sp > 0u) {
        RX_EPS_ITEM item = g_eps_stack[--sp];
        const RX_STATE *st = &g_states[item.state];
        g_last_steps++;

        switch (st->op) {
            case OP_SPLIT:
                if (st->out != RX_NONE && g_eps_gen[st->out] != gen) {
                    g_eps_gen[st->out] = gen;
                    g_eps_stack[sp].state = st->out;
                    g_eps_stack[sp].start_pos = item.start_pos;
                    sp++;
                }
                if (st->out1 != RX_NONE && g_eps_gen[st->out1] != gen) {
                    g_eps_gen[st->out1] = gen;
                    g_eps_stack[sp].state = st->out1;
                    g_eps_stack[sp].start_pos = item.start_pos;
                    sp++;
                }
                break;

            case OP_JMP:
            case OP_NOP:
                if (st->out != RX_NONE && g_eps_gen[st->out] != gen) {
                    g_eps_gen[st->out] = gen;
                    g_eps_stack[sp].state = st->out;
                    g_eps_stack[sp].start_pos = item.start_pos;
                    sp++;
                }
                break;

            case OP_BOL:
                if (rx_check_bol(text, pos, g_compile_flags)) {
                    if (st->out != RX_NONE && g_eps_gen[st->out] != gen) {
                        g_eps_gen[st->out] = gen;
                        g_eps_stack[sp].state = st->out;
                        g_eps_stack[sp].start_pos = item.start_pos;
                        sp++;
                    }
                }
                break;

            case OP_EOL:
                if (rx_check_eol(text, text_len, pos, g_compile_flags)) {
                    if (st->out != RX_NONE && g_eps_gen[st->out] != gen) {
                        g_eps_gen[st->out] = gen;
                        g_eps_stack[sp].state = st->out;
                        g_eps_stack[sp].start_pos = item.start_pos;
                        sp++;
                    }
                }
                break;

            case OP_MATCH:
                if (!(*have_match) ||
                    item.start_pos < *best_start ||
                    (item.start_pos == *best_start && pos > *best_end)) {
                    *have_match = 1;
                    *best_start = item.start_pos;
                    *best_end = pos;
                }
                break;

            case OP_LIT:
            case OP_DOT:
            case OP_CLASS:
                rx_add_raw(active, item.state, item.start_pos, gen);
                break;

            default:
                break;
        }
    }
}

INTERNAL int rx_state_matches_byte(const RX_STATE *st, BYTE c) {
    switch (st->op) {
        case OP_LIT:
            if (g_compile_flags & RX_FLAG_ICASE) {
                return rx_to_lower(c) == (BYTE)st->data;
            }
            return c == (BYTE)st->data;

        case OP_DOT:
            if (g_compile_flags & RX_FLAG_DOTALL) {
                return 1;
            }
            return c != (BYTE)'\n';

        case OP_CLASS:
            return rx_class_test(&g_classes[st->data], c);

        default:
            return 0;
    }
}

INTERNAL int32_t rx_run_internal(
    const BYTE *text,
    DWORD text_len,
    DWORD start_offset,
    int full_match,
    DWORD *out_start,
    DWORD *out_len
) {
    RX_LIST *curr = &g_list_a;
    RX_LIST *next = &g_list_b;
    DWORD pos;
    int have_match = 0;
    DWORD best_start = 0u;
    DWORD best_end = 0u;

    if (!g_compiled || g_start_state == RX_NONE) {
        g_last_error = RX_ERR_NOT_COMPILED;
        return RX_ERR_NOT_COMPILED;
    }
    if (text_len > 0u && text == NULL) {
        g_last_error = RX_ERR_INVALID;
        return RX_ERR_INVALID;
    }
    if (start_offset > text_len) {
        g_last_error = RX_ERR_INVALID;
        return RX_ERR_INVALID;
    }

    g_last_error = RX_OK;
    g_last_start = 0u;
    g_last_length = 0u;
    g_last_steps = 0u;
    curr->count = 0u;

    for (pos = start_offset; pos <= text_len; pos++) {
        DWORD eps_gen = rx_next_gen();
        DWORD next_gen = rx_next_gen();
        DWORD i;

        g_active.count = 0u;
        next->count = 0u;

        /* 1. Expand existing threads in ascending start_pos order */
        for (i = 0u; i < curr->count; i++) {
            DWORD s = curr->states[i];
            DWORD sp = curr->start_pos[s];
            if (have_match && sp > best_start) {
                continue;
            }
            rx_expand_eps(text, text_len, pos, s, sp, eps_gen, &g_active,
                          &have_match, &best_start, &best_end);
        }

        /* 2. Inject new start thread at `pos` if allowed */
        if (!have_match && (!full_match || pos == start_offset)) {
            if (!(g_compile_flags & RX_FLAG_FULL_MATCH) || pos == 0u) {
                rx_expand_eps(text, text_len, pos, g_start_state, pos, eps_gen,
                              &g_active, &have_match, &best_start, &best_end);
            }
        }

        if (full_match && pos == text_len) {
            /* For full match we only care if a match ended exactly at text_len */
            if (have_match && best_start == start_offset && best_end == text_len) {
                g_last_start = best_start;
                g_last_length = best_end - best_start;
                if (out_start != NULL) {
                    *out_start = g_last_start;
                }
                if (out_len != NULL) {
                    *out_len = g_last_length;
                }
                return RX_MATCH;
            }
            return RX_NO_MATCH;
        }

        if (pos == text_len) {
            break;
        }

        /* 3. Consume byte text[pos] */
        if (g_active.count == 0u) {
            if (full_match) {
                return RX_NO_MATCH;
            }
            if (have_match) {
                break;
            }
        }
        {
            BYTE c = text[pos];
            for (i = 0u; i < g_active.count; i++) {
                DWORD s = g_active.states[i];
                DWORD sp = g_active.start_pos[s];
                if (have_match && sp > best_start) {
                    continue;
                }
                if (rx_state_matches_byte(&g_states[s], c)) {
                    rx_add_raw(next, g_states[s].out, sp, next_gen);
                }
            }
        }

        {
            RX_LIST *tmp = curr;
            curr = next;
            next = tmp;
        }

        if (full_match) {
            /* Reset have_match unless it ended at text_len (handled above) */
            have_match = 0;
            if (curr->count == 0u) {
                return RX_NO_MATCH;
            }
        } else if (have_match && curr->count == 0u) {
            break;
        }
    }

    if (have_match && (!full_match || (best_start == start_offset && best_end == text_len))) {
        g_last_start = best_start;
        g_last_length = best_end - best_start;
        if (out_start != NULL) {
            *out_start = g_last_start;
        }
        if (out_len != NULL) {
            *out_len = g_last_length;
        }
        return RX_MATCH;
    }

    return RX_NO_MATCH;
}

/* ---- Public WASM exports ---- */

WASM_EXPORT BYTE *rx_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD rx_scratch_size(void) {
    return RX_SCRATCH_SIZE;
}

WASM_EXPORT DWORD rx_state_count(void) {
    return g_state_count;
}

WASM_EXPORT DWORD rx_class_count(void) {
    return g_class_count;
}

WASM_EXPORT DWORD rx_last_start(void) {
    return g_last_start;
}

WASM_EXPORT DWORD rx_last_length(void) {
    return g_last_length;
}

WASM_EXPORT DWORD rx_last_end(void) {
    return g_last_start + g_last_length;
}

WASM_EXPORT int32_t rx_last_error(void) {
    return g_last_error;
}

WASM_EXPORT DWORD rx_last_steps(void) {
    return g_last_steps;
}

WASM_EXPORT int32_t rx_compile(const BYTE *pattern, DWORD pat_len, DWORD flags) {
    RX_PARSER p;
    RX_FRAG frag;
    DWORD match_state;

    g_compiled = 0u;
    g_start_state = RX_NONE;
    g_state_count = 0u;
    g_class_count = 0u;
    g_patch_count = 0u;
    g_compile_flags = flags;
    g_last_error = RX_OK;
    g_last_start = 0u;
    g_last_length = 0u;
    g_last_steps = 0u;

    if (pat_len > 0u && pattern == NULL) {
        g_last_error = RX_ERR_INVALID;
        return RX_ERR_INVALID;
    }
    if (pat_len > RX_MAX_PAT_LEN) {
        g_last_error = RX_ERR_TOO_COMPLEX;
        return RX_ERR_TOO_COMPLEX;
    }

    if (pat_len > 0u) {
        rx_copy_bytes(g_pat_buf, pattern, pat_len);
    }

    p.pat = g_pat_buf;
    p.len = pat_len;
    p.pos = 0u;
    p.flags = flags;
    p.depth = 0u;
    p.err = RX_OK;

    frag = rx_parse_alt(&p);
    if (p.err != RX_OK) {
        g_last_error = p.err;
        return p.err;
    }
    if (p.pos != p.len) {
        g_last_error = RX_ERR_SYNTAX;
        return RX_ERR_SYNTAX;
    }

    match_state = rx_alloc_state(&p, OP_MATCH, 0u);
    if (match_state == RX_NONE) {
        g_last_error = p.err;
        return p.err;
    }
    rx_patch(frag.patch, match_state);
    g_start_state = frag.start;
    g_compiled = 1u;
    return RX_OK;
}

WASM_EXPORT int32_t rx_match_full(const BYTE *text, DWORD text_len) {
    return rx_run_internal(text, text_len, 0u, 1, NULL, NULL);
}

WASM_EXPORT int32_t rx_search_from(
    const BYTE *text,
    DWORD text_len,
    DWORD start_offset,
    DWORD *out_start,
    DWORD *out_len
) {
    int full = (g_compile_flags & RX_FLAG_FULL_MATCH) ? 1 : 0;
    return rx_run_internal(text, text_len, start_offset, full, out_start, out_len);
}

WASM_EXPORT int32_t rx_search(
    const BYTE *text,
    DWORD text_len,
    DWORD *out_start,
    DWORD *out_len
) {
    return rx_search_from(text, text_len, 0u, out_start, out_len);
}

WASM_EXPORT int32_t rx_compile_and_match_full(
    const BYTE *pattern,
    DWORD pat_len,
    const BYTE *text,
    DWORD text_len,
    DWORD flags
) {
    int32_t rc = rx_compile(pattern, pat_len, flags);
    if (rc != RX_OK) {
        return rc;
    }
    return rx_match_full(text, text_len);
}

WASM_EXPORT int32_t rx_compile_and_search(
    const BYTE *pattern,
    DWORD pat_len,
    const BYTE *text,
    DWORD text_len,
    DWORD flags,
    DWORD *out_start,
    DWORD *out_len
) {
    int32_t rc = rx_compile(pattern, pat_len, flags);
    if (rc != RX_OK) {
        return rc;
    }
    return rx_search(text, text_len, out_start, out_len);
}

WASM_EXPORT int32_t rx_find_count(const BYTE *text, DWORD text_len) {
    DWORD pos = 0u;
    int32_t count = 0;

    if (!g_compiled || g_start_state == RX_NONE) {
        g_last_error = RX_ERR_NOT_COMPILED;
        return RX_ERR_NOT_COMPILED;
    }

    while (pos <= text_len) {
        DWORD m_start = 0u;
        DWORD m_len = 0u;
        int32_t rc = rx_search_from(text, text_len, pos, &m_start, &m_len);
        if (rc < 0) {
            return rc;
        }
        if (rc == 0) {
            break;
        }
        count++;
        if (m_len == 0u) {
            if (pos >= text_len) {
                break;
            }
            pos = m_start + 1u;
        } else {
            pos = m_start + m_len;
        }
    }
    return count;
}
