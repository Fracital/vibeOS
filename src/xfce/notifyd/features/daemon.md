# Notification daemon and popups: feature table

Upstream is xfce4-notifyd 0.9.7 at 9031cd9 with the vibeOS Broadway patch
(wasm/xfce/patches/xfce4-notifyd-9031cd94-broadway.patch), built with
`-Dsound=disabled` against GLib 2.86.0 and GTK 3.24 Broadway. Upstream paths
are relative to the xfce4-notifyd checkout (`daemon.c` is
xfce4-notifyd/xfce-notify-daemon.c, `window.c` xfce-notify-window.c,
`notification.c` xfce-notification.c, `common.c` common/xfce-notify-common.c).
JS paths are relative to src/xfce/notifyd. Every row was checked against both
sources on 2026-11-27. History log internals and the settings dialog are out
of scope. GLib error messages are quoted with ASCII quotes here; GLib and the port send U+201C and U+201D.

Tests named below live in model.test.mjs (model) and wire.test.mjs (wire).

## D-Bus interface and name ownership

| Feature | Upstream (file:line) | JS port (file:line) | Status | Notes |
| --- | --- | --- | --- | --- |
| Interface XML: Notify `susssasa{sv}i` -> `u`, CloseNotification `u`, GetCapabilities -> `as`, GetServerInformation -> `ssss`, signals NotificationClosed `uu`, ActionInvoked `us` | xfce-notify-fdo-dbus.xml:4-43 | notifyd-bus.ts:80-95 | equivalent | Argument names match the XML. |
| org.xfce.Notifyd.Quit at /org/xfce/Notifyd and the deprecated copy at /org/freedesktop/Notifications | xfce-notify-dbus.xml:4-8, xfce-notify-fdo-dbus.xml:45-50, daemon.c:532-558 | notifyd-bus.ts:96-112 | fixed | The old-path copy now carries the org.freedesktop.DBus.Deprecated annotation. Test: wire "GDBus 2.86 error replies, standard interfaces and REPLACE_EXISTING name ownership". |
| Quit replies first, then quits; no NotificationClosed for open popups | daemon.c:1695-1719 | notifyd-bus.ts:96-99, notifyd.worker.ts dispose | equivalent | Reply is sent, quit runs after it (afterReply). Upstream exits without signals; dispose removes popups without signals. |
| Name request flags | daemon.c:582-597 (G_BUS_NAME_OWNER_FLAGS_REPLACE) | notifyd-bus.ts:304-312 | fixed | Now REPLACE_EXISTING plus DO_NOT_QUEUE (6). An owner that set ALLOW_REPLACEMENT loses the name to notifyd, as upstream. Upstream exits on IN_QUEUE; DO_NOT_QUEUE gives the same failure without queueing behind the wasm daemon. Test: wire "GDBus 2.86 error replies...". |
| Name lost: "Another notification daemon is running, exiting" and quit | daemon.c:569-576 | notifyd-bus.ts:211-214, port.ts onNameLost | equivalent | NameLost disposes the native daemon. |
| Failure to own the second name | daemon.c:545-566 | notifyd-bus.ts:113-121 | equivalent | Rolls back exports and the first name (model "failed second bus name acquisition..."). |
| Unknown object path | GLib gdbusconnection.c:7865-7881 | notifyd-bus.ts:262-275 | fixed | Was UnknownObject "Unknown notifyd object". Now UnknownMethod "Object does not exist at path "P"", and a call without an interface field on an exported path gets the same reply, as in GDBus. Test: wire "GDBus 2.86 error replies...". |
| Unknown interface on an exported path | gdbusconnection.c:5654-5658, 7865-7872 | notifyd-bus.ts:244, 274 | fixed | UnknownMethod "No such interface "I" on object at path P". Test: same. |
| Unknown method | gdbusconnection.c:5559-5571 | notifyd-bus.ts:233 | fixed | UnknownMethod "No such method "M"" (the error name was already right). Test: same. |
| Wrong argument signature | gdbusconnection.c:5586-5604 | notifyd-bus.ts:234-237 | fixed | InvalidArgs "Type of message, "(sig)", does not match expected type "(exp)"". Test: same. |
| org.freedesktop.DBus.Introspectable.Introspect: GDBus header comment, Properties, Introspectable and Peer blocks, exported interfaces, child nodes | gdbusconnection.c:5271-5314, 5396-5440, 7713-7738 | notifyd-bus.ts:149-166, 245-248, 258-261 | fixed | Child nodes and the generic introspection of a parent path such as / were missing; a wrong Introspect signature now gives UnknownMethod as in GDBus. Test: same. |
| org.freedesktop.DBus.Properties Get, Set, GetAll | gdbusconnection.c:4860-4935, 5010-5040 | notifyd-bus.ts:252-258 | fixed | Was UnknownMethod. GetAll on an exported interface returns an empty a{sv}; Get/Set give InvalidArgs "No such property"; an unexported interface gives InvalidArgs "No such interface". Test: same. |
| org.freedesktop.DBus.Peer Ping on any path, GetMachineId | gdbusconnection.c:7668-7710, 7741-7785 | notifyd-bus.ts:262-272, 169-186, port.ts:24-27 | fixed | Ping now answers on every path; GetMachineId was missing and reads /var/lib/dbus/machine-id then /etc/machine-id with the GLib validation. Tests: wire "GDBus 2.86 error replies...", "machine ID follows the GLib file order and validation". The wasm GLib was configured with localstatedir /home/dev/src/xfce-demo/build/prefix/var, a build-host path; the port uses the standard /var/lib/dbus path. |
| GetCapabilities exact list and order | daemon.c:910-931 | xfce-notify-daemon.ts:282-287 | fixed | Default is action-icons, actions, body, body-hyperlinks, body-markup, icon-static, x-canonical-private-icon-only, as the wasm build without ENABLE_SOUND. "sound" is only added with the opt-in `sound` option (createNotifydWorker options, off in port.ts). Test: model "default capabilities match the wasm build without sound, and sound hints are ignored". |
| GetServerInformation strings | daemon.c:1679-1692 | xfce-notify-daemon.ts:573-575 | equivalent | "Xfce Notify Daemon", "Xfce", "0.9.7", "1.2". |
| `xfce4-notifyd --version` and unknown options | main.c:91-99 | port.ts | n/a | The native port is not launched from a command line; the session starts it through the port host. |
| Windowing system check dialog | main.c:57-78, 103-113 | port.ts:18 | n/a | Replaced by the ThemeEngine and popup host checks of the port host. |

