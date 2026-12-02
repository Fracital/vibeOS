# Thunar feature table

Every user-visible feature of the wasm Thunar (upstream Thunar 4.21.7, commit c5787ce8) and its
state in the JS port behind `native-thunar=1`. A port goes default-on only when every row whose
wasm column is reachable is `done`.

Sources and conventions:

- Upstream paths are relative to `/home/dev/src/xfce-demo/upstream/thunar` (read only). A bare
  file name such as `thunar-window.c:684` is in `thunar/`. Plugin files keep their directory.
- JS paths are relative to `src/xfce/thunar/` unless they start with `src/`.
- Build flags come from `wasm/xfce/thunar-wasm/build-thunar-wasm.sh:173-180`: `-Dx11=disabled
  -Dsession-management=disabled -Dgio-unix=enabled -Dgudev=disabled -Dlibcanberra=disabled
  -Dlibnotify=disabled -Dpolkit=disabled -Dterminal=disabled -Dgexiv2=disabled -Dpcre2=disabled
  -Dthunar-apr=enabled -Dthunar-sbr=enabled -Dthunar-wallpaper=enabled -Dthunar-tpa=disabled`.
  Only `thunar/thunar.js` and the apr, sbr and wallpaper plugin objects are linked (`:68-72`,
  `:196`); `plugins/thunar-uca` (the external uca module) and `plugins/thunar-sendto-email` are
  not linked or staged. The in-tree custom actions (`thunar-uca-*.c`, `thunar-uca/`) are built.
- The wasm runtime has no GVfs. GIO then supports only the `file` scheme, so
  `thunar_g_vfs_is_uri_scheme_supported` (thunar-gio-extensions.c) is false for trash, recent,
  computer, network and sftp, and `thunar_g_vfs_metadata_is_supported`
  (thunar-gio-extensions.c:1588) is false. No tumbler thumbnailer runs on the session bus, and the
  staged system default sets `misc-thumbnail-mode` to Never (build-thunar-wasm.sh:268-275).

wasm column:

- `built`: compiled and reachable by a user.
- `built, fails`: the UI is shown, the operation ends in an error dialog in the wasm build
  (missing GVfs backend or missing helper program). The JS port must show the same result.
- `hidden`: compiled, but upstream hides the UI in this runtime (GVfs scheme or metadata check).
- `no service`: compiled, depends on a session service vibeOS does not run (tumbler).
- `not built`: compiled out by a build flag or not linked.
- `not upstream`: listed because the task asked for it; upstream has no such feature.

JS column: `done`, `partial` (the evidence says what is missing), `missing`, or `n/a` for rows that
are `hidden`, `not built` or `not upstream`.

## Summary

Incremental audit through 2026-12-02. GApplication, D-Bus, selected window actions, the preferences dialog, the file
properties dialog, the application chooser, the bulk renamer and the context menus (thunar-menu.ts, tests/menu.test.mjs) updated against
the implementation and tests. Other historical rows still need review.

319 rows. 286 are reachable in the wasm build (built, built fails or no service); 33 are `n/a`
(18 hidden, 12 not built, 3 not upstream). Grouped xfconf rows in section 8 count once each.

| Section | done | partial | missing | n/a | rows |
| --- | --- | --- | --- | --- | --- |
| 1. Command line, launchers, lifecycle | 9 | 5 | 1 | 2 | 17 |
| 2. D-Bus | 6 | 19 | 3 | 1 | 29 |
| 3. Window menus, accelerators, context menus | 14 | 37 | 36 | 9 | 96 |
| 4. Toolbar, location bar, side pane, statusbar, tabs, split, search | 11 | 5 | 16 | 2 | 34 |
| 5. Views | 10 | 9 | 6 | 5 | 30 |
| 6. Dialogs | 20 | 20 | 21 | 11 | 72 |
| 7. File operations | 3 | 9 | 6 | 1 | 19 |
| 8. Configuration and files | 5 | 3 | 12 | 2 | 22 |
| Total | 78 | 107 | 101 | 33 | 319 |

Of the 286 reachable rows, 77 (27%) are done and 108 partial. In section 6 the JS has the preferences dialog,
the file properties dialog without the thunar-apr pages, the application chooser (Open With and Set Default
Application, without an association service that can write), the bulk renamer, the Select by Pattern, Error,
Create and Rename dialogs and a 3-button conflict dialog; progress, custom actions and the editors have no code.

Largest missing groups, in the order a user who opens Thunar from the vibeOS desktop hits them:

1. D-Bus service and application lifecycle. The vibeOS xfdesktop port opens folders through
   `org.freedesktop.FileManager1.ShowFolders` and runs launch, execute, rename, delete, trash,
   properties, Open With and drag and drop through `org.xfce.FileManager` and `org.xfce.Trash`
   (`src/xfce/xfdesktop/file-utils.ts:344-347, 582-660`). The GApplication primary owns the bus names and dispatches the methods; remaining dialog and job handlers validate requests but report the unported operation.
   Needs: thunar-dbus-service.c (1721 lines), the rest of thunar-application.c (3209).
2. Context menus for files, folders, empty area, tabs, side pane, location buttons, statusbar and
   toolbar are built as upstream (thunar-menu.ts); the actions behind Execute, Edit Launcher, Send
   To, Make Link, Duplicate, custom actions, Set as wallpaper, templates, Detach Tab, the bookmark
   edits and the editors still report the missing piece. Needs: the rest of
   thunar-action-manager.c (3701), thunar-sendto-model.c (349), thunar-uca-context.c and the
   uca command substitution, plugins/thunar-wallpaper.
3. Delete, Move to Trash, Duplicate, Make Link, Undo and Redo, the progress window and the full
   replace dialog. Needs: thunar-io-jobs.c (2330), thunar-transfer-job.c (1893),
   thunar-job.c (1422), thunar-simple-job.c (223), thunar-io-jobs-util.c (194),
   thunar-io-scan-directory.c (238), thunar-deep-count-job.c (425), thunar-job-operation.c
   (792), thunar-job-operation-history.c (596), thunar-progress-dialog.c (449),
   thunar-progress-view.c (783), the job dialogs of thunar-dialogs.c (1408).
4. Drag and drop between views, side pane, location buttons, tabs and other windows. Needs:
   thunar-dnd.c (283), the DnD parts of thunar-standard-view.c, thunar-details-view.c (1910),
   thunar-abstract-icon-view.c (744), thunar-shortcuts-view.c, thunar-tree-view.c (2237),
   thunar-location-button.c (1042).
5. Properties dialog, permissions and Open With Other Application. Needs:
   thunar-properties-dialog.c (2273), thunar-permissions-chooser.c (1463), thunar-size-label.c
   (614), thunar-emblem-chooser.c (669), thunar-user.c (744), thunar-chooser-dialog.c (1412),
   thunar-chooser-button.c (595), thunar-chooser-model.c (437), plugins/thunar-apr (1941 in 6
   files), thunarx-property-page.c (355), thunarx-property-page-provider.c (140),
   thunarx-provider-factory.c (409).
6. Side pane: tree pane (Ctrl+E), side pane toggles, bookmark add, rename, remove and reorder,
   devices with eject, disk usage bar. Needs: thunar-tree-pane.c (297), thunar-tree-view.c
   (2237), thunar-tree-model.c (1808), thunar-shortcuts-pane.c (429), thunar-side-pane.c (123),
   thunar-shortcuts-icon-renderer.c (335), thunar-shortcuts-name-renderer.c (508),
   thunar-device.c (975), thunar-device-monitor.c (780), the rest of thunar-shortcuts-model.c
   (2555).
7. Search (Ctrl+F), split view (F3), New Window, Detach Tab, tab menus and window geometry.
   Needs: the search, split, tab and geometry parts of thunar-window.c (7551), the search parts
   of thunar-tree-view-model.c (3555) and thunar-path-entry.c (1602),
   `thunar_io_jobs_search_directory` in thunar-io-jobs.c.
8. Preferences dialog: ported; the Shortcuts tab needs Thunar's accel map (accels.scm load,
   save and key dispatch, thunar-application.c:840-891).
9. Bulk renamer: ported with its 6 built renamers (thunar-renamer-*.ts, thunar-sbr-*.ts,
   thunarx-renamer.ts). Missing: drag and drop into the file list (vgtk tree view), the
   standalone dialog without a Thunar window, and the open and send to sections of its
   context menu (thunar-action-manager.c).
10. Custom actions (menu entries, toolbar items, Configure custom actions dialog and editor).
    Needs: thunar-uca-provider.c (106), thunar-uca-plugin.c (109), thunar-uca-chooser.c (254),
    thunar-uca-editor.c (894) with thunar-uca-editor.ui, thunar-uca/thunar-uca-model.c (1616),
    thunar-uca/thunar-uca-base-provider.c (614), thunar-uca/thunar-uca-context.c (139),
    thunarx-menu-provider.c (301), thunarx-menu-item.c (424), thunarx-menu.c (157).
11. Toolbar, context menu and column editors. Needs: thunar-toolbar-order-editor.c (665),
    thunar-context-menu-order-editor.c (530), thunar-context-menu-order-model.c (929),
    thunar-order-editor.c (361), thunar-column-order-editor.c (337).
12. Smaller dialogs and plugins: Create Document templates, About, Help, Set as wallpaper,
    launcher and script prompts. Needs: the rest of thunar-dialogs.c (1076-1200, 1303-1408), the
    templates part of thunar-action-manager.c (2804-3104), plugins/thunar-wallpaper (488 in 2
    files).

## 1. Command line, launchers and application lifecycle

