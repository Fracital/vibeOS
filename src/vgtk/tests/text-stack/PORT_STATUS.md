# vgtk text stack, stage 0 oracle

Base: 9388e75. Bridge: 7af4b65 + 98b5ebb
(98b5ebb3fcdfb5ed1d15ee812d7acbf1fb3a8229).
No production files, dependencies or default behavior changed.

## Inputs and outputs

- corpus.mjs: fixed text, markup, fonts, sizes 6 through 24 pt, DPI 96/192,
  scale 1/2, all seven Cairo antialias modes, five hint styles, three hint
  metrics modes and five subpixel orders. Includes all pixel reference
  labels, representative port smoke labels, printable ASCII terminal cells,
  combining marks, missing glyphs, mixed direction, wrapping, ellipsis,
  fractional layout sizes, and malformed markup.
- paths.mjs: 168 path command cases (both destination and source scales,
  both fill rules, all antialias modes, joins, caps, dashes, transformed
  lines/curves, arcs, clip, alpha, OVER/SOURCE/CLEAR).
- expected.json: inputs, raw and pixel ink/logical extents, baseline,
  missing-glyph count, raw width and vertical context metrics, SHA-256 of
  physical premultiplied BGRA including stride padding, and path outputs.
- expected.details.json: each line's byte start/length, baseline,
  direction and extents; visual-order runs with UTF-8 byte clusters,
  offsets, font path/face/description and flags (bit 1 = ellipsis);
  per-glyph advance, device position, quarter-pixel phase and actual
  Cairo cached mask metadata/hash. Lines and glyphs are not screenshots.

Source fonts and configuration are copied into the module FS exclusively
from the frozen rootfs.data using rootfs.json offsets. The rootfs has five
DejaVu font files. Cantarell and generic family requests exercise real
Fontconfig fallback, not host font installation. The rootfs manifest
SHA-256 and each imported file SHA-256 are in expected.json.

The corpus is not a full app trace or a Cartesian product of every text
with every size and rendering option. The long strings may be clipped by
the fixed 320x112 logical draw target; their unbounded layout metrics are
still captured. Unknown/empty glyphs are explicit null mask records: Pango
hex-box fallback and decorations are covered by the final drawn pixel hash,
not by the ordinary per-glyph mask query. The individual mask records are
queries of Cairo's native scaled glyph cache at the Pango run coordinates,
not a proof of independent recomposition of each layout.

## Reproduce

Use the coordinator slot and obtain a go for each build/corpus run.
The original bridge is extracted from the renderer commit into private
scratch so no renderer-owned source is changed.

```sh
mkdir -p .parity/text-stack/bridge
git show 98b5ebb:src/vgtk/theme/textRasterizer.c > .parity/text-stack/bridge/textRasterizer.c
git show 98b5ebb:src/vgtk/theme/buildTextRasterizer.sh > .parity/text-stack/bridge/buildTextRasterizer.sh
source /home/dev/emsdk/emsdk_env.sh
slot=/home/dev/.cache/vibeos-coord/slot
build=/home/dev/src/vibeos/.parity/xfce-gtk3-build
cairo=/home/dev/src/xfce-demo/upstream/cairo/src
ftbuild=$build/fontconfig-chain/cairo-ft-build
root=/home/dev/src/vibeos/.parity/ref-aefc3ef/native/v/0a2a5de8c9da0b53
p=src/vgtk/tests/text-stack
$slot build bash .parity/text-stack/bridge/buildTextRasterizer.sh \
  "$build/merged-prefix" .parity/text-stack/runtime/native-text-rasterizer.mjs
$slot build bash .parity/text-stack/bridge/buildTextRasterizer.sh \
  "$build/merged-prefix" .parity/text-stack/details-runtime/native-text-rasterizer.mjs \
  "$PWD/$p/oracle-details.c" -I"$ftbuild" -I"$ftbuild/src" -I"$cairo"
$slot build node "$p/capture.mjs" .parity/text-stack/runtime/native-text-rasterizer.mjs \
  "$root" .parity/text-stack/base-paths.json
$slot build node "$p/capture.mjs" .parity/text-stack/details-runtime/native-text-rasterizer.mjs \
  "$root" .parity/text-stack/extended.json
$slot build node "$p/capture.mjs" .parity/text-stack/details-runtime/native-text-rasterizer.mjs \
  "$root" .parity/text-stack/extended-replay.json .parity/text-stack/extended.json
node "$p/compare.mjs" .parity/text-stack/base-paths.json .parity/text-stack/extended.json
node "$p/compare.mjs" "$p/expected.json" .parity/text-stack/extended.json
cmp "$p/expected.details.json" .parity/text-stack/extended.details.json
```

The replay requires identical module SHA and rootfs provenance. compare.mjs
also allows byte-output validation after a rebuild whose binary SHA changed,
but requires the same bridge, rootfs manifest and font files. Capture writes
full BGRA bytes on text replay mismatches. Path/detail mismatches are reported
as structured assertion differences.

## Measured results (2026-11-26)

- 4398 text cases, 168 path cases, 5298 lines, 324 ellipsized layouts.
- 45376 glyph records, 524 empty/unknown sentinels.
- Baseline bridge text and path metrics/hashes equal to extended bridge.
- Two extended captures byte-identical, including mask hashes.
- Raw and pixel layout calls draw identical BGRA for every valid case.
- Node oracle only. No Chromium/Firefox or full desktop parity claim.
- Baseline module WASM SHA-256:
  eb21fde6cdd5d4710838df6a2af5c17c8d6e5c0cf50c580f633a88d36db9be51
- Instrumented module WASM SHA-256:
  71d102e46ab74efbd2bb96115dbc08df2449611db434ab18fe5d1ec7f931064d
- expected.json SHA-256:
  626e37f970cca9211d14c877ce793eb0f280f6c71659cabb2c0a4ba378a1ef45
- expected.details.json SHA-256:
  94a8574ce9afef9049c59d28dcb2a4a1bc668bcf8fd818a4a257d55765171c52

## Renderer seam

Glyph array entries:
[id, UTF8Cluster, width, xOffset, yOffset, deviceX, deviceY, phaseX, phaseY, mask].
Pango widths and offsets are in units of 1024. Device coordinates use
floor(position + 0.125); phase is the remaining quarter-pixel index, as in
cairo-image-compositor.c. A mask is null or
[format, componentAlpha, width, height, stride, transformX, transformY,
xAdvance, yAdvance, sha256]. Cairo device transform offsets are stored
as the native integer origin used by pixman's glyph cache.

Actual native format/component-alpha frequencies:

| Cairo format | Component alpha | Records |
| --- | --- | ---: |
| A8 (2) | 0 | 31362 |
| A8 (2) | 1 | 6590 |
| ARGB32 (0) | 1 | 3900 |
| A1 (3) | 0 | 2100 |
| A1 (3) | 1 | 900 |

The proposed A8/ARGB32 seam must also support packed A1 or explicitly expand
A1 to A8 with byte-verified equivalence. Preserve component-alpha metadata
even for alpha-only masks, stride, origin, and empty/unknown sentinels.
Native mask hashes include row padding. This is a diagnostic oracle, not a
replacement for the final PangoCairo drawing/pixman exact output gate.

## Stage 2 onward (released 2026-11-26)

The selected path is the TypeScript text stack painting to canvas via
pixel buffers, not DOM text. Stage 2 is split into checked static SFNT
loading, fixed-point scaling, TrueType bytecode v40, autofit, and
smooth/monochrome/LCD mask rasterization. Stage 3 shapes glyph runs;
stage 4 resolves fonts, bidi, markup and Pango layout. Stage 5/7 are
renderer-owned. The WASM adapter remains the default and unchanged.

Port-terminal 6bc7b64c consumes these exact TS layout methods (stage 4/6):
- `PangoTextLayout.measureUnits(text, options): TextLayoutMetrics` is
  the TS equivalent of vgtk_text_layout_units: signed raw Pango units
  (1024 per logical pixel) for ink/logical rectangles and baseline,
  missingGlyphs as an integer count. Width/height options remain
  logical pixels and the call installs the layout for draw.
- `PangoTextLayout.contextMetrics(): TextContextMetrics` is the TS
  equivalent of vgtk_text_context_metrics: raw ascent, descent, height
  (recommended line spacing, not necessarily ascent + descent).
- `PangoTextLayout.fontMetrics(): PangoFontWidthMetrics` retains raw
  approximateCharWidth and approximateDigitWidth. `measure` remains
  the pixel-extents method, not a substitute for measureUnits.
- `GuestPageText.createLayout(overrides, node)` must retain scoped
  font options from the approved port-vgtk-2 change. The terminal
  cannot fall back to browser text measurement.

### Stage 2a: static TrueType load and unhinted scale

Source: FreeType 2.13.3 in the guest build's
fontconfig-chain/freetype/freetype-2.13.3 directory. Modules are under
src/vgtk/theme/freetype and name the upstream source and entry points.
The built ftmodule.h enables the TrueType driver, SFNT and autofit,
smooth and raster1 renderers. ftoption.h enables the bytecode interpreter
and minimal subpixel hinting but not FT_CONFIG_OPTION_SUBPIXEL_RENDERING;
the direct FT_Property_Get probe returned interpreter version 40.

The direct C oracle links the same guest archive (not host FreeType).
The following checks all passed on the five pinned rootfs fonts:
- 5 face metadata records (10 fields each).
- 465 distinct stage-0 glyph outlines, including component flattening,
  tags, contour endpoints, unscaled advance and origin.
- 3255 unhinted scaled outlines at seven nominal 26.6 sizes.
- 635 cmap lookups from the stage-0 strings.
- 43681 legacy unscaled kern pairs among corpus glyph IDs.
- 512 FT_MulFix / FT_DivFix signed boundary operations.

Limitations: only valid static glyf/loca TrueType is supported. Format 4
and 12 Unicode cmap and format 0 horizontal kern are implemented; CFF,
variation data, other font formats, malformed-font recovery, and
FT_Hypot-dependent scaled component offsets are not implemented.
The frozen font tree has no CFF or variable font. No hinted outlines or
bitmap parity are claimed by this checkpoint.

