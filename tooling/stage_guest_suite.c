/*
 * Silent in-guest Win32 application & Supermium installer (stage_guest_suite.exe).
 *
 * Compatible with Windows 95/98/Me, NT 4.0, 2000, XP, 7, 8.1, 10, and 11 (x86 & WOW64).
 * Reads an appended "W40BPAYL" archive from its own executable (or carrier path passed
 * on the command line), installs real in-guest executables into C:\VIBEOS\ and
 * C:\Program Files\, updates Desktop and Start Menu .lnk shortcuts, notifies Explorer,
 * and exits silently with zero UI dialogs.
 */

#define COBJMACROS
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shlobj.h>
#include <objbase.h>
#include <initguid.h>

DEFINE_GUID(IID_IShellLinkA_Local, 0x000214EE, 0x0000, 0x0000, 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46);
DEFINE_GUID(IID_IPersistFile_Local, 0x0000010B, 0x0000, 0x0000, 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46);
DEFINE_GUID(CLSID_ShellLink_Local,  0x00021401, 0x0000, 0x0000, 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46);

typedef struct {
    char name[64];
    const BYTE *data;
    DWORD len;
} ArchiveEntry;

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
        while (src[i] && i < cap - 1) { dst[i] = src[i]; i++; }
    }
    dst[i] = '\0';
}

static void s_cat(char *dst, int cap, const char *src) {
    int d = s_len(dst);
    int i = 0;
    if (!src) return;
    while (src[i] && d + i < cap - 1) { dst[d + i] = src[i]; i++; }
    dst[d + i] = '\0';
}

static int file_exists(const char *path) {
    DWORD a = GetFileAttributesA(path);
    return (a != INVALID_FILE_ATTRIBUTES) && !(a & FILE_ATTRIBUTE_DIRECTORY);
}

static void remove_file_if_exists(const char *path) {
    if (path && path[0] && file_exists(path)) {
        SetFileAttributesA(path, FILE_ATTRIBUTE_NORMAL);
        DeleteFileA(path);
    }
}

static int s_contains_i(const char *haystack, const char *needle) {
    int nlen = s_len(needle);
    if (!haystack || !needle || nlen == 0) return 0;
    for (int i = 0; haystack[i]; i++) {
        int j = 0;
        while (j < nlen && haystack[i + j]) {
            char a = haystack[i + j];
            char b = needle[j];
            if (a >= 'A' && a <= 'Z') a = (char)(a - 'A' + 'a');
            if (b >= 'A' && b <= 'Z') b = (char)(b - 'A' + 'a');
            if (a != b) break;
            j++;
        }
        if (j == nlen) return 1;
    }
    return 0;
}

static int dir_exists(const char *path) {
    DWORD a = GetFileAttributesA(path);
    return (a != INVALID_FILE_ATTRIBUTES) && ((a & FILE_ATTRIBUTE_DIRECTORY) != 0);
}

static void ensure_dir_tree(const char *path) {
    char tmp[MAX_PATH];
    s_copy(tmp, sizeof(tmp), path);
    for (int i = 3; tmp[i]; i++) {
        if (tmp[i] == '\\' || tmp[i] == '/') {
            char ch = tmp[i];
            tmp[i] = '\0';
            CreateDirectoryA(tmp, NULL);
            tmp[i] = ch;
        }
    }
    CreateDirectoryA(tmp, NULL);
}

