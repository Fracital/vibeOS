# Roblox Studio viewport rendering pipeline

This document specifies the exact native viewport rendering pipeline of the staged `RobloxStudioBeta.exe` binary (94,935,168 bytes, PE32 i386, `ImageBase = 0x00400000`, compiled 2023-05-30). Every function address, vtable slot, IAT slot, FFlag global, and constant is derived directly from Hex-Rays decompilation and disassembly of the binary.

## 1. Backend selection and fallback order (`GraphicsMode = 9`)

### `CRenderSettings::GraphicsMode` enum table

The reflection enum table in `.rdata` (`0x03f47868`..`0x03f47898`, 8-byte `{uint32_t value, const char* name}` entries) maps token numbers stored in `GlobalSettings_13.xml` to mode names:

| Token value | Table VA | Name string VA | Name | Meaning in `RobloxViewStudio::createView` (`0x00bf6660`) |
|---:|---:|---:|---|---|
| `1` | `0x03f47868` | `0x03f0073c` | `Automatic` | Default switch arm (`0x00bf67f9`): tries `Direct3D11 (2)`, then `OpenGL (4)` if `GraphicsGLDisableOnWindows` (`0x0584f560`) is `0`. |
| `2` | `0x03f47870` | `0x03f47898` | `Direct3D11` | Explicit D3D11 only (`0x00bf67d8`), no fallback. |
| `4` | `0x03f47878` | `0x03f478a4` | `OpenGL` | Explicit OpenGL only (`0x00bf67d8`); rewritten to `1` (`Automatic`) at `0x00bf67bb`..`0x00bf67c6` if `GraphicsGLDisableOnWindows` (`0x0584f560`) is non-zero. |
| `5` | `0x03f47880` | `0x03f47818` | `Metal` | Falls into default switch arm (`0x00bf67f9`) on Win32 (tries D3D11, then OpenGL). |
| `6` | `0x03f47888` | `0x03f478ac` | `Vulkan` | Explicit Vulkan only (`0x00bf67d8`), no fallback. |
| `9` | `0x03f47890` | `0x03f478b4` | `NoGraphics` | Jumps directly to `0x00bf6856` without pushing any backend to `modes[]`. If no force-override FFlag is set, `modes[]` is empty, `ViewBase::CreateView` is never called, and `createView` returns `nullptr` without throwing (`0x00bf69f5`..`0x00bf6a09`). |

Staged `GlobalSettings_13.xml` (378 bytes) contains `<token name="GraphicsMode">9</token>`, which is `NoGraphics` (`0x03f47890`), not OpenGL. For a visible 3D viewport, the replica or launcher must supply `GraphicsMode = 1` (`Automatic`), `2` (`Direct3D11`), `4` (`OpenGL`), or `6` (`Vulkan`), or set one of the `DebugGraphicsPrefer*` FFlags below.

### FFlag overrides and `GraphicsMode -> Device::API` translation

Before inspecting `CRenderSettings::graphicsMode`, `RobloxViewStudio::createView` (`0x00bf6660`) prepends any enabled `DebugGraphicsPrefer*` FFlag into `modes[]`. When a candidate `mode` is passed to `ViewBase::CreateView` (`0x024bae90`, registered at `0x010467b0` -> `0x01046740` -> `0x01044ab0`), `sub_1044AB0` translates `GraphicsMode` to `RBX::Graphics::Device::API` via the 7-entry table at `0x03f93630` and calls `RBX::Graphics::Device::create` (`0x01230810` at `0x01044d97`):

| `0x03f93630` entry | `GraphicsMode` | `Device::API` | `Device::create` (`0x01230810`) behavior |
|---:|---:|---:|---|
| `[0]` | `3` | `2` | `new DeviceD3D11(ctx)` (`0x012266a0`, `0x1E8` bytes) if `DebugReferenceClientEnable` (`0x0584f65c`) == 0 |
| `[1]` | `2` (`Direct3D11`) | `2` | `new DeviceD3D11(ctx)` (`0x012266a0`, `0x1E8` bytes) if `DebugReferenceClientEnable` (`0x0584f65c`) == 0 |
| `[2]` | `4` (`OpenGL`) | `0` | `new DeviceGL(ctx)` (`0x0122acd0`, `0x1F8` bytes) |
| `[3]` | `5` (`Metal`) | `3` | Throws `std::runtime_error("Unsupported API: %d", 3)` (`0x03fc20f8`) |
| `[4]` | `6` (`Vulkan`) | `4` | `new DeviceVulkan(ctx)` (`0x012554f0`, `0x5F8` bytes) |
| `[5]` | `7` | `5` | Throws `std::runtime_error("Unsupported API: %d", 5)` (`0x03fc20f8`) |
| `[6]` | `8` | `6` | Throws `std::runtime_error("Unsupported API: %d", 6)` (`0x03fc20f8`) |

Note that Vulkan (`6`) is never added by `Automatic (1)`. The Windows `Automatic` fallback order is strictly `Direct3D11 (2)` -> `OpenGL (4)`.

### Decompiled-code-derived pseudocode: backend selection (`0x00bf6660`, `0x01044ab0`, `0x01230810`)