## Notify method

| Feature | Upstream (file:line) | JS port (file:line) | Status | Notes |
| --- | --- | --- | --- | --- |
| Return ID sequencing from 1, wrapping past 0 | daemon.c:706-713, 1210 | xfce-notify-daemon.ts:259-264, 355 | equivalent | |
| replaces_id of an active notification updates it in place | daemon.c:1405-1408, 1504-1520 | xfce-notify-daemon.ts:428, 467-470 | equivalent | |
| replaces_id unknown or already closed: a new notification with that ID, counter not advanced | daemon.c:1210, 1521-1548 | xfce-notify-daemon.ts:355, 471-478 | equivalent | Confirmed by the coordinator's wasm differential (ID 777). |
| ID collision of a generated ID with a replaces_id one | daemon.c:1546 (g_assert, aborts the daemon) | xfce-notify-daemon.ts:474 | n/a | Upstream aborts the process; the port answers with a D-Bus Failed error instead of reproducing a crash. |
| Hint iteration order and repeated keys | daemon.c:1224-1330 | notifyd-bus.ts:18-30, xfce-notify-daemon.ts:357 | fixed | Hints were collapsed with Object.fromEntries, so a repeated key kept its last value even when that one had the wrong type. They are now walked as pairs in message order. Test: model "hints are read in message order with upstream variant type checks". |
| urgency (byte only) | daemon.c:1236-1242 | xfce-notify-daemon.ts:358-360 | fixed | Any byte is accepted as upstream. Values above 2 are not critical for suppression, and the enum property rejects them: Low for a new notification, the previous urgency for an update. Tests: model "out of range timeout, urgency and gauge values keep the GParamSpec previous value", "an invalid urgency byte is not critical for DND suppression". |
| image-data / image_data, icon-data / icon_data, and their priority over image-path, app_icon, desktop-entry | daemon.c:1243-1258, 1356-1366; log-util.c:59-104 | xfce-notify-daemon.ts:361-366, 407-411 | fixed | A present hint of the wrong type now still wins the priority and gives no icon, as notify_pixbuf_from_image_data returns NULL. Test: model "hints are read in message order...". |
| image-path / image_path | daemon.c:1259-1264 | xfce-notify-daemon.ts:367-370 | fixed | Accepts s, o and g (g_variant_get_string); any other type resets it to NULL instead of keeping an earlier value. Test: same. |
| desktop-entry / desktop_entry (string only) and the desktop file icon | daemon.c:1265-1272, 1364-1365 | xfce-notify-daemon.ts:371-373, 411 | equivalent | Desktop file lookup is in xfce-notify-log-util.ts. |
| value (int32 only) gauge | daemon.c:1273-1281 | xfce-notify-daemon.ts:374-379 | equivalent | |
| value outside 0..100 | notification.c:184-188, 509-516 | xfce-notify-daemon.ts:453-460 | fixed | The uint 0..100 property rejects it: 0 for a new notification, the previous value for an update. Was passed through as an unsigned value. Test: model "out of range timeout, urgency and gauge values...". |
| transient (any type) | daemon.c:1282-1285 | xfce-notify-daemon.ts:380-381 | equivalent | |
| action-icons (boolean only) | daemon.c:1286-1290 | xfce-notify-daemon.ts:382-384 | fixed | A non-boolean value now leaves the earlier value instead of resetting it to false. Test: model "hints are read in message order...". |
| x-canonical-private-icon-only (any type) | daemon.c:1291-1295 | xfce-notify-daemon.ts:385-386 | equivalent | |
| sound-file, sound-name, suppress-sound | daemon.c:1296-1321 (ENABLE_SOUND only) | xfce-notify-daemon.ts:351, 387-396 | fixed | The wasm build has no ENABLE_SOUND, so the hints are ignored by default now. The guest sound theme player stays behind the opt-in `sound` option. Tests: model "default capabilities match the wasm build without sound...", "sound hints play once per notification..." (opt-in). |
| category hint | not read anywhere in 9031cd9 | not read | equivalent | |
| Unmatched trailing action ID | daemon.c:1368-1374 (loops forever) | xfce-notify-daemon.ts:415-417 | n/a | Upstream never leaves the loop and the daemon hangs; the port ignores the last ID. |
| expire_timeout -1 and expire-timeout-allow-override | daemon.c:1343-1345 | xfce-notify-daemon.ts:402-404 | equivalent | |
| expire_timeout 0 never expires, positive in ms | window.c:541-567 | xfce-notify-window.ts:72-80 | equivalent | |
| Negative expire_timeout other than -1, and /expire-timeout set to -1 | notification.c:227-231, GLib gobject.c:2225-2256 | xfce-notify-daemon.ts:453-460 | fixed | The uint 0..G_MAXINT property rejects it: a new notification gets 0 and never expires, an update keeps the previous timeout. Was 10000. The log entry keeps the raw value as upstream. Test: model "out of range timeout, urgency and gauge values...". |
| Every update restarts the expiry timer and resets the opacity | notification.c:714-752 (g_object_set notifies every property), window.c:1349-1369 | xfce-notify-daemon.ts:485-492 | equivalent | Urgency is applied before expire-timeout, the order GLib 2.86 dispatches the thawed notifications. |
| Denied critical applications | daemon.c:1337-1339, 1828-1854, 1971-1978 | xfce-notify-daemon.ts:399, 579-584 | equivalent | |
| known_applications: read before each write, insertion by g_ascii_strcasecmp, exact match skips, written as an array of strings, written even for suppressed notifications | daemon.c:1011-1060, 1341 | xfce-notify-daemon.ts:181-187, 289-303 | fixed | The comparison used JS UTF-16 order; it now compares code points like the UTF-8 bytes upstream. Test: model "muted and known application matching follow GLib folding and byte order". Non-string array elements are dropped on write (upstream keeps them); see gaps. |
| Muted applications (g_str_match_string) | daemon.c:1062-1082, 1347 | xfce-notify-daemon.ts:189-201, 305-307 | fixed | Tokens now include combining marks, use NFKD (G_NORMALIZE_ALL) and fold the sharp s and ligatures like g_utf8_casefold. Test: same. |
| notification-display-fields (full, icon-summary, icon-appname) | daemon.c:1445-1461 | xfce-notify-daemon.ts:441-445 | equivalent | |
| Log policy (log-level, log-level-apps, transient, excluded-from-log, duplicate replacement) | daemon.c:1384-1443 | xfce-notify-daemon.ts:418-438 | equivalent | Storage is out of scope. |
| Do not disturb suppression, gauge-ignores-dnd, critical shown | daemon.c:1463-1503 | xfce-notify-daemon.ts:446-466 | equivalent | Confirmed by the wasm differential. |
| Suppressed notification: Notify returns the ID, then NotificationClosed(id, 4) after the reply; a suppressed update of an active one expires after 500 ms without a signal | daemon.c:1470-1503, 1637-1641 | notifyd-bus.ts:72, xfce-notify-daemon.ts:462-466, 482 | equivalent | |
| Sound playback on show and on update | notification.c:610-640, 848-850 | xfce-notify-daemon.ts:479-481, notifyd.worker.ts:88-99 | n/a | Not in the wasm build; opt-in native extension only, off by default (see the sound row above). |

