/*
 * NT 5.1 (Windows XP SP1) WOW16 OLE 1.0 (base/mvdm/wow16/ole)
 * OLE 1.0 ObjectHeader codec, length-prefixed ANSI string reader/writer,
 * OLESTATUS classifier, clipboard format / standard DDE command classifier,
 * and 32-slot object/document tracking table ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/base/mvdm/wow16/ole/:
 *   - client/ole.h:
 *       OT_LINK (1L), OT_EMBEDDED (2L), OT_STATIC (3L).
 *       OLESTATUS enum: OLE_OK (0), OLE_WAIT_FOR_RELEASE (1), OLE_BUSY (2),
 *       OLE_ERROR_PROTECT_ONLY (3) .. OLE_ERROR_TEMPLATE (30) ..
 *       OLE_ERROR_STATIC_FROM_OTHER_OS (55), OLE_WARN_DELETE_DATA (1000).
 *       OLE_NOTIFICATION (0..6), OLE_RELEASE_METHOD (0..21),
 *       OLEOPT_RENDER (0..2), OLEOPT_UPDATE (0..2).
 *   - client/dll.h:
 *       OS_WIN16 (0x0000), OS_MAC (0x0001).
 *       CT_NULL (0L), CT_LINK (1L), CT_EMBEDDED (2L), CT_STATIC (3L),
 *       CT_OLDLINK (4L), CT_PICTURE (5L).
 *       PROTOCOL_EDIT ("StdFileEditing"), PROTOCOL_STATIC ("Static"),
 *       PROTOCOL_EXECUTE ("StdExecute").
 *   - client/main.c:
 *       dwOleVer = 0x2001L, dwVerToFile = 0x0501L.
 *       Registered clipboard formats: ObjectLink, Link, OwnerLink, Native,
 *       Binary, FileName, NetworkName.
 *   - client/utils.c:
 *       PutStrWithLen / GetStrWithLen (4-byte LE length including NUL).
 *       PutAtomIntoStream / GetAtomFromStream (0 length means empty atom).
 *   - client/ole.c:
 *       OleLoadFromStream version/ctype/protocol/class validation.
 *   - client/le.c:
 *       LeStreamRead / LeStreamWrite object stream framing.
 *   - client/dde.c:
 *       SendStdExit ("[StdExit]"), SendStdClose ("[StdCloseDocument]").
 *   - server/srvrmain.c:
 *       Standard atoms: StdExit, StdNewDocument, StdOpenDocument,
 *       StdEditDocument, StdNewfromTemplate, StdCloseDocument, StdShowItem,
 *       StdDoVerbItem, StdDocumentName.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- Constants from NT 5.1 client/main.c, client/ole.h, client/dll.h --- */

#define OLE16_VER_DLL                   0x2001u /* dwOleVer in client/main.c:90 */
#define OLE16_VER_FILE                  0x0501u /* dwVerToFile in client/main.c:94 */

#define OS_WIN16                        0x0000u /* client/dll.h:34 */
#define OS_MAC                          0x0001u /* client/dll.h:35 */

/* Object types (client/ole.h:45-47 and client/dll.h:40-45) */
#define CT_NULL                         0u
#define OT_LINK                         1u
#define OT_EMBEDDED                     2u
#define OT_STATIC                       3u
#define CT_OLDLINK                      4u
#define CT_PICTURE                      5u

/* OLESTATUS (client/ole.h:73-163) */
#define OLE_OK                          0u
#define OLE_WAIT_FOR_RELEASE            1u
#define OLE_BUSY                        2u
#define OLE_ERROR_PROTECT_ONLY          3u
#define OLE_ERROR_MEMORY                4u
#define OLE_ERROR_STREAM                5u
#define OLE_ERROR_STATIC                6u
#define OLE_ERROR_BLANK                 7u
#define OLE_ERROR_DRAW                  8u
#define OLE_ERROR_METAFILE              9u
#define OLE_ERROR_ABORT                 10u
#define OLE_ERROR_CLIPBOARD             11u
#define OLE_ERROR_FORMAT                12u
#define OLE_ERROR_OBJECT                13u
#define OLE_ERROR_OPTION                14u
#define OLE_ERROR_PROTOCOL              15u
#define OLE_ERROR_ADDRESS               16u
#define OLE_ERROR_NOT_EQUAL             17u
#define OLE_ERROR_HANDLE                18u
#define OLE_ERROR_GENERIC               19u
#define OLE_ERROR_CLASS                 20u
#define OLE_ERROR_SYNTAX                21u
#define OLE_ERROR_DATATYPE              22u
#define OLE_ERROR_PALETTE               23u
#define OLE_ERROR_NOT_LINK              24u
#define OLE_ERROR_NOT_EMPTY             25u
#define OLE_ERROR_SIZE                  26u
#define OLE_ERROR_DRIVE                 27u
#define OLE_ERROR_NETWORK               28u
#define OLE_ERROR_NAME                  29u
#define OLE_ERROR_TEMPLATE              30u
#define OLE_ERROR_NEW                   31u
#define OLE_ERROR_EDIT                  32u
#define OLE_ERROR_OPEN                  33u
#define OLE_ERROR_NOT_OPEN              34u
#define OLE_ERROR_LAUNCH                35u
#define OLE_ERROR_COMM                  36u
#define OLE_ERROR_TERMINATE             37u
#define OLE_ERROR_COMMAND               38u
#define OLE_ERROR_SHOW                  39u
#define OLE_ERROR_DOVERB                40u
#define OLE_ERROR_ADVISE_NATIVE         41u
#define OLE_ERROR_ADVISE_PICT           42u
#define OLE_ERROR_ADVISE_RENAME         43u
#define OLE_ERROR_POKE_NATIVE           44u
#define OLE_ERROR_REQUEST_NATIVE        45u
#define OLE_ERROR_REQUEST_PICT          46u
#define OLE_ERROR_SERVER_BLOCKED        47u
#define OLE_ERROR_REGISTRATION          48u
#define OLE_ERROR_ALREADY_REGISTERED    49u
#define OLE_ERROR_TASK                  50u
#define OLE_ERROR_OUTOFDATE             51u
#define OLE_ERROR_CANT_UPDATE_CLIENT    52u
#define OLE_ERROR_UPDATE                53u
#define OLE_ERROR_SETDATA_FORMAT        54u
#define OLE_ERROR_STATIC_FROM_OTHER_OS  55u
#define OLE_WARN_DELETE_DATA            1000u