Reproduction (coordinator slot, private output; obtain approval):
```sh
source /home/dev/emsdk/emsdk_env.sh
slot=/home/dev/.cache/vibeos-coord/slot
export PKG_CONFIG_LIBDIR=/home/dev/src/vibeos/.parity/xfce-gtk3-build/merged-prefix/lib/pkgconfig
export PKG_CONFIG_PATH=''
p=src/vgtk/tests/text-stack
out=.parity/text-stack
root=/home/dev/src/vibeos/.parity/ref-aefc3ef/native/v/0a2a5de8c9da0b53
mkdir -p "$out/ft-runtime"
ft=/home/dev/src/vibeos/.parity/xfce-gtk3-build/fontconfig-chain/freetype/freetype-2.13.3
$slot build emcc "$p/freetype-oracle.c" -I"$ft/include" -I"$ft/src/truetype" -I"$ft/src/autofit" -o "$out/ft-runtime/freetype.mjs" \
  --no-entry -O0 -pthread -sPTHREAD_POOL_SIZE=1 -sALLOW_MEMORY_GROWTH=1 \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=node \
  -sEXPORTED_RUNTIME_METHODS=ccall,HEAPU8,HEAP32,PThread \
  -sEXPORTED_FUNCTIONS=_malloc,_free $(pkg-config --cflags --static --libs freetype2)
$slot build node_modules/.bin/tsc --target ES2022 --module ES2022 \
  --moduleResolution bundler --strict --skipLibCheck --outDir "$out/ft-compiled" \
  src/vgtk/theme/freetype/*.ts
$slot build node "$p/freetype-load.test.mjs" "$out/ft-runtime/freetype.mjs" \
  "$out/ft-compiled" "$root"
```

### Stage 2b: unhinted smooth and Harmony LCD rasterization

The TypeScript ftoutln/ftgrays/ftsmooth path ports the FreeType 2.13.3
integer cell rasterizer, quadratic DDA and Harmony subpixel geometry.
Direct guest FreeType comparison passes 16740/16740 bitmaps including
metadata, pitch and every byte (465 glyphs, four sizes, three origins,
three smooth modes). Cairo mask conversion additionally passes all
3600 explicit no-hint non-monochrome regular DejaVu Sans records in
stage 0, including phase, origin, stride, component alpha and SHA-256.
Use the input nominal font description for the 26.6 size, not the
rounded description reported by Pango (e.g. 9.999 for 10 pt).
The direct oracle now includes ft_test_bitmap. Run the stage 2a
reproduction and additionally:
```sh
$slot build node "$p/freetype-cairo.test.mjs" "$out/ft-compiled" "$root"
```
Packed A1 conversion is implemented at the mask boundary but the
monochrome outline rasterizer and its corpus validation are still pending.
No hinting, shaping, layout or browser parity is claimed.

### Stage 2c: unhinted monochrome raster1 and packed A1

Ported the ftraster.c profile construction, integer Bezier subdivision,
vertical and horizontal sweeps, and dropout rules. The direct FreeType
comparison now passes 22320/22320 bitmaps (5580 monochrome plus 16740
smooth). The persisted Cairo mask test passes 4200/4200 records, including
600 packed A1 masks with native stride, origin, component-alpha metadata
and padding bytes. Both device scales are covered. A1 stays packed at
the seam; no A8 expansion is necessary for exact native mask bytes.
TrueType scan-mode tags and dropout mode are accepted by the rasterizer,
but hinted outlines and hint-derived scan modes still need verification.

### Stage 2d: native TrueType bytecode v40

The ttinterp.ts interpreter ports the font program, pre-program and glyph
instruction execution in FreeType 2.13.3 ttinterp.c. The loader supplies
raw and scaled point zones, four phantom points, recursive composite
placement and scan-mode tags. All five staged faces pass 140 native
prep-state comparisons (seven sizes, normal/mono/LCD/LCD-V), including
CVT, storage, graphics state and function count. All 13020 hinted outline
comparisons across the same matrix match every coordinate, tag, contour,
outline flag, and grid-fitted horizontal metric. The test intentionally
excludes LIGHT/autofit and does not yet claim Cairo hinted mask parity.
The interpreter has explicit failures for unported instructions and
invalid program limits; arbitrary non-corpus font programs are unverified.

```sh
$slot build node "$p/freetype-hint.test.mjs" "$out/ft-runtime/freetype.mjs" \
  "$out/ft-compiled" "$root"
```

### Stage 2e: Cairo native and no-hint masks

All 37652 persisted Cairo masks on the native and no-hint paths pass
exact metadata and SHA-256 comparison across the full five-face corpus.
This includes monochrome A1, phase, synthetic oblique (the pinned
90-synthetic.conf matrix xy=0.2), run-specific font sizes, and both
device scales. Default and slight non-monochrome hinting is excluded
because it selects the LIGHT autofit driver in the pinned configuration:
7200 masks remain, not covered by the native TrueType interpreter.

```sh
$slot build node "$p/freetype-cairo-native.test.mjs" "$out/ft-compiled" "$root"
```


### Stage 2f: LIGHT Latin autofit

Ported the FreeType 2.13.3 autofit Latin blue-zone metrics, outline
topology, segment/stem/edge analysis, vertical grid fitting, and strong
and weak point interpolation. The pinned build does not use stem
darkening. Direct native LIGHT checks on all five faces and seven sizes
pass 2730 outline and style-metric comparisons for the Latin default
base-character style (including digits). The 525 other-style or
non-base cases are explicitly excluded, not claimed exact. The
test-only oracle reads private native style metrics after FT_Load_Glyph;
it does not change the guest archive or call its private symbols.

All remaining 7200 saved stage-0 default/slight non-mono masks pass
metadata and SHA-256, so the complete 44852 non-null saved mask corpus
is exact, including packed A1, DPR 1/2, and every saved phase.
This is a glyph-mask gate, not full text compositing or browser RGBA
parity. Non-Latin autofit styles, script assignment and arbitrary fonts
are not validated here.

```sh
$slot build node "$p/freetype-light.test.mjs" "$out/ft-runtime/freetype.mjs" \
  "$out/ft-compiled" "$root"
$slot build node "$p/freetype-cairo-light.test.mjs" "$out/ft-compiled" "$root"
```

### Stage 2g: unified sized-font seam

CairoFtFont(face: SfntFace, options: CairoFtOptions) in cairoFont.ts
selects native/no-hint/LIGHT glyph loading, applies synthetic oblique,
and exposes outline(glyph), mask(glyph, phaseX, phaseY) and
deviceAdvance(glyph). pixelSize is the nominal device size, before
26.6 rounding; layout logical units and DPR must be supplied by the
caller. The mask result preserves the native packed A1 / A8 / ARGB32
format, component alpha, stride and device transform origins.
All 44852 saved non-null masks now pass through this one API with exact
xAdvance and yAdvance as well as metadata and bytes. The current LIGHT
implementation is the Latin default style; other autofit styles need
script/style classification and their own tests. Empty/unknown Pango
sentinels remain the responsibility of layout and the renderer.

```sh
$slot build node "$p/freetype-cairo-font.test.mjs" "$out/ft-compiled" "$root"
```

## Stage 3: HarfBuzz OpenType shaping

The static-font OpenType shaper in harfbuzz/otShape.ts implements
script/langsys feature selection, coverage and class tables, GSUB
single, ligature and chained contextual substitutions, GDEF lookup
filtering, GPOS single/pair/mark attachments, UTF-8 byte clusters,
canonical composition, and Arabic joining feature stages. The joining
data comes from the pinned HarfBuzz 10.4.0 Unicode 16 generated table.
It does not use browser shaping or WASM at runtime.

Direct guest HarfBuzz 10.4.0: 3040/3040 cases exact, with glyph IDs,
clusters, advances and both offsets compared. Five fonts, four scales,
Latin and Arabic (including lam-alef and marks), Hebrew, Greek and
missing-codepoint input. The Devanagari samples lack a matching Indic
font, so no full Indic shaping claim. Stage-0 Pango run comparison:
4736/4736 runs, 41348 glyphs exact using oracle item boundaries;
1108 runs are excluded due to markup, ellipsis, tabs/newlines or
unknown/empty glyph handling, which belongs to stage 4. Arbitrary
OpenType lookups, variation fonts, normalization beyond exercised
paths, language mapping outside the pinned scripts and unsupported
complex shapers are not validated.

```sh
mkdir -p "$out/hb-runtime"
$slot build emcc "$p/harfbuzz-oracle.c" -o "$out/hb-runtime/harfbuzz.mjs" \\
  --no-entry -O0 -pthread -sPTHREAD_POOL_SIZE=1 -sALLOW_MEMORY_GROWTH=1 \\
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=node \\
  -sEXPORTED_RUNTIME_METHODS=ccall,HEAPU8,HEAP32,PThread \\
  -sEXPORTED_FUNCTIONS=_malloc,_free $(pkg-config --cflags --static --libs harfbuzz)
$slot build node_modules/.bin/tsc --target ES2022 --module ES2022 \\
  --moduleResolution bundler --strict --skipLibCheck --outDir "$out/hb-compiled" \\
  --rootDir src/vgtk/theme src/vgtk/theme/harfbuzz/*.ts
$slot build node "$p/harfbuzz-shape.test.mjs" "$out/hb-runtime/harfbuzz.mjs" "$out/hb-compiled" "$root"
$slot build node "$p/harfbuzz-pango-runs.test.mjs" "$out/hb-compiled" "$root"
```

## Stage 4a: Fontconfig and FriBidi checkpoints

`fontconfig/fontSet.ts` scans the staged static TrueType family names,
weight, slant, spacing and Unicode cmap. It reads family substitution,
alias and synthetic-font settings from the staged config; it supports
the family/weight/slant/coverage matching subset, not the full FcPattern
expression language or FcLangSet matching. For the 4826 non-markup,
non-bidi, non-tab, non-ellipsis saved runs, selection matches all saved
font files (using the emoji-family override from Pango itemization).
1018 other runs are excluded until itemization and layout are tested.

`fribidi/bidi.ts` implements paragraph embedding levels, weak/neutral
type resolution, bracket pairs, explicit embedding and isolates, and
visual run ordering. The generated tables are Unicode 16.0.0 data
from the pinned FriBidi 1.0.16 source, not saved oracle output.
672 direct native comparisons pass (corpus paragraphs plus directed
embedding/isolate/bracket cases, four base-direction choices).
This is not yet the entire upstream Unicode conformance suite.