| Feature | Upstream | wasm | JS | Evidence |
| --- | --- | --- | --- | --- |
| `-B`, `--bulk-rename`: open the bulk rename dialog for the given files | thunar-application.c:92, 626-635, 1792 | built | partial | thunar-application.ts:402-416 resolves the files and runs the standalone dialog in the topmost window (app-bulk-rename, thunar-window.ts:436); application-gapp.test.mjs; without any Thunar window it fails NOT_SUPPORTED ("The bulk rename dialog without a Thunar window", thunar-application.ts:414) where upstream maps the dialog as its own toplevel |
| `-w`, `--window`: force a new window (there is no `-n` or `--new-window`) | thunar-application.c:93, 598, 1665-1790 | built | done | GApplication forces a new window even with misc-open-new-window-as-tab; dbus-handlers.test.mjs |
| `--daemon`: keep a primary instance without windows | thunar-application.c:94, 611-616, 1526-1541 | built | done | Primary hold without windows and remote quit tested in application-gapp.test.mjs |
| `-q`, `--quit`: quit the running instance | thunar-application.c:96, 604-609 | built | done | Remote quit releases the primary and bus names; application-gapp.test.mjs and browser smoke |
| `-V`, `--version`: print version and exit | thunar-application.c:97, 558-575 | built | done | Exact local output without registering; application-gapp.test.mjs |
| `--sm-client-id` (hidden) | thunar-application.c:95, 462 | not built (session management disabled, build-thunar-wasm.sh:176) | n/a | parsed and ignored (thunar-application.ts:22-27) |
| `--gapplication-service` (GLib option used by the 3 D-Bus `.service` files) | org.xfce.Thunar.service.in:3, org.xfce.FileManager.service.in:3, org.xfce.Thunar.FileManager1.service.in:3 | built | done | D-Bus activation of the primary is tested in application-gapp.test.mjs |
| Positional URLs and files: folders open, a file opens its parent and is selected, relative names resolve against the caller's cwd, an error dialog names the bad argument | thunar-application.c:601, 638-642, 1886-1987, 2035-2126 | built | partial | GApplication resolves caller cwd, opens folders and selects files in parent; bad arguments report to stderr instead of a standalone error dialog |
| No argument opens the caller's cwd | thunar-application.c:591, 638 | built | done | processFilenames defaults to dot relative to the command line cwd |
| Restore tabs of both split panes on the first window (`last-restore-tabs`, `last-tabs-left/right`, `last-focused-tab-left/right`) | thunar-application.c:644-717 | built | missing | specs only (thunar-preferences.ts:25-29); `ThunarWindowTabs.getDirectories` (thunar-window-tabs.ts:70) is never saved |
| Single instance: a second `thunar` call is forwarded to the primary over GApplication | thunar-application.c:355, 580-731 | built | done | Remote GApplication dispatch and primary-owned windows verified in application-gapp.test.mjs and browser smoke |
| `misc-open-new-window-as-tab`, `misc-open-new-windows-in-split-view`, `misc-always-enable-split-view` on window creation | thunar-application.c:1689, 1746, 1753 | built | partial | Tab preference and forced new window tested; split view preferences still missing |
| thunar.desktop actions: Home, Computer (`computer:///`), Trash (`trash:///`) | thunar.desktop.in:13-25 | Home built; Computer and Trash built, fails | partial | Home works through argv; Computer and Trash show no upstream error dialog (thunar-application.c:2082-2086) |
| thunar-bulk-rename.desktop (`thunar --bulk-rename %F`) | thunar-bulk-rename.desktop.in:6 | built | partial | goes through `-B` (row above): works while a Thunar window is open, otherwise NOT_SUPPORTED |
| thunar-settings.desktop (runs the `thunar-settings` script, which calls DisplayPreferencesDialog) | thunar/thunar-settings, thunar/thunar-settings.desktop.in:6 | built, fails (desktop file staged at build-thunar-wasm.sh:254, script not staged, :298) | done | the script is missing from the session in both builds, so the launch fails the same way; the DisplayPreferencesDialog it would call is ported (row in section 2) |
| Root account warning bar | thunar-window.c:1097 | hidden (the guest user is not root) | n/a | |
| Application CSS (location buttons, sidebar, standard view, split pane, drop highlight) | thunar-application.c:754-781 | built | done | thunar-application-css.ts:17 |

## 2. D-Bus

`org.xfce.FileManager`, `org.xfce.Trash` and `org.xfce.Thunar` are exported on
`/org/xfce/FileManager` (thunar-dbus-service-infos.xml, cited as `xml:`),
`org.freedesktop.FileManager1` on `/org/freedesktop/FileManager1`
(thunar-dbus-freedesktop-interfaces.xml). The JS keeps every signature in `interfaces`
(thunar-dbus-service.ts:11-140) and a dispatcher in `exportOnConnection`
(thunar-dbus-service.ts:177-270) that refuses to start without handlers (:189). The GApplication primary now exports the dispatcher; unported dialog and job operations return errors rather than reporting success. Callers in the vibeOS xfdesktop port are named where they
exist.

| Feature | Upstream | wasm | JS | Evidence |
| --- | --- | --- | --- | --- |
| Bus names org.xfce.FileManager, org.freedesktop.FileManager1, org.xfce.Thunar | thunar-application.c:403-422, 1474 | built | done | GApplication service requests all three names; owner acquisition and release tested |
| Introspection, Peer and Properties on both object paths | gdbus generated skeletons | built | partial | Dispatcher and actual D-Bus introspection tested; complete GDBus surface differential pending |
| FileManager.DisplayApplicationChooserDialog(uri, open, preselect_default_checkbox, display, startup_id) | xml:49; thunar-dbus-service.c:464 | built | partial | thunar-application.ts:478-482 asks the topmost window (app-chooser-dialog, thunar-window.ts:344-355), which shows a non-modal chooser and answers once it is shown, as upstream replies after gtk_widget_show; tests/dbus-handlers.test.mjs. Without a Thunar window (daemon) it fails with "A Thunar dialog without a Thunar window" where upstream opens a standalone dialog; the dialog's limits are in the section 6 chooser rows |
| FileManager.DisplayFolder(uri, display, startup_id) | xml:67; thunar-dbus-service.c:500 | built | done | Actual D-Bus handler opens a window; error and display cases tested |
| FileManager.DisplayFolderAndSelect(uri, filename, display, startup_id) | xml:93; thunar-dbus-service.c:536 | built | done | D-Bus handler opens parent and selects child; invalid arguments and selection tested |
| FileManager.DisplayFileProperties(uri, display, startup_id) | xml:110; thunar-dbus-service.c:594 | built | partial | thunar-application.ts:478-482 asks the topmost window (thunar-window.ts:393-405), which shows the dialog without the Highlight tab and answers at once; tests/dbus-handlers.test.mjs. Upstream maps a standalone dialog the application holds; here it is transient for the window and a daemon without windows answers "A Thunar dialog without a Thunar window" |
| FileManager.Launch(uri, display, startup_id) | xml:126; thunar-dbus-service.c:639 | built | partial | Folder and executable launch tested; with an association service a file without a handler (or with a file manager handler) shows the chooser through the topmost window (thunar-application-host.ts:224-230; dbus-handlers.test.mjs); the session has no association service, so files go to the launcher's default handler; insecure launcher dialog pending |
| FileManager.Execute(working_directory, uri, files, display, startup_id) | xml:145; thunar-dbus-service.c:672 | built | partial | Local desktop entry and executable dispatch tested; insecure launcher dialog missing |
| FileManager.DisplayPreferencesDialog(display, startup_id) | xml:162; thunar-dbus-service.c:730 | built | partial | thunar-application.ts:481 runs the dialog through the topmost window (app-preferences-dialog, thunar-preferences-dialog.ts:564) and replies once it is sent, as upstream replies after gtk_widget_show; dbus-handlers.test.mjs. Without a Thunar window (daemon) it fails with "A Thunar dialog without a Thunar window" where upstream opens a standalone dialog |
| FileManager.CopyTo(working_directory, source_filenames, target_filenames, display, startup_id) | xml:181; thunar-dbus-service.c:1303 | built | partial | Job queued and the call returns at once (thunar_application_launch); explicit-target copy in thunar-transfer-job.ts copyTo; tests/trash-copy-to.test.cjs, dbus-handlers.test.mjs. No progress dialog; a job error goes to stderr (no standalone error dialog) |
| FileManager.CopyInto | xml:203; thunar-dbus-service.c:1333 | built | partial | Job queued, returns at once; collect_and_launch targets and descendant drop; no progress dialog, job errors to stderr |
| FileManager.MoveInto | xml:225; thunar-dbus-service.c:1364 | built | partial | Job queued, returns at once; no progress dialog, job errors to stderr |
| FileManager.LinkInto | xml:247; thunar-dbus-service.c:1395 | built | partial | Job queued, returns at once; no progress dialog, job errors to stderr |
| FileManager.UnlinkFiles (confirm, then delete) | xml:268; thunar-dbus-service.c:1425 | built | partial | Upstream Attention confirmation (transient for the topmost window) then the unlink job, children before folders; with no Thunar window it reports NOT_SUPPORTED; no progress dialog |
| FileManager.LaunchFiles | xml:289; thunar-dbus-service.c:983 | built | partial | Handler validates and processes names; application association and launch dialogs pending |
| FileManager.RenameFile (rename dialog) | xml:305; thunar-dbus-service.c:1036 | built | partial | Window rename dialog for any file, reply after the dialog closes; the .desktop launcher question and the no-window case are missing |
| FileManager.CreateFile(parent_directory, content_type, display, startup_id) | xml:322; thunar-dbus-service.c:1073 | built | partial | Window create dialog (Create New Folder / Create New File), reply after the dialog closes; no-window case missing |
| FileManager.CreateFileFromTemplate | xml:339; thunar-dbus-service.c:1115 | built | missing | signature only (:76) |
| Trash.DisplayTrash (opens `trash:///`) | xml:369; thunar-dbus-service.c:772 | built, fails (no GVfs) | missing | signature only (:87); called by file-utils.ts:615 |
| Trash.EmptyTrash | xml:385; thunar-dbus-service.c:811 | built, fails (no GVfs) | partial | Empty Trash confirmation as upstream; the confirmed job fails like the wasm build (no trash backend) but reports to stderr instead of an error dialog |
| Trash.MoveToTrash(filenames, display, startup_id) (GLib local trash) | xml:404; thunar-dbus-service.c:845 | built | partial | GLib 2.84 home trash (info/NAME.trashinfo then rename, get_unique_filename) after the `misc-confirm-move-to-trash` question of thunar_application_trash_files; tests/trash-copy-to.test.cjs. Files outside the home folder fail NOT_SUPPORTED; job errors to stderr |
| Trash.QueryTrash() -> full | xml:418; thunar-dbus-service.c:912 | built | missing | signature only (:99); called by src/xfce/xfdesktop/file-icons/xfdesktop-special-file-icon.ts:15 |
| Trash.TrashChanged signal (trash folder monitor) | xml:430; thunar-dbus-service.c:393-462 | hidden (the trash folder cannot be monitored without GVfs) | n/a | emitter exists (thunar-dbus-service.ts:260-262) |
| Thunar.BulkRename(working_directory, filenames, standalone, display, startup_id) | xml:472; thunar-dbus-service.c:937 | built | partial | thunar-application.ts:402-416; the topmost window shows the dialog and the call returns once it is shown (thunar-window.ts:436-449); standalone flag and cwd default tested in dbus-handlers.test.mjs; without any Thunar window it fails NOT_SUPPORTED ("The bulk rename dialog without a Thunar window", thunar-application.ts:414) where upstream maps the dialog as its own toplevel |
| Thunar.Terminate() | xml:485; thunar-dbus-service.c:1514 | built | done | Handler invokes GApplication quit |
| FileManager1.ShowFolders(URIs, StartupId) | thunar-dbus-freedesktop-interfaces.xml:23; thunar-dbus-service.c:1532 | built | done | Handler skips invalid paths, opens valid folders; dbus-handlers.test.mjs |
| FileManager1.ShowItems | thunar-dbus-freedesktop-interfaces.xml:27; thunar-dbus-service.c:1573 | built | done | Handler opens and selects items, reports first error; dbus-handlers.test.mjs |
| FileManager1.ShowItemProperties | thunar-dbus-freedesktop-interfaces.xml:31; thunar-dbus-service.c:1631 | built | partial | as DisplayFileProperties, with the files that load (thunar-dbus-service.ts:631-639); tests/dbus-handlers.test.mjs |
| GApplication on `/org/xfce/Thunar`: org.gtk.Application (Activate, Open, CommandLine), org.gtk.Actions (no actions), org.freedesktop.Application | thunar-application.c:315-320, 355, 736-749 (GLib gapplicationimpl-dbus) | built | partial | Remote command line and service activation tested; full standard interface differential pending |

## 3. Window menus and accelerators

Menubar menus are rebuilt on every open (thunar-window.c:1510-1813). The JS menubar is a flat list
per menu (thunar-window.view.ts:33-40) without mnemonics, accelerator labels, icons, separators,
radio items or statusbar tooltips. Keyboard accelerators are a fixed table in
thunar-window.view.ts:309-339; upstream accelerators come from the GtkAccelMap and are user
editable.

### File menu (thunar-window.c:1510-1536)

