/*
 * vibe_loopback_http.h
 *
 * Embedded loopback HTTP/1.0 server (127.0.0.1:0) for vibe_electron_win32.c.
 * Eliminates broken IWebBrowser2::Navigate("file:///...") calls that trigger
 * Windows XP IE6 Local Machine Zone lockdown and "File Download" dialogs.
 *
 * Loads ws2_32.dll dynamically at runtime (zero extra import-library deps;
 * degrades gracefully to GDI fallback if Winsock2 is unavailable).
 * Also detects Supermium (Chromium for XP x86/x64) for optional `--app=` launch.
 */

#ifndef VIBE_LOOPBACK_HTTP_H
#define VIBE_LOOPBACK_HTTP_H

#include <ctype.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int vibe_http_ends_with_icase(const char *s, const char *suffix) {
    size_t sl = strlen(s);
    size_t fl = strlen(suffix);
    size_t i;
    if (sl < fl) return 0;
    s += sl - fl;
    for (i = 0; i < fl; i++) {
        if (tolower((unsigned char)s[i]) != tolower((unsigned char)suffix[i])) {
            return 0;
        }
    }
    return 1;
}

static const char *vibe_http_mime_type(const char *path) {
    if (!path) return "application/octet-stream";
    if (vibe_http_ends_with_icase(path, ".html") || vibe_http_ends_with_icase(path, ".htm"))
        return "text/html; charset=utf-8";
    if (vibe_http_ends_with_icase(path, ".js") || vibe_http_ends_with_icase(path, ".mjs"))
        return "application/javascript; charset=utf-8";
    if (vibe_http_ends_with_icase(path, ".css"))
        return "text/css; charset=utf-8";
    if (vibe_http_ends_with_icase(path, ".json"))
        return "application/json; charset=utf-8";
    if (vibe_http_ends_with_icase(path, ".svg"))
        return "image/svg+xml";
    if (vibe_http_ends_with_icase(path, ".png"))
        return "image/png";
    if (vibe_http_ends_with_icase(path, ".jpg") || vibe_http_ends_with_icase(path, ".jpeg"))
        return "image/jpeg";
    if (vibe_http_ends_with_icase(path, ".gif"))
        return "image/gif";
    if (vibe_http_ends_with_icase(path, ".ico"))
        return "image/x-icon";
    if (vibe_http_ends_with_icase(path, ".woff2"))
        return "font/woff2";
    if (vibe_http_ends_with_icase(path, ".woff"))
        return "font/woff";
    if (vibe_http_ends_with_icase(path, ".txt"))
        return "text/plain; charset=utf-8";
    return "application/octet-stream";
}

/*
 * Sanitizes an HTTP request path (strips query/fragment, decodes %20,
 * rejects path traversal "..", backslashes, colons, and control characters).
 * Returns 0 on success with a relative path (no leading slash) in `out`.
 */
static int vibe_http_sanitize_path(const char *url_path, char *out, size_t cap) {
    size_t i = 0, o = 0;
    size_t seg_start = 0;
    if (!url_path || !out || cap < 2) return -1;
    while (url_path[i] == '/') i++;
    if (url_path[i] == '\0' || url_path[i] == '?' || url_path[i] == '#') {
        if (cap < 11) return -1;
        memcpy(out, "index.html", 11);
        return 0;
    }
    while (url_path[i] != '\0' && url_path[i] != '?' && url_path[i] != '#') {
        unsigned char c = (unsigned char)url_path[i];
        if (c == '%' && url_path[i + 1] == '2' && url_path[i + 2] == '0') {
            c = ' ';
            i += 3;
        } else {
            i++;
        }
        if (c == '\\' || c == ':' || c < 0x20 || c == 0x7F) {
            return -1;
        }
        if (c == '/') {
            size_t seg_len = o - seg_start;
            if (seg_len == 0) continue;
            if ((seg_len == 1 && out[seg_start] == '.') ||
                (seg_len == 2 && out[seg_start] == '.' && out[seg_start + 1] == '.')) {
                return -1;
            }
            if (o + 1 >= cap) return -1;
            out[o++] = '/';
            seg_start = o;
        } else {
            if (o + 1 >= cap) return -1;
            out[o++] = (char)c;
        }
    }
    if (o == seg_start && o > 0) {
        o--;
    } else {
        size_t seg_len = o - seg_start;
        if ((seg_len == 1 && out[seg_start] == '.') ||
            (seg_len == 2 && out[seg_start] == '.' && out[seg_start + 1] == '.')) {
            return -1;
        }
    }
    out[o] = '\0';
    return o > 0 ? 0 : -1;
}

