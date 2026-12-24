# Roblox Studio OAuth named-pipe contract

Binary analyzed: staged `RobloxStudioBeta.exe` (PE32, ImageBase `0x00400000`, 94,935,168 bytes, SHA-256 `1f2956b5217887b877eefef8c37d60ddceb3c8e6f5091dcd6e2766872f2ba837`).

Every address and string below is taken directly from IDA Pro 9.5 decompilation and disassembly of `RobloxStudioBeta.exe` and the vibeOS TypeScript sources under `src/`.

## 1. Named pipe creation and address template

`NotificationManager` constructs `UIThreadNotifier` in `sub_FC5B10` (`0x00fc5b10` to `0x00fc5bee`):

- `0x00fc5b2d`: calls `unk_2B3F830` to get the current Win32 process ID (`GetCurrentProcessId()`).
- `0x00fc5b32`: allocates `0x48` bytes for `UIThreadNotifier`.
- `0x00fc5b62`: passes `"RBX_STUDIO_NS"` (`0x03f843ac`, length `0x0d`), `pid`, `baseUrl`, and `appName` into `UIThreadNotifier::UIThreadNotifier` (`sub_FC7240`, `0x00fc7240`).
- `0x00fc72ee` to `0x00fc7304`: `sub_FC7240` formats `m_buildIdentifier` (at `this + 0x30`, MSVC `std::string`, SSO threshold 16) with format string `"{}-{}"` (`0x03f84920`) from `baseUrl` and `appName` (for example `"https://roblox.in.net-Studio"`).
- `UIThreadNotifier` object layout (from `sub_FC7240` and `sub_FC7E90`):
  - `+0x00`: `QObject` base + vtable `off_3F848DC`
  - `+0x08`: notifier interface vtable `off_3F84914` (adjusted `this` for `startListening` is `obj + 0x08`)
  - `+0x0c`: `NotificationManager*` callback owner (set at `0x00fc7eb5` via `*(this + 1) = a2`, where `this` is `obj + 0x08`)
  - `+0x10`: `QLocalServer*` (set at `0x00fc7fc2` via `*(this + 2) = v9`)
  - `+0x14`: `DWORD m_processId` (set at `0x00fc7278`)
  - `+0x18`: `std::string m_processName` = `"RBX_STUDIO_NS"` (24 bytes, SSO)
  - `+0x30`: `std::string m_buildIdentifier` = `"<baseUrl>-<appName>"` (24 bytes)

`UIThreadNotifier::startListening` (`sub_FC7E90`, `0x00fc7e90` to `0x00fc80d5`, called with adjusted `this = obj + 0x08`):