```sh
$slot build node_modules/.bin/tsc --target ES2022 --module ES2022 --moduleResolution bundler --strict --skipLibCheck --rootDir src/vgtk/theme --outDir "$out/fc-compiled" src/vgtk/theme/fontconfig/fontSet.ts
$slot build node "$p/fontconfig.test.mjs" "$out/fc-compiled" "$root"
mkdir -p "$out/bidi-runtime"
$slot build emcc "$p/fribidi-oracle.c" -o "$out/bidi-runtime/fribidi.mjs" --no-entry -O0 -pthread -sPTHREAD_POOL_SIZE=1 -sALLOW_MEMORY_GROWTH=1 -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=node -sEXPORTED_RUNTIME_METHODS=ccall,HEAPU8,HEAP32,PThread -sEXPORTED_FUNCTIONS=_malloc,_free $(pkg-config --cflags --static --libs fribidi)
$slot build node_modules/.bin/tsc --target ES2022 --module ES2022 --moduleResolution bundler --strict --skipLibCheck --rootDir src/vgtk/theme --outDir "$out/bidi-compiled" src/vgtk/theme/fribidi/bidi.ts
$slot build node "$p/fribidi.test.mjs" "$out/bidi-compiled" "$out/bidi-runtime/fribidi.mjs"
```

## Stage 4b: unconstrained Pango itemization and raw layout

The new pango/font.ts and pango/layout.ts modules compute font extents,
raw logical-unit geometry, fallback itemization, UTF-8 clusters, bidi
visual order, tabs, missing-glyph extents, and paragraph line extents.
PangoLayout.measureUnits and PangoLayout.contextMetrics are the pure TS
equivalents of vgtk_text_layout_units and vgtk_text_context_metrics
needed by port-terminal 6bc7b64c. The production interface is not
swapped yet.

Strict compilation passes. All 4396 valid context-metric records and
3784 applicable single-run ink extents are exact. All 3892 unconstrained
layout cases have exact raw metrics and glyph run geometry. Constraints,
single-paragraph controls, ellipsis, markup and font-width metrics
remain; the preliminary width metric implementation was isolated after
1256 of 4398 records disagreed and is not part of this checkpoint.

```sh
$slot build node_modules/.bin/tsc --target ES2022 --module ES2022 --moduleResolution bundler --strict --skipLibCheck --rootDir src/vgtk/theme --outDir "$out/pango-compiled" src/vgtk/theme/pango/layout.ts
$slot build node "$p/pango-font.test.mjs" "$out/pango-compiled" "$root"
$slot build node "$p/pango-layout.test.mjs" "$out/pango-compiled" "$root"
```

### Stage 4c: constrained wrapping and alignment checkpoint

Word, character and word-character wrapping, soft hyphen insertion at
in-word breaks, collapsed trailing whitespace, single-paragraph newline
handling, paragraph-height checks and base-direction alignment now pass
the complete non-markup, non-ellipsis subset: 4064/4064 raw layouts and
glyph run geometry. The line-break classifier covers the corpus paths,
not the full UAX #14 conformance suite.

### Stage 4d: Pango markup checkpoint

Pure TS parser (pango/markup.ts) produces decoded text and effective
attribute lists indexed by UTF-8 bytes, preserving nested scope, font,
foreground/background and decorations for the renderer. Run style/rise
are retained on PangoRun. Fixed synthetic-oblique ink by transforming
the unskewed font-space bbox and hinted underline metric rounding.
All 4072 non-ellipsis raw layouts and run geometry pass, including
8 valid markup cases at both DPRs. Both invalid markup cases reject.
Dedicated parser tests cover nested multibyte text and malformed input.
This is the exercised Pango markup subset; unported attributes fail
explicitly. Actual decoration/color drawing is renderer-owned.

```sh
$slot build node "$p/pango-markup.test.mjs" "$out/pango-compiled"
```

### Stage 4e: start/middle/end ellipsization

Ported logical cluster gap expansion and run splitting from Pango
ellipsize.c, including padded ellipsis advance, minimum elided bidi
level, ellipsis analysis flag, and paragraph/height-dependent last-line
selection. All 4396 valid saved layouts pass raw metrics, per-line
extents/baseline and run flags/geometry, including all 324 ellipsis
cases. Both malformed markup records reject. The tests do not yet
establish complete grapheme-boundary or complex-script conformance.

### Stage 4f: raw font-width metrics and ordered fontset cache

PangoLayout.fontMetrics() returns approximateCharWidth and
approximateDigitWidth in Pango units, matching vgtk_text_font_metrics.
Context char width uses unrounded shaping at the integer rounded
Fontconfig pixel-size scale, divided by Pango's Unicode sample display
width (not UTF-8 bytes or combining-mark count). Digit width comes from
the font's derived absolute-size metrics in a context at the font-map
DPI (96). The recursive entry is installed with zero digit width before
the nested layout computes its own metrics. A 256-entry fontset LRU
retains the derived metrics by resolved font/options/size/language and
drops entries when their last fontset reference is evicted, matching
pangofc-fontmap.c and pangocairo-font.c. No corpus values are used by
runtime code.

Ordered replay passes all 4398 font-width pairs, including 124 native
zero digit widths, and all 4398 context-metric records. The replay also
checks subsequent layout extents, including invalid markup rejection.
Independent full layout regression: 4396/4396 valid records, per-line
extents and flags, run geometry; 3784 single-run ink checks, all exact.
Strict TS compilation and markup parser tests pass.

```sh
$slot build node "$p/pango-width.test.mjs" "$out/pango-compiled" "$root"
```

The three requested stage-4 gates (markup, ellipsis, width metrics) are
now corpus-exact. The sample languages are en/he/ar/hi plus Pango's
default sample fallback; other languages, arbitrary markup attributes,
and complete fontset lifetime behavior outside the tested sequence
are not established. Stage 5 drawing/compositing and the four browser
RGBA cells remain renderer-owned. The WASM backend is not retired.

### Stage 4g: owner UI corpus inventory and first replay

harvest-ui.mjs inventories pinned owner worktrees (source hashes, line
numbers, capture hashes/JSON paths), literal widget text, static model
strings, fonts, constraints and unresolved dynamic call sites. Captured
widget rect widths and generated font/constraint combinations are marked
as probes, not claimed to be actual Pango allocation traces. Appfinder
source is from port-appfinder-parity (the port-appfinder tree is currently
on apps-as-commands). The saved owner captures mostly expose metadata and
screenshots, not complete Pango call records. In particular Thunar and
panel captures do not expose all tree/menu text. Source-only markup
fragments are negative parser probes, not complete app invocations.

Native oracle is the already-built port-terminal raw Pango module
(1a03cfd2f7e987d4cd26d48646a1bbaf1f13bafe3b0c1417a730aa6f50884d9b).
Uses the identical stage-0 rootfs/font SHA checks. Raw and pixel metrics
and BGRA hashes at 1x/2x are captured; TS replay asserts raw and font/context
metrics, not yet the stage-5 draw hashes. Fixed Pango overall layout ink
union to include zero-area line extents, as in pango-layout.c.
2517/2517 raw/reject, width and context records exact (2452 valid, 65
source-fragment rejects), 4904 native BGRA hashes. Original 4396 valid
layouts still exact, including flags and runs.

```sh
$slot build node "$p/harvest-ui.mjs" /home/dev/src/vibeos/.claude/worktrees "$out/ui-inputs.json"
$slot build node "$p/ui-oracle.mjs" /home/dev/src/vibeos/.claude/worktrees/port-terminal/.parity/raw-pango-stack/runtime/native-text-rasterizer.mjs "$root" "$out/ui-inputs.json" "$out/ui-expected.json"
$slot build node "$p/ui-replay.test.mjs" "$out/pango-compiled" "$root" "$p/ui-inputs.json" "$p/ui-expected.json"
```

### Stage 4h: complete owner model values and pixel extents

Harvest actual menu desktop entries and Appfinder abstracts/tooltips by
executing the owner model functions, including alpha markup; captured
Task Manager text and measured part content widths; Thunar fixture and
frozen guest names; panel menu and clock strings; logout labels and
bold heading; Mousepad monospace smoke/empty-document inputs; and
gtk-client reference entry, click and tick states. The inventory records
source/capture hashes and distinguishes allocation probes from traces.
The notifyd GTK-only anchor probe is rejected by native Pango and TS;
GtkLabel handles links outside its Pango rendering path. No unsupported
attribute was found in the valid complete owner markup harvested here.

Two Appfinder tooltip mismatches were fixed by allowing slash as a word
break opportunity (Pango/UAX14 SY break for ordinary paths). This is not
a claim of complete Unicode line breaking. Added PangoLayout.measure()
and shared inclusive rectangle rounding per pango_extents_to_pixels;
the replay checks raw and pixel extents independently.

707/707 model cases exact in raw/pixel metrics (706 valid, 1 reject),
font width and context metrics. First UI inventory 2517/2517 still
exact, including pixel extents. Total 3224/3224 UI replay records
(3158 valid, 66 expected rejects) and 6316 native BGRA hashes ready
for stage 5. Original 4396/4396 valid layout and run geometry checks,
4398/4398 ordered width checks and strict TS compilation pass.

```sh
UI_ROOTFS="$root/rootfs.json" $slot build node "$p/harvest-ui-models.mjs" /home/dev/src/vibeos/.claude/worktrees "$out/ui-model-inputs.json"
$slot build node "$p/ui-oracle.mjs" /home/dev/src/vibeos/.claude/worktrees/port-terminal/.parity/raw-pango-stack/runtime/native-text-rasterizer.mjs "$root" "$out/ui-model-inputs.json" "$out/ui-model-expected.json"
$slot build node "$p/ui-replay.test.mjs" "$out/pango-compiled" "$root" "$p/ui-model-inputs.json" "$p/ui-model-expected.json"
```

Coverage limit: existing owner captures are not exhaustive bridge
invocation traces, so dynamic text/font/constraint tuples cannot all
be recovered read-only. Full trace collection from the WASM layout
bridge in owner scenes is needed to close that coverage gap. No new
browser runs or stage-5 TS draw comparisons were performed.

### Stage 4 live Pango invocation corpus (2026-11-26)

The live application corpus is now `ui-live-inputs.json` plus
`ui-live-expected.json`. Every constraint in it comes from an actual bridge
invocation (including -1, which is the real unconstrained request). The
earlier `ui-inputs.json` and `ui-model-inputs.json` remain synthetic/source
regression fixtures, not the authoritative live UI corpus. The extractor
records the legacy probe mapping: 178 of 1,144 prior probe rows have a
matching app/string in the live traces and are superseded by its recorded
tuples; 966 have no observed matching app/string. These include source
fragments, generated alternatives, other settings and unvisited states.
They are not represented as recorded constraints. No widths are inferred
or copied into the live corpus.

Private stage composition: main 02d36131, owner app directories panel
8fec6ef2, xfdesktop bfbb8eb4, notifyd 1404a698, mousepad 7df2e860,
taskmanager 6c11b069. Existing image/menu dependency 171a7b2d applied only
in the private stage. Raw adapter from terminal 6921d4d5, with native
Pango bridge WASM SHA-256
1a03cfd2f7e987d4cd26d48646a1bbaf1f13bafe3b0c1417a730aa6f50884d9b.
The staged rootfs is not byte-identical to the frozen rootfs as a whole;
all 29 files in the frozen font/config tree are byte-identical. Native
oracle replay uses the frozen ref-aefc3ef rootfs directly.

