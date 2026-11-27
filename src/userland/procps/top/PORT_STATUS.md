# procps-ng top port status

Upstream: procps-ng 4.0.4, source tarball from
https://sourceforge.net/projects/procps-ng/files/Production/procps-ng-4.0.4.tar.xz/download

SHA256: 22870d6feb2478adb617ce4f09a787addaf2d260c5a8aa7b17d889a962c5e42e

Base: 0dea1dc. Devbox oracle: /usr/bin/top 4.0.4, C locale, ORIG_TOPDEFS.

Registers a generated guestSource through the port-coreutils registry ABI.
The immutable app-tree seam is live in the private held-14-15 stack.
Provider and app-tree changes remain with their owners.
Do not claim complete native RGBA parity.

## Verification

86/86 Node tests passed in the private held-14-15 integration worktree.
Standalone strict TypeScript checking passed. Native /usr/bin/top 4.0.4
oracle compares CLI stdout/stderr/status and default task header/row
bytes for a sleeping Linux child at widths 40, 80, 132 and 512.
24 native PTY scripts compare saved toprc bytes: default, fractional delay,
c, S, E, e, 1, t, m, V, H, graph cycling, field editing, case-insensitive
and case-sensitive filters, legacy Id a/f/g/h/i/j upgrade with W/y,
and three Z color editor scripts (apply, rollback, window switch).
Additional native PTY oracles cover Y file/pipe fixtures, bottom-panel
heading/focus, SIGTSTP/SIGCONT/SIGWINCH/SIGTERM and termios restoration,
and steady-refresh omission of unchanged rows. Provider stop/resume and
Y callbacks are injected contract tests, not live guest execution.
Legacy files are read as bytes, not assumed UTF-8.

## Held snapshot integration

Private worktree: .claude/worktrees/port-procps-top-integration, detached
dfa92d5, held native-port-plan patch verified and applied:
7f9266d72a818e6cc5fd3ca9a3dcfe180eeb28972763592a1879210381c068d2.
Only top-owned sources copied back to claude/port-procps-top; no provider
files or held patch copied to that branch. Local commits only, no push.

session-proc.ts uses the actual kernel procAvailable/readProc contract
and caller identity. Missing values stay undefined/null and render '?'.
Five integration tests exercise the held ProcKernel and actual foreground
PTY slave: process identity and field availability, summary availability,
batch run, interactive h/o/edit/W/q and exact termios restoration, and
Dusk child IPC wire layout. These are Node provider tests, not a live
Dusk worker, GUI, or browser test. session-run.ts owns the asynchronous
invocation loop and guest config file interface; terminal-host.ts owns
the child endpoint, cbreak, prompt input and xterm-256color capabilities.
Other TERM values are not claimed. Browser harness evidence is below;
full-screen native pixel parity remains unmet.

Reproduce in the private integration worktree:
node --experimental-strip-types --test src/userland/procps/top/top.test.mjs src/userland/procps/top/session-proc.test.mjs src/userland/procps/top/interactive.test.mjs

## Earlier blocking dependencies (02:39Z, superseded below)

- native-port-plan: caller-scoped Dusk worker procAvailable/readProc IPC
  (or registry run(ctx) with authenticated caller and PTY access).
  Actual cmdline/exe text exists but the held availability predicate
  rejects it. Need acknowledged signal delivery for k, setpriority for r
  (ENOSYS until implemented), guest user/group/utmp and PID metadata.
- The held ABI explicitly leaves several task and summary counters
  unavailable: PID state, thread enumeration, scheduler load, physical
  memory/RSS, most CPU tick classes and JS CPU accounting. Do not fake
  these. H reports unavailability rather than inventing threads.
- port-coreutils: choose guestSource or extended registry run(ctx) for
  top/watch, with real foreground endpoint. No top registry entry yet.
- port-terminal/native-port-plan: native VTE fails to open its PTY on
  the held desktop snapshot (02:55Z relay); HTML foreground Node works.