- `0x00fc7eff` to `0x00fc7f05`: formats server name with `"{}-{}"` (`0x03f84920`) from `m_processName` (`"RBX_STUDIO_NS"`) and decimal `m_processId`, yielding `"RBX_STUDIO_NS-<pid>"`.
- `0x00fc7f2d`: converts to `QString` via `unk_2B3F330`.
- `0x00fc7f85`: calls `QLocalServer::removeServer(name)` (import `0x0350f77c`).
- `0x00fc7fa8`: constructs `new QLocalServer(parent)` (import `0x0350f76c`).
- `0x00fc7fc5`: calls `QLocalServer::listen(name)` (import `0x0350f778`). On Windows, `Qt5Network.dll` prefixes `\\.\pipe\` and calls `CreateNamedPipeW` with `PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED` and `PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT`, creating `\\.\pipe\RBX_STUDIO_NS-<pid>`.
- `0x00fc7fd7` to `0x00fc8037`: connects `QLocalServer::newConnection` (`0x0350f768`) to slot `UIThreadNotifier::onNewConnection` (`sub_FC80E0`, `0x00fc80e0`).

## 2. Wire framing and per-connection protocol

There is no length prefix, no delimiter, no binary header, and no handshake. One connection carries one raw UTF-8 JSON object.

Client side (`UIThreadNotifier::sendMessage`, `sub_FC86B0`, `0x00fc86b0` to `0x00fc894f`):

1. `0x00fc86ed`: `new QLocalSocket(nullptr)` (import `0x0350f780`).
2. `0x00fc875e`: formats target pipe name `"{}-{}"` (`"RBX_STUDIO_NS-<targetPid>"`).
3. `0x00fc87dc` to `0x00fc87e6`: `QLocalSocket::connectToServer(name, QIODevice::WriteOnly)` (`0x0350f788`, open mode `2`).
4. `0x00fc87ec` to `0x00fc87f4`: `QLocalSocket::waitForConnected(3000)` (`0x0350f798`; timeout `dword_584B184` at `0x0584b184` = `3000` ms, FInt `StudioExternalNotificationImplMessageWriteTimeOut` at `0x03f848a4`).
5. `0x00fc887d`: `QIODevice::write(const QByteArray&)` (`0x0350defc`) writes the exact UTF-8 JSON bytes returned by `sub_FC8950` (`0x00fc8950`).
6. `0x00fc88d3`: calls virtual slot `+0x5c` (`QLocalSocket::waitForBytesWritten(3000)`).
7. `0x00fc8937`: `QObject::deleteLater()` closes the client pipe handle.

Server side (`UIThreadNotifier::onNewConnection` at `sub_FC80E0` and `UIThreadNotifier::onMessageFromClient` at `sub_FC82B0`):

1. `0x00fc80f5` to `0x00fc810a`: loops while `QLocalServer::hasPendingConnections()` (vtable `+0x2c`), taking each `QLocalSocket*` from `QLocalServer::nextPendingConnection()` (vtable `+0x30`).
2. `0x00fc8134` to `0x00fc8286`: connects four signals on the accepted socket:
   - `QLocalSocket::disconnected` (`0x0350f79c`) -> `sub_FC7D70` (`0x00fc7d70`, calls `socket->deleteLater()`)
   - `QObject::destroyed` (`0x0350e334`) -> `sub_FC7E40` (`0x00fc7e40`, debug log)
   - `QLocalSocket::error` (`0x0350f7f8`) -> `sub_FC7DC0` (`0x00fc7dc0`, error log)
   - `QIODevice::readyRead` (`0x0350def8`) -> `sub_FC7D30` (`0x00fc7d30`) -> `UIThreadNotifier::onMessageFromClient` (`sub_FC82B0`, `0x00fc82b0`)
3. `0x00fc82f0`: checks `QLocalSocket::isValid()` (`0x0350f7xx`). If false, logs `"[FLog::Error] Received invalid connection from onMessageFromClient"` and returns.
4. `0x00fc8332`: calls `QByteArray bytes = socket->readAll()` (`QIODevice::readAll`, import `0x0350xxxx`). There is no fixed read buffer size limit in Studio code; `QIODevice::readAll()` drains all currently buffered bytes from the `QLocalSocket` in one call.
5. `0x00fc8341`: immediately calls `socket->disconnectFromServer()` (`QLocalSocket::disconnectFromServer`).
6. `0x00fc834f`: calls `deserializeNotification` (`sub_FC7610`, `0x00fc7610`) on the raw `QByteArray`.

Because `onMessageFromClient` calls `readAll()` and `disconnectFromServer()` on the first `readyRead`, the entire JSON envelope must arrive in a single write (or already be buffered in the pipe before `readyRead` fires).

## 3. JSON payload schema and string table

### Outer notification envelope

Serialized by `sub_FC8950` (`0x00fc8950` to `0x00fc8b34`) and deserialized/validated by `sub_FC7610` (`0x00fc7610` to `0x00fc7d07`).

`sub_FC7610` parses the raw bytes as a JSON object via `unk_2D47830` (`0x00fc765f`), verifies `!isError` (`unk_2D47530`, `0x00fc7671`) and `isObject` (`unk_25CC750`, `0x00fc7681`), then runs two strict key/type loops using the pointer tables at `0x03f849e8` and `0x03f849f4`:

1. Integer keys loop (`0x00fc768e` to `0x00fc76d6`, table `0x03f849e8..0x03f849f3`, validator `unk_2D47680` = `isInt`):
   - `SchemaVersion` (`0x03f84850`)
   - `ProcessContext` (`0x03f84880`)
   - `Channel` (`0x03f84890`)
2. String keys loop (`0x00fc76d8` to `0x00fc7720`, table `0x03f849f4..0x03f84a03`, validator `unk_2D43080` = `isString`):
   - `BuildIdentifier` (`0x03f84860`)
   - `Event` (`0x03f84870`)
   - `Message` (`0x03f84878`)
   - `ProcessId` (`0x03f84898`)

All 7 keys are mandatory and type-checked. Missing or wrong-type keys log `"[FLog::Error] UIThreadNotifier: '{}' key not valid"` (`0x03f84a04`) and return `std::nullopt` (`result+0x5c = 0`).

Field-by-field specification:

| Field | JSON type | String addr | Required | Guest validation and semantics |
| --- | --- | --- | --- | --- |
| `SchemaVersion` | integer | `0x03f84850` | Yes | Must equal `1` (`0x00fc8389`: `cmp dword ptr [ebp-70h], 1`). Otherwise logs `"[FLog::StudioNotificationService] Schema Version mismatch"` (`0x03f84ae0`) and drops message. Serializer hardcodes `1` (`0x00fc8985`). |
| `BuildIdentifier` | string | `0x03f84860` | Yes | Must byte-for-byte equal `UIThreadNotifier::m_buildIdentifier` (`this + 0x30`, checked at `0x00fc83a7..0x00fc841e`). Format is `"<baseUrl>-<appName>"` (e.g. `"https://roblox.in.net-Studio"`). Mismatch logs `"[FLog::StudioNotificationService] Ignoring message received from different build identifier"` (`0x03f84b20`) and drops message. |
| `Event` | string | `0x03f84870` | Yes | Event routing key passed to `NotificationManager::dispatch` (`sub_FC6BB0`, `0x00fc8474`). For OAuth login, must be `"ExternalLoginFlow"` (`0x03eecbb0`). |
| `Message` | string | `0x03f84878` | Yes | Stringified JSON payload for the event. For `"ExternalLoginFlow"`, must be a JSON string containing the serialized `LaunchAuthConfig` object (see below). Note: this is a JSON **string** containing JSON text, not a nested JSON object. |
| `ProcessContext` | integer | `0x03f84880` | Yes | Extracted as `uint8_t` (`0x00fc7a6a`). Serializer hardcodes `2` (`0x00fc8a1b`, external process context). |
| `Channel` | integer | `0x03f84890` | Yes | Extracted as `uint32_t` (`0x00fc7a87`). Default `0`. |
| `ProcessId` | string | `0x03f84898` | Yes | Base-10 unsigned integer encoded as a JSON **string** (e.g. `"4242"`). Parsed with `unk_2D3E7B0(..., 10)` at `0x00fc7b0d`. Non-numeric strings fail deserialization (`"[FLog::Error] UIThreadNotifier: Process Id cannot be parsed"`, `0x03f84a68`). |

### Inner `Message` JSON (`LaunchAuthConfig`)

For `Event == "ExternalLoginFlow"`, the callback passes `Message` (the inner string) to `LaunchAuthConfig::deserialize` (`sub_FCD490`, `0x00fcd490` to `0x00fcd922`), which parses it as a flat `JSON object -> std::unordered_map<std::string, std::string>` (every value must be a JSON string, validated by `unk_2D43080` at `0x00fcd56f`), then constructs `LaunchAuthConfig` via `sub_FCCE80` (`0x00fcce80` to `0x00fccfdd`).

`sub_FCD930` (`0x00fcd930`) filters the map to the 3 allowed keys (`"code"`, `"state"`, `"userid"`). `sub_FCCE80` extracts:

- `code` (`0x03f851ac`, string, optional in struct, **required** for OAuth PKCE mode `2`)
- `state` (`0x03f851a4`, string, optional in struct, **required** for OAuth PKCE mode `2`)
- `userid` (`0x03f851b4`, string decimal int64, optional in struct, **forbidden** when `code`/`state` are present)

Mode and mutual-exclusion rules in `sub_FCCE80` (`0x00fccf4d` to `0x00fccfdb`):

- Mode `0` (`LaunchAuthConfigType::None`): neither `userid`, `code`, nor `state` is present.
- Mode `1` (`LaunchAuthConfigType::WebLaunchUserId`, `+0x50 = 1`): `userid` is present (`+0x10 != 0`), AND both `code` (`+0x30`) and `state` (`+0x4c`) MUST be absent (`0x00fccfbf..0x00fccfd0`).
- Mode `2` (`LaunchAuthConfigType::ExternalPKCE`, `+0x50 = 2`): `userid` MUST be absent (`+0x10 == 0`), AND **both** `code` (`+0x30 != 0`) AND `state` (`+0x4c != 0`) MUST be present (`0x00fccf53..0x00fccfbb`).
- If `userid` is sent together with `code` and `state`, `sub_FCCE80` jumps to `0x00fccf73`, sets `valid = false`, and logs `"[FLog::Error] Got invalid Launch Auth Config!"` (`0x03f851bc`).
- If any unknown keys remain in the map (`v8 != 0` at `0x00fccfd2`), `valid = false`.

Then `AuthorizationController::handleExternalLogin` (`sub_90D9D0`, `0x0090da36..0x0090da85`) checks:

1. `config.valid == true` (`[ebp-0xa0] != 0`)
2. `config.mode == 2` (`[ebp-0x50] == 2`, i.e., `code` + `state`, no `userid`)
3. `config.state == this->m_expectedState` (`sub_7ECF50` at `0x0090da7b`, comparing against `this + 0x24`, the PKCE `state` generated when Studio opened the `/oauth/v1/authorize` URL).

### Example valid wire payload (exact UTF-8 bytes)

```json
{"SchemaVersion":1,"BuildIdentifier":"https://roblox.in.net-Studio","Event":"ExternalLoginFlow","Message":"{\"code\":\"hw_code_1_1797991276\",\"state\":\"<exact state from authorize URL>\"}","ProcessContext":2,"Channel":0,"ProcessId":"4242"}
```

### Complete string constant table (IDA addresses)

| Address | Literal | Used in |
| --- | --- | --- |
| `0x03f843ac` | `RBX_STUDIO_NS` | `sub_FC5B10` (`0x00fc5b62`), `0x00fc6144` |
| `0x03f84920` | `{}-{}` | `sub_FC7240` (`0x00fc72ee`), `sub_FC7E90` (`0x00fc7eff`), `sub_FC86B0` (`0x00fc8758`) |
| `0x03f84850` | `SchemaVersion` | `sub_FC8950` (`0x00fc8987`), `off_3F849E8[0]` |
| `0x03f84860` | `BuildIdentifier` | `sub_FC8950` (`0x00fc8997`), `off_3F849F4[0]` |
| `0x03f84870` | `Event` | `sub_FC8950` (`0x00fc89c4`), `off_3F849F4[1]` |
| `0x03f84878` | `Message` | `sub_FC8950` (`0x00fc89f1`), `off_3F849F4[2]` |
| `0x03f84880` | `ProcessContext` | `sub_FC8950` (`0x00fc8a1d`), `off_3F849E8[1]` |
| `0x03f84890` | `Channel` | `sub_FC8950` (`0x00fc8a30`), `off_3F849E8[2]` |
| `0x03f84898` | `ProcessId` | `sub_FC8950` (`0x00fc8a99`), `off_3F849F4[3]` |
| `0x03f848a4` | `StudioExternalNotificationImplMessageWriteTimeOut` | FInt registered at `dword_584B184` (default `3000`) |
| `0x03f84a04` | `[FLog::Error] UIThreadNotifier: '{}' key not valid` | `sub_FC7610` (`0x00fc7c87`) |
| `0x03f84a38` | `[FLog::Error] UIThreadNotifier: Not valid json` | `sub_FC7610` (`0x00fc7cd3`) |
| `0x03f84a68` | `[FLog::Error] UIThreadNotifier: Process Id cannot be parsed` | `sub_FC7610` (`0x00fc7b6e`) |
| `0x03f84aa4` | `[FLog::Error] UIThreadNotifier: Failed deserialize bytes` | `sub_FC82B0` (`0x00fc8373`) |
| `0x03f84ae0` | `[FLog::StudioNotificationService] Schema Version mismatch` | `sub_FC82B0` (`0x00fc839d`) |
| `0x03f84b20` | `[FLog::StudioNotificationService] Ignoring message received from different build identifier` | `sub_FC82B0` (`0x00fc8489`) |
| `0x03f84b80` | `[FLog::StudioNotificationService] Running callbacks upon receiving external notification` | `sub_FC82B0` (`0x00fc842d`) |
| `0x03eecbb0` | `ExternalLoginFlow` | `sub_90F540` (`0x0090f66c`), `sub_BFD8E0` (`0x00bfdaf9`) |
| `0x03f851a4` | `state` | `sub_FCCE80` (`0x00fccf0f`), `sub_FCD930` (`0x00fcda3d`), `sub_FCDCB0` (`0x00fcdd51`) |
| `0x03f851ac` | `code` | `sub_FCCE80` (`0x00fccee0`), `sub_FCD930` (`0x00fcda00`), `sub_FCDCB0` (`0x00fcdd0c`) |
| `0x03f851b4` | `userid` | `sub_FCD930` (`0x00fcda77`), `sub_FCDB70` (`0x00fcdb78`), `sub_FCDCB0` (`0x00fcde14`) |
| `0x03f851bc` | `[FLog::Error] Got invalid Launch Auth Config!` | `sub_FCCE80` (`0x00fccf85`) |
| `0x03eec49c` | `roblox-studio-auth` | `sub_FCF3B0` (`0x00fcf3f5`, URI scheme check) |
| `0x03eee3d8` | `oauth/v1/authorizations` | Auth request path |
| `0x03eee434` | `roblox-studio-auth:/` | Embedded OAuth request JSON (`"redirectUri": "roblox-studio-auth:/"`) |
| `0x03eec900` | `ExternalLoginAuthCodeReceived` | `sub_90D9D0` (`0x0090dae0`) |
| `0x03eecb3c` | `AuthTokenManagerFetchInitialTokens` | `sub_90F420` (`0x0090f45a`) |
| `0x03eec8e8` | `AuthenticationSuccess` | `sub_90B3A0` (`0x0090b512`) |
| `0x03eea8bc` | `FetchUserInfo` | `sub_8FE990` (`0x008fea05`) |
| `0x03eea3d8` | `UserInfoSuccessfullyFetched` | `sub_8FF6C0` (`0x008ffa99`) |
| `0x03eea8d4` | `StudioLogin.End.Success` | `sub_8FCAB0` (`0x008fcba7`) |

## 4. Decompiled-code-derived guest flow pseudocode

Every step below corresponds 1:1 to the decompiled functions in `RobloxStudioBeta.exe`:

```cpp
// 1. Startup: NotificationManager creates UIThreadNotifier (sub_FC5B10 @ 0x00fc5b10)
uint32_t pid = getCurrentProcessId();                              // 0x00fc5b2d
auto* notifier = new UIThreadNotifier(                             // sub_FC7240 @ 0x00fc7240
    pid, "RBX_STUDIO_NS", baseUrl, appName, nullptr);
