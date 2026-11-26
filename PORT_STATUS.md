# Dusk Readline port status

Branch: `claude/dsh-readline`. No push. Original Tab completion baseline `44d9abc`; initial Readline port `f8a0bd4`, native-port-plan held-12 baseline `9536175`, foreground dispatch `576fb93`, exact single-row redisplay `7d8a428`.

## Upstream sources

- GNU Readline 8.2: https://ftp.gnu.org/gnu/readline/readline-8.2.tar.gz, SHA256 `3feb7171f16a84ee82ca18a36d7b9be109a52c04f492a053331d7d1095007c35`.
- GNU Bash 5.2: https://ftp.gnu.org/gnu/bash/bash-5.2.tar.gz, SHA256 `a139c166df7ff4471c5e0733051642ee5556c1cc8a4a78f145583c5c81ab32fb`.
- Read-only extracted trees in `.claude/upstream-src/readline-8.2` and `bash-5.2`. Archive hashes reverified from official URLs on 2026-11-26 UTC.
- Oracle executable: devbox GNU Bash 5.2.37(1), x86_64-pc-linux-gnu; TERM=xterm-256color, 80x24. The fixture and its generator are in `tooling/readline/`.

## Foreground seam

Held-12 cumulative patch SHA256 `955ab1c3f7d7795b00906a8e297be728c340ccc6ba2a6c994a0091db15523cfb` was verified before applying. Shell resolution uses guest PATH and real registry entries, not a hard-coded list of language REPLs. Generated Dusk wrappers stay in the shell dispatcher. Uncaptured interactive foreground execution goes through `launchForeground`; capture/pipelines retain the original route. Both terminal transports register the port. The 13 focused foreground, guest execution and kernel foreground tests pass, and DOM TypeScript checking passes. Real foreground Python REPL verification is owned by repl-python, not duplicated here.

## Editor checks

- `node tooling/smoke-readline-oracle.mjs`: 54/54 final buffer and cursor, 54/54 exact PTY byte chunks (previously 9/54). Both counts are asserted.
- `node tooling/smoke-readline-history.mjs`: 30/30 history expansion cases.
- Actual patched Dusk shell smoke passes, including existing Tab completion, custom bind and vi-mode cases.
- Lite real-key matrix: Chromium and headed Firefox at 1x and 2x, all four passed on both the foreground-seam build and the final redisplay build.
- Same-renderer RGBA replay: 54/54 at each browser and scale, 216/216 exact with zero differing pixels. The final redisplay port produces identical oracle bytes, not just identical rendered cells.
- Isolated devbox XFCE terminal capture: 802x458, SHA256 `7ebaa330d854a0c5fc829ac8a276ada77d4aed40870d049f0f9b25eb3a7eb80e`.

The oracle is a finite set of short, single-row scripts; wide and wrapped rows use a full repaint fallback. This is not proof of every GNU Readline binding, mode, locale, or terminal width. Browser-reserved chords are a separate OS-level delivery probe (`tooling/smoke-readline-reserved.mjs`), not an assertion that the web page can intercept all browser shortcuts.

## Frozen native site comparison

Private copy of integration-native's staged session (base origin/master `8fc540a`, original manifest SHA256 `7e62923dd9ba195cabc0fdbe1ae7b4e1b585a774246ad8f122eaef036aa57d56`). Recompiled only the held-12 `vibeos-kfd.c` object, relinked `xfce4-terminal`, and restaged changed held-12 JS modules and the session launch seam. Relinked terminal wasm SHA256 `8e804a953c287f27a0ff67547a952802c7752f2715f949ba92623511e758d4cb`. Reused the already-built held-12 kfs module after comparing its C sources, headers and build script byte-for-byte with this checkout. No other wasm rebuild. Full Astro build succeeded.

`tooling/smoke-readline-native-parity.mjs` runs a candidate/reference pair in one browser slot, using fresh origins, real browser keyboard events, the actual native terminal, and raw RGBA comparison of the window. No pixels are excluded. The frozen reference has the old `dsh$` prompt and treats Ctrl+R as a literal character, so a correct reverse-search implementation cannot be identical to it in the affected terminal window. The candidate must show the search prompt and execute the oldest matching entry on repeated search. The desktop canvas is checked separately.

