/*
 * Supermium Classic (supermium_classic.exe) - Native Win32 Browser & Supermium Launcher
 * for all 32-bit and 64-bit Windows guests (NT 3.51, Win95, NT 4.0, Win98, WinME,
 * Win2000, WinXP, Win7, Win8.1, Win10, Win11).
 *
 * Features:
 *   1. If full Chromium 150 Supermium (D:\Supermium\chrome.exe or C:\Supermium\chrome.exe)
 *      is mounted on NT 5.0+ (Win2000 through Win11) and --classic is not passed, delegates
 *      to chrome.exe --no-sandbox --disable-gpu --no-first-run.
 *   2. Otherwise opens the built-in native Win32 Supermium Classic browser window with:
 *      - Multi-tab Chromium-styled tab strip (+ New Tab, close tab, active tab switching)
 *      - Back, Forward, Reload, Home, editable Omnibox URL bar, Go, and Source toggle
 *      - Bookmarks bar (Supermium Home, Example.com, vibeOS Network, Claude Guide, Version)
 *      - Real HTTP/HTTPS fetching via dynamic WININET.DLL (HTTPS + redirects) with direct
 *        WSOCK32.DLL HTTP/1.0 TCP fallback for NT 3.51 / Win95 RTM
 *      - Real HTML tokenizer & GDI document layout engine (headings, paragraphs, lists,
 *        code blocks, horizontal rules, entity decoding, and clickable <a href> hyperlinks)
 *
 * Built with -nostdlib (KERNEL32, USER32, GDI32, WSOCK32; PE subsystem 3.10), zero msvcrt.dll,
 * zero MessageBoxA, zero 0x40000099 traps.
 */

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <winsock.h>

#ifndef WM_MOUSEWHEEL
#define WM_MOUSEWHEEL 0x020A
#endif
#ifndef IDC_HAND
#define IDC_HAND MAKEINTRESOURCEA(32649)
#endif

#define IDI_SUPERMIUM_ICON 101
#define ID_BTN_BACK        301
#define ID_BTN_FWD         302
#define ID_BTN_RELOAD      303
#define ID_BTN_HOME        304
#define ID_EDIT_URL        305
#define ID_BTN_GO          306
#define ID_BTN_SRC         307
#define ID_BM_BASE         320

#define WM_APP_FETCH_DONE  (WM_USER + 55)

#define MAX_TABS           5
#define MAX_HISTORY        12
#define MAX_URL_LEN        384
#define MAX_HTML_BYTES     49152
#define MAX_BLOCKS         192
#define MAX_BLOCK_TEXT     768

typedef enum {
    BLK_H1 = 0,
    BLK_H2,
    BLK_H3,
    BLK_P,
    BLK_LI,
    BLK_PRE,
    BLK_LINK,
    BLK_HR
} BlockKind;

typedef struct {
    BlockKind kind;
    char text[MAX_BLOCK_TEXT];
    char href[MAX_URL_LEN];
    int y;
    int h;
} DocBlock;

typedef struct {
    int used;
    char title[64];
    char url[MAX_URL_LEN];
    char history[MAX_HISTORY][MAX_URL_LEN];
    int histCount;
    int histPos;
    int showSource;
    int scrollY;
    int contentH;
    char rawHtml[MAX_HTML_BYTES];
    int blockCount;
    DocBlock blocks[MAX_BLOCKS];
} BrowserTab;

static HINSTANCE g_hInst;
static HWND g_hMain;
static HWND g_hView;
static HWND g_hBack, g_hFwd, g_hReload, g_hHome, g_hUrl, g_hGo, g_hSrc;
static HWND g_hBm[5];
static WNDPROC g_origUrlProc;

static HFONT g_fontUi;
static HFONT g_fontUiBold;
static HFONT g_fontH1;
static HFONT g_fontH2;
static HFONT g_fontBody;
static HFONT g_fontLink;
static HFONT g_fontMono;

static HBRUSH g_brTabStrip;
static HBRUSH g_brTabActive;
static HBRUSH g_brTabIdle;
static HBRUSH g_brToolbar;
static HBRUSH g_brPage;
static HBRUSH g_brCode;
static HBRUSH g_brStatus;
static HBRUSH g_brBlue;

static HCURSOR g_curArrow;
static HCURSOR g_curHand;

static BrowserTab g_tabs[MAX_TABS];
static int g_tabCount = 0;
static int g_curTab = 0;
static volatile LONG g_fetching = 0;
static char g_status[192] = "Ready - Supermium Classic 150 Engine";

static char g_reqUrl[MAX_URL_LEN];
static int g_reqTab = 0;
static char g_respBuf[MAX_HTML_BYTES];
static char g_respStatus[160];

static const char *BM_LABELS[5] = {
    "Supermium Home",
    "Example.com",
    "vibeOS Portal",
    "Claude Guide",
    "about:version"
};

static const char *BM_URLS[5] = {
    "about:supermium",
    "http://example.com/",
    "about:vibeos",
    "about:claude",
    "about:version"
};

/* Minimal CRT-free memory/string primitives */
void *memset(void *dst, int c, size_t n) {
    unsigned char *d = (unsigned char *)dst;
    while (n--) *d++ = (unsigned char)c;
    return dst;
}

void *memcpy(void *dst, const void *src, size_t n) {
    unsigned char *d = (unsigned char *)dst;
    const unsigned char *s = (const unsigned char *)src;
    while (n--) *d++ = *s++;
    return dst;
}

void *memmove(void *dst, const void *src, size_t n) {
    unsigned char *d = (unsigned char *)dst;
    const unsigned char *s = (const unsigned char *)src;
    if (d < s || d >= s + n) {
        while (n--) *d++ = *s++;
    } else {
        d += n; s += n;
        while (n--) *--d = *--s;
    }
    return dst;
}

size_t strlen(const char *s) {
    size_t n = 0;
    if (!s) return 0;
    while (s[n]) n++;
    return n;
}

static int s_len(const char *s) { return (int)strlen(s); }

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

static char c_lo(char c) {
    return (c >= 'A' && c <= 'Z') ? (char)(c + 32) : c;
}

static int s_eq_ci(const char *a, const char *b) {
    if (!a || !b) return 0;
    while (*a && *b) {
        if (c_lo(*a++) != c_lo(*b++)) return 0;
    }
    return *a == '\0' && *b == '\0';
}

static int s_starts_ci(const char *s, const char *pfx) {
    if (!s || !pfx) return 0;
    while (*pfx) {
        if (c_lo(*s++) != c_lo(*pfx++)) return 0;
    }
    return 1;
}

static int s_has_ci(const char *hay, const char *ndl) {
    int i, j;
    if (!hay || !ndl || !*ndl) return 0;
    for (i = 0; hay[i]; i++) {
        for (j = 0; ndl[j] && hay[i + j]; j++) {
            if (c_lo(hay[i + j]) != c_lo(ndl[j])) break;
        }
        if (!ndl[j]) return 1;
    }
    return 0;
}

static void s_utoa(DWORD v, char *out) {
    char tmp[16];
    int n = 0, i = 0;
    if (v == 0) { out[0] = '0'; out[1] = '\0'; return; }
    while (v > 0 && n < 15) { tmp[n++] = (char)('0' + (v % 10)); v /= 10; }
    while (n > 0) out[i++] = tmp[--n];
    out[i] = '\0';
}

