/*
 * Modern Windows xmllite.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows SDK contracts:
 *       xmllite.h  (IXmlReader, IXmlWriter, XmlNodeType, XmlReadState,
 *                   XmlConformanceLevel, XmlStandalone, XmlReaderProperty,
 *                   XmlWriterProperty, CreateXmlReader, CreateXmlWriter,
 *                   CreateXmlReaderInputWithEncodingCodePage,
 *                   CreateXmlReaderInputWithEncodingName,
 *                   CreateXmlWriterOutputWithEncodingCodePage,
 *                   CreateXmlWriterOutputWithEncodingName,
 *                   MX_E_*, WC_E_*, NC_E_*, WR_E_* error codes)
 *       winerror.h (S_OK, S_FALSE, E_POINTER, E_INVALIDARG, E_OUTOFMEMORY,
 *                   E_FAIL, E_NOINTERFACE, E_NOTIMPL, E_UNEXPECTED)
 *   - W3C specifications:
 *       XML 1.0 (Fifth Edition): well-formedness, Name/NameStartChar,
 *         entity & character references, line-end normalization,
 *         attribute-value normalization, CDATA, comments, PIs, XMLDecl
 *       Namespaces in XML 1.0 (Third Edition): QNames, default/prefixed
 *         xmlns bindings, reserved xml/xmlns prefixes and URIs
 *   - Repo overlapping contracts:
 *       src/nt/x86hle/win32ApiCatalog.ts (xmllite export names:
 *         CreateXmlReader, CreateXmlWriter,
 *         CreateXmlReaderInputWithEncodingCodePage,
 *         CreateXmlReaderInputWithEncodingName,
 *         CreateXmlWriterOutputWithEncodingCodePage,
 *         CreateXmlWriterOutputWithEncodingName)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef int32_t  INT;
typedef int32_t  HRESULT;
typedef uint32_t ULONG;

typedef WCHAR       *LPWSTR;
typedef const WCHAR *LPCWSTR;
typedef char        *LPSTR;
typedef const char  *LPCSTR;
typedef BYTE        *LPBYTE;
typedef const BYTE  *LPCBYTE;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Standard HRESULTs (winerror.h) ---- */

#define S_OK            ((HRESULT)0x00000000u)
#define S_FALSE         ((HRESULT)0x00000001u)
#define E_NOTIMPL       ((HRESULT)0x80004001u)
#define E_NOINTERFACE   ((HRESULT)0x80004002u)
#define E_POINTER       ((HRESULT)0x80004003u)
#define E_FAIL          ((HRESULT)0x80004005u)
#define E_UNEXPECTED    ((HRESULT)0x8000FFFFu)
#define E_OUTOFMEMORY   ((HRESULT)0x8007000Eu)
#define E_INVALIDARG    ((HRESULT)0x80070057u)

/* ---- XmlLite HRESULT error codes (xmllite.h) ---- */

#define MX_E_INPUTEND               ((HRESULT)0xC00CEE01u)
#define MX_E_ENCODING               ((HRESULT)0xC00CEE02u)

#define WC_E_WHITESPACE             ((HRESULT)0xC00CEE21u)
#define WC_E_SEMICOLON              ((HRESULT)0xC00CEE22u)
#define WC_E_GREATERTHAN            ((HRESULT)0xC00CEE23u)
#define WC_E_QUOTE                  ((HRESULT)0xC00CEE24u)
#define WC_E_EQUAL                  ((HRESULT)0xC00CEE25u)
#define WC_E_LESSTHAN               ((HRESULT)0xC00CEE26u)
#define WC_E_HEXDIGIT               ((HRESULT)0xC00CEE27u)
#define WC_E_DIGIT                  ((HRESULT)0xC00CEE28u)
#define WC_E_NAMECHARACTER          ((HRESULT)0xC00CEE2Du)
#define WC_E_SYNTAX                 ((HRESULT)0xC00CEE2Eu)
#define WC_E_CDSECT                 ((HRESULT)0xC00CEE2Fu)
#define WC_E_COMMENT                ((HRESULT)0xC00CEE30u)
#define WC_E_UNDECLAREDENTITY       ((HRESULT)0xC00CEE39u)
#define WC_E_ELEMENTMATCH           ((HRESULT)0xC00CEE3Bu)
#define WC_E_ROOTELEMENT            ((HRESULT)0xC00CEE3Du)
#define WC_E_PI                     ((HRESULT)0xC00CEE3Eu)
#define WC_E_XMLDECL                ((HRESULT)0xC00CEE3Fu)
#define WC_E_TEXTXMLDECL            ((HRESULT)0xC00CEE40u)
#define WC_E_INVALIDUNICODE         ((HRESULT)0xC00CEE42u)
#define WC_E_MAXDEPTH               ((HRESULT)0xC00CEE46u)

#define NC_E_QNAMECHARACTER         ((HRESULT)0xC00CEE61u)
#define NC_E_QNAMECOLON             ((HRESULT)0xC00CEE62u)
#define NC_E_NAMECOLON              ((HRESULT)0xC00CEE63u)
#define NC_E_DECLAREDPREFIX         ((HRESULT)0xC00CEE64u)
#define NC_E_UNDECLAREDPREFIX       ((HRESULT)0xC00CEE65u)
#define NC_E_EMPTYURI               ((HRESULT)0xC00CEE66u)
#define NC_E_XMLPREFIXRESERVED      ((HRESULT)0xC00CEE67u)
#define NC_E_XMLNSPREFIXRESERVED    ((HRESULT)0xC00CEE68u)
#define NC_E_XMLURIRESERVED         ((HRESULT)0xC00CEE69u)
#define NC_E_XMLNSURIRESERVED       ((HRESULT)0xC00CEE6Au)

#define WR_E_NONWHITESPACE          ((HRESULT)0xC00CEF01u)
#define WR_E_NSPREFIXDECLARED       ((HRESULT)0xC00CEF02u)
#define WR_E_NSPREFIXWITHEMPTYNSURI ((HRESULT)0xC00CEF03u)
#define WR_E_DUPLICATEATTRIBUTE     ((HRESULT)0xC00CEF04u)
#define WR_E_XMLNSPREFIXDECLARATION ((HRESULT)0xC00CEF05u)
#define WR_E_XMLPREFIXDECLARATION   ((HRESULT)0xC00CEF06u)
#define WR_E_XMLURIDECLARATION      ((HRESULT)0xC00CEF07u)
#define WR_E_XMLNSURIDECLARATION    ((HRESULT)0xC00CEF08u)
#define WR_E_NAMESPACEUNDECLARED    ((HRESULT)0xC00CEF09u)
#define WR_E_INVALIDXMLSPACE        ((HRESULT)0xC00CEF0Au)
#define WR_E_INVALIDACTION          ((HRESULT)0xC00CEF0Bu)
#define WR_E_INVALIDSURROGATEPAIR   ((HRESULT)0xC00CEF0Cu)

/* ---- XmlLite enums (xmllite.h) ---- */

#define XmlNodeType_None                  0u
#define XmlNodeType_Element               1u
#define XmlNodeType_Attribute             2u
#define XmlNodeType_Text                  3u
#define XmlNodeType_CDATA                 4u
#define XmlNodeType_ProcessingInstruction 7u
#define XmlNodeType_Comment               8u
#define XmlNodeType_DocumentType          10u
#define XmlNodeType_Whitespace            13u
#define XmlNodeType_EndElement            15u
#define XmlNodeType_XmlDeclaration        17u

#define XmlReadState_Initial              0u
#define XmlReadState_Interactive          1u
#define XmlReadState_Error                2u
#define XmlReadState_EndOfFile            3u
#define XmlReadState_Closed               4u

#define XmlConformanceLevel_Auto          0u
#define XmlConformanceLevel_Fragment      1u
#define XmlConformanceLevel_Document      2u

#define XmlStandalone_Omit                0u
#define XmlStandalone_Yes                 1u
#define XmlStandalone_No                  2u

#define XmlReaderProperty_MultiLanguage      0u
#define XmlReaderProperty_ConformanceLevel   1u
#define XmlReaderProperty_RandomAccess       2u
#define XmlReaderProperty_XmlResolver        3u
#define XmlReaderProperty_DtdProcessing      4u
#define XmlReaderProperty_ReadState          5u
#define XmlReaderProperty_MaxElementDepth    6u
#define XmlReaderProperty_MaxEntityExpansion 7u

#define XmlWriterProperty_MultiLanguage      0u
#define XmlWriterProperty_ConformanceLevel   1u
#define XmlWriterProperty_Indent             2u
#define XmlWriterProperty_ByteOrderMark      3u
#define XmlWriterProperty_OmitXmlDeclaration 4u

/* ---- Handle tagging ---- */

#define READER_MAGIC  0x584D4C52u /* "XMLR" */
#define WRITER_MAGIC  0x584D4C57u /* "XMLW" */
#define INPUT_MAGIC   0x584D4C49u /* "XMLI" */
#define OUTPUT_MAGIC  0x584D4C4Fu /* "XMLO" */

/* ---- Static pool capacities ---- */

#define MAX_READERS         4u
#define MAX_WRITERS         4u
#define MAX_INPUTS          4u
#define MAX_OUTPUTS         4u

#define MAX_DEPTH           32u
#define MAX_NS              64u
#define MAX_ATTRS           32u

#define NAME_CAP            128u
#define QNAME_CAP           256u
#define URI_CAP             256u
#define VALUE_CAP           4096u
#define ATTR_VAL_CAP        1024u

#define READER_INPUT_CAP    32768u
#define WRITER_OUTPUT_CAP   32768u
#define SCRATCH_CAP         8192u
#define WIDE_BUF_CAP        4096u

#define XML_NS_URI   "http://www.w3.org/XML/1998/namespace"
#define XMLNS_NS_URI "http://www.w3.org/2000/xmlns/"

/* ---- Freestanding memory/string helpers ---- */

static void xml_zero(void *dst, size_t n) {
    volatile uint8_t *p = (volatile uint8_t *)dst;
    size_t i;
    for (i = 0; i < n; ++i) {
        p[i] = 0;
    }
}

static void xml_copy(void *dst, const void *src, size_t n) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    size_t i;
    for (i = 0; i < n; ++i) {
        d[i] = s[i];
    }
}

static uint32_t xml_strlen(const char *s) {
    uint32_t n = 0;
    if (!s) return 0;
    while (s[n] != '\0') {
        ++n;
    }
    return n;
}

static uint32_t xml_strnlen(const char *s, uint32_t cap) {
    uint32_t n = 0;
    if (!s) return 0;
    while (n < cap && s[n] != '\0') {
        ++n;
    }
    return n;
}

static BOOL xml_streq(const char *a, const char *b) {
    uint32_t i = 0;
    if (!a) a = "";
    if (!b) b = "";
    for (;;) {
        if (a[i] != b[i]) return FALSE;
        if (a[i] == '\0') return TRUE;
        ++i;
    }
}

static BOOL xml_strcopy(char *dst, uint32_t cap, const char *src) {
    uint32_t i = 0;
    if (!dst || cap == 0) return FALSE;
    if (!src) {
        dst[0] = '\0';
        return TRUE;
    }
    while (src[i] != '\0') {
        if (i + 1 >= cap) {
            dst[cap - 1] = '\0';
            return FALSE;
        }
        dst[i] = src[i];
        ++i;
    }
    dst[i] = '\0';
    return TRUE;
}

static void xml_build_qname(char *dst, uint32_t cap, const char *prefix, const char *local) {
    uint32_t pos = 0;
    if (!dst || cap == 0) return;
    if (prefix && prefix[0] != '\0') {
        uint32_t i = 0;
        while (prefix[i] != '\0' && pos + 1 < cap) {
            dst[pos++] = prefix[i++];
        }
        if (pos + 1 < cap) {
            dst[pos++] = ':';
        }
    }
    if (local) {
        uint32_t i = 0;
        while (local[i] != '\0' && pos + 1 < cap) {
            dst[pos++] = local[i++];
        }
    }
    dst[pos] = '\0';
}

/* ---- UTF-8 / UTF-16 & XML 1.0 character classification ---- */

static BOOL xml_is_ws(uint32_t cp) {
    return cp == 0x20u || cp == 0x09u || cp == 0x0Au || cp == 0x0Du;
}

static BOOL xml_is_valid_char(uint32_t cp) {
    if (cp == 0x09u || cp == 0x0Au || cp == 0x0Du) return TRUE;
    if (cp >= 0x20u && cp <= 0xD7FFu) return TRUE;
    if (cp >= 0xE000u && cp <= 0xFFFDu) return TRUE;
    if (cp >= 0x10000u && cp <= 0x10FFFFu) return TRUE;
    return FALSE;
}