```cpp
// RobloxViewStudio::createView (0x00bf6660)
ViewBase* createView(QWidget* viewportWidget) {
    if (byte_5837C48) throw std::runtime_error(tr("Studio.App.RenderScheduler.FailedCreate...")); // 0x00bf667e, 0x00bf6ace
    if (byte_5837C50 || !viewportWidget) return nullptr;                                          // 0x00bf6698..0x00bf66a9

    std::vector<int> modes;
    if (FFlag::DebugGraphicsPreferD3D11  /* 0x0584b9f8, str 0x03f8dd14 */) modes.push_back(2);    // 0x00bf66d7..0x00bf66fb
    if (FFlag::DebugGraphicsPreferOpenGL /* 0x0584ba00, str 0x03f8dd30 */) modes.push_back(4);    // 0x00bf66fe..0x00bf672e
    if (FFlag::DebugGraphicsPreferMetal  /* 0x0584ba08, str 0x03f8dd4c */) modes.push_back(5);    // 0x00bf6731..0x00bf6761
    if (FFlag::DebugGraphicsPreferVulkan /* 0x0584ba10, str 0x03f8dd68 */) modes.push_back(6);    // 0x00bf6764..0x00bf6794

    CRenderSettings* rs = getRenderSettings();                                                    // 0x00bf6797 (sub_BF16B0)
    int mode = dword_5CB8B04;                                                                     // 0x00bf679c (cached mode)
    if (mode == 0) {
        mode = *(int*)((char*)rs + 0x6C);                                                         // 0x00bf67a6 (GraphicsMode)
        dword_5CB8B04 = mode;                                                                     // 0x00bf67a9
    }
    if (FFlag::GraphicsGLDisableOnWindows /* 0x0584f560, str 0x03fc1550 */ && mode == 4) {
        mode = 1; // force Automatic                                                              // 0x00bf67af..0x00bf67c6
    }

    switch (mode) {                                                                               // 0x00bf67c9..0x00bf6856 (jpt_BF67D1)
        case 2: // Direct3D11
        case 4: // OpenGL
        case 6: // Vulkan
            modes.push_back(mode);                                                                // 0x00bf67d8..0x00bf67f7
            break;
        case 9: // NoGraphics
            break;                                                                                // 0x00bf67d1 -> 0x00bf6856
        default: // 1 (Automatic), 3, 5, 7, 8
            modes.push_back(2); // Direct3D11 first                                               // 0x00bf67f9..0x00bf6820
            if (!FFlag::GraphicsGLDisableOnWindows /* 0x0584f560 */) {
                modes.push_back(4); // OpenGL fallback                                            // 0x00bf6823..0x00bf6853
            }
            break;
    }

    DeviceContext ctx;
    initDeviceContext(&ctx);                                                                      // 0x00bf6859 (sub_1224A80)
    ctx.hwnd = (HWND)viewportWidget->winId();                                                     // 0x00bf6861 (Qt5Widgets!QWidget::winId)
    ctx.dpiScale = *(float*)((char*)viewportWidget + 0x98);                                       // 0x00bf687e..0x00bf6886

    ViewBase* view = nullptr;
    bool created = false;
    for (size_t i = 0; !created && i < modes.size(); ++i) {                                       // 0x00bf688b..0x00bf68a5
        try {
            view = ViewBase::CreateView(modes[i], &ctx, renderSettings);                          // 0x00bf6979 (sub_24BAE90 -> sub_1046740 -> sub_1044AB0)
            created = true;                                                                       // 0x00bf698d
        } catch (...) {
            // continues to next candidate in modes[]
        }
    }
    if (!created && modes.size() >= 1) {
        QSettings().setValue("lastGFXMode", -1);                                                  // 0x00bf6b1d..0x00bf6b43
        // throws failure
    }
    if (created && view) {
        QSettings().setValue("lastGFXMode", activeMode);                                          // 0x00bf6a0f..0x00bf6a69
    }
    return view;
}

// RBX::Graphics::Device::create (0x01230810), called from RenderView/ViewBase ctor (0x01044ab0 @ 0x01044d97)
Device* Device::create(int api, DeviceContext* ctx) {
    if (api == 0) return new DeviceGL(ctx);                                                       // 0x0123082e..0x01230852 (sub_122ACD0)
    if (!FFlag::DebugReferenceClientEnable /* 0x0584f65c */ && api == 2)
        return new DeviceD3D11(ctx);                                                              // 0x01230875..0x012308a3 (sub_12266A0)
    if (api == 4) return new DeviceVulkan(ctx);                                                   // 0x012308b6..0x012308db (sub_12554F0)
    throw std::runtime_error(format("Unsupported API: %d", api));                                 // 0x012308ee..0x01230909 (str 0x03fc20f8)
}
```

## 2. Shared `Device` and `DeviceContext` vtable layout

All three backends implement the same 28-slot `RBX::Graphics::Device` vtable and 30-slot `RBX::Graphics::DeviceContext` vtable:

| `Device` slot | Offset | Role | `DeviceD3D11` (`0x03fc0e34`) | `DeviceGL` (`0x03fc1764`) | `DeviceVulkan` (`0x03fcaa88`) |
|---:|---:|---|---:|---:|---:|
| `[0]` | `+0x00` | Destructor | `0x01227b40` | `0x0122beb0` | `0x01257690` |
| `[1]` | `+0x04` | `defineWindow(hwnd)` | `0x01227ce0` | `0x0122bf50` | `0x01257c60` |
| `[2]` | `+0x08` | `destroyWindow(hwnd)` | `0x0122a190` | `0x0122ed50` | `0x0125e9b0` |
| `[3]` | `+0x0c` | `getWindowFramebuffer(hwnd)` | `0x01229be0` | `0x0122e8e0` | `0x0125d420` |
| `[4]` | `+0x10` | `validate()` (resize / device lost) | `0x0122a730` | `0x0122ef20` | `0x012601e0` |
| `[5]` | `+0x14` | `beginFrame()` | `0x01227e70` | `0x0122c3f0` | `0x012581c0` |
| `[6]` | `+0x18` | `endFrame()` (present) | `0x01229410` | `0x0122dd70` | `0x0125aff0` |
| `[10]` | `+0x28` | `setVREnabled(bool)` | `0x0122a450` | `0x0122ee70` | `0x0125fe40` |
| `[13]` | `+0x34` | `getShadingLanguage()` | `0x01229d80` | `0x0122e920` | `0x0125d5e0` |

## 3. Direct3D 11 backend (`DeviceD3D11`)

Key addresses:
- Constructor: `0x012266a0` (vtable `0x03fc0e34`)
- DLL loader + `IDXGIFactory` + `D3D11CreateDevice`: `0x01231480`
- Swapchain creation (`IDXGIFactory::CreateSwapChain`): `0x01231a30`
- Main framebuffer creation (`IDXGISwapChain::GetBuffer` + `FramebufferD3D11`): `0x01229010`, `FramebufferD3D11` ctor `0x01237e60` (vtable `0x03fc2e50`)
- Secondary window creation (`defineWindow`): `0x01227ce0`
- Per-frame begin (`beginFrame`): `0x01227e70`
- Render pass bind / resolve (`DeviceContextD3D11`, vtable `0x03fc23b8`): `beginRenderPass` `0x01232490` (slot 5), `endRenderPass` `0x01233290` (slot 6)
- Resize + device-lost check (`validate`): `0x0122a730` -> `resizeWindow` `0x0122a330` -> `resizeSwapChain` (`IDXGISwapChain::ResizeBuffers`) `0x01231c70`
- Per-frame end + present (`endFrame`): `0x01229410` -> `presentSwapChain` (`IDXGISwapChain::Present(0, 0)`) `0x01231bf0`

### Decompiled-code-derived pseudocode: Direct3D 11

