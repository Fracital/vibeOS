/*
 * Real Win32 MSHTML (IWebBrowser2 / CLSID_WebBrowser) HTML-engine host.
 *
 * Hosts an authentic in-guest Internet Explorer / MSHTML ActiveX control inside
 * a native Win32 HWND using ole32.dll + shdocvw.dll + mshtml.dll.
 * Zero port 0x51B co-exec, zero CPUID traps, zero stub dialogs.
 *
 * By default, loads "index.html" from the same directory as this executable.
 * Optional command-line arguments:
 *   win32_html_app.exe [html_path_or_url] [window_title]
 *
 * Build (32-bit Windows XP+):
 *   i686-w64-mingw32-gcc -O2 -mwindows tooling/win32_html_app.c -o win32_html_app.exe \
 *     -lole32 -loleaut32 -luuid -luser32 -lkernel32 -lshlwapi
 */

#define _WIN32_IE 0x0500
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <ole2.h>
#include <exdisp.h>
#include <shellapi.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>

static const WCHAR WND_CLASS_NAME[] = L"VibeMshtmlAppHost";

typedef struct AppHost {
    IOleClientSite client_site;
    IOleInPlaceSite inplace_site;
    IOleInPlaceFrame inplace_frame;
    LONG ref_count;
    HWND hwnd;
    IOleObject *ole_obj;
    IOleInPlaceObject *inplace_obj;
    IWebBrowser2 *web;
} AppHost;

static AppHost g_host;

/* Forward declarations */
static HRESULT STDMETHODCALLTYPE CS_QueryInterface(IOleClientSite *This, REFIID riid, void **ppv);
static ULONG STDMETHODCALLTYPE CS_AddRef(IOleClientSite *This);
static ULONG STDMETHODCALLTYPE CS_Release(IOleClientSite *This);

/* Helper: locate containing AppHost from embedded interface pointer */
#define HOST_FROM_CS(p)  ((AppHost *)((char *)(p) - offsetof(AppHost, client_site)))
#define HOST_FROM_IPS(p) ((AppHost *)((char *)(p) - offsetof(AppHost, inplace_site)))
#define HOST_FROM_IPF(p) ((AppHost *)((char *)(p) - offsetof(AppHost, inplace_frame)))

/* --- IOleClientSite --- */
static HRESULT STDMETHODCALLTYPE CS_QueryInterface(IOleClientSite *This, REFIID riid, void **ppv) {
    AppHost *h = HOST_FROM_CS(This);
    if (!ppv) return E_POINTER;
    *ppv = NULL;
    if (IsEqualIID(riid, &IID_IUnknown) || IsEqualIID(riid, &IID_IOleClientSite)) {
        *ppv = &h->client_site;
    } else if (IsEqualIID(riid, &IID_IOleInPlaceSite) || IsEqualIID(riid, &IID_IOleWindow)) {
        *ppv = &h->inplace_site;
    } else if (IsEqualIID(riid, &IID_IOleInPlaceFrame)) {
        *ppv = &h->inplace_frame;
    } else {
        return E_NOINTERFACE;
    }
    CS_AddRef(&h->client_site);
    return S_OK;
}

static ULONG STDMETHODCALLTYPE CS_AddRef(IOleClientSite *This) {
    AppHost *h = HOST_FROM_CS(This);
    return (ULONG)InterlockedIncrement(&h->ref_count);
}

static ULONG STDMETHODCALLTYPE CS_Release(IOleClientSite *This) {
    AppHost *h = HOST_FROM_CS(This);
    return (ULONG)InterlockedDecrement(&h->ref_count);
}

static HRESULT STDMETHODCALLTYPE CS_SaveObject(IOleClientSite *This) { (void)This; return E_NOTIMPL; }
static HRESULT STDMETHODCALLTYPE CS_GetMoniker(IOleClientSite *This, DWORD a, DWORD b, IMoniker **ppmk) {
    (void)This; (void)a; (void)b;
    if (ppmk) *ppmk = NULL;
    return E_NOTIMPL;
}
static HRESULT STDMETHODCALLTYPE CS_GetContainer(IOleClientSite *This, IOleContainer **pp) {
    (void)This;
    if (pp) *pp = NULL;
    return E_NOINTERFACE;
}
static HRESULT STDMETHODCALLTYPE CS_ShowObject(IOleClientSite *This) { (void)This; return S_OK; }
static HRESULT STDMETHODCALLTYPE CS_OnShowWindow(IOleClientSite *This, BOOL show) { (void)This; (void)show; return S_OK; }
static HRESULT STDMETHODCALLTYPE CS_RequestNewObjectLayout(IOleClientSite *This) { (void)This; return E_NOTIMPL; }

