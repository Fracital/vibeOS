# Native session port status

Upstream: xfce4-session f6e8535b, iceauth 1.0.11, libICE 1.1.2,
libSM 1.2.6. This is the function inventory, not a release declaration.
DONE means a concrete function translation exists for the browser path;
NOT DONE means missing, incomplete, or a remaining upstream path.
EXCLUDED means the frozen target omits a platform path at compile time or
its backend is inactive in that guest; it is not counted as a translation.
Even DONE functions require full real-session acceptance. No fixture is
a pixel-parity result. C allocation, GObject and pointer operations may
map to JS lifetime/value operations; compiled-out platform branches must
be documented and verified, not counted as implemented by assumption.

## Acceptance and next work

- [x] Real staged wasm iceauth binary pipe and file bytes, 43/43
  (3d14cc0; private evidence .parity/session-evidence/staged-iceauth-pipe.json).
- [x] XFSM inhibition property/store and capability queries (09e08ec);
  35/35 Node tests, strict tsc, real JS D-Bus interop.
- [x] Capture frozen ref-aefc3ef real wasm logout at 1x/2x Chromium and Firefox.
  Four actual manager/CLI captures: 346x187 at 1x, 692x374 at 2x.
  Private evidence .parity/session-evidence/{chromium,firefox}-{1,2}x-wasm.png
  and matching JSON/viewport/log. Exact comparator counts every RGBA pixel,
  including missing pixels in differing allocations. Real native comparisons recorded below.
- [x] Match observed guest account GECOS and guest capabilities (2c14444).
  Known wasm behavior: no logind or ConsoleKit, so Restart and Shut Down
  are disabled; independent virtual desktop actions remain available.
- [ ] Real native logout compared against frozen ref-aefc3ef, exact gate FAILED.
  Integration ec4f998 booted the actual native manager in all four browser/scale
  combinations; guest busybox cat /proc/3/status returned VibeosRuntime: js.
  Real wasm xfce4-session-logout opened the JS manager's dialog. This is not
  acceptance of a JS CLI route. Protected build and Dusk restage passed.
  Before font correction: Chromium 1x 26080 / 2x 105425 differing pixels;
  Firefox 1x 26430 / 2x 110808. Reference 346x187 / 692x374, native
  354x180 / 708x358.
  After b13217b (GTK initial font value): Chromium 1x 31570 / 2x 127467;
  Firefox 1x 31791 / 2x 131351. Native 320x180 / 638x358.
  Both runs: 0/4 exact. Evidence .parity/session-evidence/integration-matrix*.log
  and matching native, diff, viewport PNGs and JSON. Shared vgtk dialog
  allocation, disabled icon dim effect and text rasterization remain.
  Font semantic correction is not a pixel improvement.
  Chromium 1x glyph diagnostic: title dark-ink bounds 183x15 reference,
  218x19 before, 182x15 after; aligned ink XOR 1329 -> 205. Log Out
  48x13 / 61x15 / 50x13; Cancel 38x10 / 48x12 / 39x10. Whole-window
  missing allocation pixels 3862 -> 7102 (+3240 of +5490 exact diff);
  additional 2250 mismatches are in the common rectangle. Font size
  correction succeeded; allocation shifted the labels. PNGs cannot
  uniquely identify remaining hinting/antialiasing/baseline differences.
  Reproduce with tests/logout-glyph-rows.mjs; no browser needed.
  Allocation trace (2026-11-26): private GTK 3.24 Xvfb reproduces
  346x187 exactly with frozen guest Sans 10/Adwaita. Title req 185x19,
  primary row ordinary homogeneous GtkBox, gap 6, natural children
  82/80/102, row 3*102+12=318; main border12 and outer content border2
  give 346. Historical integrated browser isolated probe reproduces
  318.8125x179 (320x180 crop): children 84.21875/80/104.59375,
  flex row sums 280.8125 rather than max*3+12, outer adds 38.
  Shared port-vgtk 58cdc75 fixes homogeneous grid (row 325.78125,
  dialog 355.78125x180, requested 357x180, both DPR). Its row starts
  x15/y45 vs oracle x14/y46. Width excess now 7.78125 from browser
  text requisition (Shut Down 72.59375 vs Pango 70), and 2 from
  CSS border plus content border double-counting. Shared widget
  owner notified for dialog border and action area, TS Pango owner
  for text. No local width/font hardcode. Probe is diagnostic, not
  full integrated parity. Private JSON and logs preserved.
- [x] Read guest xfconf failsafe commands and launch in priority order with new-ID
  registration barriers for guest clients. Native replacement startup requires the
  shared launcher lifecycle seam, now present in port-vgtk 1af687d.
- [x] Finish the three logout functions using the actual WM keyboard-grab provider (bdcfe79e); all four live functional cells passed.
- [x] Shared command routing: real manager PID and ICE transport, native CLI v1
  dispatch, launcher/modal receiver and process-owned error dialog are integrated.
  The real guest main and logout command I/O passed on 45c7398d; page-action
  CLI dispatch is supplied by ad53b7e9.
- [ ] Full shell 18/18, session 12/12 and GTK WM smoke in both browsers,
  pending full integrated parity and exact pixel fixes. Pixel gate must also pass.

- [x] D-Bus smoke imports tracked modules directly; SESSION_DBUS_SOURCE
  points to the js-dbus-bus integration source before branch integration.
  006264d smoke passed. Copied private fixture no longer used.
- Commit hold lifted by vida on 2026-11-26; local subject commits only.

## Function inventory (upstream source order within each file)

Inventory: 405 functions, 359 translated browser paths, 46 excluded, 0 not done. Functional translation is complete for the frozen target; exact RGBA acceptance is not.

### xfce4-session/ice-layer.c

ice-layer.ts, session-runtime.ts; independent ICE and XSMP cookies, no host authentication, registered PID and mode 0600 authority via guest MKNOD; real C libSM smoke. 0e Worker transport integrated, actual manager procfs PID/runtime and real logout opening verified. ice_system uses guest spawn + raw POSIX wait status and GLib quoting; authority setup itself uses private guest binary entries rather than executing iceauth. Guest wait adapter is also used for synchronous replaced-discard commands.

- [x] `ice_system` (DONE)
- [x] `ice_auth_proc` (DONE)
- [x] `ice_error_handler` (DONE)
- [x] `ice_process_messages` (DONE)
- [x] `ice_connection_watch` (DONE)
- [x] `ice_connection_accept` (DONE)
- [x] `ice_tmpfile` (DONE)
- [x] `fprintfhex` (DONE)
- [x] `ice_auth_add` (DONE)
- [x] `ice_setup_listeners` (DONE)
- [x] `ice_cleanup` (DONE)