```cpp
// 1. Device creation: DeviceD3D11::initDevice (0x01231480), called from DeviceD3D11::DeviceD3D11 (0x012266a0 @ 0x012268c6)
void DeviceD3D11::initDevice() {
    HMODULE d3d11 = LoadLibraryA("d3d11.dll");                                                    // 0x0123149c (str 0x03fc22d8)
    auto pD3D11CreateDevice = (PFN_D3D11_CREATE_DEVICE)GetProcAddress(d3d11, "D3D11CreateDevice");// 0x012314b9 (str 0x03fc22c4)
    if (!d3d11 || !pD3D11CreateDevice) throw std::runtime_error("Unable to load d3d11.dll");      // 0x01231725 (str 0x03fc22e4)

    HMODULE dxgi = LoadLibraryA("dxgi.dll");                                                      // 0x012314c4 (str 0x03fc2238)
    // Tries CreateDXGIFactory1 (IID at 0x03fc2204), falls back to CreateDXGIFactory (IID at 0x03fc2214) -> this->dxgiFactory (+0xF8)
    if (!this->dxgiFactory) throw std::runtime_error("Unable to create DXGI factory");            // 0x01231756 (str 0x03fc2300)

    // Enumerate adapters via IDXGIFactory::EnumAdapters (vtable+0x1C @ 0x012315bb, 0x0123163b)
    // Prefers VR HMD LUID or VendorId 0x1002 (AMD) / 0x10DE (NVIDIA) (0x0123160f..0x01231620), else adapter 0 (0x01231649)
    UINT flags = 0;
    if (FFlag::DebugGraphics /* 0x0584f47c */) flags |= 0x2; // D3D11_CREATE_DEVICE_DEBUG         // 0x01231665
    if (FFlag::DebugGraphicsD3D11DisableDriverThreading /* 0x0584f688 */) flags |= 0x8;           // 0x0123166f..0x01231678

    // Feature levels loaded from xmmword_3FC2370: { 0xB100 (11_1), 0xB000 (11_0), 0xA100 (10_1), 0xA000 (10_0) }
    D3D_FEATURE_LEVEL levels[4] = { 0xB100, 0xB000, 0xA100, 0xA000 };                             // 0x01231682
    if (FFlag::DebugGraphicsPreferD3D11FL10 /* 0x0584f698 */) {
        levels[0] = levels[1] = levels[2] = 0xA000; // force FL 10_0                              // 0x0123168f..0x0123169d
    }
    HRESULT hr = pD3D11CreateDevice(adapter, D3D_DRIVER_TYPE_UNKNOWN /*0*/, nullptr, flags,
        levels, 4, D3D11_SDK_VERSION /*7*/, &this->d3dDevice /*+0xFC*/, nullptr, &this->d3dContext /*+0x100*/); // 0x012316c2
    if (hr == E_INVALIDARG /*0x80070057*/) {
        // Retry without FL 11_1 (3 levels: 11_0, 10_1, 10_0)
        hr = pD3D11CreateDevice(adapter, D3D_DRIVER_TYPE_UNKNOWN, nullptr, flags,
            &levels[1], 3, D3D11_SDK_VERSION, &this->d3dDevice, nullptr, &this->d3dContext);      // 0x012316ea
    }
    // Back in DeviceD3D11::DeviceD3D11 (0x012266a0):
    // 0x012268d0: this->swapChain (+0x64) = createSwapChain(ctx->hwnd /*+0x60*/);
    // 0x01226bf0: this->mainFramebuffer (+0x68) = createMainFramebuffer(this->swapChain, w, h);
    // 0x01226c72..0x01226cef: creates 2 sets of GPU timestamp/disjoint queries + 1 event sync query (+0x150) via ID3D11Device::CreateQuery (vtable+0x60)
}

// 2. Swapchain creation: DeviceD3D11::createSwapChain (0x01231a30)
IDXGISwapChain* DeviceD3D11::createSwapChain(HWND hwnd) {
    RECT rc = {};
    GetClientRect(hwnd, &rc);                                                                     // 0x01231a4a (USER32 IAT 0x03511f10)
    DXGI_SWAP_CHAIN_DESC desc = {};
    desc.BufferDesc.Width  = std::max(1, rc.right - rc.left);
    desc.BufferDesc.Height = std::max(1, rc.bottom - rc.top);
    desc.BufferDesc.Format = DXGI_FORMAT_R8G8B8A8_UNORM; // 28                                    // 0x01231ad5 arg4
    desc.SampleDesc.Count  = 1;
    desc.SampleDesc.Quality = 0;
    desc.BufferUsage       = DXGI_USAGE_RENDER_TARGET_OUTPUT; // 32 (0x20)                        // 0x01231ad5 arg9
    desc.BufferCount       = 1;                                                                   // 0x01231ad5 arg10
    desc.OutputWindow      = hwnd;                                                                // 0x01231ad5 arg11
    desc.Windowed          = TRUE; // 1                                                           // 0x01231ad5 arg12
    desc.SwapEffect        = DXGI_SWAP_EFFECT_DISCARD; // 0                                       // 0x01231ad5 arg13
    desc.Flags             = 0;                                                                   // 0x01231ad5 arg14
    IDXGISwapChain* sc = nullptr;
    if (FAILED(this->dxgiFactory->CreateSwapChain(this->d3dDevice, &desc, &sc)))                  // 0x01231ad5 (vtable+0x28 = slot 10)
        throw std::runtime_error(...);
    if (FFlag::HandleAltEnterFullscreenManually /* 0x0584f690, str 0x03fc21c0 */)
        this->dxgiFactory->MakeWindowAssociation(hwnd, DXGI_MWA_NO_ALT_ENTER);                    // 0x01231af6 (vtable+0x20 = slot 8)
    return sc;
}

// 3. Render target setup: DeviceD3D11::createMainFramebuffer (0x01229010) + FramebufferD3D11 (0x01237e60)
// Offscreen MSAA MainColor, GBuffer, and DepthStencil are created per-resize in SceneManager::resize (0x010e6140, log 0x03f9c35c).
FramebufferD3D11* DeviceD3D11::createMainFramebuffer(IDXGISwapChain* sc, uint32_t w, uint32_t h) {
    ID3D11Texture2D* backBuffer = nullptr;
    sc->GetBuffer(0, IID_ID3D11Texture2D, (void**)&backBuffer);                                   // 0x0122906c (vtable+0x24 = slot 9)
    auto tex = std::make_shared<TextureD3D11>(this, backBuffer, w, h);                            // 0x012290a6 (sub_1236150)
    // Wraps backBuffer as single color attachment (no depth on swapchain FBO); SceneManager::resize (0x010e6140)
    // creates the offscreen MSAA MainColor / GBuffer / DepthStencil FramebufferD3D11 targets.
    return new FramebufferD3D11(this, { Renderbuffer(tex) }, Renderbuffer(nullptr));              // 0x012292c3 (sub_1237E60)
}

// 4. Per-frame begin and render pass bind: DeviceD3D11::beginFrame (0x01227e70) + DeviceContextD3D11 (0x01232490, 0x01233290)
DeviceContext* DeviceD3D11::beginFrame() {
    auto [w, h] = getWindowSize(this->hwnd /*+0x60*/);                                            // 0x01227e80 (sub_1231BA0)
    if (!this->mainFramebuffer /*+0x68*/ || this->deviceLost /*+0x1E5*/
        || w != this->mainFramebuffer->width /*+0x2C*/ || h != this->mainFramebuffer->height /*+0x30*/)
        return nullptr;                                                                           // 0x01227e85..0x01227eaf -> 0x01227f8f
    // Begin GPU timestamp/disjoint queries on d3dContext (+0x100): Begin (vtable+0x6C @ 0x01227ee8), End (vtable+0x70 @ 0x01227efb)
    return this->immediateContext;                                                                // 0x01227f84 (+0x10C)
}

void DeviceContextD3D11::beginRenderPass(FramebufferD3D11* fb, ...) {                             // 0x01232490 (vtable 0x03fc23b8 slot 5)
    ID3D11RenderTargetView* rtvs[8] = {};
    for (size_t i = 0; i < fb->colorCount; ++i) rtvs[i] = getRTV(fb->colors[i]);                  // 0x01232517 (sub_1237490)
    ID3D11DepthStencilView* dsv = fb->depth ? getDSV(fb->depth) : nullptr;                        // 0x0123254f (sub_1237490)
    this->d3dContext->OMSetRenderTargets(fb->colorCount, rtvs, dsv);                              // 0x01232579 (vtable+0x84 = slot 33)
    D3D11_VIEWPORT vp = { 0.0f, 0.0f, (float)fb->width /*+0x2C*/, (float)fb->height /*+0x30*/, 0.0f, 1.0f }; // 0x0123258b..0x012325af
    this->d3dContext->RSSetViewports(1, &vp);
}

void DeviceContextD3D11::endRenderPass() {                                                        // 0x01233290 (vtable 0x03fc23b8 slot 6)
    // If MSAA resolve mask (+0x368) != 0, calls d3dContext->ResolveSubresource (vtable+0xE4 @ 0x01233354 color, 0x012333d3 depth)
    this->d3dContext->OMSetRenderTargets(0, nullptr, nullptr);                                    // 0x012333fe (vtable+0x84)
    // Unbinds PS/VS shader resources (vtable+0x20 @ 0x01233434/0x0123344d, vtable+0x64 @ 0x01233439)
}

// 5. Resize path: DeviceD3D11::validate (0x0122a730) -> resizeWindow (0x0122a330) -> resizeSwapChain (0x01231c70)
bool DeviceD3D11::validate() {
    HRESULT reason = this->d3dDevice->GetDeviceRemovedReason();                                   // 0x0122a759 (vtable+0x9C = slot 39)
    if (FAILED(reason) && reason != E_NOTIMPL /*0x80004001*/) {
        this->deviceLost = true;                                                                  // 0x0122a782 (+0x1E5)
        // Logs "[FLog::Graphics] D3D11 FATAL ERROR: Device removed with reason 0x%x (%s: %s)" (0x03fc1130) and throws
    }
    auto [w, h] = getWindowSize(this->hwnd /*+0x60*/);                                            // 0x0122a912 (sub_1231BA0)
    if (w <= 1 && h <= 1) {
        this->mainFramebuffer.reset();                                                            // 0x0122a92a (unk_BF4510)
        return false;                                                                             // 0x0122a931
    }
    resizeWindow(&this->mainWindow /*+0x60*/, w, h);                                              // 0x0122a947 (sub_122A330)
    for (auto& win : this->extraWindows /*+0x70..+0x74, stride 16*/) {
        auto [ew, eh] = getWindowSize(win.hwnd);                                                  // 0x0122a95e
        if (ew > 1 || eh > 1) resizeWindow(&win, ew, eh);                                         // 0x0122a978 (sub_122A330)
    }
    return true;                                                                                  // 0x0122a987
}

void DeviceD3D11::resizeWindow(WindowData* win, uint32_t w, uint32_t h) {                         // 0x0122a330
    if (!win->framebuffer || w != win->framebuffer->width || h != win->framebuffer->height) {     // 0x0122a350..0x0122a365
        win->framebuffer.reset(); // MUST release all RTV/backbuffer refs before ResizeBuffers    // 0x0122a36d..0x0122a3a1
        resizeSwapChain(win->swapChain);                                                          // 0x0122a3ad (sub_1231C70)
        win->framebuffer = createMainFramebuffer(win->swapChain, w, h);                           // 0x0122a3c2 (sub_1229010)
    }
}

void DeviceD3D11::resizeSwapChain(IDXGISwapChain* sc) {                                           // 0x01231c70
    // Preserves BufferCount (1) and Format (DXGI_FORMAT_R8G8B8A8_UNORM = 28), takes client rect size
    HRESULT hr = sc->ResizeBuffers(0, 0, 0, DXGI_FORMAT_UNKNOWN /*0*/, 0);                        // 0x01231cb1 (vtable+0x34 = slot 13)
    if (FAILED(hr)) throw std::runtime_error(format("Unable to resize DXGI swapchain: %x", hr));  // 0x01231ce9 (str 0x03fc2340)
}

// 6. Present path: DeviceD3D11::endFrame (0x01229410) -> presentSwapChain (0x01231bf0)
void DeviceD3D11::endFrame() {
    // End GPU timestamp queries (0x01229461, 0x01229474) and spin-wait on previous frame event query via GetData (vtable+0x74 @ 0x01229511/0x0122960f)
    // Increment 64-bit frame counter (+0x140..+0x144) and issue new event query End (vtable+0x70 @ 0x012296f2)
    presentSwapChain(this->swapChain /*+0x64*/, this->hwnd /*+0x60*/);                            // 0x0122972f (sub_1231BF0)
    for (auto& win : this->extraWindows /*+0x70..+0x74, stride 16*/)
        presentSwapChain(win.swapChain, win.hwnd);                                                // 0x01229747 (sub_1231BF0)
}

HRESULT DeviceD3D11::presentSwapChain(IDXGISwapChain* sc, HWND hwnd) {                            // 0x01231bf0
    return sc->Present(0 /*SyncInterval = 0, no vsync*/, 0 /*Flags = 0*/);                        // 0x01231bfd (vtable+0x20 = slot 8)
}
```

