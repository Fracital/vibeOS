# Mousepad JS port feature table

Every user-visible feature of the wasm Mousepad, with its state in the JS port
(`native-mousepad=1`). The port goes default-on only when every row that the
wasm build reaches is `done`.

Written 2026-11-27 from the sources at these revisions:

- Upstream Mousepad 0.7.0, commit e9b6bebf, read only at
  `/home/dev/src/xfce-demo/upstream/mousepad`. Upstream paths below are relative
  to its `mousepad/` directory unless they name `plugins/`, `resources/` or a
  top-level file. `gschema` is `mousepad/org.xfce.mousepad.gschema.xml`.
- GtkSourceView 4.8.4 as unpacked by the wasm build at
  `.parity/mousepad-wasm/src/gtksourceview-4.8.4` in the main checkout (static
  library patch `wasm/xfce/patches/mousepad-gtksourceview-4.8.4-static.patch`).
  Paths starting with `gsv/` are relative to its `gtksourceview/` directory.
- JS port: paths are relative to `src/xfce/mousepad/` unless they start with
  `src/`. Line numbers are those of this worktree on 2026-11-27. "build
  script" is `wasm/xfce/mousepad-wasm/build-mousepad-wasm.sh`.

## Summary

Incremental audit through 2026-12-01. GApplication, file formats and selected editor actions updated against tests. 2026-12-01 added the search rows (find bar, Find and Replace, search keys) and the preferences dialog, the statusbar and the View bar toggles; their views are typechecked and unit tested on the process side, browser behavior is checked by src/xfce/mousepad/tests/differential-browser.mjs. 2026-12-01 also added the encoding rows: g_convert over the musl iconv of the wasm build, the encoding dialog and the BOM confirmation. Other historical rows still need review. Counts below are recounted from the rows.

308 rows. 11 are `n/a` (not built or not reachable in the wasm build) and are
not counted. Of the 297 counted rows: 42 `done`, 114 `partial`, 141 `missing`.
Without the 72 GSettings key rows of group 7: 226 counted feature rows, 29
`done`, 110 `partial`, 87 `missing`. (The 2026-12-01 recount after the
encoding rows also found group 1 at 3 `missing` rows, not 2.)

| Group | done | partial | missing | n/a |
| --- | ---: | ---: | ---: | ---: |
| 1. Command line and GApplication | 9 | 10 | 3 | 2 |
| 2. Windows and tabs | 7 | 10 | 15 | 3 |
| 3. Menus and accelerators | 3 | 29 | 31 | 0 |
| 4. Dialogs (including 33 preferences rows) | 0 | 45 | 6 | 0 |
| 5. Editing and the text view | 1 | 8 | 19 | 1 |
| 6. Files | 9 | 7 | 9 | 1 |
| 7. Settings | 13 | 4 | 54 | 1 |
| 8. Plugins | 0 | 1 | 4 | 3 |

Original `done` rows: `--disable-server`, activation with an empty document, new
tab, tab reordering, scrollable tabs, last tab closes the window, `Untitled N`
names, reopening an open file selects its tab, File > New, Edit > Undo,
Edit > Select All, the undo history, UTF-8 loading, atomic save, relative
paths.

Largest missing groups, in priority order for a user, with the upstream C
that each one needs translated (line counts from `wc -l`):

1. File formats and safe saving. The file core detects CR LF, CR, BOM and converts exactly the charsets the wasm build's musl iconv does; the encoding dialog and the BOM confirmation run on open and reload. Save As, Save All, save-on-close, reload and per-document format controls now work; full chooser filters, live monitoring and complete codec coverage remain. Needs `mousepad-file.c` (1620),
   `mousepad-encoding.c` (340), `mousepad-encoding-dialog.c` (705), the
   save, open and encoding parts of `mousepad-dialogs.c` (lines 372 to 599 and
   1018 to 1281 of 1319) and of `mousepad-window.c` (2009 to 2306, 3187 to
   3314, 4497 to 4937).
2. Search: find bar, Find and Replace, Go to. Needs `mousepad-search-bar.c`
   (628), `mousepad-replace-dialog.c` (709), the search part of
   `mousepad-document.c` (654 to 1087 of 1104), `mousepad-history.c` 986 to
   1237, `mousepad-window.c` 4229 to 4375 and 5511 to 5750,
   `mousepad-dialogs.c` 173 to 330, and the wiring of the partial
   `gtksourceview/gtksourcesearchcontext.ts` (gsv/gtksourcesearchcontext.c,
   3910).
3. Edit operations, menus and context menus (Convert, Move, Duplicate,
   indent, Delete Line, Paste Special, clipboard items, tab and text view
   menus, accelerators, menu state). Needs `mousepad-view.c` (1574),
   `mousepad-window.c` 5063 to 5510 and 3664 to 3960,
   `resources/gtk/menus.ui` (539) and `menus-common.ui` (377),
   `mousepad-application.c` 524 to 754 and 1360 to 1598,
   `mousepad-history.c` 1238 to 1358.
4. Settings and the Preferences dialog (71 keys, 33 dialog rows). Needs
   `mousepad-settings.c` (437), `mousepad-settings-store.c` (311),
   `org.xfce.mousepad.gschema.xml` (653), `mousepad-prefs-dialog.c` (716),
   `resources/ui/mousepad-prefs-dialog.ui` (1471), `mousepad-application.c`
   216 to 292 and 1688 to 1855, and a keyfile store at the upstream path.
5. Source view rendering: line numbers, whitespace, right margin, current
   line, indentation keys, syntax coloring, color schemes, statusbar. Needs
   gsv/gtksourceview.c (5066), gsv/gtksourcegutter.c (1605) with the
   renderer base and the text, lines, marks and pixbuf renderers (3160),
   gsv/gtksourcespacedrawer.c (1292), gsv/gtksourcecontextengine.c (6530),
   gsv/gtksourcelanguage-parser-2.c (1847), gsv/gtksourceregex.c (410), the
   apply side of gsv/gtksourcestylescheme.c (1513) and
   `mousepad-statusbar.c` (322).
6. Windows, tabs and GApplication: unique instance, remote command line and
   options, more than one window, title updates, fullscreen, menu bar,
   toolbar, tab close button and tab menu, geometry. Needs
   `mousepad-application.c` (1867), the rest of `mousepad-window.c` (6199 in
   all), `mousepad-close-button.c` (159), `mousepad-util.c` (1178), `main.c`
   (56), and multi-window and session bus support in the shared host
   (`port.ts:7` is per-launch with no bus name).
7. History, session restore, autosave and recent files. Needs
   `mousepad-history.c` (1358), `mousepad-file.c` 1374 to 1620,
   `mousepad-dialogs.c` 331 to 371 and 600 to 673.
8. Print to file. Needs `mousepad-print.c` (772) and
   gsv/gtksourceprintcompositor.c (3224), plus a vgtk print dialog.
9. Plugins (the shortcuts editor). Needs `mousepad-plugin.c` (180),
   `mousepad-plugin-provider.c` (305), `plugins/shortcuts-plugin` (784) and
   the libxfce4kbd-private XfceShortcutsEditor (930 lines in the libxfce4ui
   4.21.0 copy under `.parity/xfce-upstream-next`; the version pinned by the
   wasm build was not checked).

## Status values and the wasm build

JS status:

- `done`: a user of the JS port gets the upstream behavior.
- `partial`: the JS port reaches the feature, with the difference named in the
  evidence column.
- `missing`: nothing in the JS port reaches the feature. Library code that is
  ported but not wired to Mousepad (for example
  `gtksourceview/gtksourcesearchcontext.ts`) is named in the evidence, and the
  row stays `missing`.
- `n/a`: not built or not reachable in the wasm build, so not part of the
  default-on gate. These rows are not counted.

Wasm column: `yes` when the wasm build reaches the feature; otherwise
`not built` or `not reachable` with the reason.

The wasm build (build script lines 202 to 203) is configured with
`-Dgtksourceview4=enabled -Dpolkit=disabled -Dkeyfile-settings=true
-Dgspell-plugin=disabled -Dshortcuts-plugin=enabled -Dtest-plugin=disabled`.
GTK 3.24 is the Broadway build with `-Dprint_backends=file`
(`wasm/xfce/build-gtk3-broadway.sh:389`), so printing offers "Print to File"
(PDF, PostScript, SVG) and no printers. GDK Broadway has no drag and drop
between windows: `gdk/broadway/gdkdnd-broadway.c:110` returns
`GDK_DRAG_PROTO_NONE` and its find_window returns NULL. Mousepad runs as uid
1000 (`vibeos-user.o`), so root-only behavior never shows. The installed
GSettings schemas are Mousepad's and GTK's only (build script lines 236 to
238); the shortcuts plugin has no schema and gspell is not built.

Historical baseline (2026-11-27), superseded by updated rows below: one window per process (`port.ts:7`,
`instancePolicy:'per-launch'`, `busNames:[]`), a menu bar whose items are
insensitive unless they name a command (`mousepad.view.ts:19-26`, `:76`), a
notebook of vgtk `GtkTextView`s on ported `GtkSourceBuffer`s
(`mousepad.view.ts:82-105`), strict UTF-8 LF guest file load and save
(`mousepad-file.ts:7-15`), an Open dialog, a two-button unsaved changes dialog
and the 231192f quit ordering (`mousepad-application.ts:18`). The GtkSourceView
modules under `gtksourceview/` (iterators, buffer, undo, marks, regions, search
context, language and style scheme managers) are library ports; only the
buffer and its undo manager are reachable from the UI.

## 1. Command line and GApplication

