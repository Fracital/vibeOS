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

## 2026-11-26 09:55Z foreground REPL dispatch follow-up

Production fix `3c1a4744ed406d7f0ed183162fd4b6d6858c589e` removes the
upstream Dusk interactive-loop special case that called runNodeRepl directly
for exactly the string "node". The preexisting generic `launchForeground`
hook in `jobControl.runChild` was already correct; the shortcut never
reached that hook or command resolution. No language-specific dispatch is
added. Staging revision v5 and the actual patched executable assertion
protect against reintroducing the shortcut. Keep the shell patch when
composing the Node and Python staging overlays.

Private held-12 build composed the owner Node/Python runtime overlays with
the shell patch and used the previously staged native assets read-only.
Both REPLs were tested by trusted input in real XFCE Terminal at all four
browser/scale cells. The Node banner is "Welcome to Node.js v20.0.0.",
Python identifies itself as 3.14.2 on emscripten. Both foreground child
processes are parented to dsh, evaluate 1+2 as 3, exit on Ctrl+D, and the
same dsh process executes a following echo. Neither child remains in the
process list. All 28 candidate phases (seven per cell) complete. The
13 focused tests, 54/54 exact Readline byte chunks, 30/30 history expansions
and the patched shell editor smoke also pass.

Frozen reference retains the old DuskJS Node REPL and no functioning
Python REPL. These are genuine whole-window pixel differences, not an
equal-transcript rendering comparison. No masks or normalization.

| Browser / scale | Baseline | Node banner | Node value | Node returned | Python banner | Python value | Python returned |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium 1x | 2733 | 6293 | 6662 | 10359 | 21288 | 21573 | 25221 |
| Chromium 2x | 9379 | 20628 | 21854 | 33914 | 68403 | 69278 | 81310 |
| Firefox 1x | 2733 | 6293 | 6662 | 10359 | 21288 | 21573 | 25221 |
| Firefox 2x | 9379 | 20628 | 21854 | 30063 | 61119 | 61994 | 72167 |

Desktop RGBA exact 4/4; terminal whole-window exact 0/28.
Evidence: `.parity/repl-foreground-evidence/`, including raw RGBA
(gzip, original hashes independently verified), process lists, transcripts,
screenshots, failed diagnostic harness runs, and `summary.json`.
The harness initially treated PTY identifiers as unique and applied the
shell offset to a child transcript; those IDs are reused. Final harness
checkpoints transcript history positions, preserves every raw byte, and
recognizes PyREPL's ESC > sequence only for semantic result assertions.
The headed Firefox keyboard path uses actual X11 input inside isolated Xvfb.
The held-12 2x transcript sometimes wraps short shell lines after first-map
winsize or foreground exit. This is consistent with port-terminal's known
stale idle/foreground grid defect, not a proven new glyph issue. The
port-terminal held-13 live-winsize and idle-refresh patches are the owner
fix; integrate those instead of duplicating them. The private build was
removed after copying evidence; net 878811118 bytes freed.

## 2026-11-26 native guest-font oracle isolation

The frozen native rootfs contains five DejaVu TTF files and no Inconsolata.
The earlier native oracle exposed an actual Inconsolata WOFF2 to the host
fontconfig; fc-match alone did not prove what VTE rendered. The revised
oracle can extract the exact guest font/config files from rootfs.data using
the start/end index, relocate config paths and reset host font discovery.
It asserts every discovered font comes from that private root. With
`VIBEOS_PROMPT_GUEST_FONTS=1`, the selected family is DejaVu Sans Mono,
TTF SHA256
`54bf827eb99404e8f430c330ad30f063334f637eba0109b6a18d4f566a8e9dd8`.
Both native RGBA hashes are identical to the earlier captures (not merely
similar), and all five native prompt/echo/output/cursor difference counts
at each scale are unchanged. Thus the font availability hypothesis is
rejected. Native client size remains 794x665 or 1588x1330. The guest
client is 798x669 or 1596x1338. The diagnostic +/-3 logical pixel
translation search for the first prompt, typed echo and output finds
the minimum at zero shift for both scales. For plain output, the
candidate-only ink / native-only ink / common ink with different intensity
counts are 72/10/157 at 1x and 238/55/518 at 2x.

The native VTE/Pango version and rendering configuration remain possible
causes. Do not alter shell bytes, font resources, or geometry to hide this
gap. Port-terminal's held-13 equivalent-output gate separately proves
exact full-client and frame RGBA on all four cells with the same real
PTY transcript; see its PORT_STATUS.md, equivalent-output-results and
equivalent-output-f2-retry. That is not a full native Bash visual pass.
Revised oracle data:
`.parity/prompt-parity-guest-fonts/`. To reproduce use the private Xvfb
command above with VIBEOS_PROMPT_GUEST_FONTS=1 and pass a separate
destination directory to the script. No renderer or production font change
is made here.

## 2026-11-26 13:03Z Lane B rebase and verification

Rebased the full prerequisite chain onto exact origin/master
`9388e75b8ddefa189daaf88f2863f2e65b136885`, including vgtk 7f58038
and 32b5d64. No changes to src/vgtk relative to that master. The two
proc-kernel conflicts in pick/capture were additive method insertions:
retained both the master's D-Bus helper and the native pick/capture
methods. Range-diff confirms the foreground seam, bare-node fix and
previous evidence patches are unchanged.

| Original | Rebased |
| --- | --- |
| 576fb93 | a7cf5255da011c5e1e139d8278557c27b32607c0 |
| 3c1a474 | 4595f2c7b9e7ab95ef5d22bc2407ae392e5462d2 |
| 695fcce | c5f25d0a8af50230dbc68a5654330d7fdfbf6861 |

Coordinator GO mcp-20261126T130421-27d5a3 (2G disk, 4G RAM, 15 min).
One private full Astro build passed. Test overlays pinned to repl-node
949859c and repl-python a49d41d, preserving shellPatch.patched; same
held-12 native stage as previous matrix, read-only source copies, with
rebased session JS and the paired native-text-rasterizer assets from
integration-native's existing stage. This is a private regression build,
not a new native link or release manifest. No winsize or renderer fixes
were introduced. DOM TypeScript check passed. All 16 foreground,
guest-exec, kernel-foreground, pick and capture tests passed; patched
shell smoke, exact byte oracle 54/54 and history 30/30 passed.

Four serial browser pairs completed under the approved slot (headed
Firefox in private Xvfb). All 28 candidate phases passed, including both
real REPL banners, dsh child ownership, 1+2 result and Ctrl+D cleanup.
All four desktop comparisons exact. Each of the 56 candidate/reference
window RGBA hashes and all 28 raw differing-pixel counts are identical
to the pre-rebase matrix above; independently recalculated every hash
and pixel count. Full frozen-window exact remains 0/28, not a parity
pass; the old reference behavior and prompt are unchanged. No masks or
normalization. The 2x stale-wrap issue remains port-terminal's
idle-refresh responsibility; renderer versions remain vgtk-render
f05729c / Lane B. Evidence with compressed raw RGBA, hashes, process
lists, transcripts, stage hashes and build log:
`.parity/rebase-9388e75-evidence/`. Private build removed, 848729675
bytes net freed. Local commits only, no push.
