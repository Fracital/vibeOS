Third-party code used by vibe-html. Each directory is an upstream copy (the same copies
KrunkNative vendors under client/lib/). One local fix, marked VIBE-HTML in lexbor/lexbor.c,
stays until upstream has it: lxb_selectors_state_after_find() climbs on to the next
ancestor when an :is() or :where() compound behind a descendant combinator fails, so
`:where(#vibeos-root) *` (the desktop's box-sizing rule) matches at every depth.

freetype/     FreeType 2.14.3, glyph rasterization. FreeType License (FTL) or GPLv2, see
              freetype/LICENSE.TXT. Built without zlib, bzip2, PNG and HarfBuzz; Brotli (WOFF2)
              comes from the system libbrotlidec when CMake finds one.
lexbor/       Lexbor 3.1.0 amalgamated (HTML5 parser, DOM, CSS parser, selectors).
              Apache-2.0, see lexbor/LICENSE and lexbor/README.md for the pinned commit.
nanosvg/      NanoSVG and NanoSVGRast, SVG images. zlib license, see nanosvg/LICENSE.txt.
simplewebp/   simplewebp, still WebP decoding. BSD-3-Clause, see simplewebp/README.md.
stb/          stb_image, PNG/JPEG/GIF/BMP decoding. Public domain or MIT, see the end of
              stb/stb_image.h.
