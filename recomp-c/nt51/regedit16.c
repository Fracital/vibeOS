/*
 * NT 5.1 (Windows XP SP1) WOW16 REGEDIT core helpers
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/wow16/regedit/common.h:
 *       MAX_KEY_LENGTH (64), FLAG_SILENT..FLAG_LEAVECOMMAND,
 *       IDS_OUTOFMEMORY, IDS_REGHEADER, IDS_BADFORMAT, IDS_SUCCESSREAD,
 *       IDS_BADDB..IDS_ENDERROR, IDS_INVALIDPARM
 *   - base/mvdm/wow16/regedit/regdef.h:
 *       MAXKEYNAME (256), REG_SZ (1), REG_BINARY (3), REG_DWORD (4),
 *       ERROR_SUCCESS..ERROR_NO_MORE_ITEMS, HKEY_CLASSES_ROOT..HKEY_DYN_DATA
 *   - base/mvdm/wow16/regedit/merge.c:
 *       szHkeyClassesRoot ("HKEY_CLASSES_ROOT\\"), szDotClasses ("\\.classes\\"),
 *       GetFileLine, MergeFileData, ProcessFiles ("REGEDIT" v1 & "REGEDIT4" v4)
 *   - base/mvdm/wow16/regedit/messages/usa/regedit.rc:
 *       IDS_REGHEADER = "REGEDIT"
 *   - base/mvdm/wow16/regedit/dbase.c:
 *       CreateId validation rules, szSystem ("System"), DDE key names
 *   - base/mvdm/wow16/regedit/sdbase.c:
 *       GetLevel, MyGetPartialPath, MyGetPath, FindKey (lstrcmpi)
 *   - base/mvdm/wow16/regedit/cutils1.c:
 *       MyStrTok, GetErrMsg (wErrMsgs table)
 *   - base/mvdm/wow16/regedit/utils1.c:
 *       GetAppName (8-char base name, Title-cased)
 *   - base/mvdm/wow16/regedit/regmain.c:
 *       GetCommandFlags (/s, /v, /u)
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy, memset, or __multi3).
 *   - Static byte loops and static scratch buffers (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Constants from common.h and regdef.h ---- */

#define REG16_MAX_KEY_LENGTH      64u
#define REG16_MAX_KEY_NAME        256u

#define REG16_REG_SZ              1u
#define REG16_REG_BINARY          3u
#define REG16_REG_DWORD           4u

#define REG16_ERROR_SUCCESS       0u
#define REG16_ERROR_FILE_NOT_FOUND 2u
#define REG16_ERROR_OUTOFMEMORY   14u
#define REG16_ERROR_INVALID_PARAM 87u
#define REG16_ERROR_MORE_DATA     234u
#define REG16_ERROR_NO_MORE_ITEMS 259u
#define REG16_ERROR_BADDB         1009u
#define REG16_ERROR_BADKEY        1010u
#define REG16_ERROR_CANTOPEN      1011u
#define REG16_ERROR_CANTREAD      1012u
#define REG16_ERROR_CANTWRITE     1013u

#define REG16_HKEY_CLASSES_ROOT   0x80000000u

#define REG16_FLAG_SILENT         0x0001u
#define REG16_FLAG_NOMESSAGES     0x0002u
#define REG16_FLAG_VERBOSE        0x0004u
#define REG16_FLAG_WRITETHROUGH   0x0008u
#define REG16_FLAG_LEAVECOMMAND   0x0010u

#define REG16_IDS_OUTOFMEMORY     0x0130u
#define REG16_IDS_REGHEADER       0x0142u
#define REG16_IDS_BADFORMAT       0x0143u
#define REG16_IDS_SUCCESSREAD     0x0144u
#define REG16_IDS_BADDB           0x0160u
#define REG16_IDS_BADKEY          0x0161u
#define REG16_IDS_CANTOPENDB      0x0162u
#define REG16_IDS_CANTWRITEDB     0x0163u
#define REG16_IDS_ENDERROR        0x0164u
#define REG16_IDS_INVALIDPARM     REG16_IDS_BADKEY

/* Line parse status codes */
#define REG16_PARSE_OK            0u
#define REG16_PARSE_SKIP          1u
#define REG16_PARSE_BAD_FORMAT    2u
#define REG16_PARSE_BUF_SMALL     3u

/* Association / DDE command validation flags */
#define REG16_ASSOC_OK            0u
#define REG16_ASSOC_EMPTY         0x01u
#define REG16_ASSOC_BAD_QUOTES    0x02u
#define REG16_ASSOC_BAD_BRACKETS  0x04u
#define REG16_ASSOC_BAD_PERCENT   0x08u

/* In-memory reg.dat node table limits */
#define REG16_MAX_NODES           32u
#define REG16_NODE_NAME_CAP       32u
#define REG16_NODE_VAL_CAP        96u
#define REG16_NO_NODE             0xFFFFFFFFu
#define REG16_SCRATCH_SIZE        4096u

/* ---- Static byte helpers (zero libc imports) ---- */