static BOOL xml_is_name_start_char(uint32_t cp, BOOL allow_colon) {
    if (cp == ':') return allow_colon;
    if ((cp >= 'A' && cp <= 'Z') || cp == '_' || (cp >= 'a' && cp <= 'z')) return TRUE;
    if (cp >= 0xC0u && cp <= 0xD6u) return TRUE;
    if (cp >= 0xD8u && cp <= 0xF6u) return TRUE;
    if (cp >= 0xF8u && cp <= 0x2FFu) return TRUE;
    if (cp >= 0x370u && cp <= 0x37Du) return TRUE;
    if (cp >= 0x37Fu && cp <= 0x1FFFu) return TRUE;
    if (cp >= 0x200Cu && cp <= 0x200Du) return TRUE;
    if (cp >= 0x2070u && cp <= 0x218Fu) return TRUE;
    if (cp >= 0x2C00u && cp <= 0x2FEFu) return TRUE;
    if (cp >= 0x3001u && cp <= 0xD7FFu) return TRUE;
    if (cp >= 0xF900u && cp <= 0xFDCFu) return TRUE;
    if (cp >= 0xFDF0u && cp <= 0xFFFDu) return TRUE;
    if (cp >= 0x10000u && cp <= 0xEFFFDu) return TRUE;
    return FALSE;
}

static BOOL xml_is_name_char(uint32_t cp, BOOL allow_colon) {
    if (xml_is_name_start_char(cp, allow_colon)) return TRUE;
    if (cp == '-' || cp == '.' || (cp >= '0' && cp <= '9') || cp == 0xB7u) return TRUE;
    if (cp >= 0x0300u && cp <= 0x036Fu) return TRUE;
    if (cp >= 0x203Fu && cp <= 0x2040u) return TRUE;
    return FALSE;
}

static BOOL xml_is_digit(BYTE c) {
    return c >= '0' && c <= '9';
}

static int32_t xml_hex_val(BYTE c) {
    if (c >= '0' && c <= '9') return (int32_t)(c - '0');
    if (c >= 'a' && c <= 'f') return (int32_t)(c - 'a' + 10);
    if (c >= 'A' && c <= 'F') return (int32_t)(c - 'A' + 10);
    return -1;
}

static uint32_t utf8_decode_one(const BYTE *buf, uint32_t len, uint32_t pos, uint32_t *out_bytes) {
    BYTE b0;
    if (pos >= len) {
        *out_bytes = 0;
        return 0;
    }
    b0 = buf[pos];
    if (b0 < 0x80u) {
        *out_bytes = 1;
        return (uint32_t)b0;
    }
    if ((b0 & 0xE0u) == 0xC0u) {
        if (pos + 2 <= len && (buf[pos + 1] & 0xC0u) == 0x80u) {
            uint32_t cp = (((uint32_t)(b0 & 0x1Fu)) << 6) | (uint32_t)(buf[pos + 1] & 0x3Fu);
            if (cp >= 0x80u) {
                *out_bytes = 2;
                return cp;
            }
        }
        *out_bytes = 1;
        return 0xFFFFFFFFu;
    }
    if ((b0 & 0xF0u) == 0xE0u) {
        if (pos + 3 <= len && (buf[pos + 1] & 0xC0u) == 0x80u && (buf[pos + 2] & 0xC0u) == 0x80u) {
            uint32_t cp = (((uint32_t)(b0 & 0x0Fu)) << 12) |
                          (((uint32_t)(buf[pos + 1] & 0x3Fu)) << 6) |
                          (uint32_t)(buf[pos + 2] & 0x3Fu);
            if (cp >= 0x800u && !(cp >= 0xD800u && cp <= 0xDFFFu)) {
                *out_bytes = 3;
                return cp;
            }
        }
        *out_bytes = 1;
        return 0xFFFFFFFFu;
    }
    if ((b0 & 0xF8u) == 0xF0u) {
        if (pos + 4 <= len &&
            (buf[pos + 1] & 0xC0u) == 0x80u &&
            (buf[pos + 2] & 0xC0u) == 0x80u &&
            (buf[pos + 3] & 0xC0u) == 0x80u) {
            uint32_t cp = (((uint32_t)(b0 & 0x07u)) << 18) |
                          (((uint32_t)(buf[pos + 1] & 0x3Fu)) << 12) |
                          (((uint32_t)(buf[pos + 2] & 0x3Fu)) << 6) |
                          (uint32_t)(buf[pos + 3] & 0x3Fu);
            if (cp >= 0x10000u && cp <= 0x10FFFFu) {
                *out_bytes = 4;
                return cp;
            }
        }
        *out_bytes = 1;
        return 0xFFFFFFFFu;
    }
    *out_bytes = 1;
    return 0xFFFFFFFFu;
}

static uint32_t utf8_encode_one(uint32_t cp, BYTE out[4]) {
    if (cp <= 0x7Fu) {
        out[0] = (BYTE)cp;
        return 1;
    }
    if (cp <= 0x7FFu) {
        out[0] = (BYTE)(0xC0u | (cp >> 6));
        out[1] = (BYTE)(0x80u | (cp & 0x3Fu));
        return 2;
    }
    if (cp <= 0xFFFFu) {
        out[0] = (BYTE)(0xE0u | (cp >> 12));
        out[1] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
        out[2] = (BYTE)(0x80u | (cp & 0x3Fu));
        return 3;
    }
    if (cp <= 0x10FFFFu) {
        out[0] = (BYTE)(0xF0u | (cp >> 18));
        out[1] = (BYTE)(0x80u | ((cp >> 12) & 0x3Fu));
        out[2] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
        out[3] = (BYTE)(0x80u | (cp & 0x3Fu));
        return 4;
    }
    return 0;
}

static uint32_t utf8_to_utf16_buf(const char *src, uint32_t src_len, WCHAR *dst, uint32_t dst_cap) {
    uint32_t pos = 0;
    uint32_t out = 0;
    if (!dst || dst_cap == 0) return 0;
    while (pos < src_len && out + 1 < dst_cap) {
        uint32_t nb = 0;
        uint32_t cp = utf8_decode_one((const BYTE *)src, src_len, pos, &nb);
        if (nb == 0) break;
        pos += nb;
        if (cp == 0xFFFFFFFFu) {
            dst[out++] = 0xFFFDu;
        } else if (cp <= 0xFFFFu) {
            dst[out++] = (WCHAR)cp;
        } else {
            if (out + 2 >= dst_cap) break;
            cp -= 0x10000u;
            dst[out++] = (WCHAR)(0xD800u | (cp >> 10));
            dst[out++] = (WCHAR)(0xDC00u | (cp & 0x3FFu));
        }
    }
    dst[out] = 0;
    return out;
}

/* ---- Dynamic-buffer-free grow helper ---- */

typedef struct {
    char    *data;
    uint32_t len;
    uint32_t cap;
} StrBuf;

static BOOL sb_push_byte(StrBuf *sb, BYTE b) {
    if (sb->len + 1 >= sb->cap) return FALSE;
    sb->data[sb->len++] = (char)b;
    sb->data[sb->len] = '\0';
    return TRUE;
}

static BOOL sb_push_bytes(StrBuf *sb, const BYTE *src, uint32_t n) {
    uint32_t i;
    if (sb->len + n >= sb->cap) return FALSE;
    for (i = 0; i < n; ++i) {
        sb->data[sb->len++] = (char)src[i];
    }
    sb->data[sb->len] = '\0';
    return TRUE;
}

static BOOL sb_push_cp(StrBuf *sb, uint32_t cp) {
    BYTE tmp[4];
    uint32_t n = utf8_encode_one(cp, tmp);
    if (n == 0) return FALSE;
    return sb_push_bytes(sb, tmp, n);
}

/* ---- Data structures for Reader / Writer / Input / Output ---- */

typedef struct {
    uint32_t magic;
    uint32_t in_use;
    uint32_t ref_count;
    uint32_t code_page;
    char     encoding_name[64];
    BYTE     buf[READER_INPUT_CAP];
    uint32_t len;
} XmlReaderInputSlot;

typedef struct {
    uint32_t magic;
    uint32_t in_use;
    uint32_t ref_count;
    uint32_t code_page;
    char     encoding_name[64];
    uint32_t target_writer_id;
} XmlWriterOutputSlot;

typedef struct {
    uint32_t depth;
    char     prefix[NAME_CAP];
    char     uri[URI_CAP];
} NsBinding;

typedef struct {
    char     prefix[NAME_CAP];
    char     local[NAME_CAP];
    char     qname[QNAME_CAP];
    char     uri[URI_CAP];
} ElemFrame;

typedef struct {
    char     prefix[NAME_CAP];
    char     local[NAME_CAP];
    char     qname[QNAME_CAP];
    char     uri[URI_CAP];
    char     value[ATTR_VAL_CAP];
    uint32_t line_num;
    uint32_t line_pos;
    uint32_t val_line_num;
    uint32_t val_line_pos;
    BYTE     quote_char;
    BOOL     is_ns_decl;
} XmlAttr;

typedef struct {
    uint32_t magic;
    uint32_t in_use;
    uint32_t ref_count;

    /* Input source */
    BYTE     input[READER_INPUT_CAP];
    uint32_t input_len;
    uint32_t pos;
    uint32_t line_num;
    uint32_t line_pos;

    /* Settings & state */
    uint32_t read_state;
    uint32_t conformance_level;
    uint32_t max_element_depth;
    uint32_t dtd_processing;
    HRESULT  last_error;

    /* Document tracking */
    BOOL     seen_any_node;
    BOOL     seen_xml_decl;
    BOOL     seen_root_element;
    BOOL     root_closed;
    BOOL     pending_pop_empty;
    BOOL     pending_empty_end; /* internal flag for empty element */

    /* Current node */
    uint32_t node_type;
    char     prefix[NAME_CAP];
    char     local[NAME_CAP];
    char     qname[QNAME_CAP];
    char     uri[URI_CAP];
    char     value[VALUE_CAP];
    uint32_t value_len;
    BOOL     is_empty_element;
    uint32_t node_depth;
    uint32_t node_line_num;
    uint32_t node_line_pos;

    /* Attributes on current Element or XmlDeclaration */
    XmlAttr  attrs[MAX_ATTRS];
    uint32_t attr_count;
    int32_t  attr_index; /* -1 when on element/xmldecl */

    /* Element & namespace stacks */
    ElemFrame elem_stack[MAX_DEPTH];
    uint32_t  elem_depth;
    NsBinding ns_stack[MAX_NS];
    uint32_t  ns_count;
} XmlReaderSlot;

#define WRITER_STATE_INITIAL   0u
#define WRITER_STATE_PROLOG    1u
#define WRITER_STATE_ELEMENT   2u
#define WRITER_STATE_EPILOG    3u
#define WRITER_STATE_ERROR     4u
#define WRITER_STATE_CLOSED    5u

typedef struct {
    char prefix[NAME_CAP];
    char local[NAME_CAP];
    char uri[URI_CAP];
} WriterAttrRecord;

typedef struct {
    uint32_t magic;
    uint32_t in_use;
    uint32_t ref_count;

    /* Output buffer */
    BYTE     output[WRITER_OUTPUT_CAP];
    uint32_t output_len;

    /* Properties */
    uint32_t conformance_level;
    BOOL     indent;
    BOOL     omit_xml_decl;
    BOOL     byte_order_mark;

    /* State */
    uint32_t state;
    BOOL     in_start_tag;
    BOOL     start_tag_has_child_elem;
    BOOL     has_written_root;
    BOOL     saw_start_doc;
    HRESULT  last_error;

    /* Element & namespace stacks */
    ElemFrame elem_stack[MAX_DEPTH];
    uint32_t  elem_depth;
    NsBinding ns_stack[MAX_NS];
    uint32_t  ns_count;

    /* Attributes emitted on current open start tag (for duplicate checks) */
    WriterAttrRecord open_attrs[MAX_ATTRS];
    uint32_t         open_attr_count;
} XmlWriterSlot;

/* ---- Static pools ---- */

static XmlReaderSlot       g_readers[MAX_READERS];
static XmlWriterSlot       g_writers[MAX_WRITERS];
static XmlReaderInputSlot  g_inputs[MAX_INPUTS];
static XmlWriterOutputSlot g_outputs[MAX_OUTPUTS];

static BYTE  g_scratch[SCRATCH_CAP];
static WCHAR g_wide_buf[WIDE_BUF_CAP];

/* ---- Scratch & reset helpers ---- */

WASM_EXPORT uint32_t xmllite_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t xmllite_scratch_size(void) {
    return SCRATCH_CAP;
}

WASM_EXPORT void xmllite_reset_all(void) {
    xml_zero(g_readers, sizeof(g_readers));
    xml_zero(g_writers, sizeof(g_writers));
    xml_zero(g_inputs, sizeof(g_inputs));
    xml_zero(g_outputs, sizeof(g_outputs));
    xml_zero(g_scratch, sizeof(g_scratch));
    xml_zero(g_wide_buf, sizeof(g_wide_buf));
}

/* ---- Handle validators ---- */

static XmlReaderSlot *get_reader(uint32_t handle) {
    if (handle == 0 || handle > MAX_READERS) return NULL;
    {
        XmlReaderSlot *r = &g_readers[handle - 1u];
        if (!r->in_use || r->magic != READER_MAGIC) return NULL;
        return r;
    }
}

static XmlWriterSlot *get_writer(uint32_t handle) {
    if (handle == 0 || handle > MAX_WRITERS) return NULL;
    {
        XmlWriterSlot *w = &g_writers[handle - 1u];
        if (!w->in_use || w->magic != WRITER_MAGIC) return NULL;
        return w;
    }
}

