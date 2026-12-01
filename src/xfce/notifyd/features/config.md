# xfce4-notifyd-config feature table

Upstream: xfce4-notifyd 9031cd9 (0.9.7) in
/home/dev/src/xfce-demo/upstream/xfce4-notifyd, as built for the wasm session by
wasm/xfce/notifyd-wasm/build-notifyd-wasm.sh (`-Dsound=disabled`, Broadway,
wasm/xfce/patches/xfce4-notifyd-9031cd94-broadway.patch). libxfce4ui 4.21.9,
libnotify 0.8.9 and GTK 3 (built with G_ENABLE_DEBUG) are the wasm build's
libraries.

Upstream file names below: `main.c`, `viewer.c` (xfce-notify-log-viewer.c),
`glade` (xfce4-notifyd-config.glade) and `app.glade`
(xfce4-notifyd-config-known-app.glade) are in xfce4-notifyd-config/;
`common.c`, `common.h`, `util.c` (xfce-notify-log-util.c) and `log-dbus.xml` are
in common/; `dialogs.c` is libxfce4ui/xfce-dialogs.c; `libnotify.c` is
libnotify/notification.c. JS file names are relative to src/xfce/notifyd/:
`view` is config/config.view.ts, `worker` is config/config.worker.ts, `model`,
`history`, `help`, `cli`, `assets` and `timestamp` are config/*.ts, `port` is
notifyd-config/port.ts.

Checked on 2026-11-27 by reading both sides. Tests named below are in
config/*.test.mjs (node --test). The view itself is covered only by
tests/config-browser.html, which this pass updated but did not run (no browser
runs for this agent).

## Process, command line and window

| Feature | Upstream (file:line) | JS port (file:line) | Status | Notes |
| --- | --- | --- | --- | --- |
| Program replaced, opt-in, per launch, owns no bus name | main.c:1178 | port:6-12 | equivalent | `native-notifyd-config=1` or `native-all=1`; registry.test.cjs 4/4 after this pass. |
| Window title "Notifications", icon org.xfce.notification, 550x600 default, center-on-parent | glade:44-51 | port:16-19 | equivalent | Coordinator differential 2026-11-27: native client is 730x600 like wasm. |
| `-V`/`--version` prints version block and exits 0 | main.c:1209-1219 | cli:48-57, 82-129 | fixed | Text verified against the build: `xfce4-notifyd-config 0.9.7-UNKNOWN` (.parity/notifyd-wasm/build/xfce-revision.h), PACKAGE_BUGREPORT from build.ninja. Test: cli.test.mjs "command line follows gtk_init_with_args". Wired as the notifyd-config cli descriptor; registry.test.cjs routes --version and a bad option to cli. |
| `-h`/`--help`/`-?`, `--help-all`, `--help-gtk` GOption output | GLib goption.c via main.c:1197 | cli:20-46 | fixed | Built from GLib 2.86 print rules and the GTK 3 gdk_args/gtk_args (gtk3 gdk/gdk.c:226, gtk/gtkmain.c:460, debug entries included). Not compared with a real wasm run. Same wiring gap as `--version`. Wired as the notifyd-config cli descriptor; registry.test.cjs routes --version and a bad option to cli. |
| Parse errors: "xfce4-notifyd-config: Unknown option X." plus "Type '... --help' for usage.", exit 1; missing argument; integer parse and range errors | main.c:1197-1207 | cli:59-75, 82-129 | fixed | Messages follow GLib (curly quotes, doubled final period on the range error). Same wiring gap. Wired as the notifyd-config cli descriptor; registry.test.cjs routes --version and a bad option to cli. |
| `-s`/`--socket-id` (settings manager GtkPlug) | main.c:1273-1291, Broadway patch | cli:98-104 | n/a | The wasm patch compiles the GtkPlug path only with GDK_WINDOWING_X11; the option is parsed and ignored. The JS dialog ignores argv, which matches. |
| No display: g_error "Unable to open display." | main.c:1203-1204 | none | n/a | vibeOS always has the page display for a GUI launch. |
| xfconf_init failure: "Settings daemon is unavailable" dialog, exit 1 | main.c:1221-1230 | worker:16-20 | gap | A failing guest xfconf rejects createConfigWorker and the registry reports a start error; no message dialog. Needs a host path to show a dialog for a failed start (shared). |
| notify_init failure only warns | main.c:1232-1234 | n/a | n/a | No libnotify initialisation step in JS. |
| Settings migration (`/log-max-size-enabled`, `/primary-monitor`, uint enum values) | common.c:207-262, main.c:1246 | worker:18 (xfce-notify-common.ts migrateSettings) | equivalent | Owned by the common file. |
| Setup writes back defaults: combo with NULL active id (display fields, show on, date format) gets the enum nick; empty custom date entry gets `%a %H:%M:%S`; spin/scale clamp out-of-range values and the binding stores them | main.c:998-1002, 1021-1025, 1057-1066, 1099-1110 | model:66-91, worker:20 | fixed | Coordinator differential: wasm left `/date-time-custom-format = "%a %H:%M:%S"` after opening the dialog, native did not. gtk_entry_set_text on the bound entry is the writer. Tests: model.test.mjs "setup writes back combo defaults...", config.worker.test.mjs "startup stores the custom date default...". |
| Log proxy for org.xfce.Notifyd /org/xfce/Notifyd, 1500 ms default call timeout | main.c:1248-1259 | history.ts, NotifyLogClient.call | fixed | The port bounds each proxy wait at 1500 ms, clears its timer on completion, and ignores late replies. The shared bus has no cancellation API, so the underlying call may still finish. Regression: history.test.mjs, stalled List with successful later refresh. |
| Log proxy unavailable: "Unable to open notification log" placeholder | viewer.c:165-170 | none | n/a | Only when the session bus itself cannot be reached; the JS worker cannot start without its bus. |
| Help button: "Read the manual" question (unless help.rc auto-online), "Always go directly to the online documentation" check stores auto-online on toggle, Cancel or close stores auto-online=false, Read Online opens `https://docs.xfce.org/help.php?version=4.21&locale=<LC_MESSAGES without encoding>&component=notifyd&page=start` with `xfce-open --launch WebBrowser`, failure shows "Failed to open web browser for online documentation" | main.c:920-924, dialogs.c:53-296 | view:253-260, 48-56; worker:85-88, 136-141; help:1-90 | fixed | Previously opened docs.xfce.org/apps/xfce4-notifyd/start directly. Tests: help.test.mjs (both), config.worker.test.mjs "help asks first...". Locale comes from LC_ALL, LC_MESSAGES, LANG as musl keeps the requested name. |
| Close button (response 1) and window close or Escape end the program | glade:1064-1066, main.c:1295 | view:53-56 | equivalent | |
| Help does not close the dialog | main.c:289-294, 987-989 | view:53-55 | equivalent | |
| "Notification service is not running" info bar from g_bus_watch_name on org.freedesktop.Notifications, hidden until the watch reports | main.c:1263-1271, 926-943; glade:111-170 | worker:66-77, 106-111; view:61-64, 434-436 | equivalent | NameHasOwner at start plus NameOwnerChanged. |
| Daemon not running: Preview and log calls D-Bus activate the daemon | libnotify.c:1240-1260, main.c:1248 (flags 0) | model:302-318, history:30 | equivalent | Both rely on bus activation without NO_AUTO_START; activation belongs to the shared bus. |
| Stack switcher with General, Appearance, Applications, Log pages | glade:260-1060 | view:74-77, 128, 160, 169, 204 | equivalent | |
| Mnemonics on labels and buttons (`_Help`, `_Close`, `_Slide out`, `_Theme`, `Show _Preview`, context menu `_read`/`_Delete`, ...) | glade:66-815, viewer.c:516-530 | config.view.ts | fixed | Uses the landed shared mnemonic API, matching the Glade use-underline flags and explicit mnemonic-widget targets. Browser fixture verifies visible text, Alt+F focus, Alt+H, and log context menu R. Duplicate P assignments are retained as upstream. |

## General page

| Feature | Upstream (file:line) | JS port (file:line) | Status | Notes |
| --- | --- | --- | --- | --- |
| "When displaying notifications, show": `/notification-display-fields` string, full / icon-summary / icon-appname, default full | main.c:995-1002, glade:476-490 | view:113-115, model:19 | equivalent | Invalid stored value is rewritten to `full` (setup row above). |
| Do not disturb: `/do-not-disturb` bool, default false; reveals the DnD info bar | main.c:1004-1012, 890-900 | view:116, 65-73, 413 | equivalent | Coordinator differential: writes `/do-not-disturb` in both. |
| DnD info bar text "Currently only urgent notifications are shown." plus "Notification logging is enabled/disabled." | main.c:903-918, glade:220-227 | view:67, 414 | equivalent | |
| Always show percent-value notifications: `/gauge-ignores-dnd` bool, default true (Glade active) | main.c:1014-1016, glade:452-460 | view:117, model:21 | equivalent | |
| Show notifications on: `/show-notifications-on` string, active-monitor / primary-monitor / all-monitors, default active-monitor, tooltip | main.c:1018-1025, glade:396-505 | view:118-120 | equivalent | Invalid value rewritten to the default (setup row). |
| Mute sounds: `/mute-sounds` bool with tooltip | main.c:1027-1034, glade:410-436 | view:121-124, 436 | n/a | The wasm build has no ENABLE_SOUND, so label and switch are always hidden. JS hides them unless the daemon advertises the `sound` capability, which only the native daemon's optional sound extension does. |
| Animations: Fade out `/do-fadeout` (default true), Slide out `/do-slideout` (default false) | main.c:1083-1090, glade:292-342 | view:125-127, model:32-33 | equivalent | |

## Appearance page

| Feature | Upstream (file:line) | JS port (file:line) | Status | Notes |
| --- | --- | --- | --- | --- |
| Theme list sources: `~/.themes`, then `xfce_resource_lookup_all (DATA, "themes/")` (XDG_DATA_HOME, XDG_DATA_DIRS); a theme needs a regular `<dir>/xfce-notify-4.0/gtk.css`; first directory wins on duplicates; no gtk-3.0 or gtk-3.20 lookup in the dialog | main.c:200-287 | model:127-166 | equivalent | |
| Theme order: not sorted; each theme is appended when the previous readdir entry's gtk.css path compares lower (g_ascii_strcasecmp), else prepended | main.c:215-247 | model:117-166 | fixed | Was a full case-insensitive sort. Test: model.test.mjs "theme selector keeps the readdir-order append/prepend rule". |
| Current theme missing at startup: combo left without selection, not added | main.c:282-284 | model:134 (no append), view:404-412 | fixed | Was appended at startup. Same test. |
| Theme read once at setup, not on every config change | main.c:1037-1040 | worker:21-22, 49-52 | fixed | Same test plus config.worker.test.mjs "theme preview only for listed themes". |
| Picking a theme writes `/theme` string | main.c:142-159 | view:132, model:24 | equivalent | |
| `/theme` changed (from the dialog or outside): listed theme is selected and previewed; unlisted theme is appended for the dialog's lifetime and selected without preview; unset means "Default" | main.c:161-198 | model:166-173, worker:91-104 | fixed | Previewed on every change before. Test: config.worker.test.mjs "theme preview only for listed themes...", model.test.mjs theme test. |
| Default position: `/notify-location` string, six ids, Glade default top-right | main.c:1048-1050, glade:618-635 | view:134-136, model:25 | equivalent | |
| Unknown stored id in a combo without fix-up (position, log level, log apps) shows an empty combo | main.c:1048-1050, 1149-1156 | model:47-55 | fixed | Previously showed the default. Test: model.test.mjs "setup writes back..." (`/notify-location` = nowhere). |
| Minimum notification width: `/min-width-enabled` bool (default false), `/min-width` uint 1-1000 (default 150), spin insensitive while unchecked | main.c:1052-1059, glade:807-855 | view:137-140, 415 | equivalent | |
| Opacity: `/initial-opacity` double 0-1.0 (adjustment upper 1.01, page 0.01), digits 2, value shown right as `(gint)(value*100)%` | main.c:134-140, 1061-1066; glade:13-19, 533-545 | view:141-143 | equivalent | |
| Disappear after: `/expire-timeout-enabled` bool (default true), `/expire-timeout` int 1-480 (default 10) "seconds", spin insensitive while unchecked | main.c:1068-1077, glade:546-588, 764-778 | view:144-147, 415 | equivalent | |
| Honor app-requested "Disappear after" time: `/expire-timeout-allow-override` bool, default true, tooltip | main.c:1079-1081, glade:780-805 | view:148-150 | fixed | Tooltip read "they would like"; upstream says "they'd like". Covered by the browser fixture only. |
| Show text with percent values: `/show-text-with-gauge` bool, default false, tooltip | main.c:1092-1094, glade:668-762 | view:151-153 | equivalent | |
| Date/time format: `/date-time-format` locale-default / relative-times / iso8601 / custom; custom entry `/date-time-custom-format`, sensitive only for custom | main.c:945-948, 1096-1113 | view:154-157, 416 | equivalent | |
| Show Preview button sends the preview | main.c:296-302, 1115-1117 | view:158-159, worker:135 | equivalent | |
| Preview notification: libnotify Notify("Xfce4-notifyd settings", 0, app_icon "", "Notification Preview", "This is what notifications will look like", ["button", "Button"], {image-path: "org.xfce.notification", sender-pid: int64 pid}, -1), after one GetServerInformation per daemon owner; spec 1.1 uses image_path and older servers get the icon as app_icon | main.c:106-132, libnotify.c:1180-1260, 1101-1130 | model:283-319, worker:79-82, 106-111 | fixed | Was app_icon "org.xfce.notification" with no hints and no GetServerInformation. Test: model.test.mjs "preview sends the libnotify 0.8.9 Notify call...", config.worker.test.mjs first test. |
| The "Button" action does nothing when invoked | main.c:98-104 | none | equivalent | |
| Preview failure: error dialog "Notification preview failed" with the D-Bus error text and a Close button | main.c:124-129, dialogs.c:381-402 | worker:79-82, view:247-250, 437 | fixed | Was only a console log. Test: config.worker.test.mjs "theme preview only ... preview failure reaches the view". |

## Applications page

| Feature | Upstream (file:line) | JS port (file:line) | Status | Notes |
| --- | --- | --- | --- | --- |
| List box without selection, separators between rows, placeholder "Currently there are no known applications..." | main.c:1122-1134, 304-317 | view:162-169, 300-303 | equivalent | |
| Rows from `/applications/known_applications` (deduplicated), counts from GetAppIdCounts `a{su}` when the log proxy exists | main.c:800-888 | worker:56-61, history:40-45 | equivalent | |
| Counts and rows rebuilt only when known_applications changes; log signals and desktop file changes do not refresh | main.c:1135-1136 | worker:53-65, 91-104 | fixed | JS used to refetch on RowAdded/RowDeleted/Truncated/Cleared, garcon changes and daemon restarts. Test: config.worker.test.mjs "counts are fetched for known_applications changes only...". |
| Rebuild collapses every expander; switch changes keep rows | main.c:846-849 | view:277-281 | fixed | Expanders were kept open across rebuilds. Browser fixture only. |
| Sort by count descending, then g_utf8_collate of the desktop-file name (code point order under musl); the unspecified app sorts as "" | main.c:492-555 | model:236-269 | fixed | Used localeCompare and the display name "Unspecified applications". Test: model.test.mjs "known application rows: fuzzy initial mute...". |
| App name from the desktop file Name (`<id>.desktop`, then first g_desktop_app_info_search match), else the ID | util.c:107-186, main.c:537-541 | model:209-221 | fixed | Only an exact ID match was tried. Search is approximated by an ID or name substring, as the daemon's getDesktopIcon does. Same test. |
| Initial mute switch uses g_str_match_string (token prefix match, a muted "" matches every app) | main.c:756-767 | model:223-233, 260 | fixed | Was exact. Same test. |
| Later xfconf changes of muted / denied-critical / excluded-from-log set the switches by exact match, without rebuilding | main.c:431-483, 768-787 | model:271-282, worker:62-65, 101 | fixed | Same test plus the worker counts test. |
| Mute switch toggles `/applications/muted_applications` (string list `av`, reset when empty) | main.c:347-413 | model:179-199, view:286-295 | equivalent | |
| Allow urgent notifications switch, reversed sense on `/applications/denied-critical-notifications` | main.c:415-421 | model:189-199 | equivalent | |
| Include in log switch, reversed sense on `/applications/excluded-from-log` | main.c:423-429 | model:189-199 | equivalent | |
| App name label insensitive while muted | main.c:412, 480-482, 762 | none | gap | vGTK GtkExpander only has a text label. Needs a shared `GtkExpander.setLabelWidget` (or `label-widget`) so the view can pack app.glade's header box: GtkImage app_icon (24 px), GtkLabel app_name (markup, sensitivity, default xalign 0.5, expand), GtkLabel app_log_count (insensitive, xalign 1, pack end). |
| App icon in the row header: desktop Icon (existing absolute file, else themed), then the ID, its " ."-to-dash form, lowercased, each with GThemedIcon default fallbacks, at LARGE_TOOLBAR | main.c:697-751 | assets:9-63, worker:58 | gap | Lookup fixed (dash-prefix and -symbolic fallbacks were missing; test assets.test.mjs "known application icons follow the C lookup order..."), but the URL is not drawn: same GtkExpander label widget gap. |
| Log count shown as a separate insensitive label, only when count > 0 | main.c:667-670, app.glade:186-198 | view:284 | gap | Appended to the expander text with four spaces; same label widget gap. |
| Unspecified application row: italic "Unspecified applications", Glade switch defaults (unmuted, urgent allowed, logged), every switch and Forget insensitive | main.c:672-685 | model:261-266, view:292, 297 | gap | Data and insensitivity fixed (switches no longer reflect the lists; model.test.mjs fuzzy test); italic markup needs the same label widget. |
| Forget Application: xfce_dialog_confirm with primary "Forget Application", secondary 'Are you sure you want to delete notification settings for application "NAME"?', dialog-question icon, Cancel and Delete (edit-delete icon) | main.c:569-599, dialogs.c:423-465, 570-700 | view:224-246, 298 | fixed | Primary and secondary were swapped and Delete had no icon. Browser fixture only. |
| Forget removes from muted, denied-critical, then known (reset when empty); excluded-from-log kept | main.c:581-595 | model:201-208 | equivalent | Test: model.test.mjs "known application toggles preserve reversed senses...". |

## Log page settings

| Feature | Upstream (file:line) | JS port (file:line) | Status | Notes |
| --- | --- | --- | --- | --- |
| Log notifications switch `/notification-log` bool, default false | main.c:1143-1147 | view:175 | equivalent | |
| Log level combo `/log-level`: not-fully-shown / always | main.c:1149-1151, glade:948-960 | view:174 | equivalent | |
| Log applications combo `/log-level-apps`: all / except-blocked / only-blocked | main.c:1153-1156, glade:992-1005 | view:176-179 | equivalent | |
| Log switch off greys log level, log apps and the "Log applications" label (not "Log notifications", not the size limit or viewer) | main.c:902-918, 1167 | view:417-418 | equivalent | |
| Log size limit check `/log-max-size-enabled` bool; spin `/log-max-size` uint 1-100000 (default 1000), width 5, insensitive while unchecked | main.c:1158-1165, glade:1007-1033 | view:180-184, 418 | equivalent | |
| Log size tooltip "The maximum number of entries to be retained in the log." on both check and spin | glade:1011, 1027 | view:182 | fixed | Was missing. Browser fixture only. |

## Log viewer

| Feature | Upstream (file:line) | JS port (file:line) | Status | Notes |
| --- | --- | --- | --- | --- |
| Etched scrolled window, multi-selection list, separators, placeholder "Empty log / No notifications have been logged yet." | viewer.c:155-175, 299-309 | view:185-190 | equivalent | |
| Inline toolbar: Refresh (view-refresh-symbolic), Clear (edit-clear-symbolic, initially insensitive), Mark All Read (checkbox-checked-symbolic, initially insensitive), tooltips | viewer.c:177-208 | view:191-203 | equivalent | |
| Populate: List("", 100, false) and HasUnread as independent calls; no loading row | viewer.c:791-820 | history:86-99 | fixed | A refresh showed the "Loading more" row, and one failed call dropped both results. Test: history.test.mjs "log toolbar sensitivity, populate without a loading row...". |
| Refresh button repopulates and drops the selection | viewer.c:822-827 | view:272 | equivalent | |
| Date format or custom format change repopulates | viewer.c:210-213 | worker:103 | equivalent | |
| Paging: bottom edge adds "Loading more log entries..." row and calls List(last id, 100, false) | viewer.c:989-1019 | history:100-112, view:391-402 | equivalent | Last List cursor survives live row signals; a fresh bottom wheel gesture retries short/empty pages, and simultaneous page requests are collapsed. Passive scroll uses the exhausted hint. |
| "Yesterday and before" insensitive header row before the first entry not from today | viewer.c:701-722 | view:338-345 | equivalent | |
| Row layout: icon (24 px, margin 3), bold escaped summary, timestamp right, sanitized body below; icon-only entries put timestamp above summary | viewer.c:585-678 | view:346-376 | equivalent | |
| Row tooltip markup "<b>app</b> - locale timestamp\nbody" (app name falls back to app ID) | viewer.c:597-645, util.c:667-678 | history:189-197, view:349-353 | fixed | Showed the raw body markup. The DOM title shows the rendered text, not styled markup. Test: history.test.mjs "log row tooltip uses notify_log_format_tooltip branches". |
| Links in the body open through GtkLabel's default activate-link handler without changing the selection | viewer.c:622-629 (GtkLabel) | view:370-381, worker:142-144 | fixed | The capture click handler swallowed link clicks and nothing handled activate-link. Now routed to launcher.openUri for http, https, mailto and ftp (the vGTK link set). Test: config.worker.test.mjs "help asks first..." (open-link part). Right-click link menu (Open Link, Copy Link Address) is not ported. |
| Timestamps: locale default `%c`, relative ("Now", "N seconds/minutes/hours/days ago", ISO8601 after a week), ISO8601, custom strftime, in the guest local zone | util.c:446-513 | timestamp.ts, history.ts | partial | Matches pinned WASM GLib for 16 custom/ISO cases across four locale and four fixed-zone identifiers; Emscripten musl uses C LC_TIME even for non-C locale names. The config worker reads the actual guest TZif table and sends its transitions/abbreviations. 23,920/23,920 sampled offset/abbreviation/DST comparisons against pinned WASM GLib over all 598 identifiers in the 2026f guest archive (40 dates per identifier). Standalone POSIX month/week/weekday rules and fixed names now work. Julian-day TZ rules and local-zone conversion beyond GDateTime bounds remain gaps. |
| Entry icon: absolute icon_id file, cached `~/.cache/xfce4/notifyd/icons/<id>.png`, themed icon_id, then desktop Icon of app_id | util.c:529-598 | assets:66-80 | equivalent | |
| Unread emblem org.xfce.notification.unread-emblem-symbolic, fallback error_color circle at (3/4, 1/4) size, radius 1/4 | util.c:600-665, viewer.c:311-327 | config.view.ts, assets.ts | fixed | Preserve explicit symbolic metadata on blob/data URLs; use landed vGTK palette painter. Browser fixture checks error_color pixel and absence on read rows in all four cells. |
| Selection: plain click selects one, Ctrl toggles, Shift selects the range from the last clicked row, first click with nothing selected selects that row | viewer.c:415-481 | history:156-186, view:377-387 | equivalent | Test: history.test.mjs "selection follows upstream...". |
| Keyboard selection (GtkListBox arrow keys, Ctrl+A in multiple mode) | GtkListBox built-ins | none | gap | vGTK GtkListBox has no keyboard selection (shared). |
| Right click: selects the row unless already selected (no modifiers), menu only with a selection: "Mark log entry read" / "Mark N log entries read" (insensitive with no unread), "Delete log entry" / "Delete N log entries" | viewer.c:482-545 | view:320-333, 388-390 | equivalent | Uses upstream _read and _Delete mnemonics. |
| Mark read sends MarkRead(as) with unread selected IDs; delete sends Delete(as) with all selected IDs | viewer.c:357-401 | worker:152-157, history:46-48 | equivalent | |
| Mark All Read sends MarkAllRead | viewer.c:984-987 | worker:158 | equivalent | |
| Clear: modal "Clear notification log" dialog, edit-clear 48 px, bold large question, "include icon cache (N icons / X MB)" check, Cancel / Clear, focus on Cancel; non-cancel response clears the icon cache when checked, then Clear | util.c:355-444, viewer.c:829-836 | view:261-271, 273, worker:159-162, assets:81-103 | equivalent | Cache size uses file sizes, not g_file_measure_disk_usage block counts (guest FS limitation noted in assets). |
| RowAdded: Get(id), insert at top, unread turns Mark All Read on, Clear on; no HasUnread | viewer.c:838-877 | history:116-125 | fixed | JS called HasUnread. Test: history.test.mjs toolbar test. |
| RowChanged: Get per matching row (all rows for ""), a failed Get only skips that row, then HasUnread | viewer.c:879-930 | history:126-137 | fixed | One failed Get dropped the whole update. Same test. |
| RowDeleted: remove row, HasUnread; Clear stays sensitive | viewer.c:932-947 | history:138 | fixed | Clear was tied to the row count. Same test. |
| Truncated(n): rows with index > n removed, so n + 1 rows stay; Clear sensitive when n > 0; HasUnread | viewer.c:949-968 | history:139-145 | fixed | JS kept n rows. Test: history.test.mjs "history viewer pages 100 rows..." and the toolbar test. |
| Cleared: all rows removed, Clear and Mark All Read insensitive | viewer.c:970-982 | history:147 | equivalent | |
| Log D-Bus contract: Get `s` -> `(sxssssssa(ss)ib)`, List `sub`, HasUnread, GetAppIdCounts `a{su}`, MarkRead `as`, MarkAllRead, Delete `as`, Clear; signals RowAdded(s), RowChanged(s), RowDeleted(s), Truncated(u), Cleared() | log-dbus.xml:7-97 | history:14-53 | equivalent | Truncate is not used by the dialog. Server side owned by xfce-notify-log.ts / xfce-notify-daemon-log.ts. |

## Out of scope

| Feature | Upstream (file:line) | JS port (file:line) | Status | Notes |
| --- | --- | --- | --- | --- |
| Panel plugin (panel-plugin/) | panel-plugin/ | none | n/a | Owned by the panel port; the wasm build uses `-Dpanel-plugin=false`. |