`trace-bridge.ts` is test-only instrumentation copied into the private
stage by `stage-trace.sh`. It wraps the existing module and layout entry
points, retaining original call order, map/handle lifetimes, raw markup,
font options, both raw and pixel geometry results, DPR and draw target
scale. The private browser runner captures the live port UI via trusted
input. No owner worktrees or shared runtime are modified. The original
four browser cells ran serially in C1, F1, C2, F2 order, each with fresh
profile/private Xvfb and disjoint allowed HTTP/CDP ports.

| Cell | Scene checks | Trace events | Pixel layout | Raw layout | Context | Width | Draw |
|---|---:|---:|---:|---:|---:|---:|---:|
| C1 | 10/10 | 24038 | 8932 | 622 | 4 | 16 | 455 |
| F1 | 10/10 | 23755 | 8722 | 622 | 4 | 16 | 462 |
| C2 | 10/10 | 25214 | 9515 | 622 | 4 | 16 | 448 |
| F2 | 10/10 | 23392 | 8473 | 656 | 4 | 16 | 489 |
| Total | 40/40 | 96399 | 35642 | 2522 | 16 | 64 | 1854 |

All 38,244 ordered layout/context/width results match TS exactly. All
782 deduplicated tuples match raw, pixel, width and context metrics of
the independent native Pango oracle; 398 app/string pairs, 198 new
relative to the two earlier fixtures. There are 1,564 native BGRA target
hashes for stage 5 (two DPRs per tuple). This is not a claim of browser
RGBA parity or draw replay; recorded draw calls retain target parameters,
not output pixel bytes. Firefox reported one guest write errno 29 in
each cell, without failing any scene or Pango comparison.

The new terminal symbol exposed a one-pixel ink extent discrepancy from
the Latin-only LIGHT hinter. `afcjkSimple.ts` implements the one-stem
CJK LIGHT fallback path, using the pinned upstream non-Hani script
ranges, contour-derived segments, light stem shift, strong and weak
interpolation. It is not a full CJK hinter. The direct native FreeType
test exhausts applicable mapped glyphs in the five pinned faces at
five sizes (105/105 outlines including advances, tags and flags).
Existing 4,396 layout, 4,398 font-width and prior UI regression cases
remain unchanged.

Reproduction (from this branch; use the coordinator slot and an
approved resource window for the private browser runs):

```sh
p=src/vgtk/tests/text-stack
slot=/home/dev/.cache/vibeos-coord/slot
stage="$PWD/.parity/ui-live-stage"
traces="$PWD/.parity/ui-live-traces"
$slot build "$p/stage-trace.sh" /home/dev/src/vibeos "$stage"
for pair in 'chromium 1' 'firefox 1' 'chromium 2' 'firefox 2'; do
  set -- $pair
  $slot browser xvfb-run -a -s '-screen 0 1600x1000x24' \
    node "$p/trace-live.mjs" "$stage" "$traces" "$1" "$2"
done
$slot build node "$p/trace-corpus.mjs" "$traces" "$p/ui-live-inputs.json"
$slot build node "$p/ui-oracle.mjs" \
  "$stage/dist/native/session/native-text-rasterizer.mjs" "$root" \
  "$p/ui-live-inputs.json" "$p/ui-live-expected.json"
$slot build node "$p/ui-replay.test.mjs" "$out/pango-compiled" "$root" \
  "$p/ui-live-inputs.json" "$p/ui-live-expected.json"
$slot build node "$p/trace-replay.test.mjs" "$out/pango-compiled" "$root" "$p/live-traces"
$slot build node "$p/freetype-cjk-simple.test.mjs" \
  "$out/ft-runtime/freetype.mjs" "$out/pango-compiled" "$root"
```

The compressed JSONL files in `live-traces/` retain every recorded call
and are verified by SHA-256 and monotonically contiguous per-realm
sequence numbers. The corresponding reports contain stage provenance and
scene outcomes. Live corpus extraction from these checked-in files is
deterministic. The captured states include default windows, typed
terminal/editor inputs, menu scenes, expanded/collapsed Appfinder and
notifyd settings tabs, not every possible application setting or future
user input.

### Supplemental live capture (2026-11-26)

Coordinator grant mcp-20261126T203852-9b9d0e. The same private stage,
unchanged runtime and fonts, ran serial C1/F1/C2/F2 with the four
supplemental scenes: four panel application submenus, three panel
preference tabs and six dropdown openings, notifyd preference dropdowns,
and Appfinder list mode with the real xfconf item-icon-size value 1.
The Log controls in notifyd were disabled in the first two captures.
A trusted UI click enabling notification logging exposed both dropdowns
in C2/F2, followed by C1/F1 Log-only captures. Every cell now has all
seven notifyd dropdowns observed. No production runtime changes were
needed for these cases.

| Run | Cell | Scene checks | Trace events | Pixel layout |
| --- | --- | ---: | ---: | ---: |
| Supplemental | C1 | 4/4 | 17593 | 7621 |
| Supplemental | F1 | 4/4 | 15869 | 6786 |
| Supplemental | C2 | 4/4 | 20566 | 8989 |
| Supplemental | F2 | 4/4 | 16228 | 6925 |
| Log-only | C1 | 1/1 | 3627 | 1422 |
| Log-only | F1 | 1/1 | 3293 | 1267 |

Combined primary and supplemental corpus: 58/58 scene checks, 173575
trace events, 68652 pixel layouts, 2522 raw layouts, 16 context and
64 font-width metrics: 71254/71254 ordered results exact.
2626 draw calls retain target geometry and color.
926/926 unique live tuples match independent native Pango raw/pixel
geometry, font-width and context metrics; 1852 native BGRA hashes.
516 app/string pairs, of which 212 are new versus the legacy fixtures.
The 926 tuples include the previous 782 and 144 newly observed tuples.
354/1144 legacy probe rows have corresponding observed app/string
tuples; 790 have no matching observed app/string and remain explicitly
probes in the old regression fixtures. No synthetic width is promoted
to the live corpus. This is not exhaustive state-space or browser RGBA
parity. The observed corpus is the union of all ten verified captures.

To regenerate the final corpus from committed traces:
```sh
$slot build node "$p/trace-corpus.mjs" "$p/live-traces" "$out/ui-live-inputs.json" \
  "$p/live-traces/supplemental" "$p/live-traces/log1x"
cmp "$out/ui-live-inputs.json" "$p/ui-live-inputs.json"
$slot build node "$p/trace-replay.test.mjs" "$out/pango-compiled" "$root" "$p/live-traces/supplemental"
$slot build node "$p/trace-replay.test.mjs" "$out/pango-compiled" "$root" "$p/live-traces/log1x" C1 F1
```

Supplemental capture command is the primary command with
TRACE_SUPPLEMENTAL=1 and a distinct output directory. For the recorded
first C1/F1 supplemental runs set TRACE_ENABLE_LOG=0. C2/F2 use the
default logging toggle. The two additional C1/F1 runs use
TRACE_SUPPLEMENTAL=1 TRACE_SCENES=notifyd-dropdowns TRACE_LOG_ONLY=1
and another output directory. All use the same private stage, approved
browser slot and private Xvfb. The per-scene reports retain actual
opened menu text and visible Appfinder rows, and the full compressed
traces retain observed constraints.

### Offline live glyph draw gate (2026-11-26)

The stage 2-4 offline draw check uses all 926 observed live tuples, each
at scales 1 and 2. The test-only glyph traversal uses the renderer
owner's existing Cairo color quantizer and Pixman combine32 functions
from claude/vgtk-render at 3ab5540c. No production compositing seam is
duplicated or changed. The fixed BGRA target includes stride padding.

First pass: 921/926 exact at each scale. All ten differences involved
the Latin caret glyph (four Terminal font variants and one Appfinder
regular expression). Native FreeType classifies it as AF_NONBASE.
Porting the pinned afranges.c Latin non-base ranges to a per-face
glyph set and skipping blue-zone alignment, as in af_latin_hints_apply,
resolved all ten differences without a glyph-specific adjustment.

Final: 926/926 exact at 1x, 926/926 at 2x, 1852/1852 hashes.
Direct native LIGHT Latin non-base outline/advance comparison:
3525/3525 across the five frozen faces and five sizes (512, 853,
1024, 1707, 2048 in 26.6 units). Earlier mask/advance (44852),
Latin LIGHT (2730), CJK one-stem LIGHT (105), Pango layout/run (4396),
font-width (4398), and live/legacy UI geometry (926/3224) tests pass.

Reproduction using the private compiled Pango tree and renderer owner
sources exported read-only:

```sh
mkdir -p "$out/render-oracle-src"
for f in cairoColor pixmanCombine32; do
  git -C ../vgtk-render show 3ab5540c:src/vgtk/theme/cairo/$f.ts > "$out/render-oracle-src/$f.ts"
done
$slot build node_modules/.bin/tsc --target ES2022 --module ES2022 --strict \
  --skipLibCheck --outDir "$out/render-oracle-compiled" "$out/render-oracle-src/"*.ts
$slot build node "$p/ui-glyph-draw.test.mjs" "$out/pango-compiled" \
  "$out/render-oracle-compiled" "$root" "$p/ui-live-inputs.json" "$p/ui-live-expected.json"
$slot build node "$p/freetype-light-nonbase.test.mjs" "$out/ft-runtime/freetype.mjs" \
  "$out/pango-compiled" "$root"
```

This is an offline exact draw gate against native hashes, not browser
whole-scene RGBA parity or a production integration switch. The observed
corpus uses grayscale masks and bold/size/foreground-alpha markup;
arbitrary decorations, missing glyphs and component-alpha compositing
are outside this test's scope.

### Raw TypeScript bridge drop-in (2026-11-26)

Opt-in `vgtk-text=js`; absent, different or explicitly wasm values
retain the original backend. The existing renderer-owned
`textRasterizer.ts` and `guestText.ts` are unchanged. New
`src/vgtk/theme/textRasterizerTs.ts` implements TextRasterizerModule
with the same numeric handle, ccall, aligned heap and raw output
contract. It includes font-map and layout lifetime, raw/pixel layout,
font widths, vertical context metrics, draw and raw cursor entry
points. A failed layout invalidates draw readiness. Unsupported
entries throw; no WASM fallback occurs when selected.

Renderer integration contract (renderer owns the seam swap):

