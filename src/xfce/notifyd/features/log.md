# Notification history (daemon side): feature table

Upstream is xfce4-notifyd 0.9.7 at 9031cd9, as built by
wasm/xfce/notifyd-wasm/build-notifyd-wasm.sh: SQLite 3.54.1 amalgamation
without SQLITE_ENABLE_UPDATE_DELETE_LIMIT, GLib 2.86.0. Upstream paths are
relative to the xfce4-notifyd checkout: `log.c` is xfce4-notifyd/xfce-notify-log.c,
`daemon-log.c` xfce4-notifyd/xfce-notify-daemon-log.c, `daemon.c`
xfce4-notifyd/xfce-notify-daemon.c, `log-util.c` common/xfce-notify-log-util.c,
`log-types.c` common/xfce-notify-log-types.c, `dbus.xml`
common/xfce-notify-log-dbus.xml, `common.c` common/xfce-notify-common.c.
GLib paths are relative to the GLib 2.86.0 checkout. JS paths are relative to
src/xfce/notifyd. Every row was checked against both sources on 2026-11-27,
including the wasm vs native differential in
.parity/notifyd-differential-dev/chromium-1-diff.json.

Tests are in tests/log-queue.test.mjs (queue), tests/log-sqlite.test.mjs
(sqlite), tests/log-glib.test.mjs (glib, compares against host libglib
2.84.4 compiled at test time), tests/log-icon-cache.test.mjs (icons),
tests/sqlite.test.mjs (roundtrip) and model.test.mjs (model).

## Database file, schema and startup