## 4. OpenGL backend (`DeviceGL` and `ContextGLWin32`)

Key addresses:
- `DeviceGL` constructor: `0x0122acd0` (vtable `0x03fc1764`)
- `ContextGLWin32` constructor: `0x0123f8f0` (vtable `0x03fc3a24`)
- WGL extension loader: `0x01242430` (resolves `wglGetExtensionsStringARB`, `wglCreateContextAttribsARB` -> `dword_5BBCB20`, `wglSwapIntervalEXT` (`0x03fc5c04`) -> `dword_5BBCB9C`)
- `ContextGLWin32::makeCurrent`: `0x0123fd00` (vtable `0x03fc3a24` slot 1)
- `ContextGLWin32::swapBuffers`: `0x0123fd30` (vtable `0x03fc3a24` slot 2 -> `GDI32!SwapBuffers` IAT `0x0350d0ec`)
- `ContextGLWin32::updateMainFramebuffer`: `0x0123fd40` (vtable `0x03fc3a24` slot 5 -> `USER32!GetClientRect` IAT `0x03511f10`)
- `FramebufferGL::updateDimensions`: `0x0123f8d0`
- `DeviceGL::beginFrame`: `0x0122c3f0` (slot 5)
- `DeviceGL::endFrame`: `0x0122dd70` (slot 6)
- `DeviceGL::validate`: `0x0122ef20` (slot 4)

### Decompiled-code-derived pseudocode: OpenGL

