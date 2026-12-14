/*
 * Reference C11 decompilation of Windows XP (NT 5.1) Registry Editor (REGEDIT.EXE).
 * Binary: REGEDIT.EXE (NT 5.1 x86), window class "RegEdit_RegEdit".
 *
 * Self-contained C11 source modeling:
 *  - Authentic NT 5.1 Win32 messages, regresid.h menu/command IDs, dialog IDs,
 *    control IDs, REG_* value types, HKEY_* root hives, and Find flags
 *  - In-memory case-insensitive hierarchical registry store (5 standard hives)
 *  - Exact .reg v4 ("REGEDIT4") and v5 ("Windows Registry Editor Version 5.00")
 *    import/export serializer with UTF-16LE BOM handling, string escaping,
 *    hex(t): line wrapping/continuations, key deletion [-...], value deletion =-
 *  - REG_DWORD (Hex/Dec base conversion), REG_SZ / REG_EXPAND_SZ / REG_MULTI_SZ
 *    string editor, and RegEdit_HexEdit 8-byte-per-row binary hex/ASCII editor
 *  - Depth-first pre-order Key/Value/Data Find engine (FIND_KEYS, FIND_VALUES,
 *    FIND_DATA, FIND_EXACT) with stateful Find Next cursor
 *  - RegEdit_WndProc message dispatch, splitter/layout math, and menu state
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

/* ------------------------------------------------------------------------- */
/* PE metadata and window class constants                                    */
/* ------------------------------------------------------------------------- */

#define REGEDIT_PE_FILE_NAME         "REGEDIT.EXE"
#define REGEDIT_CLASS_MAIN           "RegEdit_RegEdit"
#define REGEDIT_CLASS_HEXEDIT        "RegEdit_HexEdit"
#define REGEDIT_CLASS_KEYTREE        "SysTreeView32"
#define REGEDIT_CLASS_VALUELIST      "SysListView32"
#define REGEDIT_CLASS_STATUSBAR      "msctls_statusbar32"
#define REGEDIT_ROOT_COMPUTER_NAME   "My Computer"
#define REGEDIT_DEFAULT_VALUE_LABEL  "(Default)"
#define REGEDIT_VALUE_NOT_SET_LABEL  "(value not set)"
#define REGEDIT_ZERO_BINARY_LABEL    "(zero-length binary value)"
#define REGEDIT_V4_HEADER            "REGEDIT4"
#define REGEDIT_V5_HEADER            "Windows Registry Editor Version 5.00"

/* ------------------------------------------------------------------------- */
/* Win32 message constants                                                   */
/* ------------------------------------------------------------------------- */

#define WM_CREATE                    0x0001u
#define WM_DESTROY                   0x0002u
#define WM_SIZE                      0x0005u
#define WM_SETFOCUS                  0x0007u
#define WM_PAINT                     0x000Fu
#define WM_CLOSE                     0x0010u
#define WM_NOTIFY                    0x004Eu
#define WM_CONTEXTMENU               0x007Bu
#define WM_KEYDOWN                   0x0100u
#define WM_CHAR                      0x0102u
#define WM_COMMAND                   0x0111u
#define WM_INITMENUPOPUP             0x0117u
#define WM_LBUTTONDOWN               0x0201u
#define WM_LBUTTONDBLCLK             0x0203u
#define WM_CUT                       0x0300u
#define WM_COPY                      0x0301u
#define WM_PASTE                     0x0302u
#define WM_CLEAR                     0x0303u
#define WM_USER                      0x0400u

/* HexEdit custom control messages */
#define HEM_SETBUFFER                (WM_USER + 1u)
#define HEM_GETBUFFER                (WM_USER + 2u)
#define HEM_SETREADONLY              (WM_USER + 3u)

/* ------------------------------------------------------------------------- */
/* Win32 virtual key constants                                               */
/* ------------------------------------------------------------------------- */

#define VK_BACK                      0x08u
#define VK_TAB                       0x09u
#define VK_RETURN                    0x0Du
#define VK_ESCAPE                    0x1Bu
#define VK_PRIOR                     0x21u
#define VK_NEXT                      0x22u
#define VK_END                       0x23u
#define VK_HOME                      0x24u
#define VK_LEFT                      0x25u
#define VK_UP                        0x26u
#define VK_RIGHT                     0x27u
#define VK_DOWN                      0x28u
#define VK_INSERT                    0x2Du
#define VK_DELETE                    0x2Eu
#define VK_F1                        0x70u
#define VK_F2                        0x71u
#define VK_F3                        0x72u
#define VK_F5                        0x74u
#define VK_F6                        0x75u
#define VK_F10                       0x79u

/* ------------------------------------------------------------------------- */
/* Authentic NT 5.1 REGEDIT.EXE resource and command IDs (regresid.h)        */
/* ------------------------------------------------------------------------- */

/* Menu resource IDs */
#define IDM_REGEDIT                  103u
#define IDM_KEY_CONTEXT              104u
#define IDM_VALUE_CONTEXT            105u

/* Popup menu IDs */
#define IDMP_REGISTRY                0x0200u
#define IDMP_EDIT                    0x0201u
#define IDMP_VIEW                    0x0202u
#define IDMP_HELP                    0x0203u
#define IDMP_NEW                     0x0204u
#define IDMP_FAVORITES               0x0205u

/* Main menu command IDs */
#define ID_CYCLEFOCUS                0x0280u
#define ID_REFRESH                   0x0288u
#define ID_CONNECT                   0x0291u
#define ID_IMPORTREGFILE             0x0292u
#define ID_EXPORTREGFILE             0x0293u
#define ID_PRINT                     0x0294u
#define ID_EXIT                      0x0295u
#define ID_FIND                      0x0296u
#define ID_NEWKEY                    0x0297u
#define ID_NEWSTRINGVALUE            0x0298u
#define ID_NEWBINARYVALUE            0x0299u
#define ID_ABOUT                     0x029Bu
#define ID_STATUSBAR                 0x029Cu
#define ID_SPLIT                     0x029Eu
#define ID_FINDNEXT                  0x029Fu
#define ID_HELPTOPICS                0x02A0u
#define ID_NETSEPARATOR              0x02A1u
#define ID_NEWDWORDVALUE             0x02A2u
#define ID_COPYKEYNAME               0x02A3u
#define ID_NEWMULTSZVALUE            0x02A4u
#define ID_NEWEXPSZVALUE             0x02A5u
#define ID_PERMISSIONS               0x02A6u
#define ID_DISPLAYBINARY             0x02A7u
#define ID_LOADHIVE                  0x02A8u
#define ID_UNLOADHIVE                0x02A9u

/* Context and dual menu command IDs */
#define ID_DISCONNECT                0x0300u
#define ID_CONTEXTMENU               0x0380u
#define ID_MODIFY                    0x0390u
#define ID_DELETE                    0x0391u
#define ID_RENAME                    0x0392u
#define ID_TOGGLE                    0x0393u
#define ID_MODIFYBINARY              0x0395u
#define ID_REMOVEFAVORITE            0x0500u
#define ID_ADDTOFAVORITES            0x0501u

/* Child window control IDs */
#define IDC_KEYTREE                  1u
#define IDC_VALUELIST                2u
#define IDC_STATUSBAR                3u

/* Dialog resource IDs (regresid.h) */
#define IDD_EDITSTRINGVALUE          102u
#define IDD_EDITBINARYVALUE          103u
#define IDD_EDITDWORDVALUE           111u
#define IDD_EDITMULTISTRINGVALUE     112u
#define IDD_REGFIND                  109u
#define IDD_REGFINDABORT             110u
#define IDD_ADDFAVORITE              121u
#define IDD_REMFAVORITE              122u

/* Dialog control IDs */
#define IDC_VALUENAME                1000u
#define IDC_VALUEDATA                1001u
#define IDC_HEXADECIMAL              1002u
#define IDC_DECIMAL                  1003u
#define IDC_FINDWHAT                 1004u
#define IDC_FORKEYS                  1005u
#define IDC_FORVALUES                1006u
#define IDC_FORDATA                  1007u
#define IDC_EXACTMATCH               1008u
#define IDC_FAVORITENAME             1009u

/* ------------------------------------------------------------------------- */
/* Win32 Registry constants (winnt.h / winreg.h)                             */
/* ------------------------------------------------------------------------- */

#define REG_NONE                     0u
#define REG_SZ                       1u
#define REG_EXPAND_SZ                2u
#define REG_BINARY                   3u
#define REG_DWORD                    4u
#define REG_DWORD_BIG_ENDIAN         5u
#define REG_LINK                     6u
#define REG_MULTI_SZ                 7u
#define REG_RESOURCE_LIST            8u
#define REG_FULL_RESOURCE_DESCRIPTOR 9u
#define REG_RESOURCE_REQUIREMENTS_LIST 10u
#define REG_QWORD                    11u

#define HKEY_CLASSES_ROOT_ID         0x80000000u
#define HKEY_CURRENT_USER_ID         0x80000001u
#define HKEY_LOCAL_MACHINE_ID        0x80000002u
#define HKEY_USERS_ID                0x80000003u
#define HKEY_PERFORMANCE_DATA_ID     0x80000004u
#define HKEY_CURRENT_CONFIG_ID       0x80000005u
#define HKEY_DYN_DATA_ID             0x80000006u

/* Find dialog flags */
#define FIND_KEYS                    0x0001u
#define FIND_VALUES                  0x0002u
#define FIND_DATA                    0x0004u
#define FIND_EXACT                   0x0008u

/* Export file format versions */
#define REG_FORMAT_V4                4u
#define REG_FORMAT_V5                5u

/* DWORD editor bases */
#define DWORD_BASE_DEC               10u
#define DWORD_BASE_HEX               16u

/* Focus panes */
#define REGEDIT_PANE_KEYTREE         0u
#define REGEDIT_PANE_VALUELIST       1u

