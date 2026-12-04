# Xfce panel and session Emscripten feasibility and native proof

Verified on November 21, 2026, using the installed Emscripten toolchain
at `/home/user/emsdk`. This experiment is isolated under `wasm/xfce/`.
It does not replace or integrate with the existing vibeOS HTML/CSS panel
or session manager.

## Result

**A complete native xfce4-panel or xfce4-session executable was not built.**
Emscripten is installed and functional, but the WebAssembly sysroot does
not contain the required GTK 3, GLib, GIO, Xfconf, libxfce4ui or X11 libraries
and headers. The actual test compile
`printf '#include <gtk/gtk.h>\nint main(void){return 0;}\n' | emcc -x c -c -o /dev/null -`
failed with `fatal error: 'gtk/gtk.h' file not found`. Native host
`pkg-config` cannot provide browser ABI libraries even where host
packages exist.

**A native C WebAssembly proof was built and tested successfully.**
`wasm/xfce/xfce-proof.c` adapts two small algorithms from actual upstream
Xfce C sources: the item packing behavior from
`xfce4-panel/panel/panel-itembar.c:panel_itembar_size_allocate` and
the state names and selected transitions from
`xfce4-session/xfce4-session/xfsm-manager.c:xfsm_manager_set_state`
and `xfsm-manager.h:XfsmManagerState`. This is a deliberately limited
proof, not a binary extraction of the full Xfce components. The panel
implementation accepts premeasured sizes and packs normal and small items
into rows or columns. It does not implement GTK measurement, expansion,
shrinking, drawing, plugin loading or drag interactions. The session
implementation validates a subset of transitions and does not launch,
supervise, resume, save or shut down any real processes.

## Rebuild and validation

```sh
cd /vibeos
bash wasm/xfce/build.sh
```

The script sources `/home/user/emsdk/emsdk_env.sh` when `emcc` is not
on `PATH`. Set `EMSDK` to override that location. It produces
`wasm/xfce/xfce-proof.wasm` and runs
`node wasm/xfce/test.mjs`. No outside repository files or build outputs
are modified. The test instantiates the actual WebAssembly binary in Node,
verifies memory layout, horizontal and vertical item positions, rejects
invalid input, and tests session transitions. A browser may likewise
instantiate the exported functions with `WebAssembly.instantiate`, but
there is currently no UI host adapter or browser CDP smoke for this proof.

Observed with `emcc 6.0.12`:

```text
Built wasm/xfce/xfce-proof.wasm (7473 bytes)
PASS native C WebAssembly panel layout and session state proof
```

The script rejects a wasm output of 25 MiB or larger. The observed
binary is 7,473 bytes and has no GTK dependencies. Re-running the same
toolchain with the same inputs should recreate the same functional
artifact; build-toolchain revision and ABI are pinned by the installed
`emcc` environment, not downloaded by the script.

The host supplies an `XfcePanelItem` array allocated with exported
`malloc`, each struct holding six signed 32-bit integers in order:
`requested_length, small, x, y, width, height`. The API exports:

| Symbol | Contract |
| --- | --- |
| `xfce_panel_pack(items, count, panel_size, rows, horizontal)` | Mutates element geometry and returns total length on the major axis, or `-1` for invalid parameters. `horizontal=1` means a horizontal panel. `small=1` participates in row packing when `rows > 1`. |
| `xfce_session_transition(current, next)` | Returns the new state or `-1` for invalid transition. State values are `STARTUP=0`, `IDLE=1`, `CHECKPOINT=2`, `SHUTDOWN=3`, `SHUTDOWNPHASE2=4`. |
| `xfce_proof_api_version()` | Returns `1`. |

Exported `memory`, `malloc` and `free` allow the host to provide and
release the item array. The C and JS sources are included in the repository.

## Official upstream source and dependency audit

### November 22, 2026 independent xfce-demo dependency milestone

The separately maintained `../xfce-demo` checkout now has actual
wasm32 static libraries for GLib, GObject, GIO, GModule, Cairo,
Pixman, libffi, libpng and gdk-pixbuf under its local
`build/prefix`. Emscripten 7.0.1 compiled `libpng` branch
`libpng16`, commit `e88e1735a26788df76a570c59d1183c883e71401`
(1.6.60), with `-pthread` to match GLib's threaded WebAssembly
ABI. GNOME gdk-pixbuf commit
`ff4acb5b5c9a8ac29667235ec1626c996dec84de` (2.44.8) built
with built-in PNG and GIF loaders, no dynamic loader modules,
and installed `libgdk_pixbuf-2.0.a` plus its target pkg-config
metadata. Native build tools `gdk-pixbuf-csource`,
`gdk-pixbuf-pixdata` and `gdk-pixbuf-query-loaders` all linked
as Emscripten JS/Wasm artifacts. No native Linux archives were
used. The corresponding upstream sources and dependency licenses
remain in the separate checkout.

This advances the previous `xfce4-session` probe's missing
`gdk-pixbuf-2.0` prerequisite, but does not mean a GTK display,
upstream panel or session manager has compiled. A separately
linked image-decoder smoke program under `/tmp` reached the
Wasm runtime but crashed with a function-signature mismatch during
image decode. Increasing the Wasm stack fixed an earlier stack
overflow but not that runtime crash. At that initial milestone
PNG/GIF decode behavior was unverified. The isolated test described
below subsequently resolved the signature mismatch for both formats.
The upstream `xfce4-panel` dependency on Garcon also remains
unbuilt.

### November 22, 2026 gdk-pixbuf runtime investigation

The independent devbox prefix at `/home/dev/src/xfce-demo/build/prefix`
contains threaded wasm32 Emscripten 7.0.1 static archives. A new
`-pthread -sPTHREAD_POOL_SIZE=4 -sSTACK_SIZE=1048576 -sASSERTIONS=2 -g3`
link of the existing `/tmp/vibe-gdk-pixbuf-probe/probe.c` reproduced
`RuntimeError: null function or function signature mismatch` in Node
24.19.0. Debug symbols narrowed the path to
`gdk_pixbuf__png_image_load -> gdk_pixbuf_new -> g_object_new ->
g_type_class_ref -> type_class_init_Wm`.

