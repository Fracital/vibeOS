# xfwm4 settings dialogs and window manager options

vibeOS runs the three settings dialogs of xfwm4 4.20.0 natively in the shared
session and has its HTML window manager (`src/dom/desktop.ts`) follow every
option they write. This file lists each option of the xfwm4 channel, the
dialog that edits it, and how far vibeOS honors it.

## The dialogs

| Program | Desktop file | Settings Manager entry |
| --- | --- | --- |
| `xfwm4-settings` (Style, Keyboard, Focus, Advanced) | `xfce-wm-settings.desktop` | Window Manager |
| `xfwm4-tweaks-settings` (Cycling, Focus, Accessibility, Workspaces, Placement, Compositor) | `xfce-wmtweaks-settings.desktop` | Window Manager Tweaks |
| `xfwm4-workspace-settings` (Workspaces, Margins) | `xfce-workspaces-settings.desktop` | Workspaces |

The desktop files carry `X-XFCE-SettingsDialog`, so xfce4-settings-manager
lists them under Personal, and garcon puts them in the Settings menu, as on
XFCE. In the full build `src/dom/appRegistry.ts` maps the HTML
`settings-window-manager` application to `xfce-wm-settings.desktop`
(`nativeTwins`), so the menus show one Window Manager entry, the native one.

### Build

- `wasm/xfce/xfwm4-settings-wasm/build-xfwm4-settings-wasm.sh` builds the
  release tarball `xfwm4-4.20.0.tar.bz2` (sha256
  `a58b63e49397aa0d8d1dcf0636be93c8bb5926779aef5165e0852890190dcf06`) with
  `wasm/xfce/xfwm4-settings-wasm/meson.build`, which mirrors
  `settings-dialogs/Makefile.am` and `common/Makefile.am`. xfwm4's
  `configure` needs the X11 libraries of the window manager, which a Broadway
  GTK has none of, so the autotools build is not used.
- `wasm/xfce/patches/xfwm4-4.20.0-broadway.patch` puts every X11 call of the
  dialogs behind `GDK_WINDOWING_X11`: the GtkPlug embedding (`--socket-id`
  is parsed and ignored), the session client id, the check that the running
  window manager is xfwm4, and libwnck. Without X11,
  `xfwm4-workspace-settings` reads and watches the workspace count in the
  xfwm4 channel (`/general/workspace_count`) instead of asking libwnck.
- The script also writes the system channel
  `/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xfwm4.xml` from xfwm4's
  `defaults/defaults` file, with the vibeOS defaults (below) over it. On X11
  xfwm4 writes its defaults into the channel when it starts; the session's
  `xfwm4` (see "Set matching Xfwm4 theme" below) starts no window manager,
  so the dialogs read them from this file.
- `xfce4-keyboard-shortcuts.xml` of libxfce4ui 4.21.9 goes to the same
  directory: the Keyboard tab resets to its `/xfwm4/default` tree.
- The three programs are members of the session's `gtk-apps` shared module
  (`wasm/xfce/vibeos-session-wasm/build-vibeos-session-wasm.sh`) and run with
  the xfsettingsd GTK settings module, like the other settings dialogs.

## One channel, two stores

The HTML window manager reads the xfwm4 channel of the HTML Xfconf store
(`src/dom/xfconf.ts`, kept in `localStorage`). The dialogs write the xfwm4
channel of the session's xfconfd (kept in the session's home).
`src/dom/xfwmBridge.ts` joins them while the native session runs:

- At each session start it lists the native channel
  (`xfconf-query -c xfwm4 -lv`) and writes every option whose value differs
  from the HTML store's to xfconfd. The HTML store saw every earlier native
  change, and a fresh home already holds the HTML defaults (the system
  `xfwm4.xml`), so a normal start writes nothing.
- A long-lived `xfconf-query -c xfwm4 -m -v` reports each change a dialog
  makes, and the bridge puts it into the HTML store, where the window
  manager picks it up at once. A string list (`workspace_names`) is read
  again with `xfconf-query -p`, because the monitor prints no text for
  arrays.