#if defined(_WIN32) && !defined(VIBE_ASAR_LIB_ONLY)

#include <windows.h>

typedef uintptr_t VIBE_SOCKET;
#define VIBE_INVALID_SOCKET ((VIBE_SOCKET)(~(uintptr_t)0))
#define VIBE_AF_INET 2
#define VIBE_SOCK_STREAM 1
#define VIBE_IPPROTO_TCP 6
#define VIBE_INADDR_LOOPBACK_NET 0x0100007F /* 127.0.0.1 in network byte order */

typedef struct {
    int16_t sin_family;
    uint16_t sin_port;
    uint32_t sin_addr;
    char sin_zero[8];
} VibeSockAddrIn;

typedef struct {
    uint16_t wVersion;
    uint16_t wHighVersion;
    char szDescription[257];
    char szSystemStatus[129];
    uint16_t iMaxSockets;
    uint16_t iMaxUdpDg;
    char *lpVendorInfo;
} VibeWsaData;

typedef int (WINAPI *PFN_WSAStartup)(uint16_t, VibeWsaData *);
typedef int (WINAPI *PFN_WSACleanup)(void);
typedef VIBE_SOCKET (WINAPI *PFN_socket)(int, int, int);
typedef int (WINAPI *PFN_bind)(VIBE_SOCKET, const void *, int);
typedef int (WINAPI *PFN_listen)(VIBE_SOCKET, int);
typedef VIBE_SOCKET (WINAPI *PFN_accept)(VIBE_SOCKET, void *, int *);
typedef int (WINAPI *PFN_getsockname)(VIBE_SOCKET, void *, int *);
typedef int (WINAPI *PFN_recv)(VIBE_SOCKET, char *, int, int);
typedef int (WINAPI *PFN_send)(VIBE_SOCKET, const char *, int, int);
typedef int (WINAPI *PFN_closesocket)(VIBE_SOCKET);

typedef struct {
    HMODULE h_ws2;
    PFN_WSACleanup pfn_cleanup;
    PFN_accept pfn_accept;
    PFN_recv pfn_recv;
    PFN_send pfn_send;
    PFN_closesocket pfn_close;
    VIBE_SOCKET listen_sock;
    HANDLE thread;
    volatile LONG stop_flag;
    uint16_t port;
    char root_dir[MAX_PATH];
} VibeLoopbackServer;

static uint16_t vibe_htons(uint16_t v) {
    return (uint16_t)((v << 8) | (v >> 8));
}

static void vibe_http_send_all(VibeLoopbackServer *srv, VIBE_SOCKET s, const char *buf, int len) {
    int off = 0;
    while (off < len) {
        int n = srv->pfn_send(s, buf + off, len - off, 0);
        if (n <= 0) break;
        off += n;
    }
}

static void vibe_http_send_error(VibeLoopbackServer *srv, VIBE_SOCKET s, int code, const char *msg) {
    char hdr[256];
    char body[256];
    int blen = snprintf(body, sizeof(body), "<html><body><h1>%d %s</h1></body></html>", code, msg);
    int hlen = snprintf(hdr, sizeof(hdr),
        "HTTP/1.0 %d %s\r\n"
        "Content-Type: text/html; charset=utf-8\r\n"
        "Content-Length: %d\r\n"
        "X-Content-Type-Options: nosniff\r\n"
        "Connection: close\r\n\r\n",
        code, msg, blen);
    vibe_http_send_all(srv, s, hdr, hlen);
    vibe_http_send_all(srv, s, body, blen);
}

