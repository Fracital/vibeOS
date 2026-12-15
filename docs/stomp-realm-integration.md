# vibeOS StompRealm and VM integration design

Date: 2026-12-14
Repository: `vibeOS` (`~/src/vibeos`)
Upstream spec: `~/src/powermouse/docs/stomp-final-stage.md`

## Goals

1. Let `vibeOS` use `StompRealm` (TC39 ShadowRealm) and `StompVM` (`node:vm` semantics) for isolated app execution (Electron `BrowserWindow` preload/renderer sandboxes, Node `vm` scripts, and browser-in-OS webview containers).
2. Enforce **zero overhead** on `vibeOS` boot, idle memory, and bundle size:
   - Zero eager imports on `vibeOS` startup (lazy dynamic import only when an app requests a realm, VM context, or virtual viewport).
   - Zero background workers or timers when no isolated app is running.
   - Zero global prototype patching on the `vibeOS` desktop host `window` or `document`.
3. Provide complete DOM virtualization and CSS separation between `vibeOS` desktop chrome and guest apps, and between sibling guest apps.

## Integration boundaries

### 1. Electron / Node `vm` compatibility layer

- `vibeOS` apps that call `node:vm` (`vm.createContext`, `vm.runInContext`, `vm.runInNewContext`, `new vm.Script(...)`) or Electron `contextBridge` / isolated preload scripts bind to a thin adapter (`src/runtime/stompRealmAdapter.ts` or equivalent module in `vibeos`).
- Each guest window/preload gets its own `StompRealm` with:
  - Isolated intrinsics (`Object`, `Array`, `Function`, `Promise`).
  - Controlled `fetch` / `WebSocket` / `WebTransport` routed through `vibeOS`'s configured `holyWisp` endpoint (or virtual loopback filesystem/IPC).
  - Callable membrane bridging Electron `ipcRenderer` / `contextBridge.exposeInMainWorld` without leaking host object prototypes.
- Closing a `vibeOS` app window calls `realm.dispose()`, immediately cancelling guest timers, aborting in-flight network streams, and freeing memory.

### 2. Virtualized app viewports (no iframes)

- Web apps and Electron `BrowserWindow` renderers inside `vibeOS` can mount into `<stomp-viewport>` (closed Shadow DOM + `adoptedStyleSheets` + `contain: layout style paint`) instead of nested `<iframe>` elements.
- Guest CSS cannot affect the `vibeOS` panel, window manager, or sibling app windows; `vibeOS` theme CSS cannot leak into guest apps.
- Background or minimized `vibeOS` windows freeze their Stomp Worker slot automatically to keep CPU and thread count minimal.

### 3. Zero-overhead verification criteria

- Booting `vibeOS` without opening a Stomp-isolated app loads `0` bytes of `stomp-vdom` or `stomp-devtools`, spawns `0` Stomp workers, and adds `0 ms` to desktop startup.
- Opening and closing 10 isolated realms/viewports returns active worker count, timer count, and ShadowRoot count to `0`.