// m_buildIdentifier = fmt::format("{}-{}", baseUrl, appName);     // 0x00fc7304

// 2. Listen on named pipe (UIThreadNotifier::startListening @ 0x00fc7e90)
void UIThreadNotifier::startListening(NotificationManager* mgr) {
    this->m_manager = mgr;                                         // 0x00fc7eb5
    QString serverName = QString::fromStdString(
        fmt::format("{}-{}", this->m_processName, this->m_processId)); // 0x00fc7f05 -> "RBX_STUDIO_NS-<pid>"
    QLocalServer::removeServer(serverName);                        // 0x00fc7f85
    this->m_server = new QLocalServer(this);                       // 0x00fc7fa8
    if (this->m_server->listen(serverName)) {                      // 0x00fc7fc5 -> \\.\pipe\RBX_STUDIO_NS-<pid>
        QObject::connect(this->m_server, &QLocalServer::newConnection,
                         this, &UIThreadNotifier::onNewConnection); // 0x00fc8037 -> sub_FC80E0
    }
}

// 3. Accept connection (UIThreadNotifier::onNewConnection @ 0x00fc80e0)
void UIThreadNotifier::onNewConnection() {
    while (this->m_server->hasPendingConnections()) {              // 0x00fc80f5
        QLocalSocket* sock = this->m_server->nextPendingConnection(); // 0x00fc810a
        if (!sock) continue;
        QObject::connect(sock, &QLocalSocket::disconnected, [sock]() {
            sock->deleteLater();                                   // sub_FC7D70 @ 0x00fc7da4
        });
        QObject::connect(sock, &QIODevice::readyRead, [this, sock]() {
            this->onMessageFromClient(sock);                       // sub_FC7D30 -> sub_FC82B0
        });
    }
}