static IOleClientSiteVtbl g_cs_vtbl = {
    CS_QueryInterface,
    CS_AddRef,
    CS_Release,
    CS_SaveObject,
    CS_GetMoniker,
    CS_GetContainer,
    CS_ShowObject,
    CS_OnShowWindow,
    CS_RequestNewObjectLayout
};

/* --- IOleInPlaceSite --- */
static HRESULT STDMETHODCALLTYPE IPS_QueryInterface(IOleInPlaceSite *This, REFIID riid, void **ppv) {
    return CS_QueryInterface(&HOST_FROM_IPS(This)->client_site, riid, ppv);
}
static ULONG STDMETHODCALLTYPE IPS_AddRef(IOleInPlaceSite *This) {
    return CS_AddRef(&HOST_FROM_IPS(This)->client_site);
}
static ULONG STDMETHODCALLTYPE IPS_Release(IOleInPlaceSite *This) {
    return CS_Release(&HOST_FROM_IPS(This)->client_site);
}
static HRESULT STDMETHODCALLTYPE IPS_GetWindow(IOleInPlaceSite *This, HWND *phwnd) {
    *phwnd = HOST_FROM_IPS(This)->hwnd;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE IPS_ContextSensitiveHelp(IOleInPlaceSite *This, BOOL enter) {
    (void)This; (void)enter;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE IPS_CanInPlaceActivate(IOleInPlaceSite *This) {
    (void)This;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE IPS_OnInPlaceActivate(IOleInPlaceSite *This) {
    (void)This;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE IPS_OnUIActivate(IOleInPlaceSite *This) {
    (void)This;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE IPS_GetWindowContext(
    IOleInPlaceSite *This,
    IOleInPlaceFrame **ppFrame,
    IOleInPlaceUIWindow **ppDoc,
    LPRECT lprcPosRect,
    LPRECT lprcClipRect,
    LPOLEINPLACEFRAMEINFO lpFrameInfo
) {
    AppHost *h = HOST_FROM_IPS(This);
    *ppFrame = &h->inplace_frame;
    CS_AddRef(&h->client_site);
    *ppDoc = NULL;
    GetClientRect(h->hwnd, lprcPosRect);
    GetClientRect(h->hwnd, lprcClipRect);
    lpFrameInfo->cb = sizeof(OLEINPLACEFRAMEINFO);
    lpFrameInfo->fMDIApp = FALSE;
    lpFrameInfo->hwndFrame = h->hwnd;
    lpFrameInfo->haccel = NULL;
    lpFrameInfo->cAccelEntries = 0;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE IPS_Scroll(IOleInPlaceSite *This, SIZE ext) { (void)This; (void)ext; return S_OK; }
static HRESULT STDMETHODCALLTYPE IPS_OnUIDeactivate(IOleInPlaceSite *This, BOOL undo) { (void)This; (void)undo; return S_OK; }
static HRESULT STDMETHODCALLTYPE IPS_OnInPlaceDeactivate(IOleInPlaceSite *This) { (void)This; return S_OK; }
static HRESULT STDMETHODCALLTYPE IPS_DiscardUndoState(IOleInPlaceSite *This) { (void)This; return S_OK; }
static HRESULT STDMETHODCALLTYPE IPS_DeactivateAndUndo(IOleInPlaceSite *This) { (void)This; return S_OK; }
static HRESULT STDMETHODCALLTYPE IPS_OnPosRectChange(IOleInPlaceSite *This, LPCRECT rc) {
    AppHost *h = HOST_FROM_IPS(This);
    if (h->inplace_obj && rc) {
        h->inplace_obj->lpVtbl->SetObjectRects(h->inplace_obj, rc, rc);
    }
    return S_OK;
}

static IOleInPlaceSiteVtbl g_ips_vtbl = {
    IPS_QueryInterface,
    IPS_AddRef,
    IPS_Release,
    IPS_GetWindow,
    IPS_ContextSensitiveHelp,
    IPS_CanInPlaceActivate,
    IPS_OnInPlaceActivate,
    IPS_OnUIActivate,
    IPS_GetWindowContext,
    IPS_Scroll,
    IPS_OnUIDeactivate,
    IPS_OnInPlaceDeactivate,
    IPS_DiscardUndoState,
    IPS_DeactivateAndUndo,
    IPS_OnPosRectChange
};

/* --- IOleInPlaceFrame --- */
static HRESULT STDMETHODCALLTYPE IPF_QueryInterface(IOleInPlaceFrame *This, REFIID riid, void **ppv) {
    return CS_QueryInterface(&HOST_FROM_IPF(This)->client_site, riid, ppv);
}
static ULONG STDMETHODCALLTYPE IPF_AddRef(IOleInPlaceFrame *This) {
    return CS_AddRef(&HOST_FROM_IPF(This)->client_site);
}
static ULONG STDMETHODCALLTYPE IPF_Release(IOleInPlaceFrame *This) {
    return CS_Release(&HOST_FROM_IPF(This)->client_site);
}
static HRESULT STDMETHODCALLTYPE IPF_GetWindow(IOleInPlaceFrame *This, HWND *phwnd) {
    *phwnd = HOST_FROM_IPF(This)->hwnd;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE IPF_ContextSensitiveHelp(IOleInPlaceFrame *This, BOOL enter) { (void)This; (void)enter; return S_OK; }
static HRESULT STDMETHODCALLTYPE IPF_GetBorder(IOleInPlaceFrame *This, LPRECT r) { (void)This; (void)r; return INPLACE_E_NOTOOLSPACE; }
static HRESULT STDMETHODCALLTYPE IPF_RequestBorderSpace(IOleInPlaceFrame *This, LPCBORDERWIDTHS w) { (void)This; (void)w; return INPLACE_E_NOTOOLSPACE; }
static HRESULT STDMETHODCALLTYPE IPF_SetBorderSpace(IOleInPlaceFrame *This, LPCBORDERWIDTHS w) { (void)This; (void)w; return S_OK; }
static HRESULT STDMETHODCALLTYPE IPF_SetActiveObject(IOleInPlaceFrame *This, IOleInPlaceActiveObject *o, LPCOLESTR n) { (void)This; (void)o; (void)n; return S_OK; }
static HRESULT STDMETHODCALLTYPE IPF_InsertMenus(IOleInPlaceFrame *This, HMENU m, LPOLEMENUGROUPWIDTHS w) { (void)This; (void)m; (void)w; return E_NOTIMPL; }
static HRESULT STDMETHODCALLTYPE IPF_SetMenu(IOleInPlaceFrame *This, HMENU m, HOLEMENU h, HWND w) { (void)This; (void)m; (void)h; (void)w; return S_OK; }
static HRESULT STDMETHODCALLTYPE IPF_RemoveMenus(IOleInPlaceFrame *This, HMENU m) { (void)This; (void)m; return E_NOTIMPL; }
static HRESULT STDMETHODCALLTYPE IPF_SetStatusText(IOleInPlaceFrame *This, LPCOLESTR t) { (void)This; (void)t; return S_OK; }
static HRESULT STDMETHODCALLTYPE IPF_EnableModeless(IOleInPlaceFrame *This, BOOL e) { (void)This; (void)e; return S_OK; }
static HRESULT STDMETHODCALLTYPE IPF_TranslateAccelerator(IOleInPlaceFrame *This, LPMSG m, WORD id) { (void)This; (void)m; (void)id; return S_FALSE; }

static IOleInPlaceFrameVtbl g_ipf_vtbl = {
    IPF_QueryInterface,
    IPF_AddRef,
    IPF_Release,
    IPF_GetWindow,
    IPF_ContextSensitiveHelp,
    IPF_GetBorder,
    IPF_RequestBorderSpace,
    IPF_SetBorderSpace,
    IPF_SetActiveObject,
    IPF_InsertMenus,
    IPF_SetMenu,
    IPF_RemoveMenus,
    IPF_SetStatusText,
    IPF_EnableModeless,
    IPF_TranslateAccelerator
};

static void resize_browser(AppHost *h) {
    RECT rc;
    GetClientRect(h->hwnd, &rc);
    if (h->inplace_obj) {
        h->inplace_obj->lpVtbl->SetObjectRects(h->inplace_obj, &rc, &rc);
    }
    if (h->web) {
        h->web->lpVtbl->put_Left(h->web, 0);
        h->web->lpVtbl->put_Top(h->web, 0);
        h->web->lpVtbl->put_Width(h->web, rc.right - rc.left);
        h->web->lpVtbl->put_Height(h->web, rc.bottom - rc.top);
    }
}

static LRESULT CALLBACK host_wnd_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    switch (msg) {
    case WM_SIZE:
        resize_browser(&g_host);
        return 0;
    case WM_DESTROY:
        if (g_host.inplace_obj) {
            g_host.inplace_obj->lpVtbl->InPlaceDeactivate(g_host.inplace_obj);
            g_host.inplace_obj->lpVtbl->Release(g_host.inplace_obj);
            g_host.inplace_obj = NULL;
        }
        if (g_host.ole_obj) {
            g_host.ole_obj->lpVtbl->Close(g_host.ole_obj, OLECLOSE_NOSAVE);
            g_host.ole_obj->lpVtbl->Release(g_host.ole_obj);
            g_host.ole_obj = NULL;
        }
        if (g_host.web) {
            g_host.web->lpVtbl->Release(g_host.web);
            g_host.web = NULL;
        }
        PostQuitMessage(0);
        return 0;
    default:
        return DefWindowProcW(hwnd, msg, wp, lp);
    }
}

static void build_default_title(const WCHAR *exe_path, WCHAR *out_title, size_t cap) {
    WCHAR tmp[MAX_PATH];
    wcsncpy(tmp, exe_path, MAX_PATH - 1);
    tmp[MAX_PATH - 1] = L'\0';
    WCHAR *slash = wcsrchr(tmp, L'\\');
    const WCHAR *base = slash ? slash + 1 : tmp;
    wcsncpy(out_title, base, cap - 1);
    out_title[cap - 1] = L'\0';
    WCHAR *dot = wcsrchr(out_title, L'.');
    if (dot) *dot = L'\0';
    if (out_title[0] >= L'a' && out_title[0] <= L'z') {
        out_title[0] = (WCHAR)(out_title[0] - 32);
    }
}

static void build_file_url(const WCHAR *path, WCHAR *url, size_t cap) {
    if (wcsncmp(path, L"http://", 7) == 0 ||
        wcsncmp(path, L"https://", 8) == 0 ||
        wcsncmp(path, L"file://", 7) == 0 ||
        wcsncmp(path, L"about:", 6) == 0) {
        wcsncpy(url, path, cap - 1);
        url[cap - 1] = L'\0';
        return;
    }
    wcscpy(url, L"file:///");
    size_t j = wcslen(url);
    for (size_t i = 0; path[i] && j + 1 < cap; i++) {
        WCHAR c = path[i];
        if (c == L'\\') c = L'/';
        url[j++] = c;
    }
    url[j] = L'\0';
}

static HRESULT create_and_navigate(AppHost *h, const WCHAR *target_url) {
    HRESULT hr = OleCreate(
        &CLSID_WebBrowser,
        &IID_IOleObject,
        OLERENDER_DRAW,
        NULL,
        &h->client_site,
        NULL,
        (void **)&h->ole_obj
    );
    if (FAILED(hr) || !h->ole_obj) {
        return hr;
    }

    h->ole_obj->lpVtbl->SetClientSite(h->ole_obj, &h->client_site);
    OleSetContainedObject((IUnknown *)h->ole_obj, TRUE);

    RECT rc;
    GetClientRect(h->hwnd, &rc);
    hr = h->ole_obj->lpVtbl->DoVerb(
        h->ole_obj,
        OLEIVERB_INPLACEACTIVATE,
        NULL,
        &h->client_site,
        0,
        h->hwnd,
        &rc
    );
    if (FAILED(hr)) {
        return hr;
    }

    h->ole_obj->lpVtbl->QueryInterface(h->ole_obj, &IID_IOleInPlaceObject, (void **)&h->inplace_obj);
    hr = h->ole_obj->lpVtbl->QueryInterface(h->ole_obj, &IID_IWebBrowser2, (void **)&h->web);
    if (FAILED(hr) || !h->web) {
        return hr;
    }

    h->web->lpVtbl->put_Silent(h->web, VARIANT_TRUE);
    h->web->lpVtbl->put_AddressBar(h->web, VARIANT_FALSE);
    h->web->lpVtbl->put_MenuBar(h->web, VARIANT_FALSE);
    h->web->lpVtbl->put_StatusBar(h->web, VARIANT_FALSE);
    h->web->lpVtbl->put_ToolBar(h->web, 0);
    resize_browser(h);

    BSTR bstr_url = SysAllocString(target_url);
    VARIANT v_empty;
    VariantInit(&v_empty);
    hr = h->web->lpVtbl->Navigate(h->web, bstr_url, &v_empty, &v_empty, &v_empty, &v_empty);
    SysFreeString(bstr_url);
    return hr;
}

int WINAPI WinMain(HINSTANCE hInst, HINSTANCE hPrev, LPSTR lpCmdLine, int nCmdShow) {
    (void)hPrev;
    (void)lpCmdLine;

    ZeroMemory(&g_host, sizeof(g_host));
    g_host.client_site.lpVtbl = &g_cs_vtbl;
    g_host.inplace_site.lpVtbl = &g_ips_vtbl;
    g_host.inplace_frame.lpVtbl = &g_ipf_vtbl;
    g_host.ref_count = 1;

    WCHAR exe_path[MAX_PATH];
    GetModuleFileNameW(NULL, exe_path, MAX_PATH);

    WCHAR app_dir[MAX_PATH];
    wcsncpy(app_dir, exe_path, MAX_PATH - 1);
    app_dir[MAX_PATH - 1] = L'\0';
    WCHAR *last_slash = wcsrchr(app_dir, L'\\');
    if (last_slash) *last_slash = L'\0';

    WCHAR target_path[MAX_PATH * 2];
    swprintf(target_path, MAX_PATH * 2, L"%s\\index.html", app_dir);

    WCHAR title[256];
    build_default_title(exe_path, title, 256);

    /* Read optional title.txt next to exe */
    WCHAR title_file[MAX_PATH];
    swprintf(title_file, MAX_PATH, L"%s\\title.txt", app_dir);
    HANDLE ht = CreateFileW(title_file, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
    if (ht != INVALID_HANDLE_VALUE) {
        char buf[256];
        DWORD read = 0;
        if (ReadFile(ht, buf, sizeof(buf) - 1, &read, NULL) && read > 0) {
            buf[read] = '\0';
            while (read > 0 && (buf[read - 1] == '\r' || buf[read - 1] == '\n' || buf[read - 1] == ' ')) {
                buf[--read] = '\0';
            }
            if (read > 0) {
                MultiByteToWideChar(CP_UTF8, 0, buf, -1, title, 256);
            }
        }
        CloseHandle(ht);
    }

    int argc = 0;
    LPWSTR *argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    if (argv) {
        if (argc >= 2 && argv[1][0] != L'\0') {
            wcsncpy(target_path, argv[1], MAX_PATH * 2 - 1);
            target_path[MAX_PATH * 2 - 1] = L'\0';
        }
        if (argc >= 3 && argv[2][0] != L'\0') {
            wcsncpy(title, argv[2], 255);
            title[255] = L'\0';
        }
        LocalFree(argv);
    }

    WCHAR target_url[MAX_PATH * 2 + 16];
    build_file_url(target_path, target_url, MAX_PATH * 2 + 16);

    if (FAILED(OleInitialize(NULL))) {
        MessageBoxW(NULL, L"Failed to initialize OLE/COM.", title, MB_ICONERROR);
        return 1;
    }

    WNDCLASSEXW wc;
    ZeroMemory(&wc, sizeof(wc));
    wc.cbSize = sizeof(wc);
    wc.lpfnWndProc = host_wnd_proc;
    wc.hInstance = hInst;
    wc.hCursor = LoadCursorW(NULL, (LPCWSTR)IDC_ARROW);
    wc.hbrBackground = (HBRUSH)(COLOR_WINDOW + 1);
    wc.lpszClassName = WND_CLASS_NAME;
    RegisterClassExW(&wc);

    g_host.hwnd = CreateWindowExW(
        0,
        WND_CLASS_NAME,
        title,
        WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
        CW_USEDEFAULT, CW_USEDEFAULT,
        720, 500,
        NULL, NULL, hInst, NULL
    );
    if (!g_host.hwnd) {
        OleUninitialize();
        return 2;
    }

    ShowWindow(g_host.hwnd, nCmdShow ? nCmdShow : SW_SHOWNORMAL);
    UpdateWindow(g_host.hwnd);

    HRESULT hr = create_and_navigate(&g_host, target_url);
    if (FAILED(hr)) {
        WCHAR msg[256];
        swprintf(msg, 256, L"MSHTML WebBrowser initialization failed (0x%08lX).", (unsigned long)hr);
        MessageBoxW(g_host.hwnd, msg, title, MB_ICONERROR);
        DestroyWindow(g_host.hwnd);
        OleUninitialize();
        return 3;
    }

    MSG msg;
    while (GetMessageW(&msg, NULL, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }

    OleUninitialize();
    return 0;
}
