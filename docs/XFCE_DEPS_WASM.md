# Upstream XFCE support libraries on wasm32 (plan step P0B)

Status: November 23, 2026. Real upstream libxfce4util, Xfconf
(libxfconf-0), garcon (garcon-1 and garcon-gtk3-1), libxfce4ui
(libxfce4ui-2 and libxfce4kbd-private-3) and libxfce4windowing
(libxfce4windowing-0 and libxfce4windowingui-0) build as wasm32 static
archives with Emscripten 7.0.1 against GTK 3.24.53 Broadway. libxfce4ui and
libxfce4windowing carry one pinned patch each that adds a `broadway`
backend option; libxfce4windowing gets a real Broadway backend (window
list, state, actions, monitors, seat, applications) that is proven in
Chromium by a tasklist built only on the libxfce4windowing public API.
libxfce4ui also builds its XSMP session client `XfceSMClient` against the
real wasm32 libSM and libICE, and a GTK program using it registers with
upstream xfce4-session in Chromium (`XfceSMClient on Broadway` below).
Unmodified upstream xfce4-session and xfce4-panel are configured against
the result and stop at their own X11/Wayland check; a diagnostic build past
that check names what comes next. xfce4-panel with its own pinned patch is
built and run live in Chromium by a separate stage
(`docs/XFCE_PANEL_WASM.md`). Nothing in this step uses invented
pkg-config files, stub symbols, no-op window APIs or host (x86) libraries.

| Library | Version | Result |
| --- | --- | --- |
| libxfce4util-1.0 | 4.21.0 | PASS, built and runtime smoke |
| libxfconf-0 (+ xfconf-query) | 4.21.2 | PASS, built and runtime smoke; the D-Bus service is BLOCKED |
| gtk+-3.0 (staged, Broadway) | 3.24.53 | PASS, link check through the staged `.pc` files |
| libxfce4ui-2 (+ libxfce4kbd-private-3) | 4.21.9 | PASS with `patches/libxfce4ui-4.21.9-broadway.patch`, Node smoke |
| XfceSMClient (in libxfce4ui-2, with libSM 1.2.6 and libICE 1.1.2) | 4.21.9 | PASS, Node smoke and a live session client of xfce4-session in Chromium (`wasm/xfce/smclient-wasm/`) |
| garcon-1 | 4.21.0 | PASS, parses the upstream `xfce-applications.menu` |
| garcon-gtk3-1 | 4.21.0 | PASS, GarconGtkMenu type and properties under Node |
| libxfce4windowing-0 + libxfce4windowingui-0 | 4.20.7 | PASS with `patches/libxfce4windowing-4.20.7-broadway.patch` and the Broadway backend, 17 Chromium checks |
| xfce4-session | `f6e8535b` | BLOCKED, `meson.build:134` X11/Wayland check |
| xfce4-panel | `e801d6e2` | unmodified: BLOCKED, `meson.build:97` X11/Wayland check; with `patches/xfce4-panel-e801d6e2-broadway.patch`: PASS, live in Chromium (`docs/XFCE_PANEL_WASM.md`) |

## Source pins

All archives come from archive.xfce.org. Each SHA-256 is checked by the
script before extraction. The contents of the garcon, libxfce4ui and
libxfce4windowing archives were also compared file by file with the
gitlab.xfce.org snapshot of the matching tag: the sources are identical
(the libxfce4windowing release adds only autotools output and two generated
headers). All five projects declare GPL-2.0-or-later in Meson; the library
source headers sampled carry LGPL notices (libxfce4util, xfconf, garcon and
libxfce4ui: version 2 or later; libxfce4windowing: version 2.1 or later).

| Project | Archive | SHA-256 | Tag commit |
| --- | --- | --- | --- |
| libxfce4util 4.21.0 | `xfce/libxfce4util/4.21/libxfce4util-4.21.0.tar.xz` | `205677cb96b778e5079eeac80f3a636d2a909b08fcf2aa05bfe4513c69c27f29` | `af5f49d889cb55483c36ca8b20f11913da26b325` |
| xfconf 4.21.2 | `xfce/xfconf/4.21/xfconf-4.21.2.tar.xz` | `99aa4366e909ba7b9f746aba48b610b9e9d2933aeb283c7fa5f37a7c3dc7a3a6` | `a6f0a7aa9073f9d8a0935cee73c0da52b6e49660` |
| garcon 4.21.0 | `xfce/garcon/4.21/garcon-4.21.0.tar.xz` | `3acc3f6b81059199f4e6646da7b6ca39edf84ea90dd3ff87088ffca6aa108269` | `8ffd94b7c6a392501ed66e4c44dcf3b539079caa` |
| libxfce4ui 4.21.9 | `xfce/libxfce4ui/4.21/libxfce4ui-4.21.9.tar.xz` | `d2072e0c3c27e39e1c38050c660f34806e34e8b1abba660684db586f8c4f7142` | `9e5b8a1efbd887821d451bb68d582bdeee2c5e7b` |
| libxfce4windowing 4.20.7 | `xfce/libxfce4windowing/4.20/libxfce4windowing-4.20.7.tar.bz2` | `01320b279648ab5b13263f8d260bc5958be599e1eaac77c4503598dfcf96c8bb` | `e288652b65a103c64161307281116b838c5df643` |

These are the newest releases on November 22, 2026. libxfce4windowing has
no 4.21 series yet; 4.20.7 is its latest release.

The garcon smoke also uses three desktop entries from the sibling
xfce-demo checkouts (xfce4-panel `e801d6e2`, xfce4-session `f6e8535b`),
pinned by SHA-256 in the script, and `xfce4-about.desktop.in` from the
libxfce4ui 4.21.9 archive.

Further pins checked by the script before anything is built:

| Input | Pin |
| --- | --- |
| `wasm/xfce/patches/libxfce4ui-4.21.9-broadway.patch` | SHA-256 `18cdd2e7d89ace182a58ffcebf497b288f68aac388a1b81889dc6d770d3ba92d` |
| `wasm/xfce/patches/libxfce4windowing-4.20.7-broadway.patch` | SHA-256 `d5e80ad6fef5b77916a25d32ddad4c4a3a7c649f22f72f5f4b011cdc43faef2f` |
| `xfce-demo/upstream/gtk3/gdk/broadway/broadway-protocol.h` (copied into libxfce4windowing) | SHA-256 `be974a2a0f4f2ae48e8cc5aea156749faa3bdbd7518330181c2af783eaeb7391` |
| xfce4-session (xfce-demo checkout, exported with `git archive`) | commit `f6e8535b698fa8ade9ba8c304920131bbf4b1b4e` |
| xfce4-panel (xfce-demo checkout, exported with `git archive`) | commit `e801d6e2c99fb599a882041fe1f10dc2a52097c8` |
| Debian `gettext_0.23.1-2_amd64.deb` (host `msgfmt`, stage 7 only) | SHA-256 `25293e75989db79a1d4a6b942674b0e7243da54a0985f8d9df1b345d255d262b` |

libxfce4ui's `XfceSMClient` links the wasm32 X.Org libraries of
`wasm/xfce/session-wasm/build-session-wasm.sh` stage 1 (xorgproto 2026.1,
libICE 1.1.2 with the vibeOS wasm Xtrans transport, libSM 1.2.6; pinned and
signature-checked there, `docs/XFCE_SESSION_WASM.md`), read from
`.parity/xfce-session-wasm/prefix` (`XFCE_XORG_PREFIX` overrides it). The
libxfce4ui stage marker holds a fingerprint of `sm.pc`, `ice.pc` and the
`X11/SM` and `X11/ICE` headers, so a changed X.Org build rebuilds it.

The libxfce4windowing backend sources in `wasm/xfce/xfw-broadway/` are part
of this repository; the stage marker of the libxfce4windowing build holds
a fingerprint of them, the patch and both protocol headers, so any change
rebuilds it.

## Shared GTK and libffi patches

Every vibeOS program links one GTK and one libffi, so fixes that all of
them need live in those two shared builds, not in per-app workarounds.

**GTK: Broadway keymap.**
`wasm/xfce/patches/gtk-3.24.53-broadway-keymap-consumed-modifiers.patch`
(SHA-256 `77b03f4e39af89fbcb8137e62c846dcca6eaaceee2da95ab6a9a40c6e4ad1c21`,
against `gdk/broadway/gdkkeys-broadway.c` SHA-256
`711ae21dd3af398de0e039829591d99000998a0b5af75936bfb730daf7858607` of GTK
commit `f90db0289333c52b86b08060d6c5ee49742adb28`).
`gdk_broadway_keymap_translate_keyboard_state ()` never wrote
`*consumed_modifiers`, and `_gtk_key_hash_lookup ()` passes an
uninitialized local for it, so stack garbage decided which modifiers a key
binding ignored: plain letters matched `<Alt>` mnemonics and opened menus,
Ctrl+S acted as the Alt+S mnemonic. The patch sets it to 0 (Broadway
translates every key at level 0 of group 0). `build-gtk3-broadway.sh`
exports the pinned GTK commit with `git archive` to
`.parity/xfce-gtk3-build/gtk-src-<id>` (the xfce-demo checkout is never
edited), checks the patch SHA-256, applies it, checks the patched line and
builds `gtk-build-<id>`, where the build id is a hash of the commit and
the patch pins. `gtk-build` is a symlink replaced by one rename, so links
that run meanwhile see the old or the new tree (the first time, the
earlier unpatched `gtk-build` directory was exchanged with the symlink and
kept as `gtk-build-before-<time>`). `build-xfce-deps.sh --gtk-stage` then
restages `.parity/xfce-deps/gtk-stage` from the new `gtk-build` (one
`renameat2 (RENAME_EXCHANGE)`, previous copy in `gtk-stage.previous`) and
reruns the GTK pkg-config link smoke. The patched
`gdkkeys-broadway.c.o` in `libgdk-3.a` has one more store in that
function than the unpatched one.

