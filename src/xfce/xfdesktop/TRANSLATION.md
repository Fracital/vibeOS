# xfdesktop translation contract

Rules for every session and subagent translating xfdesktop 4.20
(37729c47) into the native port. Written 2026-11-28 for the
function fan-out in .handoff/big-ports-fanout.md section 6.

## Reference source

- Behavior reference: the tree the wasm build compiled,
  `/home/dev/src/vibeos/.parity/xfdesktop-wasm/src/xfdesktop-37729c47`
  (read only). It carries the four `wasm/xfce/patches/xfdesktop-37729c47-*`
  patches. Translate that text, not a memory of upstream.
- The line numbers in PORT_STATUS.md are from
  `/home/dev/src/xfce-demo/upstream/xfdesktop`. They match the wasm tree
  except in windowlist.c, xfce-desktop.c, xfdesktop-icon-view-holder.c and
  common/xfdesktop-keyboard-shortcuts.c. Identify a row by its function
  name; keep the PORT_STATUS line number.
- Compile-time defines of the wasm build: `ENABLE_DESKTOP_MENU`,
  `ENABLE_DESKTOP_ICONS`, `ENABLE_FILE_ICONS`, `ENABLE_BROADWAY`. Absent:
  `ENABLE_X11`, `ENABLE_WAYLAND`, `ENABLE_VIDEO_BACKDROP`, `HAVE_THUNARX`,
  `HAVE_LIBNOTIFY`. A function or branch that only exists under an absent
  define is `not done (out of scope)` with the define named, and the
  branch is left out of the translation with a one-line comment naming
  the define. Branches taken under a present define are translated.
- Read `meson.build` and the compile command in
  `.parity/xfdesktop-wasm/build/compile_commands.json` when a define is in
  doubt.

## Layout and names

- One TS module per upstream C file. Existing modules keep their names:

  | Upstream | Module |
  | --- | --- |
  | xfdesktop-icon-view.c | icon-view.ts (pure layout), icon-selection.ts, xfdesktop-icon-view.view.ts (widget, view side) |
  | xfdesktop-cell-renderer-icon-label.c | icon-label.ts, icon-label-geometry.ts |
  | xfdesktop-icon-position-configs.c | icon-positions.ts, icon-position-yaml.ts |
  | xfdesktop-icon-position-migration.c | icon-position-store.ts |
  | xfdesktop-file-utils.c | file-utils.ts |
  | xfdesktop-backdrop-*.c | backdrop/xfdesktop-backdrop-*.ts |
  | xfdesktop-*file-icon*.c | file-icons/xfdesktop-*.ts |
  | xfdesktop-application.c | application.ts, options.ts, xfdesktop.worker.ts |
  | menu.c, windowlist.c | menu.ts, windowlist.ts |
  | common/*.c | common/<same basename>.ts |
  | anything else | `<same basename>.ts` next to this file |

- GObject types become TS classes with the upstream type name
  (`XfdesktopFileIconManager`). A public function
  `xfdesktop_file_icon_manager_sort_icons(manager, ...)` becomes the method
  `sortIcons(...)`. A static function keeps its C name in camelCase
  (`update_icon_position` becomes `updateIconPosition`), as a module
  function or a private method.
- Put `// <file>.c <c_function_name>` on the line above every translated
  function or method, so a grep can audit PORT_STATUS against the code.
- `class_init`, `init`, `constructed`, `set_property`, `get_property`,
  `dispose` and `finalize` map to the constructor, typed properties and
  `dispose()`. Translate what they do (defaults, signal definitions,
  property notify handlers, cleanup order) and mark each row done with
  its mapping.
- Use `GObject` from `src/vgtk/object.ts` where upstream emits or connects
  signals or notifies properties. Keep upstream signal and property names.
- C memory management (`g_free`, `g_object_unref`, `*_free` helpers with no
  other effect) maps to JS lifetime. Such a function is done when the
  translation releases what it holds (timers, subscriptions, watches,
  abort controllers); say so in the Translation column.

## Worker and view

The port runs in two halves joined by structured-clone messages
(src/vgtk/shell.ts): the worker (no DOM, has PlatformServices) and the
view (DOM, vgtk widgets).

- Worker side: XfdesktopApplication, the icon view managers, all models,
  icon position configs, the backdrop manager and cycler, file utils,
  clipboard manager, thumbnailer, keyboard shortcut storage.
- View side: XfceDesktop's window and drawing, XfdesktopIconViewHolder,
  XfdesktopIconView's widget (events, drawing, cell renderer), menu and
  dialog widgets.
- Pure code (layout, sorting, selection math, YAML, name rules) has no
  side and is imported by either half.
- Where upstream worker-side code calls a widget (a manager calling
  `xfdesktop_icon_view_select_item`), call the worker-side handle in
  `xfdesktop-icon-view-handle.ts` or `xfce-desktop-handle.ts`. Those
  handles keep the upstream API; their getters answer from state the view
  mirrors back, so upstream's synchronous call sites stay synchronous.
  Where upstream widget code emits a signal a manager handles
  (`icon-moved`, `icon-activated`, `drag-data-received`), the view sends
  it and the handle re-emits it as a GObject signal in the worker.
- GtkMenu built by a manager (`get_context_menu`) is a menu description
  (`MenuItem` in messages.ts) whose activations come back as actions. The
  handler of each action is the translated upstream callback.
- Dialogs built in worker-side upstream code are described to the view
  and their response returns to the translated response callback.

## Platform

- Use `PlatformServices` (src/vgtk/platform/index.ts): fs, bus, xfconf,
  icons, launcher, windows, windowState, workspaceGroups, display, garcon,
  thumbnails, fileClipboard, env. No private clipboard, D-Bus, xfconf or
  file system.
- Do not edit src/vgtk, src/dom or tooling without telling the xfdesktop
  session first (local_d160dd26). A shared change is its own commit with
  a test and a line in /home/dev/src/vibeos/.handoff/shared-changes.md.

## Done

- `done` means the function body is translated statement by statement,
  is reachable from the port's running code (or is a public API another
  translated function calls), and has a test where it computes anything.
  Otherwise `not done`, with what is missing in the Translation column.
- Update only the PORT_STATUS rows of the files you own, plus the Done and
  Not done counts at the top (recount with
  `grep -c '| done |' src/xfce/xfdesktop/PORT_STATUS.md`).

## Tests

- `bash src/xfce/xfdesktop/test-models.sh` compiles every .ts under
  src/xfce/xfdesktop strictly and runs models.test.mjs and every
  `tests/unit/*.test.mjs`. Put new tests in
  `tests/unit/<module>.test.mjs`, importing `../../<module>.ts`.
- Set `XFDESKTOP_TEST_OUT` to a private directory when several agents
  share a checkout.
- Where a C function computes something checkable (layout, sort order,
  YAML bytes, MIME tests, gradient pixels), compare against the C
  behavior: a fixture from the frozen guest, or a small host C oracle
  built in your scratch directory from the reference source.

## Writing

AGENTS.md and STYLE.md apply: tabs, single quotes, semicolons, no em or
en dashes, plain ASCII, comments say why. Commit messages are plain
sentences with no trailers. Commit on your own branch only; never push.
