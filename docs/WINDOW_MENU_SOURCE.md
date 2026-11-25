# Window titlebar context menus

The titlebar menu of every vibeOS window (HTML apps and native GTK programs
alike) is xfwm4's window menu, drawn and driven as a GTK 3 menu by
src/dom/windowContextMenu.ts. It runs against the browser DesktopWindow
handles, not an X11 client, and is not a port of xfwm4's code.

## Upstream source

- xfwm4 4.20.0 src/menu.c: menuitems[] (labels, mnemonics, check and radio
  items, separators) and menu_workspace () (the "_N (name)" entries).
- xfwm4 4.20.0 src/events.c: show_window_menu () (which entries show and
  which are insensitive) and menu_callback ().
- xfwm4 4.20.0 src/moveresize.c: keyboard Move (16 px steps) and Resize
  (10 px steps, an arrow on another axis first picks that side).
- GTK 3.24.53 Adwaita (gtk-contained.css in libgtk-3): "menu",
  ".csd menu", ".csd.popup decoration", "menuitem", "check", "radio",
  "separator" and the menuitem arrow. xfdesktop's and Thunar's GTK menus in
  the native session are the visual reference.

## Entries

In xfwm4's order: Maximize (Unmaximize when maximized), Minimize, Minimize
Other Windows, Move, Resize, then the radio pair Always on Top and Same as
Other Windows, Roll Window Up (Roll Window Down when shaded), the check item
Always on Visible Workspace, the submenu Move to Another Workspace, and
Close. Insensitive as in show_window_menu (): Maximize for a window that
cannot resize, Resize while maximized or shaded, the radio pair and the
workspace entries for transient windows, Move to Another Workspace for a
sticky window, and the current workspace in its submenu.

Left out because this window manager has no such operation: Always Below
Other Windows, Fullscreen, Context Help and Move to Another Monitor.

## Look

Adwaita's numbers with an Arc palette's colors when one is set
(src/dom/gtkTheme.ts): 4 px menu padding, 24 px items (16 px plus 4px 6px
padding), 5 px corners with the popup decoration's shadow, 1 px separators,
#3584e4 selection, #929595 insensitive text, 14 px check and radio
indicators 7 px before every label once one item has one, and a 16 px
arrow 10 px after a submenu's label. The font is the desktop's GTK font
(/Gtk/FontName). The native session draws its GTK menus in DejaVu Sans,
which the page does not load, so the HTML menu uses Open Sans.

## Behavior

- A right press on the titlebar opens the menu at the pointer, and a click
  on the title icon opens it under the icon, flipped to stay on screen. Alt+Space (xfwm4's
  default popup_menu_key) opens the active window's menu under its title,
  first item selected, mnemonics underlined.
- The pointer selects items; resting 225 ms (gtk-menu-popup-delay) on Move
  to Another Workspace opens its submenu. An item runs on button release;
  the release of the press that opened the menu is ignored until the
  pointer moves, as GtkMenu does.
- Up and Down move the selection (skipping insensitive items, wrapping),
  Home and End jump, Right opens the submenu, Left closes it, Return or
  Space runs the item, a mnemonic letter runs its item, Alt underlines the
  mnemonics, and Escape closes the menu. Every key goes to the menu while it
  is open.
- A press outside the menu closes it and reaches what it was on.
- Move and Resize take the pointer and keyboard until a click, Return or
  Escape (which puts the window back). A page cannot warp the pointer, so
  the window follows the pointer's motion from where it was.
- Move to Another Workspace sends the window there and the view stays, as
  clientSetWorkspace () does.

tooling/smoke-window-menu.mjs checks the entries, Adwaita's metrics,
pointer and keyboard navigation, mnemonics, the radio and check items, the
workspace submenu, Move, Resize, Alt+Space and cleanup.