// 4. Read raw UTF-8 JSON, validate envelope, dispatch (UIThreadNotifier::onMessageFromClient @ 0x00fc82b0)
void UIThreadNotifier::onMessageFromClient(QLocalSocket* sock) {
    if (!sock->isValid()) return;                                  // 0x00fc82f0
    QByteArray raw = sock->readAll();                              // 0x00fc8332 (no framing header)
    sock->disconnectFromServer();                                  // 0x00fc8341

    std::optional<NotificationMsg> msg = deserializeNotification(raw); // sub_FC7610 @ 0x00fc834f
    if (!msg.has_value()) return;                                  // 0x00fc835e
    if (msg->schemaVersion != 1) return;                           // 0x00fc8389
    if (msg->buildIdentifier != this->m_buildIdentifier) return;   // 0x00fc83a7..0x00fc841e

    // Calls registered callbacks for msg->event ("ExternalLoginFlow")
    this->m_manager->dispatch(msg->event, msg->message, msg->meta); // sub_FC6BB0 @ 0x00fc8474
}

// 5. ExternalLoginFlow callback registration (sub_90F540 @ 0x0090f540)
// Registered on AuthorizationController when external login starts.
// Invokes sub_90B9B0 (@ 0x0090b9b0) -> AuthorizationController::handleExternalLogin (sub_90D9D0 @ 0x0090d9d0)

