# GTK 3.24.53 Broadway for wasm32: isolated upstream build

This is a reproducible cross-build pipeline for **real upstream GTK 3**, not a
JavaScript imitation. GTK's Broadway GDK backend is selected, with X11,
Wayland, Quartz, and Win32 backends disabled. The target is `wasm32` through
the existing Emscripten cross file. A successful static archive build does
**not** by itself mean that GTK starts a complete windowing session inside
the browser.

The script is [`wasm/xfce/build-gtk3-broadway.sh`](../wasm/xfce/build-gtk3-broadway.sh).
Its working state defaults to `.parity/xfce-gtk3-build`, which is ignored by
Git and survives a host reboot. It does not edit the existing
`/home/dev/src/xfce-demo` checkout, other Xfce build scripts, or the prime
agent's separate GTK build directory. Source verification takes place before
any expensive command.

## Pinned upstream source and reasons for the configuration

| Source or generator | Version or fingerprint | Why needed |
| --- | --- | --- |
| [`xfce-demo/upstream/gtk3/meson.build`](https://gitlab.gnome.org/GNOME/gtk/-/tree/gtk-3-24) | GTK **3.24.53**, SHA-256 `0483c493460135593465fd3b614a06fe8b93a849c28eb4aefeb57af3dff23eca` | Broadway `GDK` and GTK libraries |
| [`xfce-demo/upstream/cairo/meson.build`](https://gitlab.freedesktop.org/cairo/cairo) | Cairo **1.18.7**, SHA-256 `3c2cad58d9c9f757e9cff46bc886184c330917d4200b945a219a2ad0859001dd` | Real Cairo font, GObject, and print surfaces |
| `xfce-demo/upstream/cairo/meson.options` | SHA-256 `a86060fc0e96bf09d9c6ede96c196066a9816965bab2ed56176fb1d170ea7513` | Confirms exact Meson feature switches |
| `xfce-demo/tooling/emscripten.cross` | Locally supplied wasm32 cross file | `emcc`, `em++`, `emar`, Meson cross execution wrapper |
| Debian `glib-compile-schemas` | Host **2.84.4** | Schema generation on the build computer, not linking against host GLib |
| [Debian `libgio-2.0-dev-bin` archive](https://deb.debian.org/debian/pool/main/g/glib2.0/libgio-2.0-dev-bin_2.84.4-3~deb13u5_amd64.deb) | `2.84.4-3~deb13u5`, SHA-256 `d43dddb9b306cb8427bd383e100b8510da8cfa03b5968624f3787bc66a5a95b8` | Extracts native `glib-compile-resources` into the isolated tools directory |

The source-verified dependency scripts are reused without modification:

- `wasm/xfce/build-fontconfig-wasm.sh`: builds Expat 2.7.3, FreeType
  2.13.3, Fontconfig 2.17.1, HarfBuzz 10.4.0, Cairo FT support, and
  Pango 1.56.4. Its nested `text-chain/fribidi-deps/fribidi-prefix` contains
  the pinned FriBidi 1.0.16 target. The script already checks upstream
  download hashes and Meson source fingerprints.
- `wasm/xfce/probe-atk-deps.sh`: builds **ATK 2.38.0** from an upstream
  SHA-256-checked source archive and runs its GObject smoke using wasm32.
- `wasm/xfce/probe-epoxy-deps.sh`: builds **libepoxy 1.5.10** without X11,
  GLX, or EGL, also checking the upstream archive and running a target smoke.

The initial Cairo in the text dependency pipeline has `-Dzlib=disabled`
and `-Dpng=disabled`. That is sufficient for certain font layouts but is
not sufficient for full GTK. The pinned GTK sources include both
`<cairo-pdf.h>` and `<cairo-ps.h>` from
`gtk/gtkprintoperation.c`, `gtk/gtkprintoperation-unix.c`, and
`gtk/gtkprintoperation-portal.c`. Cairo's Meson source enables PDF and PS
surfaces when **zlib** is found, and SVG when **libpng** is found. The
separate Cairo rebuild must enable **all** of `zlib`, `png`, `glib`,
`fontconfig`, and `freetype`, while disabling `xlib`, `xcb`, `xlib-xcb`,
Quartz, and DirectWrite. Required outputs are the real `libcairo.a`,
`libcairo-gobject.a`, `cairo-pdf.pc`, `cairo-ps.pc`, `cairo-svg.pc`,
and headers `cairo-pdf.h`, `cairo-ps.h`, `cairo-svg.h`.

## Commands

```sh
cd /home/dev/src/vibeos
bash -n wasm/xfce/build-gtk3-broadway.sh
bash wasm/xfce/build-gtk3-broadway.sh --dry-run

# Heavy build, run only when no other GTK build is competing for resources:
bash wasm/xfce/build-gtk3-broadway.sh

# Optional extension: link GTK's helper executables and install all targets:
bash wasm/xfce/build-gtk3-broadway.sh --full
```

`--dry-run` checks prerequisites, pinned source fingerprints, and generator
versions **without creating a build directory, downloading anything, or
compiling**. Normal invocation limits its final GTK Meson build to the real
`gdk/libgdk-3.a` and `gtk/libgtk-3.a` targets (`-j4`). The `--full` mode
first ensures these core archives exist, then attempts the complete Meson
build and install, which also links GTK helper executables. Both modes
retain logs in `.parity/xfce-gtk3-build`.

The persistent directory contains dependency-chain, ATK, Epoxy, Cairo,
GTK configuration, and GTK core-compile logs, plus generated prefixes.
Small `.stage-*` markers identify completed stages. A repeat invocation
does not repeat completed dependency builds; incomplete sub-builds that
cannot resume their own Meson configure phase are reset **only within the
script's own private stage directory**, then rebuilt. The Cairo and GTK
Meson directories reuse existing `build.ninja` configurations and perform
incremental compile steps when needed. The script does not delete sibling
workspaces or the `/tmp/xfce-gtk3-integrated-prime` directory.

The build creates a small, isolated `package.json` containing only
`{"type":"commonjs"}` in the ignored working directory. The project itself
is an ES module package, but Emscripten's generated `.js` dependency smoke
programs use CommonJS `require()`. Without this nearer package boundary,
Node 24 rejects their `require()` calls before running the WebAssembly test.

## Single canonical target library prefix

A previous attempt produced two separate static Cairo archives, one from the
font/Pango chain and another with the missing print features. A linker that
sees both `-L` directories can select the **older** `libcairo.a`, causing
duplicate-symbol or incompatible `-pthread`/atomic references. The script
therefore stages every required wasm32 archive into one
`.parity/xfce-gtk3-build/merged-prefix/lib` directory, with the upgraded
PDF/PS/SVG Cairo archive installed last. It verifies byte-for-byte that
the staged `libcairo.a` matches the rebuilt archive. The `libdir` entries
in copied target pkg-config files point to this single merged directory;
their original target include paths and dependencies are preserved. No
host `/usr/lib` archive is copied into the target directory.

Meson's `PKG_CONFIG_PATH` is empty and `PKG_CONFIG_LIBDIR` contains only
the staged target `.pc` files and the dedicated tools override. To use
GLib's native resource generators, the script copies **only** the target
`gio-2.0.pc` into `pkgconfig-tools`, changes its
`glib_compile_resources` and `glib_compile_schemas` variables to the two
verified host executables, and compares the remainder against the staged
target copy. The original files under `xfce-demo/build/prefix` are not
modified. The Debian `.deb` is SHA-256-verified before extraction; its host
libraries are **never** used as target link inputs. Meson's GNOME resource
dependency scanner also calls `glib-compile-resources` by its executable
name, so the extracted host tool's `bin` directory is prepended to `PATH`.

The GTK configuration is pinned to `-Ddefault_library=static`, Broadway
enabled, X11/Wayland/Quartz/Win32 disabled, introspection/tests/demos/examples
disabled, `-Dc_args=-pthread`, and target-only `-Dc_link_args` containing
`-pthread` plus the merged archive directory. The linker arguments use an
explicit Meson string array so `-pthread` and `-L...` are separate arguments,
not one comma-containing option. Printing is set to the file
backend rather than depending on a host CUPS installation.

## Verified persistent core build and WebAssembly runtime

On November 22, 2026 the full dependency chain was rebuilt from its
source-pinned inputs under persistent
`.parity/xfce-gtk3-build`. The first core compile uncovered an
incorrect Meson target invocation, then a missing target-generated
`glibconfig.h` after rebasing the canonical `libdir`. Both are
fixed in the reproducible script, and a subsequent full invocation
returned exit code 0:

```text
PASS pinned Cairo 1.18.7 PDF/PS/SVG target-only static headers and archives
PASS single canonical wasm32 Cairo/Pango/ATK/Epoxy library directory
PASS real upstream GTK3 Broadway GDK/GTK wasm32 core archives
```

The compiled upstream `libgdk-3.a` is about 2.7 MiB and
`libgtk-3.a` about 39 MiB (static archives, not packaged browser assets).
Their ABI is Emscripten wasm32, with real source code compiled from
GTK 3.24.53 rather than a web imitation.

To prove that GTK object code actually links and executes:

```bash
bash wasm/xfce/smoke-gtk-broadway-core.sh
```

The smoke links the real GTK3/GDK archives, plus Pango/Cairo/ATK/GIO
from the single canonical target prefix, with strict undefined-symbol
checking and Emscripten's explicitly enabled callback compatibility.
The linked executable ran with Node 24:

```text
PASS upstream GTK 3.24.53 Adjustment value=7.50 changes=1
PASS real upstream GTK3/GDK wasm32 library link and GObject signal runtime
```

This is a real `GtkAdjustment` with an actual `value-changed` signal,
not a drawn screenshot or a simulated panel. It has no display connection
and must not be described as a successful graphical GTK initialization.
The compat option also does not establish that every GTK callback is
safe without emulation.

## Broadway server milestone and missing socket bridge

The executable target `gdk/broadway/broadwayd.js` also linked into
real WASM. Its actual upstream help command passed and exposed
`--port`, `--address`, and `--unixsocket`. A separate source-linked
relink with `-sEMULATE_FUNCTION_POINTER_CASTS=1` avoided strict
GObject callback crashes at startup. Reproduce its bounded local probe:

```bash
bash wasm/xfce/smoke-broadwayd-runtime.sh
```

This script linked and executed the actual upstream daemon and
reported:

```text
PASS genuine upstream Broadway daemon C sources linked to wasm32
PASS source-linked real Broadway daemon wasm32 with GObject ABI compatibility
PASS upstream Broadway daemon actual WebAssembly CLI
BLOCKED native Broadway HTTP listening, no browser socket integration
Listening on 127.0.0.1:9095
warning: non-zero poll() timeout not supported: -1
```

Default Unix socket startup also fails with an unsupported address
family in Emscripten. The upstream `:tcp5` path progresses further,
but the HTTP server does not become reachable on the tested local
port. Browsers cannot directly accept POSIX sockets; the port needs
a real browser-hosted transport, asynchronous event loop integration,
and client input/output bindings before a Broadway surface will work.
No HTTP service or native panel is claimed to be functioning.

## Known limit: core libraries versus helper executables

An earlier separate integration attempt compiled real upstream
`libgdk-3.a` and `libgtk-3.a`. Its subsequent full Meson target build
failed while linking optional helpers such as `gtk-update-icon-cache`,
with unresolved `ftw` or `pthread_getaffinity_np`, and with mixed Cairo
archives. That is **not** evidence that the core GTK/GDK libraries failed
to compile. This script reports core archive compilation separately from
`--full`; an unsuccessful full link prints the exact failing log and exits
nonzero without removing successfully compiled archives.

The source-checked script's `--dry-run` and default core mode pass
on devbox. Its optional `--full` helper executable mode was previously
observed failing because of unsupported Linux POSIX symbols and
mixed Cairo archives; that old failure does not establish whether
the *new canonical prefix* can resolve every helper. No success for
`--full` is claimed until it is explicitly rerun. The actual upstream
`xfce4-panel` and `xfce4-session` projects additionally require
X11 or Wayland in their Meson backends; GTK Broadway alone does not
satisfy those checks. Native rendering, event handling, plugin ABI,
Xfconf IPC and session life cycles are separate outstanding work.

## Update: browser display working

The socket blocker above is resolved without a listening socket: upstream
broadwayd and the GTK client are linked into one module and connected with
in-process streams, and upstream broadway.js talks to broadwayd through a
WebSocket-compatible byte stream. See
[`XFCE_BROADWAY_BROWSER.md`](XFCE_BROADWAY_BROWSER.md).