### xfce4-session/main.c

session-runtime.ts; registered guest PID, authority setup, duplicate-manager guard, service name ownership/release and NameLost cleanup. Actual bus/name acquired callbacks, display setup rollback, frozen guest DBUS_SESSION_BUS_ADDRESS and absent dbus-launch branch verified; optional exec replacement is injectable but not available in the shared browser adapter. Owner implementation 72b002a7 consumes the boot-process contract and declares the explicit xfce4-session CLI. Live protected integration b755887c + owner code verified PID 3, SIGPIPE ignore, explicit version/help output, inherited-manager refusal and actual logout/daemon exit 0. Main is DONE on 45c7398d: 656816d9 fixes cross-realm boot stdio; ad53b7e9 routes session page actions to the kernel CLI. Live C1/C2/F1/F2 native and frozen managers each announced verbose once, survived SIGPIPE, and exited 0 after the actual logout CLI. All eight explicit main CLI stdout and exit status pairs matched in each cell (32/32). Direct-console CLI isatty differs from frozen Emscripten; the actual kernel descriptor controls color, per coordinator decision. The frozen wasm-only GModule assertion messages are an intentional non-emulation per coordinator decision; they are not native GLib diagnostics. Explicit alternate-bus-name second daemon is outside the frozen target per coordinator decision.

- [x] `setup_environment` (DONE)
- [x] `init_display` (DONE)
- [x] `manager_quit_cb` (DONE)
- [x] `bus_acquired` (DONE)
- [x] `name_acquired` (DONE)
- [x] `name_lost` (DONE)
- [x] `xfsm_dbus_init` (DONE)
- [x] `xfsm_dbus_require_session` (DONE)
- [x] `main` (DONE)

### xfce4-session/sm-layer.c

sm-layer.ts and ice-layer.ts; manager-specific completion remains in xfsm-manager.c.

- [x] `sm_init` (DONE)
- [x] `sm_new_client` (DONE)
- [x] `sm_register_client` (DONE)
- [x] `sm_interact_request` (DONE)
- [x] `sm_interact_done` (DONE)
- [x] `sm_save_yourself_request` (DONE)
- [x] `sm_save_yourself_phase2_request` (DONE)
- [x] `sm_save_yourself_done` (DONE)
- [x] `sm_close_connection` (DONE)
- [x] `sm_set_properties` (DONE)
- [x] `sm_delete_properties` (DONE)
- [x] `sm_get_properties` (DONE)

### xfce4-session/xfsm-chooser.c

Guest key-file session list, thumbnail resolution and chooser response model in xfsm-chooser.ts. GTK view and pre-start receiver implemented against the shared modal contract; isolated real GTK widget tests pass 28/28 in Chromium/Firefox 1x/2x; real boot chooser and exact chooser parity remain. Empty upstream class_init maps to the JS class. Do not count the chooser as accepted.

- [x] `xfsm_chooser_set_sessions` (DONE)
- [x] `xfsm_chooser_new_session` (DONE)
- [x] `xfsm_chooser_logout` (DONE)
- [x] `xfsm_chooser_start_session` (DONE)
- [x] `xfsm_chooser_get_session` (DONE)
- [x] `xfsm_chooser_class_init` (DONE)
- [x] `xfsm_chooser_init` (DONE)
- [x] `xfsm_chooser_row_activated` (DONE)
- [x] `xfsm_chooser_realized` (DONE)

### xfce4-session/xfsm-client.c

xfsm-client.ts and xfsm-dbus.ts; caller metadata from guest exe link with ps comm fallback, immutable application ID and desktop file lookup; old discard waits raw guest status before the next XSMP frame; explicit D-Bus export/unexport/finalize, method interface and reply-before-effect tests against tracked bus. Upstream signal_prop_change creates/unrefs a variant without emitting; deletion still signals. Empty D-Bus class_init maps to JS class. Registration and manager shutdown edge cases remain.

- [x] `xfsm_client_class_init` (DONE)
- [x] `xfsm_client_init` (DONE)
- [x] `xfsm_client_finalize` (DONE)
- [x] `get_state` (DONE)
- [x] `xfsm_properties_discard_command_changed` (DONE)
- [x] `xfsm_client_signal_prop_change` (DONE)
- [x] `xfsm_client_generate_id` (DONE)
- [x] `xfsm_client_new` (DONE)
- [x] `xfsm_client_set_initial_properties` (DONE)
- [x] `xfsm_client_get_state` (DONE)
- [x] `get_client_id` (DONE)
- [x] `xfsm_client_set_state` (DONE)
- [x] `xfsm_client_get_id` (DONE)
- [x] `xfsm_client_get_app_id` (DONE)
- [x] `xfsm_client_get_sms_connection` (DONE)
- [x] `xfsm_client_can_save_state` (DONE)
- [x] `xfsm_client_get_dbus_save_requested` (DONE)
- [x] `xfsm_client_set_dbus_save_requested` (DONE)
- [x] `xfsm_client_get_properties` (DONE)
- [x] `xfsm_client_steal_properties` (DONE)
- [x] `xfsm_client_merge_properties` (DONE)
- [x] `xfsm_client_delete_properties` (DONE)
- [x] `xfsm_client_get_object_path` (DONE)
- [x] `xfsm_client_set_service_name` (DONE)
- [x] `xfsm_client_get_service_name` (DONE)
- [x] `xfsm_client_get_prgname_from_proc` (DONE)
- [x] `xfsm_client_get_prgname_from_ps` (DONE)
- [x] `xfsm_client_save_program_name` (DONE)
- [x] `xfsm_client_save_desktop_file` (DONE)
- [x] `xfsm_client_get_pid` (DONE)
- [x] `xfsm_client_set_pid` (DONE)
- [x] `xfsm_client_set_app_id` (DONE)
- [x] `xfsm_client_send_replaced` (DONE)
- [x] `xfsm_client_send_save_state` (DONE)
- [x] `xfsm_client_terminate` (DONE)
- [x] `xfsm_client_end_session` (DONE)
- [x] `xfsm_client_cancel_shutdown` (DONE)
- [x] `xfsm_client_dbus_class_init` (DONE)
- [x] `xfsm_client_dbus_init` (DONE)
- [x] `xfsm_client_iface_init` (DONE)
- [x] `xfsm_client_dbus_cleanup` (DONE)
- [x] `xfsm_client_dbus_get_id` (DONE)
- [x] `xfsm_client_dbus_get_state` (DONE)
- [x] `builder_add_value` (DONE)
- [x] `xfsm_client_properties_tree_foreach` (DONE)
- [x] `xfsm_client_dbus_get_all_sm_properties` (DONE)
- [x] `xfsm_client_dbus_get_sm_properties` (DONE)
- [x] `xfsm_client_dbus_set_sm_properties` (DONE)
- [x] `xfsm_client_dbus_delete_sm_properties` (DONE)
- [x] `xfsm_client_dbus_terminate` (DONE)
- [x] `xfsm_client_dbus_end_session_response` (DONE)
- [x] `xfsm_client2_dbus_state_saved` (DONE)

