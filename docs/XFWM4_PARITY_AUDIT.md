# xfwm4 4.20 parity audit

Sources: xfwm4 4.20 src/keyboard.c, events.c, moveresize.c, cycle.c, tabwin.c, client.c, workspaces.c and settings.c; libxfce4ui 4.21.9 libxfce4kbd-private/xfce4-keyboard-shortcuts.xml; src/dom/xfwmShortcuts.ts and desktop.ts.

Browser results below refer to trusted CDP in Chromium and WebDriver BiDi in Firefox on isolated Linux, not physical host shortcuts on other OSes. Untested means no dedicated browser assertion in this worktree; a handler is not proof that the browser delivers the chord. Unbound means upstream has no default accelerator.

## Window manager actions

| Action | Default accelerator | Chromium | Firefox | Source audit |
| --- | --- | --- | --- | --- |
| `popup_menu_key` | Alt+space | Untested | Untested | Handler present in desktop.ts |
| `up_key` | Up | Untested | Untested | Cycle uses bindings; keyboard move/resize currently hardcodes arrows and Escape |
| `down_key` | Down | Untested | Untested | Cycle uses bindings; keyboard move/resize currently hardcodes arrows and Escape |
| `left_key` | Left | Untested | Untested | Cycle uses bindings; keyboard move/resize currently hardcodes arrows and Escape |
| `right_key` | Right | Pass: cycle navigation while modifiers held | Pass: cycle navigation while modifiers held | Cycle uses bindings; keyboard move/resize currently hardcodes arrows and Escape |
| `cancel_key` | Escape | Pass: cycle cancel while modifiers held | Pass: cycle cancel while modifiers held | Cycle uses bindings; keyboard move/resize currently hardcodes arrows and Escape |
| `cycle_windows_key` | Alt+Tab, Ctrl+Alt+Backtick | Pass: GTK, HTML, accessible iframe; Alt+Tab and alternate | Pass: GTK, HTML, accessible iframe; Alt+Tab and alternate | Handler present in desktop.ts |
| `cycle_reverse_windows_key` | Alt+Shift+Tab, Ctrl+Alt+Shift+Backtick | Untested | Untested | Reverse binding implemented; physical Shift cycle untested |
| `switch_window_key` | Super+Tab | Untested | Untested | Cycle filtering implemented; physical host may reserve Super |
| `switch_application_key` | Unbound | Untested | Untested | Cycle filtering implemented; physical host may reserve Super |
| `close_window_key` | Alt+F4 | Untested | Untested | Browser or OS may reserve Alt+F4 |
| `maximize_horiz_key` | Unbound | Untested | Untested | Handler present in desktop.ts |
| `maximize_vert_key` | Unbound | Untested | Untested | Handler present in desktop.ts |
| `maximize_window_key` | Alt+F10 | Untested | Untested | Handler present in desktop.ts |
| `hide_window_key` | Alt+F9 | Untested | Untested | Handler present in desktop.ts |
| `move_window_key` | Alt+F7 | Untested | Untested | Keyboard mode implemented; no pointer warp |
| `resize_window_key` | Alt+F8 | Untested | Untested | Keyboard mode implemented; no pointer warp |
| `shade_window_key` | Unbound | Untested | Untested | Handler present in desktop.ts |
| `stick_window_key` | Alt+F6 | Untested | Untested | Handler present in desktop.ts |
| `raise_window_key` | Shift+Alt+Page_Up | Untested | Untested | Handler present in desktop.ts |
| `lower_window_key` | Shift+Alt+Page_Down | Untested | Untested | Handler present in desktop.ts |
| `raiselower_window_key` | Unbound | Untested | Untested | Handler present in desktop.ts |
| `fill_window_key` | Unbound | Untested | Untested | Handler present in desktop.ts |
| `fill_horiz_key` | Unbound | Untested | Untested | Handler present in desktop.ts |
| `fill_vert_key` | Unbound | Untested | Untested | Handler present in desktop.ts |
| `above_key` | Alt+F12 | Untested | Untested | Handler present in desktop.ts |
| `fullscreen_key` | Alt+F11 | Untested | Untested | Handler present in desktop.ts |
| `move_window_to_monitor_down_key` | Unbound | Unsupported | Unsupported | One browser monitor; no alternate target |
| `move_window_to_monitor_left_key` | Unbound | Unsupported | Unsupported | One browser monitor; no alternate target |
| `move_window_to_monitor_right_key` | Unbound | Unsupported | Unsupported | One browser monitor; no alternate target |
| `move_window_to_monitor_up_key` | Unbound | Unsupported | Unsupported | One browser monitor; no alternate target |
| `move_window_up_workspace_key` | Unbound | Untested | Untested | Handler present in desktop.ts |
| `move_window_down_workspace_key` | Unbound | Untested | Untested | Handler present in desktop.ts |
| `move_window_left_workspace_key` | Unbound | Untested | Untested | Handler present in desktop.ts |
| `move_window_right_workspace_key` | Unbound | Untested | Untested | Handler present in desktop.ts |
| `move_window_prev_workspace_key` | Ctrl+Alt+Home | Untested | Untested | Handler present in desktop.ts |
| `move_window_next_workspace_key` | Ctrl+Alt+End | Untested | Untested | Handler present in desktop.ts |
| `move_window_workspace_1_key` | Ctrl+Alt+KP_1 | Untested | Untested | Handler present in desktop.ts |
| `move_window_workspace_2_key` | Ctrl+Alt+KP_2 | Untested | Untested | Handler present in desktop.ts |
| `move_window_workspace_3_key` | Ctrl+Alt+KP_3 | Untested | Untested | Handler present in desktop.ts |
| `move_window_workspace_4_key` | Ctrl+Alt+KP_4 | Untested | Untested | Handler present in desktop.ts |
| `move_window_workspace_5_key` | Ctrl+Alt+KP_5 | Untested | Untested | Handler present in desktop.ts |
| `move_window_workspace_6_key` | Ctrl+Alt+KP_6 | Untested | Untested | Handler present in desktop.ts |
| `move_window_workspace_7_key` | Ctrl+Alt+KP_7 | Untested | Untested | Handler present in desktop.ts |
| `move_window_workspace_8_key` | Ctrl+Alt+KP_8 | Untested | Untested | Handler present in desktop.ts |
| `move_window_workspace_9_key` | Ctrl+Alt+KP_9 | Untested | Untested | Handler present in desktop.ts |
| `move_window_workspace_10_key` | Unbound | Untested | Untested | Handler present in desktop.ts |
| `move_window_workspace_11_key` | Unbound | Untested | Untested | Handler present in desktop.ts |
| `move_window_workspace_12_key` | Unbound | Untested | Untested | Handler present in desktop.ts |
| `tile_up_key` | Super+KP_Up | Untested | Untested | Handler present in desktop.ts |
| `tile_down_key` | Super+KP_Down | Untested | Untested | Handler present in desktop.ts |
| `tile_left_key` | Super+KP_Left | Untested | Untested | Handler present in desktop.ts |
| `tile_right_key` | Super+KP_Right | Untested | Untested | Handler present in desktop.ts |
| `tile_up_left_key` | Super+KP_Home | Untested | Untested | Handler present in desktop.ts |
| `tile_up_right_key` | Super+KP_Page_Up | Untested | Untested | Handler present in desktop.ts |
| `tile_down_left_key` | Super+KP_End | Untested | Untested | Handler present in desktop.ts |
| `tile_down_right_key` | Super+KP_Next | Untested | Untested | Handler present in desktop.ts |
| `show_desktop_key` | Super+d | Untested | Untested | Handler present in desktop.ts |
| `up_workspace_key` | Ctrl+Alt+Up | Untested | Untested | Handler present in desktop.ts |
| `down_workspace_key` | Ctrl+Alt+Down | Untested | Untested | Handler present in desktop.ts |
| `left_workspace_key` | Ctrl+Alt+Left | Untested | Untested | Handler present in desktop.ts |
| `right_workspace_key` | Ctrl+Alt+Right | Untested | Untested | Handler present in desktop.ts |
| `prev_workspace_key` | Unbound | Untested | Untested | Handler present in desktop.ts |
| `next_workspace_key` | Unbound | Untested | Untested | Handler present in desktop.ts |
| `workspace_1_key` | Ctrl+F1 | Untested | Untested | Handler present in desktop.ts |
| `workspace_2_key` | Ctrl+F2 | Untested | Untested | Handler present in desktop.ts |
| `workspace_3_key` | Ctrl+F3 | Untested | Untested | Handler present in desktop.ts |
| `workspace_4_key` | Ctrl+F4 | Untested | Untested | Handler present in desktop.ts |
| `workspace_5_key` | Ctrl+F5 | Untested | Untested | Handler present in desktop.ts |
| `workspace_6_key` | Ctrl+F6 | Untested | Untested | Handler present in desktop.ts |
| `workspace_7_key` | Ctrl+F7 | Untested | Untested | Handler present in desktop.ts |
| `workspace_8_key` | Ctrl+F8 | Untested | Untested | Handler present in desktop.ts |
| `workspace_9_key` | Ctrl+F9 | Untested | Untested | Handler present in desktop.ts |
| `workspace_10_key` | Ctrl+F10 | Untested | Untested | Handler present in desktop.ts |
| `workspace_11_key` | Ctrl+F11 | Untested | Untested | Handler present in desktop.ts |
| `workspace_12_key` | Ctrl+F12 | Untested | Untested | Handler present in desktop.ts |
| `add_workspace_key` | Alt+Insert | Untested | Untested | Handler present in desktop.ts |
| `add_adjacent_workspace_key` | Unbound | Untested | Untested | Handler present in desktop.ts |
| `del_workspace_key` | Alt+Delete | Untested | Untested | Handler present in desktop.ts |
| `del_active_workspace_key` | Unbound | Untested | Untested | Handler present in desktop.ts |
| `move_window_left_key` | Ctrl+Shift+Alt+Left | No-op | No-op | libxfce4ui XML names an action not recognized by xfwm4 4.20 |
| `move_window_right_key` | Ctrl+Shift+Alt+Right | No-op | No-op | libxfce4ui XML names an action not recognized by xfwm4 4.20 |
| `move_window_up_key` | Ctrl+Shift+Alt+Up | No-op | No-op | libxfce4ui XML names an action not recognized by xfwm4 4.20 |