```ts
import {createTsGuestTextModule,tsTextEnabled} from './textRasterizerTs';
import {cairoSolidArgb32} from './cairo/cairoColor';
import {combine32,combineOverComponentAlpha,PixmanOperator} from './cairo/pixmanCombine32';

const compositor={
  solid:cairoSolidArgb32,
  add:(d:number,s:number)=>combine32(PixmanOperator.ADD,d,s),
  over:(d:number,s:number,a:number)=>combine32(PixmanOperator.OVER,d,s,a),
  overComponentAlpha:combineOverComponentAlpha,
};
// Use tsTextEnabled(search) before allocating the selected module.
const tsModule=createTsGuestTextModule(compositor,env);
// Existing mirrorGuestFontTree(fs,tsModule.FS,guestFontRoots(env))
// stages the guest font tree. Pass tsModule to the unchanged
// PangoTextRasterizer constructor, with '/etc/fonts/fonts.conf'.
// Do not route vgtk_cairo_* calls to the Pango module; the renderer
// selects its separate TS Cairo surface factory for those operations.
```

Alternatively `selectTextRasterizerModule(search,native,()=>options)`
returns native unchanged unless explicitly selected. The options
provider supplies the already-staged font/config bytes for a config
path plus the renderer compositor operations. The guest module factory
supplies the structural FS/ENV staging interface for the actual
mirror helper. Its active Fontconfig include/dir subset follows
relative and XDG paths, symlinks and required/optional includes;
unrecognized font formats fail explicitly. The five pinned static
TrueType faces and all 29 staged font/config tree files were verified
against the frozen manifest.

The tests compile the unchanged 6921d4d5 wrapper (SHA-256
99b6934b1a1a87bab2473ec5357a897def18f1379ffa7c0bdbbeac4216f2f555)
and the renderer's existing Cairo/Pixman functions from 3ab5540c
in private scratch. The wrapper's actual PangoTextLayout methods
exercise the new module. The test-only guestText emitted JS import
extensions are adjusted for Node, not the original TS source.

| Gate | Exact / total |
| --- | ---: |
| Ordered live pixel layout calls | 68652/68652 |
| Ordered raw layout calls | 2522/2522 |
| Ordered context metrics | 16/16 |
| Ordered font width metrics | 64/64 |
| Ordered total | 71254/71254 |
| Native BGRA target hashes at 1x | 926/926 |
| Native BGRA target hashes at 2x | 926/926 |
| Native cursor strong/weak rectangles | 1091/1091 |
| Original layout/run geometry | 4396/4396 |
| Original font width pairs | 4398/4398 |
| Original single-run ink geometry | 3784/3784 |

The new cursor implementation retains measured plain text, visual
run extents and resolved line direction. Pango's strong/weak edge
selection and proportional glyph-cluster fallback are exact for
172 captured/directed layouts, including live Mousepad/Terminal,
combining marks, Latin ligatures, Hebrew, Arabic, mixed bidi, wrap,
newlines and ellipsis. Native private cursor oracle from port-vgtk's
textview-caret stage has WASM SHA-256
a3d772b8bdb6c25894323af0d14f1eacdd7e9802072729f32a55ef27e7195f0c.
All pinned faces have empty GDEF LigCaretList records; actual GDEF
ligature carets and complete Unicode grapheme conformance outside
the tested corpus remain unported. The shipping C adapter's
nonempty cursor result was undefined, not a native cursor oracle.

The draw module uses the existing renderer color quantizer, ADD,
OVER and component-alpha functions, supplied by the owner. It
does not implement an independent Cairo path compositor. The
observed 1852 targets all use grayscale and supported markup
(bold, size, foreground alpha). The adapter handles A1 and
component-alpha mask formats at the glyph boundary, but those
draw modes are not validated by this live corpus. Background,
underline/strike paths, unknown-glyph boxes and named foreground
colors currently fail explicitly rather than falling back. This is
an exact offline drop-in checkpoint for the observed live corpus,
not proof of arbitrary Pango draw compatibility or whole-scene
browser RGBA parity.

Reproduce in the approved CPU-only coordinator slot:

```sh
p=src/vgtk/tests/text-stack
slot=/home/dev/.cache/vibeos-coord/slot
out=.parity/text-stack/dropin
root=/home/dev/src/vibeos/.parity/ref-aefc3ef/native/v/0a2a5de8c9da0b53
$slot build "$p/build-dropin-test.sh" "$out" ../vgtk-render
$slot build node "$p/dropin-contract.test.mjs" "$out" "$root"
$slot build node "$p/dropin-replay.test.mjs" "$out" "$root" "$p/live-traces"
$slot build node "$p/dropin-draw.test.mjs" "$out" "$root" \
  "$p/ui-live-inputs.json" "$p/ui-live-expected.json"
$slot build node "$p/dropin-cursor.test.mjs" "$out" "$root" \
  ../port-vgtk/.parity/textview-caret/text/native-text-rasterizer.mjs \
  "$p/ui-live-inputs.json"
```

### Pango renderer decoration and background attributes (2026-11-26)

Ported per-line underline, double/low/error and continuous line variants,
strikethrough weighted by glyph count, overline, background rectangles,
per-part color/alpha change flushes and native error-underline path from
pango-renderer.c and pangocairo-render.c. PangoGlyphCompositor now accepts
optional fillPath(target, paths, rgba, antialias), in logical coordinates
with winding fill and implicit closure. The renderer owner binds it to
the existing Cairo fixed-path/fillCoverage/compositeImage primitives;
the offline fixture demonstrates that binding including padded stride.
No independent path rasterizer. Cairo path AA is DEFAULT, not the font
AA option, matching native. Also corrected native image compositor
glyph overlap selection: rounded phase-zero device extents determine
overlap, masked runs clip to that union, unmasked runs composite glyphs
individually. Context extents use rounded integer HB scale before metric
rounding. This resolves fractional-origin residuals uncovered by the
new corpus. No app-specific positioning adjustments.

Strict TS and 41/41 directed raw layouts, 123/123 native BGRA draws at
each of 1x and 2x (246/246 across opaque, translucent, transparent
backdrops; both integer and fractional origins), all 1852 prior live
BGRA draws, 4396/4396 original layout/run and 4398/4398 width metrics
pass. Reproduction with previous build-dropin-test.sh command, then:
```sh
$slot build node "$p/dropin-extended-draw.test.mjs" "$out" "$root" \
  .parity/ui-live-stage/dist/native/session/native-text-rasterizer.mjs decorations
```
Native module SHA-256 1a03cfd2f7e987d4cd26d48646a1bbaf1f13bafe3b0c1417a730aa6f50884d9b.
Named colors and unknown glyph boxes remain subsequent checkpoints.

### Unknown glyph hex boxes

Native Cairo font matrix uses absolute Pango units rounded to 1/1024
before mini-size calculation. Probe oracle-extended.c links unchanged
guest archives and calls the actual private hex-box info function.
The field dump hexbox-probe.txt compares 8/14/18/24pt (including the
fractional sizes), including digit dimensions, pad, line width,
box descent and height. Use native Cairo stroke coverage for the
frame, not a pre-expanded fill, which quantizes the edges differently.
Normal glyphs remain batched after the missing boxes. Ordinary BMP
and supplementary missing codepoints are covered; explicit show-
ignorables mode and invalid UTF-8 are not exposed by the current API.

29/29 raw geometry, 87/87 1x and 87/87 2x BGRA (three backdrops),
4396/4396 original layout/run, 246/246 decoration draws, strict TS.
The renderer compositor must supply strokePath (closed paths,
miter join, butt cap, miter limit 2, logical line width).
Native probe module SHA-256 be923c79292ebc2a9f41c9472e528e642f980647746bcd1af4fbad3adde8586b.
Build using unchanged 6921d4d5 bridge and build script with
oracle-extended.c as additional C source, then run
dropin-extended-draw.test.mjs with group unknown and HEX_PROBE=1.

### Named color and alpha attributes

Pango's pinned rgb.txt-derived named table and exact 16-bit replication
for 3/6/9/12-digit RGB and 4/8/16-digit RGBA hex forms. Preserve
foreground/background alpha as independent nested attributes, including
the renderer's native zero-as-unset behavior. Explicit alpha is parsed
after the color regardless of attribute ordering; native percentage
values truncate to uint16, and invalid names/alpha are rejected.
Foreground alpha's native markup aliases are alpha and fgalpha,
not foreground_alpha; background_alpha and bgalpha are supported.
Decoration colors use the same parser without alpha hex forms.

39/39 valid raw geometry, 7/7 rejected invalid markup, 117/117 BGRA at
each scale over three backdrops. 246/246 decoration, 174/174 unknown
glyph draws, strict TS and markup unit tests pass. Reproduce with
dropin-extended-draw.test.mjs group colors and the extended native
oracle. Native table from Pango 1.56.4; upstream notice in COPYING-colors.

### Strong/weak cursor geometry and visual movement

Ported Pango visual cursor traversal with byte-index/trailing-count output,
strong/weak ordering, directional line crossing, paragraph versus soft-wrap
boundaries, and native off-layout sentinels. The raw TS entry is
vgtk_text_move_cursor(handle, strong, index, trailing, direction, out);
the two int32 results preserve Pango's byte index and character trailing count.
The shared wrapper is unchanged. The existing cursor position API is preserved.
Native oracle uses the extended C bridge with VGTK_TEXT_CURSOR_ORACLE, module
SHA-256 627487c8372a77beaf8241576cdd9b70c4b3a8867aa6b0dcd1c7e293f69075e0.

Expanded directed and captured-text corpus: 184 layouts, 1190/1190 strong/weak
position pairs, 15056/15056 visual movements (both directions and cursor
strengths, trailing counts 0-3), 184/184 BGRA targets at each of 1x and 2x.
This gate exposed Hebrew/Arabic LIGHT autofit and Latin multi-mark ordering:
select script-specific stem and blue-zone metrics from mapped glyphs,
including nonbase handling and neutral Arabic zones; reorder combining
marks using pinned UnicodeData and HB modified classes before composing,
merging displaced byte clusters. Independent native checks: 42/42 directed
LIGHT outlines and metric records, 3080/3080 HarfBuzz cases.
Regression: 4396/4396 layout/run, 4398/4398 width metrics, 2730/2730
original LIGHT outline/metric cases (525 excluded by original style gate),
44852/44852 mask/advance records, 926/926 captured BGRA targets per scale,
raw heap/lifetime/validation contract and strict TS compile.

