# Roblox Studio "Login via Studio" WebView2 contract

Decompiled from staged `RobloxStudioBeta.exe` (PE32, ImageBase `0x00400000`, version `0.578.0.5780566`). Every address, string constant, GUID, vtable slot, and control-flow branch below comes directly from the binary.

## 1. Root cause of the frozen "Logging in..." symptom

When the user clicks **Login via Studio** on popup `0x10078`:
1. The guest creates `StudioEmbeddedAuthorizationDialog` (`0x1007c`, hidden `QDialog`) and `EmbeddedWebBrowserWindows2` (`0x10080`, child `QWidget` HWND created via `QWidget::winId()`).
2. `AuthorizationController::startLogin` (`0x0090ec00`) builds the PKCE OAuth URL (`0x0090dc00`) and invokes `StudioEmbeddedAuthorizationDialog::clearCookies` (`0x00909520`) -> `0x00fd9600` -> `0x00fd9680`.
3. `0x00fd9680` sets `byte_5B8D648 = 1`, fetches the WebView2 user-data directory (`SHGetKnownFolderPath` inside `0x00fda730`), and calls **`WebView2Loader.dll!CreateCoreWebView2EnvironmentWithOptions`** (IAT `0x03512198`, thunk `0x00fe15f5`).
4. In vibeOS (`src/nt/x86hle/win32Hle.ts:2620`), `new WebView2Engine(...)` is constructed without `invokeGuestStdcall`, and `setGuestStdcallInvoker` is never called anywhere outside unit tests (`src/nt/x86hle/webview2.test.mjs`, `src/nt/uwp/uwpDom.test.mjs`).
5. Inside `WebView2Engine.invokeComCallback` (`src/nt/x86hle/webview2.ts:1668`), `if (h === 0 || !this.invokeGuestStdcall) return S_OK;` silently drops the COM callback.
6. Because the guest's `ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler::Invoke` (`off_3F86C6C[3]` = `0x00fd6320`) never runs, the cookie-clear callback (`off_3EED0C4`) never runs, `StudioEmbeddedAuthorizationDialog::loadUrl` (`0x00909f60`) never runs, `CreateCoreWebView2Controller` is never called, `QWidget::show()` on `0x1007c` (`0x00909af8`) is never called, and the banner remains frozen on `Logging in...`.

Prior runs also appeared to show "0 WebView2 calls" because `win32Hle.ts:5986` dispatches `webview2loader.dll` on the synchronous `dispatchSync` fast path, bypassing async `win32.dispatch` hooks.

## 2. Static imports from `WebView2Loader.dll`

`RobloxStudioBeta.exe` has `DelayImport RVA = 0x0` and statically imports 3 functions from `WebView2Loader.dll` (Import Directory RVA `0x53eb8d4`):

| Export | IAT VA | JMP Thunk VA | Callers |
| --- | --- | --- | --- |
| `GetAvailableCoreWebView2BrowserVersionString` | `0x03512194` | `0x00fe15fb` | `0x00fd41c4` (`sub_FD4150`) |
| `CreateCoreWebView2EnvironmentWithOptions` | `0x03512198` | `0x00fe15f5` | `0x00fd97d6` (`sub_FD9680`, cookie clear), `0x00fdaae7` (`sub_FDA8F0`, browser load) |
| `CompareBrowserVersions` | `0x0351219c` | `0x00fe1601` | `0x00fd42a7` (`sub_FD4150`) |

Runtime availability probe (`0x00fd09b0` -> `0x00fda870` -> `0x00fda7d0` -> `0x00fd4150`):
- Calls `GetAvailableCoreWebView2BrowserVersionString(nullptr, &ver)` and `CompareBrowserVersions(ver, minVer, &cmp)`.
- Caches availability in global `byte_5B8D61C` (already `1` in the menu snapshot).
- `0x00fd09b0` returns `1` (use external browser fallback) only when `byte_5B8D61C == 0 && byte_5B2A250 == 0`. Otherwise it returns `0`, permitting embedded WebView2 login.

