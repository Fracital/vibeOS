# procps-ng top port status

Upstream: procps-ng 4.0.4, source tarball from
https://sourceforge.net/projects/procps-ng/files/Production/procps-ng-4.0.4.tar.xz/download

SHA256: 22870d6feb2478adb617ce4f09a787addaf2d260c5a8aa7b17d889a962c5e42e

Base: 0dea1dc. Devbox oracle: /usr/bin/top 4.0.4, C locale, ORIG_TOPDEFS.

No command registered yet. Do not merge as a runnable top.

## Verification

67 passing Node tests (CLI bytes and exit status, helper tests, field descriptors, current toprc file bytes after native W, c/W, S/W, and fractional delay). Strict standalone tsc passed. Default task header and row bytes match native top at widths 40, 80, 132 and 512 for a sleeping Linux child in an isolated test oracle. Session procfs adapter requires explicit field availability. No full batch frame, interactive screen, browser or RGBA parity claimed.

## Dependencies requested through lil xan

Real session /proc/loadavg, task state, priority/nice, CPU/child ticks, faults, tty foreground pgid, per-CPU attribution, full status and statm, task directory, io, smaps_rollup, cgroup, environ, wchan, oom, autogroup, ns, system meminfo counters, passwd/group/utmp and pid_max/clock/page metadata. Acknowledged signals and setpriority. Explicit unavailable semantics for unobservable values. Native command launch and foreground tty lifecycle ABI.

## Source-order coverage

top_nls.c: all four functions and all 290 assignments translated. Locale catalogs not wired.

top.c: Fieldstab and classic RC defaults copied mechanically. Current k-format read/write only; filters and inspection tail preserved, not evaluated. Function statuses below are implementation coverage, not a parity claim.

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
| 873 | capsmk | not ported |
| 899 | show_msg | not ported |
| 926 | show_pmt | not ported |
| 955 | show_scroll | not ported |
| 1064 | show_special | not ported |
| 1080 | alloc_c | not ported |
| 1090 | alloc_r | not ported |
| 1095 | alloc_s | not ported |
| 1121 | ioa | not ported |
| 1153 | ioch | not ported |
| 1257 | iokey | not ported |
| 1276 | ioline | not ported |
| 1457 | ioline | not ported |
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
| 2168 | adj_geometry | not ported |
| 2282 | build_headers | partial |
| 2375 | calibrate_fields | partial |
| 2479 | display_fields | not ported |
| 2568 | fields_utility | not ported |
| 2589 | widths_resize | ported; not independently exhaustive |
| 2724 | zap_fieldstab | partial |
| 2775 | cpus_refresh | not ported |
| 2806 | memory_refresh | not ported |
| 2865 | tasks_refresh | not ported |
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
| 3600 | osel_add | not ported |
| 3617 | osel_clear | not ported |
| 3649 | osel_matched | not ported |
| 3762 | before | not ported |
| 3855 | cfg_xform | not ported |
| 3941 | config_insp | not ported |
| 3987 | config_osel | not ported |
| 4136 | configs_file | partial |
| 4155 | configs_path | not ported |
| 4248 | configs_reads | not ported |
| 4420 | parse_args | partial |
| 4465 | signals_set | not ported |
| 4520 | whack_terminal | not ported |
| 4533 | win_names | not ported |
| 4556 | win_reset | not ported |
| 4585 | win_select | not ported |
| 4604 | win_warn | not ported |
| 4622 | wins_clrhlp | not ported |
| 4724 | wins_colors | not ported |
| 4753 | wins_reflag | not ported |
| 4790 | wins_stage_1 | not ported |
| 4829 | wins_stage_2 | not ported |
| 4856 | wins_usrselect | not ported |
| 4906 | forest_adds | not ported |
| 4986 | forest_begin | not ported |
| 5030 | forest_config | not ported |
| 5082 | forest_display | not ported |
| 5101 | bot_do | not ported |
| 5151 | bot_focus_str | not ported |
| 5202 | bot_focus_strv | not ported |
| 5259 | bot_item_hlp | not ported |
| 5285 | bot_item_show | not ported |
| 5326 | bot_item_toggle | not ported |
| 5348 | find_ofs | not ported |
| 5387 | find_string | not ported |
| 5439 | help_view | not ported |
| 5485 | other_filters | not ported |
| 5561 | write_rcfile | partial |
| 5766 | keys_global | not ported |
| 5881 | keys_summary | not ported |
| 6075 | keys_task | not ported |
| 6220 | keys_window | not ported |
| 6257 | keys_xtra | not ported |
| 6320 | sum_rx | not ported |
| 6347 | sum_see | not ported |
| 6405 | sum_tics | not ported |
| 6447 | sum_unify | not ported |
| 6559 | do_cpus | not ported |
| 6681 | do_memory | not ported |
| 6771 | do_key | not ported |
| 6835 | summary_show | not ported |
| 7125 | task_show | partial |
| 7183 | window_hlp | not ported |
| 7244 | window_show | not ported |
| 7269 | frame_hlp | not ported |
| 7380 | frame_make | not ported |
| 7425 | main | not ported |
