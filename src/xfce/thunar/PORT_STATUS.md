# Thunar port status

Baseline: vibeOS d8f6bd5; Thunar 4.21.7 c5787ce8. Upstream is read-only.
Source costs below count physical C lines (including comments), not estimated TS lines.
All stages are pending until their upstream functions, UI and behavior checks are complete.
The first implementation slice may establish prerequisites before a stage is complete.

## 1. Window, navigation, location bar and core file model

Cost: 22 C modules, 33,146 C lines.
Requires: GtkWindow, GtkNotebook, GtkPaned, GtkToolbar, GtkEntryCompletion, menus, xfconf; guest URI, stat, monitoring, MIME, multi-window persistent bus owner.

thunar/thunar-window.c, thunar/thunar-application.c, thunar/main.c, thunar/thunar-location-bar.c, thunar/thunar-location-entry.c, thunar/thunar-location-button.c, thunar/thunar-location-buttons.c, thunar/thunar-path-entry.c, thunar/thunar-history.c, thunar/thunar-navigator.c, thunar/thunar-component.c, thunar/thunar-browser.c, thunar/thunar-file.c, thunar/thunar-folder.c, thunar/thunar-gio-extensions.c, thunar/thunar-gobject-extensions.c, thunar/thunar-gtk-extensions.c, thunar/thunar-gdk-extensions.c, thunar/thunar-enum-types.c, thunar/thunar-util.c, thunar/thunar-session-client.c, thunar/thunar-preferences.c.

## 2. Icon, compact and details views

Cost: 17 C modules, 18,452 C lines.
Requires: GtkIconView, GtkTreeView, editable cells, column order, selection, activation, tooltip, thumbnails, keyboard and URI DnD.

thunar/thunar-view.c, thunar/thunar-standard-view.c, thunar/thunar-abstract-icon-view.c, thunar/thunar-icon-view.c, thunar/thunar-compact-view.c, thunar/thunar-details-view.c, thunar/thunar-tree-view-model.c, thunar/thunar-column-model.c, thunar/thunar-column-order-editor.c, thunar/thunar-icon-renderer.c, thunar/thunar-text-renderer.c, thunar/thunar-icon-factory.c, thunar/thunar-image.c, thunar/thunar-thumbnail-cache.c, thunar/thunar-thumbnailer.c, thunar/thunar-statusbar.c, thunar/thunar-pango-extensions.c.

## 3. Side pane

Cost: 11 C modules, 12,046 C lines.
Requires: GtkTreeView, GtkTreeStore, mount/device events, editable cells, guest bookmarks and URI DnD.

thunar/thunar-side-pane.c, thunar/thunar-shortcuts-pane.c, thunar/thunar-shortcuts-view.c, thunar/thunar-shortcuts-model.c, thunar/thunar-shortcuts-icon-renderer.c, thunar/thunar-shortcuts-name-renderer.c, thunar/thunar-tree-pane.c, thunar/thunar-tree-view.c, thunar/thunar-tree-model.c, thunar/thunar-device.c, thunar/thunar-device-monitor.c.

## 4. File operations

Cost: 14 C modules, 10,854 C lines.
Requires: Guest link/symlink, lstat, chmod/chown, recursive remove, stream copy, free space, trash, clipboard, cancellation, progress dialogs and conflict responses.

thunar/thunar-io-jobs.c, thunar/thunar-io-jobs-util.c, thunar/thunar-io-scan-directory.c, thunar/thunar-transfer-job.c, thunar/thunar-job.c, thunar/thunar-simple-job.c, thunar/thunar-deep-count-job.c, thunar/thunar-job-operation.c, thunar/thunar-job-operation-history.c, thunar/thunar-progress-dialog.c, thunar/thunar-progress-view.c, thunar/thunar-notify.c, thunar/thunar-clipboard-manager.c, thunar/thunar-dnd.c.

## 5. Preferences and properties

Cost: 15 C modules, 13,864 C lines.
Requires: GtkDialog, GtkNotebook, GtkSpinButton, GtkComboBoxText, guest application associations, permissions and users.

