# vgtk text stack feature table (TypeScript Pango/FreeType/Cairo vs wasm)

Every user-visible text feature the wasm guest Pango/Cairo module (textRasterizer.c
linked against Pango 1.56.4, FreeType 2.13.3, HarfBuzz, FriBidi, Fontconfig
2.17.1, Cairo 1.18.7) exposes through the vgtk_text_* ABI, and whether the
TypeScript port (src/vgtk/theme/pango, freetype, fontconfig, cairo) implements
it. "Oracle" is the differential that proves it: the live lockstep (TS vs wasm
in the browser, src/vgtk/tests/text-stack/lockstep-*), the shipping-module
drop-in gates (dropin-*.test.mjs), the component unit tests, or the full-glyph
sweep against native FreeType (freetype-sweep.test.mjs).

## Font resolution and metrics

| Feature | TS module | State | Oracle |
| --- | --- | --- | ---: |
| pango_font_description_from_string (family list, size, px, weight, style, stretch, variant, gravity, variations, features, field-prefix forms) | pango/fontDescription.ts | exact | lockstep-directed.json, pango unit |
| Context default description merge (serif 12pt) for unset fields | pango/fontDescription.ts mergeDescription/contextDefaultDescription | exact | lockstep-directed.json |
| Fontconfig family substitution, aliases, generic fallback, order | fontconfig/fontSet.ts | exact | fontconfig.test.mjs 4826/4826 |
| Match by family/weight/slant with coverage (missing-glyph fallback) | fontconfig/fontSet.ts match() | exact | pango-font, lockstep |
| approximate char/digit width metrics (per-language sample, recursion) | pango/layout.ts fontMetrics/fontDigitWidth | exact | pango-width 4398/4398 |
| Context ascent/descent/line-height (raw units, not ascent+descent) | pango/font.ts context, layout contextMetrics | exact | pango-font ctx 3784/3784 |
| Zero/near-zero nominal size (0 matrix: no outline, zero extents) | pango/font.ts zero path | exact | lockstep-directed.json |

## Shaping and itemization

| Feature | TS module | State | Oracle |
| --- | --- | --- | ---: |
| HarfBuzz OpenType shaping (GSUB/GPOS, kern, mark, mkmk, curs, dist, ligatures) | harfbuzz/otShape.ts | exact | harfbuzz-shape 3080/3080 |
| Arabic joining and shaping | harfbuzz/arabicJoining.ts, otShape | exact | harfbuzz-shape, lockstep |
| Bidi paragraph levels and visual reordering (FriBidi) | fribidi/bidi.ts | exact | fribidi.test.mjs |
| Combining-mark reorder (UnicodeData + HB modified classes) | harfbuzz/combiningClass.ts | exact | dropin-cursor |
| Script itemization and per-run font/emoji fallback | pango/layout.ts itemize | exact | pango-layout 4396/4396 |

## Rasterization (FreeType + Cairo glyph compositor)