static XmlReaderInputSlot *get_input(uint32_t handle) {
    if (handle == 0 || handle > MAX_INPUTS) return NULL;
    {
        XmlReaderInputSlot *inp = &g_inputs[handle - 1u];
        if (!inp->in_use || inp->magic != INPUT_MAGIC) return NULL;
        return inp;
    }
}

static XmlWriterOutputSlot *get_output(uint32_t handle) {
    if (handle == 0 || handle > MAX_OUTPUTS) return NULL;
    {
        XmlWriterOutputSlot *outp = &g_outputs[handle - 1u];
        if (!outp->in_use || outp->magic != OUTPUT_MAGIC) return NULL;
        return outp;
    }
}

/* ---- Namespace helpers (shared by reader & writer) ---- */

static void ns_seed_defaults(NsBinding *stack, uint32_t *count) {
    *count = 0;
    stack[0].depth = 0;
    xml_strcopy(stack[0].prefix, NAME_CAP, "xml");
    xml_strcopy(stack[0].uri, URI_CAP, XML_NS_URI);
    stack[1].depth = 0;
    xml_strcopy(stack[1].prefix, NAME_CAP, "xmlns");
    xml_strcopy(stack[1].uri, URI_CAP, XMLNS_NS_URI);
    *count = 2;
}

static const char *ns_lookup(const NsBinding *stack, uint32_t count, const char *prefix) {
    uint32_t i;
    if (!prefix) prefix = "";
    for (i = count; i > 0; --i) {
        if (xml_streq(stack[i - 1].prefix, prefix)) {
            return stack[i - 1].uri;
        }
    }
    return NULL;
}

static void ns_pop_depth(NsBinding *stack, uint32_t *count, uint32_t depth) {
    while (*count > 2u && stack[*count - 1u].depth >= depth) {
        --(*count);
    }
}

static HRESULT ns_push(NsBinding *stack, uint32_t *count, uint32_t depth,
                       const char *prefix, const char *uri, BOOL is_writer) {
    if (!prefix) prefix = "";
    if (!uri) uri = "";

    /* Reserved prefix / URI rules (Namespaces in XML 1.0 section 3) */
    if (xml_streq(prefix, "xmlns")) {
        return is_writer ? WR_E_XMLNSPREFIXDECLARATION : NC_E_XMLNSPREFIXRESERVED;
    }
    if (xml_streq(prefix, "xml")) {
        if (!xml_streq(uri, XML_NS_URI)) {
            return is_writer ? WR_E_XMLPREFIXDECLARATION : NC_E_XMLPREFIXRESERVED;
        }
        return S_OK;
    }
    if (xml_streq(uri, XML_NS_URI)) {
        return is_writer ? WR_E_XMLURIDECLARATION : NC_E_XMLURIRESERVED;
    }
    if (xml_streq(uri, XMLNS_NS_URI)) {
        return is_writer ? WR_E_XMLNSURIDECLARATION : NC_E_XMLNSURIRESERVED;
    }
    /* Non-empty prefix cannot be bound to empty URI in XML 1.0 namespaces */
    if (prefix[0] != '\0' && uri[0] == '\0') {
        return is_writer ? WR_E_NSPREFIXWITHEMPTYNSURI : NC_E_EMPTYURI;
    }
    if (*count >= MAX_NS) {
        return E_OUTOFMEMORY;
    }
    stack[*count].depth = depth;
    if (!xml_strcopy(stack[*count].prefix, NAME_CAP, prefix) ||
        !xml_strcopy(stack[*count].uri, URI_CAP, uri)) {
        return E_OUTOFMEMORY;
    }
    ++(*count);
    return S_OK;
}

/* ---- Reader low-level scanning ---- */

static void r_clear_current_node(XmlReaderSlot *r) {
    r->node_type = XmlNodeType_None;
    r->prefix[0] = '\0';
    r->local[0] = '\0';
    r->qname[0] = '\0';
    r->uri[0] = '\0';
    r->value[0] = '\0';
    r->value_len = 0;
    r->is_empty_element = FALSE;
    r->attr_count = 0;
    r->attr_index = -1;
}

static HRESULT r_fail(XmlReaderSlot *r, HRESULT hr) {
    r->read_state = XmlReadState_Error;
    r->last_error = hr;
    r_clear_current_node(r);
    return hr;
}

static BOOL r_eof(const XmlReaderSlot *r) {
    return r->pos >= r->input_len;
}

/* Advances one byte (with CR/CRLF line tracking). */
static BYTE r_next_byte(XmlReaderSlot *r) {
    BYTE c;
    if (r->pos >= r->input_len) return 0;
    c = r->input[r->pos++];
    if (c == '\r') {
        if (r->pos < r->input_len && r->input[r->pos] == '\n') {
            r->pos++;
        }
        r->line_num++;
        r->line_pos = 1;
        return '\n';
    }
    if (c == '\n') {
        r->line_num++;
        r->line_pos = 1;
        return '\n';
    }
    r->line_pos++;
    return c;
}

/* Advances one UTF-8 codepoint with line-end normalization (\r\n and \r -> \n). */
static HRESULT r_next_cp(XmlReaderSlot *r, uint32_t *out_cp, BOOL *out_eof) {
    uint32_t nb = 0;
    uint32_t cp;
    if (r->pos >= r->input_len) {
        *out_eof = TRUE;
        *out_cp = 0;
        return S_OK;
    }
    *out_eof = FALSE;
    if (r->input[r->pos] == '\r') {
        r->pos++;
        if (r->pos < r->input_len && r->input[r->pos] == '\n') {
            r->pos++;
        }
        r->line_num++;
        r->line_pos = 1;
        *out_cp = '\n';
        return S_OK;
    }
    if (r->input[r->pos] == '\n') {
        r->pos++;
        r->line_num++;
        r->line_pos = 1;
        *out_cp = '\n';
        return S_OK;
    }
    cp = utf8_decode_one(r->input, r->input_len, r->pos, &nb);
    if (cp == 0xFFFFFFFFu || nb == 0) {
        return MX_E_ENCODING;
    }
    if (!xml_is_valid_char(cp)) {
        return WC_E_INVALIDUNICODE;
    }
    r->pos += nb;
    r->line_pos++;
    *out_cp = cp;
    return S_OK;
}

static HRESULT r_peek_cp(const XmlReaderSlot *r, uint32_t *out_cp, uint32_t *out_bytes, BOOL *out_eof) {
    uint32_t cp;
    if (r->pos >= r->input_len) {
        *out_eof = TRUE;
        *out_cp = 0;
        *out_bytes = 0;
        return S_OK;
    }
    *out_eof = FALSE;
    cp = utf8_decode_one(r->input, r->input_len, r->pos, out_bytes);
    if (cp == 0xFFFFFFFFu || *out_bytes == 0) {
        return MX_E_ENCODING;
    }
    *out_cp = cp;
    return S_OK;
}

static BOOL r_starts_with(const XmlReaderSlot *r, const char *lit) {
    uint32_t i = 0;
    while (lit[i] != '\0') {
        if (r->pos + i >= r->input_len) return FALSE;
        if (r->input[r->pos + i] != (BYTE)lit[i]) return FALSE;
        ++i;
    }
    return TRUE;
}

static uint32_t r_skip_ws(XmlReaderSlot *r) {
    uint32_t count = 0;
    while (!r_eof(r)) {
        BYTE b = r->input[r->pos];
        if (b == ' ' || b == '\t' || b == '\n' || b == '\r') {
            (void)r_next_byte(r);
            ++count;
        } else {
            break;
        }
    }
    return count;
}

/* Parse an XML QName (prefix:local or local). Enforces XML Namespaces 1.0 QName rules. */
static HRESULT r_parse_qname(XmlReaderSlot *r, char *prefix_out, char *local_out, char *qname_out) {
    uint32_t cp = 0;
    uint32_t nb = 0;
    BOOL eof = FALSE;
    BOOL seen_colon = FALSE;
    StrBuf pbuf = { prefix_out, 0, NAME_CAP };
    StrBuf lbuf = { local_out, 0, NAME_CAP };
    HRESULT hr;

    prefix_out[0] = '\0';
    local_out[0] = '\0';
    qname_out[0] = '\0';

    hr = r_peek_cp(r, &cp, &nb, &eof);
    if (hr != S_OK) return hr;
    if (eof) return MX_E_INPUTEND;
    if (cp == ':') return NC_E_QNAMECOLON;
    if (!xml_is_name_start_char(cp, FALSE)) return WC_E_NAMECHARACTER;

    hr = r_next_cp(r, &cp, &eof);
    if (hr != S_OK) return hr;
    if (!sb_push_cp(&lbuf, cp)) return E_OUTOFMEMORY;

    while (!r_eof(r)) {
        hr = r_peek_cp(r, &cp, &nb, &eof);
        if (hr != S_OK) return hr;
        if (eof) break;
        if (cp == ':') {
            if (seen_colon) {
                return NC_E_QNAMECOLON;
            }
            seen_colon = TRUE;
            (void)r_next_cp(r, &cp, &eof);
            /* Move current local part to prefix */
            xml_strcopy(prefix_out, NAME_CAP, local_out);
            pbuf.len = xml_strlen(prefix_out);
            local_out[0] = '\0';
            lbuf.len = 0;
            /* Next char must be NCNameStartChar */
            hr = r_peek_cp(r, &cp, &nb, &eof);
            if (hr != S_OK) return hr;
            if (eof) return MX_E_INPUTEND;
            if (cp == ':') return NC_E_QNAMECOLON;
            if (!xml_is_name_start_char(cp, FALSE)) return NC_E_QNAMECHARACTER;
            hr = r_next_cp(r, &cp, &eof);
            if (hr != S_OK) return hr;
            if (!sb_push_cp(&lbuf, cp)) return E_OUTOFMEMORY;
            continue;
        }
        if (!xml_is_name_char(cp, FALSE)) {
            break;
        }
        hr = r_next_cp(r, &cp, &eof);
        if (hr != S_OK) return hr;
        if (!sb_push_cp(&lbuf, cp)) return E_OUTOFMEMORY;
    }

    (void)pbuf;
    if (seen_colon && local_out[0] == '\0') {
        return NC_E_QNAMECOLON;
    }
    xml_build_qname(qname_out, QNAME_CAP, prefix_out, local_out);
    return S_OK;
}

/* Parse entity or character reference starting just after '&'. */
static HRESULT r_parse_entity(XmlReaderSlot *r, StrBuf *out) {
    char name[64];
    uint32_t nlen = 0;
    BOOL eof = FALSE;
    BYTE b;

    if (r_eof(r)) return MX_E_INPUTEND;
    b = r->input[r->pos];

    if (b == '#') {
        uint32_t val = 0;
        BOOL is_hex = FALSE;
        uint32_t digits = 0;
        (void)r_next_byte(r);
        if (r_eof(r)) return MX_E_INPUTEND;
        if (r->input[r->pos] == 'x') {
            is_hex = TRUE;
            (void)r_next_byte(r);
        }
        for (;;) {
            if (r_eof(r)) return MX_E_INPUTEND;
            b = r->input[r->pos];
            if (b == ';') {
                (void)r_next_byte(r);
                break;
            }
            if (is_hex) {
                int32_t hv = xml_hex_val(b);
                if (hv < 0) return WC_E_HEXDIGIT;
                if (val <= 0x10FFFFu) {
                    val = (val << 4) | (uint32_t)hv;
                }
            } else {
                if (!xml_is_digit(b)) return WC_E_DIGIT;
                if (val <= 0x10FFFFu) {
                    val = val * 10u + (uint32_t)(b - '0');
                }
            }
            (void)r_next_byte(r);
            digits++;
            if (digits > 10u) return WC_E_INVALIDUNICODE;
        }
        if (digits == 0) {
            return is_hex ? WC_E_HEXDIGIT : WC_E_DIGIT;
        }
        if (!xml_is_valid_char(val)) {
            return WC_E_INVALIDUNICODE;
        }
        if (!sb_push_cp(out, val)) return E_OUTOFMEMORY;
        return S_OK;
    }

    while (!r_eof(r)) {
        uint32_t cp = 0;
        uint32_t nb = 0;
        HRESULT hr = r_peek_cp(r, &cp, &nb, &eof);
        if (hr != S_OK) return hr;
        if (eof) return MX_E_INPUTEND;
        if (cp == ';') {
            (void)r_next_cp(r, &cp, &eof);
            break;
        }
        if (nlen == 0) {
            if (!xml_is_name_start_char(cp, TRUE)) return WC_E_NAMECHARACTER;
        } else {
            if (!xml_is_name_char(cp, TRUE)) return WC_E_SEMICOLON;
        }
        if (nlen + nb >= sizeof(name)) return WC_E_UNDECLAREDENTITY;
        xml_copy(name + nlen, r->input + r->pos, nb);
        nlen += nb;
        (void)r_next_cp(r, &cp, &eof);
    }
    name[nlen] = '\0';

    if (xml_streq(name, "amp")) {
        return sb_push_byte(out, '&') ? S_OK : E_OUTOFMEMORY;
    }
    if (xml_streq(name, "lt")) {
        return sb_push_byte(out, '<') ? S_OK : E_OUTOFMEMORY;
    }
    if (xml_streq(name, "gt")) {
        return sb_push_byte(out, '>') ? S_OK : E_OUTOFMEMORY;
    }
    if (xml_streq(name, "quot")) {
        return sb_push_byte(out, '"') ? S_OK : E_OUTOFMEMORY;
    }
    if (xml_streq(name, "apos")) {
        return sb_push_byte(out, '\'') ? S_OK : E_OUTOFMEMORY;
    }
    return WC_E_UNDECLAREDENTITY;
}