thunar/thunar-preferences-dialog.c, thunar/thunar-properties-dialog.c, thunar/thunar-permissions-chooser.c, thunar/thunar-size-label.c, thunar/thunar-emblem-chooser.c, thunar/thunar-chooser-dialog.c, thunar/thunar-chooser-button.c, thunar/thunar-chooser-model.c, thunar/thunar-abstract-dialog.c, thunar/thunar-dialogs.c, thunar/thunar-user.c, thunar/thunar-toolbar-order-editor.c, thunar/thunar-context-menu-order-editor.c, thunar/thunar-order-editor.c, thunar/thunar-context-menu-order-model.c.

## 6. Context menus and custom actions

Cost: 9 C modules, 7,748 C lines.
Requires: GtkMenu, image/check/radio items, accelerators, guest launcher and argv, terminal integration.

thunar/thunar-action-manager.c, thunar/thunar-menu.c, thunar/thunar-sendto-model.c, thunar/thunar-uca-provider.c, thunar/thunar-uca-plugin.c, thunar/thunar-uca-chooser.c, thunar/thunar-uca-editor.c, thunar/thunar-terminal-widget.c, plugins/thunar-uca/thunar-uca-plugin.c.

## 7. Bulk renamer

Cost: 13 C modules, 8,357 C lines.
Requires: GtkTreeView, GtkDialog, renamer widgets, guest rename and conflict/undo.

thunar/thunar-renamer-pair.c, thunar/thunar-renamer-progress.c, thunar/thunar-renamer-model.c, thunar/thunar-renamer-dialog.c, plugins/thunar-sbr/thunar-sbr-case-renamer.c, plugins/thunar-sbr/thunar-sbr-date-renamer.c, plugins/thunar-sbr/thunar-sbr-enum-types.c, plugins/thunar-sbr/thunar-sbr-insert-renamer.c, plugins/thunar-sbr/thunar-sbr-number-renamer.c, plugins/thunar-sbr/thunar-sbr-plugin.c, plugins/thunar-sbr/thunar-sbr-provider.c, plugins/thunar-sbr/thunar-sbr-remove-renamer.c, plugins/thunar-sbr/thunar-sbr-replace-renamer.c.

## 8. D-Bus and native host

Cost: 1 C modules, 1,721 C lines.
Requires: Real DBus peer, persistent owner with child windows, startup and activation coordination.

thunar/thunar-dbus-service.c.

## 9. Remaining extension surfaces and acceptance

Extension cost: 24 C modules, 7,816 C lines.

plugins/thunar-apr/thunar-apr-abstract-page.c, plugins/thunar-apr/thunar-apr-desktop-page.c, plugins/thunar-apr/thunar-apr-image-page.c, plugins/thunar-apr/thunar-apr-plugin.c, plugins/thunar-apr/thunar-apr-private.c, plugins/thunar-apr/thunar-apr-provider.c, plugins/thunar-sendto-email/main.c, plugins/thunar-tpa/thunar-tpa.c, plugins/thunar-wallpaper/thunar-wallpaper-plugin.c, plugins/thunar-wallpaper/twp-provider.c, thunarx/thunarx-config.c, thunarx/thunarx-file-info.c, thunarx/thunarx-menu-item.c, thunarx/thunarx-menu-provider.c, thunarx/thunarx-menu.c, thunarx/thunarx-preferences-provider.c, thunarx/thunarx-private.c, thunarx/thunarx-property-page-provider.c, thunarx/thunarx-property-page.c, thunarx/thunarx-provider-factory.c, thunarx/thunarx-provider-module.c, thunarx/thunarx-provider-plugin.c, thunarx/thunarx-renamer-provider.c, thunarx/thunarx-renamer.c.

Requires: plugin interface and guest integrations; panel trash plugin ownership coordinated with panel port.
Acceptance: all windows, tabs, menus, dialogs, popups and preferences compared at 1x and 2x in Chromium and headed Firefox; identical RGBA and matching behavior. Shell 18/18, session 12/12 and WM smoke with native-thunar=1.
Resource budget per small TS/Node slice: under 0.1 GB disk, 1 GB RAM, 1 minute; ask before any build. Browser budget to request per isolated fixture: 0.5 GB disk, 2 GB RAM, 5 minutes; full session build budget must be measured and requested separately.

No switch or activation suppression until the descriptor and real service are ready. Default remains wasm. No new storage layer.

## Verified steps