### xfce4-session/xfsm-compat-gnome.c

Frozen rootfs lacks gnome-keyring-daemon. The manager checks the guest PATH and reports the missing executable on GNOME-compatible startup. Successful keyring launch, inherited FD setup and shutdown are reference-inactive, by coordinator decision 2026-11-26 14:24Z. SM proxy functions are X11-only, not compiled in Broadway.

- [x] `child_setup` (EXCLUDED: reference-inactive)
- [x] `gnome_keyring_daemon_startup` (DONE)
- [x] `gnome_keyring_daemon_shutdown` (EXCLUDED: reference-inactive)
- [x] `xfsm_compat_gnome_smproxy_startup` (EXCLUDED: compile-time)
- [x] `xfsm_compat_gnome_smproxy_shutdown` (EXCLUDED: compile-time)
- [x] `xfsm_compat_gnome_startup` (DONE)
- [x] `xfsm_compat_gnome_shutdown` (EXCLUDED: reference-inactive)

### xfce4-session/xfsm-compat-kde.c

xfsm-compat-kde.ts: GLib argv parsing, actual guest wait status, command order, multihead and idempotent startup/shutdown tests. The shipped guest lacks kdeinit4/qdbus, so successful installed-KDE behavior is not an integration result.

- [x] `run_timeout` (DONE)
- [x] `run` (DONE)
- [x] `xfsm_compat_kde_startup` (DONE)
- [x] `xfsm_compat_kde_shutdown` (DONE)

### xfce4-session/xfsm-dns.c

xfsm-dns.ts: guest uname nodename and Emscripten synthetic-address getaddrinfo semantics (not host DNS); retry/continue boot-modal receiver tested with injected failure. Actual error view has not been browser-tested.

- [x] `queryhostname` (DONE)
- [x] `check_for_dns` (DONE)
- [x] `xfsm_dns_check` (DONE)

### xfce4-session/xfsm-error.c

D-Bus error domain, enum and reply strings translated to JS; real bus tests cover checkpoint, terminate, response and unregister errors.

- [x] `xfsm_error_get_quark` (DONE)
- [x] `xfsm_error_get_type` (DONE)
- [x] `throw_error` (DONE)

### xfce4-session/xfsm-fadeout.c

X11-only code. Frozen build.ninja has ENABLE_BROADWAY/ENABLE_XSMP, no ENABLE_X11 and no xfsm-fadeout.c object. Not counted as translated.

- [x] `xfsm_x11_fadeout_new_window` (EXCLUDED: compile-time)
- [x] `xfsm_fadeout_new` (EXCLUDED: compile-time)
- [x] `xfsm_fadeout_destroy` (EXCLUDED: compile-time)

### xfce4-session/xfsm-global.c

Caller PID lookup, parent-PID authorization, typed GValue initialization/free integrated into property tree, and desktop autostart/run hook filtering translated. Verbose prints once via the registered boot process (72b002a7). Live diagnostic-only XFSM_VERBOSE environment on 45c7398d produced the expected log file and name-acquired/IDLE trace, and exactly one stdout announcement through the actual registered boot PID. The frozen C1/C2/F1/F2 managers produced the identical announcement. The previously observed parent-realm EINVAL is fixed by 656816d9. Guest D-Bus currently reports UnixProcessIdUnknown; PID 0 matches upstream fallback.

- [x] `xfsm_enable_verbose` (DONE)
- [x] `xfsm_is_verbose_enabled` (DONE)
- [x] `xfsm_verbose_real` (DONE)
- [x] `xfsm_g_value_new` (DONE)
- [x] `xfsm_g_value_free` (DONE)
- [x] `xfsm_check_valid_exec` (DONE)
- [x] `xfsm_launch_desktop_files_on_shutdown` (DONE)
- [x] `xfsm_launch_desktop_files_on_login` (DONE)
- [x] `xfsm_launch_desktop_files_on_run_hook` (DONE)
- [x] `xfsm_dbus_get_caller_info` (DONE)
- [x] `xfsm_delegate_is_authorized` (DONE)

### xfce4-session/xfsm-inhibition.c

xfsm-inhibition.ts; GObject properties/cookie model and unit tests, no native process object required.

- [x] `xfsm_inhibition_init` (DONE)
- [x] `xfsm_inhibition_set_app_id` (DONE)
- [x] `xfsm_inhibition_set_reason` (DONE)
- [x] `xfsm_inhibition_set_cookie` (DONE)
- [x] `xfsm_inhibition_set_flags` (DONE)
- [x] `xfsm_inhibition_set_toplevel_xid` (DONE)
- [x] `xfsm_inhibition_get_app_id` (DONE)
- [x] `xfsm_inhibition_get_reason` (DONE)
- [x] `xfsm_inhibition_get_flags` (DONE)
- [x] `xfsm_inhibition_get_toplevel_xid` (DONE)
- [x] `xfsm_inhibition_get_cookie` (DONE)
- [x] `xfsm_inhibition_peek_cookie` (DONE)
- [x] `xfsm_inhibition_set_property` (DONE)
- [x] `xfsm_inhibition_get_property` (DONE)
- [x] `xfsm_inhibition_finalize` (DONE)
- [x] `xfsm_inhibition_class_init` (DONE)
- [x] `xfsm_inhibition_new` (DONE)

### xfce4-session/xfsm-inhibitor.c

xfsm-inhibitor.ts; one store per session shared with shutdown, verified unit tests.

- [x] `g_hash_func_inhibition_has_flag` (DONE)
- [x] `g_hash_func_inhibition_cookie_cmp` (DONE)
- [x] `xfsm_inhibitor_add` (DONE)
- [x] `xfsm_inhibitor_remove` (DONE)
- [x] `xfsm_inhibitor_is_empty` (DONE)
- [x] `xfsm_inhibitor_has_flags` (DONE)
- [x] `xfsm_inhibitor_class_init` (DONE)
- [x] `xfsm_inhibitor_init` (DONE)
- [x] `xfsm_inhibitor_finalize` (DONE)
- [x] `xfsm_inhibitor_get` (DONE)

