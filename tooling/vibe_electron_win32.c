/*
 * vibe_electron_win32.c
 *
 * Pure C Win32 GUI-subsystem (-mwindows) Electron/ASAR host for vibeOS.
 * Runs inside Windows NT 4.0, 2000, XP, XP x64, and Win7+ with:
 *   - Real Chromium Pickle ASAR archive reader (strict bounds checking)
 *   - Zero console window (-mwindows, no AllocConsole, no cmd.exe)
 *   - Zero 16-bit code / ntvdm.exe risk, zero port 0x051B co-exec
 *   - Dynamic LoadLibraryA loading of ole32.dll / shdocvw.dll / mshtml.dll
 *     for IWebBrowser2 hosting on IE4+/XP/Win7+
 *   - Clean native Win32 GDI metadata and scrollable file-tree fallback
 *     on NT 4.0 or when mshtml/CLSID_WebBrowser is unavailable
 *
 * Define VIBE_ASAR_LIB_ONLY before including this file to use only the
 * portable ASAR reader/extractor library (used by tooling/test-asar-parser.c).
 */

#include <ctype.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <errno.h>

#ifdef _WIN32
#ifndef VIBE_ASAR_LIB_ONLY
#include "vibe_loopback_http.h"
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <oaidl.h>
#include <direct.h>
#else
#include <sys/stat.h>
#include <sys/types.h>
#endif

/* -------------------------------------------------------------------------- */
/* Error codes and public ASAR structures                                     */
/* -------------------------------------------------------------------------- */

enum {
    VIBE_ASAR_OK = 0,
    VIBE_ASAR_ERR_ARG = -1,
    VIBE_ASAR_ERR_TRUNCATED = -2,
    VIBE_ASAR_ERR_BAD_HEADER = -3,
    VIBE_ASAR_ERR_BAD_JSON = -4,
    VIBE_ASAR_ERR_OOM = -5,
    VIBE_ASAR_ERR_DEPTH = -6,
    VIBE_ASAR_ERR_BOUNDS = -7,
    VIBE_ASAR_ERR_IO = -8,
    VIBE_ASAR_ERR_NOT_FOUND = -9,
    VIBE_ASAR_ERR_BAD_PATH = -10
};

#define VIBE_ASAR_MAX_DEPTH 64
#define VIBE_ASAR_MAX_ENTRIES 200000

typedef struct {
    char *path;
    uint64_t offset;
    uint64_t size;
    int unpacked;
    int executable;
} VibeAsarEntry;

typedef struct {
    uint32_t data_size;
    uint32_t header_size;
    uint32_t payload_size;
    uint32_t json_len;
    uint64_t data_base;
    uint8_t *raw;
    size_t raw_len;
    int owns_raw;
    VibeAsarEntry *entries;
    size_t entry_count;
    size_t entry_cap;
} VibeAsarArchive;

typedef struct {
    char name[128];
    char product_name[128];
    char version[64];
    char description[256];
    char main_entry[256];
} VibeAsarPackageInfo;

static const char *vibe_asar_strerror(int rc) {
    switch (rc) {
    case VIBE_ASAR_OK: return "ok";
    case VIBE_ASAR_ERR_ARG: return "invalid argument";
    case VIBE_ASAR_ERR_TRUNCATED: return "archive truncated";
    case VIBE_ASAR_ERR_BAD_HEADER: return "invalid ASAR pickle header";
    case VIBE_ASAR_ERR_BAD_JSON: return "invalid ASAR JSON tree";
    case VIBE_ASAR_ERR_OOM: return "out of memory";
    case VIBE_ASAR_ERR_DEPTH: return "ASAR directory nesting too deep";
    case VIBE_ASAR_ERR_BOUNDS: return "entry offset/size out of bounds";
    case VIBE_ASAR_ERR_IO: return "file I/O error";
    case VIBE_ASAR_ERR_NOT_FOUND: return "entry not found";
    case VIBE_ASAR_ERR_BAD_PATH: return "unsafe or invalid entry path";
    default: return "unknown error";
    }
}

/* -------------------------------------------------------------------------- */
/* Portable helpers                                                           */
/* -------------------------------------------------------------------------- */

