/*
 * NT 5.1 (Windows XP SP1) WOW16 MCIOLE.DLL (base/mvdm/wow16/mciole)
 * OLE media object verbs, MCI device type classification, MCI command-line
 * parser and option extractor, media presentation/native stream header
 * encode/decode, and 16-slot media object tracking table ported to
 * freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/base/mvdm/wow16/mciole/:
 *   - mciole.h:
 *       DllLoadFromStream, DllCreateFromClip, DllCreateLinkFromClip,
 *       DllCreateFromTemplate, DllCreate, DllCreateFromFile,
 *       DllCreateLinkFromFile, DllQueryProtocol, DllRelease, DllShow,
 *       DllDoVerb, DllDraw, DllActivate, DllClose, DllDelete, DllClone.
 *   - mciole.c:
 *       OBJINFO { lpobj, hwnd, rcActivate, hwndDraw, rcDraw },
 *       NewObj / FindObj / DelObj / CleanObjects,
 *       OleQueryObjPos (prefers non-empty rcDraw over rcActivate, returns
 *       OLE_OK or OLE_ERROR_BLANK),
 *       WEP (returns 1),
 *       Clipboard format names: "ObjectLink", "OwnerLink", "Native".
 *   - mciole.def:
 *       LIBRARY MCIOLE16, EXPORTS WEP (@1), DllLoadFromStream (@2)..
 *       DllCreateLinkFromFile (@8), OleQueryObjPos (@10).
 *   - ole.h:
 *       OT_LINK (1), OT_EMBEDDED (2), OT_STATIC (3),
 *       OLEVERB_PRIMARY (0),
 *       OLE_OK (0), OLE_WAIT_FOR_RELEASE (1), OLE_BUSY (2),
 *       OLE_ERROR_BLANK (7), OLE_ERROR_OBJECT (13), OLE_ERROR_OPTION (14),
 *       OLE_ERROR_SYNTAX (21), OLE_ERROR_SIZE (26), OLE_ERROR_DOVERB (40).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- NT 5.1 ole.h constants --- */

#define OT_LINK                         1u
#define OT_EMBEDDED                     2u
#define OT_STATIC                       3u

#define OLE_OK                          0u
#define OLE_WAIT_FOR_RELEASE            1u
#define OLE_BUSY                        2u
#define OLE_ERROR_BLANK                 7u
#define OLE_ERROR_OBJECT                13u
#define OLE_ERROR_OPTION                14u
#define OLE_ERROR_SYNTAX                21u
#define OLE_ERROR_SIZE                  26u
#define OLE_ERROR_DOVERB                40u

/* OLE2 / OLE1 standard activation verbs */
#define OLEVERB_PRIMARY                 0
#define OLEVERB_SHOW                    (-1)
#define OLEVERB_OPEN                    (-2)
#define OLEVERB_HIDE                    (-3)
#define OLEVERB_UIACTIVATE              (-4)
#define OLEVERB_INPLACEACTIVATE         (-5)
#define OLEVERB_DISCARDUNDOSTATE        (-6)

/* Classified verb categories */
#define VERB_CLASS_UNKNOWN              0u
#define VERB_CLASS_PRIMARY              1u
#define VERB_CLASS_SHOW                 2u
#define VERB_CLASS_OPEN                 3u
#define VERB_CLASS_HIDE                 4u
#define VERB_CLASS_UIACTIVATE           5u
#define VERB_CLASS_INPLACEACTIVATE      6u
#define VERB_CLASS_DISCARDUNDOSTATE     7u

/* MCI device types */
#define MCI_DEV_UNKNOWN                 0u
#define MCI_DEV_WAVEAUDIO               1u
#define MCI_DEV_SEQUENCER               2u
#define MCI_DEV_AVIVIDEO                3u
#define MCI_DEV_CDAUDIO                 4u
#define MCI_DEV_OVERLAY                 5u
#define MCI_DEV_VIDEODISC               6u

/* OLE media clipboard formats referenced in mciole.c */
#define CF_MEDIA_UNKNOWN                0u
#define CF_MEDIA_OBJECTLINK             1u
#define CF_MEDIA_OWNERLINK              2u
#define CF_MEDIA_NATIVE                 3u

