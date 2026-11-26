# procps-ng top port status

Upstream: procps-ng 4.0.4, source tarball from
https://sourceforge.net/projects/procps-ng/files/Production/procps-ng-4.0.4.tar.xz/download

SHA256: 22870d6feb2478adb617ce4f09a787addaf2d260c5a8aa7b17d889a962c5e42e

Base: 0dea1dc. Devbox oracle: /usr/bin/top 4.0.4, C locale, ORIG_TOPDEFS.

No command registered yet. Do not merge as a runnable top.

## Verification

76/76 Node tests passed in the private held-snapshot integration worktree.
Standalone strict TypeScript checking passed. Native /usr/bin/top 4.0.4
oracle compares CLI stdout/stderr/status and default task header/row
bytes for a sleeping Linux child at widths 40, 80, 132 and 512.
21 native PTY scripts compare saved toprc bytes: default, fractional delay,
c, S, E, e, 1, t, m, V, H, graph cycling, field editing, case-insensitive
and case-sensitive filters, and legacy Id a/f/g/h/i/j upgrade with W/y.
Legacy files are read as bytes, not assumed UTF-8.

## Held snapshot integration

Private worktree: .claude/worktrees/port-procps-top-integration, detached
dfa92d5, held native-port-plan patch verified and applied:
7f9266d72a818e6cc5fd3ca9a3dcfe180eeb28972763592a1879210381c068d2.
Only top-owned sources copied back to claude/port-procps-top; no provider
files or held patch copied to that branch. No commit or push this turn.

session-proc.ts uses the actual kernel procAvailable/readProc contract
and caller identity. Missing values stay undefined/null and render '?'.
Five integration tests exercise the held ProcKernel and actual foreground
PTY slave: process identity and field availability, summary availability,
batch run, interactive h/o/edit/W/q and exact termios restoration, and
Dusk child IPC wire layout. These are Node provider tests, not a live
Dusk worker, GUI, or browser test. session-run.ts owns the asynchronous
invocation loop and guest config file interface; terminal-host.ts owns
the child endpoint, cbreak, prompt input and xterm-256color capabilities.
Other TERM values are not claimed. Native interactive transcript and
full-screen pixel parity remain unverified.

Reproduce in the private integration worktree:
node --experimental-strip-types --test src/userland/procps/top/top.test.mjs src/userland/procps/top/session-proc.test.mjs

## Blocking dependencies (relayed to lil xan at 02:39Z)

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
- lil xan: build/browser permission request
  mcp-20261126T023049-1a8e59 remains pending. No build or browser started.
  Exact RGBA Chromium/Firefox at 1x/2x against ref-aefc3ef not measured.

## Remaining implementation gaps

The requested interactive handlers h, k, r, f, o, W, 1, t, m, c, V, H,
E, e and additional window/task controls are present; k/r dispatch tested
with injected host callbacks, not live acknowledged guest signals.
Inspection config parsing is present, but Y inspection execution/viewer,
color editor, bottom panels, full terminfo/locale coverage, signal
suspend/resume lifecycle and native redraw optimization are not complete.
The function list below tracks partial translations, not a claim that
the full upstream top is complete or byte-exact.

## Source-order coverage

top_nls.c: all four functions and all 290 assignments translated. Locale catalogs not wired.

top.c: Fieldstab and classic RC defaults copied mechanically. Current and legacy format read/write, other filters evaluated, inspection entries parsed but execution not wired. Function statuses below are implementation coverage, not a parity claim.

| Upstream end line | Function | Status |
| ---: | --- | --- |
| 369 | fmtmk | partial |
| 380 | mlen | ported; not independently exhaustive |
| 391 | msch | ported; not independently exhaustive |
| 401 | scat | ported; not independently exhaustive |
| 411 | tg2 | ported; not independently exhaustive |
| 447 | at_eoj | not ported |
| 576 | bye_bye | partial |
| 591 | error_exit | partial |
| 620 | sig_abexit | not ported |
| 632 | sig_endpgm | not ported |
| 663 | sig_paused | not ported |
| 674 | sig_resize | not ported |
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
| 3005 | insp_cnt_nl | not ported |
| 3019 | insp_do_demo | not ported |
| 3037 | insp_do_file | not ported |
| 3063 | insp_do_pipe | not ported |
| 3094 | insp_find_ofs | not ported |
| 3139 | insp_find_str | not ported |
| 3201 | insp_mkrow_raw | not ported |
| 3275 | insp_mkrow_utf8 | not ported |
| 3310 | insp_show_pgs | not ported |
| 3422 | insp_view_choice | not ported |
| 3504 | inspection_utility | not ported |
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
| 4465 | signals_set | not ported |
| 4520 | whack_terminal | partial |
| 4533 | win_names | partial |
| 4556 | win_reset | partial |
| 4585 | win_select | partial |
| 4604 | win_warn | partial |
| 4622 | wins_clrhlp | not ported |
| 4724 | wins_colors | not ported |
| 4753 | wins_reflag | partial |
| 4790 | wins_stage_1 | partial |
| 4829 | wins_stage_2 | partial |
| 4856 | wins_usrselect | ported; not independently exhaustive |
| 4906 | forest_adds | partial |
| 4986 | forest_begin | partial |
| 5030 | forest_config | partial |
| 5082 | forest_display | partial |
| 5101 | bot_do | not ported |
| 5151 | bot_focus_str | not ported |
| 5202 | bot_focus_strv | not ported |
| 5259 | bot_item_hlp | not ported |
| 5285 | bot_item_show | not ported |
| 5326 | bot_item_toggle | not ported |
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