/* Built-in pages */
static void build_about_page(const char *url, char *out, int cap) {
    out[0] = '\0';
    if (s_eq_ci(url, "about:version")) {
        DWORD ver = GetVersion();
        DWORD maj = ver & 0xFF;
        DWORD min = (ver >> 8) & 0xFF;
        BOOL is9x = (ver & 0x80000000u) != 0;
        MEMORYSTATUS ms;
        memset(&ms, 0, sizeof(ms));
        ms.dwLength = sizeof(ms);
        GlobalMemoryStatus(&ms);
        HMODULE hInet = LoadLibraryA("wininet.dll");
        int hasWinInet = (hInet != NULL);
        if (hInet) FreeLibrary(hInet);

        char n1[16], n2[16], n3[16];
        s_utoa(maj, n1);
        s_utoa(min, n2);
        s_utoa((DWORD)(ms.dwTotalPhys / (1024 * 1024)), n3);

        s_cat(out, cap,
            "<html><head><title>About Supermium</title></head><body>"
            "<h1>Supermium 150.0.7871.289 (Classic Win32 Build)</h1>"
            "<p>Native 32-bit in-guest browser engine compatible with Windows NT 3.51 through Windows 11.</p><hr>"
            "<h2>Live Guest Environment</h2><ul><li>OS Kernel: Windows ");
        s_cat(out, cap, is9x ? "9x (" : "NT (");
        s_cat(out, cap, n1); s_cat(out, cap, "."); s_cat(out, cap, n2);
        s_cat(out, cap, ")</li><li>Physical Memory: ");
        s_cat(out, cap, n3);
        s_cat(out, cap, " MiB</li><li>Transport Stack: ");
        s_cat(out, cap, hasWinInet ? "WinInet HTTP/HTTPS + Winsock 1.1 TCP" : "Winsock 1.1 Raw HTTP/1.0 TCP");
        s_cat(out, cap,
            "</li><li>Executable ABI: i686 PE32 GUI (Subsystem 3.10, zero CRT)</li></ul>"
            "<p><a href=\"about:supermium\">Return to Supermium Start Page</a></p>"
            "</body></html>");
        return;
    }

    if (s_eq_ci(url, "about:vibeos")) {
        s_copy(out, cap,
            "<html><head><title>vibeOS In-Guest Suite</title></head><body>"
            "<h1>vibeOS Native In-Guest Applications</h1>"
            "<p>Every desktop and Start Menu application in this Windows VM runs directly inside the guest CPU and Win32 GDI framebuffer.</p>"
            "<h2>Installed Suite</h2>"
            "<ul>"
            "<li>Supermium Browser: Multi-tab HTTP/HTML browser using WinInet and Winsock.</li>"
            "<li>Claude Desktop (claude.exe): Native Win32 AI assistant with live guest telemetry.</li>"
            "<li>SkiFree (skifree.exe): Classic 32-bit Windows downhill skiing game by Chris Pirih.</li>"
            "<li>Internet Explorer (iexplore.exe): Microsoft classic browser where installed on disk.</li>"
            "</ul><hr>"
            "<p><a href=\"http://example.com/\">Test Live HTTP Fetch (http://example.com/)</a></p>"
            "<p><a href=\"about:version\">Inspect Guest OS & Browser Version</a></p>"
            "</body></html>");
        return;
    }

    if (s_eq_ci(url, "about:claude")) {
        s_copy(out, cap,
            "<html><head><title>Claude for Windows</title></head><body>"
            "<h1>Claude Desktop for Classic & Modern Windows</h1>"
            "<p>Launch claude.exe from the Desktop or Start Menu to open the native Win32 Claude chat workspace.</p>"
            "<h2>Capabilities</h2>"
            "<ul>"
            "<li>Switch between Claude Sonnet 4.6, Claude Opus 4.7, and Claude Haiku 4.5.</li>"
            "<li>Inspect live guest OS version, RAM, uptime, and display metrics.</li>"
            "<li>Evaluate arithmetic, generate portable C/Win32 code, or connect via C:\\VIBEOS\\CLAUDE.HOST.</li>"
            "</ul>"
            "<p><a href=\"about:supermium\">Back to Supermium Home</a></p>"
            "</body></html>");
        return;
    }

    if (s_eq_ci(url, "about:blank")) {
        s_copy(out, cap, "<html><head><title>about:blank</title></head><body></body></html>");
        return;
    }

    s_copy(out, cap,
        "<html><head><title>Supermium Start Page</title></head><body>"
        "<h1>Supermium</h1>"
        "<p>Fast, lightweight native Win32 web browser running directly inside your Windows guest OS.</p>"
        "<hr>"
        "<h2>Quick Links</h2>"
        "<p><a href=\"http://example.com/\">http://example.com/ - Live Internet Test Page</a></p>"
        "<p><a href=\"http://info.cern.ch/\">http://info.cern.ch/ - First Website at CERN</a></p>"
        "<p><a href=\"about:vibeos\">about:vibeos - vibeOS In-Guest Application Suite</a></p>"
        "<p><a href=\"about:claude\">about:claude - Claude Desktop Assistant Guide</a></p>"
        "<p><a href=\"about:version\">about:version - Supermium & Windows Guest Diagnostics</a></p>"
        "<hr>"
        "<h3>Navigation Tips</h3>"
        "<ul>"
        "<li>Enter any http:// URL (or local file:///C:/... path) in the address bar above and press Enter.</li>"
        "<li>Click the + button on the tab strip to open multiple independent browser tabs.</li>"
        "<li>Click Source on the toolbar to inspect raw HTML markup for any page.</li>"
        "</ul>"
        "</body></html>");
}

/* Dynamic WinInet fetch (supports HTTP and HTTPS when guest OS provides wininet.dll) */
typedef void *HINTERNET_V;
typedef HINTERNET_V (WINAPI *PFN_InternetOpenA)(LPCSTR, DWORD, LPCSTR, LPCSTR, DWORD);
typedef HINTERNET_V (WINAPI *PFN_InternetOpenUrlA)(HINTERNET_V, LPCSTR, LPCSTR, DWORD, DWORD, DWORD_PTR);
typedef BOOL (WINAPI *PFN_InternetReadFile)(HINTERNET_V, LPVOID, DWORD, LPDWORD);
typedef BOOL (WINAPI *PFN_InternetCloseHandle)(HINTERNET_V);

static int fetch_via_wininet(const char *url, char *out, int cap, char *statusOut, int statusCap) {
    HMODULE hMod = LoadLibraryA("wininet.dll");
    if (!hMod) return 0;

    PFN_InternetOpenA pOpen = (PFN_InternetOpenA)(void *)GetProcAddress(hMod, "InternetOpenA");
    PFN_InternetOpenUrlA pOpenUrl = (PFN_InternetOpenUrlA)(void *)GetProcAddress(hMod, "InternetOpenUrlA");
    PFN_InternetReadFile pRead = (PFN_InternetReadFile)(void *)GetProcAddress(hMod, "InternetReadFile");
    PFN_InternetCloseHandle pClose = (PFN_InternetCloseHandle)(void *)GetProcAddress(hMod, "InternetCloseHandle");
    if (!pOpen || !pOpenUrl || !pRead || !pClose) {
        FreeLibrary(hMod);
        return 0;
    }

    HINTERNET_V hSession = pOpen("Mozilla/5.0 (Windows; Supermium/150.0)", 0 /* PRECONFIG */, NULL, NULL, 0);
    if (!hSession) {
        FreeLibrary(hMod);
        return 0;
    }

    /* INTERNET_FLAG_RELOAD (0x80000000) | INTERNET_FLAG_NO_CACHE_WRITE (0x04000000) */
    HINTERNET_V hUrl = pOpenUrl(hSession, url, NULL, 0, 0x84000000u, 0);
    if (!hUrl) {
        pClose(hSession);
        FreeLibrary(hMod);
        return 0;
    }

    int total = 0;
    while (total < cap - 1) {
        DWORD chunk = 0;
        DWORD want = (DWORD)((cap - 1 - total) > 4096 ? 4096 : (cap - 1 - total));
        if (!pRead(hUrl, out + total, want, &chunk) || chunk == 0) break;
        total += (int)chunk;
    }
    out[total] = '\0';

    pClose(hUrl);
    pClose(hSession);
    FreeLibrary(hMod);

    if (total > 0) {
        char nb[16];
        s_utoa((DWORD)total, nb);
        statusOut[0] = '\0';
        s_cat(statusOut, statusCap, "Loaded ");
        s_cat(statusOut, statusCap, nb);
        s_cat(statusOut, statusCap, " bytes via WinInet");
        return 1;
    }
    return 0;
}

