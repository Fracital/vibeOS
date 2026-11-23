# Desktop root menus, upstream source reference

vibeOS implements the XFCE desktop interaction model using browser-native DOM menus. The product remains named **vibeOS**. The source references below are the official Xfce mirror and were checked against the upstream C files on November 21, 2026.

## Verified upstream sources

* [`xfdesktop/README.md`](https://github.com/xfce-mirror/xfdesktop/blob/master/README.md): the upstream feature list specifies a root applications menu on right-click and a running-window list on middle-click.
* [`src/menu.c`, `menu_populate()`](https://github.com/xfce-mirror/xfdesktop/blob/master/src/menu.c): constructs the Garcon applications menu, and when supplied with a root menu attaches it under an **Applications** submenu.
* [`src/windowlist.c`, `windowlist_populate()`](https://github.com/xfce-mirror/xfdesktop/blob/master/src/windowlist.c): creates the live window menu through `xfw_window_list_menu_new(screen)`, optionally under a **Window List** submenu.
* [`src/xfdesktop-file-icon-manager.c`, `xfdesktop_file_icon_manager_get_context_menu()`](https://github.com/xfce-mirror/xfdesktop/blob/master/src/xfdesktop-file-icon-manager.c): builds the desktop root file context menu. Its root branch provides **Create Folder**, **Create Document**, and **Paste**; the paste entry is only sensitive when `xfdesktop_clipboard_manager_get_can_paste()` is true.

## Browser implementation

`src/dom/desktopContextMenu.ts` creates one root context menu and one live window list for `src/dom/desktop.ts`. Right-click on a bare desktop surface opens the root menu, and middle-click opens a list of currently connected windows. Choosing a window focuses it, including restoring minimized windows; the adjacent controls minimize or close it using the same `DesktopWindow` handles as the taskbar. All entries are regenerated on open so closed windows are never stale. Escape, an outside pointer action, selecting an entry, and opening another menu dismiss the previous menu. `ContextMenu` and Shift+F10 work while the desktop itself has focus. The menus stay inside the viewport even when opened near an edge.

The desktop **Applications** entry opens a dedicated recursively nested applications submenu, not the panel's Applications launcher. It reads actual `AppEntry[]` launchers from the provided `applications: () => readApplications()` callback, renders categories as flyout popups, and executes leaf `entry.action()` callbacks. This mirrors the separate Garcon menu constructed by upstream `src/menu.c` `menu_populate()` and attached to the desktop root menu using `gtk_menu_item_set_submenu()`. The panel launcher remains separate, and `openApplications()` is a compatibility fallback only when no provider is supplied. Nested popups remain in viewport bounds, open on hover, click or ArrowRight, close on ArrowLeft, Escape, outside click or leaf selection, and support ArrowUp/ArrowDown keyboard navigation. Where an `AppEntry.genericName` exists and the panel's generic-name preference is enabled, the actual generic name is shown while retaining its original action. **Desktop Settings**, **Appearance**, and **Panel Settings** use the existing settings actions. **Open Terminal** launches the existing Terminal application in its normal workspace directory. **Refresh** rebuilds the Applications menu and refreshes taskbar state.

When the persistent browser kernel is available, **Create Folder** and **Create Empty File** request a validated name and create real entries in `/home/user/Desktop`. They refuse to overwrite existing entries. The desktop icon layer displays the resulting files and folders. When the kernel is unavailable, the file actions are hidden. The root menu provides Paste when the guest file clipboard contains a path, and disables it when empty. Per-file Properties are available on file icons and in File Manager.

The Applications plugin reads the button icon, title, title visibility, menu icon visibility, and tooltip visibility from the `xfce4-panel` Xfconf channel and updates live on changes. First-party `AppEntry` records now provide optional `genericName` metadata, which is displayed when the generic-names setting is enabled; entries without a real alternate label continue to display their normal names. The project does not parse external freedesktop `.desktop` metadata yet.

## Desktop file icons

`src/dom/desktopIcons.ts` implements an accessible DOM icon view for the guest's `/home/user/Desktop` directory, modeled on the official [`src/xfdesktop-file-icon-manager.c`](https://github.com/xfce-mirror/xfdesktop/blob/master/src/xfdesktop-file-icon-manager.c). The implementation follows `xfdesktop_file_icon_manager_get_context_menu()` for icon actions and the upstream handlers `xfdesktop_file_icon_menu_open_folder()`, `xfdesktop_file_icon_menu_rename()`, `xfdesktop_file_icon_menu_cut()`, `xfdesktop_file_icon_menu_copy()`, `xfdesktop_file_icon_menu_paste()`, `xfdesktop_file_icon_menu_delete()` and `xfdesktop_file_icon_menu_properties()`.

Files and folders are enumerated with the asynchronous Dusk filesystem `readdir` and `stat` APIs, shown with installed Tango file/folder icons, and refreshed by the filesystem mutation subscription, the `vibeos:files-changed` event, window focus and document visibility changes. Reading a missing Desktop directory is safe and does not create it. Icons remain behind desktop windows and the panel, allow ordinary desktop right-click outside their bounds, and support normal and hidden icon modes. Their grid uses current panel size and position. Dragging persists icon positions in validated browser local storage.

Ctrl-click and Shift-click select multiple icons; Ctrl+A, Ctrl+Shift+A
and Ctrl+I select all, clear and invert selection with icon keyboard
focus. Arrow/Home/End keys navigate the icon view. Escape or a click
on the bare desktop clears the selection without opening an app.
The DOM buttons reflect the selected group with
`aria-selected`. Right-clicking a selected icon preserves the group
and offers real multi-file Cut, Copy, Move to Trash, Delete Permanently
and Properties. Properties report actual item and folder counts and
file sizes. Open and Rename remain single-file actions. Selected
files share a multi-path guest clipboard with File Manager. Batch
deletion uses one confirmation and never touches host computer files.

Dragging a selected icon group moves all its members together, keeping
relative grid positions and saving each icon's location. The new grid
positions are accepted only if every destination is in bounds and
does not overlap a nonselected icon. Invalid group drops leave the
previous positions intact. Dragging a single icon remains supported.

Desktop folder icons now also accept guest-file drops from File
Manager. Ctrl/Meta-drop copies files and ordinary drop moves them,
using real guest OPFS operations. A drop onto the bare desktop
surface targets `/home/user/Desktop`. Only an opaque drag token,
not guest file paths, enters DataTransfer. The desktop grid drag
continues to reposition icons. A captured desktop icon pointer drag
now also transfers a selected file or group to a live File Manager
folder row, Places shortcut or current directory. Ordinary pointer
drop moves, and Ctrl/Meta-drop copies, through the same guest OPFS
collision and cycle checks. Invalid destinations, such as ordinary
file rows, do not move source files or change their desktop grid
positions.

While dragging, a filesystem refresh formerly replaced the
pointer-captured icon's DOM node, silently losing pointer capture.
The renderer now defers icon DOM replacement until pointerup or
cancel, preserving both selection and the intended drop. This is a
browser DOM feature, not the native GTK/GIO drag ABI or host OS
file-transfer protocol.

Double-clicking a folder opens File Manager at its path. Files use the supplied `openFile(path)` callback where available; otherwise, text under 1 MiB opens in a read-only viewer, and binary or larger files display Properties. Each icon has Open, Open in New Window (for folders), Cut, Copy, Paste Into Folder (for folders), Paste on Desktop (when clipboard contains a guest file), Rename, Move to Trash, Delete Permanently, and Properties, with actions shown only when applicable. The clipboard is shared with File Manager through `guestClipboardGet()`, `guestClipboardSet()`, and `guestClipboardPaste()`. Copy uses guest filesystem copy, cut uses guest filesystem rename, and existing destinations are refused. F2 invokes the actual Rename action, Delete moves to persistent guest Trash, and Shift+Delete prompts for irreversible deletion. The guest Trash uses `src/dom/trash.ts`, shares files with File Manager, and is separate from the host computer's Trash. There is no system clipboard access.

Prime integration signature:

```ts
import { mountDesktopIcons, refreshDesktopIcons } from './desktopIcons';

const icons = mountDesktopIcons({
	host: root,
	openFileManager: path => openFileManager(api, path),
	// optional: openFile: path => launch a file-specific viewer or editor
});
await icons.refresh();
icons.destroy();
// or from elsewhere: refreshDesktopIcons();
```

## Verification

`node tooling/smoke-desktop-menu.mjs` uses an existing Chromium CDP endpoint. It verifies desktop right-click, Applications > System > File Manager launching the actual application without opening the panel menu, recursive submenu placement at 420px and 1100px, settings window creation, middle-click live window list, focus, minimize, restore, close, keyboard context menu, Escape, outside dismissal, and panel exclusion. Its final output is `DESKTOP_MENU_SUMMARY`.

`node tooling/smoke-desktop-icons.mjs` verifies real OPFS file operations, icon positions, clipboard and context actions, the persistent Trash round-trip, F2 rename, file refresh and narrow-view layouts. `VIBEOS_TEST_URL=http://127.0.0.1:4342/ node tooling/smoke-features.mjs` additionally checks a game, emulator boot and framebuffer, application menu, window handling and the browser console.

`node tooling/smoke-desktop-icons.mjs` exercises real Chromium CDP with disposable guest file fixtures. It checks folder and text icons, opening folders, text preview, Properties, Copy/Paste preserving content, Rename, declined and confirmed permanent deletion, shared cross-app clipboard cut/paste, persisted icon dragging, live external-file refresh, bottom-panel spacing, icon visibility settings, and a narrow viewport. It removes the test files and test DOM after each run. Fixture cleanup uses the guest filesystem facade's recursive remover, since the low-level backend does not recursively traverse nonempty folders.

`node tooling/smoke-desktop-bulk.mjs` verifies Ctrl selection,
keyboard select-all/invert, bare desktop click dismissal, group
Properties, two-icon grid dragging, persisted relative positions,
rejected drops onto occupied grid cells, multi-path folder paste, real
Trash restoration and one-confirmation bulk deletion. Its fixtures
are uniquely named; the test removes only its own files, matching
Trash metadata and saved icon positions. Three consecutive Chromium
passes and the original single-icon/File Manager bulk suites passed.
Native xfdesktop GTK/GIO cross-application file transfer targets remain
unimplemented. `tooling/smoke-guest-drag.mjs` tests File Manager to
desktop folder and bare desktop transfers using Chromium DOM
DragEvents, including collision and forged-token refusal, plus a
real Chrome pointer-initiated HTML drag completed via CDP's drag
interception and dispatch. `tooling/smoke-desktop-transfer.mjs`
drives real Chromium mouse events from desktop icons to File Manager
folders, verifying a single-file move, Ctrl-group copy, collision
refusal, and ignored ordinary-file drops. The test triggers a real
filesystem refresh mid-drag to verify pointer capture survives.
Three consecutive test runs passed with guest content verification
and isolated fixture cleanup. External host file drag behavior and
native GTK/GIO DnD remain unverified.