/* Status class codes returned by ole16_status_class() */
#define OLE16_SCLASS_OK                 0u
#define OLE16_SCLASS_ASYNC              1u
#define OLE16_SCLASS_BUSY               2u
#define OLE16_SCLASS_WARNING            3u
#define OLE16_SCLASS_ERROR              4u
#define OLE16_SCLASS_UNKNOWN            5u

/* OLEOPT_UPDATE (client/ole.h:216-225) */
#define OLEUPDATE_ALWAYS                0u
#define OLEUPDATE_ONSAVE                1u
#define OLEUPDATE_ONCALL                2u

/* OLE1 clipboard format and standard DDE command IDs */
#define OLE1_FMT_UNKNOWN                0u
#define OLE1_FMT_NATIVE                 1u
#define OLE1_FMT_OWNERLINK              2u
#define OLE1_FMT_OBJECTLINK             3u
#define OLE1_FMT_LINK                   4u
#define OLE1_FMT_BINARY                 5u
#define OLE1_FMT_FILENAME               6u
#define OLE1_FMT_NETWORKNAME            7u
#define OLE1_FMT_STD_DOC_EDITING        8u
#define OLE1_FMT_STD_FILE_EDITING       9u
#define OLE1_FMT_STD_EXECUTE            10u
#define OLE1_FMT_STD_EXIT               11u
#define OLE1_FMT_STD_CLOSE_DOCUMENT     12u
#define OLE1_FMT_STD_SHOW_ITEM          13u
#define OLE1_FMT_STD_NEW_DOCUMENT       14u
#define OLE1_FMT_STD_OPEN_DOCUMENT      15u
#define OLE1_FMT_STD_EDIT_DOCUMENT      16u
#define OLE1_FMT_STD_NEW_FROM_TEMPLATE  17u
#define OLE1_FMT_STD_DO_VERB_ITEM       18u
#define OLE1_FMT_STD_DOCUMENT_NAME      19u
#define OLE1_FMT_STATIC                 20u

#define OLE16_SCRATCH_SIZE              4096u
#define OLE16_MAX_STR                   255u
#define OLE16_MAX_SLOT_STR              64u
#define OLE16_MAX_OBJECTS               32u

/* --- Static state (kept out of wasm32 stack) --- */

static uint8_t g_scratch[OLE16_SCRATCH_SIZE];

typedef struct {
    uint32_t version;
    uint32_t format_id;
    uint32_t native_size;
    uint32_t pres_size;
    uint32_t total_bytes;
    uint32_t class_len;
    uint32_t topic_len;
    uint32_t item_len;
    uint8_t  class_name[OLE16_MAX_STR + 1u];
    uint8_t  topic_name[OLE16_MAX_STR + 1u];
    uint8_t  item_name[OLE16_MAX_STR + 1u];
} Ole16Header;

static Ole16Header g_header;

typedef struct {
    uint32_t active;
    uint32_t handle;
    uint32_t format_id;
    uint32_t state;
    uint32_t status;
    uint32_t update_opt;
    uint32_t native_size;
    uint32_t pres_size;
    uint32_t class_len;
    uint32_t doc_len;
    uint8_t  class_name[OLE16_MAX_SLOT_STR];
    uint8_t  doc_name[OLE16_MAX_SLOT_STR];
} Ole16Slot;

static Ole16Slot g_slots[OLE16_MAX_OBJECTS];
static uint32_t g_next_handle = 1u;

/* --- Freestanding helpers (no libc memcpy/memset imports) --- */

