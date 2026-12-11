Third-party code used by vibe-html. Each directory is an unmodified upstream copy (the same
copies KrunkNative vendors under client/lib/); fixes go upstream or into a newer copy, never
into these files.

freetype/     FreeType 2.14.3, glyph rasterization. FreeType License (FTL) or GPLv2, see
              freetype/LICENSE.TXT. Built with zlib, bzip2, PNG, HarfBuzz and Brotli off.
lexbor/       Lexbor 3.1.0 amalgamated (HTML5 parser, DOM, CSS parser, selectors).
              Apache-2.0, see lexbor/LICENSE and lexbor/README.md for the pinned commit.
nanosvg/      NanoSVG and NanoSVGRast, SVG images. zlib license, see nanosvg/LICENSE.txt.
simplewebp/   simplewebp, still WebP decoding. BSD-3-Clause, see simplewebp/README.md.
stb/          stb_image, PNG/JPEG/GIF/BMP decoding. Public domain or MIT, see the end of
              stb/stb_image.h.