- native-port-plan: real caught-signal delivery, stop/continue state, and
  authenticated guest file/pipe inspection callbacks remain absent.
- port-terminal: xterm/VTE cell geometry differs even at equal 100x40
  grid size and the reference Inconsolata font. Terminal RGBA cannot
  match until the renderer/geometry dependency is resolved.

## Held-12 integration (2026-11-26 04:40Z)

- Verified cumulative patch SHA256
  955ab1c3f7d7795b00906a8e297be728c340ccc6ba2a6c994a0091db15523cfb.
  Used the already-integrated held-12 commit 9536175 in detached dsh
  576fb93, rather than applying the cumulative patch a second time.
  Diff stats: held-12 integration 46 files +2301/-330; dsh seam
  9 files +174/-35. Read-only archive of c341de1 src/userland added
  registry and commands. A temporary cached-apply check against the
  earlier base did not apply cleanly; relied on the verified integration
  commit and matching provider sources instead.
- Private registry install bootstrap wrote the real generated guestSource
  to /usr/bin/top via userlandCommandFiles(programs). Existing HTML
  terminal selected explicitly through a test-only hook. Neither hook nor
  provider files belong to the top commit.
- Real Dusk node argv /bin/node /usr/bin/top, caller-scoped proc IPC,
  acknowledged PTY ioctl/read/write and kill. Guest FS handles passwd,
  group, toprc and inspection. Dusk node waits for active handles; a
  synchronous timer handle keeps the async top main alive until exit.
- 84/84 tests on the held-12 stack (tests-held12.log); strict TS check,
  bundle reproducibility check. Help and Z (initial and two edits) escape
  bytes identical to native top 4.0.4 at 100x40, C locale.
- Registration implementation: c2e7702; no push. Bundle generation:
  node src/userland/procps/top/bundle-guest.mjs [--check].
- Provider still reports ENOSYS for setpriority, unknown CPU/memory/load
  counters, and mostly unavailable process State. SIGSTOP is observable
  as T; after SIGCONT compatibility stat reports R (not an assertion of
  scheduler accounting). Catchable stop handling is not the same as
  native top suspending and restoring termios before stop, because
  jobControl handles stop signals before caught-signal dispatch.
- Real HTML foreground browser results: .parity/top-live/results/html-results.json
  in the private integration worktree. Chromium 1x/2x and Firefox 1x
  completed h, Z, f, o, 1, W, r (ENOSYS), k, STOP/CONT/TERM, WINCH
  and q. STOP T, CONT compatibility R, TERM removes child, WINCH ack 0,
  q returns shell; reference desktop hash exact in all three. Firefox
  2x first attempt stalled at k; fresh profile retry completed all
  keys/signals (firefox2-key-results.json), desktop compare separate.
- Matching held-12 terminal runtime sources (kfd.c/js, proc.c/h, kpipe.c)
  were checked byte-for-byte against repl-python staging. Copied its
  read-only xfce4-terminal.js/wasm to private build, SHA prefixes
  3665beb5/a2516224, after local relink failed to map a surface. Actual
  native VTE dsh then launched top. Native Chromium and Firefox 1x
  h/Z/q completed; focused stable client RGBA 798x669 (two consecutive
  equal captures), reference desktop hash exact. Prior devbox terminal
  oracle at 100x40 is 802x682; dimensions differ, no RGBA pass. Native
  Chromium 2x header truncates to PID USER PR, failed COMMAND wait;
  Firefox 2x native window mapped but matrix timed out before result.
  Native evidence: results/native-results.json and native-matrix.log.
  Client-only crops are diagnostic, not full window parity.
- Private Astro JS build succeeded; full protected build check lacks
  staged C kernel artifacts. Prior overlay results are not live dsh tests.

## Held-14-15 integration (2026-11-26 05:34Z)