- A change made on the HTML side (the lite build's Window Manager page,
  `insertWorkspace ()` from a keyboard shortcut) goes to xfconfd through
  `xfconf-query -n -t TYPE -s VALUE`, one process at a time, newest value
  first, and its monitor echo is recognized and dropped.
- A second monitor watches `/xfwm4` in `xfce4-keyboard-shortcuts`; after a
  change the bridge reads `/xfwm4/custom` (while `/xfwm4/custom/override`
  is true) or `/xfwm4/default`, as libxfce4ui's shortcuts provider does, and
  hands the accelerators to `src/dom/xfwmShortcuts.ts`.

While the native shell starts, the bridge, the xsettings monitor
(`src/dom/nativeXsettings.ts`) and the theme and cursor mirror
(`mirrorXfconf ()` in `src/dom/nativeSession.ts`) wait for the takeover
(the `vibeos:shell-native` event of `src/dom/desktop.ts`), the shell's
failure or 10 s. Their 11 xfconf-query processes ran beside xfdesktop and
the panel before, and the takeover came 0.26 to 0.62 s later.

`/general/opacity` (the opacity of every window) is a vibeOS option, not an
xfwm4 one, and stays in the HTML store.

### The HTML Window Manager Style page

`src/dom/appearanceSettings.ts` keeps its Window Manager Style page, and
`src/dom/xfceSettings.ts` its Window Manager page. In the full build they give
way to `xfwm4-settings`: the menu and the Settings Manager open the native
dialog. They stay for the lite build, which has no native session, and for
internal callers, and they stay in sync with the native dialog because both
write the one xfwm4 channel that the bridge mirrors.

## vibeOS defaults

The system channel and `xfconfDefaults.xfwm4` agree. Where vibeOS keeps its
original title bar they differ from xfwm4's defaults file:

| Option | xfwm4 default | vibeOS default |
| --- | --- | --- |
| `button_layout` | `O|SHMC` | `O|HMC` |
| `title_alignment` | `center` | `left` |
| `title_font` | `Sans Bold 9` | `Open Sans 10` |
| `snap_width` | `10` | `12` |
| `workspace_count` | `4` | `1` |

## Status of every option

Honored: the window manager does what xfwm4 does. Partly: it does part of it,
and the note says which part is missing. Not honored: a page cannot do it,
and the note says why.

### xfwm4-settings: Style

| Option | Status | Notes |
| --- | --- | --- |
| `theme` | Honored | Default, Dark and Light are CSS themes; Arc, Arc-Dark, Arc-Darker and Arc-Lighter are pixmap themes drawn from their themerc and images (`src/dom/xfwmTheme.ts`) |
| `title_font` | Honored | Pango font name, scaled with `/Xft/DPI`. The dialog's font button shows the vibeOS default as "None 10": Open Sans is a web font of the page and is missing from the session's fontconfig, so GTK cannot name the family. Picking a font from the button works |
| `title_alignment` | Honored | a themerc `title_alignment` wins, as in `loadTheme ()` |
| `button_layout` | Honored | O, T, S, H, M, C and the `|` title position; a themerc `button_layout` wins |

### xfwm4-settings: Keyboard

| Option | Status | Notes |
| --- | --- | --- |
| `/xfwm4/default/*`, `/xfwm4/custom/*` (xfce4-keyboard-shortcuts channel) | Partly | Every one of the 80 actions of libxfce4ui's `xfce-shortcuts-xfwm4.c` runs (table below). A browser never sees the chords the host system or the browser keeps: Alt+Tab and Super+Tab on most desktops, Ctrl+W, Ctrl+T, Ctrl+N, Ctrl+Tab, and Alt+F4 and Ctrl+F4 in Chromium. Hyper and Mod2, Mod3 and Mod5 have no KeyboardEvent flag. A `<Primary>F*` workspace key for a workspace that does not exist is left to the browser |

### xfwm4-settings: Focus