**GTK: accelerator map saved with one write.**
`wasm/xfce/patches/gtk-3.24.53-accel-map-save-one-write.patch` (SHA-256
`193b727f34c208d42d650ba4917b4da0aa946dbe3f06ca73bc2a26e0ea857bf1`,
against `gtk/gtkaccelmap.c` SHA-256
`5a55e8778bc583183fdac1c053c4ef9030cf090fdbeced4461473be7c9da208e` of the
same commit), applied second by `build-gtk3-broadway.sh`.
`gtk_accel_map_save_fd ()` wrote the header and then one `write ()` per
accelerator path. In the vibeOS session each `write ()` is a request to the
page's file system that also moves the generation other processes' cached
lookups depend on, so xfce4-terminal, Mousepad and Thunar saved their
`accels.scm` with one request per line. The patch builds the file in the
header's `GString` and writes it once; the bytes are the same.

**libffi: function pointer cast emulation.**
`wasm/xfce/patches/libffi-3.8.1-wasm-fpcast-emu.patch` (SHA-256
`6cd68b4972654f2e8bf98310346488e84bbd136ac7e3bb5e19c3b8436e57ac4d`,
against `src/wasm/ffi.c` SHA-256
`f7162ea0c5a2ecf4769be6c61bcad9e61cb38894817aba69ebdbe35d0961d3e7` of
libffi v3.8.1, commit `de7afe7aa9e8ab7ac36429428a7222caae1e7988`). GLib's
`g_cclosure_marshal_generic ()` calls signal handlers through
`ffi_call ()`. In programs linked with `-sEMULATE_FUNCTION_POINTER_CASTS`
every function table entry is a Binaryen thunk that takes exactly
`max-func-params` i64 arguments (24 for the GTK programs here, 20 for some
helpers) and returns an i64, and stock libffi called it with the C values,
which failed with "Cannot convert ... to a BigInt" on the first signal
without a C marshaller. The patched `ffi_call ()` reads the parameter count
of the table entry of a one-argument probe function at run time; when it
is not 1, the program uses the emulation and the count is that program's
`max-func-params` (`FFI_WASM_FPCAST_EMU_PARAMS`), so the target is called
in the thunk ABI (each i32 zero-extended, f32 and f64 bit patterns as
integers, zero padding) and the i64 result is converted back. Programs
without the emulation behave as before, so one archive serves every link.
`wasm/xfce/build-libffi-wasm.sh` exports the pinned commit, applies the
patch, configures it as `xfce-demo/tooling/build-native-deps.sh` does,
proves it under Node with `wasm/xfce/libffi-fpcast-smoke.c` (direct
`ffi_call ()` without the emulation and with max-func-params 20 and 24, and
a GObject signal through the generic marshaller; the unpatched archive
must fail the same test as a control) and only then replaces
`xfce-demo/build/prefix/lib/libffi.a` and
`.parity/xfce-gtk3-build/merged-prefix/lib/libffi.a`, each with one
rename. The unpatched archive (SHA-256
`789b14950f26181c79e279411cf38a4e77a137738ae43abba8136ebf9922582e`) is
kept in `.parity/libffi-wasm/original/`; the installed one is
`b3e206f7ba9e449938801ee2587d224d74af50244f5392db47e3b3c27560ff34`
(`.parity/libffi-wasm/installed.sha256`). Nothing in xfce-demo links
libffi today, and xfce-demo's own build tree is not touched. Thunar's
build no longer builds a private libffi; it checks that the shared archive
has this SHA-256. In Chromium the panel smoke proves it a second time:
Panel Preferences > Items > Move Down emits
`XfceItemListStore::before-move-item`, which has no C marshaller.

## Commands

```bash
bash wasm/xfce/build-gtk3-broadway.sh      # prerequisite, canonical target prefix
bash wasm/xfce/build-libffi-wasm.sh       # shared libffi with the fpcast-emu patch
bash wasm/xfce/build-xfce-deps.sh --gtk-stage   # restage GTK after a GTK rebuild
bash wasm/xfce/session-wasm/build-session-wasm.sh --stage=1   # prerequisite, wasm32 libICE and libSM
bash wasm/xfce/build-xfce-deps.sh --dry-run
bash wasm/xfce/build-xfce-deps.sh
bash wasm/xfce/xfw-broadway/build-xfw-broadway.sh     # Broadway tasklist demo
node wasm/xfce/xfw-broadway/smoke-xfw-broadway.mjs   # 17 checks in headless Chromium
bash wasm/xfce/smclient-wasm/build-smclient-wasm.sh   # XfceSMClient proof (needs the whole session build)
node wasm/xfce/smclient-wasm/smoke-smclient-browser.mjs   # live with xfce4-session, CDP port 9417
```

`--dry-run` checks the toolchain, the canonical prefix, the GTK archives,
the fixture fingerprints and every cached archive SHA-256, prints the plan
and exits without extracting or compiling. The full run fetches any missing
archive, verifies it, and builds in `.parity/xfce-deps/` (ignored by git).
Finished stages leave markers in `prefix/.vibeos-stages/` (the staged GTK
copy in `.stage-gtk-stage`) so reruns skip them; deleting a marker rebuilds
that stage from a fresh extraction. The markers of the patched stages
(libxfce4ui, garcon, libxfce4windowing) hold a fingerprint of their inputs
instead, so a changed patch or backend source rebuilds them and everything
after them. A clean run takes about 75 seconds at `-j4` (about 90 seconds
when libxfce4ui and the stages after it rebuild, 45 seconds once the stages
are complete, because stage 7 always reruns). The script exits non-zero on
any `FAIL` or `UNEXPECTED` result, and zero when every library is PASS or
BLOCKED as documented here.

**Other builds link against the prefix while this one runs** (the panel,
session and settings builds, the xfw-broadway demo), so the script never
installs into it directly:

- Meson configures every project with `--prefix=.parity/xfce-deps/prefix`,
  so every compiled-in path names the live prefix, and installs with
  `meson install --destdir .parity/xfce-deps/staging`, into
  `staging/<absolute path of the prefix>`. That staging prefix starts as a
  copy of the live one.
- The `.pc` files are the only installed files that name their own prefix.
  They are rewritten to the staging path for this run (so the smokes and
  the later stages use what was just built) and back before the swap; the
  swap is refused if any text file in the staging prefix still names the
  staging path afterwards.
- Only a run without `FAIL` or `UNEXPECTED` replaces the live prefix, with
  one `renameat2 (RENAME_EXCHANGE)` (`mv --exchange`, coreutils 9.5 or
  later), and then deletes the old one. A failed run leaves the live prefix
  untouched and keeps the staging prefix for inspection.
- Stage 7 builds its diagnostics in a new `diagnostic-runs/<time>-<pid>/`;
  `diagnostic` is a symlink replaced by a rename after the prefix swap (the
  first such run exchanges it with the old `diagnostic/` directory). The
  previous run is kept, older ones are deleted.
- Re-extracted sources (`src/`) replace the old tree with
  `mv --exchange`, and `pkgconfig-tools/gdk-pixbuf-2.0.pc` and
  `host-tools/bin/msgfmt` are written to a new file and renamed, because
  the panel, session and settings builds read them.

Layout under `.parity/xfce-deps/`: `sources/` (verified archives), `src/`
(extracted copies, patched where documented, and the `git archive` exports
of xfce4-session and xfce4-panel), `build-*/` (Meson trees), `prefix/`
(installed wasm32 archives, headers and `.pc` files), `gtk-stage/`,
`smoke/` (Emscripten `.js` and `.wasm`), `host-tools/` (the extracted
Debian gettext and the `msgfmt` wrapper), `pkgconfig-tools/` (the
gdk-pixbuf-2.0 tool-variable copy), `diagnostic` (symlink to the published
run in `diagnostic-runs/`: stage 7 builds past the backend check; never
installed), `staging/` (only during a run, or after a failed one) and
`logs/`.

### Target environment

- `PKG_CONFIG_LIBDIR` is only `prefix/lib/pkgconfig`, `gtk-stage/lib/pkgconfig`,
  `.parity/xfce-gtk3-build/pkgconfig-tools` and
  `.parity/xfce-gtk3-build/merged-prefix/lib/pkgconfig`. `PKG_CONFIG_PATH`
  and the system paths are empty, so no host library can be found.
- Meson uses `/home/dev/src/xfce-demo/tooling/emscripten.cross`,
  `--wrap-mode=nofallback`, `-Ddefault_library=static`,
  `-Dprefer_static=true`, `-Dc_args=-pthread` and
  `-Dc_link_args=-pthread -sEMULATE_FUNCTION_POINTER_CASTS=1
  -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@20`. The programs
  these projects build (`xfconf-query`, `xfce-desktop-item-edit`,
  `xfce-open`, the libxfce4ui tests) link the static archives and GTK, so
  they need both of the last two settings.
- Host programs are used only as code generators: Debian
  `glib-compile-resources` 2.84.4 (from the GTK build's `host-tools`), the
  GLib Python scripts `glib-genmarshal` and `glib-mkenums`, and each
  project's bundled `xdt-gen-visibility` (the libxfce4util copy for the git
  exports, which ship none). Stage 7 adds Debian `msgfmt` 0.23.1 (pinned
  package, extracted under `host-tools/`, run through a wrapper that sets
  `LD_LIBRARY_PATH` and `GETTEXTDATADIR` to the extracted tree; only on
  `PATH` in stage 7, so the earlier libraries are built exactly as
  documented without it) and the host `/usr/bin/gdk-pixbuf-csource`
  (Debian `libgdk-pixbuf2.0-bin` 2.42.12), which xfce4-session reads from
  the `gdk_pixbuf_csource` variable of `gdk-pixbuf-2.0.pc`. The canonical
  `.pc` names the wasm32 `.js` program there, so stage 7 puts a copy of it
  in `pkgconfig-tools/` that differs only in that line (the script checks
  that the diff is exactly that line), the way `build-gtk3-broadway.sh`
  handles `glib-compile-resources` in `gio-2.0.pc`.
