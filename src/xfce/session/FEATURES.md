# xfce4-session feature table

Every user-visible function of the wasm xfce4-session f6e8535b build (the
programs `xfce4-session`, `xfce4-session-logout` and `iceauth` 1.0.11) and
its JS port under `native-session`. Listed from the upstream sources in
`.parity/xfce-session-wasm/src/xfce4-session-f6e8535b` (main.c,
xfsm-manager-dbus.xml, xfsm-client-dbus.xml, xfsm-logout-dialog.c,
xfsm-manager.c, xfsm-startup.c, xfsm-global.c, xfsm-shutdown.c,
xfce4-session-logout/main.c) and iceauth-1.0.11/process.c.

Check column:
- diff: `tests/differential-browser.mjs`, same inputs on the wasm manager and
  the JS manager in the production page; the step name is given.
- unit: the named `tests/*.test.mjs` file (`node --test
  --experimental-strip-types src/xfce/session/tests/*.test.mjs`, 135 pass,
  1 skip on 2026-11-28).
- live: a browser gate recorded in PORT_STATUS.md (main-browser.mjs,
  logout-browser.mjs, staged-pipe.mjs).
- inactive: the frozen guest has no provider for this path, in wasm and JS
  alike (PORT_STATUS.md "Frozen-target backend evidence").

Not part of this port: xfce4-session-settings (settings/), the
xfsm-shutdown-helper, the labwc and Wayland paths, the X11 legacy session,
fade-out and SM proxy code (not compiled into the Broadway wasm build).

## Command line: xfce4-session (main.c)

| Function | Check |
| --- | --- |
| `-V`, `--version`: version text, exit 0 | diff `xfce4-session -V`, `--version`; live main-browser 8/8 x4 |
| `--help`, `-h`, `--help-all`, `--help-gtk` | diff steps of the same names |
| unknown option: message on stderr, exit 1 | diff `xfce4-session --nonsense` |
| `--disable-tcp` | diff `xfce4-session --disable-tcp -V`; unit session-runtime |
| `--display=DISPLAY` | diff `xfce4-session --display=:9 -V` |
| refuse to start when `SESSION_MANAGER` is set | diff `xfce4-session with SESSION_MANAGER set` |
| `XFSM_VERBOSE`: announcement once, `~/.xfce4-session.verbose-log` | unit verbose; live main-browser |
| SIGPIPE ignored, exit 0 after logout | live main-browser 4/4 cells |
| ICE and XSMP listener, `SESSION_MANAGER`, `ICEAUTHORITY` 0600 | unit kernel-ice, iceauth-guest; diff `files after logout` |
| own `org.xfce.SessionManager`, quit on NameLost | diff `name owner after logout`; unit session-runtime |

## Command line: xfce4-session-logout (xfce4-session-logout/main.c)

| Function | Check |
| --- | --- |
| no option: Logout(prompt=true, save=true), the logout dialog | live logout-browser 4/4 cells |
| `-l`, `--logout` | diff `xfce4-session-logout --logout --fast` |
| `-h`, `--halt`; `-r`, `--reboot` | diff `Shutdown without backend`, `Restart without backend` (same D-Bus calls) |
| `-s`, `--suspend`; `-i`, `--hibernate`; `-b`, `--hybrid-sleep`; `-u`, `--switch-user` | diff steps of the same names |
| `-f`, `--fast` | diff `xfce4-session-logout --logout --fast` |
| `-V`, `--version`; `--help`, `-?`, `--help-all`, `--help-gtk` | diff steps of the same names |
| unknown option stops option parsing | diff `xfce4-session-logout --bogus --suspend` |
| error dialog "Received error while trying to log out" | unit logout-command, session-cli-adapter |

## Command line: iceauth (process.c)

| Function | Check |
| --- | --- |
| `-V`, `-f FILE`, `-q`, `-i`, `-v`, `-b`, `-u` | diff `sh: iceauth ...` steps; unit iceauth 43/43 vs wasm |
| add, list, info, extract, remove, merge, source, help, `?`, exit, quit | diff `sh: iceauth ...` steps; unit iceauth |
| lock file, atomic rewrite, mode 0600 | unit iceauth-lock, iceauth-guest; live staged-pipe 43/43 |

## D-Bus: org.xfce.Session.Manager (xfsm-manager-dbus.xml)

| Function | Check |
| --- | --- |
| GetInfo, GetEnvironment, ListClients, GetState | diff steps of the same names |
| Checkpoint (empty and named session) | diff `Checkpoint`, `Checkpoint named`, `files after checkpoints` |
| Logout(show_dialog, allow_save) | diff `xfce4-session-logout --logout --fast`; live logout-browser |
| Shutdown, Restart, CanShutdown, CanRestart | diff steps of the same names |
| Suspend, Hibernate, HybridSleep, SwitchUser and their Can* methods | diff steps of the same names |
| RegisterClient, RegisterClient2, UnregisterClient | diff steps of the same names |
| Inhibit, Uninhibit, IsInhibited (logout, switch user, suspend, idle) | diff `Inhibit*`, `IsInhibited*`, `Suspend while inhibited`; unit inhibition |
| Lock | unit shutdown, session-actions |
| signals StateChanged, ClientRegistered, ShutdownCancelled | diff `signals`; unit xfsm-manager |
| Introspect, Peer.Ping, unknown method and signature errors | diff `Introspect manager`, `Peer.Ping`, `NoSuchMethod`, `GetInfo with wrong signature` |

## D-Bus: org.xfce.Session.Client and Client2 (xfsm-client-dbus.xml)