## Application command provider

The default tree is copied from libxfce4ui 4.21.9. Native xfconfd controls the custom override. No native command is simulated as successful if the executable or browser capability is absent.

| Accelerator | Command | Chromium | Firefox | Implementation notes |
| --- | --- | --- | --- | --- |
| Alt+F1 | `xfce4-popup-applicationsmenu` | Untested | Untested | Native menu or lite menu |
| Alt+F2 | `xfce4-appfinder --collapsed` | Untested | Untested | Native collapsed finder; lite finder is expanded |
| Alt+F3 | `xfce4-appfinder` | Pass | Pass | Native finder or lite finder |
| Ctrl+Alt+Delete | `xfce4-session-logout` | Untested | Untested | Desktop logout dialog |
| Super+l | `xflock4` | Pass | Pass | Desktop lock overlay |
| Ctrl+Alt+t | `xfce-open --launch TerminalEmulator` | Untested | Untested | Preferred application registry |
| XF86Display | `xfce4-display-settings --minimal` | Untested | Untested | Desktop display settings; browser cannot change hardware mode |
| Super+p | `xfce4-display-settings --minimal` | Untested | Untested | Desktop display settings; browser cannot change hardware mode |
| Ctrl+Escape | `xfdesktop --menu` | Untested | Untested | Native desktop menu or lite desktop menu |
| XF86WWW | `xfce-open --launch WebBrowser` | Untested | Untested | Preferred application registry |
| HomePage | `xfce-open --launch WebBrowser` | Untested | Untested | Preferred application registry |
| XF86Mail | `xfce-open --launch MailReader` | Unsupported | Unsupported | No default mail reader installed |
| Print | `xfce4-screenshooter` | Unsupported | Unsupported | Not implemented; browser capture needs permission |
| Alt+Print | `xfce4-screenshooter -w` | Unsupported | Unsupported | Not implemented; browser capture needs permission |
| Shift+Print | `xfce4-screenshooter -r` | Unsupported | Unsupported | Not implemented; browser capture needs permission |
| Super+e | `thunar` | Untested | Untested | File manager registry |
| Ctrl+Alt+f | `thunar` | Pass | Pass | File manager registry |
| Ctrl+Alt+Escape | `xkill` | Unsupported | Unsupported | No X server client-kill grab; not implemented |
| Ctrl+Shift+Escape | `xfce4-taskmanager` | Untested | Untested | Native taskmanager executable if installed |
| Super+r | `xfce4-appfinder -c` | Untested | Untested | Native collapsed finder; lite finder expanded |
| Alt+Super+s | `orca` | Unsupported | Unsupported | Not installed; browser host accessibility instead |