- Original requested cumulative patch verified, SHA256
  32637fcd6cbc33958c33ded96919bf73f447254dc8ee211cd0979a4245be69d7.
  Clean applied on detached dfa92d5, then dsh base and 4994bb3 seam,
  immutable appfinder tree and dd53d30 registry, and port-terminal
  fresh-query PTY changes stacked privately. Conflict resolutions retained
  both provider and app-tree semantics. Not committed to owner branches.
  Later held-14-15 v2 f55982b6 adds child-exit accounting changes; not used.
- Provider's already relinked native terminal reused read-only after
  byte comparison of kfd.c/js, proc.c/h and kpipe.c. Staged terminal JS
  cd94d4a1686ea2cafd162e927f3283cb85d7c041b16b6eb066c77ca8d22ed423,
  WASM 95a2c12662c81584c7fa3e4cc75dc5ba4bd6120fd44824aa3c6613bbd0577675.
  Original held-14-15 page/worker JS overlay, private C filesystem build,
  desktop strict tsc, guest bundle reproducibility, private Astro build
  passed. No full protected distribution build or shared stage write.
- Actual registry /usr/bin/top served from immutable app tree. The initial
  script is 183131 bytes including shebang. Live dsh `which top`, `top -V`,
  interactive `top -d 3`, h/Z, r to 5, denied r to 0, q and shell return
  pass in native VTE Chromium/Firefox at both scales. Real /proc reports
  PR 25/NI 5 after r, and NI remains 5 on raise denial. All four reach 99x39
  rather than the transient 21x2 grid. No test-only top install hook.
- Top reads available stat(23) virtual bytes and stat(24) resident pages
  if statm is not available. Provider fixture checks thread count 3,
  VIRT 256 KiB, RES 128 KiB, 15 CPU ticks, delta 5, starttime and nice.
  These describe the guest WASM linear memory and measured execution, not
  host OS RSS/CPU. /proc/PID/task enumeration and system-wide metrics remain
  unavailable. No invented shared memory, thread rows or load values.
- Native top 4.0.4 help/Z escape bytes match at 100x40, 99x39 and 80x24,
  including two subsequent color edits. Final 86/86 tests pass. WASI
  proc IPC errno translation corrected: EACCES -> Permission denied and
  negative 71 -> No such process. Chromium 1x live rerun confirms both
  diagnostics (kill targets a nonexistent guest PID only), renice and q.
  Further Chromium 1x caught-signal probe: SIGTSTP ack 0 and state T;
  foreground PTY lflag restored from 34849 to 35387, SIGCONT ack 0 and
  state R with lflag 34849, SIGWINCH ack 0 and redraw, q exits. This is
  live top self-suspension, not only a disposable child signal test.
  Updated registry script 183764 bytes, SHA256
  df67aece8436744e7426aeb4c073ed9b28780d5e6c7c10def38d5c000ab072ce.
- All four desktop canvas hashes equal frozen ref-aefc3ef. Frozen terminal
  baseline (echo TOP_BASELINE) full-window RGBA fails: C1/F1 2938 pixels,
  C2/F2 10136 pixels. Frame pixels identical; difference boxes are
  [1,32,273,82] at 1x and [3,65,546,164] at 2x (exclusive right/bottom).
  Shared dsh prompt/echo renderer dependency relayed. Frozen reference has
  no top command; do not substitute a synthetic top capture for it.
- Real devbox top h/Z captures with Inconsolata and same 99x39 grid are
  794x665 at 1x and 1588x1330 at 2x. Browser client is 798x669 and
  1596x1338 respectively; full window 798x699 and 1596x1398. No resizing,
  masks or normalization: all four fail exact comparison on dimensions.
  Cross-engine help/Z full-window diffs 926 pixels each at 1x (873 frame,
  53 client), 2443 each at 2x (2323 frame, 120 client). Shared renderer
  difference remains; top escape bytes are independently verified.