| Feature | Upstream | wasm | JS | Evidence |
| --- | --- | --- | --- | --- |
| New Tab (Ctrl+T) | thunar-window.c:668, 3937 | built | done | thunar-window.view.ts:34, 315; thunar-window.ts:218-222 |
| New Window (Ctrl+N) | thunar-window.c:669, 3950 | built | partial | Primary-owned window inherits history and visible anchor; source tests and Firefox DPR2 window mapping pass; exact visual scroll parity pending |
| Open (Ctrl+O), labelled `Open With "app"` for files and "Open With Default Applications" for several files | thunar-action-manager.c:325, 3412-3480 | built | partial | thunar-window.view.ts:34 and thunar-window.ts:254-256 open the selection; no Ctrl+O, no application label, the item is always listed |
| Open in New Tab (Ctrl+Shift+P) | thunar-action-manager.c:328, 1487 | built | partial | Selected directories opened with follow-preference tab behavior; source tests pass; browser and menu parity pending |
| Open in New Window (Ctrl+Shift+O) | thunar-action-manager.c:329, 1503 | built | partial | Selected directories open in the same primary; confirmation, cancellation and stale replies tested; final browser validation pending |
| Open With submenu (every application for the type) | thunar-action-manager.c:3358, 3496-3510 | built | partial | thunar-window.view.ts:212-214, 373-377 and thunar-window.ts:257-270 list and launch apps; for one selected file the submenu ends with a separator, "Open With Other Application...", a separator and "Set Default Application..." (thunar-window.view.ts:388-401, thunar-window.ts:332-334). No icons, folders excluded (thunar-window.ts:260), the default application stays in the submenu instead of an `Open With "app"` item, and with no application the two entries stay in the submenu instead of the File menu |
| Open With Other Application... | thunar-action-manager.c:331, 1562 | built | partial | thunar-window.view.ts:393-394 and thunar-window.ts:336-343 open the modal chooser (open TRUE) for the one selected file; tests/chooser-dialog.test.mjs. Only in the Open With submenu (see that row); the dialog's limits are in the section 6 chooser rows |
| Set Default Application... | thunar-action-manager.c:332, 1582 | built | partial | thunar-window.view.ts:395-396 and thunar-window.ts:336-343 open the chooser with preselect_default_checkbox; tests/chooser-dialog.test.mjs. Same placement and dialog limits as Open With Other Application... |
| Execute (executables and launchers) | thunar-action-manager.c:326, 3436-3441 | built | missing | no code found |
| Edit Launcher (single `.desktop` file) | thunar-action-manager.c:327, 3209 | built | missing | no code found |
| Open Item Location (search results) | thunar-action-manager.c:330, 1528 | built | missing | no search |
| Send To submenu: Side Pane (Create Shortcut), Desktop (Create Link), removable devices, `Thunar/sendto/*.desktop` | thunar-action-manager.c:336, 2161-2300; thunar-sendto-model.c:135 | built (no sendto `.desktop` files are staged) | missing | no code found |
| Create Folder... (Ctrl+Shift+N) | thunar-action-manager.c:345, 2754 | built | partial | thunar-window.view.ts:34, 330; thunar-window.ts:336-358; dialog title "New Folder..." where upstream uses "New Folder" (thunar-application.c:2270); no undo record |
| Create Document submenu: Empty File and every file in the Templates folder (nested folders, `misc-max-number-of-templates`) | thunar-action-manager.c:346, 2804-3104 | built | partial | only "Create Document: Empty File" (thunar-window.view.ts:34; thunar-window.ts:336-358); no templates submenu |
| Empty Trash (inside the trash) | thunar-action-manager.c:343, 2737 | hidden (no trash scheme) | n/a | |
| Custom actions section | thunar-action-manager.c:2413 | built | missing | no uca code |
| Properties... (Alt+Return) | thunar-action-manager.c:339, 2302 | built | done | menu item and accelerator (thunar-window.view.ts:35, 331); the selection or the current folder, with the Highlight tab (thunar-window.ts:384-392) |
| Detach Tab (sensitive with more than one tab) | thunar-window.c:670, 3996 | built | missing | not listed |
| Close All Windows (Ctrl+Shift+W) | thunar-window.c:673, 4085 | built | missing | not listed |
| Close Tab (Ctrl+W) | thunar-window.c:671, 4106 | built | done | thunar-window.view.ts:34, 316; thunar-window.ts:228-232 |
| Close Window (Ctrl+Q) | thunar-window.c:672, 4150 | built | partial | thunar-window.view.ts:34, 198 close the window; no Ctrl+Q |

### Edit menu (thunar-window.c:1541-1616)

| Feature | Upstream | wasm | JS | Evidence |
| --- | --- | --- | --- | --- |
| Undo (Ctrl+Z) with operation tooltip | thunar-window.c:676, 1554-1560, 4166 | built | missing | item disabled (thunar-window.view.ts:35) |
| Redo (Ctrl+Shift+Z) | thunar-window.c:677, 1561-1567, 4176 | built | missing | item disabled (thunar-window.view.ts:35) |
| Cut (Ctrl+X) | thunar-action-manager.c:362-363, 3105 | built | partial | thunar-window.view.ts:35, 331; thunar-window.ts:359-362; the move is a same-filesystem rename only (thunar-transfer-job.ts:4-5) |
| Copy (Ctrl+C, Ctrl+Insert) | thunar-action-manager.c:360-361, 3125 | built | partial | thunar-window.view.ts:35, 333; no Ctrl+Insert |
| Paste (Ctrl+V, Shift+Insert); "Paste Into Folder" when one folder is selected | thunar-action-manager.c:356-358, 3145-3183 | built | partial | thunar-window.view.ts:35, 334; thunar-window.ts:363-370; no Shift+Insert, no Paste Into Folder |
| Paste Link (no accelerator upstream) | thunar-action-manager.c:359, 3184 | built | partial | labelled "Paste as Link" and bound to Ctrl+Shift+V, which upstream does not have (thunar-window.view.ts:35, 332) |
| Move to Trash (Delete, KP_Delete) | thunar-action-manager.c:350-352, 2655, 2692; thunar-application.c:2849-2911 | built | partial | context menu only: the window asks the application (thunar-application-host.ts:327), which runs thunar_application_trash_files with the `misc-confirm-move-to-trash` question (thunar-application.ts trashFiles); no Edit menu item, no Delete or KP_Delete key |
| Delete (Shift+Delete; listed when `misc-show-delete-action`) | thunar-action-manager.c:353-355, 2672; thunar-application.c:2794-2848 | built | partial | context menu only, listed when `misc-show-delete-action` (TRUE by default without a trash scheme); thunar_application_unlink_files with its confirmation (thunar-application.ts unlinkFiles); no Edit menu item, no Shift+Delete |
| Select all Files (Ctrl+A) | thunar-standard-view.c:501 | built | partial | thunar-window.view.ts:35, 337; labelled "Select All" |
| Select by Pattern... (Ctrl+S) | thunar-standard-view.c:502, 3012 | built | done | thunar-window.ts:386-399; thunar-dialogs.view.ts:57-78; thunar-standard-view.ts:271-277 |
| Invert Selection (Ctrl+Shift+I) | thunar-standard-view.c:503 | built | done | thunar-window.view.ts:35, 335; thunar-standard-view.ts:289-292 |
| Unselect all Files (Escape) | thunar-standard-view.c:504 | built | partial | thunar-window.view.ts:35; labelled "Unselect All", no Escape binding |
| Duplicate | thunar-action-manager.c:341, 2369 | built | missing | no code found |
| Make Link | thunar-action-manager.c:340, 2336 | built | missing | no code found |
| Rename... (F2); several files open the bulk renamer | thunar-action-manager.c:342, 1747-1759, 2578 | built | partial | thunar-window.ts:303-335; thunar-dialogs.view.ts:95-117; several selected files open the bulk renamer (thunar-window.ts:464-471) and the menu item reads "Bulk Rename..." (thunar-window.view.ts:218); no launcher rename choice (thunar-application.c:2195-2200) |
| Restore, Restore and Show (trash) | thunar-action-manager.c:348-349, 2613-2654 | hidden (no trash scheme) | n/a | |
| Remove from Recent | thunar-action-manager.c:344, 2711 | hidden (no recent scheme) | n/a | |
| Configure custom actions... (uca preferences provider) | thunar-uca-provider.c:101 | built | missing | no uca code |
| Preferences... | thunar-window.c:678, 4186 | built | done | thunar-window.view.ts:36 request-preferences opens a new dialog per activation (thunar_window_action_preferences); no accelerator upstream |

### View menu (thunar-window.c:1621-1707)

| Feature | Upstream | wasm | JS | Evidence |
| --- | --- | --- | --- | --- |
| Reload (Ctrl+R, F5, Reload key) | thunar-window.c:681-683, 4210 | built | done | thunar-window.view.ts:36, 323; thunar-standard-view.ts:318 |
| Split View (F3) | thunar-window.c:684, 4239 | built | missing | toolbar item inert (thunar-window.view.ts:44) |
| Switch Focused Split View Pane | thunar-window.c:685, 3220 | built | missing | no split view |
| Location Selector > Buttons Style, Text Style (check items) | thunar-window.c:686-688, 4318-4367 | built | partial | thunar-window.view.ts:36, 200-201 as "Pathbar Style" and "Toolbar Style" at top level, not a submenu |
| Side Pane > Shortcuts (Ctrl+B), Tree (Ctrl+E), Image Preview; F9 toggles the side pane | thunar-window.c:689-693, 2210, 4368-4419 | built | missing | no code found; the shortcuts pane is always shown |
| Statusbar | thunar-window.c:694, 4480 | built | partial | thunar-window.view.ts:36, labelled "Show Statusbar" |
| Menubar (Ctrl+M) | thunar-window.c:695, 4509 | built | partial | thunar-window.view.ts:36, 321, labelled "Show Menubar" |
| Terminal (F4) | thunar-window.c:696-698, 4050 | not built (-Dterminal=disabled) | n/a | |
| Configure Toolbar... | thunar-window.c:699, 4530 | built | missing | no editor |
| Configure context menu... | thunar-window.c:700, 4541 | built | missing | no editor |
| Clear Saved Folder View Settings | thunar-window.c:701, 1671-1676, 4550 | hidden (needs `misc-directory-specific-settings`, which needs GVfs metadata) | n/a | |
| Show Hidden Files (Ctrl+H) | thunar-window.c:702, 5350 | built | done | thunar-window.view.ts:36, 320; thunar-window.ts:379 |
| Show File Highlight | thunar-window.c:703, 1679-1684 | hidden (no GVfs metadata) | n/a | |
| Arrange Items > By Name, Size, Type, Modification Date (Deletion Date in trash), Ascending, Descending, Folders First, Hidden Files Last | thunar-standard-view.c:505-515, 4822-4880 | built | missing | sort only by clicking a details header (thunar-details-view.view.ts:74) |
| Configure Columns... (details view) | thunar-details-view.c:216, 1571 | built | missing | no column editor |
| Expandable Folders (details view) | thunar-details-view.c:217, 1758-1890 | built | missing | no code found |
| Zoom In (Ctrl+plus, Ctrl+KP_Add, Ctrl+equal) | thunar-window.c:704-706 | built | partial | thunar-window.view.ts:36, 327; no KP_Add |
| Zoom Out (Ctrl+minus, Ctrl+KP_Subtract) | thunar-window.c:707-708 | built | partial | thunar-window.view.ts:36, 328; no KP_Subtract |
| Normal Size (Ctrl+0, Ctrl+KP_0) | thunar-window.c:709-710 | built | partial | thunar-window.view.ts:36, 329; no KP_0 |
| Icon View, List View, Compact View (radio, Ctrl+1, 2, 3; icon and compact insensitive while searching) | thunar-window.c:711-713, 4574-4612 | built | partial | thunar-window.view.ts:36, 324-326; plain items labelled "Icon View", "Detailed List", "Compact List", no radio state |