```cpp
// 1. Context creation: ContextGLWin32::ContextGLWin32 (0x0123f8f0), called from DeviceGL::DeviceGL (0x0122acd0 @ 0x0122ae95 via sub_123FCA0)
ContextGLWin32::ContextGLWin32(HWND hwnd, ContextGLWin32* sharedContext) {
    this->hwnd = hwnd;                                                                            // 0x0123f92a (+0x08)
    this->hdc  = GetDC(hwnd);                                                                     // 0x0123f92d (USER32 IAT 0x03511f74, +0x0C)
    this->hglrc = nullptr;                                                                        // 0x0123f936 (+0x10)
    this->isShared = false;                                                                       // 0x0123f93d (+0x14)

    PIXELFORMATDESCRIPTOR pfd = {};
    pfd.nSize      = sizeof(PIXELFORMATDESCRIPTOR); // 0x28 (40)                                  // 0x0123f966
    pfd.nVersion   = 1;                                                                           // 0x0123f966
    pfd.dwFlags    = PFD_DRAW_TO_WINDOW | PFD_SUPPORT_OPENGL | PFD_DOUBLEBUFFER; // 0x25          // 0x0123f971
    pfd.iPixelType = PFD_TYPE_RGBA; // 0
    pfd.cColorBits = 32;            // 0x20                                                       // 0x0123f97d
    pfd.cAlphaBits = 8;             // 0x08 (depth/stencil = 0; offscreen FBOs provide depth)     // 0x0123f981

    int fmt = ChoosePixelFormat(this->hdc, &pfd);                                                 // 0x0123f985 (GDI32 IAT 0x0350d0f8)
    if (!fmt) throw std::runtime_error(format("Error choosing pixel format: %x", GetLastError()));// 0x0123fac8 (str 0x03fc3a3c)
    if (!SetPixelFormat(this->hdc, fmt, &pfd))                                                    // 0x0123f99b (GDI32 IAT 0x0350d0f4)
        throw std::runtime_error(format("Error setting pixel format: %x", GetLastError()));       // 0x0123faee (str 0x03fc3a5c)

    if (sharedContext) {
        this->hglrc = sharedContext->hglrc;                                                       // 0x0123f9b0..0x0123f9b3
        this->isShared = true;                                                                    // 0x0123f9b6
        return;
    }

    // Bootstrap legacy WGL context to load WGL extensions
    this->hglrc = wglCreateContext(this->hdc);                                                    // 0x0123f9c6 (OPENGL32 IAT 0x0350d8b0)
    if (!this->hglrc) throw std::runtime_error(...);
    if (!wglMakeCurrent(this->hdc, this->hglrc)) throw std::runtime_error(...);                   // 0x0123f9db (OPENGL32 IAT 0x0350d8bc)
    loadWGLExtensions();                                                                          // 0x0123f9e9 (sub_1242430)

    if (g_hasWGLCreateContextARB /* byte_5BBCCC8 */) {
        wglMakeCurrent(nullptr, nullptr);                                                         // 0x0123f9ff
        wglDeleteContext(this->hglrc);                                                            // 0x0123fa08 (OPENGL32 IAT 0x0350d8b4)
        int attribs[10]; int n = 0;
        if (FFlag::DebugGraphics /* 0x0584f47c */) {
            attribs[n++] = 0x2094; /* WGL_CONTEXT_FLAGS_ARB */
            attribs[n++] = 1;      /* WGL_CONTEXT_DEBUG_BIT_ARB */                                // 0x0123fa18..0x0123fa24
        }
        attribs[n++] = 0x2091; attribs[n++] = 3; // WGL_CONTEXT_MAJOR_VERSION_ARB = 3             // 0x0123fa2b..0x0123fa36
        attribs[n++] = 0x2092; attribs[n++] = 2; // WGL_CONTEXT_MINOR_VERSION_ARB = 2             // 0x0123fa3e..0x0123fa47
        attribs[n++] = 0;      attribs[n++] = 0;                                                  // 0x0123fa4f..0x0123fa5c
        this->hglrc = wglCreateContextAttribsARB(this->hdc, nullptr, attribs);                    // 0x0123fa69 (dword_5BBCB20)
        if (!this->hglrc || !wglMakeCurrent(this->hdc, this->hglrc)) throw std::runtime_error(...);
    }
    loadGLFunctions();                                                                            // 0x0123fa95 (sub_1242360)
    if (wglSwapIntervalEXT /* dword_5BBCB9C */) {
        wglSwapIntervalEXT(0); // VSync disabled (swap interval = 0)                              // 0x0123faa3..0x0123faa5
    }
}

// 2. Render target and resize path: DeviceGL::validate (0x0122ef20) + ContextGLWin32::updateMainFramebuffer (0x0123fd40)
bool DeviceGL::validate() {
    this->mainContext->makeCurrent();                                                             // 0x0122ef4b (vtable+0x04 -> 0x0123fd00)
    auto [w, h] = this->mainContext->updateMainFramebuffer(                                       // 0x0122ef70 (vtable+0x14 -> 0x0123fd40)
        this->mainFramebuffer->width /*+0x2C*/, this->mainFramebuffer->height /*+0x30*/);
    if (FFlag::GraphicsGLWindowsShutdownFix /* 0x0584f578 */ && w <= 1 && h <= 1) {
        this->mainFramebuffer.reset();                                                            // 0x0122ef97 (unk_BF4510)
        return false;                                                                             // 0x0122ef9c
    }
    // OpenGL default FBO (0) tracks Win32 HWND client size automatically; only cached dimensions update here.
    // SceneManager::resize (0x010e6140) subsequently recreates offscreen MSAA/GBuffer/Depth FBOs when width/height change.
    this->mainFramebuffer->updateDimensions(w, h);                                                // 0x0122efb7 (sub_123F8D0: +0x2C = w, +0x30 = h)
    for (auto& win : this->extraWindows /*+0xB0..+0xB4, stride 0x14*/) {
        auto [ew, eh] = win.context->updateMainFramebuffer(win.fb->width, win.fb->height);        // 0x0122efe5
        win.fb->updateDimensions(ew, eh);                                                         // 0x0122efef (sub_123F8D0)
    }
    return true;                                                                                  // 0x0122effe
}

// 3. Per-frame begin: DeviceGL::beginFrame (0x0122c3f0)
DeviceContext* DeviceGL::beginFrame() {
    if (FFlag::GraphicsGLWindowsShutdownFix /* 0x0584f578 */ && !this->mainFramebuffer /*+0xA8*/)
        return nullptr;                                                                           // 0x0122c3fc..0x0122c408
    this->mainContext->makeCurrent();                                                             // 0x0122c411 (0x0123fd00 -> IsWindow + wglMakeCurrent)
    // Begins GL_TIME_ELAPSED (0x88BF) query via glBeginQuery (dword_5BBCE80 @ 0x0122c460)
    this->immediateContext->resetState();                                                         // 0x0122c4b1 (sub_123ADC0)
    return this->immediateContext;                                                                // 0x0122c4b6 (+0x158)
}

// 4. Present path: DeviceGL::endFrame (0x0122dd70) -> ContextGLWin32::swapBuffers (0x0123fd30)
void DeviceGL::endFrame() {
    // Ends GL_TIME_ELAPSED query, waits on GLsync fence (glClientWaitSync / glDeleteSync @ 0x0122de79..0x0122de85),
    // inserts next frame GLsync fence (glFenceSync @ 0x0122e1aa), then swaps every window:
    for (auto& win : this->extraWindows /*+0xB0..+0xB4, stride 0x14*/)
        win.context->swapBuffers();                                                               // 0x0122e21d (vtable+0x08 -> 0x0123fd30)
    this->mainContext->swapBuffers();                                                             // 0x0122e22f (vtable+0x08 -> 0x0123fd30)
}

void ContextGLWin32::swapBuffers() {                                                              // 0x0123fd30
    SwapBuffers(this->hdc /*+0x0C*/);                                                             // 0x0123fd33 (GDI32 IAT 0x0350d0ec)
}
```

## 5. Vulkan backend (`DeviceVulkan`)

