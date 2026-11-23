# D-Bus session bus and upstream xfconfd on wasm32

Status: **working under Node and in headless Chromium on 2026-11-22.** A real
D-Bus message bus runs in the browser runtime, upstream xfconfd 4.21.2 owns
`org.xfce.Xfconf` on it with its perchannel-xml backend, and upstream
`xfconf-query` plus a libxfconf client set, read, list, reset and monitor
settings over it. The settings survive an xfconfd restart, a restart of every
module, and (in Chromium) a page reload, through IndexedDB. This replaces the
`BLOCKED xfconf_init: Cannot spawn a message bus without a machine-id` result
in [`XFCE_XFCONF_WASM.md`](XFCE_XFCONF_WASM.md) and
[`XFCE_DEPS_WASM.md`](XFCE_DEPS_WASM.md). No machine-id file, fake bus or
stubbed D-Bus call is involved: every message is authenticated, marshalled,
routed and dispatched by upstream GLib code.

## What runs, and what is ours

| Piece | Source | Changed? |
| --- | --- | --- |
| Message bus (`GDBusDaemon`: Hello, names, matches, routing, signals) | GLib 2.86.0 `gio/gdbusdaemon.c` | patched copy, see below |
| D-Bus address parsing and transports | GLib 2.86.0 `gio/gdbusaddress.c` | patched copy, adds `wasm:` |
| GDBus (SASL auth, marshalling, worker thread, proxies, name watching) | GLib 2.86.0 `libgio-2.0.a` | no |
| `xfconfd`, perchannel-xml backend | Xfconf 4.21.2 | no, Meson objects relinked |
| `xfconf-query` | Xfconf 4.21.2 | no, Meson object relinked |
| `libxfconf-0`, `libxfce4util` | Xfconf 4.21.2, libxfce4util 4.21.0 | no |
| `gdbus-wasm-transport.c` (pipe streams, byte pump, `wasm:` connect) | vibeOS | new |
| `gdbus-wasm-bus.c` (bus process `main`, stream intake, lock policy) | vibeOS | new |
| `dbus-wasm-host.mjs` (process launcher, MessagePort router, IDBFS/NODEFS) | vibeOS | new |
| `xfconf-probe.c` (libxfconf test client, public API only) | vibeOS | new |

Every program is its own Emscripten module instance, so each one is a process
with its own memory, file descriptors and GLib state: `gdbus-wasm-bus`,
`xfconfd`, and one fresh `xfconf-query` or `xfconf-probe` instance per
command, exactly as a shell would run them. All modules link
`-sPROXY_TO_PTHREAD`, so upstream `main ()` and `g_main_loop_run ()` run
unchanged on a pthread while the browser thread stays free for the bridge.

## Choice of bus: GLib's GDBusDaemon

GLib 2.86.0 still ships `gio/gdbusdaemon.c` (the bus behind `gdbus-daemon` on
Windows), and `gio/meson.build:632` compiles it into every `libgio-2.0.a`,
including the canonical wasm32 archive. It implements:

- `Hello` with unique names `:1.N`, `NameAcquired`/`NameLost`, and
  `NameOwnerChanged` for unique and well-known names;
- `RequestName` with `ALLOW_REPLACEMENT`, `REPLACE_EXISTING` and
  `DO_NOT_QUEUE`, owner queues, `ReleaseName`, owner hand-over on disconnect;
- `GetNameOwner`, `NameHasOwner`, `ListNames`, `ListQueuedOwners`, `GetId`,
  `ListActivatableNames` (empty), `ReloadConfig` (no-op);
- `AddMatch`/`RemoveMatch` with `type`, `sender`, `interface`, `member`,
  `path`, `path_namespace`, `destination`, `arg0namespace`, `argN`, `argNpath`
  and `eavesdrop`;
- unicast routing with sender rewriting and serial preservation,
  `ServiceUnknown` errors for unowned destinations, and signal broadcast to
  matching clients.

Not implemented upstream: activation (`StartServiceByName` answers only for
running names, there is no auto-start), `UpdateActivationEnvironment`,
`GetConnectionUnixUser`/`ProcessID` (always an error), security policy,
resource limits, `BecomeMonitor`, and the `org.freedesktop.DBus` properties.