## CloseNotification and signals

| Feature | Upstream (file:line) | JS port (file:line) | Status | Notes |
| --- | --- | --- | --- | --- |
| CloseNotification of an active ID: NotificationClosed(id, 3) | daemon.c:1661-1677 | xfce-notify-daemon.ts:569-571 | equivalent | |
| CloseNotification of an unknown or closed ID: empty reply, no error, no signal | daemon.c:1667-1676 | xfce-notify-daemon.ts:270-272 | equivalent | |
| NotificationClosed reason 1 expired | window.c:1030-1161 | xfce-notify-window.ts:120-154 | equivalent | |
| NotificationClosed reason 2 dismissed (click) and marking the log entry read | window.c:982-990, daemon.c:749-755 | xfce-notify-window.ts:116-118, xfce-notify-daemon.ts:271-273 | equivalent | |
| NotificationClosed reason 4 for DND closing | daemon.c:1911-1919 | xfce-notify-daemon.ts:590-597 | fixed | Closed in ascending ID order (the tree is walked in descending order and prepended); was creation order. Test: model "turning DND on closes nonurgent notifications in ascending ID order". |
| ActionInvoked then NotificationClosed(id, 2) on an action button | window.c:1181-1199 | xfce-notify-window.ts:175-179 | equivalent | |
| "default" action on body click | window.c:982-990, 1429-1436 | notifyd.view.ts:140-143 | equivalent | Upstream does not invoke "default" on a body click; it only dismisses. An action with an empty label gets an emblem-default-symbolic button. |