Key addresses:
- `DeviceVulkan` constructor: `0x012554f0` (vtable `0x03fcaa88`, checks `DebugGraphicsDisableVulkan` `0x0584f9c4`)
- Loader (`vulkan-1.dll`, `0x03fcca84`): `0x01264360` / `0x01264398` (xref `0x012643a1`)
- Win32 surface + swapchain entry: `0x0125ad30` (`vkCreateWin32SurfaceKHR` via `dword_5BBFE48`, `vkGetPhysicalDeviceSurfaceCapabilitiesKHR` via `dword_5BBFE24`, 2 acquire `VkSemaphore`s via `dword_5BBFB38`)
- Swapchain creation (`vkCreateSwapchainKHR` via `dword_5BBFE38`): `0x0125a030`..`0x0125a720` (call at `0x0125a5ef`, error string `0x03fcb8e8`, log `"[FLog::Graphics] Vulkan: swapchain images %d present mode %d format %d"` `0x03fcba20`)
- Swapchain image acquire (`vkAcquireNextImageKHR` via `dword_5BBFE34`): `0x012579d0` (calls at `0x01257a9a` and retry at `0x01257b2d`)
- Per-frame begin (`beginFrame`): `0x012581c0` (slot 5)
- Per-frame end + present (`endFrame`): `0x0125aff0` (slot 6, `vkQueuePresentKHR` via `dword_5BBFE44` at `0x0125b599`)
- Resize / validation (`validate`): `0x012601e0` (slot 4) -> `validateWindow` `0x012603d0` -> `recreateSwapchain` `0x0125f180`

### Decompiled-code-derived pseudocode: Vulkan

```cpp
// 1. Device and Win32 surface creation: DeviceVulkan::DeviceVulkan (0x012554f0) + initWindow (0x0125ad30)
void DeviceVulkan::initWindow(WindowData* wd, HWND hwnd) {                                        // 0x0125ad30
    wd->hwnd = hwnd;
    VkWin32SurfaceCreateInfoKHR surfInfo = {
        VK_STRUCTURE_TYPE_WIN32_SURFACE_CREATE_INFO_KHR /*1000009000*/, nullptr, 0,
        GetModuleHandleA(nullptr), hwnd                                                           // 0x0125ad4b..0x0125ad6f
    };
    vkCreateWin32SurfaceKHR(this->instance /*+0x60*/, &surfInfo, nullptr, &wd->surface);          // 0x0125ad83 (dword_5BBFE48)
    VkSurfaceCapabilitiesKHR caps = {};
    vkGetPhysicalDeviceSurfaceCapabilitiesKHR(this->physicalDevice /*+0x64*/, wd->surface, &caps);// 0x0125adb4 (dword_5BBFE24)
    if (caps.currentExtent.width != 0 && caps.currentExtent.height != 0) {                        // 0x0125adf8
        // Logs "[FLog::Graphics] Vulkan: creating framebuffer %dx%d" (0x03fcbe04)
        createSwapchain(wd, caps.currentExtent.width, caps.currentExtent.height);                 // 0x0125ae1b (loc_125A030)
    }
    VkSemaphoreCreateInfo semInfo = { VK_STRUCTURE_TYPE_SEMAPHORE_CREATE_INFO /*9*/, nullptr, 0 };// 0x0125ae28
    for (int i = 0; i < 2; ++i)
        vkCreateSemaphore(this->device /*+0x68*/, &semInfo, nullptr, &wd->acquireSemaphores[i]);  // 0x0125ae4f (dword_5BBFB38)
}

// 2. Swapchain creation: loc_125A030 (0x0125a340..0x0125a720)
void DeviceVulkan::createSwapchain(WindowData* wd, uint32_t w, uint32_t h) {
    // Format selection (0x0125a36a..0x0125a3b7):
    //   Prefers VK_FORMAT_B8G8R8A8_UNORM (44 / 0x2C) or VK_FORMAT_R8G8B8A8_UNORM (37 / 0x25), else formats[0].
    // Present mode selection (0x0125a3ba..0x0125a3f7):
    //   1st: VK_PRESENT_MODE_IMMEDIATE_KHR (0)     -> 0x0125a3c3..0x0125a463 (no vsync)
    //   2nd: VK_PRESENT_MODE_FIFO_RELAXED_KHR (3)  -> 0x0125a3e0..0x0125a46c
    //   3rd: VK_PRESENT_MODE_FIFO_KHR (2)          -> 0x0125a3f0 (fallback)
    VkSwapchainCreateInfoKHR ci = {};
    ci.sType            = VK_STRUCTURE_TYPE_SWAPCHAIN_CREATE_INFO_KHR; // 0x3B9ACDE8              // 0x0125a4e6
    ci.surface          = wd->surface;
    ci.minImageCount    = (caps.maxImageCount != 0) ? std::min(caps.maxImageCount, 2u) : 2u;      // 0x0125a4fa..0x0125a510
    ci.imageFormat      = chosenFormat;
    ci.imageColorSpace  = chosenColorSpace;
    ci.imageExtent      = { w, h };
    ci.imageArrayLayers = 1;                                                                      // 0x0125a53d
    ci.imageUsage       = VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT; // 0x10                            // 0x0125a547
    ci.presentMode      = chosenPresentMode;
    ci.clipped          = VK_TRUE; // 1                                                           // 0x0125a595
    ci.oldSwapchain     = wd->swapChain;                                                          // 0x0125a59f

    VkSwapchainKHR newSc = VK_NULL_HANDLE;
    vkCreateSwapchainKHR(this->device /*+0x68*/, &ci, nullptr, &newSc);                           // 0x0125a5ef (dword_5BBFE38)
    if (wd->swapChain != VK_NULL_HANDLE) {
        vkDestroySwapchainKHR(this->device, wd->swapChain, nullptr);                              // 0x0125a67a (dword_5BBFE3C)
        for (VkImageView iv : wd->imageViews) vkDestroyImageView(this->device, iv, nullptr);      // 0x0125a69a (dword_5BBFB68)
    }
    wd->swapChain = newSc;
    vkGetSwapchainImagesKHR(this->device, wd->swapChain, &count, wd->images.data());              // 0x0125a6dd, 0x0125a71c (dword_5BBFE40)
}

// 3. Per-frame acquire, submit, and present: sub_12579D0 + DeviceVulkan::endFrame (0x0125aff0)
void DeviceVulkan::acquireImage(WindowData* wd) {                                                 // 0x012579d0
    if (wd->imageIndex != UINT32_MAX) return;                                                     // 0x01257a13
    VkSemaphore sem = wd->acquireSemaphores[this->frameIndex /*+0x3B8*/ & 1];                     // 0x01257a63..0x01257a7c
    VkResult res = vkAcquireNextImageKHR(this->device, wd->swapChain, UINT64_MAX, sem, VK_NULL_HANDLE, &wd->imageIndex); // 0x01257a9a (dword_5BBFE34)
    if (FFlag::RenderVulkanFixMinimizeWindow /* 0x0584fa14 */
        && (res == VK_ERROR_OUT_OF_DATE_KHR /*-1000001004 = 0xC4653214*/ || res == VK_ERROR_SURFACE_LOST_KHR /*-1000000000 = 0xC4653600*/)) {
        vkDeviceWaitIdle(this->device);                                                           // 0x01257ac4 (dword_5BBFB90)
        destroyWindow(wd);                                                                        // 0x01257af8 (sub_1258420)
        initWindow(wd, wd->hwnd);                                                                 // 0x01257b03 (sub_125AD30)
        if (wd->swapChain) vkAcquireNextImageKHR(this->device, wd->swapChain, UINT64_MAX, sem, VK_NULL_HANDLE, &wd->imageIndex); // 0x01257b2d
    }
}

void DeviceVulkan::endFrame() {                                                                   // 0x0125aff0
    // Submits command buffer with frame fence (this->fences[frameIndex & 1]) and presentSemaphore
    VkPresentInfoKHR pi = {
        VK_STRUCTURE_TYPE_PRESENT_INFO_KHR /*1000001001*/, nullptr,
        1, &presentSemaphore, swapchainCount, swapchains, imageIndices, nullptr                   // 0x0125b53b..0x0125b58f
    };
    VkResult res = vkQueuePresentKHR(this->graphicsQueue /*+0x6C*/, &pi);                         // 0x0125b599 (dword_5BBFE44)
    if (FFlag::RenderVulkanFixMinimizeWindow /* 0x0584fa14 */
        && (res == VK_ERROR_OUT_OF_DATE_KHR || res == VK_ERROR_SURFACE_LOST_KHR)) {
        for (auto& wd : this->extraWindows /*+0x548..+0x54C, stride 88*/)
            validateWindow(&wd);                                                                  // 0x0125b5c8 (sub_12603D0)
    }
    uint64_t nextFrame = ++this->frameIndex;                                                      // 0x0125b637..0x0125b647
    if (nextFrame >= 2) {
        VkFence oldFence = this->fences[(nextFrame - 2) & 1];                                     // 0x0125b700..0x0125b7a7
        vkWaitForFences(this->device, 1, &oldFence, VK_TRUE, UINT64_MAX);                         // 0x0125b7d0 / 0x0125b8d5 (dword_5BBFC44)
        vkResetFences(this->device, 1, &oldFence);                                                // 0x0125b80f / 0x0125b914 (dword_5BBFC34)
    }
}

// 4. Resize path: DeviceVulkan::validate (0x012601e0) -> validateWindow (0x012603d0) -> recreateSwapchain (0x0125f180)
bool DeviceVulkan::validateWindow(WindowData* wd) {                                               // 0x012603d0
    VkSurfaceCapabilitiesKHR caps = {};
    if (vkGetPhysicalDeviceSurfaceCapabilitiesKHR(this->physicalDevice, wd->surface, &caps) != VK_SUCCESS) { // 0x01260426
        wd->framebuffer.reset();
        return false;
    }
    if (caps.currentExtent.width == 0 || caps.currentExtent.height == 0) return false;            // 0x01260489
    if (!wd->framebuffer || caps.currentExtent.width != wd->width || caps.currentExtent.height != wd->height
        || computeTransform(caps.currentTransform) != wd->transform) {                            // 0x012604a9
        wd->framebuffer.reset();                                                                  // 0x012604cd
        recreateSwapchain(wd, caps.currentExtent.width, caps.currentExtent.height);               // 0x012604da (loc_125F180)
        wd->width = caps.currentExtent.width;
        wd->height = caps.currentExtent.height;
    }
    return true;
}
```