static uint32_t vibe_read_le32(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static char *vibe_strdup_n(const char *s, size_t n) {
    char *out = (char *)malloc(n + 1);
    if (!out) {
        return NULL;
    }
    if (n > 0) {
        memcpy(out, s, n);
    }
    out[n] = '\0';
    return out;
}

static int vibe_is_safe_segment(const char *seg, size_t len) {
    size_t i;
    if (len == 0) {
        return 0;
    }
    if ((len == 1 && seg[0] == '.') ||
        (len == 2 && seg[0] == '.' && seg[1] == '.')) {
        return 0;
    }
    for (i = 0; i < len; i++) {
        unsigned char c = (unsigned char)seg[i];
        if (c == '\0' || c == '/' || c == '\\' || c == ':') {
            return 0;
        }
    }
    return 1;
}

static void vibe_asar_free(VibeAsarArchive *ar) {
    size_t i;
    if (!ar) {
        return;
    }
    if (ar->entries) {
        for (i = 0; i < ar->entry_count; i++) {
            free(ar->entries[i].path);
        }
        free(ar->entries);
    }
    if (ar->owns_raw && ar->raw) {
        free(ar->raw);
    }
    memset(ar, 0, sizeof(*ar));
}

static int vibe_asar_push_entry(
    VibeAsarArchive *ar,
    const char *path,
    uint64_t offset,
    uint64_t size,
    int unpacked,
    int executable
) {
    VibeAsarEntry *next;
    size_t new_cap;
    char *path_copy;

    if (ar->entry_count >= VIBE_ASAR_MAX_ENTRIES) {
        return VIBE_ASAR_ERR_BOUNDS;
    }
    if (!unpacked) {
        if (ar->data_base > (uint64_t)ar->raw_len) {
            return VIBE_ASAR_ERR_BOUNDS;
        }
        if (offset > (uint64_t)ar->raw_len - ar->data_base) {
            return VIBE_ASAR_ERR_BOUNDS;
        }
        if (size > (uint64_t)ar->raw_len - (ar->data_base + offset)) {
            return VIBE_ASAR_ERR_BOUNDS;
        }
    }

    if (ar->entry_count == ar->entry_cap) {
        new_cap = ar->entry_cap == 0 ? 64 : ar->entry_cap * 2;
        if (new_cap > VIBE_ASAR_MAX_ENTRIES) {
            new_cap = VIBE_ASAR_MAX_ENTRIES;
        }
        next = (VibeAsarEntry *)realloc(ar->entries, new_cap * sizeof(*next));
        if (!next) {
            return VIBE_ASAR_ERR_OOM;
        }
        ar->entries = next;
        ar->entry_cap = new_cap;
    }

    path_copy = vibe_strdup_n(path, strlen(path));
    if (!path_copy) {
        return VIBE_ASAR_ERR_OOM;
    }

    ar->entries[ar->entry_count].path = path_copy;
    ar->entries[ar->entry_count].offset = offset;
    ar->entries[ar->entry_count].size = size;
    ar->entries[ar->entry_count].unpacked = unpacked ? 1 : 0;
    ar->entries[ar->entry_count].executable = executable ? 1 : 0;
    ar->entry_count++;
    return VIBE_ASAR_OK;
}

/* -------------------------------------------------------------------------- */
/* Minimal strict JSON parser for ASAR header tree and package.json           */
/* -------------------------------------------------------------------------- */

typedef struct {
    const char *p;
    const char *end;
} JsonCursor;

static void json_skip_ws(JsonCursor *c) {
    while (c->p < c->end) {
        unsigned char ch = (unsigned char)*c->p;
        if (ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n') {
            c->p++;
        } else {
            break;
        }
    }
}

static int json_expect_char(JsonCursor *c, char expected) {
    json_skip_ws(c);
    if (c->p >= c->end || *c->p != expected) {
        return VIBE_ASAR_ERR_BAD_JSON;
    }
    c->p++;
    return VIBE_ASAR_OK;
}

static int json_hex_val(char ch) {
    if (ch >= '0' && ch <= '9') return ch - '0';
    if (ch >= 'a' && ch <= 'f') return ch - 'a' + 10;
    if (ch >= 'A' && ch <= 'F') return ch - 'A' + 10;
    return -1;
}

static int json_parse_hex4(JsonCursor *c, uint32_t *out) {
    uint32_t v = 0;
    int i;
    if (c->end - c->p < 4) {
        return VIBE_ASAR_ERR_BAD_JSON;
    }
    for (i = 0; i < 4; i++) {
        int d = json_hex_val(c->p[i]);
        if (d < 0) {
            return VIBE_ASAR_ERR_BAD_JSON;
        }
        v = (v << 4) | (uint32_t)d;
    }
    c->p += 4;
    *out = v;
    return VIBE_ASAR_OK;
}

static int json_append_char(char **buf, size_t *len, size_t *cap, char ch) {
    if (*len + 2 > *cap) {
        size_t new_cap = (*cap == 0) ? 64 : (*cap * 2);
        char *nb = (char *)realloc(*buf, new_cap);
        if (!nb) {
            return VIBE_ASAR_ERR_OOM;
        }
        *buf = nb;
        *cap = new_cap;
    }
    (*buf)[(*len)++] = ch;
    (*buf)[*len] = '\0';
    return VIBE_ASAR_OK;
}

static int json_append_utf8(char **buf, size_t *len, size_t *cap, uint32_t cp) {
    if (cp <= 0x7F) {
        return json_append_char(buf, len, cap, (char)cp);
    } else if (cp <= 0x7FF) {
        int rc = json_append_char(buf, len, cap, (char)(0xC0 | (cp >> 6)));
        if (rc != VIBE_ASAR_OK) return rc;
        return json_append_char(buf, len, cap, (char)(0x80 | (cp & 0x3F)));
    } else if (cp <= 0xFFFF) {
        int rc = json_append_char(buf, len, cap, (char)(0xE0 | (cp >> 12)));
        if (rc != VIBE_ASAR_OK) return rc;
        rc = json_append_char(buf, len, cap, (char)(0x80 | ((cp >> 6) & 0x3F)));
        if (rc != VIBE_ASAR_OK) return rc;
        return json_append_char(buf, len, cap, (char)(0x80 | (cp & 0x3F)));
    } else if (cp <= 0x10FFFF) {
        int rc = json_append_char(buf, len, cap, (char)(0xF0 | (cp >> 18)));
        if (rc != VIBE_ASAR_OK) return rc;
        rc = json_append_char(buf, len, cap, (char)(0x80 | ((cp >> 12) & 0x3F)));
        if (rc != VIBE_ASAR_OK) return rc;
        rc = json_append_char(buf, len, cap, (char)(0x80 | ((cp >> 6) & 0x3F)));
        if (rc != VIBE_ASAR_OK) return rc;
        return json_append_char(buf, len, cap, (char)(0x80 | (cp & 0x3F)));
    }
    return VIBE_ASAR_ERR_BAD_JSON;
}

static int json_parse_string_alloc(JsonCursor *c, char **out, size_t *out_len) {
    char *buf = NULL;
    size_t len = 0;
    size_t cap = 0;
    int rc;

    *out = NULL;
    if (out_len) *out_len = 0;

    rc = json_expect_char(c, '"');
    if (rc != VIBE_ASAR_OK) {
        return rc;
    }

    while (c->p < c->end) {
        unsigned char ch = (unsigned char)*c->p++;
        if (ch == '"') {
            if (!buf) {
                buf = vibe_strdup_n("", 0);
                if (!buf) return VIBE_ASAR_ERR_OOM;
            }
            *out = buf;
            if (out_len) *out_len = len;
            return VIBE_ASAR_OK;
        }
        if (ch == '\\') {
            char esc;
            if (c->p >= c->end) {
                free(buf);
                return VIBE_ASAR_ERR_BAD_JSON;
            }
            esc = *c->p++;
            switch (esc) {
            case '"':  rc = json_append_char(&buf, &len, &cap, '"'); break;
            case '\\': rc = json_append_char(&buf, &len, &cap, '\\'); break;
            case '/':  rc = json_append_char(&buf, &len, &cap, '/'); break;
            case 'b':  rc = json_append_char(&buf, &len, &cap, '\b'); break;
            case 'f':  rc = json_append_char(&buf, &len, &cap, '\f'); break;
            case 'n':  rc = json_append_char(&buf, &len, &cap, '\n'); break;
            case 'r':  rc = json_append_char(&buf, &len, &cap, '\r'); break;
            case 't':  rc = json_append_char(&buf, &len, &cap, '\t'); break;
            case 'u': {
                uint32_t cp = 0;
                rc = json_parse_hex4(c, &cp);
                if (rc != VIBE_ASAR_OK) {
                    free(buf);
                    return rc;
                }
                if (cp >= 0xD800 && cp <= 0xDBFF) {
                    if (c->end - c->p >= 6 && c->p[0] == '\\' && c->p[1] == 'u') {
                        uint32_t lo = 0;
                        c->p += 2;
                        rc = json_parse_hex4(c, &lo);
                        if (rc != VIBE_ASAR_OK) {
                            free(buf);
                            return rc;
                        }
                        if (lo >= 0xDC00 && lo <= 0xDFFF) {
                            cp = 0x10000 + (((cp - 0xD800) << 10) | (lo - 0xDC00));
                        }
                    }
                }
                rc = json_append_utf8(&buf, &len, &cap, cp);
                break;
            }
            default:
                free(buf);
                return VIBE_ASAR_ERR_BAD_JSON;
            }
            if (rc != VIBE_ASAR_OK) {
                free(buf);
                return rc;
            }
        } else if (ch < 0x20) {
            free(buf);
            return VIBE_ASAR_ERR_BAD_JSON;
        } else {
            rc = json_append_char(&buf, &len, &cap, (char)ch);
            if (rc != VIBE_ASAR_OK) {
                free(buf);
                return rc;
            }
        }
    }

    free(buf);
    return VIBE_ASAR_ERR_BAD_JSON;
}

static int json_parse_u64(JsonCursor *c, uint64_t *out) {
    uint64_t val = 0;
    int saw_digit = 0;
    json_skip_ws(c);
    while (c->p < c->end && *c->p >= '0' && *c->p <= '9') {
        uint64_t d = (uint64_t)(*c->p - '0');
        if (val > (UINT64_MAX - d) / 10) {
            return VIBE_ASAR_ERR_BOUNDS;
        }
        val = val * 10 + d;
        saw_digit = 1;
        c->p++;
    }
    if (!saw_digit) {
        return VIBE_ASAR_ERR_BAD_JSON;
    }
    *out = val;
    return VIBE_ASAR_OK;
}

static int json_parse_bool(JsonCursor *c, int *out) {
    json_skip_ws(c);
    if (c->end - c->p >= 4 && memcmp(c->p, "true", 4) == 0) {
        c->p += 4;
        *out = 1;
        return VIBE_ASAR_OK;
    }
    if (c->end - c->p >= 5 && memcmp(c->p, "false", 5) == 0) {
        c->p += 5;
        *out = 0;
        return VIBE_ASAR_OK;
    }
    return VIBE_ASAR_ERR_BAD_JSON;
}

static int json_skip_value(JsonCursor *c, int depth) {
    char ch;
    int rc;
    if (depth > VIBE_ASAR_MAX_DEPTH) {
        return VIBE_ASAR_ERR_DEPTH;
    }
    json_skip_ws(c);
    if (c->p >= c->end) {
        return VIBE_ASAR_ERR_BAD_JSON;
    }
    ch = *c->p;
    if (ch == '"') {
        char *tmp = NULL;
        rc = json_parse_string_alloc(c, &tmp, NULL);
        free(tmp);
        return rc;
    }
    if (ch == '{') {
        c->p++;
        json_skip_ws(c);
        if (c->p < c->end && *c->p == '}') {
            c->p++;
            return VIBE_ASAR_OK;
        }
        for (;;) {
            char *k = NULL;
            rc = json_parse_string_alloc(c, &k, NULL);
            free(k);
            if (rc != VIBE_ASAR_OK) return rc;
            rc = json_expect_char(c, ':');
            if (rc != VIBE_ASAR_OK) return rc;
            rc = json_skip_value(c, depth + 1);
            if (rc != VIBE_ASAR_OK) return rc;
            json_skip_ws(c);
            if (c->p >= c->end) return VIBE_ASAR_ERR_BAD_JSON;
            if (*c->p == ',') {
                c->p++;
                continue;
            }
            if (*c->p == '}') {
                c->p++;
                return VIBE_ASAR_OK;
            }
            return VIBE_ASAR_ERR_BAD_JSON;
        }
    }
    if (ch == '[') {
        c->p++;
        json_skip_ws(c);
        if (c->p < c->end && *c->p == ']') {
            c->p++;
            return VIBE_ASAR_OK;
        }
        for (;;) {
            rc = json_skip_value(c, depth + 1);
            if (rc != VIBE_ASAR_OK) return rc;
            json_skip_ws(c);
            if (c->p >= c->end) return VIBE_ASAR_ERR_BAD_JSON;
            if (*c->p == ',') {
                c->p++;
                continue;
            }
            if (*c->p == ']') {
                c->p++;
                return VIBE_ASAR_OK;
            }
            return VIBE_ASAR_ERR_BAD_JSON;
        }
    }
    if (ch == 't') {
        int b = 0;
        return json_parse_bool(c, &b);
    }
    if (ch == 'f') {
        int b = 0;
        return json_parse_bool(c, &b);
    }
    if (ch == 'n') {
        if (c->end - c->p >= 4 && memcmp(c->p, "null", 4) == 0) {
            c->p += 4;
            return VIBE_ASAR_OK;
        }
        return VIBE_ASAR_ERR_BAD_JSON;
    }
    if (ch == '-' || (ch >= '0' && ch <= '9')) {
        if (*c->p == '-') c->p++;
        while (c->p < c->end && isdigit((unsigned char)*c->p)) c->p++;
        if (c->p < c->end && *c->p == '.') {
            c->p++;
            while (c->p < c->end && isdigit((unsigned char)*c->p)) c->p++;
        }
        if (c->p < c->end && (*c->p == 'e' || *c->p == 'E')) {
            c->p++;
            if (c->p < c->end && (*c->p == '+' || *c->p == '-')) c->p++;
            while (c->p < c->end && isdigit((unsigned char)*c->p)) c->p++;
        }
        return VIBE_ASAR_OK;
    }
    return VIBE_ASAR_ERR_BAD_JSON;
}

static int vibe_parse_u64_str(const char *s, uint64_t *out) {
    uint64_t val = 0;
    const char *p = s;
    if (!p || *p == '\0') {
        return VIBE_ASAR_ERR_BAD_JSON;
    }
    while (*p) {
        uint64_t d;
        if (*p < '0' || *p > '9') {
            return VIBE_ASAR_ERR_BAD_JSON;
        }
        d = (uint64_t)(*p - '0');
        if (val > (UINT64_MAX - d) / 10) {
            return VIBE_ASAR_ERR_BOUNDS;
        }
        val = val * 10 + d;
        p++;
    }
    *out = val;
    return VIBE_ASAR_OK;
}

static int vibe_asar_parse_node(
    VibeAsarArchive *ar,
    JsonCursor *c,
    const char *prefix,
    int depth
);

static int vibe_asar_parse_files_map(
    VibeAsarArchive *ar,
    JsonCursor *c,
    const char *prefix,
    int depth
) {
    int rc;
    if (depth > VIBE_ASAR_MAX_DEPTH) {
        return VIBE_ASAR_ERR_DEPTH;
    }
    rc = json_expect_char(c, '{');
    if (rc != VIBE_ASAR_OK) {
        return rc;
    }
    json_skip_ws(c);
    if (c->p < c->end && *c->p == '}') {
        c->p++;
        return VIBE_ASAR_OK;
    }
    for (;;) {
        char *name = NULL;
        size_t name_len = 0;
        char *full_path = NULL;
        size_t plen;

        rc = json_parse_string_alloc(c, &name, &name_len);
        if (rc != VIBE_ASAR_OK) {
            return rc;
        }
        if (!vibe_is_safe_segment(name, name_len)) {
            free(name);
            return VIBE_ASAR_ERR_BAD_PATH;
        }
        rc = json_expect_char(c, ':');
        if (rc != VIBE_ASAR_OK) {
            free(name);
            return rc;
        }

        if (prefix && prefix[0] != '\0') {
            plen = strlen(prefix);
            full_path = (char *)malloc(plen + 1 + name_len + 1);
            if (!full_path) {
                free(name);
                return VIBE_ASAR_ERR_OOM;
            }
            memcpy(full_path, prefix, plen);
            full_path[plen] = '/';
            memcpy(full_path + plen + 1, name, name_len);
            full_path[plen + 1 + name_len] = '\0';
        } else {
            full_path = vibe_strdup_n(name, name_len);
            if (!full_path) {
                free(name);
                return VIBE_ASAR_ERR_OOM;
            }
        }
        free(name);

        rc = vibe_asar_parse_node(ar, c, full_path, depth + 1);
        free(full_path);
        if (rc != VIBE_ASAR_OK) {
            return rc;
        }

        json_skip_ws(c);
        if (c->p >= c->end) {
            return VIBE_ASAR_ERR_BAD_JSON;
        }
        if (*c->p == ',') {
            c->p++;
            continue;
        }
        if (*c->p == '}') {
            c->p++;
            return VIBE_ASAR_OK;
        }
        return VIBE_ASAR_ERR_BAD_JSON;
    }
}

static int vibe_asar_parse_node(
    VibeAsarArchive *ar,
    JsonCursor *c,
    const char *prefix,
    int depth
) {
    int rc;
    int is_dir = 0;
    int has_size = 0;
    int has_offset = 0;
    int unpacked = 0;
    int executable = 0;
    uint64_t size = 0;
    uint64_t offset = 0;

    if (depth > VIBE_ASAR_MAX_DEPTH) {
        return VIBE_ASAR_ERR_DEPTH;
    }

    rc = json_expect_char(c, '{');
    if (rc != VIBE_ASAR_OK) {
        return rc;
    }
    json_skip_ws(c);
    if (c->p < c->end && *c->p == '}') {
        c->p++;
        return VIBE_ASAR_OK;
    }

    for (;;) {
        char *key = NULL;
        rc = json_parse_string_alloc(c, &key, NULL);
        if (rc != VIBE_ASAR_OK) {
            return rc;
        }
        rc = json_expect_char(c, ':');
        if (rc != VIBE_ASAR_OK) {
            free(key);
            return rc;
        }

        if (strcmp(key, "files") == 0) {
            free(key);
            is_dir = 1;
            rc = vibe_asar_parse_files_map(ar, c, prefix, depth + 1);
            if (rc != VIBE_ASAR_OK) {
                return rc;
            }
        } else if (strcmp(key, "size") == 0) {
            free(key);
            has_size = 1;
            rc = json_parse_u64(c, &size);
            if (rc != VIBE_ASAR_OK) {
                return rc;
            }
        } else if (strcmp(key, "offset") == 0) {
            free(key);
            json_skip_ws(c);
            if (c->p < c->end && *c->p == '"') {
                char *off_s = NULL;
                rc = json_parse_string_alloc(c, &off_s, NULL);
                if (rc != VIBE_ASAR_OK) {
                    return rc;
                }
                rc = vibe_parse_u64_str(off_s, &offset);
                free(off_s);
                if (rc != VIBE_ASAR_OK) {
                    return rc;
                }
            } else {
                rc = json_parse_u64(c, &offset);
                if (rc != VIBE_ASAR_OK) {
                    return rc;
                }
            }
            has_offset = 1;
        } else if (strcmp(key, "unpacked") == 0) {
            free(key);
            rc = json_parse_bool(c, &unpacked);
            if (rc != VIBE_ASAR_OK) {
                return rc;
            }
        } else if (strcmp(key, "executable") == 0) {
            free(key);
            rc = json_parse_bool(c, &executable);
            if (rc != VIBE_ASAR_OK) {
                return rc;
            }
        } else {
            free(key);
            rc = json_skip_value(c, depth + 1);
            if (rc != VIBE_ASAR_OK) {
                return rc;
            }
        }

        json_skip_ws(c);
        if (c->p >= c->end) {
            return VIBE_ASAR_ERR_BAD_JSON;
        }
        if (*c->p == ',') {
            c->p++;
            continue;
        }
        if (*c->p == '}') {
            c->p++;
            break;
        }
        return VIBE_ASAR_ERR_BAD_JSON;
    }

    if (!is_dir && prefix && prefix[0] != '\0') {
        if (!has_size) {
            return VIBE_ASAR_ERR_BAD_JSON;
        }
        if (!unpacked && !has_offset) {
            return VIBE_ASAR_ERR_BAD_JSON;
        }
        return vibe_asar_push_entry(ar, prefix, offset, size, unpacked, executable);
    }
    return VIBE_ASAR_OK;
}

/* -------------------------------------------------------------------------- */
/* Public ASAR API                                                            */
/* -------------------------------------------------------------------------- */

static int vibe_asar_open_mem(const uint8_t *buf, size_t len, VibeAsarArchive *out) {
    uint32_t data_size;
    uint32_t header_size;
    uint32_t payload_size;
    uint32_t json_len;
    uint64_t header_end;
    JsonCursor cur;
    int rc;

    if (!buf || !out) {
        return VIBE_ASAR_ERR_ARG;
    }
    memset(out, 0, sizeof(*out));

    if (len < 16) {
        return VIBE_ASAR_ERR_TRUNCATED;
    }

    data_size = vibe_read_le32(buf + 0);
    header_size = vibe_read_le32(buf + 4);
    payload_size = vibe_read_le32(buf + 8);
    json_len = vibe_read_le32(buf + 12);

    if (data_size != 4) {
        return VIBE_ASAR_ERR_BAD_HEADER;
    }
    if (header_size < 8) {
        return VIBE_ASAR_ERR_BAD_HEADER;
    }
    if (payload_size != header_size - 4) {
        return VIBE_ASAR_ERR_BAD_HEADER;
    }
    if (json_len == 0 || json_len > payload_size - 4) {
        return VIBE_ASAR_ERR_BAD_HEADER;
    }

    header_end = 8ULL + (uint64_t)header_size;
    if (header_end > (uint64_t)len) {
        return VIBE_ASAR_ERR_TRUNCATED;
    }
    if (16ULL + (uint64_t)json_len > header_end) {
        return VIBE_ASAR_ERR_BAD_HEADER;
    }

    out->data_size = data_size;
    out->header_size = header_size;
    out->payload_size = payload_size;
    out->json_len = json_len;
    out->data_base = header_end;
    out->raw = (uint8_t *)buf;
    out->raw_len = len;
    out->owns_raw = 0;

    cur.p = (const char *)(buf + 16);
    cur.end = (const char *)(buf + 16 + json_len);

    rc = vibe_asar_parse_node(out, &cur, "", 0);
    if (rc != VIBE_ASAR_OK) {
        vibe_asar_free(out);
        return rc;
    }
    json_skip_ws(&cur);
    if (cur.p != cur.end) {
        vibe_asar_free(out);
        return VIBE_ASAR_ERR_BAD_JSON;
    }
    return VIBE_ASAR_OK;
}

static int vibe_asar_open_file(const char *path, VibeAsarArchive *out) {
    FILE *fp;
    long sz;
    uint8_t *buf;
    size_t nread;
    int rc;

    if (!path || !out) {
        return VIBE_ASAR_ERR_ARG;
    }
    memset(out, 0, sizeof(*out));

    fp = fopen(path, "rb");
    if (!fp) {
        return VIBE_ASAR_ERR_IO;
    }
    if (fseek(fp, 0, SEEK_END) != 0) {
        fclose(fp);
        return VIBE_ASAR_ERR_IO;
    }
    sz = ftell(fp);
    if (sz < 0) {
        fclose(fp);
        return VIBE_ASAR_ERR_IO;
    }
    if (fseek(fp, 0, SEEK_SET) != 0) {
        fclose(fp);
        return VIBE_ASAR_ERR_IO;
    }
    buf = (uint8_t *)malloc((size_t)(sz > 0 ? sz : 1));
    if (!buf) {
        fclose(fp);
        return VIBE_ASAR_ERR_OOM;
    }
    nread = (sz > 0) ? fread(buf, 1, (size_t)sz, fp) : 0;
    fclose(fp);
    if (nread != (size_t)sz) {
        free(buf);
        return VIBE_ASAR_ERR_IO;
    }

    rc = vibe_asar_open_mem(buf, nread, out);
    if (rc != VIBE_ASAR_OK) {
        free(buf);
        return rc;
    }
    out->owns_raw = 1;
    return VIBE_ASAR_OK;
}

static const VibeAsarEntry *vibe_asar_find(const VibeAsarArchive *ar, const char *rel_path) {
    size_t i;
    if (!ar || !rel_path) {
        return NULL;
    }
    for (i = 0; i < ar->entry_count; i++) {
        if (strcmp(ar->entries[i].path, rel_path) == 0) {
            return &ar->entries[i];
        }
    }
    return NULL;
}

#ifdef VIBE_ASAR_LIB_ONLY
static int vibe_asar_read_entry(
    const VibeAsarArchive *ar,
    const VibeAsarEntry *e,
    uint8_t *out_buf,
    size_t out_cap,
    size_t *out_len
) {
    uint64_t start;
    if (!ar || !e || !out_len) {
        return VIBE_ASAR_ERR_ARG;
    }
    if (e->unpacked) {
        return VIBE_ASAR_ERR_NOT_FOUND;
    }
    if (ar->data_base > (uint64_t)ar->raw_len ||
        e->offset > (uint64_t)ar->raw_len - ar->data_base) {
        return VIBE_ASAR_ERR_BOUNDS;
    }
    start = ar->data_base + e->offset;
    if (e->size > (uint64_t)ar->raw_len - start) {
        return VIBE_ASAR_ERR_BOUNDS;
    }
    *out_len = (size_t)e->size;
    if (!out_buf) {
        return VIBE_ASAR_OK;
    }
    if (e->size > (uint64_t)out_cap) {
        return VIBE_ASAR_ERR_BOUNDS;
    }
    if (e->size > 0) {
        memcpy(out_buf, ar->raw + (size_t)start, (size_t)e->size);
    }
    return VIBE_ASAR_OK;
}
#endif /* VIBE_ASAR_LIB_ONLY */

static void vibe_copy_str(char *dst, size_t dst_sz, const char *src) {
    size_t n;
    if (dst_sz == 0) return;
    n = strlen(src);
    if (n >= dst_sz) n = dst_sz - 1;
    memcpy(dst, src, n);
    dst[n] = '\0';
}

static int vibe_asar_parse_package_json(const VibeAsarArchive *ar, VibeAsarPackageInfo *info) {
    const VibeAsarEntry *e;
    JsonCursor cur;
    int rc;

    if (!ar || !info) {
        return VIBE_ASAR_ERR_ARG;
    }
    memset(info, 0, sizeof(*info));

    e = vibe_asar_find(ar, "package.json");
    if (!e || e->unpacked) {
        return VIBE_ASAR_ERR_NOT_FOUND;
    }
    if (ar->data_base > (uint64_t)ar->raw_len ||
        e->offset > (uint64_t)ar->raw_len - ar->data_base ||
        e->size > (uint64_t)ar->raw_len - (ar->data_base + e->offset)) {
        return VIBE_ASAR_ERR_BOUNDS;
    }

    cur.p = (const char *)(ar->raw + (size_t)(ar->data_base + e->offset));
    cur.end = cur.p + (size_t)e->size;

    rc = json_expect_char(&cur, '{');
    if (rc != VIBE_ASAR_OK) {
        return rc;
    }
    json_skip_ws(&cur);
    if (cur.p < cur.end && *cur.p == '}') {
        return VIBE_ASAR_OK;
    }

    for (;;) {
        char *key = NULL;
        rc = json_parse_string_alloc(&cur, &key, NULL);
        if (rc != VIBE_ASAR_OK) {
            return rc;
        }
        rc = json_expect_char(&cur, ':');
        if (rc != VIBE_ASAR_OK) {
            free(key);
            return rc;
        }

        json_skip_ws(&cur);
        if (cur.p < cur.end && *cur.p == '"' &&
            (strcmp(key, "name") == 0 ||
             strcmp(key, "productName") == 0 ||
             strcmp(key, "version") == 0 ||
             strcmp(key, "description") == 0 ||
             strcmp(key, "main") == 0)) {
            char *val = NULL;
            rc = json_parse_string_alloc(&cur, &val, NULL);
            if (rc != VIBE_ASAR_OK) {
                free(key);
                return rc;
            }
            if (strcmp(key, "name") == 0) {
                vibe_copy_str(info->name, sizeof(info->name), val);
            } else if (strcmp(key, "productName") == 0) {
                vibe_copy_str(info->product_name, sizeof(info->product_name), val);
            } else if (strcmp(key, "version") == 0) {
                vibe_copy_str(info->version, sizeof(info->version), val);
            } else if (strcmp(key, "description") == 0) {
                vibe_copy_str(info->description, sizeof(info->description), val);
            } else if (strcmp(key, "main") == 0) {
                vibe_copy_str(info->main_entry, sizeof(info->main_entry), val);
            }
            free(val);
            free(key);
        } else {
            free(key);
            rc = json_skip_value(&cur, 1);
            if (rc != VIBE_ASAR_OK) {
                return rc;
            }
        }

        json_skip_ws(&cur);
        if (cur.p >= cur.end) {
            return VIBE_ASAR_ERR_BAD_JSON;
        }
        if (*cur.p == ',') {
            cur.p++;
            continue;
        }
        if (*cur.p == '}') {
            return VIBE_ASAR_OK;
        }
        return VIBE_ASAR_ERR_BAD_JSON;
    }
}

static int vibe_mkdir_one(const char *path) {
#ifdef _WIN32
    if (_mkdir(path) == 0 || errno == EEXIST) {
        return 0;
    }
    return -1;
#else
    if (mkdir(path, 0755) == 0 || errno == EEXIST) {
        return 0;
    }
    return -1;
#endif
}

static int vibe_mkdir_p(const char *dir) {
    char tmp[1024];
    size_t len;
    size_t i;

    len = strlen(dir);
    if (len == 0 || len >= sizeof(tmp)) {
        return -1;
    }
    memcpy(tmp, dir, len + 1);

    for (i = 1; i < len; i++) {
        if (tmp[i] == '/' || tmp[i] == '\\') {
            char saved = tmp[i];
            if (i == 2 && tmp[1] == ':') {
                continue;
            }
            tmp[i] = '\0';
            if (tmp[0] != '\0') {
                vibe_mkdir_one(tmp);
            }
            tmp[i] = saved;
        }
    }
    return vibe_mkdir_one(tmp);
}

static int vibe_asar_extract_entry(
    const VibeAsarArchive *ar,
    const VibeAsarEntry *e,
    const char *dest_dir,
    char *out_path,
    size_t out_path_cap
) {
    char full[1024];
    size_t dlen;
    size_t plen;
    size_t i;
    char *last_sep;
    FILE *fp;
    uint64_t start;

    if (!ar || !e || !dest_dir || e->unpacked) {
        return VIBE_ASAR_ERR_ARG;
    }
    dlen = strlen(dest_dir);
    plen = strlen(e->path);
    if (dlen + 1 + plen >= sizeof(full)) {
        return VIBE_ASAR_ERR_BAD_PATH;
    }
    memcpy(full, dest_dir, dlen);
    full[dlen] = '/';
    memcpy(full + dlen + 1, e->path, plen + 1);

#ifdef _WIN32
    for (i = 0; full[i]; i++) {
        if (full[i] == '/') full[i] = '\\';
    }
    last_sep = strrchr(full, '\\');
#else
    (void)i;
    last_sep = strrchr(full, '/');
#endif
    if (last_sep && last_sep != full) {
        char saved = *last_sep;
        *last_sep = '\0';
        vibe_mkdir_p(full);
        *last_sep = saved;
    }

    if (ar->data_base > (uint64_t)ar->raw_len ||
        e->offset > (uint64_t)ar->raw_len - ar->data_base ||
        e->size > (uint64_t)ar->raw_len - (ar->data_base + e->offset)) {
        return VIBE_ASAR_ERR_BOUNDS;
    }
    start = ar->data_base + e->offset;

    fp = fopen(full, "wb");
    if (!fp) {
        return VIBE_ASAR_ERR_IO;
    }
    if (e->size > 0) {
        if (fwrite(ar->raw + (size_t)start, 1, (size_t)e->size, fp) != (size_t)e->size) {
            fclose(fp);
            return VIBE_ASAR_ERR_IO;
        }
    }
    fclose(fp);

    if (out_path && out_path_cap > 0) {
        vibe_copy_str(out_path, out_path_cap, full);
    }
    return VIBE_ASAR_OK;
}

static int vibe_asar_extract_dir(
    const VibeAsarArchive *ar,
    const char *dest_dir,
    size_t max_files,
    size_t *extracted_count
) {
    size_t i;
    size_t count = 0;

    if (!ar || !dest_dir) {
        return VIBE_ASAR_ERR_ARG;
    }
    if (vibe_mkdir_p(dest_dir) != 0) {
        return VIBE_ASAR_ERR_IO;
    }
    for (i = 0; i < ar->entry_count; i++) {
        if (max_files > 0 && count >= max_files) {
            break;
        }
        if (ar->entries[i].unpacked) {
            continue;
        }
        if (vibe_asar_extract_entry(ar, &ar->entries[i], dest_dir, NULL, 0) == VIBE_ASAR_OK) {
            count++;
        }
    }
    if (extracted_count) {
        *extracted_count = count;
    }
    return VIBE_ASAR_OK;
}

/* -------------------------------------------------------------------------- */
/* Win32 GUI Host (only built when targeting Windows without LIB_ONLY)        */
/* -------------------------------------------------------------------------- */

#if defined(_WIN32) && !defined(VIBE_ASAR_LIB_ONLY)

/* Minimal COM GUIDs and vtable definitions for dynamic IWebBrowser2 hosting.
 * We never link ole32/oleaut32/shdocvw/mshtml statically so the EXE loads
 * cleanly on bare Windows NT 4.0 as well as 2000/XP/XP x64/Win7+.
 */

static const GUID VIBE_IID_IUnknown = {
    0x00000000, 0x0000, 0x0000, { 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46 }
};
static const GUID VIBE_IID_IOleObject = {
    0x00000112, 0x0000, 0x0000, { 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46 }
};
static const GUID VIBE_IID_IOleClientSite = {
    0x00000118, 0x0000, 0x0000, { 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46 }
};
static const GUID VIBE_IID_IOleWindow = {
    0x00000114, 0x0000, 0x0000, { 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46 }
};
static const GUID VIBE_IID_IOleInPlaceSite = {
    0x00000119, 0x0000, 0x0000, { 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46 }
};
static const GUID VIBE_IID_IOleInPlaceObject = {
    0x00000113, 0x0000, 0x0000, { 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46 }
};
static const GUID VIBE_IID_IOleInPlaceFrame = {
    0x00000116, 0x0000, 0x0000, { 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46 }
};
static const GUID VIBE_IID_IOleInPlaceUIWindow = {
    0x00000115, 0x0000, 0x0000, { 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46 }
};
static const GUID VIBE_CLSID_WebBrowser = {
    0x8856F961, 0x340A, 0x11D0, { 0xA9, 0x6B, 0x00, 0xC0, 0x4F, 0xD7, 0x05, 0xA2 }
};
static const GUID VIBE_IID_IWebBrowser2 = {
    0xD30C1661, 0xCDAF, 0x11D0, { 0x8A, 0x3E, 0x00, 0xC0, 0x4F, 0xC9, 0xE2, 0x6E }
};

#define VIBE_CLSCTX_INPROC_SERVER 1
#define VIBE_OLEIVERB_INPLACEACTIVATE (-5)
#define VIBE_OLECLOSE_NOSAVE 1

typedef HRESULT (WINAPI *PFN_OleInitialize)(void *);
typedef void (WINAPI *PFN_OleUninitialize)(void);
typedef HRESULT (WINAPI *PFN_OleSetContainedObject)(void *, BOOL);
typedef HRESULT (WINAPI *PFN_CoCreateInstance)(const GUID *, void *, DWORD, const GUID *, void **);
typedef wchar_t *(WINAPI *PFN_SysAllocString)(const wchar_t *);
typedef void (WINAPI *PFN_SysFreeString)(wchar_t *);

static int vibe_guid_eq(const GUID *a, const GUID *b) {
    return memcmp(a, b, sizeof(GUID)) == 0;
}

typedef struct VibeOleFrame {
    void **lpVtbl;
    HWND hwnd;
} VibeOleFrame;

typedef struct VibeOleSite {
    void **lpVtbl;
    void **lpInPlaceVtbl;
    LONG ref_count;
    HWND hwnd;
    VibeOleFrame frame;
} VibeOleSite;

/* Helper to read/call COM methods by vtable slot index */
#define COM_CALL0(obj, idx, ret) \
    (((ret (STDMETHODCALLTYPE *)(void *))((*(void ***)(obj))[idx]))(obj))
#define COM_CALL1(obj, idx, ret, t1, a1) \
    (((ret (STDMETHODCALLTYPE *)(void *, t1))((*(void ***)(obj))[idx]))(obj, a1))
#define COM_CALL2(obj, idx, ret, t1, a1, t2, a2) \
    (((ret (STDMETHODCALLTYPE *)(void *, t1, t2))((*(void ***)(obj))[idx]))(obj, a1, a2))
#define COM_CALL5(obj, idx, ret, t1, a1, t2, a2, t3, a3, t4, a4, t5, a5) \
    (((ret (STDMETHODCALLTYPE *)(void *, t1, t2, t3, t4, t5))((*(void ***)(obj))[idx]))(obj, a1, a2, a3, a4, a5))
#define COM_CALL6(obj, idx, ret, t1, a1, t2, a2, t3, a3, t4, a4, t5, a5, t6, a6) \
    (((ret (STDMETHODCALLTYPE *)(void *, t1, t2, t3, t4, t5, t6))((*(void ***)(obj))[idx]))(obj, a1, a2, a3, a4, a5, a6))

/* IOleInPlaceFrame stubs */
static HRESULT STDMETHODCALLTYPE frame_qi(void *self, const GUID *riid, void **ppv) {
    if (!ppv) {
        return E_POINTER;
    }
    *ppv = NULL;
    if (!riid) {
        return E_NOINTERFACE;
    }
    if (vibe_guid_eq(riid, &VIBE_IID_IUnknown) ||
        vibe_guid_eq(riid, &VIBE_IID_IOleWindow) ||
        vibe_guid_eq(riid, &VIBE_IID_IOleInPlaceUIWindow) ||
        vibe_guid_eq(riid, &VIBE_IID_IOleInPlaceFrame)) {
        *ppv = self;
        return S_OK;
    }
    return E_NOINTERFACE;
}
static ULONG STDMETHODCALLTYPE frame_addref(void *self) { (void)self; return 1; }
static ULONG STDMETHODCALLTYPE frame_release(void *self) { (void)self; return 1; }
static HRESULT STDMETHODCALLTYPE frame_get_window(void *self, HWND *phwnd) {
    if (!phwnd) {
        return E_POINTER;
    }
    *phwnd = ((VibeOleFrame *)self)->hwnd;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE frame_ctx_help(void *self, BOOL enter) { (void)self; (void)enter; return E_NOTIMPL; }
static HRESULT STDMETHODCALLTYPE frame_get_border(void *self, RECT *r) { (void)self; (void)r; return E_NOTIMPL; }
static HRESULT STDMETHODCALLTYPE frame_req_border(void *self, const RECT *r) { (void)self; (void)r; return E_NOTIMPL; }
static HRESULT STDMETHODCALLTYPE frame_set_border(void *self, const RECT *r) { (void)self; (void)r; return E_NOTIMPL; }
static HRESULT STDMETHODCALLTYPE frame_set_active(void *self, void *o, const wchar_t *n) { (void)self; (void)o; (void)n; return S_OK; }
static HRESULT STDMETHODCALLTYPE frame_insert_menus(void *self, HMENU h, void *w) { (void)self; (void)h; (void)w; return E_NOTIMPL; }
static HRESULT STDMETHODCALLTYPE frame_set_menu(void *self, HMENU h, void *o, HWND hwnd) { (void)self; (void)h; (void)o; (void)hwnd; return S_OK; }
static HRESULT STDMETHODCALLTYPE frame_remove_menus(void *self, HMENU h) { (void)self; (void)h; return E_NOTIMPL; }
static HRESULT STDMETHODCALLTYPE frame_set_status(void *self, const wchar_t *t) { (void)self; (void)t; return S_OK; }
static HRESULT STDMETHODCALLTYPE frame_enable_modeless(void *self, BOOL e) { (void)self; (void)e; return S_OK; }
static HRESULT STDMETHODCALLTYPE frame_translate_accel(void *self, MSG *m, WORD id) { (void)self; (void)m; (void)id; return E_NOTIMPL; }

static void *g_frame_vtbl[] = {
    (void *)frame_qi,
    (void *)frame_addref,
    (void *)frame_release,
    (void *)frame_get_window,
    (void *)frame_ctx_help,
    (void *)frame_get_border,
    (void *)frame_req_border,
    (void *)frame_set_border,
    (void *)frame_set_active,
    (void *)frame_insert_menus,
    (void *)frame_set_menu,
    (void *)frame_remove_menus,
    (void *)frame_set_status,
    (void *)frame_enable_modeless,
    (void *)frame_translate_accel
};

/* IOleClientSite stubs */
static HRESULT STDMETHODCALLTYPE site_qi(void *self, const GUID *riid, void **ppv) {
    VibeOleSite *s = (VibeOleSite *)self;
    if (!ppv) {
        return E_POINTER;
    }
    *ppv = NULL;
    if (!riid) {
        return E_NOINTERFACE;
    }
    if (vibe_guid_eq(riid, &VIBE_IID_IUnknown) || vibe_guid_eq(riid, &VIBE_IID_IOleClientSite)) {
        *ppv = s;
        InterlockedIncrement(&s->ref_count);
        return S_OK;
    }
    if (vibe_guid_eq(riid, &VIBE_IID_IOleWindow) || vibe_guid_eq(riid, &VIBE_IID_IOleInPlaceSite)) {
        *ppv = &s->lpInPlaceVtbl;
        InterlockedIncrement(&s->ref_count);
        return S_OK;
    }
    return E_NOINTERFACE;
}
static ULONG STDMETHODCALLTYPE site_addref(void *self) {
    VibeOleSite *s = (VibeOleSite *)self;
    return (ULONG)InterlockedIncrement(&s->ref_count);
}
static ULONG STDMETHODCALLTYPE site_release(void *self) {
    VibeOleSite *s = (VibeOleSite *)self;
    return (ULONG)InterlockedDecrement(&s->ref_count);
}
static HRESULT STDMETHODCALLTYPE site_save_object(void *self) { (void)self; return E_NOTIMPL; }
static HRESULT STDMETHODCALLTYPE site_get_moniker(void *self, DWORD a, DWORD b, void **c) {
    (void)self; (void)a; (void)b;
    if (c) *c = NULL;
    return E_NOTIMPL;
}
static HRESULT STDMETHODCALLTYPE site_get_container(void *self, void **c) {
    (void)self;
    if (!c) return E_POINTER;
    *c = NULL;
    return E_NOINTERFACE;
}
static HRESULT STDMETHODCALLTYPE site_show_object(void *self) { (void)self; return S_OK; }
static HRESULT STDMETHODCALLTYPE site_on_show_win(void *self, BOOL f) { (void)self; (void)f; return S_OK; }
static HRESULT STDMETHODCALLTYPE site_req_new_layout(void *self) { (void)self; return E_NOTIMPL; }

static void *g_site_vtbl[] = {
    (void *)site_qi,
    (void *)site_addref,
    (void *)site_release,
    (void *)site_save_object,
    (void *)site_get_moniker,
    (void *)site_get_container,
    (void *)site_show_object,
    (void *)site_on_show_win,
    (void *)site_req_new_layout
};

/* IOleInPlaceSite stubs (embedded inside VibeOleSite at &lpInPlaceVtbl) */
static VibeOleSite *site_from_inplace(void *self) {
    return (VibeOleSite *)((char *)self - offsetof(VibeOleSite, lpInPlaceVtbl));
}
static HRESULT STDMETHODCALLTYPE ips_qi(void *self, const GUID *riid, void **ppv) {
    return site_qi(site_from_inplace(self), riid, ppv);
}
static ULONG STDMETHODCALLTYPE ips_addref(void *self) {
    return site_addref(site_from_inplace(self));
}
static ULONG STDMETHODCALLTYPE ips_release(void *self) {
    return site_release(site_from_inplace(self));
}
static HRESULT STDMETHODCALLTYPE ips_get_window(void *self, HWND *phwnd) {
    if (!phwnd) {
        return E_POINTER;
    }
    *phwnd = site_from_inplace(self)->hwnd;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE ips_ctx_help(void *self, BOOL e) { (void)self; (void)e; return E_NOTIMPL; }
static HRESULT STDMETHODCALLTYPE ips_can_inplace(void *self) { (void)self; return S_OK; }
static HRESULT STDMETHODCALLTYPE ips_on_inplace_act(void *self) { (void)self; return S_OK; }
static HRESULT STDMETHODCALLTYPE ips_on_ui_act(void *self) { (void)self; return S_OK; }
static HRESULT STDMETHODCALLTYPE ips_get_win_ctx(
    void *self,
    void **pp_frame,
    void **pp_doc,
    RECT *pos,
    RECT *clip,
    void *frame_info
) {
    VibeOleSite *s = site_from_inplace(self);
    typedef struct {
        UINT cb;
        BOOL fMDIApp;
        HWND hwndFrame;
        HACCEL haccel;
        UINT cAccelEntries;
    } VibeOleFrameInfo;
    VibeOleFrameInfo *fi = (VibeOleFrameInfo *)frame_info;
    if (!pp_frame || !pp_doc || !pos || !clip) {
        return E_POINTER;
    }
    *pp_frame = &s->frame;
    *pp_doc = NULL;
    GetClientRect(s->hwnd, pos);
    GetClientRect(s->hwnd, clip);
    if (fi && fi->cb >= sizeof(VibeOleFrameInfo)) {
        fi->fMDIApp = FALSE;
        fi->hwndFrame = s->hwnd;
        fi->haccel = NULL;
        fi->cAccelEntries = 0;
    }
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE ips_scroll(void *self, SIZE s) { (void)self; (void)s; return E_NOTIMPL; }
static HRESULT STDMETHODCALLTYPE ips_on_ui_deact(void *self, BOOL u) { (void)self; (void)u; return S_OK; }
static HRESULT STDMETHODCALLTYPE ips_on_inplace_deact(void *self) { (void)self; return S_OK; }
static HRESULT STDMETHODCALLTYPE ips_discard_undo(void *self) { (void)self; return E_NOTIMPL; }
static HRESULT STDMETHODCALLTYPE ips_deact_undo(void *self) { (void)self; return E_NOTIMPL; }
static HRESULT STDMETHODCALLTYPE ips_on_pos_rect(void *self, const RECT *r) { (void)self; (void)r; return S_OK; }

static void *g_inplace_vtbl[] = {
    (void *)ips_qi,
    (void *)ips_addref,
    (void *)ips_release,
    (void *)ips_get_window,
    (void *)ips_ctx_help,
    (void *)ips_can_inplace,
    (void *)ips_on_inplace_act,
    (void *)ips_on_ui_act,
    (void *)ips_get_win_ctx,
    (void *)ips_scroll,
    (void *)ips_on_ui_deact,
    (void *)ips_on_inplace_deact,
    (void *)ips_discard_undo,
    (void *)ips_deact_undo,
    (void *)ips_on_pos_rect
};

/* Global app state */
typedef struct {
    VibeAsarArchive archive;
    VibeAsarPackageInfo pkg;
    char asar_path[MAX_PATH];
    char extract_dir[MAX_PATH];
    char html_path[MAX_PATH];
    char status_line[256];
    int has_archive;
    size_t extracted_count;
    int scroll_y;
    int total_lines;
    HFONT font_title;
    HFONT font_body;
    HFONT font_mono;

    /* Dynamic COM / WebBrowser2 state */
    HMODULE h_ole32;
    HMODULE h_oleaut32;
    HMODULE h_shdocvw;
    HMODULE h_mshtml;
    PFN_OleUninitialize pfn_ole_uninit;
    PFN_SysAllocString pfn_sys_alloc;
    PFN_SysFreeString pfn_sys_free;
    void *ole_obj;
    void *inplace_obj;
    void *web_browser;
    int ole_initialized;
    int client_site_set;
    int using_webbrowser;
    VibeOleSite site;
    VibeLoopbackServer loopback;
    int loopback_running;
    int supermium_launched;
    int coexec_dispatched;
} VibeAppState;

static VibeAppState g_app;

static void vibe_sanitize_name(const char *src, char *dst, size_t cap) {
    size_t i = 0;
    if (cap == 0) return;
    while (src && *src && i + 1 < cap) {
        unsigned char c = (unsigned char)*src++;
        if (isalnum(c) || c == '-' || c == '_' || c == '.') {
            dst[i++] = (char)c;
        } else {
            dst[i++] = '_';
        }
    }
    if (i == 0 && cap > 3) {
        memcpy(dst, "app", 4);
    } else {
        dst[i] = '\0';
    }
}

static void vibe_build_loopback_url(const VibeAppState *app, char *url, size_t cap) {
    const char *rel = app->html_path;
    size_t root_len = strlen(app->extract_dir);
    size_t i = 0;
    int n;

    if (root_len > 0 && strncmp(app->html_path, app->extract_dir, root_len) == 0) {
        rel = app->html_path + root_len;
        while (*rel == '\\' || *rel == '/') rel++;
    } else {
        const char *slash = strrchr(app->html_path, '\\');
        if (slash) rel = slash + 1;
    }
    n = snprintf(url, cap, "http://127.0.0.1:%u/", (unsigned)app->loopback.port);
    if (n < 0 || (size_t)n >= cap) {
        if (cap > 0) url[0] = '\0';
        return;
    }
    i = (size_t)n;
    while (*rel && i + 4 < cap) {
        char c = *rel++;
        if (c == '\\') {
            url[i++] = '/';
        } else if (c == ' ') {
            url[i++] = '%';
            url[i++] = '2';
            url[i++] = '0';
        } else {
            url[i++] = c;
        }
    }
    url[i] = '\0';
}

static void vibe_escape_html(const char *src, FILE *fp) {
    while (src && *src) {
        switch (*src) {
        case '&': fputs("&amp;", fp); break;
        case '<': fputs("&lt;", fp); break;
        case '>': fputs("&gt;", fp); break;
        case '"': fputs("&quot;", fp); break;
        default: fputc(*src, fp); break;
        }
        src++;
    }
}

static int vibe_write_launcher_html(VibeAppState *app) {
    char path[MAX_PATH];
    FILE *fp;
    size_t i;
    size_t show;
    const char *title;

    if (strlen(app->extract_dir) + 20 >= sizeof(path)) {
        return -1;
    }
    snprintf(path, sizeof(path), "%s\\vibe-index.html", app->extract_dir);
    fp = fopen(path, "wb");
    if (!fp) {
        return -1;
    }
    title = app->pkg.product_name[0] ? app->pkg.product_name :
            (app->pkg.name[0] ? app->pkg.name : "vibeOS Electron App");

    fputs("<!doctype html><html><head><meta charset=\"utf-8\"><title>", fp);
    vibe_escape_html(title, fp);
    fputs("</title><style>"
          "body{font-family:Tahoma,Arial,sans-serif;font-size:12px;margin:0;background:#ece9d8;color:#111;}"
          ".hdr{background:#1b3a5f;color:#fff;padding:12px 16px;}"
          ".hdr h1{font-size:18px;margin:0 0 4px 0;}"
          ".meta{padding:10px 16px;background:#fff;border-bottom:1px solid #bbb;}"
          ".list{padding:8px 16px;font-family:'Courier New',monospace;font-size:11px;}"
          "table{width:100%;border-collapse:collapse;}td{padding:2px 6px;border-bottom:1px solid #e0e0e0;}"
          "</style></head><body><div class=\"hdr\"><h1>", fp);
    vibe_escape_html(title, fp);
    fputs("</h1><div>", fp);
    vibe_escape_html(app->pkg.description[0] ? app->pkg.description : "ASAR Desktop Application", fp);
    fputs("</div></div><div class=\"meta\">", fp);
    fprintf(fp, "<b>Version:</b> %s &nbsp; <b>Main:</b> %s &nbsp; <b>Entries:</b> %lu &nbsp; <b>Extracted:</b> %lu",
            app->pkg.version[0] ? app->pkg.version : "n/a",
            app->pkg.main_entry[0] ? app->pkg.main_entry : "n/a",
            (unsigned long)app->archive.entry_count,
            (unsigned long)app->extracted_count);
    fputs("</div><div class=\"list\"><table>", fp);
    show = app->archive.entry_count < 200 ? app->archive.entry_count : 200;
    for (i = 0; i < show; i++) {
        fputs("<tr><td>", fp);
        vibe_escape_html(app->archive.entries[i].path, fp);
        fprintf(fp, "</td><td align=\"right\">%lu bytes%s</td></tr>",
                (unsigned long)app->archive.entries[i].size,
                app->archive.entries[i].unpacked ? " [unpacked]" : "");
    }
    if (app->archive.entry_count > show) {
        fprintf(fp, "<tr><td colspan=\"2\">... (%lu more entries)</td></tr>",
                (unsigned long)(app->archive.entry_count - show));
    }
    fputs("</table></div></body></html>", fp);
    fclose(fp);
    vibe_copy_str(app->html_path, sizeof(app->html_path), path);
    return 0;
}

static void vibe_find_html_entry(VibeAppState *app) {
    static const char *candidates[] = {
        "index.html",
        "dist/index.html",
        "build/index.html",
        "renderer/index.html",
        "public/index.html",
        NULL
    };
    size_t i;
    size_t main_len = strlen(app->pkg.main_entry);

    app->html_path[0] = '\0';
    if (main_len > 5 &&
        (_stricmp(app->pkg.main_entry + main_len - 5, ".html") == 0 ||
         _stricmp(app->pkg.main_entry + main_len - 4, ".htm") == 0)) {
        const VibeAsarEntry *e = vibe_asar_find(&app->archive, app->pkg.main_entry);
        if (e && !e->unpacked) {
            snprintf(app->html_path, sizeof(app->html_path), "%s\\%s", app->extract_dir, e->path);
            return;
        }
    }
    for (i = 0; candidates[i]; i++) {
        const VibeAsarEntry *e = vibe_asar_find(&app->archive, candidates[i]);
        if (e && !e->unpacked) {
            snprintf(app->html_path, sizeof(app->html_path), "%s\\%s", app->extract_dir, e->path);
            return;
        }
    }
    if (app->has_archive) {
        vibe_write_launcher_html(app);
    }
}

static int vibe_has_ci(const char *hay, const char *ndl) {
    if (!hay || !ndl) return 0;
    for (; *hay; hay++) {
        const char *h = hay;
        const char *n = ndl;
        for (; *n && *h; h++, n++) {
            char a = (*h >= 'A' && *h <= 'Z') ? (char)(*h + 32) : *h;
            char b = (*n >= 'A' && *n <= 'Z') ? (char)(*n + 32) : *n;
            if (a != b) break;
        }
        if (!*n) return 1;
    }
    return 0;
}

static const char *vibe_detect_app_in_str(const char *s) {
    if (!s || !s[0]) return NULL;
    if (vibe_has_ci(s, "claude")) return "claude";
    if (vibe_has_ci(s, "antigravity") || vibe_has_ci(s, "jetski")) return "antigravity";
    if (vibe_has_ci(s, "cursor")) return "cursor";
    if (vibe_has_ci(s, "vscode") || vibe_has_ci(s, "vs code") || vibe_has_ci(s, "visual studio code")) {
        return "vscode";
    }
    return NULL;
}

static const char *vibe_detect_coexec_app_id(const VibeAppState *app) {
    const char *id;
    /* Check explicit ASAR path/argv first so a mismatched package.json never hijacks Claude -> VS Code. */
    id = vibe_detect_app_in_str(app->asar_path);
    if (id) return id;
    id = vibe_detect_app_in_str(app->pkg.name);
    if (id) return id;
    return vibe_detect_app_in_str(app->pkg.product_name);
}

static const char *vibe_display_title_for_app_id(const char *app_id) {
    if (!app_id) return NULL;
    if (strcmp(app_id, "claude") == 0) return "Claude";
    if (strcmp(app_id, "antigravity") == 0) return "Antigravity";
    if (strcmp(app_id, "cursor") == 0) return "Cursor";
    if (strcmp(app_id, "vscode") == 0) return "VS Code";
    return NULL;
}

#if defined(__i386__)
static EXCEPTION_DISPOSITION __cdecl vibe_coexec_seh(
    EXCEPTION_RECORD *rec,
    void *frame,
    CONTEXT *ctx,
    void *disp
) {
    (void)rec;
    (void)disp;
    ctx->Eip = ((DWORD *)frame)[2];
    return ExceptionContinueExecution;
}

static void vibe_emit_coexec_port(const char *app_id) {
    volatile struct {
        DWORD next;
        DWORD handler;
        DWORD recover_eip;
    } reg;
    DWORD saved_next = 0;

    if (!app_id || !*app_id) return;
    reg.handler = (DWORD)(void *)vibe_coexec_seh;
    /* Wrap OUT 0x051B in an FS:[0] SEH frame so Ring-3 NT never raises a crash dialog on IOPB deny. */
    __asm__ __volatile__(
        "movl $2f, %[rec]\n\t"
        "movl %%fs:0, %[tmp]\n\t"
        "movl %[tmp], %[nxt]\n\t"
        "movl %[regp], %%fs:0\n\t"
        "cld\n\t"
        "movl %[ptr], %%esi\n\t"
        "movw $0x051B, %%dx\n\t"
        "1:\n\t"
        "lodsb\n\t"
        "outb %%al, %%dx\n\t"
        "testb %%al, %%al\n\t"
        "jnz 1b\n\t"
        "2:\n\t"
        "movl %[tmp], %%fs:0\n\t"
        : [tmp] "=&r"(saved_next), [nxt] "=m"(reg.next), [rec] "=m"(reg.recover_eip)
        : [regp] "r"(&reg), [ptr] "r"(app_id)
        : "eax", "edx", "esi", "cc", "memory"
    );
}
#elif defined(__x86_64__)
typedef PVOID (WINAPI *PFN_AddVeh)(ULONG, PVECTORED_EXCEPTION_HANDLER);
typedef ULONG (WINAPI *PFN_RemoveVeh)(PVOID);
static volatile DWORD64 g_coexec_recover_rip = 0;

static LONG CALLBACK vibe_coexec_veh(PEXCEPTION_POINTERS ep) {
    if (ep && ep->ExceptionRecord &&
        ep->ExceptionRecord->ExceptionCode == EXCEPTION_PRIV_INSTRUCTION &&
        g_coexec_recover_rip != 0) {
        ep->ContextRecord->Rip = g_coexec_recover_rip;
        return EXCEPTION_CONTINUE_EXECUTION;
    }
    return EXCEPTION_CONTINUE_SEARCH;
}

static void vibe_emit_coexec_port(const char *app_id) {
    HMODULE h_k32;
    PFN_AddVeh pfn_add;
    PFN_RemoveVeh pfn_rm;
    PVOID handle;

    if (!app_id || !*app_id) return;
    h_k32 = GetModuleHandleA("kernel32.dll");
    pfn_add = h_k32 ? (PFN_AddVeh)(void *)GetProcAddress(h_k32, "AddVectoredExceptionHandler") : NULL;
    pfn_rm = h_k32 ? (PFN_RemoveVeh)(void *)GetProcAddress(h_k32, "RemoveVectoredExceptionHandler") : NULL;
    if (!pfn_add || !pfn_rm) return;
    handle = pfn_add(1, vibe_coexec_veh);
    if (!handle) return;
    __asm__ __volatile__(
        "lea 2f(%%rip), %%rax\n\t"
        "movq %%rax, %[rec]\n\t"
        "cld\n\t"
        "movq %[ptr], %%rsi\n\t"
        "movw $0x051B, %%dx\n\t"
        "1:\n\t"
        "lodsb\n\t"
        "outb %%al, %%dx\n\t"
        "testb %%al, %%al\n\t"
        "jnz 1b\n\t"
        "2:\n\t"
        "movq $0, %[rec]\n\t"
        : [rec] "=m"(g_coexec_recover_rip)
        : [ptr] "r"(app_id)
        : "rax", "rdx", "rsi", "cc", "memory"
    );
    pfn_rm(handle);
}
#else
static void vibe_emit_coexec_port(const char *app_id) {
    (void)app_id;
}
#endif

static int vibe_try_coexec_fallback(HWND hwnd, VibeAppState *app) {
    const char *coexec_id;
    if (app->supermium_launched || app->coexec_dispatched) return 0;
    coexec_id = vibe_detect_coexec_app_id(app);
    if (!coexec_id) return 0;
    app->coexec_dispatched = 1;
    snprintf(app->status_line, sizeof(app->status_line),
             "Engine: Host co-exec dispatch (%s via port 0x051B)", coexec_id);
    vibe_emit_coexec_port(coexec_id);
    PostMessageA(hwnd, WM_CLOSE, 0, 0);
    return 1;
}

static void vibe_cleanup_webbrowser(VibeAppState *app);

static int vibe_try_init_webbrowser(HWND hwnd, VibeAppState *app) {
    PFN_OleInitialize pfn_ole_init;
    PFN_OleSetContainedObject pfn_set_contained;
    PFN_CoCreateInstance pfn_co_create;
    HRESULT hr;
    RECT rc;
    char url[MAX_PATH + 64];
    wchar_t wurl[MAX_PATH + 64];
    wchar_t *bstr_url = NULL;
    VARIANT v_empty;
    int wlen;

    if (!app->html_path[0]) {
        if (vibe_try_coexec_fallback(hwnd, app)) {
            return 0;
        }
        vibe_copy_str(app->status_line, sizeof(app->status_line),
                      "Engine: Native Win32 GDI fallback (no HTML entry)");
        return 0;
    }

    app->h_ole32 = LoadLibraryA("ole32.dll");
    app->h_oleaut32 = LoadLibraryA("oleaut32.dll");
    app->h_shdocvw = LoadLibraryA("shdocvw.dll");
    app->h_mshtml = LoadLibraryA("mshtml.dll");

    if (!app->h_ole32 || !app->h_oleaut32 || (!app->h_shdocvw && !app->h_mshtml)) {
        vibe_cleanup_webbrowser(app);
        if (vibe_try_coexec_fallback(hwnd, app)) {
            return 0;
        }
        vibe_copy_str(app->status_line, sizeof(app->status_line),
                      "Engine: Native Win32 GDI fallback (mshtml/shdocvw unavailable)");
        return 0;
    }

    pfn_ole_init = (PFN_OleInitialize)(void *)GetProcAddress(app->h_ole32, "OleInitialize");
    pfn_set_contained = (PFN_OleSetContainedObject)(void *)GetProcAddress(app->h_ole32, "OleSetContainedObject");
    app->pfn_ole_uninit = (PFN_OleUninitialize)(void *)GetProcAddress(app->h_ole32, "OleUninitialize");
    pfn_co_create = (PFN_CoCreateInstance)(void *)GetProcAddress(app->h_ole32, "CoCreateInstance");
    app->pfn_sys_alloc = (PFN_SysAllocString)(void *)GetProcAddress(app->h_oleaut32, "SysAllocString");
    app->pfn_sys_free = (PFN_SysFreeString)(void *)GetProcAddress(app->h_oleaut32, "SysFreeString");

    if (!pfn_ole_init || !pfn_co_create || !app->pfn_sys_alloc || !app->pfn_sys_free) {
        vibe_copy_str(app->status_line, sizeof(app->status_line),
                      "Engine: Native Win32 GDI fallback (COM exports missing)");
        vibe_cleanup_webbrowser(app);
        return 0;
    }

    hr = pfn_ole_init(NULL);
    if (FAILED(hr)) {
        snprintf(app->status_line, sizeof(app->status_line),
                 "Engine: Native Win32 GDI fallback (OleInitialize 0x%08lX)",
                 (unsigned long)hr);
        vibe_cleanup_webbrowser(app);
        return 0;
    }
    app->ole_initialized = 1;

    hr = pfn_co_create(&VIBE_CLSID_WebBrowser, NULL, VIBE_CLSCTX_INPROC_SERVER,
                       &VIBE_IID_IOleObject, &app->ole_obj);
    if (FAILED(hr) || !app->ole_obj) {
        snprintf(app->status_line, sizeof(app->status_line),
                 "Engine: Native Win32 GDI fallback (CLSID_WebBrowser 0x%08lX)",
                 (unsigned long)hr);
        vibe_cleanup_webbrowser(app);
        return 0;
    }

    memset(&app->site, 0, sizeof(app->site));
    app->site.lpVtbl = g_site_vtbl;
    app->site.lpInPlaceVtbl = g_inplace_vtbl;
    app->site.ref_count = 1;
    app->site.hwnd = hwnd;
    app->site.frame.lpVtbl = g_frame_vtbl;
    app->site.frame.hwnd = hwnd;

    /* IOleObject::SetClientSite (vtable slot 3) */
    hr = COM_CALL1(app->ole_obj, 3, HRESULT, void *, &app->site);
    if (FAILED(hr)) {
        snprintf(app->status_line, sizeof(app->status_line),
                 "Engine: Native Win32 GDI fallback (SetClientSite 0x%08lX)",
                 (unsigned long)hr);
        vibe_cleanup_webbrowser(app);
        return 0;
    }
    app->client_site_set = 1;

    if (pfn_set_contained) {
        pfn_set_contained(app->ole_obj, TRUE);
    }

    GetClientRect(hwnd, &rc);
    /* IOleObject::DoVerb (vtable slot 11) */
    hr = COM_CALL6(app->ole_obj, 11, HRESULT,
                   LONG, VIBE_OLEIVERB_INPLACEACTIVATE,
                   MSG *, NULL,
                   void *, &app->site,
                   LONG, 0,
                   HWND, hwnd,
                   const RECT *, &rc);
    if (FAILED(hr)) {
        snprintf(app->status_line, sizeof(app->status_line),
                 "Engine: Native Win32 GDI fallback (DoVerb 0x%08lX)",
                 (unsigned long)hr);
        vibe_cleanup_webbrowser(app);
        return 0;
    }

    /* QueryInterface IOleInPlaceObject */
    hr = COM_CALL2(app->ole_obj, 0, HRESULT, const GUID *, &VIBE_IID_IOleInPlaceObject, void **, &app->inplace_obj);
    if (SUCCEEDED(hr) && app->inplace_obj) {
        /* IOleInPlaceObject::SetObjectRects (vtable slot 7) */
        COM_CALL2(app->inplace_obj, 7, HRESULT, const RECT *, &rc, const RECT *, &rc);
    }

    /* QueryInterface IWebBrowser2 */
    hr = COM_CALL2(app->ole_obj, 0, HRESULT, const GUID *, &VIBE_IID_IWebBrowser2, void **, &app->web_browser);
    if (FAILED(hr) || !app->web_browser) {
        snprintf(app->status_line, sizeof(app->status_line),
                 "Engine: Native Win32 GDI fallback (IWebBrowser2 0x%08lX)",
                 (unsigned long)hr);
        vibe_cleanup_webbrowser(app);
        return 0;
    }

    /* Start embedded loopback HTTP/1.0 server so Trident never sees file:///
     * (which triggers IE6 Local Machine Zone lockdown and File Download dialogs). */
    if (!app->loopback_running) {
        if (vibe_loopback_start(&app->loopback, app->extract_dir) != 0) {
            vibe_copy_str(app->status_line, sizeof(app->status_line),
                          "Engine: Native Win32 GDI fallback (loopback HTTP failed)");
            vibe_cleanup_webbrowser(app);
            return 0;
        }
        app->loopback_running = 1;
    }

    vibe_build_loopback_url(app, url, sizeof(url));

    /* Optional: if Supermium (Chromium for XP) is installed, launch in --app= mode. */
    {
        char supermium_exe[MAX_PATH];
        if (!app->supermium_launched && vibe_find_supermium_exe(supermium_exe, sizeof(supermium_exe))) {
            char cmdline[MAX_PATH + 1024];
            STARTUPINFOA si;
            PROCESS_INFORMATION pi;
            snprintf(cmdline, sizeof(cmdline), "\"%s\" --app=%s", supermium_exe, url);
            memset(&si, 0, sizeof(si));
            si.cb = sizeof(si);
            memset(&pi, 0, sizeof(pi));
            if (CreateProcessA(supermium_exe, cmdline, NULL, NULL, FALSE, 0, NULL, NULL, &si, &pi)) {
                CloseHandle(pi.hThread);
                CloseHandle(pi.hProcess);
                app->supermium_launched = 1;
                snprintf(app->status_line, sizeof(app->status_line),
                         "Engine: Supermium --app=%s", url);
                return 0;
            }
        }
    }

    wlen = MultiByteToWideChar(CP_ACP, 0, url, -1, wurl, (int)(sizeof(wurl) / sizeof(wurl[0])));
    if (wlen <= 0) {
        vibe_copy_str(app->status_line, sizeof(app->status_line),
                      "Engine: Native Win32 GDI fallback (URL conversion failed)");
        vibe_cleanup_webbrowser(app);
        return 0;
    }

    bstr_url = app->pfn_sys_alloc(wurl);
    if (!bstr_url) {
        vibe_copy_str(app->status_line, sizeof(app->status_line),
                      "Engine: Native Win32 GDI fallback (SysAllocString failed)");
        vibe_cleanup_webbrowser(app);
        return 0;
    }

    /* Pass initialized VT_EMPTY VARIANTs instead of NULL pointers; older
     * XP SP3 shdocvw/mshtml builds may dereference optional VARIANT args. */
    memset(&v_empty, 0, sizeof(v_empty));
    v_empty.vt = VT_EMPTY;

    /* IWebBrowser2::Navigate (vtable slot 11) */
    hr = COM_CALL5(app->web_browser, 11, HRESULT,
                   wchar_t *, bstr_url,
                   VARIANT *, &v_empty,
                   VARIANT *, &v_empty,
                   VARIANT *, &v_empty,
                   VARIANT *, &v_empty);
    app->pfn_sys_free(bstr_url);
    if (FAILED(hr)) {
        snprintf(app->status_line, sizeof(app->status_line),
                 "Engine: Native Win32 GDI fallback (Navigate 0x%08lX)",
                 (unsigned long)hr);
        vibe_cleanup_webbrowser(app);
        return 0;
    }

    app->using_webbrowser = 1;
    snprintf(app->status_line, sizeof(app->status_line),
             "Engine: IWebBrowser2 loopback (%s)", url);
    return 1;
}

static void vibe_cleanup_webbrowser(VibeAppState *app) {
    if (app->web_browser) {
        COM_CALL0(app->web_browser, 2, ULONG);
        app->web_browser = NULL;
    }
    if (app->inplace_obj) {
        /* IOleInPlaceObject::InPlaceDeactivate (vtable slot 5) */
        COM_CALL0(app->inplace_obj, 5, HRESULT);
        COM_CALL0(app->inplace_obj, 2, ULONG);
        app->inplace_obj = NULL;
    }
    if (app->ole_obj) {
        /* IOleObject::Close (vtable slot 6) */
        COM_CALL1(app->ole_obj, 6, HRESULT, DWORD, VIBE_OLECLOSE_NOSAVE);
        if (app->client_site_set) {
            /* IOleObject::SetClientSite(NULL) (vtable slot 3) */
            COM_CALL1(app->ole_obj, 3, HRESULT, void *, NULL);
            app->client_site_set = 0;
        }
        COM_CALL0(app->ole_obj, 2, ULONG);
        app->ole_obj = NULL;
    }
    if (app->ole_initialized && app->pfn_ole_uninit) {
        app->pfn_ole_uninit();
    }
    app->ole_initialized = 0;
    app->pfn_ole_uninit = NULL;
    app->pfn_sys_alloc = NULL;
    app->pfn_sys_free = NULL;
    if (app->h_mshtml) { FreeLibrary(app->h_mshtml); app->h_mshtml = NULL; }
    if (app->h_shdocvw) { FreeLibrary(app->h_shdocvw); app->h_shdocvw = NULL; }
    if (app->h_oleaut32) { FreeLibrary(app->h_oleaut32); app->h_oleaut32 = NULL; }
    if (app->h_ole32) { FreeLibrary(app->h_ole32); app->h_ole32 = NULL; }
    if (app->loopback_running && !app->supermium_launched) {
        vibe_loopback_stop(&app->loopback);
        app->loopback_running = 0;
    }
    app->using_webbrowser = 0;
}

static void vibe_paint_gdi(HWND hwnd, HDC hdc, VibeAppState *app) {
    RECT rc;
    RECT banner;
    HBRUSH br_bg;
    HBRUSH br_banner;
    HBRUSH br_card;
    HPEN pen_rule;
    HFONT old_font;
    char line[512];
    int y;
    int line_h = 16;
    size_t i;
    size_t first;
    size_t max_vis;

    if (app->coexec_dispatched) return;

    GetClientRect(hwnd, &rc);

    br_bg = CreateSolidBrush(RGB(236, 233, 216));
    br_banner = CreateSolidBrush(RGB(27, 58, 95));
    br_card = CreateSolidBrush(RGB(255, 255, 255));
    pen_rule = CreatePen(PS_SOLID, 1, RGB(180, 180, 180));

    FillRect(hdc, &rc, br_bg);

    banner.left = 0;
    banner.top = 0;
    banner.right = rc.right;
    banner.bottom = 58;
    FillRect(hdc, &banner, br_banner);

    SetBkMode(hdc, TRANSPARENT);
    old_font = (HFONT)SelectObject(hdc, app->font_title);
    SetTextColor(hdc, RGB(255, 255, 255));
    snprintf(line, sizeof(line), "%s",
             app->pkg.product_name[0] ? app->pkg.product_name :
             (app->pkg.name[0] ? app->pkg.name : "vibeOS Electron Host"));
    TextOutA(hdc, 14, 10, line, (int)strlen(line));

    SelectObject(hdc, app->font_body);
    SetTextColor(hdc, RGB(215, 228, 245));
    snprintf(line, sizeof(line), "%s",
             app->pkg.description[0] ? app->pkg.description :
             (app->has_archive ? "Native Win32 ASAR Package Host" : "No ASAR package loaded"));
    TextOutA(hdc, 14, 34, line, (int)strlen(line));

    /* Metadata card */
    {
        RECT card = { 12, 68, rc.right - 12, 152 };
        FillRect(hdc, &card, br_card);
        FrameRect(hdc, &card, (HBRUSH)GetStockObject(GRAY_BRUSH));
    }

    SetTextColor(hdc, RGB(20, 20, 20));
    snprintf(line, sizeof(line), "Package: %s   Version: %s   Main: %s",
             app->pkg.name[0] ? app->pkg.name : "(none)",
             app->pkg.version[0] ? app->pkg.version : "(none)",
             app->pkg.main_entry[0] ? app->pkg.main_entry : "(none)");
    TextOutA(hdc, 22, 78, line, (int)strlen(line));

    snprintf(line, sizeof(line), "ASAR: %s", app->asar_path[0] ? app->asar_path : "(none)");
    TextOutA(hdc, 22, 96, line, (int)strlen(line));

    snprintf(line, sizeof(line), "Extracted (%lu/%lu entries) to: %s",
             (unsigned long)app->extracted_count,
             (unsigned long)app->archive.entry_count,
             app->extract_dir[0] ? app->extract_dir : "(none)");
    TextOutA(hdc, 22, 114, line, (int)strlen(line));

    SetTextColor(hdc, RGB(40, 90, 40));
    TextOutA(hdc, 22, 132, app->status_line, (int)strlen(app->status_line));

    /* File tree card */
    {
        RECT tree = { 12, 162, rc.right - 12, rc.bottom - 12 };
        FillRect(hdc, &tree, br_card);
        FrameRect(hdc, &tree, (HBRUSH)GetStockObject(GRAY_BRUSH));
        y = tree.top + 8;
        SelectObject(hdc, app->font_mono);
        SetTextColor(hdc, RGB(30, 30, 30));

        if (!app->has_archive) {
            TextOutA(hdc, 22, y, "Usage: vibe_electron_win32.exe <path-to-app.asar>", 49);
        } else {
            max_vis = (size_t)((tree.bottom - tree.top - 16) / line_h);
            first = (size_t)(app->scroll_y > 0 ? app->scroll_y : 0);
            for (i = 0; i < max_vis && (first + i) < app->archive.entry_count; i++) {
                const VibeAsarEntry *e = &app->archive.entries[first + i];
                snprintf(line, sizeof(line), "%8lu  %s%s",
                         (unsigned long)e->size,
                         e->path,
                         e->unpacked ? " [unpacked]" : "");
                TextOutA(hdc, 20, y, line, (int)strlen(line));
                y += line_h;
            }
        }
    }

    SelectObject(hdc, old_font);
    DeleteObject(pen_rule);
    DeleteObject(br_card);
    DeleteObject(br_banner);
    DeleteObject(br_bg);
}

static void vibe_scroll_by(HWND hwnd, int delta) {
    int max_scroll = (int)g_app.archive.entry_count - 1;
    if (max_scroll < 0) max_scroll = 0;
    g_app.scroll_y += delta;
    if (g_app.scroll_y < 0) g_app.scroll_y = 0;
    if (g_app.scroll_y > max_scroll) g_app.scroll_y = max_scroll;
    InvalidateRect(hwnd, NULL, FALSE);
}

static LRESULT CALLBACK vibe_wndproc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    switch (msg) {
    case WM_CREATE:
        g_app.font_title = CreateFontA(20, 0, 0, 0, FW_BOLD, FALSE, FALSE, FALSE,
                                       DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                                       DEFAULT_QUALITY, DEFAULT_PITCH | FF_SWISS, "Tahoma");
        g_app.font_body = CreateFontA(13, 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE,
                                      DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                                      DEFAULT_QUALITY, DEFAULT_PITCH | FF_SWISS, "Tahoma");
        g_app.font_mono = CreateFontA(13, 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE,
                                      DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                                      DEFAULT_QUALITY, FIXED_PITCH | FF_MODERN, "Courier New");
        if (!vibe_try_init_webbrowser(hwnd, &g_app) && !g_app.supermium_launched) {
            vibe_try_coexec_fallback(hwnd, &g_app);
        }
        return 0;

    case WM_SIZE:
        if (g_app.using_webbrowser && g_app.inplace_obj) {
            RECT rc;
            GetClientRect(hwnd, &rc);
            COM_CALL2(g_app.inplace_obj, 7, HRESULT, const RECT *, &rc, const RECT *, &rc);
        } else {
            InvalidateRect(hwnd, NULL, FALSE);
        }
        return 0;

    case WM_PAINT: {
        PAINTSTRUCT ps;
        HDC hdc = BeginPaint(hwnd, &ps);
        if (!g_app.using_webbrowser) {
            vibe_paint_gdi(hwnd, hdc, &g_app);
        }
        EndPaint(hwnd, &ps);
        return 0;
    }

    case WM_MOUSEWHEEL: {
        int z = GET_WHEEL_DELTA_WPARAM(wp);
        vibe_scroll_by(hwnd, z > 0 ? -3 : 3);
        return 0;
    }

    case WM_KEYDOWN:
        switch (wp) {
        case VK_UP:    vibe_scroll_by(hwnd, -1); break;
        case VK_DOWN:  vibe_scroll_by(hwnd, 1); break;
        case VK_PRIOR: vibe_scroll_by(hwnd, -12); break;
        case VK_NEXT:  vibe_scroll_by(hwnd, 12); break;
        case VK_HOME:  g_app.scroll_y = 0; InvalidateRect(hwnd, NULL, FALSE); break;
        case VK_END:   vibe_scroll_by(hwnd, (int)g_app.archive.entry_count); break;
        case VK_ESCAPE: PostMessageA(hwnd, WM_CLOSE, 0, 0); break;
        default: break;
        }
        return 0;

    case WM_DESTROY:
        vibe_cleanup_webbrowser(&g_app);
        if (g_app.font_title) DeleteObject(g_app.font_title);
        if (g_app.font_body) DeleteObject(g_app.font_body);
        if (g_app.font_mono) DeleteObject(g_app.font_mono);
        PostQuitMessage(0);
        return 0;

    default:
        return DefWindowProcA(hwnd, msg, wp, lp);
    }
}

static void vibe_parse_cmdline_path(const char *cmdline, char *out, size_t cap) {
    const char *p = cmdline;
    size_t i = 0;
    if (!p || cap == 0) {
        if (cap > 0) out[0] = '\0';
        return;
    }
    while (*p == ' ' || *p == '\t') p++;
    if (*p == '"') {
        p++;
        while (*p && *p != '"' && i + 1 < cap) {
            out[i++] = *p++;
        }
    } else {
        while (*p && *p != ' ' && *p != '\t' && i + 1 < cap) {
            out[i++] = *p++;
        }
    }
    out[i] = '\0';
}

static int vibe_file_exists(const char *path) {
    DWORD attr = GetFileAttributesA(path);
    return (attr != INVALID_FILE_ATTRIBUTES) && !(attr & FILE_ATTRIBUTE_DIRECTORY);
}

static void vibe_resolve_default_asar(char *out, size_t cap) {
    char exe[MAX_PATH];
    char *slash;
    char cand[MAX_PATH];
    if (GetModuleFileNameA(NULL, exe, sizeof(exe)) == 0) {
        out[0] = '\0';
        return;
    }
    slash = strrchr(exe, '\\');
    if (slash) {
        *slash = '\0';
    }
    snprintf(cand, sizeof(cand), "%s\\app.asar", exe);
    if (vibe_file_exists(cand)) {
        vibe_copy_str(out, cap, cand);
        return;
    }
    snprintf(cand, sizeof(cand), "%s\\resources\\app.asar", exe);
    if (vibe_file_exists(cand)) {
        vibe_copy_str(out, cap, cand);
        return;
    }
    out[0] = '\0';
}

int WINAPI WinMain(HINSTANCE hInst, HINSTANCE hPrev, LPSTR lpCmdLine, int nCmdShow) {
    WNDCLASSA wc;
    HWND hwnd;
    MSG msg;
    char temp_dir[MAX_PATH];
    char safe_name[128];
    char title[256];
    int rc;

    (void)hPrev;
    memset(&g_app, 0, sizeof(g_app));

    vibe_parse_cmdline_path(lpCmdLine, g_app.asar_path, sizeof(g_app.asar_path));
    if (!g_app.asar_path[0]) {
        vibe_resolve_default_asar(g_app.asar_path, sizeof(g_app.asar_path));
    }

    if (g_app.asar_path[0]) {
        rc = vibe_asar_open_file(g_app.asar_path, &g_app.archive);
        if (rc == VIBE_ASAR_OK) {
            g_app.has_archive = 1;
            vibe_asar_parse_package_json(&g_app.archive, &g_app.pkg);
            vibe_sanitize_name(g_app.pkg.name[0] ? g_app.pkg.name : "app",
                               safe_name, sizeof(safe_name));
            if (GetTempPathA(sizeof(temp_dir), temp_dir) == 0) {
                vibe_copy_str(temp_dir, sizeof(temp_dir), "C:\\TEMP\\");
            }
            snprintf(g_app.extract_dir, sizeof(g_app.extract_dir),
                     "%svibe-electron\\%s", temp_dir, safe_name);
            vibe_asar_extract_dir(&g_app.archive, g_app.extract_dir, 64, &g_app.extracted_count);
            vibe_find_html_entry(&g_app);
        } else {
            snprintf(g_app.status_line, sizeof(g_app.status_line),
                     "ASAR error: %s", vibe_asar_strerror(rc));
        }
    } else {
        vibe_copy_str(g_app.status_line, sizeof(g_app.status_line),
                      "Engine: Native Win32 GDI fallback (no ASAR path specified)");
    }

    memset(&wc, 0, sizeof(wc));
    wc.lpfnWndProc = vibe_wndproc;
    wc.hInstance = hInst;
    wc.hCursor = LoadCursorA(NULL, IDC_ARROW);
    wc.hbrBackground = (HBRUSH)(COLOR_BTNFACE + 1);
    wc.lpszClassName = "VibeElectronWin32Host";
    RegisterClassA(&wc);

    {
        const char *coexec_id = vibe_detect_coexec_app_id(&g_app);
        const char *display_title = vibe_display_title_for_app_id(coexec_id);
        snprintf(title, sizeof(title), "%s",
                 display_title ? display_title :
                 (g_app.pkg.product_name[0] ? g_app.pkg.product_name :
                 (g_app.pkg.name[0] ? g_app.pkg.name : "vibeOS Electron Host")));
    }

    hwnd = CreateWindowA(
        "VibeElectronWin32Host",
        title,
        WS_OVERLAPPEDWINDOW,
        CW_USEDEFAULT, CW_USEDEFAULT, 820, 560,
        NULL, NULL, hInst, NULL
    );
    if (!hwnd) {
        vibe_asar_free(&g_app.archive);
        return 1;
    }

    if (g_app.coexec_dispatched) {
        DestroyWindow(hwnd);
        vibe_asar_free(&g_app.archive);
        return 0;
    }

    ShowWindow(hwnd, nCmdShow);
    UpdateWindow(hwnd);

    while (GetMessageA(&msg, NULL, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageA(&msg);
    }

    vibe_asar_free(&g_app.archive);
    return (int)msg.wParam;
}

#endif /* _WIN32 && !VIBE_ASAR_LIB_ONLY */
