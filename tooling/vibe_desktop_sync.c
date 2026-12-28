/*
 * vibe_desktop_sync.exe - Real Win32 pre-explorer live sync helper.
 *
 * Compatible with Windows 95/98/Me, NT 4.0, 2000, XP, Vista, 7, 8.1, 10, and 11 (x86 / WOW64).
 * Reads host-supplied live configuration from a Ring-3-readable VIBE_SYNC.INI file instead of
 * privileged Ring-0 I/O ports (0x051D/0x051E cause #GP(0) in Ring-3 on NT).
 *
 * INI schema:
 *   [display]
 *   width=1280
 *   height=720
 *   bpp=32
 *
 *   [clock]
 *   unix_utc_ms=1766934063000
 *
 *   [icons]
 *   count=1
 *   item_0_name=App Name
 *   item_0_target=C:\Path\App.exe
 *   item_0_args=--flag
 *   item_0_icon=C:\Path\App.exe,0
 *   item_0_workdir=C:\Path
 *
 * CLI flags:
 *   --config <path>      Explicit path to VIBE_SYNC.INI
 *   --restart-explorer   Force terminating and cold-starting explorer.exe
 *   --no-clock           Skip SetSystemTime()
 *   --no-display         Skip ChangeDisplaySettingsA()
 *   --no-icons           Skip Desktop .lnk sync
 *   --dry-run            Parse and validate only; make no system changes
 */

#define COBJMACROS
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <tlhelp32.h>
#include <shlobj.h>
#include <objbase.h>
#include <initguid.h>
#include <stdint.h>

DEFINE_GUID(IID_IShellLinkA_Local,  0x000214EE, 0x0000, 0x0000, 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46);
DEFINE_GUID(IID_IPersistFile_Local, 0x0000010B, 0x0000, 0x0000, 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46);
DEFINE_GUID(CLSID_ShellLink_Local,  0x00021401, 0x0000, 0x0000, 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46);

#define MAX_ICON_ITEMS 128
#define MAX_INI_BYTES  (256 * 1024)
#define MAX_VAL_LEN    512

typedef struct {
    char name[128];
    char target[MAX_PATH];
    char args[MAX_VAL_LEN];
    char icon[MAX_PATH];
    int icon_index;
    char workdir[MAX_PATH];
} SyncIconItem;

typedef struct {
    int has_display;
    int width;
    int height;
    int bpp;
    int has_clock;
    uint64_t unix_utc_ms;
    int icon_count;
    SyncIconItem icons[MAX_ICON_ITEMS];
} SyncConfig;

typedef struct {
    char config_path[MAX_PATH];
    int has_config_arg;
    int restart_explorer;
    int no_clock;
    int no_display;
    int no_icons;
    int dry_run;
} SyncOptions;

/* Small libc-free string helpers for minimal binary size and Win9x/NT4 safety. */
static int s_len(const char *s) {
    int n = 0;
    if (!s) return 0;
    while (s[n]) n++;
    return n;
}

static void s_copy(char *dst, int cap, const char *src) {
    int i = 0;
    if (cap <= 0) return;
    if (src) {
        while (src[i] && i < cap - 1) {
            dst[i] = src[i];
            i++;
        }
    }
    dst[i] = '\0';
}

static void s_cat(char *dst, int cap, const char *src) {
    int d = s_len(dst);
    int i = 0;
    if (!src || cap <= 0) return;
    while (src[i] && d + i < cap - 1) {
        dst[d + i] = src[i];
        i++;
    }
    dst[d + i] = '\0';
}

static char to_lower_ascii(char c) {
    return (c >= 'A' && c <= 'Z') ? (char)(c - 'A' + 'a') : c;
}

static int s_eq_i(const char *a, const char *b) {
    if (!a || !b) return 0;
    while (*a && *b) {
        if (to_lower_ascii(*a) != to_lower_ascii(*b)) return 0;
        a++;
        b++;
    }
    return *a == *b;
}

static int s_starts_with_i(const char *s, const char *prefix) {
    if (!s || !prefix) return 0;
    while (*prefix) {
        if (!*s || to_lower_ascii(*s) != to_lower_ascii(*prefix)) return 0;
        s++;
        prefix++;
    }
    return 1;
}

static int parse_int(const char *s, int *out) {
    int neg = 0;
    int val = 0;
    int saw = 0;
    if (!s || !out) return 0;
    while (*s == ' ' || *s == '\t') s++;
    if (*s == '-') {
        neg = 1;
        s++;
    } else if (*s == '+') {
        s++;
    }
    while (*s >= '0' && *s <= '9') {
        int d = *s - '0';
        if (val > (2147483647 - d) / 10) return 0;
        val = val * 10 + d;
        saw = 1;
        s++;
    }
    while (*s == ' ' || *s == '\t') s++;
    if (!saw || *s != '\0') return 0;
    *out = neg ? -val : val;
    return 1;
}

