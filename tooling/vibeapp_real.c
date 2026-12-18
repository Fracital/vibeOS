/*
 * Real vibeOS In-Guest Win32 Application Launcher (vibeapp.exe).
 *
 * Replaces all legacy MessageBoxA placeholders and 0x40000099 host-bounce stubs
 * across Windows guest snapshots (NT 3.51 / Win95 through Win11).
 *
 * Zero CPUID 0x40000099 traps, zero port 0x51A writes, zero MessageBoxA dialogs.
 * Fits in <= 3584 bytes (7 sectors) for in-place VDS1 NTFS/FAT patching.
 */

#define WIN32_LEAN_AND_MEAN
#include <windows.h>

#define NOINLINE __attribute__((noinline))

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
 *   'V' = C:\VIBEOS\<rel>.exe
 *   'P' = C:\Program Files\<rel>.exe
 *   'X' = C:\Program Files (x86)\<rel>.exe
 *   'C' = C:\<rel>.exe
 *   'D' = D:\<rel>.exe --no-sandbox --disable-gpu --no-first-run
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
            if (kind == 'V') pfx = "C:\\VIBEOS\\";
            else if (kind == 'P') pfx = "C:\\Program Files\\";
            else if (kind == 'X') pfx = "C:\\Program Files (x86)\\";
            else if (kind == 'D') pfx = "D:\\";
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
        if (kind == 'D') append_str(d, " --no-sandbox --disable-gpu --no-first-run");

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

static NOINLINE int launch_browser(int preferIe, const char *selfPath) {
    static const char B_IE[] =
        "Viexplore\0"
        "PInternet Explorer\\iexplore\0"
        "XInternet Explorer\\iexplore\0"
        "PPlus!\\Microsoft Internet\\iexplore\0"
        "CIEXPLORE\\IEXPLORE\0"
        "Vkmeleon\0"
        "\0";
    static const char B_MOD[] =
        "Vsupermium_classic\0"
        "VSUPERM\0"
        "PSupermium\\supermium_classic\0"
        "DSupermium\\chrome\0"
        "Vlynx\0"
        "\0";
    for (int pass = 0; pass < 2; pass++) {
        const char *p = (pass == 0) ? (preferIe ? B_IE : B_MOD) : (preferIe ? B_MOD : B_IE);
        while (*p) {
            char k = *p++;
            const char *rel = p;
            while (*p) p++;
            p++;
            if (exec_kind(k, rel, selfPath)) return 1;
        }
    }
    return 0;
}

static const char RULES[] =
    "Vclaude\0\0"
    "Vantigrav\0claude\0"
    "Vvscode\0claude\0"
    "V code\0claude\0"
    "Vcursor\0claude\0"
    "Vopencode\0claude\0"
    "Vsupermium\0supermium_classic\0"
    "Vsupermium\0SUPERM\0"
    "Vedge\0supermium_classic\0"
    "Xedge\0Microsoft\\Edge\\Application\\msedge\0"
    "Pmeleon\0kmforwin2k\\km74_g22_1\\k-meleon\0"
    "Pretro\0retrozilla-protoweb\\retrozilla\0"
    "Sfile exp\0explorer\0"
    "Swindows exp\0explorer\0"
    "Svapp-explorer\0explorer\0"
    "Vski\0skifree\0"
    "Pski\0SkiFree\\ski32\0"
    "Cski\0BOWEP\\SKI\0"
    "Vdoom\0\0"
    "Cdoom\0DOOM\\doom\0"
    "Vdoom\0skifree\0"
    "Ppinball\0Windows NT\\Pinball\\PINBALL\0"
    "Vpinball\0skifree\0"
    "Pnotepad+\0Notepad++\\notepad++\0"
    "Pwordpad\0Windows NT\\Accessories\\wordpad\0"
    "Pwordpad\0Accessories\\WORDPAD\0"
    "Swordpad\0write\0"
    "Swrite\0\0"
    "Spaint\0mspaint\0"
    "Ppaint\0Accessories\\MSPAINT\0"
    "Spaint\0pbrush\0"
    "Pmedia\0Windows Media Player\\wmplayer\0"
    "Smplay\0mplay32\0"
    "Poutlook\0Outlook Express\\msimn\0"
    "Pmessenger\0Messenger\\msmsgs\0"
    "Scalc\0\0"
    "Scalc\0win32calc\0"
    "Sreg\0regedit\0"
    "Stask\0taskmgr\0"
    "Smine\0winmine\0"
    "Sfreecell\0\0"
    "Ssol\0\0"
    "Sheart\0mshearts\0"
    "Sspider\0\0"
    "Schar\0charmap\0"
    "Sdxdiag\0\0"
    "Swinver\0\0"
    "Svol\0sndvol32\0"
    "Svol\0SndVol\0"
    "Ssndrec\0sndrec32\0"
    "Sclip\0clipbrd\0"
    "Sosk\0\0"
    "Scmd\0\0"
    "Scommand\0cmd\0"
    "Scommand\0\0"
    "Snotepad\0\0"
    "Scontrol\0\0"
    "\0";

void __stdcall vibeapp_entry(void) {
    char self[MAX_PATH];
    DWORD sl = GetModuleFileNameA(NULL, self, MAX_PATH - 1);
    self[sl] = '\0';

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

    if (!len && sl > 0) {
        DWORD b = sl;
        while (b > 0 && self[b - 1] != '\\') b--;
        if (!has_ci(self + b, "vibeapp")) {
            append_str(arg, self + b);
            len = 1;
        }
    }

    if (!len) {
        launch_browser(0, self);
        ExitProcess(0);
    }
    if (has_ci(arg, "iexplore") || has_ci(arg, "internet") || has_ci(arg, "browser")) {
        launch_browser(1, self);
        ExitProcess(0);
    }
    for (const char *r = RULES; *r; ) {
        char kind = *r++;
        const char *ndl = r; while (*r) r++; r++;
        const char *rel = r; while (*r) r++; r++;
        if (has_ci(arg, ndl) && exec_kind(kind, *rel ? rel : ndl, self)) ExitProcess(0);
    }
    if (has_ci(arg, "explor")) {
        launch_browser(1, self);
        ExitProcess(0);
    }
    if (!launch_browser(0, self)) exec_kind('S', "notepad", self);
    ExitProcess(0);
}