### xfce4-session/xfsm-legacy.c

X11-only legacy session paths. Frozen build.ninja has no ENABLE_LEGACY_SESSION_MANAGEMENT or xfsm-legacy.c object. Not counted as translated.

- [x] `sm_window_new` (EXCLUDED: compile-time)
- [x] `sm_window_free` (EXCLUDED: compile-time)
- [x] `sm_window_list_clear` (EXCLUDED: compile-time)
- [x] `sm_window_list_contains` (EXCLUDED: compile-time)
- [x] `wins_error_handler` (EXCLUDED: compile-time)
- [x] `has_xsmp_support` (EXCLUDED: compile-time)
- [x] `get_wmcommand` (EXCLUDED: compile-time)
- [x] `get_wmclientmachine` (EXCLUDED: compile-time)
- [x] `get_clientleader` (EXCLUDED: compile-time)
- [x] `xfsm_legacy_perform_session_save` (EXCLUDED: compile-time)
- [x] `xfsm_legacy_store_session` (EXCLUDED: compile-time)
- [x] `xfsm_legacy_load_session` (EXCLUDED: compile-time)
- [x] `xfsm_legacy_init` (EXCLUDED: compile-time)
- [x] `xfsm_legacy_startup` (EXCLUDED: compile-time)
- [x] `xfsm_legacy_shutdown` (EXCLUDED: compile-time)

### xfce4-session/xfsm-logout-dialog.c

xfsm-logout-dialog.view.ts/worker.ts/lifecycle.ts; widget construction, mode, response ordering and disposal translated. Capture, ratio scaling target, cache path and grab retries implemented as session-side consumers with injected-host tests; actual shared GDK root and pixbuf PNG providers landed at 581a63f8, 39061d90 and 766178bf. np2 real native manager proof in c-kernel-005765/.parity/root-live-only.log writes the exact frozen PNG (255 bytes, same SHA-256). Keyboard grab_callback, run and overall logout are DONE with the actual WM provider bdcfe79e on fa82d4a9; owner 05492564 serializes acquisition and teardown, releases before unmap, and reports warnings on real boot stderr. Live C1/C2/F1/F2 focus confinement, picker exclusion, duplicate request, trusted cancel/release/reopen, and exact screenshot save passed. Actual frozen Chromium 1x logout probe: cancel creates no thumbnail; confirmation writes /home/user/.cache/sessions/thumbs-Broadway/Default.png, 256x160 RGBA, 255 bytes, all-zero decoded channels, SHA256 59046badb8fbef6808ca1dc9160d776f30e8dc9917571f69e4656752f1c4b861. Default cache basename corrected to Broadway. This proves the backing is not composed desktop capture; no synthetic pixel replay. Evidence .parity/session-evidence/frozen-logout-thumbs.json. Host seams requested in vgtk-api-requests.md and relayed by coordinator. Real pixel parity not verified.

- [x] `xfsm_logout_dialog_class_init` (DONE)
- [x] `xfsm_logout_dialog_init` (DONE)
- [x] `xfsm_logout_dialog_finalize` (DONE)
- [x] `xfsm_logout_dialog_set_mode` (DONE)
- [x] `xfsm_logout_dialog_button_clicked` (DONE)
- [x] `xfsm_logout_dialog_button` (DONE)
- [x] `xfsm_logout_dialog_screenshot_new` (DONE)
- [x] `xfsm_logout_dialog_screenshot_save` (DONE)
- [x] `xfsm_logout_dialog_grab_callback` (DONE)
- [x] `xfsm_logout_dialog_run` (DONE)
- [x] `xfsm_logout_dialog` (DONE)

### xfce4-session/xfsm-manager.c

xfsm-manager.ts, xfsm-dbus.ts, session-runtime.ts, xfsm-startup.ts; saves, restart queues, real bus smoke; initialization, settings, idle restart, child ownership, exported queues and finalization covered by manager-lifecycle.test.mjs; full startup and shutdown edge cases remain.