// 6. Parse LaunchAuthConfig and exchange auth code (sub_90D9D0 @ 0x0090d9d0)
bool AuthorizationController::handleExternalLogin(std::string_view message, QPointer<AuthDialog> dlg) {
    if (!dlg) return false;                                        // 0x0090da06
    LaunchAuthConfig cfg = LaunchAuthConfig::deserialize(message); // sub_FCD490 -> sub_FCCE80 @ 0x0090da2e
    // Requires cfg.valid == true, cfg.mode == 2 (code + state, no userid),
    // and cfg.state == this->m_expectedState (sub_7ECF50 @ 0x0090da7b)
    if (!cfg.valid || cfg.mode != 2 || cfg.state != this->m_expectedState)
        return false;

    dlg->onExternalLoginReceived();                                // vtable +0xc0 @ 0x0090dac8
    telemetry("ShowExternalLoginOrRetry", "ExternalLoginAuthCodeReceived"); // 0x0090db15
    this->fetchInitialTokens(cfg.code);                            // sub_90F420 -> sub_90D300 @ 0x0090db59
    QWidget* mainWin = getMainWindow();                            // unk_12D5AD0 @ 0x0090db79
    mainWin->activateWindow();                                     // 0x0090db7d
    mainWin->raise();                                              // 0x0090db85
    return true;
}