static void ole16_zero(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void ole16_copy(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint32_t ole16_cstr_len(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint8_t ole16_to_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t ole16_streqi_lit(const uint8_t *buf, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (i >= len) {
            return 0u;
        }
        if (ole16_to_lower(buf[i]) != ole16_to_lower((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == len) ? 1u : 0u;
}

static uint32_t ole16_streqi(const uint8_t *a, uint32_t alen, const uint8_t *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0u; i < alen; i++) {
        if (ole16_to_lower(a[i]) != ole16_to_lower(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t ole16_read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0])
         | ((uint32_t)p[1] << 8u)
         | ((uint32_t)p[2] << 16u)
         | ((uint32_t)p[3] << 24u);
}

static void ole16_write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8u) & 0xFFu);
    p[2] = (uint8_t)((v >> 16u) & 0xFFu);
    p[3] = (uint8_t)((v >> 24u) & 0xFFu);
}

static uint32_t ole16_clamp_copy(uint8_t *dst, uint32_t cap, const uint8_t *src, uint32_t len) {
    uint32_t n = (len < cap) ? len : cap;
    ole16_copy(dst, src, n);
    if (cap > n) {
        dst[n] = 0u;
    }
    return n;
}

/* --- Version and buffer exports --- */

WASM_EXPORT uint32_t ole16_get_file_version(void) {
    return OLE16_VER_FILE;
}

WASM_EXPORT uint32_t ole16_get_dll_version(void) {
    return OLE16_VER_DLL;
}

WASM_EXPORT uint32_t ole16_get_buffer_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t ole16_get_buffer_size(void) {
    return OLE16_SCRATCH_SIZE;
}

/* --- Reset helpers --- */

WASM_EXPORT void ole16_header_reset(void) {
    g_header.version = OLE16_VER_FILE;
    g_header.format_id = OT_EMBEDDED;
    g_header.native_size = 0u;
    g_header.pres_size = 0u;
    g_header.total_bytes = 0u;
    g_header.class_len = 0u;
    g_header.topic_len = 0u;
    g_header.item_len = 0u;
    ole16_zero(g_header.class_name, OLE16_MAX_STR + 1u);
    ole16_zero(g_header.topic_name, OLE16_MAX_STR + 1u);
    ole16_zero(g_header.item_name, OLE16_MAX_STR + 1u);
}

WASM_EXPORT void ole16_reset_all(void) {
    uint32_t i;
    ole16_header_reset();
    for (i = 0u; i < OLE16_MAX_OBJECTS; i++) {
        g_slots[i].active = 0u;
        g_slots[i].handle = 0u;
        g_slots[i].format_id = 0u;
        g_slots[i].state = 0u;
        g_slots[i].status = OLE_OK;
        g_slots[i].update_opt = OLEUPDATE_ALWAYS;
        g_slots[i].native_size = 0u;
        g_slots[i].pres_size = 0u;
        g_slots[i].class_len = 0u;
        g_slots[i].doc_len = 0u;
        ole16_zero(g_slots[i].class_name, OLE16_MAX_SLOT_STR);
        ole16_zero(g_slots[i].doc_name, OLE16_MAX_SLOT_STR);
    }
    g_next_handle = 1u;
    ole16_zero(g_scratch, OLE16_SCRATCH_SIZE);
}

/* --- Length-prefixed ANSI string codec (client/utils.c:34-58) --- */

/*
 * Writes a 4-byte LE length (including NUL terminator) followed by ANSI bytes
 * and a trailing NUL. Returns total bytes written, or 0 on overflow/invalid args.
 */
WASM_EXPORT uint32_t ole16_write_len_str(uint32_t dst_ptr, uint32_t dst_cap,
                                         uint32_t src_ptr, uint32_t src_len) {
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    const uint8_t *src = (const uint8_t *)(uintptr_t)src_ptr;
    uint32_t wire_len;

    if (dst_ptr == 0u || src_len > OLE16_MAX_STR) {
        return 0u;
    }
    wire_len = src_len + 1u;
    if (dst_cap < 4u + wire_len) {
        return 0u;
    }
    ole16_write_u32_le(dst, wire_len);
    if (src_len > 0u && src_ptr != 0u) {
        ole16_copy(dst + 4u, src, src_len);
    } else if (src_len > 0u) {
        return 0u;
    }
    dst[4u + src_len] = 0u;
    return 4u + wire_len;
}

/*
 * Same as PutAtomIntoStream (client/utils.c:78-94): writes 0 (4 bytes) when
 * src_len == 0, otherwise writes 4-byte LE (src_len + 1) plus NUL-terminated bytes.
 */
WASM_EXPORT uint32_t ole16_write_atom_str(uint32_t dst_ptr, uint32_t dst_cap,
                                          uint32_t src_ptr, uint32_t src_len) {
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    if (dst_ptr == 0u || dst_cap < 4u) {
        return 0u;
    }
    if (src_len == 0u) {
        ole16_write_u32_le(dst, 0u);
        return 4u;
    }
    return ole16_write_len_str(dst_ptr, dst_cap, src_ptr, src_len);
}

/*
 * Reads a 4-byte LE length-prefixed ANSI string (matching GetStrWithLen /
 * GetAtomFromStream in client/utils.c). Length 0 yields an empty string.
 * Writes consumed wire bytes to *out_consumed_ptr when non-zero, and string
 * length (excluding NUL) to *out_len_ptr when non-zero.
 */
WASM_EXPORT uint32_t ole16_read_len_str(uint32_t src_ptr, uint32_t src_len,
                                        uint32_t out_ptr, uint32_t out_cap,
                                        uint32_t out_len_ptr,
                                        uint32_t out_consumed_ptr) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)src_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t wire_len;
    uint32_t str_len;

    if (src_ptr == 0u || src_len < 4u) {
        return OLE_ERROR_STREAM;
    }
    wire_len = ole16_read_u32_le(src);
    if (wire_len == 0u) {
        if (out_ptr != 0u && out_cap > 0u) {
            out[0] = 0u;
        }
        if (out_len_ptr != 0u) {
            *(uint32_t *)(uintptr_t)out_len_ptr = 0u;
        }
        if (out_consumed_ptr != 0u) {
            *(uint32_t *)(uintptr_t)out_consumed_ptr = 4u;
        }
        return OLE_OK;
    }
    if (wire_len > src_len - 4u) {
        return OLE_ERROR_STREAM;
    }
    str_len = (src[4u + wire_len - 1u] == 0u) ? (wire_len - 1u) : wire_len;
    if (out_ptr != 0u) {
        if (out_cap < str_len + 1u) {
            return OLE_ERROR_SIZE;
        }
        ole16_copy(out, src + 4u, str_len);
        out[str_len] = 0u;
    }
    if (out_len_ptr != 0u) {
        *(uint32_t *)(uintptr_t)out_len_ptr = str_len;
    }
    if (out_consumed_ptr != 0u) {
        *(uint32_t *)(uintptr_t)out_consumed_ptr = 4u + wire_len;
    }
    return OLE_OK;
}

