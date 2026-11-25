# Broadway GTK vs vgtk exact pixel gate

This fixture uses GTK 3.24.53 from d8f6bd5, linked as a guest gtk-client
program, with the baseline Broadway client archive rebuilt from that commit.
Do not substitute host GTK, another port's patched archive, a screenshot
mock, or a CSS zoom. Run only after coordinator approval.

From the isolated port-vgtk worktree:

1. Through slot build run:
   `bash src/vgtk/tests/pixel/build-baseline-client.sh /home/dev/src/vibeos .parity/vgtk-pixel/baseline-client d8f6bd5`
2. Activate the existing emsdk environment and through slot build run
   `python3 src/vgtk/tests/pixel/build-reference.py --checkout /home/dev/src/vibeos --out .parity/vgtk-pixel/reference --client-lib .parity/vgtk-pixel/baseline-client/lib/libvibeos-broadway-wasm-client.a`
3. Run `python3 src/vgtk/tests/pixel/prepare.py --dist /home/dev/src/vibeos/dist --out .parity/vgtk-pixel`
   against the staged baseline with base /native/v/9c58fd301bec9415/.
   The script requires a new private site. It copies and patches only that
   site; actual guest theme/font bytes and hashes come from rootfs.data.
4. Compile vgtk using the existing tsc with --strict --target ES2022
   --module ES2022 --moduleResolution bundler --skipLibCheck
   --lib ES2022,DOM,DOM.Iterable --rootDir src/vgtk
   --outDir .parity/vgtk-pixel/site/vgtk-fixture/compiled src/vgtk/index.ts
   and copy candidate.js into .parity/vgtk-pixel/site/vgtk-fixture/.
5. Through slot browser run `node src/vgtk/tests/pixel/run.mjs`.
   Default matrix: Chromium and Firefox, each DPR 1 and 2. A focused
   diagnostic may use VGTK_BROWSER=chromium/firefox and VGTK_DPR=1/2;
   that does not constitute the full gate.

The fixture checks GTK-reported theme, font, widget allocations and scale,
and the backing-store dimensions. It copies the actual Broadway canvas to
an isolated, unscaled overlay to avoid occlusion by the desktop. It rejects
an unpainted canvas and compares the reference screenshot to the actual
backing PNG. Candidate uses the same guest font files and theme resource
bundle. No resizing, alignment, tolerance, threshold or region exclusion
is used in the full-window exact RGBA comparison. Results and diff PNGs
remain in private .parity/vgtk-pixel/results. Any nonidentical cell fails
the process. Raw baseline metadata and per-widget diagnostic crops are
recorded in baseline-results.json. The per-widget crop is for tracing,
not a substitute for the full-window comparison.

Initial capture attempts had an occluded reference and were discarded.
The valid baseline had zero mismatches between the actual Broadway
backing PNG and reference screenshot in every cell, but every candidate
failed the comparison:

| Engine | Scale | Differing pixels | Total |
| --- | --- | --- | --- |
| Chromium | 1 | 21035 | 70400 |
| Chromium | 2 | 82485 | 281600 |
| Firefox | 1 | 17150 | 70400 |
| Firefox | 2 | 66737 | 281600 |

Known differences: GTK button/entry/spin heights are 28 logical pixels,
candidate heights are 22 Chromium / 23 Firefox. GTK label height 17,
candidate 15 Chromium / 17 Firefox. GTK check height 21, candidate 20
Chromium / 21 Firefox. These are measured allocation differences; exact
text rasterization and CSS node rendering still need tracing. Theme
compiler reports 39 unresolved declarations/resources including missing
Arc thumbnail-frame.png. The fixture-specific structural reset and
ThemeEngine are not yet the production theme path. This is one widget
fixture only, not every port window, menu, popup or preferences page.

Content-box minima and SFNT line metrics diagnostic: all five logical
widget allocations now exactly match in all four cells (17, 28, 28,
28, 21 pixels). The full-window gate remains failing:

| Engine | Scale | Differing pixels | Total |
| --- | --- | --- | --- |
| Chromium | 1 | 4224 | 70400 |
| Chromium | 2 | 15045 | 281600 |
| Firefox | 1 | 3587 | 70400 |
| Firefox | 2 | 12301 | 281600 |

39 unsupported declarations remain. This is the original d8f6bd5 fixture
diagnostic, not a real component parity result. Raw evidence is in
.parity/vgtk-pixel/results; the prior run is in results-before-metrics.

Spin-button diagnostic after matching horizontal CSS nodes, allocating the
entry the remaining width, and loading actual guest symbolic icons:

| Engine | Scale | Differing pixels | Total |
| --- | --- | --- | --- |
| Chromium | 1 | 2034 | 70400 |
| Chromium | 2 | 6283 | 281600 |
| Firefox | 1 | 2019 | 70400 |
| Firefox | 2 | 5956 | 281600 |

All four geometries match, all four exact comparisons fail. The symbolic
mask is widget rendering from guest PNG alpha, not a comparison mask.
The diagnostic uses Adwaita assets; the reference did not separately
report its icon-theme setting. 39 unresolved declarations remain.
Previous evidence is in .parity/vgtk-pixel/results-before-spin.
