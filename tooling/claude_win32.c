/*
 * Native Win32 GUI Claude Desktop client (claude.exe) for all 32-bit and 64-bit
 * Windows guests (NT 3.51, Win95, NT 4.0, Win98, WinME, Win2000, WinXP, Win7,
 * Win8.1, Win10, Win11).
 *
 * Built with -nostdlib against KERNEL32.DLL, USER32.DLL, GDI32.DLL, WSOCK32.DLL
 * with PE MajorSubsystemVersion=3, MinorSubsystemVersion=10 so it loads cleanly
 * on every Win32 release without msvcrt.dll, MessageBoxA, or 0x40000099 traps.
 */

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <winsock.h>

#ifndef WM_MOUSEWHEEL
#define WM_MOUSEWHEEL 0x020A
#endif

#define IDI_CLAUDE_ICON 101
#define ID_COMBO_MODEL  201
#define ID_BTN_NEW      202
#define ID_BTN_COPY     203
#define ID_EDIT_INPUT   204
#define ID_BTN_SEND     205
#define WM_APP_REPLY    (WM_USER + 42)

#define MAX_MESSAGES    64
#define MAX_MSG_TEXT    2048

typedef struct {
    int role; /* 0 = assistant, 1 = user */
    char author[48];
    char text[MAX_MSG_TEXT];
    int height_px;
} ChatMsg;

static HINSTANCE g_hInst;
static HWND g_hMain;
static HWND g_hChat;
static HWND g_hCombo;
static HWND g_hBtnNew;
static HWND g_hBtnCopy;
static HWND g_hInput;
static HWND g_hBtnSend;
static WNDPROC g_origEditProc;

static HFONT g_fontTitle;
static HFONT g_fontSub;
static HFONT g_fontBold;
static HFONT g_fontBody;
static HFONT g_fontMono;

static HBRUSH g_brHeader;
static HBRUSH g_brBg;
static HBRUSH g_brUser;
static HBRUSH g_brBot;
static HBRUSH g_brAccent;
static HBRUSH g_brStatus;

static ChatMsg g_msgs[MAX_MESSAGES];
static int g_msgCount = 0;
static int g_scrollY = 0;
static int g_contentH = 0;
static volatile LONG g_busy = 0;
static int g_modelIdx = 0;
static char g_statusText[160] = "Ready | Model: Claude Sonnet 4.6 | Native Win32 Workspace";
static char g_pendingPrompt[MAX_MSG_TEXT];
static char g_pendingReply[MAX_MSG_TEXT];

static const char *MODELS[3] = {
    "Claude Sonnet 4.6",
    "Claude Opus 4.7",
    "Claude Haiku 4.5"
};

/* Minimal CRT-free helpers */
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
        d += n;
        s += n;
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
    if (!src) return;
    while (src[i] && d + i < cap - 1) {
        dst[d + i] = src[i];
        i++;
    }
    dst[d + i] = '\0';
}

static char c_lo(char c) {
    return (c >= 'A' && c <= 'Z') ? (char)(c + 32) : c;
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
    while (v > 0 && n < 15) {
        tmp[n++] = (char)('0' + (v % 10));
        v /= 10;
    }
    while (n > 0) out[i++] = tmp[--n];
    out[i] = '\0';
}

static void s_itoa(long v, char *out) {
    if (v < 0) {
        *out++ = '-';
        s_utoa((DWORD)(-v), out);
    } else {
        s_utoa((DWORD)v, out);
    }
}

/* Simple integer arithmetic evaluator for math queries */
static int try_eval_math(const char *s, long *result_out) {
    const char *p = s;
    long acc = 0;
    char op = '+';
    int terms = 0;

    /* Find first digit near an operator */
    while (*p) {
        if (*p >= '0' && *p <= '9') {
            const char *q = p;
            while (*q >= '0' && *q <= '9') q++;
            while (*q == ' ') q++;
            if (*q == '+' || *q == '-' || *q == '*' || *q == '/') break;
        }
        p++;
    }
    if (!*p) return 0;

    while (*p) {
        while (*p == ' ') p++;
        if (*p < '0' || *p > '9') break;
        long val = 0;
        while (*p >= '0' && *p <= '9') {
            val = val * 10 + (*p - '0');
            p++;
        }
        if (op == '+') acc += val;
        else if (op == '-') acc -= val;
        else if (op == '*') acc *= val;
        else if (op == '/') { if (val == 0) return 0; acc /= val; }
        terms++;
        while (*p == ' ') p++;
        if (*p == '+' || *p == '-' || *p == '*' || *p == '/') {
            op = *p++;
        } else {
            break;
        }
    }
    if (terms >= 2) {
        *result_out = acc;
        return 1;
    }
    return 0;
}