/* --- OLE 1.0 ObjectHeader codec --- */

WASM_EXPORT void ole16_header_set_meta(uint32_t version, uint32_t format_id,
                                       uint32_t native_size, uint32_t pres_size) {
    g_header.version = version;
    g_header.format_id = format_id;
    g_header.native_size = native_size;
    g_header.pres_size = pres_size;
}

WASM_EXPORT uint32_t ole16_header_set_class(uint32_t ptr, uint32_t len) {
    if (len > OLE16_MAX_STR) {
        return OLE_ERROR_SIZE;
    }
    if (len > 0u && ptr == 0u) {
        return OLE_ERROR_ADDRESS;
    }
    g_header.class_len = (len > 0u)
        ? ole16_clamp_copy(g_header.class_name, OLE16_MAX_STR, (const uint8_t *)(uintptr_t)ptr, len)
        : 0u;
    g_header.class_name[g_header.class_len] = 0u;
    return OLE_OK;
}

WASM_EXPORT uint32_t ole16_header_set_topic(uint32_t ptr, uint32_t len) {
    if (len > OLE16_MAX_STR) {
        return OLE_ERROR_SIZE;
    }
    if (len > 0u && ptr == 0u) {
        return OLE_ERROR_ADDRESS;
    }
    g_header.topic_len = (len > 0u)
        ? ole16_clamp_copy(g_header.topic_name, OLE16_MAX_STR, (const uint8_t *)(uintptr_t)ptr, len)
        : 0u;
    g_header.topic_name[g_header.topic_len] = 0u;
    return OLE_OK;
}

WASM_EXPORT uint32_t ole16_header_set_item(uint32_t ptr, uint32_t len) {
    if (len > OLE16_MAX_STR) {
        return OLE_ERROR_SIZE;
    }
    if (len > 0u && ptr == 0u) {
        return OLE_ERROR_ADDRESS;
    }
    g_header.item_len = (len > 0u)
        ? ole16_clamp_copy(g_header.item_name, OLE16_MAX_STR, (const uint8_t *)(uintptr_t)ptr, len)
        : 0u;
    g_header.item_name[g_header.item_len] = 0u;
    return OLE_OK;
}

/*
 * Encodes g_header to wire format:
 *   u32 OLEVersion (LE, typically 0x0501)
 *   u32 FormatID   (LE, OT_LINK=1 / OT_EMBEDDED=2 / OT_STATIC=3 / CT_*)
 *   str ClassName  (4-byte LE len incl NUL + bytes)
 *   str TopicName  (4-byte LE len, 0 if empty)
 *   str ItemName   (4-byte LE len, 0 if empty)
 *   u32 NativeDataSize       (LE)
 *   u32 PresentationDataSize (LE)
 * Returns total bytes written, or 0 on overflow/invalid input.
 */
WASM_EXPORT uint32_t ole16_header_encode(uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t off = 0u;
    uint32_t n;

    if (out_ptr == 0u || out_cap < 8u) {
        return 0u;
    }
    ole16_write_u32_le(out + off, g_header.version);
    off += 4u;
    ole16_write_u32_le(out + off, g_header.format_id);
    off += 4u;

    n = ole16_write_len_str(out_ptr + off, out_cap - off,
                            (uint32_t)(uintptr_t)&g_header.class_name[0],
                            g_header.class_len);
    if (n == 0u) {
        return 0u;
    }
    off += n;

    n = ole16_write_atom_str(out_ptr + off, out_cap - off,
                             (uint32_t)(uintptr_t)&g_header.topic_name[0],
                             g_header.topic_len);
    if (n == 0u) {
        return 0u;
    }
    off += n;

    n = ole16_write_atom_str(out_ptr + off, out_cap - off,
                             (uint32_t)(uintptr_t)&g_header.item_name[0],
                             g_header.item_len);
    if (n == 0u) {
        return 0u;
    }
    off += n;

    if (out_cap - off < 8u) {
        return 0u;
    }
    ole16_write_u32_le(out + off, g_header.native_size);
    off += 4u;
    ole16_write_u32_le(out + off, g_header.pres_size);
    off += 4u;

    g_header.total_bytes = off;
    return off;
}

/*
 * Decodes an OLE 1.0 ObjectHeader into g_header.
 * Applies OleLoadFromStream checks (client/ole.c:218-248):
 *   - format_id must be in CT_NULL..CT_PICTURE
 *   - CT_STATIC from non-OS_WIN16 high word returns OLE_ERROR_STATIC_FROM_OTHER_OS
 *   - empty ClassName on non-NULL object returns OLE_ERROR_STREAM
 */