/* Parse quoted attribute value with XML 1.0 attribute value normalization. */
static HRESULT r_parse_attr_value(XmlReaderSlot *r, char *out, uint32_t out_cap, BYTE *out_quote) {
    BYTE quote;
    StrBuf sb = { out, 0, out_cap };
    out[0] = '\0';

    if (r_eof(r)) return MX_E_INPUTEND;
    quote = r->input[r->pos];
    if (quote != '"' && quote != '\'') {
        return WC_E_QUOTE;
    }
    *out_quote = quote;
    (void)r_next_byte(r);

    while (!r_eof(r)) {
        uint32_t cp = 0;
        BOOL eof = FALSE;
        HRESULT hr;
        BYTE b = r->input[r->pos];
        if (b == quote) {
            (void)r_next_byte(r);
            return S_OK;
        }
        if (b == '<') {
            return WC_E_LESSTHAN;
        }
        if (b == '&') {
            (void)r_next_byte(r);
            hr = r_parse_entity(r, &sb);
            if (hr != S_OK) return hr;
            continue;
        }
        hr = r_next_cp(r, &cp, &eof);
        if (hr != S_OK) return hr;
        if (eof) return MX_E_INPUTEND;
        /* XML 1.0 section 3.3.3: literal \t, \r, \n become space. */
        if (cp == '\t' || cp == '\n' || cp == '\r') {
            cp = ' ';
        }
        if (!sb_push_cp(&sb, cp)) return E_OUTOFMEMORY;
    }
    return MX_E_INPUTEND;
}

/* Parse comment starting just after "<!--". */
static HRESULT r_parse_comment(XmlReaderSlot *r) {
    StrBuf sb = { r->value, 0, VALUE_CAP };
    r->value[0] = '\0';
    while (!r_eof(r)) {
        if (r_starts_with(r, "--")) {
            (void)r_next_byte(r);
            (void)r_next_byte(r);
            if (r_eof(r)) return MX_E_INPUTEND;
            if (r->input[r->pos] != '>') {
                return WC_E_COMMENT;
            }
            (void)r_next_byte(r);
            r->node_type = XmlNodeType_Comment;
            r->value_len = sb.len;
            return S_OK;
        }
        {
            uint32_t cp = 0;
            BOOL eof = FALSE;
            HRESULT hr = r_next_cp(r, &cp, &eof);
            if (hr != S_OK) return hr;
            if (eof) return MX_E_INPUTEND;
            if (!sb_push_cp(&sb, cp)) return E_OUTOFMEMORY;
        }
    }
    return MX_E_INPUTEND;
}

/* Parse CDATA section starting just after "<![CDATA[". */
static HRESULT r_parse_cdata(XmlReaderSlot *r) {
    StrBuf sb = { r->value, 0, VALUE_CAP };
    r->value[0] = '\0';
    while (!r_eof(r)) {
        if (r_starts_with(r, "]]>")) {
            (void)r_next_byte(r);
            (void)r_next_byte(r);
            (void)r_next_byte(r);
            r->node_type = XmlNodeType_CDATA;
            r->value_len = sb.len;
            return S_OK;
        }
        {
            uint32_t cp = 0;
            BOOL eof = FALSE;
            HRESULT hr = r_next_cp(r, &cp, &eof);
            if (hr != S_OK) return hr;
            if (eof) return MX_E_INPUTEND;
            if (!sb_push_cp(&sb, cp)) return E_OUTOFMEMORY;
        }
    }
    return MX_E_INPUTEND;
}

/* Parse XML declaration starting just after "<?xml". */
static HRESULT r_parse_xmldecl(XmlReaderSlot *r) {
    BOOL has_version = FALSE;
    BOOL has_encoding = FALSE;
    BOOL has_standalone = FALSE;
    HRESULT hr;

    if (r->seen_any_node || r->seen_xml_decl) {
        return WC_E_TEXTXMLDECL;
    }

    r->node_type = XmlNodeType_XmlDeclaration;
    xml_strcopy(r->local, NAME_CAP, "xml");
    xml_strcopy(r->qname, QNAME_CAP, "xml");
    r->attr_count = 0;

    for (;;) {
        uint32_t ws = r_skip_ws(r);
        if (r_eof(r)) return MX_E_INPUTEND;
        if (r_starts_with(r, "?>")) {
            (void)r_next_byte(r);
            (void)r_next_byte(r);
            break;
        }
        if (ws == 0) {
            return WC_E_WHITESPACE;
        }
        if (r->attr_count >= MAX_ATTRS) {
            return E_OUTOFMEMORY;
        }
        {
            XmlAttr *a = &r->attrs[r->attr_count];
            xml_zero(a, sizeof(*a));
            a->line_num = r->line_num;
            a->line_pos = r->line_pos;
            hr = r_parse_qname(r, a->prefix, a->local, a->qname);
            if (hr != S_OK) return hr;
            if (a->prefix[0] != '\0') return WC_E_XMLDECL;

            (void)r_skip_ws(r);
            if (r_eof(r)) return MX_E_INPUTEND;
            if (r->input[r->pos] != '=') return WC_E_EQUAL;
            (void)r_next_byte(r);
            (void)r_skip_ws(r);

            a->val_line_num = r->line_num;
            a->val_line_pos = r->line_pos;
            hr = r_parse_attr_value(r, a->value, ATTR_VAL_CAP, &a->quote_char);
            if (hr != S_OK) return hr;

            if (xml_streq(a->local, "version")) {
                if (has_version || has_encoding || has_standalone) return WC_E_XMLDECL;
                if (!xml_streq(a->value, "1.0") && !xml_streq(a->value, "1.1")) {
                    return WC_E_XMLDECL;
                }
                has_version = TRUE;
            } else if (xml_streq(a->local, "encoding")) {
                if (!has_version || has_encoding || has_standalone) return WC_E_XMLDECL;
                has_encoding = TRUE;
            } else if (xml_streq(a->local, "standalone")) {
                if (!has_version || has_standalone) return WC_E_XMLDECL;
                if (!xml_streq(a->value, "yes") && !xml_streq(a->value, "no")) {
                    return WC_E_XMLDECL;
                }
                has_standalone = TRUE;
            } else {
                return WC_E_XMLDECL;
            }
            r->attr_count++;
        }
    }

    if (!has_version) return WC_E_XMLDECL;
    r->seen_xml_decl = TRUE;
    r->seen_any_node = TRUE;
    return S_OK;
}

/* Parse Processing Instruction starting just after "<?". */
static HRESULT r_parse_pi(XmlReaderSlot *r) {
    char prefix[NAME_CAP];
    char local[NAME_CAP];
    char qname[QNAME_CAP];
    StrBuf sb = { r->value, 0, VALUE_CAP };
    uint32_t ws;
    HRESULT hr;

    hr = r_parse_qname(r, prefix, local, qname);
    if (hr != S_OK) return hr;
    if (prefix[0] != '\0') return NC_E_NAMECOLON;

    if ((local[0] == 'x' || local[0] == 'X') &&
        (local[1] == 'm' || local[1] == 'M') &&
        (local[2] == 'l' || local[2] == 'L') &&
        local[3] == '\0') {
        if (local[0] == 'x' && local[1] == 'm' && local[2] == 'l') {
            return r_parse_xmldecl(r);
        }
        return WC_E_PI;
    }

    r->node_type = XmlNodeType_ProcessingInstruction;
    xml_strcopy(r->local, NAME_CAP, local);
    xml_strcopy(r->qname, QNAME_CAP, local);
    r->value[0] = '\0';

    ws = r_skip_ws(r);
    if (r_eof(r)) return MX_E_INPUTEND;
    if (r_starts_with(r, "?>")) {
        (void)r_next_byte(r);
        (void)r_next_byte(r);
        r->value_len = 0;
        r->seen_any_node = TRUE;
        return S_OK;
    }
    if (ws == 0) return WC_E_WHITESPACE;

    while (!r_eof(r)) {
        if (r_starts_with(r, "?>")) {
            (void)r_next_byte(r);
            (void)r_next_byte(r);
            r->value_len = sb.len;
            r->seen_any_node = TRUE;
            return S_OK;
        }
        {
            uint32_t cp = 0;
            BOOL eof = FALSE;
            hr = r_next_cp(r, &cp, &eof);
            if (hr != S_OK) return hr;
            if (eof) return MX_E_INPUTEND;
            if (!sb_push_cp(&sb, cp)) return E_OUTOFMEMORY;
        }
    }
    return MX_E_INPUTEND;
}

/* Parse start element or empty element starting just after '<'. */
static HRESULT r_parse_start_element(XmlReaderSlot *r) {
    char elem_prefix[NAME_CAP];
    char elem_local[NAME_CAP];
    char elem_qname[QNAME_CAP];
    uint32_t new_depth = r->elem_depth + 1u;
    uint32_t i;
    uint32_t j;
    BOOL is_empty = FALSE;
    HRESULT hr;

    if (r->conformance_level == XmlConformanceLevel_Document && r->root_closed) {
        return WC_E_ROOTELEMENT;
    }
    if (new_depth > r->max_element_depth || new_depth > MAX_DEPTH) {
        return WC_E_MAXDEPTH;
    }

    hr = r_parse_qname(r, elem_prefix, elem_local, elem_qname);
    if (hr != S_OK) return hr;

    r->attr_count = 0;
    for (;;) {
        uint32_t ws = r_skip_ws(r);
        if (r_eof(r)) return MX_E_INPUTEND;
        if (r_starts_with(r, "/>")) {
            (void)r_next_byte(r);
            (void)r_next_byte(r);
            is_empty = TRUE;
            break;
        }
        if (r->input[r->pos] == '>') {
            (void)r_next_byte(r);
            break;
        }
        if (ws == 0) {
            return WC_E_WHITESPACE;
        }
        if (r->attr_count >= MAX_ATTRS) {
            return E_OUTOFMEMORY;
        }
        {
            XmlAttr *a = &r->attrs[r->attr_count];
            xml_zero(a, sizeof(*a));
            a->line_num = r->line_num;
            a->line_pos = r->line_pos;

            hr = r_parse_qname(r, a->prefix, a->local, a->qname);
            if (hr != S_OK) return hr;

            (void)r_skip_ws(r);
            if (r_eof(r)) return MX_E_INPUTEND;
            if (r->input[r->pos] != '=') return WC_E_EQUAL;
            (void)r_next_byte(r);
            (void)r_skip_ws(r);

            a->val_line_num = r->line_num;
            a->val_line_pos = r->line_pos;
            hr = r_parse_attr_value(r, a->value, ATTR_VAL_CAP, &a->quote_char);
            if (hr != S_OK) return hr;

            /* Exact QName duplicate check */
            for (i = 0; i < r->attr_count; ++i) {
                if (xml_streq(r->attrs[i].qname, a->qname)) {
                    return WC_E_SYNTAX;
                }
            }

            /* Push namespace declarations onto scope for this element depth */
            if (a->prefix[0] == '\0' && xml_streq(a->local, "xmlns")) {
                a->is_ns_decl = TRUE;
                hr = ns_push(r->ns_stack, &r->ns_count, new_depth, "", a->value, FALSE);
                if (hr != S_OK) return hr;
            } else if (xml_streq(a->prefix, "xmlns")) {
                a->is_ns_decl = TRUE;
                hr = ns_push(r->ns_stack, &r->ns_count, new_depth, a->local, a->value, FALSE);
                if (hr != S_OK) return hr;
            }
            r->attr_count++;
        }
    }

    /* Resolve element namespace URI */
    {
        const char *resolved = ns_lookup(r->ns_stack, r->ns_count, elem_prefix);
        if (elem_prefix[0] != '\0' && !resolved) {
            return NC_E_UNDECLAREDPREFIX;
        }
        xml_strcopy(r->uri, URI_CAP, resolved ? resolved : "");
    }

    /* Resolve attribute namespace URIs and check expanded-name uniqueness */
    for (i = 0; i < r->attr_count; ++i) {
        XmlAttr *a = &r->attrs[i];
        if (a->is_ns_decl) {
            xml_strcopy(a->uri, URI_CAP, XMLNS_NS_URI);
        } else if (a->prefix[0] != '\0') {
            const char *resolved = ns_lookup(r->ns_stack, r->ns_count, a->prefix);
            if (!resolved) {
                return NC_E_UNDECLAREDPREFIX;
            }
            xml_strcopy(a->uri, URI_CAP, resolved);
        } else {
            /* Default namespace does NOT apply to unprefixed attributes */
            a->uri[0] = '\0';
        }
        for (j = 0; j < i; ++j) {
            if (!a->is_ns_decl && !r->attrs[j].is_ns_decl &&
                xml_streq(r->attrs[j].uri, a->uri) &&
                xml_streq(r->attrs[j].local, a->local)) {
                return WC_E_SYNTAX;
            }
        }
    }

    xml_strcopy(r->prefix, NAME_CAP, elem_prefix);
    xml_strcopy(r->local, NAME_CAP, elem_local);
    xml_strcopy(r->qname, QNAME_CAP, elem_qname);
    r->node_type = XmlNodeType_Element;
    r->is_empty_element = is_empty;
    r->node_depth = r->elem_depth;
    r->seen_any_node = TRUE;
    r->seen_root_element = TRUE;

    /* Push frame onto element stack */
    {
        ElemFrame *f = &r->elem_stack[r->elem_depth];
        xml_strcopy(f->prefix, NAME_CAP, elem_prefix);
        xml_strcopy(f->local, NAME_CAP, elem_local);
        xml_strcopy(f->qname, QNAME_CAP, elem_qname);
        xml_strcopy(f->uri, URI_CAP, r->uri);
        r->elem_depth++;
    }
    if (is_empty) {
        r->pending_pop_empty = TRUE;
    }
    return S_OK;
}