- Every object in `prefix/lib/*.a` was checked with `file`: all are
  `WebAssembly (wasm) binary module`.
- Smokes link with `-pthread -sPTHREAD_POOL_SIZE=4 -sSTACK_SIZE=1048576
  -sASSERTIONS=2 -sEMULATE_FUNCTION_POINTER_CASTS=1
  -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@20
  -sALLOW_MEMORY_GROWTH=1 -sERROR_ON_UNDEFINED_SYMBOLS=1` and the
  `pkg-config --static` flags of the library under test.

### Staged GTK pkg-config

The GTK 3.24.53 Broadway build only compiles archives; it has no install
tree and no `gtk+-3.0.pc` on a usable prefix. Stage 3 reads GTK's own
`gtk-build/meson-info/intro-installed.json`, copies exactly the files that
`meson install` would put under `include/gtk-3.0/`, the real `libgtk-3.a`
and `libgdk-3.a`, and GTK's generated `gtk+-3.0.pc`, `gdk-3.0.pc`,
`gtk+-broadway-3.0.pc`, `gdk-broadway-3.0.pc` and `gtk+-unix-print-3.0.pc`
into `.parity/xfce-deps/gtk-stage/`. Only the `prefix=` line of each `.pc`
is rewritten. `gtk-stage/archives.sha256` records the staged archives, and
the script prints a NOTE if `gtk-build` has been rebuilt since. The
`gtk-build` tree itself is only read. `gdk-x11-3.0.pc` and
`gdk-wayland-3.0.pc` do not exist and are not created.

`wasm/xfce/gtk-pkgconfig-smoke.c` links against
`pkg-config --static gtk+-3.0` alone with undefined symbols fatal, which
proves the staged files name the real archives and the real dependency
closure:

```text
PASS gtk 3.24.53 types=GtkWindow,GtkMenu
```

Linking libgtk-3.a with `-sEMULATE_FUNCTION_POINTER_CASTS=1` fails in
Binaryen's `--fpcast-emu` with `Fatal: max-func-params needs to be at least
17`; the script raises the limit to 20 with `BINARYEN_EXTRA_PASSES`.

## Results

Exact summary of a clean run (`.parity/xfce-deps/run.log`):

```text
PASS libxfce4util-1.0 4.21.0: PASS xfceutil=4.21 replace=vibeOS-desktop utf8=vibeOS-☃
PASS libxfconf-0 4.21.2: PASS xfconf uint16=4242 copy=4242 int16=-1234 types=XfconfUint16,XfconfInt16; xfconf-query 4.21.2
BLOCKED libxfconf-0 service (session D-Bus): xfconf_init: Cannot spawn a message bus without a machine-id: Unable to load /home/dev/src/xfce-demo/build/prefix/var/lib/dbus/machine-id or /etc/machine-id: Failed to open file “/home/dev/src/xfce-demo/build/prefix/var/lib/dbus/machine-id”: No such file or directory
PASS staged gtk+-3.0 (targets=broadway): PASS gtk 3.24.53 types=GtkWindow,GtkMenu
PASS libxfce4ui-2 + libxfce4kbd-private-3 4.21.9 (Broadway): PASS libxfce4ui 4.21.9 scale=16x8 lucent-alpha=127 xfwm4-features=80 close="Close window" too-new="Libxfce4ui version too old (major mismatch)" dialog-ui=3465B
PASS XfceSMClient (libxfce4ui-2 4.21.9, Requires: sm >= 1.2.3 ice >= 1.0.10; libSM 1.2.6, libICE 1.1.2 from /home/dev/src/vibeos/.parity/xfce-session-wasm/prefix): type=XfceSMClient connected=0 no-manager="Failed to connect to the session manager: SESSION_MANAGER environment variable not defined" no-listener="Failed to connect to the session manager: Could not open network socket"; live: node wasm/xfce/smclient-wasm/smoke-smclient-browser.mjs
NOT BUILT (X11 only, as upstream without X11): XfceClipboardManager, XfceShortcutsGrabber (XGrabKey)
PASS garcon-1 4.21.0: PASS garcon 4.21.0 menu=Xfce submenus=13 items=5 separators=5
PASS garcon-gtk3-1 4.21.0: PASS garcon-gtk3-1 type=GarconGtkMenu parent=GtkMenu properties=6/6 menu-property=GarconMenu
PASS libxfce4windowing-0 + libxfce4windowingui-0 4.20.7 with the Broadway backend (6 backend objects; Requires: gio-unix-2.0 >= 2.72.0 gtk+-3.0 >= 3.24.10 gdk-broadway-3.0 >= 3.24.10; runtime: node wasm/xfce/xfw-broadway/smoke-xfw-broadway.mjs)
BLOCKED xfce4-session f6e8535b: xfce4-session-f6e8535b/meson.build:134:2: ERROR: Problem encountered: At least one of the X11 and Wayland backends must be enabled
DIAGNOSTIC xfce4-session without the backend check: 40 C objects compiled, 0 compile and 2 link steps failed; built: libxfce4session-client/libxfce4session-client-1.a libxfsm/libxfsm.a settings/xfce4-session-settings.wasm xfce4-session-logout/xfce4-session-logout.wasm xfsm-shutdown-helper/xfsm-shutdown-helper.wasm (not installed, not a PASS)
  xfce4-session/xfce4-session.js: wasm-ld: error: prefix/lib/libxfce4windowing-0.a(xfw-broadway-connection.c.o): undefined symbol: broadway_wasm_client_stream
  settings/xfce4-session-settings.js: emcc: error: '/home/dev/src/xfce-demo/toolchains/emsdk/upstream/bin/wasm-opt --fpcast-emu --pass-arg=max-func-params@20 settings/xfce4-session-settings.wasm -o settings/xfce4-session-settings.wasm --mvp-features --enable-threads --enable-bulk-memory --enable-bulk-memory-opt --enable-call-indirect-overlong --enable-multivalue --enable-mutable-globals --enable-nontrapping-float-to-int --enable-reference-types --enable-sign-ext' failed (returned 1)
  undefined: broadway_wasm_client_stream
  undefined: broadway_wasm_pump_daemon
DIAGNOSTIC libxfce4session-client-1 4.21.2-dev built by the xfce4-session diagnostic; the xfce4-panel diagnostic uses its uninstalled .pc
BLOCKED xfce4-panel e801d6e2: xfce4-panel-e801d6e2/meson.build:52:25: ERROR: Dependency "libxfce4session-client-1" not found, tried pkgconfig
BLOCKED xfce4-panel e801d6e2 given the diagnostic libxfce4session-client-1: xfce4-panel-e801d6e2/meson.build:97:2: ERROR: Problem encountered: At least one of the X11 and Wayland backends must be enabled
DIAGNOSTIC xfce4-panel without the backend check: 80 C objects compiled, 0 compile and 14 link steps failed; built: common/libpanel-common.a libxfce4panel/libxfce4panel-2.0.a migrate/migrate.wasm wrapper/wrapper-2.0.wasm (not installed, not a PASS)
  plugins/actions/libactions.so: wasm-ld: error: wasm/xfce/../../.parity/xfce-gtk3-build/merged-prefix/lib/libexpat.a(xmlparse.c.o): relocation R_WASM_TABLE_INDEX_SLEB cannot be used against symbol `malloc`; recompile with -fPIC
  panel/xfce4-panel.js: wasm-ld: error: prefix/lib/libxfce4windowing-0.a(xfw-broadway-connection.c.o): undefined symbol: broadway_wasm_client_stream
  plugins/applicationsmenu/libapplicationsmenu.so: wasm-ld: error: wasm/xfce/../../.parity/xfce-gtk3-build/merged-prefix/lib/libexpat.a(xmlparse.c.o): relocation R_WASM_TABLE_INDEX_SLEB cannot be used against symbol `malloc`; recompile with -fPIC
  plugins/clock/libclock.so: wasm-ld: error: wasm/xfce/../../.parity/xfce-gtk3-build/merged-prefix/lib/libexpat.a(xmlparse.c.o): relocation R_WASM_TABLE_INDEX_SLEB cannot be used against symbol `malloc`; recompile with -fPIC
  plugins/directorymenu/libdirectorymenu.so: wasm-ld: error: wasm/xfce/../../.parity/xfce-gtk3-build/merged-prefix/lib/libexpat.a(xmlparse.c.o): relocation R_WASM_TABLE_INDEX_SLEB cannot be used against symbol `malloc`; recompile with -fPIC
  plugins/launcher/liblauncher.so: wasm-ld: error: wasm/xfce/../../.parity/xfce-gtk3-build/merged-prefix/lib/libexpat.a(xmlparse.c.o): relocation R_WASM_TABLE_INDEX_SLEB cannot be used against symbol `malloc`; recompile with -fPIC
  plugins/pager/libpager.so: wasm-ld: error: wasm/xfce/../../.parity/xfce-gtk3-build/merged-prefix/lib/libexpat.a(xmlparse.c.o): relocation R_WASM_TABLE_INDEX_SLEB cannot be used against symbol `malloc`; recompile with -fPIC
  plugins/separator/libseparator.so: wasm-ld: error: wasm/xfce/../../.parity/xfce-gtk3-build/merged-prefix/lib/libexpat.a(xmlparse.c.o): relocation R_WASM_TABLE_INDEX_SLEB cannot be used against symbol `malloc`; recompile with -fPIC
  plugins/showdesktop/libshowdesktop.so: wasm-ld: error: wasm/xfce/../../.parity/xfce-gtk3-build/merged-prefix/lib/libexpat.a(xmlparse.c.o): relocation R_WASM_TABLE_INDEX_SLEB cannot be used against symbol `malloc`; recompile with -fPIC
  plugins/systray/libsystray.so: wasm-ld: error: wasm/xfce/../../.parity/xfce-gtk3-build/merged-prefix/lib/libexpat.a(xmlparse.c.o): relocation R_WASM_TABLE_INDEX_SLEB cannot be used against symbol `malloc`; recompile with -fPIC
  plugins/tasklist/libtasklist.so: wasm-ld: error: wasm/xfce/../../.parity/xfce-gtk3-build/merged-prefix/lib/libexpat.a(xmlparse.c.o): relocation R_WASM_TABLE_INDEX_SLEB cannot be used against symbol `malloc`; recompile with -fPIC
  plugins/windowmenu/libwindowmenu.so: wasm-ld: error: wasm/xfce/../../.parity/xfce-gtk3-build/merged-prefix/lib/libexpat.a(xmlparse.c.o): relocation R_WASM_TABLE_INDEX_SLEB cannot be used against symbol `malloc`; recompile with -fPIC
  migrate/migrate.js: emcc: error: '/home/dev/src/xfce-demo/toolchains/emsdk/upstream/bin/wasm-opt --fpcast-emu --pass-arg=max-func-params@20 migrate/migrate.wasm -o migrate/migrate.wasm --mvp-features --enable-threads --enable-bulk-memory --enable-bulk-memory-opt --enable-call-indirect-overlong --enable-multivalue --enable-mutable-globals --enable-nontrapping-float-to-int --enable-reference-types --enable-sign-ext' failed (returned 1)
  wrapper/wrapper-2.0.js: emcc: error: '/home/dev/src/xfce-demo/toolchains/emsdk/upstream/bin/wasm-opt --fpcast-emu --pass-arg=max-func-params@20 wrapper/wrapper-2.0.wasm -o wrapper/wrapper-2.0.wasm --mvp-features --enable-threads --enable-bulk-memory --enable-bulk-memory-opt --enable-call-indirect-overlong --enable-multivalue --enable-mutable-globals --enable-nontrapping-float-to-int --enable-reference-types --enable-sign-ext' failed (returned 1)
  undefined: broadway_wasm_client_stream
  undefined: broadway_wasm_pump_daemon