| Feature | Upstream (file:line) | JS port (file:line) | Status | Notes |
| --- | --- | --- | --- | --- |
| Path $XDG_CACHE_HOME/xfce4/notifyd/log.sqlite, else $HOME/.cache/... | log.c:468-477, GLib glib/gutils.c:1998-2018 | xfce-notify-log-util.ts:302-307, sqlite-log.ts:274 | equivalent | A relative XDG_CACHE_HOME (GLib uses it against the cwd) is refused; the worker has no cwd. |
| Directory created with parents; a non-directory there is an error | log.c:230-242 | sqlite-log.ts:292-293 | equivalent | Both fail log startup; what the daemon does then is the port.ts row below. |
| Schema: table `notifications` (11 columns, STRICT), indexes idx_notifications_timestamp DESC and idx_notifications_is_read | log.c:46-64, 461-466 | sqlite-log.ts:47-52 | equivalent | Byte-identical SQL. Test: sqlite "first open writes the upstream schema". |
| Schema written to the file at startup, before any row | log.c:244-253 (sqlite3_open creates the file, CREATE TABLE writes it) | sqlite-log.ts:126, 340-346 | fixed | The file used to appear only at the first mutation. Test: sqlite "first open writes the upstream schema to a new log.sqlite". |
| No schema migrations exist; older 0.9 files have the same schema | log.c:46-64 | sqlite-log.ts:47-52 | equivalent | CREATE ... IF NOT EXISTS only. |
| SQLITE_DBCONFIG_DEFENSIVE | log.c:256 | none | n/a | Only blocks schema-corrupting SQL from the daemon itself; the port runs fixed statements. |
| Missing database | log.c:246 | sqlite-log.ts:292-298, 343 | equivalent | Created empty with the schema. |
| Empty (0 byte) database | log.c:246-253 | sqlite-log.ts:115 | equivalent | Treated as a new database and the schema written. Test: sqlite "List, unread, paging..." (starts from an empty file). |
| Corrupt or non-SQLite file | log.c:248-253 (ensure_tables fails, xfce_notify_log_open returns NULL) | sqlite-log.ts:116 | equivalent | Startup fails and the file is never replaced. Test: sqlite "a corrupt or foreign database is refused without being replaced". The daemon-level reaction differs, see the port.ts row. |
| Daemon keeps running with the Log interface unavailable when the log cannot open | daemon.c:631-638, daemon-log.c:178-179 | port.ts:44-53, notifyd.worker.ts | fixed | port.ts starts the worker without storage when readEntries fails; every Log method answers "Log is unavailable" and the file is left untouched. Test: registry.test.cjs runtime test (corrupt log.sqlite case). |
| Hot rollback journal or WAL beside the file | SQLite rolls it back on open | sqlite-log.ts:283-291 | gap | A nonempty log.sqlite-journal or -wal is refused at startup and before every write instead of being rolled back. Rollback needs SQLite's file-locking VFS on the guest file, which the in-memory connection does not have. Only reachable after a wasm daemon crash. |
| Read-only file or directory | SQLite returns SQLITE_READONLY per write, reads keep working | sqlite-log.ts:307-327 | gap | At startup, explicitly read-only file/directory mode selects SQLite query_only, rejecting write statements before signals and preserving existing rows and bytes. Atomic replacement also checks mode before persisting. Permission changes after open, quota and other asynchronous write failures still leave memory changes and signals already emitted; putting guest I/O ahead of each signal previously reordered RowAdded behind NotificationClosed. |
| Database locked by another process (SQLITE_BUSY/LOCKED), retried in the idle queue | log.c:1110-1114 | xfce-notify-log.ts:236-243 | n/a | The bus owner is the only writer and the connection is in memory, so BUSY cannot occur; the retry path remains for injected storages (model test). |
| Concurrent access by the settings dialog | xfce4-notifyd-config/xfce-notify-log-viewer.c:373-1009 (D-Bus proxy only) | config/config.worker.ts (log bus) | equivalent | The dialog never opens the file; it uses org.xfce.Notifyd.Log. |
| Files over 128 MiB | none | sqlite-log.ts:73, 116 | gap | Refused to bound worker memory. With log-max-size 1000 a real log stays far below. |
| Drain the queue on shutdown | log.c:276-293 | xfce-notify-log.ts:271-275, sqlite-log.ts:531-542 | equivalent | dispose applies the queue and waits for the file write. |
| Old keyfile log migration: log -> log.migrating (no overwrite), GKeyFile groups as ISO 8601 timestamps in the local zone, keys app_name, app_icon, summary, body, expire-timeout, action-id-N/action-label-N, all rows read, then log.old.safe-to-delete | log.c:1166-1297 | xfce-notify-log.ts:293-318, sqlite-log.ts:375-431, xfce-notify-log-util.ts:388-500, 707-758 | fixed | Was not implemented. GKeyFile and g_date_time_new_from_iso8601 are matched against libglib. Tests: glib "ISO 8601 group names...", glib "keyfile log entries match GKeyFile...", sqlite "the pre-0.9 keyfile log migrates once as read rows". Guest TZif now also resolves skipped/repeated local times; pinned WASM GLib differential 72/72 across six zone identifiers. |
| Migration failure paths: unparsable keyfile moved back to log; empty keyfile deleted; existing log.migrating blocks; an unparsable group fails its INSERT (tz_identifier NOT NULL), the file is moved back and the valid groups are inserted again at every start | log.c:1202-1289 | sqlite-log.ts:375-431 | fixed | The duplicate-on-restart behaviour is upstream's and kept. Tests: sqlite "a partly failed keyfile migration restores the old log and repeats next start", sqlite "keyfile migration edge cases". |
| Old xfconf /backlog reset at startup | daemon.c:2038-2039 | xfce-notify-daemon.ts | equivalent | See features/daemon.md. |

## Rows, ids, timestamps and time zones