The immediate failure is a strict WebAssembly indirect function call
at `glib/gobject/gtype.c:type_class_init_Wm`, which invokes
`node->data->class.class_init(class, class_data)` with **two** arguments.
GLib's `G_DEFINE_TYPE` expansion in `gobject/gtype.h` registers a
`type_name##_class_intern_init(gpointer klass)` implementation taking
**one** argument, cast to `GClassInitFunc` (two arguments). Native
platforms often tolerate this C function-pointer cast; Wasm's
`call_indirect` enforces the full function signature. This is a
specific, source-supported explanation for the failing class-init path,
not evidence that libpng's decompression code or libffi caused it.
Other class, instance, and interface callbacks may need equivalent
signature auditing.

An isolated relink with `-sEMULATE_FUNCTION_POINTER_CASTS=1` was
attempted, but Emscripten 7.0.1's Binaryen `--fpcast-emu` pass failed
with `Fatal: max-func-params needs to be at least 17`; it produced no
working decoder. A prospective source-level fix is to generate
type registration wrappers with the exact `GClassInitFunc` signature
`(gpointer klass, gpointer class_data)` (ignoring the unused second
argument) in the GLib macro, then rebuild every affected static
archive consistently. This was subsequently tested as described below.

A fresh cross-Meson `xfce4-session` configure probe in
`/tmp/xfce-session-wasm-probe-20261122`, with the current wasm32
pkg-config prefix and `-Dx11=disabled -Dwayland=disabled`, now finds
`gdk-pixbuf-2.0` **2.44.8**. Configuration advances to the next
blocking dependency: **`gtk+-3.0` missing**. This confirms the
dependency metadata is visible, but does not compile the real session manager.

### November 22, 2026 reproducible native PNG and GIF decode proof

The earlier GObject runtime crash has been fixed in a disposable build,
using the fingerprint-checked scripts added to the working tree
under `wasm/xfce/` (without a Git commit). Run:

```sh
cd /vibeos
bash wasm/xfce/test-gdk-pixbuf-wasm.sh
```

Override `XFCE_DEMO` if the sibling dependency checkout has a
different path. The script uses the existing Emscripten 7.0.1 toolchain,
wasm32 static prefix, and GLib/GIO compile command database from
`/home/dev/src/xfce-demo`. It checks the exact SHA-256 of the
GLib `gtype.h`, `gobject.c`, `gparam.c` and GdkPixbuf
`gdk-pixbuf.c` source inputs before applying any modification.
Unknown versions or changed anchors abort instead of applying an
unreviewed transformation.

The script copies the GdkPixbuf source, GLib headers and target
pkg-config metadata into a fresh `/tmp/xfce-gobject-wasm-XXXXXXXX`
directory. It stages modified source files there and builds
GdkPixbuf with PNG and GIF compiled in, matching `-pthread` flags.
It compiles patched GObject class and parameter instance registration
objects, and rebuilds `gicon.c` and `gloadableicon.c` against
the modified GLib header. Only **copies** of the GLib/GIO/GdkPixbuf
static archives receive replacement objects. The existing libffi,
libpng, GLib core and dependent Emscripten archives are linked from
the sibling wasm32 prefix. No sibling tracked files or installed
prefix archives are modified.

The callback adaptations cover:

- `G_DEFINE_TYPE` class and instance initializers with proper
  two-argument signatures
- `G_DEFINE_INTERFACE` default initializers with two arguments
- Base `GObject` class initialization
- GParamSpec subclass instance initialization via a registered
  GType callback adapter
- The two GdkPixbuf interfaces, `GIcon` and `GLoadableIcon`,
  whose one-argument initializers are registered as two-argument
  callbacks upstream

The final smoke binary statically links the patched archives and
executes **real** `gdk_pixbuf_new_from_file()` under Node 24.19.0,
checking dimensions, channel counts and decoded pixel pointers for
both formats. The PNG comes from upstream libpng's `pngbar.png`
and the GIF is a generated 1x1 fixture. The standalone script was
run successfully from a fresh temporary directory:

```text
PASS wasm compile gdk-pixbuf.c
PASS wasm compile gobject.c
PASS wasm compile gparam.c
PASS wasm compile gicon.c
PASS wasm compile gloadableicon.c
v24.19.0
PASS /fixture.png 88x31 channels=3 first=255
PASS /fixture.gif 1x1 channels=4 first=255
PASS isolated GdkPixbuf PNG/GIF wasm32 decode
```

This confirms actual PNG/GIF decoding and GObject construction for
these fixtures with these build artifacts. It does not establish that
every GLib/GIO callback has the correct signature, that libffi's
indirect calls work in every case, or that all GdkPixbuf formats,
animation and plugins work. A full GTK3 build and browser GUI remain
outstanding. The latest real `xfce4-session`
cross-Meson configuration still stops at **missing `gtk+-3.0`**,
with `gdk-pixbuf-2.0` 2.44.8 found successfully. The upstream panel
also requires Garcon and other XFCE/GTK dependencies. Nothing here
constitutes a native running XFCE session, panel or desktop.

### November 22, 2026 real Chrome PNG/GIF WebAssembly smoke

The same patched decoder now also passed in a **real Chrome 159** browser
through the existing CDP endpoint on port `9357`. A separate smoke test
loads the compiled `decode.js`, `decode.wasm` and `decode.data` from
the newest complete `/tmp/xfce-gobject-wasm-*/` output, unless
`GDK_PIXBUF_WASM_DIR` explicitly selects a directory. The initially
tested output was `/tmp/xfce-gobject-wasm-Y0w62fG6/`.
Run with Node 24, which supplies
the global `WebSocket` API used to connect to CDP:

```sh
cd /vibeos
/home/dev/src/xfce-demo/toolchains/emsdk/node/24.19.0_64bit/bin/node \
  tooling/smoke-gdk-pixbuf-browser.mjs
```

Set `GDK_PIXBUF_WASM_DIR` to select another compiled artifact directory,
and `VIBEOS_CDP_PORT` to override `9357`. The smoke creates one
temporary local HTTP server with COOP/COEP/CORP headers for threaded
WebAssembly, then opens and closes one **disposable tab** in the
already-running Chrome instance. The server closes in a `finally`
cleanup path; no new Chrome process, profile or persistent public
assets are created.

The test verifies `crossOriginIsolated === true`, successful decoder
output from the JavaScript-generated Emscripten runtime, matching
Chrome console logs and rendered DOM text, and zero reported runtime
exceptions, console errors or HTTP artifact errors. Tested output:

