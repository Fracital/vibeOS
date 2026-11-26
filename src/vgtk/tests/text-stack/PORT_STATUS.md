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

The stage 2/3/4 start is held by lil xan pending vida's text rendering
decision. The WASM adapter remains the default and unchanged.