static uint8_t ascii_upper(uint8_t c)
{
    if (c >= 'a' && c <= 'z') {
        return (uint8_t)(c - ('a' - 'A'));
    }
    return c;
}

static uint8_t ascii_lower(uint8_t c)
{
    if (c >= 'A' && c <= 'Z') {
        return (uint8_t)(c + ('a' - 'A'));
    }
    return c;
}

static uint32_t byte_copy(uint8_t *dst, uint32_t dst_cap, const uint8_t *src, uint32_t len)
{
    uint32_t i;
    if (!dst || dst_cap == 0u) {
        return 0u;
    }
    if (len >= dst_cap) {
        len = dst_cap - 1u;
    }
    for (i = 0u; i < len; ++i) {
        dst[i] = src[i];
    }
    dst[len] = 0u;
    return len;
}

static void byte_zero(uint8_t *dst, uint32_t len)
{
    uint32_t i;
    for (i = 0u; i < len; ++i) {
        dst[i] = 0u;
    }
}

static uint32_t str_len_bounded(const uint8_t *s, uint32_t max_len)
{
    uint32_t n = 0u;
    if (!s) {
        return 0u;
    }
    while (n < max_len && s[n] != 0u) {
        ++n;
    }
    return n;
}

static int32_t mem_icmp(const uint8_t *a, uint32_t alen, const uint8_t *b, uint32_t blen)
{
    uint32_t n = alen < blen ? alen : blen;
    uint32_t i;
    for (i = 0u; i < n; ++i) {
        uint8_t ca = ascii_upper(a[i]);
        uint8_t cb = ascii_upper(b[i]);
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

static int32_t mem_eq_lit(const uint8_t *s, uint32_t len, const char *lit, uint32_t lit_len)
{
    uint32_t i;
    if (len < lit_len) {
        return 0;
    }
    for (i = 0u; i < lit_len; ++i) {
        if (s[i] != (uint8_t)lit[i]) {
            return 0;
        }
    }
    return 1;
}

static int32_t is_space_or_tab(uint8_t c)
{
    return (c == ' ' || c == '\t');
}

/* ---- Static scratch and reg.dat node table ---- */

typedef struct {
    uint8_t used;
    uint8_t has_value;
    uint8_t pad0;
    uint8_t pad1;
    uint32_t parent;
    uint32_t first_child;
    uint32_t next_sibling;
    uint8_t name[REG16_NODE_NAME_CAP];
    uint8_t value[REG16_NODE_VAL_CAP];
} reg16_node_t;

static uint8_t g_scratch[REG16_SCRATCH_SIZE];
static uint8_t g_parse_key[REG16_MAX_KEY_NAME];
static uint8_t g_parse_val[REG16_NODE_VAL_CAP];
static uint8_t g_line_buf[REG16_MAX_KEY_NAME + REG16_NODE_VAL_CAP + 64u];
static uint32_t g_del_stack[REG16_MAX_NODES];
static uint32_t g_path_stack[REG16_MAX_NODES];

static reg16_node_t g_nodes[REG16_MAX_NODES];
static uint32_t g_db_inited = 0u;

/* wErrMsgs table from cutils1.c:350-358 */
static const uint16_t g_err_msgs[8] = {
    0u,
    REG16_IDS_BADDB,
    REG16_IDS_BADKEY,
    REG16_IDS_CANTOPENDB,
    REG16_IDS_BADDB,       /* IDS_CANTREADDB == IDS_BADDB */
    REG16_IDS_CANTWRITEDB,
    REG16_IDS_OUTOFMEMORY,
    REG16_IDS_INVALIDPARM
};

/* ---- Scratch buffer exports ---- */

WASM_EXPORT uint32_t reg16_get_scratch_ptr(void)
{
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t reg16_get_scratch_size(void)
{
    return REG16_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t reg16_get_max_nodes(void)
{
    return REG16_MAX_NODES;
}

/* ---- Error message and command-line flags (cutils1.c, regmain.c) ---- */

WASM_EXPORT uint32_t reg16_get_err_msg(uint32_t ret)
{
    if (ret >= 8u) {
        return REG16_IDS_INVALIDPARM;
    }
    return (uint32_t)g_err_msgs[ret];
}

WASM_EXPORT uint32_t reg16_parse_cmd_flags(const uint8_t *cmd, uint32_t len)
{
    uint32_t flags = 0u;
    uint32_t i = 0u;
    if (!cmd) {
        return 0u;
    }
    while (i < len) {
        while (i < len && cmd[i] == ' ') {
            ++i;
        }
        if (i >= len || (cmd[i] != '/' && cmd[i] != '-')) {
            break;
        }
        ++i;
        while (i < len && cmd[i] != ' ') {
            uint8_t c = ascii_lower(cmd[i]);
            if (c == 's') {
                flags |= REG16_FLAG_SILENT;
            } else if (c == 'v') {
                flags |= REG16_FLAG_VERBOSE;
            } else if (c == 'u') {
                flags |= REG16_FLAG_LEAVECOMMAND;
            }
            ++i;
        }
    }
    return flags;
}

/* ---- Case-insensitive comparison and MyStrTok cursor (cutils1.c) ---- */

WASM_EXPORT int32_t reg16_stricmp(
    const uint8_t *a, uint32_t alen,
    const uint8_t *b, uint32_t blen)
{
    if (!a || !b) {
        return (a == b) ? 0 : (a ? 1 : -1);
    }
    return mem_icmp(a, alen, b, blen);
}

WASM_EXPORT uint32_t reg16_strtok_next(
    const uint8_t *str, uint32_t pos, uint32_t len, uint8_t delim)
{
    uint32_t i;
    if (!str || pos >= len) {
        return len;
    }
    for (i = pos; i < len; ++i) {
        if (str[i] == 0u || str[i] == delim) {
            return i;
        }
    }
    return len;
}

/* ---- Key path validation, tokenizer, and parent/leaf splitter ---- */

/* Exact rule from CreateId() in dbase.c:45-50 */
WASM_EXPORT uint32_t reg16_validate_class_id(const uint8_t *id, uint32_t len)
{
    uint32_t i;
    if (!id || len == 0u || id[0] == '.' || len > REG16_MAX_KEY_LENGTH) {
        return 0u;
    }
    for (i = 0u; i < len; ++i) {
        uint8_t c = id[i];
        if (c == '\\' || c <= 0x20u || c >= 0x7Fu) {
            return 0u;
        }
    }
    return 1u;
}

WASM_EXPORT uint32_t reg16_validate_path(const uint8_t *path, uint32_t len)
{
    uint32_t i;
    uint32_t seg_len = 0u;
    if (!path || len == 0u || len > REG16_MAX_KEY_NAME) {
        return 0u;
    }
    for (i = 0u; i < len; ++i) {
        uint8_t c = path[i];
        if (c == '\\') {
            if (seg_len == 0u) {
                return 0u;
            }
            seg_len = 0u;
        } else {
            if (c <= 0x1Fu || c == 0x7Fu) {
                return 0u;
            }
            ++seg_len;
            if (seg_len > REG16_MAX_KEY_LENGTH) {
                return 0u;
            }
        }
    }
    if (seg_len == 0u) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t reg16_count_components(const uint8_t *path, uint32_t len)
{
    uint32_t i;
    uint32_t count = 1u;
    if (!reg16_validate_path(path, len)) {
        return 0u;
    }
    for (i = 0u; i < len; ++i) {
        if (path[i] == '\\') {
            ++count;
        }
    }
    return count;
}

WASM_EXPORT uint32_t reg16_get_component(
    const uint8_t *path, uint32_t len,
    uint32_t index, uint8_t *out, uint32_t out_cap)
{
    uint32_t i = 0u;
    uint32_t cur = 0u;
    uint32_t start = 0u;
    if (!reg16_validate_path(path, len) || !out || out_cap == 0u) {
        return REG16_NO_NODE;
    }
    for (i = 0u; i <= len; ++i) {
        if (i == len || path[i] == '\\') {
            if (cur == index) {
                uint32_t clen = i - start;
                if (clen >= out_cap) {
                    return REG16_NO_NODE;
                }
                return byte_copy(out, out_cap, path + start, clen);
            }
            ++cur;
            start = i + 1u;
        }
    }
    return REG16_NO_NODE;
}

WASM_EXPORT uint32_t reg16_split_parent_leaf(
    const uint8_t *path, uint32_t len,
    uint8_t *parent_out, uint32_t parent_cap,
    uint8_t *leaf_out, uint32_t leaf_cap)
{
    uint32_t i;
    uint32_t last_sep = REG16_NO_NODE;
    if (!reg16_validate_path(path, len) || !parent_out || !leaf_out ||
        parent_cap == 0u || leaf_cap == 0u) {
        return 0u;
    }
    for (i = 0u; i < len; ++i) {
        if (path[i] == '\\') {
            last_sep = i;
        }
    }
    if (last_sep == REG16_NO_NODE) {
        if (len >= leaf_cap) {
            return 0u;
        }
        parent_out[0] = 0u;
        byte_copy(leaf_out, leaf_cap, path, len);
        return 1u;
    }
    if (last_sep >= parent_cap || (len - last_sep - 1u) >= leaf_cap) {
        return 0u;
    }
    byte_copy(parent_out, parent_cap, path, last_sep);
    byte_copy(leaf_out, leaf_cap, path + last_sep + 1u, len - last_sep - 1u);
    return 1u;
}

/* ---- In-memory reg.dat node tree (up to 32 nodes) ---- */

static void db_init_if_needed(void)
{
    uint32_t i;
    if (g_db_inited) {
        return;
    }
    for (i = 0u; i < REG16_MAX_NODES; ++i) {
        g_nodes[i].used = 0u;
        g_nodes[i].has_value = 0u;
        g_nodes[i].parent = REG16_NO_NODE;
        g_nodes[i].first_child = REG16_NO_NODE;
        g_nodes[i].next_sibling = REG16_NO_NODE;
        byte_zero(g_nodes[i].name, REG16_NODE_NAME_CAP);
        byte_zero(g_nodes[i].value, REG16_NODE_VAL_CAP);
    }
    g_nodes[0].used = 1u;
    g_nodes[0].parent = REG16_NO_NODE;
    g_nodes[0].first_child = REG16_NO_NODE;
    g_nodes[0].next_sibling = REG16_NO_NODE;
    g_db_inited = 1u;
}

WASM_EXPORT void reg16_db_reset(void)
{
    g_db_inited = 0u;
    db_init_if_needed();
}

WASM_EXPORT uint32_t reg16_db_node_count(void)
{
    uint32_t i;
    uint32_t count = 0u;
    db_init_if_needed();
    for (i = 0u; i < REG16_MAX_NODES; ++i) {
        if (g_nodes[i].used) {
            ++count;
        }
    }
    return count;
}

static uint32_t db_alloc_node(void)
{
    uint32_t i;
    for (i = 1u; i < REG16_MAX_NODES; ++i) {
        if (!g_nodes[i].used) {
            g_nodes[i].used = 1u;
            g_nodes[i].has_value = 0u;
            g_nodes[i].parent = REG16_NO_NODE;
            g_nodes[i].first_child = REG16_NO_NODE;
            g_nodes[i].next_sibling = REG16_NO_NODE;
            byte_zero(g_nodes[i].name, REG16_NODE_NAME_CAP);
            byte_zero(g_nodes[i].value, REG16_NODE_VAL_CAP);
            return i;
        }
    }
    return REG16_NO_NODE;
}

static uint32_t db_find_child(uint32_t parent_id, const uint8_t *name, uint32_t name_len)
{
    uint32_t cur = g_nodes[parent_id].first_child;
    while (cur != REG16_NO_NODE) {
        uint32_t clen = str_len_bounded(g_nodes[cur].name, REG16_NODE_NAME_CAP);
        if (mem_icmp(g_nodes[cur].name, clen, name, name_len) == 0) {
            return cur;
        }
        cur = g_nodes[cur].next_sibling;
    }
    return REG16_NO_NODE;
}

static uint32_t db_add_child(uint32_t parent_id, const uint8_t *name, uint32_t name_len)
{
    uint32_t existing = db_find_child(parent_id, name, name_len);
    uint32_t id;
    uint32_t tail;
    if (existing != REG16_NO_NODE) {
        return existing;
    }
    if (name_len == 0u || name_len >= REG16_NODE_NAME_CAP) {
        return REG16_NO_NODE;
    }
    id = db_alloc_node();
    if (id == REG16_NO_NODE) {
        return REG16_NO_NODE;
    }
    g_nodes[id].parent = parent_id;
    byte_copy(g_nodes[id].name, REG16_NODE_NAME_CAP, name, name_len);

    if (g_nodes[parent_id].first_child == REG16_NO_NODE) {
        g_nodes[parent_id].first_child = id;
    } else {
        tail = g_nodes[parent_id].first_child;
        while (g_nodes[tail].next_sibling != REG16_NO_NODE) {
            tail = g_nodes[tail].next_sibling;
        }
        g_nodes[tail].next_sibling = id;
    }
    return id;
}

WASM_EXPORT uint32_t reg16_db_find_path(const uint8_t *path, uint32_t len)
{
    uint32_t cur = 0u;
    uint32_t start = 0u;
    uint32_t i;
    db_init_if_needed();
    if (!path || len == 0u) {
        return 0u;
    }
    if (!reg16_validate_path(path, len)) {
        return REG16_NO_NODE;
    }
    for (i = 0u; i <= len; ++i) {
        if (i == len || path[i] == '\\') {
            uint32_t clen = i - start;
            cur = db_find_child(cur, path + start, clen);
            if (cur == REG16_NO_NODE) {
                return REG16_NO_NODE;
            }
            start = i + 1u;
        }
    }
    return cur;
}

WASM_EXPORT uint32_t reg16_db_add_path(const uint8_t *path, uint32_t len)
{
    uint32_t cur = 0u;
    uint32_t start = 0u;
    uint32_t i;
    db_init_if_needed();
    if (!path || len == 0u) {
        return 0u;
    }
    if (!reg16_validate_path(path, len)) {
        return REG16_NO_NODE;
    }
    for (i = 0u; i <= len; ++i) {
        if (i == len || path[i] == '\\') {
            uint32_t clen = i - start;
            cur = db_add_child(cur, path + start, clen);
            if (cur == REG16_NO_NODE) {
                return REG16_NO_NODE;
            }
            start = i + 1u;
        }
    }
    return cur;
}

WASM_EXPORT uint32_t reg16_db_set_value(
    const uint8_t *path, uint32_t path_len,
    const uint8_t *val, uint32_t val_len)
{
    uint32_t id;
    if (!val && val_len > 0u) {
        return REG16_ERROR_INVALID_PARAM;
    }
    if (val_len >= REG16_NODE_VAL_CAP) {
        return REG16_ERROR_MORE_DATA;
    }
    id = reg16_db_add_path(path, path_len);
    if (id == REG16_NO_NODE) {
        return REG16_ERROR_OUTOFMEMORY;
    }
    if (val_len == 0u) {
        g_nodes[id].value[0] = 0u;
    } else {
        byte_copy(g_nodes[id].value, REG16_NODE_VAL_CAP, val, val_len);
    }
    g_nodes[id].has_value = 1u;
    return REG16_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t reg16_db_get_value(
    const uint8_t *path, uint32_t path_len,
    uint8_t *out, uint32_t out_cap)
{
    uint32_t id;
    uint32_t vlen;
    if (!out || out_cap == 0u) {
        return REG16_NO_NODE;
    }
    id = reg16_db_find_path(path, path_len);
    if (id == REG16_NO_NODE || !g_nodes[id].has_value) {
        return REG16_NO_NODE;
    }
    vlen = str_len_bounded(g_nodes[id].value, REG16_NODE_VAL_CAP);
    if (vlen >= out_cap) {
        return REG16_NO_NODE;
    }
    return byte_copy(out, out_cap, g_nodes[id].value, vlen);
}

WASM_EXPORT uint32_t reg16_db_get_node_name(
    uint32_t node_id, uint8_t *out, uint32_t out_cap)
{
    uint32_t nlen;
    db_init_if_needed();
    if (node_id >= REG16_MAX_NODES || !g_nodes[node_id].used || !out || out_cap == 0u) {
        return REG16_NO_NODE;
    }
    nlen = str_len_bounded(g_nodes[node_id].name, REG16_NODE_NAME_CAP);
    if (nlen >= out_cap) {
        return REG16_NO_NODE;
    }
    return byte_copy(out, out_cap, g_nodes[node_id].name, nlen);
}

WASM_EXPORT uint32_t reg16_db_get_node_parent(uint32_t node_id)
{
    db_init_if_needed();
    if (node_id >= REG16_MAX_NODES || !g_nodes[node_id].used) {
        return REG16_NO_NODE;
    }
    return g_nodes[node_id].parent;
}

/* Mirrors GetLevel() in sdbase.c:41-52 */
WASM_EXPORT uint32_t reg16_db_get_node_level(uint32_t node_id)
{
    uint32_t level = 0u;
    uint32_t cur = node_id;
    db_init_if_needed();
    if (node_id >= REG16_MAX_NODES || !g_nodes[node_id].used) {
        return REG16_NO_NODE;
    }
    while (cur != REG16_NO_NODE && g_nodes[cur].parent != REG16_NO_NODE) {
        ++level;
        cur = g_nodes[cur].parent;
    }
    return level;
}

WASM_EXPORT uint32_t reg16_db_child_count(uint32_t parent_id)
{
    uint32_t cur;
    uint32_t count = 0u;
    db_init_if_needed();
    if (parent_id >= REG16_MAX_NODES || !g_nodes[parent_id].used) {
        return 0u;
    }
    cur = g_nodes[parent_id].first_child;
    while (cur != REG16_NO_NODE) {
        ++count;
        cur = g_nodes[cur].next_sibling;
    }
    return count;
}

WASM_EXPORT uint32_t reg16_db_enum_child(uint32_t parent_id, uint32_t index)
{
    uint32_t cur;
    uint32_t i = 0u;
    db_init_if_needed();
    if (parent_id >= REG16_MAX_NODES || !g_nodes[parent_id].used) {
        return REG16_NO_NODE;
    }
    cur = g_nodes[parent_id].first_child;
    while (cur != REG16_NO_NODE) {
        if (i == index) {
            return cur;
        }
        ++i;
        cur = g_nodes[cur].next_sibling;
    }
    return REG16_NO_NODE;
}

WASM_EXPORT uint32_t reg16_db_delete_subtree(const uint8_t *path, uint32_t len)
{
    uint32_t target;
    uint32_t parent_id;
    uint32_t prev = REG16_NO_NODE;
    uint32_t cur;
    uint32_t sp = 0u;
    uint32_t deleted = 0u;

    db_init_if_needed();
    if (!path || len == 0u) {
        return 0u;
    }
    target = reg16_db_find_path(path, len);
    if (target == REG16_NO_NODE || target == 0u) {
        return 0u;
    }

    parent_id = g_nodes[target].parent;
    if (parent_id != REG16_NO_NODE) {
        cur = g_nodes[parent_id].first_child;
        while (cur != REG16_NO_NODE) {
            if (cur == target) {
                if (prev == REG16_NO_NODE) {
                    g_nodes[parent_id].first_child = g_nodes[cur].next_sibling;
                } else {
                    g_nodes[prev].next_sibling = g_nodes[cur].next_sibling;
                }
                break;
            }
            prev = cur;
            cur = g_nodes[cur].next_sibling;
        }
    }

    g_del_stack[sp++] = target;
    while (sp > 0u) {
        uint32_t id = g_del_stack[--sp];
        uint32_t child = g_nodes[id].first_child;
        while (child != REG16_NO_NODE) {
            uint32_t next = g_nodes[child].next_sibling;
            if (sp < REG16_MAX_NODES) {
                g_del_stack[sp++] = child;
            }
            child = next;
        }
        g_nodes[id].used = 0u;
        g_nodes[id].has_value = 0u;
        g_nodes[id].parent = REG16_NO_NODE;
        g_nodes[id].first_child = REG16_NO_NODE;
        g_nodes[id].next_sibling = REG16_NO_NODE;
        byte_zero(g_nodes[id].name, REG16_NODE_NAME_CAP);
        byte_zero(g_nodes[id].value, REG16_NODE_VAL_CAP);
        ++deleted;
    }
    return deleted;
}

/* Mirrors MyGetPath() in sdbase.c:100-103 */
WASM_EXPORT uint32_t reg16_db_export_path(
    uint32_t node_id, uint8_t *out, uint32_t out_cap)
{
    uint32_t depth = 0u;
    uint32_t cur = node_id;
    uint32_t pos = 0u;
    uint32_t i;

    db_init_if_needed();
    if (node_id >= REG16_MAX_NODES || !g_nodes[node_id].used || !out || out_cap == 0u) {
        return REG16_NO_NODE;
    }
    if (node_id == 0u) {
        out[0] = 0u;
        return 0u;
    }
    while (cur != 0u && cur != REG16_NO_NODE && depth < REG16_MAX_NODES) {
        g_path_stack[depth++] = cur;
        cur = g_nodes[cur].parent;
    }
    for (i = depth; i > 0u; --i) {
        uint32_t id = g_path_stack[i - 1u];
        uint32_t nlen = str_len_bounded(g_nodes[id].name, REG16_NODE_NAME_CAP);
        uint32_t j;
        if (pos > 0u) {
            if (pos + 1u >= out_cap) {
                return REG16_NO_NODE;
            }
            out[pos++] = '\\';
        }
        if (pos + nlen >= out_cap) {
            return REG16_NO_NODE;
        }
        for (j = 0u; j < nlen; ++j) {
            out[pos++] = g_nodes[id].name[j];
        }
    }
    out[pos] = 0u;
    return pos;
}

/* ---- .REG header and line parser (merge.c, messages/usa/regedit.rc) ---- */

/* Returns 1 for v1 "REGEDIT", 4 for v4 "REGEDIT4", 0 for bad format. */
WASM_EXPORT uint32_t reg16_detect_header(const uint8_t *buf, uint32_t len)
{
    uint32_t i = 0u;
    uint32_t version = 1u;
    if (!buf || len < 7u) {
        return 0u;
    }
    /* merge.c:197 skips leading spaces */
    while (i < len && buf[i] == ' ') {
        ++i;
    }
    if (i + 7u > len) {
        return 0u;
    }
    if (!mem_eq_lit(buf + i, len - i, "REGEDIT", 7u)) {
        return 0u;
    }
    i += 7u;
    /* merge.c:202 checks for "REGEDIT4" */
    if (i < len && buf[i] == '4') {
        version = 4u;
        ++i;
    }
    while (i < len && buf[i] == ' ') {
        ++i;
    }
    if (i < len && buf[i] != '\r' && buf[i] != '\n' && buf[i] != 0u) {
        return 0u;
    }
    return version;
}

WASM_EXPORT uint32_t reg16_line_is_skip(const uint8_t *line, uint32_t len)
{
    uint32_t i = 0u;
    if (!line) {
        return 1u;
    }
    while (i < len && is_space_or_tab(line[i])) {
        ++i;
    }
    if (i >= len || line[i] == '\r' || line[i] == '\n' || line[i] == 0u) {
        return 1u;
    }
    if (line[i] == ';' || line[i] == '#') {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t reg16_line_has_continuation(const uint8_t *line, uint32_t len)
{
    uint32_t end = len;
    if (!line || len == 0u) {
        return 0u;
    }
    while (end > 0u) {
        uint8_t c = line[end - 1u];
        if (c == '\r' || c == '\n' || c == ' ' || c == '\t' || c == 0u) {
            --end;
        } else {
            break;
        }
    }
    if (end == 0u) {
        return 0u;
    }
    return (line[end - 1u] == '\\') ? 1u : 0u;
}

/*
 * Parses a single .REG v1 line matching merge.c:
 *   HKEY_CLASSES_ROOT\<path> = <value>
 *   \.classes\<path> = <value>
 * Returns REG16_PARSE_OK / SKIP / BAD_FORMAT / BUF_SMALL.
 */
WASM_EXPORT uint32_t reg16_parse_line(
    const uint8_t *line, uint32_t len,
    uint8_t *key_out, uint32_t key_cap,
    uint8_t *val_out, uint32_t val_cap)
{
    uint32_t i = 0u;
    uint32_t end = len;
    uint32_t key_start = 0u;
    uint32_t key_end = 0u;
    uint32_t val_start = 0u;
    uint32_t val_len = 0u;
    uint32_t eq_pos = REG16_NO_NODE;
    uint32_t matched = 0u;

    if (!key_out || !val_out || key_cap == 0u || val_cap == 0u) {
        return REG16_PARSE_BUF_SMALL;
    }
    key_out[0] = 0u;
    val_out[0] = 0u;

    if (reg16_line_is_skip(line, len)) {
        return REG16_PARSE_SKIP;
    }
    while (end > 0u && (line[end - 1u] == '\r' || line[end - 1u] == '\n' || line[end - 1u] == 0u)) {
        --end;
    }
    while (i < end && is_space_or_tab(line[i])) {
        ++i;
    }

    if (mem_eq_lit(line + i, end - i, "HKEY_CLASSES_ROOT\\", 18u)) {
        key_start = i + 18u;
        matched = 1u;
    } else if (mem_eq_lit(line + i, end - i, "\\.classes\\", 10u)) {
        key_start = i + 10u;
        matched = 1u;
    }
    if (!matched) {
        return REG16_PARSE_BAD_FORMAT;
    }

    /* merge.c:127-140: split on space before '=' or direct '=' */
    for (i = key_start; i < end; ++i) {
        if (line[i] == '=') {
            eq_pos = i;
            break;
        }
    }
    if (eq_pos == REG16_NO_NODE) {
        return REG16_PARSE_BAD_FORMAT;
    }

    key_end = eq_pos;
    while (key_end > key_start && is_space_or_tab(line[key_end - 1u])) {
        --key_end;
    }
    if (key_end == key_start || !reg16_validate_path(line + key_start, key_end - key_start)) {
        return REG16_PARSE_BAD_FORMAT;
    }

    val_start = eq_pos + 1u;
    if (val_start < end && line[val_start] == ' ') {
        ++val_start;
    }
    val_len = (val_start < end) ? (end - val_start) : 0u;

    if ((key_end - key_start) >= key_cap || val_len >= val_cap) {
        return REG16_PARSE_BUF_SMALL;
    }
    byte_copy(key_out, key_cap, line + key_start, key_end - key_start);
    if (val_len > 0u) {
        byte_copy(val_out, val_cap, line + val_start, val_len);
    } else {
        val_out[0] = 0u;
    }
    return REG16_PARSE_OK;
}

/*
 * Parses an entire REGEDIT v1 buffer into the in-memory reg.dat node table.
 * Handles blank/comment skipping and trailing backslash continuation.
 * Returns count of merged entries, or REG16_NO_NODE (0xFFFFFFFF) on error.
 */
WASM_EXPORT uint32_t reg16_parse_reg_file(const uint8_t *buf, uint32_t len)
{
    uint32_t pos = 0u;
    uint32_t merged = 0u;
    uint32_t cont_len = 0u;
    uint32_t first_line = 1u;
    uint32_t version;

    if (!buf || len == 0u) {
        return REG16_NO_NODE;
    }
    version = reg16_detect_header(buf, len);
    if (version != 1u) {
        return REG16_NO_NODE;
    }

    db_init_if_needed();

    while (pos < len) {
        uint32_t line_start = pos;
        uint32_t line_end;
        uint32_t line_len;
        uint32_t status;

        while (pos < len && buf[pos] != '\r' && buf[pos] != '\n' && buf[pos] != 0u) {
            ++pos;
        }
        line_end = pos;
        if (pos < len) {
            if (buf[pos] == '\r' && pos + 1u < len && buf[pos + 1u] == '\n') {
                pos += 2u;
            } else {
                ++pos;
            }
        }
        line_len = line_end - line_start;

        if (first_line) {
            first_line = 0u;
            continue;
        }

        if (cont_len == 0u && reg16_line_is_skip(buf + line_start, line_len)) {
            continue;
        }

        if (reg16_line_has_continuation(buf + line_start, line_len)) {
            uint32_t keep = line_len;
            uint32_t k;
            while (keep > 0u && is_space_or_tab(buf[line_start + keep - 1u])) {
                --keep;
            }
            if (keep > 0u && buf[line_start + keep - 1u] == '\\') {
                --keep;
            }
            if (cont_len + keep >= sizeof(g_line_buf)) {
                return REG16_NO_NODE;
            }
            for (k = 0u; k < keep; ++k) {
                g_line_buf[cont_len++] = buf[line_start + k];
            }
            continue;
        }

        if (cont_len > 0u) {
            uint32_t k;
            if (cont_len + line_len >= sizeof(g_line_buf)) {
                return REG16_NO_NODE;
            }
            for (k = 0u; k < line_len; ++k) {
                g_line_buf[cont_len++] = buf[line_start + k];
            }
            g_line_buf[cont_len] = 0u;
            status = reg16_parse_line(
                g_line_buf, cont_len,
                g_parse_key, sizeof(g_parse_key),
                g_parse_val, sizeof(g_parse_val));
            cont_len = 0u;
        } else {
            status = reg16_parse_line(
                buf + line_start, line_len,
                g_parse_key, sizeof(g_parse_key),
                g_parse_val, sizeof(g_parse_val));
        }

        if (status == REG16_PARSE_SKIP) {
            continue;
        }
        if (status != REG16_PARSE_OK) {
            return REG16_NO_NODE;
        }
        if (reg16_db_set_value(
                g_parse_key, str_len_bounded(g_parse_key, sizeof(g_parse_key)),
                g_parse_val, str_len_bounded(g_parse_val, sizeof(g_parse_val))) != REG16_ERROR_SUCCESS) {
            return REG16_NO_NODE;
        }
        ++merged;
    }

    if (cont_len > 0u) {
        return REG16_NO_NODE;
    }
    return merged;
}

/* ---- DDE command and association string validator (dbase.c, utils1.c) ---- */

WASM_EXPORT uint32_t reg16_validate_assoc_cmd(const uint8_t *cmd, uint32_t len)
{
    uint32_t i;
    uint32_t flags = REG16_ASSOC_OK;
    uint32_t has_non_space = 0u;
    uint32_t in_quote = 0u;
    int32_t bracket_depth = 0;

    if (!cmd || len == 0u) {
        return REG16_ASSOC_EMPTY;
    }
    for (i = 0u; i < len; ++i) {
        uint8_t c = cmd[i];
        if (!is_space_or_tab(c) && c != 0u) {
            has_non_space = 1u;
        }
        if (c == '"') {
            in_quote = in_quote ? 0u : 1u;
        } else if (!in_quote) {
            if (c == '[') {
                ++bracket_depth;
            } else if (c == ']') {
                --bracket_depth;
                if (bracket_depth < 0) {
                    flags |= REG16_ASSOC_BAD_BRACKETS;
                    bracket_depth = 0;
                }
            }
        }
        if (c == '%') {
            if (i + 1u >= len) {
                flags |= REG16_ASSOC_BAD_PERCENT;
            } else {
                uint8_t next = cmd[i + 1u];
                if (next == '%' || next == '1' || next == 'L' || next == 'l' || next == '*') {
                    ++i;
                } else {
                    flags |= REG16_ASSOC_BAD_PERCENT;
                }
            }
        }
    }
    if (!has_non_space) {
        flags |= REG16_ASSOC_EMPTY;
    }
    if (in_quote) {
        flags |= REG16_ASSOC_BAD_QUOTES;
    }
    if (bracket_depth != 0) {
        flags |= REG16_ASSOC_BAD_BRACKETS;
    }
    return flags;
}

WASM_EXPORT uint32_t reg16_has_percent1(const uint8_t *cmd, uint32_t len)
{
    uint32_t i;
    if (!cmd || len < 2u) {
        return 0u;
    }
    for (i = 0u; i + 1u < len; ++i) {
        if (cmd[i] == '%') {
            if (cmd[i + 1u] == '%') {
                ++i;
            } else if (cmd[i + 1u] == '1') {
                return 1u;
            }
        }
    }
    return 0u;
}

/* Exact port of GetAppName() from utils1.c:10-56 */
WASM_EXPORT uint32_t reg16_extract_app_name(
    const uint8_t *cmd, uint32_t len,
    uint8_t *out, uint32_t out_cap)
{
    uint32_t i = 0u;
    uint32_t last;
    uint32_t dot;
    uint32_t end;
    uint32_t n;
    uint32_t j;

    if (!cmd || !out || out_cap == 0u) {
        return 0u;
    }
    out[0] = 0u;
    while (i < len && cmd[i] == ' ') {
        ++i;
    }
    if (i < len && cmd[i] == '"') {
        ++i;
    }
    last = i;
    dot = i;
    for (; i < len; ++i) {
        uint8_t c = cmd[i];
        if (c == ':' || c == '\\') {
            last = i + 1u;
        } else if (c == '.') {
            dot = i;
        } else if (c == 0u || c == ' ' || c == '/' || c == '"') {
            break;
        }
    }
    end = (dot > last) ? dot : i;
    if (end > last && (end - last) > 8u) {
        end = last + 8u;
    }
    n = (end > last) ? (end - last) : 0u;
    if (n >= out_cap) {
        n = out_cap - 1u;
    }
    for (j = 0u; j < n; ++j) {
        out[j] = (j == 0u) ? ascii_upper(cmd[last + j]) : ascii_lower(cmd[last + j]);
    }
    out[n] = 0u;
    return n;
}

/* Matches dbase.c:32,113 szSystem ("System") comparison */
WASM_EXPORT uint32_t reg16_is_default_dde_topic(const uint8_t *topic, uint32_t len)
{
    static const uint8_t sz_system[6] = { 'S', 'y', 's', 't', 'e', 'm' };
    if (!topic) {
        return 0u;
    }
    return (mem_icmp(topic, len, sz_system, 6u) == 0) ? 1u : 0u;
}