- Evidence: private integration .parity/top-1415/results/native-results.json,
  devbox-oracle.json, comparison.json, cross-engine-regions.json, raw
  lossless captures, tests-final.log, errno-results/native-results.json,
  signal-results/native-results.json. Raw RGBA retained losslessly as gzip.
  Local commits 39e4243, faf7199, db8b29e, no push.

## Remaining implementation gaps

The requested interactive handlers h, k, r, f, o, W, 1, t, m, c, V, H,
E, e and additional window/task controls are present; k/r dispatch tested
with injected host callbacks and live held-provider renice/kill tests;
live caught TSTP/CONT/WINCH verified in Chromium 1x; other signals and
engines are not exhaustive.
Y file/pipe viewer, Z color editor, bottom panels, signal lifecycle and
unchanged-row redraw optimization have partial implementations with
native PTY oracle coverage. Full upstream inspection/search/navigation,
bottom panel formatting, terminfo/locale coverage, exhaustive guest signal
lifecycle, and byte-exact interactive redraw are not claimed.
The function list below tracks partial translations, not a claim that
the full upstream top is complete or byte-exact.

## Browser measurements (2026-11-26 02:53Z)

Authorized by lil xan request mcp-20261126T025050-0634d2 (2 GB disk,
4 GB RAM, 10 min). Both invocations ran in slot browser with isolated
Xvfb and DBus. No shared dist modification or build. Evidence is in
`.claude/worktrees/port-procps-top-integration/.parity/top-browser/`:
`drive.mjs`, `harness.mjs`, `results.json`, and `shots/`.

Reference desktop served from read-only `.parity/ref-aefc3ef` over
loopback. A private iframe contains xterm connected by a test-only Node
bridge to real held ProcKernel foregroundPty. Not a registry command,
not a live Dusk worker, and not candidate desktop integration parity.
Native comparison: actual /usr/bin/top 4.0.4 in xfce4-terminal, C locale,
TERM=xterm-256color, Inconsolata reference WOFF2, 100x40 grid, native
GDK scale 1 and 2. Browser uses the reference terminal font and line
height settings. Real CDP/BiDi keys h/q/Z/q/W/q reached the held slave
as 68 71 5a 71 57 71 (hex) in every run. All four exit 0, stderr empty,
and termios restored. Firefox first attempt had a harness expression
syntax error; corrected and both headed scales rerun successfully.

| Browser scale | Outside overlay RGBA | xterm screen px | Native window px | Native help/color RGBA |
| --- | --- | --- | --- | --- |
| Chromium 1x | 0/542000 differing | 700x640 | 802x682 | FAIL / FAIL |
| Chromium 2x | 0/2168000 differing | 1400x1320 | 1604x1364 | FAIL / FAIL |
| Firefox 1x | 0/542000 differing | 700x640 | 802x682 | FAIL / FAIL |
| Firefox 2x | 0/2168000 differing | 1400x1320 | 1604x1364 | FAIL / FAIL |

Exact RGBA comparison fails on size before content. Diagnostic unaligned
common-area differing pixels (help/color), without scaling: Chromium 1x
71044/67366 of 448000, Chromium 2x 220824/222521 of 1848000;
Firefox 1x 69572/66045 of 448000, Firefox 2x 217109/218922 of 1848000.
These are not aligned content parity measurements. The outside-overlay
comparison is reference desktop before/after overlay, not a comparison
between a new candidate desktop and reference. Both the terminal renderer
geometry and actual guest registry transport need resolution before rerun.

## Source-order coverage

top_nls.c: all four functions and all 290 assignments translated. Locale catalogs not wired.

top.c: Fieldstab and classic RC defaults copied mechanically. Current and legacy format read/write, other filters evaluated, inspection entries parsed and execution delegated to guest-only callbacks. Function statuses below are implementation coverage, not a parity claim.