## Settings and migration

| Feature | Upstream (file:line) | JS port (file:line) | Status | Notes |
| --- | --- | --- | --- | --- |
| Settings table, defaults and enum nicks | daemon.c:132-272, 1929-1953 | xfce-notify-daemon.ts:139-176 | fixed | 2026-12-01: a value of another xfconf type means the default, at load (xfconf_channel_get_uint and friends) and on property-changed (daemon.c:1856-1900). The daemon reads the vgtk channel's variants and compares the D-Bus signature: an int /min-width is 150. Found by the behavior differential (min width case). Test: model "typed xfconf settings". |
| expire-timeout in seconds, -1 not multiplied | daemon.c:1902-1906, 2034-2036 | xfce-notify-daemon.ts:167 | equivalent | |
| load_config order: migrate, theme, denied, excluded, settings, /backlog reset, then the change handler | daemon.c:1956-2046 | xfce-notify-daemon.ts:611-630 | equivalent | |
| migrateSettings (log-max-size-enabled, primary-monitor, enum uint to nick) | common.c:207-262 | xfce-notify-common.ts:45-83 | fixed | 2026-12-01: only a uint is an old enum value, and /log-max-size and /primary-monitor are read as uint, as upstream. |
| Live do-fadeout and do-slideout changes | daemon.c:1920-1924, window.c:1609-1623 | xfce-notify-daemon.ts:597-607, xfce-notify-window.ts:167-173 | equivalent | |
| Theme switching at runtime, keycap class for Default | daemon.c:962-995, 1722-1767, 1823-1827 | notifyd-theme.ts:41-70, notifyd.view.ts:190-193, 310-322 | fixed | A failed change (not found or invalid) still flips is_default_theme upstream, so popups created afterwards get or lose the keycap class while open ones stay. The port now sends theme-name for that case. Test: model "a failed theme change still renames the theme for new popups only". |
| Theme CSS lookup path: ~/.themes/T, then XDG data dirs themes/T, file xfce-notify-4.0/gtk.css | daemon.c:1732-1750 | notifyd-theme.ts:59, src/vgtk/theme/guestTheme.ts:46 | gap | guestThemeRoots puts XDG_DATA_HOME/themes before ~/.themes. Differs only when a theme exists in both. Needs a root order parameter in the shared ThemeEngine. |
| Theme provider priority (FALLBACK for Default, APPLICATION otherwise) | daemon.c:969-988 | notifyd.view.ts:56-64 | gap | The scoped CSS has no GTK provider priority. A styling difference only; needs ThemeEngine support for priorities. |
| The six themes (Default, Smoke, Bright, Retro, XP-Balloon, ZOMG-PONIES!) | themes/gtk-3.20 | tests/component-theme.test.cjs, tests/browserSmoke.mjs | equivalent | Compiled by the shared ThemeEngine; ZOMG-PONIES! passes component-theme.test.cjs. |
| windows_use_override_redirect | daemon.c:266-271, window.c:817 | xfce-notify-daemon.ts:160 | n/a | X11 override-redirect; Broadway and the DOM popup host have no such window type. The setting is read and ignored. |