## 3. End-to-end "Login via Studio" control flow (pseudocode)

### 3.1 Failure/switch entry: `LoginManager::onLoginError` (`0x008ffd70`)

Clicking **Login via Studio** on `0x10078` closes `0x10078` and calls `sub_8FFD70(err="", suppressErrorDialog=true)`:

```cpp
// 0x008ffd70
void LoginManager::onLoginError(const QString& err, bool suppressErrorDialog) {
    // 0x03eeacc4: "[FLog::Error] Login error: '{}', suppressErrorDialog: '{}'"
    FLog::Error("Login error: '{}', suppressErrorDialog: '{}'", err, suppressErrorDialog);
    clearStoredCredentials(this); // 0x0090d090 (triggers StudioCookieManager)
    if (suppressErrorDialog) {
        // 0x03eead00: "UserEnteringLoginCredentialOnError"
        logTelemetry("UserEnteringLoginCredentialOnError");
        emit showLoginPage(); // signal 0x02d82970 -> slot 0x008ff320 -> 0x008fd210
    } else {
        // Unsuppressed path: opens modal "Login Failed" / retry dialog
        showExternalLoginDialog(2); // 0x008fe530(2)
    }
}
```

When `suppressErrorDialog == false`, `sub_8FE530(2)` displays the error dialog with the error string `err` (the same `Login Failed` popup seen when OAuth token exchange times out). Passing `err=""` and `suppressErrorDialog=true` is how the **Login via Studio** button intentionally pivots from the external-login prompt into the embedded login flow.

### 3.2 Cookie path: `StudioCookieManager` (`0x0090d090`, `0x00fddb40`)

```cpp
// 0x0090d090
void clearStoredCredentials(AuthContext* ctx) {
    // Deletes Windows Credential Manager entries for BaseUrl (e.g. "https://roblox.in.net"):
    //   CredDeleteW("https://roblox.in.net:RobloxStudioAuth.ROBLOSECURITY")
    //   CredDeleteW("https://roblox.in.net:RobloxStudioAuthCookies")
    ctx->cookieManager->deleteCookie(".ROBLOSECURITY"); // 0x00fddfd0, string 0x03eeca94
    ctx->cookieManager->clearAllCookies();              // 0x00fdd1a0 -> 0x00fddb40
}

// 0x00fddb40
void StudioCookieManager::loadCookieList() {
    // Reads credential key "Cookies" (0x03f86fe4) via (*(this+29)->vtable+8)("Cookies")
    // Full credential target: "<BaseUrl>:RobloxStudioAuthCookies"
    std::string raw = storage->read("Cookies");
    if (raw.empty()) {
        // 0x03f872c0
        FLog::StudioCookieManager("Cookie list not found");
        return;
    }
    // Parses newline/delimited cookie names into unordered_set
}
```

Credential targets observed in `advapi32.dll!CredDeleteW` / `CredReadW` (with `BaseUrl = https://roblox.in.net`):
- `https://roblox.in.net:RobloxStudioAuth.ROBLOSECURITY` (cookie `.ROBLOSECURITY`, strings at `0x03eeca94`, `0x03eed578`, `0x03f85be4`)
- `https://roblox.in.net:RobloxStudioAuthCookies` (serialized cookie name list)
- `https://roblox.in.net:RobloxStudioAuthoauth2RefreshToken` (guarded by mutex `roblox.in.net-oauth2RefreshToken-Studio`)

`"Cookie list not found"` is a normal log on an unauthenticated profile when no prior cookie list exists in Windows Credential Manager.

### 3.3 Creating the embedded login dialog: `sub_8FD210` -> `sub_8FE070` -> `sub_908DC0`