### Go menu (thunar-window.c:1712-1778)

| Feature | Upstream | wasm | JS | Evidence |
| --- | --- | --- | --- | --- |
| Open Parent (Alt+Up), insensitive at `/` | thunar-window.c:722, 4725 | built | done | thunar-window.view.ts:37, 313; thunar-standard-view.ts:310-312 |
| Back (Alt+Left, BackSpace, Back key), sensitive with history | thunar-window.c:734-736, 4753 | built | partial | thunar-window.view.ts:311; no BackSpace or Back key; the menu item ignores history state |
| Forward (Alt+Right, Forward key) | thunar-window.c:737-738, 4775 | built | partial | thunar-window.view.ts:312; no Forward key |
| Computer (`computer:///`) | thunar-window.c:719, 4939 | built, fails ("Failed to browse the computer", :4955) | missing | not listed |
| Home (Alt+Home) | thunar-window.c:717, 4797 | built | done | thunar-window.view.ts:37, 314; thunar-window.ts:271 |
| Desktop (offers to create a missing folder) | thunar-window.c:718, 4926, 4884 | built | missing | not listed |
| Recent | thunar-window.c:720, 1738 | hidden (no recent scheme) | n/a | |
| Trash | thunar-window.c:721, 1740-1766 | hidden (no trash scheme) | n/a | |
| Templates | thunar-window.c:725, 4975 | built | missing | not listed |
| File System | thunar-window.c:716, 5057 | built | done | thunar-window.view.ts:37; thunar-window.ts:400 |
| Browse Network (`network:///`) | thunar-window.c:726, 5165 | built, fails ("Failed to browse the network", :5181) | missing | not listed |
| Open Location... (Ctrl+L, Alt+D) | thunar-window.c:723-724, 5312 | built | partial | thunar-window.view.ts:37, 319; no Alt+D |
| Search for Files... (Ctrl+F, Search key) | thunar-window.c:744-745, 5398 | built | missing | toolbar item inert (thunar-window.view.ts:43) |
| Previous Tab and Next Tab in the Go menu | not upstream (tab context menu only, thunar-window.c:2860-2880) | not upstream | n/a | the JS adds them (thunar-window.view.ts:37); remove for parity |

### Bookmarks and Help menus, other accelerators

| Feature | Upstream | wasm | JS | Evidence |
| --- | --- | --- | --- | --- |
| Add Bookmark (Ctrl+D): bookmark the selected folders or the current folder | thunar-action-manager.c:337, 2132; thunar-window.c:1790 | built | missing | item disabled (thunar-window.view.ts:38) |
| Bookmark list in the Bookmarks menu | thunar-window.c:1792, 3608 | built | missing | no code found |
| Help > Contents (F1, online documentation prompt) | thunar-window.c:731, 5324 | built | missing | item disabled (thunar-window.view.ts:39) |
| Help > About | thunar-window.c:732, 5336 | built | missing | item disabled (thunar-window.view.ts:39) |
| Previous Tab (Ctrl+Page_Up, Ctrl+Shift+Tab), Next Tab (Ctrl+Page_Down, Ctrl+Tab) | thunar-window.c:739-742, 2298-2337 | built | done | thunar-window.view.ts:317-318; thunar-window.ts:238-241 |
| Stop search (Escape) | thunar-window.c:746, 5420 | built | missing | no search |
| F10 opens the File menu | thunar-window.c:749, 5509 | built | missing | no code found |
| `/` and `~` typed in a view open the location entry pre-filled | thunar-standard-view.c:3451 | built | missing | no code found |
| Menu button (shown when the menubar is hidden) with the menus as submenus | thunar-window.c:748, 5477 | built | partial | thunar-window.view.ts:235, 268; one flat list of all entries instead of submenus |
| Menu item tooltips shown in the statusbar | thunar-window.c `thunar_window_redirect_menu_tooltips_to_statusbar` | built | missing | no code found |
| User-edited accelerators loaded from and saved to `accels.scm` | thunar-application.c:78, 840-926 | built | missing | fixed table (thunar-window.view.ts:309-339) |

### Context menus

| Feature | Upstream | wasm | JS | Evidence |
| --- | --- | --- | --- | --- |
| File or folder selection: Open section, Send To, Cut, Copy, Paste Into Folder, Move to Trash, Delete, Rename, custom actions, Properties, thunarx items (Set as wallpaper) | thunar-standard-view.c:4526-4605 | built | partial | items, labels, sensitivity, order and separators from thunar-menu.ts (standardViewContextMenu, ActionManagerModel, ThunarMenuModel.addSections, the default ThunarContextMenuOrderModel); tests/menu.test.mjs covers a file, a folder, several files, an executable, a desktop file, an image and a read-only folder. Open, Open With, Open in New Tab and Window, the chooser dialogs, Cut, Copy, Paste Into Folder, Rename and Properties run (thunar-window.ts runMenuAction); Move to Trash and Delete run in the application (thunar-application-host.ts:327). Shown but reporting the missing piece: Execute, Edit Launcher, the Send To entries, custom actions (Open Terminal Here) and Set as wallpaper (thunar-menu.ts notPortedActions). The uca unique id of an action without one is a fixed placeholder and uca.xml is not written back |
| Empty area: Create Folder, Create Document, Paste, Paste Link, custom actions, Arrange Items, Zoom, Properties | thunar-standard-view.c:4526-4605 | built | partial | thunar-menu.ts standardViewContextMenu with the Templates scan (thunar-context-menus.ts scanTemplates, `misc-max-number-of-templates`), Arrange Items radio and check items, the details view items and the window zoom sensitivity; tests/menu.test.mjs. Create Folder, Empty File, Paste, Paste Link, the sort items, Folders First, Hidden Files Last, Zoom and Properties run; a template, Configure Columns..., Expandable Folders and the custom action report the missing piece |
| Right-button drag opens the drop action menu; long press opens the context menu | thunar-standard-view.c:4607-4660 | built | partial | thunar_standard_view_queue_popup: the menu opens on release or after 225 ms, moving 8 px first cancels it (thunar-menu.view.ts queuePopup); no right-button drag or drop menu |
| Tab: New Tab, Detach Tab, Previous Tab, Next Tab, Close Tab | thunar-window.c:2860-2880 | built | partial | right click selects the tab and opens thunar-menu.ts notebookTabMenu with accelerator labels (thunar-window.view.ts:112-121); every item but Detach Tab runs. No keyboard popup-menu on a focused tab, Detach Tab reports the missing piece |
| Shortcuts pane row: Open, Open in New Tab, Open in New Window, Mount, Unmount, Eject, Rename Shortcut, Remove Shortcut, Properties, show and hide rows | thunar-shortcuts-view.c:263-266, 1159-1460 | built | partial | thunar-menu.ts shortcutsViewContextMenu for Home, Desktop, bookmarks and File System, shortcutsVisibilityMenu for headers and the empty area (with the empty Network header); thunar-window.view.ts:244-266. The ported items run, the visibility toggles write `hidden-bookmarks` (thunar-shortcuts-model.ts setHidden). Remove Shortcut and Rename Shortcut report the missing piece; no device rows, so no Mount, Unmount or Eject |
| Tree pane row: Open, Open in New Tab and Window, Create Folder, Create Document, Cut, Copy, Paste, Move to Trash, Delete, Rename, custom actions, Mount, Properties | thunar-tree-view.c:1301-1380 | built | missing | no tree pane |
| Location button: Open section, Send To, Create, Copy, Paste, custom actions, Properties | thunar-location-buttons.c:1280-1333 | built | partial | right click and popup-menu on a button (thunar-location-buttons.view.ts); thunar-menu.ts locationButtonsContextMenu for the current and other folders; tests/menu.test.mjs. Open, Open in New Tab and Window, the chooser dialogs, Create Folder, Empty File, Copy, Paste Into Folder and Properties act on the button's folder; Send To entries and the custom action report the missing piece |
| Statusbar: Size, Size in bytes, Filetype, Display Name, Last Modified, Hidden Files Count | thunar-statusbar.c:88-95, 249-395 | built | done | thunar-menu.ts statusbarMenu (Size in bytes insensitive without Size); the toggles xor `misc-status-bar-active-info` (thunar-window.ts runMenuAction, statusBarInfoToggleBit) and the views republish; tests/menu.test.mjs |
| Toolbar: Configure Toolbar..., Menubar | thunar-window.c:6370-6420 | built | partial | right click on the toolbar outside the entry (thunar-window.view.ts:231-236), thunar-menu.ts toolbarMenu; Menubar toggles `last-menubar-visible`, Configure Toolbar... reports the missing editor; no keyboard popup-menu |
| Back and Forward history menus (right click, Shift+F10, Menu key) | thunar-window.c:6210, 6258; thunar-history.c:530 | built | done | thunar-window.view.ts:236-251, 353-365; thunar-history.view.ts:9; thunar-history.ts:178-198 |
| Middle click on Back, Forward, Parent and Home opens the target in a new tab | thunar-window.c:6210-6360, 7153-7158 | built | missing | only the right button is handled (thunar-window.view.ts:240-242) |

## 4. Toolbar, location bar, side pane, statusbar, tabs, split view, search