## Popup contents

| Feature | Upstream (file:line) | JS port (file:line) | Status | Notes |
| --- | --- | --- | --- | --- |
| Widget tree, padding 14, summary 1 line, body 6 lines, word-char wrap and ellipsis | window.c:1647-1711 | notifyd.view.ts:90-129 | equivalent | |
| Label max width: monitor width / 30 chars | window.c:1713-1725 | notifyd.view.ts:200-203 | equivalent | |
| Summary as plain text, hidden when empty | window.c:1211-1229 | notifyd.view.ts:205, xfce-notify-window.ts:280-291 | equivalent | |
| Body markup sanitizer: b, i, u, a href, img alt, escape on error | common.c:27-144 | notifyd.view.ts:30-53 | fixed | The fallback trimmed every Unicode space; it now trims only space, tab, newline and carriage return. Not unit tested in node (needs DOMParser); checked by tsc. Other parser differences: see gaps. |
| Hyperlinks open through the launcher | GtkLabel activate-link default | notifyd.view.ts:144-147, notifyd.worker.ts:374 | gap | Only http, https, mailto and ftp links are links (isNotificationLink); upstream accepts any href. Deliberate browser safety restriction, needs a coordinator decision to widen. |
| Icon priority and themed icon fallbacks (dash-stripped names, -symbolic variants, image-missing) | window.c:1254-1294, GLib gthemedicon.c:255-350 | notifyd.worker.ts:39-49, 158-200 | fixed | Only the exact name was looked up and a missing name showed no icon; now the GThemedIcon name list is tried and image-missing is the last resort. Absolute paths and file:// URIs are file icons or nothing. Test: model "themed icon names use GThemedIcon default fallbacks then image-missing", "worker resolves themed fallbacks, image-missing and pixbuf icons". |
| Icon size: GIcon forced to 48 px; pixbuf only shrunk to 48 device pixels | window.c:1281, 1296-1347 | xfce-notify-window.ts:316-318, notifyd.view.ts:206-207 | fixed | Pixbuf icons were force-scaled up to 48. Test: model "pixbuf icons only shrink, action tooltips only on icon buttons, gauge has no width request". |
| x-canonical-private-icon-only layout | window.c:1498-1538, notification.c:762-776 | xfce-notify-window.ts:296-313, notifyd.view.ts:197-199, 208-209 | fixed | A new icon-only notification only hides its text (icon-only is bound before the icon, so the layout step is skipped); toggling it on in an update widens and centers the icon box and hides the content box. Was always widened. The latched request now uses four times the scaled pixbuf natural width (including device scale); GIcon uses the nominal dialog icon width. Test: model "icon-only layout applies only when toggled on an update with a visible icon". |
| Gauge (progress bar) and show-text-with-gauge | window.c:1201-1209, 1540-1595 | xfce-notify-window.ts:280-291, notifyd.view.ts:211-212 | fixed | The width request was 192 or 120 px; upstream creates the gauge before the icon is bound, so its request is 0 and the theme minimum applies. Test: model "pixbuf icons only shrink...". |
| Action buttons, action-icons, emblem-default-symbolic for an empty label, small label markup | window.c:1397-1496 | notifyd.view.ts:169-188, notifyd.worker.ts:183-188 | fixed | Text buttons had a tooltip; upstream sets one only on icon buttons. Test: model "pixbuf icons only shrink, action tooltips only on icon buttons...". |
| Actions hidden while a gauge is shown | window.c:1208 | xfce-notify-window.ts:290 | equivalent | |
| min-width | daemon.c:1611-1613 | notifyd.view.ts:200, notifyd.worker.ts:119 | equivalent | |
| Position CSS classes (top-left and the rest) and xfce4-notifyd class | window.c:502-538 | notifyd.view.ts:96-99 | equivalent | |