/* Raw Winsock 1.1 HTTP/1.0 GET fallback (works on NT 3.51 and Win95 RTM) */
static int fetch_via_winsock(const char *url, char *out, int cap, char *statusOut, int statusCap) {
    if (!s_starts_ci(url, "http://")) return 0;
    const char *p = url + 7;
    char host[128];
    int port = 80;
    int hi = 0;
    while (*p && *p != '/' && *p != ':' && hi < 127) host[hi++] = *p++;
    host[hi] = '\0';
    if (!host[0]) return 0;
    if (*p == ':') {
        port = 0; p++;
        while (*p >= '0' && *p <= '9') { port = port * 10 + (*p - '0'); p++; }
        if (port <= 0) port = 80;
    }
    const char *path = (*p == '/') ? p : "/";

    WSADATA wsa;
    if (WSAStartup(0x0101, &wsa) != 0) return 0;
    SOCKET sock = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (sock == INVALID_SOCKET) { WSACleanup(); return 0; }

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons((u_short)port);
    unsigned long ip = inet_addr(host);
    if (ip == INADDR_NONE) {
        struct hostent *he = gethostbyname(host);
        if (!he || !he->h_addr_list[0]) {
            closesocket(sock);
            WSACleanup();
            return 0;
        }
        memcpy(&addr.sin_addr, he->h_addr_list[0], 4);
    } else {
        addr.sin_addr.s_addr = ip;
    }

    if (connect(sock, (struct sockaddr *)&addr, sizeof(addr)) != 0) {
        closesocket(sock);
        WSACleanup();
        return 0;
    }

    char req[768];
    req[0] = '\0';
    s_cat(req, sizeof(req), "GET ");
    s_cat(req, sizeof(req), path);
    s_cat(req, sizeof(req), " HTTP/1.0\r\nHost: ");
    s_cat(req, sizeof(req), host);
    s_cat(req, sizeof(req), "\r\nUser-Agent: Supermium/150.0 (Win32)\r\nConnection: close\r\n\r\n");
    send(sock, req, s_len(req), 0);

    int total = 0;
    while (total < cap - 1) {
        int n = recv(sock, out + total, (cap - 1 - total) > 4096 ? 4096 : (cap - 1 - total), 0);
        if (n <= 0) break;
        total += n;
    }
    out[total] = '\0';
    closesocket(sock);
    WSACleanup();

    if (total <= 0) return 0;

    /* Strip HTTP response headers */
    int bodyIdx = -1;
    for (int i = 0; i + 3 < total; i++) {
        if (out[i] == '\r' && out[i+1] == '\n' && out[i+2] == '\r' && out[i+3] == '\n') {
            bodyIdx = i + 4;
            break;
        }
    }
    if (bodyIdx > 0) {
        int blen = total - bodyIdx;
        memmove(out, out + bodyIdx, (size_t)blen + 1);
        total = blen;
    }

    char nb[16];
    s_utoa((DWORD)total, nb);
    statusOut[0] = '\0';
    s_cat(statusOut, statusCap, "Loaded ");
    s_cat(statusOut, statusCap, nb);
    s_cat(statusOut, statusCap, " bytes via Winsock TCP");
    return 1;
}