/* Parse end element starting just after "</". */
static HRESULT r_parse_end_element(XmlReaderSlot *r) {
    char prefix[NAME_CAP];
    char local[NAME_CAP];
    char qname[QNAME_CAP];
    ElemFrame *top;
    HRESULT hr;

    if (r->elem_depth == 0) {
        return WC_E_ELEMENTMATCH;
    }
    hr = r_parse_qname(r, prefix, local, qname);
    if (hr != S_OK) return hr;
    (void)r_skip_ws(r);
    if (r_eof(r)) return MX_E_INPUTEND;
    if (r->input[r->pos] != '>') {
        return WC_E_GREATERTHAN;
    }
    (void)r_next_byte(r);

    top = &r->elem_stack[r->elem_depth - 1u];
    if (!xml_streq(top->qname, qname)) {
        return WC_E_ELEMENTMATCH;
    }

    r->node_type = XmlNodeType_EndElement;
    xml_strcopy(r->prefix, NAME_CAP, top->prefix);
    xml_strcopy(r->local, NAME_CAP, top->local);
    xml_strcopy(r->qname, QNAME_CAP, top->qname);
    xml_strcopy(r->uri, URI_CAP, top->uri);
    r->node_depth = r->elem_depth - 1u;

    /* Pop element frame and its namespace bindings */
    ns_pop_depth(r->ns_stack, &r->ns_count, r->elem_depth);
    r->elem_depth--;
    if (r->elem_depth == 0 && r->conformance_level == XmlConformanceLevel_Document) {
        r->root_closed = TRUE;
    }
    return S_OK;
}

/* Parse text / whitespace node up to next '<'. */
static HRESULT r_parse_text(XmlReaderSlot *r) {
    StrBuf sb = { r->value, 0, VALUE_CAP };
    BOOL all_ws = TRUE;
    uint32_t close_bracket_run = 0;

    r->value[0] = '\0';
    while (!r_eof(r)) {
        BYTE b = r->input[r->pos];
        if (b == '<') {
            break;
        }
        if (b == '&') {
            uint32_t before = sb.len;
            HRESULT hr;
            close_bracket_run = 0;
            (void)r_next_byte(r);
            hr = r_parse_entity(r, &sb);
            if (hr != S_OK) return hr;
            /* Check if expanded entity contained non-whitespace */
            {
                uint32_t k;
                for (k = before; k < sb.len; ++k) {
                    if (!xml_is_ws((BYTE)sb.data[k])) {
                        all_ws = FALSE;
                        break;
                    }
                }
            }
            continue;
        }
        {
            uint32_t cp = 0;
            BOOL eof = FALSE;
            HRESULT hr = r_next_cp(r, &cp, &eof);
            if (hr != S_OK) return hr;
            if (eof) break;
            if (cp == ']') {
                close_bracket_run++;
            } else if (cp == '>' && close_bracket_run >= 2u) {
                /* XML 1.0 section 2.4: "]]>" is forbidden in CharData. */
                return WC_E_CDSECT;
            } else {
                close_bracket_run = 0;
            }
            if (!xml_is_ws(cp)) {
                all_ws = FALSE;
            }
            if (!sb_push_cp(&sb, cp)) return E_OUTOFMEMORY;
        }
    }

    r->value_len = sb.len;
    r->node_type = all_ws ? XmlNodeType_Whitespace : XmlNodeType_Text;
    if (!all_ws && r->elem_depth == 0 && r->conformance_level == XmlConformanceLevel_Document) {
        return WC_E_ROOTELEMENT;
    }
    r->seen_any_node = TRUE;
    return S_OK;
}

/* ---- Exported Factory & Input/Output Functions (xmllite.h) ---- */

