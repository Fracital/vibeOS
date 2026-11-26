# Cairo and pixman TypeScript port

Pinned cairo 1.18.7 (guest source checkout 07adef44b00a9765e9bdb92c4e6f3772debc83c2),
pixman 0.44.2 (release sources in cairo/subprojects/pixman-0.44.2).
Source locations and license selection follow tooling/stage-native.mjs.
Oracle is the existing guest Cairo/pixman archives, linked separately
from the production module. No Canvas path drawing or new dependencies.

## Stage 1a: arithmetic primitives

- cairo-fixed-private.h: fixed24.8 conversions and integer parts.
- cairo-color.c and pixman-solid-fill.c: 16-bit premultiplied colors.
- pixman-combine32.c/.h: all unified-alpha integer combine32 operators
  (CLEAR through ADD, MULTIPLY, SCREEN, OVERLAY, DARKEN, LIGHTEN,
  HARD_LIGHT, DIFFERENCE, EXCLUSION), component-alpha OVER.
- pixman-inlines.h: wasm32 7-bit bilinear interpolation weights.
- cairo-primitives-oracle.c and cairo-primitives.test.mjs use the actual
  guest public APIs. 196652 exact assertions per environment (Node,
  Chromium 1x and 2x, Firefox 1x and 2x). 983260 checks in total.

Not yet implemented: pixman floating combiners (SATURATE, color dodge,
color burn, soft light, HSL operators), component-alpha operators other
than OVER, source-transform/filter selection and clipping, Cairo
coverage interpolation for SOURCE/CLEAR, scan converters, path/spline
construction, stroking/dashes, image surface/context integration.
These are distinct upstream paths, not approximations. Stage 1 is not
complete; no production backend selection changes, no fallback from a
claimed JS implementation to WASM. Stage 5 is pending the text decision
in .handoff/vgtk-text-stack.md.