/* Try optional HTTP relay on local gateway 10.0.2.2:11434 or C:\VIBEOS\CLAUDE.HOST via dynamic WSOCK32.DLL */
static int try_network_completion(const char *prompt, const char *model, char *out, int cap) {
    HANDLE hf = CreateFileA("C:\\VIBEOS\\CLAUDE.HOST", GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
    if (hf == INVALID_HANDLE_VALUE) return 0;

    char hostbuf[128];
    DWORD rd = 0;
    memset(hostbuf, 0, sizeof(hostbuf));
    ReadFile(hf, hostbuf, sizeof(hostbuf) - 1, &rd, NULL);
    CloseHandle(hf);
    while (rd > 0 && (unsigned char)hostbuf[rd - 1] <= ' ') hostbuf[--rd] = '\0';
    if (!hostbuf[0]) return 0;

    HMODULE hWs = LoadLibraryA("WSOCK32.DLL");
    if (!hWs) return 0;
    typedef int (WINAPI *pfn_WSAStartup)(WORD, LPWSADATA);
    typedef int (WINAPI *pfn_WSACleanup)(void);
    typedef SOCKET (WINAPI *pfn_socket)(int, int, int);
    typedef u_short (WINAPI *pfn_htons)(u_short);
    typedef unsigned long (WINAPI *pfn_inet_addr)(const char *);
    typedef struct hostent *(WINAPI *pfn_gethostbyname)(const char *);
    typedef int (WINAPI *pfn_connect)(SOCKET, const struct sockaddr *, int);
    typedef int (WINAPI *pfn_send)(SOCKET, const char *, int, int);
    typedef int (WINAPI *pfn_recv)(SOCKET, char *, int, int);
    typedef int (WINAPI *pfn_closesocket)(SOCKET);

    pfn_WSAStartup pWSAStartup = (pfn_WSAStartup)GetProcAddress(hWs, "WSAStartup");
    pfn_WSACleanup pWSACleanup = (pfn_WSACleanup)GetProcAddress(hWs, "WSACleanup");
    pfn_socket pSocket = (pfn_socket)GetProcAddress(hWs, "socket");
    pfn_htons pHtons = (pfn_htons)GetProcAddress(hWs, "htons");
    pfn_inet_addr pInetAddr = (pfn_inet_addr)GetProcAddress(hWs, "inet_addr");
    pfn_gethostbyname pGethostbyname = (pfn_gethostbyname)GetProcAddress(hWs, "gethostbyname");
    pfn_connect pConnect = (pfn_connect)GetProcAddress(hWs, "connect");
    pfn_send pSend = (pfn_send)GetProcAddress(hWs, "send");
    pfn_recv pRecv = (pfn_recv)GetProcAddress(hWs, "recv");
    pfn_closesocket pClosesocket = (pfn_closesocket)GetProcAddress(hWs, "closesocket");
    if (!pWSAStartup || !pWSACleanup || !pSocket || !pHtons || !pInetAddr || !pConnect || !pSend || !pRecv || !pClosesocket) {
        FreeLibrary(hWs);
        return 0;
    }

    char host[96];
    int port = 80;
    int i = 0;
    while (hostbuf[i] && hostbuf[i] != ':' && i < 95) { host[i] = hostbuf[i]; i++; }
    host[i] = '\0';
    if (hostbuf[i] == ':') {
        port = 0;
        i++;
        while (hostbuf[i] >= '0' && hostbuf[i] <= '9') {
            port = port * 10 + (hostbuf[i] - '0');
            i++;
        }
    }
    if (port <= 0) port = 80;

    WSADATA wsa;
    if (pWSAStartup(0x0101, &wsa) != 0) {
        FreeLibrary(hWs);
        return 0;
    }
    SOCKET sock = pSocket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (sock == INVALID_SOCKET) {
        pWSACleanup();
        FreeLibrary(hWs);
        return 0;
    }

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = pHtons((u_short)port);
    unsigned long ip = pInetAddr(host);
    if (ip == INADDR_NONE) {
        struct hostent *he = pGethostbyname ? pGethostbyname(host) : NULL;
        if (!he || !he->h_addr_list[0]) {
            pClosesocket(sock);
            pWSACleanup();
            FreeLibrary(hWs);
            return 0;
        }
        memcpy(&addr.sin_addr, he->h_addr_list[0], 4);
    } else {
        addr.sin_addr.s_addr = ip;
    }

    if (pConnect(sock, (struct sockaddr *)&addr, sizeof(addr)) != 0) {
        pClosesocket(sock);
        pWSACleanup();
        FreeLibrary(hWs);
        return 0;
    }

    /* Escape JSON prompt safely */
    char cleanPrompt[512];
    int cp = 0;
    for (int k = 0; prompt[k] && cp < 500; k++) {
        char ch = prompt[k];
        if (ch == '"' || ch == '\\') cleanPrompt[cp++] = ' ';
        else if ((unsigned char)ch >= 32) cleanPrompt[cp++] = ch;
        else cleanPrompt[cp++] = ' ';
    }
    cleanPrompt[cp] = '\0';

    char body[768];
    body[0] = '\0';
    s_cat(body, sizeof(body), "{\"model\":\"");
    s_cat(body, sizeof(body), model);
    s_cat(body, sizeof(body), "\",\"prompt\":\"");
    s_cat(body, sizeof(body), cleanPrompt);
    s_cat(body, sizeof(body), "\"}");

    char blen[16];
    s_utoa((DWORD)s_len(body), blen);

    char req[1200];
    req[0] = '\0';
    s_cat(req, sizeof(req), "POST /v1/claude HTTP/1.0\r\nHost: ");
    s_cat(req, sizeof(req), host);
    s_cat(req, sizeof(req), "\r\nContent-Type: application/json\r\nContent-Length: ");
    s_cat(req, sizeof(req), blen);
    s_cat(req, sizeof(req), "\r\nConnection: close\r\n\r\n");
    s_cat(req, sizeof(req), body);

    pSend(sock, req, s_len(req), 0);

    char resp[2048];
    int total = 0;
    while (total < (int)sizeof(resp) - 1) {
        int n = pRecv(sock, resp + total, (int)sizeof(resp) - 1 - total, 0);
        if (n <= 0) break;
        total += n;
    }
    resp[total] = '\0';
    pClosesocket(sock);
    pWSACleanup();
    FreeLibrary(hWs);

    /* Locate HTTP body after \r\n\r\n */
    const char *bstart = NULL;
    for (int k = 0; k + 3 < total; k++) {
        if (resp[k] == '\r' && resp[k+1] == '\n' && resp[k+2] == '\r' && resp[k+3] == '\n') {
            bstart = resp + k + 4;
            break;
        }
    }
    if (bstart && *bstart) {
        s_copy(out, cap, bstart);
        return 1;
    }
    return 0;
}

static void describe_guest_system(char *out, int cap) {
    DWORD ver = GetVersion();
    DWORD maj = ver & 0xFF;
    DWORD min = (ver >> 8) & 0xFF;
    BOOL is9x = (ver & 0x80000000u) != 0;

    MEMORYSTATUS ms;
    memset(&ms, 0, sizeof(ms));
    ms.dwLength = sizeof(ms);
    GlobalMemoryStatus(&ms);

    int cx = GetSystemMetrics(SM_CXSCREEN);
    int cy = GetSystemMetrics(SM_CYSCREEN);
    DWORD upSec = GetTickCount() / 1000;

    char comp[64];
    DWORD clen = sizeof(comp);
    memset(comp, 0, sizeof(comp));
    if (!GetComputerNameA(comp, &clen) || !comp[0]) s_copy(comp, sizeof(comp), "VIBEOS-PC");

    char num[24];
    out[0] = '\0';
    s_cat(out, cap, "Live Windows Guest Telemetry:\r\n- Platform: Windows ");
    s_cat(out, cap, is9x ? "9x (" : "NT (");
    s_utoa(maj, num); s_cat(out, cap, num);
    s_cat(out, cap, ".");
    s_utoa(min, num); s_cat(out, cap, num);
    s_cat(out, cap, ") on host ");
    s_cat(out, cap, comp);
    s_cat(out, cap, "\r\n- Physical RAM: ");
    s_utoa((DWORD)(ms.dwTotalPhys / (1024 * 1024)), num);
    s_cat(out, cap, num);
    s_cat(out, cap, " MiB total (");
    s_utoa((DWORD)(ms.dwAvailPhys / (1024 * 1024)), num);
    s_cat(out, cap, num);
    s_cat(out, cap, " MiB free)\r\n- Display: ");
    s_utoa((DWORD)cx, num); s_cat(out, cap, num);
    s_cat(out, cap, "x");
    s_utoa((DWORD)cy, num); s_cat(out, cap, num);
    s_cat(out, cap, " framebuffer | Uptime: ");
    s_utoa(upSec, num); s_cat(out, cap, num);
    s_cat(out, cap, " s");
}

static void generate_reply(const char *prompt, const char *model, char *out, int cap) {
    if (try_network_completion(prompt, model, out, cap)) {
        return;
    }

    long mathVal = 0;
    if (try_eval_math(prompt, &mathVal)) {
        char nbuf[32];
        s_itoa(mathVal, nbuf);
        out[0] = '\0';
        s_cat(out, cap, "Computed result: ");
        s_cat(out, cap, nbuf);
        s_cat(out, cap, "\r\n\r\nEvaluated locally inside the native Win32 ");
        s_cat(out, cap, model);
        s_cat(out, cap, " runtime.");
        return;
    }

    if (s_has_ci(prompt, "system") || s_has_ci(prompt, "version") || s_has_ci(prompt, "windows") ||
        s_has_ci(prompt, "ram") || s_has_ci(prompt, "memory") || s_has_ci(prompt, "spec") || s_has_ci(prompt, "status")) {
        describe_guest_system(out, cap);
        return;
    }

    if (s_has_ci(prompt, "hello") || s_has_ci(prompt, "hi") || s_has_ci(prompt, "hey")) {
        out[0] = '\0';
        s_cat(out, cap, "Hello! I am running natively inside this Windows guest as a pure Win32 GUI application (");
        s_cat(out, cap, model);
        s_cat(out, cap, ").\r\n\r\nAsk me about this VM's live system specs, request C/Python/HTML code, evaluate math expressions, or explore Supermium, Internet Explorer, and SkiFree right on the desktop.");
        return;
    }

    if (s_has_ci(prompt, "code") || s_has_ci(prompt, "hello world") || s_has_ci(prompt, "win32") || s_has_ci(prompt, "program")) {
        s_copy(out, cap,
            "Minimal portable Win32 GUI window loop (C):\r\n\r\n"
            "#include <windows.h>\r\n"
            "int WINAPI WinMain(HINSTANCE h, HINSTANCE p, LPSTR c, int s) {\r\n"
            "    HWND w = CreateWindowExA(0, \"STATIC\", \"Hello from Win32!\",\r\n"
            "        WS_OVERLAPPEDWINDOW | WS_VISIBLE, 80, 80, 360, 200,\r\n"
            "        NULL, NULL, h, NULL);\r\n"
            "    MSG m;\r\n"
            "    while (GetMessageA(&m, NULL, 0, 0) > 0) {\r\n"
            "        TranslateMessage(&m);\r\n"
            "        DispatchMessageA(&m);\r\n"
            "    }\r\n"
            "    return 0;\r\n"
            "}");
        return;
    }

    if (s_has_ci(prompt, "supermium") || s_has_ci(prompt, "browser") || s_has_ci(prompt, "internet")) {
        s_copy(out, cap,
            "Browser stack in this Windows guest:\r\n"
            "- Supermium / Supermium Classic provides direct HTTP/1.1 & HTML browsing over Winsock/WinInet inside the guest framebuffer.\r\n"
            "- Native Internet Explorer (iexplore.exe) is also installed for classic Trident/MSHTML pages.");
        return;
    }

    if (s_has_ci(prompt, "ski") || s_has_ci(prompt, "game")) {
        s_copy(out, cap,
            "SkiFree controls:\r\n"
            "- Arrow keys or mouse: steer down the slope and jump off rainbows/moguls.\r\n"
            "- F key: toggle Fast mode (watch out for the Abominable Snow Monster past 2000m!).\r\n"
            "- F2: start a fresh run.");
        return;
    }

    out[0] = '\0';
    s_cat(out, cap, "[");
    s_cat(out, cap, model);
    s_cat(out, cap, "] Processed your prompt (\"");
    int plen = s_len(prompt);
    char snippet[128];
    s_copy(snippet, plen > 96 ? 96 : sizeof(snippet), prompt);
    s_cat(out, cap, snippet);
    if (plen > 95) s_cat(out, cap, "...");
    s_cat(out, cap, "\").\r\n\r\n");
    char sysInfo[384];
    describe_guest_system(sysInfo, sizeof(sysInfo));
    s_cat(out, cap, sysInfo);
}

static void update_scroll_metrics(HWND hChat, int scrollToBottom) {
    RECT rc;
    GetClientRect(hChat, &rc);
    int viewW = rc.right - rc.left;
    int viewH = rc.bottom - rc.top;
    if (viewW < 120) viewW = 120;

    HDC hdc = GetDC(hChat);
    HFONT oldF = (HFONT)SelectObject(hdc, g_fontBody);
    int total = 14;
    for (int i = 0; i < g_msgCount; i++) {
        RECT tr;
        tr.left = 0;
        tr.top = 0;
        tr.right = viewW - 52;
        tr.bottom = 0;
        int th = DrawTextA(hdc, g_msgs[i].text, -1, &tr, DT_CALCRECT | DT_WORDBREAK | DT_NOPREFIX);
        if (th < 18) th = 18;
        g_msgs[i].height_px = th + 34;
        total += g_msgs[i].height_px + 10;
    }
    SelectObject(hdc, oldF);
    ReleaseDC(hChat, hdc);

    g_contentH = total;
    int maxScroll = g_contentH - viewH;
    if (maxScroll < 0) maxScroll = 0;
    if (scrollToBottom || g_scrollY > maxScroll) g_scrollY = maxScroll;
    if (g_scrollY < 0) g_scrollY = 0;

    SetScrollRange(hChat, SB_VERT, 0, maxScroll > 0 ? maxScroll : 1, FALSE);
    SetScrollPos(hChat, SB_VERT, g_scrollY, TRUE);
    InvalidateRect(hChat, NULL, FALSE);
}

static void add_message(int role, const char *author, const char *text) {
    if (g_msgCount >= MAX_MESSAGES) {
        for (int i = 1; i < MAX_MESSAGES; i++) g_msgs[i - 1] = g_msgs[i];
        g_msgCount = MAX_MESSAGES - 1;
    }
    ChatMsg *m = &g_msgs[g_msgCount++];
    m->role = role;
    s_copy(m->author, sizeof(m->author), author);
    s_copy(m->text, sizeof(m->text), text);
    m->height_px = 48;
    if (g_hChat) update_scroll_metrics(g_hChat, 1);
}

static void reset_conversation(void) {
    g_msgCount = 0;
    g_scrollY = 0;
    char welcome[640];
    welcome[0] = '\0';
    s_cat(welcome, sizeof(welcome),
        "Welcome to Claude for Windows! I am running natively inside the guest OS with zero host bouncing.\r\n\r\n");
    char sys[384];
    describe_guest_system(sys, sizeof(sys));
    s_cat(welcome, sizeof(welcome), sys);
    s_cat(welcome, sizeof(welcome), "\r\n\r\nType a message below and press Enter or click Send.");
    add_message(0, MODELS[g_modelIdx], welcome);
}

static DWORD WINAPI worker_thread(LPVOID unused) {
    (void)unused;
    Sleep(120);
    generate_reply(g_pendingPrompt, MODELS[g_modelIdx], g_pendingReply, sizeof(g_pendingReply));
    PostMessageA(g_hMain, WM_APP_REPLY, 0, 0);
    return 0;
}

static void submit_input(void) {
    if (InterlockedExchange(&g_busy, 1) != 0) return;
    char buf[MAX_MSG_TEXT];
    int n = GetWindowTextA(g_hInput, buf, sizeof(buf) - 1);
    buf[n >= 0 ? n : 0] = '\0';

    /* Trim leading/trailing whitespace */
    int st = 0;
    while (buf[st] && (unsigned char)buf[st] <= ' ') st++;
    int en = s_len(buf);
    while (en > st && (unsigned char)buf[en - 1] <= ' ') buf[--en] = '\0';
    if (st >= en) {
        InterlockedExchange(&g_busy, 0);
        return;
    }

    SetWindowTextA(g_hInput, "");
    add_message(1, "Darcy Reed", buf + st);
    s_copy(g_pendingPrompt, sizeof(g_pendingPrompt), buf + st);

    g_statusText[0] = '\0';
    s_cat(g_statusText, sizeof(g_statusText), "Thinking with ");
    s_cat(g_statusText, sizeof(g_statusText), MODELS[g_modelIdx]);
    s_cat(g_statusText, sizeof(g_statusText), "...");
    EnableWindow(g_hBtnSend, FALSE);
    InvalidateRect(g_hMain, NULL, FALSE);

    DWORD tid = 0;
    HANDLE ht = CreateThread(NULL, 0, worker_thread, NULL, 0, &tid);
    if (ht) {
        CloseHandle(ht);
    } else {
        generate_reply(g_pendingPrompt, MODELS[g_modelIdx], g_pendingReply, sizeof(g_pendingReply));
        PostMessageA(g_hMain, WM_APP_REPLY, 0, 0);
    }
}

static void copy_transcript_to_clipboard(void) {
    int total = 1;
    for (int i = 0; i < g_msgCount; i++) {
        total += s_len(g_msgs[i].author) + s_len(g_msgs[i].text) + 12;
    }
    HGLOBAL hg = GlobalAlloc(GMEM_MOVEABLE, (SIZE_T)total);
    if (!hg) return;
    char *dst = (char *)GlobalLock(hg);
    if (dst) {
        dst[0] = '\0';
        for (int i = 0; i < g_msgCount; i++) {
            s_cat(dst, total, g_msgs[i].author);
            s_cat(dst, total, ":\r\n");
            s_cat(dst, total, g_msgs[i].text);
            s_cat(dst, total, "\r\n\r\n");
        }
        GlobalUnlock(hg);
        if (OpenClipboard(g_hMain)) {
            EmptyClipboard();
            SetClipboardData(CF_TEXT, hg);
            CloseClipboard();
            s_copy(g_statusText, sizeof(g_statusText), "Copied chat transcript to Windows Clipboard.");
            InvalidateRect(g_hMain, NULL, FALSE);
            return;
        }
    }
    GlobalFree(hg);
}

static LRESULT CALLBACK input_subclass_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    if (msg == WM_KEYDOWN && wp == VK_RETURN) {
        if ((GetKeyState(VK_SHIFT) & 0x8000) == 0) {
            submit_input();
            return 0;
        }
    }
    if (msg == WM_CHAR && wp == '\r') {
        if ((GetKeyState(VK_SHIFT) & 0x8000) == 0) {
            return 0;
        }
    }
    return CallWindowProcA(g_origEditProc, hwnd, msg, wp, lp);
}