| Function | Check |
| --- | --- |
| GetID, GetState, GetAllSmProperties, GetSmProperties | diff `clients`, `client Get*` |
| SetSmProperties, DeleteSmProperties | diff `client SetSmProperties`, `client DeleteSmProperties` |
| Terminate, EndSessionResponse | diff `client EndSessionResponse in idle`; unit xfsm-client |
| StateSaved (Client2) | diff `client2 StateSaved in idle` |
| signals StateChanged, SmPropertyChanged, SmPropertyDeleted, QueryEndSession, EndSession, CancelEndSession, Stop, RequestSaveState, Replaced | diff `signals`; unit xfsm-client, xfsm-manager |

## XSMP clients (sm-layer.c, xfsm-manager.c)

| Function | Check |
| --- | --- |
| register, SaveYourself phases 1 and 2, interact, close | unit xfsm-manager, manager-lifecycle; real C libSM native-xsmp-smoke |
| restart styles, discard and shutdown commands, restart attempts | unit xfsm-manager, startup |
| save and die timeouts | unit manager-lifecycle |

## Logout dialog (xfsm-logout-dialog.c)

| Function | Check |
| --- | --- |
| title "Log out USER", Log Out, Restart, Shut Down, Cancel | live logout-browser 4/4; unit logout-dialog |
| Suspend, Hibernate, Hybrid Sleep, Switch User buttons when allowed | unit logout-dialog |
| Restart and Shut Down insensitive without logind or ConsoleKit | live logout-browser (guest capabilities) |
| `/shutdown/DefaultAction` focus | unit logout-dialog |
| keyboard grab, Escape cancels | live logout-browser 4/4 |
| screenshot to `~/.cache/sessions/thumbs-Broadway/Default.png` when `/general/ShowScreenshots` | live 255-byte PNG equal on both builds |
| `/general/SessionName` written on confirm | diff `xfconf after logout` |

## xfconf channel xfce4-session

| Property | Check |
| --- | --- |
| /general/PromptOnLogout, /general/SaveOnExit, /general/ShowScreenshots | unit session-runtime, logout-dialog |
| /general/SessionName (read and written), /general/FailsafeSessionName | diff `xfconf *`; unit manager-load, failsafe |
| /general/StartAssistiveTechnologies | unit startup-agents |
| /general/WaylandLogoutCommand | inactive (Broadway build) |
| /chooser/AlwaysDisplay | unit chooser, manager-load |
| /compat/LaunchGNOME, /compat/LaunchKDE | unit compat |
| /security/EnableTcp | unit dns |
| /shutdown/LockScreen, ShowSuspend, ShowHibernate, ShowHybridSleep, ShowSwitchUser, DefaultAction | unit shutdown, logout-dialog |
| /startup/gpg-agent/enabled, /startup/ssh-agent/enabled, /startup/ssh-agent/type | unit startup-agents; agents inactive |
| /sessions/Failsafe/Count, ClientN_Command, ClientN_Priority | unit failsafe, startup; diff `clients` |

## Files

| File | Check |
| --- | --- |
| `~/.cache/sessions/xfce4-session-HOST:DISPLAY` saved session | diff `files after checkpoints`; unit session-store |
| `~/.cache/sessions/thumbs-*/NAME.png` | live, byte equal |
| `~/.ICEauthority` (or `$ICEAUTHORITY`) | unit iceauth-guest; diff `files after logout` |
| `~/.xfce4-session.verbose-log` | unit verbose; live main-browser |
| kiosk `/etc/xdg/xfce4/kiosk/kioskrc` Shutdown and SaveSession | unit shutdown |

## Autostart and run hooks (xfsm-global.c, xfsm-startup.c)

| Function | Check |
| --- | --- |
| `~/.config/autostart` and XDG autostart: Hidden, OnlyShowIn, NotShowIn, TryExec, X-XFCE-Autostart-Override | unit run-hooks, startup |
| run hooks login, logout, shutdown, restart, suspend, hibernate, hybrid sleep, switch user | unit run-hooks |
| failsafe session start in priority groups, registration barriers | unit startup, failsafe |
| saved session restore and active workspace | unit startup, session-store |
| session chooser | unit chooser (28/28 browser widget tests) |

## Named differences (not emulated)

Each is a decision recorded by the coordinator; nothing else differs.

| What | Why | Decision |
| --- | --- | --- |
| `--gtk-debug FLAGS` diagnostic stream on stderr (GTK icon lookups, GtkBuilder dumps, text B-tree dumps, size requests, multihead warnings) | The JS port has no GTK runtime, so it has no GTK diagnostic source; replaying captured text would be faking. The option is accepted and parsed as in the wasm build: same help, errors and exit status. `--gdk-debug`, `--gdk-no-debug` and `$GDK_DEBUG` are emulated. | coordinator, 2026-11-28 |
| GModule assertion lines (`g_module_symbol`, `g_module_close`) on stderr | wasm-only GLib assertions with no native counterpart | coordinator, 2026-11-26 (PORT_STATUS.md) |
| ANSI color in GLib messages | the native CLI colors by its real descriptor (a pipe in the differential, so no color) | coordinator, 2026-11-26 (PORT_STATUS.md) |

## What the differential normalizes

Values that differ by construction in every run, in both builds:
process IDs, timestamps (`HH:MM:SS.mmm`, `LastAccess=`), D-Bus unique
names, generated client IDs (mapped to the client's Program), inhibitor
cookies, the ICE listener socket and authority file names, and the
SESSION_MANAGER transport name (`wasm/vibeos:` for the wasm kernel
socket, `wasm/emscripten:` for the JS port's host listener; the path after
it is compared). Child nodes under /org/xfce/SessionClients are compared
as a set because their GHashTable order follows the random client IDs.
Client signals between two manager signals are compared per client in
order, because their interleaving follows separate client processes.