- Navigation slice: navigator/history worker logic and initial GIO URI helpers including the vibeOS null filesystem type patch. Node 7/7; history menu rendering, actual file cache/lookup, property binding and remaining GIO functions pending.

- D-Bus export slice: all 25 upstream method signatures and both object paths, four requested well-known names, no-queue ownership and rollback, and argumentless TrashChanged from the XML (not its stale comment). Node 13/13 overall against an injected peer; application handlers, actual bus activation, GApplication CLI interfaces and live error parity are pending.

- Coordinator correction (2026-11-25): own only upstream bus names org.xfce.FileManager, org.xfce.Thunar, org.freedesktop.FileManager1. org.xfce.Trash is exported at /org/xfce/FileManager. vgtk registers thunar as boot persistent with multiple child views after pixel reference matrix; js-dbus-bus owns activation suppression.

- Preferences slice: all 100 non-VTE upstream property specs, typed xfconf get/set/reset, legacy config migration and remote change notifications. Node 18/18 overall and strict noEmit. Full GLib enum transforms, legacy XfceRc locale/escape behavior and live wasm interop still pending. VTE excluded by wasm build flags.

- Local file slice: partial thunar-file.c cache with weak identity, concurrent lookup coalescing, guest stat, URI canonicalization, hidden/backup flags and metadata reload/eviction. Remote, trash, symlinks, special names, monitoring and exact GIO errors still pending. Node 21/21 overall and strict noEmit.

- 22:26Z follow-up: merged vgtk-hooks 181594e at c84a5e2; incoming vgtk used for add/add conflicts because Thunar had not modified those files. File metadata/load, special names, symlink flags, parent/ancestor, trash/recent attributes, typed GIO query errors, watch reference counts/reconnect/destroy, and 100ms change throttle implemented. 28/28 unit checks, strict noEmit. Exact guest symlink/monitor metadata and structured errno require requested vgtk changes; no GVfs in reference, so unsupported trash URI is not faked. English missing-file message cross-checked against host gio only, not wasm. Known ~/.fontconfig boot race (edaad5a) is not a Thunar defect. Other functions in thunar-file.c remain pending.

- History menu: cached worker entries preserve display names, parse-name tooltips, fallback themed icons (16 logical pixels, device scale), stable activation IDs, and a real vgtk GtkMenu popup. Current-directory property setter now invokes the navigator setter and queues asynchronous forward lookups. 30/30 Node, strict noEmit. Actual popup pixel parity and integration into the window remain pending.

- Folder slice: local readDir + guest file cache, shared per-directory folder/monitor leases, loaded-files diff and notifications, bounded asynchronous enumeration, cancellation generation, reload-info, and error propagation. Node 34/34 and strict noEmit. Full GFileMonitor event/job batching and URI enumeration remain pending.

- Column/tree model slice: upstream column order and visibility, zoom-to-icon size, date/mode/size formatting, C.UTF-8 filename key ordering, folder-first/hidden-last filters, sort dispatch, typed row values and stable URI snapshots. 38/38 unit tests and strict noEmit. Arbitrary locale/casefold, MIME magic, expanded tree nodes, search, and exact GTK row reorder signals pending.

- Standard/details view slice: worker-backed navigation, loading, selected-file URI reconciliation, history child selection, sort and preference bindings, guest MIME glob/description and user/group reads, themed icon requests, actual vgtk GtkTreeView in GtkScrolledWindow, column order/visibility and click activation. Node 41/41, strict noEmit. Approved isolated fixture 9/9 each Chromium and headed Firefox at DPR 1 and 2; first run's failed history check was due to duplicate fixture module URLs (.js vs extensionless), fixed with canonical imports. Real frozen aefc3ef reference canvas captured all four cells at 640x480 logical, 1280x960 physical at 2x, full opacity. Private evidence .parity/thunar-details/results/{reference-matrix,summary}.json and PNGs. These are separate fixture/reference captures, not paired exact RGBA comparisons. No production descriptor registered. Expandable folders, real theme allocation, exact row/header metrics and selection/scroll APIs, full application window, menus and other actions remain open. No filtering of the known ~/.fontconfig boot race.

- File operation helper slice: recursive link target lookup with shared cycle detection and relative parent resolution, cached directory counts using guest mtime (including .fontconfig and other hidden entries), and GIO rename adapter with required atomic no-replace, cache identity preservation and job notification semantics. 44/44 Node and strict noEmit. Real kernel no-replace rename and metadata are requested; no replacing rename fallback.