```cpp
// 0x008fd210
void LoginManager::showLoginPage() {
    if (isEmbeddedWebViewUnavailable()) { // 0x00fd09b0
        showExternalLoginDialog(0);       // 0x008fe530(0)
        return;
    }
    bool firstInstall = isFirstInstall(); // 0x00fe4010 -> 0x00fe16c0: QSettings("Roblox", "Retention").value("InstallDate").isEmpty()
    // ...
    auto* dlg = createEmbeddedAuthDialog(parentWidget); // 0x008fe070 -> new StudioEmbeddedAuthorizationDialog (0x00908dc0)
    authController->startLogin(dlg, traceId);           // 0x0090ec00
}
```

### 3.4 Window hierarchy and exact geometry (`0x1007c` and `0x10080`)

Both hidden `Qt5159QWindowIcon` windows created on click are real Qt widgets:

1. **`0x1007c` (`StudioEmbeddedAuthorizationDialog`, constructed at `0x00908dc0`)**:
   - Subclass of `QDialog`, `setModal(true)`, `setWindowModality(Qt::ApplicationModal)`.
   - Exact fixed size computed at `0x00908ee3..0x00908f42` from `parent->size().height()`:
     ```cpp
     int h = std::max((parentHeight / 10) * 8, 614); // 0x266 = 614
     int w = std::max((h / 10) * 6, 500);            // 0x1f4 = 500
     setFixedSize(QSize(w, h));
     ```
     For the 1024x708 main Studio window, `h = max(70 * 8, 614) = 614`, `w = max(61 * 6, 500) = 500` -> **`500 x 614` px**.
   - Owns a `QVBoxLayout` (`this+0x2c`) with `spacing = 0`, `contentsMargins = (0, 0, 0, 0)`.
   - Owns a single-shot load-timeout `QTimer` (`this+0x28`), whose `timeout` slot (`0x00909990`) logs `"EmbeddedAuthorizationDialog loading timed out"` (`0x03eec7a0`) and aborts via `0x0090a010`.
   - Remains **hidden** until `EmbeddedWebBrowserWindows2` emits signal `0x02d85aa0` (on first `NavigationCompleted` success), whose slot `0x00909ab0` stops the timeout timer and calls **`QWidget::show()`** (`0x00909af8`).

2. **`0x10080` (`EmbeddedWebBrowserWindows2`, constructed at `0x00909c00` -> `0x00fd05c0` -> `0x00fdaba0`)**:
   - Child `QWidget` added to `StudioEmbeddedAuthorizationDialog`'s `QVBoxLayout`.
   - Registers custom auth scheme `"roblox-studio-auth"` (`0x03eec49c`).
   - At `0x00fdad4f`, calls `QWidget::winId()` (`0x03510920`), forcing native Win32 HWND creation (`0x10080`) and storing that HWND at `pImpl + 0x11c`.
   - That HWND (`0x10080`) is passed directly as `parentWindow` to `ICoreWebView2Environment::CreateCoreWebView2Controller(hwnd, handler)` at `0x00fd3f50`.
   - Before loading, `StudioEmbeddedAuthorizationDialog::loadUrl` (`0x00909f60`) calls `browser->setFixedSize(dialog->size())` (`500 x 614` px).
   - Once the controller is ready, `sub_FD9DE0` (`0x00fd9e5e..0x00fd9eca`) sets controller bounds to:
     ```cpp
     double dpr = QPaintDevice::devicePixelRatioF();
     RECT bounds = { 0, 0, int(width() * dpr), int(height() * dpr) };
     controller->put_Bounds(bounds);
     controller->put_IsVisible(TRUE);
     ```

### 3.5 OAuth URL construction and two-stage WebView2 initialization (`0x0090ec00`)