The cursor implementation is scoped to the pinned corpus and guest faces,
not a claim of full UAX29 or arbitrary font GDEF ligature-caret support.
The script autofitter likewise covers the directed guest glyphs; general
Hebrew LONG blue search and full HarfBuzz normalization/tailoring for
unrepresented scripts have not been qualified. No shared runtime or owner
tree changes, no browser rerun; these are offline native-oracle gates.

Reproduce after build-dropin-test.sh:
```sh
$slot build node "$p/dropin-cursor.test.mjs" "$out" "$root" \
  .parity/text-stack/extended-native/native-text-rasterizer.mjs "$p/ui-live-inputs.json"
$slot build node "$p/freetype-bidi-light.test.mjs" \
  .parity/text-stack/ft-runtime/freetype.mjs "$out" "$root"
$slot build node "$p/harfbuzz-shape.test.mjs" \
  .parity/text-stack/hb-runtime/harfbuzz.mjs "$out/ts" "$root"
```

### Reference A1/LCD scope audit

The frozen reference rootfs manifest matches the pinned oracle SHA-256.
Fontconfig 10-yes-antialias.conf enables antialiasing and
10-sub-pixel-none.conf selects rgba=none; XFCE xsettings.xml selects
Antialias=-1 (default), RGBA=none. Default text AA thus uses grayscale,
not monochrome or subpixel LCD. The installed default LCD filter config
does not activate LCD rendering without subpixel AA.

All ten existing browser trace files (C1/C2/F1/F2, supplemental four
cells and two log1x cells) contain 173565 font-bearing events, each
with AA=DEFAULT (0), subpixelOrder=0. All 926 unique captured text
inputs across nine live app scopes have those options. The 2517 UI and
707 UI-model probe inputs use GRAY (2), subpixelOrder=0, including the
gtk-client probe. A1 scopes: 0. LCD scopes: 0.

Per the conditional item-5 instruction, no new A1/LCD composited path
is required for these reference scopes. This is an audit-only checkpoint.
Existing synthetic Cairo glyph-mask/advance tests still exercise A1/LCD,
but they are not claims of complete A1/LCD target compositing parity.

```sh
$slot build node "$p/reference-antialias.test.mjs" "$root"
```

### Renderer binding: optional strokePath

Bind PangoGlyphCompositor.strokePath(target,paths,color,aa,lineWidth)
to the existing Cairo fixed-path and strokeCoverage implementation.
Paths and lineWidth use logical coordinates; convert each vertex to
device fixed-point with target.scale exactly once. Close each contour.
Use butt caps (0), miter joins (0), miter limit 2, no dashes, scale CTM,
the full target bounds and the supplied antialias mode. Composite the
coverage with OVER into the existing premultiplied BGRA backdrop,
preserving stride. Do not substitute a pre-expanded winding fill:
native stroke quantization differs for fractional positions.
Executable reference: src/vgtk/tests/text-stack/dropin-fixture.mjs,
compositor.strokePath and paintPath (lines 43-56).

### Ellipsize START / MIDDLE / END

Existing ellipsize.c port qualifies all three modes, with narrow and
fractional widths, multi-paragraph limits, styled runs and bidi.
Corrected signed negative raw height (-N lines per paragraph) and
single-paragraph newline/paragraph-separator rendering using native
bent-arrow polygon rather than a hex frame. The shared wrapper still
rejects height < -1; the directed test exercises -2/-3 through the raw
ABI. Renderer/terminal owner may expose negative line counts in its
shared wrapper; ordinary END with width and default -1 works unchanged.

75/75 geometry, 225/225 BGRA each scale (three backdrops), 4396/4396
prior geometry/run checks, 174/174 unknown glyph draws, strict TS and
raw contract pass. Reproduce with dropin-extended-draw.test.mjs group
ellipsize and extended native oracle. No browser run.

### Wrap modes, indent, spacing and line breaks

Ported word/character break selection to pinned GLib Unicode line-break
property ranges and Pango break.c rule precedence. CHAR uses the
grapheme cursor boundary; WORD uses line-break opportunities; WORD_CHAR
falls back to character breaks when the word cannot fit. Positive
first-line / negative hanging indentation changes available width,
and spacing is between logical line rectangles. Paragraph delimiters
preserve byte offsets for CR/LF, CRLF and U+2029.

Raw optional vgtk_text_set_layout_options(handle, indentUnits,
spacingUnits, justify, justifyLast, autoDir, tabsPointer, tabCount)
sets persistent layout options (lengths in Pango units); tabs are triples
of position, alignment, decimal codepoint. The legacy wrapper remains
unchanged. Items 8/9 will consume the additional reserved fields.
Direct TS PangoLayoutOptions uses logical pixels for length options.

87/87 raw geometry, 261/261 BGRA at each scale (three backdrops),
235/235 native line/char/mandatory boundary triples across 19 strings,
4396/4396 previous geometry/runs, strict TS and contract pass.
The native property table is generated with generate-linebreak-table.mjs
from pinned GLib, not a browser line-break service. The rule port is
qualified on the directed corpus, not every UAX14 tailoring, script,
mandatory separator, or hyphen-removal case. Native oracle WASM SHA256
da320720bd3b67c015930bccdf45bb279950348d46cfc3730d840e585fe8899d.

Reproduce: dropin-extended-draw.test.mjs group wrap; pango-break.test.mjs
with compiled ts directory and extended native module.

### Alignment, justification and auto direction

LEFT/CENTER/RIGHT include unconstrained widest-line offsets and
direction-relative alignment against the context base. Auto direction
propagates the preceding strong paragraph direction into neutral
paragraphs, and can be disabled to force the context base. Justification
distributes proportional expandable-space advances, with the native
pixel-rounding residual, and falls back to grapheme cluster gaps.
Last-line justification is separate from wrapped-line justification.
The existing raw layout-options entry supplies both flags and auto-dir.

93/93 raw geometry, 279/279 BGRA each scale (three backdrops), 4396/4396
original geometry/runs, strict TS and raw bridge contract pass.
Native oracle da320720bd3b67c015930bccdf45bb279950348d46cfc3730d840e585fe8899d.
Reproduce with dropin-extended-draw.test.mjs group alignment.

### Tab arrays and letter spacing

Native tab stop selection, repeated final gap, default space minimum,
left/right/center/decimal alignment, custom decimal character and
indent-relative positions. Scoped letter_spacing in Pango units,
ligature feature suppression and grapheme spacing with hinted half
distribution, trim at visual edges and adjacent tabs, and zero final
wrapped whitespace after spacing. Raw layout-options setter accepts
tab triples; shared wrapper remains unchanged.

57/57 raw geometry, 171/171 BGRA at each scale over three backdrops,
4396/4396 previous layout/run records, strict TS and raw contract pass.
Native oracle da320720bd3b67c015930bccdf45bb279950348d46cfc3730d840e585fe8899d.
Reproduce with dropin-extended-draw.test.mjs group tabs. Directed guest
scope, not a claim of all mixed-bidi tab/attribute/wrap combinations.

### Visible ignorables and invalid UTF-8 (item 10)

Native raw-byte probe against da320720bd3b67c015930bccdf45bb279950348d46cfc3730d840e585fe8899d:
0xff gives one replacement glyph; C0 AF and E2 82 give two;
ED A0 80 gives three; embedded NUL truncates. Pinned fonts render
U+FFFD rather than an X-frame for these malformed bytes. Do not use
TextDecoder's maximal-subpart replacement for this byte entry.

Added raw vgtk_text_layout_bytes(handle,ptr,len,out) and byte boundary
mapping, scoped show markup flags, nickname geometry, visible tab and
line-break paths and optional fillCircle compositor seam. Bind fillCircle
with the renderer's appendArc and fillCoverage as in dropin-fixture.mjs.
The legacy string wrapper is unchanged; byte entry uses explicit length
and the previous layout settings. The byte-specific cursor boundary
mapping is implemented but not independently oracle-qualified.

47/47 directed geometry, 141/141 BGRA at each scale on three backdrops,
4396/4396 original layout/run records, 4398/4398 font widths,
1190/1190 cursor pairs, 15056/15056 visual cursor moves, 184/184 cursor
draws and 926/926 captured draws at each scale. All seven previous
extended draw groups passed again (1263/1263 BGRA per scale, seven
expected invalid markup rejections). 235/235 line boundary triples,
strict TS, markup and bridge contract pass. Reproduce using
dropin-extended-draw.test.mjs group ignorables with the pinned extended
native module, then the previous regression commands.

Qualified on the directed frozen-font corpus, not all possible
ignorable shaping interactions, malformed-byte cursor operations or
foreign fonts. No new browser run. Earlier retained-session error was
cleared by coordinator restart; the prepared patch passed without
implementation changes.

### Raw-byte cursor oracle

Added index_to_pos and xy_to_index raw bridge operations, using
the original byte boundaries and grapheme rectangles, including
outside hits and trailing counts. All eleven item-10 raw byte
cases, including valid controls and embedded NUL, were compared
at every character boundary and end, all valid trailing counts
in each movement direction and strong/weak mode, and device-pixel
hit grid plus edges/midpoints +/- one Pango unit, with five y values.
1x: index 33/33, move 316/316, xy 2125/2125, draw 11/11.
2x: index 33/33, move 316/316, xy 3525/3525, draw 11/11.
Oracle c9ceaa5f399f724792bad92f5d112d599f71154b6b51279e0b26588cc9d2a348
(test-only native exports rebuilt with pinned archives).
Reproduce dropin-byte-cursor.test.mjs with the extended native module.
Strict TS and raw bridge contract pass. This qualifies the directed
byte cases, not every possible grapheme or malformed sequence.

### Protected browser integration diagnostic (2026-11-27)

The text/renderer composition was built in private scratch:
renderer 4544707ff3e78b5f7b79ccd6d78f7355c5962270 (includes
2d5ff365 and the strokePath/fillCircle wiring), with the two raw-cursor
source files overlaid from d42d7a4d1e784ff5fd5601decbc2655aa9506c47,
Task Manager ab12d8ae87722a87ece6346412e6f3407d79cba3 and Mousepad
7df2e860ced78ef287c7486876d9d03fd47b58f1 owner directories. Runtime
assets were copied from np3 56ff4b6b128a1bfca34aa7fb8d028fa88e1147cb.
Strict TS, native manifest, protection, immutable address and leak
checks passed. No owner tree was changed. This is a private source
composition, not a claim that these independent refs are true-merged.