static int fetch_local_file(const char *url, char *out, int cap, char *statusOut, int statusCap) {
    const char *path = url;
    if (s_starts_ci(url, "file:///")) path = url + 8;
    else if (s_starts_ci(url, "file://")) path = url + 7;

    char winPath[MAX_PATH];
    int i = 0;
    while (path[i] && i < MAX_PATH - 1) {
        winPath[i] = (path[i] == '/') ? '\\' : path[i];
        i++;
    }
    winPath[i] = '\0';

    HANDLE hf = CreateFileA(winPath, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
    if (hf == INVALID_HANDLE_VALUE) return 0;
    DWORD rd = 0;
    ReadFile(hf, out, (DWORD)(cap - 1), &rd, NULL);
    CloseHandle(hf);
    out[rd] = '\0';
    s_copy(statusOut, statusCap, "Loaded local file from guest disk");
    return 1;
}

static void fetch_url_sync(const char *url, char *out, int cap, char *statusOut, int statusCap) {
    if (s_starts_ci(url, "about:")) {
        build_about_page(url, out, cap);
        s_copy(statusOut, statusCap, "Displayed internal Supermium page");
        return;
    }
    if (s_starts_ci(url, "file:") || (url[0] && url[1] == ':')) {
        if (fetch_local_file(url, out, cap, statusOut, statusCap)) return;
    }
    if (fetch_via_wininet(url, out, cap, statusOut, statusCap)) return;
    if (fetch_via_winsock(url, out, cap, statusOut, statusCap)) return;

    /* Clean in-browser offline diagnostic document (never a MessageBox!) */
    out[0] = '\0';
    s_cat(out, cap,
        "<html><head><title>Offline / Unreachable</title></head><body>"
        "<h1>Unable to reach remote host</h1>"
        "<p>Supermium attempted to connect to: <code>");
    s_cat(out, cap, url);
    s_cat(out, cap,
        "</code></p>"
        "<p>If guest Wisp NAT networking is offline or the host requires modern TLS ciphers unavailable in classic WinInet, local and HTTP resources remain accessible.</p>"
        "<hr><h2>Available Local Pages</h2>"
        "<p><a href=\"about:supermium\">Supermium Start Page</a></p>"
        "<p><a href=\"about:vibeos\">vibeOS In-Guest Application Suite</a></p>"
        "<p><a href=\"about:version\">about:version Diagnostics</a></p>"
        "</body></html>");
    s_copy(statusOut, statusCap, "Connection unavailable (displayed diagnostic page)");
}

/* HTML parser into DocBlocks */
static int decode_entity(const char *p, char *chOut) {
    if (s_starts_ci(p, "&amp;"))  { *chOut = '&'; return 5; }
    if (s_starts_ci(p, "&lt;"))   { *chOut = '<'; return 4; }
    if (s_starts_ci(p, "&gt;"))   { *chOut = '>'; return 4; }
    if (s_starts_ci(p, "&quot;")) { *chOut = '"'; return 6; }
    if (s_starts_ci(p, "&#39;"))  { *chOut = '\''; return 5; }
    if (s_starts_ci(p, "&apos;")) { *chOut = '\''; return 6; }
    if (s_starts_ci(p, "&nbsp;")) { *chOut = ' '; return 6; }
    if (s_starts_ci(p, "&copy;")) { *chOut = 'c'; return 6; }
    if (s_starts_ci(p, "&mdash;")){ *chOut = '-'; return 7; }
    return 0;
}

static void resolve_href(const char *baseUrl, const char *href, char *out, int cap) {
    if (!href || !*href) { s_copy(out, cap, baseUrl); return; }
    if (s_starts_ci(href, "http://") || s_starts_ci(href, "https://") ||
        s_starts_ci(href, "about:") || s_starts_ci(href, "file:")) {
        s_copy(out, cap, href);
        return;
    }
    if (s_starts_ci(baseUrl, "http://") || s_starts_ci(baseUrl, "https://")) {
        /* Extract scheme://host */
        int slashCnt = 0, i = 0;
        char origin[256];
        while (baseUrl[i] && i < 254) {
            if (baseUrl[i] == '/') {
                slashCnt++;
                if (slashCnt == 3) break;
            }
            origin[i] = baseUrl[i];
            i++;
        }
        origin[i] = '\0';
        out[0] = '\0';
        s_cat(out, cap, origin);
        if (href[0] != '/') s_cat(out, cap, "/");
        s_cat(out, cap, href);
        return;
    }
    s_copy(out, cap, href);
}

static void flush_block(BrowserTab *tab, BlockKind kind, char *buf, int *len, const char *href) {
    /* Trim trailing whitespace */
    while (*len > 0 && (unsigned char)buf[*len - 1] <= ' ' && kind != BLK_PRE) (*len)--;
    buf[*len] = '\0';
    int st = 0;
    if (kind != BLK_PRE) {
        while (buf[st] == ' ') st++;
    }
    if (!buf[st] && kind != BLK_HR) {
        *len = 0;
        buf[0] = '\0';
        return;
    }
    if (tab->blockCount < MAX_BLOCKS) {
        DocBlock *b = &tab->blocks[tab->blockCount++];
        b->kind = kind;
        s_copy(b->text, sizeof(b->text), buf + st);
        s_copy(b->href, sizeof(b->href), href ? href : "");
        b->y = 0;
        b->h = 20;
    }
    *len = 0;
    buf[0] = '\0';
}

static void parse_html_into_tab(BrowserTab *tab) {
    tab->blockCount = 0;
    s_copy(tab->title, sizeof(tab->title), tab->url);

    const char *s = tab->rawHtml;
    /* If plain text without <html or <body or <p or <h1, render as BLK_PRE */
    if (!s_has_ci(s, "<html") && !s_has_ci(s, "<body") && !s_has_ci(s, "<h1") && !s_has_ci(s, "<p>")) {
        int pos = 0;
        while (s[pos] && tab->blockCount < MAX_BLOCKS) {
            DocBlock *b = &tab->blocks[tab->blockCount++];
            b->kind = BLK_PRE;
            b->href[0] = '\0';
            int bi = 0;
            while (s[pos] && s[pos] != '\n' && bi < MAX_BLOCK_TEXT - 1) {
                if (s[pos] != '\r') b->text[bi++] = s[pos];
                pos++;
            }
            b->text[bi] = '\0';
            if (s[pos] == '\n') pos++;
        }
        return;
    }

    BlockKind curKind = BLK_P;
    char curText[MAX_BLOCK_TEXT];
    int curLen = 0;
    curText[0] = '\0';
    char curHref[MAX_URL_LEN];
    curHref[0] = '\0';
    int inTitle = 0;
    char titleBuf[64];
    int titleLen = 0;
    int skipDepth = 0;

    int i = 0;
    while (s[i]) {
        if (s[i] == '<') {
            /* Comment <!-- ... --> */
            if (s[i+1] == '!' && s[i+2] == '-' && s[i+3] == '-') {
                i += 4;
                while (s[i] && !(s[i] == '-' && s[i+1] == '-' && s[i+2] == '>')) i++;
                if (s[i]) i += 3;
                continue;
            }
            int tagStart = i + 1;
            int tagEnd = tagStart;
            while (s[tagEnd] && s[tagEnd] != '>') tagEnd++;
            int isClose = (s[tagStart] == '/');
            if (isClose) tagStart++;

            char tname[24];
            int ti = 0;
            int p = tagStart;
            while (p < tagEnd && s[p] > ' ' && s[p] != '/' && ti < 23) {
                tname[ti++] = c_lo(s[p++]);
            }
            tname[ti] = '\0';

            if (s_eq_ci(tname, "script") || s_eq_ci(tname, "style")) {
                if (!isClose) skipDepth++;
                else if (skipDepth > 0) skipDepth--;
            } else if (skipDepth == 0) {
                if (s_eq_ci(tname, "title")) {
                    if (!isClose) { inTitle = 1; titleLen = 0; }
                    else {
                        inTitle = 0;
                        titleBuf[titleLen] = '\0';
                        if (titleLen > 0) s_copy(tab->title, sizeof(tab->title), titleBuf);
                    }
                } else if (s_eq_ci(tname, "h1")) {
                    flush_block(tab, curKind, curText, &curLen, curHref);
                    curKind = isClose ? BLK_P : BLK_H1;
                    curHref[0] = '\0';
                } else if (s_eq_ci(tname, "h2")) {
                    flush_block(tab, curKind, curText, &curLen, curHref);
                    curKind = isClose ? BLK_P : BLK_H2;
                    curHref[0] = '\0';
                } else if (s_eq_ci(tname, "h3") || s_eq_ci(tname, "h4")) {
                    flush_block(tab, curKind, curText, &curLen, curHref);
                    curKind = isClose ? BLK_P : BLK_H3;
                    curHref[0] = '\0';
                } else if (s_eq_ci(tname, "p") || s_eq_ci(tname, "div") || s_eq_ci(tname, "section") || s_eq_ci(tname, "header")) {
                    flush_block(tab, curKind, curText, &curLen, curHref);
                    curKind = BLK_P;
                    curHref[0] = '\0';
                } else if (s_eq_ci(tname, "li")) {
                    flush_block(tab, curKind, curText, &curLen, curHref);
                    curKind = isClose ? BLK_P : BLK_LI;
                    curHref[0] = '\0';
                } else if (s_eq_ci(tname, "pre")) {
                    flush_block(tab, curKind, curText, &curLen, curHref);
                    curKind = isClose ? BLK_P : BLK_PRE;
                    curHref[0] = '\0';
                } else if (s_eq_ci(tname, "br")) {
                    flush_block(tab, curKind, curText, &curLen, curHref);
                } else if (s_eq_ci(tname, "hr")) {
                    flush_block(tab, curKind, curText, &curLen, curHref);
                    int dummy = 0;
                    char empty[2] = "";
                    flush_block(tab, BLK_HR, empty, &dummy, "");
                } else if (s_eq_ci(tname, "a")) {
                    if (!isClose) {
                        flush_block(tab, curKind, curText, &curLen, curHref);
                        /* Parse href="..." */
                        char rawHref[MAX_URL_LEN];
                        rawHref[0] = '\0';
                        for (int k = p; k + 5 < tagEnd; k++) {
                            if (c_lo(s[k]) == 'h' && c_lo(s[k+1]) == 'r' && c_lo(s[k+2]) == 'e' && c_lo(s[k+3]) == 'f') {
                                int q = k + 4;
                                while (q < tagEnd && s[q] <= ' ') q++;
                                if (q < tagEnd && s[q] == '=') {
                                    q++;
                                    while (q < tagEnd && s[q] <= ' ') q++;
                                    char quote = 0;
                                    if (q < tagEnd && (s[q] == '"' || s[q] == '\'')) quote = s[q++];
                                    int hi = 0;
                                    while (q < tagEnd && hi < MAX_URL_LEN - 1) {
                                        if (quote ? (s[q] == quote) : (s[q] <= ' ')) break;
                                        rawHref[hi++] = s[q++];
                                    }
                                    rawHref[hi] = '\0';
                                }
                                break;
                            }
                        }
                        resolve_href(tab->url, rawHref, curHref, sizeof(curHref));
                        curKind = BLK_LINK;
                    } else {
                        flush_block(tab, BLK_LINK, curText, &curLen, curHref);
                        curKind = BLK_P;
                        curHref[0] = '\0';
                    }
                }
            }
            i = s[tagEnd] ? (tagEnd + 1) : tagEnd;
            continue;
        }

        if (skipDepth > 0) { i++; continue; }

        char ch = s[i];
        int adv = 1;
        if (ch == '&') {
            char dec = 0;
            int elen = decode_entity(s + i, &dec);
            if (elen > 0) { ch = dec; adv = elen; }
        }

        if (inTitle) {
            if ((unsigned char)ch >= ' ' && titleLen < 62) titleBuf[titleLen++] = ch;
        } else if (curKind == BLK_PRE) {
            if (ch != '\r' && curLen < MAX_BLOCK_TEXT - 1) curText[curLen++] = ch;
        } else {
            if ((unsigned char)ch <= ' ') {
                if (curLen > 0 && curText[curLen - 1] != ' ' && curLen < MAX_BLOCK_TEXT - 1) {
                    curText[curLen++] = ' ';
                }
            } else if (curLen < MAX_BLOCK_TEXT - 1) {
                curText[curLen++] = ch;
            }
        }
        i += adv;
    }
    flush_block(tab, curKind, curText, &curLen, curHref);
}

static HFONT font_for_kind(BlockKind k) {
    if (k == BLK_H1) return g_fontH1;
    if (k == BLK_H2 || k == BLK_H3) return g_fontH2;
    if (k == BLK_LINK) return g_fontLink;
    if (k == BLK_PRE) return g_fontMono;
    return g_fontBody;
}

static void measure_tab_layout(BrowserTab *tab, int scrollReset) {
    if (!g_hView) return;
    RECT rc;
    GetClientRect(g_hView, &rc);
    int viewW = rc.right - rc.left;
    int viewH = rc.bottom - rc.top;
    if (viewW < 120) viewW = 120;

    HDC hdc = GetDC(g_hView);
    HFONT oldF = (HFONT)SelectObject(hdc, g_fontBody);

    int y = 16;
    if (tab->showSource) {
        SelectObject(hdc, g_fontMono);
        RECT tr = { 0, 0, viewW - 36, 0 };
        int h = DrawTextA(hdc, tab->rawHtml, -1, &tr, DT_CALCRECT | DT_WORDBREAK | DT_NOPREFIX);
        y += h + 24;
    } else {
        for (int i = 0; i < tab->blockCount; i++) {
            DocBlock *b = &tab->blocks[i];
            b->y = y;
            if (b->kind == BLK_HR) {
                b->h = 12;
                y += 16;
                continue;
            }
            SelectObject(hdc, font_for_kind(b->kind));
            int indent = (b->kind == BLK_LI) ? 24 : 0;
            RECT tr = { 0, 0, viewW - 44 - indent, 0 };
            int th = DrawTextA(hdc, b->text, -1, &tr, DT_CALCRECT | DT_WORDBREAK | DT_NOPREFIX);
            if (th < 18) th = 18;
            if (b->kind == BLK_PRE) th += 12;
            b->h = th;
            y += th + ((b->kind == BLK_H1 || b->kind == BLK_H2) ? 12 : 8);
        }
    }

    SelectObject(hdc, oldF);
    ReleaseDC(g_hView, hdc);

    tab->contentH = y + 16;
    int maxS = tab->contentH - viewH;
    if (maxS < 0) maxS = 0;
    if (scrollReset) tab->scrollY = 0;
    if (tab->scrollY > maxS) tab->scrollY = maxS;
    if (tab->scrollY < 0) tab->scrollY = 0;

    SetScrollRange(g_hView, SB_VERT, 0, maxS > 0 ? maxS : 1, FALSE);
    SetScrollPos(g_hView, SB_VERT, tab->scrollY, TRUE);
    InvalidateRect(g_hView, NULL, FALSE);
}

static void sync_chrome_controls(void) {
    BrowserTab *t = &g_tabs[g_curTab];
    if (g_hUrl) SetWindowTextA(g_hUrl, t->url);
    if (g_hBack) EnableWindow(g_hBack, t->histPos > 0);
    if (g_hFwd) EnableWindow(g_hFwd, t->histPos + 1 < t->histCount);

    char winTitle[128];
    winTitle[0] = '\0';
    s_cat(winTitle, sizeof(winTitle), t->title[0] ? t->title : "New Tab");
    s_cat(winTitle, sizeof(winTitle), " - Supermium");
    SetWindowTextA(g_hMain, winTitle);

    InvalidateRect(g_hMain, NULL, FALSE);
}

static DWORD WINAPI fetch_worker(LPVOID unused) {
    (void)unused;
    fetch_url_sync(g_reqUrl, g_respBuf, sizeof(g_respBuf), g_respStatus, sizeof(g_respStatus));
    PostMessageA(g_hMain, WM_APP_FETCH_DONE, 0, 0);
    return 0;
}

static void navigate_tab(int tabIdx, const char *rawInput, int recordHistory) {
    if (InterlockedCompareExchange(&g_fetching, 1, 0) != 0) return;
    if (tabIdx < 0 || tabIdx >= g_tabCount) {
        InterlockedExchange(&g_fetching, 0);
        return;
    }

    char norm[MAX_URL_LEN];
    int st = 0;
    while (rawInput[st] && (unsigned char)rawInput[st] <= ' ') st++;
    s_copy(norm, sizeof(norm), rawInput + st);
    int len = s_len(norm);
    while (len > 0 && (unsigned char)norm[len - 1] <= ' ') norm[--len] = '\0';
    if (!norm[0]) s_copy(norm, sizeof(norm), "about:supermium");

    if (!s_starts_ci(norm, "http://") && !s_starts_ci(norm, "https://") &&
        !s_starts_ci(norm, "about:") && !s_starts_ci(norm, "file:") && norm[1] != ':') {
        char tmp[MAX_URL_LEN];
        tmp[0] = '\0';
        s_cat(tmp, sizeof(tmp), "http://");
        s_cat(tmp, sizeof(tmp), norm);
        s_copy(norm, sizeof(norm), tmp);
    }

    BrowserTab *t = &g_tabs[tabIdx];
    s_copy(t->url, sizeof(t->url), norm);
    if (recordHistory) {
        if (t->histPos + 1 < MAX_HISTORY) {
            t->histPos++;
            t->histCount = t->histPos + 1;
        } else {
            for (int i = 1; i < MAX_HISTORY; i++) {
                s_copy(t->history[i - 1], MAX_URL_LEN, t->history[i]);
            }
            t->histPos = MAX_HISTORY - 1;
            t->histCount = MAX_HISTORY;
        }
        s_copy(t->history[t->histPos], MAX_URL_LEN, norm);
    }

    g_status[0] = '\0';
    s_cat(g_status, sizeof(g_status), "Loading ");
    s_cat(g_status, sizeof(g_status), norm);
    s_cat(g_status, sizeof(g_status), "...");
    sync_chrome_controls();

    g_reqTab = tabIdx;
    s_copy(g_reqUrl, sizeof(g_reqUrl), norm);

    DWORD tid = 0;
    HANDLE ht = CreateThread(NULL, 0, fetch_worker, NULL, 0, &tid);
    if (ht) {
        CloseHandle(ht);
    } else {
        fetch_url_sync(g_reqUrl, g_respBuf, sizeof(g_respBuf), g_respStatus, sizeof(g_respStatus));
        PostMessageA(g_hMain, WM_APP_FETCH_DONE, 0, 0);
    }
}

static void open_new_tab(const char *initialUrl) {
    if (g_tabCount >= MAX_TABS) return;
    int idx = g_tabCount++;
    BrowserTab *t = &g_tabs[idx];
    memset(t, 0, sizeof(*t));
    t->used = 1;
    t->histPos = -1;
    t->histCount = 0;
    s_copy(t->title, sizeof(t->title), "New Tab");
    g_curTab = idx;
    navigate_tab(idx, initialUrl ? initialUrl : "about:supermium", 1);
}

static LRESULT CALLBACK url_subclass_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    if (msg == WM_KEYDOWN && wp == VK_RETURN) {
        char buf[MAX_URL_LEN];
        GetWindowTextA(hwnd, buf, sizeof(buf) - 1);
        buf[sizeof(buf) - 1] = '\0';
        navigate_tab(g_curTab, buf, 1);
        return 0;
    }
    if (msg == WM_CHAR && wp == '\r') return 0;
    return CallWindowProcA(g_origUrlProc, hwnd, msg, wp, lp);
}