- [x] `xfsm_manager_class_init` (DONE)
- [x] `xfsm_manager_init` (DONE)
- [x] `xfsm_manager_finalize` (DONE)
- [x] `xfsm_manager_set_state` (DONE)
- [x] `xfsm_manager_new` (DONE)
- [x] `xfsm_manager_startup` (DONE)
- [x] `xfsm_manager_restore_active_workspace` (DONE)
- [x] `xfsm_run_discard_command` (DONE)
- [x] `xfsm_manager_handle_failed_properties` (DONE)
- [x] `xfsm_manager_choose_session` (DONE)
- [x] `xfsm_manager_load_session` (DONE)
- [x] `xfsm_manager_load_failsafe` (DONE)
- [x] `xfsm_splash_screen_choose` (DONE)
- [x] `xfsm_manager_load_settings` (DONE)
- [x] `xfsm_manager_load` (DONE)
- [x] `xfsm_manager_set_env_var` (DONE)
- [x] `xfsm_manager_restart` (DONE)
- [x] `xfsm_manager_signal_startup_done` (DONE)
- [x] `xfsm_manager_new_client` (DONE)
- [x] `xfsm_manager_reset_restart_attempts` (DONE)
- [x] `xfsm_manager_get_pending_properties` (DONE)
- [x] `xfsm_manager_handle_old_client_reregister` (DONE)
- [x] `xfsm_manager_register_client` (DONE)
- [x] `xfsm_manager_start_interact` (DONE)
- [x] `xfsm_manager_interact` (DONE)
- [x] `xfsm_manager_interact_done` (DONE)
- [x] `xfsm_manager_save_yourself_global` (DONE)
- [x] `xfsm_manager_save_yourself` (DONE)
- [x] `xfsm_manager_save_yourself_phase2` (DONE)
- [x] `xfsm_manager_save_yourself_done` (DONE)
- [x] `xfsm_manager_close_connection` (DONE)
- [x] `xfsm_manager_close_connection_by_ice_conn` (DONE)
- [x] `xfsm_manager_terminate_client` (DONE)
- [x] `manager_quit_signal` (DONE)
- [x] `xfsm_manager_perform_shutdown` (DONE)
- [x] `xfsm_manager_check_clients_saving` (DONE)
- [x] `xfsm_manager_maybe_enter_phase2` (DONE)
- [x] `xfsm_manager_complete_saveyourself` (DONE)
- [x] `xfsm_manager_save_timeout` (DONE)
- [x] `xfsm_manager_start_client_save_timeout` (DONE)
- [x] `xfsm_manager_cancel_client_save_timeout` (DONE)
- [x] `xfsm_manager_store_session` (DONE)
- [x] `xfsm_manager_get_shutdown_type` (DONE)
- [x] `xfsm_manager_get_state` (DONE)
- [x] `xfsm_manager_get_queue` (DONE)
- [x] `xfsm_manager_get_use_failsafe_mode` (DONE)
- [x] `xfsm_manager_increase_failsafe_pending_clients` (DONE)
- [x] `xfsm_manager_get_compat_startup` (DONE)
- [x] `xfsm_manager_get_start_at` (DONE)
- [x] `remove_clients_for_connection` (DONE)
- [x] `on_name_owner_notify` (DONE)
- [x] `xfsm_manager_dbus_class_init` (DONE)
- [x] `xfsm_manager_dbus_init` (DONE)
- [x] `xfsm_manager_iface_init` (DONE)
- [x] `xfsm_manager_dbus_cleanup` (DONE)
- [x] `xfsm_manager_dbus_get_info` (DONE)
- [x] `xfsm_manager_dbus_get_environment` (DONE)
- [x] `xfsm_manager_dbus_list_clients` (DONE)
- [x] `xfsm_manager_dbus_get_state` (DONE)
- [x] `xfsm_manager_dbus_checkpoint_idled` (DONE)
- [x] `xfsm_manager_dbus_checkpoint` (DONE)
- [x] `xfsm_manager_dbus_shutdown_idled` (DONE)
- [x] `xfsm_manager_save_yourself_dbus` (DONE)
- [x] `xfsm_manager_dbus_logout` (DONE)
- [x] `xfsm_manager_dbus_shutdown` (DONE)
- [x] `xfsm_manager_dbus_can_shutdown` (DONE)
- [x] `xfsm_manager_dbus_restart` (DONE)
- [x] `xfsm_manager_dbus_can_restart` (DONE)
- [x] `xfsm_manager_dbus_suspend` (DONE)
- [x] `xfsm_manager_dbus_can_suspend` (DONE)
- [x] `xfsm_manager_dbus_hibernate` (DONE)
- [x] `xfsm_manager_dbus_can_hibernate` (DONE)
- [x] `xfsm_manager_dbus_hybrid_sleep` (DONE)
- [x] `xfsm_manager_dbus_can_hybrid_sleep` (DONE)
- [x] `xfsm_manager_dbus_inhibit` (DONE)
- [x] `xfsm_manager_dbus_uninhibit` (DONE)
- [x] `xfsm_manager_dbus_is_inhibited` (DONE)
- [x] `xfsm_manager_dbus_lock` (DONE)
- [x] `xfsm_manager_dbus_switch_user` (DONE)
- [x] `xfsm_manager_dbus_register_client` (DONE)
- [x] `xfsm_manager_dbus_register_client2` (DONE)
- [x] `xfsm_manager_dbus_unregister_client` (DONE)

### Frozen-target backend evidence

The upstream oracle compile_commands.json at
.parity/xfce-session-wasm/build/compile_commands.json contains ENABLE_BROADWAY
and ENABLE_XSMP for xfsm-shutdown-fallback.c, but no HAVE_POLKIT or
BACKEND_TYPE_* define. BSD and Linux-specific sleep probes are compiled out.
ref-aefc3ef/native/session/rootfs.json has no /run/systemd/seats, no
PackageKit/ConsoleKit/logind service provider, no pm-is-supported, and no
kioskrc. libxfce4util 4.21.0 compile_commands.json has
KIOSKDIR=/etc/xdg/xfce4/kiosk and KIOSKDEF=ALL. vibeos-user.c fixes the
guest UID, GID, and sole supplementary group to 1000. The native helper
reads guest passwd/group and kiosk configuration, checks inhibitors,
executes guest screen lock when configured, and returns the exact
compiled fallback errors; no host power action is executed. PackageKit
and positive ConsoleKit/logind paths are runtime-inactive, not literally
preprocessor-excluded; per the 2026-11-26 oracle decision they must not
be added via the separate JS system bus.

### xfce4-session/xfsm-packagekit.c

No PackageKit guest service; actual absence behavior and conditional code must be verified.

- [x] `xfsm_packagekit_class_init` (EXCLUDED: reference inactive)
- [x] `xfsm_packagekit_init` (EXCLUDED: reference inactive)
- [x] `xfsm_packagekit_finalize` (EXCLUDED: reference inactive)
- [x] `xfsm_packagekit_get_bool_property` (EXCLUDED: reference inactive)
- [x] `xfsm_packagekit_trigger_update_action` (EXCLUDED: reference inactive)
- [x] `xfsm_packagekit_get` (EXCLUDED: reference inactive)
- [x] `xfsm_packagekit_has_update_prepared` (EXCLUDED: reference inactive)
- [x] `xfsm_packagekit_try_trigger_shutdown` (EXCLUDED: reference inactive)
- [x] `xfsm_packagekit_try_trigger_restart` (EXCLUDED: reference inactive)

### xfce4-session/xfsm-properties.c

xfsm-properties.ts and xfsm-key-file.ts; direct field mappings, typed value free and real guest child wait ownership transfer tested (with kernel wait provider). Legacy isolated launcher falls back to its process list before registration.

- [x] `compose` (DONE)
- [x] `strv_to_property` (DONE)
- [x] `str_to_property` (DONE)
- [x] `int_to_property` (DONE)
- [x] `xfsm_properties_new` (DONE)
- [x] `xfsm_properties_extract_foreach` (DONE)
- [x] `xfsm_properties_extract` (DONE)
- [x] `xfsm_properties_load` (DONE)
- [x] `xfsm_properties_store` (DONE)
- [x] `xfsm_properties_compare` (DONE)
- [x] `xfsm_properties_compare_id` (DONE)
- [x] `xfsm_properties_are_useful` (DONE)
- [x] `xfsm_properties_can_autorun` (DONE)
- [x] `xfsm_properties_get_string` (DONE)
- [x] `xfsm_properties_get_strv` (DONE)
- [x] `xfsm_properties_get_uchar` (DONE)
- [x] `xfsm_properties_get` (DONE)
- [x] `xfsm_properties_set_string` (DONE)
- [x] `xfsm_properties_set_strv` (DONE)
- [x] `xfsm_properties_set_uchar` (DONE)
- [x] `xfsm_properties_set` (DONE)
- [x] `xfsm_properties_set_from_smprop` (DONE)
- [x] `xfsm_properties_remove` (DONE)
- [x] `xfsm_properties_set_default_child_watch` (DONE)
- [x] `xfsm_properties_free` (DONE)