| Feature | Upstream (file:line) | JS port (file:line) | Status | Notes |
| --- | --- | --- | --- | --- |
| Entry id: random v4 UUID, lowercase | log.c:826-828 (g_uuid_string_random) | xfce-notify-log.ts:87 | equivalent | crypto.randomUUID has the same format. Test: sqlite "the pre-0.9 keyfile log migrates..." checks the pattern. |
| Timestamp: microseconds since the Unix epoch, UTC, from g_date_time_new_now_local | daemon.c:1429, log.c:793 | xfce-notify-log.ts:61-69 | fixed | Date.now is in milliseconds; rows logged within one millisecond now get distinct microsecond values, so List paging ("timestamp <") does not skip them. Test: queue "the real-time clock keeps microsecond-distinct timestamps". |
| tz_identifier of new rows: g_time_zone_get_identifier of the local zone: TZ when GLib can load it (constant offset, or a TZif file under TZDIR or /usr/share/zoneinfo), else "UTC" | log.c:798, GLib glib/gtimezone.c:2030-2051, 635-685 | config/guest-zone.ts, sqlite-log.ts, xfce-notify-log.ts:88 | fixed | Was the browser's Intl zone ("America/New_York" in the differential where wasm stored "UTC"). Tests: queue "new rows use the GLib local zone...", sqlite "local zone for new rows is TZ only when the guest can load it". |
| tz_identifier on read: a stored zone GLib cannot load falls back to the local zone in Get/List | log.c:549-555 | sqlite-log.ts:434-449 | fixed | Test: sqlite "List, unread, paging and counts...". Fixed-name and POSIX month/week/weekday rule strings are parsed; Julian-day rules remain unsupported. Named-zone validation parses TZif rather than checking only magic bytes. A guest without TZ but with an /etc/localtime symlink is not followed; the default rootfs has none. |
| Rows outside GDateTime's range (years 1 to 9999) are dropped from List and not found by Get | log.c:546-571 | xfce-notify-log-util.ts:760-762, sqlite-log.ts:221-233 | fixed | LIMIT still counts them, so a page can be short, as upstream. Test: sqlite "List, unread, paging and counts...". |
| expire_timeout and is_read read with sqlite3_column_int (int32 truncation) | log.c:565-566 | sqlite-log.ts:96, 228 | fixed | Test: sqlite "List, unread, paging and counts..." (4294967301 reads as 5; is_read 4294967296 reads as unread but is not matched by "is_read = FALSE"). |
| Actions blob: id NUL label NUL repeated; NULL when there are no actions; a malformed tail is dropped | log.c:486-523, 750-782 | sqlite-log.ts:75-93 | equivalent | Tests: roundtrip "SQLite log roundtrip...", sqlite "the pre-0.9 keyfile log migrates..." (typeof NULL for an empty list). |
| app_name column always NULL from the daemon | daemon.c:1084-1117 | xfce-notify-log.ts:163-169 | equivalent | |
| Entry fields from Notify: app_id is desktop-entry else app_name, summary and body raw (not display-field filtered), icon id, expire timeout after the override rules, actions | daemon.c:1324-1338, 1429-1440 | xfce-notify-daemon.ts:398, 435 | equivalent | |
| Entry ref counting | log-types.c:20-64 | xfce-notify-log-types.ts:7-13 | n/a | JS object ownership. |

## Icon cache

