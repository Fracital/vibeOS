/*
 * Real vibeOS In-Guest Win32 Application Launcher (vibeapp.exe).
 *
 * Launches authentic in-guest Windows OS binaries when present on disk.
 *
 * Zero CPUID 0x40000099 traps, zero port 0x51A writes, zero MessageBoxA dialogs,
 * and zero impersonating fallbacks.
 * Fits in <= 3584 bytes (7 sectors) for in-place VDS1 NTFS/FAT patching.
 */

#define WIN32_LEAN_AND_MEAN
#include <windows.h>

#define NOINLINE __attribute__((noinline))

typedef struct {
    char magic[4];
    char app_id[124];
} VibeAppConfig;

/*
 * Patched per-executable by patch-real-vibeapp.mjs / rebake-real-app-launchers.mjs
 * with the canonical vibeOS appId (e.g. "claude", "vapp-audacity", "win2k-calc").
 */
__attribute__((section(".rdata.vibe"), used))
static volatile const VibeAppConfig VIBE_CFG = {
    { 'V', 'I', 'B', 'E' },
    ""
};

static NOINLINE int has_ci(const char *hay, const char *ndl) {
    for (; *hay; hay++) {
        const char *h = hay, *n = ndl;
        for (; *n; h++, n++) {
            char a = (*h >= 'A' && *h <= 'Z') ? (char)(*h + 32) : *h;
            char b = (*n >= 'A' && *n <= 'Z') ? (char)(*n + 32) : *n;
            if (a != b) break;
        }
        if (!*n) return 1;
    }
    return 0;
}

static NOINLINE char *append_str(char *dst, const char *src) {
    while (*src) *dst++ = *src++;
    *dst = '\0';
    return dst;
}

/*
 * kind:
 *   'P' = C:\Program Files\<rel>.exe
 *   'X' = C:\Program Files (x86)\<rel>.exe
 *   'C' = C:\<rel>.exe
 *   'S' = <System32|Windows>\<rel>.exe
 */
static NOINLINE int exec_kind(char kind, const char *rel, const char *selfPath) {
    char full[MAX_PATH];
    for (int w = 0; w < (kind == 'S' ? 2 : 1); w++) {
        char *e = full;
        if (kind == 'S') {
            UINT n = w ? GetWindowsDirectoryA(full, 200) : GetSystemDirectoryA(full, 200);
            if (!n) continue;
            e = full + n;
            if (e[-1] != '\\') *e++ = '\\';
        } else {
            const char *pfx = "C:\\";
            if (kind == 'P') pfx = "C:\\Program Files\\";
            else if (kind == 'X') pfx = "C:\\Program Files (x86)\\";
            e = append_str(full, pfx);
        }
        e = append_str(e, rel);
        append_str(e, ".exe");

        if (selfPath && lstrcmpiA(full, selfPath) == 0) continue;
        DWORD a = GetFileAttributesA(full);
        if (a == INVALID_FILE_ATTRIBUTES || (a & FILE_ATTRIBUTE_DIRECTORY)) continue;

        char cmd[300];
        char *d = cmd;
        *d++ = '"';
        d = append_str(d, full);
        *d++ = '"';
        *d = '\0';

        STARTUPINFOA si;
        PROCESS_INFORMATION pi;
        for (unsigned i = 0; i < sizeof(si); i++) ((char *)&si)[i] = 0;
        si.cb = sizeof(si);
        if (CreateProcessA(full, cmd, NULL, NULL, FALSE, 0, NULL, NULL, &si, &pi)) {
            CloseHandle(pi.hThread);
            CloseHandle(pi.hProcess);
            return 1;
        }
    }
    return 0;
}