The alternative, upstream dbus-daemon, would mean cross-compiling libdbus and
`bus/` and then writing a new `DBusTransport`/`DBusServer` pair for streams,
replacing its fork/exec activation helper (no `fork` in wasm), feeding it a
config file with policy, and carrying a second D-Bus implementation next to
the GDBus that every XFCE and GTK client already links. GDBusDaemon needs
two small patches, is the same GLib every module links, and covers all bus
semantics Xfconf, GTK and the XFCE session use, apart from activation.

## Transport

```text
 xfconf-query module            JS host (one page)              bus module
 ------------------            ------------------              ----------
 GDBus client                                                  GDBusDaemon
   | g_bus_get_sync ()                                              ^
   | DBUS_SESSION_BUS_ADDRESS=wasm:bus=session                      | GDBus server side
   v (patched gdbusaddress.c)                                       | (SASL server)
 _g_dbus_wasm_transport_connect ()                         _g_dbus_daemon_wasm_add_stream ()
   | pipe pair = GUnixInput/OutputStream                            ^  bus thread, control pipe
   | out pipe --> pump thread --> Module.dbusWasm.output ()         |
   |                               MessagePort  ---> port.onmessage -> gdbus_wasm_fd_write ()
   | in pipe  <-- gdbus_wasm_fd_write () <-- port.onmessage  <--- pump thread <-- out pipe
```

- **Address.** `wasm:bus=NAME[,guid=GUID]`. The patched `gdbusaddress.c`
  accepts it in `g_dbus_is_supported_address ()` and resolves it in
  `g_dbus_address_connect ()` by calling `_g_dbus_wasm_transport_connect ()`.
  Everything else in GDBus is untouched, so `g_bus_get_sync ()`,
  `g_bus_own_name ()`, `g_bus_watch_name ()` and `GDBusProxy` work as is.
- **Streams.** Each direction is a POSIX pipe wrapped as
  `GUnixInputStream`/`GUnixOutputStream` in a `GSimpleIOStream`. Emscripten
  7.0.1 PIPEFS supports blocking `poll ()` from pthreads, which is what
  `GUnixInputStream` and the GDBus worker need. When the bus runs in the same
  module the two pipe pairs are simply crossed (local path, exercised by
  `gdbus-wasm-bus selftest --self-test`); otherwise one pump thread per
  module forwards readable pipes to JS, and the JS host writes incoming bytes
  into the other pipe.
- **Authentication** is the real GDBus SASL exchange. The bus offers what its
  `GDBusAuthObserver` allows; pipes carry no peer credentials, so GDBus does
  not offer EXTERNAL and the client negotiates ANONYMOUS. Captured with
  `G_DBUS_DEBUG=authentication`:

  ```text
  CLIENT: didn't send any credentials
  CLIENT: writing 'AUTH\r\n'
  CLIENT: WaitingForReject, read 'REJECTED EXTERNAL ANONYMOUS'
  CLIENT: Mechanism 'EXTERNAL' says it is not supported
  CLIENT: writing 'AUTH ANONYMOUS 474442757320302e31\r\n'
  CLIENT: WaitingForOK, read 'OK 5e33ed0473e5275f7e375b686b035ea5'
  CLIENT: writing 'BEGIN\r\n'
  CLIENT: Done, authenticated=1
  ```

  The page origin is the security boundary: every module on the bus belongs
  to the same single-user session. A per-module identity could later use
  `DBUS_COOKIE_SHA1` with a keyring the host hands to trusted modules.

### MessagePort interface for other modules

This is the interface for GTK clients split into separate modules or
Workers. The router lives in the page (`DBusWasmRouter` in
`dbus-wasm-host.mjs`). A connection is one `MessageChannel`:

- The bus module registers with `router.registerBus (name, accept)` when its
  C side calls `Module.dbusWasm.busReady (name)`. `accept (port)` calls the
  exported `gdbus_wasm_bus_accept (id)`, which returns the fd the host writes
  incoming bytes to and starts pumping the bus's replies as bridge `id`.
- A client module calls `Module.dbusWasm.connect (bus, id, fd)` from
  `_g_dbus_wasm_transport_connect ()`; the router returns a port whose peer
  it has already given to the bus.
- Messages in both directions are `ArrayBuffer`s with raw D-Bus stream bytes
  (the SASL lines, then marshalled messages; no extra framing), in order, or
  the string `'eof'` once that direction has ended. A side that receives
  `'eof'` closes its write fd, which GDBus sees as the peer vanishing; the
  bus then drops the client's names and emits `NameOwnerChanged`. A module
  that exits sends `'eof'` on all its ports.
