# xfce4-about port status

Upstream libxfce4ui 4.21.9 `xfce4-about/main.c` and
`libxfce4ui/resources/xfce4-about-dialog.glade`, with the option handling
of `gtk_init_with_args` (GLib `goption.c`, GTK 3.24 `gtkmain.c`,
`gtkmodules.c`, `gdk/gdk.c`) and the help flow of `xfce-dialogs.c`.
Files: `cli.ts` (command line), `main.worker.ts` (help, links, icons,
help.rc), `main.view.ts` (window), `port.ts` (kernel process),
`contributors.ts` and `xfce4-about-dialog.ts` (upstream data).

Default on since this release (`src/vgtk/platform/nativeDefaults.ts`).
`native-about=0` or `native-all=0` runs the wasm program again.

Every `xfce4-about` is a kernel process: the registry routes every argv to
`cli.run`, the kernel allocates the PID, the window is that process's
view, and closing it decides the wait status, as for the wasm program.

## Feature table

Checked against the wasm build of the same site by
`tests/compare-behavior.mjs` (wasm at `?native-about=0`, JS at the default
URL; wait status, stdout and stderr bytes, the About process's spawns,
`~/.config/xfce4/help.rc`, clipboard writes and the open windows) and by
`tests/cli.test.mjs` and `tests/worker.test.mjs`. "case" names are the
differential's cases.

### Command line

| Feature | Upstream | Check | Result |
|---|---|---|---|
| `-V`, `--version` (and `--version=x`): version banner, exit 0 | main.c:532 | cli `-V`, `--version`, `--version=x`, `-V --`, `-V extra` | equal |
| `-h`, `-?`, `--help`, `--help-all`, `--help-gtk` text | goption.c print_help | cli `--help`, `-h`, `-?`, `-hV`, `-Vh`, `--help-all`, `--help-gtk`, `--help --bogus` | equal |
| Unknown option, unknown in a short group, `--help-<unknown group>` | goption.c:2038 | cli `--bogus`, `--bogus --help`, `-x`, `-x -V`, `-V -x`, `--help-gapplication` | equal |
| Missing option argument | goption.c:1530 | cli `--class` | equal |
| `--class`, `--name`, `--gtk-<option>` aliases | gdk.c gdk_args | cli `--class=foo -V`, `--name n -V`, `--name= -V`, `--gtk-class=Foo -V`; case `name link` (prgname in warnings) | equal |
| `--display`: only the session's Broadway display opens | gdkdisplay-broadway.c | cli `--display=:0 -V`, `--display -V`, `--display= -V` | equal |
| `--gtk-module`, `GTK_MODULES` (settings-sync linked, gail/atk-bridge skipped) | gtkmodules.c load_module | cli `--gtk-module m -V`, `--gtk-module=a:b -V`, `--gtk-module= -V`, `--gtk-module=gail:atk-bridge -V`, `--gtk-module=xfsettingsd-gtk-settings-sync -V` | equal |
| `--gdk-debug`, `--gdk-no-debug` (`help`, `all`, lists, parse errors), GDK backend message | gdk.c:169, glib-init.c g_parse_debug_string | cli `--gdk-debug=x/help/all/events:nograbs/`, `--gdk-no-debug=bogus/misc` | equal |
| `--gtk-debug`, `--gtk-no-debug` | gtkmain.c:424 | cli `--gtk-debug=bogus/help`, `--gtk-no-debug=all` | equal |
| `--g-fatal-warnings`: first warning aborts, wait status 134 | gmessages.c | case `fatal warnings link` | equal |
| GLib message colors only on a terminal stderr | gmessages.c g_log_writer_supports_color | all cli cases (pipe stderr) and `cli.test.mjs` | equal |

### Window and tabs

| Feature | Upstream | Check | Result |
|---|---|---|---|
| Title "About the Xfce Desktop Environment", 550x600 client, one window | glade:338 | case `launch` (frame 550x630) | equal |
| Tabs About, Credits, Copyright; System removed (no libgtop), Vendor hidden (no VENDOR_INFO) | main.c:557-575 | cases `credits ...`, `copyright ...`, `licenses` switch tabs | equal |
| About tab: logo, intro, 11 components with docs links, outro with xfce.org link | main.c:182 | `worker.test.mjs` data; pixels in `tests/compare-real-session.mjs` | data equal |
| Credits text buffer (groups, translators line, closing lines) | main.c:290 | case `credits ctrl+a ctrl+c` (clipboard text) | equal |
| Copyright text buffer | main.c:350 | cases `copyright select all copy`, `copyright ctrl+a ctrl+c` | equal |
| GPL, LGPL, BSD buttons open the transient License window with that text | main.c:432-490 | cases `licenses`, `license text GPL/LGPL/BSD` | equal |
| License window: `_Close`, Escape, Alt+C, window close all hide it; it opens again | main.c:446-462 | case `licenses` | equal |
| Close button, Escape, Alt+C (`_Close`), window close: exit 0 | main.c:554, 593 | cases `close button`, `escape`, `alt+c`, `wm close` | see results |
| SIGHUP, SIGINT, SIGKILL, SIGTERM: killed by that signal | (no handlers) | cases `signal 1/2/9/15` | equal |