WASM_EXPORT uint32_t ole16_header_decode(uint32_t in_ptr, uint32_t in_len) {
    const uint8_t *in = (const uint8_t *)(uintptr_t)in_ptr;
    uint32_t off = 0u;
    uint32_t version;
    uint32_t fmt;
    uint32_t consumed = 0u;
    uint32_t slen = 0u;
    uint32_t rc;

    if (in_ptr == 0u || in_len < 8u) {
        return OLE_ERROR_STREAM;
    }
    version = ole16_read_u32_le(in + 0u);
    fmt = ole16_read_u32_le(in + 4u);
    off = 8u;

    if (fmt > CT_PICTURE) {
        return OLE_ERROR_PROTOCOL;
    }
    if (fmt == OT_STATIC && ((version >> 16u) != OS_WIN16)) {
        return OLE_ERROR_STATIC_FROM_OTHER_OS;
    }

    ole16_header_reset();
    g_header.version = version;
    g_header.format_id = fmt;

    if (fmt == CT_NULL) {
        g_header.total_bytes = off;
        return OLE_OK;
    }

    rc = ole16_read_len_str(in_ptr + off, in_len - off,
                            (uint32_t)(uintptr_t)&g_header.class_name[0],
                            OLE16_MAX_STR + 1u,
                            (uint32_t)(uintptr_t)&slen,
                            (uint32_t)(uintptr_t)&consumed);
    if (rc != OLE_OK) {
        return rc;
    }
    if (slen == 0u) {
        return OLE_ERROR_STREAM;
    }
    g_header.class_len = slen;
    off += consumed;

    rc = ole16_read_len_str(in_ptr + off, in_len - off,
                            (uint32_t)(uintptr_t)&g_header.topic_name[0],
                            OLE16_MAX_STR + 1u,
                            (uint32_t)(uintptr_t)&slen,
                            (uint32_t)(uintptr_t)&consumed);
    if (rc != OLE_OK) {
        return rc;
    }
    g_header.topic_len = slen;
    off += consumed;

    rc = ole16_read_len_str(in_ptr + off, in_len - off,
                            (uint32_t)(uintptr_t)&g_header.item_name[0],
                            OLE16_MAX_STR + 1u,
                            (uint32_t)(uintptr_t)&slen,
                            (uint32_t)(uintptr_t)&consumed);
    if (rc != OLE_OK) {
        return rc;
    }
    g_header.item_len = slen;
    off += consumed;

    if (in_len - off < 8u) {
        return OLE_ERROR_STREAM;
    }
    g_header.native_size = ole16_read_u32_le(in + off);
    off += 4u;
    g_header.pres_size = ole16_read_u32_le(in + off);
    off += 4u;

    g_header.total_bytes = off;
    return OLE_OK;
}

WASM_EXPORT uint32_t ole16_header_get_version(void) { return g_header.version; }
WASM_EXPORT uint32_t ole16_header_get_format_id(void) { return g_header.format_id; }
WASM_EXPORT uint32_t ole16_header_get_native_size(void) { return g_header.native_size; }
WASM_EXPORT uint32_t ole16_header_get_pres_size(void) { return g_header.pres_size; }
WASM_EXPORT uint32_t ole16_header_get_total_bytes(void) { return g_header.total_bytes; }
WASM_EXPORT uint32_t ole16_header_get_class_ptr(void) { return (uint32_t)(uintptr_t)&g_header.class_name[0]; }
WASM_EXPORT uint32_t ole16_header_get_class_len(void) { return g_header.class_len; }
WASM_EXPORT uint32_t ole16_header_get_topic_ptr(void) { return (uint32_t)(uintptr_t)&g_header.topic_name[0]; }
WASM_EXPORT uint32_t ole16_header_get_topic_len(void) { return g_header.topic_len; }
WASM_EXPORT uint32_t ole16_header_get_item_ptr(void) { return (uint32_t)(uintptr_t)&g_header.item_name[0]; }
WASM_EXPORT uint32_t ole16_header_get_item_len(void) { return g_header.item_len; }

/*
 * Protocol compatibility check matching OleLoadFromStream (client/ole.c:218-235).
 */
WASM_EXPORT uint32_t ole16_validate_protocol(uint32_t proto_ptr, uint32_t proto_len,
                                             uint32_t format_id) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)proto_ptr;
    uint32_t is_edit;
    uint32_t is_static;

    if (proto_ptr == 0u || proto_len == 0u) {
        return OLE_ERROR_PROTOCOL;
    }
    is_edit = ole16_streqi_lit(p, proto_len, "StdFileEditing");
    is_static = ole16_streqi_lit(p, proto_len, "Static");
    if (!is_edit && !is_static) {
        return OLE_ERROR_PROTOCOL;
    }
    if (format_id == CT_NULL) {
        return is_static ? OLE_OK : OLE_ERROR_PROTOCOL;
    }
    if (is_static) {
        if (format_id != CT_PICTURE && format_id != OT_STATIC) {
            return OLE_ERROR_PROTOCOL;
        }
        return OLE_OK;
    }
    if (format_id != OT_LINK && format_id != CT_OLDLINK && format_id != OT_EMBEDDED) {
        return OLE_ERROR_PROTOCOL;
    }
    return OLE_OK;
}

/* --- OLESTATUS classifier (client/ole.h:73-163) --- */

WASM_EXPORT uint32_t ole16_status_class(uint32_t status) {
    if (status == OLE_OK) {
        return OLE16_SCLASS_OK;
    }
    if (status == OLE_WAIT_FOR_RELEASE) {
        return OLE16_SCLASS_ASYNC;
    }
    if (status == OLE_BUSY) {
        return OLE16_SCLASS_BUSY;
    }
    if (status == OLE_WARN_DELETE_DATA) {
        return OLE16_SCLASS_WARNING;
    }
    if (status >= OLE_ERROR_PROTECT_ONLY && status <= OLE_ERROR_STATIC_FROM_OTHER_OS) {
        return OLE16_SCLASS_ERROR;
    }
    return OLE16_SCLASS_UNKNOWN;
}

WASM_EXPORT uint32_t ole16_status_is_error(uint32_t status) {
    return (status >= OLE_ERROR_PROTECT_ONLY && status <= OLE_ERROR_STATIC_FROM_OTHER_OS) ? 1u : 0u;
}