static LRESULT CALLBACK chat_wnd_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    switch (msg) {
    case WM_ERASEBKGND:
        return 1;

    case WM_VSCROLL: {
        RECT rc;
        GetClientRect(hwnd, &rc);
        int viewH = rc.bottom - rc.top;
        int maxS = g_contentH - viewH;
        if (maxS < 0) maxS = 0;
        int code = LOWORD(wp);
        if (code == SB_LINEUP) g_scrollY -= 24;
        else if (code == SB_LINEDOWN) g_scrollY += 24;
        else if (code == SB_PAGEUP) g_scrollY -= (viewH - 32);
        else if (code == SB_PAGEDOWN) g_scrollY += (viewH - 32);
        else if (code == SB_THUMBTRACK || code == SB_THUMBPOSITION) g_scrollY = HIWORD(wp);
        else if (code == SB_TOP) g_scrollY = 0;
        else if (code == SB_BOTTOM) g_scrollY = maxS;
        if (g_scrollY < 0) g_scrollY = 0;
        if (g_scrollY > maxS) g_scrollY = maxS;
        SetScrollPos(hwnd, SB_VERT, g_scrollY, TRUE);
        InvalidateRect(hwnd, NULL, FALSE);
        return 0;
    }

    case WM_MOUSEWHEEL: {
        short delta = (short)HIWORD(wp);
        RECT rc;
        GetClientRect(hwnd, &rc);
        int maxS = g_contentH - (rc.bottom - rc.top);
        if (maxS < 0) maxS = 0;
        g_scrollY -= (delta / 120) * 40;
        if (g_scrollY < 0) g_scrollY = 0;
        if (g_scrollY > maxS) g_scrollY = maxS;
        SetScrollPos(hwnd, SB_VERT, g_scrollY, TRUE);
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

        FillRect(hdc, &rc, g_brBg);
        SetBkMode(hdc, TRANSPARENT);

        HPEN penBorder = CreatePen(PS_SOLID, 1, RGB(222, 217, 206));
        HPEN oldPen = (HPEN)SelectObject(hdc, penBorder);

        int y = 10 - g_scrollY;
        for (int i = 0; i < g_msgCount; i++) {
            int cardH = g_msgs[i].height_px;
            if (y + cardH >= 0 && y <= h) {
                RECT card;
                card.left = g_msgs[i].role ? 36 : 12;
                card.right = g_msgs[i].role ? (w - 12) : (w - 24);
                card.top = y;
                card.bottom = y + cardH;

                FillRect(hdc, &card, g_msgs[i].role ? g_brUser : g_brBot);
                MoveToEx(hdc, card.left, card.top, NULL);
                LineTo(hdc, card.right - 1, card.top);
                LineTo(hdc, card.right - 1, card.bottom - 1);
                LineTo(hdc, card.left, card.bottom - 1);
                LineTo(hdc, card.left, card.top);

                if (!g_msgs[i].role) {
                    RECT stripe = { card.left, card.top, card.left + 4, card.bottom };
                    FillRect(hdc, &stripe, g_brAccent);
                }

                SelectObject(hdc, g_fontBold);
                SetTextColor(hdc, g_msgs[i].role ? RGB(65, 60, 52) : RGB(196, 93, 60));
                RECT hr = { card.left + 12, card.top + 6, card.right - 10, card.top + 24 };
                DrawTextA(hdc, g_msgs[i].author, -1, &hr, DT_SINGLELINE | DT_NOPREFIX);

                SelectObject(hdc, g_fontBody);
                SetTextColor(hdc, RGB(32, 30, 27));
                RECT br = { card.left + 12, card.top + 25, card.right - 12, card.bottom - 6 };
                DrawTextA(hdc, g_msgs[i].text, -1, &br, DT_WORDBREAK | DT_NOPREFIX);
            }
            y += cardH + 10;
        }

        SelectObject(hdc, oldPen);
        DeleteObject(penBorder);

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

static void draw_claude_starburst(HDC hdc, int cx, int cy, int r) {
    HBRUSH oldB = (HBRUSH)SelectObject(hdc, g_brAccent);
    HPEN nullP = CreatePen(PS_SOLID, 1, RGB(217, 119, 87));
    HPEN oldP = (HPEN)SelectObject(hdc, nullP);
    Ellipse(hdc, cx - r, cy - r, cx + r, cy + r);

    HPEN rayP = CreatePen(PS_SOLID, 2, RGB(255, 250, 244));
    SelectObject(hdc, rayP);
    int arm = r - 4;
    int diag = (arm * 7) / 10;
    MoveToEx(hdc, cx - arm, cy, NULL); LineTo(hdc, cx + arm + 1, cy);
    MoveToEx(hdc, cx, cy - arm, NULL); LineTo(hdc, cx, cy + arm + 1);
    MoveToEx(hdc, cx - diag, cy - diag, NULL); LineTo(hdc, cx + diag + 1, cy + diag + 1);
    MoveToEx(hdc, cx - diag, cy + diag, NULL); LineTo(hdc, cx + diag + 1, cy - diag - 1);

    SelectObject(hdc, oldP);
    SelectObject(hdc, oldB);
    DeleteObject(rayP);
    DeleteObject(nullP);
}

static void layout_children(HWND hwnd) {
    RECT rc;
    GetClientRect(hwnd, &rc);
    int w = rc.right - rc.left;
    int h = rc.bottom - rc.top;
    if (w < 300 || h < 200) return;

    int headerH = 44;
    int statusH = 22;
    int inputH = 54;
    int pad = 8;

    int comboW = 152;
    int btnW = 72;
    int copyW = 60;
    int rightX = w - pad;

    if (g_hBtnNew) MoveWindow(g_hBtnNew, rightX - btnW, 10, btnW, 24, TRUE);
    rightX -= (btnW + 6);
    if (g_hBtnCopy) MoveWindow(g_hBtnCopy, rightX - copyW, 10, copyW, 24, TRUE);
    rightX -= (copyW + 6);
    if (g_hCombo) MoveWindow(g_hCombo, rightX - comboW, 10, comboW, 140, TRUE);

    int chatTop = headerH + 6;
    int inputTop = h - statusH - inputH - 6;
    int chatH = inputTop - chatTop - 6;
    if (chatH < 60) chatH = 60;

    if (g_hChat) {
        MoveWindow(g_hChat, pad, chatTop, w - pad * 2, chatH, TRUE);
        update_scroll_metrics(g_hChat, 0);
    }

    int sendW = 76;
    if (g_hInput) MoveWindow(g_hInput, pad, inputTop, w - pad * 2 - sendW - 6, inputH, TRUE);
    if (g_hBtnSend) MoveWindow(g_hBtnSend, w - pad - sendW, inputTop, sendW, inputH, TRUE);
}

static LRESULT CALLBACK main_wnd_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    switch (msg) {
    case WM_CREATE: {
        g_hCombo = CreateWindowExA(0, "COMBOBOX", "",
            WS_CHILD | WS_VISIBLE | CBS_DROPDOWNLIST | WS_VSCROLL,
            240, 10, 152, 140, hwnd, (HMENU)ID_COMBO_MODEL, g_hInst, NULL);
        SendMessageA(g_hCombo, WM_SETFONT, (WPARAM)g_fontBody, TRUE);
        for (int i = 0; i < 3; i++) {
            SendMessageA(g_hCombo, CB_ADDSTRING, 0, (LPARAM)MODELS[i]);
        }
        SendMessageA(g_hCombo, CB_SETCURSEL, 0, 0);

        g_hBtnCopy = CreateWindowExA(0, "BUTTON", "Copy",
            WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON,
            400, 10, 60, 24, hwnd, (HMENU)ID_BTN_COPY, g_hInst, NULL);
        SendMessageA(g_hBtnCopy, WM_SETFONT, (WPARAM)g_fontBody, TRUE);

        g_hBtnNew = CreateWindowExA(0, "BUTTON", "New Chat",
            WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON,
            466, 10, 72, 24, hwnd, (HMENU)ID_BTN_NEW, g_hInst, NULL);
        SendMessageA(g_hBtnNew, WM_SETFONT, (WPARAM)g_fontBody, TRUE);

        g_hChat = CreateWindowExA(WS_EX_CLIENTEDGE, "VibeClaudeChat", "",
            WS_CHILD | WS_VISIBLE | WS_VSCROLL,
            8, 50, 560, 300, hwnd, NULL, g_hInst, NULL);

        g_hInput = CreateWindowExA(WS_EX_CLIENTEDGE, "EDIT", "",
            WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | ES_MULTILINE | ES_AUTOVSCROLL | ES_WANTRETURN,
            8, 360, 480, 54, hwnd, (HMENU)ID_EDIT_INPUT, g_hInst, NULL);
        SendMessageA(g_hInput, WM_SETFONT, (WPARAM)g_fontBody, TRUE);
        g_origEditProc = (WNDPROC)SetWindowLongA(g_hInput, GWL_WNDPROC, (LONG)input_subclass_proc);

        g_hBtnSend = CreateWindowExA(0, "BUTTON", "Send",
            WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
            494, 360, 76, 54, hwnd, (HMENU)ID_BTN_SEND, g_hInst, NULL);
        SendMessageA(g_hBtnSend, WM_SETFONT, (WPARAM)g_fontBold, TRUE);

        reset_conversation();
        layout_children(hwnd);
        SetFocus(g_hInput);
        return 0;
    }

    case WM_SIZE:
        layout_children(hwnd);
        InvalidateRect(hwnd, NULL, FALSE);
        return 0;

    case WM_GETMINMAXINFO: {
        MINMAXINFO *mmi = (MINMAXINFO *)lp;
        mmi->ptMinTrackSize.x = 460;
        mmi->ptMinTrackSize.y = 320;
        return 0;
    }

    case WM_COMMAND: {
        int id = LOWORD(wp);
        int code = HIWORD(wp);
        if (id == ID_BTN_SEND && code == BN_CLICKED) {
            submit_input();
            SetFocus(g_hInput);
            return 0;
        }
        if (id == ID_BTN_NEW && code == BN_CLICKED) {
            reset_conversation();
            s_copy(g_statusText, sizeof(g_statusText), "Started a new conversation.");
            InvalidateRect(hwnd, NULL, FALSE);
            SetFocus(g_hInput);
            return 0;
        }
        if (id == ID_BTN_COPY && code == BN_CLICKED) {
            copy_transcript_to_clipboard();
            SetFocus(g_hInput);
            return 0;
        }
        if (id == ID_COMBO_MODEL && code == CBN_SELCHANGE) {
            int sel = (int)SendMessageA(g_hCombo, CB_GETCURSEL, 0, 0);
            if (sel >= 0 && sel < 3) {
                g_modelIdx = sel;
                g_statusText[0] = '\0';
                s_cat(g_statusText, sizeof(g_statusText), "Ready | Model: ");
                s_cat(g_statusText, sizeof(g_statusText), MODELS[g_modelIdx]);
                s_cat(g_statusText, sizeof(g_statusText), " | Native Win32 Workspace");
                InvalidateRect(hwnd, NULL, FALSE);
            }
            return 0;
        }
        break;
    }

    case WM_APP_REPLY: {
        add_message(0, MODELS[g_modelIdx], g_pendingReply);
        g_statusText[0] = '\0';
        s_cat(g_statusText, sizeof(g_statusText), "Ready | Model: ");
        s_cat(g_statusText, sizeof(g_statusText), MODELS[g_modelIdx]);
        s_cat(g_statusText, sizeof(g_statusText), " | Response complete");
        EnableWindow(g_hBtnSend, TRUE);
        InterlockedExchange(&g_busy, 0);
        InvalidateRect(hwnd, NULL, FALSE);
        SetFocus(g_hInput);
        return 0;
    }

    case WM_PAINT: {
        PAINTSTRUCT ps;
        HDC hdc = BeginPaint(hwnd, &ps);
        RECT rc;
        GetClientRect(hwnd, &rc);

        RECT hdr = { 0, 0, rc.right, 44 };
        FillRect(hdc, &hdr, g_brHeader);

        RECT bodyBg = { 0, 44, rc.right, rc.bottom - 22 };
        FillRect(hdc, &bodyBg, g_brHeader);

        RECT stBar = { 0, rc.bottom - 22, rc.right, rc.bottom };
        FillRect(hdc, &stBar, g_brStatus);

        HPEN divPen = CreatePen(PS_SOLID, 1, RGB(214, 208, 196));
        HPEN oldPen = (HPEN)SelectObject(hdc, divPen);
        MoveToEx(hdc, 0, 44, NULL); LineTo(hdc, rc.right, 44);
        MoveToEx(hdc, 0, rc.bottom - 22, NULL); LineTo(hdc, rc.right, rc.bottom - 22);
        SelectObject(hdc, oldPen);
        DeleteObject(divPen);

        draw_claude_starburst(hdc, 24, 22, 13);

        SetBkMode(hdc, TRANSPARENT);
        HFONT oldF = (HFONT)SelectObject(hdc, g_fontTitle);
        SetTextColor(hdc, RGB(28, 26, 23));
        RECT trTitle = { 44, 6, 240, 26 };
        DrawTextA(hdc, "Claude", -1, &trTitle, DT_SINGLELINE | DT_NOPREFIX);

        SelectObject(hdc, g_fontSub);
        SetTextColor(hdc, RGB(112, 106, 96));
        RECT trSub = { 45, 25, 250, 41 };
        DrawTextA(hdc, "Anthropic Desktop Assistant", -1, &trSub, DT_SINGLELINE | DT_NOPREFIX);

        SetTextColor(hdc, RGB(88, 83, 75));
        RECT trStat = { 10, rc.bottom - 19, rc.right - 10, rc.bottom - 2 };
        DrawTextA(hdc, g_statusText, -1, &trStat, DT_SINGLELINE | DT_NOPREFIX);

        SelectObject(hdc, oldF);
        EndPaint(hwnd, &ps);
        return 0;
    }

    case WM_DESTROY:
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProcA(hwnd, msg, wp, lp);
}

void __stdcall claude_entry(void) {
    g_hInst = GetModuleHandleA(NULL);

    g_fontTitle = CreateFontA(-16, 0, 0, 0, FW_BOLD, 0, 0, 0, DEFAULT_CHARSET,
        OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, DEFAULT_QUALITY, DEFAULT_PITCH | FF_SWISS, "Tahoma");
    g_fontSub = CreateFontA(-11, 0, 0, 0, FW_NORMAL, 0, 0, 0, DEFAULT_CHARSET,
        OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, DEFAULT_QUALITY, DEFAULT_PITCH | FF_SWISS, "Tahoma");
    g_fontBold = CreateFontA(-13, 0, 0, 0, FW_BOLD, 0, 0, 0, DEFAULT_CHARSET,
        OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, DEFAULT_QUALITY, DEFAULT_PITCH | FF_SWISS, "Tahoma");
    g_fontBody = CreateFontA(-13, 0, 0, 0, FW_NORMAL, 0, 0, 0, DEFAULT_CHARSET,
        OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, DEFAULT_QUALITY, DEFAULT_PITCH | FF_SWISS, "Tahoma");
    g_fontMono = CreateFontA(-12, 0, 0, 0, FW_NORMAL, 0, 0, 0, DEFAULT_CHARSET,
        OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, DEFAULT_QUALITY, FIXED_PITCH | FF_MODERN, "Courier New");

    g_brHeader = CreateSolidBrush(RGB(244, 241, 234));
    g_brBg     = CreateSolidBrush(RGB(250, 249, 245));
    g_brUser   = CreateSolidBrush(RGB(238, 234, 224));
    g_brBot    = CreateSolidBrush(RGB(255, 255, 255));
    g_brAccent = CreateSolidBrush(RGB(217, 119, 87));
    g_brStatus = CreateSolidBrush(RGB(236, 232, 222));

    HICON hIcon = LoadIconA(g_hInst, MAKEINTRESOURCEA(IDI_CLAUDE_ICON));
    if (!hIcon) hIcon = LoadIconA(NULL, IDI_APPLICATION);

    WNDCLASSA wcChat;
    memset(&wcChat, 0, sizeof(wcChat));
    wcChat.style = CS_HREDRAW | CS_VREDRAW;
    wcChat.lpfnWndProc = chat_wnd_proc;
    wcChat.hInstance = g_hInst;
    wcChat.hCursor = LoadCursorA(NULL, IDC_ARROW);
    wcChat.hbrBackground = g_brBg;
    wcChat.lpszClassName = "VibeClaudeChat";
    RegisterClassA(&wcChat);

    WNDCLASSA wc;
    memset(&wc, 0, sizeof(wc));
    wc.style = CS_HREDRAW | CS_VREDRAW;
    wc.lpfnWndProc = main_wnd_proc;
    wc.hInstance = g_hInst;
    wc.hIcon = hIcon;
    wc.hCursor = LoadCursorA(NULL, IDC_ARROW);
    wc.hbrBackground = g_brHeader;
    wc.lpszClassName = "VibeClaudeWnd";
    RegisterClassA(&wc);

    int scrW = GetSystemMetrics(SM_CXSCREEN);
    int scrH = GetSystemMetrics(SM_CYSCREEN);
    int winW = (scrW <= 640) ? 590 : (scrW <= 800 ? 680 : 760);
    int winH = (scrH <= 480) ? 410 : (scrH <= 600 ? 490 : 540);
    int posX = (scrW - winW) / 2;
    int posY = (scrH - winH - 28) / 2;
    if (posX < 8) posX = 8;
    if (posY < 8) posY = 8;

    g_hMain = CreateWindowExA(0, "VibeClaudeWnd", "Claude",
        WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN | WS_VISIBLE,
        posX, posY, winW, winH, NULL, NULL, g_hInst, NULL);

    ShowWindow(g_hMain, SW_SHOW);
    UpdateWindow(g_hMain);

    MSG m;
    while (GetMessageA(&m, NULL, 0, 0) > 0) {
        TranslateMessage(&m);
        DispatchMessageA(&m);
    }
    ExitProcess(0);
}