- A module in a Worker needs only a local `Module.dbusWasm` whose `connect`
  asks the page for a port (`postMessage` with a transferred `MessagePort`)
  and whose `output`/`eof` post to it; the bus side does not change.
- C exports used by the host: `gdbus_wasm_bus_accept`, `gdbus_wasm_fd_write`,
  `gdbus_wasm_fd_close`, `gdbus_wasm_raise` (signal delivery, used for
  SIGTERM to xfconfd).

There is no flow control: PIPEFS buffers without limit on blocking fds and
ports queue messages. File descriptor passing is not supported (GDBus passes
fds only over `GUnixConnection`).

## Persistence

`dbus-wasm-host.mjs` mounts the xfconfd config directory
(`XDG_CONFIG_HOME=/home/xfce/.config`) before `main ()`:

- Node: `NODEFS` on `.parity/dbus-wasm/node-state`, so xfconfd's own
  `fopen`/`fsync`/`rename` reach the host disk directly.
- Browser: `IDBFS`, loaded with `FS.syncfs (true)` behind a run dependency
  before `main ()`, saved with `FS.syncfs (false)` every second and when the
  module exits. The perchannel-xml backend writes 5 s after the last change
  (`WRITE_TIMEOUT`) and on shutdown; SIGTERM through `gdbus_wasm_raise ()`
  runs upstream's signal pipe, quits the main loop and flushes.

OPFS was not used: Emscripten exposes it only as a WasmFS backend, and the
GLib, Xfconf and GTK archives are built for the default JS filesystem.

## Build and test

```sh
cd /home/dev/src/vibeos
bash wasm/xfce/build-gtk3-broadway.sh                 # once, canonical GLib prefix
bash wasm/xfce/dbus-wasm/build-dbus-wasm.sh           # about 25 s clean at -j4
node wasm/xfce/dbus-wasm/smoke-dbus-node.mjs          # --verbose for module output
node wasm/xfce/dbus-wasm/smoke-dbus-browser.mjs       # --keep to leave the page served
```

`build-dbus-wasm.sh --dry-run` checks the toolchain, the `libgio-2.0.a` pin,
the archive pins and that the GLib patch applies to its pinned result. The
build extracts and builds libxfce4util and Xfconf with unmodified Meson in
`.parity/dbus-wasm/` (archives copied from `.parity/xfce-deps/sources/` when
present, otherwise fetched; SHA-256 checked either way), compiles the two
patched GLib files with the exact compile command of the canonical libgio
(from `xfce-demo/build/glib-wasm-devbox/compile_commands.json`), and links
four modules into `.parity/dbus-wasm/www/` (each about 2.1 MB of wasm). The
patched objects come before `libgio-2.0.a` on the link line and define every
symbol of the members they replace, so the archive copies are never pulled
in; a duplicate would fail the link.

Link flags that matter: `-pthread -sPROXY_TO_PTHREAD=1 -sEXIT_RUNTIME=1
-sPTHREAD_POOL_SIZE=8 -sEMULATE_FUNCTION_POINTER_CASTS=1
-sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@20 -sMODULARIZE=1
-sEXPORT_ES6=1 -sENVIRONMENT=web,worker,node -lidbfs.js -lnodefs.js -O1
-sASSERTIONS=0`. Assertions are off because Emscripten 7.0.1 resolves
pending asynchronously proxied `poll ()` calls after `exit ()` and the
assertion build aborts on `_emscripten_run_js_on_main_thread_done` called
after runtime exit; the call itself only wakes a thread that is already gone.

The browser smoke serves the directory with COOP/COEP, starts its own
Playwright Chromium (`~/.cache/ms-playwright/chromium-1255`) headless on CDP
port 9413 (`DBUS_CDP_PORT`) with a scratch profile under `.parity/dbus-wasm/`
that it deletes afterwards, loads `?phase=first` (which deletes the IndexedDB
store first), then navigates to `?phase=second`, so every module, the router
and all memory filesystems are gone and only IndexedDB remains.

### Results

Node (`node-smoke.txt`; identical under Node 20.19.2 and 24.19.0, INFO detail
lines omitted):