static int hit_test_link(BrowserTab *t, int x, int y) {
    if (t->showSource) return -1;
    int docY = y + t->scrollY;
    if (x < 16) return -1;
    for (int i = 0; i < t->blockCount; i++) {
        DocBlock *b = &t->blocks[i];
        if (b->kind == BLK_LINK && b->href[0]) {
            if (docY >= b->y && docY <= b->y + b->h) return i;
        }
    }
    return -1;
}

static LRESULT CALLBACK view_wnd_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    BrowserTab *t = &g_tabs[g_curTab];
    switch (msg) {
    case WM_ERASEBKGND:
        return 1;

    case WM_MOUSEMOVE: {
        int mx = (short)LOWORD(lp);
        int my = (short)HIWORD(lp);
        int hit = hit_test_link(t, mx, my);
        SetCursor((hit >= 0 && g_curHand) ? g_curHand : g_curArrow);
        return 0;
    }

    case WM_LBUTTONDOWN: {
        int mx = (short)LOWORD(lp);
        int my = (short)HIWORD(lp);
        int hit = hit_test_link(t, mx, my);
        if (hit >= 0) {
            navigate_tab(g_curTab, t->blocks[hit].href, 1);
        } else {
            SetFocus(hwnd);
        }
        return 0;
    }

    case WM_VSCROLL: {
        RECT rc;
        GetClientRect(hwnd, &rc);
        int viewH = rc.bottom - rc.top;
        int maxS = t->contentH - viewH;
        if (maxS < 0) maxS = 0;
        int code = LOWORD(wp);
        if (code == SB_LINEUP) t->scrollY -= 28;
        else if (code == SB_LINEDOWN) t->scrollY += 28;
        else if (code == SB_PAGEUP) t->scrollY -= (viewH - 40);
        else if (code == SB_PAGEDOWN) t->scrollY += (viewH - 40);
        else if (code == SB_THUMBTRACK || code == SB_THUMBPOSITION) t->scrollY = HIWORD(wp);
        if (t->scrollY < 0) t->scrollY = 0;
        if (t->scrollY > maxS) t->scrollY = maxS;
        SetScrollPos(hwnd, SB_VERT, t->scrollY, TRUE);
        InvalidateRect(hwnd, NULL, FALSE);
        return 0;
    }

    case WM_MOUSEWHEEL: {
        short delta = (short)HIWORD(wp);
        RECT rc;
        GetClientRect(hwnd, &rc);
        int maxS = t->contentH - (rc.bottom - rc.top);
        if (maxS < 0) maxS = 0;
        t->scrollY -= (delta / 120) * 48;
        if (t->scrollY < 0) t->scrollY = 0;
        if (t->scrollY > maxS) t->scrollY = maxS;
        SetScrollPos(hwnd, SB_VERT, t->scrollY, TRUE);
        InvalidateRect(hwnd, NULL, FALSE);
        return 0;
    }

    case WM_PAINT: {
        PAINTSTRUCT ps;
        HDC hdcScreen = BeginPaint(hwnd, &ps);
        RECT rc;
        GetClientRect(hwnd, &rc);
        int w = rc.right - rc.left;
        int h = rc.bottom - rc.top;

        HDC hdc = CreateCompatibleDC(hdcScreen);
        HBITMAP hbm = CreateCompatibleBitmap(hdcScreen, w > 0 ? w : 1, h > 0 ? h : 1);
        HBITMAP oldBm = (HBITMAP)SelectObject(hdc, hbm);

        FillRect(hdc, &rc, g_brPage);
        SetBkMode(hdc, TRANSPARENT);
        HFONT oldF = (HFONT)SelectObject(hdc, g_fontBody);

        if (t->showSource) {
            SelectObject(hdc, g_fontMono);
            SetTextColor(hdc, RGB(35, 45, 60));
            RECT sr = { 16, 14 - t->scrollY, w - 16, t->contentH - t->scrollY };
            DrawTextA(hdc, t->rawHtml, -1, &sr, DT_WORDBREAK | DT_NOPREFIX);
        } else {
            HPEN hrPen = CreatePen(PS_SOLID, 1, RGB(210, 216, 226));
            HPEN oldPen = (HPEN)SelectObject(hdc, hrPen);

            for (int i = 0; i < t->blockCount; i++) {
                DocBlock *b = &t->blocks[i];
                int top = b->y - t->scrollY;
                int bot = top + b->h;
                if (bot < 0 || top > h) continue;

                if (b->kind == BLK_HR) {
                    MoveToEx(hdc, 20, top + 6, NULL);
                    LineTo(hdc, w - 20, top + 6);
                    continue;
                }

                SelectObject(hdc, font_for_kind(b->kind));
                if (b->kind == BLK_LINK) {
                    SetTextColor(hdc, RGB(26, 115, 232));
                } else if (b->kind == BLK_H1) {
                    SetTextColor(hdc, RGB(22, 42, 76));
                } else if (b->kind == BLK_H2 || b->kind == BLK_H3) {
                    SetTextColor(hdc, RGB(38, 62, 98));
                } else if (b->kind == BLK_PRE) {
                    RECT cr = { 18, top, w - 20, bot };
                    FillRect(hdc, &cr, g_brCode);
                    SetTextColor(hdc, RGB(30, 40, 52));
                } else {
                    SetTextColor(hdc, RGB(32, 33, 36));
                }

                if (b->kind == BLK_LI) {
                    RECT blt = { 22, top, 40, bot };
                    DrawTextA(hdc, "*", -1, &blt, DT_SINGLELINE | DT_NOPREFIX);
                }

                int leftX = (b->kind == BLK_LI) ? 38 : (b->kind == BLK_PRE ? 24 : 20);
                int topY = (b->kind == BLK_PRE) ? (top + 6) : top;
                RECT tr = { leftX, topY, w - 22, bot };
                DrawTextA(hdc, b->text, -1, &tr, DT_WORDBREAK | DT_NOPREFIX);
            }

            SelectObject(hdc, oldPen);
            DeleteObject(hrPen);
        }

        SelectObject(hdc, oldF);
        BitBlt(hdcScreen, 0, 0, w, h, hdc, 0, 0, SRCCOPY);
        SelectObject(hdc, oldBm);
        DeleteObject(hbm);
        DeleteDC(hdc);
        EndPaint(hwnd, &ps);
        return 0;
    }
    }
    return DefWindowProcA(hwnd, msg, wp, lp);
}