## Lifetime, hover and animation

| Feature | Upstream (file:line) | JS port (file:line) | Status | Notes |
| --- | --- | --- | --- | --- |
| Expiry reserves 800 ms for the fade when composited | window.c:541-567 | xfce-notify-window.ts:72-80 | equivalent | Broadway reports composited (gdkscreen-broadway.c:191). |
| Critical never expires; leaving critical restarts expiry | window.c:544, 1371-1395 | xfce-notify-window.ts:190-202 | equivalent | |
| Hover: motion cancels expiry and fade on every motion, opacity 1.0 on first entry, leave restarts | window.c:941-980 | notifyd.view.ts:131-139, 196, xfce-notify-window.ts:98-114 | fixed | After an update restarted the timer, the view re-sent motion at once, so the popup could not expire under a still pointer; now the next real pointer motion is sent, as upstream. Checked by tsc and the existing hover model test. |
| initial-opacity and fade-out opacity | window.c:566, 1139-1152 | xfce-notify-window.ts:148-151, notifyd.view.ts:236-238 | n/a | Timing matches. The wasm Broadway backend ignores gdk_window_set_opacity (gdkwindow-broadway.c:1516-1529), so the wasm popup never looks translucent; the port draws the opacity as upstream does on a compositing X11 desktop. Coordinator call whether to copy the Broadway defect. |
| Slide-out to the monitor edge, then offset drawing | window.c:1083-1137 | xfce-notify-window.ts:133-154, notifyd.view.ts:245-262 | equivalent | |
| Click anywhere to dismiss (any button) | window.c:982-990 | notifyd.view.ts:140-143 | equivalent | |
| Closing one copy closes every monitor's copy | notification.c:651-664 | xfce-notify-daemon.ts:270-280 | equivalent | |

