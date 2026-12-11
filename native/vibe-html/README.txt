vibe-html: the vibeNative HTML/CSS engine (docs/VIBENATIVE_ROADMAP.md, phase N1)

The engine is KrunkNative's in-house HTML/CSS engine (client/src/html/engine) with its GL and
GLFW ties cut: textures go through src/engine/vh_tex.h, host services (clock, clipboard,
cursor, files) through src/engine/vh_platform.h, and display lists are drawn by
src/engine/sw_backend.c, a CPU port of shaders/html_ui.frag. gl_backend.c stays for a GL
build (VIBE_HTML_GL=ON). No JavaScript runs: <script> is ignored.

Layout
  include/vibe_html.h      public API (open a page, render to premultiplied RGBA8)
  src/engine/              engine modules (cascade, layout, paint, text, images, widgets)
  src/core/                DOM-ops API (html_dom.h) and the html_ui dispatcher
  tools/render.c           vibe-html-render, the headless renderer
  third_party/             FreeType, Lexbor, NanoSVG, simplewebp, stb_image (README.txt)

Build (no system libraries beyond libc and libm)
  cmake -S native/vibe-html -B ~/.cache/vibenative-build/html/build -G Ninja -DCMAKE_BUILD_TYPE=Release
  cmake --build ~/.cache/vibenative-build/html/build

Render
  vibe-html-render page.html out.png --size 1280x800 [--dpr 1] [--bg #ffffff] [--clock 0]
    [--frames 2] [--css extra.css] [--repeat 10] [--hide-scrollbars] [--rects "sel;sel"]
  The raster runs in horizontal bands on every online CPU up to 16
  (VIBE_HTML_RASTER_THREADS=N overrides); output is identical for any thread count.

Pixel diff against Chromium
  Serve a build (python3 -m http.server 4461 in dist/), then in a browser slot:
    node tooling/vibe-html-snapshot.mjs   static snapshots of the live desktop (DOM, CSS,
                                          assets) in ~/.cache/vibenative-build/html/pages
    node tooling/vibe-html-diff.mjs       renders each snapshot with Chromium and vibe-html;
                                          chrome.png, vibe.png, diff.png and report.json in
                                          ~/.cache/vibenative-build/html/diff
