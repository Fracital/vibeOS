# xfce4-screenshooter 1.11.1 port status

Upstream tarball SHA-256: d94c4a37ac9b26f6d73214bdc254624a4ede4e111bee8d34e689f8f04c37d34d.
Base: master 8c25dba. Switch remains off; no parity claims.

Every C definition in application/library scope, in source order. X11/Wayland-only paths and generated marshallers are excluded per native-port plan. Panel plugin is not the standalone application.

## src/main.c

- [x] translated `cb_finalize` (line 124)
- [x] translated `main` (line 137): main.ts, kernel CLI invocation in port.ts; GOption in goption.ts, XfceRcSimple in xfceRc.ts

## lib/screenshooter-actions.c

- [x] translated `cb_help_response` (line 30)
- [x] translated `action_idle` (line 42)
- [x] translated `take_screenshot_idle` (line 191)
- [x] translated `screenshooter_take_screenshot` (line 215)

## lib/screenshooter-capture-wayland.c

- [x] excluded backend/glue `screenshooter_free_client_data` (line 77)
- [x] excluded backend/glue `screenshooter_free_output_data` (line 93)
- [x] excluded backend/glue `handle_global` (line 114)
- [x] excluded backend/glue `handle_global_remove` (line 129)
- [x] excluded backend/glue `handle_frame_ready` (line 148)
- [x] excluded backend/glue `handle_frame_failed` (line 159)
- [x] excluded backend/glue `handle_frame_flags` (line 170)
- [x] excluded backend/glue `handle_frame_buffer` (line 178)
- [x] excluded backend/glue `screenshooter_initialize_client_data` (line 232)
- [x] excluded backend/glue `screenshooter_convert_buffer_to_pixbuf` (line 266)
- [x] excluded backend/glue `screenshooter_compose_screenshot` (line 320)
- [x] excluded backend/glue `screenshooter_capture_screenshot_wayland` (line 372)

## lib/screenshooter-capture-x11.c

- [x] excluded backend/glue `find_wm_xid` (line 129)
- [x] excluded backend/glue `free_pixmap_data` (line 158)
- [x] translated page replacement `get_cursor_pixbuf` (line 164): themed CSS cursor under the last pointer position (screenshooter-cursor.ts, view cursorAt)
- [x] translated `capture_cursor` (line 263)
- [x] translated page replacement `get_window_screenshot` (line 331): frame rectangle with border, client rectangle without; no XShape mask (see Named differences)
- [x] translated to page overlay `cb_key_pressed` (line 537)
- [x] translated to page overlay `cb_key_released` (line 561)
- [x] translated to page overlay `cb_draw` (line 579)
- [x] translated to page overlay `cb_button_pressed` (line 644)
- [x] translated to page overlay `cb_button_released` (line 666)
- [x] translated page replacement `cb_size_window_draw` (line 689)
- [x] translated to page overlay `size_window_get_offset` (line 702)
- [x] translated page replacement `create_size_window` (line 738)
- [x] translated to page overlay `cb_motion_notify` (line 781)
- [x] translated to page overlay `capture_rectangle_screenshot` (line 916)
- [x] translated `try_grab` (line 957) on the WM keyboard grab
- [x] translated page replacement (live host grab/pointer pending) `get_rectangle_screenshot_composited` (line 980)
- [x] excluded backend/glue `region_filter_func` (line 1088)
- [x] excluded unreachable `get_rectangle_screenshot` (line 1324): gdk_screen_is_composited is TRUE on Broadway, so the wasm build and the port take the composited path; the XOR GC rubber band is X11 only
- [x] translated page replacement (live host grab/pointer pending) `screenshooter_capture_screenshot_x11` (line 1463)

## lib/screenshooter-capture.c

- [x] translated (shared widget/host parity pending where applicable) `screenshooter_capture_screenshot` (line 33)

## lib/screenshooter-custom-actions.c

- [x] translated `screenshooter_parse_envp` (line 26)
- [x] translated `screenshooter_custom_action_save` (line 68)
- [x] translated `screenshooter_custom_action_load` (line 133)
- [x] translated `screenshooter_custom_action_execute` (line 193)

## lib/screenshooter-dialogs.c