| Option | Status | Notes |
| --- | --- | --- |
| `click_to_focus` | Honored | off: focus follows the pointer into a window |
| `focus_delay` | Honored | delay before focus follows the pointer, 5 to 2000 ms |
| `focus_new` | Honored | |
| `raise_on_focus` | Honored | the focused window is raised after `raise_delay` |
| `raise_delay` | Honored | 5 to 2000 ms |
| `raise_on_click` | Honored | a click on the frame always raises, as in `frameButtonPress ()` |

### xfwm4-settings: Advanced

| Option | Status | Notes |
| --- | --- | --- |
| `snap_to_border` | Honored | the work area borders |
| `snap_to_windows` | Honored | the facing and the aligned edges of the other windows of the workspace |
| `snap_width` | Honored | used within xfwm4's 5 to 100 px |
| `wrap_workspaces` | Partly | the pointer moving at the left or right edge of the page switches workspace after `wrap_resistance` motions. A page cannot warp the pointer to the opposite edge, and a pointer pushed against the screen edge sends no motion, so it wraps while it moves along the edge |
| `wrap_windows` | Partly | the same while a window is dragged, and the window goes along; during a drag the captured pointer reports positions past the edge, so pushing outward works |
| `wrap_resistance` | Honored | as a count of motion events at the edge |
| `box_move` | Honored | an outline moves and the window follows at the release |
| `box_resize` | Honored | |
| `double_click_action` | Honored | shade, hide, maximize, fill, above, none |

### xfwm4-tweaks-settings: Cycling

| Option | Status | Notes |
| --- | --- | --- |
| `cycle_minimum` | Honored in source | skips GTK windows with the published skip pager or skip taskbar hint; HTML windows have no such hints; browser test of a real hinted client pending |
| `cycle_minimized` | Honored | off: minimized windows come after the others |
| `cycle_hidden` | Honored | |
| `cycle_workspaces` | Honored | |
| `cycle_draw_frame` | Honored | |
| `cycle_raise` | Honored | a cancelled cycle (Escape) restores the stacking |
| `cycle_tabwin_mode` | Honored | 0: icons in a grid, 1: a list with titles |

### xfwm4-tweaks-settings: Focus

| Option | Status | Notes |
| --- | --- | --- |
| `prevent_focus_stealing` | Partly | there is no `_NET_WM_USER_TIME`: a window that opens more than a second after the last key or button press opens without focus |
| `focus_hint` | Not honored | the ICCCM input hint does not exist for HTML windows, and Broadway's GDK sends none; every window takes focus, as with the hint set |
| `activate_action` | Honored | bring (the default), switch, none, for a window activated on another workspace (the taskbar, a launcher) |

### xfwm4-tweaks-settings: Accessibility

| Option | Status | Notes |
| --- | --- | --- |
| `easy_click` | Partly | Alt, Control, Shift, Super, Meta, Mod1 and Mod4 with button 1 move and with button 3 resize from any point of a window. Resize picks a corner or side as xfwm4 does. The host window manager may grab Alt+drag before the browser sees it; choose a free modifier in Tweaks. Accessible iframe documents participate; an opaque cross-origin iframe needs the modifier pressed while the desktop or window chrome has focus. Hyper, Mod2, Mod3 and Mod5 cannot be seen by a page; None turns it off |
| `raise_with_any_button` | Honored | |
| `borderless_maximize` | Honored | off keeps the frame of a maximized window (pixmap themes) |
| `titleless_maximize` | Honored | |
| `tile_on_move` | Partly | the pointer at the top edge maximizes, at the sides tiles a half, in a corner a quarter; vibeOS tiles when the button comes up, xfwm4 already while it moves. Upstream tweaks-settings.c connects the toggle handler before it binds the property, so opening the Tweaks dialog with `tile_on_move` on writes `wrap_windows` false, as on a real Xfce desktop; `wrap_windows` on writes `tile_on_move` false |
| `snap_resist` | Honored | edges resist instead of attracting |
| `urgent_blink` | Not honored visually | Broadway now publishes GTK urgency and the WM host exposes it; frame blinking is not implemented |
| `repeat_urgent_blink` | Not honored | the same |
| `mousewheel_rollup` | Honored | up on the title bar shades, down unshades |

### xfwm4-tweaks-settings: Workspaces

