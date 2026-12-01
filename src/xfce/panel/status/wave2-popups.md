# Status: wave2-popups (2026-11-28)

Paths are relative to src/xfce/panel. The popup window, about dialog and
plugin dialog autohide lines of libxfce4panel, panel-dialogs.c, panel-utils.c,
clock.c, windowmenu.c, sn-plugin.c, Docklike and Whisker Menu were flipped in
place in their own status files and PORT_STATUS.md. This file has the one
upstream file the inventory lists only as Docklike uses it.

## libxfce4windowing-4.20.7/libxfce4windowingui/xfw-window-action-menu.c

The menu is shared by the tasklist (tasklist.view.ts:TasklistView.actionMenu),
the window menu (windowmenu.view.ts:WindowMenuView.actionMenu) and Docklike
(docklike.view.ts:DockGroupView.windowMenu). The worker sends
XfwWindowActionMenuData, the view builds the GtkMenu, and an activated item
comes back as an XfwWindowAction for the worker's window.

- [x] `xfw_window_action_menu_class_init` -> xfw/xfw-window-action-menu.view.ts:XfwWindowActionMenu (class; the construct-only "window" property is the constructor's XfwWindowActionMenuData)
- [x] `xfw_window_action_menu_init` -> xfw/xfw-window-action-menu.view.ts:XfwWindowActionMenu (empty in the C)
- [x] `update_menu_item_image` -> xfw/xfw-window-action-menu.ts:xfwWindowActionMenuIcons (gtk_icon_theme_choose_icon_for_scale over the name lists at GTK_ICON_SIZE_MENU, done in the worker at the panel scale; notify::scale-factor reloads come with the next snapshot)
- [x] `create_image_menu_item` -> xfw/xfw-window-action-menu.view.ts:XfwWindowActionMenu.createImageMenuItem
- [x] `xfw_window_action_menu_constructed` -> xfw/xfw-window-action-menu.view.ts:XfwWindowActionMenu.constructor (items in upstream order; the workspace manager and window signals are setWindow)
- [x] `xfw_window_action_menu_set_property` -> xfw/xfw-window-action-menu.view.ts:XfwWindowActionMenu.constructor (PROP_WINDOW is construct-only)
- [x] `xfw_window_action_menu_get_property` -> xfw/xfw-window-action-menu.view.ts:XfwWindowActionMenu (the window field)
- [x] `xfw_window_action_menu_dispose` -> xfw/xfw-window-action-menu.view.ts:XfwWindowActionMenu.destroy (no signal handlers on a worker object to disconnect)
- [x] `toggle_minimize_state` -> xfw/xfw-window-action-menu.ts:xfwWindowActionMenuActivate
- [x] `toggle_maximize_state` -> xfw/xfw-window-action-menu.ts:xfwWindowActionMenuActivate
- [x] `move_window` -> xfw/xfw-window-action-menu.ts:xfwWindowActionMenuActivate (xfw_window_start_move, unsupported on Broadway)
- [x] `resize_window` -> xfw/xfw-window-action-menu.ts:xfwWindowActionMenuActivate (xfw_window_start_resize, unsupported on Broadway)
- [x] `toggle_above_state` -> xfw/xfw-window-action-menu.ts:xfwWindowActionMenuActivate
- [x] `toggle_pinned_state` -> xfw/xfw-window-action-menu.ts:xfwWindowActionMenuActivate
- [x] `move_window_workspace` -> xfw/xfw-window-action-menu.ts:xfwWindowActionMenuActivate (a direction asks the manager for the neighbor; the Broadway dummy workspace answers NULL)
- [x] `close_window` -> xfw/xfw-window-action-menu.ts:xfwWindowActionMenuActivate
- [-] `free_move_data` EXCLUDED: frees the XfwWindowWorkspaceMoveData closure data; the TS action objects are garbage collected
- [x] `set_item_mnemonic` -> xfw/xfw-window-action-menu.view.ts:XfwWindowActionMenu.setItemMnemonic (the label without its underline, xfw-window-action-menu.ts:stripMnemonic)
- [x] `update_move_submenu` -> xfw/xfw-window-action-menu.ts:xfwWindowActionMenuMoveSubmenu, workspaceItemLabel and xfw-window-action-menu.view.ts:XfwWindowActionMenu.updateMoveSubmenu
- [x] `update_menu_items` -> xfw/xfw-window-action-menu.ts:xfwWindowActionMenuUpdate and xfw-window-action-menu.view.ts:XfwWindowActionMenu.updateMenuItems (the blocked toggle handlers are the blocked flag)
- [x] `window_state_changed` -> xfw/xfw-window-action-menu.view.ts:XfwWindowActionMenu.setWindow
- [x] `window_capabilities_changed` -> xfw/xfw-window-action-menu.view.ts:XfwWindowActionMenu.setWindow
- [x] `window_workspace_changed` -> xfw/xfw-window-action-menu.view.ts:XfwWindowActionMenu.setWindow
- [x] `xfw_window_action_menu_new` -> xfw/xfw-window-action-menu.view.ts:XfwWindowActionMenu.constructor; the window it reads is xfw-window-action-menu.ts:xfwWindowActionMenuData over the tasklist's XfwWindow (tasklist-xfw.ts) or xfwBroadwayWindow (window menu, Docklike)

## Notes

- Mnemonics: the labels are stripped with stripMnemonic. vgtk GtkMenuItem
  gained a use-underline property while this was written (another agent's
  work in src/vgtk/widgets/menu.ts); switching the menu to it is a follow-up.
- The 'window-action' and 'tasklist-action' messages now carry an
  XfwWindowAction object ({ action } or { action: 'workspace', workspace |
  direction }), checked by xfwWindowActionParse.