| Feature | Upstream | wasm | JS | Evidence |
| --- | --- | --- | --- | --- |
| Toolbar items: Menu, Back, Forward, Parent, Home, New Tab, New Window, Split View, Show Hidden, Undo, Redo, Zoom Out, Zoom In, Normal Size, Icon, List and Compact radio buttons, View Switcher, Location Bar, Reload, Search | thunar-window.c:7111-7206 | built | partial | thunar-window.view.ts:41-48, 230-282; Split View, Undo, Redo, Search and View Switcher are inert, view buttons are not radio items, Show Hidden is not a toggle |
| Toolbar order and visibility from `last-toolbar-items` | thunar-window.c:7111-7206 | built | done | thunar-window.ts:195; thunar-window.view.ts:260-269 |
| Custom actions as toolbar items | thunar-window.c:7327 | built | missing | no uca code |
| View Switcher (menu button with the three views) | thunar-window.c:6980-7040 | built | missing | item inert (thunar-window.view.ts:47) |
| Small and symbolic toolbar icons (`misc-small-toolbar-icons`, `misc-symbolic-icons-in-toolbar`) | thunar-window.c:7111-7206 | built | done | thunar-window.ts:176-189; thunar-window.view.ts:258, 270-274 |
| Location bar host (GtkBin), style switching, temporary entry for Open Location | thunar-location-bar.c:268-408 | built | done | thunar-window.view.ts:159-172, 199 |
| Text style entry: path parsing, `~` and `$VAR` expansion, folder icon, activation opens a folder or selects a file in its parent | thunar-location-entry.c:313-470; thunar-path-entry.c:611-868, 1226-1295 | built | done | thunar-path-entry.ts:13-104; thunar-location-entry.ts:10-25; thunar-path-entry.view.ts |
| Entry completion popup, Tab completion, common prefix | thunar-path-entry.c:909-1340 | built | done | thunar-path-completion.view.ts; thunar-path-entry.view.ts:69-103 |
| Drag the folder icon out of the entry | thunar-path-entry.c:566-610 | built | missing | no DnD |
| Search mode in the entry (Search: prefix, stop icon, Escape, Return) | thunar-path-entry.c:450-560, 1480-1600; thunar-location-entry.c:512-536 | built | missing | prefix helpers only (thunar-util.ts:125-133), unused |
| Buttons style: path buttons, fake home root, scroll arrows, filler opens the entry | thunar-location-buttons.c; thunar-location-button.c | built | partial | thunar-location-buttons.ts:47-84; thunar-location-buttons.view.ts; no press-and-hold scrolling, no middle click new tab (thunar-location-button.c:608), no DnD |
| Shortcuts pane: Places (Home, Desktop, GTK bookmarks), Devices (File System), headers | thunar-shortcuts-model.c:1050-1230 | built | partial | thunar-shortcuts-model.ts:51-76; thunar-window.view.ts:56-71, 283-292; no mounted volumes, no Network header |
| Shortcuts pane: Trash, Computer, Recent, Browse Network rows | thunar-shortcuts-model.c:1104-1110, 1170-1225 | hidden (no GVfs schemes) | n/a | |
| Shortcuts pane: middle click opens in a new tab (`misc-middle-click-in-tab`) | thunar-shortcuts-view.c | built | missing | only row activation (thunar-window.view.ts:307) |
| Shortcuts pane: rename a bookmark in place, remove, reorder by drag, add by dropping a folder | thunar-shortcuts-view.c:786, 1490, 1722-1742 | built | missing | bookmarks are read only (thunar-shortcuts-model.ts:67) |
| Shortcuts pane: eject button and disk space usage bar with warning and error colours | thunar-shortcuts-view.c:1856; thunar-shortcuts-name-renderer.c:315 | built (no removable devices in the guest; the usage bar applies to mounted volumes) | missing | no code found |
| Shortcuts pane icon size, emblems and symbolic folder icons (`shortcuts-icon-size`, `shortcuts-icon-emblems`, `misc-symbolic-icons-in-sidepane`) | thunar-shortcuts-icon-renderer.c:207; thunar-preferences-dialog.c:634-680, 873 | built | partial | icon size done (thunar-shortcuts-model.ts:54; thunar-window.view.ts:259); emblems and symbolic icons not read |
| Tree pane (folder tree, lazy expansion, "Loading...", `tree-icon-size`, `tree-icon-emblems`, `misc-tree-lines-in-tree-sidepane`) | thunar-tree-pane.c; thunar-tree-view.c; thunar-tree-model.c:643 | built | missing | no code found |
| Side pane width saved in `last-separator-position` | thunar-window.c | built | done | thunar-window.view.ts:308; thunar-window.ts:382 |
| Image preview (in the side pane or a right pane) from XX-large thumbnails | thunar-window.c:4400-4479, 6458-6600 | no service (needs tumbler; shows "Select an image to preview" or nothing) | missing | no code found |
| Statusbar: folder summary, selection summary, single file details, free space | thunar-statusbar.c:236; thunar-io-jobs.c:2245-2330 | built | partial | thunar-standard-view.ts:326-335; thunar-util.ts:45-92; image dimensions (`misc-image-size-in-statusbar`, thunar-util.c:1493) missing |
| Statusbar visibility saved in `last-statusbar-visible` | thunar-window.c:4480 | built | done | thunar-window.ts:195, 381 |
| Tabs: notebook, close buttons, reorder by drag, tabs shown for 2 or more unless `misc-always-show-tabs`, `misc-switch-to-new-tab`, titles with `misc-full-path-in-tab-title` | thunar-window.c:2616-2760, 2941, 3041-3180 | built | done | thunar-window-tabs.ts:13-80; thunar-window.view.ts:75-146; thunar-window.ts:54-106 |
| Tabs: middle click closes (`misc-tab-close-middle-click`) | thunar-window.c:2790-2858 | built | missing | no code found |
| Tabs: drag a tab out to a new window, drop files on a tab | thunar-window.c:2882-2940 | built | missing | no code found |
| Close window with several tabs: confirmation (`misc-confirm-close-multiple-tabs`) | thunar-window.c:1912-1990 | built | missing | no code found |
| Window title styles (`misc-window-title-style`) | thunar-window.c:5531 | built | done | thunar-window.ts:41-47, 69-78 |
| Window icon from the current folder (`misc-change-window-icon`) | thunar-window.c:3488 | built | missing | no code found |
| Window size and maximized state remembered (`misc-remember-geometry`, `last-window-width`, `last-window-height`, `last-window-maximized`) | thunar-window.c:5751-5800; thunar-util.c:1153 | built | missing | fixed 640x480 (port.ts:12) |
| Client-side decorations (`misc-use-csd`): read once when the window is created; GtkHeaderBar titlebar with the `gtk-decoration-layout` window buttons; the visible menubar, else the location toolbar, is its custom title and the other goes below; location bar margins 15 in the header bar; drag moves, double click toggles maximize | thunar-window.c:1010, 1218-1232, 2080-2125, 4521; gtkheaderbar.c:271-517; gtkwindow.c:1469-1572 | built | done | thunar-window.ts:67, 262, 420; thunar-application-host.ts:359; port.ts:21; thunar-window-csd.ts; thunar-window.view.ts:177-216, 364-365; src/vgtk/widgets/headerBar.ts (right press: gtk_window_do_popup_fallback window menu, windowMenuItems); src/vgtk/platform/sessionPage.ts:168-200, 377-387; tests/window-csd.test.mjs; src/vgtk/tests/headerBar.test.mjs; shell smoke CSD section. Approximations: the move starts on press (no gtk-double-click-distance threshold), CSS grid stands in for GtkHeaderBar's title allocation, the vibeOS frame draws the shadow |
| Menubar visibility saved in `last-menubar-visible` | thunar-window.c:4509 | built | done | thunar-window.ts:195, 380; thunar-window.view.ts:257 |
| Split view: two notebooks, focus indication, inactive pane colour, vertical option, separator position, close-pane confirmation | thunar-window.c:3183-3320, 3381, 4239-4317; thunar-dialogs.c:1239 | built | missing | no code found |
| Search: recursive per `misc-recursive-search`, Location column, live results, Catfish button | thunar-window.c:1273, 3822-3936, 5398-5455; thunar-io-jobs.c:1795; thunar-tree-view-model.c:3416-3555 | built (Catfish is not staged, so its button fails) | missing | no code found |
| Trash infobar (Restore Selected Items, Empty Trash) | thunar-window.c:1285-1287 | hidden (no trash scheme) | n/a | |

## 5. Views

| Feature | Upstream | wasm | JS | Evidence |
| --- | --- | --- | --- | --- |
| Icon view (XfceIconView, wrap width per zoom, text beside icons) | thunar-icon-view.c; thunar-abstract-icon-view.c | built | partial | thunar-icon-view.ts; thunar-abstract-icon-view.view.ts:27-86; renderer wrapping, ellipsis and exact layout pending (thunar-icon-view.ts:3-4) |
| Compact view (column-major, `misc-compact-view-max-chars`) | thunar-compact-view.c | built | partial | thunar-compact-view.view.ts; column-major allocation needs vgtk (thunar-compact-view.view.ts:3-4) |
| Details view (GtkTreeView, columns, header sort indicator) | thunar-details-view.c | built | partial | thunar-details-view.view.ts:25-140; exact column sizing and middle ellipsis pending (:4-5) |
| Columns: Name, Size, Size in Bytes, Type, Date Modified, Created, Accessed, Owner, Group, Permissions, MIME Type, Location, Recency, Date Deleted; visibility and order from xfconf | thunar-column-model.c | built | done | thunar-enum-types.ts:5-12; thunar-column-model.ts:18-150; thunar-standard-view.ts:375-380 |
| Column reorder by dragging a header | thunar-details-view.c | built | done | thunar-details-view.view.ts:77-82 |
| Column widths: fixed (`last-details-view-fixed-columns`) or automatic, saved in `last-details-view-column-widths` | thunar-column-model.c; thunar-details-view.c | built | partial | thunar-details-view.view.ts:108-110; thunar-column-model.ts:106-134; widths are never sent back from the widget |
| Sort by clicking a column header, toggle direction | thunar-details-view.c:914 | built | done | thunar-details-view.view.ts:74; thunar-standard-view.ts:366-369 |
| Sort rules: folders first, hidden last, case sensitivity, smart sort, saved `last-sort-column` and `last-sort-order` | thunar-tree-view-model.c; thunar-file.c:407 | built | done | thunar-tree-view-model.ts:32-33, 97-115 |
| Folder size column shows the item count (`misc-folder-item-count`) | thunar-tree-view-model.c | built | done | thunar-standard-view.ts:356; thunar-tree-view-model.ts:97 |
| Zoom levels per view saved in `last-*-view-zoom-level` | thunar-window.c:5766; thunar-standard-view.c:2208-2260 | built | done | thunar-standard-view.ts:341-352 |
| Ctrl+scroll zooms (`misc-ctrl-scroll-wheel-to-zoom`), horizontal wheel navigates (`misc-horizontal-wheel-navigates`) | thunar-standard-view.c:3333-3440 | built | missing | no code found |
| Per-folder view type, zoom and sort (`misc-directory-specific-settings`) | thunar-file.c:4930-4990 | hidden (no GVfs metadata) | n/a | thunar-window.ts:35-38 reads the setting |
| Single click activation and hover selection delay (`misc-single-click`, `misc-single-click-timeout`) | thunar-standard-view.c; thunar-preferences-dialog.c:961-1050 | built | partial | thunar-details-view.view.ts:127; thunar-abstract-icon-view.view.ts:80; no hover selection delay |
| Activate folders and files (double click or Return), launch with the default application | thunar-standard-view.c; thunar-action-manager.c:886-1100 | built | partial | thunar-standard-view.ts:313-317, 460; with an association service a file without a default handler opens the chooser with the default check button set (thunar-window.ts:186-195, thunar-standard-view.ts:471; tests/chooser-dialog.test.mjs), but the rest of a multi-file activation still launches where upstream stops; no executable or script prompt (an executable without a handler gets the chooser), no `.desktop` launch rules |
| Selection: click, Ctrl, Shift, rubber band in icon views | thunar-abstract-icon-view.c; XfceIconView | built | partial | multiple selection (thunar-details-view.view.ts:41; thunar-abstract-icon-view.view.ts:39); rubber band and cursor APIs need vgtk (thunar-abstract-icon-view.view.ts:3-5) |
| Selection and scroll position restored on Back, Forward and Parent | thunar-standard-view.c:1802-1900, 2513 | built | done | thunar-standard-view.ts:192-240 |
| Type-ahead search in a view (GTK interactive search on the Name column) | thunar-details-view.c:879; thunar-abstract-icon-view.c:410 | built | missing | no code found here or in src/vgtk |
| Mouse gestures in icon views (middle drag up, left, right) | thunar-abstract-icon-view.c:365-560 | built | missing | no code found |
| Middle click on a folder opens it in a new tab or window (`misc-middle-click-in-tab`) | thunar-standard-view.c; thunar-details-view.c:936 | built | missing | no code found |
| Drag and drop: drag files out, drop into folders and the view, Copy Here, Move Here, Link Here menu, `misc-file-drag-mode`, spring-loaded folders, XDS, `_NETSCAPE_URL` links, drop highlight | thunar-standard-view.c:2669-2800, 3600-4280; thunar-dnd.c:61-283 | built | missing | only the drop eligibility rules (thunar-file.ts:569-600) and the drop CSS state (thunar-application-css.ts) |
| Rename in place in the file views | not upstream: F2 opens a dialog; only the shortcuts pane renames in place (thunar-shortcuts-view.c:416) | not upstream | n/a | |
| Per-file tooltips | not upstream: the statusbar shows file details | not upstream | n/a | |
| Cut and hidden files drawn 50% translucent | thunar-icon-renderer.c:603-610 | built | missing | no code found |
| Emblems on file icons (symbolic link, unreadable, read only) | thunar-file.c; thunar-icon-factory.c | built | partial | names computed (thunar-file.ts:335), no icon composition (thunar-file-metadata.ts:3) |
| User emblems and file highlight colours | thunar-emblem-chooser.c; thunar-details-view.c:862 | hidden (no GVfs metadata) | n/a | |
| Thumbnails (`misc-thumbnail-mode`, max file size, frames) via org.freedesktop.thumbnails | thunar-thumbnailer.c; thunar-thumbnail-cache.c | no service (no tumbler; default Never) | partial | state machine only (thunar-file.ts:353-418), no thumbnailer client |
| Special folder and `.desktop` icons, folder open and drop icons | thunar-icon-factory.c; thunar-file.c | built | done | thunar-file-metadata.ts:154-190; thunar-special-dirs.ts |
| Launcher names shown instead of filenames (`misc-display-launcher-name-as-filename`) | thunar-file.c:1071-1073 | hidden (needs the GVfs metadata trust check) | n/a | |
| "Loading folder contents..." and folder monitoring | thunar-folder.c; thunar-standard-view.c | built | done | thunar-folder.ts; thunar-standard-view.ts:253-262, 328 |
| Fall back to a parent when the current folder is deleted | thunar-standard-view.c | built | done | thunar-standard-view.ts:242-252 |