static void layout_browser(HWND hwnd) {
    RECT rc;
    GetClientRect(hwnd, &rc);
    int w = rc.right - rc.left;
    int h = rc.bottom - rc.top;
    if (w < 320 || h < 200) return;

    int tabH = 30;
    int navH = 34;
    int bmH  = 26;
    int stH  = 20;

    int yNav = tabH + 4;
    MoveWindow(g_hBack,   6,   yNav, 28, 26, TRUE);
    MoveWindow(g_hFwd,    36,  yNav, 28, 26, TRUE);
    MoveWindow(g_hReload, 66,  yNav, 28, 26, TRUE);
    MoveWindow(g_hHome,   96,  yNav, 46, 26, TRUE);

    int rightW = 42 + 4 + 56 + 6;
    int urlX = 148;
    int urlW = w - urlX - rightW - 4;
    if (urlW < 100) urlW = 100;
    MoveWindow(g_hUrl, urlX, yNav + 1, urlW, 24, TRUE);
    MoveWindow(g_hGo,  urlX + urlW + 4, yNav, 42, 26, TRUE);
    MoveWindow(g_hSrc, urlX + urlW + 50, yNav, 56, 26, TRUE);

    int yBm = tabH + navH + 1;
    int bx = 6;
    for (int i = 0; i < 5; i++) {
        int bw = (i == 0) ? 114 : 98;
        MoveWindow(g_hBm[i], bx, yBm, bw, 22, TRUE);
        bx += bw + 4;
    }

    int viewTop = tabH + navH + bmH;
    int viewH = h - viewTop - stH;
    if (viewH < 60) viewH = 60;
    MoveWindow(g_hView, 0, viewTop, w, viewH, TRUE);
    measure_tab_layout(&g_tabs[g_curTab], 0);
}

