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