// 7. Token exchange -> User info -> Close login dialog -> Start Page
// 7a. sub_90D300 (@ 0x0090d300) exchanges `code` + PKCE verifier for OAuth tokens via AuthTokenManager.
//     On success, callback sub_90D1F0 (@ 0x0090d1f0) -> sub_90B3A0 (@ 0x0090b3a0) emits:
//     RBX::AuthorizationController::authenticationSuccess(bool) (sub_2D81DC0 @ 0x02d81dc0).
// 7b. LoginManager slot sub_8FFD60 (@ 0x008ffd60) -> sub_8FE990 (@ 0x008fe990) starts "FetchUserInfo"
//     via UserContextController::fetchUserInfo (sub_905C40 @ 0x00905c40).
// 7c. On user-info HTTP response, sub_9064B0 (@ 0x009064b0) stores userId/username and emits
//     RBX::Studio::UserContextController::userContextInitialized() (sub_2D83050 @ 0x02d83050).
// 7d. LoginManager slot sub_8FF6C0 (@ 0x008ff6c0) sets authenticated flags (0x008ffa74..0x008ffa78),
//     saves cookies (sub_90F140 -> sub_FDF6C0 @ 0x008ffa91), posts Studio login QEvent (0x008ffb44),
//     emits ILoginManager::loginSuccess(QString username) (sub_2D82B70 @ 0x008ffb8d) and
//     ILoginManager::userAccountInfoAcquired() (sub_2D82DF0 @ 0x008ffbac).
// 7e. ILoginManager::loginSuccess triggers:
//     - sub_8FEE30 -> sub_8FCAB0 (@ 0x008fcab0): calls sub_8FEBA0 (@ 0x008feba0) -> sub_24CFA90
//       (@ 0x024cfa90) to tear down/close the active login dialog controller, logs
//       "StudioLogin.End.Success", and emits LoginManager::userIdSet(bool) (sub_2D829A0 @ 0x02d829a0).
//     - RobloxMainWindow::onLoginSuccess (sub_EC53A0 @ 0x00ec53a0): enables logged-in actions,
//       calls sub_EE5BA0 (@ 0x00ee5ba0) to restore/show the Start Page dock panel
//       (Qtitan::DockPanelManager::restoreDockPanel @ 0x00ee5ca5).
//     - RobloxMainWindow::onUserIdSet (sub_ED5550 @ 0x00ed5550, connected to sub_2D829A0 at 0x00ed77bb):
//       updates Studio settings and Start Page session state.
```

## 5. What our host side sends today versus what the guest expects

### URI shape note (`roblox-studio-auth:/` vs `roblox-studio-auth-in:/`)

`roblox-studio-auth:/` is **not** malformed. In `RobloxStudioBeta.exe` at `0x03eee434`, Studio's own embedded OAuth authorization request template literally specifies `"redirectUri": "roblox-studio-auth:/"`. `roblox-studio-auth-in:/` is the `roblox.in.net` patched scheme variant. Both `src/dom/win32Runner.ts:1524` (`matchWin32ProtocolApp`) and `src/nt/x86hle/robloxAuthPipe.ts:238` (`parseRobloxStudioAuthUri`) already accept `^roblox-studio-auth(?:-in)?:\/+`. The console log at `src/dom/win32Runner.ts:1725` (`trimmedLoc.split('?')[0]`) prints only the prefix before `?` (`roblox-studio-auth-in:/`) to avoid logging the OAuth `code` and `state` in the console.

### Comparison table

| Aspect | What our host side sends today | What decompiled `RobloxStudioBeta.exe` expects | Match? |
| --- | --- | --- | --- |
| Pipe name | `findListeningNamedPipe(/^rbx_studio_ns-\d+$/i)` (`src/nt/x86hle/robloxAuthPipe.ts:363`) matching `\\.\pipe\RBX_STUDIO_NS-<pid>` | `\\.\pipe\RBX_STUDIO_NS-<pid>` (`sub_FC7E90` at `0x00fc7f05` + `0x00fc7fc5`) | Match |
| Wire framing | Raw UTF-8 JSON bytes via `writeNamedPipe(..., { closeAfterWrite: true })` (`src/nt/x86hle/robloxAuthPipe.ts:395`, `src/nt/x86hle/winPipes.ts`) | Raw UTF-8 JSON bytes read in one `QIODevice::readAll()` (`0x00fc8332`), followed by `disconnectFromServer()` (`0x00fc8341`) | Match |
| Outer envelope JSON | `{"SchemaVersion":1,"BuildIdentifier":"<read from heap or inferred>","Event":"ExternalLoginFlow","Message":"<JSON string>","ProcessContext":2,"Channel":0,"ProcessId":"<pid>"}` (`src/nt/x86hle/robloxAuthPipe.ts:265-284`) | Exact 7 keys with types: `SchemaVersion` (int `1`), `ProcessContext` (int), `Channel` (int), `BuildIdentifier` (string matching `this+0x30`), `Event` (string `"ExternalLoginFlow"`), `Message` (string), `ProcessId` (decimal string) (`sub_FC7610` at `0x00fc768e..0x00fc7b0d`, `sub_FC82B0` at `0x00fc8389..0x00fc841e`) | Match |
| Inner `Message` JSON when `userid` is absent | `{"code":"<c>","state":"<s>"}` (`src/nt/x86hle/robloxAuthPipe.ts:247-262`) | `{"code":"<c>","state":"<s>"}` (`sub_FCCE80` at `0x00fccf53..0x00fccfbb`, mode `2`) | Match |
| Inner `Message` JSON when callback URI has `code`, `state`, AND `userid` | `{"code":"<c>","state":"<s>","userid":"<u>"}` (pre-patch behavior; `parseRobloxStudioAuthUri` at `src/nt/x86hle/robloxAuthPipe.ts:236-263` now omits `userid`) | **REJECTED.** `sub_FCCE80` (`0x00fccfbf..0x00fccfd0`) forbids `userid` together with `code` or `state` and logs `Got invalid Launch Auth Config!`. `sub_90D9D0` (`0x0090da43`) requires `mode == 2` (`code` + `state` only, no `userid`). | **MISMATCH 1** |
| Inner `Message` JSON when callback URI has only `code` or only `state` | `parseRobloxStudioAuthUri` (`src/nt/x86hle/robloxAuthPipe.ts:261`, pre-patch `if (!code && !state) return null;`) | **REJECTED.** `sub_FCCE80` (`0x00fccf58..0x00fccfbb`) requires BOTH `code` AND `state` for mode `2`. | **MISMATCH 2** |
| `BuildIdentifier` fallback when heap scan misses | `inferBuildIdentifierFromCommandLine` (`src/nt/x86hle/robloxAuthPipe.ts:347-351`) defaults to `"https://roblox.in.net-Studio"` if `-baseUrl` is missing | Must match `UIThreadNotifier::m_buildIdentifier` (`this + 0x30`) byte-for-byte (`0x00fc83a7..0x00fc841e`). If Studio was launched with a trailing slash, different scheme/host (e.g. `https://www.roblox.in.net`), or different app name, fallback string is silently ignored by `sub_FC82B0` (`0x00fc8489`). | **MISMATCH 3 (fallback risk)** |
| Overlapped `ReadFile` on named pipe after client connects | `src/nt/x86hle/win32Hle.ts` calls `pipes.readHandle(hFile, nBytes)`. When `channel.totalBytesAvailable === 0` and `clientOpen === true`, `winPipes.ts` returns `{ ok: true, data: empty, error: 0 }`, so `win32Hle.ts` writes `ovStatus = 0`, `bytes = 0`, signals `hEvent`, and returns `TRUE` (synchronous 0-byte read) instead of `ERROR_IO_PENDING`. And when `writeToNamedPipeAsClient` writes + closes BEFORE Qt issues `ReadFile`, the bytes sit in `clientToServer`, `ConnectNamedPipe` signals `hEvent`, and Qt's `QWinOverlappedIoNotifier` must wake up and pump `ReadFile` on the `QLocalSocket` handle. | Qt5 `QLocalServer` + `QWindowsPipeReader` uses overlapped `ConnectNamedPipe` (woken via `hEvent`), then creates `QLocalSocket` and issues overlapped `ReadFile` on the accepted server pipe handle, waiting on `lpOverlapped->hEvent` (or completion) to emit `QIODevice::readyRead`. | **MISMATCH 4 (transport timing / overlapped ReadFile)** |
| `runRobloxOAuthAuthorizeFlow` POST body to `/oauth/v1/authorizations` | `src/dom/win32Runner.ts:1752-1757` sends `POST ${parsed.origin}/oauth/v1/authorizations` with `Content-Type: text/plain` and `JSON.stringify(Object.fromEntries(parsed.searchParams))`. If the server returns 200 JSON `{ location: "roblox-studio-auth-in:/?..." }`, `tryDeliverLocation` delivers it to `deliverProtocolUri`. | Studio opens `/oauth/v1/authorize?...` in the browser; the callback URI must contain the exact `state` query parameter from that authorize URL plus a valid `code` that `/oauth/v1/token` accepts with Studio's PKCE `code_verifier`. | Verify `state` round-trip and `/oauth/v1/token` exchange |