static LRESULT CALLBACK browser_wnd_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    switch (msg) {
    case WM_CREATE: {
        g_hBack   = CreateWindowExA(0, "BUTTON", "<",      WS_CHILD | WS_VISIBLE, 0, 0, 28, 26, hwnd, (HMENU)ID_BTN_BACK,   g_hInst, NULL);
        g_hFwd    = CreateWindowExA(0, "BUTTON", ">",      WS_CHILD | WS_VISIBLE, 0, 0, 28, 26, hwnd, (HMENU)ID_BTN_FWD,    g_hInst, NULL);
        g_hReload = CreateWindowExA(0, "BUTTON", "R",      WS_CHILD | WS_VISIBLE, 0, 0, 28, 26, hwnd, (HMENU)ID_BTN_RELOAD, g_hInst, NULL);
        g_hHome   = CreateWindowExA(0, "BUTTON", "Home",   WS_CHILD | WS_VISIBLE, 0, 0, 46, 26, hwnd, (HMENU)ID_BTN_HOME,   g_hInst, NULL);
        g_hUrl    = CreateWindowExA(WS_EX_CLIENTEDGE, "EDIT", "", WS_CHILD | WS_VISIBLE | WS_TABSTOP | ES_AUTOHSCROLL,
                                    0, 0, 240, 24, hwnd, (HMENU)ID_EDIT_URL, g_hInst, NULL);
        g_hGo     = CreateWindowExA(0, "BUTTON", "Go",     WS_CHILD | WS_VISIBLE | BS_DEFPUSHBUTTON, 0, 0, 42, 26, hwnd, (HMENU)ID_BTN_GO,  g_hInst, NULL);
        g_hSrc    = CreateWindowExA(0, "BUTTON", "Source", WS_CHILD | WS_VISIBLE, 0, 0, 56, 26, hwnd, (HMENU)ID_BTN_SRC,    g_hInst, NULL);

        HWND ctrls[7] = { g_hBack, g_hFwd, g_hReload, g_hHome, g_hUrl, g_hGo, g_hSrc };
        for (int i = 0; i < 7; i++) SendMessageA(ctrls[i], WM_SETFONT, (WPARAM)g_fontUi, TRUE);
        g_origUrlProc = (WNDPROC)SetWindowLongPtrA(g_hUrl, GWLP_WNDPROC, (LONG_PTR)url_subclass_proc);

        for (int i = 0; i < 5; i++) {
            g_hBm[i] = CreateWindowExA(0, "BUTTON", BM_LABELS[i], WS_CHILD | WS_VISIBLE,
                0, 0, 96, 22, hwnd, (HMENU)(INT_PTR)(ID_BM_BASE + i), g_hInst, NULL);
            SendMessageA(g_hBm[i], WM_SETFONT, (WPARAM)g_fontUi, TRUE);
        }

        g_hView = CreateWindowExA(WS_EX_CLIENTEDGE, "SupermiumDocView", "",
            WS_CHILD | WS_VISIBLE | WS_VSCROLL, 0, 90, 600, 360, hwnd, NULL, g_hInst, NULL);
        return 0;
    }

    case WM_SIZE:
        layout_browser(hwnd);
        InvalidateRect(hwnd, NULL, FALSE);
        return 0;

    case WM_LBUTTONDOWN: {
        int mx = (short)LOWORD(lp);
        int my = (short)HIWORD(lp);
        if (my >= 2 && my <= 30) {
            int tabW = 148;
            for (int i = 0; i < g_tabCount; i++) {
                int tx = 6 + i * (tabW + 4);
                if (mx >= tx && mx <= tx + tabW) {
                    /* Close button 'x' on right 20px when >1 tab */
                    if (g_tabCount > 1 && mx >= tx + tabW - 20) {
                        for (int k = i + 1; k < g_tabCount; k++) g_tabs[k - 1] = g_tabs[k];
                        g_tabCount--;
                        if (g_curTab >= g_tabCount) g_curTab = g_tabCount - 1;
                    } else {
                        g_curTab = i;
                    }
                    sync_chrome_controls();
                    measure_tab_layout(&g_tabs[g_curTab], 0);
                    return 0;
                }
            }
            int plusX = 6 + g_tabCount * (tabW + 4);
            if (mx >= plusX && mx <= plusX + 28 && g_tabCount < MAX_TABS) {
                open_new_tab("about:supermium");
                return 0;
            }
        }
        break;
    }

    case WM_COMMAND: {
        int id = LOWORD(wp);
        int code = HIWORD(wp);
        if (code != BN_CLICKED) break;
        BrowserTab *t = &g_tabs[g_curTab];

        if (id == ID_BTN_GO) {
            char buf[MAX_URL_LEN];
            GetWindowTextA(g_hUrl, buf, sizeof(buf) - 1);
            buf[sizeof(buf) - 1] = '\0';
            navigate_tab(g_curTab, buf, 1);
            return 0;
        }
        if (id == ID_BTN_BACK && t->histPos > 0) {
            t->histPos--;
            navigate_tab(g_curTab, t->history[t->histPos], 0);
            return 0;
        }
        if (id == ID_BTN_FWD && t->histPos + 1 < t->histCount) {
            t->histPos++;
            navigate_tab(g_curTab, t->history[t->histPos], 0);
            return 0;
        }
        if (id == ID_BTN_RELOAD) {
            navigate_tab(g_curTab, t->url, 0);
            return 0;
        }
        if (id == ID_BTN_HOME) {
            navigate_tab(g_curTab, "about:supermium", 1);
            return 0;
        }
        if (id == ID_BTN_SRC) {
            t->showSource = !t->showSource;
            measure_tab_layout(t, 1);
            return 0;
        }
        if (id >= ID_BM_BASE && id < ID_BM_BASE + 5) {
            navigate_tab(g_curTab, BM_URLS[id - ID_BM_BASE], 1);
            return 0;
        }
        break;
    }

    case WM_APP_FETCH_DONE: {
        if (g_reqTab >= 0 && g_reqTab < g_tabCount) {
            BrowserTab *t = &g_tabs[g_reqTab];
            s_copy(t->rawHtml, sizeof(t->rawHtml), g_respBuf);
            parse_html_into_tab(t);
            if (g_reqTab == g_curTab) {
                measure_tab_layout(t, 1);
            }
        }
        s_copy(g_status, sizeof(g_status), g_respStatus);
        InterlockedExchange(&g_fetching, 0);
        sync_chrome_controls();
        return 0;
    }

    case WM_PAINT: {
        PAINTSTRUCT ps;
        HDC hdc = BeginPaint(hwnd, &ps);
        RECT rc;
        GetClientRect(hwnd, &rc);

        RECT rStrip = { 0, 0, rc.right, 30 };
        FillRect(hdc, &rStrip, g_brTabStrip);

        RECT rNav = { 0, 30, rc.right, 90 };
        FillRect(hdc, &rNav, g_brToolbar);

        RECT rStat = { 0, rc.bottom - 20, rc.right, rc.bottom };
        FillRect(hdc, &rStat, g_brStatus);

        SetBkMode(hdc, TRANSPARENT);
        HPEN borderPen = CreatePen(PS_SOLID, 1, RGB(172, 182, 198));
        HPEN oldPen = (HPEN)SelectObject(hdc, borderPen);
        HFONT oldF = (HFONT)SelectObject(hdc, g_fontUi);

        int tabW = 148;
        for (int i = 0; i < g_tabCount; i++) {
            int tx = 6 + i * (tabW + 4);
            int active = (i == g_curTab);
            RECT tr = { tx, active ? 3 : 6, tx + tabW, 30 };
            FillRect(hdc, &tr, active ? g_brTabActive : g_brTabIdle);
            MoveToEx(hdc, tr.left, tr.bottom - 1, NULL);
            LineTo(hdc, tr.left, tr.top);
            LineTo(hdc, tr.right - 1, tr.top);
            LineTo(hdc, tr.right - 1, tr.bottom);

            /* Small Supermium blue badge dot inside tab */
            RECT dot = { tx + 8, tr.top + 8, tx + 16, tr.top + 16 };
            FillRect(hdc, &dot, g_brBlue);

            SelectObject(hdc, active ? g_fontUiBold : g_fontUi);
            SetTextColor(hdc, active ? RGB(20, 32, 52) : RGB(70, 80, 96));
            RECT tt = { tx + 22, tr.top + 5, tx + tabW - (g_tabCount > 1 ? 20 : 6), tr.bottom - 2 };
            DrawTextA(hdc, g_tabs[i].title[0] ? g_tabs[i].title : "New Tab", -1, &tt,
                DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX);

            if (g_tabCount > 1) {
                RECT cx = { tx + tabW - 17, tr.top + 5, tx + tabW - 4, tr.bottom - 2 };
                DrawTextA(hdc, "x", -1, &cx, DT_SINGLELINE | DT_CENTER | DT_NOPREFIX);
            }
        }

        if (g_tabCount < MAX_TABS) {
            int px = 6 + g_tabCount * (tabW + 4);
            RECT pr = { px, 6, px + 26, 28 };
            FillRect(hdc, &pr, g_brTabIdle);
            SelectObject(hdc, g_fontUiBold);
            SetTextColor(hdc, RGB(50, 62, 82));
            DrawTextA(hdc, "+", -1, &pr, DT_SINGLELINE | DT_CENTER | DT_VCENTER | DT_NOPREFIX);
        }

        MoveToEx(hdc, 0, 30, NULL); LineTo(hdc, rc.right, 30);
        MoveToEx(hdc, 0, 64, NULL); LineTo(hdc, rc.right, 64);
        MoveToEx(hdc, 0, rc.bottom - 20, NULL); LineTo(hdc, rc.right, rc.bottom - 20);

        SelectObject(hdc, g_fontUi);
        SetTextColor(hdc, RGB(65, 75, 90));
        RECT sr = { 8, rc.bottom - 18, rc.right - 8, rc.bottom - 2 };
        DrawTextA(hdc, g_status, -1, &sr, DT_SINGLELINE | DT_NOPREFIX);

        SelectObject(hdc, oldF);
        SelectObject(hdc, oldPen);
        DeleteObject(borderPen);
        EndPaint(hwnd, &ps);
        return 0;
    }

    case WM_DESTROY:
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProcA(hwnd, msg, wp, lp);
}