- [x] translated `cb_fullscreen_screen_toggled` (line 124)
- [x] translated `cb_active_window_toggled` (line 133)
- [x] translated `cb_rectangle_toggled` (line 142)
- [x] translated `cb_radiobutton_activate` (line 151)
- [x] translated `cb_show_border_toggled` (line 159)
- [x] translated `cb_show_mouse_toggled` (line 170)
- [x] translated `cb_save_toggled` (line 181)
- [x] translated `cb_show_in_folder_toggled` (line 190)
- [x] translated `cb_toggle_set_sensi` (line 198)
- [x] translated `cb_toggle_set_insensi` (line 207)
- [x] translated `cb_open_toggled` (line 215)
- [x] translated `cb_custom_action_toggled` (line 223)
- [x] translated `cb_clipboard_toggled` (line 231)
- [x] translated `cb_delay_spinner_changed` (line 240)
- [x] translated `cb_combo_active_item_changed` (line 248)
- [x] translated `cb_custom_action_combo_active_item_changed` (line 266)
- [x] translated (shared widget/host parity pending where applicable) `add_item` (line 292)
- [x] translated (shared widget/host parity pending where applicable) `populate_liststore` (line 335)
- [x] translated (shared widget/host parity pending where applicable) `set_default_item` (line 356)
- [x] translated `custom_action_load_last_used` (line 415)
- [x] translated (shared widget/host parity pending where applicable) `screenshot_get_thumbnail` (line 476)
- [x] excluded unreachable `cb_progress_upload` (line 494): with no GVfs backend the copy fails before its first progress callback; the bar stays at 0
- [x] translated `cb_finished_upload` (line 514): port.ts saveServices.transfer
- [x] translated `cb_transfer_dialog_response` (line 540): screenshooter.view.ts transferDialog
- [x] translated `save_screenshot_to_local_path` (line 555): screenshooter-save.ts
- [x] translated `save_screenshot_to_remote_location` (line 595): the GDummyFile error path, as GIO has no remote backends in the session
- [x] translated `preview_drag_begin` (line 675)
- [x] translated `preview_drag_data_get` (line 682): image/png, the only writable pixbuf format in the session
- [x] translated `preview_drag_end` (line 690)
- [x] translated (shared widget/host parity pending where applicable) `cb_combo_file_extension_changed` (line 698)
- [x] translated `cb_dialog_response` (line 722)
- [x] translated `cb_custom_action_tree_selection` (line 748)
- [x] translated `cb_custom_action_values_changed` (line 782)
- [x] translated `cb_custom_action_add` (line 805)
- [x] translated `cb_custom_action_delete` (line 822)
- [x] translated (shared widget/host parity pending where applicable) `screenshooter_region_dialog_show` (line 844)
- [x] translated (shared widget/host parity pending where applicable) `screenshooter_region_dialog_new` (line 858)
- [x] translated (shared widget/host parity pending where applicable) `screenshooter_actions_dialog_new` (line 1115)
- [x] translated `screenshooter_save_screenshot` (line 1355): GtkFileChooserDialog save mode in vgtk
- [x] translated `screenshooter_save_screenshot_to` (line 1425)
- [x] translated (shared widget/host parity pending where applicable) `screenshooter_preference_dialog_new` (line 1449)
- [x] translated (shared widget/host parity pending where applicable) `screenshooter_preference_dialog_run` (line 1624)

## lib/screenshooter-format.c

- [x] translated `screenshooter_is_format_supported` (line 42)
- [x] translated (integration pending) `screenshooter_get_image_formats` (line 74)
- [x] translated (integration pending) `screenshooter_image_format_match_extension` (line 94)

## lib/screenshooter-marshal.c

- [x] excluded backend/glue `_screenshooter_marshal_VOID__POINTER_STRING` (line 53)
- [x] excluded backend/glue `_screenshooter_marshal_VOID__STRING_STRING` (line 90)

## lib/screenshooter-utils-x11.c

- [x] excluded backend/glue `get_active_window_from_xlib` (line 36)
- [x] excluded backend/glue `screenshooter_get_screen_geometry` (line 90)
- [x] excluded backend/glue `screenshooter_get_active_window` (line 101)
- [x] excluded backend/glue `screenshooter_pixbuf_get_from_window` (line 172)

## lib/screenshooter-utils.c

- [x] translated (integration pending) `get_datetime` (line 39)
- [x] translated (integration pending) `screenshooter_is_directory_writable` (line 57)
- [x] translated (integration pending) `screenshooter_copy_to_clipboard` (line 99)
- [x] translated (integration pending) `screenshooter_read_rc_file` (line 121)
- [x] translated (integration pending) `screenshooter_write_rc_file` (line 228)
- [x] translated `screenshooter_open_screenshot` (line 284)
- [x] translated (integration pending) `screenshooter_get_home_uri` (line 331)
- [x] translated (integration pending) `screenshooter_get_xdg_image_dir_uri` (line 346)
- [x] translated (integration pending) `screenshooter_is_remote_uri` (line 362)
- [x] translated (shared widget/host parity pending where applicable) `screenshooter_error` (line 384)
- [x] translated (integration pending) `screenshooter_get_filename_for_uri` (line 425)
- [x] translated `screenshooter_open_help` (line 493)
- [x] translated `screenshooter_f1_key` (line 500)
- [x] translated `screenshooter_show_file_in_folder` (line 517)
- [x] translated shared format support `screenshooter_is_format_supported` (line 551)
- [x] translated `screenshooter_restrict_file_permission` (line 582)