### Exact payload bytes comparison

Produced by `src/dom/win32Runner.ts:1723` -> `src/dom/win32Runner.ts:6061` -> `src/nt/x86hle/robloxAuthPipe.ts:388-395`:

```text
// If callback URI is: roblox-studio-auth-in:/?code=C&state=S&userid=123
// Host currently writes:
{"SchemaVersion":1,"BuildIdentifier":"https://roblox.in.net-Studio","Event":"ExternalLoginFlow","Message":"{\"code\":\"C\",\"state\":\"S\",\"userid\":\"123\"}","ProcessContext":2,"Channel":0,"ProcessId":"4242"}

// Guest sub_FCCE80 (0x00fccfbf..0x00fccfd0) REJECTS this because userid + code/state are mutually exclusive.
// Guest expects:
{"SchemaVersion":1,"BuildIdentifier":"https://roblox.in.net-Studio","Event":"ExternalLoginFlow","Message":"{\"code\":\"C\",\"state\":\"S\"}","ProcessContext":2,"Channel":0,"ProcessId":"4242"}
```

## 6. Minimal ready-to-apply host patches

Do not edit `src/dom/win32Runner.ts` here (owned by the login gate agent). Apply these minimal changes when integrating:

### Patch A: `src/nt/x86hle/robloxAuthPipe.ts` (`parseRobloxStudioAuthUri`, lines 236-263)