- Special directory / launcher icon slice: reads guest user-dirs.dirs, GLib desktop fallback, source-order special directory icon mapping, remote root/trash icon fallback, folder open/drop states, and desktop entry Icon suffix handling under upstream executable/system data directory rule. In the reference's no-GVfs configuration the real filename stays visible. 46/46 Node, strict noEmit. Absolute icon paths, shared metadata trust and full GKeyFile parsing remain pending.

- File drop/execute eligibility slice: upstream GDK action masks, ASK priority, same-filesystem default move, trash restrictions, uncached remote non-query rule, symlink target resolution and permission/MIME/shell preference/trust checks. 48/48 Node, strict noEmit. Filesystem ID absent in current guest adapter conservatively selects copy rather than claiming known same-device. Actual drag controller, GAppInfo execution and MIME policy integration pending.

- File emblem/metadata/thumbnail state slice: upstream ordered emblems with effective UID and group traversal permissions, all eight directory-specific keys using real writer, thumbnail UNKNOWN/NONE/READY/LOADING transitions, request IDs, in-flight reset and missing-ready retry. 51/51 Node, strict noEmit. Guest metadata writer, actual thumbnail path/generator and icon compositor are not provided by the live adapter; no fake persisted metadata/bitmap.

- Window/statusbar/shortcuts diagnostic slice: actual worker and vgtk window composition, history menu routing, location entry, toolbar preference order, navigation accelerators, guest GTK bookmarks and Places/Devices, full-folder versus selection status text. 53/53 Node and strict noEmit. Native host registration is not on this branch. Menu entries for unimplemented actions are disabled. Exact menubar/toolbar/statusbar/entry allocation, shortcut row selection predicates, statfs, search, tabs, and other views still pending. The private integration worktree is coordinator-approved for diagnostics only (no D-Bus activation suppression).

- Icon/compact view slice: source-derived icon wrap widths and zoom margin, text-beside preference and compact column-major layout request, shared standard model selection/activation, per-view persisted zoom values and window View actions/accelerators. 55/55 Node and strict noEmit. Actual column-major, renderer sizing/ellipsis and exact GTK icon layout still await vgtk; browser validation pending.

- vgtk-hooks 433ab89 merged at 41ac270: real followed stat/lstat/readlink, structured RPC errors, stable model reorder and unselect APIs. Details/icon views now synchronize rows incrementally by URI while retaining GtkTreeIter identity and use GTK column minimum width. 56/56 Node, strict noEmit; live guest and browser parity still pending.

- `515dbb2`: structured guest WASI errno mapping to GIO error codes and English messages; tested against host GLib's mapping, 57/57 unit tests and strict noEmit. Real wasm error wording still needs an end-to-end comparison.
- File size accessors and non-loading cached display-name fallback: 59/59 unit tests and strict noEmit. C.UTF-8 formatting only; non-UTF-8 guest name encoding is not represented by the current filesystem API.

### Real-session RGBA diagnostics, 2026-11-25

Private integration only: `claude/port-thunar-integration`, build `e9be2ee7c8fb9534` at `4c33fd5`, with 0e kernel worker, current vgtk hooks, and candidate Dusk staged from pinned dependencies. No native D-Bus activation suppression. Frozen `.parity/ref-aefc3ef` untouched. Earlier boot failures were the missing page process registration and stale frozen Dusk `setBinaryRuntime` API; both addressed privately. Startup-overlay captures were discarded, then all four visible crops matched geometry but failed exact pixels: Chromium 1x 247572/307200, 2x 982727/1228800; Firefox 1x 247558/307200, 2x 982852/1228800. Evidence: private integration `.parity/thunar-visible-before-active-view-fix/`.

`3acafca` allocates the current view with an expanding active page instead of a GtkStack with no child allocation. Rebuilt candidate Chromium 1x has visible, real guest file rows and 151568/307200 different pixels, max channel delta 255. Still FAIL. 59/59 unit tests and strict noEmit. Remaining visible differences include scrolling viewport background, pane separator width, row/header allocation, column widths, sidebar indentation, toolbar disabled icon state/spacing, statusbar background/spacing and missing guest statfs free space. Actual reference and candidate images plus exact diff preserved in private integration `.parity/thunar-candidate/results/` (Chromium 1x post-fix; other files pre-fix). Exact post-fix 2x and Firefox matrix not run. No count normalization for the fontconfig mkdir race.