```text
PASS bus: GDBusDaemon (GLib 2.86.0) serving wasm:bus=session
PASS bus before xfconfd: UNIQUE :1.0 | NAMES :1.0 | NOOWNER org.xfce.Xfconf org.freedesktop.DBus.Error.NameHasNoOwner | PING org.xfce.Xfconf org.freedesktop.DBus.Error.ServiceUnknown
PASS xfconfd owns org.xfce.Xfconf as :1.3 (after 2 GetNameOwner polls)
PASS bus routes to xfconfd: NAMES :1.3 :1.5 :1.1 org.xfce.Xfconf | OWNER org.xfce.Xfconf :1.3 | PING org.xfce.Xfconf ok
PASS libxfconf set 10 typed properties (bool, int, uint, uint64, double, string, string list, mixed array, uint16 array, int16 array)
PASS property-changed delivered to a second libxfconf client: 10 properties in 10 signals
PASS libxfconf typed read back: 14 checks, no failures
NOTE upstream libxfconf: xfconf_channel_set_property (XfconfUint16 65000, XfconfInt16 -1234) stored 0 and 0, client logged 2 GLib criticals (g_value_get_uint/int on an Xfconf type)
NOTE upstream xfconf-query -t uint16 -s 65000: exit 0, reads back 0
PASS property listing after modify and reset: /panel/count 12345678901, /panel/plugins [1,launcher], /panel/ratio 0.500000, /panel/size 30, /panel/visible true
PASS upstream xfconf-query create, get, typed set, array, modify, reset, list
NOTE xfconf-query -l before the first save: ["Channels:"]
PASS channel listing after the timed save: vibeos-cli, vibeos-gvalue16, vibeos-test
PASS xfconf-query -m (second subscriber) saw 8 changes: set: /panel/size (28), set: /panel/name (Panel 1), set: /panel/visible (true), set: /panel/ratio (0.500000), set: /panel/count (12345678901), set: /panel/plugins ((null)), set: /panel/size (30), reset: /panel/name
PASS xfconfd SIGTERM exit 0, vibeos-test.xml 1187 bytes in the persistent store
PASS xfconfd restart (:1.29): typed values and /panel/size=30 reloaded from XML
PASS NameOwnerChanged seen by g_bus_watch_name: VANISHED org.xfce.Xfconf, APPEARED org.xfce.Xfconf :1.3, VANISHED org.xfce.Xfconf, APPEARED org.xfce.Xfconf :1.29
INFO phase 2: new router, bus and xfconfd over the same NODEFS directory
PASS bus: GDBusDaemon (GLib 2.86.0) serving wasm:bus=session
PASS xfconfd owns org.xfce.Xfconf as :1.1 (after 1 GetNameOwner polls)
PASS bus routes to xfconfd: NAMES :1.3 :1.1 org.xfce.Xfconf | OWNER org.xfce.Xfconf :1.1 | PING org.xfce.Xfconf ok
PASS after full restart (vibeos-test.xml 1187 bytes from the persistent store): 14 typed checks pass, /panel/size=30, channels vibeos-cli, vibeos-gvalue16, vibeos-test
PASS same-module transport: in-process client :1.0 on wasm:bus=selftest, bus id 0dd7acaff0f69fd259fd11516b036115, names [:1.0]
NOTE TRANSFORM uint16->string transformable=1 ok=1 result=(null)
NOTE TRANSFORM string->uint16 transformable=1 ok=1 result=0
PASS no GLib criticals or warnings in 167 module log lines besides the two upstream uint16/int16 ones
PASS 20 checks passed, 0 failed in 9.2 s under Node v20.19.2
```

Chromium (`browser-smoke.txt`): the same phase one lines, then after the
navigation:

```text
INFO page load ?phase=second
PASS bus: GDBusDaemon (GLib 2.86.0) serving wasm:bus=session
PASS xfconfd owns org.xfce.Xfconf as :1.1 (after 1 GetNameOwner polls)
PASS bus routes to xfconfd: NAMES :1.3 :1.1 org.xfce.Xfconf | OWNER org.xfce.Xfconf :1.1 | PING org.xfce.Xfconf ok
PASS after full restart (vibeos-test.xml 1187 bytes from the persistent store): 14 typed checks pass, /panel/size=30, channels vibeos-cli, vibeos-gvalue16, vibeos-test
PASS no uncaught page errors and no GLib criticals or warnings besides the two upstream uint16/int16 ones
PASS 19 checks passed, 0 failed in 8.8 s in Chrome/159.0.8154.6 (headless, CDP port 9413)
```

Both runs are stable over repeated runs. About 6 s of each run is the wait
for the backend's timed save before the channel listing.

## GLib patches

`wasm/xfce/dbus-wasm/patch-glib-dbus-wasm.py` copies the files from the
pinned `xfce-demo/upstream/glib` (GLib 2.86.0, never modified) into
`.parity/dbus-wasm/glib-patched/`, refuses to run unless inputs and results
match their pins, and writes a unified diff next to each result.