/* Layout metrics (pixels) */
#define REGEDIT_SPLITTER_WIDTH       4
#define REGEDIT_STATUSBAR_HEIGHT     20
#define REGEDIT_DEFAULT_SPLITTER_X   220
#define REGEDIT_MIN_PANE_WIDTH       40

/* HexEdit metrics (authentic NT 5.1: 8 bytes per row) */
#define HEXEDIT_BYTES_PER_ROW        8u

/* Menu enable/check bitflags returned by WM_INITMENUPOPUP */
#define MF_FLAG_MODIFY               0x0001u
#define MF_FLAG_MODIFY_BINARY        0x0002u
#define MF_FLAG_DELETE               0x0004u
#define MF_FLAG_RENAME               0x0008u
#define MF_FLAG_COPYKEYNAME          0x0010u
#define MF_FLAG_NEW_KEY              0x0020u
#define MF_FLAG_NEW_VALUE            0x0040u
#define MF_FLAG_FINDNEXT             0x0080u
#define MF_FLAG_STATUSBAR_CHECKED    0x0100u

/* Import result codes */
#define REG_IMPORT_OK                0
#define REG_IMPORT_ERR_HEADER        -1
#define REG_IMPORT_ERR_SYNTAX        -2
#define REG_IMPORT_ERR_CAPACITY      -3

/* Fixed capacities for self-contained C11 implementation */
#define REG_MAX_KEYS                 64u
#define REG_MAX_VALUES_PER_KEY       32u
#define REG_MAX_NAME_LEN             128u
#define REG_MAX_PATH_LEN             512u
#define REG_MAX_VALUE_DATA           512u
#define REG_MAX_FAVORITES            16u
#define REG_MAX_HEX_DATA             512u
#define REG_EXPORT_LINE_WRAP         77u

/* ------------------------------------------------------------------------- */
/* Core data structures                                                      */
/* ------------------------------------------------------------------------- */

typedef struct {
    char name[REG_MAX_NAME_LEN];
    uint32_t value_type;
    uint8_t data[REG_MAX_VALUE_DATA];
    uint32_t data_len;
    bool active;
} RegValue;

typedef struct {
    int32_t parent_idx;
    char name[REG_MAX_NAME_LEN];
    RegValue values[REG_MAX_VALUES_PER_KEY];
    uint32_t value_count;
    bool is_root_hive;
    bool active;
} RegKey;

typedef struct {
    RegKey keys[REG_MAX_KEYS];
    uint32_t key_count;
} RegStore;

typedef struct {
    int32_t status;
    uint32_t format_version;
    uint32_t keys_created;
    uint32_t keys_deleted;
    uint32_t values_set;
    uint32_t values_deleted;
    uint32_t error_line;
} RegImportResult;

typedef struct {
    char value_name[REG_MAX_NAME_LEN];
    uint32_t value;
    uint32_t base;
    char text[32];
} RegDwordEditState;

typedef struct {
    char value_name[REG_MAX_NAME_LEN];
    uint32_t value_type;
    char text[REG_MAX_VALUE_DATA];
    bool stripped_empty_lines;
} RegStringEditState;

typedef struct {
    char value_name[REG_MAX_NAME_LEN];
    uint8_t data[REG_MAX_HEX_DATA];
    uint32_t data_len;
    uint32_t caret_idx;
    uint32_t sel_start;
    uint32_t sel_end;
    uint32_t scroll_line;
    bool on_ascii_pane;
    bool high_nibble;
    bool read_only;
} RegHexEditState;

typedef struct {
    char pattern[REG_MAX_NAME_LEN];
    uint32_t flags;
    int32_t cursor_key_idx;
    int32_t cursor_value_idx;
    bool started;
    bool finished;
} RegFindState;

typedef struct {
    bool found;
    int32_t key_idx;
    int32_t value_idx;
    uint32_t match_kind;
} RegFindMatch;

typedef struct {
    char name[REG_MAX_NAME_LEN];
    char key_path[REG_MAX_PATH_LEN];
    bool active;
} RegFavorite;

typedef struct {
    int32_t left;
    int32_t top;
    int32_t right;
    int32_t bottom;
} RegRect;

typedef struct {
    RegStore store;
    int32_t selected_key_idx;
    int32_t selected_value_idx;
    uint32_t focus_pane;
    bool status_bar_visible;
    int32_t splitter_x;
    int32_t client_width;
    int32_t client_height;
    RegRect key_tree_rect;
    RegRect splitter_rect;
    RegRect value_list_rect;
    RegRect status_bar_rect;
    char copied_key_name[REG_MAX_PATH_LEN];
    RegFavorite favorites[REG_MAX_FAVORITES];
    uint32_t favorite_count;
    RegFindState find;
    RegDwordEditState dword_editor;
    RegStringEditState string_editor;
    RegHexEditState hex_editor;
    uint32_t refresh_count;
    uint32_t menu_flags;
    bool exit_requested;
} RegEditAppState;

/* ------------------------------------------------------------------------- */
/* ASCII and string helpers                                                  */
/* ------------------------------------------------------------------------- */

static char reg_ascii_lower(char c) {
    if (c >= 'A' && c <= 'Z') {
        return (char)(c + ('a' - 'A'));
    }
    return c;
}

static bool reg_str_eq_ci(const char *a, const char *b) {
    size_t i = 0;
    while (a[i] != '\0' && b[i] != '\0') {
        if (reg_ascii_lower(a[i]) != reg_ascii_lower(b[i])) {
            return false;
        }
        i++;
    }
    return a[i] == '\0' && b[i] == '\0';
}

static bool reg_str_contains_ci(const char *haystack, const char *needle) {
    size_t hlen = strlen(haystack);
    size_t nlen = strlen(needle);
    if (nlen == 0) {
        return true;
    }
    if (nlen > hlen) {
        return false;
    }
    for (size_t i = 0; i <= hlen - nlen; i++) {
        bool match = true;
        for (size_t j = 0; j < nlen; j++) {
            if (reg_ascii_lower(haystack[i + j]) != reg_ascii_lower(needle[j])) {
                match = false;
                break;
            }
        }
        if (match) {
            return true;
        }
    }
    return false;
}

static void reg_str_copy(char *dst, size_t dst_cap, const char *src) {
    if (dst_cap == 0) {
        return;
    }
    size_t len = strlen(src);
    if (len >= dst_cap) {
        len = dst_cap - 1u;
    }
    memcpy(dst, src, len);
    dst[len] = '\0';
}

static int32_t reg_hex_nibble(char c) {
    if (c >= '0' && c <= '9') {
        return (int32_t)(c - '0');
    }
    if (c >= 'a' && c <= 'f') {
        return (int32_t)(c - 'a' + 10);
    }
    if (c >= 'A' && c <= 'F') {
        return (int32_t)(c - 'A' + 10);
    }
    return -1;
}

/* ------------------------------------------------------------------------- */
/* UTF-16LE / ANSI / DWORD encoding helpers                                  */
/* ------------------------------------------------------------------------- */

static uint32_t reg_encode_sz_utf16le(const char *text, uint8_t *out, uint32_t cap) {
    uint32_t pos = 0;
    size_t len = strlen(text);
    for (size_t i = 0; i < len && pos + 4u <= cap; i++) {
        out[pos++] = (uint8_t)(unsigned char)text[i];
        out[pos++] = 0x00u;
    }
    if (pos + 2u <= cap) {
        out[pos++] = 0x00u;
        out[pos++] = 0x00u;
    }
    return pos;
}

static uint32_t reg_decode_sz_utf16le(const uint8_t *data, uint32_t data_len, char *out, uint32_t cap) {
    if (cap == 0) {
        return 0;
    }
    uint32_t out_pos = 0;
    for (uint32_t i = 0; i + 1u < data_len && out_pos + 1u < cap; i += 2u) {
        uint16_t code_unit = (uint16_t)data[i] | ((uint16_t)data[i + 1u] << 8u);
        if (code_unit == 0u) {
            break;
        }
        out[out_pos++] = (code_unit <= 0x7Fu) ? (char)code_unit : '?';
    }
    out[out_pos] = '\0';
    return out_pos;
}

/* Encode CRLF-separated text into REG_MULTI_SZ UTF-16LE with double-NUL terminator.
 * Empty lines are stripped, matching NT 5.1 EditMultiStringValueDlgProc. */
static uint32_t reg_encode_multisz_utf16le(
    const char *text,
    uint8_t *out,
    uint32_t cap,
    bool *stripped_empty_out
) {
    uint32_t pos = 0;
    bool stripped = false;
    const char *p = text;
    while (*p != '\0') {
        const char *line_start = p;
        while (*p != '\0' && *p != '\r' && *p != '\n') {
            p++;
        }
        size_t line_len = (size_t)(p - line_start);
        if (*p == '\r' && p[1] == '\n') {
            p += 2;
        } else if (*p == '\r' || *p == '\n') {
            p += 1;
        }
        if (line_len == 0) {
            stripped = true;
            continue;
        }
        for (size_t i = 0; i < line_len && pos + 4u <= cap; i++) {
            out[pos++] = (uint8_t)(unsigned char)line_start[i];
            out[pos++] = 0x00u;
        }
        if (pos + 4u <= cap) {
            out[pos++] = 0x00u;
            out[pos++] = 0x00u;
        }
    }
    if (pos + 2u <= cap) {
        out[pos++] = 0x00u;
        out[pos++] = 0x00u;
    }
    if (stripped_empty_out != NULL) {
        *stripped_empty_out = stripped;
    }
    return pos;
}

static uint32_t reg_decode_multisz_utf16le(
    const uint8_t *data,
    uint32_t data_len,
    char *out,
    uint32_t cap,
    const char *sep
) {
    if (cap == 0) {
        return 0;
    }
    uint32_t out_pos = 0;
    size_t sep_len = strlen(sep);
    bool first = true;
    uint32_t i = 0;
    while (i + 1u < data_len) {
        uint16_t ch = (uint16_t)data[i] | ((uint16_t)data[i + 1u] << 8u);
        if (ch == 0u) {
            break;
        }
        if (!first) {
            for (size_t s = 0; s < sep_len && out_pos + 1u < cap; s++) {
                out[out_pos++] = sep[s];
            }
        }
        first = false;
        while (i + 1u < data_len) {
            ch = (uint16_t)data[i] | ((uint16_t)data[i + 1u] << 8u);
            i += 2u;
            if (ch == 0u) {
                break;
            }
            if (out_pos + 1u < cap) {
                out[out_pos++] = (ch <= 0x7Fu) ? (char)ch : '?';
            }
        }
    }
    out[out_pos] = '\0';
    return out_pos;
}