| Feature | Upstream | Wasm | JS | JS evidence |
| --- | --- | --- | --- | --- |
| `-e`, `--encoding[=ENCODING]`: open files in ENCODING, empty value opens the encoding dialog | mousepad-application.c:156, :420 | yes | partial | `--encoding` with no value (last argument, or before one starting with `-`) runs the encoding dialog on the primary while the remote's command line waits; `--encoding=` passes "" and prints "Invalid encoding '': ignored" as upstream does (G_OPTION_FLAG_OPTIONAL_ARG); mousepad-gapplication.test.mjs. Partial because the dialog view is not browser-checked (group 4) |
| `--list-encodings`: print the charset of every encoding and exit | mousepad-application.c:161, :475 | yes | done | mousepad.worker.ts uses the upstream encoding enum table; CLI test verifies order and output |
| `-l`, `--line=LINE`: cursor line, negative counts from the end | mousepad-application.c:165, :1053 | yes | partial | Local/remote cursor offsets tested; Firefox DPR2 caret passes; offscreen scrolling and full differential pending |
| `-c`, `--column=COLUMN`: cursor column, negative counts from the end | mousepad-application.c:170, :1065 | yes | partial | Signed visual columns and Unicode scalars tested; Firefox DPR2 caret and Go To pass; full differential pending |
| `-o`, `--opening-mode=tab\|window\|mixed`, an invalid value warns and uses the setting | mousepad-application.c:409, :1032-1050 | yes | done | GApplication tab/window/mixed dispatch and settings fallback; mousepad-gapplication.test.mjs |
| `--preferences`: open the preferences dialog alone, held until closed | mousepad-application.c:175, :1003-1015, :1599 | yes | partial | mousepad-application.ts:285-293 activates app.preferences and holds; the dialog maps alone on a dock view (mousepad.worker.ts openStandalone, kind dock); hold, response release and remote presentation tested in mousepad-prefs.test.mjs; dialog view not browser-checked |
| `--disable-server`: run as a non-unique instance | mousepad-application.c:179, :507 | yes | done | Independent non-unique primaries tested alongside normal unique instance |
| `-q`, `--quit`: quit the running primary instance, error when there is none | mousepad-application.c:183, :483-503 | yes | partial | Remote quit and missing-primary error; modified documents support Save/Discard/Cancel, session restore pending |
| `-v`, `--version`: print name, version, copyright, bug address | mousepad-application.c:187, :464-473 | yes | done | Local output without registration; source and browser tests |
| `--help`, `--help-all`, `--help-gtk` and the GTK options (GOption built-ins) | mousepad-application.c:414 | yes | partial | Local help without session bus tested; complete GTK option parity pending |
| FILES: paths and URIs, relative to the caller's working directory | mousepad-application.c:191, :1071-1095 | yes | partial | Caller cwd and named file opens, the wasm build's codec set (musl iconv), CR and BOM handled; an invalid file runs the encoding dialog (mousepad-encoding-dialog.ts mousepadWindowOpenFile); recent-history encoding and cursor pending |
| A missing file named on the command line opens as a new document with that name | mousepad-file.c:926 | yes | done | loadDocumentFile with mustExist false; CLI regression verifies named modified document, saving, and chooser rejection |
| Unique instance `org.xfce.mousepad` on the session bus | main.c:42-44, mousepad-private.h:43 | yes (dbus-wasm session bus) | done | Primary session-bus ownership and remote routing tested |
| Remote command line: a second `mousepad` forwards options and files to the primary (`G_APPLICATION_HANDLES_COMMAND_LINE`) | main.c:44, mousepad-application.c:987-1110 | yes | done | Remote arguments reach the running primary and exit; source and browser tests |
| `G_APPLICATION_HANDLES_OPEN`: files open in the last active window (tab mode) or in new windows (window, mixed) | main.c:44, mousepad-application.c:1113-1200 | yes | done | GApplication open handles tab, window and mixed modes; source tests |
| Activate without files: new window with one empty document | mousepad-application.c:1131 | yes | done | mousepad.worker.ts:28 |
| Session restore at startup (primary instance only) | mousepad-application.c:1019-1025, mousepad-history.c:561 | yes | missing | `saveSession` is a no-op default (mousepad-application.ts:12) |
| SIGHUP, SIGINT, SIGTERM save the session and quit | mousepad-history.c:405-450, :377 | yes (with the quit patch) | partial | mousepad.worker.ts:67-73 runs `actionQuit` on process exit; no session is written |
| Desktop entry `org.xfce.mousepad.desktop` (`Exec=mousepad %U`, text/plain, Preferences action) | org.xfce.mousepad.desktop.in | yes (build script line 260; src/dom/nativeApplications.ts:26) | partial | identity passed in mousepad.worker.ts viewOptions; the Preferences action runs `--preferences`, which now opens the dialog (mousepad-prefs.test.mjs) |
| Settings desktop entry `org.xfce.mousepad-settings.desktop` | org.xfce.mousepad-settings.desktop.in | not built (build script line 260 installs only the main entry) | n/a | |
| Default font from `org.gnome.desktop.interface monospace-font-name` | mousepad-application.c:903-915 | not reachable (schema not installed) | n/a | |
| Plugin loading from `/usr/lib/mousepad/plugins` | mousepad-application.c:785-886 | yes (mousepad-dlfcn.c) | missing | no plugin code found |
| Keyboard shortcuts loaded from and saved to `$XDG_CONFIG_HOME/Mousepad/accels.scm` | mousepad-application.c:603, :1229 | yes | missing | no accel code found |
| Default accelerators for every action (listed in group 3) | mousepad-application.c:614-750 | yes | partial | mousepad.view.ts:111-115 maps Ctrl+N, O, S, W, Q, A, Z and Ctrl+Shift+Z only |

## 2. Windows and tabs

| Feature | Upstream | Wasm | JS | JS evidence |
| --- | --- | --- | --- | --- |
| New window (Ctrl+Shift+N) | mousepad-window.c:4394, mousepad-application.c:1320 | yes | partial | Primary maps a separate window; geometry and full view parity pending |
| New tab (Ctrl+N), inserted after the active tab | mousepad-window.c:4376, :2307 | yes | done | mousepad.view.ts:69, :113; mousepad.worker.ts:41; mousepad-window.ts:24-28 |
| Detach tab into a new window (Ctrl+D) | mousepad-window.c:4970, mousepad-application.c:1281 | yes | missing | no code found |
| Drag a tab to another Mousepad window (notebook group "Mousepad", detachable tabs) | mousepad-window.c:1197, :2330, :3103 | not reachable (Broadway drag and drop) | n/a | |
| Reorder tabs by dragging | mousepad-window.c:2329 | yes | done | GtkNotebook page-reordered updates primary document order; worker regression covers reorder and subsequent insertion |
| Scrollable tab row | mousepad-window.c:1188-1220 | yes | done | mousepad.view.ts:36 |
| Tab close button, its icon changes when the document is modified | mousepad-document.c:601-606, mousepad-close-button.c:136 | yes | missing | label only, mousepad.view.ts:95 |
| Modified marker on the tab | mousepad-close-button.c:136 | yes | partial | mousepad.view.ts:101 prefixes `*` to the label; upstream keeps the label and swaps the close icon |
| Tab tooltip with the full path (`~` for home) | mousepad-document.c:504, :586 | yes | missing | no code found |
| Dimmed tab label for read-only or viewer-mode documents | mousepad-document.c:514-533 | yes | missing | no code found |
| Middle click on a tab closes it | mousepad-window.c:3023-3050 | yes | missing | no code found |
| Right click on a tab opens the tab menu | mousepad-window.c:3046 | yes | missing | no code found |
| Double click on the empty tab bar opens a new document | mousepad-window.c:3060-3076 | yes | missing | no code found |
| Tabs hidden while one document is open (`always-show-tabs`) | mousepad-window.c:2703 | yes | done | always-show-tabs is read and tracked; notebook visibility derives from the setting and document count |
| Tabs expand to fill the row (`expand-tabs`) | mousepad-document.c:560-573 | yes | missing | no code found |
| Close tab (Ctrl+W) with the save changes prompt | mousepad-window.c:4988, :2356-2450 | yes | partial | Per-document Save/Discard/Cancel including unnamed and read-only Save As; session restore and exact dialog parity pending |
| Closing the last tab closes the window | mousepad-window.c:2905-2950 | yes | done | mousepad-window.ts:40; mousepad.worker.ts:49 |
| Window manager close asks about unsaved documents | mousepad-window.c:1465 | yes | partial | Multi-window close retains view on cancel, modal reply bypasses awaiting action; runtime regression and save flow tested |
| Window title: `*` when modified, full path with `~` (`path-in-title`) or basename, ` [Read Only]`, ` [Viewer Mode]`, ` - Mousepad` (`app-name-in-title`) | mousepad-window.c:2464-2509, mousepad-document.c:476-484 | yes | partial | mousepad-window.ts:31-34 builds `*` + full path without `~` + ` - Mousepad`, no read-only or viewer tag; set once at mousepad.worker.ts:29 and never updated (mousepad.view.ts:3, :28) |
| `Untitled N` names for new documents | mousepad-document.c:625-643 | yes | done | mousepad-document.ts:8; mousepad-application.ts:17 |
| Opening a file that is already open selects its tab | mousepad-window.c:2009-2093 | yes | done | mousepad.worker.ts:18-19 |
| Opening mode (tab, window, mixed) for the open dialog and remote opens | mousepad-application.c:756, :1113 | yes | partial | Remote opens honor setting and CLI override; Open dialog still uses current window |
| Remember window size, position and maximized state | mousepad-window.c:820-870, :1356-1416 | yes | missing | fixed 640x480 at mousepad.worker.ts:29 (the `state.window` defaults) |
| Fullscreen (F11) with per-bar fullscreen visibility | mousepad-window.c:5945, :2643-2700 | yes | missing | insensitive item, mousepad.view.ts:23 |
| Hide the menu bar (Ctrl+M); Alt or F10 shows it until focus leaves | mousepad-window.c:5869-5944, :2538-2640 | yes | missing | menu bar always packed, mousepad.view.ts:34-35 |
| Toolbar with style and icon size | mousepad-window.c:981-1032, :803-819 | yes | missing | insensitive item, mousepad.view.ts:23 |
| Statusbar | mousepad-window.c:1234-1272 | yes | partial | mousepad-statusbar.view.ts, packed at the end of the window box and shown by statusbar-visible (mousepad-window-bars.view.ts:91-98); no GtkEventBox in vgtk (labels take the presses); not browser-checked |
| Previous tab, next tab (Ctrl+Page_Up, Ctrl+Page_Down), wrapping with `cycle-tabs` | mousepad-window.c:6113, :6133, :2760 | yes | partial | Document menu and Ctrl+PageUp/Down, cycle setting; worker and Chromium DPR2 browser checks pass; full differential pending |
| Go to tab 1 to 9 (Alt+1 to Alt+9) | mousepad-window.c:6153, mousepad-application.c:676-684 | yes | partial | Alt+1..9 switches the corresponding primary document; dynamic radio menu entries remain missing |
| Font size zoom: Ctrl+scroll, Ctrl+plus, Ctrl+minus, Ctrl+0 | mousepad-window.c:1480-1500, :5764-5841 | yes | missing | no code found |
| Escape hides the find bar | mousepad-window.c:1526-1550 | yes | partial | capture keydown before any widget, mousepad-window-search.view.ts:52; not yet run in a browser |
| Menu item tooltips shown in the statusbar | mousepad-window.c:1552-1620 | yes | missing | no code found |
| Client-side decorations (`client-side-decorations`, restart required) | mousepad-util.c:469 | yes | missing | no code found |
| Root account warning bar | mousepad-window.c:1146-1186 | not reachable (uid 1000) | n/a | |
| Dropping files or text from other windows | mousepad-window.c:4125-4228 | not reachable (Broadway drag and drop) | n/a | |

