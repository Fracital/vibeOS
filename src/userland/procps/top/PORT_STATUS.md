# procps-ng top port status

Upstream: procps-ng 4.0.4, source tarball from
https://sourceforge.net/projects/procps-ng/files/Production/procps-ng-4.0.4.tar.xz/download

SHA256: 22870d6feb2478adb617ce4f09a787addaf2d260c5a8aa7b17d889a962c5e42e

Base: 0dea1dc. Devbox oracle: /usr/bin/top 4.0.4, C locale, ORIG_TOPDEFS.

Registers a generated guestSource through the port-coreutils registry ABI.
The registry and app-tree install seam must be integrated before release.
Do not claim complete native RGBA parity.

## Verification

82/82 Node tests passed in the private held-snapshot integration worktree.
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

## Remaining implementation gaps

The requested interactive handlers h, k, r, f, o, W, 1, t, m, c, V, H,
E, e and additional window/task controls are present; k/r dispatch tested
with injected host callbacks, not live acknowledged guest signals.
Y file/pipe viewer, Z color editor, bottom panels, signal lifecycle and
unchanged-row redraw optimization have partial implementations with
native PTY oracle coverage. Full upstream inspection/search/navigation,
bottom panel formatting, terminfo/locale coverage, live guest signal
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
