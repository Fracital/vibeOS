# Native ATK wasm32 dependency milestone

Verified November 22, 2026. This is a real upstream accessibility
library build for GTK3, not an upstream XFCE executable or a browser
display backend.

GTK 3.24.53 requires ATK >= 2.35.1 in the upstream
[meson.build](https://github.com/GNOME/gtk/blob/gtk-3-24/meson.build).
The chosen upstream source is
[ATK 2.38.0](https://download.gnome.org/sources/atk/2.38/atk-2.38.0.tar.xz)
(LGPL-2.1-or-later), with source archive SHA-256:

```text
ac4de2a4ef4bd5665052952fe169657e65e895c5057dffb3c2a810f6191a0c36
```

Run this from the vibeOS repository root:

```bash
bash wasm/xfce/probe-atk-deps.sh
```

The reproducible probe checks the tarball hash, uses the sibling
xfce-demo Emscripten 7.0.1 installation and target-only GLib and
GObject 2.86.0 prefix, and builds the unmodified upstream ATK
source through cross-Meson. All compile/install outputs remain
under an isolated temporary directory. The linked C smoke test
instantiates a genuine GObject and AtkNoOpObject, writes/reads the
accessible name and role, and accesses its AtkStateSet.

Validation: script and C WASM runtime both passed, with this output:

```text
2.86.0
2.86.0
2.38.0
PASS atk=AtkObject role=38 name=vibeOS native ATK probe states=available
PASS real ATK 2.38.0 archive built and linked to executable wasm32 GObject runtime
```

Evidence is in /tmp/xfce-atk-wasm-MEEih0RA, including meson-setup.log,
meson-compile.log, meson-install.log, smoke-link.log, smoke-runtime.log,
the static libatk-1.0.a archive and the executable Emscripten wasm.

**ABI caveat:** A strict WebAssembly smoke without function-pointer
cast compatibility failed in GObject's type_class_init_Wm because
upstream ATK manually registers one-argument class-init callbacks
where GClassInitFunc expects two arguments. The passing smoke enables
Emscripten's EMULATE_FUNCTION_POINTER_CASTS=1 option at link time.
This makes the actual upstream library executable but has runtime
costs and does not solve every callback ABI mismatch for GTK/XFCE.
It is a documented compatibility technique, not evidence that
the upstream source is fully ported.

The sibling checkout and shared dependency prefix were not modified.
ATK advances the GTK dependency chain but does not address Pango,
HarfBuzz, libepoxy, GDK browser display integration, or the remaining
Xfce panel/session dependencies. See XFCE_WASM_BUILD.md for those.
