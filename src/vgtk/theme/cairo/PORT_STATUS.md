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

## Stage 1b: TOR polygon scan conversion

- cairo-polygon.c: single/multiple box edge clipping, integer intersection
  arithmetic, preserve original line and restrict top/bottom, vertical
  closure edges preserve winding.
- cairo-tor-scan-converter.c: 256x15 grid, signed quotient/remainder
  DDA, analytical full-row edge area, subrow spans when an edge
  starts/ends or crosses, winding/even-odd, A8 coverage. JS Maps replace
  C cell-pool allocation and per-row output replaces repeated-row spans.
- 128 deterministic polygon fixtures (concave, crossing, nested,
  offsurface, random), two rules, five TOR antialias modes (DEFAULT,
  GRAY, SUBPIXEL, GOOD, BEST), DPR 1 and 2. Direct public guest Cairo A8
  fill oracle: 1280 masks per cell, 2211840/8847360 pixels at 1x/2x,
  all exact in Node, Chromium, Firefox. 33177600 exact pixel comparisons.
- Initial offsurface fixture exposed the need for Cairo's edge clipper
  (expected alpha 222, unclipped converter 213). Corrected by porting
  upstream clipping, not changing coverage rounding.

Still open: FAST uses the distinct TOR22 converter and NONE the mono
converter; rectangle/box compositor dispatch and curve decomposition,
stroke, operators and complete image-context/adapter remain open.

## Stage 1c: NONE and FAST scan conversion

- cairo-mono-scan-converter.c: pixel-center samples, half-down fixed
  conversion, winding spans and native one-pixel-gap coalescing.
- cairo-tor22-scan-converter.c: independent 4x4 grid, floor-quantized
  edges and TOR22 coverage conversion (not downsampled TOR).
- Same 128 polygon fixtures, two fill rules, two antialias modes, 512
  masks per cell. Node, Chromium and Firefox at DPR 1 and 2: 884736 and
  3538944 pixels per DPR respectively, 13271040 exact pixel comparisons.
- All seven public antialias modes now have independently tested polygon
  coverage implementations. Box dispatch and stroke/path conversion
  remain open. No production selection change.

## Stage 1d: fixed paths, curves and arcs

- cairo-path-fixed.c: deferred moves, degenerate lines, collinear slope
  comparisons, implicit close/move and path interpretation.
- cairo-spline.c: fixed midpoint de Casteljau, native squared tolerance,
  emitted coordinates and tangents; flattening retains C command order.
- cairo-arc.c: native tolerance-driven cubic segmentation and angle
  normalization; default context point conversion and affine matrices.
- Public Cairo copy_path and copy_path_flat oracle: 160 paths, three
  tolerances, two copy modes, device scale 1 and 2, Node and four browser
  cells. 5760 exact paths and 861072 exact command/coordinate words.
- Fill edge generation closes open subpaths. Full path raster dispatch,
  clip-dependent curve optimization, rectangle boxes, strokes and image
  compositing are not yet complete. Production selection unchanged.

## Stage 1e: fill coverage dispatch

- cairo-path-fill.c box extraction and the rectangular and rectilinear
  tessellation paths; Cairo's original fixed-area span quantization.
- Preserve the rectangular tessellator's ordered edge merge, stop queue,
  continuation and update logic. An initial AA_NONE shared-edge fixture
  exposed native continuation behavior that differs from ideal winding
  coverage; the C sweep logic, not a special case, resolves it.
- No-extra-clip path fill dispatcher: box coverage versus clipped
  polygon TOR, mono or TOR22 coverage.
- 128 public Cairo A8 path fixtures, two fill rules and seven AA modes.
  1792 masks per cell, 10752 masks and 46448640 exact pixel comparisons
  in Node, Chromium and Firefox at 1x and 2x.
- Arbitrary clip stack, stroke paths and image compositing still open.

### Stage 1f: pen and dash primitives

- `cairoPen.ts`: Cairo pen vertex generation, matrix major axis and unity-scale checks, fixed slopes, active clockwise/counterclockwise vertex and fan bounds.
- `cairoStrokeDash.ts`: native dash normalization and phase state, including odd counts, zero-length entries, and reflected or negative offsets.
- Private guest Cairo oracle compares exact pen and dash outputs across Node, Chromium and Firefox at 1x/2x: 8,982 cases, 2,374,806 exact scalar comparisons. No runtime switch. Stroke outline generation and image compositing remain open.

## Stage 1g: undashed generic stroke contours

