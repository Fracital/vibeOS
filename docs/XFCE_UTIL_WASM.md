# Native libxfce4util WASM milestone

Verified November 22, 2026. Unlike a generic GTK prerequisite, this
build uses **actual upstream XFCE project source**. It does not build
the panel or session executables.

The source is
[libxfce4util 4.21.0](https://archive.xfce.org/src/xfce/libxfce4util/4.21/libxfce4util-4.21.0.tar.xz),
released October 8, 2026 and declaring GPL-2.0-or-later in Meson.
The release archive has SHA-256
`205677cb96b778e5079eeac80f3a636d2a909b08fcf2aa05bfe4513c69c27f29`.

```bash
bash wasm/xfce/probe-libxfce4util.sh
```

The script verifies the source checksum, cross-compiles upstream
libxfce4util with Emscripten 7.0.1 against the existing wasm32
GLib/GObject/GIO target prefix, installs libxfce4util.a and
libxfce4util-1.0.pc under an isolated temporary directory, and
links/executes a real C WASM smoke. The runtime test checks XFCE's
upstream string replacement, UTF-8 duplication and library version
functions.

This is an Xfce library, not an XFCE panel plugin, GTK GDK display,
native process manager, or finished browser desktop. The independent
xfce-demo tracked checkout and common target prefix remain untouched.