WASM_EXPORT uint32_t ole16_status_is_ok_or_async(uint32_t status) {
    return (status == OLE_OK || status == OLE_WAIT_FOR_RELEASE) ? 1u : 0u;
}

WASM_EXPORT uint32_t ole16_status_is_warning(uint32_t status) {
    return (status == OLE_WARN_DELETE_DATA) ? 1u : 0u;
}

static const char *ole16_status_cstr(uint32_t status) {
    switch (status) {
        case OLE_OK:                        return "OLE_OK";
        case OLE_WAIT_FOR_RELEASE:          return "OLE_WAIT_FOR_RELEASE";
        case OLE_BUSY:                      return "OLE_BUSY";
        case OLE_ERROR_PROTECT_ONLY:        return "OLE_ERROR_PROTECT_ONLY";
        case OLE_ERROR_MEMORY:              return "OLE_ERROR_MEMORY";
        case OLE_ERROR_STREAM:              return "OLE_ERROR_STREAM";
        case OLE_ERROR_STATIC:              return "OLE_ERROR_STATIC";
        case OLE_ERROR_BLANK:               return "OLE_ERROR_BLANK";
        case OLE_ERROR_DRAW:                return "OLE_ERROR_DRAW";
        case OLE_ERROR_METAFILE:            return "OLE_ERROR_METAFILE";
        case OLE_ERROR_ABORT:               return "OLE_ERROR_ABORT";
        case OLE_ERROR_CLIPBOARD:           return "OLE_ERROR_CLIPBOARD";
        case OLE_ERROR_FORMAT:              return "OLE_ERROR_FORMAT";
        case OLE_ERROR_OBJECT:              return "OLE_ERROR_OBJECT";
        case OLE_ERROR_OPTION:              return "OLE_ERROR_OPTION";
        case OLE_ERROR_PROTOCOL:            return "OLE_ERROR_PROTOCOL";
        case OLE_ERROR_ADDRESS:             return "OLE_ERROR_ADDRESS";
        case OLE_ERROR_NOT_EQUAL:           return "OLE_ERROR_NOT_EQUAL";
        case OLE_ERROR_HANDLE:              return "OLE_ERROR_HANDLE";
        case OLE_ERROR_GENERIC:             return "OLE_ERROR_GENERIC";
        case OLE_ERROR_CLASS:               return "OLE_ERROR_CLASS";
        case OLE_ERROR_SYNTAX:              return "OLE_ERROR_SYNTAX";
        case OLE_ERROR_DATATYPE:            return "OLE_ERROR_DATATYPE";
        case OLE_ERROR_PALETTE:             return "OLE_ERROR_PALETTE";
        case OLE_ERROR_NOT_LINK:            return "OLE_ERROR_NOT_LINK";
        case OLE_ERROR_NOT_EMPTY:           return "OLE_ERROR_NOT_EMPTY";
        case OLE_ERROR_SIZE:                return "OLE_ERROR_SIZE";
        case OLE_ERROR_DRIVE:               return "OLE_ERROR_DRIVE";
        case OLE_ERROR_NETWORK:             return "OLE_ERROR_NETWORK";
        case OLE_ERROR_NAME:                return "OLE_ERROR_NAME";
        case OLE_ERROR_TEMPLATE:            return "OLE_ERROR_TEMPLATE";
        case OLE_ERROR_NEW:                 return "OLE_ERROR_NEW";
        case OLE_ERROR_EDIT:                return "OLE_ERROR_EDIT";
        case OLE_ERROR_OPEN:                return "OLE_ERROR_OPEN";
        case OLE_ERROR_NOT_OPEN:            return "OLE_ERROR_NOT_OPEN";
        case OLE_ERROR_LAUNCH:              return "OLE_ERROR_LAUNCH";
        case OLE_ERROR_COMM:                return "OLE_ERROR_COMM";
        case OLE_ERROR_TERMINATE:           return "OLE_ERROR_TERMINATE";
        case OLE_ERROR_COMMAND:             return "OLE_ERROR_COMMAND";
        case OLE_ERROR_SHOW:                return "OLE_ERROR_SHOW";
        case OLE_ERROR_DOVERB:              return "OLE_ERROR_DOVERB";
        case OLE_ERROR_ADVISE_NATIVE:       return "OLE_ERROR_ADVISE_NATIVE";
        case OLE_ERROR_ADVISE_PICT:         return "OLE_ERROR_ADVISE_PICT";
        case OLE_ERROR_ADVISE_RENAME:       return "OLE_ERROR_ADVISE_RENAME";
        case OLE_ERROR_POKE_NATIVE:         return "OLE_ERROR_POKE_NATIVE";
        case OLE_ERROR_REQUEST_NATIVE:      return "OLE_ERROR_REQUEST_NATIVE";
        case OLE_ERROR_REQUEST_PICT:        return "OLE_ERROR_REQUEST_PICT";
        case OLE_ERROR_SERVER_BLOCKED:      return "OLE_ERROR_SERVER_BLOCKED";
        case OLE_ERROR_REGISTRATION:        return "OLE_ERROR_REGISTRATION";
        case OLE_ERROR_ALREADY_REGISTERED:  return "OLE_ERROR_ALREADY_REGISTERED";
        case OLE_ERROR_TASK:                return "OLE_ERROR_TASK";
        case OLE_ERROR_OUTOFDATE:           return "OLE_ERROR_OUTOFDATE";
        case OLE_ERROR_CANT_UPDATE_CLIENT:  return "OLE_ERROR_CANT_UPDATE_CLIENT";
        case OLE_ERROR_UPDATE:              return "OLE_ERROR_UPDATE";
        case OLE_ERROR_SETDATA_FORMAT:      return "OLE_ERROR_SETDATA_FORMAT";
        case OLE_ERROR_STATIC_FROM_OTHER_OS:return "OLE_ERROR_STATIC_FROM_OTHER_OS";
        case OLE_WARN_DELETE_DATA:          return "OLE_WARN_DELETE_DATA";
        default:                            return "OLE_ERROR_UNKNOWN";
    }
}