| File | Input SHA-256 | Patched SHA-256 | Purpose |
| --- | --- | --- | --- |
| `gio/gdbusaddress.c` | `af8b1f5fce7ea523e0071d00b9762e7afffc48ec5315eb524717892899421d95` | `1fc31ced4c4aa5f9c914340e983902b475c167084a107f3ea93e9fb2d67073d2` | `wasm:` transport (validation and connect), under `__EMSCRIPTEN__` |
| `gio/gdbusdaemon.c` | `60a1595054c6c672dc25e3d88b1bd9d2a6c1194e9dc4b4ee97b0d47855dc4490` | `c94916c2545b7df92bfe3ec75e772ff36d85345449eb0d56a2264d24746046f0` | no listener for `wasm:` buses, `_g_dbus_daemon_wasm_add_stream ()`, router lock (all under `__EMSCRIPTEN__`); ListNames and ListQueuedOwners fixes (unconditional) |

Patcher script SHA-256 at the time of writing:
`5ad1d67e45eec1c119a3d3d19e25a4ed5d530e4ffbca7fb7ec405eafd24e1123` (the
output pins above are the authoritative check). `_g_dbus_daemon_wasm_add_stream ()`
mirrors GDBusServer's `on_run ()`: `g_dbus_connection_new ()` with
`AUTHENTICATION_SERVER | AUTHENTICATION_ALLOW_ANONYMOUS |
DELAY_MESSAGE_PROCESSING`, then the daemon's own `on_new_connection ()` and
`g_dbus_connection_start_message_processing ()`.

## Upstream issues found

1. **GDBusDaemon ListNames returns garbage** (GLib 2.86.0, still in GLib
   main on 2026-11-22). `handle_list_names ()` collects
   `g_hash_table_get_values_as_ptr_array ()` of `clients` and `names`, whose
   values are `Client` and `Name` structs, and sends them as strings: the bus
   logged `g_variant_new_string(): requires valid UTF-8` and replied with an
   empty list. The keys are the names. Fixed in the patch.
2. **GDBusDaemon ListQueuedOwners** reads the `NameOwner` entries of
   `name->queue` as `Client` structs and omits the primary owner. Fixed.
3. **GDBusDaemon thread safety.** `filter_function ()` routes in the GDBus
   worker thread and reads `daemon->clients`, `daemon->names` and the match
   lists, while `client_new ()`, `client_free ()` and the method handlers
   change them in the bus thread, without a lock. This applies on Windows
   too. The patch adds a recursive lock: the bus thread holds it except while
   polling (`g_main_context_set_poll_func ()` in `gdbus-wasm-bus.c`), and the
   router takes it around `route_message ()`. GLib main has since added
   filter removal in `client_free ()`, which this copy does not carry.
4. **Xfconf `register_transforms ()` direction: real.** In
   `common/xfconf-types.c`, `gvalue_from_short ()` reads a standard type and
   writes an Xfconf 16-bit value, and `short_from_gvalue ()` does the
   opposite, but `register_transforms ()` registers
   `g_value_register_transform_func (gtype, types[i], gvalue_from_short)` and
   `(types[i], gtype, short_from_gvalue)`, each the reverse of what the
   function handles. Both functions then fall into their `default: return;`
   branch. Observed: `uint16->string transformable=1 ok=1 result=(null)` and
   `string->uint16 transformable=1 ok=1 result=0` (the destination was preset
   to 1 and GLib reinitializes it before calling the transform). This is
   plain C with no wasm dependency; swapping the two function arguments is the
   fix. It was not run on a native build.
5. **libxfconf sends a single XfconfUint16/XfconfInt16 GValue as 0.**
   `xfconf_gvalue_to_gvariant ()` maps them to D-Bus `q`/`n` and calls
   GLib's `g_dbus_gvalue_to_gvariant ()`, which reads them with
   `g_value_get_uint ()`/`g_value_get_int ()`; those reject the Xfconf
   fundamental types (`g_value_get_uint: assertion 'G_VALUE_HOLDS_UINT
   (value)' failed`) and return 0. This affects
   `xfconf_channel_set_property ()` with such a value and `xfconf-query -t
   uint16`/`-t int16`. The array API (`xfconf_channel_set_array ()`, used by
   the GdkColor/GdkRGBA bindings) converts 16-bit values to uint/int first
   and works. The smoke reports this as NOTE, not PASS.
