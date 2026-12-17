/*
 * Real vibeOS Win32 application launcher (vibeapp.exe).
 *
 * Replaces the legacy MessageBoxA placeholder stub ("vibeOS Application Suite")
 * across Windows guest snapshots (Win95 through Win11).
 *
 * Behavior:
 *   1. Parses the argument from GetCommandLineA() (e.g. "Claude AI Assistant",
 *      "claude", "vscode", "notepad", "vapp-audacity").
 *   2. If the target is a real native Windows binary present on disk (notepad,
 *      mspaint, calc, cmd, wordpad, regedit, taskmgr, winmine, sol, freecell,
 *      mshearts, spider, charmap, dxdiag, winver, sndvol32, mplay32, clipbrd,
 *      osk), launches it directly via CreateProcessA.
 *   3. Otherwise resolves the friendly name or short ID to the canonical vibeOS
 *      host appId and streams "<appId>\0" via ring-3-safe CPUID leaf 0x40000099
 *      (ECX = byte), then exits cleanly with zero console flash and zero
 *      MessageBoxA dialog.
 *
 * Build (compact PE32 <= 3584 bytes, fits in-place in WinXP NTFS 7-sector slot):
 *   i686-w64-mingw32-gcc -Os -fomit-frame-pointer -fno-asynchronous-unwind-tables \
 *     -fno-unwind-tables -fno-ident -mwindows -nostdlib -e _vibeapp_entry@0 -s \
 *     -Wl,--file-alignment=512 -Wl,--section-alignment=4096 -T tooling/vibeapp_real.ld \
 *     tooling/vibeapp_real.c -o vibeapp.exe -lkernel32
 */

#define WIN32_LEAN_AND_MEAN
#include <windows.h>

static char to_lo(char c) {
    return (c >= 'A' && c <= 'Z') ? (char)(c + 32) : c;
}

static int has_ci(const char *hay, const char *ndl) {
    for (; *hay; hay++) {
        const char *h = hay, *n = ndl;
        while (*h && *n && to_lo(*h) == to_lo(*n)) { h++; n++; }
        if (!*n) return 1;
    }
    return 0;
}

static int starts_ci(const char *s, const char *pfx) {
    while (*pfx) {
        if (to_lo(*s++) != to_lo(*pfx++)) return 0;
    }
    return 1;
}

static char *append_str(char *dst, const char *src) {
    while (*src) *dst++ = *src++;
    *dst = '\0';
    return dst;
}

static void emit_host_launch(const char *id) {
    const unsigned char *p = (const unsigned char *)id;
    for (;;) {
        unsigned int ch = *p;
        unsigned int eax = 0x40000099u, ebx, ecx = ch, edx;
        __asm__ __volatile__("cpuid" : "+a"(eax), "=b"(ebx), "+c"(ecx), "=d"(edx) :: "memory");
        if (!ch) break;
        p++;
    }
}

static int exec_path(const char *path) {
    DWORD a = GetFileAttributesA(path);
    if (a == INVALID_FILE_ATTRIBUTES || (a & FILE_ATTRIBUTE_DIRECTORY)) return 0;
    STARTUPINFOA si;
    PROCESS_INFORMATION pi;
    char *z = (char *)&si;
    for (unsigned i = 0; i < sizeof(si); i++) z[i] = 0;
    si.cb = sizeof(si);
    if (CreateProcessA(path, NULL, NULL, NULL, FALSE, 0, NULL, NULL, &si, &pi)) {
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
        return 1;
    }
    return 0;
}

/*
 * Packed native Windows binary map: <kind><needle>\0<stem>\0 ... \0
 * Empty <stem> reuses <needle>.
 * kind: '0' = system32\<stem>.exe, '1' = windows\<stem>.exe, '2' = wordpad
 */
static const char NATIVE_MAP[] =
    "0paint\0mspaint\0"
    "2wordpad\0write\0"
    "0calc\0\0"
    "1reg\0regedit\0"
    "0task\0taskmgr\0"
    "0winmine\0\0"
    "0minesw\0winmine\0"
    "0freecell\0\0"
    "0solit\0sol\0"
    "0hearts\0mshearts\0"
    "0spider\0\0"
    "0char\0charmap\0"
    "0dxdiag\0\0"
    "0winver\0\0"
    "0vol\0sndvol32\0"
    "0mplay32\0\0"
    "0clipbrd\0\0"
    "0osk\0\0"
    "0cmd\0\0"
    "0command\0cmd\0"
    "0notepad\0\0"
    "\0";

static int try_native(const char *arg) {
    if (has_ci(arg, "notepad+") || has_ci(arg, "notepadp")) return 0;
    char full[MAX_PATH];
    const char *p = NATIVE_MAP;
    while (*p) {
        char k = *p++;
        const char *ndl = p; while (*p) p++; p++;
        const char *stem = p; while (*p) p++; p++;
        if (!*stem) stem = ndl;
        if (!has_ci(arg, ndl)) continue;
        if (k == '2' && exec_path("C:\\Program Files\\Windows NT\\Accessories\\wordpad.exe")) return 1;
        UINT n = (k == '1') ? GetWindowsDirectoryA(full, MAX_PATH - 24)
                            : GetSystemDirectoryA(full, MAX_PATH - 24);
        if (n > 0) {
            char *e = full + n;
            *e++ = '\\';
            e = append_str(e, stem);
            append_str(e, ".exe");
            if (exec_path(full)) return 1;
        }
        return 0;
    }
    return 0;
}