```text
PASS reused Chrome/159.0.8154.6, CDP port 9357, crossOriginIsolated=true
PASS /fixture.png 88x31 channels=3 first=255
PASS /fixture.gif 1x1 channels=4 first=255
PASS rendered DOM, Chrome console and zero runtime exceptions
```

The first browser attempt had an unrelated missing favicon request
(HTTP 404). The test page now supplies a data favicon, and the clean
rerun passed all assertions. The browser loaded and executed actual
patched GdkPixbuf static code, including PNG/GIF decoders and GObject
construction, rather than simulating success in a JavaScript fixture.
This still does not demonstrate GTK3, a running XFCE session or panel,
or a browser-native desktop surface. The next source dependency found
by the real session Meson configuration remains **`gtk+-3.0`**.

### November 22, 2026 GTK 3.24.53 wasm32 dependency probe

The next native dependency investigation used **actual upstream
GTK 3.24.53** at `/home/dev/src/xfce-demo/upstream/gtk3` against the
current target-only `wasm32` pkg-config prefix. No host libraries or
GTK shims were substituted. This is a dependency and library-level
proof only, not a claim that GTK or an Xfce executable works.

Run the fingerprint-checked build and dependency probe from the
approved vibeOS tree:

```sh
cd /vibeos
bash wasm/xfce/probe-gtk3-deps.sh
```

The script accepts `XFCE_DEMO` to select the existing external source
checkout, and `XFCE_GTK3_PROBE_DIR` to retain a specific output location.
Otherwise it writes to a new `/tmp/xfce-gtk3-deps-XXXXXXXX` directory.
It verifies SHA-256 fingerprints for upstream Cairo 1.18.7, GTK
3.24.53, and bundled Pango source configuration files before
running Emscripten 7.0.1 cross-Meson. It disables all GTK display
backends for this *dependency discovery* probe, together with tests,
demos, examples and introspection. The backend availability and
browser display integration are **not** validated by this configuration.
Meson uses `--wrap-mode=nofallback` for the initial and later GTK
dependency checks to avoid silently substituting unbuilt subprojects.

The exact first required missing dependency with the existing
prefix was **`cairo-gobject >= 1.14.0`** at GTK
`meson.build:375`. The target prefix already contained
`cairo 1.18.7`, but it had been compiled with
`-Dglib=disabled`, omitting the separate
`libcairo-gobject.a` adapter and its pkg-config metadata.

To resolve that specific blocker, the new script cross-builds
unmodified upstream **Cairo 1.18.7** with `-Dglib=enabled`
and `-pthread`, static linking, no Xlib/XCB/Fontconfig/FreeType,
and no native display dependencies. Meson successfully compiles
and stages real wasm32 `libcairo.a`,
`libcairo-gobject.a`, headers, and `cairo-gobject.pc`
in a disposable `/tmp` prefix. A native C smoke compiled
with Emscripten from `wasm/xfce/cairo-gobject-smoke.c` links
these archives with the existing wasm32 GLib, GObject and Pixman
dependencies, then runs in Node 24.19.0:

```text
PASS pinned Cairo 1.18.7 / GTK3 3.24.53 / bundled Pango source fingerprints
PASS initial GTK3 configure stops at missing required cairo-gobject
PASS real Emscripten wasm32 static cairo and cairo-gobject archives
PASS cairo-gobject type=CairoSurface image=3x2 status=0
PASS GTK3 advances to missing required pango >= 1.41.0
```

The GObject smoke exercises real `cairo_gobject_surface_get_type()`,
GType registration, a Cairo image surface allocation, its dimensions
and success status. All C library archives and Meson install outputs
remain in `/tmp`. No files were changed in the sibling
`xfce-demo` tracked source or its installed wasm32 dependency prefix.
Successful full audit logs were retained at
`/tmp/xfce-gtk3-deps-hehiL4zG/`, including
`gtk-initial.log`, `cairo-setup.log`, `cairo-compile.log`,
`cairo-install.log`, `cairo-smoke-link.log`,
`cairo-smoke-runtime.log` and `gtk-with-cairo.log`.