static uint32_t reg_read_u32_le(const uint8_t *data, uint32_t data_len) {
    if (data_len < 4u) {
        return 0u;
    }
    return (uint32_t)data[0]
        | ((uint32_t)data[1] << 8u)
        | ((uint32_t)data[2] << 16u)
        | ((uint32_t)data[3] << 24u);
}

static void reg_write_u32_le(uint32_t value, uint8_t out[4]) {
    out[0] = (uint8_t)(value & 0xFFu);
    out[1] = (uint8_t)((value >> 8u) & 0xFFu);
    out[2] = (uint8_t)((value >> 16u) & 0xFFu);
    out[3] = (uint8_t)((value >> 24u) & 0xFFu);
}

static uint32_t reg_ansi_to_utf16le_bytes(const uint8_t *src, uint32_t src_len, uint8_t *dst, uint32_t dst_cap) {
    uint32_t pos = 0;
    for (uint32_t i = 0; i < src_len && pos + 2u <= dst_cap; i++) {
        dst[pos++] = src[i];
        dst[pos++] = 0x00u;
    }
    return pos;
}

static uint32_t reg_utf16le_to_ansi_bytes(const uint8_t *src, uint32_t src_len, uint8_t *dst, uint32_t dst_cap) {
    uint32_t pos = 0;
    for (uint32_t i = 0; i + 1u < src_len && pos < dst_cap; i += 2u) {
        uint16_t ch = (uint16_t)src[i] | ((uint16_t)src[i + 1u] << 8u);
        dst[pos++] = (ch <= 0xFFu) ? (uint8_t)ch : (uint8_t)'?';
    }
    return pos;
}

/* ------------------------------------------------------------------------- */
/* Registry Store (5 standard NT 5.1 root hives)                             */
/* ------------------------------------------------------------------------- */

static const char *const REG_ROOT_HIVE_NAMES[5] = {
    "HKEY_CLASSES_ROOT",
    "HKEY_CURRENT_USER",
    "HKEY_LOCAL_MACHINE",
    "HKEY_USERS",
    "HKEY_CURRENT_CONFIG"
};

void reg_store_init(RegStore *store) {
    memset(store, 0, sizeof(*store));
    for (uint32_t i = 0; i < 5u; i++) {
        RegKey *k = &store->keys[i];
        k->parent_idx = -1;
        reg_str_copy(k->name, sizeof(k->name), REG_ROOT_HIVE_NAMES[i]);
        k->value_count = 0;
        k->is_root_hive = true;
        k->active = true;
    }
    store->key_count = 5u;
}

int32_t reg_store_find_child(const RegStore *store, int32_t parent_idx, const char *name) {
    for (uint32_t i = 0; i < store->key_count; i++) {
        const RegKey *k = &store->keys[i];
        if (k->active && k->parent_idx == parent_idx && reg_str_eq_ci(k->name, name)) {
            return (int32_t)i;
        }
    }
    return -1;
}

int32_t reg_store_find_key(const RegStore *store, const char *full_path) {
    if (full_path == NULL || full_path[0] == '\0') {
        return -1;
    }
    const char *p = full_path;
    /* Strip optional "My Computer\" prefix. */
    if (strncmp(p, "My Computer\\", 12) == 0) {
        p += 12;
    }
    int32_t cur = -1;
    while (*p != '\0') {
        while (*p == '\\') {
            p++;
        }
        if (*p == '\0') {
            break;
        }
        char seg[REG_MAX_NAME_LEN];
        size_t slen = 0;
        while (*p != '\0' && *p != '\\') {
            if (slen + 1u < sizeof(seg)) {
                seg[slen++] = *p;
            }
            p++;
        }
        seg[slen] = '\0';
        int32_t next = reg_store_find_child(store, cur, seg);
        if (next < 0) {
            return -1;
        }
        cur = next;
    }
    return cur;
}

int32_t reg_store_open_or_create_key(RegStore *store, const char *full_path, bool *created_any) {
    if (created_any != NULL) {
        *created_any = false;
    }
    if (full_path == NULL || full_path[0] == '\0') {
        return -1;
    }
    const char *p = full_path;
    if (strncmp(p, "My Computer\\", 12) == 0) {
        p += 12;
    }
    int32_t cur = -1;
    bool first_seg = true;
    while (*p != '\0') {
        while (*p == '\\') {
            p++;
        }
        if (*p == '\0') {
            break;
        }
        char seg[REG_MAX_NAME_LEN];
        size_t slen = 0;
        while (*p != '\0' && *p != '\\') {
            if (slen + 1u < sizeof(seg)) {
                seg[slen++] = *p;
            }
            p++;
        }
        seg[slen] = '\0';
        int32_t next = reg_store_find_child(store, cur, seg);
        if (next < 0) {
            /* Root hive must already exist. */
            if (first_seg) {
                return -1;
            }
            int32_t free_idx = -1;
            for (uint32_t i = 0; i < store->key_count; i++) {
                if (!store->keys[i].active) {
                    free_idx = (int32_t)i;
                    break;
                }
            }
            if (free_idx < 0) {
                if (store->key_count >= REG_MAX_KEYS) {
                    return -1;
                }
                free_idx = (int32_t)store->key_count++;
            }
            RegKey *nk = &store->keys[free_idx];
            memset(nk, 0, sizeof(*nk));
            nk->parent_idx = cur;
            reg_str_copy(nk->name, sizeof(nk->name), seg);
            nk->is_root_hive = false;
            nk->active = true;
            next = free_idx;
            if (created_any != NULL) {
                *created_any = true;
            }
        }
        cur = next;
        first_seg = false;
    }
    return cur;
}

static void reg_store_deactivate_subtree(RegStore *store, int32_t key_idx) {
    if (key_idx < 0 || (uint32_t)key_idx >= store->key_count) {
        return;
    }
    for (uint32_t i = 0; i < store->key_count; i++) {
        if (store->keys[i].active && store->keys[i].parent_idx == key_idx) {
            reg_store_deactivate_subtree(store, (int32_t)i);
        }
    }
    store->keys[key_idx].active = false;
    store->keys[key_idx].value_count = 0;
}

bool reg_store_delete_key(RegStore *store, int32_t key_idx) {
    if (key_idx < 0 || (uint32_t)key_idx >= store->key_count) {
        return false;
    }
    if (!store->keys[key_idx].active || store->keys[key_idx].is_root_hive) {
        return false;
    }
    reg_store_deactivate_subtree(store, key_idx);
    return true;
}

bool reg_store_rename_key(RegStore *store, int32_t key_idx, const char *new_name) {
    if (key_idx < 0 || (uint32_t)key_idx >= store->key_count) {
        return false;
    }
    RegKey *k = &store->keys[key_idx];
    if (!k->active || k->is_root_hive || new_name == NULL || new_name[0] == '\0') {
        return false;
    }
    if (strchr(new_name, '\\') != NULL) {
        return false;
    }
    int32_t existing = reg_store_find_child(store, k->parent_idx, new_name);
    if (existing >= 0 && existing != key_idx) {
        return false;
    }
    reg_str_copy(k->name, sizeof(k->name), new_name);
    return true;
}

uint32_t reg_store_build_full_path(const RegStore *store, int32_t key_idx, char *out, uint32_t cap) {
    if (cap == 0) {
        return 0;
    }
    out[0] = '\0';
    if (key_idx < 0 || (uint32_t)key_idx >= store->key_count || !store->keys[key_idx].active) {
        return 0;
    }
    int32_t chain[REG_MAX_KEYS];
    uint32_t depth = 0;
    int32_t cur = key_idx;
    while (cur >= 0 && depth < REG_MAX_KEYS) {
        chain[depth++] = cur;
        cur = store->keys[cur].parent_idx;
    }
    uint32_t pos = 0;
    for (uint32_t i = depth; i > 0; i--) {
        const char *seg = store->keys[chain[i - 1u]].name;
        if (pos > 0 && pos + 1u < cap) {
            out[pos++] = '\\';
        }
        size_t slen = strlen(seg);
        for (size_t c = 0; c < slen && pos + 1u < cap; c++) {
            out[pos++] = seg[c];
        }
    }
    out[pos] = '\0';
    return pos;
}

int32_t reg_store_find_value(const RegStore *store, int32_t key_idx, const char *value_name) {
    if (key_idx < 0 || (uint32_t)key_idx >= store->key_count || !store->keys[key_idx].active) {
        return -1;
    }
    const RegKey *k = &store->keys[key_idx];
    for (uint32_t i = 0; i < k->value_count; i++) {
        if (k->values[i].active && reg_str_eq_ci(k->values[i].name, value_name)) {
            return (int32_t)i;
        }
    }
    return -1;
}

int32_t reg_store_set_value(
    RegStore *store,
    int32_t key_idx,
    const char *value_name,
    uint32_t value_type,
    const uint8_t *data,
    uint32_t data_len
) {
    if (key_idx < 0 || (uint32_t)key_idx >= store->key_count || !store->keys[key_idx].active) {
        return -1;
    }
    if (data_len > REG_MAX_VALUE_DATA) {
        return -1;
    }
    RegKey *k = &store->keys[key_idx];
    int32_t idx = reg_store_find_value(store, key_idx, value_name);
    if (idx < 0) {
        for (uint32_t i = 0; i < k->value_count; i++) {
            if (!k->values[i].active) {
                idx = (int32_t)i;
                break;
            }
        }
        if (idx < 0) {
            if (k->value_count >= REG_MAX_VALUES_PER_KEY) {
                return -1;
            }
            idx = (int32_t)k->value_count++;
        }
    }
    RegValue *v = &k->values[idx];
    reg_str_copy(v->name, sizeof(v->name), value_name);
    v->value_type = value_type;
    if (data_len > 0 && data != NULL) {
        memcpy(v->data, data, data_len);
    }
    v->data_len = data_len;
    v->active = true;
    return idx;
}