## Placement and monitors

| Feature | Upstream (file:line) | JS port (file:line) | Status | Notes |
| --- | --- | --- | --- | --- |
| 16 px spacing, column wrap, center split, overlap search | daemon.c:782-880 | xfce-notify-daemon.ts:34-66 | equivalent | |
| All six notify-location values translated to the workarea | window.c:1773-1836 (Broadway patch uses the X11 path) | xfce-notify-window.ts:216-253 | equivalent | |
| Reserved rectangles kept per monitor in placement order; a re-placed window moves to the end | daemon.c:805-806, 878-879 | notifyd.worker.ts:128-153 | fixed | Was notification creation order. Covered with the next row's test. |
| Screen change places every window again in descending ID order | daemon.c:396-424, 451-473, 890-906; Broadway patch size-changed | notifyd.worker.ts:204-256 | fixed | Was ascending creation order, so the oldest took the first slot after a resize. Test: model "a screen change places every popup again in descending ID order". |
| Re-placement when the popup size changes | window.c:793-801, daemon.c:882-888 | notifyd.worker.ts measure handler | equivalent | |
| Window mapped only at its allocated size: preferred size and allocation, placement, then notify_show_windows on idle | daemon.c:1618-1638 | notifyd.view.ts mapWhenSettled, position | fixed | 2026-12-01: the bubble showed at its first DOM layout, which could still grow (icon decode, theme stylesheet, font), so it jumped after appearing; the differential's action click in headed Firefox DPR 2 hit a still-moving button. It now stays hidden until its images are loaded, its size is stable for two frames and the worker has placed it for that size (at most five re-measures). Test: tests/browser.html "not mapped before its allocation is placed". |
| show-notifications-on: active (pointer) monitor, primary (else first), all monitors | daemon.c:1555-1595 | notifyd.worker.ts:51-56 | equivalent | |
| Monitor hotplug | daemon.c:451-473, 380-394 | notifyd.worker.ts:204-250, xfce-notify-daemon.ts:519-526 | fixed | A new monitor got popups for already shown all-monitors notifications; upstream only creates windows in Notify. A window whose monitor is gone now moves to monitor 0 with its running timer (was a new window with a fresh timer). Tests: model "a new monitor gets no popup for a shown notification, a removed one moves it to monitor 0", "a window moved off a removed monitor keeps its running timer". |
| Workarea | daemon.c:493 (gdk_monitor_get_workarea) | notifyd.worker.ts:139 | n/a | Broadway's workarea is the whole monitor; the port uses the vgtk workarea, which reserves the panel. Coordinator decision 2026-11-26 in PORT_STATUS.md. |
| Wayland layer-shell placement and the 100 ms monitor recheck | window.c:456-500, 1838-1888; daemon.c:1126-1167 | none | n/a | Wayland only. |

## Gaps

- Theme lookup root order and provider priority (rows above): need the shared ThemeEngine.
- Setting value types: closed 2026-12-01. Settings and the migrations (get_uint of /log-max-size and /primary-monitor, G_VALUE_HOLDS_UINT for old enum values) compare the variant's D-Bus type when the channel gives variants.
- known_applications with non-string elements: upstream keeps them in place on write (g_ascii_strcasecmp of NULL returns 0); the port drops them, because writing them back needs their xfconf types.
- Markup sanitizer: the browser XML parser rejects processing instructions after the root and undeclared namespace prefixes that GMarkup accepts; g_markup_escape_text also escapes C0 and C1 control characters as character references; upstream prints href and alt values unescaped (which can make Pango reject the markup). A GMarkup-compatible parser in the shared toolkit would close these.
- Hyperlink schemes: see the hyperlink row.
- Themed icon search order: GTK tries every name within one theme before the next theme; the lookup service takes one name, so the names are tried one after another across all themes.