### 2026-11-26 exclusive file operations
- Merged kernel 6c3a5d2 at 997a022; coordinator-authorized shared vgtk adapter commit 08c579a exposes createExclusive and copyNoReplace as one actual guest RPC each. Focused adapter and real KernelFs tests 2/2. Port-vgtk will own authoritative adapter copy.
- Partial _thunar_io_jobs_create, transfer_job_copy_file/copy_node, clipboard_manager_copy_files/paste_files, next_new_file_name_raw and show_create: empty/template bytes, atomic exclusive create, regular-file no-overwrite copy, self-copy duplicate naming including compound suffixes, conflict rename/skip/cancel, guarded window actions and real transient dialogs, model reload and selection of successful targets. No per-window clipboard; fileClipboard contract requested and copy/paste UI disabled until shared service exists. Cut/move, directory/symlink copy, overwrite/merge, image paste, cross-read-only-rootfs copy, full progress/undo and dialog parity not done. Kernel-backed job tests plus existing suite 65/65 and strict noEmit.
- Post-allocation-fix e9be2ee7c8fb9534 / private integration 4c33fd5: unoccluded exact RGBA matrix repeated 2026-11-26. Chromium 1x 151568/307200, 2x 582400/1228800; Firefox 1x 150962/307200, 2x 582267/1228800. Same geometry each cell; all FAIL, max channel delta 255. Evidence in port-thunar-integration/.parity/thunar-candidate/results/ and post-fix-matrix.log. This matrix is on the older prebuilt site and does not validate the new operations.
- Stage 1 path-entry and location-entry slice: guest HOME/env/passwd expansion, URI/folder parsing, normalized directory-first completion model, common-prefix append and selected suffix, Tab and Escape, stale reply rejection, vgtk entry primary icon URL (replaces nested entry wrapper), and source-faithful location activation: regular file selects it in its parent rather than launching. 68/68 tests and strict noEmit. Real completion popup keyboard/renderer, remote VFS, breadcrumb location buttons, search, focus/scroll parity and recent-file registration pending; browser validation pending.
### View-owned translation ledger (2026-11-26)

- thunar-column-model.c (22 functions): class/init/finalize; load/save/notify column order, widths and visibility; deferred width timer; default shared model; move; get order/name/visible/width; set visible/width; reset. Translated to TS with async xfconf writes and explicit per-preferences lifetime leases. Special columns are not persisted, unchanged ordinary visibility is a no-op, width changes save once after one second or on final release, and reset preserves widths. Empty stored widths retain upstream defaults. 62/62 Node tests and strict noEmit of all view modules. Live xfconf and actual GTK allocated width notification still need end-to-end validation; editor UI is outside this slice.

- thunar-standard-view.c: select_all_files, unselect_all_files, selection_invert worker actions use available visible rows and cancel deferred selection; selected-file order follows the model. Directory lookup generation prevents a late earlier lookup from overriding a newer navigation intent. History child selection checks forward first, back only if necessary. 64/64 Node tests and strict noEmit. Actual view focus, pattern dialog and scroll/cursor restoration pending.

- 2026-11-26: merged thunar-views 9db454d (4b40c98 included), 3ff93d8. Owner routes select-all, select-none and invert-selection to paired view methods. Port thunar-gobject-extensions.c 202-263 and thunar-tree-view-model.c 3482-3555: pinned GLib 2.86 / Unicode 16 decomposition, combining class, composition and full casefold data; wildcard * and ?; reverse traversal of visible rows. Select by Pattern dialog and Ctrl+S / Ctrl+Shift+I wiring; path entry uses pinned NFKD + casefold. 77 tests pass, including all 19,965 Unicode normalization rows and 1,558 casefold vectors, strict noEmit passes. Cursor/scroll-to-first and exact dialog RGBA pending vgtk/pair and browser verification.
- 2026-11-26: after coordinator approved exclusive rename/mkdir/symlink shapes, port the remaining no-overwrite path of _thunar_io_jobs_mkdir, _thunar_io_jobs_link_file, transfer_job_move_file/rename and directory/symlink copy. Create Folder, Cut, Paste as Link and keyboard shortcuts are capability-gated on the actual adapter. Directory snapshots are collected before destination mutation; symbolic links preserve their target, new links use the upstream absolute guest target, child collision never retries an already-created directory. Cut selection is compare-and-clear by clipboard revision, never clears a later selection. 81/81 tests, strict noEmit; the four new tree-operation tests exercise adapter contracts only pending kernel/adapter commits. Real KernelFs create/copy tests retained. Replace/merge/cross-device move and chmod/metadata, source nofollow kernel support, progress/undo, live clipboard service and actual browser tests pending.
- File model collation: replace approximate JS lowercase and platform Unicode normalization with pinned GLib Unicode 16 tables; preserve raw (non-UTF-8) leading-zero suffix bytes when comparing filename keys. C.UTF-8 only; other locale strxfrm and locale changes still pending. 82 tests and strict noEmit pass.