## 3. Menus and accelerators

Menu model: `resources/gtk/menus.ui` and `resources/gtk/menus-common.ui`;
actions: `mousepad-window.c:560-668`, `mousepad-application.c:211-275`;
accelerators: `mousepad-application.c:614-690`. The JS menu bar is a fixed
table (`mousepad.view.ts:19-26`) of plain labels without mnemonics or
accelerator labels, and an item is sensitive only when it has a command
(`mousepad.view.ts:76`). The JS Document menu also has an "Encoding" item
(`mousepad.view.ts:24`) that upstream does not have.

| Feature | Upstream | Wasm | JS | JS evidence |
| --- | --- | --- | --- | --- |
| Menu mnemonics (`_File`, `_Edit`) and accelerator labels in menus | menus.ui:19-378 | yes | missing | mousepad.view.ts:19-25 |
| Menu sensitivity and check or radio state follow the actions | mousepad-window.c:2733-2819, :3416, :3435 | yes | missing | fixed at creation, mousepad.view.ts:76 |
| Menu icons (`old-style-menu`) | mousepad-window.c:1291, :1632-1657 | yes | missing | no code found |
| File > New (Ctrl+N) | menus-common.ui:33, mousepad-window.c:573 | yes | done | mousepad.view.ts:20, :69, :113 |
| File > New Window (Ctrl+Shift+N) | menus.ui:27, mousepad-window.c:574 | yes | partial | Menu and accelerator invoke primary window creation; full visual parity pending |
| File > New From Template submenu (files under `~/Templates`) | menus.ui:31, mousepad-window.c:575-576, :3457-3663, :4407 | yes | missing | mousepad.view.ts:20 |
| File > Open... (Ctrl+O) | menus-common.ui:42, mousepad-window.c:578, :4497 | yes | partial | mousepad.view.ts:54-59, :63; dialog differences in group 4 |
| File > Open Recent submenu and Clear History | menus.ui:42-52, mousepad-window.c:579-581, :3980, :4540, :4564 | yes | missing | mousepad.view.ts:20 |
| File > Save (Ctrl+S) | menus-common.ui:51, mousepad-window.c:583, :4587-4679 | yes | partial | Named and unnamed Save, per-document format, changed-on-disk and read-only fallback; full GTK parity pending |
| File > Save As... (Ctrl+Shift+S) | menus-common.ui:60, mousepad-window.c:584, :4680 | yes | partial | Guest folder navigation, name, encoding, overwrite confirmation and cancellation; filters and exact chooser layout pending |
| File > Save All | menus.ui:68, mousepad-window.c:585, :4761 | yes | partial | Named saves followed by queued unnamed/read-only/conflict documents; source regression covers ordering, complete GTK parity pending |
| File > Reload (F5) | menus-common.ui:69, mousepad-window.c:586, :4867 | yes | partial | Reload preserves cursor and clears undo; modified prompt, read failure retains existing text; exact parity pending |
| File > Print... (Ctrl+P) | menus.ui:79, mousepad-window.c:588, :4938 | yes (print to file) | missing | mousepad.view.ts:20 |
| File > Detach Tab (Ctrl+D) | menus-common.ui:79, mousepad-window.c:590 | yes | missing | not in the JS menu table |
| File > Close Tab (Ctrl+W) | menus-common.ui:87, mousepad-window.c:592 | yes | partial | mousepad.view.ts:20, :64, :113; prompt in group 4 |
| File > Close Window (Ctrl+Shift+W) | menus.ui:97, mousepad-window.c:593, :5004 | yes | partial | mousepad.view.ts:20 maps it to `quit`; no Ctrl+Shift+W |
| File > Quit (Ctrl+Q) | menus.ui:102, mousepad-application.c:214, :1653 | yes | partial | mousepad.view.ts:20, :113; mousepad.worker.ts:50-53; prompt in group 4 |
| Edit > Undo (Ctrl+Z) | menus-common.ui:98, mousepad-window.c:596, :5063 | yes | done | mousepad.view.ts:21, :65, :113; gtksourceview/gtksourcebuffer.ts:53-54 |
| Edit > Redo (Ctrl+Y; GtkSourceView also binds Ctrl+Shift+Z) | menus-common.ui:107, mousepad-window.c:597, gsv/gtksourceview.c:973 | yes | partial | mousepad.view.ts:66, :113 map Ctrl+Shift+Z only; Ctrl+Y does nothing |
| Edit > Cut (Ctrl+X) | menus-common.ui:116, mousepad-window.c:599, :5095 | yes | partial | Shared clipboard broker and selection sensitivity; Firefox DPR2 Cut/Paste and Save pass; clipboard history pending |
| Edit > Copy (Ctrl+C) | menus-common.ui:125, mousepad-window.c:600, :5114 | yes | partial | Shared clipboard broker and selection sensitivity tested; clipboard history pending |
| Edit > Paste (Ctrl+V) | menus-common.ui:134, mousepad-window.c:601, :5133 | yes | partial | Shared clipboard broker, revision guard and grouped undo; Firefox DPR2 passes; clipboard history pending |
| Edit > Paste Special > Paste from History | menus-common.ui:238, mousepad-window.c:603, :5170, mousepad-history.c:1246, :1327 | yes | missing | not in the JS menu table |
| Edit > Paste Special > Paste as Column | menus-common.ui:243, mousepad-window.c:604, :5203, mousepad-view.c:1022 | yes | missing | not in the JS menu table |
| Edit > Delete Selection (Delete) | menus-common.ui:249, mousepad-window.c:605, :5219 | yes | partial | Menu and keyboard delete selection; complete text-view differential pending |
| Edit > Delete Line (Ctrl+Shift+Delete) | menus-common.ui:255, mousepad-window.c:606, :5235 | yes | partial | GTK paragraph deletion and grouped undo tested; browser differential pending |
| Edit > Select All (Ctrl+A) | menus-common.ui:143, mousepad-window.c:608, :5251 | yes | done | mousepad.view.ts:21, :67, :113 |
| Edit > Convert > To Lowercase, To Uppercase, To Title Case, To Opposite Case (Ctrl+Alt+U) | menus-common.ui:267-284, mousepad-window.c:611-614, :5267-5330 | yes | partial | Case-conversion submenu and Ctrl+Alt+U use GtkSourceBuffer; scalar ranges and undo tested; full differential pending |
| Edit > Convert > Tabs to Spaces, Leading Spaces to Tabs | menus-common.ui:289-296, mousepad-window.c:616-617, mousepad-view.c:1118 | yes | missing | not in the JS menu table |
| Edit > Convert > Strip Trailing Spaces | menus-common.ui:301, mousepad-window.c:619, mousepad-view.c:1292 | yes | missing | not in the JS menu table |
| Edit > Convert > Transpose (Ctrl+T) | menus-common.ui:308, mousepad-window.c:621, mousepad-view.c:929 | yes | missing | not in the JS menu table |
| Edit > Move > One Line Up, One Line Down (Alt+Up, Alt+Down) | menus-common.ui:318-325, mousepad-window.c:623-624, mousepad-view.c:635-655 | yes | missing | not in the JS menu table |
| Edit > Move > One Word Left, One Word Right (Alt+Left, Alt+Right) | menus-common.ui:328-335, mousepad-window.c:625-626, mousepad-view.c:656-706 | yes | missing | not in the JS menu table |
| Edit > Duplicate Line / Selection | menus-common.ui:339, mousepad-window.c:627, mousepad-view.c:1362 | yes | partial | Plain text line/selection duplication and undo tested; rich tag copying not ported |
| Edit > Increase Indent (Ctrl+I), Decrease Indent (Ctrl+U) | menus-common.ui:344-352, mousepad-window.c:628-629, gsv/gtksourceview.c:3271, :3425 | yes | missing | not in the JS menu table |
| Edit > Preferences... | menus.ui:130, mousepad-application.c:1625 | yes | partial | app.preferences through gaction (mousepad-window-bars.view.ts:21-27), one dialog per application, transient for the active window, tested in mousepad-prefs.test.mjs; not browser-checked |
| Edit > Shortcuts... (shortcuts plugin enabled) | plugins/shortcuts-plugin/shortcuts-plugin.c:614-650 | yes | missing | no plugin code found |
| Search > Find (Ctrl+F) | menus-common.ui:154, mousepad-window.c:632, :5555 | yes | partial | mousepad.view.ts:28, :243, mousepad-window-search.view.ts:140 (selection text, regex-escaped with enable-regex, as mousepad_util_get_selection; no selection leaves the entry as it was); not yet run in a browser |
| Search > Find Next (Ctrl+G), Find Previous (Ctrl+Shift+G) | menus.ui:147-154, mousepad-window.c:633-634, :5611, :5628 | yes | partial | mousepad.view.ts:243, mousepad-window-search.view.ts:187; act only once the bar exists, as upstream; not yet run in a browser |
| Search > Find and Replace... (Ctrl+R) | menus-common.ui:163, mousepad-window.c:635, :5681 | yes | partial | mousepad.view.ts:243, mousepad-window-search.view.ts:167; not yet run in a browser |
| Search > Incremental Search (check) | menus.ui:163-165, mousepad-application.c:259 | yes | partial | check item bound to state.search.incremental, mousepad.view.ts:170, mousepad-window-search.view.ts:187; the menu has no section separators; not yet run in a browser |
| Search > Highlight All (check) | menus.ui:168-170, mousepad-application.c:260 | yes | partial | check item, mousepad-window-search.view.ts:187; matches use the classic scheme search-match background (mousepad-search.ts:37) whatever the color scheme; not yet run in a browser |
| Search > Go to... (Ctrl+L) | menus-common.ui:172, mousepad-window.c:637, :5730 | yes | partial | Go To menu and shortcut; signed visual columns and actual Firefox DPR2 caret pass; dialog RGBA parity pending |
| View > Select Font... | menus.ui:187, mousepad-window.c:640, :5751 | yes | missing | insensitive item, mousepad.view.ts:23 |
| View > Color Scheme submenu (None and the installed schemes) | menus.ui:194-205, mousepad-application.c:1552-1598 | yes | missing | mousepad.view.ts:23 |
| View > Line Numbers (check) | menus.ui:209-211 | yes | partial | check item writes show-line-numbers through app.preferences.view.show-line-numbers (tested in mousepad-prefs.test.mjs); no visible gutter: src/vgtk/widgets/textView.ts:40 has an empty gutter and no GtkSourceGutterRendererLines port |
| View > Menubar (Ctrl+M), Toolbar, Statusbar (checks) | menus.ui:216-228, mousepad-window.c:641-643, :5842 | yes | partial | win actions toggle the settings (mousepad-window-bars.ts activate, tested in mousepad-prefs.test.mjs); Ctrl+M in mousepad.view.ts keydown; the menubar and statusbar hide and show; there is no toolbar, so Toolbar only writes its setting; no Alt reveal of a hidden menubar (mousepad_window_menubar_key_event); not browser-checked |
| View > Fullscreen (F11) | menus-common.ui:183, mousepad-window.c:645 | yes | missing | mousepad.view.ts:23 |
| Document > Word Wrap (check) | menus.ui:245-247 | yes | partial | mousepad.view.ts:24, :68 flips the current tab only; no check state, other tabs unchanged, not saved |
| Document > Auto Indent (check) | menus.ui:250-252 | yes | missing | mousepad.view.ts:24 |
| Document > Tab Size submenu: 2, 3, 4, 8, Other... | menus.ui:254-286, mousepad-window.c:650, :5993, :3664 | yes | missing | mousepad.view.ts:24 |
| Document > Tab Size > Insert Spaces (check) | menus.ui:289-293 | yes | missing | not in the JS menu table |
| Document > Filetype submenu (Plain Text and languages by section) | menus.ui:299-310, mousepad-application.c:1494-1551, mousepad-window.c:6025 | yes | missing | mousepad.view.ts:24 |
| Document > Line Ending: Unix (LF), Mac (CR), DOS / Windows (CR LF) | menus.ui:313-332, mousepad-window.c:655, :5967 | yes | partial | Radio menu changes current document format and marks modified; exact output verified, menu visual parity pending |
| Document > Write Unicode BOM (check) | menus.ui:338-340, mousepad-window.c:657, :6050 | yes | partial | Check menu marks modified; incompatible encoding changes to UTF-8; exact byte tests, menu visual parity pending |
| Document > Viewer Mode (check) | menus.ui:343-345, mousepad-window.c:658, :6079 | yes | missing | not in the JS menu table |
| Document > Previous Tab, Next Tab | menus.ui:350-358 | yes | missing | not in the JS menu table |
| Document > list of open tabs (radio) | menus.ui:362, mousepad-window.c:648, :3876-3960 | yes | missing | not in the JS menu table |
| Help > Contents (F1): opens https://docs.xfce.org/apps/mousepad/start | menus.ui:370, mousepad-window.c:666, mousepad-dialogs.c:112-128 | yes (URI launch through GIO, unverified in the session) | missing | insensitive item, mousepad.view.ts:25 |
| Help > About | menus.ui:376, mousepad-window.c:667, mousepad-dialogs.c:56 | yes | missing | mousepad.view.ts:25 |
| Tab context menu: Save, Save As..., Reload, Detach Tab, Close Tab | menus.ui:387-415 | yes | missing | no code found |
| Text view context menu: undo, redo, cut, copy, paste, Paste Special, delete, select all, Convert, Move, duplicate, indent, and Menubar while the menu bar is hidden | menus.ui:422-450, mousepad-window.c:3723-3780, :5857 | yes | missing | src/vgtk/widgets/textView.ts has no context menu handler; the browser menu shows |
| Toolbar items: New, Open, Save, Save As, Reload, Close Tab, Undo, Redo, Cut, Copy, Paste, Find, Find and Replace, Go to, Fullscreen | menus.ui:464-535 | yes | missing | no toolbar code found |