| Upstream end line | Function | Status |
| ---: | --- | --- |
| 369 | fmtmk | partial |
| 380 | mlen | ported; not independently exhaustive |
| 391 | msch | ported; not independently exhaustive |
| 401 | scat | ported; not independently exhaustive |
| 411 | tg2 | ported; not independently exhaustive |
| 447 | at_eoj | partial |
| 576 | bye_bye | partial |
| 591 | error_exit | partial |
| 620 | sig_abexit | partial |
| 632 | sig_endpgm | partial |
| 663 | sig_paused | partial |
| 674 | sig_resize | partial |
| 717 | utf8_cols | ported; not independently exhaustive |
| 734 | utf8_delta | ported; not independently exhaustive |
| 753 | utf8_embody | ported; not independently exhaustive |
| 768 | utf8_justify | ported; not independently exhaustive |
| 788 | utf8_proper_col | ported; not independently exhaustive |
| 873 | capsmk | partial |
| 899 | show_msg | partial |
| 926 | show_pmt | partial |
| 955 | show_scroll | not ported |
| 1064 | show_special | partial |
| 1080 | alloc_c | not ported |
| 1090 | alloc_r | not ported |
| 1095 | alloc_s | not ported |
| 1121 | ioa | not ported |
| 1153 | ioch | not ported |
| 1257 | iokey | partial |
| 1276 | ioline | partial |
| 1457 | ioline | partial |
| 1483 | mkfloat | partial |
| 1512 | readfile | not ported |
| 1536 | get_float | not ported |
| 1554 | get_int | not ported |
| 1573 | hex_make | ported; not independently exhaustive |
| 1606 | user_certify | partial |
| 1619 | justify_pad | ported; not independently exhaustive |
| 1629 | make_chr | ported; not independently exhaustive |
| 1651 | make_num | ported; not independently exhaustive |
| 1668 | make_str | ported; not independently exhaustive |
| 1684 | make_str_utf8 | ported; not independently exhaustive |
| 1717 | scale_mem | ported; not independently exhaustive |
| 1744 | scale_num | ported; not independently exhaustive |
| 1779 | scale_pcnt | ported; not independently exhaustive |
| 1911 | scale_tics | ported; not independently exhaustive |
| 2168 | adj_geometry | partial |
| 2282 | build_headers | partial |
| 2375 | calibrate_fields | partial |
| 2479 | display_fields | partial |
| 2568 | fields_utility | partial |
| 2589 | widths_resize | ported; not independently exhaustive |
| 2724 | zap_fieldstab | partial |
| 2775 | cpus_refresh | partial |
| 2806 | memory_refresh | partial |
| 2865 | tasks_refresh | partial |
| 3005 | insp_cnt_nl | partial |
| 3019 | insp_do_demo | not ported |
| 3037 | insp_do_file | partial |
| 3063 | insp_do_pipe | partial |
| 3094 | insp_find_ofs | partial |
| 3139 | insp_find_str | partial |
| 3201 | insp_mkrow_raw | partial |
| 3275 | insp_mkrow_utf8 | partial |
| 3310 | insp_show_pgs | partial |
| 3422 | insp_view_choice | partial |
| 3504 | inspection_utility | partial |
| 3600 | osel_add | ported; not independently exhaustive |
| 3617 | osel_clear | ported; not independently exhaustive |
| 3649 | osel_matched | ported; not independently exhaustive |
| 3762 | before | partial |
| 3855 | cfg_xform | partial |
| 3941 | config_insp | partial |
| 3987 | config_osel | partial |
| 4136 | configs_file | partial |
| 4155 | configs_path | partial |
| 4248 | configs_reads | partial |
| 4420 | parse_args | partial |
| 4465 | signals_set | partial |
| 4520 | whack_terminal | partial |
| 4533 | win_names | partial |
| 4556 | win_reset | partial |
| 4585 | win_select | partial |
| 4604 | win_warn | partial |
| 4622 | wins_clrhlp | partial |
| 4724 | wins_colors | partial |
| 4753 | wins_reflag | partial |
| 4790 | wins_stage_1 | partial |
| 4829 | wins_stage_2 | partial |
| 4856 | wins_usrselect | ported; not independently exhaustive |
| 4906 | forest_adds | partial |
| 4986 | forest_begin | partial |
| 5030 | forest_config | partial |
| 5082 | forest_display | partial |
| 5101 | bot_do | partial |
| 5151 | bot_focus_str | partial |
| 5202 | bot_focus_strv | partial |
| 5259 | bot_item_hlp | partial |
| 5285 | bot_item_show | partial |
| 5326 | bot_item_toggle | partial |
| 5348 | find_ofs | partial |
| 5387 | find_string | partial |
| 5439 | help_view | partial |
| 5485 | other_filters | partial |
| 5561 | write_rcfile | partial |
| 5766 | keys_global | partial |
| 5881 | keys_summary | partial |
| 6075 | keys_task | partial |
| 6220 | keys_window | partial |
| 6257 | keys_xtra | partial |
| 6320 | sum_rx | partial |
| 6347 | sum_see | partial |
| 6405 | sum_tics | partial |
| 6447 | sum_unify | partial |
| 6559 | do_cpus | partial |
| 6681 | do_memory | partial |
| 6771 | do_key | partial |
| 6835 | summary_show | partial |
| 7125 | task_show | partial |
| 7183 | window_hlp | partial |
| 7244 | window_show | partial |
| 7269 | frame_hlp | ported; not independently exhaustive |
| 7380 | frame_make | partial |
| 7425 | main | partial |