static int parse_u64(const char *s, uint64_t *out) {
    uint64_t val = 0;
    int saw = 0;
    if (!s || !out) return 0;
    while (*s == ' ' || *s == '\t') s++;
    while (*s >= '0' && *s <= '9') {
        uint64_t d = (uint64_t)(*s - '0');
        if (val > (UINT64_MAX - d) / 10ULL) return 0;
        val = val * 10ULL + d;
        saw = 1;
        s++;
    }
    while (*s == ' ' || *s == '\t') s++;
    if (!saw || *s != '\0') return 0;
    *out = val;
    return 1;
}

static void u32_to_str(uint32_t v, char *buf, int cap) {
    char tmp[16];
    int n = 0;
    int i = 0;
    if (cap <= 1) {
        if (cap == 1) buf[0] = '\0';
        return;
    }
    if (v == 0) {
        buf[0] = '0';
        buf[1] = '\0';
        return;
    }
    while (v > 0 && n < 15) {
        tmp[n++] = (char)('0' + (v % 10U));
        v /= 10U;
    }
    while (n > 0 && i < cap - 1) {
        buf[i++] = tmp[--n];
    }
    buf[i] = '\0';
}

static void s_trim(char *s) {
    int start = 0;
    int end;
    if (!s) return;
    while (s[start] == ' ' || s[start] == '\t' || s[start] == '\r' || s[start] == '\n') {
        start++;
    }
    if (start > 0) {
        int i = 0;
        while (s[start + i]) {
            s[i] = s[start + i];
            i++;
        }
        s[i] = '\0';
    }
    end = s_len(s);
    while (end > 0 && (s[end - 1] == ' ' || s[end - 1] == '\t' || s[end - 1] == '\r' || s[end - 1] == '\n')) {
        s[--end] = '\0';
    }
}

static int file_exists(const char *path) {
    DWORD a;
    if (!path || !path[0]) return 0;
    a = GetFileAttributesA(path);
    return (a != INVALID_FILE_ATTRIBUTES) && !(a & FILE_ATTRIBUTE_DIRECTORY);
}

static int dir_exists(const char *path) {
    DWORD a;
    if (!path || !path[0]) return 0;
    a = GetFileAttributesA(path);
    return (a != INVALID_FILE_ATTRIBUTES) && ((a & FILE_ATTRIBUTE_DIRECTORY) != 0);
}

static void ensure_dir_tree(const char *path) {
    char tmp[MAX_PATH];
    int i;
    if (!path || !path[0]) return;
    s_copy(tmp, sizeof(tmp), path);
    for (i = 3; tmp[i]; i++) {
        if (tmp[i] == '\\' || tmp[i] == '/') {
            char ch = tmp[i];
            tmp[i] = '\0';
            CreateDirectoryA(tmp, NULL);
            tmp[i] = ch;
        }
    }
    CreateDirectoryA(tmp, NULL);
}