A native custom override with Ctrl+Alt+B bound to xfce-open --launch WebBrowser also passed in both browsers. The test changes the real native xfconf tree and waits for the monitor before sending trusted input.

## Browser and OS grabs

| Shortcut | Chromium windowed | Firefox windowed | Fullscreen |
| --- | --- | --- | --- |
| Alt+Tab | Host may intercept | Host may intercept | Chromium requests Keyboard Lock; Firefox has no API |
| Alt+F4 | Host/browser may close window | Host/browser may close window | Chromium lock may help; Firefox cannot lock |
| Ctrl+W, Ctrl+T, Ctrl+N, Ctrl+Tab | Browser-reserved | Browser-reserved | Chromium lock may help; Firefox cannot lock |
| F11 | Browser fullscreen control | Browser fullscreen control | DOM fullscreen is distinct |
| Super chords | Host may intercept | Host may intercept | Keyboard Lock cannot guarantee interception of an OS grab |
| Ctrl+Alt+Delete | OS-reserved on Windows | OS-reserved on Windows | Secure attention sequence cannot be captured |
| Print / hardware XF86 keys | Host may intercept or omit event | Host may intercept or omit event | No guarantee; physical hardware not measured |

Ctrl+Alt+Backtick is verified with trusted browser automation on Linux. Physical keyboard delivery on GNOME, KDE, Xfce, Windows and macOS remains to be tested.