## 4. Dialogs

| Feature | Upstream | Wasm | JS | JS evidence |
| --- | --- | --- | --- | --- |
| Open File: multiple selection, local files, "Text Files" and "All Files" filters, encoding combo | mousepad-dialogs.c:1215-1281, :1118, :1018 | yes | partial | mousepad.view.ts:54-59 single file, no filters, no encoding combo |
| Save As: overwrite confirmation, current name and folder, last save location, filters, encoding combo | mousepad-dialogs.c:1139-1214 | yes | partial | Name, current/last folder, encoding, overwrite confirmation; file filters and exact GTK chooser layout pending |
| Save Changes: Don't Save, Cancel, Save (Save As for read-only documents), one per modified document | mousepad-dialogs.c:372-444, mousepad-window.c:2356 | yes | partial | Save/Discard/Cancel per modified document, including read-only and unnamed Save As; exact dialog visual parity pending |
| Reload confirmation (Save As, Reload, Cancel) | mousepad-dialogs.c:520-562 | yes | partial | Save As/Revert/Cancel implemented, failed reload preserves text intentionally; exact dialog parity pending |
| Externally Modified: reload from disk, or continue saving over the change | mousepad-dialogs.c:445-519, mousepad-window.c:3187-3245, :4613 | yes | partial | Save conflict dialog supports cancel, Save As, and overwrite; proactive file monitor and reload notification pending |
| Encoding dialog for a file that is not valid in the chosen encoding (UTF-8, system, ISO-8859-15, other; preview while testing) | mousepad-encoding-dialog.c:642, :112-232, :318-502, mousepad-window.c:2146, :2215 | yes | partial | Title, Default/System/History/Other radios, the tested store and partial fallback store, subtitle, activation order, progress and its Cancel, preview read with make_valid and the error label: mousepad-encoding-dialog.ts (worker) and mousepad-encoding-dialog.view.ts; open, retry, Cancel (no tab, empty window destroyed) and the waiting remote tested in mousepad-gapplication.test.mjs. Differences: no recent history, so the History radio never shows; vgtk GtkComboBox has no wrap-width grid; each preview is a worker round trip during which OK is insensitive; the view is typechecked, not browser-checked |
| Confirm encoding when a BOM disagrees with the chosen encoding | mousepad-dialogs.c:563-599 | yes | partial | mousepad_dialogs_confirm_encoding as a vgtk GtkMessageDialog (yes-no) on the active window, wired into every mousepad_file_open that reads a BOM (open and reload); Yes and No tested in mousepad-gapplication.test.mjs. vgtk's yes-no buttons are "No"/"Yes" without the "_No"/"_Yes" mnemonics; not browser-checked |
| Go to: line and column spin buttons | mousepad-dialogs.c:173-330 | yes | partial | GtkSpinButton signed ranges follow the current line; Firefox DPR2 functional smoke passes; exact dialog rendering pending |
| Other tab size | mousepad-dialogs.c:131-172 | yes | missing | no code found |
| Clear recent history confirmation | mousepad-dialogs.c:331-371 | yes | partial | mousepad-prefs-dialog.view.ts clearRecent (title, texts, Cancel and Clea_r), asked by the recent spin at 0 (tested in mousepad-prefs.test.mjs); the Clear button has no edit-clear image; transient for the Mousepad window, not the prefs dialog; there is no recent history to wipe |
| Session restore question after a crash | mousepad-dialogs.c:600-673 | yes | missing | no code found |
| Font chooser | mousepad-dialogs.c:1282-1319 | yes | missing | no code found |
| About: version, comments, GPL-2.0 license, website, logo | mousepad-dialogs.c:56-83 | yes | missing | no code found |
| Error dialog with title and GIO message (open, save, reload, print, permission denied) | mousepad-dialogs.c:84-111, mousepad-window.c:2229, :4668, :4924, :4959 | yes | partial | mousepad.view.ts:136-139 dialog titled "Mousepad" with the raw error string |
| Help browser error | mousepad-dialogs.c:123-126 | yes | missing | no code found |
| Find bar: entry with history, previous and next, Match case, Match whole word, Regular expression, hide button, occurrence label, overflow menu | mousepad-search-bar.c:221-370, :398-482, :561-594 | yes | partial | mousepad-search-bar.view.ts:34-161, history combo via the new has-entry GtkComboBoxText (src/vgtk/widgets/misc.ts); no overflow menu proxies and no spinner; engine tested in mousepad-search.test.mjs; not yet run in a browser |
| Find and Replace dialog: search and replace entries with history, direction Up or Down, Wrap around, Match case, Match whole word, Regular expression, Replace all in Selection, Document or All Documents, Find, Replace, Close, occurrence hint | mousepad-replace-dialog.c:246-431, :458-627 | yes | partial | mousepad-replace-dialog.view.ts:32-213, title "Find and Replace", response logic :154; no spinner, no fake-label pre-sizing, size group emulated with min-width; not yet run in a browser |
| Print: GTK print dialog with Mousepad's tab (page headers, line numbers and interval, text wrapping, syntax colors, header, body and line number fonts), settings in `$XDG_CONFIG_HOME/Mousepad/mousepadrc` | mousepad-print.c:553-708, :139, :322, :739-772, gsv/gtksourceprintcompositor.c | yes (print to file only) | missing | no code found |

Preferences dialog (`resources/ui/mousepad-prefs-dialog.ui`,
`mousepad-prefs-dialog.c:613-712`). Ported 2026-12-01: the settings logic in
`mousepad-prefs-dialog.ts` (bindings and handlers over property objects, the
single-dialog controller), the widgets in `mousepad-prefs-dialog.view.ts`, the
.ui data in `mousepad-prefs-dialog-ui.ts`, the app setting actions in
`mousepad-application.ts`. The process side is tested in
`mousepad-prefs.test.mjs`; no row is `done` because the view was not run in a
browser.