## Held-14-15 v2 protected distribution (2026-11-26 07:07Z)

Verified f55982b6787bbd3e18a9fa03750963481a78970d92335afdce505c7f1bdec7ee,
nine-file delta +84/-30 applied cleanly to private integration. C filesystem,
normal npm run build, protection, versioning, leak gate, 4427/4427 asset
hashes, 158 native files and seven immutable addresses pass. 90/90 tests
(top plus provider priority and worker). Reused provider relinked native
artifacts read-only; pinned runtime JS and 34-entry stage4 program table
after finding a newer held-16 helper in the donor stage. Corrected protected
session version 3d863374a2bb24e4, all program JS/WASM pairs and aliases
verified. Initial version 6933146d7827987c superseded.

Initial protected run completed all four live h/Z/r/q and exact desktop
canvas hashes; window differences 2938/10136/2938/10136, viewport
31000/121507/2938/10136 (C1/C2/F1/F2). Corrected protected build repeated
C1/C2/F1 with same window differences and zero frame differences; viewport
31000/10136/2938. Final F2 candidate captured baseline, h and Z, correct
99x39 grid; fresh reference recapture timed out at the allocated limit.
Direct comparison with first run's settled unchanged frozen F2 reference:
10136 window pixels, 10300 viewport pixels. Not a fresh paired capture.
Frozen reference lacks top; baseline shell output differs, including
intentional prompt and an extra echo. No masks or rescaling. Exact full
RGBA remains unmet. Evidence in private .parity/top-1415-v2, including
build-pinned.log, manifests, pinned-results, initial results and raw RGBA
losslessly compressed. No provider commit or push.

## Rebase 9388e75 and matched native top oracle (2026-11-26 13:09Z)

Recomposed the private integration on detached 9388e75, using the native
provider's rebased c41f9a9 (including 37eb4bd) instead of replaying the old
kernel stack, plus terminal owner d1168f0. Reapplied the prior immutable
app-tree and dsh/foreground changes to the private integration. Preserved
the provider's opt-in nativeHost launcher and window identity; enabled
native-kernel=1 for the live smoke. Terminal's d1168f0 geometry functions
were exercised directly and compared with installed libgdk. The ported
terminal application is not registered as a production JS window; live
captures use the real native WASM VTE terminal. No production default
changed. Full protected build passes (4427/4427 asset hashes, 160 native
runtime files, 35 program/alias entries verified, seven immutable
addresses, version 2e509716ff0b05ab). 90/90 combined top/provider tests.

