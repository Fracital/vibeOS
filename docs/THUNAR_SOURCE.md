# File Manager implementation and original Xfce source

The vibeOS File Manager is a browser implementation with an interaction
model informed by Thunar. It is not the native Thunar GTK/GIO executable.
Its files are backed by the same persistent Dusk filesystem as the terminal
and guest Node processes.

## Source references

- [Thunar main window source](https://github.com/xfce-mirror/thunar/blob/master/thunar/thunar-window.c):
  window menus, navigation toolbar, location bar, places sidebar, history,
  and view coordination.
- [Thunar standard view source](https://github.com/xfce-mirror/thunar/blob/master/thunar/thunar-standard-view.c):
  selection, file list actions, context menus, rename and file operations.
- [Thunar preferences source](https://github.com/xfce-mirror/thunar/blob/master/thunar/thunar-preferences.c):
  view preferences and context-menu settings.
- [Official Thunar repository](https://github.com/xfce-mirror/thunar):
  original upstream implementation.
- [Thunar job operation source](https://github.com/xfce-mirror/thunar/blob/master/thunar/thunar-job-operation.c):
  original file-operation machinery, including Trash and restore operations.
- [Freedesktop Trash specification](https://specifications.freedesktop.org/trash/latest/):
  `$XDG_DATA_HOME/Trash/files`, `info/*.trashinfo` and the original path
  and deletion timestamp metadata used by Linux desktop file managers.

## Current vibeOS functions

The File Manager is launched through Applications > System > File Manager
or through the bare desktop right-click menu. It offers history, Home,
Desktop, Workspace, Up and root locations, editable location path, directories first
with sorting by name/size/date, show/hide hidden files, status counts and
directory breadcrumbs. The list context menu supports opening files and
folders, opening a folder in a second window, copying, cutting, pasting,
duplicating, renaming, confirmed permanent deletion and file properties.
Blank-space actions create folders or empty files, paste and refresh.
The guest kernel creates a persistent Desktop directory during bootstrap.
Each File Manager window subscribes to actual guest file changes and
refreshes when files change through other programs, desktop icons or the
terminal. The list supports Ctrl-click and Shift-click multi-selection,
keyboard Shift+Arrow/Home/End range selection, Ctrl+A Select All,
Ctrl+Shift+A Unselect All, Ctrl+I Invert Selection and Escape to
clear a selection. Both the Edit menu and per-file context menu expose
working selection-sensitive actions. Right-clicking one of several
selected items preserves the group and shows bulk actions. File Manager
reports the number of selected files and folders and their real file
sizes. Rename and Open remain single-file actions.
The keyboard bindings include F2, F5, Delete, Shift+Delete, Ctrl+C/X/V/N, Alt+Left/Right,
Alt+Up and Shift+F10. Text preview is limited to one MiB; nontext files
show properties instead of executing unknown formats.

All file-mutating operations call the real guest filesystem. The browser
supports bulk copy, cut, paste, duplicate, Move to Trash, Restore and
confirmed permanent deletion over the selection. Clipboard entries
carry multiple absolute guest paths with compatibility for desktop
icons, which now also support multi-selection and bulk actions.
Pasting preflights every
source and destination, rejects conflicting names, invalid paths and
copies into descendant folders before changing files, and preserves
unprocessed cut entries after a partial operation failure. Files
renamed, trashed, restored or deleted through either File Manager or
desktop icons rebase or invalidate stale clipboard paths. The File
Manager defers its own directory refreshes during a batch and bounds
metadata stat concurrency to reduce TFS metadata contention.

The File Manager now supports internal HTML file drag/drop. Selected
rows can be moved onto folder rows, the current directory listing,
and Places directories. Dragging between two File Manager windows
uses the same real guest filesystem. Ctrl/Meta requests a copy;
ordinary drops move files. The `src/dom/guestDrag.ts` module
places only an opaque, one-time token in DataTransfer; guest paths
remain in trusted module state. The handler validates the token and
preflights source existence, destination collisions and directory
cycles through `guestTransferPaths()`. This is not a native GIO
inter-application drag target.

The browser
implements a guest-local, persistent Trash under
`/home/user/.local/share/Trash/{files,info}`, following the freedesktop
directory and `.trashinfo` metadata layout. The File Manager has a Trash
location in Places, Move to Trash, Restore, Delete Permanently and confirmed
Empty Trash. The ordinary Delete key moves to Trash; Shift+Delete
permanently deletes after confirmation. Desktop file icons share this same
Trash implementation and have a Move to Trash context action. Restore
refuses to overwrite an existing destination or recreate missing parent
directories. Opaque storage filenames use unique IDs to avoid TFS
tombstone metadata collisions, unsafe Unicode truncation and length
limits, while the UI displays the original name from the `.trashinfo`
record.

This is a Trash implementation **inside the guest OPFS filesystem**, not the
host operating system's Trash. It does not integrate the real Thunar/GIO
Trash service, other user accounts, removable volumes, per-mount Trash
directories, POSIX ownership or permission enforcement, remote GVfs,
Thunar custom actions, column customization or plugins.
Those remain compatibility gaps. Browser storage is not the host
machine's filesystem.

Multi-selection and ordinary bulk actions are implemented as a tested
browser adaptation, not Thunar's native GIO file-operation job engine.
Native GIO progress UI, cancelable transfer jobs, mounting, permission
management and arbitrary file associations remain unsupported.

The Chromium smoke-file-manager.mjs test covers navigation, text file
preview, duplicate, new folder, cross-directory copy/paste, rename,
properties, permanent deletion, Trash metadata, move/restore round-trips,
repeated moves, Delete key, no-overwrite restoration safety, long and
Unicode filenames, small viewport geometry and cleanup.
Smoke-desktop-icons.mjs checks Move to Trash
and restoration of the real desktop file and icon. The full Empty Trash
command requires an explicit confirmation and is deliberately not invoked
against a user's potentially nonempty persistent Trash in automated tests.

The `tooling/smoke-file-manager-bulk.mjs` Chromium suite verifies
modifier and keyboard selection, group Properties, full-folder copies,
copy collision safety, multi-path cut/move, restored clipboard paths,
multiple file/folder Trash round-trips, and one-confirmation bulk
permanent deletion. Every test fixture is namespaced by a unique guest
directory and cleans only its own files. The earlier single-file File
Manager and desktop icon suites continue to pass.

`tooling/smoke-guest-drag.mjs` exercises the UI drag/drop handlers
in Chromium using actual DataTransfer objects and dispatched
DragEvents. It also drives a real Chrome mouse gesture with CDP
`Input.dispatchMouseEvent`, intercepts the browser's native drag with
`Input.setInterceptDrags`, and completes it using `Input.dispatchDragEvent`.
The pointer regressions check that a real guest file moves into a folder
and disappears from its original location, both within one File Manager
window and when dragged from the first File Manager window to the second
window's directory listing. The cross-window test uses a large viewport
and positions the two windows side by side so source and destination
remain visible and unobstructed. It verifies the file contents and the
source removal against guest OPFS. The suite also verifies multi-item moves
to folders, Ctrl-copies to desktop folder icons, bare-desktop drops, two File Manager windows,
spoofed token rejection, collision refusal, and directory-cycle
rejection against actual guest OPFS content. All fixtures are unique
and cleaned after the run. The intercepted CDP gesture covers real
pointer initiation and Chromium's drag dispatch. It does not exercise
the operating system's external drag manager. Host file drag-in and the native GTK/GIO
file-transfer protocol remain unsupported.
