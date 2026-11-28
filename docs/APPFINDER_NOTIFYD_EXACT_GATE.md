# Appfinder foundation: Notifyd-config-only exact regression gate

Pre-run oracle declaration, written 2026-11-28 23:07 UTC, **before** the new committed runner is executed. The coordinator confirmed there was no earlier authoritative exact-gate spec. This is a newly approved regression test, not a claim that Notifyd already equals the frozen GTK reference.

## Protected builds and selection

- **Baseline** is `origin/master` alone at `59ade5979cfa8239a6d545d0c96173372408b97e`.
- **Candidate** is that exact master plus Appfinder foundation `cda15985e1d6f2830aec6e9af565e8ee6e4aa078`; its parent is exactly `59ade597`. Thus it is already on current origin/master, no rebase required. The test-runner commit adds only test/docs and is not a new runtime port change.
- Each was separately built with a locally repathed copy of `/home/dev/.cache/vibeos-coord/release-template/build.sh`, canonical `native-current` `native-a7fa4c5d` copied as real bytes, identical toolchain, no native-worker overrides, full and lite protected/leak stages. Both builds PASS. The exact master baseline uses a source-only `git archive`, not a rewritten branch. Source provenance and build-manifest SHA checks live under `.parity/appfinder-foundation-release-20261128/log/build-{baseline,candidate}/`.
- The **only** enabled native port is `native-notifyd-config=1`; `native-notifyd=0`, `native-all=0`, and all other named native GUI ports are explicitly `0`. The ordinary Notifyd daemon stays WASM. The runner verifies this via `session.replacesNative()` before capture; no all-app gate is substituted.
- `tooling/notifyd-foundation-gate.mjs` is the Notifyd-only runner. It serves baseline and candidate from **different HTTP ports**, opens a new browser for each side **serially** via one `slot browser` command, and compares the real Notifications settings client for Applications, Log, General and Appearance in Chromium/Firefox DPR1/DPR2.
- It waits for image assets to decode and async Log loading to disappear, requires consecutive identical client screenshots, and captures state after settling. Acceptance in **each** C1/C2/F1/F2 cell is **zero differing RGBA pixels, identical geometry, widget state, native-port selection proof, successful launch and successful window close**. The Chromium 2x close has a 120-second poll, never a waiver. All 16 pairs must be present. An incomplete/failed cell aborts.
- `TEXT_APPS` in `src/vgtk/tests/text-stack/browser-parity.mjs` is separately fixed so a selected-app exact gate scopes **all** comparison, proof and completion decisions, not just the capture loop. That text-stack gate compares frozen/JS/WASM and **is not** this same-master Notifyd regression gate.

## Named frozen-reference residuals declared before the run

These are known *historical* frozen-reference differences, not acceptable differences between the two protected builds. They are listed for attribution, not silently normalized or waived.

1. **Frozen Notifyd daemon popup cold-start monitor geometry.** The frozen `ref-aefc3ef` cold startup puts the popup at `(-62,16,46,147)` CSS pixels in C1/C2/F1/F2, off-screen. A separately measured native candidate had `(812,43,195.125,67)` Chromium or `(812,43,195.100006,67)` Firefox. The frozen zero-width workarea defect must not be reproduced. Source: `src/xfce/notifyd/PORT_STATUS.md`. This gate tests `notifyd-config`, **not** the popup daemon.
2. **Historical frozen settings client/window geometry mismatch.** The upstream WASM frozen settings client was 730x600 at `(147,99)`; an earlier, different native Notifyd build had a narrower client at `(0,57)` (675x600 Chromium, 674x600 Firefox). Source: `src/xfce/notifyd/STATUS.md`, "Shared GTK refresh, 2026-11-26." These numbers are **not** measured against the current Appfinder baseline/candidate; the new gate independently checks their bounds.
3. **Historical frozen settings raster discrepancies (earlier Notifyd build, C1/C2/F1/F2 pixel counts).** Source: the same `STATUS.md` section:

   | Page | C1 | C2 | F1 | F2 |
   | --- | ---: | ---: | ---: | ---: |
   | General | 93,869 | 363,837 | 90,537 | 353,166 |
   | Appearance | 138,885 | 542,278 | 133,909 | 524,460 |
   | Applications | 280,776 | 1,117,772 | 276,468 | 1,102,919 |
   | Log | 298,289 | 1,186,765 | 289,966 | 1,155,923 |

   The older build had GTK scroller and label/combo/switch paint differences. These counts are **historical diagnostics** only, not current counts or tolerances. The new regression requires exactly 0 pixels and 0 state differences between the protected master control and foundation in all 16 pairs.

## Preflight diagnostics not confused with frozen residuals

An uncommitted, earlier fixed-750ms capture of the two new protected builds showed first-pass nonzeros in some cells: C2 Applications 1,375 and Log 9,786; F1 Applications 368; F2 Applications 1,375 and Log 11,643. The baseline Log showed `Loading more log entries...` while the candidate had already finished. The two action icons were also not settled at capture time. These **are baseline-vs-candidate timing artifacts, NOT frozen-reference residuals**. An isolated experimental stabilized C2 recapture reached zero pixels and equal widget state on all four pages, but it was not a committed runner and is **not accepted as the new gate**.

## Release constraints

Run the **committed** Notifyd-only runner under a coordinator `slot browser` with private headed Firefox Xvfb; never launch a second heavy Chromium gate simultaneously. Logs and screenshots are written outside the protected dist into a new ignored `.parity` run directory. Assert the two protected build inputs and master/foundation SHAs before running. Separate Chromium 2x GTK WM geometry is still RED (client 1280x960 vs expected 640x480) and is not waived. Default-off Chromium session Thunar create-folder also failed on the exact protected master control. No master landing or deployment is authorized by this test.