### xfce4-session/xfsm-shutdown-fallback.c

No host power or privileged fallback calls; guest capability equivalence to wasm not yet verified.

- [x] `get_string_sysctl` (EXCLUDED: compile-time)
- [x] `freebsd_supports_sleep_state` (EXCLUDED: compile-time)
- [x] `linux_supports_sleep_state` (EXCLUDED: compile-time)
- [x] `xfsm_shutdown_fallback_user_is_operator` (EXCLUDED: compile-time)
- [x] `xfsm_shutdown_fallback_bsd_check_auth` (EXCLUDED: compile-time)
- [x] `xfsm_shutdown_fallback_check_auth_polkit` (DONE)
- [x] `xfsm_shutdown_fallback_try_action` (DONE)
- [x] `xfsm_shutdown_fallback_can_suspend` (DONE)
- [x] `xfsm_shutdown_fallback_can_hibernate` (DONE)
- [x] `xfsm_shutdown_fallback_can_hybrid_sleep` (DONE)
- [x] `xfsm_shutdown_fallback_auth_shutdown` (DONE)
- [x] `xfsm_shutdown_fallback_auth_restart` (DONE)
- [x] `xfsm_shutdown_fallback_auth_suspend` (DONE)
- [x] `xfsm_shutdown_fallback_auth_hibernate` (DONE)
- [x] `xfsm_shutdown_fallback_auth_hybrid_sleep` (DONE)

### xfce4-session/xfsm-shutdown.c

xfsm-shutdown.ts, xfsm-shutdown-fallback.ts, session-runtime.ts: frozen guest fallback and kiosk/inhibitor policy, guest lock-before-sleep, explicit failed power request cleanup. Positive backends intentionally excluded by the oracle decision above.

- [x] `xfsm_shutdown_class_init` (DONE)
- [x] `xfsm_shutdown_init` (DONE)
- [x] `xfsm_shutdown_finalize` (DONE)
- [x] `xfsm_shutdown_kiosk_can_shutdown` (DONE)
- [x] `xfsm_shutdown_get` (DONE)
- [x] `xfsm_shutdown_try_restart` (DONE)
- [x] `xfsm_shutdown_try_shutdown` (DONE)
- [x] `try_systemd_sleep_method` (EXCLUDED: reference inactive)
- [x] `try_consolekit_sleep_method` (EXCLUDED: reference inactive)
- [x] `lock_screen` (DONE)
- [x] `xfsm_shutdown_try_suspend` (DONE)
- [x] `xfsm_shutdown_try_hibernate` (DONE)
- [x] `xfsm_shutdown_try_hybrid_sleep` (DONE)
- [x] `xfsm_shutdown_try_switch_user` (DONE)
- [x] `xfsm_shutdown_try_type` (DONE)
- [x] `xfsm_shutdown_can_restart` (DONE)
- [x] `xfsm_shutdown_can_shutdown` (DONE)
- [x] `xfsm_shutdown_can_suspend` (DONE)
- [x] `xfsm_shutdown_can_hibernate` (DONE)
- [x] `xfsm_shutdown_can_hybrid_sleep` (DONE)
- [x] `xfsm_shutdown_can_switch_user` (DONE)
- [x] `xfsm_shutdown_can_save_session` (DONE)
- [x] `xfsm_shutdown_can_logout` (DONE)
- [x] `xfsm_shutdown_has_update_prepared` (DONE)

### xfce4-session/xfsm-startup.c

xfsm-startup.ts and xfsm-startup-agents.ts: saved priority restart, failure ownership transfer, PATH discovery and warning ordering, KDE/GNOME order, filtered AT autostart before session clients. The frozen native/session/rootfs.json manifest contains no ssh-agent, gpg-agent, gpgconf, gnome-keyring-daemon or at-spi provider. Agent capture, PID parsing and shutdown branches and the positive GTK_MODULES export are reference-inactive. No X11 AT_SPI_IOR path is compiled. These exclusions are oracle-scoped, not support for arbitrary installed guest agents.

- [x] `xfsm_gpg_agent_pid` (EXCLUDED: reference-inactive)
- [x] `xfsm_ssh_agent_pid` (EXCLUDED: reference-inactive)
- [x] `xfsm_startup_init_agent` (EXCLUDED: reference-inactive)
- [x] `xfsm_gpg_agent_shutdown` (EXCLUDED: reference-inactive)
- [x] `xfsm_startup_init` (DONE)
- [x] `xfsm_startup_shutdown` (EXCLUDED: reference-inactive)
- [x] `xfsm_startup_autostart` (DONE)
- [x] `xfsm_startup_foreign` (DONE)
- [x] `xfsm_startup_at_set_gtk_modules` (EXCLUDED: reference-inactive)
- [x] `xfsm_startup_at_spi_ior_set` (EXCLUDED: compile-time)
- [x] `xfsm_startup_at` (DONE)
- [x] `xfsm_startup_begin` (DONE)
- [x] `xfsm_startup_start_properties` (DONE)
- [x] `xfsm_startup_session_continue` (DONE)
- [x] `xfsm_startup_session_next_prio_group` (DONE)
- [x] `xfsm_startup_data_free` (DONE)
- [x] `xfsm_startup_child_watch` (DONE)
- [x] `xfsm_startup_timeout` (DONE)
- [x] `xfsm_startup_handle_failed_startup` (DONE)

### xfce4-session-logout/main.c

xfce4-session-logout.ts and session-cli-adapter.ts; all help variants tested, actual D-Bus logout -lf tested; process-owned CLI error view waits for response/WM close with injected shared host. Production descriptor routing and full wasm error/version/exit pixel comparisons pending.

- [x] `xfce_session_logout_notify_error` (DONE)
- [x] `main` (DONE)

### iceauth/iceauth.c

iceauth.ts; 1.0.11 Node wasm and native C differential; per-process production wiring pending.

- [x] `usage` (DONE)
- [x] `main` (DONE)

### iceauth/process.c