static void vibe_http_serve_client(VibeLoopbackServer *srv, VIBE_SOCKET client) {
    char req[2048];
    int n = srv->pfn_recv(client, req, (int)sizeof(req) - 1, 0);
    char *sp1, *sp2;
    char rel[MAX_PATH];
    char full[MAX_PATH * 2];
    size_t i;
    FILE *fp;
    long fsize;
    char *body;
    char hdr[512];
    int hlen;

    if (n <= 0) {
        srv->pfn_close(client);
        return;
    }
    req[n] = '\0';
    sp1 = strchr(req, ' ');
    if (!sp1) {
        vibe_http_send_error(srv, client, 400, "Bad Request");
        srv->pfn_close(client);
        return;
    }
    sp1++;
    sp2 = strchr(sp1, ' ');
    if (!sp2) sp2 = strchr(sp1, '\r');
    if (sp2) *sp2 = '\0';

    if (vibe_http_sanitize_path(sp1, rel, sizeof(rel)) != 0) {
        vibe_http_send_error(srv, client, 403, "Forbidden");
        srv->pfn_close(client);
        return;
    }
    for (i = 0; rel[i]; i++) {
        if (rel[i] == '/') rel[i] = '\\';
    }
    snprintf(full, sizeof(full), "%s\\%s", srv->root_dir, rel);

    fp = fopen(full, "rb");
    if (!fp) {
        vibe_http_send_error(srv, client, 404, "Not Found");
        srv->pfn_close(client);
        return;
    }
    fseek(fp, 0, SEEK_END);
    fsize = ftell(fp);
    fseek(fp, 0, SEEK_SET);
    if (fsize < 0 || fsize > 16 * 1024 * 1024) {
        fclose(fp);
        vibe_http_send_error(srv, client, 413, "Payload Too Large");
        srv->pfn_close(client);
        return;
    }
    body = (char *)malloc((size_t)(fsize > 0 ? fsize : 1));
    if (!body) {
        fclose(fp);
        vibe_http_send_error(srv, client, 500, "Internal Server Error");
        srv->pfn_close(client);
        return;
    }
    if (fsize > 0) {
        size_t got = fread(body, 1, (size_t)fsize, fp);
        if (got != (size_t)fsize) fsize = (long)got;
    }
    fclose(fp);

    hlen = snprintf(hdr, sizeof(hdr),
        "HTTP/1.0 200 OK\r\n"
        "Content-Type: %s\r\n"
        "Content-Length: %ld\r\n"
        "X-Content-Type-Options: nosniff\r\n"
        "Cache-Control: no-cache\r\n"
        "Connection: close\r\n\r\n",
        vibe_http_mime_type(rel), fsize);
    vibe_http_send_all(srv, client, hdr, hlen);
    if (fsize > 0) {
        vibe_http_send_all(srv, client, body, (int)fsize);
    }
    free(body);
    srv->pfn_close(client);
}

static DWORD WINAPI vibe_http_thread_proc(LPVOID param) {
    VibeLoopbackServer *srv = (VibeLoopbackServer *)param;
    while (!srv->stop_flag) {
        VIBE_SOCKET c = srv->pfn_accept(srv->listen_sock, NULL, NULL);
        if (c == VIBE_INVALID_SOCKET) {
            break;
        }
        vibe_http_serve_client(srv, c);
    }
    return 0;
}

static void vibe_loopback_stop(VibeLoopbackServer *srv) {
    if (!srv) return;
    srv->stop_flag = 1;
    if (srv->listen_sock != VIBE_INVALID_SOCKET && srv->pfn_close) {
        srv->pfn_close(srv->listen_sock);
        srv->listen_sock = VIBE_INVALID_SOCKET;
    }
    if (srv->thread) {
        WaitForSingleObject(srv->thread, 1000);
        CloseHandle(srv->thread);
        srv->thread = NULL;
    }
    if (srv->pfn_cleanup) {
        srv->pfn_cleanup();
        srv->pfn_cleanup = NULL;
    }
    if (srv->h_ws2) {
        FreeLibrary(srv->h_ws2);
        srv->h_ws2 = NULL;
    }
    srv->port = 0;
}