bool reg_store_delete_value(RegStore *store, int32_t key_idx, const char *value_name) {
    int32_t idx = reg_store_find_value(store, key_idx, value_name);
    if (idx < 0) {
        return false;
    }
    store->keys[key_idx].values[idx].active = false;
    store->keys[key_idx].values[idx].data_len = 0;
    return true;
}

bool reg_store_rename_value(RegStore *store, int32_t key_idx, int32_t value_idx, const char *new_name) {
    if (key_idx < 0 || (uint32_t)key_idx >= store->key_count || !store->keys[key_idx].active) {
        return false;
    }
    RegKey *k = &store->keys[key_idx];
    if (value_idx < 0 || (uint32_t)value_idx >= k->value_count || !k->values[value_idx].active) {
        return false;
    }
    /* Cannot rename the default value or rename to empty. */
    if (k->values[value_idx].name[0] == '\0' || new_name == NULL || new_name[0] == '\0') {
        return false;
    }
    int32_t existing = reg_store_find_value(store, key_idx, new_name);
    if (existing >= 0 && existing != value_idx) {
        return false;
    }
    reg_str_copy(k->values[value_idx].name, sizeof(k->values[value_idx].name), new_name);
    return true;
}

uint32_t reg_store_format_value_display(const RegValue *val, char *out, uint32_t cap) {
    if (cap == 0) {
        return 0;
    }
    if (val == NULL || !val->active) {
        reg_str_copy(out, cap, REGEDIT_VALUE_NOT_SET_LABEL);
        return (uint32_t)strlen(out);
    }
    if (val->value_type == REG_SZ || val->value_type == REG_EXPAND_SZ) {
        return reg_decode_sz_utf16le(val->data, val->data_len, out, cap);
    }
    if (val->value_type == REG_MULTI_SZ) {
        return reg_decode_multisz_utf16le(val->data, val->data_len, out, cap, " ");
    }
    if (val->value_type == REG_DWORD) {
        if (val->data_len < 4u) {
            reg_str_copy(out, cap, "(invalid DWORD (32-bit) value)");
            return (uint32_t)strlen(out);
        }
        uint32_t num = reg_read_u32_le(val->data, val->data_len);
        int n = snprintf(out, cap, "0x%08x (%u)", num, num);
        return (n > 0) ? (uint32_t)n : 0u;
    }
    if (val->data_len == 0) {
        reg_str_copy(out, cap, REGEDIT_ZERO_BINARY_LABEL);
        return (uint32_t)strlen(out);
    }
    uint32_t pos = 0;
    for (uint32_t i = 0; i < val->data_len && pos + 4u < cap; i++) {
        if (i > 0) {
            out[pos++] = ' ';
        }
        static const char hex_digits[] = "0123456789abcdef";
        out[pos++] = hex_digits[(val->data[i] >> 4u) & 0x0Fu];
        out[pos++] = hex_digits[val->data[i] & 0x0Fu];
    }
    out[pos] = '\0';
    return pos;
}

/* ------------------------------------------------------------------------- */
/* .reg v4 / v5 Export Serializer                                            */
/* ------------------------------------------------------------------------- */

typedef struct {
    char *buf;
    uint32_t cap;
    uint32_t len;
    uint32_t col;
} RegOutBuf;

static void reg_out_putc(RegOutBuf *ob, char c) {
    if (ob->len + 1u < ob->cap) {
        ob->buf[ob->len++] = c;
        ob->buf[ob->len] = '\0';
    }
    if (c == '\n') {
        ob->col = 0;
    } else if (c != '\r') {
        ob->col++;
    }
}

static void reg_out_puts(RegOutBuf *ob, const char *s) {
    while (*s != '\0') {
        reg_out_putc(ob, *s++);
    }
}

static void reg_out_quoted_escaped(RegOutBuf *ob, const char *s) {
    reg_out_putc(ob, '"');
    while (*s != '\0') {
        if (*s == '\\' || *s == '"') {
            reg_out_putc(ob, '\\');
        }
        reg_out_putc(ob, *s++);
    }
    reg_out_putc(ob, '"');
}

static void reg_out_hex_bytes(RegOutBuf *ob, const uint8_t *bytes, uint32_t count) {
    static const char hex_digits[] = "0123456789abcdef";
    for (uint32_t i = 0; i < count; i++) {
        if (i > 0) {
            reg_out_putc(ob, ',');
            if (ob->col >= REG_EXPORT_LINE_WRAP) {
                reg_out_puts(ob, "\\\r\n  ");
            }
        }
        reg_out_putc(ob, hex_digits[(bytes[i] >> 4u) & 0x0Fu]);
        reg_out_putc(ob, hex_digits[bytes[i] & 0x0Fu]);
    }
}

static void reg_export_key_recursive(
    const RegStore *store,
    int32_t key_idx,
    uint32_t format_version,
    RegOutBuf *ob
) {
    if (key_idx < 0 || (uint32_t)key_idx >= store->key_count || !store->keys[key_idx].active) {
        return;
    }
    char full_path[REG_MAX_PATH_LEN];
    reg_store_build_full_path(store, key_idx, full_path, sizeof(full_path));
    reg_out_putc(ob, '[');
    reg_out_puts(ob, full_path);
    reg_out_puts(ob, "]\r\n");

    const RegKey *k = &store->keys[key_idx];
    for (uint32_t i = 0; i < k->value_count; i++) {
        const RegValue *v = &k->values[i];
        if (!v->active) {
            continue;
        }
        if (v->name[0] == '\0') {
            reg_out_puts(ob, "@=");
        } else {
            reg_out_quoted_escaped(ob, v->name);
            reg_out_putc(ob, '=');
        }

        if (v->value_type == REG_SZ) {
            char decoded[REG_MAX_VALUE_DATA];
            reg_decode_sz_utf16le(v->data, v->data_len, decoded, sizeof(decoded));
            reg_out_quoted_escaped(ob, decoded);
            reg_out_puts(ob, "\r\n");
        } else if (v->value_type == REG_DWORD && v->data_len == 4u) {
            char dw_buf[24];
            uint32_t num = reg_read_u32_le(v->data, v->data_len);
            snprintf(dw_buf, sizeof(dw_buf), "dword:%08x", num);
            reg_out_puts(ob, dw_buf);
            reg_out_puts(ob, "\r\n");
        } else if (v->value_type == REG_BINARY) {
            reg_out_puts(ob, "hex:");
            reg_out_hex_bytes(ob, v->data, v->data_len);
            reg_out_puts(ob, "\r\n");
        } else {
            char prefix[24];
            snprintf(prefix, sizeof(prefix), "hex(%x):", v->value_type);
            reg_out_puts(ob, prefix);
            if (format_version == REG_FORMAT_V4
                && (v->value_type == REG_EXPAND_SZ || v->value_type == REG_MULTI_SZ)) {
                uint8_t ansi[REG_MAX_VALUE_DATA];
                uint32_t ansi_len = reg_utf16le_to_ansi_bytes(v->data, v->data_len, ansi, sizeof(ansi));
                reg_out_hex_bytes(ob, ansi, ansi_len);
            } else {
                reg_out_hex_bytes(ob, v->data, v->data_len);
            }
            reg_out_puts(ob, "\r\n");
        }
    }
    reg_out_puts(ob, "\r\n");

    for (uint32_t i = 0; i < store->key_count; i++) {
        if (store->keys[i].active && store->keys[i].parent_idx == key_idx) {
            reg_export_key_recursive(store, (int32_t)i, format_version, ob);
        }
    }
}

uint32_t regedit_export_reg(
    const RegStore *store,
    int32_t root_key_idx,
    uint32_t format_version,
    char *out_buf,
    uint32_t out_cap
) {
    if (out_cap == 0) {
        return 0;
    }
    out_buf[0] = '\0';
    RegOutBuf ob;
    ob.buf = out_buf;
    ob.cap = out_cap;
    ob.len = 0;
    ob.col = 0;

    if (format_version == REG_FORMAT_V4) {
        reg_out_puts(&ob, REGEDIT_V4_HEADER "\r\n\r\n");
    } else {
        reg_out_puts(&ob, REGEDIT_V5_HEADER "\r\n\r\n");
    }

    if (root_key_idx < 0) {
        /* Export all 5 root hives. */
        for (uint32_t i = 0; i < store->key_count; i++) {
            if (store->keys[i].active && store->keys[i].is_root_hive) {
                reg_export_key_recursive(store, (int32_t)i, format_version, &ob);
            }
        }
    } else {
        reg_export_key_recursive(store, root_key_idx, format_version, &ob);
    }
    return ob.len;
}

/* Encode ASCII/UTF-8 text as UTF-16LE with 0xFF 0xFE BOM (v5 file bytes). */
uint32_t regedit_encode_utf16le_bom(const char *text, uint8_t *out, uint32_t cap) {
    if (cap < 2u) {
        return 0;
    }
    uint32_t pos = 0;
    out[pos++] = 0xFFu;
    out[pos++] = 0xFEu;
    size_t len = strlen(text);
    for (size_t i = 0; i < len && pos + 2u <= cap; i++) {
        out[pos++] = (uint8_t)(unsigned char)text[i];
        out[pos++] = 0x00u;
    }
    return pos;
}