- cairo-path-stroke-polygon.c: device/user face vectors, miter limits,
  bevel and round joins, square/butt/round caps, tangent-based spline
  stroking and degenerate subpaths. Native contour edge directions and
  emission order are retained.
- The first 2x backtracking square-cap fixture found alpha 211 vs 212.
  Private guest outline oracle confirmed all 17 edges (119 words)
  exactly, isolating the discrepancy to TOR. The port now retains
  native double-reversal bucket order, alternating merge tie order
  and the original subrow/full-row traversal.
- Public Cairo A8 oracle: 32 paths x 3 widths x 2 miter limits x 3 caps
  x 3 joins x 7 antialias modes. Node and all four browser cells pass
  72576 masks and 313528320 exact pixel comparisons. The outline
  oracle requires the guest Cairo internal source and generated build
  include directories, as the pen/dash oracle does.
- Rectilinear stroke dispatch, generic dashed stroker, floating blends,
  image compositing, and the adapter still require separate gates.

## Stage 1h: stroke coverage dispatch

- Cairo rectilinear stroker, rectangle fast path, and generic dashed
  external-edge stroker, including native tangent/join and dash phase.
- Public A8 oracle: 16 paths, five dash patterns, three widths, three
  cap styles, three join styles and all seven antialias modes.
  Node, Chromium and Firefox at DPR 1 and 2 pass 90720 masks,
  391910400 exact pixel comparisons.
- TOR and fill coverage regression matrices remain exact (33177600
  and 46448640 pixels respectively). No adapter switch.
- First browser attempt timed out because the private fixture server
  omitted auxiliary test modules. Corrected the allowlist; all four
  browser cells passed on retry.

## Stage 1i: remaining Cairo blend operators

- Pixman float combiner port: SATURATE, COLOR_DODGE, COLOR_BURN,
  SOFT_LIGHT, HSL_HUE, HSL_SATURATION, HSL_COLOR, HSL_LUMINOSITY.
- Explicit binary32 evaluation and native UN8/UN16 conversion.
- Public Pixman composite oracle: 16384 premultiplied source and
  destination pairs, each operator with and without A8 masking.
  Node and four browser DPR cells pass 1310720 exact pixel words.
- This completes the Cairo-exposed scalar operator set. Image
  compositor coverage, source filters and adapter remain separate.

## Stage 1j: solid-source image compositing

- Native Cairo operator mapping, mask-bounded and unbounded semantics,
  SOURCE and CLEAR span interpolation, solid paint-alpha reduction,
  and Pixman solid UN16 input for float blend operators.
- SATURATE's opaque-source optimization depends on whether the native
  span renderer actually omits the mask. TOR and TOR22 now optionally
  emit maskless span flags using unquantized grid-area changes, not
  merged coverage bytes.
- Public Cairo ARGB32 paint and fill oracle across all 29 operators,
  six color pairs, solid opacity masks, rectangles and triangles.
  Node and all four browser DPR cells pass 13572 cases and 7600320
  exact premultiplied pixel words.
- Additional clip paths and image sampling remain separate gates.

## Stage 1k: default image pattern sampling

- Cairo GOOD/EXTEND_NONE source pattern filtering, source-bounded
  composite extents, offset balancing and 16.16 transform correction.
- Native nearest, bilinear and separable box convolution, narrow and
  wide paths, including reflections and mixed scales.
- Native ARGB32 oracle: 16 transforms x six operators, Node and all
  four browser DPR cells, 576 cases and 894240 exact pixel words.
- Initial scaled OVER mismatch was corrected by using Cairo's
  source-bounded extents for the transform correction point.
- Clip/context integration and adapter gate remain.

## Stage 1l: independent TypeScript surface adapter

- TsCairoRasterizer and TsCairoImageSurface implement the existing
  image/context API with pure TypeScript paths, paint, stroke, state
  save/restore, transforms, patterns and integral rectangular clips.
- Existing direct Cairo path oracle passes unchanged: 23 assertions
  in each Node scale and 24 in each browser cell, including independent
  pixel buffers, exact BGRA and opaque canvas RGBA and lifetime checks.
  Six cells total 58515 exact pixels.
- The guest C adapter remains active. Non-integral or nonrectangular
  clips currently fail explicitly; they need their own native gate
  before any production replacement.

## Stage 1m: rectilinear clips, bounded operators

- Disjoint fixed 24.8 clip boxes, intersection of clip stacks, even-odd
  rectangular holes, fractional edges and outward-rounded extents.