## 6. Render loop call graph and frame pacing / present throttle

### Call graph from `RenderJobCyclic` to hardware present

```
RenderJobCyclic::step (0x00bf57f0, string "RenderJobCyclic" 0x03f36f24)
  -> posts UI event ("[FLog::RenderRequest] RenderJobStudio(%p) postEvent" 0x03f37368)
  -> RobloxViewStudio::updateView (0x00bf75e0, log 0x03f36fdc)
       |-- frameMod4 = (frameMod4 + 1) & 3                                  (0x00bf7659..0x00bf765d, this+0x2C)
       |-- skip = 1 if QWidget::isMinimized() (0x0350fae8 @ 0x00bf766e)
       |            || (docActiveCheck && !docVisibleCheck)                 (0x00bf7678..0x00bf769a)
       |            || !sub_BF0F00()                                        (0x00bf769c..0x00bf76a3)
       |            || (!viewWidget->isActive() && frameMod4 == 0)          (0x00bf76a5..0x00bf76ba: skips 1 of 4 frames)
       |-- if (skip | sub_1ABA6A0(dataModel)):
       |     sub_BF98C0(renderJob, 1)  // signals throttle sleep            (0x00bf76de)
       |     (skips renderPrepare and renderPerform)
       |-- else:
       |     dt = (lastTime == 0.0) ? 0.0167f : (now - lastTime)            (0x00bf78a0..0x00bf78c9, 60 Hz initial dt)
       |     RenderView::renderPrepare (vtable+0x18 = 0x0104f490 @ 0x00bf790f)
       |       -> sub_1050C90 (reads mainFramebuffer width/height +0x2C/+0x30 @ 0x01050cd5..0x01050cf1)
       |       -> sub_104F620 (scene update / culling)
       |     RenderView::renderPerform (vtable+0x1C = 0x0104e020 -> 0x0104e060 @ 0x00bf79f4)
       |       -> VisualEngine::beginFrame (0x01095310 @ 0x0104e1cc)
       |            -> Device::beginFrame (vtable+0x14):
       |                 D3D11:  0x01227e70 (returns nullptr if mainFramebuffer size != GetClientRect)
       |                 OpenGL: 0x0122c3f0 (wglMakeCurrent + GL_TIME_ELAPSED query)
       |                 Vulkan: 0x012581c0 (allocates frame DeviceContextVulkan)
       |       -> Scene / lighting / terrain / geometry / UI render passes on DeviceContext*
       |       -> VisualEngine::endFrame (0x010962c0 @ 0x0104eba3)
       |            -> Device::endFrame (vtable+0x18):
       |                 D3D11:  0x01229410 -> 0x01231bf0 -> IDXGISwapChain::Present(0, 0)
       |                 OpenGL: 0x0122dd70 -> 0x0123fd30 -> GDI32!SwapBuffers(hdc)
       |                 Vulkan: 0x0125aff0 -> 0x0125b599 -> vkQueuePresentKHR(queue, &presentInfo)
       |       -> logs "[FLog::ViewRbxBase] Render perform end. Delta: %f, Total %f, Present: %f, Prepare: %f" (0x03f946b8 @ 0x0104f053)
```

### Present interval, VSync, and throttle summary

- **Windows multimedia timer resolution**: `RenderView` / `ViewBase` ctor (`0x01044ab0`) calls `WINMM!timeBeginPeriod(1)` (IAT `0x03512080` at `0x01044d54`) for 1 ms sleep granularity.
- **D3D11 VSync**: Hardcoded off (`SyncInterval = 0, Flags = 0`) at `0x01231bf6`..`0x01231bfd`.
- **OpenGL VSync**: Explicitly disabled via `wglSwapIntervalEXT(0)` at `0x0123faa3`..`0x0123faa5` (`dword_5BBCB9C`).
- **Vulkan VSync**: Prefers `VK_PRESENT_MODE_IMMEDIATE_KHR (0)` (`0x0125a3c3`), then `VK_PRESENT_MODE_FIFO_RELAXED_KHR (3)` (`0x0125a3e0`), then `VK_PRESENT_MODE_FIFO_KHR (2)` (`0x0125a3f0`).
- **Inactive view throttle**: In `RobloxViewStudio::updateView` (`0x00bf75e0`), `this+0x2C` increments modulo 4 (`0x00bf7659..0x00bf765d`). When `!viewWidget->isActive()` (`0x00bf76ae..0x00bf76ba`), `frameMod4 == 0` sets `skip = 1` (skipping 1 of every 4 ticks, rendering 3 of 4) and calls `sub_BF98C0(renderJob, 1)` (`0x00bf76de`). Minimized windows (`QWidget::isMinimized` at `0x00bf766e`) always set `skip = 1`.
- **GPU frame pacing (1-frame-in-flight sync)**:
  - D3D11: `DeviceD3D11::endFrame` (`0x01229410`) spins on `ID3D11DeviceContext::GetData(eventQuery)` (`0x01229511` / `0x0122960f`) from the prior frame before presenting the current frame, and issues `End(eventQuery)` (`0x012296f2`) for the next frame.
  - OpenGL: `DeviceGL::endFrame` (`0x0122dd70`) waits on the prior frame `GLsync` via `glClientWaitSync` (`dword_5BBDA24` at `0x0122de79` / `0x0122df2b`) and creates a new fence via `glFenceSync` (`dword_5BBDA2C` at `0x0122e1aa`).
  - Vulkan: `DeviceVulkan::endFrame` (`0x0125aff0`) waits on `fences[(frameIndex - 2) & 1]` via `vkWaitForFences` (`dword_5BBFC44` at `0x0125b7d0` / `0x0125b8d5`) once `frameIndex >= 2`, keeping at most 2 frames in flight.