/* MCI command verbs */
#define MCI_CMD_NONE                    0u
#define MCI_CMD_OPEN                    1u
#define MCI_CMD_PLAY                    2u
#define MCI_CMD_PAUSE                   3u
#define MCI_CMD_RESUME                  4u
#define MCI_CMD_STOP                    5u
#define MCI_CMD_CLOSE                   6u
#define MCI_CMD_SEEK                    7u
#define MCI_CMD_STATUS                  8u

/* MCI command flags */
#define MCI_FLAG_WAIT                   0x0001u
#define MCI_FLAG_NOTIFY                 0x0002u
#define MCI_FLAG_FROM                   0x0004u
#define MCI_FLAG_TO                     0x0008u
#define MCI_FLAG_ALIAS                  0x0010u
#define MCI_FLAG_TYPE                   0x0020u
#define MCI_FLAG_FILE                   0x0040u

/* Media object playback states */
#define MCI_STATE_STOPPED               0u
#define MCI_STATE_PLAYING               1u
#define MCI_STATE_PAUSED                2u

/* Native stream header magic: "MCIO" in little-endian */
#define MCIO_STREAM_MAGIC               0x4F49434Du
#define MCIO_STREAM_HEADER_BYTES        32u
#define MCIO_STREAM_VERSION_1           1u

/* Media object slot table capacity */
#define MAX_MEDIA_OBJECTS               16u
#define MAX_CMD_FILENAME                256u
#define MAX_CMD_ALIAS                   64u
#define SCRATCH_BUF_SIZE                1024u

/* --- Freestanding helpers (no libc imports) --- */