| Feature | Upstream (file:line) | JS port (file:line) | Status | Notes |
| --- | --- | --- | --- | --- |
| Folder $XDG_CACHE_HOME/xfce4/notifyd/icons | log-util.c:188-201 | xfce-notify-log-util.ts:309-311 | equivalent | |
| The daemon never creates the folder; a save into a missing folder fails with a warning and the id is still logged | log-util.c:221-226, 245-250 | xfce-notify-log-util.ts:330-352 | fixed | The port used to mkdir it, so the log viewer showed images the wasm build cannot (only the panel plugin, absent in vibeOS, creates the folder, and clearing the icon cache deletes it). Test: icons "a missing icon folder fails the save but still returns the SHA1 id". |
| image-data: id is SHA1 of g_variant_get_data_as_bytes, hex, file <id>.png written only if absent | log-util.c:211-230 | xfce-notify-log-util.ts:353-366 | equivalent | Tests: roundtrip "history icon cache matches GLib GVariant SHA1...", glib "image-data hints of any type hash the GVariant normal form". |
| image-data that GdkPixbuf rejects (bad length, depth other than 8) still gets the hash id, no file | log-util.c:216-230, 84-90 | xfce-notify-log-util.ts:353-366 | fixed | Returned null before. Test: icons "well-typed image data that GdkPixbuf rejects is hashed but not saved". |
| image-data hint of another GVariant type is hashed as received | log-util.c:216-217 | xfce-notify-log-util.ts:128-299, 353-366 | fixed | General GVariant normal-form serializer, byte-identical to libglib for 19 types. The daemon still passes undefined for such a hint; the call site change is in the report. Tests: icons "well-typed image data..." (signature s case), glib "image-data hints of any type...". |
| Pixbuf validation for the saved PNG | log-util.c:58-105, gdk-pixbuf gdk-pixbuf-data.c:59-89 | xfce-notify-log-util.ts:22-36 | gap | Stricter than upstream: channels must equal 3 or 4 by has_alpha, rowstride >= width * channels, at most 32 MiB. Upstream would read past the buffer for has_alpha with 3 channels. Shared with the popup path (daemon agent). Only malformed hints differ, and the log id is the same. |
| PNG encoding | log-util.c:223 (gdk_pixbuf_save) | xfce-notify-log-util.ts:60-86 | equivalent | Different encoder bytes, same pixels; the file name (the id) is identical. |
| image-path in /tmp (g_path_get_dirname == "/tmp") copied as <sha1 of bytes>.png, other paths stored verbatim | log-util.c:231-261 | xfce-notify-log-util.ts:367-383, 315-321 | fixed | /tmp//x and /tmp/ now count as /tmp; an unreadable /tmp file gives a NULL icon id instead of an exception. Test: icons "/tmp images follow g_path_get_dirname...". |
| app_icon, then the desktop file Icon | log-util.c:262-274, 152-186 | xfce-notify-log-util.ts:384-385, 100-106 | gap | Exact desktop id lookup matches. The fallback when <id>.desktop is missing uses a substring match over garcon entries instead of g_desktop_app_info_search ranking; garcon does not expose GIO's search index. |
| Icon cache size and clearing | log-util.c:277-353 | config | n/a | Settings dialog side. |

## Write queue and signals

| Feature | Upstream (file:line) | JS port (file:line) | Status | Notes |
| --- | --- | --- | --- | --- |
| Writes queued in order and applied in a g_idle_add source after the method reply | log.c:1157-1164 | xfce-notify-log.ts:248-264 | fixed | Was a microtask that also waited for a guest file round trip per item, so RowAdded arrived after later NotificationClosed signals (differential "close signals"). Items now run synchronously on one in-memory connection in the next macrotask, and the file is written in the background. Test: queue "RowAdded and Truncated follow each Notify before the effects of later calls". |
| Reads see every write queued before them | log.c (synchronous reads; the idle queue has run before the next D-Bus call) | xfce-notify-log.ts:103-113, 208-227 | fixed | HasUnread right after MarkAllRead returned true and List after Clear returned rows (differential). Test: queue "MarkAllRead emits nothing and reads see every earlier write". |
| A signal only when sqlite3_changes() > 0 after the item | log.c:1138-1141 | xfce-notify-log.ts:208-227, sqlite-log.ts:451-484 | equivalent | |
| RowAdded(s id) after each insert | log.c:1068-1072, daemon-log.c:352-355 | xfce-notify-log.ts:193-203 | equivalent | |
| RowChanged(s id) after MarkRead of an existing id, also when it was already read (UPDATE counts matched rows) | log.c:1075-1083 | xfce-notify-log.ts:198 | equivalent | Test: sqlite "Truncate takes the no-LIMIT-DELETE fallback..." (already-read row). |
| MarkAllRead emits no signal at all | log.c:1080-1083 (string GValue left uninitialized), GLib gobject/gsignal.c:3159-3170 (g_signal_emitv type check fails, returns) | xfce-notify-log.ts:196-198 | fixed | The port emitted RowChanged(""), which the wasm daemon never does (differential "log signals"). daemon-log.c:358-360 would map NULL to "" but is never reached. Tests: queue "MarkAllRead emits nothing...", model "history queue, retry, unread and paging preserve write order". |
| RowDeleted(s id) after Delete of an existing id | log.c:1086-1091 | xfce-notify-log.ts:199 | equivalent | |
| Cleared() after Clear when rows existed | log.c:1092-1095 | xfce-notify-log.ts:199 | equivalent | Test: sqlite "Truncate takes the no-LIMIT-DELETE fallback..." (Clear on an empty log is silent). |
| Truncated(u entries_to_keep): the requested count, not the rows kept | log.c:1098-1102 | xfce-notify-log.ts:200 | equivalent | |
| Truncate uses the fallback (DELETE ... LIMIT fails to prepare): read n + 1 newest rows, delete rows older than the n-th; nothing run when there are at most n rows | log.c:970-1011 | sqlite-log.ts:491-503 | fixed | The port's single DELETE matched the deleted rows but not the signal rule below. Test: sqlite "Truncate takes the no-LIMIT-DELETE fallback...". |
| Truncated is emitted when nothing was deleted if the previous statement changed rows (stale sqlite3_changes), so every logged notification gives RowAdded then Truncated(1000) | log.c:1003-1005, 1138 | sqlite-log.ts:262-265, 476 | fixed | The differential showed Truncated(1000) after every RowAdded in wasm only. n + 1 wraps as a guint (keep 4294967295 runs nothing) and LIMIT binds as int. Tests: sqlite "Truncate takes the no-LIMIT-DELETE fallback...", sqlite "XfceNotifyLog emits RowAdded then Truncated...", queue "RowAdded and Truncated follow each Notify...". |
| Ties at the n-th timestamp survive Truncate | log.c:994-998 | sqlite-log.ts:497-499 | equivalent | Test: sqlite "Truncate takes the no-LIMIT-DELETE fallback...". |
| Empty id to MarkRead/Delete is dropped (g_return_if_fail) | log.c:863, 922 | xfce-notify-log.ts:172-183 | fixed | Test: queue "Log replies: ... empty ids ...". |
| Failed write: warning, no signal | log.c:1116-1137 | xfce-notify-log.ts:212-221 | equivalent | |
| Signals on D-Bus: path /org/xfce/Notifyd, interface org.xfce.Notifyd.Log, broadcast | daemon-log.c:352-375, 382-385 | xfce-notify-daemon-log.ts:31-35 | equivalent | |