The worker-kernel candidate (both text backends) hit HTML shell
fallback before any app was captured. kernel=c had a ready native
session but only a 1x1 mapped canvas while waiting for shell takeover.
The user-approved diagnostics explicitly allowed fallback. All measured
cells have nativeShell=legacy; **full browser parity is blocked**.
Do not interpret the diagnostic as a passing release gate. Reproduce
with browser-parity.mjs STAGE OUTPUT ENGINE DPR under a private Xvfb and
coordinator browser slot; the default requires native takeover and
exact stable client/frame crops. TEXT_ALLOW_FALLBACK=1 permits
diagnostic captures but does not pass the exact gate. C1 reference
was newly captured; C2/F1/F2 reuse frozen owner reference captures,
with exact source paths and hashes in browser-parity-evidence.json.
Those controls have differing app/session state and some different
viewport sizes, not a pinned same-proc fixture. All crops are natural
size, without rescaling, offset matching or pixel normalization.

C1 same-build WASM vs JS client/frame differences: Thunar 0/0,
Mousepad 0/5, Task Manager 94/94, Notifyd 0/0. All four client
dimensions matched. Task Manager control text differed (Processes 0
vs 9); table/header/body control regions all 0. Mousepad control
frame residual bbox x585..639 y5..20 (title controls, xfwm owner
candidate). This does not prove a text/Cairo defect. Notifyd had 11
DOM fallback markers in both modes, not exact raster qualification.

Owner-region evidence: Thunar frozen divider x170/171 vs candidate
x320/321, identical across the C1 backends. Thunar/vGTK layout owners:
toolbar, sidebar, list and statusbar. Mousepad/vGTK notebook/textview
lower edge; frame residual to xfwm owner. Task Manager/vGTK table
geometry/state and palette: C2 frozen 667373 #fcfcfc pixels vs JS
666674 white pixels; C1 table region 20127 frozen differences,
0 control. Dynamic graph/toolbar differences require identical
process fixture. Notifyd/vGTK grid and layout/DOM text fallback;
C1 grid 26158 frozen differences, 0 control. C1 Notifyd frame
difference above the client is shared; route frame to xfwm owner.
These are routing classifications, not proof of causes in cells
without a same-build backend control. Region counts overlap and are
clipped to the natural client intersection in the evidence JSON.

Final diagnostic matrix (frozen vs JS client/frame RGBA differing pixels;
* = captured but unsettled; NA = no capture):

| App | C1 | C2 | F1 | F2 |
| --- | ---: | ---: | ---: | ---: |
| thunar | 36407/37232 | 125229/128006 | 47832/48669 | 140048/142881 |
| mousepad | 41/46 | 172/427 | 52/102 | 174/343 |
| taskmanager | 20359/20359 | 720682/720850 | 20477/20527* | NA |
| notifyd-config | 42458/43918 | 154770/160610 | 19696/19696 | 75010/75010* |

F2 Task Manager had two timed-out attempts; no pixels reported. F1
Task Manager and F2 Notifyd are unsettled. Other 13 candidate windows
are stable. No same-build WASM capture in C2/F1/F2 within the approved
allocation. Native-shell fallback present in all four JS cells, and
C1 WASM. The integrated gate remains blocked on shell startup and
matching application/session state. No browser process is intentionally
left running.

### Native-shell protected browser regate (2026-11-27)

Supersedes the fallback diagnostic above. Verified np3's read-only recipe
SHA256 ed0acd2cd947fd6d78fd78f1ae39fb81f5970ed688dbf5bf8d2c50d03b29d9dd.
True merges: release 3e9b0827 (21b680af), renderer 2eb13b36
(8e6d707d), Task Manager 2aedb667 (de1c2b1c), Mousepad 7df2e860
(cd51b2a8). The Task Manager merge resolved two status-document
conflicts by retaining both histories. Source cd51b2a8a2566601a25243e57e8c816ecf715e48,
tree 942633c1e59d1f590f16a8a631b668246936f679.

Fresh kernel and pinned text rasterizer, tracked runtime modules, native
stage and normal protected build. Private inputs required the 53
upstream license texts, generated GTK resource archive source and
matching Notifyd SQLite pair. Initial b86c51a74916e5fd stage failed
native launch (Invalid GVDB header); corrected stage 6c273dc74655011a
passed strict TS, protection/leak and eight immutable-address checks.
Native manifest b933d9ccfee67ce53372649f31df052a1fb920bc96982f47ea275ae7f9c0dcd1,
immutable manifest 1f0adcf72baaf5b4a4b4d094dcb9011044c394ee93004d47310fb5954ad9b8f7.
Full provenance in browser-regate-evidence.json.

1280x800, explicit kernel=worker, all four built descriptors enabled,
both text selectors forwarded. Native shell and actual process Worker
8/8 opt-in boots, desktop and both panels at correct DPR backing sizes.
Unflagged root-canvas default-off gate 4/4 exact, stable:
C1 0/1024000, C2 0/4096000, F1 0/1024000, F2 0/4096000.
Fresh frozen references at the same viewport; 1x references reused
after private restage, independent of candidate build. Natural client
and frame crops, no mask, normalization or repositioning. Prior 1024
monitor bug is avoided, not a change to the release's monitor code.

All 16 JS and 16 reference windows populated and stable. All 16 WASM
control windows captured; 15 stable. C1/F1 Thunar readiness retries
reject an empty sidebar or unresolved MIME labels. F2 Task Manager
readiness retry captures all 75 painted labels. The default 750ms F2
WASM control's whole frame remained unsettled; table/header/body are
exact vs JS, but live process count and graph differ. A separate
10000ms attempt with the same supported refresh setting across modes
settled the reference and WASM but JS failed the populated-table
readiness predicate. Retained both attempts; final matrix restores
the 750ms captures, not a mixed-refresh result. F1 Task Manager and
F2 Notifyd previous unsettled JS captures and F2 Task Manager
previous missing JS capture are now stable.

Each entry below is differing RGBA pixels, client/frame; all compared
crop sizes match. Exact whole-window frozen parity is NOT achieved.

| App | C1 frozen/JS | C2 frozen/JS | F1 frozen/JS | F2 frozen/JS |
| --- | ---: | ---: | ---: | ---: |
| Thunar | 2569/3394 | 9757/12535 | 2877/3715 | 10534/13367 |
| Mousepad | 51/51 | 52/52 | 25/25 | 52/52 |
| Task Manager | 20364/20364 | 63714/63714 | 20409/20409 | 64030/64030 |
| Notifyd settings | 41359/42819 | 150828/156668 | 18658/18658 | 69545/69545 |

| App | C1 frozen/WASM | C2 frozen/WASM | F1 frozen/WASM | F2 frozen/WASM |
| --- | ---: | ---: | ---: | ---: |
| Thunar | 2509/3334 | 9912/12690 | 2877/3715 | 10534/13367 |
| Mousepad | 51/51 | 52/52 | 25/25 | 52/52 |
| Task Manager | 20364/20364 | 63570/63570 | 20361/20361 | 64033/64033* |
| Notifyd settings | 41359/42819 | 150828/156668 | 18584/18584 | 69545/69545 |

| App | C1 WASM/JS | C2 WASM/JS | F1 WASM/JS | F2 WASM/JS |
| --- | ---: | ---: | ---: | ---: |
| Thunar | 60/60 | 155/155 | 0/0 | 0/0 |
| Mousepad | 0/0 | 0/0 | 0/0 | 0/0 |
| Task Manager | 2/2 | 290/290 | 163/163 | 554/554* |
| Notifyd settings | 24/24 | 0/0 | 368/368 | 0/0 |

* F2 WASM Task Manager whole-frame unsettled. Neither backend is an
identical proc fixture; these counts are not a passing exact gate.

Residual routing (C1/C2/F1/F2):
- port-thunar/vGTK: toolbar 2433/9652/2408/9790 frozen/JS,
  sidebar 17/32/15/31, list body 47/57/448/542; each same-build
  control zero. Menubar and list header zero in all cells. Status
  60/155/0/0 control differences are folder count text (12 vs 13);
  route state to port-thunar.
- port-mousepad/vGTK: notebook 37/37/18/36, textview 22/10/6/10
  frozen/JS, overlapping regions, lower corner/edge; controls zero.
- port-taskmanager/vGTK: table 20097/63013/20085/63025 frozen/JS,
  header 2437/8207/2437/8207, body 17660/54806/17648/54818.
  Table control 0/0/73/0; F1 differing live row CPU text.
  Live process counts/graph and refresh readiness to port-taskmanager
  (np3 if confirmed proc-provider issue); C1 two graph AA pixels
  to graph renderer/vgtk-render. No matched-data text fault established.
- port-notifyd/vGTK: settings grid 25091/89212/13067/47204
  frozen/JS; same-build 24/0/0/0. C1 switch edge single-channel
  coverage differences to vgtk-render; F1 368 pixels outside grid
  on Help/Close icons, focus/icon state to port-notifyd/vGTK.
  All four cells have 20 Cairo-painted labels (12 transparent,
  8 solid), zero DOM text fallback. F2 prior unsettled state closed.
- xfwm-parity: shared frame/title residuals (Thunar and Notifyd).
  All frame-only counts are available by subtracting the matched
  client count from the frame count, no masking.

Per-region comparisons (all three pairings, natural clipped overlapping
boxes), model text, stability, proof, capture hashes and provenance
committed in browser-regate-evidence.json. Private raw PNGs and logs
in .parity/text-regate/{captures,default-off,pre-readiness,refresh-750,
refresh-10000}. Harness now requires both backend exact comparisons
and stable frames, plus actual Worker and shell backing size; default-off
is independent. No release activation or push. No confirmed remaining
Pango raster residual on matched text; owner differences still prevent
the exact full application gate.

### Backend follow-up 1: Thunar hidden folder state (2026-11-27)

Same accepted protected source cd51b2a8, asset 6c273dc74655011a;
no production change. Direct s.fs list/stat before launch and around
status readiness plus after capture establish the actual home contents.
Natural C1 reproduces 60 pixels with reversed direction from b709b899:
JS has .fontconfig (13 directories), WASM lacks it (12); all other
names/types match. F1 both 12, exact. This is the documented legacy
Fontconfig cache boot race (edaad5ad; Thunar PORT_STATUS), not a
backend shaping, raster, or status-count implementation difference.
The status counts the model's getAllFiles(), including hidden folders.
TEXT_HOME_FIXTURE=1 seeds the actual .fontconfig directory in disposable
homes before enumeration, not a text override, exclusion or pixel mask.
Verify actual count, identical list across the readiness interval, and
unchanged fixture at capture. C1 reuses the naturally matching 13-folder
JS capture and seeds WASM. C2/F2 both 13, F1 natural 12/12.
F2 initial JS sidebar/MIME readiness timed out; retry at 120s succeeded.
Fresh same-build controls, reused independent frozen reference captures.
All paired client/frame dimensions match, all 8 captures stable.