The pre-map CSD trace is consistent: requested 802x682, base 54x91,
increments 8x17, constrained 798x669, allocation 99x39. Installed
libgdk independently yields 798x669. Both actual native devbox oracle
scales use the frozen guest fontconfig and font bytes, the same xfconf
palette, font description Inconsolata 10.5 resolving to DejaVu Sans Mono
(sha256 54bf827eb99404e8f430c330ad30f063334f637eba0109b6a18d4f566a8e9dd8),
and actual 99x39 PTY. Native client exactly 798x669 / 1596x1338.
Native top is /usr/bin/top 4.0.4, LC_ALL=C, TERM=xterm-256color, -d 3,
fresh config, real h and Z keys, no synthetic screen. Each capture has
focus and two identical frames. All four protected browser cells have
the corresponding 99x39 grid, queried xfconf settings, immutable top
script, real h/Z/q, trusted focus and two byte-identical window frames.

Named differences (exact unmasked RGBA; zero required):

FROZEN_REF_TOP_ABSENT: ref-aefc3ef has no registered top, so the upstream
native procps oracle defines the top-specific pixels. No top screen
is invented in the frozen reference. FROZEN_REF_DSH_BASELINE: compare
terminal baseline against the earlier settled unchanged frozen captures.
C1/C2/F1/F2 window differences 2938/10136/2938/10136, same text bounding
boxes as held-14-15 v2, zero frame differences. Frozen desktop canvas
hashes exact in all four. Candidate viewport vs prior frozen viewport
31122/121716/3045/10557; includes unmasked live regions. The frozen shell
prompt and echo differ from dsh's current output.

TOP_VTE_ORACLE_RENDERER: exact full terminal-client pixel differences
against the same-grid/same-palette native top oracle:

    cell      help     color    total      bottom11 (both states)
    C1        19739    17151    533862     83
    C2        77110    63304    2135448    271
    F1        19736    17148    533862     80
    F2        77111    63305    2135448    272

Blank rows agree. Remaining differences are in rendered text rows.
C1 live byte probe reads the actual kernel transcripts, from first
cursor/clear sequence through clear-to-end-of-screen, before exiting
each state. All 4736 help bytes and all 3207 initial color bytes equal
native /usr/bin/top output, on BOTH outer and child PTY, including CRLF.
No normalization. Independent upstream PTY byte tests at 100x40, 99x39,
80x24 also pass. Thus no top-specific help/Z output change is justified
by these pixel residuals. Renderer ownership: port-terminal/vgtk-render.
Native devbox renderer versions differ from guest: VTE 0.80.1 vs 0.76.6,
Pango 1.56.3 vs 1.56.4, Cairo 1.18.4 vs 1.18.7, xfce4-terminal 1.1.4 vs
1.2.0. This is a recorded potential contributing factor, not an excuse
to pass nonexact pixels. TOP_WM_CLIENT_CORNER: bottom 11 logical px counts
above match prior shared WM corner overlap pattern; relay to xfwm-parity.
No app-specific geometry or pixel workaround.

Evidence: private .parity/top-9388/geometry.log, oracle/native-oracle.json,
browser/native-results.json, comparison.json, live-bytes/byte-comparison.json,
tests.log, build-retry.log, manifests/, rebased-stack.patch, lossless
RGBA gzip and original screenshots. Reclaimed 975769600 allocated bytes;
11456512 retained (before cleanup log). No push; private build removed.
Exact RGBA gate remains failed; no remaining top-owned h/Z byte or
geometry discrepancy identified.

## JS terminal client differential (2026-11-26 14:06Z)