SEE xfce4-panel e801d6e2 with patches/xfce4-panel-e801d6e2-broadway.patch: wasm/xfce/xfce-panel-wasm/build-xfce-panel-wasm.sh, live in Chromium: node wasm/xfce/xfce-panel-wasm/smoke-xfce-panel.mjs (docs/XFCE_PANEL_WASM.md)
```

### libxfce4util 4.21.0

Unmodified Meson build (`-Dintrospection=false -Dvala=disabled
-Dgtk-doc=false -Dvisibility=false`). The existing
`wasm/xfce/xfce-util-smoke.c` runs `xfce_str_replace`,
`xfce_utf8_strndup` and `xfce_version_string`. This replaces the older
probe's `/tmp` build against `xfce-demo/build/prefix` with a persistent
build against the canonical merged prefix.

### Xfconf 4.21.2

Unmodified Meson build (`-Dtests=false -Dgsettings-backend=false`, no
introspection, Vala or gtk-doc). It installs `libxfconf-0.a` and builds
`xfconf-query` and `xfconfd`. `wasm/xfce/xfconf-types-smoke.c` checks the
GValue table of the `XfconfUint16` and `XfconfInt16` fundamental types and
`xfconf_array_free()`, then calls the real `xfconf_init()`, which needs a
session bus and reports the BLOCKED line above. `xfconf-query --version`
also runs under Node. The daemon and bus situation is unchanged from
`docs/XFCE_XFCONF_WASM.md`: there is no browser D-Bus broker.

Observation, not a wasm defect: `g_value_transform()` from `XfconfUint16`
to `gchararray` leaves the string NULL (`NOTE xfconf uint16->string
transform=(null)` in the smoke log). By code reading,
`common/xfconf-types.c:register_transforms()` registers
`gvalue_from_short` for short to standard type and `short_from_gvalue` for
standard to short, the reverse of what each function handles, so the same
happens on native builds. This was not verified on a native build.

### garcon 4.21.0

Built after libxfce4ui, so both garcon-1 and garcon-gtk3-1 come out of one
Meson run. Upstream's top-level `meson.build` calls
`dependency('libxfce4ui-2')` unconditionally, although only the
`garcon-gtk/` subdirectory (garcon-gtk3-1) uses it; `garcon/` (garcon-1)
depends only on GLib, GIO, GObject, GThread and libxfce4util. It also
always installs `data/xfce/*.directory` through `i18n.merge_file()`, which
requires host `msgfmt`, and the build host has no gettext. The script
applies one patch to its extracted copy (never to an upstream checkout);
the optional libxfce4ui-2 lookup does not hide a missing garcon-gtk,
because the script requires `libgarcon-gtk3-1.a` and its smoke. Shown
with context trimmed; the exact unified diff is embedded in the script:

```diff
--- a/meson.build
+++ b/meson.build
@@ -31,7 +31,9 @@
 gobject = dependency('gobject-2.0', version: dependency_versions['glib'])
 gthread = dependency('gthread-2.0', version: dependency_versions['glib'])
 gtk = dependency('gtk+-3.0', version: dependency_versions['gtk'])
-libxfce4ui = dependency('libxfce4ui-2', version: dependency_versions['libxfce4ui'])
+# vibeOS wasm32: garcon-1 does not use libxfce4ui; only garcon-gtk does.
+libxfce4ui = dependency('libxfce4ui-2', version: dependency_versions['libxfce4ui'],
+                        required: false)
 libxfce4util = dependency('libxfce4util-1.0', version: dependency_versions['xfce4'])
@@ -152,7 +154,12 @@
-subdir('data' / 'xfce')
+# vibeOS wasm32: translated .directory files need host msgfmt (gettext).
+if find_program('msgfmt', required: false).found()
+  subdir('data' / 'xfce')
+endif
 subdir('garcon')
-subdir('garcon-gtk')
+if libxfce4ui.found()
+  subdir('garcon-gtk')
+endif
```

`gtk+-3.0` stays required and is satisfied by the staged Broadway GTK. No
garcon C source is changed. Tests are disabled (`-Dtests=false`) because
upstream links them against garcon-gtk3-1.

`wasm/xfce/garcon-menu-smoke.c` embeds an XDG tree at `/xdg`: upstream
`data/xfce/xfce-applications.menu`, the upstream `data/xfce/*.desktop.in`
files as `.directory` entries (untranslated; `msgfmt` only adds
translations), and four upstream application entries. It sets
`garcon_set_environment("XFCE")`, loads `garcon_menu_new_applications()`
and walks the layout. Output (seven empty category submenus elided as `...`):

```text
menu file /xdg/config/menus/xfce-applications.menu
menu Xfce
  ----
  ----
  menu Settings
    ----
    item About Xfce [xfce4-about.desktop] exec=xfce4-about
    item Panel [panel-preferences.desktop] exec=xfce4-panel --preferences
    menu Screensavers
    item Session and Startup [xfce4-session-settings.desktop] exec=xfce4-session-settings
  ----
  menu Accessories
  menu Development
  ...
  menu System
  ----
  item About Xfce [xfce4-about.desktop] exec=xfce4-about
  item Log Out [xfce4-session-logout.desktop] exec=xfce4-session-logout
PASS garcon 4.21.0 menu=Xfce submenus=13 items=5 separators=5
```

The PASS requires the root menu `Xfce`, both settings entries inside
`Settings` and both `X-Xfce-Toplevel` entries at the top level, which
exercises the menu parser, merger, `<Include>`/`<Category>` rules,
`<Layout>`, `OnlyShowIn` and the desktop entry pool.

Emscripten runtime finding: GLib 2.86 `gio/glocalfile.c:1283`
`g_local_file_query_exists()` calls
`faccessat(0, path, F_OK, AT_EACCESS | AT_SYMLINK_NOFOLLOW)`. Emscripten
7.0.1's JS `___syscall_faccessat` asserts `!flags || flags == AT_EACCESS`,
so any build with `-sASSERTIONS` aborts inside
`garcon_menu_resolve_directory()`. Without assertions Emscripten ignores
the flag and follows symlinks. The fixture contains no symlinks, so the
garcon smoke links with `-sASSERTIONS=0`; on a tree with dangling symlinks
`g_file_query_exists()` would return FALSE where native GLib returns TRUE.
A proper fix belongs in Emscripten's syscall layer (honour
`AT_SYMLINK_NOFOLLOW` with an lstat-style lookup), not in garcon.

### garcon-gtk3-1 4.21.0

`garcon-gtk/garcon-gtk-menu.c` includes `<libxfce4ui/libxfce4ui.h>` and
calls `xfce_spawn()`, `xfce_spawn_command_line()`,
`xfce_dialog_show_error()`, `xfce_message_dialog()` and
`xfce_gtk_image_menu_item_new()`; it builds unchanged against the patched
libxfce4ui-2. `wasm/xfce/garcon-gtk-smoke.c` links through
`pkg-config --static garcon-gtk3-1` alone (undefined symbols fatal), runs
the `GarconGtkMenu` class_init and checks the six properties the
xfce4-panel applications menu plugin sets:

```text
PASS garcon-gtk3-1 type=GarconGtkMenu parent=GtkMenu properties=6/6 menu-property=GarconMenu
```

Building and popping up a menu needs a display; that is left to a
Broadway browser smoke of a real consumer (the panel's applications menu).

## libxfce4ui 4.21.9 on Broadway

**Upstream refusal.** `meson.build:53` looks for `gdk-x11-3.0` and `x11`,
`meson.build:58` for `gdk-wayland-3.0`; both are `auto` features. The
Broadway GTK provides `gdk-broadway-3.0` only, so both are disabled and
`meson.build:94` runs
`error('At least one of the X11 and Wayland backends must be enabled')`.
That is a policy check, not a compile dependency: the build graph is
already conditional on `enable_x11` and `enable_wayland`. An earlier
compile-only diagnostic past the check found zero references to
`gdk_x11_*`, `gdk_wayland_*`, Xlib, libSM/ICE, libstartup-notification or
`wl_*` symbols in either archive (before XfceSMClient was added, which uses
libSM and libICE and still no X11 symbol).

**The patch** (`wasm/xfce/patches/libxfce4ui-4.21.9-broadway.patch`, pinned
above, applied with `patch -p1` to the extracted archive):

- `meson_options.txt`: a `broadway` feature option (default `auto`).
- `meson.build`: looks up `gdk-broadway-3.0` for it, defines
  `ENABLE_BROADWAY=1`, and accepts X11, Wayland or Broadway in the backend
  check (`At least one of the X11, Wayland and Broadway backends must be
  enabled`). No source uses `ENABLE_BROADWAY` yet: every backend-specific
  path in libxfce4ui is guarded by `ENABLE_X11` or `ENABLE_WAYLAND` and has
  a generic fallback. `xfce4-about` is built only when the host has
  `msgfmt` (it installs a merged `.desktop` file), like garcon's data.
- `libxfce4ui/xfce-spawn.c`: `background_process_call()`, the child setup
  callback of `g_spawn_async()`, calls `daemon (1, 0)`. Emscripten's libc
  has no `daemon()`. In the native session the patched GLib spawn runs a
  child setup function in the child of the runtime's `vfork ()`, before
  `execve ()` (`wasm/xfce/session-wasm/patches/glib-2.86.0-gspawn-wasm.patch`),
  so under `__EMSCRIPTEN__` the callback calls `setsid ()`: the child gets a
  session of its own, as `daemon ()` gives it, without the second `fork ()`
  (the vfork child is already the process that runs the program). The
  standard descriptors are left alone: a local `/dev/null` descriptor does
  not survive the runtime's `execve ()`, and the program's messages go to the
  session log.
- Session management (`meson.build`, `libxfce4ui/meson.build`,
  `libxfce4ui.h.in`, `libxfce4ui.symbols.in`, `xfce-sm-client.c`): see
  "XfceSMClient on Broadway" below.

Configured with `-Dx11=disabled -Dwayland=disabled -Dbroadway=enabled
-Dlibgtop=disabled -Dsession-management=enabled
-Dstartup-notification=disabled`, no introspection, Vala or gtk-doc. It
installs `libxfce4ui-2.a`, `libxfce4kbd-private-3.a`, headers and both
`.pc` files, and links and installs the `xfce-desktop-item-edit` and
`xfce-open` programs (`prefix/bin/*.js`, not used by vibeOS yet) and the
`test-ui` test. `wasm/xfce/libxfce4ui-smoke.c` runs the
display-free API under Node: the version checks, the pixbuf helpers that
launchers and tasklists use for icons, and the xfwm4 shortcut feature table
from libxfce4kbd-private:

```text
PASS libxfce4ui 4.21.9 scale=16x8 lucent-alpha=127 xfwm4-features=80 close="Close window" too-new="Libxfce4ui version too old (major mismatch)"
```

Widgets on a display are exercised by the Chromium smoke below (GTK windows
through the same GDK Broadway client libxfce4ui uses).

**The two X11-only services** are not built, exactly as in upstream's own
Wayland-only build, and nothing replaces them with a stand-in. The third
service upstream builds only with X11, the XSMP session client, is built
for Broadway (next section).

**What actually needs X11** (compiled only when `ENABLE_X11`):

- `libxfce4ui/xfce-clipboard-manager.c` (whole file, added by
  `libxfce4ui/meson.build:73`): `XfceClipboardManager` implements the
  freedesktop clipboard manager protocol with Xlib selections
  (`clipboard_manager_start()`, `clipboard_manager_process_event()`,
  `clipboard_manager_event_filter()`, `gdk_x11_display_error_trap_*`).
- `libxfce4ui/xfce-sm-client.c`: only its two
  `gdk_x11_set_sm_client_id ()` calls and `<gdk/gdkx.h>`; the patch keeps
  them under `ENABLE_X11` (next section).
- `libxfce4kbd-private/xfce-shortcuts-grabber.c` (whole file, added by
  `libxfce4kbd-private/meson.build:26`): `XfceShortcutsGrabber` grabs
  global keys with `XGrabKey()` and XKB (`xfce_shortcuts_grabber_add()`).
- X11 branches inside always-built files, each with a non-X11 path:
  `xfce-gtk-extensions.c:xfce_has_gtk_frame_extents()` (reads
  `_GTK_FRAME_EXTENTS`; returns FALSE otherwise),
  `xfce-gtk-extensions.c:xfce_gtk_position_search_box()` (clamps to the
  monitor workarea only on X11), `xfce-execute.c:
  xfce_execute_preferred_application()` (exports `DISPLAY` to the helper),
  `xfce-spawn.c:xfce_spawn_process()` (startup notification through
  libstartup-notification `sn_display_new()` and
  `_NET_CURRENT_DESKTOP`, only with `HAVE_LIBSTARTUP_NOTIFICATION`; on
  a non-X11 display it logs one `g_message()` and spawns without startup
  notification).
- Wayland only: `libxfce4kbd-private/xfce-shortcut-dialog.c` drops
  `GDK_SUPER_MASK` from consumed modifiers on Wayland displays.
- Executables, not libraries: `xfce4-about/main.c` (names the windowing
  system; `system-info.c` includes `gdk/gdkx.h` and is built only with
  libgtop), `xfce-desktop-item-edit/main.c` (`--xid` transient parent).

The X11-only public symbols are listed between `@BEGIN_X11_SYMBOLS@` and
`@END_X11_SYMBOLS@` in `libxfce4ui/libxfce4ui.symbols.in`
(`xfce_clipboard_manager_*`; the patch moves `xfce_sm_client_*` to their
own `@BEGIN_SM_SYMBOLS@` block) and
`libxfce4kbd-private/libxfce4kbd-private.symbols.in`
(`xfce_shortcuts_grabber_*`).

Browser equivalents, if XFCE components turn out to need them: a
clipboard keeper over the browser Clipboard API (through the Broadway
bridge) and global shortcuts captured by the vibeOS shell instead of
`XGrabKey`. Startup notification is optional.

## XfceSMClient on Broadway

`XfceSMClient` is libxfce4ui's XSMP session client: `xfce_sm_client_connect
()` calls libSM's `SmcOpenConnection ()`, watches the ICE connection with
a GLib IO watch on `IceConnectionNumber ()`, and turns SaveYourself,
SaveComplete, ShutdownCancelled and Die into the `save-state`,
`save-state-extended`, `quit-requested`, `quit-cancelled` and `quit`
signals. XSMP runs over ICE and needs no X server. In this port libICE and
libSM are the real X.Org 1.1.2 and 1.2.6 libraries with the vibeOS wasm
Xtrans transport (`docs/XFCE_SESSION_WASM.md`), so the client is upstream
code end to end.

**Upstream refusal.** `meson.build` looks up `sm` and `ice` only inside
`if enable_x11` and defines `ENABLE_LIBSM` there; `libxfce4ui/meson.build`
adds `xfce-sm-client.c` and `xfce-sm-client.h` only `if enable_x11`;
`libxfce4ui.h.in` includes the header inside `@BEGIN_X11_HEADERS@`; and
`xfce-sm-client.c` includes `<gdk/gdkx.h>` and calls
`gdk_x11_set_sm_client_id ()` (in `xfce_sm_client_set_client_id ()` and
`xfce_sm_client_disconnect ()`) unconditionally.

**The patch** (same file and pin as above):

- `meson.build`: the `sm`/`ice` lookup moves out of the X11 block to
  `if enable_x11 or enable_broadway`, with the same versions, the same
  `session-management` feature and the same `-DENABLE_LIBSM=1`; the
  libraries go to a new `sm_deps` list that `libxfce4ui/meson.build` adds
  to the library's dependencies. `build_sm_client` is `enable_x11` (as
  upstream: every X11 build has the client, with or without libSM) or
  libSM found. Without X11 and without libSM the client is not built at
  all, so there is never an `XfceSMClient` that cannot connect.
- `libxfce4ui/meson.build`, `libxfce4ui.h.in`, `libxfce4ui.symbols.in`:
  `xfce-sm-client.c` and `xfce-sm-client.h` are built and installed
  `if build_sm_client`; the header include and the `xfce_sm_client_*`
  symbols move from the X11 markers to new `@BEGIN_SM_HEADERS@` and
  `@BEGIN_SM_SYMBOLS@` markers, which the same `sed` scripts keep or drop.
  An X11 build produces the same header, symbol list and sources as before.
- `libxfce4ui/xfce-sm-client.c`: `<gdk/gdkx.h>` and both
  `gdk_x11_set_sm_client_id ()` calls under `#ifdef ENABLE_X11`.

**The client id handoff without X11.** On X11, `gdk_x11_set_sm_client_id
()` (GTK 3.24.53 `gdk/x11/gdkdisplay-x11.c:3019`) stores the id and sets
the `SM_CLIENT_ID` property on each X11 display's client leader window
(`set_sm_client_id ()`, line 1533). That property is for the window
manager (ICCCM 5.1): xfwm4 reads it to match windows to session clients
when it saves and restores window positions. It is not part of XSMP; the
session manager learns the id from RegisterClient. GDK itself sets it only
`if (GDK_IS_X11_DISPLAY (l->data))`, so on any other display the call
already does nothing. Broadway has no leader window and no window
properties (the requests in `gdk/broadway/broadway-protocol.h` create,
show, hide, move, update and destroy surfaces, and set transient-for, the
modal hint, pointer grabs, focus and the on-screen keyboard), and no
window manager runs that would read one. So there is no Broadway equivalent to
call, and compiling the two calls out under `ENABLE_X11` is exactly what an
upstream X11 build does on a non-X11 display. Everything else
`xfce-sm-client.c` needs works on Broadway unchanged: the client id from
`--sm-client-id` or `DESKTOP_AUTOSTART_ID`, the id from RegisterClient,
the state file under `$XDG_CACHE_HOME/sessions/`, and the restart command,
to which `gdk_screen_make_display_name ()` adds `--display browser` (the
Broadway display's name). A session restore that runs that command is not
exercised here.

**Linking it.** libxfce4ui-2.pc now has `sm >= 1.2.3, ice >= 1.0.10` in
`Requires` (Meson puts every library dependency there). The script links
`sm.pc`, `ice.pc` and `xproto.pc` into `prefix/lib/pkgconfig` as symlinks
to the files of the X.Org build, so any build whose `PKG_CONFIG_LIBDIR`
already has `.parity/xfce-deps/prefix/lib/pkgconfig` resolves them
unchanged, and `pkg-config --libs --static libxfce4ui-2` adds
`-L.parity/xfce-session-wasm/prefix/lib -lSM -lICE`. The X.Org archives
are not copied: there is one libICE, the session build's. A program that
does not call `xfce_sm_client_*` pulls no libSM or libICE object. A
program that does links the libICE wasm transport, which reaches other
processes only through the vibeOS process runtime (`Module.iceWasm`, from
`session-wasm/www/proc-worker.js`); without it, a connection fails with
libICE's own "Could not open network socket", which the Node smoke checks.

The Node smoke `wasm/xfce/smclient-wasm/xfce-sm-client-smoke.c` (no
display, no session manager) checks that the real client is linked: the
GError texts come from libSM and libICE.

**Live proof** (`wasm/xfce/smclient-wasm/`): `xfce-smclient-test.c` is a
GTK window that uses `xfce_sm_client_get_option_group ()`,
`xfce_sm_client_get ()`, `xfce_sm_client_connect ()`,
`xfce_sm_client_get_state_file ()` and the `save-state`,
`quit-requested`, `quit-cancelled` and `quit` signals.
`build-smclient-wasm.sh` links it as a worker process exactly like
`build-session-wasm.sh` links xfce4-session (process runtime, patched GLib
spawn, wasm D-Bus transport, Broadway client role, `PROXY_TO_PTHREAD`) and
stages a copy of the session page whose minimal failsafe session
(`www/smclient-session.xml`) starts it. `smoke-smclient-browser.mjs` runs
it in headless Chromium on CDP port 9417:

```
node wasm/xfce/smclient-wasm/smoke-smclient-browser.mjs
PASS xfconfd serves the xfce4-session channel (smclient-session.xml over upstream defaults)
PASS xfce4-session started in its own worker
PASS xfce4-session started the session client: spawn xfce-smclient-test pid 102 (parent 100) argv ["xfce-smclient-test","--checkpoint"]
PASS XfceSMClient registered with xfce4-session over XSMP: connected=1 client-id=1096dacc19000179539255400000001000001 resumed=0 SESSION_MANAGER=wasm/emscripten:/tmp/.ICE-wasm/82e68e11727b69f5e7870edd display=Broadway restart-command=[xfce-smclient-test --checkpoint --display browser]
PASS org.xfce.Session.Manager.Checkpoint over the wasm D-Bus bus: Checkpoint accepted by org.xfce.SessionManager after 1 request(s)
PASS the checkpoint's SaveYourself reached the program as XfceSMClient::save-state: save-state 1 state-file=/home/xfce/.cache/sessions/xfce-smclient-test-1096dacc19000179539255400000001000001.state written=1 verified=1
PASS xfce4-session's logout dialog is on the display: Broadway surface 3 at 377,286 (346x187)
PASS Die after Log Out reached the program as XfceSMClient::quit: quit after 1 save-state signals, connected=0
PASS the logout's SaveYourself (shutdown) reached the program as XfceSMClient::quit-requested before quit: quit-requested (logout asked, not cancelled)
INFO the logout did not save the session (SaveYourself with SmSaveGlobal: XfceSMClient emits save-state only for local saves; the checkpoint above is the local save)
PASS the program left gtk_main () and exited: xfce-smclient-test[102] exited with status 0
PASS xfce4-session exited with status 0 after the logout
PASS the state file survived the process: /home/xfce/.cache/sessions/xfce-smclient-test-1096dacc19000179539255400000001000001.state = "[xfce-smclient-test]\nsaves=1\n"
PASS xfce4-session's own XFSM_VERBOSE log names the client id 1096dacc19000179539255400000001000001
INFO client: 3 known GModule/getpwuid warnings of every GTK process here (docs/XFCE_SESSION_WASM.md, Known gaps)
PASS the client printed no other GLib/GTK/libxfce4ui warning or critical
PASS 14 checks passed, 0 failed in Chrome/159.0.8154.6 (headless, CDP port 9417)
```

The client id is new on every run. What the run shows: xfce4-session
starts the program from the session file with `DESKTOP_AUTOSTART_ID` and
`SESSION_MANAGER` set, `xfce_sm_client_connect ()` registers over XSMP
with the wasm ICE transport, and the D-Bus `Checkpoint` (a SaveYourself
with `SmSaveBoth`, no shutdown) arrives as `save-state`, whose state file
the program writes and reads back. Pressing Log Out in xfce4-session's own
logout dialog (a Broadway surface; the smoke clicks its Log Out button)
sends a SaveYourself with shutdown, which XfceSMClient turns into
`quit-requested`, then Die, which it turns into `quit`; the program leaves
`gtk_main ()`, both processes exit with status 0 and the state file stays.
That logout is `SmSaveGlobal`, not a local save:
`xfsm_manager_save_yourself_global ()` (`xfsm-manager.c:1309-1379`) saves
the session on logout only when the kiosk allows `SaveSession` and
`/general/SaveOnExit` is TRUE, and here neither holds (the session file
does not set SaveOnExit, whose default is FALSE, and libxfce4util's kiosk
query denies the capability because Emscripten's `getpwuid ()` finds no
user). So `save-state` on logout is
not exercised here; the checkpoint covers the same handler. The three
warnings in the INFO line come from every GTK process of the session port,
not from XfceSMClient. Outputs: `.parity/smclient-wasm/browser-smoke-smclient.txt`,
the browser, display and verbose session logs next to it, and the
screenshots `smclient-running.png`, `smclient-logout-dialog.png` and
`smclient-after-logout.png`.

**Who links it.** Upstream xfce4-panel and xfdesktop do not use
XfceSMClient: they use `libxfce4session-client-1` (`XfceSessionClient`)
from xfce4-session, whose D-Bus backend is the one that applies on
Broadway. xfsettingsd uses XfceSMClient only under `#ifdef ENABLE_X11`
and `GDK_IS_X11_DISPLAY`, so a Broadway xfsettingsd that registers needs
its own narrow patch of that guard; the settings dialogs only call
`gdk_x11_set_sm_client_id ()`, which needs nothing. Any program that does
use it adds `pkg-config --cflags --libs --static libxfce4ui-2` and links
as a vibeOS worker process (`vibeos-proc.o` from the session build), as
`build-smclient-wasm.sh` does.

## libxfce4windowing 4.20.7 Broadway backend

**Upstream refusal.** `meson.build:47-51` requires `libdisplay-info`, `x11`,
`gdk-x11-3.0`, `libwnck-3.0` and `xrandr` for X11; `meson.build:55-60`
requires `gdk-wayland-3.0`, `wayland-client`, native `wayland-scanner` and
`wayland-protocols` for Wayland; `meson.build:106` stops without either.
Unlike libxfce4ui, this library is the windowing abstraction itself:
without a backend, `xfw_windowing_get()` logs
`Unknown/unsupported GDK windowing type` and `xfw_screen_get_default()`
returns NULL, which is the no-op window API this step must not ship. So the
port adds a real third backend.

**Why a protocol extension is needed.** GTK 3 Broadway's client protocol
(`gdk/broadway/broadway-protocol.h`) lets each client create, show, move
and focus only its own surfaces, and GDK never even sends broadwayd a
window title. A tasklist needs every client's toplevels and a way to act on
them, which is what wlr-foreign-toplevel-management provides on Wayland.
`wasm/xfce/xfw-broadway/broadway-toplevel-protocol.h` (protocol version 1)
adds that on the same byte stream and framing:

- GDK client requests `SET_TITLE`, `SET_APP_ID` (pid, `g_get_prgname()`,
  `gdk_get_program_class()`), `SET_ICON` (RGBA, at most 64x64) and
  `SET_TOPLEVEL_STATE` (minimized, maximized, fullscreen, skip taskbar,
  skip pager, urgent, plus the `GdkWindowTypeHint`).
- A manager request `WATCH_TOPLEVELS`: broadwayd answers with one
  `TOPLEVEL` reply per toplevel of every client, `TOPLEVEL_ICON`, a
  `TOPLEVEL_STACKING` reply (stacking order, focused window, screen size),
  then `TOPLEVELS_DONE`, and afterwards sends the same replies on every
  change and `TOPLEVEL_REMOVED` when a toplevel is destroyed or withdrawn.
- A manager request `TOPLEVEL_ACTION`: broadwayd itself activates (raise,
  focus, deiconify) and closes (`DELETE_NOTIFY` to the owner); minimize,
  unminimize, maximize, unmaximize, fullscreen, unfullscreen,
  move-resize and the skip hints are forwarded to the owning GDK client as
  a new `WM_REQUEST` event, because GDK owns window geometry and state on
  Broadway. GDK then performs them with its own `gdk_window_*` code.
- A screen scale (1 or 2): the browser appends it to the `d` input, and
  broadwayd sends it to every GDK client as a new `SCREEN_SCALE` event
  (`'c'`). GDK then draws its surfaces at that many device pixels per
  logical pixel ("Screen scale" in `docs/GTK_WINDOW_MANAGER.md`).
- All request and reply type values start at 0x7600, so an unpatched broadwayd ignores the
  requests ("Unknown request") and an unpatched GDK client drops the event;
  no upstream struct changes size.

The daemon and GDK sides are an appended, separately pinned section of
`wasm/xfce/broadway-wasm/patch-broadway-wasm.py` (`TOPLEVEL_PINS`:
`gdk/broadway/gdkwindow-broadway.c`
`3f41cd538d06bb921bbf510dc0937c3ac139d77608ab6053ef0d913cf686ffe1`,
`gdk/broadway/gdkeventsource.c`
`0c24f5ef5618dece70a5e0ef6ad89cb8b19e5fa2c6382384e4463a7bc8328b76`; the
earlier edits and pins of that script are unchanged). Its large fragments
are `wasm/xfce/xfw-broadway/*.inc.c`. Upstream Broadway's
`_gdk_broadway_display_create_window_impl()` ignores the title and type
hint in `GdkWindowAttr`, which is the only place GTK passes them at realize
time, so the create hook publishes them from the attributes.

**The libxfce4windowing patch**
(`wasm/xfce/patches/libxfce4windowing-4.20.7-broadway.patch`, pinned above)
only wires the backend in: a `broadway` feature option and
`gdk-broadway-3.0` lookup, `ENABLE_BROADWAY`, the three-backend check, the
backend sources in `libxfce4windowing/meson.build`,
`XFW_WINDOWING_BROADWAY` (value 3) in `xfw-util.h` and its
`GDK_IS_BROADWAY_DISPLAY` branch in `xfw_windowing_get()`, the
`XFW_TYPE_SCREEN_BROADWAY` branch in `xfw_screen_get()`, and a
`broadway_transport=vibeos-broadway-wasm-host` variable in the wasm32
`libxfce4windowing-0.pc`. The script copies the backend
(`wasm/xfce/xfw-broadway/libxfce4windowing/*`), the toplevel protocol
header and upstream GTK's `broadway-protocol.h` into the extracted tree.
Configured with `-Dx11=disabled -Dwayland=disabled -Dbroadway=enabled
-Dtests=false`; the only compiler warning from the backend is an unused
`parent_class` in the monitor source, the same warning upstream's own
`xfw-workspace-dummy.c` prints.

**Backend design** (LGPL-2.1-or-later like the library):

- `xfw-broadway-connection.c`: the manager connection. The display comes
  from `BROADWAY_DISPLAY` like GDK's: on wasm32 `:wasm` (or unset) uses the
  vibeOS host stream `broadway_wasm_client_stream()`
  (`xfw-broadway-transport.h`); natively `:tcpN` is `127.0.0.1:9090+N` and
  `:N` the abstract socket `broadwayN+1.socket` in the user runtime dir.
  `_xfw_broadway_connection_watch()` runs `gdk_display_sync()`, sends
  `WATCH_TOPLEVELS` and reads until the matching `TOPLEVELS_DONE` (wasm32:
  pumping the in-module daemon, giving up after 64 idle pumps; native: a
  5 s timeout that names the missing extension), then reads from a
  pollable source on the thread-default main context. Every message is
  bounds-checked; a malformed one counts as a lost connection.
- `xfw-screen-broadway.c`: owns the connection, a window table keyed by
  toplevel id and the stacking list; emits `window-opened`,
  `window-closed`, `active-window-changed` (new window activated before the
  old one deactivates) and `window-stacking-changed`; implements show
  desktop with the Wayland backend's logic (skipping dock and desktop
  windows and windows that cannot minimize). Seat `broadway` from the GDK
  seat; monitors refreshed on GDK monitor and screen size changes. One
  workspace through upstream's `xfw-workspace-manager-dummy.c`, as the
  Wayland backend does when a compositor has no ext-workspace.
- `xfw-window-broadway.c`: name, class ids (app id, then class when it
  differs), icon (the published pixbuf, else the application icon), type
  from the type hint, state (active, minimized, maximized, fullscreen, skip
  pager, skip tasklist, urgent), capabilities derived from the state (the
  Wayland rules), geometry and monitors (every monitor whose logical
  geometry intersects the window). Actions: `activate`, `close`,
  `set_minimized`, `set_maximized`, `set_fullscreen`, `set_geometry`
  (refused while minimized or fullscreen), `set_skip_pager`,
  `set_skip_tasklist`; `move_to_workspace` succeeds only for the single
  workspace. What Broadway cannot do returns `XFW_ERROR_UNSUPPORTED` with
  a message, never a silent success: `start_move` and `start_resize` ("use
  xfw_window_set_geometry()"), `set_button_geometry`, `set_pinned`,
  `set_shaded`, `set_above`, `set_below`. `CAN_MOVE`, `CAN_RESIZE` and
  `CAN_CHANGE_WORKSPACE` are never advertised.
- `xfw-application-broadway.c`: adapted from the Wayland backend (app id
  table with toggle references, `GDesktopAppInfo` lookup); one
  `XfwApplicationInstance` per broadwayd client connection, with the
  published pid.
- `xfw-monitor-broadway.c`: one `XfwMonitor` per `GdkMonitor`, connector
  `Broadway-N`, description `Broadway browser page N (WxH)`, primary,
  scale, workarea and physical size from GDK.
- `xfw-seat-broadway.c`: one seat named `broadway`.

**Proof in Chromium.** `wasm/xfce/xfw-broadway/xfw-broadway-demo.c` is one
wasm32 module (the host's ALL role: broadwayd and the GTK client in one
module) with GTK windows Alpha (red icon), Beta, Gamma (blue icon), a
later Delta, and an "xfw tasklist" window (dock type hint, skip taskbar)
built only on the libxfce4windowing public API, with activate, minimize,
maximize, move and close buttons per window plus new window, rename and
show desktop. `build-xfw-broadway.sh` compiles the patched GDK Broadway
objects, broadwayd and the host into it (about 4 s link) and stages it
with upstream `broadway.js` (pin `736e9237...`) and `rawinflate.min.js`
(pin `eecc22ba...`) and the Broadway host page scripts unchanged.
`smoke-xfw-broadway.mjs` starts its own headless Playwright Chromium on CDP
port 9412 with a throwaway profile, clicks the tasklist and checks both
what libxfce4windowing reports and what each GTK window reports about
itself (17 checks, about 4 s; screenshots in
`.parity/xfw-broadway/screenshots/`):

```text
PASS xfw_screen_get_default () opened its own broadwayd client connection in Chromium (671 ms): vibeos-xfw: ready windowing=3 windows=4 display=Broadway
PASS XFW_WINDOWING_BROADWAY: 4 windows listed (Alpha window, Beta window, Gamma window, xfw tasklist), stacking ["Alpha window","Beta window","Gamma window","xfw tasklist"], active ""
PASS XfwApplication "Xfw-broadway-demo" (class "xfw-broadway-demo"; no desktop file, so the Wayland backend's capitalized-id fallback name) has 4 windows in 1 instance (pid 42)
PASS window icon published by gtk_window_set_icon () reached XfwWindow (icon_is_fallback=false for Alpha)
PASS XfwMonitor Broadway-0 1000x700 ("Broadway browser page 0 (1000x700)", GdkMonitor found), XfwSeat "broadway", 1 dummy workspace holding every window
PASS xfw_window_activate (): active-window-changed to "Beta window", stacking now ["Alpha window","Gamma window","xfw tasklist","Beta window"]
PASS xfw_window_set_minimized (TRUE): GTK reports GDK_WINDOW_STATE_ICONIFIED, xfw state 0x2, capabilities 0x2
PASS xfw_window_activate () on a minimized window: deiconified by its GDK client and focused by broadwayd
PASS xfw_window_set_maximized (TRUE): gtk_window_is_maximized, geometry 1000x700
PASS xfw_window_set_maximized (FALSE): restored to 474x229
PASS xfw_window_set_geometry (30,330 520x200): GDK toplevel moved and resized, gtk_window_get_position () 56,353 (CSD shadow offset 26,23), geometry-changed emitted (6 so far)
PASS gtk_window_set_title () in the client: XfwWindow::name-changed, tasklist row now "Alpha renamed"
PASS XfwScreen::window-opened for a window created after the screen ("Delta window", 5 windows now)
PASS xfw_window_close (): GTK delete-event, the window destroyed itself, XfwScreen::window-closed removed its row
PASS xfw_screen_set_show_desktop (TRUE): 3 windows minimized, the dock-type tasklist stays
PASS xfw_screen_set_show_desktop (FALSE): every window restored
PASS no GTK/GDK/GLib/libxfce4windowing criticals or warnings, no failed actions, no page errors
PASS 17 checks
```

`XfwWindow` geometry is the GDK toplevel, which includes GTK's client-side
decoration shadow, the same as wnck reports for CSD windows on X11, so
`gtk_window_get_position()` is offset from it by the shadow (26,23 here).
The two `GModule` criticals in the browser log come from `gtkmodules.c`
probing `g_module_open (NULL)`, which wasm32 cannot do; the plain GTK
Broadway demo prints the same two lines.

**Limitations.**

- GTK 3 supports one Broadway display per process:
  `gdkeventsource.c:_gdk_broadway_events_got_input()` routes every event to
  the first Broadway display, so a second `gdk_display_open (":wasm")` in
  the same module steals the first one's events. The manager connection is
  therefore a plain protocol stream, not a second `GdkDisplay`.
- In the host's CLIENT role (a GTK program in a worker, broadwayd
  elsewhere), `broadway_wasm_client_stream()` allows one stream per
  module and returns `G_IO_ERROR_EXISTS` for the second, so
  libxfce4windowing cannot open its manager connection there; the screen
  then logs `Unable to connect to broadwayd to list windows` and lists
  nothing. Running a panel in its own worker needs the host to hand out a
  second stream per module (owned by `broadway-wasm-host.c`).
- Natively the patched broadwayd and libxfce4windowing speak the same
  extension over the socket, but upstream's GDK client reads partial
  requests in a loop that this work did not exercise natively; only the
  wasm32 path is tested.
- Interactive moves and resizes, pinning, shading, above/below and
  multiple workspaces are reported as unsupported, as above.

## xfce4-session and xfce4-panel: configure probe

Stage 7 exports the pinned commits with `git archive` and configures them
unmodified against this prefix (`-Dintrospection=false -Dvala=disabled
-Dgtk-doc=false -Dvisibility=false`, plus `-Dpolkit=disabled` for the
session and `-Ddbusmenu=disabled -Dgtk-layer-shell=disabled` for the
panel). Every dependency they name now resolves to the real wasm32
libraries above (libxfce4ui-2 4.21.9, libxfce4windowing-0 4.20.7,
garcon-1 and garcon-gtk3-1 4.21.0, libxfconf-0 4.21.2, libxfce4util 4.21.0),
and both stop where libxfce4ui and libxfce4windowing stopped:

- **xfce4-session `f6e8535b`**: `meson.build:134:2: ERROR: Problem
  encountered: At least one of the X11 and Wayland backends must be
  enabled`.
- **xfce4-panel `e801d6e2`**: first `meson.build:52:25: ERROR: Dependency
  "libxfce4session-client-1" not found`, because that library is built by
  the blocked xfce4-session; given the diagnostic build of it,
  `meson.build:97:2: ERROR: Problem encountered: At least one of the X11
  and Wayland backends must be enabled`.

**DIAGNOSTIC past the check** (`.parity/xfce-deps/diagnostic/`, never
installed, never linked by anything else, not a PASS): the script copies
each export, turns only that `error()` into a `warning()`, and builds with
`ninja -k 0`.

- xfce4-session: 39 C objects compile; `libxfsm.a`,
  `libxfce4session-client-1.a` (4.21.2-dev, used by the panel diagnostic
  through Meson's uninstalled `.pc`), `xfce4-session-logout` and
  `xfsm-shutdown-helper` build. One compile and one link step fail.
- xfce4-panel: all 80 C objects compile, including the tasklist, pager,
  window menu and show desktop plugins on libxfce4windowing and the
  applications menu on garcon-gtk3-1; `libxfce4panel-2.0.a` and
  `libpanel-common.a` build. All 14 failures are link steps.

**Blockers the diagnostic named, and where each one stands:**

1. The backend check in both projects (session `meson.build:134`, panel
   `meson.build:97`). Same shape as libxfce4ui: a `broadway` option and a
   three-backend check; the diagnostic shows no X11 or Wayland symbol is
   needed by the code that compiles. **Done for the panel** in
   `patches/xfce4-panel-e801d6e2-broadway.patch`; xfce4-session is ported
   separately (`wasm/xfce/session-wasm/`).
2. GLib: every program that links `gmodule-2.0` failed with
   `libglib-2.0.a(gthread.c.o): undefined symbol: pthread_getaffinity_np`
   and `__sched_cpucount`, because Emscripten 7.0.1 declares
   `pthread_getaffinity_np ()` but its libc does not define it, and GLib
   only checked the header. **Fixed in the GLib wasm32 build**
   (`xfce-demo/patches/glib-wasm-pthread-getaffinity-link.patch`, a link
   check; details in `docs/XFCE_PANEL_WASM.md`), and `libglib-2.0.a` is
   restaged in `.parity/xfce-gtk3-build/merged-prefix`. The run above no
   longer reports it.
3. The vibeOS Broadway host as an installable library. **Done:**
   `wasm/xfce/broadway-wasm/build-broadway-wasm.sh` installs
   `libvibeos-broadway-wasm-{client,all,daemon}.a` with one `.pc` per role
   under `.parity/broadway-wasm/prefix` (`docs/XFCE_BROADWAY_BROWSER.md`).
   The unmodified diagnostics above do not link it, hence their remaining
   `broadway_wasm_client_stream` and `broadway_wasm_pump_daemon` lines; a
   program that links libxfce4windowing adds
   `pkg-config --libs vibeos-broadway-wasm-client`.
4. xfce4-panel plugins are Meson `shared_module ()`s, and wasm-ld refuses
   to link them as side modules because the static archives are not
   position independent (`libexpat.a(xmlparse.c.o): relocation
   R_WASM_TABLE_INDEX_SLEB ... recompile with -fPIC`). **Done** by linking
   the 11 internal plugins into `xfce4-panel` through a static registration
   path (the panel patch's `static-plugins` option); why not Emscripten
   dynamic linking is explained in `docs/XFCE_PANEL_WASM.md`.
5. xfce4-session-settings: `settings/session-editor.c:22` includes
   `<X11/SM/SMlib.h>` unconditionally, only for the XSMP constants
   `SmRestartIfRunning` and `SmRestartStyleHint`
   (`session-editor.c:270-308`). **Gone from the diagnostic**: the header
   now comes from libSM through libxfce4ui-2's `Requires`, and
   xfce4-session-settings compiles; its link stops at the same Binaryen
   step as the panel's `migrate` and `wrapper` (no
   `-sBINARYEN_EXTRA_PASSES` limit for its widest functions). The
   xfce4-session port links it its own way.

The `BLOCKED libxfconf-0 service` line is this script's Node smoke, which
has no bus; the D-Bus bus and upstream xfconfd run as wasm modules in
`wasm/xfce/dbus-wasm` (`docs/XFCE_DBUS_WASM.md`), which is what the live
panel uses. Process spawning is the remaining runtime blocker for the panel
(launching from its menus).

## Files

- `wasm/xfce/build-xfce-deps.sh`: pinned, resumable build, smoke and probe
  driver. Its last line points to the live panel stage.
- `wasm/xfce/patches/xfce4-panel-e801d6e2-broadway.patch` and
  `wasm/xfce/xfce-panel-wasm/`: xfce4-panel, see `docs/XFCE_PANEL_WASM.md`.
- `wasm/xfce/patches/gtk-3.24.53-broadway-keymap-consumed-modifiers.patch`
  (applied by `wasm/xfce/build-gtk3-broadway.sh`) and
  `wasm/xfce/patches/libffi-3.8.1-wasm-fpcast-emu.patch` (applied by
  `wasm/xfce/build-libffi-wasm.sh`, proven by
  `wasm/xfce/libffi-fpcast-smoke.c`): the shared GTK and libffi fixes.
- `wasm/xfce/patches/libxfce4ui-4.21.9-broadway.patch`,
  `wasm/xfce/patches/libxfce4windowing-4.20.7-broadway.patch`: the pinned
  patches.
- `wasm/xfce/xfw-broadway/libxfce4windowing/`: the Broadway backend
  (`xfw-*-broadway.[ch]`, `xfw-broadway-connection.[ch]`,
  `xfw-broadway-transport.h`).
- `wasm/xfce/xfw-broadway/broadway-toplevel-protocol.h` and
  `*.inc.c`: the toplevel registry protocol and the broadwayd/GDK code that
  `wasm/xfce/broadway-wasm/patch-broadway-wasm.py` (appended section)
  inserts.
- `wasm/xfce/xfw-broadway/xfw-broadway-demo.c`,
  `build-xfw-broadway.sh`, `smoke-xfw-broadway.mjs`: the Chromium proof.
- `wasm/xfce/smclient-wasm/`: `xfce-sm-client-smoke.c` (Node smoke run by
  stage 4), `xfce-smclient-test.c`, `build-smclient-wasm.sh`,
  `smoke-smclient-browser.mjs` and `www/` (the copied session page with
  its own program table and channel layer): the XfceSMClient proof.
- `wasm/xfce/xfconf-types-smoke.c`, `wasm/xfce/garcon-menu-smoke.c`,
  `wasm/xfce/gtk-pkgconfig-smoke.c`, `wasm/xfce/libxfce4ui-smoke.c`,
  `wasm/xfce/garcon-gtk-smoke.c`: Node smokes. The libxfce4util smoke
  reuses `wasm/xfce/xfce-util-smoke.c`.

A clean run uses about 282 MB under `.parity/xfce-deps/` (45 MB of it is
the staged GTK copy, 54 MB the stage 7 diagnostics); with the previous
diagnostic run kept it is about 430 MB, and while a run is in progress the
staging copy of the prefix adds about 40 MB. The Chromium demo uses about
23 MB under `.parity/xfw-broadway/`, the XfceSMClient proof about 90 MB
under `.parity/smclient-wasm/` (mostly the copied session page).