WASM_EXPORT HRESULT CreateXmlReader(const void *riid, uint32_t *ppvObject, void *pMalloc) {
    uint32_t i;
    (void)riid;
    (void)pMalloc;
    if (!ppvObject) return E_POINTER;
    *ppvObject = 0;
    for (i = 0; i < MAX_READERS; ++i) {
        if (!g_readers[i].in_use) {
            XmlReaderSlot *r = &g_readers[i];
            xml_zero(r, sizeof(*r));
            r->magic = READER_MAGIC;
            r->in_use = 1;
            r->ref_count = 1;
            r->read_state = XmlReadState_Initial;
            r->conformance_level = XmlConformanceLevel_Document;
            r->max_element_depth = MAX_DEPTH;
            r->line_num = 1;
            r->line_pos = 1;
            r->attr_index = -1;
            ns_seed_defaults(r->ns_stack, &r->ns_count);
            *ppvObject = i + 1u;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT CreateXmlWriter(const void *riid, uint32_t *ppvObject, void *pMalloc) {
    uint32_t i;
    (void)riid;
    (void)pMalloc;
    if (!ppvObject) return E_POINTER;
    *ppvObject = 0;
    for (i = 0; i < MAX_WRITERS; ++i) {
        if (!g_writers[i].in_use) {
            XmlWriterSlot *w = &g_writers[i];
            xml_zero(w, sizeof(*w));
            w->magic = WRITER_MAGIC;
            w->in_use = 1;
            w->ref_count = 1;
            w->conformance_level = XmlConformanceLevel_Document;
            w->state = WRITER_STATE_INITIAL;
            ns_seed_defaults(w->ns_stack, &w->ns_count);
            *ppvObject = i + 1u;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT CreateXmlReaderInputWithEncodingCodePage(
    const BYTE *data, uint32_t len, uint32_t codePage,
    BOOL fEncodingHint, LPCSTR baseUri, uint32_t *ppInput) {
    uint32_t i;
    (void)fEncodingHint;
    (void)baseUri;
    if (!ppInput) return E_POINTER;
    *ppInput = 0;
    if (!data && len > 0) return E_POINTER;
    if (len > READER_INPUT_CAP) return E_OUTOFMEMORY;
    for (i = 0; i < MAX_INPUTS; ++i) {
        if (!g_inputs[i].in_use) {
            XmlReaderInputSlot *inp = &g_inputs[i];
            xml_zero(inp, sizeof(*inp));
            inp->magic = INPUT_MAGIC;
            inp->in_use = 1;
            inp->ref_count = 1;
            inp->code_page = codePage ? codePage : 65001u;
            xml_strcopy(inp->encoding_name, sizeof(inp->encoding_name), "utf-8");
            if (len > 0) xml_copy(inp->buf, data, len);
            inp->len = len;
            *ppInput = i + 1u;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT CreateXmlReaderInputWithEncodingName(
    const BYTE *data, uint32_t len, LPCSTR encodingName,
    BOOL fEncodingHint, LPCSTR baseUri, uint32_t *ppInput) {
    HRESULT hr = CreateXmlReaderInputWithEncodingCodePage(
        data, len, 65001u, fEncodingHint, baseUri, ppInput);
    if (hr == S_OK && encodingName && encodingName[0] != '\0') {
        XmlReaderInputSlot *inp = get_input(*ppInput);
        if (inp) {
            xml_strcopy(inp->encoding_name, sizeof(inp->encoding_name), encodingName);
        }
    }
    return hr;
}

WASM_EXPORT HRESULT CreateXmlWriterOutputWithEncodingCodePage(
    uint32_t codePage, uint32_t *ppOutput) {
    uint32_t i;
    if (!ppOutput) return E_POINTER;
    *ppOutput = 0;
    for (i = 0; i < MAX_OUTPUTS; ++i) {
        if (!g_outputs[i].in_use) {
            XmlWriterOutputSlot *outp = &g_outputs[i];
            xml_zero(outp, sizeof(*outp));
            outp->magic = OUTPUT_MAGIC;
            outp->in_use = 1;
            outp->ref_count = 1;
            outp->code_page = codePage ? codePage : 65001u;
            xml_strcopy(outp->encoding_name, sizeof(outp->encoding_name), "utf-8");
            *ppOutput = i + 1u;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT CreateXmlWriterOutputWithEncodingName(
    LPCSTR encodingName, uint32_t *ppOutput) {
    HRESULT hr = CreateXmlWriterOutputWithEncodingCodePage(65001u, ppOutput);
    if (hr == S_OK && encodingName && encodingName[0] != '\0') {
        XmlWriterOutputSlot *outp = get_output(*ppOutput);
        if (outp) {
            xml_strcopy(outp->encoding_name, sizeof(outp->encoding_name), encodingName);
        }
    }
    return hr;
}

/* ---- IXmlReader methods ---- */

WASM_EXPORT ULONG IXmlReader_AddRef(uint32_t reader) {
    XmlReaderSlot *r = get_reader(reader);
    if (!r) return 0;
    return ++r->ref_count;
}

WASM_EXPORT ULONG IXmlReader_Release(uint32_t reader) {
    XmlReaderSlot *r = get_reader(reader);
    if (!r) return 0;
    if (r->ref_count > 1u) {
        return --r->ref_count;
    }
    xml_zero(r, sizeof(*r));
    return 0;
}

WASM_EXPORT HRESULT IXmlReader_SetInputBuffer(uint32_t reader, const BYTE *data, uint32_t len) {
    XmlReaderSlot *r = get_reader(reader);
    uint32_t offset = 0;
    if (!r) return E_INVALIDARG;
    if (!data && len > 0) return E_POINTER;
    if (len > READER_INPUT_CAP) return E_OUTOFMEMORY;

    /* Strip UTF-8 BOM if present */
    if (len >= 3u && data[0] == 0xEFu && data[1] == 0xBBu && data[2] == 0xBFu) {
        offset = 3u;
    }

    r->input_len = len - offset;
    if (r->input_len > 0) {
        xml_copy(r->input, data + offset, r->input_len);
    }
    r->pos = 0;
    r->line_num = 1;
    r->line_pos = 1;
    r->read_state = XmlReadState_Initial;
    r->last_error = S_OK;
    r->seen_any_node = FALSE;
    r->seen_xml_decl = FALSE;
    r->seen_root_element = FALSE;
    r->root_closed = FALSE;
    r->pending_pop_empty = FALSE;
    r->elem_depth = 0;
    r->node_depth = 0;
    ns_seed_defaults(r->ns_stack, &r->ns_count);
    r_clear_current_node(r);
    return S_OK;
}

WASM_EXPORT HRESULT IXmlReader_SetInput(uint32_t reader, uint32_t inputHandle) {
    XmlReaderInputSlot *inp = get_input(inputHandle);
    if (!inp) return E_INVALIDARG;
    return IXmlReader_SetInputBuffer(reader, inp->buf, inp->len);
}

WASM_EXPORT HRESULT IXmlReader_GetProperty(uint32_t reader, uint32_t property, uint32_t *outValue) {
    XmlReaderSlot *r = get_reader(reader);
    if (!r) return E_INVALIDARG;
    if (!outValue) return E_POINTER;
    switch (property) {
        case XmlReaderProperty_ConformanceLevel:
            *outValue = r->conformance_level;
            return S_OK;
        case XmlReaderProperty_ReadState:
            *outValue = r->read_state;
            return S_OK;
        case XmlReaderProperty_MaxElementDepth:
            *outValue = r->max_element_depth;
            return S_OK;
        case XmlReaderProperty_DtdProcessing:
            *outValue = r->dtd_processing;
            return S_OK;
        case XmlReaderProperty_RandomAccess:
            *outValue = 0;
            return S_OK;
        default:
            return E_NOTIMPL;
    }
}

WASM_EXPORT HRESULT IXmlReader_SetProperty(uint32_t reader, uint32_t property, uint32_t value) {
    XmlReaderSlot *r = get_reader(reader);
    if (!r) return E_INVALIDARG;
    switch (property) {
        case XmlReaderProperty_ConformanceLevel:
            if (value != XmlConformanceLevel_Fragment &&
                value != XmlConformanceLevel_Document &&
                value != XmlConformanceLevel_Auto) {
                return E_INVALIDARG;
            }
            r->conformance_level = (value == XmlConformanceLevel_Auto)
                ? XmlConformanceLevel_Document : value;
            return S_OK;
        case XmlReaderProperty_MaxElementDepth:
            if (value == 0 || value > MAX_DEPTH) return E_INVALIDARG;
            r->max_element_depth = value;
            return S_OK;
        case XmlReaderProperty_DtdProcessing:
            r->dtd_processing = value;
            return S_OK;
        default:
            return E_NOTIMPL;
    }
}

WASM_EXPORT HRESULT IXmlReader_Read(uint32_t reader, uint32_t *pNodeType) {
    XmlReaderSlot *r = get_reader(reader);
    HRESULT hr;

    if (!r) return E_INVALIDARG;
    if (r->read_state == XmlReadState_Error) return r->last_error;
    if (r->read_state == XmlReadState_EndOfFile || r->read_state == XmlReadState_Closed) {
        if (pNodeType) *pNodeType = XmlNodeType_None;
        return S_FALSE;
    }
    if (r->read_state == XmlReadState_Initial) {
        r->read_state = XmlReadState_Interactive;
    }

    /* If previous node was an empty element (<a/>), pop its frame now */
    if (r->pending_pop_empty) {
        r->pending_pop_empty = FALSE;
        if (r->elem_depth > 0) {
            ns_pop_depth(r->ns_stack, &r->ns_count, r->elem_depth);
            r->elem_depth--;
            if (r->elem_depth == 0 && r->conformance_level == XmlConformanceLevel_Document) {
                r->root_closed = TRUE;
            }
        }
    }

    r_clear_current_node(r);
    r->node_depth = r->elem_depth;
    r->node_line_num = r->line_num;
    r->node_line_pos = r->line_pos;

    if (r_eof(r)) {
        if (r->elem_depth > 0) {
            return r_fail(r, MX_E_INPUTEND);
        }
        if (r->conformance_level == XmlConformanceLevel_Document && !r->seen_root_element) {
            return r_fail(r, WC_E_ROOTELEMENT);
        }
        r->read_state = XmlReadState_EndOfFile;
        if (pNodeType) *pNodeType = XmlNodeType_None;
        return S_FALSE;
    }

    if (r->input[r->pos] == '<') {
        if (r_starts_with(r, "<!--")) {
            (void)r_next_byte(r);
            (void)r_next_byte(r);
            (void)r_next_byte(r);
            (void)r_next_byte(r);
            hr = r_parse_comment(r);
            if (hr != S_OK) return r_fail(r, hr);
            r->seen_any_node = TRUE;
        } else if (r_starts_with(r, "<![CDATA[")) {
            uint32_t k;
            if (r->elem_depth == 0 && r->conformance_level == XmlConformanceLevel_Document) {
                return r_fail(r, WC_E_ROOTELEMENT);
            }
            for (k = 0; k < 9u; ++k) (void)r_next_byte(r);
            hr = r_parse_cdata(r);
            if (hr != S_OK) return r_fail(r, hr);
            r->seen_any_node = TRUE;
        } else if (r_starts_with(r, "<?")) {
            (void)r_next_byte(r);
            (void)r_next_byte(r);
            hr = r_parse_pi(r);
            if (hr != S_OK) return r_fail(r, hr);
        } else if (r_starts_with(r, "</")) {
            (void)r_next_byte(r);
            (void)r_next_byte(r);
            hr = r_parse_end_element(r);
            if (hr != S_OK) return r_fail(r, hr);
        } else {
            (void)r_next_byte(r);
            hr = r_parse_start_element(r);
            if (hr != S_OK) return r_fail(r, hr);
        }
    } else {
        hr = r_parse_text(r);
        if (hr != S_OK) return r_fail(r, hr);
    }

    if (pNodeType) *pNodeType = r->node_type;
    return S_OK;
}

WASM_EXPORT HRESULT IXmlReader_GetNodeType(uint32_t reader, uint32_t *pNodeType) {
    XmlReaderSlot *r = get_reader(reader);
    if (!r) return E_INVALIDARG;
    if (!pNodeType) return E_POINTER;
    if (r->attr_index >= 0) {
        *pNodeType = XmlNodeType_Attribute;
    } else {
        *pNodeType = r->node_type;
    }
    return S_OK;
}

WASM_EXPORT HRESULT IXmlReader_MoveToFirstAttribute(uint32_t reader) {
    XmlReaderSlot *r = get_reader(reader);
    if (!r) return E_INVALIDARG;
    if (r->attr_count == 0) return S_FALSE;
    r->attr_index = 0;
    return S_OK;
}

WASM_EXPORT HRESULT IXmlReader_MoveToNextAttribute(uint32_t reader) {
    XmlReaderSlot *r = get_reader(reader);
    if (!r) return E_INVALIDARG;
    if (r->attr_count == 0) return S_FALSE;
    if (r->attr_index < 0) {
        r->attr_index = 0;
        return S_OK;
    }
    if ((uint32_t)(r->attr_index + 1) >= r->attr_count) {
        return S_FALSE;
    }
    r->attr_index++;
    return S_OK;
}

WASM_EXPORT HRESULT IXmlReader_MoveToAttributeByName(
    uint32_t reader, LPCSTR localName, LPCSTR namespaceUri) {
    XmlReaderSlot *r = get_reader(reader);
    uint32_t i;
    if (!r) return E_INVALIDARG;
    if (!localName) return E_POINTER;
    if (!namespaceUri) namespaceUri = "";
    for (i = 0; i < r->attr_count; ++i) {
        if (xml_streq(r->attrs[i].local, localName) &&
            xml_streq(r->attrs[i].uri, namespaceUri)) {
            r->attr_index = (int32_t)i;
            return S_OK;
        }
    }
    return S_FALSE;
}

WASM_EXPORT HRESULT IXmlReader_MoveToElement(uint32_t reader) {
    XmlReaderSlot *r = get_reader(reader);
    if (!r) return E_INVALIDARG;
    if (r->attr_index < 0) return S_FALSE;
    r->attr_index = -1;
    return S_OK;
}

WASM_EXPORT HRESULT IXmlReader_GetAttributeCount(uint32_t reader, uint32_t *pCount) {
    XmlReaderSlot *r = get_reader(reader);
    if (!r) return E_INVALIDARG;
    if (!pCount) return E_POINTER;
    *pCount = r->attr_count;
    return S_OK;
}

WASM_EXPORT BOOL IXmlReader_IsEmptyElement(uint32_t reader) {
    XmlReaderSlot *r = get_reader(reader);
    if (!r) return FALSE;
    return (r->node_type == XmlNodeType_Element && r->is_empty_element) ? TRUE : FALSE;
}

WASM_EXPORT BOOL IXmlReader_IsEOF(uint32_t reader) {
    XmlReaderSlot *r = get_reader(reader);
    if (!r) return TRUE;
    return (r->read_state == XmlReadState_EndOfFile) ? TRUE : FALSE;
}

WASM_EXPORT HRESULT IXmlReader_GetDepth(uint32_t reader, uint32_t *pDepth) {
    XmlReaderSlot *r = get_reader(reader);
    if (!r) return E_INVALIDARG;
    if (!pDepth) return E_POINTER;
    if (r->attr_index >= 0) {
        *pDepth = r->node_depth + 1u;
    } else {
        *pDepth = r->node_depth;
    }
    return S_OK;
}

WASM_EXPORT HRESULT IXmlReader_GetLineNumber(uint32_t reader, uint32_t *pLineNumber) {
    XmlReaderSlot *r = get_reader(reader);
    if (!r) return E_INVALIDARG;
    if (!pLineNumber) return E_POINTER;
    if (r->attr_index >= 0) {
        *pLineNumber = r->attrs[r->attr_index].line_num;
    } else {
        *pLineNumber = r->node_line_num;
    }
    return S_OK;
}

WASM_EXPORT HRESULT IXmlReader_GetLinePosition(uint32_t reader, uint32_t *pLinePosition) {
    XmlReaderSlot *r = get_reader(reader);
    if (!r) return E_INVALIDARG;
    if (!pLinePosition) return E_POINTER;
    if (r->attr_index >= 0) {
        *pLinePosition = r->attrs[r->attr_index].line_pos;
    } else {
        *pLinePosition = r->node_line_pos;
    }
    return S_OK;
}

static const char *r_current_local(const XmlReaderSlot *r) {
    return (r->attr_index >= 0) ? r->attrs[r->attr_index].local : r->local;
}
static const char *r_current_prefix(const XmlReaderSlot *r) {
    return (r->attr_index >= 0) ? r->attrs[r->attr_index].prefix : r->prefix;
}
static const char *r_current_qname(const XmlReaderSlot *r) {
    return (r->attr_index >= 0) ? r->attrs[r->attr_index].qname : r->qname;
}
static const char *r_current_uri(const XmlReaderSlot *r) {
    return (r->attr_index >= 0) ? r->attrs[r->attr_index].uri : r->uri;
}
static const char *r_current_value(const XmlReaderSlot *r) {
    return (r->attr_index >= 0) ? r->attrs[r->attr_index].value : r->value;
}

WASM_EXPORT HRESULT IXmlReader_GetLocalName(uint32_t reader, uint32_t *pPtr, uint32_t *pLen) {
    XmlReaderSlot *r = get_reader(reader);
    const char *s;
    if (!r) return E_INVALIDARG;
    if (!pPtr) return E_POINTER;
    s = r_current_local(r);
    *pPtr = (uint32_t)(uintptr_t)s;
    if (pLen) *pLen = xml_strlen(s);
    return S_OK;
}

WASM_EXPORT HRESULT IXmlReader_GetPrefix(uint32_t reader, uint32_t *pPtr, uint32_t *pLen) {
    XmlReaderSlot *r = get_reader(reader);
    const char *s;
    if (!r) return E_INVALIDARG;
    if (!pPtr) return E_POINTER;
    s = r_current_prefix(r);
    *pPtr = (uint32_t)(uintptr_t)s;
    if (pLen) *pLen = xml_strlen(s);
    return S_OK;
}

WASM_EXPORT HRESULT IXmlReader_GetQualifiedName(uint32_t reader, uint32_t *pPtr, uint32_t *pLen) {
    XmlReaderSlot *r = get_reader(reader);
    const char *s;
    if (!r) return E_INVALIDARG;
    if (!pPtr) return E_POINTER;
    s = r_current_qname(r);
    *pPtr = (uint32_t)(uintptr_t)s;
    if (pLen) *pLen = xml_strlen(s);
    return S_OK;
}

WASM_EXPORT HRESULT IXmlReader_GetNamespaceUri(uint32_t reader, uint32_t *pPtr, uint32_t *pLen) {
    XmlReaderSlot *r = get_reader(reader);
    const char *s;
    if (!r) return E_INVALIDARG;
    if (!pPtr) return E_POINTER;
    s = r_current_uri(r);
    *pPtr = (uint32_t)(uintptr_t)s;
    if (pLen) *pLen = xml_strlen(s);
    return S_OK;
}

WASM_EXPORT HRESULT IXmlReader_GetValue(uint32_t reader, uint32_t *pPtr, uint32_t *pLen) {
    XmlReaderSlot *r = get_reader(reader);
    const char *s;
    if (!r) return E_INVALIDARG;
    if (!pPtr) return E_POINTER;
    s = r_current_value(r);
    *pPtr = (uint32_t)(uintptr_t)s;
    if (pLen) *pLen = xml_strlen(s);
    return S_OK;
}

WASM_EXPORT HRESULT IXmlReader_GetLocalNameW(uint32_t reader, uint32_t *pPtr, uint32_t *pLen) {
    XmlReaderSlot *r = get_reader(reader);
    const char *s;
    uint32_t n;
    if (!r) return E_INVALIDARG;
    if (!pPtr) return E_POINTER;
    s = r_current_local(r);
    n = utf8_to_utf16_buf(s, xml_strlen(s), g_wide_buf, WIDE_BUF_CAP);
    *pPtr = (uint32_t)(uintptr_t)g_wide_buf;
    if (pLen) *pLen = n;
    return S_OK;
}

WASM_EXPORT HRESULT IXmlReader_GetPrefixW(uint32_t reader, uint32_t *pPtr, uint32_t *pLen) {
    XmlReaderSlot *r = get_reader(reader);
    const char *s;
    uint32_t n;
    if (!r) return E_INVALIDARG;
    if (!pPtr) return E_POINTER;
    s = r_current_prefix(r);
    n = utf8_to_utf16_buf(s, xml_strlen(s), g_wide_buf, WIDE_BUF_CAP);
    *pPtr = (uint32_t)(uintptr_t)g_wide_buf;
    if (pLen) *pLen = n;
    return S_OK;
}

WASM_EXPORT HRESULT IXmlReader_GetValueW(uint32_t reader, uint32_t *pPtr, uint32_t *pLen) {
    XmlReaderSlot *r = get_reader(reader);
    const char *s;
    uint32_t n;
    if (!r) return E_INVALIDARG;
    if (!pPtr) return E_POINTER;
    s = r_current_value(r);
    n = utf8_to_utf16_buf(s, xml_strlen(s), g_wide_buf, WIDE_BUF_CAP);
    *pPtr = (uint32_t)(uintptr_t)g_wide_buf;
    if (pLen) *pLen = n;
    return S_OK;
}

WASM_EXPORT HRESULT IXmlReader_GetLastError(uint32_t reader) {
    XmlReaderSlot *r = get_reader(reader);
    if (!r) return E_INVALIDARG;
    return r->last_error;
}

/* ---- IXmlWriter helpers ---- */

static HRESULT w_fail(XmlWriterSlot *w, HRESULT hr) {
    w->state = WRITER_STATE_ERROR;
    w->last_error = hr;
    return hr;
}

static HRESULT w_put_byte(XmlWriterSlot *w, BYTE b) {
    if (w->output_len >= WRITER_OUTPUT_CAP) return E_OUTOFMEMORY;
    w->output[w->output_len++] = b;
    return S_OK;
}

static HRESULT w_put_bytes(XmlWriterSlot *w, const BYTE *data, uint32_t len) {
    if (w->output_len + len > WRITER_OUTPUT_CAP) return E_OUTOFMEMORY;
    xml_copy(w->output + w->output_len, data, len);
    w->output_len += len;
    return S_OK;
}

static HRESULT w_put_cstr(XmlWriterSlot *w, const char *s) {
    if (!s) return S_OK;
    return w_put_bytes(w, (const BYTE *)s, xml_strlen(s));
}

static HRESULT w_put_escaped(XmlWriterSlot *w, const BYTE *data, uint32_t len, BOOL is_attr) {
    uint32_t i = 0;
    while (i < len) {
        BYTE b = data[i++];
        HRESULT hr = S_OK;
        if (b == '&') {
            hr = w_put_cstr(w, "&amp;");
        } else if (b == '<') {
            hr = w_put_cstr(w, "&lt;");
        } else if (b == '>') {
            hr = w_put_cstr(w, "&gt;");
        } else if (is_attr && b == '"') {
            hr = w_put_cstr(w, "&quot;");
        } else {
            hr = w_put_byte(w, b);
        }
        if (hr != S_OK) return hr;
    }
    return S_OK;
}

static HRESULT w_close_start_tag(XmlWriterSlot *w) {
    if (w->in_start_tag) {
        HRESULT hr = w_put_byte(w, '>');
        if (hr != S_OK) return hr;
        w->in_start_tag = FALSE;
        w->open_attr_count = 0;
    }
    return S_OK;
}

static HRESULT w_write_indent(XmlWriterSlot *w, uint32_t depth) {
    uint32_t i;
    HRESULT hr;
    if (!w->indent) return S_OK;
    if (w->output_len > 0) {
        hr = w_put_byte(w, '\n');
        if (hr != S_OK) return hr;
    }
    for (i = 0; i < depth; ++i) {
        hr = w_put_bytes(w, (const BYTE *)"  ", 2u);
        if (hr != S_OK) return hr;
    }
    return S_OK;
}

static HRESULT w_validate_name(const char *s) {
    uint32_t len;
    uint32_t pos = 0;
    BOOL first = TRUE;
    if (!s || s[0] == '\0') return E_INVALIDARG;
    len = xml_strnlen(s, NAME_CAP);
    while (pos < len) {
        uint32_t nb = 0;
        uint32_t cp = utf8_decode_one((const BYTE *)s, len, pos, &nb);
        if (cp == 0xFFFFFFFFu || nb == 0) return MX_E_ENCODING;
        if (first) {
            if (!xml_is_name_start_char(cp, FALSE)) return WC_E_NAMECHARACTER;
            first = FALSE;
        } else {
            if (!xml_is_name_char(cp, FALSE)) return WC_E_NAMECHARACTER;
        }
        pos += nb;
    }
    return S_OK;
}

static HRESULT w_emit_raw_attr(XmlWriterSlot *w, const char *prefix, const char *local,
                               const char *uri, const char *value) {
    HRESULT hr;
    uint32_t i;

    for (i = 0; i < w->open_attr_count; ++i) {
        if (xml_streq(w->open_attrs[i].prefix, prefix ? prefix : "") &&
            xml_streq(w->open_attrs[i].local, local)) {
            return WR_E_DUPLICATEATTRIBUTE;
        }
    }
    if (w->open_attr_count >= MAX_ATTRS) return E_OUTOFMEMORY;

    hr = w_put_byte(w, ' ');
    if (hr != S_OK) return hr;
    if (prefix && prefix[0] != '\0') {
        hr = w_put_cstr(w, prefix);
        if (hr != S_OK) return hr;
        hr = w_put_byte(w, ':');
        if (hr != S_OK) return hr;
    }
    hr = w_put_cstr(w, local);
    if (hr != S_OK) return hr;
    hr = w_put_bytes(w, (const BYTE *)"=\"", 2u);
    if (hr != S_OK) return hr;
    if (value) {
        hr = w_put_escaped(w, (const BYTE *)value, xml_strlen(value), TRUE);
        if (hr != S_OK) return hr;
    }
    hr = w_put_byte(w, '"');
    if (hr != S_OK) return hr;

    {
        WriterAttrRecord *rec = &w->open_attrs[w->open_attr_count++];
        xml_strcopy(rec->prefix, NAME_CAP, prefix ? prefix : "");
        xml_strcopy(rec->local, NAME_CAP, local);
        xml_strcopy(rec->uri, URI_CAP, uri ? uri : "");
    }
    return S_OK;
}

/* ---- IXmlWriter methods ---- */

WASM_EXPORT ULONG IXmlWriter_AddRef(uint32_t writer) {
    XmlWriterSlot *w = get_writer(writer);
    if (!w) return 0;
    return ++w->ref_count;
}

WASM_EXPORT ULONG IXmlWriter_Release(uint32_t writer) {
    XmlWriterSlot *w = get_writer(writer);
    if (!w) return 0;
    if (w->ref_count > 1u) {
        return --w->ref_count;
    }
    xml_zero(w, sizeof(*w));
    return 0;
}

WASM_EXPORT HRESULT IXmlWriter_SetOutput(uint32_t writer, uint32_t outputHandle) {
    XmlWriterSlot *w = get_writer(writer);
    XmlWriterOutputSlot *outp = get_output(outputHandle);
    if (!w || !outp) return E_INVALIDARG;
    outp->target_writer_id = writer;
    w->output_len = 0;
    w->state = WRITER_STATE_INITIAL;
    w->in_start_tag = FALSE;
    w->start_tag_has_child_elem = FALSE;
    w->has_written_root = FALSE;
    w->saw_start_doc = FALSE;
    w->elem_depth = 0;
    w->open_attr_count = 0;
    w->last_error = S_OK;
    ns_seed_defaults(w->ns_stack, &w->ns_count);
    return S_OK;
}

WASM_EXPORT HRESULT IXmlWriter_GetOutput(uint32_t writer, uint32_t *pPtr, uint32_t *pLen) {
    XmlWriterSlot *w = get_writer(writer);
    if (!w) return E_INVALIDARG;
    if (!pPtr) return E_POINTER;
    *pPtr = (uint32_t)(uintptr_t)w->output;
    if (pLen) *pLen = w->output_len;
    return S_OK;
}

WASM_EXPORT HRESULT IXmlWriter_GetProperty(uint32_t writer, uint32_t property, uint32_t *outValue) {
    XmlWriterSlot *w = get_writer(writer);
    if (!w) return E_INVALIDARG;
    if (!outValue) return E_POINTER;
    switch (property) {
        case XmlWriterProperty_ConformanceLevel:
            *outValue = w->conformance_level;
            return S_OK;
        case XmlWriterProperty_Indent:
            *outValue = w->indent ? 1u : 0u;
            return S_OK;
        case XmlWriterProperty_ByteOrderMark:
            *outValue = w->byte_order_mark ? 1u : 0u;
            return S_OK;
        case XmlWriterProperty_OmitXmlDeclaration:
            *outValue = w->omit_xml_decl ? 1u : 0u;
            return S_OK;
        default:
            return E_NOTIMPL;
    }
}

WASM_EXPORT HRESULT IXmlWriter_SetProperty(uint32_t writer, uint32_t property, uint32_t value) {
    XmlWriterSlot *w = get_writer(writer);
    if (!w) return E_INVALIDARG;
    switch (property) {
        case XmlWriterProperty_ConformanceLevel:
            if (value != XmlConformanceLevel_Fragment &&
                value != XmlConformanceLevel_Document &&
                value != XmlConformanceLevel_Auto) {
                return E_INVALIDARG;
            }
            w->conformance_level = (value == XmlConformanceLevel_Auto)
                ? XmlConformanceLevel_Document : value;
            return S_OK;
        case XmlWriterProperty_Indent:
            w->indent = value ? TRUE : FALSE;
            return S_OK;
        case XmlWriterProperty_ByteOrderMark:
            w->byte_order_mark = value ? TRUE : FALSE;
            return S_OK;
        case XmlWriterProperty_OmitXmlDeclaration:
            w->omit_xml_decl = value ? TRUE : FALSE;
            return S_OK;
        default:
            return E_NOTIMPL;
    }
}

WASM_EXPORT HRESULT IXmlWriter_WriteStartDocument(uint32_t writer, uint32_t standalone) {
    XmlWriterSlot *w = get_writer(writer);
    HRESULT hr;
    if (!w) return E_INVALIDARG;
    if (w->state != WRITER_STATE_INITIAL) {
        return w_fail(w, WR_E_INVALIDACTION);
    }
    if (standalone > XmlStandalone_No) {
        return E_INVALIDARG;
    }
    if (w->byte_order_mark) {
        static const BYTE bom[3] = { 0xEFu, 0xBBu, 0xBFu };
        hr = w_put_bytes(w, bom, 3u);
        if (hr != S_OK) return w_fail(w, hr);
    }
    if (!w->omit_xml_decl) {
        hr = w_put_cstr(w, "<?xml version=\"1.0\" encoding=\"utf-8\"");
        if (hr != S_OK) return w_fail(w, hr);
        if (standalone == XmlStandalone_Yes) {
            hr = w_put_cstr(w, " standalone=\"yes\"");
        } else if (standalone == XmlStandalone_No) {
            hr = w_put_cstr(w, " standalone=\"no\"");
        }
        if (hr != S_OK) return w_fail(w, hr);
        hr = w_put_cstr(w, "?>");
        if (hr != S_OK) return w_fail(w, hr);
    }
    w->saw_start_doc = TRUE;
    w->state = WRITER_STATE_PROLOG;
    return S_OK;
}

WASM_EXPORT HRESULT IXmlWriter_WriteStartElement(
    uint32_t writer, LPCSTR prefix, LPCSTR localName, LPCSTR namespaceUri) {
    XmlWriterSlot *w = get_writer(writer);
    const char *p = prefix ? prefix : "";
    const char *u = namespaceUri ? namespaceUri : "";
    BOOL need_xmlns = FALSE;
    uint32_t new_depth;
    HRESULT hr;

    if (!w) return E_INVALIDARG;
    if (!localName || localName[0] == '\0') return E_INVALIDARG;
    if (w->state == WRITER_STATE_ERROR || w->state == WRITER_STATE_CLOSED) {
        return w->last_error ? w->last_error : WR_E_INVALIDACTION;
    }
    if (w->elem_depth == 0 && w->has_written_root &&
        w->conformance_level == XmlConformanceLevel_Document) {
        return w_fail(w, WC_E_ROOTELEMENT);
    }
    if (w->elem_depth >= MAX_DEPTH) {
        return w_fail(w, WC_E_MAXDEPTH);
    }

    hr = w_validate_name(localName);
    if (hr != S_OK) return w_fail(w, hr);
    if (p[0] != '\0') {
        hr = w_validate_name(p);
        if (hr != S_OK) return w_fail(w, hr);
    }

    if (w->in_start_tag) {
        hr = w_close_start_tag(w);
        if (hr != S_OK) return w_fail(w, hr);
    }
    if (w->elem_depth > 0) {
        w->start_tag_has_child_elem = TRUE;
    }
    hr = w_write_indent(w, w->elem_depth);
    if (hr != S_OK) return w_fail(w, hr);

    hr = w_put_byte(w, '<');
    if (hr != S_OK) return w_fail(w, hr);
    if (p[0] != '\0') {
        hr = w_put_cstr(w, p);
        if (hr != S_OK) return w_fail(w, hr);
        hr = w_put_byte(w, ':');
        if (hr != S_OK) return w_fail(w, hr);
    }
    hr = w_put_cstr(w, localName);
    if (hr != S_OK) return w_fail(w, hr);

    new_depth = w->elem_depth + 1u;
    w->open_attr_count = 0;

    if (u[0] != '\0') {
        const char *existing = ns_lookup(w->ns_stack, w->ns_count, p);
        if (!existing || !xml_streq(existing, u)) {
            hr = ns_push(w->ns_stack, &w->ns_count, new_depth, p, u, TRUE);
            if (hr != S_OK) return w_fail(w, hr);
            need_xmlns = TRUE;
        }
    } else if (p[0] != '\0') {
        const char *existing = ns_lookup(w->ns_stack, w->ns_count, p);
        if (!existing) {
            return w_fail(w, WR_E_NAMESPACEUNDECLARED);
        }
        u = existing;
    }

    if (need_xmlns) {
        if (p[0] == '\0') {
            hr = w_emit_raw_attr(w, "", "xmlns", XMLNS_NS_URI, u);
        } else {
            hr = w_emit_raw_attr(w, "xmlns", p, XMLNS_NS_URI, u);
        }
        if (hr != S_OK) return w_fail(w, hr);
    }

    {
        ElemFrame *f = &w->elem_stack[w->elem_depth];
        xml_strcopy(f->prefix, NAME_CAP, p);
        xml_strcopy(f->local, NAME_CAP, localName);
        xml_build_qname(f->qname, QNAME_CAP, p, localName);
        xml_strcopy(f->uri, URI_CAP, u);
        w->elem_depth++;
    }
    w->in_start_tag = TRUE;
    w->start_tag_has_child_elem = FALSE;
    w->has_written_root = TRUE;
    w->state = WRITER_STATE_ELEMENT;
    return S_OK;
}

WASM_EXPORT HRESULT IXmlWriter_WriteAttributeString(
    uint32_t writer, LPCSTR prefix, LPCSTR localName, LPCSTR namespaceUri, LPCSTR value) {
    XmlWriterSlot *w = get_writer(writer);
    const char *p = prefix ? prefix : "";
    const char *u = namespaceUri ? namespaceUri : "";
    HRESULT hr;

    if (!w) return E_INVALIDARG;
    if (!localName || localName[0] == '\0') return E_INVALIDARG;
    if (!w->in_start_tag) {
        return w_fail(w, WR_E_INVALIDACTION);
    }

    hr = w_validate_name(localName);
    if (hr != S_OK) return w_fail(w, hr);
    if (p[0] != '\0') {
        hr = w_validate_name(p);
        if (hr != S_OK) return w_fail(w, hr);
    }

    /* Namespace declaration attribute */
    if (p[0] == '\0' && xml_streq(localName, "xmlns")) {
        hr = ns_push(w->ns_stack, &w->ns_count, w->elem_depth, "", value ? value : "", TRUE);
        if (hr != S_OK) return w_fail(w, hr);
        hr = w_emit_raw_attr(w, "", "xmlns", XMLNS_NS_URI, value ? value : "");
        if (hr != S_OK) return w_fail(w, hr);
        return S_OK;
    }
    if (xml_streq(p, "xmlns")) {
        hr = ns_push(w->ns_stack, &w->ns_count, w->elem_depth, localName, value ? value : "", TRUE);
        if (hr != S_OK) return w_fail(w, hr);
        hr = w_emit_raw_attr(w, "xmlns", localName, XMLNS_NS_URI, value ? value : "");
        if (hr != S_OK) return w_fail(w, hr);
        return S_OK;
    }

    if (p[0] != '\0' && u[0] != '\0') {
        const char *existing = ns_lookup(w->ns_stack, w->ns_count, p);
        if (!existing || !xml_streq(existing, u)) {
            hr = ns_push(w->ns_stack, &w->ns_count, w->elem_depth, p, u, TRUE);
            if (hr != S_OK) return w_fail(w, hr);
            hr = w_emit_raw_attr(w, "xmlns", p, XMLNS_NS_URI, u);
            if (hr != S_OK) return w_fail(w, hr);
        }
    } else if (p[0] != '\0') {
        const char *existing = ns_lookup(w->ns_stack, w->ns_count, p);
        if (!existing) {
            return w_fail(w, WR_E_NAMESPACEUNDECLARED);
        }
        u = existing;
    }

    hr = w_emit_raw_attr(w, p, localName, u, value ? value : "");
    if (hr != S_OK) return w_fail(w, hr);
    return S_OK;
}

WASM_EXPORT HRESULT IXmlWriter_WriteChars(uint32_t writer, const BYTE *data, uint32_t len) {
    XmlWriterSlot *w = get_writer(writer);
    HRESULT hr;
    if (!w) return E_INVALIDARG;
    if (!data && len > 0) return E_POINTER;
    if (w->state == WRITER_STATE_ERROR || w->state == WRITER_STATE_CLOSED) {
        return w->last_error ? w->last_error : WR_E_INVALIDACTION;
    }
    if (len == 0) return S_OK;
    hr = w_close_start_tag(w);
    if (hr != S_OK) return w_fail(w, hr);
    hr = w_put_escaped(w, data, len, FALSE);
    if (hr != S_OK) return w_fail(w, hr);
    w->start_tag_has_child_elem = FALSE;
    return S_OK;
}

WASM_EXPORT HRESULT IXmlWriter_WriteString(uint32_t writer, LPCSTR text) {
    if (!text) return S_OK;
    return IXmlWriter_WriteChars(writer, (const BYTE *)text, xml_strlen(text));
}

WASM_EXPORT HRESULT IXmlWriter_WriteRaw(uint32_t writer, LPCSTR text) {
    XmlWriterSlot *w = get_writer(writer);
    HRESULT hr;
    if (!w) return E_INVALIDARG;
    if (!text) return S_OK;
    hr = w_close_start_tag(w);
    if (hr != S_OK) return w_fail(w, hr);
    hr = w_put_cstr(w, text);
    if (hr != S_OK) return w_fail(w, hr);
    return S_OK;
}

WASM_EXPORT HRESULT IXmlWriter_WriteWhitespace(uint32_t writer, LPCSTR ws) {
    XmlWriterSlot *w = get_writer(writer);
    uint32_t i;
    uint32_t len;
    HRESULT hr;
    if (!w) return E_INVALIDARG;
    if (!ws) return S_OK;
    len = xml_strlen(ws);
    for (i = 0; i < len; ++i) {
        if (!xml_is_ws((BYTE)ws[i])) {
            return w_fail(w, WR_E_NONWHITESPACE);
        }
    }
    hr = w_close_start_tag(w);
    if (hr != S_OK) return w_fail(w, hr);
    hr = w_put_bytes(w, (const BYTE *)ws, len);
    if (hr != S_OK) return w_fail(w, hr);
    return S_OK;
}

WASM_EXPORT HRESULT IXmlWriter_WriteCData(uint32_t writer, LPCSTR text) {
    XmlWriterSlot *w = get_writer(writer);
    uint32_t i;
    uint32_t len;
    HRESULT hr;
    if (!w) return E_INVALIDARG;
    if (w->elem_depth == 0 && w->conformance_level == XmlConformanceLevel_Document) {
        return w_fail(w, WC_E_ROOTELEMENT);
    }
    len = text ? xml_strlen(text) : 0;
    for (i = 0; i + 2u < len; ++i) {
        if (text[i] == ']' && text[i + 1] == ']' && text[i + 2] == '>') {
            return w_fail(w, WC_E_CDSECT);
        }
    }
    hr = w_close_start_tag(w);
    if (hr != S_OK) return w_fail(w, hr);
    hr = w_put_cstr(w, "<![CDATA[");
    if (hr != S_OK) return w_fail(w, hr);
    if (len > 0) {
        hr = w_put_bytes(w, (const BYTE *)text, len);
        if (hr != S_OK) return w_fail(w, hr);
    }
    hr = w_put_cstr(w, "]]>");
    if (hr != S_OK) return w_fail(w, hr);
    return S_OK;
}

WASM_EXPORT HRESULT IXmlWriter_WriteComment(uint32_t writer, LPCSTR text) {
    XmlWriterSlot *w = get_writer(writer);
    uint32_t i;
    uint32_t len;
    HRESULT hr;
    if (!w) return E_INVALIDARG;
    len = text ? xml_strlen(text) : 0;
    for (i = 0; i + 1u < len; ++i) {
        if (text[i] == '-' && text[i + 1] == '-') {
            return w_fail(w, WC_E_COMMENT);
        }
    }
    if (len > 0 && text[len - 1] == '-') {
        return w_fail(w, WC_E_COMMENT);
    }
    hr = w_close_start_tag(w);
    if (hr != S_OK) return w_fail(w, hr);
    hr = w_write_indent(w, w->elem_depth);
    if (hr != S_OK) return w_fail(w, hr);
    hr = w_put_cstr(w, "<!--");
    if (hr != S_OK) return w_fail(w, hr);
    if (len > 0) {
        hr = w_put_bytes(w, (const BYTE *)text, len);
        if (hr != S_OK) return w_fail(w, hr);
    }
    hr = w_put_cstr(w, "-->");
    if (hr != S_OK) return w_fail(w, hr);
    return S_OK;
}

WASM_EXPORT HRESULT IXmlWriter_WriteProcessingInstruction(
    uint32_t writer, LPCSTR name, LPCSTR text) {
    XmlWriterSlot *w = get_writer(writer);
    HRESULT hr;
    if (!w) return E_INVALIDARG;
    hr = w_validate_name(name);
    if (hr != S_OK) return w_fail(w, hr);
    hr = w_close_start_tag(w);
    if (hr != S_OK) return w_fail(w, hr);
    hr = w_write_indent(w, w->elem_depth);
    if (hr != S_OK) return w_fail(w, hr);
    hr = w_put_cstr(w, "<?");
    if (hr != S_OK) return w_fail(w, hr);
    hr = w_put_cstr(w, name);
    if (hr != S_OK) return w_fail(w, hr);
    if (text && text[0] != '\0') {
        hr = w_put_byte(w, ' ');
        if (hr != S_OK) return w_fail(w, hr);
        hr = w_put_cstr(w, text);
        if (hr != S_OK) return w_fail(w, hr);
    }
    hr = w_put_cstr(w, "?>");
    if (hr != S_OK) return w_fail(w, hr);
    return S_OK;
}

WASM_EXPORT HRESULT IXmlWriter_WriteEndElement(uint32_t writer);

WASM_EXPORT HRESULT IXmlWriter_WriteElementString(
    uint32_t writer, LPCSTR prefix, LPCSTR localName, LPCSTR namespaceUri, LPCSTR value) {
    HRESULT hr = IXmlWriter_WriteStartElement(writer, prefix, localName, namespaceUri);
    if (hr != S_OK) return hr;
    if (value && value[0] != '\0') {
        hr = IXmlWriter_WriteString(writer, value);
        if (hr != S_OK) return hr;
    }
    return IXmlWriter_WriteEndElement(writer);
}

WASM_EXPORT HRESULT IXmlWriter_WriteEndElement(uint32_t writer) {
    XmlWriterSlot *w = get_writer(writer);
    ElemFrame *top;
    HRESULT hr;
    if (!w) return E_INVALIDARG;
    if (w->elem_depth == 0) {
        return w_fail(w, WR_E_INVALIDACTION);
    }
    top = &w->elem_stack[w->elem_depth - 1u];
    if (w->in_start_tag) {
        hr = w_put_cstr(w, "/>");
        if (hr != S_OK) return w_fail(w, hr);
        w->in_start_tag = FALSE;
        w->open_attr_count = 0;
    } else {
        if (w->start_tag_has_child_elem) {
            hr = w_write_indent(w, w->elem_depth - 1u);
            if (hr != S_OK) return w_fail(w, hr);
        }
        hr = w_put_cstr(w, "</");
        if (hr != S_OK) return w_fail(w, hr);
        hr = w_put_cstr(w, top->qname);
        if (hr != S_OK) return w_fail(w, hr);
        hr = w_put_byte(w, '>');
        if (hr != S_OK) return w_fail(w, hr);
    }
    ns_pop_depth(w->ns_stack, &w->ns_count, w->elem_depth);
    w->elem_depth--;
    w->start_tag_has_child_elem = (w->elem_depth > 0);
    if (w->elem_depth == 0) {
        w->state = WRITER_STATE_EPILOG;
    }
    return S_OK;
}

WASM_EXPORT HRESULT IXmlWriter_WriteFullEndElement(uint32_t writer) {
    XmlWriterSlot *w = get_writer(writer);
    ElemFrame *top;
    HRESULT hr;
    if (!w) return E_INVALIDARG;
    if (w->elem_depth == 0) {
        return w_fail(w, WR_E_INVALIDACTION);
    }
    top = &w->elem_stack[w->elem_depth - 1u];
    if (w->in_start_tag) {
        hr = w_close_start_tag(w);
        if (hr != S_OK) return w_fail(w, hr);
    } else if (w->start_tag_has_child_elem) {
        hr = w_write_indent(w, w->elem_depth - 1u);
        if (hr != S_OK) return w_fail(w, hr);
    }
    hr = w_put_cstr(w, "</");
    if (hr != S_OK) return w_fail(w, hr);
    hr = w_put_cstr(w, top->qname);
    if (hr != S_OK) return w_fail(w, hr);
    hr = w_put_byte(w, '>');
    if (hr != S_OK) return w_fail(w, hr);
    ns_pop_depth(w->ns_stack, &w->ns_count, w->elem_depth);
    w->elem_depth--;
    w->start_tag_has_child_elem = (w->elem_depth > 0);
    if (w->elem_depth == 0) {
        w->state = WRITER_STATE_EPILOG;
    }
    return S_OK;
}

WASM_EXPORT HRESULT IXmlWriter_WriteEndDocument(uint32_t writer) {
    XmlWriterSlot *w = get_writer(writer);
    if (!w) return E_INVALIDARG;
    if (w->state == WRITER_STATE_ERROR) return w->last_error;
    while (w->elem_depth > 0) {
        HRESULT hr = IXmlWriter_WriteEndElement(writer);
        if (hr != S_OK) return hr;
    }
    w->state = WRITER_STATE_CLOSED;
    return S_OK;
}

WASM_EXPORT HRESULT IXmlWriter_Flush(uint32_t writer) {
    XmlWriterSlot *w = get_writer(writer);
    if (!w) return E_INVALIDARG;
    if (w->state == WRITER_STATE_ERROR) return w->last_error;
    if (w->output_len < WRITER_OUTPUT_CAP) {
        w->output[w->output_len] = '\0';
    }
    return S_OK;
}

WASM_EXPORT HRESULT IXmlWriter_GetLastError(uint32_t writer) {
    XmlWriterSlot *w = get_writer(writer);
    if (!w) return E_INVALIDARG;
    return w->last_error;
}