```cpp
// 0x0090ec00
void AuthorizationController::startLogin(IAuthorizationDialog* dlg, ...) {
    std::string authorizeUrl = buildPkceAuthorizeUrl(); // 0x0090dc00: response_type=code, code_challenge, code_challenge_method=S256, client_id, redirect_uri=roblox-studio-auth:/
    if (!config->hasClearedWebViewCookies()) {
        // Stage 1: headless WebView2 cookie clear (vtable off_3EEC488[1] = 0x00909520 -> 0x00fd9600 -> 0x00fd9680)
        // Callback off_3EED0C4 invokes Stage 2 (dlg->loadUrl(authorizeUrl)) on completion.
        dlg->clearCookies([=](bool ok) {
            dlg->loadUrl(authorizeUrl); // vtable off_3EEC488[0] = 0x00909f60
        });
    } else {
        dlg->loadUrl(authorizeUrl);
    }
}
```

- **Stage 1 (`0x00fd9680`, cookie clear)**:
  1. Sets `byte_5B8D648 = 1`.
  2. Gets userDataFolder via `0x00fda730` (`SHGetKnownFolderPath(FOLDERID_LocalAppData)`).
  3. Calls `CreateCoreWebView2EnvironmentWithOptions(nullptr, userDataFolder, nullptr, envHandler)` (`off_3F86C6C`, `Invoke` at `0x00fd6320`).
  4. `envHandler::Invoke` (`0x00fd4340`) creates a hidden Win32 window via `CreateWindowExW`, calls `env->CreateCoreWebView2Controller(hiddenHwnd, ctrlHandler)`, gets `ICoreWebView2_2::get_CookieManager`, calls `cookieManager->DeleteAllCookies()`, destroys the hidden window, and invokes the C++ completion callback (`off_3EED0C4`) -> Stage 2.
- **Stage 2 (`0x00909f60` -> `0x00fda8d0` -> `0x00fda8f0`, login browser)**:
  1. Sets browser size to `dialog->size()` (`500 x 614`) and starts the timeout `QTimer`.
  2. Calls `EmbeddedWebBrowserWindows2::loadUrl` (`vtable 0x3f85cf4[45]` = `0x00fda8d0` -> `0x00fda8f0`).
  3. `0x00fda8f0` tears down any prior WebView2 (`0x00fd9300`), gets `userDataFolder` (`0x00fda730`), and calls `CreateCoreWebView2EnvironmentWithOptions(nullptr, userDataFolder, nullptr, envHandler)` (`off_3F86A34`, `Invoke` at `0x00fd62e0` -> `0x00fd3f50`).
  4. `0x00fd3f50` stores `ICoreWebView2Environment*` at `pImpl+0x30` and calls `env->CreateCoreWebView2Controller(pImpl->hwnd /*0x10080*/, ctrlHandler)` (`off_3F86BA4`, `Invoke` at `0x00fd62a0` -> `0x00fd4950`).
  5. `0x00fd4950` calls `onCreateCoreWebView2ControllerCompleted` (`0x00fdae90`):
     - `controller->get_CoreWebView2(&pImpl->webview /*+0x38*/)` (slot 25, `+0x64`)
     - `webview->QueryInterface(IID_ICoreWebView2_2, &pImpl->webview2 /*+0x3c*/)` (`0x03f86df0` = `{9E8F0CF8-E670-4B5E-B2BC-73E061E3184C}`)
     - `webview2->get_CookieManager(&pImpl->cookieManager /*+0x40*/)` (slot 66, `+0x108`)
     - Stores `controller` at `pImpl+0x34` (`AddRef`).
     - Calls `registerEventHandlers` (`0x00fd8ce0`).
     - If `byte_5B8D648 != 0`, calls `syncCookies` (`0x00fd98e0`: `cookieManager->GetCookies`, slot 5 `+0x14`, callback `off_3F869E8` -> `0x00fd64f0`), whose completion runs `configureAndNavigate` (`0x00fd9de0`). Otherwise calls `0x00fd9de0` directly.
  6. `configureAndNavigate` (`0x00fd9de0`):
     - Calls `configureSettings` (`0x00fd9ab0`).
     - Calls `controller->put_Bounds({0, 0, w*dpr, h*dpr})` (slot 6, `+0x18`) and `controller->put_IsVisible(TRUE)` (slot 4, `+0x10`).
     - Calls `0x00fd88a0` (document script / host bridge setup).
     - Calls `webview->Navigate(authorizeUrl)` (slot 5, `+0x14`).
  7. When `NavigationCompleted` (`0x00fd6530` -> `0x00fd30d0`) fires with `IsSuccess == TRUE`:
     - Emits signal `0x02d85aa0` -> `StudioEmbeddedAuthorizationDialog` slot `0x00909ab0` stops the timeout timer and calls **`QWidget::show()`** on `0x1007c`, revealing the real WebView2 login page.
  8. When the user completes login and the page redirects to `roblox-studio-auth:/?code=...&state=...`, `NavigationStarting` (`0x00fd6570` -> `0x00fd4c80`) intercepts the `"roblox-studio-auth"` scheme and hands the `code` and `state` to `AuthorizationController` for PKCE token exchange.