WASM_EXPORT uint32_t ole16_status_name_ptr(uint32_t status) {
    return (uint32_t)(uintptr_t)ole16_status_cstr(status);
}

WASM_EXPORT uint32_t ole16_status_name_len(uint32_t status) {
    return ole16_cstr_len(ole16_status_cstr(status));
}

/* --- OLE1 clipboard format / DDE command classifier --- */

WASM_EXPORT uint32_t ole16_classify_format(uint32_t str_ptr, uint32_t str_len) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)str_ptr;
    if (str_ptr == 0u || str_len == 0u) {
        return OLE1_FMT_UNKNOWN;
    }
    if (ole16_streqi_lit(s, str_len, "Native"))              return OLE1_FMT_NATIVE;
    if (ole16_streqi_lit(s, str_len, "OwnerLink"))           return OLE1_FMT_OWNERLINK;
    if (ole16_streqi_lit(s, str_len, "ObjectLink"))          return OLE1_FMT_OBJECTLINK;
    if (ole16_streqi_lit(s, str_len, "Link"))                return OLE1_FMT_LINK;
    if (ole16_streqi_lit(s, str_len, "Binary"))              return OLE1_FMT_BINARY;
    if (ole16_streqi_lit(s, str_len, "FileName"))            return OLE1_FMT_FILENAME;
    if (ole16_streqi_lit(s, str_len, "NetworkName"))         return OLE1_FMT_NETWORKNAME;
    if (ole16_streqi_lit(s, str_len, "StdDocEditing"))       return OLE1_FMT_STD_DOC_EDITING;
    if (ole16_streqi_lit(s, str_len, "StdFileEditing"))      return OLE1_FMT_STD_FILE_EDITING;
    if (ole16_streqi_lit(s, str_len, "StdExecute"))          return OLE1_FMT_STD_EXECUTE;
    if (ole16_streqi_lit(s, str_len, "StdExit"))             return OLE1_FMT_STD_EXIT;
    if (ole16_streqi_lit(s, str_len, "StdCloseDocument"))    return OLE1_FMT_STD_CLOSE_DOCUMENT;
    if (ole16_streqi_lit(s, str_len, "StdShowItem"))         return OLE1_FMT_STD_SHOW_ITEM;
    if (ole16_streqi_lit(s, str_len, "StdNewDocument"))      return OLE1_FMT_STD_NEW_DOCUMENT;
    if (ole16_streqi_lit(s, str_len, "StdOpenDocument"))     return OLE1_FMT_STD_OPEN_DOCUMENT;
    if (ole16_streqi_lit(s, str_len, "StdEditDocument"))     return OLE1_FMT_STD_EDIT_DOCUMENT;
    if (ole16_streqi_lit(s, str_len, "StdNewfromTemplate"))  return OLE1_FMT_STD_NEW_FROM_TEMPLATE;
    if (ole16_streqi_lit(s, str_len, "StdDoVerbItem"))       return OLE1_FMT_STD_DO_VERB_ITEM;
    if (ole16_streqi_lit(s, str_len, "StdDocumentName"))     return OLE1_FMT_STD_DOCUMENT_NAME;
    if (ole16_streqi_lit(s, str_len, "Static"))              return OLE1_FMT_STATIC;
    return OLE1_FMT_UNKNOWN;
}

WASM_EXPORT uint32_t ole16_is_clipboard_format(uint32_t fmt_id) {
    return (fmt_id >= OLE1_FMT_NATIVE && fmt_id <= OLE1_FMT_NETWORKNAME) ? 1u : 0u;
}

WASM_EXPORT uint32_t ole16_is_protocol_name(uint32_t fmt_id) {
    return (fmt_id == OLE1_FMT_STD_DOC_EDITING
         || fmt_id == OLE1_FMT_STD_FILE_EDITING
         || fmt_id == OLE1_FMT_STD_EXECUTE
         || fmt_id == OLE1_FMT_STATIC) ? 1u : 0u;
}

WASM_EXPORT uint32_t ole16_is_std_command(uint32_t fmt_id) {
    return (fmt_id >= OLE1_FMT_STD_EXIT && fmt_id <= OLE1_FMT_STD_DOCUMENT_NAME) ? 1u : 0u;
}

/* --- 32-slot OLE object/doc table --- */

static uint32_t ole16_find_slot(uint32_t handle) {
    uint32_t i;
    if (handle == 0u) {
        return OLE16_MAX_OBJECTS;
    }
    for (i = 0u; i < OLE16_MAX_OBJECTS; i++) {
        if (g_slots[i].active && g_slots[i].handle == handle) {
            return i;
        }
    }
    return OLE16_MAX_OBJECTS;
}