## 6. Dialogs

### Preferences dialog (thunar-preferences-dialog.c, 5 tabs)

| Feature | Upstream | wasm | JS | Evidence |
| --- | --- | --- | --- | --- |
| Display tab, Window Settings: custom window decorations, folder icon as window icon | thunar-preferences-dialog.c:294-345 | built | done | thunar-preferences-dialog.ts:220; bindings tested in preferences-dialog.test.cjs; the window ignores both settings (section 8) |
| Display tab, View Settings: default view, remember view per folder (insensitive here, :398), binary file sizes | thunar-preferences-dialog.c:349-415 | built | done | thunar-preferences-dialog.ts:220; the remember button is unset (written back to xfconf) and insensitive without GVfs metadata; preferences-dialog.test.cjs |
| Display tab, Thumbnails: mode, maximum size, frames | thunar-preferences-dialog.c:423-500 | built | done | thunar-preferences-dialog.ts:220; the size combo reproduces the wasm32 "%ld" quirk (10GiB shows no row); preferences-dialog.test.cjs |
| Display tab, Icon View: text beside icons | thunar-preferences-dialog.c:510-530 | built | done | thunar-preferences-dialog.ts:220; thunar-standard-view.ts reads misc-text-beside-icons |
| Display tab, Date: format and custom format | thunar-preferences-dialog.c:542-600 | built | done | thunar-preferences-dialog.ts:220; date samples from humanizeFileTime; the custom entry follows on_date_format_changed (thunar-preferences-dialog.view.ts) |
| Side Pane tab: shortcuts icon size, emblems, disk usage bar and thresholds; tree icon size and emblems; symbolic folder icons; image preview mode | thunar-preferences-dialog.c:608-930 | built | done | thunar-preferences-dialog.ts:260; the image preview combo keeps upstream's thunar_verify_file_get_type binding; preferences-dialog.test.cjs |
| Behavior tab: single or double click, selection delay, drag and drop mode, middle click in tab, new instances as tabs, full paths in tab titles, restore tabs, show Delete action | thunar-preferences-dialog.c:935-1200 | built | partial | thunar-preferences-dialog.ts:299; vgtk GtkScale has no gtk_scale_add_mark (no marks under the delay slider) and vgtk has no pango_attr_scale_new (Disabled, Medium, Long are not small); Context Menu frame hidden as upstream without trash:// (:330) |
| Advanced tab: parallel copy, intermediate file, verify copies, recursive search, folder permissions, execute shell scripts, volume management with Configure link | thunar-preferences-dialog.c:1202-1508, 1632 | built (thunar-volman is not staged, so Configure fails) | partial | thunar-preferences-dialog.ts:336; Configure (:517) looks up thunar-volman in PATH and shows thunar_dialogs_show_error, transient for the Thunar window rather than the dialog; the wasm g_spawn_async error text was not compared |
| Advanced tab: "Missing dependencies" gvfs warning | thunar-preferences-dialog.c:1510-1536 | built (shown: GVfs is absent) | done | thunar-preferences-dialog.ts:377; links go to the launcher's openUri; preferences-dialog.test.cjs |
| Shortcuts tab: keyboard shortcut editor (Window, View, List View, Launcher, Status Bar) | thunar-preferences-dialog.c:1541-1570 | built | partial | thunar-action-entries.ts (generated from the five tables) in libxfce4ui/xfce-shortcuts-editor.ts; edits stay in a per-process map (processAccelMap): accels.scm is not loaded or saved and the window's hardcoded keys ignore them; conflict checks see only these five tables |
| Help and Close buttons | thunar-preferences-dialog.c:268-285 | built | done | thunar-preferences-dialog.view.ts:261; Help runs libxfce4ui showHelp (thunar-preferences-dialog.ts:534), Close and window close destroy the dialog; preferences-dialog.test.cjs |

### Properties dialog (thunar-properties-dialog.c and plugins/thunar-apr)

| Feature | Upstream | wasm | JS | Evidence |
| --- | --- | --- | --- | --- |
| General: icon button (change the icon of a launcher; folder icons need GVfs metadata), Name entry that renames | thunar-properties-dialog.c:355-420, 1130-1280 | built | partial | name entry with XfceFilenameInput checks, rename on activate and focus out, entry reset and error dialog (thunar-properties-dialog.ts:706; thunar-properties-dialog.view.ts:336-370; tests/properties-dialog.test.mjs). The icon button opens nothing: XfceIconChooserDialog is not ported |
| General: Kind, Open With (default application button), Link Target, Location, Volume | thunar-properties-dialog.c:443-560 | built | partial | kind, link target, location and the hidden volume row (thunar-properties-dialog.ts:395-466); Open With store from the association service (:547-604). The vgtk GtkComboBox shows names only (no icons, italics or insensitive rows), setting the default needs a `setAsDefaultForType` the service lacks; Other Application... runs the chooser dialog (open FALSE) and resets the button unless it is accepted (thunar-properties-dialog.ts:581-595, thunar-window.ts:196; tests/properties-dialog.test.mjs), but the popup of a type without a default does not open it (thunar_chooser_button_popup) |
| General: Original Path and Deleted (trash items) | thunar-properties-dialog.c:496, 624 | hidden (no trash scheme) | n/a | |
| General: Created, Modified, Accessed | thunar-properties-dialog.c:573-620 | built | done | thunar_file_get_date_string with `misc-date-style`, reloaded on its change (thunar-properties-dialog.ts:395-466); tests/properties-dialog.test.mjs |
| General: Size, Size on Disk, Content (live deep count), Filesystem, Capacity, Usage bar | thunar-properties-dialog.c:654-800; thunar-size-label.c; thunar-deep-count-job.c | built | partial | deep count, status texts, cancel, statfs capacity and usage (thunar-properties-dialog.ts:57-150, 657-705, 445-465); tests/properties-dialog.test.mjs. Size on Disk reads "unknown" because the guest FileInfo has no allocated size; the spinner is a still image (no GtkSpinner in vgtk); one count feeds the three labels |
| Several files: Names, mixed values, Link Targets | thunar-properties-dialog.c:420, 1686, 1780 | built | done | thunar-properties-dialog.ts:467-529; tests/properties-dialog.test.mjs |
| Emblems tab | thunar-properties-dialog.c:809; thunar-emblem-chooser.c | built (toggles change only the in-memory file info) | partial | theme Emblems context, counts, four-emblem warning, in-memory info (thunar-properties-dialog.ts:156-190, 605-656); tests/properties-dialog.test.mjs. vgtk lacks GtkFlowBox (a 5-column grid) and the toggle inconsistent state |
| Highlight tab, replaced here by the "Missing dependencies" notice | thunar-properties-dialog.c:824-870 | built (notice shown) | done | thunar-properties-dialog.view.ts:261-318, window action only |
| Permissions tab: owner, group, access for owner, group and others, run as program, untrusted warning, folder permission fix, apply recursively question | thunar-properties-dialog.c:961; thunar-permissions-chooser.c:230-1310 | built | partial | thunar-permissions-chooser.ts:390-570; thunar-permissions-chooser.view.ts; tests/properties-dialog.test.mjs. The platform FileSystem has no chmod or chown, so every change ends in the skip question with "Operation not supported"; the effective uid comes from the passwd entry of USER or HOME |
| Launcher or Link tab for `.desktop` files: Description, Command, Working Directory, URL, Comment, startup notification, run in terminal, allow run, trusted | plugins/thunar-apr/thunar-apr-desktop-page.c:254-546 | built | missing | no code found |
| Image tab: image type and size | plugins/thunar-apr/thunar-apr-image-page.c:117-160 | built | missing | no code found |
| Image tab: EXIF fields (Date Taken, Camera, Exposure and others) | plugins/thunar-apr/thunar-apr-image-page.c:24-59 | not built (-Dgexiv2=disabled) | n/a | |
| Window title "%s - Properties", Help and Close | thunar-properties-dialog.c:344-345, 1378-1380 | built | partial | title, Help (xfce_dialog_show_help), Close, Ctrl+W, F5 and Ctrl+R (thunar-properties-dialog.ts:35, 726; thunar-properties-dialog.view.ts:315-332). A transient's WM title is taken once at map, so a rename does not retitle it |

### Application chooser and file dialogs