| Option | Status | Notes |
| --- | --- | --- |
| `scroll_workspaces` | Honored | the wheel on the HTML desktop or on xfdesktop's window |
| `toggle_workspaces` | Honored | asking for the current workspace goes back to the previous one |
| `wrap_layout` | Honored | the layout is one row of workspaces, so up and down stay put |
| `wrap_cycle` | Honored | next and previous workspace wrap at the ends |

### xfwm4-tweaks-settings: Placement

| Option | Status | Notes |
| --- | --- | --- |
| `placement_ratio` | Honored | Unpositioned GTK and HTML windows smaller than the workarea ratio (or any window at ratio 100) use center/mouse placement. Larger windows use minimum-overlap smart placement, as in xfwm4 4.20 `placement.c:849-935`. Explicit app coordinates or center requests retain their placement. |
| `placement_mode` | Honored | Center or under the pointer for the small-window branch; the larger-window smart branch is independent of this mode. Both branches respect panel struts. |

### xfwm4-tweaks-settings: Compositor

| Option | Status | Notes |
| --- | --- | --- |
| `use_compositing` | Honored | off: no shadows, every opacity 100%, no zoom |
| `unredirect_overlays` | Not honored | a page has no redirection of windows to turn off |
| `cycle_preview` | Partly | GTK windows show a scaled copy of their canvas; an HTML window has no pixels a page can copy, so it shows its icon |
| `show_frame_shadow` | Honored | |
| `show_popup_shadow` | Honored | GTK menus, combo lists and tooltips |
| `show_dock_shadow` | Honored | xfce4-panel (a DOCK window) and the legacy panel |
| `zoom_desktop` | Partly | the `easy_click` modifier and the wheel zoom the page around the pointer; as on X11, input keeps the unzoomed coordinates |
| `zoom_pointer` | Not honored | a page cannot scale the cursor image |
| `frame_opacity` | Honored | the title bar and frame parts |
| `inactive_opacity` | Honored | |
| `move_opacity` | Honored | |
| `resize_opacity` | Honored | |
| `popup_opacity` | Honored | GTK popups |

### xfwm4-workspace-settings

| Option | Status | Notes |
| --- | --- | --- |
| `workspace_count` | Honored | 1 to 100. The HTML pager and taskbar follow it. The native xfce4-panel pager shows one workspace, because Broadway's libxfce4windowing backend has one |
| `workspace_names` | Honored | the HTML pager's names. Like xfsettingsd's workspaces helper (xfce4-settings `xfsettingsd/workspaces.c`), which vibeOS does not run, `src/dom/workspaces.ts` extends the array with "Workspace N" up to the count and saves it; without the array the dialog lists no workspace |
| `margin_top`, `margin_right`, `margin_bottom`, `margin_left` | Honored | the work area keeps them free, like a panel strut |

### Options without a dialog (Settings Editor)

| Option | Status | Notes |
| --- | --- | --- |
| `button_offset`, `button_spacing`, `title_horizontal_offset`, `title_vertical_offset_active`, `title_vertical_offset_inactive`, `frame_border_top`, `full_width_title`, `show_app_icon`, `title_shadow_active`, `title_shadow_inactive`, `maximized_offset` | Honored for pixmap themes | a themerc value wins over the channel, as in `loadSettings ()`; the CSS themes have fixed metrics |
| `shadow_delta_x`, `shadow_delta_y`, `shadow_opacity` | Honored | |
| `shadow_delta_width`, `shadow_delta_height` | Partly | CSS has one shadow spread, so their mean grows the shadow on all sides |
| `horiz_scroll_opacity` | Honored | a sideways scroll on the title bar changes that window's opacity |
| `restore_on_move` | Honored | moving a maximized or tiled window gives it its size back under the pointer; off, a maximized window does not move |
| `double_click_time`, `double_click_distance` | Honored | the title bar double click |
| `cycle_apps_only` | Honored | one entry per application in the cycle popup |
| `sync_to_vblank`, `vblank_mode` | Not honored | the browser paints at its own refresh |

### xfce4-appearance-settings: Set matching Xfwm4 theme