## 4. Minimum COM interface and vtable contract required from host

Every COM call verified in the binary matches standard WebView2 x86-32 stdcall vtable layouts already declared in `src/nt/x86hle/webview2.ts`:

| Interface / IID | Slot (Offset) | Method | Caller VA |
| --- | --- | --- | --- |
| `ICoreWebView2Environment` | 3 (`+0x0c`) | `CreateCoreWebView2Controller(hwnd, handler)` | `0x00fd3f50`, `0x00fd4340` |
| `ICoreWebView2Controller` | 4 (`+0x10`) | `put_IsVisible(BOOL)` | `0x00fd9edc` |
| `ICoreWebView2Controller` | 6 (`+0x18`) | `put_Bounds(RECT)` | `0x00fd9eca` |
| `ICoreWebView2Controller` | 24 (`+0x60`) | `Close()` | `0x00fd9300` |
| `ICoreWebView2Controller` | 25 (`+0x64`) | `get_CoreWebView2(ICoreWebView2**)` | `0x00fdaee0` |
| `ICoreWebView2` | 0 (`+0x00`) | `QueryInterface(IID_ICoreWebView2_2)` (`{9E8F0CF8-E670-4B5E-B2BC-73E061E3184C}`) | `0x00fdaf06` |
| `ICoreWebView2` | 3 (`+0x0c`) | `get_Settings(ICoreWebView2Settings**)` | `0x00fd9af5` |
| `ICoreWebView2` | 4 (`+0x10`) | `get_Source(LPWSTR*)` | `0x00fd313e` |
| `ICoreWebView2` | 5 (`+0x14`) | `Navigate(LPCWSTR)` | `0x00fd9f3a` |
| `ICoreWebView2` | 7 / 8 (`+0x1c` / `+0x20`) | `add_NavigationStarting` / `remove_NavigationStarting` | `0x00fd8e10` / `0x00fd9300` |
| `ICoreWebView2` | 15 / 16 (`+0x3c` / `+0x40`) | `add_NavigationCompleted` / `remove_NavigationCompleted` | `0x00fd9113` / `0x00fd9300` |
| `ICoreWebView2` | 25 / 26 (`+0x64` / `+0x68`) | `add_ProcessFailed` / `remove_ProcessFailed` | `0x00fd9217` / `0x00fd9300` |
| `ICoreWebView2` | 34 / 35 (`+0x88` / `+0x8c`) | `add_WebMessageReceived` / `remove_WebMessageReceived` | `0x00fd8d14` / `0x00fd9300` |
| `ICoreWebView2` | 44 / 45 (`+0xb0` / `+0xb4`) | `add_NewWindowRequested` / `remove_NewWindowRequested` | `0x00fd9011` / `0x00fd9300` |
| `ICoreWebView2_2` | 64 / 65 (`+0x100` / `+0x104`) | `add_DOMContentLoaded` / `remove_DOMContentLoaded` | `0x00fd8f0f` / `0x00fd9300` |
| `ICoreWebView2_2` | 66 (`+0x108`) | `get_CookieManager(ICoreWebView2CookieManager**)` | `0x00fdaf94` |
| `ICoreWebView2Settings` | 4 (`+0x10`), 6 (`+0x18`), 10 (`+0x28`), 12 (`+0x30`), 14 (`+0x38`), 18 (`+0x48`), 20 (`+0x50`) | `put_IsScriptEnabled`, `put_IsWebMessageEnabled`, `put_IsStatusBarEnabled`, `put_AreDevToolsEnabled`, `put_AreDefaultContextMenusEnabled`, `put_IsZoomControlEnabled`, `put_IsBuiltInErrorPageEnabled` | `0x00fd9b10..0x00fd9b8b` |
| `ICoreWebView2Settings2` (`{EE9A0F68-F46C-4E32-AC23-EF8CAC224D2A}`) | 21 (`+0x54`), 22 (`+0x58`) | `get_UserAgent`, `put_UserAgent` | `0x00fd9c11`, `0x00fd9d08` |
| `ICoreWebView2Settings3` (`{FDB5AB74-AF33-4854-84F0-0A631DEB5EBA}`) | 24 (`+0x60`) | `put_AreBrowserAcceleratorKeysEnabled(FALSE)` | `0x00fd9bc4` |
| `ICoreWebView2CookieManager` | 5 (`+0x14`), 10 (`+0x28`) | `GetCookies(uri, handler)`, `DeleteAllCookies()` | `0x00fd9912`, `0x00fd1770` |
| EventArgs: `NavigationStarting` | 3 (`+0x0c`), 4 (`+0x10`), 5 (`+0x14`), 9 (`+0x24`) | `get_Uri`, `get_IsUserInitiated`, `get_IsRedirected`, `put_Cancel` | `0x00fd4cdc..0x00fd4d95` |
| EventArgs: `NavigationCompleted` | 3 (`+0x0c`), 4 (`+0x10`), 5 (`+0x14`) | `get_IsSuccess`, `get_WebErrorStatus`, `get_NavigationId` | `0x00fd3123..0x00fd34d8` |
| EventArgs: `WebMessageReceived` | 4 (`+0x10`) | `TryGetWebMessageAsString` | `0x00fd680a` |