iceauth.ts; duplicate linked-list memory corruption intentionally not reproduced; deterministic multi-file head linkage verified against C (six input records produce a,c,e,f), signal and finalization paths translated, 1024-byte temp-name limit and -n recovery diagnostics tested; guest pipe binary reference passed. Guest atomic manager authority writes remain separate. C hard links are absent in the guest and the rename fallback is used.

- [x] `binaryEqual` (DONE)
- [x] `prefix` (DONE)
- [x] `badcommandline` (DONE)
- [x] `skip_space` (DONE)
- [x] `skip_nonspace` (DONE)
- [x] `reallocarray` (DONE)
- [x] `split_into_words` (DONE)
- [x] `open_file` (DONE)
- [x] `read_auth_entries` (DONE)
- [x] `cvthexkey` (DONE)
- [x] `dispatch_command` (DONE)
- [x] `die` (DONE)
- [x] `catchsig` (DONE)
- [x] `register_signals` (DONE)
- [x] `auth_initialize` (DONE)
- [x] `write_auth_file` (DONE)
- [x] `auth_finalize` (DONE)
- [x] `process_command` (DONE)
- [x] `fprintfhex` (DONE)
- [x] `dump_entry` (DONE)
- [x] `extract_entry` (DONE)
- [x] `match_auth` (DONE)
- [x] `merge_entries` (DONE)
- [x] `search_and_do` (DONE)
- [x] `remove_entry` (DONE)
- [x] `print_help` (DONE)
- [x] `do_help` (DONE)
- [x] `do_questionmark` (DONE)
- [x] `do_list` (DONE)
- [x] `do_merge` (DONE)
- [x] `do_extract` (DONE)
- [x] `do_add` (DONE)
- [x] `do_remove` (DONE)
- [x] `do_info` (DONE)
- [x] `do_exit` (DONE)
- [x] `do_quit` (DONE)
- [x] `do_source` (DONE)

### libICE/src/authutil.c

iceauth-file.ts, iceauth-lock.ts, iceauth-guest.ts; actual KernelFs exclusive MKNOD and 0600 tests.

- [x] `IceAuthFileName` (DONE)
- [x] `IceLockAuthFile` (DONE)
- [x] `IceUnlockAuthFile` (DONE)
- [x] `IceReadAuthFileEntry` (DONE)
- [x] `IceFreeAuthFileEntry` (DONE)
- [x] `IceWriteAuthFileEntry` (DONE)
- [x] `IceGetAuthFileEntry` (DONE)
- [x] `read_short` (DONE)
- [x] `read_string` (DONE)
- [x] `read_counted_string` (DONE)
- [x] `write_short` (DONE)
- [x] `write_string` (DONE)
- [x] `write_counted_string` (DONE)


### Shared-owner acceptance gates (2026-11-26)

The root capture and PNG providers landed in 581a63f8, 39061d90 and
766178bf; main and verbose passed on 45c7398d. The remaining three
logout functions passed the live functional gate with WM provider
bdcfe79e (requires fa82d4a9). No untranslated functions remain in this
inventory. The shared GtkDialog geometry fix 259f6300 is in the base.
The remaining RGBA mismatch is shared renderer paint and text metrics;
vgtk-render and vgtk-text-stack own those paths. No application-level
paint, font, sizing or focus workaround is applied.

### 2026-11-26 16:05Z protected live matrix

Private composition: kernel 28d1ae34, vgtk f0986494 (including
47aa31e6, 39061d90, 766178bf), session da0cdad7, sessionActions fe0cda1f,
block 84281da and bus c0fb3ed. Three-way composition preserved kernel
CLI PID, PTY and window-picking RPC. Existing staged www and text
rasterizer used; protected build and leak gate passed. Actual native
manager PID 3 reports VibeosRuntime: js in guest procfs, no wasm manager.
All four cells have equal actual viewport sizes (1280x800 at 1x,
2560x1600 at 2x). Fresh frozen ref-aefc3ef, unmasked actual RGBA crops:

| Cell | Reference | Candidate | Differing RGBA pixels |
| --- | --- | --- | --- |
| Chromium 1x | 346x187 | 348x180 | 22285 |
| Chromium 2x | 692x374 | 696x360 | 84891 |
| Firefox 1x | 346x187 | 348x180 | 20876 |
| Firefox 2x | 692x374 | 696x360 | 80953 |

No cell exact. No unexpected error label or mounted error box in any
candidate. Primary buttons now match 102x93 and spacing 6 logical px.
Remaining shared allocation: native primary row starts x15/y45 versus
GTK x14/y46; native Cancel x257/y150 88x27 versus GTK x258/y151 86x34.
The extra CSS border contribution gives +2 width and action-area button
requisition gives -7 height; shared widget owner notified. Do not
compensate with app CSS or font overrides. TS Pango work remains shared.

Trusted Chromium 1x Escape creates no thumbnail on either build.
Trusted confirmed logout creates the same guest cache file, exactly 255
bytes and SHA256 59046badb8fbef6808ca1dc9160d776f30e8dc9917571f69e4656752f1c4b861
on both builds. Capture and save are DONE. Grab/daemon process lifecycle
remain blocked on shared owners.

Evidence: .parity/session-evidence/root-matrix-2026-11-26/
contains all viewport and window PNGs, exact diffs, process/rect JSON,
raw thumbnail files, both build logs, manifest input hashes and the
private composition patch. Private build removed after the run.

### 2026-11-26 16:14Z allocation diagnostic

The private protected candidate was rebuilt from the saved composition;
all seven staged input hashes matched, protected build passed, and the
real Chromium 1x comparison repeated 22285 differing pixels. The DOM
tree was captured from the actual session dialog after stable allocation.
The earlier host GTK 3.24 allocation trace is a separate corroborating
oracle, not a frozen WASM widget tree.

| Child | Host GTK x/y/w/h | Actual candidate x/y/w/h |
| --- | --- | --- |
| Dialog | 0/0/346/187 | 0/0/348/180 |
| Main box (including 12px border/padding) | 2/2/342/149 | 3/3/342/147 |
| Title | 14/14/318/19 | 15/15/318/17 |
| Separator | 14/39/318/1 | 15/38/318/1 |
| Primary row | 14/46/318/93 | 15/45/318/93 |
| Log Out | 14/46/102/93 | 15/45/102/93 |
| Restart | 122/46/102/93 | 123/45/102/93 |
| Shut Down | 230/46/102/93 | 231/45/102/93 |
| Action area | 2/151/342/34 | 3/150/342/27 |
| Cancel | 258/151/86/34 | 257/150/88/27 |