/*
 * Packed canonical appId map: <pfx><needle>\0<suffix>\0 ... \0
 * Empty <suffix> reuses <needle>.
 * pfx: '=' literal, 'V' "vapp-", 'G' "game-", '2' "win2k-", 'X' "winxp-"
 */
static const char APP_MAP[] =
    "=claude\0\0"
    "=antigrav\0antigravity\0"
    "=vscode\0\0"
    "= code\0vscode\0"
    "=cursor\0\0"
    "=opencode\0\0"
    "=vesktop\0\0"
    "=discord\0vesktop\0"
    "Gprism\0minecraft-launcher\0"
    "Gminecraft\0minecraft-launcher\0"
    "=edge\0msedge\0"
    "Gdoom\0doom-win32\0"
    "Vnotepad+\0notepadpp\0"
    "Vnotepadp\0notepadpp\0"
    "Vcave\0cavestory\0"
    "Vfreeciv\0\0"
    "Vhover\0\0"
    "Vskifree\0\0"
    "Vnethack\0\0"
    "Vbowep\0\0"
    "Ventert\0bowep\0"
    "Vgaming\0msn-gaming-zone\0"
    "Vmeleon\0kmforwin2k\0"
    "Vlynx\0\0"
    "Voutlook\0outlook-express\0"
    "Vmessenger\0\0"
    "Vchat\0microsoft-chat\0"
    "Vnetmeet\0netmeeting\0"
    "Vfrontp\0frontpage-express\0"
    "Vatomicweb\0\0"
    "Vatomicftp\0\0"
    "Vdev-c\0dev-cpp\0"
    "Vdevcp\0dev-cpp\0"
    "Vfasm\0\0"
    "Vassembl\0fasm\0"
    "Vida\0idafree\0"
    "Vjasspa\0\0"
    "Vmicroem\0jasspa\0"
    "Vfoxpro\0vfp\0"
    "Vvfp\0\0"
    "Vpicoxt\0\0"
    "Vpce\0\0"
    "Vaudacity\0\0"
    "Vblender\0blender-204\0"
    "Vinkscape\0\0"
    "Vgimp\0\0"
    "Vgnu im\0gimp\0"
    "Vmilky\0milkytracker\0"
    "Vwinamp\0\0"
    "Vvlc\0\0"
    "Vmovie\0moviemaker\0"
    "Vsound rec\0sndrec32\0"
    "Vsndrec\0sndrec32\0"
    "Vxaos\0\0"
    "Vwinzip\0\0"
    "Vwinrar\0\0"
    "Vcinebench\0\0"
    "V3dmark\0madonion\0"
    "Vsuper\0superpi\0"
    "Vfoxit\0\0"
    "Veverything\0\0"
    "Vhypert\0hypertrm\0"
    "Vnetshow\0\0"
    "Vrealplay\0real\0"
    "Vphoto\0windows-photo-viewer\0"
    "Vsidebar\0windows-sidebar\0"
    "Vmail\0windows-mail\0"
    "Vjava\0oracle-java\0"
    "Vpython\0\0"
    "Vmedia\0windows-media-player\0"
    "=explor\0browser\0"
    "=browser\0\0"
    "2mine\0winmine\0"
    "2sol\0\0"
    "2freecell\0\0"
    "Xpinball\0\0"
    "\0";

static void resolve_id(const char *arg, char *out) {
    if (starts_ci(arg, "vapp-") || starts_ci(arg, "game-") ||
        starts_ci(arg, "win2k-") || starts_ci(arg, "winxp-")) {
        int i = 0;
        while (arg[i] && i < 120) { out[i] = to_lo(arg[i]); i++; }
        out[i] = '\0';
        return;
    }
    const char *p = APP_MAP;
    while (*p) {
        char k = *p++;
        const char *ndl = p; while (*p) p++; p++;
        const char *sfx = p; while (*p) p++; p++;
        if (!*sfx) sfx = ndl;
        if (!has_ci(arg, ndl)) continue;
        char *d = out;
        if (k == 'V') d = append_str(d, "vapp-");
        else if (k == 'G') d = append_str(d, "game-");
        else if (k == '2') d = append_str(d, "win2k-");
        else if (k == 'X') d = append_str(d, "winxp-");
        append_str(d, sfx);
        return;
    }
    append_str(out, "browser");
}

void __stdcall vibeapp_entry(void) {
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
    if (*p == '"') {
        p++;
        while (*p && *p != '"' && len < 255) arg[len++] = *p++;
    } else {
        while (*p && len < 255) arg[len++] = *p++;
        while (len > 0 && (unsigned char)arg[len - 1] <= ' ') len--;
    }
    arg[len] = '\0';

    if (len > 0 && try_native(arg)) ExitProcess(0);

    char id[128];
    if (len > 0) resolve_id(arg, id);
    else append_str(id, "browser");
    emit_host_launch(id);
    ExitProcess(0);
}