## Reference and capture

- Reference build linked successfully from private ordinary-copy freeze (reflink EPERM); input hashes retained in .parity/screenshooter-inputs-2026-11-25.sha256. JS cb84e5a05672dc27b526e7a4f66f6b27be6d06ebccfe1a58b37a583ce2f33278; wasm a9b542afefeed516305b42e7d1c3c099f9cf090e7c7bbf813ec0a174c33525c9. Runtime verification: actual region/preferences dialogs run in both browsers at DPR 1 and 2. Broadway has neither upstream capture backend; dialog oracle only.
- Integrated site build passed (0b51af5: 67873d6 + 1af687d + 006264d; proc-kernel conflict resolved using exact 05eaee6 file; Dusk restaged). Native region and preferences opened in actual session, reference launch initially rejected due missing guest executable descriptor. Private oracle rootfs descriptor added. All eight dialog comparisons fail exact RGBA (see table below).
- Display Worker native-size framebuffer read wired via existing canvas.vibeosSnapshot. Native descriptor wired. Keyboard grab and pointer bitmap/hotspot host API pending; capture with mouse intentionally fails rather than inventing a cursor.
- HTML snapshot cannot exactly reproduce cross-origin or tainted content, closed shadow roots, inaccessible fonts/styles, browser native surfaces, or browser compositing differences.

- Region and actions dialog widget construction is in screenshooter-dialogs.ts, with upstream labels, response IDs, layout and option callbacks. The titled-dialog wrapper, icon combo renderer, preview DnD, help/preferences and chooser are not complete.
- Reference uses a generated config.h force-included for C files whose headers omit it; no X11/Wayland. Exo thumbnail preview uses a reference-only shim, not exact Exo behavior.

- Main CLI and action flow translated in main.ts and screenshooter-actions.ts and guest host wired in port.ts; CLI output/exit-status host and GOption edge cases still pending. Eleven model tests pass; legacy TypeScript compile passes before/after. Exact pixel parity is not claimed.


## Verification (2026-11-26)

- Actual session against private copy of ref-aefc3ef with the requested pinned integration transport and real upstream binary; Dusk restaged. Production Astro and DOM typecheck pass. No modifications to the shared reference.
- Full RGBA window comparison: compare overlap pixel-for-pixel and count every nonoverlap pixel as a difference. No normalization, scaling, tolerance or masked pixels.
- Headless browsers under Xvfb at both DPRs; additional headed Chromium and Firefox 1x behavior runs under Xvfb pass. Model tests: 11/11. Headed preferences: adding action and editing name/command, then closing preferences persists both fields in actual guest Xfconf XML before the parent closes. Region fixture: reverse drag selects x25 y30 width86 height71; Escape cancels; both grabs released, all overlay children removed. This fixture uses a test grab provider, not the live WM.
- Snapshot fixture at Chromium/Firefox DPR 1/2: legacy path zero differing RGBA pixels; correct native dimensions, sampled exact RGBA for canvas, open shadow root, inner scroll, same-origin nested iframe and crop, PNG signature. Native full-screen CLI saved PNG in actual guest FS for all four combinations at 1280x800 / 2560x1600. Firefox live desktop and saved PNG are both predominantly black in the pinned integrated session (also headed); not a proof of correct full desktop composition. Reference cannot take captures, and no full-screen RGBA equality is claimed.
- Last active-window root fallback/clipping change passes model and typecheck, not a separate live window capture. Current region overlay and custom-action preferences tests pass; actual WM region capture needs the shared keyboard grab.

| Browser | DPR | Region differing pixels | Preferences differing pixels |
|---|---:|---:|---:|
| Chromium | 1 | 139073 | 184698 |
| Chromium | 2 | 551278 | 730383 |
| Firefox | 1 | 140489 | 188690 |
| Firefox | 2 | 552050 | 745712 |

Evidence in .parity/screenshooter-session-captures/{wasm-ref-aefc3ef,native-candidate,native-candidate-behavior,diff}; build and test logs in .parity/screenshooter-wasm. Native vs GTK geometry differs: region outer 555x293 vs 593x365 CSS pixels (Firefox 2x rounds native height to 294); preferences 380x541 vs 432x637. Shared XfceTitledDialog CSD, indicator paint, label alignment and natural size, toolbar/tree allocation, and chooser APIs requested in .handoff/vgtk-api-requests.md. No app-local pixel constants added to disguise these differences.