/* Decode raw .reg file bytes (UTF-16LE BOM, UTF-8 BOM, or ANSI) into text. */
uint32_t regedit_decode_reg_bytes(const uint8_t *raw, uint32_t raw_len, char *out, uint32_t cap) {
    if (cap == 0) {
        return 0;
    }
    uint32_t pos = 0;
    if (raw_len >= 2u && raw[0] == 0xFFu && raw[1] == 0xFEu) {
        for (uint32_t i = 2u; i + 1u < raw_len && pos + 1u < cap; i += 2u) {
            uint16_t ch = (uint16_t)raw[i] | ((uint16_t)raw[i + 1u] << 8u);
            out[pos++] = (ch <= 0x7Fu) ? (char)ch : '?';
        }
    } else {
        uint32_t start = 0;
        if (raw_len >= 3u && raw[0] == 0xEFu && raw[1] == 0xBBu && raw[2] == 0xBFu) {
            start = 3u;
        }
        for (uint32_t i = start; i < raw_len && pos + 1u < cap; i++) {
            out[pos++] = (char)raw[i];
        }
    }
    out[pos] = '\0';
    return pos;
}

/* ------------------------------------------------------------------------- */
/* .reg v4 / v5 Import Parser                                                */
/* ------------------------------------------------------------------------- */

static bool reg_parse_quoted_string(const char **pp, char *out, uint32_t cap) {
    const char *p = *pp;
    if (*p != '"') {
        return false;
    }
    p++;
    uint32_t pos = 0;
    while (*p != '\0' && *p != '"') {
        if (*p == '\\' && p[1] != '\0') {
            p++;
            char esc = *p++;
            if (pos + 1u < cap) {
                out[pos++] = esc;
            }
        } else {
            if (pos + 1u < cap) {
                out[pos++] = *p;
            }
            p++;
        }
    }
    if (*p != '"') {
        return false;
    }
    p++;
    if (cap > 0) {
        out[pos] = '\0';
    }
    *pp = p;
    return true;
}

RegImportResult regedit_import_reg_text(RegStore *store, const char *text) {
    RegImportResult res;
    memset(&res, 0, sizeof(res));
    res.status = REG_IMPORT_OK;

    const char *p = text;
    uint32_t line_no = 0;
    bool header_seen = false;
    int32_t current_key_idx = -1;

    while (*p != '\0') {
        char line[2048];
        uint32_t lpos = 0;
        line_no++;

        /* Assemble logical line, joining backslash-continued hex lines. */
        for (;;) {
            while (*p != '\0' && *p != '\r' && *p != '\n') {
                if (lpos + 1u < sizeof(line)) {
                    line[lpos++] = *p;
                }
                p++;
            }
            if (*p == '\r' && p[1] == '\n') {
                p += 2;
            } else if (*p == '\r' || *p == '\n') {
                p += 1;
            }
            while (lpos > 0 && (line[lpos - 1u] == ' ' || line[lpos - 1u] == '\t')) {
                lpos--;
            }
            if (lpos > 0 && line[lpos - 1u] == '\\') {
                lpos--;
                line_no++;
                while (*p == ' ' || *p == '\t') {
                    p++;
                }
                continue;
            }
            break;
        }
        line[lpos] = '\0';

        const char *s = line;
        while (*s == ' ' || *s == '\t') {
            s++;
        }
        if (*s == '\0' || *s == ';') {
            continue;
        }

        if (!header_seen) {
            if (strcmp(s, REGEDIT_V4_HEADER) == 0) {
                res.format_version = REG_FORMAT_V4;
                header_seen = true;
                continue;
            }
            if (strcmp(s, REGEDIT_V5_HEADER) == 0) {
                res.format_version = REG_FORMAT_V5;
                header_seen = true;
                continue;
            }
            res.status = REG_IMPORT_ERR_HEADER;
            res.error_line = line_no;
            return res;
        }

        if (*s == '[') {
            s++;
            bool delete_key = false;
            if (*s == '-') {
                delete_key = true;
                s++;
            }
            const char *close_b = strrchr(s, ']');
            if (close_b == NULL) {
                res.status = REG_IMPORT_ERR_SYNTAX;
                res.error_line = line_no;
                return res;
            }
            char key_path[REG_MAX_PATH_LEN];
            size_t klen = (size_t)(close_b - s);
            if (klen >= sizeof(key_path)) {
                klen = sizeof(key_path) - 1u;
            }
            memcpy(key_path, s, klen);
            key_path[klen] = '\0';

            if (delete_key) {
                int32_t kidx = reg_store_find_key(store, key_path);
                if (kidx >= 0 && reg_store_delete_key(store, kidx)) {
                    res.keys_deleted++;
                }
                current_key_idx = -1;
            } else {
                bool created = false;
                int32_t kidx = reg_store_open_or_create_key(store, key_path, &created);
                if (kidx < 0) {
                    res.status = REG_IMPORT_ERR_CAPACITY;
                    res.error_line = line_no;
                    return res;
                }
                if (created) {
                    res.keys_created++;
                }
                current_key_idx = kidx;
            }
            continue;
        }

        if (current_key_idx < 0) {
            res.status = REG_IMPORT_ERR_SYNTAX;
            res.error_line = line_no;
            return res;
        }

        char val_name[REG_MAX_NAME_LEN];
        if (*s == '@') {
            val_name[0] = '\0';
            s++;
        } else if (*s == '"') {
            if (!reg_parse_quoted_string(&s, val_name, sizeof(val_name))) {
                res.status = REG_IMPORT_ERR_SYNTAX;
                res.error_line = line_no;
                return res;
            }
        } else {
            res.status = REG_IMPORT_ERR_SYNTAX;
            res.error_line = line_no;
            return res;
        }

        while (*s == ' ' || *s == '\t') {
            s++;
        }
        if (*s != '=') {
            res.status = REG_IMPORT_ERR_SYNTAX;
            res.error_line = line_no;
            return res;
        }
        s++;
        while (*s == ' ' || *s == '\t') {
            s++;
        }

        if (strcmp(s, "-") == 0) {
            if (reg_store_delete_value(store, current_key_idx, val_name)) {
                res.values_deleted++;
            }
            continue;
        }

        if (*s == '"') {
            char str_val[REG_MAX_VALUE_DATA];
            if (!reg_parse_quoted_string(&s, str_val, sizeof(str_val))) {
                res.status = REG_IMPORT_ERR_SYNTAX;
                res.error_line = line_no;
                return res;
            }
            uint8_t utf16[REG_MAX_VALUE_DATA];
            uint32_t ulen = reg_encode_sz_utf16le(str_val, utf16, sizeof(utf16));
            if (reg_store_set_value(store, current_key_idx, val_name, REG_SZ, utf16, ulen) < 0) {
                res.status = REG_IMPORT_ERR_CAPACITY;
                res.error_line = line_no;
                return res;
            }
            res.values_set++;
        } else if (strncmp(s, "dword:", 6) == 0) {
            s += 6;
            uint32_t num = 0;
            uint32_t digits = 0;
            while (*s != '\0') {
                int32_t nib = reg_hex_nibble(*s);
                if (nib < 0) {
                    break;
                }
                num = (num << 4u) | (uint32_t)nib;
                digits++;
                s++;
            }
            if (digits == 0 || digits > 8u) {
                res.status = REG_IMPORT_ERR_SYNTAX;
                res.error_line = line_no;
                return res;
            }
            uint8_t raw[4];
            reg_write_u32_le(num, raw);
            if (reg_store_set_value(store, current_key_idx, val_name, REG_DWORD, raw, 4u) < 0) {
                res.status = REG_IMPORT_ERR_CAPACITY;
                res.error_line = line_no;
                return res;
            }
            res.values_set++;
        } else if (strncmp(s, "hex", 3) == 0) {
            s += 3;
            uint32_t vtype = REG_BINARY;
            if (*s == '(') {
                s++;
                uint32_t parsed_t = 0;
                uint32_t tdigits = 0;
                while (*s != '\0' && *s != ')') {
                    int32_t nib = reg_hex_nibble(*s);
                    if (nib < 0) {
                        res.status = REG_IMPORT_ERR_SYNTAX;
                        res.error_line = line_no;
                        return res;
                    }
                    parsed_t = (parsed_t << 4u) | (uint32_t)nib;
                    tdigits++;
                    s++;
                }
                if (tdigits == 0 || *s != ')') {
                    res.status = REG_IMPORT_ERR_SYNTAX;
                    res.error_line = line_no;
                    return res;
                }
                s++;
                vtype = parsed_t;
            }
            if (*s != ':') {
                res.status = REG_IMPORT_ERR_SYNTAX;
                res.error_line = line_no;
                return res;
            }
            s++;
            uint8_t bytes[REG_MAX_VALUE_DATA];
            uint32_t blen = 0;
            while (*s != '\0') {
                while (*s == ' ' || *s == '\t' || *s == ',') {
                    s++;
                }
                if (*s == '\0') {
                    break;
                }
                int32_t hi = reg_hex_nibble(s[0]);
                int32_t lo = (s[1] != '\0') ? reg_hex_nibble(s[1]) : -1;
                if (hi < 0 || lo < 0) {
                    res.status = REG_IMPORT_ERR_SYNTAX;
                    res.error_line = line_no;
                    return res;
                }
                if (blen < sizeof(bytes)) {
                    bytes[blen++] = (uint8_t)((hi << 4) | lo);
                }
                s += 2;
            }
            if (res.format_version == REG_FORMAT_V4
                && (vtype == REG_EXPAND_SZ || vtype == REG_MULTI_SZ)) {
                uint8_t utf16[REG_MAX_VALUE_DATA];
                uint32_t ulen = reg_ansi_to_utf16le_bytes(bytes, blen, utf16, sizeof(utf16));
                if (reg_store_set_value(store, current_key_idx, val_name, vtype, utf16, ulen) < 0) {
                    res.status = REG_IMPORT_ERR_CAPACITY;
                    res.error_line = line_no;
                    return res;
                }
            } else {
                if (reg_store_set_value(store, current_key_idx, val_name, vtype, bytes, blen) < 0) {
                    res.status = REG_IMPORT_ERR_CAPACITY;
                    res.error_line = line_no;
                    return res;
                }
            }
            res.values_set++;
        } else {
            res.status = REG_IMPORT_ERR_SYNTAX;
            res.error_line = line_no;
            return res;
        }
    }

    if (!header_seen) {
        res.status = REG_IMPORT_ERR_HEADER;
        res.error_line = 1u;
    }
    return res;
}