## What gets logged (daemon policy)

| Feature | Upstream (file:line) | JS port (file:line) | Status | Notes |
| --- | --- | --- | --- | --- |
| /notification-log (default false) gates logging | daemon.c:236-240, 1410 | xfce-notify-daemon.ts:430 | equivalent | |
| /log-level: 0 not-fully-shown (DND on or display fields not full), 1 always | daemon.c:1384-1391 | xfce-notify-daemon.ts:418-421 | equivalent | |
| /log-level-apps: 0 all, 1 except muted, 2 only muted | daemon.c:1393-1403 | xfce-notify-daemon.ts:422-426 | equivalent | |
| /applications/excluded-from-log by app id | daemon.c:1415, 1829-1836, 1980-1983 | xfce-notify-daemon.ts:431 | equivalent | |
| transient hint never logged | daemon.c:1281-1285, 1414 | xfce-notify-daemon.ts:431 | equivalent | |
| Replacement logged only when summary, body or icon id changed; the popup keeps the first log id | daemon.c:1422-1428, 1504-1521 | xfce-notify-daemon.ts:434-438, 465-468 | equivalent | Dismissing a replaced popup marks the original entry read, as upstream. |
| /log-max-size-enabled (default true) and /log-max-size (default 1000): Truncate after each insert when the gint value is > 0 | daemon.c:254-266, 1119-1121, 1431; common.c:208-215 | xfce-notify-daemon.ts:309-314  | fixed | The daemon compares (logMaxSize | 0) > 0, so values above 2147483647 skip truncation as the gint read does. Test: model.test.mjs "the icon cache gets the image-data hint as sent, and log-max-size is a signed int". |
| Mark read on dismiss (close reason 2) | daemon.c:749-755 | xfce-notify-daemon.ts:274 | equivalent | RowChanged then follows NotificationClosed, as in the differential. |
| Icon id for the log computed only when logging | daemon.c:1417-1420 | xfce-notify-daemon.ts:432  | fixed | The daemon passes the raw image-data variant of any type to cacheIcon. Test: model.test.mjs "the icon cache gets the image-data hint as sent, and log-max-size is a signed int". |

## org.xfce.Notifyd.Log methods