6. Upstream behavior, not defects: `xfconf-query -l` lists channels from the
   `*.xml` files on disk, so a channel appears only after the first timed
   save; and a libxfconf client that exits without running its main loop
   repeats its in-flight `SetProperty` calls synchronously in
   `xfconf_cache_finalize ()`, which makes xfconfd signal array properties a
   second time (scalars compare equal and are not signalled again). The
   probe's watcher therefore counts distinct properties.

## Bridging the vibeOS HTML desktop's Xfconf model later

`src/dom/xfconf.ts` (`XfconfStore`) keeps typed channels whose names and
property paths mirror upstream (`xsettings`, `xfwm4`, `xfce4-panel`,
`xfdesktop`, `xfce4-keyboard-shortcuts`), validates every value, persists to
`localStorage` (`vibeos.xfconf.v1`) and notifies subscribers with
`XfconfChange { channel, path, value, previous, source }`. A bridge, not
implemented here and with no change to `src/dom`, could work like this:

- Run `gdbus-wasm-bus` and `xfconfd` in the page (or a Worker) at desktop
  start, with the IDBFS store as the single source of truth, and import the
  current `localStorage` document once into xfconfd (one `SetProperty` per
  value, typed by the schema: `number` fields need an explicit int, uint or
  double choice per path, arrays map to `av`).
- Give the DOM side a D-Bus client. Either a small wasm module linking
  libxfconf that exposes `get`/`set`/`reset` and forwards
  `PropertyChanged`/`PropertyRemoved` to JS, or a JS GDBus-wire client on a
  router port; the first reuses libxfconf's cache semantics unchanged.
- Keep `XfconfStore` as the typed front end: `set ()` validates, then calls
  `SetProperty`; incoming `PropertyChanged` signals become `XfconfChange`
  with a new `source` such as `'xfconfd'`, so native XFCE programs (xfwm4
  settings, panel, xfsettingsd) and the HTML desktop stay in sync both ways.
- `resetProperty`/`resetChannel` map to `ResetProperty (channel, path,
  recursive)`; the `storage` event path for other tabs becomes unnecessary
  once xfconfd is the shared store, though only one page may own the
  IndexedDB store at a time (a second tab would need its own session or a
  SharedWorker bus).

## Files

- `wasm/xfce/dbus-wasm/build-dbus-wasm.sh`: pinned, resumable build.
- `wasm/xfce/dbus-wasm/patch-glib-dbus-wasm.py`: GLib patcher with pins.
- `wasm/xfce/dbus-wasm/gdbus-wasm-transport.{c,h}`: `wasm:` transport and pump.
- `wasm/xfce/dbus-wasm/gdbus-wasm-bus.c`: bus process.
- `wasm/xfce/dbus-wasm/dbus-wasm-host.mjs`: process launcher and router.
- `wasm/xfce/dbus-wasm/dbus-wasm-scenario.mjs`: shared end-to-end scenario.
- `wasm/xfce/dbus-wasm/xfconf-probe.c`: libxfconf client probe.
- `wasm/xfce/dbus-wasm/smoke-dbus-node.mjs`, `smoke-dbus-browser.mjs`,
  `www/index.html`: Node and Chromium drivers and the test page.
- Outputs in `.parity/dbus-wasm/` (ignored): `www/` (modules and page),
  `glib-patched/` (patched sources and diffs), `node-state/`,
  `node-smoke.txt`, `browser-smoke.txt`, `node-log.txt`, `browser-log.txt`
  (all module output), `logs/`.

## What remains

1. **Activation.** GDBusDaemon has none, so xfconfd must be started before
   its clients, as the smoke does. A session start script (xfce4-session's
   job) or host-side activation from the `.service` files (spawn the module
   on `ServiceUnknown` and queue the call) is needed for XFCE components that
   rely on auto-start.
2. **Integration.** The modules are standalone under `.parity/`; they are not
   part of the vibeOS app, `npm run build`, or the concurrent multi-module GTK
   work, which can connect through the MessagePort interface above.
3. **Workers.** The router runs on the page thread; the Worker forwarding
   described above is designed but untested.
4. **Upstream reports** for issues 1 to 5, and a backport of GLib main's
   `client_free ()` filter removal.
5. **Callback ABI.** Like the other ports, modules need
   `-sEMULATE_FUNCTION_POINTER_CASTS`.
6. Flow control, fd passing and peer credentials are absent by design of the
   pipe transport.