static int file_exists_a(const char *path) {
    DWORD a = GetFileAttributesA(path);
    return (a != INVALID_FILE_ATTRIBUTES) && !(a & FILE_ATTRIBUTE_DIRECTORY);
}

static int try_delegate_full_supermium(const char *argUrl) {
    DWORD ver = GetVersion();
    BOOL is9x = (ver & 0x80000000u) != 0;
    DWORD maj = ver & 0xFF;
    if (is9x || maj < 5) return 0;

    static const char *CANDIDATES[] = {
        "D:\\Supermium\\chrome.exe",
        "E:\\Supermium\\chrome.exe",
        "C:\\Supermium\\chrome.exe",
        NULL
    };
    for (int i = 0; CANDIDATES[i]; i++) {
        if (!file_exists_a(CANDIDATES[i])) continue;
        CreateDirectoryA("C:\\Temp", NULL);
        char cmd[512];
        cmd[0] = '\0';
        s_cat(cmd, sizeof(cmd), "\"");
        s_cat(cmd, sizeof(cmd), CANDIDATES[i]);
        s_cat(cmd, sizeof(cmd), "\" --no-sandbox --disable-gpu --no-first-run --user-data-dir=C:\\Temp\\Supermium ");
        if (argUrl && *argUrl) s_cat(cmd, sizeof(cmd), argUrl);
        else s_cat(cmd, sizeof(cmd), "about:blank");

        STARTUPINFOA si;
        PROCESS_INFORMATION pi;
        memset(&si, 0, sizeof(si));
        si.cb = sizeof(si);
        if (CreateProcessA(CANDIDATES[i], cmd, NULL, NULL, FALSE, 0, NULL, NULL, &si, &pi)) {
            CloseHandle(pi.hThread);
            CloseHandle(pi.hProcess);
            return 1;
        }
    }
    return 0;
}

void __stdcall supermium_entry(void) {
    /* Parse optional URL argument from GetCommandLineA() */
    const char *p = GetCommandLineA();
    if (*p == '"') {
        p++;
        while (*p && *p != '"') p++;
        if (*p == '"') p++;
    } else {
        while (*p && *p != ' ' && *p != '\t') p++;
    }
    while (*p == ' ' || *p == '\t') p++;

    int forceClassic = s_has_ci(p, "--classic");
    char initUrl[MAX_URL_LEN];
    initUrl[0] = '\0';
    if (*p && !s_starts_ci(p, "--")) {
        int i = 0;
        if (*p == '"') {
            p++;
            while (*p && *p != '"' && i < MAX_URL_LEN - 1) initUrl[i++] = *p++;
        } else {
            while (*p && *p != ' ' && i < MAX_URL_LEN - 1) initUrl[i++] = *p++;
        }
        initUrl[i] = '\0';
    }

    if (!forceClassic && try_delegate_full_supermium(initUrl)) {
        ExitProcess(0);
    }

    g_hInst = GetModuleHandleA(NULL);
    g_curArrow = LoadCursorA(NULL, IDC_ARROW);
    g_curHand  = LoadCursorA(NULL, IDC_HAND);
    if (!g_curHand) g_curHand = g_curArrow;

    g_fontUi     = CreateFontA(-12, 0, 0, 0, FW_NORMAL, 0, 0, 0, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, DEFAULT_QUALITY, DEFAULT_PITCH | FF_SWISS, "Tahoma");
    g_fontUiBold = CreateFontA(-12, 0, 0, 0, FW_BOLD,   0, 0, 0, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, DEFAULT_QUALITY, DEFAULT_PITCH | FF_SWISS, "Tahoma");
    g_fontH1     = CreateFontA(-20, 0, 0, 0, FW_BOLD,   0, 0, 0, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, DEFAULT_QUALITY, DEFAULT_PITCH | FF_SWISS, "Tahoma");
    g_fontH2     = CreateFontA(-15, 0, 0, 0, FW_BOLD,   0, 0, 0, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, DEFAULT_QUALITY, DEFAULT_PITCH | FF_SWISS, "Tahoma");
    g_fontBody   = CreateFontA(-13, 0, 0, 0, FW_NORMAL, 0, 0, 0, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, DEFAULT_QUALITY, DEFAULT_PITCH | FF_SWISS, "Tahoma");
    g_fontLink   = CreateFontA(-13, 0, 0, 0, FW_NORMAL, 0, 1, 0, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, DEFAULT_QUALITY, DEFAULT_PITCH | FF_SWISS, "Tahoma");
    g_fontMono   = CreateFontA(-12, 0, 0, 0, FW_NORMAL, 0, 0, 0, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, DEFAULT_QUALITY, FIXED_PITCH | FF_MODERN,  "Courier New");

    g_brTabStrip  = CreateSolidBrush(RGB(205, 214, 228));
    g_brTabActive = CreateSolidBrush(RGB(245, 247, 250));
    g_brTabIdle   = CreateSolidBrush(RGB(223, 230, 240));
    g_brToolbar   = CreateSolidBrush(RGB(245, 247, 250));
    g_brPage      = CreateSolidBrush(RGB(255, 255, 255));
    g_brCode      = CreateSolidBrush(RGB(241, 244, 249));
    g_brStatus    = CreateSolidBrush(RGB(235, 239, 245));
    g_brBlue      = CreateSolidBrush(RGB(42, 118, 214));

    HICON hIcon = LoadIconA(g_hInst, MAKEINTRESOURCEA(IDI_SUPERMIUM_ICON));
    if (!hIcon) hIcon = LoadIconA(NULL, IDI_APPLICATION);

    WNDCLASSA wcView;
    memset(&wcView, 0, sizeof(wcView));
    wcView.style = CS_HREDRAW | CS_VREDRAW;
    wcView.lpfnWndProc = view_wnd_proc;
    wcView.hInstance = g_hInst;
    wcView.hCursor = g_curArrow;
    wcView.hbrBackground = g_brPage;
    wcView.lpszClassName = "SupermiumDocView";
    RegisterClassA(&wcView);

    WNDCLASSA wc;
    memset(&wc, 0, sizeof(wc));
    wc.style = CS_HREDRAW | CS_VREDRAW;
    wc.lpfnWndProc = browser_wnd_proc;
    wc.hInstance = g_hInst;
    wc.hIcon = hIcon;
    wc.hCursor = g_curArrow;
    wc.hbrBackground = g_brToolbar;
    wc.lpszClassName = "SupermiumClassicWnd";
    RegisterClassA(&wc);

    int scrW = GetSystemMetrics(SM_CXSCREEN);
    int scrH = GetSystemMetrics(SM_CYSCREEN);
    int winW = (scrW <= 640) ? 612 : (scrW <= 800 ? 740 : 860);
    int winH = (scrH <= 480) ? 430 : (scrH <= 600 ? 520 : 600);
    int posX = (scrW - winW) / 2;
    int posY = (scrH - winH - 28) / 2;
    if (posX < 4) posX = 4;
    if (posY < 4) posY = 4;

    g_hMain = CreateWindowExA(0, "SupermiumClassicWnd", "Supermium",
        WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN | WS_VISIBLE,
        posX, posY, winW, winH, NULL, NULL, g_hInst, NULL);

    layout_browser(g_hMain);
    open_new_tab(initUrl[0] ? initUrl : "about:supermium");

    ShowWindow(g_hMain, SW_SHOW);
    UpdateWindow(g_hMain);

    MSG m;
    while (GetMessageA(&m, NULL, 0, 0) > 0) {
        TranslateMessage(&m);
        DispatchMessageA(&m);
    }
    ExitProcess(0);
}