static int vibe_loopback_start(VibeLoopbackServer *srv, const char *root_dir) {
    VibeWsaData wsa;
    VibeSockAddrIn addr;
    int addr_len = (int)sizeof(addr);
    PFN_WSAStartup pfn_startup;
    PFN_socket pfn_socket;
    PFN_bind pfn_bind;
    PFN_listen pfn_listen;
    PFN_getsockname pfn_getsockname;
    size_t rlen;

    memset(srv, 0, sizeof(*srv));
    srv->listen_sock = VIBE_INVALID_SOCKET;
    if (!root_dir || !root_dir[0]) return -1;
    rlen = strlen(root_dir);
    if (rlen >= sizeof(srv->root_dir)) return -1;
    memcpy(srv->root_dir, root_dir, rlen + 1);
    while (rlen > 0 && (srv->root_dir[rlen - 1] == '\\' || srv->root_dir[rlen - 1] == '/')) {
        srv->root_dir[--rlen] = '\0';
    }

    srv->h_ws2 = LoadLibraryA("ws2_32.dll");
    if (!srv->h_ws2) return -1;

    pfn_startup = (PFN_WSAStartup)(void *)GetProcAddress(srv->h_ws2, "WSAStartup");
    srv->pfn_cleanup = (PFN_WSACleanup)(void *)GetProcAddress(srv->h_ws2, "WSACleanup");
    pfn_socket = (PFN_socket)(void *)GetProcAddress(srv->h_ws2, "socket");
    pfn_bind = (PFN_bind)(void *)GetProcAddress(srv->h_ws2, "bind");
    pfn_listen = (PFN_listen)(void *)GetProcAddress(srv->h_ws2, "listen");
    srv->pfn_accept = (PFN_accept)(void *)GetProcAddress(srv->h_ws2, "accept");
    pfn_getsockname = (PFN_getsockname)(void *)GetProcAddress(srv->h_ws2, "getsockname");
    srv->pfn_recv = (PFN_recv)(void *)GetProcAddress(srv->h_ws2, "recv");
    srv->pfn_send = (PFN_send)(void *)GetProcAddress(srv->h_ws2, "send");
    srv->pfn_close = (PFN_closesocket)(void *)GetProcAddress(srv->h_ws2, "closesocket");

    if (!pfn_startup || !srv->pfn_cleanup || !pfn_socket || !pfn_bind ||
        !pfn_listen || !srv->pfn_accept || !pfn_getsockname ||
        !srv->pfn_recv || !srv->pfn_send || !srv->pfn_close) {
        vibe_loopback_stop(srv);
        return -1;
    }

    if (pfn_startup(0x0202, &wsa) != 0) {
        vibe_loopback_stop(srv);
        return -1;
    }

    srv->listen_sock = pfn_socket(VIBE_AF_INET, VIBE_SOCK_STREAM, VIBE_IPPROTO_TCP);
    if (srv->listen_sock == VIBE_INVALID_SOCKET) {
        vibe_loopback_stop(srv);
        return -1;
    }

    memset(&addr, 0, sizeof(addr));
    addr.sin_family = VIBE_AF_INET;
    addr.sin_port = 0; /* ephemeral free port */
    addr.sin_addr = VIBE_INADDR_LOOPBACK_NET;
    if (pfn_bind(srv->listen_sock, &addr, (int)sizeof(addr)) != 0 ||
        pfn_listen(srv->listen_sock, 8) != 0 ||
        pfn_getsockname(srv->listen_sock, &addr, &addr_len) != 0) {
        vibe_loopback_stop(srv);
        return -1;
    }

    srv->port = vibe_htons(addr.sin_port);
    srv->thread = CreateThread(NULL, 0, vibe_http_thread_proc, srv, 0, NULL);
    if (!srv->thread) {
        vibe_loopback_stop(srv);
        return -1;
    }
    return 0;
}

static int vibe_find_supermium_exe(char *out, size_t cap) {
    static const char *const candidates[] = {
        "C:\\Program Files\\Supermium\\chrome.exe",
        "C:\\Program Files (x86)\\Supermium\\chrome.exe",
        "C:\\Supermium\\chrome.exe",
        NULL
    };
    int i;
    for (i = 0; candidates[i]; i++) {
        DWORD attr = GetFileAttributesA(candidates[i]);
        if (attr != INVALID_FILE_ATTRIBUTES && !(attr & FILE_ATTRIBUTE_DIRECTORY)) {
            size_t n = strlen(candidates[i]);
            if (n < cap) {
                memcpy(out, candidates[i], n + 1);
                return 1;
            }
        }
    }
    return 0;
}

#endif /* _WIN32 && !VIBE_ASAR_LIB_ONLY */
#endif /* VIBE_LOOPBACK_HTTP_H */