| Feature | Upstream | wasm | JS | Evidence |
| --- | --- | --- | --- | --- |
| Open With dialog: application tree, custom command with Browse, use as default, Remove Launcher, Forget Association | thunar-chooser-dialog.c:205-950 | built | partial | thunar-chooser-model.ts:120-181 (Default, Recommended and Other categories, "None available"), thunar-chooser-dialog.ts:99-370 (header, response, Remove Launcher, Forget Association, Browse, every error dialog), thunar-chooser-dialog.view.ts:44-270 (tree with selection function, row activation, context menu, custom command expander, Browse GtkFileChooserDialog with the 6 filters); tests/chooser-dialog.test.mjs. The GAppInfo writes go through optional methods of the association service (thunar-chooser-model.ts:13-31) that no session provides, so the vibeOS session shows empty categories and setting a default fails with GIO's "Setting default applications not supported yet"; Browse cannot preselect the file and its Executable Files filter matches patterns only (listing has no content types); the expander label has no mnemonic; thunar_file_add_to_recent is not ported |
| Set Default Application dialog | thunar-chooser-dialog.c:1389 | built | partial | title "Set Default Application" with the check button set (thunar-chooser-dialog.ts:118-130); same limits as the Open With dialog row |
| Create New Folder and Create New File dialogs (name entry, extension not preselected, invalid name warnings) | thunar-dialogs.c:75-210; thunar-application.c:2247-2313 | built | partial | thunar-dialogs.view.ts:17-42; XfceFilenameInput warning text missing (thunar-dialogs.view.ts:3-4) |
| Create Document from template dialog | thunar-application.c:2314-2384 | built | missing | no templates |
| Rename dialog | thunar-dialogs.c:213-400 | built | partial | thunar-dialogs.view.ts:95-117; XfceFilenameInput warnings missing |
| Rename Launcher Options (rename the launcher name or the file) | thunar-application.c:2195-2200 | built | missing | no code found |
| Select by Pattern dialog | thunar-standard-view.c:3012-3100 | built | done | thunar-dialogs.view.ts:57-78 |
| Error dialog | thunar-dialogs.c:479 | built | done | thunar-dialogs.view.ts:81-91 |
| Delete confirmation ("Are you sure that you want to permanently delete") | thunar-application.c:2716-2770 | built | missing | no delete |
| Move to Trash confirmation (`misc-confirm-move-to-trash`) | thunar-application.c:2723-2726, 2873 | built | missing | no trash |
| Empty Trash confirmation | thunar-application.c:3008-3022 | built, fails (no GVfs) | missing | no code found |
| Insecure launcher dialog (Launch Anyway, Mark As Secure And Launch) | thunar-dialogs.c:1076-1200 | built | missing | no code found |
| Run or display a script (`misc-exec-shell-scripts-by-default`) | thunar-dialogs.c:1303-1384 | built | missing | no code found |
| About Templates dialog (`misc-show-about-templates`) | thunar-window.c:4992-5040 | built | missing | no code found |
| Create a missing Desktop or Templates folder question | thunar-window.c:4884-4920 | built | missing | no code found |
| About dialog | thunar-dialogs.c:403-478 | built | missing | no code found |

### Progress and conflict dialogs

| Feature | Upstream | wasm | JS | Evidence |
| --- | --- | --- | --- | --- |
| File Operation Progress window: one row per job, progress bar, Pause, Resume, Cancel, queued jobs | thunar-progress-dialog.c:101; thunar-progress-view.c:399-640; thunar-application.c:1428-1465 | built | missing | no code found |
| Replace dialog for files, folders and links: Replace, Skip, Rename, Merge, "Apply the action to all", size and date of both files | thunar-dialogs.c:778-1075 | built | partial | thunar-dialogs.view.ts:43-54 offers Cancel, Skip and Rename only |
| Job question dialog (Yes, Yes to all, No, No to all, Retry, Copy Anyway, Cancel) | thunar-dialogs.c:554-738 | built | missing | no code found |

### Bulk renamer (thunar-renamer-dialog.c, plugins/thunar-sbr)

| Feature | Upstream | wasm | JS | Evidence |
| --- | --- | --- | --- | --- |
| Rename Multiple Files dialog: file list (Name, New Name), live preview, Name only, Extension only, Name and Extension, Rename, Close, Help | thunar-renamer-dialog.c:408-700, 808-877, 970-1010, 1841 | built | partial | thunar-renamer-dialog.ts (init, response, help), thunar-renamer-dialog.view.ts:250-395, thunar-renamer-model.ts; tests/renamer.test.mjs. Always a transient of a Thunar window; conflict colour through Pango markup; no column resizing, rubber banding or type-ahead search in the vgtk tree view |
| Add Files (file chooser with Audio, Image and Video filters), remove, Clear, About, list context menu | thunar-renamer-dialog.c:229-232, 891-966, 1093-1272, 1307-1358 | built | partial | thunar-renamer-dialog.view.ts:413-500, thunar-renamer-dialog.ts:362-392. The vgtk chooser selects one file per run (upstream: several); audio and video filters are MIME globs; the context menu lacks the open and send to sections (no ThunarActionManager); About is a GtkDialog stand-in |
| Drop files into the list, reorder rows | thunar-renamer-dialog.c:638-643, 1363-1621 | built | missing | thunar_renamer_model_reorder is ported and tested (thunar-renamer-model.ts:280), but the vgtk tree view has no row drag or URI drop, so nothing calls it |
| Rename progress and conflict handling | thunar-renamer-progress.c; thunar-renamer-model.c:741-975 | built | done | thunar-renamer-progress.ts (three runs, skip, revert and cancel dialogs), thunar-renamer-model.ts:137-205; tests/renamer.test.mjs |
| Last renamer and its settings in `Thunar/renamerrc`; dialog size in `last-renamer-dialog-*` | thunar-renamer-dialog.c:547, 1036, 1948 | built | partial | renamerrc load and save (thunar-renamer-dialog.ts:160-197, 301-319; tests/renamer.test.mjs); the size is saved one second after a user resize, measured on the vgtk window box (decorations included), and a saved maximized state is not restored |
| Insert Date / Time renamer (Current, Date Accessed, Date Modified; format; position) | plugins/thunar-sbr/thunar-sbr-date-renamer.c:197-592 | built | done | thunar-sbr-date-renamer.ts with musl strftime (C locale) and emscripten localtime; tests/renamer.test.mjs |
| Date renamer "Date Picture Taken" | plugins/thunar-sbr/thunar-sbr-enum-types.c:136-137 | not built (-Dgexiv2=disabled) | n/a | |
| Insert / Overwrite renamer | plugins/thunar-sbr/thunar-sbr-insert-renamer.c:178-387 | built | done | thunar-sbr-insert-renamer.ts; tests/renamer.test.mjs |
| Numbering renamer (1 to 00001 and a, b, c formats; start; text format) | plugins/thunar-sbr/thunar-sbr-number-renamer.c:187-523 | built | done | thunar-sbr-number-renamer.ts (strtoul starts, letters, text modes, start entry error style); tests/renamer.test.mjs |
| Remove Characters renamer (from and to position, front or back) | plugins/thunar-sbr/thunar-sbr-remove-renamer.c:175-419 | built | done | thunar-sbr-remove-renamer.ts (guint offsets, spinner error style); tests/renamer.test.mjs |
| Search & Replace renamer (plain text, case sensitive) | plugins/thunar-sbr/thunar-sbr-replace-renamer.c:212-595 | built | done | thunar-sbr-replace-renamer.ts (tsrr_replace; the regexp check button is insensitive as in the wasm build); tests/renamer.test.mjs |
| Search & Replace "Regular Expression" option | plugins/thunar-sbr/thunar-sbr-replace-renamer.c:28-97, 234 | not built (-Dpcre2=disabled) | n/a | |
| Uppercase / Lowercase renamer (lowercase, UPPERCASE, Title Case, first character uppercase) | plugins/thunar-sbr/thunar-sbr-case-renamer.c:115-265 | built | done | thunar-sbr-case-renamer.ts (GLib real_toupper and real_tolower); tests/renamer.test.mjs |

### Custom actions (thunar-uca)

| Feature | Upstream | wasm | JS | Evidence |
| --- | --- | --- | --- | --- |
| Custom actions in menus, filtered by pattern, range and file types; `%f %F %d %D %n %N` substitution | thunar-uca/thunar-uca-model.c; thunar-uca/thunar-uca-base-provider.c; thunar-uca/thunar-uca-context.c | built | partial | uca.xml read from the XDG config dirs and matched (thunar-menu.ts parseUcaXml, ucaModelMatch, ucaFileMenuItems; thunar-context-menus.ts loadUcaItems); the items, submenus and order ids appear in the context menus. No command substitution or execution (activation reports the missing piece); translated names are ignored; a generated unique id is not saved |
| Default action "Open Terminal Here" from `/etc/xdg/Thunar/uca.xml` | thunar-uca/uca.xml.in:42-43; build-thunar-wasm.sh:258 | built | partial | listed for one folder and the empty area (tests/menu.test.mjs); activation reports the missing piece |
| Keyboard shortcuts of custom actions | thunar-action-manager.c:2529 | built | missing | no code found |
| Custom Actions dialog (list, add, edit, delete, help) | thunar-uca-chooser.c:66-254 | built | missing | no code found |
| Edit Action dialog: Basic (Name, Description, Submenu, Command with Browse, Keyboard Shortcut, Icon, startup notification) and Appearance Conditions (File Pattern, Range, Directories, Audio, Image, Text, Video, Other) | thunar-uca-editor.c; thunar-uca-editor.ui:11-798 | built | missing | no code found |

### Editors

| Feature | Upstream | wasm | JS | Evidence |
| --- | --- | --- | --- | --- |
| Configure the Toolbar (order, visibility, symbolic icons, custom actions) | thunar-toolbar-order-editor.c:151-294; thunar-order-editor.c | built | missing | no code found |
| Configure the context menu (order, visibility, separators, custom actions; `last-context-menu-items`) | thunar-context-menu-order-editor.c:119-221; thunar-context-menu-order-model.c | built | missing | no editor; the menus read `last-context-menu-items` through thunar_context_menu_order_model_load (thunar-menu.ts contextMenuOrderModelLoad), nothing writes it |
| Configure Columns (order, visibility, expand columns, folder item count) | thunar-column-order-editor.c:111-210 | built | missing | model functions exist (thunar-column-model.ts:72-150), no dialog |

### Plugins and optional services

| Feature | Upstream | wasm | JS | Evidence |
| --- | --- | --- | --- | --- |
| Set as wallpaper (single image, writes the xfce4-desktop xfconf channel; the workspace lookup is X11 only) | plugins/thunar-wallpaper/twp-provider.c:140-180, 251-300, 349-400 | built (X11 workspace lookup not built) | partial | the item for one local AVIF, JPEG, JXL, PNG, WebP or SVG image (thunar-menu.ts wallpaperFileMenuItems); activation reports the missing piece, nothing is written |
| Send To Mail Recipient (thunar-sendto-email) | plugins/thunar-sendto-email | not built (helper not linked, desktop file not staged) | n/a | |
| Trash panel applet (thunar-tpa) | plugins/thunar-tpa | not built (-Dthunar-tpa=disabled) | n/a | |
| Mount notifications | thunar-notify.c | not built (-Dlibnotify=disabled) | n/a | |
| Sound feedback | thunar-application.c:451-455 | not built (-Dlibcanberra=disabled) | n/a | |
| Removable media handling through thunar-volman (udev) | thunar-application.c:431-449, 1195-1420 | not built (-Dgudev=disabled) | n/a | |
| Polkit actions | org.xfce.thunar.policy.in.in | not built (-Dpolkit=disabled) | n/a | |
| Embedded terminal (VTE, 7 `terminal-*` properties) | thunar-terminal-widget.c; thunar-preferences.c:1532-1621 | not built (-Dterminal=disabled) | n/a | excluded from the specs (thunar-preferences.ts:4) |

## 7. File operations