- Bentley-Ottmann polygon intersection for disjoint clip boxes.
  Native sweep intersection rounding and deferred edge continuation
  retain the original line endpoints.
- Paint uses rectangular coverage; fill/stroke preserve native
  box/polygon dispatch. The native aligned-box CLEAR stroke source
  behavior is retained rather than normalized to ideal Cairo semantics.
- Differential adapter test: five clips x six shapes x three AA modes
  x ten bounded operators, 900 cases per cell, 5400 cases and 18144000
  exact pixels across Node and four browser cells.
- Complex clip with unbounded operators is explicitly rejected pending
  the native traps fallback. Arbitrary polygon clip paths remain open.

## Stage 1n: same-antialias path clips, bounded operators

- Clip path snapshots survive save/restore. The newest path is combined
  with the fixed box region before older paths in native order.
- Bounded box draws use the clip polygon AA; bounded polygon draws with
  matching AA intersect the shape with the path-only clip after applying
  the original boxes to the shape.
- Even-odd input is reduced to winding edges in a separate sweep before
  polygon intersection, matching the native reduction order.
- Differential matrix: five path clip configurations (triangle, circle,
  nested paths, disjoint fractional boxes, even-odd ring), six draw
  shapes, three AA modes, ten bounded operators; 5400 cases, 18144000
  exact pixels across Node and all four browser cells.
- Remaining: mixed AA polygon clips and unbounded complex clips require
  the traps-compositor fallback. No production switch.

## Stage 1o: Pixman trapezoid masks

- Signed 16.16 edge walkers; native A1 north-west center tie rule and
  A8 15-by-17 sample grid, saturating additive overlap, surface clipping.
- Direct guest pixman_rasterize_trapezoid oracle: 264 cases per cell,
  1584 cases and 3294720 exact mask pixels across Node and browser DPRs.
- The Cairo fallback dispatcher and clip masks are not switched yet.

## Stage 1p: Cairo trapezoid tessellation

- Bentley-Ottmann winding and even-odd tessellation with deferred
  collinear stopped-edge continuation. The older trap-specific
  intersection rounding and containment tests are separate from polygon
  intersection's signed exactness flags.
- Direct guest Cairo tessellation and retessellation followed by Pixman
  A1/A8 rasterization: 528 cases per cell, 3168 cases and 9123840 exact
  pixels across Node and browser DPRs, including self-crossing paths.
- Remaining: connect fallback coverage/compositing to the context.

## Stage 1q: integral disjoint clips with unbounded operators

- Native trapezoid coverage for fractional shape edges within integral
  clip regions, and aligned-box fixup's early return when bounded and
  unbounded dimensions match.
- Guest adapter oracle: 144 additional cases per DPR cell, 864 cases
  and 2903040 exact pixels across Node and browser DPRs.
- Fractional and path clip surfaces with unbounded operators, and mixed
  antialias clip stacks, remain unsupported.

## Stage 1r: unbounded operators with fractional and path clips

- Native clip surface from Cairo tessellation and Pixman trapezoid masks.
  Paint's stolen clip boxes are not applied twice.
- Expanded oracle: 720 cases per DPR cell, 4320 cases and 14515200
  exact pixels across Node and browser DPRs (includes 1q regression).
- Mixed-antialias clip stacks remain unsupported.

## Stage 1s: mixed antialias clip fallback

- Shape-mask compositor uses an outward-rounded region for geometry,
  then sequential clip coverage with native Pixman UN8 multiplication.
- Aligned box compositor groups clip paths by its DEFAULT/NONE AA
  rule; SOURCE uses the separate shape-mask path instead of masked
  aligned-box compositing. SOURCE and CLEAR retain UN8 mask rounding.
- Mixed AA clip and draw oracle: 1260 cases per cell, 7560 cases and
  25401600 exact pixels across Node and all four browser DPRs.
- Existing same-AA clip fixtures remain exact in both Node scales.

## Stage 1 final adapter

- Shared CairoSurface/CairoSurfaceFactory interface and explicit
  vgtk-text=js page selection. WASM remains the default; no JS-to-WASM
  fallback. Pango stays on the existing backend until the separate
  text-stack integration.
- Merged browser-green a8e483fe locally. Preserved later Cairo scan
  converter deltas, scoped font options, and guarded cursor oracle.
- Full combined direct-oracle suite passed at DPR 1 and 2 in Node,
  Chromium and headed Firefox. Both factory selections passed the
  unchanged direct Cairo surface contract and all prior stages passed.
- Actual desktop and frozen-reference gate is separate.