## 7. Shader pack mapping

`VisualEngine::loadShaderPack` (`0x010967e0` -> `0x0112efb0`) builds the filename `"shaders_" + device->getShadingLanguage() + ".pack"` (`"shaders_"` at `0x03f98a34`, `".pack"` at `0x03f98a2c`, calling `Device` vtable slot 13 `+0x34` at `0x0109691d`):

| Backend | `getShadingLanguage()` VA | Condition | Returned string (VA) | Staged pack in `stage/shaders/` (size) |
|---|---:|---|---|---|
| `DeviceD3D11` | `0x01229d80` | `ID3D11Device::GetFeatureLevel() == 0xA000` (`10_0`) | `"d3d10"` (`0x03f987ec`) | `shaders_d3d10.pack` (3,664,912 B) |
| `DeviceD3D11` | `0x01229d80` | `ID3D11Device::GetFeatureLevel() == 0xA100` (`10_1`) | `"d3d10_1"` (`0x03f987f4`) | `shaders_d3d10_1.pack` (3,779,380 B) |
| `DeviceD3D11` | `0x01229d80` | `GetFeatureLevel()` is `0xB000` (`11_0`) or `0xB100` (`11_1`) | `"d3d11"` (`0x03f987fc`) | `shaders_d3d11.pack` (4,138,488 B) |
| `DeviceGL` | `0x0122e920` | `*(bool*)(this + 0x130) != 0` (OpenGL 3.2+ core) | `"glsl3"` (`0x03fb5c24`) | `shaders_glsl3.pack` (1,970,747 B) |
| `DeviceGL` | `0x0122e920` | `*(bool*)(this + 0x130) == 0` (legacy GL 2.x) | `"glsl"` (`0x03fb5c2c`) | `shaders_glsl.pack` (873,606 B) |
| `DeviceVulkan` | `0x0125d5e0` | Unconditional | `"vulkan_desktop"` (`0x03f9882c`) | `shaders_vulkan_desktop.pack` (5,629,272 B) |

## 8. Hook points the open replica must implement

To intercept or replicate Studio's native viewport rendering with 1:1 execution parity, implement the following hook points:

| Hook point | Exact VA / IAT | Required replica behavior |
|---|---|---|
| Backend mode gate | `0x00bf6660` (`RobloxViewStudio::createView`) and `0x01230810` (`Device::create`) | Honor `GraphicsMode` (`1=Automatic [D3D11->GL]`, `2=D3D11`, `4=OpenGL`, `6=Vulkan`, `9=NoGraphics`) and `DebugGraphicsPrefer*` FFlags. Bind `QWidget::winId()` HWND (`0x00bf6861`) to the native viewport canvas. |
| D3D11 device + swapchain | `0x01231480` (`D3D11CreateDevice`) and `0x01231a30` (`CreateSwapChain`) | Expose `DXGI_FORMAT_R8G8B8A8_UNORM` (`28`), `BufferCount = 1`, `DXGI_USAGE_RENDER_TARGET_OUTPUT` (`0x20`), `Windowed = 1`, `DXGI_SWAP_EFFECT_DISCARD` (`0`), feature levels `11_1/11_0/10_1/10_0`. |
| D3D11 render target + resize | `0x01229010` (`createMainFramebuffer`), `0x01232490` (`beginRenderPass`), `0x0122a730` (`validate`), `0x0122a330` (`resizeWindow`), `0x01231c70` (`ResizeBuffers`) | Release backbuffer RTVs before calling `ResizeBuffers(0, 0, 0, DXGI_FORMAT_UNKNOWN, 0)`, recreate `FramebufferD3D11` from `GetBuffer(0)`, and bind RTV/DSV + full-target `D3D11_VIEWPORT` (`0..w, 0..h, 0.0..1.0`). |
| D3D11 present | `0x01231bf0` (`presentSwapChain`, called from `0x01229410`) | Intercept `IDXGISwapChain::Present(0, 0)` (vtable `+0x20`) to composite the backbuffer into the vibeOS HTML viewport surface. |
| OpenGL context + swap | `0x0123f8f0` (`ContextGLWin32`), `0x0123fd00` (`makeCurrent`), `0x0123fd40` (`updateMainFramebuffer`), `0x0122ef20` (`DeviceGL::validate`), `0x0123fd30` (`swapBuffers` -> `GDI32!SwapBuffers` IAT `0x0350d0ec`) | Support `ChoosePixelFormat`/`SetPixelFormat` (32-bit RGBA8, double-buffered, `dwFlags = 0x25`), WGL 3.2 context creation via `wglCreateContextAttribsARB`, `wglSwapIntervalEXT(0)`, `GetClientRect` dimension sync into `FramebufferGL` (`+0x2C/+0x30`), and `SwapBuffers(hdc)` frame capture. |
| Vulkan swapchain + present | `0x0125ad30` (`vkCreateWin32SurfaceKHR`), `0x0125a5ef` (`vkCreateSwapchainKHR`), `0x01257a9a` (`vkAcquireNextImageKHR`), `0x0125b599` (`vkQueuePresentKHR`), `0x012603d0` (`validateWindow`) | Support Win32 surface, `B8G8R8A8_UNORM` / `R8G8B8A8_UNORM` swapchain (`minImageCount = 2`, `IMMEDIATE`/`FIFO_RELAXED`/`FIFO`), acquire/present semaphores, 2-frame fence sync, and `VK_ERROR_OUT_OF_DATE_KHR` / `VK_ERROR_SURFACE_LOST_KHR` swapchain recreation. |
| Frame loop + throttle | `0x00bf75e0` (`RobloxViewStudio::updateView`) and `0x0104e060` (`RenderView::renderPerform`) | Preserve minimized skip (`QWidget::isMinimized`), inactive 1-in-4 frame skip (`(frameMod4 + 1) & 3 == 0`), initial `dt = 0.0167f`, and `beginFrame` -> render -> `endFrame` ordering. |
| Shader pack loader | `0x010967e0` (`loadShaderPack`) and `Device::getShadingLanguage` (`0x01229d80` / `0x0122e920` / `0x0125d5e0`) | Serve the exact matching `shaders_<lang>.pack` for the active backend and feature level. |