## 5. Required host-side fix (Phase 2)

1. **Wire COM callback execution from `X86HleKernel` (`src/nt/x86hle/runner.ts`) to `WebView2Engine`**:
   - Because real WebView2 invokes completion/event handlers asynchronously on the UI thread (and `X86HleKernel.invokeGuestStdcall` is `async` to support re-entrant Win32 calls inside guest `Invoke`), `WebView2Engine` should support an async/queued callback invoker (draining queued COM `Invoke(this, ...args)` callbacks on the UI thread in `runner.ts` between frames / message pump turns, while keeping synchronous `invokeGuestStdcall` working for existing unit tests).
2. **Verify `ICoreWebView2CookieManager::GetCookies` and `DeleteAllCookies` in `src/nt/x86hle/webview2.ts`**:
   - Ensure `GetCookies(uri, handler)` invokes `handler->Invoke(S_OK, cookieList)` with a valid `ICoreWebView2CookieList` (`get_Count`, `GetValueAtIndex`) so Stage 1 (`0x00fd9680`) and Stage 2's cookie sync (`0x00fd98e0`) both complete cleanly.
3. **Host browser surface (`createWin32WebView2Host` in `src/dom/win32Runner.ts:107-154`)**:
   - Already mounts a real Stomp iframe into `[data-hwnd="${hwnd}"] > .w32-client` and fires `onNavigationStarting` / `onNavigationCompleted` / `onLaunchingExternalUriScheme` back into `WebView2Engine`.
   - Ensure `onNavigationStarting` intercepts `roblox-studio-auth:/...` redirects from the Stomp iframe and forwards them to the guest `NavigationStarting` handler (and/or `dispatchWin32ProtocolUri`) so the real login page completes authentication in Studio.