The candidate adds its 1px CSS dialog border on both sides to the
2px content area padding (horizontal +2). Title line allocation is
17 rather than 19 (-2 vertical), which cancels the extra 2 vertical
border pixels. The action area is 7px short because
GtkButtonBox.requisition in src/vgtk/widgets/buttonBox.ts writes
inline min-height:27px with border-box sizing. The action button's
4px vertical padding and 1px borders are otherwise correct, but the
GTK CSS content minimum of 24px plus those insets is 34px.
Candidate min-width is 88px versus the host GTK allocation of 86px.
The primary buttons and both row spacings (6px primary, 4px action)
are correct. Shared vgtk and text metric owners have the findings.

The private frozen reference reproduced 346x187 on all diagnostic
attempts. The instrumented module instantiated successfully and the
final retry inserted a valid read-only probe at GTK map/allocation
boundaries, but no frozen widget tree was emitted. The hook returned
only an instance/memory acknowledgement. No additional retry was
authorized. Thus the detailed reference-side table above uses the
prior host GTK trace, not the frozen binary. The candidate tree, hook
acknowledgement, diagnostic scripts and both screenshots are under
.parity/session-evidence/root-matrix-2026-11-26/allocation-diagnostic/.
Both private copies were deleted: 1288699904 bytes of allocated tree
size (1251746551 apparent bytes); no change to the original reference.

### 2026-11-26 16:40Z daemon integration

Owner commit 72b002a7; protected private build on native-integration-base b755887c. 126 unit tests and strict TypeScript passed. Real Chromium reference and native CLI captures, build log and boot lifecycle are in .parity/session-evidence/main-daemon/. The boot verbose environment was enabled only in private staged runtime for diagnosis; no production environment override committed. PID 3 accepted SIGPIPE ignore and exited 0 after actual xfce4-session-logout CLI. Same-iframe boot diagnostic write succeeded (21 bytes), parent-realm write returned -28; native verbose log exists but stdout announcement was absent. The owner forwarded both cross-realm and direct-console isatty defects to native-port-plan-2. No fresh logout RGBA matrix claimed.

### 2026-11-26 17:04Z daemon integration after realm fix

Private composition: 45c7398d + session owner 627c39ae, including
656816d9 (realm-safe boot stdout) and ad53b7e9 (page action CLI
routing). Protected build and 126/126 owner unit tests passed; strict
TypeScript passed. The new main-browser.mjs runs real kernel
invocations on the frozen production reference and protected candidate.
The diagnostic-only XFSM_VERBOSE boot environment was set in private
staging, never committed as a production default.

| Cell | Verbose stdout once | SIGPIPE survived | Logout CLI / daemon exit | Exact CLI stdout + status |
| --- | --- | --- | --- | --- |
| C1 | yes | yes | 0 / 0 | 8/8 |
| C2 | yes | yes | 0 / 0 | 8/8 |
| F1 | yes | yes | 0 / 0 | 8/8 |
| F2 | yes | yes | 0 / 0 | 8/8 |

The native daemon is the actual registered JS PID 3 in all four cells.
The reference was started as the actual C/WASM daemon PID 16, with
XFSM_VERBOSE=1. Both produced the exact announcement once through
their real process streams, and the native PID survived SIGPIPE and
exited successfully after the real logout CLI. The 32 comparisons are
stdout and exit status, not stderr byte equality: GLib timestamps/PIDs
are dynamic, native top-level direct stdout/stderr uses the actual
non-TTY descriptor (coordinator-approved), and WASM-only GModule
assertions are deliberately not fabricated. Initial Firefox harness
failures were missing shared focus helper and a headed focus assertion;
this CLI-only probe requires no trusted keyboard/pointer input, so uses
BiDi activation and viewport without that separate RGBA gate's focus
assertion. Both reruns passed. Evidence: .parity/session-evidence/main-daemon-45c7398d/.
No new exact RGBA matrix is claimed; the three logout keyboard-grab
functions still await xfwm-parity's provider.

### 2026-11-26 17:19Z final functional logout gate

Private composition: 45c7398d + fa82d4a9 + bdcfe79e + session
294c0069/05492564. The placement commit's type conflict was resolved
by retaining the base's newer setAppId identity parameter and adding
clientPosition; root PORT_STATUS merge conflicts were resolved in
favor of the base documentation. No shared code was edited on the
owner branch. Protected build and strict TS passed; 129/129 owner
unit tests passed.

| Cell | Physical bounds x/y/w/h (both) | Real grab lifecycle | Exact thumbnail | Differing RGBA pixels |
| --- | --- | --- | --- | --- |
| C1 | 467/306/346/187 | pass | 255/255 bytes | 14645 |
| C2 | 934/612/692/374 | pass | 255/255 bytes | 56794 |
| F1 | 467/306/346/187 | pass | 255/255 bytes | 8830 |
| F2 | 934/612/692/374 | pass | 255/255 bytes | 34310 |

Geometry 4/4 exact, RGBA 0/4 exact. The actual WM picker rejected
competing grabs, focus remained on the popup button after attempting
desktop focus, the hidden probe was unmounted, duplicate logout
requests did not make a second dialog, trusted Escape canceled and
released the token (picker could mount), and trusted click on reopened
Log Out saved the frozen 255-byte thumbnail on all four cells. No
grab failure warnings. All captures assert physical viewport dimensions.
The native daemon's exit 0 after confirmation was recorded in C1/C2/F1;
F2 evidence ends at thumbnail save (daemon fast-logout exit was already
verified in the previous four-cell daemon gate). Accessibility and
41-attempt contention plus canceled in-flight acquisition are covered
by owner unit tests, not claimed as separate live reference modes.

Initial Chromium harness lacked an explicit browser focus activation:
both initial grabs excluded the picker but programmatic desktop focus
escaped in the inactive document. Page.bringToFront and real
document.hasFocus assertion fixed the harness; initial raw counts
14026/54271 are preserved, not the focused final counts. Recaptured
both frozen Chromium references with the same activation: the window
RGBA was identical to the initial frozen captures (0 differences).
No paint normalization or relocation; compare uses the same absolute
physical-pixel rectangle. Final region counts show primary/action
button paint and smaller title, separator and other residuals.
Evidence .parity/session-evidence/logout-grab-45c7398d/ includes all
viewport PNGs, window PNGs, exact diffs, initial Chromium evidence,
focused frozen recaptures, region-diagnostic.json, logs and thumbnails.

All 405 inventory entries accounted for: 359 translated and 46
coordinator-approved exclusions. No unimplemented owner function;
exact visual parity is still blocked on shared paint/text paths.