| Browser / scale | Candidate boot ms | Reference boot ms | Desktop exact | Common differing pixels | Search differing pixels | Accepted differing pixels |
| --- | ---: | ---: | --- | ---: | ---: | ---: |
| chrome 1x | 30162 | 6890 | yes | 6654 | 8281 | 9657 |
| chrome 2x | 23079 | 6967 | yes | 23479 | 20174 | 22630 |
| firefox 1x | 5372 | 9537 | yes | 7163 | 6257 | 6970 |
| firefox 2x | 6718 | 8747 | yes | 23479 | 20174 | 22630 |

All four native candidates passed the reverse-search and repeat/accept assertions; all four frozen references failed Ctrl+R in the same way. Desktop RGBA is exact in all four pairs, terminal window RGBA is not. The frozen baseline cannot serve as the correct Readline rendering oracle for the intentional behavior change. No screenshots or pixels were normalized. The direct Bash transcript oracle remains exact on all 54 recorded cases.

## 2026-11-26 prompt / echo follow-up (port-procps-top top-1415)

The 02:40Z coordinator handoff in .handoff/lilxan-relays-2026-11-25.md
requires keeping the colored U+2B22 user@vibeos prompt and completion:
compare unaffected content to ref-aefc3ef and changed prompt cells to
native Bash in XFCE Terminal. A literal frozen-window pass is incompatible
with the new prompt. The full raw counts are retained, not normalized.

Read-only input: port-procps-top-integration/.parity/top-1415/results.
The 17-cell current prompt shifts the typed echo and cursor by 12 cells
relative to the 5-cell frozen prompt. The actual command output stays
at the same coordinates. The independently compared cell regions below
are not a substitute for the full-window pixel count.

| Browser | Raw window diff | Outside prompt-bearing rows | Translated typed echo | Output line | Translated cursor | Title frame |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium 1x | 2938 | 0 | 0 | 0 | 0 | 0 |
| Chromium 2x | 10136 | 0 | 0 | 0 | 0 | 0 |
| Firefox 1x | 2938 | 0 | 0 | 0 | 0 | 0 |
| Firefox 2x | 10136 | 0 | 0 | 0 | 0 | 0 |

Native Bash oracle: actual X11 typing, focused XFCE Terminal, stable two
consecutive identical frames, Inconsolata 10.5 from the frozen reference
font directory, matching 39x99 grid, configured palette verified through
xfconf (and bright green #00ff00 in the captured pixels).
Private HOME/XDG configuration is created before the private D-Bus session
starts. The first capture used the default #55ff55 bright green and is
diagnostic only; the corrected captures supersede it.

| Scale | Native RGBA dimensions | Raw SHA256 |
| --- | --- | --- |
| 1x | 794x665 | 04addd02a47c81b7021f44b601ca0d26cab4a1589884d6298d85cf9e3216e2ba |
| 2x | 1588x1330 | baeba2089a0ea351d172a9e94410bdf846844b5e51b95022ae04d97245adefcc |

The browser clients are 798x669 and 1596x1338. Native cell regions can
be compared without scaling, but the full clients cannot be equal.
With both browser engines producing the same per-region counts:

| Scale | First prompt | Typed echo | Output | Second prompt | Cursor |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1x | 391 | 322 | 239 | 400 | 0 |
| 2x | 1173 | 1195 | 811 | 1207 | 0 |

The remaining native differences include ordinary uncolored text, not
just the new prompt. Host XFCE Terminal 1.1.4 / VTE 0.80.1 / Pango 1.56.3
differs from the frozen WASM XFCE Terminal 1.2.0 / VTE 0.76.6 / Pango 1.56.4.
This is a renderer-oracle discrepancy, not evidence of a Dusk byte or
cursor regression. Version differences are a lead, not a proven root cause.
Matching the native rendering stack and the grid extent is required for the
remaining exact native RGBA gate; coordinate with port-terminal and
vgtk-render. Do not change the shell prompt or paint compensating pixels.

Reproduce the native oracle in a coordinator-approved browser slot:
```sh
d=$(mktemp -d /tmp/dsh-prompt-oracle-XXXXXX)
trap 'rm -rf -- "$d"' EXIT
XDG_CONFIG_HOME="$d" XDG_CACHE_HOME="$d/cache" HOME="$d" \
  xvfb-run -a -s '-screen 0 1800x1600x24' dbus-run-session -- \
  node tooling/smoke-readline-prompt-oracle.mjs
```
Compare existing raw captures with:
```sh
python3 tooling/compare-readline-prompt-rgba.py \
  /home/dev/src/vibeos/.claude/worktrees/port-procps-top-integration/.parity/top-1415/results \
  .parity/prompt-parity
```