Private 9388e75 + c41f9a9 + 044a486 + xfwm-parity 79e7971 +
port-terminal ce38a49, prior app-tree/dsh integration, exact terminal
owner's f05729c textRasterizer.ts and matching raw Pango module pair.
Merged the window identity and initial-sizing type interface, retaining
both signatures. No production application registration changes.
Protected build 7a9657ab7a7795fc passes 4427/4427 assets, 162 native files,
35 program entries and seven immutable addresses; strict tsc and the
provider winsize tests 5/5. The terminal owner does not yet have a
registered full JS application. Private harness uses the actual
GtkDrawingArea, VteDrawingArea, WidgetGrid, Terminal, TerminalPty and
TerminalKeyboard; directly launches immutable /usr/bin/top via the
session.pty.spawn API (real guest process, not a fake provider).
All four cells use actual 99x39 PTY, 798x669 or 1596x1338 client, trusted
h/Z/q keys, settled focused frames, clean exit/EOF. Each live help
sequence is exactly 4736/4736 bytes and initial color 3207/3207 bytes,
including CRLF, against the native procps 4.0.4 PTY oracle.

All exact RGBA, no masks, no rescaling. Reproduced the owner's equivalent
output static baseline vs frozen reference: 83/271/80/272 pixels, all
bottom 11 logical px. Live JS vs prior settled same-grid WASM VTE screens:

    cell    baseline    live help    live color
    C1         83           2983         2987
    C2        271          11887        11891
    F1         80             80           84
    F2        272            272          276

TOP_JS_FIXTURE_FOCUS_OUTLINE: Chromium trusted keyboard events cause
the fixture canvas's browser focus-visible outline 1px auto
rgb(16,16,16), versus none with pointer focus. Verified by replaying
the entire actual live PTY stream in the same JS client: trusted key
without a PTY changes 2942/11748 screenshot pixels at 1x/2x, ZERO backing
pixels, and reproduces both live screenshots exactly. Firefox has zero
screenshot change. Retain all original unmasked captures. This is a
private fixture focus artifact, not a top byte or GTK glyph difference.
No CSS suppression or pixel adjustment used.

TOP_VTE_ORACLE_RENDERER now separated by actual equal-input comparison.
Pointer-focused replay of the exact live stream (canvas backing equals
the screenshot crop) compared against the aa27e72 same-grid WASM VTE
captures gives:

    cell  baseline   help  color  extra help  extra color  JS vs host help/color
    C1       83        83    87       0           4          19656/17070
    C2      271       271   275       0           4          76839/63034
    F1       80        80    84       0           4          19656/17070
    F2      272       272   276       0           4          76839/63034

Extra counts computed by coordinate set difference, not simply arithmetic
subtraction: every baseline coordinate has the same differing pixel pair
in both top states. Help has zero extra; color has four additional cyan
column-head glyph pixels per cell, at 1x x81/89 y106/107, at 2x x162/178
y211..213. Identical top input bytes, shared VTE/Pango raster residual,
not a top-owned output error. Relay to terminal/render owners. The
native-host comparison uses the earlier upstream same-size native oracle;
native/guest library versions differ as documented above. Exact full
client and host-oracle gates remain failed.

FROZEN_REF_DSH_BASELINE: replay actual captured outer PTY bytes, not joined
child transcript. The first diagnostic had included the duplicate child
output; corrected replay uses outer prefix verified by C1 raw transcript
and preserves F2 actual multirow redraw sequence. JS current vs JS frozen
prompt differences 2938/10136/2938/10136 exactly equal native WASM prompt
differences; same-stream JS vs WASM has only 83/271/80/272 corner pixels
for BOTH current and frozen streams, zero extra. Thus prompt difference
belongs to dsh-readline; no top-owned residual in these measured states.
Frozen ref still lacks top, no invented baseline. All four replay cells
completed. Evidence .parity/top-js-terminal/{results,replay-results,
comparison.json,replay-comparison.json,prompt-source.json,manifests,
composed-stack.patch}. Private stage removed; 1157144576 allocated bytes
reclaimed, 19038208 evidence retained. No owner code modified, no push.
