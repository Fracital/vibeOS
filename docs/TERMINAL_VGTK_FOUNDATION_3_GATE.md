# Terminal vGTK foundation #3: protected exact regression gate

**Pre-run declaration:** 2026-11-29, before browser capture and before the
Terminal foundation release preparation. This is a flag-off shared-widget
foundation only. It does NOT default-enable the native terminal app.

## Provenance and strict acceptance

- Control: live `origin/master` at
  `fe55d565aae30c4f8857b646489bac2fc6c72768`, which includes the
  shipped Appfinder #1 and Settings #2 foundations and is deployed as
  Cloudflare version `cbc695fb-bab4-4b24-873b-34c1c17ce52e`.
- Candidate: the same master plus the *four* isolated commits on
  `claude/terminal-vgtk-foundation-3`: `2541c8ba` (GTK notebook, color,
  combo, overlay and PNG/GIF loaders), `c915630a` (chooser save/filter),
  `72622a55` (label attributes without replacing Appfinder mnemonics),
  `f83ebc1e` (GtkMenuBar on Appfinder menus). At the time of this declaration,
  the candidate is `f83ebc1e830bd8313fd7c61a034c6abbf25e0cef`.
- Both control and candidate must be protected full+lite release artifacts,
  built via the release-template pipeline with the same frozen native
  runtime and source settings; no mutable shared native-output links.
  The control is the already-built Settings #2 release, whose
  `.parity/settings-foundation2-release/log/release-fe55d565/build-prepared`
  contains exact manifest hashes. The candidate is independently rebuilt.
- `tooling/notifyd-foundation-gate.mjs` is a **pre-existing committed**
  test-only runner from Appfinder foundation #1 (`308c239f`), inherited by
  both control and candidate; no ad-hoc runner or changed test tolerance.
- Run ONLY `xfce4-notifyd-config` with `native-notifyd-config=1`, daemon
  WASM, native-all and all other native GUI ports off. The runner checks
  the actual `session.replacesNative` selection, separately serves master
  and candidate, serializes fresh browser profiles, and settles Log async
  content and icon decode before capture.
- Gate = exactly **zero differing RGBA pixels AND zero widget-state, bounds,
  launch/close, and port-proof differences** across Applications, Log,
  General and Appearance for C1/C2/F1/F2 (16 page pairs). Chromium DPR2
  close receives the real long poll and is not waived. No tolerance of
  even one channel value.
- Separately rerun `tooling/smoke-gtk-wm.mjs` with CSS-client rectangle
  compared to CSS-client rectangle AND intrinsic backing pixels checked at
  DPR1/DPR2, for Chromium 1x/2x and headed Firefox 1x/2x under private
  Xvfb. Require the *complete* 15/15 pass statements in each cell, not a
  focus-only smoke or a waived geometry assertion.
- Also require protected full, lite and leak checks; flag-off Lane A
  shell C/F 18/18, session C/F 12/12, production full29 and lite28;
  no functional exceptions or invented pass logs. The independent
  Thunar folder-creation race was previously observed on exact protected
  master, but this release gate will use a real successful session retry
  if necessary, not relabel a failure as a pass.

## Named **historical frozen-reference residuals**, not allowed here

The `ref-aefc3ef` frozen GTK baseline is not the Settings #2 control for
this new gate. It has documented older differences that must be named
before the capture, never taken as pixel tolerances:

1. **Cold Notifyd daemon popup**: frozen position/size
   `(-62,16,46,147)` across C1/C2/F1/F2 versus a historical later native
   popup near `(812,43,195.125,67)` Chromium or `(812,43,195.100006,67)`
   Firefox. This is a popup daemon case, not the Notifyd-config target.
2. **Historical Notifyd settings window**: frozen settings 730x600 at
   `(147,99)` versus a historical earlier native 675x600 Chromium or
   674x600 Firefox at `(0,57)`. These numbers belong to older builds,
   not the master/candidate being tested here.
3. **Historical settings raster residuals (C1/C2/F1/F2)**, from
   `src/xfce/notifyd/STATUS.md` and inherited
   `docs/APPFINDER_NOTIFYD_EXACT_GATE.md`:

   | Page | C1 | C2 | F1 | F2 |
   | --- | ---: | ---: | ---: | ---: |
   | General | 93,869 | 363,837 | 90,537 | 353,166 |
   | Appearance | 138,885 | 542,278 | 133,909 | 524,460 |
   | Applications | 280,776 | 1,117,772 | 276,468 | 1,102,919 |
   | Log | 298,289 | 1,186,765 | 289,966 | 1,155,923 |

These older frozen residuals are diagnostic only, not current comparisons.
The Terminal foundation must preserve **exact identity against its own
live Settings #2 control**, including every Notifyd config page.

## Known test-orchestration and paint pitfalls

- The first Settings #2 exact test had an isolated, unrepeatable Chromium1x
  Log difference of **27 pixels at max channel delta 1**. A fresh strict
  C1 replay and the authoritative full C1/C2/F1/F2 run later each yielded
  0 pixel and 0 state differences, with no tolerance. If this recurs, keep
  the failed capture and rerun the strict independent gate; never waive it.
- The original Appfinder WM smoke compared `canvas.width` (DPR-scaled
  **backing buffer**) to `getBoundingClientRect()` (CSS size). The repaired
  test in commit `13ae8989` checks both coordinate systems independently.
- Firefox must use headed mode **and** `VIBEOS_FIREFOX_HEADED=1` under
  private Xvfb; otherwise the fake headless focus failure is invalid.
- The protected `_astro/vgtk-pixops.js` chunk must contain only the two
  canonical paint/pixops producers. GIF decoding belongs outside that chunk
  in `pixbufLoader`, not in `pixops.ts`.

No Terminal default-on app flip, release, push or deployment is implied by
source tests alone. Landing requires the complete new protected matrix,
canonical native invariants and the devbox master-push lock.