static void mcio_zero(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void mcio_copy(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint8_t mcio_tolower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t mcio_is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t mcio_strieq_lit(const uint8_t *buf, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (i >= len || mcio_tolower(buf[i]) != mcio_tolower((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == len) ? 1u : 0u;
}

static uint32_t mcio_copy_lit(const char *lit, uint8_t *out, uint32_t out_cap) {
    uint32_t i = 0u;
    if (out == (uint8_t *)0 || out_cap == 0u) {
        return 0u;
    }
    while (lit[i] != '\0' && (i + 1u) < out_cap) {
        out[i] = (uint8_t)lit[i];
        i++;
    }
    out[i] = 0u;
    return i;
}

static uint32_t mcio_read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void mcio_write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static void mcio_write_i32_le(uint8_t *p, int32_t v) {
    mcio_write_u32_le(p, (uint32_t)v);
}

static uint32_t mcio_parse_u32(const uint8_t *buf, uint32_t len, uint32_t *out_val) {
    uint32_t i;
    uint32_t val = 0u;
    if (len == 0u) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = buf[i];
        if (c < (uint8_t)'0' || c > (uint8_t)'9') {
            return 0u;
        }
        val = val * 10u + (uint32_t)(c - (uint8_t)'0');
    }
    *out_val = val;
    return 1u;
}

static uint32_t mcio_has_ext(const uint8_t *name, uint32_t len, const char *ext) {
    uint32_t elen = 0u;
    uint32_t i;
    while (ext[elen] != '\0') {
        elen++;
    }
    if (len < elen) {
        return 0u;
    }
    for (i = 0u; i < elen; i++) {
        if (mcio_tolower(name[len - elen + i]) != mcio_tolower((uint8_t)ext[i])) {
            return 0u;
        }
    }
    return 1u;
}

/* --- Static module state (keeps wasm32 stack small) --- */

static uint8_t g_scratch[SCRATCH_BUF_SIZE];

/* Parsed MCI command state */
static uint32_t g_cmd_verb = 0u;
static uint32_t g_cmd_flags = 0u;
static uint32_t g_cmd_from = 0u;
static uint32_t g_cmd_to = 0u;
static uint32_t g_cmd_dev_type = 0u;
static uint32_t g_cmd_filename_len = 0u;
static uint8_t  g_cmd_filename[MAX_CMD_FILENAME];
static uint32_t g_cmd_alias_len = 0u;
static uint8_t  g_cmd_alias[MAX_CMD_ALIAS];

/* Decoded native stream header state */
static uint32_t g_stream_version = 0u;
static uint32_t g_stream_dev_type = 0u;
static uint32_t g_stream_start_pos = 0u;
static uint32_t g_stream_end_pos = 0u;
static uint32_t g_stream_width = 0u;
static uint32_t g_stream_height = 0u;
static uint32_t g_stream_flags = 0u;

/* 16-slot media object table modeled on OBJINFO in mciole.c */
typedef struct {
    uint32_t in_use;
    uint32_t lpobj;
    uint32_t dev_type;
    uint32_t state;
    uint32_t pos;
    uint32_t length;
    uint32_t hwnd;
    int32_t  act_left;
    int32_t  act_top;
    int32_t  act_right;
    int32_t  act_bottom;
    uint32_t hwnd_draw;
    int32_t  draw_left;
    int32_t  draw_top;
    int32_t  draw_right;
    int32_t  draw_bottom;
} MediaObjSlot;

static MediaObjSlot g_slots[MAX_MEDIA_OBJECTS];

static uint32_t mcio_rect_is_empty(int32_t left, int32_t top, int32_t right, int32_t bottom) {
    return (right <= left || bottom <= top) ? 1u : 0u;
}

static void mcio_clear_slot(uint32_t idx) {
    mcio_zero((uint8_t *)&g_slots[idx], (uint32_t)sizeof(MediaObjSlot));
}

/* --- Exported scratch buffer & DLL lifecycle --- */

WASM_EXPORT uint32_t mciole_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t mciole_scratch_size(void) {
    return SCRATCH_BUF_SIZE;
}

/* Matches WEP() in mciole.c (always returns 1). */
WASM_EXPORT uint32_t mciole_ole_wep(uint32_t param) {
    (void)param;
    return 1u;
}

/* --- OLE media object verbs & clipboard formats --- */

WASM_EXPORT uint32_t mciole_classify_verb(int32_t verb) {
    switch (verb) {
        case OLEVERB_PRIMARY:           return VERB_CLASS_PRIMARY;
        case OLEVERB_SHOW:              return VERB_CLASS_SHOW;
        case OLEVERB_OPEN:              return VERB_CLASS_OPEN;
        case OLEVERB_HIDE:              return VERB_CLASS_HIDE;
        case OLEVERB_UIACTIVATE:        return VERB_CLASS_UIACTIVATE;
        case OLEVERB_INPLACEACTIVATE:   return VERB_CLASS_INPLACEACTIVATE;
        case OLEVERB_DISCARDUNDOSTATE:  return VERB_CLASS_DISCARDUNDOSTATE;
        default:                        return VERB_CLASS_UNKNOWN;
    }
}

WASM_EXPORT uint32_t mciole_verb_is_valid(int32_t verb) {
    return (mciole_classify_verb(verb) != VERB_CLASS_UNKNOWN) ? 1u : 0u;
}

WASM_EXPORT uint32_t mciole_verb_triggers_play(int32_t verb) {
    return (verb == OLEVERB_PRIMARY || verb == OLEVERB_SHOW) ? 1u : 0u;
}

WASM_EXPORT uint32_t mciole_verb_shows_ui(int32_t verb) {
    return (verb == OLEVERB_SHOW || verb == OLEVERB_OPEN ||
            verb == OLEVERB_UIACTIVATE || verb == OLEVERB_INPLACEACTIVATE) ? 1u : 0u;
}

WASM_EXPORT uint32_t mciole_verb_name(int32_t verb, uint8_t *out, uint32_t out_cap) {
    switch (verb) {
        case OLEVERB_PRIMARY:           return mcio_copy_lit("PRIMARY", out, out_cap);
        case OLEVERB_SHOW:              return mcio_copy_lit("SHOW", out, out_cap);
        case OLEVERB_OPEN:              return mcio_copy_lit("OPEN", out, out_cap);
        case OLEVERB_HIDE:              return mcio_copy_lit("HIDE", out, out_cap);
        case OLEVERB_UIACTIVATE:        return mcio_copy_lit("UIACTIVATE", out, out_cap);
        case OLEVERB_INPLACEACTIVATE:   return mcio_copy_lit("INPLACEACTIVATE", out, out_cap);
        case OLEVERB_DISCARDUNDOSTATE:  return mcio_copy_lit("DISCARDUNDOSTATE", out, out_cap);
        default:                        return mcio_copy_lit("UNKNOWN", out, out_cap);
    }
}

/* Matches commented RegisterClipboardFormat names in mciole.c. */
WASM_EXPORT uint32_t mciole_classify_clip_format(const uint8_t *name, uint32_t len) {
    if (name == (const uint8_t *)0 || len == 0u) {
        return CF_MEDIA_UNKNOWN;
    }
    if (mcio_strieq_lit(name, len, "ObjectLink")) {
        return CF_MEDIA_OBJECTLINK;
    }
    if (mcio_strieq_lit(name, len, "OwnerLink")) {
        return CF_MEDIA_OWNERLINK;
    }
    if (mcio_strieq_lit(name, len, "Native")) {
        return CF_MEDIA_NATIVE;
    }
    return CF_MEDIA_UNKNOWN;
}

/* --- MCI device type classifier --- */

WASM_EXPORT uint32_t mciole_classify_device_type(const uint8_t *name, uint32_t len) {
    if (name == (const uint8_t *)0 || len == 0u) {
        return MCI_DEV_UNKNOWN;
    }
    if (mcio_strieq_lit(name, len, "waveaudio")) {
        return MCI_DEV_WAVEAUDIO;
    }
    if (mcio_strieq_lit(name, len, "sequencer")) {
        return MCI_DEV_SEQUENCER;
    }
    if (mcio_strieq_lit(name, len, "avivideo")) {
        return MCI_DEV_AVIVIDEO;
    }
    if (mcio_strieq_lit(name, len, "cdaudio")) {
        return MCI_DEV_CDAUDIO;
    }
    if (mcio_strieq_lit(name, len, "overlay")) {
        return MCI_DEV_OVERLAY;
    }
    if (mcio_strieq_lit(name, len, "videodisc")) {
        return MCI_DEV_VIDEODISC;
    }
    if (mcio_has_ext(name, len, ".wav")) {
        return MCI_DEV_WAVEAUDIO;
    }
    if (mcio_has_ext(name, len, ".mid") ||
        mcio_has_ext(name, len, ".midi") ||
        mcio_has_ext(name, len, ".rmi")) {
        return MCI_DEV_SEQUENCER;
    }
    if (mcio_has_ext(name, len, ".avi")) {
        return MCI_DEV_AVIVIDEO;
    }
    if (mcio_has_ext(name, len, ".cda")) {
        return MCI_DEV_CDAUDIO;
    }
    return MCI_DEV_UNKNOWN;
}

WASM_EXPORT uint32_t mciole_device_type_name(uint32_t dev_type, uint8_t *out, uint32_t out_cap) {
    switch (dev_type) {
        case MCI_DEV_WAVEAUDIO: return mcio_copy_lit("waveaudio", out, out_cap);
        case MCI_DEV_SEQUENCER: return mcio_copy_lit("sequencer", out, out_cap);
        case MCI_DEV_AVIVIDEO:  return mcio_copy_lit("avivideo", out, out_cap);
        case MCI_DEV_CDAUDIO:   return mcio_copy_lit("cdaudio", out, out_cap);
        case MCI_DEV_OVERLAY:   return mcio_copy_lit("overlay", out, out_cap);
        case MCI_DEV_VIDEODISC: return mcio_copy_lit("videodisc", out, out_cap);
        default:                return mcio_copy_lit("unknown", out, out_cap);
    }
}

WASM_EXPORT uint32_t mciole_device_has_video(uint32_t dev_type) {
    return (dev_type == MCI_DEV_AVIVIDEO ||
            dev_type == MCI_DEV_OVERLAY ||
            dev_type == MCI_DEV_VIDEODISC) ? 1u : 0u;
}

/* --- MCI command-line parser & option extractor --- */

static uint32_t mcio_classify_cmd_verb(const uint8_t *tok, uint32_t len) {
    if (mcio_strieq_lit(tok, len, "open"))   return MCI_CMD_OPEN;
    if (mcio_strieq_lit(tok, len, "play"))   return MCI_CMD_PLAY;
    if (mcio_strieq_lit(tok, len, "pause"))  return MCI_CMD_PAUSE;
    if (mcio_strieq_lit(tok, len, "resume")) return MCI_CMD_RESUME;
    if (mcio_strieq_lit(tok, len, "stop"))   return MCI_CMD_STOP;
    if (mcio_strieq_lit(tok, len, "close"))  return MCI_CMD_CLOSE;
    if (mcio_strieq_lit(tok, len, "seek"))   return MCI_CMD_SEEK;
    if (mcio_strieq_lit(tok, len, "status")) return MCI_CMD_STATUS;
    return MCI_CMD_NONE;
}

static uint32_t mcio_next_token(
    const uint8_t *cmd,
    uint32_t len,
    uint32_t *pos,
    uint32_t *tok_start,
    uint32_t *tok_len,
    uint32_t *was_quoted
) {
    uint32_t p = *pos;
    while (p < len && mcio_is_space(cmd[p])) {
        p++;
    }
    if (p >= len) {
        *pos = p;
        return 0u;
    }
    if (cmd[p] == (uint8_t)'"') {
        uint32_t start = p + 1u;
        p = start;
        while (p < len && cmd[p] != (uint8_t)'"') {
            p++;
        }
        *tok_start = start;
        *tok_len = p - start;
        *was_quoted = 1u;
        if (p < len && cmd[p] == (uint8_t)'"') {
            p++;
        }
        *pos = p;
        return 1u;
    } else {
        uint32_t start = p;
        while (p < len && !mcio_is_space(cmd[p])) {
            p++;
        }
        *tok_start = start;
        *tok_len = p - start;
        *was_quoted = 0u;
        *pos = p;
        return 1u;
    }
}

WASM_EXPORT uint32_t mciole_parse_command(const uint8_t *cmd, uint32_t len) {
    uint32_t pos = 0u;
    uint32_t ts = 0u;
    uint32_t tl = 0u;
    uint32_t quoted = 0u;
    uint32_t first_arg = 1u;

    g_cmd_verb = MCI_CMD_NONE;
    g_cmd_flags = 0u;
    g_cmd_from = 0u;
    g_cmd_to = 0u;
    g_cmd_dev_type = MCI_DEV_UNKNOWN;
    g_cmd_filename_len = 0u;
    g_cmd_alias_len = 0u;
    mcio_zero(g_cmd_filename, MAX_CMD_FILENAME);
    mcio_zero(g_cmd_alias, MAX_CMD_ALIAS);

    if (cmd == (const uint8_t *)0 || len == 0u) {
        return OLE_ERROR_SYNTAX;
    }

    if (!mcio_next_token(cmd, len, &pos, &ts, &tl, &quoted)) {
        return OLE_ERROR_SYNTAX;
    }
    g_cmd_verb = mcio_classify_cmd_verb(cmd + ts, tl);
    if (g_cmd_verb == MCI_CMD_NONE) {
        return OLE_ERROR_SYNTAX;
    }

    while (mcio_next_token(cmd, len, &pos, &ts, &tl, &quoted)) {
        const uint8_t *tok = cmd + ts;

        if (!quoted && mcio_strieq_lit(tok, tl, "wait")) {
            g_cmd_flags |= MCI_FLAG_WAIT;
            first_arg = 0u;
        } else if (!quoted && mcio_strieq_lit(tok, tl, "notify")) {
            g_cmd_flags |= MCI_FLAG_NOTIFY;
            first_arg = 0u;
        } else if (!quoted && mcio_strieq_lit(tok, tl, "alias")) {
            uint32_t ns = 0u, nl = 0u, nq = 0u;
            if (!mcio_next_token(cmd, len, &pos, &ns, &nl, &nq)) {
                return OLE_ERROR_SYNTAX;
            }
            if (nl >= MAX_CMD_ALIAS) {
                nl = MAX_CMD_ALIAS - 1u;
            }
            mcio_copy(g_cmd_alias, cmd + ns, nl);
            g_cmd_alias[nl] = 0u;
            g_cmd_alias_len = nl;
            g_cmd_flags |= MCI_FLAG_ALIAS;
            first_arg = 0u;
        } else if (!quoted && mcio_strieq_lit(tok, tl, "type")) {
            uint32_t ns = 0u, nl = 0u, nq = 0u;
            if (!mcio_next_token(cmd, len, &pos, &ns, &nl, &nq)) {
                return OLE_ERROR_SYNTAX;
            }
            g_cmd_dev_type = mciole_classify_device_type(cmd + ns, nl);
            g_cmd_flags |= MCI_FLAG_TYPE;
            first_arg = 0u;
        } else if (!quoted && mcio_strieq_lit(tok, tl, "from")) {
            uint32_t ns = 0u, nl = 0u, nq = 0u, val = 0u;
            if (!mcio_next_token(cmd, len, &pos, &ns, &nl, &nq)) {
                return OLE_ERROR_SYNTAX;
            }
            if (!mcio_parse_u32(cmd + ns, nl, &val)) {
                return OLE_ERROR_SYNTAX;
            }
            g_cmd_from = val;
            g_cmd_flags |= MCI_FLAG_FROM;
            first_arg = 0u;
        } else if (!quoted && mcio_strieq_lit(tok, tl, "to")) {
            uint32_t ns = 0u, nl = 0u, nq = 0u, val = 0u;
            if (!mcio_next_token(cmd, len, &pos, &ns, &nl, &nq)) {
                return OLE_ERROR_SYNTAX;
            }
            if (!mcio_parse_u32(cmd + ns, nl, &val)) {
                return OLE_ERROR_SYNTAX;
            }
            g_cmd_to = val;
            g_cmd_flags |= MCI_FLAG_TO;
            first_arg = 0u;
        } else if (quoted || first_arg) {
            uint32_t copy_len = tl;
            if (copy_len >= MAX_CMD_FILENAME) {
                copy_len = MAX_CMD_FILENAME - 1u;
            }
            mcio_copy(g_cmd_filename, tok, copy_len);
            g_cmd_filename[copy_len] = 0u;
            g_cmd_filename_len = copy_len;
            g_cmd_flags |= MCI_FLAG_FILE;
            if (g_cmd_dev_type == MCI_DEV_UNKNOWN) {
                g_cmd_dev_type = mciole_classify_device_type(tok, tl);
            }
            first_arg = 0u;
        }
    }

    return OLE_OK;
}

WASM_EXPORT uint32_t mciole_cmd_get_verb(void) {
    return g_cmd_verb;
}

WASM_EXPORT uint32_t mciole_cmd_get_flags(void) {
    return g_cmd_flags;
}

WASM_EXPORT uint32_t mciole_cmd_get_from(void) {
    return g_cmd_from;
}

WASM_EXPORT uint32_t mciole_cmd_get_to(void) {
    return g_cmd_to;
}

WASM_EXPORT uint32_t mciole_cmd_get_device_type(void) {
    return g_cmd_dev_type;
}

WASM_EXPORT uint32_t mciole_cmd_get_filename(uint8_t *out, uint32_t out_cap) {
    uint32_t copy_len = g_cmd_filename_len;
    if (out == (uint8_t *)0 || out_cap == 0u) {
        return 0u;
    }
    if (copy_len >= out_cap) {
        copy_len = out_cap - 1u;
    }
    mcio_copy(out, g_cmd_filename, copy_len);
    out[copy_len] = 0u;
    return copy_len;
}

WASM_EXPORT uint32_t mciole_cmd_get_alias(uint8_t *out, uint32_t out_cap) {
    uint32_t copy_len = g_cmd_alias_len;
    if (out == (uint8_t *)0 || out_cap == 0u) {
        return 0u;
    }
    if (copy_len >= out_cap) {
        copy_len = out_cap - 1u;
    }
    mcio_copy(out, g_cmd_alias, copy_len);
    out[copy_len] = 0u;
    return copy_len;
}

/* --- Media presentation/native stream header encode/decode --- */

WASM_EXPORT uint32_t mciole_stream_header_size(void) {
    return MCIO_STREAM_HEADER_BYTES;
}

WASM_EXPORT uint32_t mciole_stream_header_encode(
    uint8_t *out,
    uint32_t out_cap,
    uint32_t version,
    uint32_t dev_type,
    uint32_t start_pos,
    uint32_t end_pos,
    uint32_t width,
    uint32_t height,
    uint32_t playback_flags
) {
    if (out == (uint8_t *)0 || out_cap < MCIO_STREAM_HEADER_BYTES) {
        return OLE_ERROR_SIZE;
    }
    mcio_write_u32_le(out + 0u,  MCIO_STREAM_MAGIC);
    mcio_write_u32_le(out + 4u,  version);
    mcio_write_u32_le(out + 8u,  dev_type);
    mcio_write_u32_le(out + 12u, start_pos);
    mcio_write_u32_le(out + 16u, end_pos);
    mcio_write_u32_le(out + 20u, width);
    mcio_write_u32_le(out + 24u, height);
    mcio_write_u32_le(out + 28u, playback_flags);
    return OLE_OK;
}

WASM_EXPORT uint32_t mciole_stream_header_decode(const uint8_t *in, uint32_t in_len) {
    uint32_t magic;
    if (in == (const uint8_t *)0 || in_len < MCIO_STREAM_HEADER_BYTES) {
        return OLE_ERROR_SIZE;
    }
    magic = mcio_read_u32_le(in + 0u);
    if (magic != MCIO_STREAM_MAGIC) {
        return OLE_ERROR_SYNTAX;
    }
    g_stream_version   = mcio_read_u32_le(in + 4u);
    g_stream_dev_type  = mcio_read_u32_le(in + 8u);
    g_stream_start_pos = mcio_read_u32_le(in + 12u);
    g_stream_end_pos   = mcio_read_u32_le(in + 16u);
    g_stream_width     = mcio_read_u32_le(in + 20u);
    g_stream_height    = mcio_read_u32_le(in + 24u);
    g_stream_flags     = mcio_read_u32_le(in + 28u);
    return OLE_OK;
}

WASM_EXPORT uint32_t mciole_stream_get_version(void)        { return g_stream_version; }
WASM_EXPORT uint32_t mciole_stream_get_device_type(void)    { return g_stream_dev_type; }
WASM_EXPORT uint32_t mciole_stream_get_start_pos(void)      { return g_stream_start_pos; }
WASM_EXPORT uint32_t mciole_stream_get_end_pos(void)        { return g_stream_end_pos; }
WASM_EXPORT uint32_t mciole_stream_get_width(void)          { return g_stream_width; }
WASM_EXPORT uint32_t mciole_stream_get_height(void)         { return g_stream_height; }
WASM_EXPORT uint32_t mciole_stream_get_playback_flags(void) { return g_stream_flags; }

/* --- 16-slot media object table (NewObj / FindObj / DelObj / OleQueryObjPos) --- */

WASM_EXPORT void mciole_obj_reset_all(void) {
    uint32_t i;
    for (i = 0u; i < MAX_MEDIA_OBJECTS; i++) {
        mcio_clear_slot(i);
    }
}

WASM_EXPORT uint32_t mciole_obj_find(uint32_t lpobj) {
    uint32_t i;
    if (lpobj == 0u) {
        return 0u;
    }
    for (i = 0u; i < MAX_MEDIA_OBJECTS; i++) {
        if (g_slots[i].in_use && g_slots[i].lpobj == lpobj) {
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t mciole_obj_create(uint32_t lpobj, uint32_t dev_type, uint32_t length) {
    uint32_t i;
    uint32_t existing;
    if (lpobj != 0u) {
        existing = mciole_obj_find(lpobj);
        if (existing != 0u) {
            return existing;
        }
    }
    for (i = 0u; i < MAX_MEDIA_OBJECTS; i++) {
        if (!g_slots[i].in_use) {
            mcio_clear_slot(i);
            g_slots[i].in_use = 1u;
            g_slots[i].lpobj = lpobj;
            g_slots[i].dev_type = dev_type;
            g_slots[i].state = MCI_STATE_STOPPED;
            g_slots[i].pos = 0u;
            g_slots[i].length = length;
            return i + 1u;
        }
    }
    return 0u;
}

static MediaObjSlot *mcio_slot_ptr(uint32_t handle) {
    if (handle == 0u || handle > MAX_MEDIA_OBJECTS) {
        return (MediaObjSlot *)0;
    }
    if (!g_slots[handle - 1u].in_use) {
        return (MediaObjSlot *)0;
    }
    return &g_slots[handle - 1u];
}

WASM_EXPORT uint32_t mciole_obj_set_state(uint32_t handle, uint32_t state) {
    MediaObjSlot *s = mcio_slot_ptr(handle);
    if (s == (MediaObjSlot *)0) {
        return OLE_ERROR_OBJECT;
    }
    if (state > MCI_STATE_PAUSED) {
        return OLE_ERROR_OPTION;
    }
    s->state = state;
    return OLE_OK;
}

WASM_EXPORT uint32_t mciole_obj_set_pos(uint32_t handle, uint32_t pos) {
    MediaObjSlot *s = mcio_slot_ptr(handle);
    if (s == (MediaObjSlot *)0) {
        return OLE_ERROR_OBJECT;
    }
    if (s->length > 0u && pos > s->length) {
        pos = s->length;
    }
    s->pos = pos;
    return OLE_OK;
}

WASM_EXPORT uint32_t mciole_obj_set_length(uint32_t handle, uint32_t length) {
    MediaObjSlot *s = mcio_slot_ptr(handle);
    if (s == (MediaObjSlot *)0) {
        return OLE_ERROR_OBJECT;
    }
    s->length = length;
    if (length > 0u && s->pos > length) {
        s->pos = length;
    }
    return OLE_OK;
}

WASM_EXPORT uint32_t mciole_obj_set_draw_rect(
    uint32_t handle,
    uint32_t hwnd_draw,
    int32_t left,
    int32_t top,
    int32_t right,
    int32_t bottom
) {
    MediaObjSlot *s = mcio_slot_ptr(handle);
    if (s == (MediaObjSlot *)0) {
        return OLE_ERROR_OBJECT;
    }
    s->hwnd_draw = hwnd_draw;
    s->draw_left = left;
    s->draw_top = top;
    s->draw_right = right;
    s->draw_bottom = bottom;
    return OLE_OK;
}

WASM_EXPORT uint32_t mciole_obj_set_activate_rect(
    uint32_t handle,
    uint32_t hwnd,
    int32_t left,
    int32_t top,
    int32_t right,
    int32_t bottom
) {
    MediaObjSlot *s = mcio_slot_ptr(handle);
    if (s == (MediaObjSlot *)0) {
        return OLE_ERROR_OBJECT;
    }
    s->hwnd = hwnd;
    s->act_left = left;
    s->act_top = top;
    s->act_right = right;
    s->act_bottom = bottom;
    return OLE_OK;
}

/*
 * Mirrors OleQueryObjPos() in mciole.c:
 * prefers non-empty rcDraw over rcActivate, writes (hwnd, left, top, right, bottom)
 * as 20 bytes little-endian, returns OLE_OK or OLE_ERROR_BLANK.
 */
WASM_EXPORT uint32_t mciole_obj_query_pos(uint32_t handle, uint8_t *out, uint32_t out_cap) {
    MediaObjSlot *s = mcio_slot_ptr(handle);
    uint32_t hwnd;
    int32_t left, top, right, bottom;

    if (out == (uint8_t *)0 || out_cap < 20u) {
        return OLE_ERROR_SIZE;
    }
    mcio_zero(out, 20u);
    if (s == (MediaObjSlot *)0) {
        return OLE_ERROR_BLANK;
    }
    hwnd = (s->hwnd != 0u) ? s->hwnd : s->hwnd_draw;
    if (!mcio_rect_is_empty(s->draw_left, s->draw_top, s->draw_right, s->draw_bottom)) {
        left = s->draw_left;
        top = s->draw_top;
        right = s->draw_right;
        bottom = s->draw_bottom;
    } else {
        left = s->act_left;
        top = s->act_top;
        right = s->act_right;
        bottom = s->act_bottom;
    }
    if (hwnd == 0u || mcio_rect_is_empty(left, top, right, bottom)) {
        return OLE_ERROR_BLANK;
    }
    mcio_write_u32_le(out + 0u,  hwnd);
    mcio_write_i32_le(out + 4u,  left);
    mcio_write_i32_le(out + 8u,  top);
    mcio_write_i32_le(out + 12u, right);
    mcio_write_i32_le(out + 16u, bottom);
    return OLE_OK;
}

WASM_EXPORT uint32_t mciole_obj_get_state(uint32_t handle) {
    MediaObjSlot *s = mcio_slot_ptr(handle);
    return s ? s->state : 0u;
}

WASM_EXPORT uint32_t mciole_obj_get_pos(uint32_t handle) {
    MediaObjSlot *s = mcio_slot_ptr(handle);
    return s ? s->pos : 0u;
}

WASM_EXPORT uint32_t mciole_obj_get_length(uint32_t handle) {
    MediaObjSlot *s = mcio_slot_ptr(handle);
    return s ? s->length : 0u;
}

WASM_EXPORT uint32_t mciole_obj_get_device_type(uint32_t handle) {
    MediaObjSlot *s = mcio_slot_ptr(handle);
    return s ? s->dev_type : 0u;
}

WASM_EXPORT uint32_t mciole_obj_get_lpobj(uint32_t handle) {
    MediaObjSlot *s = mcio_slot_ptr(handle);
    return s ? s->lpobj : 0u;
}

WASM_EXPORT uint32_t mciole_obj_count(void) {
    uint32_t i;
    uint32_t n = 0u;
    for (i = 0u; i < MAX_MEDIA_OBJECTS; i++) {
        if (g_slots[i].in_use) {
            n++;
        }
    }
    return n;
}

WASM_EXPORT uint32_t mciole_obj_close(uint32_t handle) {
    MediaObjSlot *s = mcio_slot_ptr(handle);
    if (s == (MediaObjSlot *)0) {
        return OLE_ERROR_OBJECT;
    }
    mcio_clear_slot(handle - 1u);
    return OLE_OK;
}