| Feature | Upstream | Wasm | JS | JS evidence |
| --- | --- | --- | --- | --- |
| Dialog shell: notebook with View, Editor, Window, File, Plugins tabs | mousepad-prefs-dialog.ui:218, mousepad-prefs-dialog.c:613 | yes | partial | title "Mousepad Preferences", icon preferences-desktop, notebook with the five tabs from the .ui (mousepad-prefs-dialog.view.ts build), one dialog per application (mousepad-prefs-dialog.ts MousepadPrefsController). Upstream 0.7.0 has no Help or Close button, so neither does this; closing is the window close button or Escape. not browser-checked |
| View: Show line numbers | mousepad-prefs-dialog.ui:244 | yes | partial | check bound to its app action (mousepad-prefs-dialog.view.ts:142-171), action and setting tested in mousepad-prefs.test.mjs; no gutter renders it |
| View: Display whitespace | mousepad-prefs-dialog.ui:258 | yes | partial | check bound to its app action (mousepad-prefs-dialog.view.ts:142-171), action and setting tested in mousepad-prefs.test.mjs; no space drawer renders it |
| View: Display line endings | mousepad-prefs-dialog.ui:272 | yes | partial | check bound to its app action (mousepad-prefs-dialog.view.ts:142-171), action and setting tested in mousepad-prefs.test.mjs; no space drawer renders it |
| View: Long line margin at column (check and spin) | mousepad-prefs-dialog.ui:289-330, mousepad-prefs-dialog.c:675 | yes | partial | check, and the spin (adjustment 0-9999, key range 1-1000 with the out-of-range warning) in a box whose sensitivity follows the check; tested in mousepad-prefs.test.mjs; no right margin renders; not browser-checked |
| View: Highlight current line | mousepad-prefs-dialog.ui:341 | yes | partial | check bound to its app action (mousepad-prefs-dialog.view.ts:142-171), action and setting tested in mousepad-prefs.test.mjs; the text view does not apply it |
| View: Highlight matching brackets | mousepad-prefs-dialog.ui:355 | yes | partial | check bound to its app action (mousepad-prefs-dialog.view.ts:142-171), action and setting tested in mousepad-prefs.test.mjs; the text view does not apply it |
| View: Wrap long lines | mousepad-prefs-dialog.ui:369 | yes | partial | check bound to its app action (mousepad-prefs-dialog.view.ts:142-171), action and setting tested in mousepad-prefs.test.mjs; the text view does not apply it |
| View: Use system monospace font, font button | mousepad-prefs-dialog.ui:413-430, mousepad-prefs-dialog.c:660 | yes | partial | check plus GtkFontButton bound to font-name (G_SETTINGS_BIND_DEFAULT and NO_SENSITIVITY), insensitive while the check is on; the vgtk GtkFontChooserDialog is simpler (no preview, no preselection) and the font string is not normalized through Pango; tested in mousepad-prefs.test.mjs; not browser-checked |
| View: Color scheme combo | mousepad-prefs-dialog.ui:467, mousepad-prefs-dialog.c:377-484 | yes | partial | "None" plus the GtkSourceStyleSchemeManager ids from the guest data dirs, both directions and the blocked flag tested in mousepad-prefs.test.mjs; schemes are not applied to the text view; not browser-checked |
| Editor: Tab width spin | mousepad-prefs-dialog.ui:537-570, mousepad-prefs-dialog.c:678 | yes | partial | G_SETTINGS_BIND_DEFAULT on tab-width, tested in mousepad-prefs.test.mjs; the view uses tab-width for tab stops and the statusbar column; not browser-checked |
| Editor: Tab mode combo (tabs or spaces) | mousepad-prefs-dialog.ui:548, :572, mousepad-prefs-dialog.c:485-522 | yes | partial | combo row 0 tabs, 1 spaces, both directions tested in mousepad-prefs.test.mjs; insert-spaces has no effect in the text view; not browser-checked |
| Editor: Enable automatic indentation | mousepad-prefs-dialog.ui:590 | yes | partial | check bound to its app action (mousepad-prefs-dialog.view.ts:173-192), action and setting tested in mousepad-prefs.test.mjs; the text view does not apply it |
| Editor: Tab indents the selection, Shift+Tab unindents | mousepad-prefs-dialog.ui:634 | yes | partial | check bound to its app action (mousepad-prefs-dialog.view.ts:173-192), action and setting tested in mousepad-prefs.test.mjs; the text view does not apply it |
| Editor: Backspace deletes indent spaces as tabs | mousepad-prefs-dialog.ui:651-656 | yes | partial | check bound to its app action (mousepad-prefs-dialog.view.ts:173-192), action and setting tested in mousepad-prefs.test.mjs; the text view does not apply it |
| Editor: Home/End smart behavior combo | mousepad-prefs-dialog.ui:671-690, mousepad-prefs-dialog.c:682 | yes | partial | active-id binding on smart-home-end, tested in mousepad-prefs.test.mjs; the text view does not apply it; not browser-checked |
| Window: Client-side decorations (restart required) | mousepad-prefs-dialog.ui:763 | yes | partial | check bound to its app action (mousepad-prefs-dialog.view.ts:194-224), action and setting tested in mousepad-prefs.test.mjs; no CSD in the port |
| Window: Show full filename in title bar | mousepad-prefs-dialog.ui:777 | yes | partial | check bound to its app action (mousepad-prefs-dialog.view.ts:194-224), action and setting tested in mousepad-prefs.test.mjs; the title does not follow it yet |
| Window: Show application name in title bar | mousepad-prefs-dialog.ui:791 | yes | partial | check bound to its app action (mousepad-prefs-dialog.view.ts:194-224), action and setting tested in mousepad-prefs.test.mjs; the title does not follow it yet |
| Window: Remember window size, position, state | mousepad-prefs-dialog.ui:805-836 | yes | partial | check bound to its app action (mousepad-prefs-dialog.view.ts:194-224), action and setting tested in mousepad-prefs.test.mjs; geometry is not saved |
| Window: Show toolbar, Style combo, Icon Size combo | mousepad-prefs-dialog.ui:877-940, mousepad-prefs-dialog.c:685-688 | yes | partial | check plus the two active-id combos, sensitive while the check is on, tested in mousepad-prefs.test.mjs; no toolbar in the view; not browser-checked |
| Window: Always show tabs even with one file | mousepad-prefs-dialog.ui:982 | yes | partial | check bound to its app action (mousepad-prefs-dialog.view.ts:194-224), action and setting tested in mousepad-prefs.test.mjs; the notebook follows it |
| Window: Expand tabs to fill available space | mousepad-prefs-dialog.ui:996 | yes | partial | check bound to its app action (mousepad-prefs-dialog.view.ts:194-224), action and setting tested in mousepad-prefs.test.mjs; the tabs do not follow it |
| Window: Cycled notebook tab switching | mousepad-prefs-dialog.ui:1010 | yes | partial | check bound to its app action (mousepad-prefs-dialog.view.ts:194-224), action and setting tested in mousepad-prefs.test.mjs; tab navigation follows it |
| Window: Open files in (tab, window, mixed) | mousepad-prefs-dialog.ui:1030-1060, mousepad-prefs-dialog.c:691 | yes | partial | active-id binding on opening-mode, tested in mousepad-prefs.test.mjs, which the application reads; not browser-checked |
| File: Ensure new line at file end | mousepad-prefs-dialog.ui:1124 | yes | partial | check bound to its app action (mousepad-prefs-dialog.view.ts:226-254), action and setting tested in mousepad-prefs.test.mjs; saving follows it |
| File: Make a copy with '~' suffix | mousepad-prefs-dialog.ui:1138 | yes | partial | check bound to its app action (mousepad-prefs-dialog.view.ts:226-254), action and setting tested in mousepad-prefs.test.mjs; no backup is made |
| File: Session restore combo | mousepad-prefs-dialog.ui:1188-1220, mousepad-prefs-dialog.c:694 | yes | partial | active-id binding with the tooltip, tested in mousepad-prefs.test.mjs; no session restore; not browser-checked |
| File: Recent file menu length | mousepad-prefs-dialog.ui:1233-1255, mousepad-prefs-dialog.c:593-612 | yes | partial | G_SETTINGS_BIND_GET plus the value-changed handler and the clear history question at 0, tested in mousepad-prefs.test.mjs; no recent menu; not browser-checked |
| File: Search history size | mousepad-prefs-dialog.ui:1260-1285, mousepad-prefs-dialog.c:671 | yes | partial | G_SETTINGS_BIND_DEFAULT on state.search.history-size, tested in mousepad-prefs.test.mjs; no search history; not browser-checked |
| File: File monitoring, Automatic reloading | mousepad-prefs-dialog.ui:1327-1360 | yes | partial | two checks, Automatic reloading sensitive while File monitoring is on; tested in mousepad-prefs.test.mjs; no file monitor; not browser-checked |
| File: Default encoding combo | mousepad-prefs-dialog.ui:1378-1410, mousepad-prefs-dialog.c:523-592 | yes | partial | one row per encoding, both directions and an unknown charset (no row) tested in mousepad-prefs.test.mjs; vgtk GtkComboBox has no wrap-width grid, so the 62 rows are one list; not browser-checked |
| Plugins: one check per plugin by category, with tooltip, accel label and a settings button (popover) | mousepad-prefs-dialog.ui:1446, mousepad-prefs-dialog.c:276-376, :137-264 | yes | partial | filled on the first switch to the tab: frame "Application", the "Shortcuts Editor" check with accel label and tooltip on app.mousepad-plugin-shortcuts; the prefs button stays hidden because no plugin loads, so there is no shortcuts editor popover; not browser-checked |

### Search engine differences

The find bar, Find and Replace and the document search (`mousepad-search.ts`)
run on `gtksourceview/gtksourcesearchcontext.ts`. Literal searches use the
ported `gtk_text_iter_forward_search` (`gtksourceview/gtktextsearch.ts`) with
GLib's `g_utf8_casefold` table (`gtksourceview/gunicode.ts`); regex searches
translate the GRegex pattern (PCRE2 10.44 with UTF, UCP, NEWLINE_ANY,
MULTILINE and MATCH_NOTEMPTY) to an ECMAScript `v`-flag RegExp
(`gtksourceview/gregex.ts`); replacements use a translation of GLib's
`expand_escape` and `interpolate_replacement` (`\0`-`\9`, `\g<n>`,
`\g<name>`, `\t \n \v \r \f \a \b \\`, `\xhh`, `\x{h}`, octal, `\l \u \L \U
\E`). Known differences, checked against `mousepad-search.test.mjs` and the
upstream-derived `gtksourceview/gtksourcesearchcontext.test.mjs`:

- Not translated, reported as a regex error (0 matches, red entry) where
  PCRE2 matches: recursion and subroutine calls `(?R)`, `(?1)`, `(?&name)`,
  `\g<n>` in a pattern (gregex.ts:285, :388), conditionals `(?(`, branch
  reset `(?|` (gregex.ts:285), backtracking verbs other than a leading
  `(*UTF)`, `(*UCP)`, `(*ANY)` (gregex.ts:242), `\G` and `\K`
  (gregex.ts:398, :400), POSIX collating elements `[.x.]` `[=x=]`
  (gregex.ts:437), Bidi_Class and other properties ECMAScript lacks
  (gregex.ts:69).
- A backreference to a group that did not participate matches the empty
  string in ECMAScript and fails in PCRE2 (gregex.ts:484), for example
  `(a)?b\1` matches "b".
- `\X` is approximated as `\r\n`, a non-mark with its marks, or a run of
  marks (gregex.ts:363), not the full extended grapheme cluster rules.
- With Match case off, `\p{Lu}`, `\p{Ll}` and `[:upper:]` `[:lower:]` also
  match the other case under the ECMAScript `i` flag; PCRE2 matches the
  property only (gregex.ts:52, :69).
- `[\d-z]`-style ranges from a class shorthand are an error in PCRE2 and a
  literal `-` here (gregex.ts:426).
- `\A`, `\z`, `\Z` and `^` `$` after `(?-m)` anchor at the buffer ends.
  Upstream they anchor at the ends of the subject that
  `regex_search_scan_segment` happens to pass, which depends on chunking
  (gregex.ts:149, :359).
- MATCH_NOTEMPTY: when ECMAScript finds an empty match, a pattern with `|`
  or a lazy quantifier is retried at the same start with a lookahead capture
  of the rest of the text (gregex.ts:65, :526), which costs time linear in
  the text after that position for each empty match.
- Compile error messages are GLib-style but not GLib's text; Mousepad does
  not display them.
- Character properties, case mappings and NFD come from the JS engine's
  Unicode tables, not PCRE2 10.44 / GLib 16.0.0 (gunicode.ts:7-9).
- The literal search does not skip U+FFFC object characters
  (`skip_nontext` of `forward_chars_with_skipping`, gtktextsearch.ts:72);
  Mousepad buffers hold no child anchors or pixbufs.
- `forward_async` and `backward_async` finish the whole scan before
  answering (gtksourcesearchcontext.ts:376), so "N of M" always has its
  position. Upstream scans only up to the match, and
  `gtk_source_search_context_get_occurrence_position` can return -1 when
  the text before the match is not scanned yet.
- `replace_all` takes the occurrences of a complete scan made before the
  first replacement, and regex captures from that text
  (gtksourcesearchcontext.ts:439). Upstream scans the parts not scanned yet
  after the earlier replacements, so a lookbehind, `\b` or `^` right next to
  a replaced match can see different text.
- After an edit, a regex search rescans the whole buffer
  (gtksourcesearchcontext.ts:234) instead of the edited lines; the
  occurrences are the same, the highlight is recomputed.
- Matches are highlighted with the classic scheme's search-match background
  #FFFF00 (mousepad-search.ts:37) whatever the color scheme, since the port
  applies no style scheme yet.
- No spinner in the find bar or the dialog (vgtk has no GtkSpinner), no
  overflow menu proxies in the find bar, and the replace dialog is not
  pre-sized with the fake "99999 of 99999 matches" label; its label size
  group is emulated with a min-width (mousepad-replace-dialog.view.ts:127).
- The combo box arrow of the find bar is hidden through the DOM
  (mousepad-search-bar.view.ts:55), not `gtk_container_forall`.
- The multi-document results of `mousepad_window_search_completed` are C
  statics shared by all windows of a process; here they are per window
  (mousepad-window-search.view.ts:43, mousepad-search.ts:257).
- Clipboard and Select All accelerators are skipped whenever the text view
  is not focused (mousepad.view.ts:240-241); upstream also enables them while
  the text view context menu is empty.
- Search > Find copies the selection only, as `mousepad_util_get_selection`;
  there is no word-under-cursor fallback upstream either.
- None of the search UI has been run in a browser yet (no build was made
  for this change).

## 5. Editing and the text view

Menu-driven edit operations (undo, redo, clipboard, paste from history, select
all, case changes, line moves, duplicate, indent, tab size, word wrap,
language, color scheme) are rows in group 3 and are not repeated here.

| Feature | Upstream | Wasm | JS | JS evidence |
| --- | --- | --- | --- | --- |
| Undo history: grouping, merge rules, unlimited levels, modified state, selection restore | gsv/gtksourceundomanagerdefault.c | yes | done | gtksourceview/gtksourceundomanagerdefault.ts, bound at gtksourceview/gtksourcebuffer.ts:53-55; file loads are not undoable (mousepad.view.ts:84) |
| Text input, IME composition, selection, caret | GtkTextView (GTK 3.24) | yes | partial | src/vgtk/widgets/textView.ts:48-51, :206-226; layout is provisional (mousepad.view.ts:3) |
| Overwrite mode (Insert key) with OVR in the statusbar | mousepad-document.c:424-442, :538, mousepad-statusbar.c:174, :287 | yes | missing | no overwrite code in src/vgtk/widgets/textView.ts |
| Tab width (`tab-width`, default 8) | mousepad-view.c:303 | yes | missing | not read; the browser default CSS tab size happens to be 8 |
| Insert spaces instead of tabs, indent width | mousepad-view.c:302-304 | yes | missing | no code found |
| Tab and Shift+Tab indent and unindent a selection (`indent-on-tab`, default on) | mousepad-view.c:301, gsv/gtksourceview.c:4312 | yes | missing | no code found |
| Smart backspace | mousepad-view.c:305, gsv/gtksourceview.c:3943 | yes | missing | no code found |
| Smart Home/End | mousepad-view.c:306, gsv/gtksourceview.c:2017 | yes | missing | no code found |
| Auto indent on Enter | mousepad-view.c:300, gsv/gtksourceview.c:4224 | yes | missing | no code found |
| Word wrap (`word-wrap`) | mousepad-view.c:315, :1554-1565 | yes | partial | mousepad.view.ts:68 per tab, from the menu only |
| Line numbers gutter | mousepad-view.c:310, gsv/gtksourcegutter.c, gsv/gtksourcegutterrendererlines.c | yes | missing | src/vgtk/widgets/textView.ts:40 creates an empty gutter element |
| Line marks gutter (`show-line-marks`) | mousepad-view.c:309, gsv/gtksourcegutterrenderermarks.c | yes | missing | no code found |
| Right margin line | mousepad-view.c:311-312, gsv/gtksourceview.c:2579 | yes | missing | no code found |
| Whitespace display, leading, inside and trailing locations | mousepad-view.c:1457-1523, mousepad-application.c:265-275, :1835, gsv/gtksourcespacedrawer.c | yes | missing | no code found |
| Line endings display | mousepad-view.c:1524 | yes | missing | no code found |
| Highlight current line | mousepad-view.c:313, gsv/gtksourceview.c:4440 | yes | missing | no code found |
| Matching bracket highlight (`match-braces`, default off) | mousepad-view.c:1566, :250, gsv/gtksourcebuffer.c | yes | partial | matching runs (gtksourceview/gtksourcebuffer.ts:127) with no style scheme, so nothing shows, and it is on whatever the setting (gtksourceview/gtksourcebuffer.ts:43) |
| Ctrl+% moves to the matching bracket | gsv/gtksourceview.c:1112, :337 | yes | missing | no code found |
| Ctrl+Shift+A and Ctrl+Shift+X change the number at the cursor | gsv/gtksourceview.c:1118-1129 | yes | missing | no code found |
| Viewport moves bound by GtkSourceView (`move-viewport`) | gsv/gtksourceview.c:1028-1105 | yes | missing | no code found |
| Language detection from file name and content type | mousepad-file.c:801-858, :1120, gsv/gtksourcelanguagemanager.c | yes | missing | gtksourceview/gtksourcelanguagemanager.ts guesses but is not used by mousepad.view.ts |
| Syntax coloring by language definition (off with the default `none` scheme) | mousepad-view.c:223-254, gsv/gtksourcecontextengine.c, gsv/gtksourcelanguage-parser-2.c | yes | missing | no context engine ported |
| Color schemes applied to text, current line, margin, brackets, search matches | mousepad-view.c:1536, gsv/gtksourcestylescheme.c | yes | missing | gtksourceview/gtksourcestyleschememanager.ts parses schemes; nothing applies them |
| Font (`font-name` or the system monospace font) | mousepad-view.c:255-279, :1426 | yes | partial | mousepad.view.ts:86 `monospace:true` uses the CSS `--vgtk-monospace` family (src/vgtk/widgets/textView.ts:92), not the setting |
| Statusbar: filetype label, click opens the Filetype menu | mousepad-statusbar.c:118-127, :196, :267 | yes | partial | "Filetype: None" label with tooltip (mousepad-statusbar.view.ts); always None (no language detection) and the click opens nothing (no Filetype menu in mousepad.view.ts) |
| Statusbar: encoding label | mousepad-statusbar.c:137, :253 | yes | partial | charset of the document encoding, MOUSEPAD_ENCODING_NONE shown as the default encoding (mousepad-window-bars.view.ts refresh); not browser-checked |
| Statusbar: Line, Column and Selection length | mousepad-statusbar.c:147, :230-252 | yes | partial | "Line: N Column: M" and " Selection: S" text of mousepad_statusbar_set_cursor_position, column from mousepadCursorPosition with tab width (mousepad-window-bars.view.ts refresh), updated on insert mark moves, edits, tab switches and tab-width changes; not browser-checked |
| Statusbar: OVR, a click toggles overwrite | mousepad-statusbar.c:157-166, :174 | yes | partial | "OVR" label, insensitive while overwrite is off (mousepad-statusbar.view.ts setOverwrite); a click emits enable-overwrite but GtkTextView has no overwrite mode, so it stays off |
| Ctrl+Space completion | gsv/gtksourceview.c:981 | not reachable (Mousepad adds no completion provider) | n/a | |