Justification: `sub_FCCE80` (`0x00fccf4d..0x00fccfd0`) rejects any `LaunchAuthConfig` that sets `userid` alongside `code`/`state`, and `sub_90D9D0` (`0x0090da43`) requires mode `2` (both `code` and `state` present, `userid` absent).

Return logic in `parseRobloxStudioAuthUri` (`src/nt/x86hle/robloxAuthPipe.ts:257-263`):

```ts
	// sub_FCCE80 (0x00fccf53..0x00fccfd0) and sub_90D9D0 (0x0090da43) require
	// ExternalPKCE mode (2): both `code` and `state` must be present and
	// `userid` must be omitted (setting `userid` with `code`/`state` fails
	// validation with "Got invalid Launch Auth Config!").
	if (!code || !state) return null;
	return { code, state };
```

### Patch B: `src/dom/win32Runner.ts` (`deliverProtocolUri` logging, lines 6058-6075)

Justification: `deliverRobloxStudioAuthCallback` returns `{ delivered, pipeName, buildIdentifier, bytesWritten, error, reason }`; logging `pipeName`, `buildIdentifier`, `bytesWritten`, and `reason` in `deliverProtocolUri` (`src/dom/win32Runner.ts:6061`) exposes any `no-listening-pipe` or `BuildIdentifier` mismatch immediately.

```ts
				deliverProtocolUri: (uri: string): boolean => {
					if (disposed || !activeKernel) return false;
					if (spec.id === 'roblox-studio') {
						const res = deliverRobloxStudioAuthCallback(activeKernel, uri);
						if (!res.delivered) {
							console.warn('[win32] Roblox OAuth pipe delivery failed:', res);
						} else {
							console.info(
								'[win32] Roblox OAuth pipe write ok (pipe=%s buildId=%s bytes=%d)',
								res.pipeName,
								res.buildIdentifier,
								res.bytesWritten,
							);
						}
						return res.delivered;
					}
					return false;
				},
```

## 7. How the holyWisp open replica should accept and deliver it

To match real `RobloxStudioBeta.exe` 1:1 on both sides:

1. **OAuth callback redirect (server -> host/browser)**:
   - Accept `GET /oauth/v1/authorize?...` (and `POST /oauth/v1/authorizations`) with Studio's `state`, `code_challenge`, `code_challenge_method=S256`, `redirect_uri`, `client_id`, `scope`.
   - Redirect (`302 Location`) or return JSON `{ "location": "roblox-studio-auth:/?code=<auth_code>&state=<exact_state>" }` (or `roblox-studio-auth-in:/?code=<auth_code>&state=<exact_state>`).
   - Do **not** include `userid` in the PKCE callback query string (or strip it before building `Message`).
   - Preserve `state` verbatim (RFC 3986 percent-encoded in the query string, decoded with `decodeURIComponent`, never turning `+` into space).
2. **Named-pipe server (open replica Studio binary)**:
   - Listen on `\\.\pipe\RBX_STUDIO_NS-<pid>` (`QLocalServer::listen("RBX_STUDIO_NS-" + pid)`).
   - Store `BuildIdentifier = "<baseUrl>-<appName>"` (for example `"https://roblox.in.net-Studio"`).
   - On `newConnection` -> `nextPendingConnection()` -> `readyRead`: read all raw UTF-8 bytes in one `readAll()` (no framing prefix/delimiter), then `disconnectFromServer()`.
   - Parse JSON and require all 7 envelope fields with exact types:
     - `SchemaVersion` (int, must be `1`)
     - `BuildIdentifier` (string, must equal local `BuildIdentifier`)
     - `Event` (string, `"ExternalLoginFlow"`)
     - `Message` (string containing JSON `{"code":"...","state":"..."}`)
     - `ProcessContext` (int, `2`)
     - `Channel` (int, `0`)
     - `ProcessId` (decimal string, e.g. `"4242"`)
   - Parse `Message` as a JSON object of string values, validate that `code` and `state` are both non-empty strings, `userid` is absent, and no unknown keys exist, then verify `state == expectedPkceState`.
   - Exchange `code` + PKCE `code_verifier` at `/oauth/v1/token`, fetch user info, emit `authenticationSuccess` -> `userContextInitialized` -> `loginSuccess` -> `userIdSet`, close the login popup, and activate/raise the main window onto the Start Page.