| Feature | TS module | State | Oracle |
| --- | --- | --- | ---: |
| TrueType glyph loading and unhinted scaling | freetype/ttgload.ts | exact | freetype-load |
| TrueType bytecode interpreter (native v40 hinting) | freetype/ttinterp.ts | exact | freetype-hint |
| LIGHT autofit, Latin writing system (latn) | freetype/aflatin.ts | exact | freetype-light 2730/2730 |
| LIGHT autofit, other Latin-system scripts: grek, cyrl, hebr, arab, latp, latb, thai and the rest, from the generated FreeType style/blue data | freetype/aflatin.ts + afData.ts (generate-autofit-data.mjs) | exact on guest glyphs | freetype-sweep |
| CJK/symbol/box-drawing LIGHT autofit (fallback style HANI) | freetype/afcjkSimple.ts | one-stem subset; vertical hint of some symbol/CJK glyphs differs <=1px (advance and metrics exact) | freetype-sweep: see parity note below |
| Smooth (grayscale) antialias masks, phase and overlap | freetype/ftsmooth.ts, cairo/pango draw | exact | dropin-draw 926/926 per scale |
| Monochrome and A1/LCD mask formats at the glyph boundary | freetype/cairoMask.ts, pango/draw | exact (synthetic); reference scopes are grayscale only | reference-antialias |
| Synthetic oblique (slant) | freetype/cairoFont.ts, pango/font | exact | lockstep |
| Pixman OVER/ADD/component-alpha glyph compositing | cairo/pixmanCombine32.ts, pango/draw | exact | dropin-draw |
| Cairo image surface (paths, fill, stroke, clip, patterns, dashes) | cairo/*, cairoRasterizerTs.ts | exact for text/graph use | lockstep cairo.readPixels |

## Layout

| Feature | TS module | State | Oracle |
| --- | --- | --- | ---: |
| Ink and logical extents, baseline (raw units and pixel rounding) | pango/layout.ts | exact | pango-layout, lockstep |
| Word / char / word-char wrapping (UAX14 line-break tables) | pango/breaks.ts, lineBreakData.ts, layout | exact | pango-break 235/235 |
| First-line / hanging indent, line spacing | pango/layout.ts layoutOptions | exact | dropin-extended-draw wrap |
| Left / center / right alignment and auto direction | pango/layout.ts | exact | dropin-extended-draw alignment |
| Justification (word and last-line, cluster fallback) | pango/justify.ts | exact | dropin-extended-draw alignment |
| Tab stops (left/right/center/decimal, repeated gap) | pango/tabs.ts | exact | dropin-extended-draw tabs |
| Letter spacing (scoped, ligature suppression, edge trim) | pango/tabs.ts, layout | exact | dropin-extended-draw tabs |
| Ellipsization START / MIDDLE / END (narrow, fractional, bidi, styled) | pango/ellipsize.ts | exact | dropin-extended-draw ellipsize |
| Paragraph separators CR/LF/CRLF/U+2029, single-paragraph mode | pango/layout.ts | exact | pango-layout |

## Markup and attributes

| Feature | TS module | State | Oracle |
| --- | --- | --- | ---: |
| Pango markup (span and b/i/u/s/tt/big/small, entities, nesting) | pango/markup.ts | exact | pango-markup |
| font / font_desc attribute (field-masked merge, attribute precedence) | pango/markup.ts, fontDescription | exact | lockstep-directed.json |
| size: absolute pt, Pango units, percent, named levels, smaller/larger, nested scale over absolute base | pango/markup.ts | exact | pango-markup, lockstep-directed.json |
| weight / style / family / stretch / variant attributes | pango/markup.ts | exact | pango-markup |
| Named colors and 3/6/9/12-digit RGB, 4/8/16-digit RGBA | pango/colors.ts | exact | dropin-extended-draw colors |
| Foreground/background alpha (alpha, fgalpha, bgalpha, percent) | pango/markup.ts, decorations | exact | dropin-extended-draw colors |
| Underline (single/double/low/error), overline, strikethrough, their colors | pango/decorations.ts, draw | exact | dropin-extended-draw decorations |
| Background rectangles, per-part color flushes, native error-underline | pango/decorations.ts | exact | dropin-extended-draw decorations |
| Rise (super/sub baseline shift) | pango/markup.ts, layout | exact | lockstep |
| show flags (spaces, line-breaks, ignorables) and visible glyphs | pango/ignorables.ts, draw | exact | dropin-extended-draw ignorables |

## Missing glyphs

| Feature | TS module | State | Oracle |
| --- | --- | --- | ---: |
| Hex-box fallback for BMP and supplementary missing codepoints | pango/ignorables.ts boxLabel, layout hexbox, draw | exact | dropin-extended-draw unknown |
| Visible space dot and tab arrow, paragraph bent-arrow | pango/draw.ts | exact | dropin-extended-draw ignorables |
| Invalid UTF-8 replacement (0xff, C0 AF, surrogate bytes, embedded NUL) | pango/ignorables.ts decodePangoBytes | exact | item-10 raw byte probe |
| Missing-glyph count in layout metrics | pango/layout.ts | exact | pango-layout |

## Cursor and hit-testing

| Feature | TS module | State | Oracle |
| --- | --- | --- | ---: |
| Strong/weak cursor geometry (byte index, bidi edge selection) | pango/cursor.ts cursorPositions | exact | dropin-cursor 1190/1190 |
| Visual cursor movement (both directions, trailing counts, line crossing) | pango/cursor.ts moveCursorVisually | exact | dropin-cursor 15056/15056 |
| index_to_pos and xy_to_index (inside/trailing, outside hits) | pango/cursor.ts | exact | dropin-byte-cursor |
| Raw-byte cursor boundary mapping | pango/cursor.ts, ignorables | exact | dropin-byte-cursor |

## Known parity-drive residual (not a functional gap)

CJK, symbol, box-drawing, dingbat, math, arrow and technical glyphs take
FreeType's fallback autofit style (AF_STYLE_HANI_DFLT, CJK writing system,
because the pinned build has AF_CONFIG_OPTION_CJK). afcjkSimple.ts implements
only the one-stem LIGHT subset of afcjk.c, so the LIGHT vertical hinting of
those glyphs can differ from native by up to one device pixel. The full-glyph
sweep (freetype-sweep.test.mjs) measured this: across the five guest DejaVu
faces at five sizes, every differing glyph differs in point positions only.
Advance widths, point counts, contour counts and layout extents are identical
to native for all glyphs. So text lays out, wraps, measures, hit-tests and
reports missing glyphs identically; only the rasterized pixels of these
symbol/CJK glyphs differ sub-pixel. This is a pixel-parity-drive item (the full
afcjk.c LIGHT autofitter), tracked for the coordinator, not a text-function
difference, and the default desktop (C/en_US locale) renders Latin, Greek,
Cyrillic, Hebrew, Arabic and the tested scripts exactly.