static int write_bytes(const char *path, const BYTE *data, DWORD len) {
    char dir[MAX_PATH];
    s_copy(dir, sizeof(dir), path);
    int slash = -1;
    for (int i = 0; dir[i]; i++) {
        if (dir[i] == '\\' || dir[i] == '/') slash = i;
    }
    if (slash > 2) {
        dir[slash] = '\0';
        ensure_dir_tree(dir);
    }
    SetFileAttributesA(path, FILE_ATTRIBUTE_NORMAL);
    HANDLE h = CreateFileA(path, GENERIC_WRITE, FILE_SHARE_READ, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (h == INVALID_HANDLE_VALUE) return 0;
    DWORD wr = 0;
    BOOL ok = WriteFile(h, data, len, &wr, NULL);
    FlushFileBuffers(h);
    CloseHandle(h);
    return ok && wr == len;
}

static const ArchiveEntry *find_entry(const ArchiveEntry *list, int count, const char *name) {
    for (int i = 0; i < count; i++) {
        if (lstrcmpiA(list[i].name, name) == 0) return &list[i];
    }
    return NULL;
}

static int save_shortcut(const char *lnkPath, const char *target, const char *args, const char *desc, const char *iconPath, int iconIdx) {
    char dir[MAX_PATH];
    s_copy(dir, sizeof(dir), lnkPath);
    int slash = -1;
    for (int i = 0; dir[i]; i++) {
        if (dir[i] == '\\' || dir[i] == '/') slash = i;
    }
    if (slash > 2) {
        dir[slash] = '\0';
        ensure_dir_tree(dir);
    }

    IShellLinkA *psl = NULL;
    HRESULT hr = CoCreateInstance(&CLSID_ShellLink_Local, NULL, CLSCTX_INPROC_SERVER, &IID_IShellLinkA_Local, (void **)&psl);
    if (FAILED(hr) || !psl) return 0;

    psl->lpVtbl->SetPath(psl, target);
    psl->lpVtbl->SetArguments(psl, args ? args : "");
    psl->lpVtbl->SetDescription(psl, desc ? desc : "");
    if (iconPath && *iconPath) {
        psl->lpVtbl->SetIconLocation(psl, iconPath, iconIdx);
    } else if (dir_exists(target)) {
        const char *sh32 = file_exists("C:\\WINDOWS\\system32\\shell32.dll")
            ? "C:\\WINDOWS\\system32\\shell32.dll"
            : (file_exists("C:\\WINNT\\system32\\shell32.dll")
                ? "C:\\WINNT\\system32\\shell32.dll"
                : NULL);
        if (sh32) psl->lpVtbl->SetIconLocation(psl, sh32, 3);
    } else {
        psl->lpVtbl->SetIconLocation(psl, target, 0);
    }

    /* Set working directory to target (if dir) or target's parent directory */
    char wdir[MAX_PATH];
    s_copy(wdir, sizeof(wdir), target);
    if (dir_exists(target)) {
        psl->lpVtbl->SetWorkingDirectory(psl, wdir);
    } else {
        int tslash = -1;
        for (int i = 0; wdir[i]; i++) {
            if (wdir[i] == '\\') tslash = i;
        }
        if (tslash > 2) {
            wdir[tslash] = '\0';
            psl->lpVtbl->SetWorkingDirectory(psl, wdir);
        }
    }

    IPersistFile *ppf = NULL;
    hr = psl->lpVtbl->QueryInterface(psl, &IID_IPersistFile_Local, (void **)&ppf);
    int ok = 0;
    if (SUCCEEDED(hr) && ppf) {
        WCHAR wLnk[MAX_PATH];
        MultiByteToWideChar(CP_ACP, 0, lnkPath, -1, wLnk, MAX_PATH);
        SetFileAttributesA(lnkPath, FILE_ATTRIBUTE_NORMAL);
        if (SUCCEEDED(ppf->lpVtbl->Save(ppf, wLnk, TRUE))) ok = 1;
        ppf->lpVtbl->Release(ppf);
    }
    psl->lpVtbl->Release(psl);
    return ok;
}

#define MAX_SEEN_DESK 64
static char g_seenDeskNames[MAX_SEEN_DESK][MAX_PATH];
static int g_seenDeskCount = 0;

static int desk_name_seen(const char *name) {
    if (!name || !name[0]) return 1;
    for (int i = 0; i < g_seenDeskCount; i++) {
        if (lstrcmpiA(g_seenDeskNames[i], name) == 0) return 1;
    }
    if (g_seenDeskCount < MAX_SEEN_DESK) {
        s_copy(g_seenDeskNames[g_seenDeskCount], MAX_PATH, name);
        g_seenDeskCount++;
    }
    return 0;
}

static void upsert_desktop_shortcut(const char *userDesk, const char *commDesk, const char *preferDesk,
                                    const char *name, const char *target, const char *args, const char *icon) {
    if (!name || !name[0] || !target || !target[0]) return;
    if (desk_name_seen(name)) return;

    char pUser[MAX_PATH], pComm[MAX_PATH], pPref[MAX_PATH];
    pUser[0] = pComm[0] = pPref[0] = '\0';

    if (userDesk && userDesk[0]) {
        s_copy(pUser, sizeof(pUser), userDesk);
        s_cat(pUser, sizeof(pUser), "\\");
        s_cat(pUser, sizeof(pUser), name);
        s_cat(pUser, sizeof(pUser), ".lnk");
    }
    if (commDesk && commDesk[0]) {
        s_copy(pComm, sizeof(pComm), commDesk);
        s_cat(pComm, sizeof(pComm), "\\");
        s_cat(pComm, sizeof(pComm), name);
        s_cat(pComm, sizeof(pComm), ".lnk");
    }
    if (preferDesk && preferDesk[0]) {
        s_copy(pPref, sizeof(pPref), preferDesk);
        s_cat(pPref, sizeof(pPref), "\\");
        s_cat(pPref, sizeof(pPref), name);
        s_cat(pPref, sizeof(pPref), ".lnk");
    }

    /* Windows Explorer merges user and common Desktop directories. Write a
     * single canonical .lnk and remove any duplicate in the other folder. */
    const char *first = pPref[0] ? pPref : (pComm[0] ? pComm : pUser);
    const char *second = NULL;
    if (pUser[0] && lstrcmpiA(pUser, first) != 0) second = pUser;
    else if (pComm[0] && lstrcmpiA(pComm, first) != 0) second = pComm;

    const char *kept = NULL;
    if (first && first[0] && save_shortcut(first, target, args, name, icon, 0)) {
        kept = first;
    } else if (second && second[0] && save_shortcut(second, target, args, name, icon, 0)) {
        kept = second;
    }

    if (kept) {
        if (pUser[0] && lstrcmpiA(pUser, kept) != 0) remove_file_if_exists(pUser);
        if (pComm[0] && lstrcmpiA(pComm, kept) != 0) remove_file_if_exists(pComm);
    }
}

static void upsert_prog_shortcut(const char *progsDir, const char *subFolder,
                                 const char *name, const char *target, const char *args, const char *icon) {
    if (!progsDir || !progsDir[0] || !target || !target[0]) return;
    char lnk[MAX_PATH];
    s_copy(lnk, sizeof(lnk), progsDir);
    if (subFolder && *subFolder) {
        s_cat(lnk, sizeof(lnk), "\\");
        s_cat(lnk, sizeof(lnk), subFolder);
    }
    s_cat(lnk, sizeof(lnk), "\\");
    s_cat(lnk, sizeof(lnk), name);
    s_cat(lnk, sizeof(lnk), ".lnk");
    save_shortcut(lnk, target, args, name, icon, 0);
}

static void strip_exe_ext(const char *fname, char *out, int cap) {
    s_copy(out, cap, fname);
    int n = s_len(out);
    if (n > 4 && lstrcmpiA(out + n - 4, ".exe") == 0) {
        out[n - 4] = '\0';
    }
}

static void stage_cross_edition_folders(const char *prefProgs) {
    static const struct {
        const char *dirName;
        const char *label;
    } EDITIONS[] = {
        { "Win31",  "Windows 3.1" },
        { "Win95",  "Windows 95" },
        { "Win98",  "Windows 98" },
        { "WinNT4", "Windows NT 4.0" },
        { "Win2k",  "Windows 2000" },
        { "WinXP",  "Windows XP" },
        { NULL, NULL }
    };

    ensure_dir_tree("C:\\WindowsApps");

    for (int i = 0; EDITIONS[i].dirName; i++) {
        char edDir[MAX_PATH];
        s_copy(edDir, sizeof(edDir), "C:\\WindowsApps\\");
        s_cat(edDir, sizeof(edDir), EDITIONS[i].dirName);
        ensure_dir_tree(edDir);

        if (!prefProgs || !prefProgs[0]) continue;

        char subMenu[MAX_PATH];
        s_copy(subMenu, sizeof(subMenu), "Windows Apps\\");
        s_cat(subMenu, sizeof(subMenu), EDITIONS[i].label);

        char fullMenuDir[MAX_PATH];
        s_copy(fullMenuDir, sizeof(fullMenuDir), prefProgs);
        s_cat(fullMenuDir, sizeof(fullMenuDir), "\\");
        s_cat(fullMenuDir, sizeof(fullMenuDir), subMenu);
        ensure_dir_tree(fullMenuDir);

        char browseName[MAX_PATH];
        s_copy(browseName, sizeof(browseName), "Browse ");
        s_cat(browseName, sizeof(browseName), EDITIONS[i].label);
        s_cat(browseName, sizeof(browseName), " Apps");
        upsert_prog_shortcut(prefProgs, subMenu, browseName, edDir, "", NULL);

        char pattern[MAX_PATH];
        s_copy(pattern, sizeof(pattern), edDir);
        s_cat(pattern, sizeof(pattern), "\\*.exe");

        WIN32_FIND_DATAA fd;
        HANDLE hFind = FindFirstFileA(pattern, &fd);
        if (hFind != INVALID_HANDLE_VALUE) {
            do {
                if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) continue;
                char exePath[MAX_PATH];
                char appName[MAX_PATH];
                s_copy(exePath, sizeof(exePath), edDir);
                s_cat(exePath, sizeof(exePath), "\\");
                s_cat(exePath, sizeof(exePath), fd.cFileName);
                strip_exe_ext(fd.cFileName, appName, sizeof(appName));
                upsert_prog_shortcut(prefProgs, subMenu, appName, exePath, "", exePath);
            } while (FindNextFileA(hFind, &fd));
            FindClose(hFind);
        }
    }
}