static void write_log_line(const char *msg) {
    char path[MAX_PATH];
    HANDLE h;
    DWORD wr = 0;
    const char *line = msg ? msg : "";
    const char *crlf = "\r\n";

    if (!msg || !msg[0]) return;
    ensure_dir_tree("C:\\VIBEOS");
    h = CreateFileA("C:\\VIBEOS\\sync.log", FILE_APPEND_DATA, FILE_SHARE_READ, NULL,
                    OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (h == INVALID_HANDLE_VALUE) {
        DWORD n = GetEnvironmentVariableA("TEMP", path, sizeof(path) - 32);
        if (n > 0 && n < sizeof(path) - 32) {
            s_cat(path, sizeof(path), "\\vibe_desktop_sync.log");
            h = CreateFileA(path, FILE_APPEND_DATA, FILE_SHARE_READ, NULL,
                            OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
        }
    }
    if (h == INVALID_HANDLE_VALUE) return;
    WriteFile(h, line, (DWORD)s_len(line), &wr, NULL);
    WriteFile(h, crlf, 2, &wr, NULL);
    CloseHandle(h);
}

static void log_with_code(const char *prefix, DWORD code) {
    char buf[256];
    char num[16];
    s_copy(buf, sizeof(buf), prefix);
    u32_to_str((uint32_t)code, num, sizeof(num));
    s_cat(buf, sizeof(buf), num);
    write_log_line(buf);
}

/* Convert Unix UTC milliseconds to Win32 UTC SYSTEMTIME using Howard Hinnant's civil_from_days. */
static int unix_ms_to_systemtime(uint64_t unix_ms, SYSTEMTIME *st) {
    uint64_t total_sec;
    uint64_t days;
    uint64_t rem_sec;
    int64_t z;
    int64_t era;
    uint64_t doe;
    uint64_t yoe;
    int64_t y;
    uint64_t doy;
    uint64_t mp;
    uint64_t d;
    uint64_t m;
    uint64_t dow;

    if (!st || unix_ms == 0) return 0;
    total_sec = unix_ms / 1000ULL;
    days = total_sec / 86400ULL;
    rem_sec = total_sec % 86400ULL;

    /* 1970-01-01 was Thursday (4). */
    dow = (days + 4ULL) % 7ULL;

    z = (int64_t)days + 719468LL;
    era = (z >= 0 ? z : z - 146096LL) / 146097LL;
    doe = (uint64_t)(z - era * 146097LL);
    yoe = (doe - doe / 1460ULL + doe / 36524ULL - doe / 146096ULL) / 365ULL;
    y = (int64_t)yoe + era * 400LL;
    doy = doe - (365ULL * yoe + yoe / 4ULL - yoe / 100ULL);
    mp = (5ULL * doy + 2ULL) / 153ULL;
    d = doy - (153ULL * mp + 2ULL) / 5ULL + 1ULL;
    m = mp + (mp < 10ULL ? 3ULL : (uint64_t)-9);
    y += (m <= 2ULL) ? 1LL : 0LL;

    /* SYSTEMTIME supports years 1601..30827. */
    if (y < 1601LL || y > 30827LL) return 0;

    ZeroMemory(st, sizeof(*st));
    st->wYear = (WORD)y;
    st->wMonth = (WORD)m;
    st->wDay = (WORD)d;
    st->wDayOfWeek = (WORD)dow;
    st->wHour = (WORD)(rem_sec / 3600ULL);
    st->wMinute = (WORD)((rem_sec % 3600ULL) / 60ULL);
    st->wSecond = (WORD)(rem_sec % 60ULL);
    st->wMilliseconds = (WORD)(unix_ms % 1000ULL);
    return 1;
}

static void parse_icon_spec(const char *val, char *out_path, int out_cap, int *out_index) {
    int comma = -1;
    int i;
    int idx = 0;
    s_copy(out_path, out_cap, val);
    *out_index = 0;
    for (i = 0; out_path[i]; i++) {
        if (out_path[i] == ',') comma = i;
    }
    if (comma > 0) {
        char *idx_str = out_path + comma + 1;
        if (parse_int(idx_str, &idx) && idx >= 0) {
            out_path[comma] = '\0';
            s_trim(out_path);
            *out_index = idx;
        }
    }
}

static void apply_ini_kv(SyncConfig *cfg, const char *section, const char *key, const char *val) {
    if (s_eq_i(section, "display")) {
        int n = 0;
        if (s_eq_i(key, "width") && parse_int(val, &n) && n >= 320 && n <= 7680) {
            cfg->width = n;
            cfg->has_display = 1;
        } else if (s_eq_i(key, "height") && parse_int(val, &n) && n >= 200 && n <= 4320) {
            cfg->height = n;
            cfg->has_display = 1;
        } else if (s_eq_i(key, "bpp") && parse_int(val, &n) && (n == 8 || n == 15 || n == 16 || n == 24 || n == 32)) {
            cfg->bpp = n;
        }
    } else if (s_eq_i(section, "clock")) {
        uint64_t ms = 0;
        if (s_eq_i(key, "unix_utc_ms") && parse_u64(val, &ms) && ms > 0) {
            cfg->unix_utc_ms = ms;
            cfg->has_clock = 1;
        }
    } else if (s_eq_i(section, "icons")) {
        if (s_eq_i(key, "count")) {
            int c = 0;
            if (parse_int(val, &c) && c >= 0) {
                if (c > MAX_ICON_ITEMS) c = MAX_ICON_ITEMS;
                cfg->icon_count = c;
            }
        } else if (s_starts_with_i(key, "item_")) {
            const char *p = key + 5;
            int idx = 0;
            int saw = 0;
            while (*p >= '0' && *p <= '9') {
                int d = *p - '0';
                if (idx > (MAX_ICON_ITEMS * 10)) return;
                idx = idx * 10 + d;
                saw = 1;
                p++;
            }
            if (!saw || *p != '_' || idx < 0 || idx >= MAX_ICON_ITEMS) return;
            p++;
            if (s_eq_i(p, "name")) {
                s_copy(cfg->icons[idx].name, sizeof(cfg->icons[idx].name), val);
            } else if (s_eq_i(p, "target")) {
                s_copy(cfg->icons[idx].target, sizeof(cfg->icons[idx].target), val);
            } else if (s_eq_i(p, "args")) {
                s_copy(cfg->icons[idx].args, sizeof(cfg->icons[idx].args), val);
            } else if (s_eq_i(p, "icon")) {
                parse_icon_spec(val, cfg->icons[idx].icon, sizeof(cfg->icons[idx].icon), &cfg->icons[idx].icon_index);
            } else if (s_eq_i(p, "icon_index")) {
                int ic = 0;
                if (parse_int(val, &ic) && ic >= 0) cfg->icons[idx].icon_index = ic;
            } else if (s_eq_i(p, "workdir")) {
                s_copy(cfg->icons[idx].workdir, sizeof(cfg->icons[idx].workdir), val);
            }
        }
    }
}

static int parse_ini_buffer(char *buf, DWORD len, SyncConfig *cfg) {
    char section[64];
    DWORD pos = 0;
    section[0] = '\0';

    while (pos < len) {
        DWORD start = pos;
        char *line;
        int l;
        while (pos < len && buf[pos] != '\n' && buf[pos] != '\r') pos++;
        line = buf + start;
        if (pos < len) buf[pos++] = '\0';
        while (pos < len && (buf[pos] == '\n' || buf[pos] == '\r')) pos++;

        s_trim(line);
        if (!line[0] || line[0] == ';' || line[0] == '#') continue;

        l = s_len(line);
        if (line[0] == '[' && line[l - 1] == ']') {
            line[l - 1] = '\0';
            s_copy(section, sizeof(section), line + 1);
            s_trim(section);
            continue;
        }

        {
            char *eq = line;
            while (*eq && *eq != '=') eq++;
            if (*eq == '=') {
                *eq = '\0';
                s_trim(line);
                s_trim(eq + 1);
                if (line[0] && section[0]) {
                    apply_ini_kv(cfg, section, line, eq + 1);
                }
            }
        }
    }
    return 1;
}

static int load_ini_file(const char *path, SyncConfig *cfg) {
    HANDLE h;
    DWORD sz;
    DWORD rd = 0;
    char *buf;
    int ok;

    h = CreateFileA(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL,
                    OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (h == INVALID_HANDLE_VALUE) return 0;

    sz = GetFileSize(h, NULL);
    if (sz == INVALID_FILE_SIZE || sz == 0 || sz > MAX_INI_BYTES) {
        CloseHandle(h);
        return 0;
    }

    buf = (char *)HeapAlloc(GetProcessHeap(), 0, sz + 1);
    if (!buf) {
        CloseHandle(h);
        return 0;
    }

    if (!ReadFile(h, buf, sz, &rd, NULL)) {
        HeapFree(GetProcessHeap(), 0, buf);
        CloseHandle(h);
        return 0;
    }
    CloseHandle(h);
    buf[rd] = '\0';
    ok = parse_ini_buffer(buf, rd, cfg);
    HeapFree(GetProcessHeap(), 0, buf);
    return ok;
}

static int resolve_config_path(const SyncOptions *opts, char *out_path, int out_cap) {
    static const char *candidates[] = {
        "A:\\VIBE_SYNC.INI",
        "A:\\VIBE_SYN.INI",
        "D:\\VIBE_SYNC.INI",
        "D:\\VIBE_SYN.INI",
        "E:\\VIBE_SYNC.INI",
        "E:\\VIBE_SYN.INI",
        "C:\\VIBEOS\\VIBE_SYNC.INI",
        "C:\\VIBEOS\\VIBE_SYN.INI",
        NULL
    };
    int i;
    if (opts->has_config_arg && opts->config_path[0]) {
        s_copy(out_path, out_cap, opts->config_path);
        return file_exists(out_path);
    }
    for (i = 0; candidates[i]; i++) {
        if (file_exists(candidates[i])) {
            s_copy(out_path, out_cap, candidates[i]);
            return 1;
        }
    }
    return 0;
}

static void parse_cmdline(const char *cmd, SyncOptions *opts) {
    const char *p = cmd ? cmd : "";
    while (*p) {
        char tok[MAX_PATH];
        int n = 0;
        while (*p == ' ' || *p == '\t') p++;
        if (!*p) break;
        if (*p == '"') {
            p++;
            while (*p && *p != '"' && n < MAX_PATH - 1) tok[n++] = *p++;
            if (*p == '"') p++;
        } else {
            while (*p && *p != ' ' && *p != '\t' && n < MAX_PATH - 1) tok[n++] = *p++;
        }
        tok[n] = '\0';

        if (s_eq_i(tok, "--config")) {
            int m = 0;
            while (*p == ' ' || *p == '\t') p++;
            if (*p == '"') {
                p++;
                while (*p && *p != '"' && m < MAX_PATH - 1) opts->config_path[m++] = *p++;
                if (*p == '"') p++;
            } else {
                while (*p && *p != ' ' && *p != '\t' && m < MAX_PATH - 1) opts->config_path[m++] = *p++;
            }
            opts->config_path[m] = '\0';
            opts->has_config_arg = (m > 0);
        } else if (s_eq_i(tok, "--restart-explorer")) {
            opts->restart_explorer = 1;
        } else if (s_eq_i(tok, "--no-clock")) {
            opts->no_clock = 1;
        } else if (s_eq_i(tok, "--no-display")) {
            opts->no_display = 1;
        } else if (s_eq_i(tok, "--no-icons")) {
            opts->no_icons = 1;
        } else if (s_eq_i(tok, "--dry-run")) {
            opts->dry_run = 1;
        }
    }
}

#ifndef WM_DISPLAYCHANGE
#define WM_DISPLAYCHANGE 0x007E
#endif
#ifndef WM_MDICONARRANGE
#define WM_MDICONARRANGE 0x0228
#endif
#ifndef SW_SHOWMAXIMIZED
#define SW_SHOWMAXIMIZED 3
#endif
#ifndef SWP_ASYNCWINDOWPOS
#define SWP_ASYNCWINDOWPOS 0x4000
#endif
#ifndef SMTO_ABORTIFHUNG
#define SMTO_ABORTIFHUNG 0x0002
#endif

typedef LONG (WINAPI *PFN_ChangeDisplaySettingsA)(LPDEVMODEA, DWORD);

static int apply_display(const SyncConfig *cfg, int dry_run, int *changed) {
    int cur_w = GetSystemMetrics(SM_CXSCREEN);
    int cur_h = GetSystemMetrics(SM_CYSCREEN);
    HMODULE user32;
    PFN_ChangeDisplaySettingsA pfn_cds;
    DEVMODEA dm;
    LONG rc;

    *changed = 0;
    if (!cfg->has_display || cfg->width <= 0 || cfg->height <= 0) return 1;
    if (cur_w == cfg->width && cur_h == cfg->height) return 1;
    if (dry_run) {
        write_log_line("dry-run: would change display mode");
        return 1;
    }

    user32 = GetModuleHandleA("user32.dll");
    pfn_cds = user32 ? (PFN_ChangeDisplaySettingsA)(void *)GetProcAddress(user32, "ChangeDisplaySettingsA") : NULL;
    if (!pfn_cds) {
        write_log_line("ChangeDisplaySettingsA not exported by user32.dll");
        return 0;
    }

    ZeroMemory(&dm, sizeof(dm));
    dm.dmSize = sizeof(dm);
    dm.dmPelsWidth = (DWORD)cfg->width;
    dm.dmPelsHeight = (DWORD)cfg->height;
    dm.dmFields = DM_PELSWIDTH | DM_PELSHEIGHT;
    if (cfg->bpp > 0) {
        dm.dmBitsPerPel = (DWORD)cfg->bpp;
        dm.dmFields |= DM_BITSPERPEL;
    }

    rc = pfn_cds(&dm, CDS_UPDATEREGISTRY | CDS_GLOBAL);
    if (rc != DISP_CHANGE_SUCCESSFUL && cfg->bpp > 0) {
        dm.dmBitsPerPel = 0;
        dm.dmFields = DM_PELSWIDTH | DM_PELSHEIGHT;
        rc = pfn_cds(&dm, CDS_UPDATEREGISTRY | CDS_GLOBAL);
    }
    if (rc != DISP_CHANGE_SUCCESSFUL) {
        rc = pfn_cds(&dm, 0);
    }
    if (rc != DISP_CHANGE_SUCCESSFUL) {
        log_with_code("ChangeDisplaySettingsA failed rc=", (DWORD)rc);
        return 0;
    }
    *changed = 1;
    return 1;
}

static int apply_clock(const SyncConfig *cfg, int dry_run) {
    SYSTEMTIME st;
    if (!cfg->has_clock || cfg->unix_utc_ms == 0) return 1;
    if (!unix_ms_to_systemtime(cfg->unix_utc_ms, &st)) {
        write_log_line("invalid unix_utc_ms timestamp");
        return 0;
    }
    if (dry_run) {
        write_log_line("dry-run: would call SetSystemTime");
        return 1;
    }
    if (!SetSystemTime(&st)) {
        log_with_code("SetSystemTime failed err=", GetLastError());
        return 0;
    }
    return 1;
}

static int resolve_desktop_dir(char *out_dir, int out_cap) {
    char env[MAX_PATH];
    DWORD n = GetEnvironmentVariableA("USERPROFILE", env, sizeof(env));
    if (n > 0 && n < sizeof(env)) {
        s_copy(out_dir, out_cap, env);
        s_cat(out_dir, out_cap, "\\Desktop");
        if (dir_exists(out_dir)) return 1;
    }
    if (dir_exists("C:\\WINDOWS\\Desktop")) {
        s_copy(out_dir, out_cap, "C:\\WINDOWS\\Desktop");
        return 1;
    }
    if (n > 0 && n < sizeof(env)) {
        ensure_dir_tree(out_dir);
        return dir_exists(out_dir);
    }
    return 0;
}

static int sanitize_shortcut_name(const char *src, char *dst, int cap) {
    int i = 0;
    int j = 0;
    if (!src || !src[0] || cap <= 5) return 0;
    while (src[i] && j < cap - 5) {
        char c = src[i++];
        if (c == '\\' || c == '/' || c == ':' || c == '*' || c == '?' ||
            c == '"' || c == '<' || c == '>' || c == '|') {
            c = '_';
        }
        dst[j++] = c;
    }
    dst[j] = '\0';
    s_trim(dst);
    return dst[0] != '\0';
}

static int save_shortcut(const char *lnk_path, const SyncIconItem *item) {
    IShellLinkA *psl = NULL;
    IPersistFile *ppf = NULL;
    HRESULT hr;
    int ok = 0;
    WCHAR w_lnk[MAX_PATH];

    hr = CoCreateInstance(&CLSID_ShellLink_Local, NULL, CLSCTX_INPROC_SERVER,
                          &IID_IShellLinkA_Local, (void **)&psl);
    if (FAILED(hr) || !psl) {
        log_with_code("CoCreateInstance(ShellLink) failed hr=", (DWORD)hr);
        return 0;
    }

    psl->lpVtbl->SetPath(psl, item->target);
    psl->lpVtbl->SetArguments(psl, item->args);
    psl->lpVtbl->SetDescription(psl, item->name);
    if (item->icon[0]) {
        psl->lpVtbl->SetIconLocation(psl, item->icon, item->icon_index);
    } else {
        psl->lpVtbl->SetIconLocation(psl, item->target, 0);
    }
    if (item->workdir[0]) {
        psl->lpVtbl->SetWorkingDirectory(psl, item->workdir);
    } else {
        char wdir[MAX_PATH];
        int i;
        int slash = -1;
        s_copy(wdir, sizeof(wdir), item->target);
        for (i = 0; wdir[i]; i++) {
            if (wdir[i] == '\\') slash = i;
        }
        if (slash > 2) {
            wdir[slash] = '\0';
            psl->lpVtbl->SetWorkingDirectory(psl, wdir);
        }
    }

    hr = psl->lpVtbl->QueryInterface(psl, &IID_IPersistFile_Local, (void **)&ppf);
    if (SUCCEEDED(hr) && ppf) {
        MultiByteToWideChar(CP_ACP, 0, lnk_path, -1, w_lnk, MAX_PATH);
        SetFileAttributesA(lnk_path, FILE_ATTRIBUTE_NORMAL);
        if (SUCCEEDED(ppf->lpVtbl->Save(ppf, w_lnk, TRUE))) {
            ok = 1;
        } else {
            log_with_code("IPersistFile::Save failed for ", 0);
            write_log_line(lnk_path);
        }
        ppf->lpVtbl->Release(ppf);
    }
    psl->lpVtbl->Release(psl);
    return ok;
}

static int apply_icons(const SyncConfig *cfg, int dry_run, int *changed) {
    char desktop_dir[MAX_PATH];
    HRESULT co_hr;
    int i;
    int ok = 1;

    *changed = 0;
    if (cfg->icon_count <= 0) return 1;
    if (dry_run) {
        write_log_line("dry-run: would sync desktop shortcuts");
        return 1;
    }
    if (!resolve_desktop_dir(desktop_dir, sizeof(desktop_dir))) {
        write_log_line("failed to resolve Desktop directory");
        return 0;
    }

    co_hr = CoInitialize(NULL);
    for (i = 0; i < cfg->icon_count; i++) {
        const SyncIconItem *item = &cfg->icons[i];
        char safe_name[128];
        char lnk_path[MAX_PATH];
        if (!item->name[0] || !item->target[0]) continue;
        if (!sanitize_shortcut_name(item->name, safe_name, sizeof(safe_name))) continue;
        s_copy(lnk_path, sizeof(lnk_path), desktop_dir);
        s_cat(lnk_path, sizeof(lnk_path), "\\");
        s_cat(lnk_path, sizeof(lnk_path), safe_name);
        s_cat(lnk_path, sizeof(lnk_path), ".lnk");
        if (save_shortcut(lnk_path, item)) {
            *changed = 1;
        } else {
            ok = 0;
        }
    }
    if (*changed) {
        SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, NULL, NULL);
    }
    if (SUCCEEDED(co_hr)) {
        CoUninitialize();
    }
    return ok;
}

static int build_win_dir_exe(const char *exe_name, char *out_path, int out_cap) {
    DWORD sys_len;
    if (out_cap <= 0) return 0;
    sys_len = GetWindowsDirectoryA(out_path, (DWORD)(out_cap - s_len(exe_name) - 2));
    if (sys_len > 0 && (int)sys_len < out_cap - s_len(exe_name) - 2) {
        s_cat(out_path, out_cap, "\\");
        s_cat(out_path, out_cap, exe_name);
        if (file_exists(out_path)) return 1;
    }
    s_copy(out_path, out_cap, exe_name);
    return 0;
}

static void clamp_progman_mdi_children(HWND hwnd_progman) {
    HWND hwnd_mdi = GetWindow(hwnd_progman, GW_CHILD);
    RECT mdi_rc;
    int mdi_w;
    int mdi_h;
    HWND child;
    int count = 0;

    if (!hwnd_mdi) return;
    if (!GetClientRect(hwnd_mdi, &mdi_rc)) return;
    mdi_w = mdi_rc.right - mdi_rc.left;
    mdi_h = mdi_rc.bottom - mdi_rc.top;
    if (mdi_w <= 0 || mdi_h <= 0) return;

    child = GetWindow(hwnd_mdi, GW_CHILD);
    while (child && count < 64) {
        LONG style = GetWindowLongA(child, GWL_STYLE);
        if ((style & WS_VISIBLE) && !(style & WS_MINIMIZE) && !(style & WS_MAXIMIZE)) {
            RECT rc;
            if (GetWindowRect(child, &rc)) {
                POINT pt_tl;
                POINT pt_br;
                int cw;
                int ch;
                int nx;
                int ny;
                int nw;
                int nh;
                pt_tl.x = rc.left;
                pt_tl.y = rc.top;
                pt_br.x = rc.right;
                pt_br.y = rc.bottom;
                ScreenToClient(hwnd_mdi, &pt_tl);
                ScreenToClient(hwnd_mdi, &pt_br);
                cw = pt_br.x - pt_tl.x;
                ch = pt_br.y - pt_tl.y;
                if (pt_tl.x < 0 || pt_tl.y < 0 || pt_tl.x + cw > mdi_w || pt_tl.y + ch > mdi_h) {
                    nw = cw;
                    nh = ch;
                    if (nw > mdi_w) nw = mdi_w;
                    if (nh > mdi_h) nh = mdi_h;
                    if (nw < 120 && mdi_w >= 120) nw = 120;
                    if (nh < 60 && mdi_h >= 60) nh = 60;
                    nx = pt_tl.x;
                    ny = pt_tl.y;
                    if (nx > mdi_w - nw) nx = mdi_w - nw;
                    if (ny > mdi_h - nh) ny = mdi_h - nh;
                    if (nx < 0) nx = 0;
                    if (ny < 0) ny = 0;
                    SetWindowPos(child, NULL, nx, ny, nw, nh,
                                 SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS);
                }
            }
        }
        child = GetWindow(child, GW_HWNDNEXT);
        count++;
    }
    PostMessageA(hwnd_mdi, WM_MDICONARRANGE, 0, 0);
}

static int realign_or_restart_progman(int req_w, int req_h, int req_bpp, int force_restart) {
    HWND hwnd_progman = FindWindowA("Progman", NULL);
    int target_w = req_w > 0 ? req_w : GetSystemMetrics(SM_CXSCREEN);
    int target_h = req_h > 0 ? req_h : GetSystemMetrics(SM_CYSCREEN);
    int bpp = req_bpp > 0 ? req_bpp : 32;

    if (!force_restart && hwnd_progman) {
        LPARAM lparam = MAKELPARAM(target_w, target_h);
        DWORD_PTR res = 0;
        SendMessageTimeoutA(hwnd_progman, WM_DISPLAYCHANGE, (WPARAM)bpp, lparam,
                            SMTO_ABORTIFHUNG, 500, &res);
        ShowWindow(hwnd_progman, SW_SHOWMAXIMIZED);
        SetWindowPos(hwnd_progman, NULL, 0, 0, target_w, target_h,
                     SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS);
        clamp_progman_mdi_children(hwnd_progman);
        RedrawWindow(hwnd_progman, NULL, NULL,
                     RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN | RDW_FRAME | RDW_UPDATENOW);
        return 1;
    }

    if (force_restart) {
        HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        DWORD self_pid = GetCurrentProcessId();
        if (snap != INVALID_HANDLE_VALUE) {
            PROCESSENTRY32 pe;
            ZeroMemory(&pe, sizeof(pe));
            pe.dwSize = sizeof(pe);
            if (Process32First(snap, &pe)) {
                do {
                    if (pe.th32ProcessID != self_pid && s_eq_i(pe.szExeFile, "progman.exe")) {
                        HANDLE proc = OpenProcess(PROCESS_TERMINATE, FALSE, pe.th32ProcessID);
                        if (proc) {
                            TerminateProcess(proc, 0);
                            CloseHandle(proc);
                        }
                    }
                } while (Process32Next(snap, &pe));
            }
            CloseHandle(snap);
            Sleep(300);
        }
    }

    {
        char exe_path[MAX_PATH];
        STARTUPINFOA si;
        PROCESS_INFORMATION pi;
        build_win_dir_exe("progman.exe", exe_path, sizeof(exe_path));
        ZeroMemory(&si, sizeof(si));
        si.cb = sizeof(si);
        si.dwFlags = STARTF_USESHOWWINDOW;
        si.wShowWindow = SW_SHOWMAXIMIZED;
        ZeroMemory(&pi, sizeof(pi));
        if (!CreateProcessA(NULL, exe_path, NULL, NULL, FALSE, 0, NULL, NULL, &si, &pi)) {
            log_with_code("CreateProcessA(progman.exe) failed err=", GetLastError());
            return 0;
        }
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
        return 1;
    }
}

static int restart_explorer_shell(void) {
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    DWORD self_pid = GetCurrentProcessId();
    char exe_path[MAX_PATH];
    STARTUPINFOA si;
    PROCESS_INFORMATION pi;

    if (snap != INVALID_HANDLE_VALUE) {
        PROCESSENTRY32 pe;
        ZeroMemory(&pe, sizeof(pe));
        pe.dwSize = sizeof(pe);
        if (Process32First(snap, &pe)) {
            do {
                if (pe.th32ProcessID != self_pid && s_eq_i(pe.szExeFile, "explorer.exe")) {
                    HANDLE proc = OpenProcess(PROCESS_TERMINATE, FALSE, pe.th32ProcessID);
                    if (proc) {
                        TerminateProcess(proc, 0);
                        CloseHandle(proc);
                    }
                }
            } while (Process32Next(snap, &pe));
        }
        CloseHandle(snap);
        Sleep(300);
    }

    build_win_dir_exe("explorer.exe", exe_path, sizeof(exe_path));

    ZeroMemory(&si, sizeof(si));
    si.cb = sizeof(si);
    ZeroMemory(&pi, sizeof(pi));
    if (!CreateProcessA(NULL, exe_path, NULL, NULL, FALSE, 0, NULL, NULL, &si, &pi)) {
        log_with_code("CreateProcessA(explorer.exe) failed err=", GetLastError());
        return 0;
    }
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    return 1;
}

static int realign_or_restart_shell(const SyncConfig *cfg, int force_restart) {
    char explorer_path[MAX_PATH];
    char progman_path[MAX_PATH];
    int has_tray = (FindWindowA("Shell_TrayWnd", NULL) != NULL);
    int has_explorer = has_tray || build_win_dir_exe("explorer.exe", explorer_path, sizeof(explorer_path));
    if (has_explorer) {
        return restart_explorer_shell();
    }
    if (FindWindowA("Progman", NULL) != NULL ||
        build_win_dir_exe("progman.exe", progman_path, sizeof(progman_path))) {
        return realign_or_restart_progman(cfg->width, cfg->height, cfg->bpp, force_restart);
    }
    return restart_explorer_shell();
}

int WINAPI WinMain(HINSTANCE hInst, HINSTANCE hPrev, LPSTR lpCmdLine, int nCmdShow) {
    SyncOptions opts;
    SyncConfig cfg;
    char ini_path[MAX_PATH];
    int display_changed = 0;
    int icons_changed = 0;
    int rc = 0;

    (void)hInst;
    (void)hPrev;
    (void)nCmdShow;

    ZeroMemory(&opts, sizeof(opts));
    ZeroMemory(&cfg, sizeof(cfg));
    parse_cmdline(lpCmdLine, &opts);

    if (!resolve_config_path(&opts, ini_path, sizeof(ini_path))) {
        write_log_line("VIBE_SYNC.INI not found");
        return 1;
    }

    if (!load_ini_file(ini_path, &cfg)) {
        write_log_line("failed to load VIBE_SYNC.INI");
        return 2;
    }

    if (!opts.no_clock) {
        if (!apply_clock(&cfg, opts.dry_run)) rc = 3;
    }
    if (!opts.no_display) {
        if (!apply_display(&cfg, opts.dry_run, &display_changed)) rc = 4;
    }
    if (!opts.no_icons) {
        if (!apply_icons(&cfg, opts.dry_run, &icons_changed)) rc = 5;
    }

    if (!opts.dry_run && (opts.restart_explorer || display_changed || icons_changed)) {
        if (!realign_or_restart_shell(&cfg, opts.restart_explorer)) rc = 6;
    }

    return rc;
}