The Style tab of Appearance has the row "Set matching Xfwm4 theme if there is
one" (`xfwm4_sync`), a switch bound to `/Xfce/SyncThemes` in the xsettings
channel. xfce4-settings shows the row only when `g_find_program_in_path
("xfwm4")` finds a program (`dialogs/appearance-settings/main.c`), so the
session has a `/usr/bin/xfwm4` (`wasm/xfce/vibeos-session-wasm/xfwm4.c`). It
takes xfwm4 4.20.0's options, prints its version for `--version`, and exits 0
for a plain start and for `--replace`: the HTML window manager manages the
display and stays the one window manager. xfce4-session's failsafe session
in vibeOS does not list it.

| Option | Status | Notes |
| --- | --- | --- |
| `/Xfce/SyncThemes` (xsettings channel) | Honored | off by default: xfce4-settings' `xsettings.xml` has no value and the dialog reads a missing one as false. On, picking a GTK theme also writes `/general/theme`: the name of the GTK theme when the theme has `xfwm4/themerc` (Arc, Arc-Dark, Arc-Darker, Arc-Lighter), `Default` for Adwaita and Adwaita-dark, nothing for the others (HighContrast). Turning the switch on applies the selected theme at once, turning it off writes `Default`. The bridge carries `/general/theme` to the HTML store and the title bars change. The "Xfwm4 theme" link in the label opens `xfwm4-settings` |

## Keyboard actions

| Actions | Status |
| --- | --- |
| `cycle_windows_key`, `cycle_reverse_windows_key`, `switch_window_key`, `switch_application_key` | Honored, with the cycle popup |
| `close_window_key`, `hide_window_key`, `maximize_window_key`, `maximize_horiz_key`, `maximize_vert_key`, `shade_window_key`, `stick_window_key`, `above_key`, `fullscreen_key`, `raise_window_key`, `lower_window_key`, `raiselower_window_key` | Honored |
| `fill_window_key`, `fill_horiz_key`, `fill_vert_key` | Honored |
| `move_window_key`, `resize_window_key` | Partly: they start the window menu's Move and Resize (`src/dom/windowMoveResize.ts`): the window follows the pointer, the arrow keys move it by 16 px or resize it by 10 px, Escape restores, Return or a click ends; the pointer is not warped to the window |
| `popup_menu_key` | Honored: xfwm4's window menu (`src/dom/windowContextMenu.ts`) opens under the title with its first item selected; the key follows the binding, so a rebound key opens it and Alt+Space then does not |
| `tile_*_key` (8) | Honored; the same key again restores the window |
| `show_desktop_key` | Honored |
| `workspace_1_key` to `workspace_12_key`, `next_workspace_key`, `prev_workspace_key`, `left_workspace_key`, `right_workspace_key`, `up_workspace_key`, `down_workspace_key` | Honored |
| `move_window_workspace_1_key` to `_12_key`, `move_window_next_workspace_key`, `move_window_prev_workspace_key`, `move_window_left_workspace_key`, `move_window_right_workspace_key`, `move_window_up_workspace_key`, `move_window_down_workspace_key` | Honored |
| `add_workspace_key`, `add_adjacent_workspace_key`, `del_workspace_key`, `del_active_workspace_key` | Honored |
| `move_window_to_monitor_*_key` | Not honored: the page is one monitor |
| `up_key`, `down_key`, `left_key`, `right_key`, `cancel_key` | Partly: honored inside the cycle popup; a keyboard move or resize takes the arrow keys and Escape themselves, the defaults of these bindings |

libxfce4ui's default tree also binds `move_window_left_key`,
`move_window_right_key` and `move_window_up_key`, which name no action xfwm4
4.20 reads; they do nothing here either.

The native xfce4-keyboard-shortcuts /commands provider is read from xfconfd, with custom override taking precedence over the upstream defaults. Window manager actions run first. Legacy HTML-only shortcuts remain as fallbacks for chords not reserved by the upstream provider. See [XFWM4_PARITY_AUDIT.md](XFWM4_PARITY_AUDIT.md) for individual browser test coverage and unsupported commands.