/* ------------------------------------------------------------------------- */
/* REG_DWORD Editor (EditDwordValueDlgProc)                                  */
/* ------------------------------------------------------------------------- */

static void reg_dword_format_text(RegDwordEditState *ed) {
    if (ed->base == DWORD_BASE_DEC) {
        snprintf(ed->text, sizeof(ed->text), "%u", ed->value);
    } else {
        snprintf(ed->text, sizeof(ed->text), "%x", ed->value);
    }
}

void reg_dword_edit_init(RegDwordEditState *ed, const char *name, uint32_t value) {
    memset(ed, 0, sizeof(*ed));
    reg_str_copy(ed->value_name, sizeof(ed->value_name), name);
    ed->value = value;
    ed->base = DWORD_BASE_HEX;
    reg_dword_format_text(ed);
}

bool reg_dword_edit_parse_text(RegDwordEditState *ed, const char *input) {
    if (input == NULL || input[0] == '\0') {
        ed->value = 0u;
        reg_str_copy(ed->text, sizeof(ed->text), "");
        return true;
    }
    uint64_t acc = 0;
    const char *p = input;
    while (*p != '\0') {
        if (ed->base == DWORD_BASE_HEX) {
            int32_t nib = reg_hex_nibble(*p);
            if (nib < 0) {
                return false;
            }
            acc = (acc << 4u) | (uint64_t)(uint32_t)nib;
        } else {
            if (*p < '0' || *p > '9') {
                return false;
            }
            acc = acc * 10u + (uint64_t)(uint32_t)(*p - '0');
        }
        if (acc > 0xFFFFFFFFull) {
            acc = 0xFFFFFFFFull;
        }
        p++;
    }
    ed->value = (uint32_t)acc;
    reg_str_copy(ed->text, sizeof(ed->text), input);
    return true;
}

void reg_dword_edit_set_base(RegDwordEditState *ed, uint32_t new_base) {
    if (new_base != DWORD_BASE_HEX && new_base != DWORD_BASE_DEC) {
        return;
    }
    if (ed->base == new_base) {
        return;
    }
    reg_dword_edit_parse_text(ed, ed->text);
    ed->base = new_base;
    reg_dword_format_text(ed);
}

/* ------------------------------------------------------------------------- */
/* REG_SZ / REG_EXPAND_SZ / REG_MULTI_SZ Editor                              */
/* ------------------------------------------------------------------------- */

void reg_string_edit_init(RegStringEditState *ed, const RegValue *val) {
    memset(ed, 0, sizeof(*ed));
    reg_str_copy(ed->value_name, sizeof(ed->value_name), val->name);
    ed->value_type = val->value_type;
    if (val->value_type == REG_MULTI_SZ) {
        reg_decode_multisz_utf16le(val->data, val->data_len, ed->text, sizeof(ed->text), "\r\n");
    } else {
        reg_decode_sz_utf16le(val->data, val->data_len, ed->text, sizeof(ed->text));
    }
}

uint32_t reg_string_edit_commit(RegStringEditState *ed, uint8_t *out, uint32_t cap) {
    ed->stripped_empty_lines = false;
    if (ed->value_type == REG_MULTI_SZ) {
        return reg_encode_multisz_utf16le(ed->text, out, cap, &ed->stripped_empty_lines);
    }
    return reg_encode_sz_utf16le(ed->text, out, cap);
}

/* ------------------------------------------------------------------------- */
/* REG_BINARY Hex Editor (RegEdit_HexEdit, 8 bytes/row)                      */
/* ------------------------------------------------------------------------- */

void reg_hexedit_init(
    RegHexEditState *hx,
    const char *name,
    const uint8_t *data,
    uint32_t data_len
) {
    memset(hx, 0, sizeof(*hx));
    reg_str_copy(hx->value_name, sizeof(hx->value_name), name);
    if (data_len > REG_MAX_HEX_DATA) {
        data_len = REG_MAX_HEX_DATA;
    }
    if (data_len > 0 && data != NULL) {
        memcpy(hx->data, data, data_len);
    }
    hx->data_len = data_len;
    hx->caret_idx = 0;
    hx->sel_start = 0;
    hx->sel_end = 0;
    hx->scroll_line = 0;
    hx->on_ascii_pane = false;
    hx->high_nibble = true;
    hx->read_only = false;
}

static bool reg_hexedit_delete_selection(RegHexEditState *hx) {
    if (hx->sel_start == hx->sel_end) {
        return false;
    }
    uint32_t lo = (hx->sel_start < hx->sel_end) ? hx->sel_start : hx->sel_end;
    uint32_t hi = (hx->sel_start < hx->sel_end) ? hx->sel_end : hx->sel_start;
    if (hi > hx->data_len) {
        hi = hx->data_len;
    }
    if (lo < hi) {
        uint32_t count = hi - lo;
        memmove(&hx->data[lo], &hx->data[hi], hx->data_len - hi);
        hx->data_len -= count;
        hx->caret_idx = lo;
    }
    hx->sel_start = hx->caret_idx;
    hx->sel_end = hx->caret_idx;
    hx->high_nibble = true;
    return true;
}

static bool reg_hexedit_insert_byte(RegHexEditState *hx, uint32_t idx, uint8_t b) {
    if (hx->data_len >= REG_MAX_HEX_DATA || idx > hx->data_len) {
        return false;
    }
    memmove(&hx->data[idx + 1u], &hx->data[idx], hx->data_len - idx);
    hx->data[idx] = b;
    hx->data_len++;
    return true;
}

bool reg_hexedit_on_char(RegHexEditState *hx, char ch) {
    if (hx->read_only) {
        return false;
    }
    if (hx->on_ascii_pane) {
        if ((unsigned char)ch < 0x20u || (unsigned char)ch > 0x7Eu) {
            return false;
        }
        reg_hexedit_delete_selection(hx);
        if (!reg_hexedit_insert_byte(hx, hx->caret_idx, (uint8_t)(unsigned char)ch)) {
            return false;
        }
        hx->caret_idx++;
        hx->sel_start = hx->caret_idx;
        hx->sel_end = hx->caret_idx;
        hx->high_nibble = true;
        return true;
    }

    int32_t nib = reg_hex_nibble(ch);
    if (nib < 0) {
        return false;
    }
    reg_hexedit_delete_selection(hx);
    if (hx->high_nibble) {
        if (!reg_hexedit_insert_byte(hx, hx->caret_idx, (uint8_t)((uint32_t)nib << 4u))) {
            return false;
        }
        hx->high_nibble = false;
    } else {
        if (hx->caret_idx < hx->data_len) {
            hx->data[hx->caret_idx] = (uint8_t)((hx->data[hx->caret_idx] & 0xF0u) | (uint32_t)nib);
            hx->caret_idx++;
        }
        hx->high_nibble = true;
    }
    hx->sel_start = hx->caret_idx;
    hx->sel_end = hx->caret_idx;
    return true;
}

bool reg_hexedit_on_keydown(RegHexEditState *hx, uint32_t vk) {
    switch (vk) {
        case VK_TAB:
            hx->on_ascii_pane = !hx->on_ascii_pane;
            if (!hx->high_nibble) {
                hx->caret_idx++;
                hx->high_nibble = true;
            }
            return true;
        case VK_LEFT:
            if (!hx->high_nibble) {
                hx->high_nibble = true;
            } else if (hx->caret_idx > 0) {
                hx->caret_idx--;
            }
            hx->sel_start = hx->caret_idx;
            hx->sel_end = hx->caret_idx;
            return true;
        case VK_RIGHT:
            if (!hx->high_nibble) {
                hx->caret_idx++;
                hx->high_nibble = true;
            } else if (hx->caret_idx < hx->data_len) {
                hx->caret_idx++;
            }
            hx->sel_start = hx->caret_idx;
            hx->sel_end = hx->caret_idx;
            return true;
        case VK_UP:
            if (!hx->high_nibble) {
                hx->high_nibble = true;
            }
            if (hx->caret_idx >= HEXEDIT_BYTES_PER_ROW) {
                hx->caret_idx -= HEXEDIT_BYTES_PER_ROW;
            } else {
                hx->caret_idx = 0;
            }
            hx->sel_start = hx->caret_idx;
            hx->sel_end = hx->caret_idx;
            return true;
        case VK_DOWN:
            if (!hx->high_nibble) {
                hx->high_nibble = true;
            }
            if (hx->caret_idx + HEXEDIT_BYTES_PER_ROW <= hx->data_len) {
                hx->caret_idx += HEXEDIT_BYTES_PER_ROW;
            } else {
                hx->caret_idx = hx->data_len;
            }
            hx->sel_start = hx->caret_idx;
            hx->sel_end = hx->caret_idx;
            return true;
        case VK_HOME:
            hx->caret_idx = (hx->caret_idx / HEXEDIT_BYTES_PER_ROW) * HEXEDIT_BYTES_PER_ROW;
            hx->high_nibble = true;
            hx->sel_start = hx->caret_idx;
            hx->sel_end = hx->caret_idx;
            return true;
        case VK_END: {
            uint32_t row_end = ((hx->caret_idx / HEXEDIT_BYTES_PER_ROW) + 1u) * HEXEDIT_BYTES_PER_ROW;
            hx->caret_idx = (row_end < hx->data_len) ? row_end : hx->data_len;
            hx->high_nibble = true;
            hx->sel_start = hx->caret_idx;
            hx->sel_end = hx->caret_idx;
            return true;
        }
        case VK_BACK:
            if (hx->read_only) {
                return false;
            }
            if (reg_hexedit_delete_selection(hx)) {
                return true;
            }
            if (!hx->high_nibble && hx->caret_idx < hx->data_len) {
                memmove(&hx->data[hx->caret_idx], &hx->data[hx->caret_idx + 1u], hx->data_len - hx->caret_idx - 1u);
                hx->data_len--;
                hx->high_nibble = true;
                return true;
            }
            if (hx->caret_idx > 0) {
                hx->caret_idx--;
                memmove(&hx->data[hx->caret_idx], &hx->data[hx->caret_idx + 1u], hx->data_len - hx->caret_idx - 1u);
                hx->data_len--;
                hx->sel_start = hx->caret_idx;
                hx->sel_end = hx->caret_idx;
                return true;
            }
            return false;
        case VK_DELETE:
            if (hx->read_only) {
                return false;
            }
            if (reg_hexedit_delete_selection(hx)) {
                return true;
            }
            if (hx->caret_idx < hx->data_len) {
                memmove(&hx->data[hx->caret_idx], &hx->data[hx->caret_idx + 1u], hx->data_len - hx->caret_idx - 1u);
                hx->data_len--;
                hx->high_nibble = true;
                hx->sel_start = hx->caret_idx;
                hx->sel_end = hx->caret_idx;
                return true;
            }
            return false;
        default:
            return false;
    }
}