### Links and text

| Feature | Upstream | Check | Result |
|---|---|---|---|
| Link click: `gtk_show_uri` fails in this build, logs a Gtk-WARNING, opens nothing | gtklabel.c activate_link | case `link click` | equal |
| Link popup: Open Link (same as a click), Copy Link Address (clipboard) | gtklabel.c gtk_label_do_popup | cases `link menu open`, `link menu copy` | equal |
| Read-only text popup: Cut, Paste, Delete, Insert Emoji insensitive; Copy, Select All | gtktextview.c popup | case `copyright select all copy` | equal |
| Ctrl+A, Ctrl+C in text views; PRIMARY claim on selection | gtktextview.c bindings | cases `copyright ctrl+a ctrl+c`, `credits ctrl+a ctrl+c` | equal |

### Help

| Feature | Upstream | Check | Result |
|---|---|---|---|
| `_Help` button and Alt+H open "Read the manual" unless help.rc says auto-online | xfce-dialogs.c:189 | cases `help cancel`, `help mnemonics` | equal |
| Cancel, Escape: write `auto-online=false` | xfce-dialogs.c:112 | cases `help cancel`, `help escape` | equal |
| "Always go directly" check (and Alt+A) writes `auto-online=true` | xfce-dialogs.c:54 | cases `help always read online`, `help mnemonics` | equal |
| Read Online (and Alt+R): startup-notification message, `xfce-open --launch WebBrowser 'https://docs.xfce.org/help.php?version=4.21&locale=C'` | xfce-dialogs.c:73, xfce-spawn.c:317 | cases `help always read online`, `help read online mnemonic` | equal (see differences) |
| auto-online=true: Help launches directly | xfce-dialogs.c:239 | case `help always read online` (second) | equal |
| help.rc format: XfceRcSimple groups, escapes, flush layout | xfce-rc-simple.c | `worker.test.mjs` | equal to source |

## Known differences outside the function bar

- `xfce-open` from Read Online is spawned by the shared desktop runtime:
  the kernel reports its parent as 0, not the About PID, and its stdout
  and stderr are captured and then written to the About process's streams
  instead of being inherited. Same argv, same bytes, same browser window.
  Closing this needs a spawn operation on the kernel CLI invocation
  (`NativeCliInvocation` in `src/vgtk/platform/cli.ts` has none).
- The window's pixels differ from the frozen reference (numbers below);
  pixel parity continues after the switch.
- Not driven by the differential: notebook keyboard navigation and mouse
  text selection by drag (vgtk GtkNotebook and the DOM selection).

## Results

Release candidate 494e5316 on master 59e0d6f3, 2026-12-01, against the
frozen wasm reference `.parity/ref-aefc3ef`,
`src/xfce/about/tests/compare-real-session.mjs`. Differing pixels in the
About window client area, measured, not a parity claim:

| Cell | About | Credits | Copyright |
|---|---|---|---|
| Chromium 1x | 72008 | 48243 | 70692 |
| Chromium 2x | 249258 | 164934 | 239494 |
| Firefox 1x | 71497 | 48066 | 70594 |
| Firefox 2x | 248758 | 165598 | 240572 |

Behavior differential (`tests/compare-behavior.mjs`) on 9f905894:
69/69 in Chromium and in Firefox. The earlier Chromium miss in `help
mnemonics` was the test reading help.rc a fixed second after Alt+C while
the wasm build was still handling the key; the case now waits for the
dialog to close. That run also showed the JS port leaving keyboard focus
on the page after the help or License dialog closed, where the wasm build
focuses the About window again; fixed in 9f905894 and now compared
(`focus` in the help and License cases). One Firefox run had the wasm
side time out on `--display= -V` (10 s at devbox load); the rerun matched.