An additional **source-compatible Pango candidate** was checked using
the original GNOME release tarball
[`pango-1.56.4.tar.xz`](https://download.gnome.org/sources/pango/1.56/pango-1.56.4.tar.xz).
The downloaded archive has SHA-256
`17065e2fcc5f5a5bdbffc884c956bfc7c451a96e8c4fb2f8ad837c6413cb5a01`.
Its upstream `meson.build` (SHA-256
`c804cc0e0f364d1e9f67cdc3ee44f93d3f0bc67be073525c60087a017455199e`)
requires **GLib >=2.82**, which is compatible with the present
target GLib 2.86.0. The script includes an optional fingerprint-checked
cross-Meson probe for this source, without building or installing it:

```sh
mkdir -p /tmp/xfce-pango-candidate
curl -fL https://download.gnome.org/sources/pango/1.56/pango-1.56.4.tar.xz \
  -o /tmp/xfce-pango-candidate/pango-1.56.4.tar.xz
echo '17065e2fcc5f5a5bdbffc884c956bfc7c451a96e8c4fb2f8ad837c6413cb5a01  /tmp/xfce-pango-candidate/pango-1.56.4.tar.xz' \
  | sha256sum -c
tar -xJf /tmp/xfce-pango-candidate/pango-1.56.4.tar.xz \
  -C /tmp/xfce-pango-candidate
XFCE_PANGO_SOURCE=/tmp/xfce-pango-candidate/pango-1.56.4 \
  bash wasm/xfce/probe-gtk3-deps.sh
```

That probe was **actually executed** using Emscripten 7.0.1 and
`--wrap-mode=nofallback`. It found GLib, GObject and GIO 2.86.0
and then stopped at **missing required `fribidi >=1.0.6`**,
not at the GLib version check. Successful combined audit output:

```text
PASS pinned Cairo 1.18.7 / GTK3 3.24.53 / bundled Pango source fingerprints
PASS initial GTK3 configure stops at missing required cairo-gobject
PASS real Emscripten wasm32 static cairo and cairo-gobject archives
PASS cairo-gobject type=CairoSurface image=3x2 status=0
PASS GTK3 advances to missing required pango >= 1.41.0
PASS Pango 1.56.4 pinned source fingerprint
PASS Pango 1.56.4 accepts target GLib 2.86.0; next missing fribidi >=1.0.6
```

The full optional-candidate audit logs were retained at
`/tmp/xfce-gtk3-deps-aLnHY4BI/`, including
`pango-compatible.log`. Pango 1.56.4 itself is **not yet compiled**
to wasm32. Its additional dependencies include FriBidi >=1.0.6,
HarfBuzz >=8.4.0, and Fontconfig >=2.15.0 on this target, plus
FreeType for its font backend. These must be compiled as genuine
target ABI libraries rather than linked from the host system.

**Next actual required GTK dependency:** `pango >= 1.41.0`
at GTK `meson.build:401`. With the newly built Cairo GObject
metadata included in target `PKG_CONFIG_LIBDIR`, GTK configuration
finds `cairo-gobject 1.18.7` and then stops on
`Dependency 'pango' is required but not found`. GTK's
bundled fallback currently points to **Pango 1.59.0**.
Allowing Meson to enter that real subproject exposed an additional
version mismatch: Pango 1.59.0 requires **GLib >= 2.88**,
while the wasm32 target prefix contains GLib **2.86.0**.
Consequently, using this fallback unmodified does not currently
produce Pango. The independently probed Pango 1.56.4 release below
is compatible with the current GLib version, but needs its own
target-only text-layout dependencies.

Remaining declared dependency tree after the first Pango resolution:

| Component | Upstream GTK3 requirement / state |
| --- | --- |
| `glib-2.0`, `gobject-2.0`, `gio-unix-2.0`, `gmodule-2.0` | Found 2.86.0 in target prefix |
| `cairo`, `cairo-gobject` | Found 1.18.7 with the isolated Cairo rebuild |
| `pango` | Required >=1.41.0, **missing** |
| Bundled `pango` 1.59.0 | Requires GLib >=2.88, FriBidi >=1.0.6, HarfBuzz >=11.0.0, and Fontconfig >=2.17.0 for the target system; needs compatible source/dependency chain |
| `fribidi` | Required >=0.19.7, not present in target prefix |
| `pangocairo` | Required >=1.14.0, not present; follows Pango/Cairo |
| `gdk-pixbuf-2.0` | Required >=2.30.0, found 2.44.8 in prefix |
| `epoxy` | Required >=1.4, not present in prefix |
| `atk` | Required >=2.35.1, not present in prefix |
| `pangoft2`, `freetype2`, `harfbuzz` | Conditional / optional in GTK3 when both X11 and Wayland backends are disabled; Pango's own backend requirements must be considered separately |
| X11 / Wayland / Broadway display backends | Disabled in dependency probe; no GTK browser display backend validated |

The `xfce4-session` cross-Meson probe therefore still has a
real unresolved `gtk+-3.0` prerequisite. Completion of
`cairo-gobject` is a real library milestone, not an XFCE
panel/session or browser GUI.

### November 22, 2026 real FriBidi wasm32 port and Pango follow-up

The target-only Pango 1.56.4 dependency chain has advanced past
FriBidi. We obtained the upstream GNU FriBidi **1.0.16** release
from [its GitHub release archive](https://github.com/fribidi/fribidi/releases/download/v1.0.16/fribidi-1.0.16.tar.xz),
SHA-256
`1b1cde5b235d40479e91be2f0e88a309e3214c8ab470ec8a2744d82a5a9ea05c`.
The unpacked original `meson.build` SHA-256 is
`484ec5aa67a62a7917dcecd229cdf823d9ddc477f2c4e3de399494e19a97b511`.
Neither source nor hashes are generated from an unchecked host library.

Reproduce the full source-pinned Emscripten build and Pango probe:

```sh
cd /vibeos
bash wasm/xfce/build-fribidi-pango.sh
```

The script downloads and verifies both FriBidi 1.0.16 and upstream
Pango 1.56.4 source tarballs and `meson.build` fingerprints. It
creates a fresh `/tmp/xfce-fribidi-pango-XXXXXXXX` workspace
(`XFCE_FRIBIDI_WORKDIR` overrides the location), uses the existing
Emscripten 7.0.1 wasm32 cross file, and builds FriBidi with Meson
as **static wasm32 code** using `-pthread`, `-j4`,
`-Dbin=false`, `-Dtests=false`, `-Ddocs=false`, and
`--wrap-mode=nofallback`. Only that disposable prefix supplies
`fribidi.pc`. `PKG_CONFIG_LIBDIR` excludes all native host
pkg-config directories.

After compiling `libfribidi.a`, the native C smoke
`wasm/xfce/fribidi-smoke.c` links directly with the cross-built
library, invokes the real `fribidi_log2vis()` bidirectional
algorithm for Latin and Hebrew characters, and checks output
reordering, positional mapping and embedding levels under
Node 24.19.0. The final Pango cross-Meson probe uses the
new FriBidi target prefix alongside the preexisting GLib 2.86
wasm32 prefix. It finds `fribidi 1.0.16` and advances from
the earlier FriBidi missing error to **missing required HarfBuzz
>=8.4.0** in Pango 1.56.4 `meson.build:278`.
Successful fresh run:

```text
PASS pinned FriBidi 1.0.16 archive and Meson source fingerprints
PASS real wasm32 static libfribidi.a and target-only pkg-config
PASS fribidi wasm32 bidi A Hebrew reversed B; levels=0,1,1,0
PASS pinned Pango 1.56.4 archive and Meson source fingerprints
PASS Pango found FriBidi 1.0.16 and advances to missing HarfBuzz >=8.4.0
```

The retained audit directory for this run is
`/tmp/xfce-fribidi-pango-eyUzsB2B/`, with
`fribidi-setup.log`, `fribidi-compile.log`,
`fribidi-install.log`, `fribidi-link.log`,
`fribidi-runtime.log`, and `pango-setup.log`.
The source checks and runtime smoke passed without native ABI
leakage or modifications to the sibling `xfce-demo` checkout.

**Current Pango blocker:** no wasm32 HarfBuzz >=8.4.0 is present.
Pango 1.56.4 also requires a target-compatible Fontconfig
>=2.15.0 on this non-Windows/non-macOS target, and FreeType
for the font backend. It will need these real transitive
dependencies before a text-layout smoke can link and execute.
The Pango source itself has only passed target dependency checks
through FriBidi, **not compiled or run**. GTK 3.24.53
and the full native XFCE panel/session remain blocked.

### November 22, 2026 real HarfBuzz wasm32 shaping proof

The upstream HarfBuzz **10.4.0** source release was obtained from
[`harfbuzz-10.4.0.tar.xz`](https://github.com/harfbuzz/harfbuzz/releases/download/10.4.0/harfbuzz-10.4.0.tar.xz).
Its archive SHA-256 is
`480b6d25014169300669aa1fc39fb356c142d5028324ea52b3a27648b9beaad8`;
the unpacked `meson.build` SHA-256 is
`158f8ddf0f57c602bf51fa418eb35be804cc10946909a3a3165a4f1f2459a4df`.
This version satisfies Pango 1.56.4's **HarfBuzz >=8.4.0** requirement.

To reproduce its actual static wasm32 build, Node runtime and Pango
cross-Meson dependency check:

```sh
cd /vibeos
bash wasm/xfce/build-harfbuzz-wasm.sh
```

The new script downloads exact upstream HarfBuzz and verifies the
archive and source hashes before building with Emscripten 7.0.1,
`-pthread`, static linking, `-j4`, and no optional host interop
libraries (GLib bindings, FreeType, Cairo, ICU, Graphite and others
are disabled in the HarfBuzz build). A fresh disposable `/tmp`
prefix supplies `libharfbuzz.a`, `harfbuzz.pc` and headers.
The script also runs the existing fingerprint-checked
`build-fribidi-pango.sh` script, by default, to supply authentic
FriBidi 1.0.16 and Pango 1.56.4 sources. Explicit
`XFCE_FRIBIDI_PREFIX` and `XFCE_PANGO_SOURCE` may override
those dependencies together. Neither pathway adds host system
pkg-config locations to `PKG_CONFIG_LIBDIR`.

`wasm/xfce/build-harfbuzz-smoke.c` links the real target static
archive and calls `hb_shape()` on the text `office` using an
actual DejaVu Sans OpenType font file. Font bytes are portable
input data, not an imported host ABI library. It checks that a
nonempty glyph run has been generated and that total glyph advance
is positive, then exits successfully under Node 24.19.0:

```text
PASS pinned HarfBuzz 10.4.0 official archive and Meson source fingerprints
PASS real target wasm32 static libharfbuzz.a and pkg-config
PASS hb_shape office glyphs=4 first_gid=82 advance=2744
PASS Pango 1.56.4 pinned source and target-only HarfBuzz/FriBidi dependencies
Run-time dependency fribidi found: YES 1.0.16
Run-time dependency harfbuzz found: YES 10.4.0
Run-time dependency fontconfig found: NO (tried pkgconfig and cmake)
ERROR: Dependency 'fontconfig' is required but not found.
PASS Pango now advances to missing target Fontconfig >=2.15.0
```

The full script was executed successfully with exit code 0,
including source verification, cross-compile, link, native shape
execution and cross-Meson dependency probe. Full logs and compiled
target artifacts were retained in
`/tmp/xfce-harfbuzz-wasm-FPzjauQ9/`:
`harfbuzz-setup.log`, `harfbuzz-compile.log`,
`harfbuzz-install.log`, `hb-shape-link.log`,
`hb-shape-runtime.log`, `fribidi-deps.log`, and
`pango-probe.log`.

**Next exact dependency obstacle:** Pango 1.56.4
`meson.build:292` requires **Fontconfig >=2.15.0** on the
Emscripten target. The target prefix has no Fontconfig metadata
or static archive. Fontconfig's FreeType and XML parser dependency
chain must be audited and compiled for wasm32 before attempting
a genuine Pango compile/link and text-layout runtime smoke.
HarfBuzz was intentionally built without optional FreeType bindings;
this does not remove Pango's own font backend dependencies.
The current work does not build Pango, GTK3 or XFCE components.

### November 22, 2026 FreeType, Fontconfig and Pango wasm32 milestone

The previous HarfBuzz dependency investigation has now advanced to
**real Pango 1.56.4 wasm32 static library compilation**. The source-
and SHA256-verified build is reproducible from the vibeOS tree:

```sh
cd /vibeos
bash wasm/xfce/build-fontconfig-wasm.sh
```

The new script builds from upstream release archives, in a fresh
`/tmp/xfce-fontconfig-wasm-XXXXXXXX` staging tree, with Emscripten
7.0.1 and at most four build jobs. Each archive checksum is checked
before extraction; Meson source hashes are checked for FreeType and
Fontconfig, and the prior audited HarfBuzz/FriBidi/Pango scripts verify
their own releases. Sources and archive checksums:

| Source | Archive SHA256 |
| --- | --- |
| [Expat 2.7.3](https://github.com/libexpat/libexpat/releases/download/R_2_7_3/expat-2.7.3.tar.xz) | `71df8f40706a7bb0a80a5367079ea75d91da4f8c65c58ec59bcdfbf7decdab9f` |
| [FreeType 2.13.3](https://download.savannah.gnu.org/releases/freetype/freetype-2.13.3.tar.xz) | `0550350666d427c74daeb85d5ac7bb353acba5f76956395995311a9c6f063289` |
| [Fontconfig 2.17.1](https://gitlab.freedesktop.org/api/v4/projects/890/packages/generic/fontconfig/2.17.1/fontconfig-2.17.1.tar.xz) | `9f5cae93f4fffc1fbc05ae99cdfc708cd60dfd6612ffc0512827025c026fa541` |
| [GNU gperf 3.1](https://ftp.gnu.org/pub/gnu/gperf/gperf-3.1.tar.gz) | `588546b945bba4b70b6a3a616e80b4ab466e3f33024a352fc2198112cdbb3ae2` |

GNU gperf is compiled for the build host as a C source generator only.
It is neither linked into wasm nor substituted for a target library.
Expat is built static with Emscripten CMake, FreeType static with
Meson and optional compressed-font dependencies disabled, and
Fontconfig 2.17.1 static with the real Expat XML backend. Its tools,
font-cache installer and tests are disabled. `PKG_CONFIG_LIBDIR`
explicitly includes only the disposable target prefix and existing
wasm32 dependencies, never host pkg-config files. Compiled artifacts
include `libexpat.a`, `libfreetype.a`, `libfontconfig.a` and their
target `.pc` files.

The prior HarfBuzz build intentionally excluded FreeType. Pango's
`pangoft2` source needs `hb-ft.h`, so the new script reconfigures
verified HarfBuzz 10.4.0 with `-Dfreetype=enabled` and also rebuilds
upstream Cairo 1.18.7 with real `cairo-ft`, `cairo-gobject` and
Fontconfig support. That enables Pango 1.56.4 to find the complete
target-only dependency chain. Its Meson configuration, native C
compilation and installation all passed, producing:

```text
PASS Emscripten wasm32 Expat 2.7.3
PASS Emscripten wasm32 FreeType 2.13.3
PASS Emscripten wasm32 Fontconfig 2.17.1 with target Expat and FreeType
PASS Emscripten wasm32 HarfBuzz 10.4.0 with FreeType integration
PASS Emscripten wasm32 Cairo with real FreeType/Fontconfig font backend
PASS Pango 1.56.4 target-only Meson configuration
PASS Pango 1.56.4 native wasm32 static archives compiled
```

The actual Pango libraries are `libpango-1.0.a`,
`libpangoft2-1.0.a` and `libpangocairo-1.0.a`. A new C integration
smoke at `wasm/xfce/build-fontconfig-layout-smoke.c` exercises real
Fontconfig XML initialization, Cairo/FreeType-backed Pango font maps,
DejaVu Sans font selection and `pango_layout_get_size` for the
text `office`. Its native wasm32 execution under Node 24.19.0
passed with one line, nonzero dimensions and zero unknown glyphs:

```text
PASS pango layout text=office lines=1 width=45056 height=19456 unknown=0
```

**Important ABI qualification:** The strict wasm32 test *without*
compatibility flags hits `RuntimeError: null function or function
signature mismatch` in GObject initialization. The demonstrated
layout pass instead uses Emscripten's explicit
`-sEMULATE_FUNCTION_POINTER_CASTS=1` link mode. Both behaviors
are captured independently in the script, which must not conceal the
strict runtime failure. The successful layout smoke preloads
Fontconfig's actual generated XML configuration and a real DejaVu
Sans TTF file into Emscripten's virtual filesystem. This validates
text layout with a compatibility adapter, **not** strict native GObject
callback signature parity, real GTK display, or running XFCE.

The entire final source-pinned script was independently rerun from a
**second clean temporary directory** and exited successfully. Its
complete audit directory is
`/tmp/xfce-fontconfig-wasm-x0V85vu7/`. For the
strict-vs-compatibility result, see `pango-layout-strict-runtime.log`
and `pango-layout-runtime.log` there. The former contains the
expected function-signature trap; the latter confirms one valid line,
nonzero dimensions and zero unknown glyphs. Both linked native
programs were executed under Node 24.19.0. The script passed the
`bash -n` syntax check and leaves all target binaries and source
archives in the disposable directory.
The strict layout callback mismatch described above was subsequently
resolved for this isolated Pango smoke by the source-corrected
experiment below. Other dependent libraries and GTK display code must
still be audited for strict WebAssembly callback compatibility before
Xfce session or panel binaries can be claimed to work.

### November 22, 2026 strict Pango callback ABI resolution

The separate script below now runs real Pango 1.56.4 + Cairo/FreeType
layout under Emscripten's **strict WebAssembly indirect-call rules**,
without `-sEMULATE_FUNCTION_POINTER_CASTS`:

```sh
cd /vibeos
bash wasm/xfce/probe-pango-strict-abi.sh
```

This stages source-only modifications and target static archives in
ignored `.parity/xfce-pango-strict/` directories, **never** in the
tracked sibling `xfce-demo` checkout or the previously working
`wasm/xfce/patch-gobject-wasm.py`. By default it creates a persistent,
ignored source-verified dependency build under
`.parity/xfce-pango-strict/dependency-chain/` using the earlier
`build-fontconfig-wasm.sh` script, so a reboot that clears `/tmp`
does not discard it. To reuse an already verified dependency build
from a different disposable location, set
`XFCE_FONTCONFIG_SOURCE_DIR=/path/to/dependency-build`. Each probe
run gets its own `.parity/xfce-pango-strict/probe-XXXXXXXX`
directory and keeps setup, compile, link, source-patch and runtime
logs there.

The original strict Pango layout test was reproduced with
`--profiling-funcs`, which resolved the first stack frame to
`type_class_init_Wm`, called from
`pango_cairo_font_map_new_for_font_type`. This was a genuine wasm32
indirect function signature mismatch, not a missing package or host
library. The source-pinned, disposable corrections are:

| Upstream callback | Exact ABI issue | Narrow correction |
| --- | --- | --- |
| GLib `G_DEFINE_TYPE` class and instance callbacks | Class callback cast a one-argument function to two-argument `GClassInitFunc`; instance callback similarly had one rather than two arguments | Reuse the verified `gtype.h` adapter macros with two-argument wrapper functions |
| `g_object_do_class_init` and GParamSpec subtype initializers | Cast function signatures did not match strict indirect-call types | Recompile the verified GObject/GParam source adapters into a copied `libgobject-2.0.a` |
| Gio `GListModel` default interface callback | `G_DEFINE_INTERFACE` generated a one-argument default initializer rather than the two-argument interface-class callback | Recompile upstream `glistmodel.c` with the corrected GType wrapper macros into a copied `libgio-2.0.a` |
| Pango `G_IMPLEMENT_INTERFACE` callbacks | The implementations in `pango-fontmap.c`, `pangofc-fontmap.c`, `fonts.c`, `pangocairo-fcfontmap.c` and `pangocairo-fcfont.c` accepted only one argument | Add the unused `gpointer iface_data` argument in the disposable source copies, preserving behavior |
| GObject weak-pointer callback | `g_nullify_pointer` (one argument) was cast to `GWeakNotify` (two arguments), trapping in `g_object_weak_release_all` during font-map disposal | Add `g_object_nullify_weak_notify_wasm(data, object)` to pass the original pointer argument to `g_nullify_pointer` |
| Pango `free_metrics_info` | A one-argument function was cast to `GFunc` (two arguments) in `g_slist_foreach`, trapping during font cleanup | Use a correctly typed `free_metrics_info_wasm(data, user_data)` callback |

The patch script `wasm/xfce/patch-pango-strict-abi.py` checks the
original source SHA-256 fingerprints before staging any changes.
Checked sources include GLib `gtype.h`
(`73371810832a619722124a7ef84cf376a84f2622bb9b27b752144f6c52f49f4d`),
`gobject.c` (`10f49799f776725eec183343f06658f0fd1285574e7dd0ffff8549906707a374`),
`gparam.c` (`59ab7e1283162ad96c894409e8bd4d88732c18e0876a223b20b16045bc30b7f5`),
Gio `glistmodel.c`
(`1b6616bcbc17a08e9dee76f5d292ecf7e497d813bb12abd4bbe1ddbbe2de0daa`),
and the original Pango 1.56.4 release archive
(`17065e2fcc5f5a5bdbffc884c956bfc7c451a96e8c4fb2f8ad837c6413cb5a01`),
along with the exact Pango C source files listed above.
On any unexpected upstream source change, the patch fails instead
of applying a broad textual replacement.

The full probe on devbox exited **0**, and the final unmodified
Emscripten strict-call runtime completed cleanly in Node 24.19.0,
including Pango font-map, layout and font-object cleanup:

```text
PASS SHA256 pinned upstream Pango 1.56.4 and Gio GListModel sources
PASS target-only patched gobject.c
PASS target-only patched gparam.c
PASS target-only patched glistmodel.c
PASS staged patched GObject/Gio target archives, source prefix unchanged
PASS disposable signature-correct Pango 1.56.4 static wasm32 compile
STAGE strict Pango Cairo FreeType font map
PASS strict pango layout lines=1 width=45056 height=19456 unknown=0
PASS strict wasm32 Pango/Cairo text layout, no function-pointer cast emulation
```

The passing run and all compiled target-only archives are preserved
at `.parity/xfce-pango-strict/probe-NOFh7JNC/`.
See `strict-runtime.log`, `strict-link.log`, `source-patch.log`,
`pango-meson.log`, `pango-compile.log`, `gobject.c.compile.log`,
`gparam.c.compile.log` and `glistmodel.c.compile.log`.
Earlier controlled failures identified the individual callback sites,
rather than suppressing the exceptions or prematurely terminating
the process before cleanup.

This establishes a **strict Pango text-layout smoke**, not a complete
strict ABI audit of every GTK3 or Xfce callback, and does not show a
browser GUI, upstream XFCE panel or xfce4-session executable.

### November 28, 2026 source-pinned strict GTK3 Adjustment smoke

The canonical upstream GTK 3.24.53 Broadway build now lives at
`.parity/xfce-gtk3-build/`. Its real static
`gtk-build/gtk/libgtk-3.a` and `gtk-build/gdk/libgdk-3.a`
passed the upstream `gtk-adjustment-smoke.c` under Emscripten's
function-pointer cast compatibility flag. The new independent
strict ABI check deliberately **omits**
`-sEMULATE_FUNCTION_POINTER_CASTS`:

```sh
cd /vibeos
bash wasm/xfce/probe-gtk3-strict-abi.sh
```

The first strict link completed, but Node 24 trapped during
`gtk_adjustment_new()`, at
`type_class_init_Wm -> g_type_class_get -> g_type_class_ref`
(`.parity/xfce-gtk3-strict/runtime.log` before the patch).
The GTK source `gtk/gtkadjustment.c`, SHA-256
`592ce152877541903e25344e7478a904d0c372ce3de1cbbdf8bb2c952c001a3f`,
declares `G_DEFINE_TYPE_WITH_PRIVATE (GtkAdjustment, gtk_adjustment,
G_TYPE_INITIALLY_UNOWNED)`. The upstream GType macro generates a
one-argument class initializer that it casts to the two-argument
`GClassInitFunc`, invalid under strict wasm32 indirect calls.

`wasm/xfce/patch-gtk3-strict-adjustment.py` checks that exact source
hash and macro occurrence before staging a disposable copy.
`probe-gtk3-strict-abi.sh` takes the original GTK build's recorded
Emscripten compile command, rebuilds **only** `gtkadjustment.c.o`
against the already source-verified, signature-correct GType macro
header from the passing Pango probe, and archives the object as
`.parity/xfce-gtk3-strict/libgtk-adjustment-strict.a`.
It links this first, followed by the canonical GTK3/GDK Broadway
archives, the corrected Pango/GObject/Gio archives, and the existing
target-only Cairo/ATK/Epoxy dependencies. The canonical libraries and
the sibling upstream checkout are not modified, and no host ABI
libraries enter the link.

The fully rerun strict Adjustment smoke **passed** with
`--profiling-funcs` and no cast emulation:

```text
PASS pinned upstream GtkAdjustment source, staged untouched for corrected GType macro compilation
PASS isolated source-pinned GtkAdjustment compiled with two-argument GType callbacks
PASS upstream GTK 3.24.53 Adjustment value=7.50 changes=1
PASS strict GTK Adjustment source-pinned wasm32 behavior
```

The source checks, compile log, strict link log and Node runtime
output are retained under `.parity/xfce-gtk3-strict/`
(`gtkadjustment-compile.log`, `link.log`, `runtime.log`).
This checks one real GTK object with a changed value and signal
delivery; it does **not** establish strict compatibility for every
GTK class/interface, Broadway socket/display loop, native XFCE
panel, or session. The preexisting canonical compatibility smoke
remains untouched.

The active vibeOS workspace did not authorize tracked source edits
under the sibling `xfce-demo` project. Build outputs are ignored
and not reproducibly staged by a committed sibling build script.
Do not claim that the native runtime is complete or publish the
temporary dependency prefix as a finished XFCE port.

Official Xfce GitHub mirrors, branch `master` as inspected on the date above:

- [xfce4-panel meson.build](https://github.com/xfce-mirror/xfce4-panel/blob/master/meson.build), project version `4.21.3-dev`, `GPL-2.0-or-later`. Its declared libraries include `cairo`, `garcon-1`, `garcon-gtk3-1`, `glib-2.0`, `gio-unix-2.0`, `gmodule-2.0`, `gtk+-3.0`, `libxfce4ui-2`, `libxfce4util-1.0`, `libxfce4windowing-0`, `libxfce4windowingui-0`, `libxfce4session-client-1`, `libxfconf-0`, and optional X11 components `gdk-x11-3.0`, `gtk+-x11-3.0`, `libwnck-3.0`, `x11` and `xext`.
- [Panel itembar](https://github.com/xfce-mirror/xfce4-panel/blob/master/panel/panel-itembar.c), `panel_itembar_size_allocate` at approximately line 487 in the inspected master source. The upstream routine uses GTK allocation, visibility, natural/minimum dimensions, expand/shrink accounting, and `CHILD_OPTION_SMALL` row packing.
- [Panel preferences](https://github.com/xfce-mirror/xfce4-panel/blob/master/panel/panel-preferences-dialog.c), backed by [Glade UI](https://github.com/xfce-mirror/xfce4-panel/blob/master/common/resources/panel-preferences-dialog.glade) and Xfconf.
- [xfce4-session meson.build](https://github.com/xfce-mirror/xfce4-session/blob/master/meson.build), project version `4.21.2-dev`, `GPL-2.0-or-later`. Its dependencies include `glib-2.0`, `gio-2.0`, `gio-unix-2.0`, `gmodule-2.0`, `gdk-pixbuf-2.0`, `gtk+-3.0`, `libxfce4ui-2`, `libxfce4util-1.0`, `libxfce4windowing-0`, `libxfconf-0`, optional X11 `ice`, `sm`, `libwnck-3.0`, `x11` and optional Wayland display protocol bindings.
- [Session manager](https://github.com/xfce-mirror/xfce4-session/blob/master/xfce4-session/xfsm-manager.c), `xfsm_manager_set_state` around line 257 and its startup, idle, checkpoint, shutdown and shutdown-phase-two flows, with the enum in [xfsm-manager.h](https://github.com/xfce-mirror/xfce4-session/blob/master/xfce4-session/xfsm-manager.h) around line 53.

The Emscripten sysroot probe found none of the corresponding
`libgtk-3*`, `libglib-2.0*`, `libgio-2.0*`, `libxfce4ui*`,
`libxfconf*`, or `libX11*` archives. This is a verified local
dependency gap, not proof that no port can ever be built. The original
Xfce panel additionally expects a window system, GTK/GDK display
backend, event loop, plugin/service discovery and window manager
protocols; the session manager expects session application processes,
system integration and session lifecycle IPC.

## Required work for a real native desktop

1. Build the complete GTK 3 plus GLib/GObject/GIO, Cairo, Pango, font
   rendering, theme, GDK display and protocol dependency chain for the
   `wasm32-emscripten` target. A normal Linux `.so` cannot be linked
   into Emscripten's wasm32 environment.
2. Select and implement an actual GDK backend, such as a browser canvas
   or offscreen rendering backend, and connect native GTK events and
   frames to vibeOS windows. This requires substantial porting, not
   just passing a linker flag.
3. Port or replace Xfconf IPC, Garcon menus, panel plugins and session
   client interfaces with explicit browser host capabilities.
4. Define application lifecycle isolation and threading/worker strategy.
   Browser WebAssembly has no native desktop session manager, OS process
   supervisor, unrestricted POSIX sockets or system power controls.
5. Compile original upstream panel and session sources with their actual
   dependencies, demonstrate an initialized GTK display and interactive
   panel/session, and test in real Chromium before claiming a port.

For the current HTML desktop, a less risky route is to call the small
native algorithm exports from TypeScript only after proving that behavior
and licensing are appropriate. Do not replace functioning DOM controls
with a minimal proof merely to advertise WebAssembly.

## Optional isolated WASM app integration

The existing loader in `src/dom/wasmApps.ts` accepts a version 1 manifest
and hosts the application in the sandboxed
`public/wasm-apps/runtime.html` iframe. No files under `public/` were
created or changed as part of this investigation.

For a future demonstration, place a copy of `xfce-proof.wasm` in
`public/wasm-apps/xfce-proof/` with a `manifest.json` such as:

```json
{
  "version": 1,
  "id": "xfce-proof",
  "title": "Xfce WASM Algorithm Proof",
  "description": "Native C panel packing and session transition test, not the Xfce desktop",
  "runtime": "wasm",
  "wasm": "xfce-proof.wasm",
  "width": 640,
  "height": 400
}
```

The current bare `wasm` runtime displays a list of exports and invokes
`_start` or `main` only if provided. This proof has neither entry point,
so a bare manifest would show export names but **no native panel, no
session GUI and no geometry demonstration**. A more useful interactive
demo would instead select `"runtime": "module"`, add `"js": "index.mjs"`,
and use `index.mjs` to export `mount(api)`. That mount function can
access `api.exports`, allocate a six-integer-per-item buffer, call
`xfce_panel_pack`, render the coordinates as ordinary DOM elements
inside `api.root`, and return a teardown function. The WebAssembly
binary would remain unchanged and the module would stay in the isolated
iframe, without integrating a pseudo-native panel into the live desktop.
Distribution of both the corresponding C source and GPL notice must
be reviewed before publishing the demonstration.

## Browser WebAssembly isolation smoke

`node tooling/smoke-wasm-security.mjs` uses the already-running Chrome
CDP endpoint (default port `9357`) and local development server
(`http://127.0.0.1:4342/`). Override with `VIBEOS_CDP_PORT` and
`VIBEOS_TEST_URL` to test another served build, such as port `4343`.
It opens and closes a disposable CDP tab, does not modify existing tabs,
and never installs or uninstalls a real user app. It checks the
runtime's restrictive CSP, sandbox `allow-scripts` flags without
`allow-same-origin`, blocked parent DOM access, real compiled C WASM
exports, Emscripten C stdout, window cleanup, 404 and malformed
manifest rejection, package path traversal rejection, and unchanged
installation storage. Synthetic invalid manifests are injected only
through a temporary test-tab fetch hook, restored immediately after.

On November 21, 2026, all directly observable checks passed on port
`4342`. The current Chrome CDP setup did not expose the sandboxed
iframe as a child execution context via `Page.getFrameTree` or
`Target.setAutoAttach`; the test therefore marks direct
`location.origin` inspection and a live blocked outbound `fetch`
as **UNVERIFIED**, not successful probes. CSP syntax and host-side
cross-origin DOM protection did pass. These two additional behaviors
need a separate browser target attachment strategy or in-frame
instrumentation to establish directly.

## Licensing and provenance

Both investigated projects declare `GPL-2.0-or-later`. The adapted
proof retains upstream authorship and source links in its C header
and is itself marked `GPL-2.0-or-later`. The verbatim GPL v2 text
from [xfce4-panel COPYING](https://github.com/xfce-mirror/xfce4-panel/blob/master/COPYING)
is stored in `wasm/xfce/COPYING`. This applies to the C-derived source
and its compiled wasm binary. It does not change the license of unrelated
vibeOS code or imply a complete Xfce distribution. If embedding this
binary into an app, evaluate the distribution and corresponding-source
obligations of GPL before shipping it.
