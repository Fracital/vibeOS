# Real libepoxy wasm32 dependency probe

Verified November 22, 2026. GTK 3.24.53 requires libepoxy >=1.4.
The Emscripten build uses upstream
[libepoxy 1.5.10](https://download.gnome.org/sources/libepoxy/1.5/libepoxy-1.5.10.tar.xz)
(MIT), with SHA-256
`072cda4b59dd098bba8c2363a6247299db1fa89411dc221c8b81b8ee8192e623`.

Reproduce:

```bash
bash wasm/xfce/probe-epoxy-deps.sh
```

The script performs an isolated source-hash-checked Emscripten
cross-Meson build of the real upstream libepoxy static archive.
It configures with X11, GLX and EGL backends disabled and does
not link native host GL libraries. It then links a C smoke into
real WebAssembly and runs the upstream token-matching utility
against positive and negative GL extension strings in Node.
Build, install, linker and runtime logs remain under /tmp.

**Limitation:** This is not a validated OpenGL/WebGL dispatch path.
The browser-side graphical GL context is absent. The test proves
upstream libepoxy can compile and execute a non-graphical API under
wasm32, not that GTK3 can draw a frame using it. GTK still needs
Pango, text rendering and a GDK display backend, followed by
Xfce's own panel and session dependencies. No changes are made
to tracked source in the sibling xfce-demo repository.
