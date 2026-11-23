# XFCE Terminal source audit

The browser terminal in `src/dom/terminal.ts` is a native vibeOS app, not a
compiled GTK application. Its notebook-style tabs use xterm.js and independent
Dusk kernel processes. The window has the vibeOS title and branding while
preserving XFCE Terminal-inspired menus and shortcuts.

## Upstream reference

The checked-out upstream source is
`.worktrees/xfce4-terminal-reference` at commit
`c99590febdfec980e73821c8c353b76d70f09368` (2026-11-20). The relevant
implementation is:

- `terminal/terminal-window.c:2106-2141`,
  `terminal_window_get_context_menu()`, constructs the terminal content
  popup from new-tab/window, copy/paste, menubar, fullscreen, Read-Only,
  Save Contents, and preferences actions. It also exposes Open Folder,
  zoom, and signal-related actions.
- `terminal/terminal-window.c:2607-2612`,
  `terminal_window_action_readonly()`, toggles input on the **active** screen.
- `terminal/terminal-screen.c:3100-3114`,
  `terminal_screen_get_input_enabled()` and
  `terminal_screen_set_input_enabled()`, read and write the underlying VTE
  terminal's per-screen input-enabled flag.
- `terminal/terminal-window.c:3865-3885`, the copy/paste menu section
  disables Paste when input is disabled and Copy when there is no selection.
- `terminal/terminal-window.c:4007-4090`,
  `terminal_window_update_tabs_menu()`, constructs tab navigation actions
  from the current notebook pages. The notebook is reorderable and
  detachable at `terminal-window.c:3375-3390`.

Reference online: [XFCE Terminal source](https://gitlab.xfce.org/apps/xfce4-terminal),
and [terminal-window.c version 1.0.4](https://sources.debian.org/src/xfce4-terminal/1.0.4-1/terminal/terminal-window.c).

## Browser implementation

The content right-click menu reuses the same actions as the terminal's
File, Edit, View, and Terminal menus. Copy is disabled without a selection,
and Paste is disabled for a Read-Only session. The menu exposes the checked
state and `menuitemcheckbox` semantics for Read-Only, Show Menubar and
Fullscreen. It stays within the terminal window and becomes scrollable
at narrow viewport sizes.
Shift+F10 and the Context Menu key expose the same popup from the keyboard;
plain F10 continues toggling the menubar. Native buttons remain focusable,
with their action names and disabled state available to assistive technology.

Right-clicking a background tab activates that exact session before
opening its tab menu. The tab menu supports opening a tab, moving the
session left or right in the notebook, setting its title, detaching the
live process, closing that tab, and closing other tabs. Actions operate on
the specific clicked session rather than a stale previously active tab.

Read-Only belongs to a `Session`, not the entire window. The xterm input
handler and clipboard Paste reject input for that session while keeping
other sessions writable. Copy Input to All Tabs skips Read-Only recipients.
Turning Read-Only off restores the original PTY's input. Detaching a tab
continues to transfer the live session and its Read-Only state together.

## Chromium validation

`tooling/smoke-xfce-terminal.mjs` uses real Chromium DevTools Protocol mouse
events to open both context menus. It tests right-click selection of a
background tab, move-left/move-right session identity, checked Read-Only
state, disabled Paste, rejected keyboard input in one session, successful
input in another session, and restored input when Read-Only is disabled.
It also tests Shift+F10, the menu's bounds and scrolling in a 480 x 340 viewport.
Existing coverage exercises PTY shell output, keyboard shortcuts, Node REPL,
Git, SSH command invocation, tab switching, tab restore, drag reordering,
detach with retained process identity, and separate terminal windows.

The smoke can run against an existing Astro development server with
`VIBEOS_TEST_URL=http://localhost:4342/ node tooling/smoke-xfce-terminal.mjs`
and the existing Chrome CDP endpoint on port 9357. It uses a disposable
Chrome tab and does not alter the persistent browser profile.

## Remaining parity differences

The browser terminal does not execute upstream GTK, libxfce4ui, or VTE.
The upstream context menu includes Open Folder, signal actions, and zoom
sections not implemented in the browser context popup. It also supports
native hyperlink handling and GTK menu integration. The browser terminal
keeps its existing xterm renderer and Dusk worker shell instead of claiming
to reproduce the upstream native terminal process or desktop integration.