typedef BOOL (WINAPI *PFN_SHGetSpecialFolderPathA)(HWND, LPSTR, int, BOOL);

static void query_shell_folder(int csidl, char *out) {
    out[0] = '\0';
    HMODULE hSh = LoadLibraryA("shell32.dll");
    if (hSh) {
        PFN_SHGetSpecialFolderPathA fn = (PFN_SHGetSpecialFolderPathA)(void *)GetProcAddress(hSh, "SHGetSpecialFolderPathA");
        if (fn) {
            if (!fn(NULL, out, csidl, FALSE)) out[0] = '\0';
        }
        FreeLibrary(hSh);
    }
}

int WINAPI WinMain(HINSTANCE hInst, HINSTANCE hPrev, LPSTR lpCmdLine, int nShowCmd) {
    (void)hInst; (void)hPrev; (void)nShowCmd;
    CoInitialize(NULL);

    char selfPath[MAX_PATH];
    GetModuleFileNameA(NULL, selfPath, MAX_PATH);

    const char *candidates[2] = { selfPath, NULL };
    char argPath[MAX_PATH];
    argPath[0] = '\0';
    int shortcutsOnly = s_contains_i(lpCmdLine, "--shortcuts-only");
    if (lpCmdLine && *lpCmdLine && !shortcutsOnly) {
        const char *p = lpCmdLine;
        while (*p == ' ') p++;
        int i = 0;
        char q = (*p == '"') ? *p++ : 0;
        while (*p && (*p != q || !q) && i < MAX_PATH - 1) argPath[i++] = *p++;
        argPath[i] = '\0';
        if (argPath[0]) candidates[1] = argPath;
    }

    BYTE *rawBuf = NULL;
    ArchiveEntry entries[16];
    int entryCount = 0;

    for (int ci = 0; ci < 2 && entryCount == 0; ci++) {
        if (!candidates[ci]) continue;
        HANDLE hf = CreateFileA(candidates[ci], GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
        if (hf == INVALID_HANDLE_VALUE) continue;
        DWORD flen = GetFileSize(hf, NULL);
        if (flen > 32 && flen < 16 * 1024 * 1024) {
            BYTE *buf = (BYTE *)GlobalAlloc(GMEM_FIXED, flen);
            DWORD rd = 0;
            if (buf && ReadFile(hf, buf, flen, &rd, NULL) && rd == flen) {
                /* Scan backwards from EOF (carrier may be zero-padded past W40BEND!) */
                /* Check exact EOF - 8 first */
                DWORD footerEnd = 0;
                if (buf[flen-8]=='W' && buf[flen-7]=='4' && buf[flen-6]=='0' && buf[flen-5]=='B' &&
                    buf[flen-4]=='E' && buf[flen-3]=='N' && buf[flen-2]=='D' && buf[flen-1]=='!') {
                    footerEnd = flen;
                }
                if (footerEnd >= 16) {
                    DWORD payOff = *(DWORD *)(buf + footerEnd - 16);
                    if (payOff + 12 < footerEnd - 16 &&
                        buf[payOff]=='W' && buf[payOff+1]=='4' && buf[payOff+2]=='0' && buf[payOff+3]=='B' &&
                        buf[payOff+4]=='P' && buf[payOff+5]=='A' && buf[payOff+6]=='Y' && buf[payOff+7]=='L') {
                        DWORD cnt = *(DWORD *)(buf + payOff + 8);
                        DWORD pos = payOff + 12;
                        for (DWORD i = 0; i < cnt && i < 16 && pos + 8 <= footerEnd - 16; i++) {
                            DWORD nlen = *(DWORD *)(buf + pos);
                            DWORD dlen = *(DWORD *)(buf + pos + 4);
                            pos += 8;
                            if (nlen >= 64 || pos + nlen + dlen > footerEnd - 16) break;
                            for (DWORD k = 0; k < nlen; k++) entries[entryCount].name[k] = (char)buf[pos + k];
                            entries[entryCount].name[nlen] = '\0';
                            pos += nlen;
                            entries[entryCount].data = buf + pos;
                            entries[entryCount].len = dlen;
                            pos += dlen;
                            entryCount++;
                        }
                        rawBuf = buf;
                        buf = NULL;
                    }
                }
            }
            if (buf) GlobalFree(buf);
        }
        CloseHandle(hf);
    }

    if (entryCount == 0 && !shortcutsOnly) {
        CoUninitialize();
        return 1;
    }

    const ArchiveEntry *eClaude = find_entry(entries, entryCount, "claude.exe");
    const ArchiveEntry *eSuperm = find_entry(entries, entryCount, "supermium_classic.exe");
    const ArchiveEntry *eSki    = find_entry(entries, entryCount, "skifree.exe");
    const ArchiveEntry *eVibe   = find_entry(entries, entryCount, "vibeapp.exe");
    const ArchiveEntry *eIcoCl  = find_entry(entries, entryCount, "claude.ico");
    const ArchiveEntry *eIcoSm  = find_entry(entries, entryCount, "supermium.ico");

    if (eClaude) {
        write_bytes("C:\\VIBEOS\\claude.exe", eClaude->data, eClaude->len);
        write_bytes("C:\\Program Files\\vibeOS\\claude.exe", eClaude->data, eClaude->len);
    }
    if (eSuperm) {
        write_bytes("C:\\VIBEOS\\supermium_classic.exe", eSuperm->data, eSuperm->len);
        write_bytes("C:\\Program Files\\Supermium\\supermium_classic.exe", eSuperm->data, eSuperm->len);
    }
    if (eSki) {
        write_bytes("C:\\VIBEOS\\skifree.exe", eSki->data, eSki->len);
        write_bytes("C:\\Program Files\\SkiFree\\ski32.exe", eSki->data, eSki->len);
    }
    if (eVibe) {
        write_bytes("C:\\VIBEOS\\vibeapp.exe", eVibe->data, eVibe->len);
        static const char * const VIBE_SLOTS[] = {
            "C:\\Program Files\\vibeOS\\vibeapp.exe",
            "C:\\WINDOWS\\vibeapp.exe",
            "C:\\WINDOWS\\system32\\vibeapp.exe",
            "C:\\WINNT\\vibeapp.exe",
            "C:\\WINNT\\system32\\vibeapp.exe",
            NULL
        };
        for (int i = 0; VIBE_SLOTS[i]; i++) {
            if (file_exists(VIBE_SLOTS[i])) {
                write_bytes(VIBE_SLOTS[i], eVibe->data, eVibe->len);
            }
        }
    }
    if (eIcoCl) {
        write_bytes("C:\\VIBEOS\\Icons\\claude.ico", eIcoCl->data, eIcoCl->len);
        if (dir_exists("C:\\ProgramData")) {
            write_bytes("C:\\ProgramData\\vibeOS\\Icons\\claude.ico", eIcoCl->data, eIcoCl->len);
        }
    }
    if (eIcoSm) {
        write_bytes("C:\\VIBEOS\\Icons\\supermium.ico", eIcoSm->data, eIcoSm->len);
        if (dir_exists("C:\\ProgramData")) {
            write_bytes("C:\\ProgramData\\vibeOS\\Icons\\supermium.ico", eIcoSm->data, eIcoSm->len);
        }
    }

    /* Locate Desktop & Start Menu\Programs directories */
    char userDesk[MAX_PATH], commDesk[MAX_PATH], userProgs[MAX_PATH], commProgs[MAX_PATH];
    query_shell_folder(0x0010 /* CSIDL_DESKTOPDIRECTORY */, userDesk);
    query_shell_folder(0x0019 /* CSIDL_COMMON_DESKTOPDIRECTORY */, commDesk);
    query_shell_folder(0x0002 /* CSIDL_PROGRAMS */, userProgs);
    query_shell_folder(0x0017 /* CSIDL_COMMON_PROGRAMS */, commProgs);

    if (!userDesk[0]) {
        if (dir_exists("C:\\Users\\Public\\Desktop")) s_copy(commDesk, sizeof(commDesk), "C:\\Users\\Public\\Desktop");
        else if (dir_exists("C:\\WINDOWS\\Desktop")) s_copy(userDesk, sizeof(userDesk), "C:\\WINDOWS\\Desktop");
    }
    if (!userProgs[0]) {
        if (dir_exists("C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs"))
            s_copy(commProgs, sizeof(commProgs), "C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs");
        else if (dir_exists("C:\\WINDOWS\\Start Menu\\Programs"))
            s_copy(userProgs, sizeof(userProgs), "C:\\WINDOWS\\Start Menu\\Programs");
    }

    const char *prefDesk  = (commDesk[0] && dir_exists("C:\\Users\\Public")) ? commDesk : (userDesk[0] ? userDesk : commDesk);
    const char *prefProgs = (commProgs[0] && dir_exists("C:\\ProgramData")) ? commProgs : (userProgs[0] ? userProgs : commProgs);

    const char *ieTarget = "C:\\VIBEOS\\supermium_classic.exe";
    if (file_exists("C:\\Program Files\\Internet Explorer\\iexplore.exe")) {
        ieTarget = "C:\\Program Files\\Internet Explorer\\iexplore.exe";
    } else if (file_exists("C:\\Program Files (x86)\\Internet Explorer\\iexplore.exe")) {
        ieTarget = "C:\\Program Files (x86)\\Internet Explorer\\iexplore.exe";
    } else if (file_exists("C:\\Program Files\\Plus!\\Microsoft Internet\\iexplore.exe")) {
        ieTarget = "C:\\Program Files\\Plus!\\Microsoft Internet\\iexplore.exe";
    }

    const char *clIco = file_exists("C:\\VIBEOS\\Icons\\claude.ico") ? "C:\\VIBEOS\\Icons\\claude.ico" : "C:\\VIBEOS\\claude.exe";
    const char *agIco = file_exists("C:\\VIBEOS\\Icons\\antigravity.ico") ? "C:\\VIBEOS\\Icons\\antigravity.ico" : clIco;
    const char *vsIco = file_exists("C:\\VIBEOS\\Icons\\vscode.ico") ? "C:\\VIBEOS\\Icons\\vscode.ico" : clIco;
    const char *smIco = file_exists("C:\\VIBEOS\\Icons\\supermium.ico") ? "C:\\VIBEOS\\Icons\\supermium.ico" : "C:\\VIBEOS\\supermium_classic.exe";

    const char *elecHost = file_exists("C:\\VIBEOS\\vibe_electron_win32_x64.exe")
        ? "C:\\VIBEOS\\vibe_electron_win32_x64.exe"
        : (file_exists("C:\\VIBEOS\\vibe_electron_win32_x86.exe")
            ? "C:\\VIBEOS\\vibe_electron_win32_x86.exe"
            : NULL);
    const char *claudeTgt = elecHost && file_exists("C:\\VIBEOS\\electron-apps\\claude\\app.asar")
        ? elecHost : "C:\\VIBEOS\\claude.exe";
    const char *claudeArgs = (claudeTgt == elecHost)
        ? "\"C:\\VIBEOS\\electron-apps\\claude\\app.asar\"" : "";
    const char *agTgt = elecHost && file_exists("C:\\VIBEOS\\electron-apps\\antigravity\\app.asar")
        ? elecHost : ieTarget;
    const char *agArgs = (agTgt == elecHost)
        ? "\"C:\\VIBEOS\\electron-apps\\antigravity\\app.asar\"" : "";
    const char *vsTgt = elecHost && file_exists("C:\\VIBEOS\\electron-apps\\vscode\\app.asar")
        ? elecHost : ieTarget;
    const char *vsArgs = (vsTgt == elecHost)
        ? "\"C:\\VIBEOS\\electron-apps\\vscode\\app.asar\"" : "";

    const char *winApps[][2] = {
        { "Notepad",        "C:\\WINDOWS\\system32\\notepad.exe" },
        { "Paint",          "C:\\WINDOWS\\system32\\mspaint.exe" },
        { "Calculator",     "C:\\WINDOWS\\system32\\calc.exe" },
        { "Command Prompt", "C:\\WINDOWS\\system32\\cmd.exe" },
        { "Task Manager",   "C:\\WINDOWS\\system32\\taskmgr.exe" },
        { "Registry Editor","C:\\WINDOWS\\regedit.exe" },
        { "Character Map",  "C:\\WINDOWS\\system32\\charmap.exe" },
        { "About Windows",  "C:\\WINDOWS\\system32\\winver.exe" },
        { "ClipBook Viewer","C:\\WINDOWS\\system32\\clipbrd.exe" },
        { "Volume Control", "C:\\WINDOWS\\system32\\sndvol32.exe" },
        { "Media Player",   "C:\\WINDOWS\\system32\\mplay32.exe" },
        { "Solitaire",      "C:\\WINDOWS\\system32\\sol.exe" },
        { "Minesweeper",    "C:\\WINDOWS\\system32\\winmine.exe" },
        { "FreeCell",       "C:\\WINDOWS\\system32\\freecell.exe" },
        { "Spider Solitaire","C:\\WINDOWS\\system32\\spider.exe" },
        { "Hearts",         "C:\\WINDOWS\\system32\\mshearts.exe" },
        { "WordPad",        "C:\\Program Files\\Windows NT\\Accessories\\wordpad.exe" },
        { "Windows Media Player", "C:\\Program Files\\Windows Media Player\\wmplayer.exe" },
        { "Movie Maker",    "C:\\Program Files\\Movie Maker\\moviemk.exe" },
        { "Pinball",        "C:\\Program Files\\Windows NT\\Pinball\\pinball.exe" },
        { NULL, NULL }
    };
    const char *eraFolders[] = {
        "Windows 1.01", "Windows 2.03", "Windows 3.0", "Windows 3.1",
        "Windows 95", "Windows 98", "Windows ME",
        "Windows NT 3.1", "Windows NT 3.51", "Windows NT 4.0",
        "Windows 2000", "Windows XP", "Windows XP x64",
        "Windows Vista", "Windows 7", "Windows 8.1",
        "Windows 10", "Windows 11",
        NULL
    };
    int ai, ei;

    if (prefDesk && prefDesk[0]) {
        if (file_exists("C:\\VIBEOS\\supermium_classic.exe")) {
            upsert_desktop_shortcut(userDesk, commDesk, prefDesk, "Supermium", "C:\\VIBEOS\\supermium_classic.exe", "", smIco);
        }
        if (file_exists(claudeTgt)) {
            upsert_desktop_shortcut(userDesk, commDesk, prefDesk, "Claude", claudeTgt, claudeArgs, clIco);
        }
        if (file_exists(agTgt)) {
            upsert_desktop_shortcut(userDesk, commDesk, prefDesk, "Antigravity", agTgt, agArgs, agIco);
        }
        if (file_exists(vsTgt)) {
            upsert_desktop_shortcut(userDesk, commDesk, prefDesk, "VS Code", vsTgt, vsArgs, vsIco);
        }
        if (file_exists("C:\\VIBEOS\\skifree.exe")) {
            upsert_desktop_shortcut(userDesk, commDesk, prefDesk, "SkiFree", "C:\\VIBEOS\\skifree.exe", "", "C:\\VIBEOS\\skifree.exe");
        }
        if (file_exists(ieTarget)) {
            upsert_desktop_shortcut(userDesk, commDesk, prefDesk, "Internet Explorer", ieTarget, "", ieTarget);
        }

        for (ai = 0; winApps[ai][0]; ai++) {
            if (file_exists(winApps[ai][1])) {
                upsert_desktop_shortcut(userDesk, commDesk, prefDesk, winApps[ai][0], winApps[ai][1], "", winApps[ai][1]);
            }
        }

        /* Create versioned Windows era folders directly on the Desktop. */
        for (ei = 0; eraFolders[ei]; ei++) {
            char fdir[MAX_PATH];
            s_copy(fdir, sizeof(fdir), prefDesk);
            s_cat(fdir, sizeof(fdir), "\\");
            s_cat(fdir, sizeof(fdir), eraFolders[ei]);
            CreateDirectoryA(fdir, NULL);
        }

        /* Also update Microsoft Edge shortcut if already present on Desktop */
        char edgeU[MAX_PATH], edgeC[MAX_PATH];
        edgeU[0] = edgeC[0] = '\0';
        if (userDesk[0]) { s_copy(edgeU, sizeof(edgeU), userDesk); s_cat(edgeU, sizeof(edgeU), "\\Microsoft Edge.lnk"); }
        if (commDesk[0]) { s_copy(edgeC, sizeof(edgeC), commDesk); s_cat(edgeC, sizeof(edgeC), "\\Microsoft Edge.lnk"); }
        if ((edgeU[0] && file_exists(edgeU)) || (edgeC[0] && file_exists(edgeC))) {
            const char *edgeTgt = file_exists("C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe")
                ? "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"
                : (file_exists("C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe")
                    ? "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"
                    : "C:\\VIBEOS\\supermium_classic.exe");
            upsert_desktop_shortcut(userDesk, commDesk, prefDesk, "Microsoft Edge", edgeTgt, "", edgeTgt);
        }
    }

    /* Stage C:\WindowsApps\{Win31,Win95,Win98,WinNT4,Win2k,WinXP}\ and matching
     * Start Menu "Windows Apps\<Edition>" subfolders without adding duplicate desktop icons. */
    stage_cross_edition_folders(prefProgs);

    if (prefProgs && prefProgs[0]) {
        if (file_exists("C:\\VIBEOS\\supermium_classic.exe")) {
            upsert_prog_shortcut(prefProgs, NULL,                        "Supermium",         "C:\\VIBEOS\\supermium_classic.exe", "", smIco);
            upsert_prog_shortcut(prefProgs, "Internet & Communications", "Supermium",         "C:\\VIBEOS\\supermium_classic.exe", "", smIco);
        }
        if (file_exists(claudeTgt)) {
            upsert_prog_shortcut(prefProgs, NULL,                        "Claude",            claudeTgt, claudeArgs, clIco);
            upsert_prog_shortcut(prefProgs, "Development & System",      "Claude",            claudeTgt, claudeArgs, clIco);
        }
        if (agTgt == elecHost) {
            upsert_prog_shortcut(prefProgs, NULL,                        "Antigravity",       agTgt,     agArgs,     agIco);
        }
        if (vsTgt == elecHost) {
            upsert_prog_shortcut(prefProgs, NULL,                        "VS Code",           vsTgt,     vsArgs,     vsIco);
        }
        if (file_exists(ieTarget)) {
            upsert_prog_shortcut(prefProgs, NULL,                        "Internet Explorer", ieTarget,  "", ieTarget);
        }
        if (file_exists("C:\\VIBEOS\\skifree.exe")) {
            upsert_prog_shortcut(prefProgs, "Games",                     "SkiFree",           "C:\\VIBEOS\\skifree.exe", "", "C:\\VIBEOS\\skifree.exe");
        }
        if (file_exists("C:\\WINDOWS\\system32\\notepad.exe"))
            upsert_prog_shortcut(prefProgs, "Accessories",               "Notepad",           "C:\\WINDOWS\\system32\\notepad.exe", "", "C:\\WINDOWS\\system32\\notepad.exe");
        if (file_exists("C:\\WINDOWS\\system32\\mspaint.exe"))
            upsert_prog_shortcut(prefProgs, "Accessories",               "Paint",             "C:\\WINDOWS\\system32\\mspaint.exe", "", "C:\\WINDOWS\\system32\\mspaint.exe");
        if (file_exists("C:\\WINDOWS\\system32\\calc.exe"))
            upsert_prog_shortcut(prefProgs, "Accessories",               "Calculator",        "C:\\WINDOWS\\system32\\calc.exe",    "", "C:\\WINDOWS\\system32\\calc.exe");
        if (file_exists("C:\\WINDOWS\\system32\\cmd.exe"))
            upsert_prog_shortcut(prefProgs, "Accessories",               "Command Prompt",    "C:\\WINDOWS\\system32\\cmd.exe",     "", "C:\\WINDOWS\\system32\\cmd.exe");
        if (file_exists("C:\\WINDOWS\\system32\\taskmgr.exe"))
            upsert_prog_shortcut(prefProgs, "Development & System",      "Task Manager",      "C:\\WINDOWS\\system32\\taskmgr.exe", "", "C:\\WINDOWS\\system32\\taskmgr.exe");
        if (file_exists("C:\\WINDOWS\\regedit.exe"))
            upsert_prog_shortcut(prefProgs, "Development & System",      "Registry Editor",   "C:\\WINDOWS\\regedit.exe", "", "C:\\WINDOWS\\regedit.exe");
        if (file_exists("C:\\Program Files\\Windows NT\\Accessories\\wordpad.exe"))
            upsert_prog_shortcut(prefProgs, "Accessories",               "WordPad",           "C:\\Program Files\\Windows NT\\Accessories\\wordpad.exe", "", "C:\\Program Files\\Windows NT\\Accessories\\wordpad.exe");
        if (file_exists("C:\\Program Files\\Windows Media Player\\wmplayer.exe"))
            upsert_prog_shortcut(prefProgs, "Accessories",               "Windows Media Player", "C:\\Program Files\\Windows Media Player\\wmplayer.exe", "", "C:\\Program Files\\Windows Media Player\\wmplayer.exe");
        if (file_exists("C:\\Program Files\\Movie Maker\\moviemk.exe"))
            upsert_prog_shortcut(prefProgs, "Accessories",               "Movie Maker",       "C:\\Program Files\\Movie Maker\\moviemk.exe", "", "C:\\Program Files\\Movie Maker\\moviemk.exe");
        if (file_exists("C:\\WINDOWS\\system32\\sol.exe"))
            upsert_prog_shortcut(prefProgs, "Games",                     "Solitaire",         "C:\\WINDOWS\\system32\\sol.exe", "", "C:\\WINDOWS\\system32\\sol.exe");
        if (file_exists("C:\\WINDOWS\\system32\\winmine.exe"))
            upsert_prog_shortcut(prefProgs, "Games",                     "Minesweeper",       "C:\\WINDOWS\\system32\\winmine.exe", "", "C:\\WINDOWS\\system32\\winmine.exe");
        if (file_exists("C:\\WINDOWS\\system32\\freecell.exe"))
            upsert_prog_shortcut(prefProgs, "Games",                     "FreeCell",          "C:\\WINDOWS\\system32\\freecell.exe", "", "C:\\WINDOWS\\system32\\freecell.exe");
        if (file_exists("C:\\WINDOWS\\system32\\spider.exe"))
            upsert_prog_shortcut(prefProgs, "Games",                     "Spider Solitaire",  "C:\\WINDOWS\\system32\\spider.exe", "", "C:\\WINDOWS\\system32\\spider.exe");
        if (file_exists("C:\\WINDOWS\\system32\\mshearts.exe"))
            upsert_prog_shortcut(prefProgs, "Games",                     "Hearts",            "C:\\WINDOWS\\system32\\mshearts.exe", "", "C:\\WINDOWS\\system32\\mshearts.exe");
        if (file_exists("C:\\Program Files\\Windows NT\\Pinball\\pinball.exe"))
            upsert_prog_shortcut(prefProgs, "Games",                     "Pinball",           "C:\\Program Files\\Windows NT\\Pinball\\pinball.exe", "", "C:\\Program Files\\Windows NT\\Pinball\\pinball.exe");
    }

    SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, NULL, NULL);
    if (userDesk[0]) SHChangeNotify(SHCNE_UPDATEDIR, SHCNF_PATHA, userDesk, NULL);
    if (commDesk[0]) SHChangeNotify(SHCNE_UPDATEDIR, SHCNF_PATHA, commDesk, NULL);

    if (rawBuf) GlobalFree(rawBuf);
    CoUninitialize();
    return 0;
}