WASM_EXPORT uint32_t ole16_obj_register(uint32_t format_id,
                                        uint32_t class_ptr, uint32_t class_len,
                                        uint32_t doc_ptr, uint32_t doc_len) {
    uint32_t i;
    uint32_t handle;

    if (format_id < OT_LINK || format_id > OT_STATIC) {
        return 0u;
    }
    if (class_len > 0u && class_ptr == 0u) {
        return 0u;
    }
    if (doc_len > 0u && doc_ptr == 0u) {
        return 0u;
    }
    for (i = 0u; i < OLE16_MAX_OBJECTS; i++) {
        if (!g_slots[i].active) {
            handle = g_next_handle++;
            if (g_next_handle == 0u) {
                g_next_handle = 1u;
            }
            g_slots[i].active = 1u;
            g_slots[i].handle = handle;
            g_slots[i].format_id = format_id;
            g_slots[i].state = 0u; /* OLE_NONE */
            g_slots[i].status = OLE_OK;
            g_slots[i].update_opt = OLEUPDATE_ALWAYS;
            g_slots[i].native_size = 0u;
            g_slots[i].pres_size = 0u;
            ole16_zero(g_slots[i].class_name, OLE16_MAX_SLOT_STR);
            ole16_zero(g_slots[i].doc_name, OLE16_MAX_SLOT_STR);
            g_slots[i].class_len = (class_len > 0u)
                ? ole16_clamp_copy(g_slots[i].class_name, OLE16_MAX_SLOT_STR - 1u,
                                   (const uint8_t *)(uintptr_t)class_ptr, class_len)
                : 0u;
            g_slots[i].doc_len = (doc_len > 0u)
                ? ole16_clamp_copy(g_slots[i].doc_name, OLE16_MAX_SLOT_STR - 1u,
                                   (const uint8_t *)(uintptr_t)doc_ptr, doc_len)
                : 0u;
            return handle;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t ole16_obj_release(uint32_t handle) {
    uint32_t idx = ole16_find_slot(handle);
    if (idx >= OLE16_MAX_OBJECTS) {
        return OLE_ERROR_OBJECT;
    }
    g_slots[idx].active = 0u;
    g_slots[idx].handle = 0u;
    g_slots[idx].format_id = 0u;
    g_slots[idx].state = 0u;
    g_slots[idx].status = OLE_OK;
    g_slots[idx].update_opt = OLEUPDATE_ALWAYS;
    g_slots[idx].native_size = 0u;
    g_slots[idx].pres_size = 0u;
    g_slots[idx].class_len = 0u;
    g_slots[idx].doc_len = 0u;
    ole16_zero(g_slots[idx].class_name, OLE16_MAX_SLOT_STR);
    ole16_zero(g_slots[idx].doc_name, OLE16_MAX_SLOT_STR);
    return OLE_OK;
}

WASM_EXPORT uint32_t ole16_obj_query_status(uint32_t handle) {
    uint32_t idx = ole16_find_slot(handle);
    if (idx >= OLE16_MAX_OBJECTS) {
        return OLE_ERROR_OBJECT;
    }
    return g_slots[idx].status;
}

WASM_EXPORT uint32_t ole16_obj_update_state(uint32_t handle, uint32_t state, uint32_t status) {
    uint32_t idx = ole16_find_slot(handle);
    if (idx >= OLE16_MAX_OBJECTS) {
        return OLE_ERROR_OBJECT;
    }
    g_slots[idx].state = state;
    g_slots[idx].status = status;
    return OLE_OK;
}

WASM_EXPORT uint32_t ole16_obj_set_sizes(uint32_t handle, uint32_t native_size, uint32_t pres_size) {
    uint32_t idx = ole16_find_slot(handle);
    if (idx >= OLE16_MAX_OBJECTS) {
        return OLE_ERROR_OBJECT;
    }
    g_slots[idx].native_size = native_size;
    g_slots[idx].pres_size = pres_size;
    return OLE_OK;
}

WASM_EXPORT uint32_t ole16_obj_set_update_option(uint32_t handle, uint32_t opt) {
    uint32_t idx = ole16_find_slot(handle);
    if (idx >= OLE16_MAX_OBJECTS) {
        return OLE_ERROR_OBJECT;
    }
    if (g_slots[idx].format_id == OT_STATIC) {
        return OLE_ERROR_STATIC;
    }
    if (g_slots[idx].format_id != OT_LINK) {
        return OLE_ERROR_NOT_LINK;
    }
    if (opt > OLEUPDATE_ONCALL) {
        return OLE_ERROR_OPTION;
    }
    g_slots[idx].update_opt = opt;
    return OLE_OK;
}

WASM_EXPORT uint32_t ole16_obj_get_format(uint32_t handle) {
    uint32_t idx = ole16_find_slot(handle);
    if (idx >= OLE16_MAX_OBJECTS) {
        return 0u;
    }
    return g_slots[idx].format_id;
}

WASM_EXPORT uint32_t ole16_obj_get_state(uint32_t handle) {
    uint32_t idx = ole16_find_slot(handle);
    if (idx >= OLE16_MAX_OBJECTS) {
        return 0xFFFFFFFFu;
    }
    return g_slots[idx].state;
}

WASM_EXPORT uint32_t ole16_obj_active_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < OLE16_MAX_OBJECTS; i++) {
        if (g_slots[i].active) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t ole16_obj_find_by_class(uint32_t class_ptr, uint32_t class_len) {
    uint32_t i;
    const uint8_t *cls = (const uint8_t *)(uintptr_t)class_ptr;
    if (class_ptr == 0u || class_len == 0u) {
        return 0u;
    }
    for (i = 0u; i < OLE16_MAX_OBJECTS; i++) {
        if (g_slots[i].active &&
            ole16_streqi(g_slots[i].class_name, g_slots[i].class_len, cls, class_len)) {
            return g_slots[i].handle;
        }
    }
    return 0u;
}