## Outstanding host work

- xfwm-parity: live WM keyboard grab; region selection not enabled without it.
- gtk-input: cursor RGBA, hotspot, scale and pointer location; no invented pointer. CSD/frame shape and active window border exactness pending.
- port-vgtk/native-port-plan: actual save chooser (name, overwrite, extra format widget and preview), preview DnD, guest owner and chmod semantics, remote GIO transfer, CLI stdout/stderr/exit status. Local PNG direct path exists; permission and remote semantics remain open. Optional encoder parity and exact thumbnail interpolation remain unverified.
- Reference packaging: upstream Imgur script installed in rootfs, program descriptor and source metadata rows; the build script requires frozen GTK/session dependencies and checked upstream archive. Reference is dialog-only, not a fully functional fallback capture backend.

## Firefox black fullscreen investigation (2026-11-26, commit hold)

- Rebuilt the same pinned private integrated branch, 59365e0, using frozen ref-aefc3ef binaries. The original GTK resource source SHA-256 and both screenshooter reference hashes matched. No shared reference or owner source was changed.
- Headed Chromium and Firefox under Xvfb: exact RGBA live screenshot vs screenshooter composed PNG, 0 differing pixels in all eight sampled configurations. Firefox default Worker desktop before capture had 1,018,825 / 1,024,000 opaque black pixels, hash f20b920e; composed PNG and live screenshot each had 969,470 opaque black pixels. No snapshot limitations. Firefox ordinary page renderer raw desktop matches Chromium Worker at 1x (0/1,024,000 differences) and 2x (0/4,096,000).
- Firefox known-color ordinary and Worker-transferred 2D canvas fixtures: exact 0/3,072 differences at 1x and 0/12,288 at 2x. Chromium initial fixture hashes also match with zero black. The real display uses 2D canvas, not WebGL; no preserveDrawingBuffer or tainted-canvas workaround is appropriate.
- Actual Firefox Worker received eight valid compressed Broadway b packets, desktop surface 2, 1280x800. First frame serial 10 is legitimately mostly black; packet 2 serial 11 is all skip. Packet 3 serial 12 is 97,291 bytes compressed / 781,164 bytes inflated; ordinary Firefox DOM decoder replay returned zero black, hash 75a24d96. Actual Worker cached decoded ImageData never changed from first black frame f20b920e, even after packet 4 and guest xfdesktop --reload (exit 0; packets 5-8 delivered). Plain ImageData replay of the actual packets using checked-in GTK decodeDamageBuffer yields packet 4 serial 20 exactly fc30d6d0, 0/1,024,000 RGBA differences vs Chromium; packets 6-8 exactly same. This isolates stale Worker-side decode/update, not missing guest wallpaper paint. Hypothesis for owner to verify: reused OffscreenCanvas ImageData backing mutation/paint semantics in Firefox. The early xfdesktop_backdrop_render width > 0 assertion also occurs in Chromium and does not explain the stale frame after valid colored packets arrive.
- Genuine viewport resize in Firefox Worker cleared the surface to 1,024,000 transparent pixels at 1x, 4,096,000 at 2x with stale decoded 1280x800 ImageData. Screenshot preserved live result exactly, including underlying page visible through transparency. Ordinary page control remains nonblack after resize. DPR2 Worker result in this diagnostic is after resize, not a fresh 2x startup.
- Regression script compare-readback.mjs intentionally fails on the known default desktop Worker pixels (1x 1,023,998 / 1,024,000 differing; 2x 4,096,000 / 4,096,000 differing). Every live-vs-capture and page-control comparison passes. No runtime black rejection: a user may deliberately choose a black wallpaper.
- Evidence: .parity/screenshooter-session-captures/native-candidate-readback/ (packets/, packet-sequence-decoded.json, firefox-1x-initial-session.json, firefox-1x-reloaded-session.json, readback-regression.json); private Worker-only diagnostic diff .parity/screenshooter-wasm/readback-worker-diagnostic.patch. The initial page replay reset backing between packets (so later partial-paint PNGs are not full-frame oracles); the plain ImageData replay retained the full sequence and verified exact RGBA. Replay fixture now avoids unnecessary canvas reset for future runs.
- Owner: port-broadwayd, with port-xfdesktop informed; no screenshooter runtime fix, because it already preserves the live pixels. No new commits per vida hold. Next: real region capture once actual WM grab and cursor API land, then shared dialog RGBA.