## 6. Files

| Feature | Upstream | Wasm | JS | JS evidence |
| --- | --- | --- | --- | --- |
| Load UTF-8 text | mousepad-file.c:879-1133 | yes | done | mousepad-file.ts:9 strict decode |
| Load in other encodings (`default-encoding`, `--encoding`, open dialog combo) | mousepad-encoding.c:30-109, mousepad-file.c:980-1030 | yes | partial | g_convert (glib/gconvert.c 2.86) over a translation of musl iconv.c, the libc iconv mousepad.wasm links (mousepad-iconv.ts): EUC-JP, SHIFT_JIS, ISO-2022-JP both ways, GB18030, GB2312, GBK, BIG5, BIG5-HKSCS, EUC-KR decode only, and the 19 table charsets musl lacks fail as iconv_open EINVAL does; differential against musl built for the host in mousepad-encoding.test.mjs and mousepad-file.test.mjs. Open dialog combo still missing |
| Invalid bytes: encoding dialog, or load the valid part | mousepad-file.c:1005-1027, mousepad-window.c:2146 | yes | partial | ERROR_CONVERTING_FAILED and ERROR_ENCODING_NOT_VALID run the encoding dialog and retry with make_valid (mousepad-encoding-dialog.ts mousepadWindowOpenFile); dialog differences in group 4 |
| BOM detection on load (UTF-8, UTF-16, UTF-32) | mousepad-encoding.c:205-272, mousepad-file.c:950-978 | yes | done | UTF-8/16/32 BOM detection covered by mousepad-file.test.mjs differential |
| Write BOM on save | mousepad-encoding.c:273, mousepad-file.c:732-767, :1195 | yes | done | Per-document BOM and encoding passed to save core; byte regression covers BOM toggle |
| Save in the document encoding | mousepad-file.c:1195-1319 | yes | done | Per-document format and Save As encoding; conversion is the wasm build's musl iconv, so decode-only CJK charsets fail with NO_CONVERSION and unrepresentable characters with "Unrepresentable character in conversion input"; mousepad-file.test.mjs save differential |
| Line ending detection (LF, CR, CR LF) | mousepad-file.c:1027-1050 | yes | done | LF/CR/CRLF detection and decoding covered by differential |
| Line ending conversion on save | mousepad-file.c:1200-1232 | yes | done | Per-document LF/CR/CRLF propagated to save core; exact byte tests |
| Final newline only when `add-last-end-of-line` is on (default off) | mousepad-file.c:1235-1265 | yes | done | Setting and save bytes covered by file and GApplication tests |
| Atomic save through `g_file_replace` | mousepad-file.c:1146-1194 | yes | done | Existing translated GIO replacement used; new-file path uses exclusive create when available |
| Backup copy with `~` suffix (`make-backup`) | mousepad-file.c:1338 | yes | partial | File core supports backup and worker reads setting; full UI and external conflict handling pending |
| Save refused when the file changed on disk since loading (etag), then Externally Modified | mousepad-file.c:1146, :1336, mousepad-window.c:4613 | yes | partial | Per-document version checked at save and overwrite prompts; guest mtime resolution limits detection, no strong CAS |
| File monitoring (`monitor-changes`): GPollFileMonitor every 5 s in wasm, own saves ignored for `monitor-disabling-timer` (7000 ms vendor override) | mousepad-file.c:355-532, build script line 248 | yes | missing | no code found |
| Automatic reload of unmodified documents (`auto-reload`) | mousepad-window.c:3187-3245 | yes | missing | no code found |
| Deleted file detection | mousepad-file.c:340-354 | yes | partial | Missing named file detected during close; proactive monitor pending |
| Read-only detection (`access::can-write`), title tag, dimmed tab, Save goes to Save As | mousepad-file.c:638-665, mousepad-window.c:3268, :4640 | yes | partial | Read-only flag and Save As fallback/close prompt; title and dimmed tab still missing |
| Location and symlink changes update tab, title and monitor | mousepad-file.c:533-597, mousepad-window.c:3246 | yes | missing | no code found |
| Recent files through GtkRecentManager (`~/.local/share/recently-used.xbel`), limited by `recent-menu-items` | mousepad-history.c:126-211, :319 | yes | missing | no code found |
| Recent entries restore language, encoding and cursor on reopen | mousepad-history.c:212-318 | yes | missing | no code found |
| New from template: a copy of a file under `~/Templates` as an Untitled document | mousepad-window.c:4407-4496, mousepad-file.c:1100-1110 | yes | missing | no code found |
| Autosave every `autosave-timer` seconds to `~/.local/share/Mousepad/` and crash recovery | mousepad-file.c:1393-1572, mousepad-history.c:786-985 | yes | missing | no code found |
| Session save of windows, tabs, cursors and unsaved documents (`session-restore`) | mousepad-history.c:486-785 | yes | missing | no code found |
| Search and replace history (`history-size`, `search-history`, `replace-history`) | mousepad-history.c:986-1237 | yes | partial | mousepad-history-search.ts:28, worker mousepad-search-settings.ts:125-180, view mirror :103; tested in mousepad-search.test.mjs; the history is per process (C: per process too) but each window view keeps a mirror |
| Paste history | mousepad-history.c:1238-1358 | yes | missing | no code found |
| Relative paths resolved against the caller's working directory | mousepad-application.c:1080 | yes | done | mousepad.worker.ts:17 |
| Save as root through polkit (pkexec policy) | meson.build:212-230 (top level) | not built (`-Dpolkit=disabled`) | n/a | |

## 7. Settings

Storage. The wasm build uses upstream's `-Dkeyfile-settings=true`: GLib's
keyfile GSettings backend on `$XDG_CONFIG_HOME/Mousepad/settings.conf`
(`mousepad-settings-store.c:204-212`, `mousepad-private.h:48`), root path `/`,
so each schema path is a keyfile group (for example
`[org/xfce/mousepad/preferences/view]`). The standalone page keeps
`/home/xfce/.config/Mousepad/settings.conf` in the IndexedDB database
`/home/xfce` (`wasm/xfce/mousepad-wasm/www/mousepad-page.js:12-16`); in the
vibeOS session the same relative path lives under the session HOME
(`wasm/xfce/vibeos-session-wasm/www/vibeos-session.mjs:64`, `:72`). It is not
xfconf. The build adds one vendor override,
`org.xfce.mousepad.preferences.file monitor-disabling-timer=7000`
(`50_vibeos-mousepad.gschema.override`, build script lines 246 to 249).
Settings written by Mousepad are kept; a change made to the file by another
process while Mousepad runs is not noticed, because wasm GLib has no directory
monitor (`docs/MOUSEPAD_WASM.md:247-252`). Keyboard shortcuts live next to it
in `accels.scm`, print settings in `mousepadrc` (group 4).

The JS port neither reads nor writes any key: there is no GSettings, keyfile or
settings code under `src/xfce/mousepad/`. Every row is `missing`; the evidence
names the places where the JS port hardcodes a value.