static const char RULES[] =
    "Pclaude\0Claude\\Claude\0"
    "Cclaude\0VIBEOS\\claude\0"
    "Pantigrav\0Antigravity\\Antigravity\0"
    "Pvisual studio code\0Microsoft VS Code\\Code\0"
    "Pvs code\0Microsoft VS Code\\Code\0"
    "Pvscode\0Microsoft VS Code\\Code\0"
    "Pcursor\0Cursor\\Cursor\0"
    "Popencode\0OpenCode\\OpenCode\0"
    "Pvesktop\0Vesktop\\Vesktop\0"
    "Pprism\0Prism Launcher\\prismlauncher\0"
    "Piexplore\0Internet Explorer\\iexplore\0"
    "Xiexplore\0Internet Explorer\\iexplore\0"
    "Pinternet\0Internet Explorer\\iexplore\0"
    "Pbrowser\0Internet Explorer\\iexplore\0"
    "Sfile exp\0explorer\0"
    "Swindows exp\0explorer\0"
    "Svapp-explorer\0explorer\0"
    "Sexplorer\0\0"
    "Swinfile\0\0"
    "Sprogman\0\0"
    "Xmsedge\0Microsoft\\Edge\\Application\\msedge\0"
    "Xedge\0Microsoft\\Edge\\Application\\msedge\0"
    "Pmeleon\0kmforwin2k\\km74_g22_1\\k-meleon\0"
    "Pretro\0retrozilla-protoweb\\retrozilla\0"
    "Pski\0SkiFree\\ski32\0"
    "Cski\0BOWEP\\SKI\0"
    "Cdoom\0DOOM\\doom\0"
    "Ppinball\0Windows NT\\Pinball\\PINBALL\0"
    "Pnotepad+\0Notepad++\\notepad++\0"
    "Pnotepadpp\0Notepad++\\notepad++\0"
    "Pwordpad\0Windows NT\\Accessories\\wordpad\0"
    "Pwordpad\0Accessories\\WORDPAD\0"
    "Swordpad\0write\0"
    "Swrite\0\0"
    "Spaint\0mspaint\0"
    "Ppaint\0Accessories\\MSPAINT\0"
    "Spaint\0pbrush\0"
    "Pmedia\0Windows Media Player\\wmplayer\0"
    "Smplay\0mplay32\0"
    "Smplay\0mplayer\0"
    "Poutlook\0Outlook Express\\msimn\0"
    "Pmessenger\0Messenger\\msmsgs\0"
    "Scalc\0\0"
    "Scalc\0win32calc\0"
    "Sregedit\0\0"
    "Staskmgr\0\0"
    "Swinmine\0\0"
    "Sfreecell\0\0"
    "Ssol\0\0"
    "Smshearts\0\0"
    "Sheart\0mshearts\0"
    "Sspider\0\0"
    "Scharmap\0\0"
    "Sdxdiag\0\0"
    "Swinver\0\0"
    "Ssndvol\0sndvol32\0"
    "Ssndvol\0SndVol\0"
    "Ssndrec\0sndrec32\0"
    "Sclipbrd\0\0"
    "Sosk\0\0"
    "Scmd\0\0"
    "Scommand\0cmd\0"
    "Snotepad\0\0"
    "Scontrol\0\0"
    "\0";

void __stdcall vibeapp_entry(void) {
    char self[MAX_PATH];
    DWORD sl = GetModuleFileNameA(NULL, self, MAX_PATH - 1);
    self[sl] = '\0';

    char cfg_id[124];
    int cfg_len = 0;
    while (cfg_len < 123) {
        char c = VIBE_CFG.app_id[cfg_len];
        if (!c) break;
        cfg_id[cfg_len++] = c;
    }
    cfg_id[cfg_len] = '\0';

    const char *p = GetCommandLineA();
    if (*p == '"') {
        p++;
        while (*p && *p != '"') p++;
        if (*p == '"') p++;
    } else {
        while (*p && *p != ' ' && *p != '\t') p++;
    }
    while (*p == ' ' || *p == '\t') p++;

    char arg[256];
    int len = 0;
    char q = (*p == '"') ? *p++ : 0;
    while (*p && (*p != q || !q) && len < 255) arg[len++] = *p++;
    while (!q && len > 0 && (unsigned char)arg[len - 1] <= ' ') len--;
    arg[len] = '\0';

    if (!len && cfg_len > 0) {
        append_str(arg, cfg_id);
        len = cfg_len;
    }

    if (!len && sl > 0) {
        DWORD b = sl;
        while (b > 0 && self[b - 1] != '\\') b--;
        if (!has_ci(self + b, "vibeapp")) {
            append_str(arg, self + b);
            len = 1;
        }
    }

    if (!len) {
        ExitProcess(0);
    }

    int is_npp = has_ci(arg, "notepadp") || has_ci(arg, "notepad+");
    int is_ie = has_ci(arg, "iexplore") || has_ci(arg, "internet");
    for (const char *r = RULES; *r; ) {
        char kind = *r++;
        const char *ndl = r; while (*r) r++; r++;
        const char *rel = r; while (*r) r++; r++;
        if (is_npp && ndl[0] == 'n' && ndl[7] == '\0') continue;
        if (is_ie && ndl[0] == 'e' && ndl[1] == 'x') continue;
        if (has_ci(arg, ndl) && exec_kind(kind, *rel ? rel : ndl, self)) ExitProcess(0);
    }

    (void)cfg_len;
    (void)cfg_id;
    ExitProcess(0);
}