| Feature | Upstream (file:line) | JS port (file:line) | Status | Notes |
| --- | --- | --- | --- | --- |
| Introspection: methods, argument names and types, signals | dbus.xml:1-99 | xfce-notify-daemon-log.ts:85-110 | equivalent | The differential "introspect xfce" step matches. |
| Entry struct (sxssssssa(ss)ib): id, timestamp us, tz id, app id, app name, icon id, summary, body, actions, expire timeout, is read; NULL strings as "" | daemon-log.c:150-173 | xfce-notify-daemon-log.ts:15-24 | equivalent | Test: queue "Log replies: entry tuple order...". |
| Get(s id) -> (sxssssssa(ss)ib) | daemon-log.c:176-200, log.c:583-610 | xfce-notify-daemon-log.ts:39-44, sqlite-log.ts:354-358 | equivalent | |
| Get of an unknown id: org.gtk.GDBus.UnmappedGError.Quark._g_2dio_2derror_2dquark.Code1 "Log entry not found" (G_IO_ERROR_NOT_FOUND, no D-Bus mapping for the GIO domain) | daemon-log.c:183-184 | xfce-notify-daemon-log.ts:29, 42 | equivalent | Test: queue "Log replies...". |
| Any method with the log unavailable: ...Code0 "Log is unavailable" (G_IO_ERROR_FAILED) | daemon-log.c:178-179 and each handler | xfce-notify-daemon-log.ts:28 | equivalent | Test: queue "Log replies..." (all nine methods). |
| Storage errors in reads give the empty result, not a D-Bus error | log.c:668-670, 698-700, 741-743 | xfce-notify-log.ts:103-113 | fixed | Errors used to surface as org.freedesktop.DBus.Error.Failed. Test: queue "storage read errors give the empty upstream results". |
| List(s start_after_id, u count, b only_unread) -> a(...): newest first; "" means from the newest | daemon-log.c:202-239, log.c:612-676, 397-403 | xfce-notify-daemon-log.ts:45-50, sqlite-log.ts:235-247 | equivalent | Runs the upstream statements on the same SQLite version, so ties keep SQLite's order. Test: sqlite "List, unread, paging and counts...". |
| List paging: rows strictly older than the start row's timestamp, so rows tied with it are skipped | log.c:399, 403 | sqlite-log.ts:240-245 | equivalent | Test: sqlite "List, unread, paging and counts...". |
| List with an unknown start_after_id returns an empty list | log.c:624-646 | sqlite-log.ts:242-243 | equivalent | |
| List with count 0 returns an empty list; counts above 2147483647 bind as a negative LIMIT (no limit) | log.c:619, 649-651 | sqlite-log.ts:99, 236-237 | fixed | Test: sqlite "List, unread, paging and counts...". |
| only_unread uses "is_read = FALSE" | log.c:401, 403 | sqlite-log.ts:57-60 | equivalent | |
| HasUnread() -> b | daemon-log.c:241-252, log.c:688-705 | xfce-notify-daemon-log.ts:51-54, sqlite-log.ts:360 | equivalent | |
| GetAppIdCounts() -> a{su}: GROUP BY app_id, count(app_id) so NULL app ids give "" with 0, a later "" group replaces it | daemon-log.c:254-286, log.c:726-748 | sqlite-log.ts:364-368 | fixed | The port counted every row in JS. Order is GHashTable order upstream and GROUP BY order here; a dict, so not meaningful. Test: sqlite "List, unread, paging and counts...". |
| MarkRead(as ids), MarkAllRead(), Delete(as ids), Truncate(u entries_to_keep), Clear(): queue the write, reply at once with no value | daemon-log.c:288-350 | xfce-notify-daemon-log.ts:59-83 | equivalent | |
| Method argument type errors | GDBus skeleton | notifyd-bus.ts | n/a | Bus dispatch, daemon agent's table. |
| Interface exported on /org/xfce/Notifyd after org.xfce.Notifyd is acquired | daemon-log.c:377-421, daemon.c:546-565 | notifyd-bus.ts:110 | equivalent | |

## Status counts

equivalent 45, fixed 21, gap 8, n/a 5.