### 2026-11-26 application, location and GIO continuation

- 7b05491: application option dispatch and two-pass filename processing, force-new-window routing, browser shortcut/target resolution with cycle guard, mounted/mount-enclosing-volume callback contract, and location-entry poke/open/select. Application host/window creation, live mount provider, full GLib option groups/help/error presentation and GApplication registration remain pending. The application and browser tests use injected hosts/providers; no persistent host was installed.
- e21908b: operation errors stay visible in an actual transient GtkMessageDialog instead of being overwritten by a subsequent statusbar refresh. No destructive replace fallback was added.
- e1f62cc: location button chain/model, fake home root, retained visible descendant chain, allocation model and slider navigation, pathbar/location-style switching and temporary entry lifecycle. Real guest icon metadata, source-derived symbolic icon choices. Model tests pass; exact GTK geometry, RTL, DnD, context menus, press-and-hold scrolling, middle ellipsis, file destruction updates and browser validation remain pending.
- GIO helpers: root/scheme/home/location predicates, GLib URI-list extraction, URI serialization, parent deduplication, descendant equality/path boundaries, parent filesystem FAT type checks and reserved-name transformations. FAT transform is not applied to live jobs without the guest filesystem type. URI construction is limited to the current FileLocation representation; malformed/non-UTF-8 and remote GFile canonicalization remain pending.
- Session management is disabled by the pinned Thunar wasm build (-Dsession-management=disabled); do not fabricate an active session manager. Session/application lifecycle code outside the disabled compile path remains incomplete.
- Latest verification: 91/91 Node tests (including 19,965 Unicode normalization rows and 1,558 casefold vectors), strict TypeScript noEmit and diff --check. Prior focused exclusive adapter/KernelFs test 2/2. The injected directory/link/move contract tests do not establish live kernel support.

### 2026-11-26 live exclusive operation diagnostics

- Coordinator-approved private integration site 17242129548d107b at 10460c0, Chromium 1x only. Real guest empty file creation and selected-row refresh passed. On EEXIST the transient error dialog appeared and existing guest bytes [5,19,255] were preserved exactly. Earlier smoke exposed CDP Ctrl+A not selecting; trusted headed X11 Ctrl+A confirmed range 0..14 of 14, and the statusbar-only error was fixed in e21908b.
- Pattern-selection smoke assertion counted selected sidebar and file rows together; it is inconclusive, and the location activation check was not reached. Do not count either as a browser pass. Evidence: port-thunar-integration/.parity/thunar-operations-smoke/results/summary.json and .parity/operations-smoke-final.log. The four-cell exact RGBA matrix above is for the older prebuilt site, not the current port revision.
- Removed only generated private integration build outputs (public/native, public/dusk, dist, .parity/vgtk-stage) at coordinator request, 577784 KiB (564.24 MiB) allocated freed. Evidence and frozen .parity/ref-aefc3ef untouched. No production switch, activation suppression or push.
- Still pending shared clipboard provider, exclusive rename/mkdir/symlink and atomic source-nofollow guest adapter, real cross-mount copy, authoritative filesystem/volume metadata, full operation history/progress, overwrite/merge and remaining upstream functions. The regular create/copy kernel paths are real, while unavailable capabilities remain guarded; source-lstat preflight alone does not guarantee race-free nofollow. Exact RGBA acceptance is NOT met.