uint32_t reg_hexedit_format_row(const RegHexEditState *hx, uint32_t row_idx, char *out, uint32_t cap) {
    if (cap == 0) {
        return 0;
    }
    uint32_t offset = row_idx * HEXEDIT_BYTES_PER_ROW;
    char hex_part[32];
    char asc_part[16];
    uint32_t hpos = 0;
    uint32_t apos = 0;
    static const char hex_digits[] = "0123456789ABCDEF";

    for (uint32_t i = 0; i < HEXEDIT_BYTES_PER_ROW; i++) {
        if (i > 0) {
            hex_part[hpos++] = ' ';
        }
        uint32_t idx = offset + i;
        if (idx < hx->data_len) {
            uint8_t b = hx->data[idx];
            hex_part[hpos++] = hex_digits[(b >> 4u) & 0x0Fu];
            hex_part[hpos++] = hex_digits[b & 0x0Fu];
            asc_part[apos++] = (b >= 0x20u && b <= 0x7Eu) ? (char)b : '.';
        } else {
            hex_part[hpos++] = ' ';
            hex_part[hpos++] = ' ';
            asc_part[apos++] = ' ';
        }
    }
    hex_part[hpos] = '\0';
    asc_part[apos] = '\0';

    int n = snprintf(out, cap, "%04X  %s  %s", offset, hex_part, asc_part);
    return (n > 0) ? (uint32_t)n : 0u;
}

/* ------------------------------------------------------------------------- */
/* Key / Value / Data Find Engine (regfind.c)                                */
/* ------------------------------------------------------------------------- */

static bool reg_find_text_matches(const char *haystack, const char *pattern, uint32_t flags) {
    if ((flags & FIND_EXACT) != 0u) {
        return reg_str_eq_ci(haystack, pattern);
    }
    return reg_str_contains_ci(haystack, pattern);
}

static void reg_collect_preorder(
    const RegStore *store,
    int32_t key_idx,
    int32_t *order,
    uint32_t *count
) {
    if (*count >= REG_MAX_KEYS) {
        return;
    }
    order[(*count)++] = key_idx;
    for (uint32_t i = 0; i < store->key_count; i++) {
        if (store->keys[i].active && store->keys[i].parent_idx == key_idx) {
            reg_collect_preorder(store, (int32_t)i, order, count);
        }
    }
}

void reg_find_init(RegFindState *fs, const char *pattern, uint32_t flags, int32_t start_key_idx, int32_t start_value_idx) {
    memset(fs, 0, sizeof(*fs));
    reg_str_copy(fs->pattern, sizeof(fs->pattern), pattern);
    fs->flags = flags;
    fs->cursor_key_idx = start_key_idx;
    fs->cursor_value_idx = start_value_idx;
    fs->started = false;
    fs->finished = false;
}

RegFindMatch regedit_find_next(const RegStore *store, RegFindState *fs) {
    RegFindMatch match;
    memset(&match, 0, sizeof(match));
    match.key_idx = -1;
    match.value_idx = -1;

    if (fs->pattern[0] == '\0' || fs->finished) {
        fs->finished = true;
        return match;
    }

    int32_t order[REG_MAX_KEYS];
    uint32_t order_len = 0;
    for (uint32_t i = 0; i < store->key_count; i++) {
        if (store->keys[i].active && store->keys[i].is_root_hive) {
            reg_collect_preorder(store, (int32_t)i, order, &order_len);
        }
    }

    uint32_t start_pos = 0;
    bool skip_key_name = false;
    int32_t start_val_idx = 0;

    if (fs->cursor_key_idx >= 0) {
        for (uint32_t i = 0; i < order_len; i++) {
            if (order[i] == fs->cursor_key_idx) {
                start_pos = i;
                skip_key_name = true;
                start_val_idx = fs->cursor_value_idx + 1;
                break;
            }
        }
    }

    for (uint32_t oi = start_pos; oi < order_len; oi++) {
        int32_t kidx = order[oi];
        const RegKey *k = &store->keys[kidx];
        bool check_key = (oi > start_pos) || !skip_key_name;
        int32_t first_val = (oi == start_pos) ? start_val_idx : 0;

        if (check_key && !k->is_root_hive && (fs->flags & FIND_KEYS) != 0u) {
            if (reg_find_text_matches(k->name, fs->pattern, fs->flags)) {
                fs->cursor_key_idx = kidx;
                fs->cursor_value_idx = -1;
                fs->started = true;
                match.found = true;
                match.key_idx = kidx;
                match.value_idx = -1;
                match.match_kind = FIND_KEYS;
                return match;
            }
        }

        if (first_val < 0) {
            first_val = 0;
        }
        for (uint32_t vi = (uint32_t)first_val; vi < k->value_count; vi++) {
            const RegValue *v = &k->values[vi];
            if (!v->active) {
                continue;
            }
            if ((fs->flags & FIND_VALUES) != 0u && v->name[0] != '\0') {
                if (reg_find_text_matches(v->name, fs->pattern, fs->flags)) {
                    fs->cursor_key_idx = kidx;
                    fs->cursor_value_idx = (int32_t)vi;
                    fs->started = true;
                    match.found = true;
                    match.key_idx = kidx;
                    match.value_idx = (int32_t)vi;
                    match.match_kind = FIND_VALUES;
                    return match;
                }
            }
            if ((fs->flags & FIND_DATA) != 0u) {
                if (v->value_type == REG_SZ || v->value_type == REG_EXPAND_SZ) {
                    char decoded[REG_MAX_VALUE_DATA];
                    reg_decode_sz_utf16le(v->data, v->data_len, decoded, sizeof(decoded));
                    if (reg_find_text_matches(decoded, fs->pattern, fs->flags)) {
                        fs->cursor_key_idx = kidx;
                        fs->cursor_value_idx = (int32_t)vi;
                        fs->started = true;
                        match.found = true;
                        match.key_idx = kidx;
                        match.value_idx = (int32_t)vi;
                        match.match_kind = FIND_DATA;
                        return match;
                    }
                } else if (v->value_type == REG_MULTI_SZ) {
                    char decoded[REG_MAX_VALUE_DATA];
                    reg_decode_multisz_utf16le(v->data, v->data_len, decoded, sizeof(decoded), " ");
                    if (reg_find_text_matches(decoded, fs->pattern, fs->flags)) {
                        fs->cursor_key_idx = kidx;
                        fs->cursor_value_idx = (int32_t)vi;
                        fs->started = true;
                        match.found = true;
                        match.key_idx = kidx;
                        match.value_idx = (int32_t)vi;
                        match.match_kind = FIND_DATA;
                        return match;
                    }
                }
            }
        }
    }

    fs->finished = true;
    return match;
}

/* ------------------------------------------------------------------------- */
/* RegEdit Main Window State Machine (RegEdit_WndProc)                       */
/* ------------------------------------------------------------------------- */

static void regedit_update_layout(RegEditAppState *app) {
    int32_t w = app->client_width;
    int32_t h = app->client_height;
    int32_t sb_h = app->status_bar_visible ? REGEDIT_STATUSBAR_HEIGHT : 0;
    int32_t body_h = (h > sb_h) ? (h - sb_h) : 0;

    int32_t max_split = w - REGEDIT_SPLITTER_WIDTH - REGEDIT_MIN_PANE_WIDTH;
    if (max_split < REGEDIT_MIN_PANE_WIDTH) {
        max_split = REGEDIT_MIN_PANE_WIDTH;
    }
    int32_t sx = app->splitter_x;
    if (sx < REGEDIT_MIN_PANE_WIDTH) {
        sx = REGEDIT_MIN_PANE_WIDTH;
    }
    if (sx > max_split) {
        sx = max_split;
    }
    app->splitter_x = sx;

    app->key_tree_rect.left = 0;
    app->key_tree_rect.top = 0;
    app->key_tree_rect.right = sx;
    app->key_tree_rect.bottom = body_h;

    app->splitter_rect.left = sx;
    app->splitter_rect.top = 0;
    app->splitter_rect.right = sx + REGEDIT_SPLITTER_WIDTH;
    app->splitter_rect.bottom = body_h;

    app->value_list_rect.left = sx + REGEDIT_SPLITTER_WIDTH;
    app->value_list_rect.top = 0;
    app->value_list_rect.right = w;
    app->value_list_rect.bottom = body_h;

    app->status_bar_rect.left = 0;
    app->status_bar_rect.top = body_h;
    app->status_bar_rect.right = w;
    app->status_bar_rect.bottom = h;
}