| Key (type, default) | Upstream | Wasm | JS | JS evidence |
| --- | --- | --- | --- | --- |
| preferences.file.default-encoding (s, 'UTF-8') | gschema:67, mousepad-encoding.c:176 | yes | missing | UTF-8 hardcoded, mousepad-file.ts:9 |
| preferences.file.add-last-end-of-line (b, false) | gschema:75, mousepad-file.c:1235 | yes | missing | always on, mousepad-file.ts:14 |
| preferences.file.make-backup (b, false) | gschema:83, mousepad-file.c:1338 | yes | missing | no code found |
| preferences.file.monitor-changes (b, true) | gschema:91, mousepad-file.c:188, :456 | yes | missing | no code found |
| preferences.file.monitor-disabling-timer (u, 500; 7000 in wasm) | gschema:99, mousepad-file.c:393, :426, :587 | yes | missing | no code found |
| preferences.file.auto-reload (b, false) | gschema:110, mousepad-window.c:3201 | yes | missing | no code found |
| preferences.file.session-restore (enum never, after-a-crash, unsaved-documents, saved-documents, always; 'after-a-crash') | gschema:118, mousepad-history.c:405, mousepad-application.c:1019 | yes | missing | no code found |
| preferences.file.autosave-timer (u, 30) | gschema:127, mousepad-file.c:1450, :1505 | yes | missing | no code found |
| preferences.view.auto-indent (b, false) | gschema:142, mousepad-view.c:300 | yes | missing | no code found |
| preferences.view.font-name (s, 'Monospace 10') | gschema:150, mousepad-view.c:255, mousepad-dialogs.c:1295 | yes | missing | CSS monospace, mousepad.view.ts:86 |
| preferences.view.use-default-monospace-font (b, true) | gschema:158, mousepad-view.c:258, :322 | yes | missing | no code found |
| preferences.view.show-whitespace (b, false) | gschema:166, mousepad-view.c:307 | yes | missing | no code found |
| preferences.view.show-whitespace.leading (b, true) | gschema:293, mousepad-application.c:266, :1835 | yes | missing | no code found |
| preferences.view.show-whitespace.inside (b, true) | gschema:300, mousepad-application.c:268 | yes | missing | no code found |
| preferences.view.show-whitespace.trailing (b, true) | gschema:307, mousepad-application.c:270 | yes | missing | no code found |
| preferences.view.show-line-endings (b, false) | gschema:174, mousepad-view.c:308 | yes | missing | no code found |
| preferences.view.highlight-current-line (b, false) | gschema:182, mousepad-view.c:313 | yes | missing | no code found |
| preferences.view.indent-on-tab (b, true) | gschema:190, mousepad-view.c:301 | yes | missing | no code found |
| preferences.view.indent-width (i, -1) | gschema:198, mousepad-view.c:302 | yes | missing | no code found |
| preferences.view.insert-spaces (b, false) | gschema:207, mousepad-view.c:304 | yes | missing | no code found |
| preferences.view.right-margin-position (u, 80) | gschema:215, mousepad-view.c:312 | yes | missing | no code found |
| preferences.view.show-line-marks (b, false) | gschema:224, mousepad-view.c:309 | yes | missing | no code found |
| preferences.view.show-line-numbers (b, false) | gschema:229, mousepad-view.c:310 | yes | missing | written by View > Line Numbers and the dialog; no gutter renderer |
| preferences.view.show-right-margin (b, false) | gschema:237, mousepad-view.c:311 | yes | missing | no code found |
| preferences.view.smart-backspace (b, false) | gschema:245, mousepad-view.c:305 | yes | missing | no code found |
| preferences.view.smart-home-end (enum disabled, before, after, always; 'disabled') | gschema:253, mousepad-view.c:306 | yes | missing | no code found |
| preferences.view.tab-width (u, 8) | gschema:258, mousepad-view.c:303, mousepad-document.c:303 | yes | missing | no code found |
| preferences.view.word-wrap (b, false) | gschema:266, mousepad-view.c:315 | yes | missing | initial `'wrap-mode':'none'`, mousepad.view.ts:86 |
| preferences.view.match-braces (b, false) | gschema:274, mousepad-view.c:316 | yes | missing | always on, gtksourceview/gtksourcebuffer.ts:43 |
| preferences.view.color-scheme (s, 'none') | gschema:282, mousepad-view.c:314 | yes | missing | no scheme applied |
| preferences.window.toolbar-style (enum icons, text, both, both-horiz; 'icons') | gschema:318, mousepad-window.c:810 | yes | missing | no code found |
| preferences.window.toolbar-icon-size (enum menu to dialog; 'small-toolbar') | gschema:326, mousepad-window.c:811 | yes | missing | no code found |
| preferences.window.always-show-tabs (b, false) | gschema:333, mousepad-window.c:2710 | yes | done | Worker publishes live preference; notebook uses it when selecting tab strip visibility |
| preferences.window.expand-tabs (b, true) | gschema:341, mousepad-document.c:564 | yes | missing | no code found |
| preferences.window.cycle-tabs (b, false) | gschema:348, mousepad-window.c:2760 | yes | done | Worker tab navigation honors the setting; true wrapping source regression and default false browser check |
| preferences.window.opening-mode (enum tab, window, mixed; 'tab') | gschema:356, mousepad-application.c:758 | yes | missing | no code found |
| preferences.window.default-tab-sizes (s, '2,3,4,8') | gschema:364; no reader in the 0.7.0 sources | yes (stored only) | missing | no code found |
| preferences.window.path-in-title (b, true) | gschema:372, mousepad-window.c:2476 | yes | missing | full path hardcoded, mousepad-window.ts:33 |
| preferences.window.app-name-in-title (b, true) | gschema:380, mousepad-window.c:2479 | yes | missing | suffix hardcoded, mousepad-window.ts:33 |
| preferences.window.recent-menu-items (u, 10) | gschema:388, mousepad-history.c:148 | yes | missing | no code found |
| preferences.window.remember-size (b, true) | gschema:398, mousepad-window.c:824, :1362 | yes | missing | no code found |
| preferences.window.remember-position (b, false) | gschema:405, mousepad-window.c:825 | yes | missing | no code found |
| preferences.window.remember-state (b, true) | gschema:416, mousepad-window.c:826 | yes | missing | no code found |
| preferences.window.menubar-visible (b, true) | gschema:426, mousepad-window.c:1100 | yes | partial | hides the menu bar box (mousepad-window-bars.view.ts receive); View > Menubar and Ctrl+M toggle it; no fullscreen variant, no Alt reveal |
| preferences.window.toolbar-visible (b, false) | gschema:433, mousepad-window.c:1121 | yes | missing | written by View > Toolbar and the Show toolbar check; no toolbar in the view |
| preferences.window.statusbar-visible (b, false) | gschema:440, mousepad-window.c:1262 | yes | partial | shows the statusbar (mousepad-window-bars.view.ts receive); View > Statusbar toggles it; no fullscreen variant |
| preferences.window.menubar-visible-in-fullscreen (enum auto, no, yes; 'auto') | gschema:447, mousepad-window.c:2653 | yes | missing | no code found |
| preferences.window.toolbar-visible-in-fullscreen (enum; 'auto') | gschema:456, mousepad-window.c:2659 | yes | missing | no code found |
| preferences.window.statusbar-visible-in-fullscreen (enum; 'auto') | gschema:465, mousepad-window.c:2665 | yes | missing | no code found |
| preferences.window.old-style-menu (b, true) | gschema:474, mousepad-window.c:1291 | yes | missing | no code found |
| preferences.window.client-side-decorations (b, false) | gschema:482, mousepad-util.c:469 | yes | missing | no code found |
| state.application.enabled-plugins (as, []) | gschema:494, mousepad-application.c:832, :1726 | yes | partial | written and followed by the mousepad-plugin-shortcuts action (mousepad-application.ts mousepadApplicationAddPluginActions, tested in mousepad-prefs.test.mjs); no plugin is loaded |
| state.application.session (as, []) | gschema:501, mousepad-history.c:445, :552 | yes | missing | no code found |
| state.search.direction (u, 1) | gschema:516, mousepad-replace-dialog.c:357 | yes | done | mousepad-replace-dialog.view.ts:87, :157; worker sync mousepad.worker.ts:241-242, :299-303 |
| state.search.wrap-around (b, true) | gschema:525, mousepad-document.c:268 | yes | done | mousepad-search.ts:68, :168, mousepad-replace-dialog.view.ts:91; worker sync mousepad.worker.ts:241-242, :299-303 |
| state.search.match-case (b, false) | gschema:532, mousepad-document.c:270, mousepad-search-bar.c:287 | yes | done | mousepad-search.ts:69, mousepad-search-bar.view.ts:76; worker sync mousepad.worker.ts:241-242, :299-303 |
| state.search.enable-regex (b, false) | gschema:540, mousepad-search-bar.c:315, mousepad-document.c:1052 | yes | done | mousepad-search.ts:223, mousepad-search-bar.view.ts:76; worker sync mousepad.worker.ts:241-242, :299-303 |
| state.search.match-whole-word (b, false) | gschema:548, mousepad-document.c:272 | yes | done | mousepad-search.ts:70; worker sync mousepad.worker.ts:241-242, :299-303 |
| state.search.replace-all (b, false) | gschema:557, mousepad-replace-dialog.c:414 | yes | done | mousepad-replace-dialog.view.ts:106, :159; worker sync mousepad.worker.ts:241-242, :299-303 |
| state.search.replace-all-location (u, 1) | gschema:565, mousepad-replace-dialog.c:416 | yes | done | mousepad-replace-dialog.view.ts:107, :160; worker sync mousepad.worker.ts:241-242, :299-303 |
| state.search.highlight-all (b, false) | gschema:575, mousepad-document.c:1050 | yes | partial | mousepad-search.ts:195-224, :222 (bound while a search widget is visible, regex scan workaround); fixed classic search-match color |
| state.search.incremental (b, false) | gschema:582, mousepad-search-bar.c:518 | yes | done | mousepad-search-bar.view.ts:133, mousepad-replace-dialog.view.ts:170; worker sync mousepad.worker.ts:241-242, :299-303 |
| state.search.history-size (u, 20) | gschema:591, mousepad-history.c:1037 | yes | done | mousepad-search-settings.ts:136; worker sync mousepad.worker.ts:241-242, :299-303 |
| state.search.search-history (as, []) | gschema:600, mousepad-history.c:1041 | yes | done | mousepad-search-settings.ts:168; worker sync mousepad.worker.ts:241-242, :299-303 |
| state.search.replace-history (as, []) | gschema:608, mousepad-history.c:1043 | yes | done | mousepad-search-settings.ts:168; worker sync mousepad.worker.ts:241-242, :299-303 |
| state.window.height (u, 480) | gschema:619, mousepad-window.c:834, :1386 | yes | missing | 480 hardcoded, mousepad.worker.ts:29 |
| state.window.width (u, 640) | gschema:624, mousepad-window.c:833, :1385 | yes | missing | 640 hardcoded, mousepad.worker.ts:29 |
| state.window.top (u, 0) | gschema:629, mousepad-window.c:845 | yes | missing | no code found |
| state.window.left (u, 0) | gschema:634, mousepad-window.c:844 | yes | missing | no code found |
| state.window.maximized (b, false) | gschema:639, mousepad-window.c:855 | yes | missing | no code found |
| state.window.fullscreen (b, false) | gschema:644, mousepad-window.c:856 | yes | missing | no code found |
| Plugin schema org.xfce.mousepad.plugins.gspell | plugins/gspell-plugin/org.xfce.mousepad.plugins.gspell.gschema.xml | not built | n/a | |

## 8. Plugins

Built in the wasm build: the shortcuts plugin only, compiled into the program
and found through `wasm/xfce/mousepad-wasm/mousepad-dlfcn.c` and the
descriptor `/usr/lib/mousepad/plugins/libmousepad-plugin-shortcuts.so` (build
script line 282). It stays off until enabled in Preferences > Plugins
(`enabled-plugins` defaults to `[]`).

| Feature | Upstream | Wasm | JS | JS evidence |
| --- | --- | --- | --- | --- |
| Plugin framework: directory scan, one stateful app action per plugin, enable and disable at run time, plugin setting boxes | mousepad-application.c:785-886, :1713-1834, mousepad-plugin-provider.c, mousepad-plugin.c | yes | partial | one stateful app action per provider of a static table (the wasm build has only the shortcuts plugin), synced with enabled-plugins; no module scan, no plugin instance, no setting boxes |
| Shortcuts plugin: Edit > Shortcuts... item while enabled | plugins/shortcuts-plugin/shortcuts-plugin.c:614-650, :698-720 | yes | missing | no code found |
| Shortcuts plugin: "Mousepad Shortcuts" dialog | plugins/shortcuts-plugin/shortcuts-plugin.c:574-613 | yes | missing | no code found |
| Shortcuts plugin: editor in the Plugins tab popover, sections Menubar, Preferences Dialog, Miscellaneous (libxfce4kbd-private XfceShortcutsEditor) | plugins/shortcuts-plugin/shortcuts-plugin.c:232-560 | yes | missing | no XfceShortcutsEditor port found under src/ |
| Shortcuts plugin: edited shortcuts saved to `accels.scm` on quit | mousepad-application.c:1229 | yes | missing | no code found |
| gspell spell checking plugin | plugins/gspell-plugin | not built (`-Dgspell-plugin=disabled`) | n/a | |
| Test plugin | plugins/test-plugin | not built (`-Dtest-plugin=disabled`) | n/a | |
| Skeleton plugin | plugins/skeleton-plugin | not built (not in plugins/meson.build:1-5) | n/a | |