| Feature | Upstream | wasm | JS | Evidence |
| --- | --- | --- | --- | --- |
| Create empty file (exclusive, no overwrite) | thunar-io-jobs.c:358; thunar-application.c:2912 | built | done | thunar-io-jobs.ts:24-36 |
| Create folder | thunar-io-jobs.c:526; thunar-application.c:2959 | built | done | thunar-io-jobs.ts:39-50 |
| Create from template (copy template bytes) | thunar-io-jobs.c:358 | built | partial | `createFiles` takes a template path (thunar-io-jobs.ts:24), no caller |
| Rename, including the XDG special folder update | thunar-io-jobs.c:1558; thunar-gio-extensions.c:2201 | built | done | thunar-io-jobs.ts:54-61; thunar-special-dirs.ts:6 |
| Copy files and folders with conflict handling, copy modes, intermediate file, verify (`misc-parallel-copy-mode`, `misc-transfer-use-partial`, `misc-transfer-verify-file`) | thunar-transfer-job.c; thunar-io-jobs.c:763 | built | partial | thunar-transfer-job.ts:127; no replace or merge, no copy modes, no progress |
| Move files (rename, or copy and delete across filesystems) | thunar-transfer-job.c; thunar-io-jobs.c:739 | built | partial | thunar-transfer-job.ts:130; same filesystem only (thunar-transfer-job.ts:4) |
| Link files (Paste Link, Make Link, Link Here) | thunar-io-jobs.c:975 | built | partial | thunar-transfer-job.ts:133, used by Paste Link only |
| Duplicate ("copy of" naming) | thunar-action-manager.c:2369 | built | partial | naming helper (thunar-util.ts:115) used for paste into the same folder; no Duplicate action |
| Move to Trash (GLib local trash) | thunar-io-jobs.c:1071; thunar-application.c:2849 | built | partial | from the context menus and D-Bus: thunar-application.ts trashFiles (`misc-confirm-move-to-trash` question) with trashFile (thunar-io-jobs.ts:86); files outside the home folder fail NOT_SUPPORTED; no progress dialog |
| Delete permanently | thunar-io-jobs.c:721; thunar-application.c:2794 | built | partial | from the context menus and D-Bus: thunar-application.ts unlinkFiles (confirmation, children before folders, thunar-io-jobs.ts:124); no progress dialog |
| Restore from trash | thunar-io-jobs.c:1090; thunar-application.c:3063 | hidden (no trash scheme) | n/a | |
| Empty Trash | thunar-application.c:2987 | built, fails (no GVfs) | missing | no code found |
| Change permissions and group, recursively (`misc-recursive-permissions`) | thunar-io-jobs.c:1227, 1378 | built | partial | _thunar_io_jobs_chmod, _chown and _tij_collect_nofollow (thunar-permissions-chooser.ts:230-330); used through an optional `chmod`/`chown` the guest FileSystem service does not provide yet |
| Undo and Redo of copy, move, rename, link, create and trash (`misc-undo-redo-history-size`) | thunar-job-operation.c; thunar-job-operation-history.c:207-600 | built | missing | no code found |
| Clipboard: copy and cut shared with other applications, paste | thunar-clipboard-manager.c | built | partial | thunar-clipboard-manager.ts:13-38 over the session `fileClipboard` service; no cut file dimming |
| Mount, Unmount, Eject of volumes | thunar-action-manager.c:365-367, 3225-3357; thunar-device.c | built (GIO unix volume monitor; no removable devices in the guest, not verified at runtime) | missing | mount callbacks are optional parameters (thunar-browser.ts:7-45), no provider |
| Remote and network locations (smb, sftp, ftp, `network:///`) | thunar-browser.c; thunar-location-entry.c | built, fails (no GVfs) | missing | no upstream error path |
| Recently used files registration on open | thunar-file.c:3384 | built | missing | no code found |
| Default application association (set default, add, forget) | thunar-chooser-dialog.c:447-520, 866; thunar-chooser-model.c:416; thunar-chooser-button.c:313 | built | missing | read only lookup (thunar-file-applications.ts:12-65). The chooser calls set_as_default_for_type, set_as_last_used_for_type, remove_supports_type, can_delete and delete through optional service methods (thunar-chooser-model.ts:13-66) that no PlatformServices provider implements, so every write fails with GIO's NOT_SUPPORTED text |

## 8. Configuration read and written

### xfconf channel `thunar` (thunar-preferences.c, 107 properties)

All 100 non-VTE properties have typed specs, defaults, xfconf get and set, legacy `thunarrc`
migration and change notification in thunar-preferences.ts:20-259. The 7 `terminal-*` properties
(thunar-preferences.c:1539-1614) are not built. Each property listed as unused has a spec and no
other JS reader or writer.

| Feature | Upstream | wasm | JS | Evidence |
| --- | --- | --- | --- | --- |
| Spec, xfconf read and write and notification for all 100 properties | thunar-preferences.c:238-1627 | built | done | thunar-preferences.ts:20-121, 130-240 |
| Legacy `Thunar/thunarrc` migration | thunar-preferences.c:1834 | built | done | thunar-preferences.ts:242-259; thunar-standard-view.ts:433 |
| Read by the JS (38): `default-view`, `hidden-bookmarks`, `smart-sort`, `last-compact-view-zoom-level`, `last-details-view-column-order`, `last-details-view-column-widths`, `last-details-view-fixed-columns`, `last-details-view-visible-columns`, `last-details-view-zoom-level`, `last-icon-view-zoom-level`, `last-location-bar`, `last-menubar-visible`, `last-separator-position`, `last-show-hidden`, `misc-directory-specific-settings`, `last-sort-column`, `last-sort-order`, `last-statusbar-visible`, `last-view`, `last-toolbar-items`, `misc-always-show-tabs`, `misc-case-sensitive`, `misc-date-style`, `misc-date-custom-style`, `misc-folders-first`, `misc-hidden-last`, `misc-folder-item-count`, `misc-full-path-in-tab-title`, `misc-window-title-style`, `misc-single-click`, `misc-small-toolbar-icons`, `misc-text-beside-icons`, `misc-file-size-binary`, `misc-status-bar-active-info`, `shortcuts-icon-size`, `misc-switch-to-new-tab`, `misc-compact-view-max-chars`, `misc-symbolic-icons-in-toolbar` | thunar-preferences.c:238-1461 | built | done | thunar-window.ts, thunar-standard-view.ts, thunar-tree-view-model.ts, thunar-column-model.ts, thunar-shortcuts-model.ts |
| Unused, tabs and windows: `last-restore-tabs`, `last-tabs-left`, `last-tabs-right`, `last-focused-tab-left`, `last-focused-tab-right`, `last-window-width`, `last-window-height`, `last-window-maximized`, `misc-remember-geometry`, `misc-confirm-close-multiple-tabs`, `misc-middle-click-in-tab`, `misc-open-new-window-as-tab`, `misc-tab-close-middle-click`, `misc-change-window-icon` | thunar-preferences.c:298-348, 633-659, 898-923, 954, 1044, 1134, 1187 | built | missing | spec only |
| Unused, split view and side pane: `last-splitview-separator-position`, `misc-vertical-split-pane`, `misc-open-new-windows-in-split-view`, `misc-always-enable-split-view`, `last-side-pane`, `last-image-preview-visible`, `misc-image-preview-mode`, `hidden-devices`, `shortcuts-icon-emblems`, `shortcuts-disk-space-usage-bar`, `shortcuts-disk-space-usage-warning-percent`, `shortcuts-disk-space-usage-error-percent`, `tree-icon-emblems`, `tree-icon-size`, `misc-tree-lines-in-tree-sidepane`, `misc-symbolic-icons-in-sidepane` | thunar-preferences.c:265, 491, 557, 607, 1173, 1214-1305, 1332-1359, 1473 | built | missing | spec only |
| Unused, toolbar and menus: `last-toolbar-visible-buttons`, `last-toolbar-item-order` (legacy), `last-context-menu-items`, `misc-show-delete-action`, `misc-show-about-templates`, `misc-max-number-of-templates` | thunar-preferences.c:519-544, 979-1003, 1424, 1627 | built | partial | the context menus read `last-context-menu-items`, `misc-show-delete-action` and `misc-max-number-of-templates` (thunar-context-menus.ts); the other three remain spec only |
| Unused, views: `misc-single-click-timeout`, `misc-horizontal-wheel-navigates`, `misc-ctrl-scroll-wheel-to-zoom`, `misc-expandable-folders`, `misc-resolve-links`, `misc-image-size-in-statusbar`, `misc-file-drag-mode`, `misc-support-overlay-scrolling`, `misc-thumbnail-mode`, `misc-thumbnail-draw-frames`, `misc-thumbnail-max-file-size` | thunar-preferences.c:872, 886, 966, 1019, 1069-1108, 1437, 1485, 1513, 1525 | built | missing | spec only |
| Unused, file operations: `misc-exec-shell-scripts-by-default`, `misc-recursive-permissions`, `misc-recursive-search`, `misc-parallel-copy-mode`, `misc-transfer-use-partial`, `misc-transfer-verify-file`, `misc-undo-redo-history-size`, `misc-confirm-move-to-trash`, `misc-volume-management` | thunar-preferences.c:739, 792, 924-953, 1121-1172, 1398, 1411 | built | missing | spec only |
| Renamer dialog size: `last-renamer-dialog-width`, `last-renamer-dialog-height`, `last-renamer-dialog-maximized` | thunar-preferences.c:672-709 | built | partial | read for the default size and written after a resize (thunar-renamer-dialog.ts:394-407); the maximized state is written but not restored |
| Unused, GVfs metadata dependent: `misc-highlighting-enabled`, `misc-display-launcher-name-as-filename` | thunar-preferences.c:1385, 1449 | hidden | n/a | |

### Files

| Feature | Upstream | wasm | JS | Evidence |
| --- | --- | --- | --- | --- |
| GTK bookmarks `~/.config/gtk-3.0/bookmarks` read and watched, `~/.gtk-bookmarks` fallback | thunar-gio-extensions.c:184; thunar-util.c:222-228; thunar-shortcuts-model.c:1195 | built | partial | read and watched (thunar-shortcuts-model.ts:44-48, 67); no `~/.gtk-bookmarks` fallback |
| GTK bookmarks written (add, rename, remove, reorder) | thunar-shortcuts-model.c:1540-1570 | built | missing | no code found |
| `Thunar/accels.scm` read and written | thunar-application.c:78, 840-926 | built | missing | no code found |
| `Thunar/uca.xml` read (XDG config dirs) and written | thunar-uca/thunar-uca-model.c:248, 1307 | built | missing | no code found |
| `Thunar/renamerrc` read and written | thunar-renamer-dialog.c:547, 1036 | built | done | XfceRcConfig with set_group, get_entries and delete_group (src/xfce/libxfce4ui/xfce-rc.ts); thunar-renamer-dialog.ts:160-197, 301-319; tests/renamer.test.mjs |
| `Thunar/sendto/*.desktop` read and watched | thunar-sendto-model.c:135, 281 | built (none staged) | missing | no code found |
| `user-dirs.dirs` read; `xdg-user-dirs-update` run on a special folder rename | thunar-gio-extensions.c:2201 | built | done | thunar-file-metadata.ts:17-31, 148-152; thunar-special-dirs.ts:6 |
| `mimeapps.list` default and added associations (through GIO) | thunar-chooser-dialog.c:490-520 | built | missing | read only through the appfinder service (thunar-file-applications.ts:1-3) |
| `recently-used.xbel` (GtkRecentManager) | thunar-file.c:3384 | built | missing | no code found |
| Thumbnail cache cleanup on move, copy and delete (org.freedesktop.thumbnails.Cache1) | thunar-thumbnail-cache.c | no service | missing | no code found |
| GVfs metadata (`metadata::thunar-*`, emblems, custom icons, highlight) | thunar-file.c:4930-4990; thunar-io-jobs.c:1862-2010 | hidden (no GVfs metadata) | n/a | `setMetadataSetting` exists without a writer (thunar-file.ts:366-386) |
| `.desktop` launcher files saved by the Launcher tab | plugins/thunar-apr/thunar-apr-desktop-page.c:839 | built | missing | no code found |