static uint32_t regedit_compute_menu_flags(const RegEditAppState *app) {
    uint32_t flags = 0u;
    if (app->status_bar_visible) {
        flags |= MF_FLAG_STATUSBAR_CHECKED;
    }
    if (app->find.pattern[0] != '\0') {
        flags |= MF_FLAG_FINDNEXT;
    }
    bool has_key = (app->selected_key_idx >= 0
        && (uint32_t)app->selected_key_idx < app->store.key_count
        && app->store.keys[app->selected_key_idx].active);
    if (has_key) {
        flags |= MF_FLAG_NEW_KEY | MF_FLAG_NEW_VALUE | MF_FLAG_COPYKEYNAME;
        const RegKey *k = &app->store.keys[app->selected_key_idx];
        if (app->focus_pane == REGEDIT_PANE_KEYTREE) {
            if (!k->is_root_hive) {
                flags |= MF_FLAG_DELETE | MF_FLAG_RENAME;
            }
        } else if (app->selected_value_idx >= 0
            && (uint32_t)app->selected_value_idx < k->value_count
            && k->values[app->selected_value_idx].active) {
            flags |= MF_FLAG_MODIFY | MF_FLAG_MODIFY_BINARY | MF_FLAG_DELETE;
            if (k->values[app->selected_value_idx].name[0] != '\0') {
                flags |= MF_FLAG_RENAME;
            }
        }
    }
    return flags;
}

static void regedit_unique_child_name(const RegStore *store, int32_t parent_idx, const char *base, char *out, uint32_t cap) {
    for (uint32_t n = 1u; n < 1000u; n++) {
        snprintf(out, cap, "%s #%u", base, n);
        if (reg_store_find_child(store, parent_idx, out) < 0) {
            return;
        }
    }
    reg_str_copy(out, cap, base);
}

static void regedit_unique_value_name(const RegStore *store, int32_t key_idx, const char *base, char *out, uint32_t cap) {
    for (uint32_t n = 1u; n < 1000u; n++) {
        snprintf(out, cap, "%s #%u", base, n);
        if (reg_store_find_value(store, key_idx, out) < 0) {
            return;
        }
    }
    reg_str_copy(out, cap, base);
}

void regedit_app_init(RegEditAppState *app) {
    memset(app, 0, sizeof(*app));
    reg_store_init(&app->store);
    app->selected_key_idx = 1; /* HKEY_CURRENT_USER */
    app->selected_value_idx = -1;
    app->focus_pane = REGEDIT_PANE_KEYTREE;
    app->status_bar_visible = true;
    app->splitter_x = REGEDIT_DEFAULT_SPLITTER_X;
    app->client_width = 640;
    app->client_height = 480;
    regedit_update_layout(app);
    app->menu_flags = regedit_compute_menu_flags(app);
}

int32_t regedit_wnd_proc(RegEditAppState *app, uint32_t msg, uint32_t wparam, int32_t lparam) {
    switch (msg) {
        case WM_CREATE:
            regedit_app_init(app);
            return 0;

        case WM_SIZE:
            app->client_width = (int32_t)((uint32_t)lparam & 0xFFFFu);
            app->client_height = (int32_t)(((uint32_t)lparam >> 16u) & 0xFFFFu);
            regedit_update_layout(app);
            return 0;

        case WM_INITMENUPOPUP:
            app->menu_flags = regedit_compute_menu_flags(app);
            return (int32_t)app->menu_flags;

        case WM_KEYDOWN:
            if (wparam == VK_F3) {
                return regedit_wnd_proc(app, WM_COMMAND, ID_FINDNEXT, 0);
            }
            if (wparam == VK_F5) {
                return regedit_wnd_proc(app, WM_COMMAND, ID_REFRESH, 0);
            }
            if (wparam == VK_TAB || wparam == VK_F6) {
                return regedit_wnd_proc(app, WM_COMMAND, ID_CYCLEFOCUS, 0);
            }
            if (wparam == VK_DELETE) {
                return regedit_wnd_proc(app, WM_COMMAND, ID_DELETE, 0);
            }
            return 0;

        case WM_CLOSE:
            app->exit_requested = true;
            return 0;

        case WM_COMMAND: {
            uint32_t cmd = wparam & 0xFFFFu;
            switch (cmd) {
                case ID_EXIT:
                    app->exit_requested = true;
                    return 1;

                case ID_STATUSBAR:
                    app->status_bar_visible = !app->status_bar_visible;
                    regedit_update_layout(app);
                    return 1;

                case ID_CYCLEFOCUS:
                    app->focus_pane = (app->focus_pane == REGEDIT_PANE_KEYTREE)
                        ? REGEDIT_PANE_VALUELIST
                        : REGEDIT_PANE_KEYTREE;
                    return 1;

                case ID_REFRESH:
                    app->refresh_count++;
                    return 1;

                case ID_COPYKEYNAME:
                    if (app->selected_key_idx >= 0) {
                        reg_store_build_full_path(
                            &app->store,
                            app->selected_key_idx,
                            app->copied_key_name,
                            sizeof(app->copied_key_name)
                        );
                        return 1;
                    }
                    return 0;

                case ID_NEWKEY:
                    if (app->selected_key_idx >= 0) {
                        char child_name[REG_MAX_NAME_LEN];
                        char parent_path[REG_MAX_PATH_LEN];
                        char full_path[REG_MAX_PATH_LEN + REG_MAX_NAME_LEN + 2u];
                        regedit_unique_child_name(&app->store, app->selected_key_idx, "New Key", child_name, sizeof(child_name));
                        reg_store_build_full_path(&app->store, app->selected_key_idx, parent_path, sizeof(parent_path));
                        snprintf(full_path, sizeof(full_path), "%s\\%s", parent_path, child_name);
                        int32_t nk = reg_store_open_or_create_key(&app->store, full_path, NULL);
                        if (nk >= 0) {
                            app->selected_key_idx = nk;
                            app->selected_value_idx = -1;
                            return 1;
                        }
                    }
                    return 0;

                case ID_NEWSTRINGVALUE:
                case ID_NEWBINARYVALUE:
                case ID_NEWDWORDVALUE:
                case ID_NEWMULTSZVALUE:
                case ID_NEWEXPSZVALUE:
                    if (app->selected_key_idx >= 0) {
                        char vname[REG_MAX_NAME_LEN];
                        regedit_unique_value_name(&app->store, app->selected_key_idx, "New Value", vname, sizeof(vname));
                        uint32_t vtype = REG_SZ;
                        uint8_t init_data[4] = {0, 0, 0, 0};
                        uint32_t init_len = 2u;
                        if (cmd == ID_NEWBINARYVALUE) {
                            vtype = REG_BINARY;
                            init_len = 0u;
                        } else if (cmd == ID_NEWDWORDVALUE) {
                            vtype = REG_DWORD;
                            init_len = 4u;
                        } else if (cmd == ID_NEWMULTSZVALUE) {
                            vtype = REG_MULTI_SZ;
                            init_len = 2u;
                        } else if (cmd == ID_NEWEXPSZVALUE) {
                            vtype = REG_EXPAND_SZ;
                            init_len = 2u;
                        }
                        int32_t vidx = reg_store_set_value(&app->store, app->selected_key_idx, vname, vtype, init_data, init_len);
                        if (vidx >= 0) {
                            app->selected_value_idx = vidx;
                            app->focus_pane = REGEDIT_PANE_VALUELIST;
                            return 1;
                        }
                    }
                    return 0;

                case ID_DELETE:
                    if (app->focus_pane == REGEDIT_PANE_VALUELIST && app->selected_value_idx >= 0) {
                        RegKey *k = &app->store.keys[app->selected_key_idx];
                        if ((uint32_t)app->selected_value_idx < k->value_count && k->values[app->selected_value_idx].active) {
                            k->values[app->selected_value_idx].active = false;
                            app->selected_value_idx = -1;
                            return 1;
                        }
                    } else if (app->focus_pane == REGEDIT_PANE_KEYTREE && app->selected_key_idx >= 0) {
                        int32_t parent = app->store.keys[app->selected_key_idx].parent_idx;
                        if (reg_store_delete_key(&app->store, app->selected_key_idx)) {
                            app->selected_key_idx = parent;
                            app->selected_value_idx = -1;
                            return 1;
                        }
                    }
                    return 0;

                case ID_MODIFY:
                case ID_MODIFYBINARY:
                    if (app->selected_key_idx >= 0 && app->selected_value_idx >= 0) {
                        const RegKey *k = &app->store.keys[app->selected_key_idx];
                        if ((uint32_t)app->selected_value_idx < k->value_count
                            && k->values[app->selected_value_idx].active) {
                            const RegValue *v = &k->values[app->selected_value_idx];
                            if (cmd == ID_MODIFYBINARY || v->value_type == REG_BINARY) {
                                reg_hexedit_init(&app->hex_editor, v->name, v->data, v->data_len);
                            } else if (v->value_type == REG_DWORD) {
                                reg_dword_edit_init(&app->dword_editor, v->name, reg_read_u32_le(v->data, v->data_len));
                            } else {
                                reg_string_edit_init(&app->string_editor, v);
                            }
                            return 1;
                        }
                    }
                    return 0;

                case ID_FINDNEXT: {
                    RegFindMatch m = regedit_find_next(&app->store, &app->find);
                    if (m.found) {
                        app->selected_key_idx = m.key_idx;
                        app->selected_value_idx = m.value_idx;
                        app->focus_pane = (m.value_idx >= 0)
                            ? REGEDIT_PANE_VALUELIST
                            : REGEDIT_PANE_KEYTREE;
                        return 1;
                    }
                    return 0;
                }

                case ID_ADDTOFAVORITES:
                    if (app->selected_key_idx >= 0 && app->favorite_count < REG_MAX_FAVORITES) {
                        RegFavorite *fav = &app->favorites[app->favorite_count++];
                        reg_str_copy(fav->name, sizeof(fav->name), app->store.keys[app->selected_key_idx].name);
                        reg_store_build_full_path(&app->store, app->selected_key_idx, fav->key_path, sizeof(fav->key_path));
                        fav->active = true;
                        return 1;
                    }
                    return 0;

                case ID_REMOVEFAVORITE:
                    if (app->favorite_count > 0) {
                        app->favorite_count--;
                        app->favorites[app->favorite_count].active = false;
                        return 1;
                    }
                    return 0;

                default:
                    return 0;
            }
        }

        default:
            return 0;
    }
}