| Cell | Frozen/JS client/frame | Frozen/WASM client/frame | WASM/JS client/frame |
| --- | ---: | ---: | ---: |
| C1 | 2509/3334 | 2509/3334 | 0/0 |
| C2 | 9757/12535 | 9757/12535 | 0/0 |
| F1 | 2937/3775 | 2937/3775 | 0/0 |
| F2 | 10379/13212 | 10379/13212 | 0/0 |

The frozen controls may have a different hidden-folder count; those
unmasked residuals remain owner diagnostics, not a matched-data
frozen parity claim. The backend gate is exact 4/4. Provenance, actual
directory inventories, pixel hashes, natural mismatch and failed
readiness diagnostic: thunar-backend-evidence.json.

### Backend follow-up 2: Notifyd icon and CSS completion (2026-11-27)

Same protected cd51b2a8 / 6c273dc74655011a, fresh JS/WASM native
sessions at 1280x800, reused independent frozen references. No production
change. C1 original 24-pixel difference is on the right edge of the
gauge_ignores_dnd and do_fadeout switches: the shared GtkSwitch CSS
slider, not Pango. Early snapshot shows eight running 200ms border-color
transitions, checked slider border rgb(191,184,177) before completion
and rgb(21,83,158) after. Settled JS differs from old JS exactly 24
pixels at [698,173,710,312), matches old WASM exactly. F1 original 368
pixels at [21,573,675,589) are Help/Close icons: config.worker.ts
publishes settings before its async themed icon set; GtkImage then
decodes/scales/composites. Early JS images have no source/natural
dimensions; final sources 16x16, both force-size ready, matching
source hashes and symbolic Close overlay hash. Settled JS differs from
old JS exactly 368 pixels, matches old WASM exactly. No text or icon
raster algorithm defect established. Require both actual button image
sources loaded, no pending force-size work, no active CSS transitions,
three consecutive identical widget-state probes, then original strict
whole-frame settle gate. Record early/ready/after computed state, image
bytes/overlay hashes, raw screenshots. All eight final captures stable;
both backends have 12 transparent + 8 solid Cairo text labels, no fallback.

| Cell | Frozen/JS client/frame | Frozen/WASM client/frame | WASM/JS client/frame |
| --- | ---: | ---: | ---: |
| C1 | 41359/42819 | 41359/42819 | 0/0 |
| C2 | 150828/156668 | 150828/156668 | 0/0 |
| F1 | 18584/18584 | 18584/18584 | 0/0 |
| F2 | 69545/69545 | 69545/69545 | 0/0 |

No masking, synthetic CSS freeze, animation disabling or asset replacement.
Full client/frame backend equivalence 4/4; shared frozen residuals remain
owner-owned. notifyd-backend-evidence.json and private
.parity/text-backend-residuals/notifyd retain all evidence.

### Backend follow-up 3: Task Manager first populated sample (2026-11-27)

Same protected cd51b2a8 / 6c273dc74655011a. No production source
change. taskmanager.worker.ts collectData gets systemInfo before
updateModel; task-manager.ts getSystemInfo takes numProcesses from
the previous task list. The initial populated table legitimately has
Processes: 0 (task-manager.test.mjs, 4/4 pass). Replace the incorrect
positive-count readiness condition with actual process rows and sampled
CPU/memory status; verify refresh readback, retain consecutive-frame
settling and model observations. F2 10000ms live JS and WASM both
settled; old same-settings frozen reference reused. Live backend delta
154/154, consisting of 68 caret pixels at [374,28,376,62) and 86 graph
pixels on rows 251-254. Header/table/body exact. No relaxation of the
750ms frozen gate or assertion that live histories are identical.

Separate caller-scoped recorded-proc diagnostic uses the Task Manager
owner's fixtureKernelSource helper. Fixture SHA256
4f997c9313bf3c53d7dd01c2af15166f5e64997874f5ae1d38d1a4c03c0c603e;
raw kernel-proc SHA256
b29bee4d843ae45d8606f072d71a46c1d9bba3b0433d841169d2cdf5bce5f48b;
overlay SHA256
c97e29f230098cc1a8742b609c1d2581d436dc10e5e12b13242867bdab3e2a62.
Private HTTP proxy replaces only the versioned kernel-proc module;
all other assets served by the original protected production server.
Protected stage on disk unchanged. Both actual application callers
verified nine PIDs and bytes of all 40 proc files. F2 10000ms fixture
pair stable, identical model, graph exact, 68-pixel caret phase only.
The owner already proved default 750ms graph history movement across
capture intervals in taskmanager/PORT_STATUS.md; this follow-up resolves
the 10000ms readiness failure, not the live/default-rate graph gate.

| F2 diagnostic | Frozen/JS client/frame | Frozen/WASM client/frame | WASM/JS client/frame |
| --- | ---: | ---: | ---: |
| Live 10000ms, frozen 10000ms | 64048/64048 | 63976/63976 | 154/154 |
| Matched proc 10000ms, frozen 750ms | 64333/64333 | 64265/64265 | 68/68 |

Symmetric first-sample diagnostic across all four cells: same proc
fixture, 60000ms refresh, /Net/CursorBlink=false and guest GTK settings.ini
readback, native computed blink=0 and focused entry. Require populated
first model with Processes: 0, stable two consecutive whole frames,
capture within 60000ms of readiness, actual caller fixture bytes.
All eight captures stable, identical model text on each pair, no pixel
mask or excluded regions. F2 JS launch-to-final capture 62066ms
(including 48760ms before model readiness); capture 13306ms after
readiness with count still 0. This is a first-populated-sample predicate,
not the stricter owner launch-to-capture <60000ms gate. Reused original
750ms live frozen references, which are not matched fixture or
refresh/caret settings.

| Cell | Frozen/JS client/frame | Frozen/WASM client/frame | WASM/JS client/frame |
| --- | ---: | ---: | ---: |
| C1 | 20614/20614 | 20614/20614 | 0/0 |
| C2 | 64850/64850 | 64850/64850 | 0/0 |
| F1 | 20662/20662 | 20662/20662 | 0/0 |
| F2 | 65255/65255 | 65255/65255 | 0/0 |

Full client/frame backend equivalence 4/4 under controlled matching
inputs. Original live 750ms differences and original failed F2
readiness are retained, not overwritten. Frozen counts are unmasked
owner diagnostics, not exact frozen application parity. No backend
raster defect established. Evidence taskmanager-backend-evidence.json,
private .parity/text-backend-residuals/{task-live,task-fixture,task-first-sample}.

### Default-on differential and the vgtk-text=js flip (2026-11-28)

Flipped the TypeScript text stack to the session default. The guest text
backend is now chosen by src/vgtk/theme/textBackend.ts: TS by default, and the
wasm guest Pango/Cairo module only for `vgtk-text=wasm`, or `native-all=0`
without an explicit `vgtk-text`. nativeSessionSelectors forwards `native-all=0`
to the session as `vgtk-text=wasm` so turning every JS port off also restores
the wasm text path. tsTextEnabled / cairoBackendFromSearch / selectTextRasterizerModule
all route through textBackend.ts; selectGuestTextModule still throws (no silent
fallback) if the TS module is absent on the default path. Tests updated:
tooling/test-native-session-selectors.mjs, src/vgtk/tests/guest-text-backend.test.mjs,
dropin-fixture.mjs, dropin-contract.test.mjs.

Feature table: src/vgtk/tests/text-stack/FEATURE_TABLE.md lists every
vgtk_text_* feature the wasm program exposes and the oracle that proves the TS
port matches it.

Functional gaps found and closed:
- pango_font_description_from_string: ported fonts.c parsing (field maps,
  size/px, variations/features, field-prefix forms) and the PangoContext
  default description (serif 12pt) merged onto the layout description, plus the
  separate metrics description for pango_context_get_metrics. Before this a
  description without a size or family (e.g. the GTK menu `, weight=0 NaNpx`,
  or `Monospace`/`Serif` alone) measured with wrong extents and wrong context
  metrics. src/vgtk/theme/pango/fontDescription.ts, wired into pango/layout.ts
  and pango/font.ts. Zero/near-zero nominal size now yields a zero matrix (no
  outline, zero extents), matching native. (lockstep-directed.json)
- Pango markup font attributes: rebuilt on the attribute-iterator model
  (pango-markup.c + pango_attr_iterator_get_font): font_desc merges only its
  set fields, inner attributes of a span win over its font_desc, and nested
  big/small/size scale levels apply to the absolute base size as native does.
  src/vgtk/theme/pango/markup.ts. (pango-markup.test.mjs, lockstep-directed.json)
- Multi-script LIGHT autofit: the port hinted every non-latn glyph with Latin
  blue zones. Generated the FreeType 2.13.3 style/coverage/blue data
  (generate-autofit-data.mjs -> afData.ts) and made aflatin.ts data-driven, so
  grek, cyrl, hebr, arab, latp, latb, thai and the rest use their own blue
  stringsets, standard characters and non-base ranges. latn/hebr/arab are
  byte-identical to the previous hardcoded zones (freetype-light 2730/2730).
  A full-glyph sweep against native FreeType (freetype-sweep.test.mjs) over the
  five guest DejaVu faces fell from 11170 to 8289 differing glyph/size pairs.

Remaining residual (pixel-parity drive, not a function gap): the 8289 are all
point-position only; every glyph's advance, point count, contour count and
layout extents equal native. They are the glyphs that take FreeType's fallback
autofit style (AF_STYLE_HANI_DFLT, CJK writing system): symbols, box-drawing,
dingbats, math, arrows, technical, CJK ideographs and emoji outlines.
afcjkSimple.ts is only the one-stem LIGHT subset of afcjk.c, so their LIGHT
vertical hinting can differ from native by up to one device pixel. Text lays
out, wraps, measures, hit-tests and counts missing glyphs identically; only the
rasterized pixels of these symbol/CJK glyphs differ sub-pixel. The full afcjk.c
LIGHT autofitter is the coordinator-tracked parity item to close this.

Live lockstep (TS vs the shipping wasm module and the native cursor oracle, in
Chromium and Firefox at 1x/2x), harness src/vgtk/tests/text-stack/lockstep-*:
terminal C2 js, 9/9 scenes, 110,000+ vgtk_text_* calls, vgtk_text_layout (pixel
metrics) 3316/3316 exact; the only diffs are the CJK-fallback glyphs above
(checkmarks, arrows, emoji), confirmed sub-pixel and offline-reproduced against
the shipping module (lockstep-probe.mjs). The default desktop in the C/en_US
locale renders Latin, Greek, Cyrillic, Hebrew, Arabic and the tested scripts
exactly.
