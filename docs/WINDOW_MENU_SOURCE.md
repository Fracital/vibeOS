# Window titlebar context menus

The vibeOS titlebar menu follows the operations offered by Xfce's XFWM4
window manager, but runs against browser DesktopWindow handles rather than
an X11/Wayland client. It is not a native XFWM4 port.

## Original upstream source

- [XFWM4 src/menu.c](https://github.com/xfce-mirror/xfwm4/blob/master/src/menu.c)
  defines the window operations such as maximize, minimize, restore, and close.
- [XFWM4 src/settings.c](https://github.com/xfce-mirror/xfwm4/blob/master/src/settings.c)
  handles keyboard/window menu shortcuts and setting bindings.
- [XFWM4 repository](https://github.com/xfce-mirror/xfwm4)
  provides the authoritative window manager source.

## Browser behavior

Every standard vibeOS window registers a right-click menu on its titlebar.
The menu exposes only functioning operations: Maximize/Restore, Minimize,
Always on Top, and Close. All actions use the same DesktopWindow handle
as the titlebar controls and taskbar. The Always on Top property uses a
distinct browser stacking range and remains in force when other windows
receive focus. Escape and outside pointer actions dismiss the menu.

XFWM4 workspaces, window shading, compositor opacity, multi-monitor
placement, move/resize key grabs, and interaction with real X11/Wayland
clients are not implemented by this browser window manager. Their menu
items are not fabricated.
