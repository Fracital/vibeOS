# Native notifyd port status (2026-11-25)

Upstream: xfce4-notifyd 0.9.7, 9031cd94, the exact revision used by the
wasm build. Source is staged in this worktree's private
.parity/xfce4-notifyd-9031cd94. The settings dialog remains the wasm program.

## Integration

The component exports port.ts for NativePortRegistry. It replaces
xfce4-notifyd and owns org.freedesktop.Notifications and org.xfce.Notifyd
on a dedicated existing DBusClient peer. The host evaluates
native-notifyd=1 and native-all=1; native-notifyd=0 overrides native-all.
The default is off. The registry and runtime have been exercised using
the real JS bus and injected platform/view adapters.

The page popup root, kernel-backed platform services, staged native
worker/page entry and guarded session startup remain owned by port-vgtk
and the respective shared-file owners. The bus activation suppression
for enabled names remains owned by js-dbus-bus. Do not suppress the wasm
daemon until the native start has succeeded. No shared files were edited
by this component.

## Validation

From the worktree root (the main checkout supplies the existing tsc):

```sh
TSC=/home/dev/src/vibeos/node_modules/.bin/tsc
mkdir -p .parity/notifyd-dbus
git archive claude/js-dbus-bus wasm/xfce/dbus-wasm | tar -x -C .parity/notifyd-dbus
"$TSC" --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution Bundler --allowImportingTsExtensions src/xfce/notifyd/*.ts
node --test src/xfce/notifyd/model.test.mjs src/xfce/notifyd/wire.test.mjs
mkdir -p .parity/notifyd-registry
printf '{"type":"commonjs"}\n' > .parity/notifyd-registry/package.json
"$TSC" --strict --skipLibCheck --target ES2022 --module CommonJS --moduleResolution Node --rewriteRelativeImportExtensions --rootDir src --outDir .parity/notifyd-registry src/xfce/notifyd/port.ts src/vgtk/platform/nativePorts.ts
node --test src/xfce/notifyd/tests/registry.test.cjs
```

20/20 Node tests pass (17 model, 1 actual wire, 2 registry). Wire tests
used bus branch 511da87. For the isolated DOM checks, use lil xan
approval before the browser run and keep the slot:

```sh
"$TSC" --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution Bundler --rewriteRelativeImportExtensions --rootDir src --outDir .parity/notifyd-browser/compiled src/xfce/notifyd/notifyd.view.ts
/home/dev/.cache/vibeos-coord/slot browser node src/xfce/notifyd/tests/browserSmoke.mjs
```

22/22 checks passed in Chromium headless shell and 22/22 in Firefox
against vgtk 8bf2f26. The fixture injects a display popup host, not the
real desktop WM. The shared native-port runtime contract at 15f88b3 is
merged locally. Full shell 18/18, session 12/12 and GTK WM smoke on
both browsers remain unrun: production boot/host wiring is not ready.

## Remaining parity work

- SQLite log.sqlite and icon-cache migration/storage: history filtering,
  queue, read/unread/delete/truncate and D-Bus log methods exist behind
  an injected LogStorage. No persistence backend is installed and no
  substitute database is written. Startup rejects logging enabled
  without storage. The settings dialog can still enable logging later;
  the native service cannot persist those entries until a backend lands.
  Existing wasm history stays untouched.
- ThemeEngine.loadComponent for xfce-notify-4.0/gtk.css: default component
  declarations and geometry are present, but full component GTK theme
  conversion/loading is not wired. Theme notifications currently pass
  the name to the view. No visual parity claim.
- GtkLabel hyperlink markup and activate-link signal accepted by vgtk;
  merge when implemented and test actual link activation and safe routing.
  The current markup sanitizer allows HTTP(S) and mailto only.
- Sound hooks, exact GLib Unicode application matching, exact Gtk/GDK
  size allocation, per-monitor timer/hover lifetime and slide animation
  parity require follow-up. Raw image hints validate an explicit size
  cap before allocation. Malformed action arrays are bounded rather than
  following undefined upstream behavior.
- Verify real xfconf signals, native/wasm activation exclusion, actual
  notifications from guest processes, live settings and notification
  history in integrated session. Do not promote native-notifyd to default
  until both browsers pass all three full gates.

No dependencies added, no master push, no deployment.
