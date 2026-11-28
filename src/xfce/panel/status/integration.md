# Status: integration (area panel-window, 2026-11-28)

The view and worker wiring between panel-core.ts (PanelApplicationHost) and
the panel windows. No new upstream functions are marked here; these notes
change how lines in status/panel-window.md and the core status are reached.

## Worker to view (panel.view.ts:windowMessage)

- `panel-autohide` -> PanelWindow.freezeAutohide / thawAutohide (panel_application_windows_blocked, LOCK_PANEL, UNLOCK_PANEL)
- `panel-active` -> PanelWindow.setProperty ('active'), the marching ants of panel_application_window_select
- `panel-focus` -> PanelWindow.focus (FOCUS_PLUGIN)
- `panel-plugin-move` -> panel.view.ts:startPluginMove (panel_application_plugin_move; the pointer drives the move because a page cannot start a native drag; Escape cancels; `panel-plugin-move-end` always follows)
- `panel-drag-status` -> PanelWindowView.setDropHighlight, painted from PanelItembar.draw () in PanelWindowView.drawHandles
- `panel-drag-drop`, `panel-drag-finish` -> nothing left to do for a local drag source
- `tic-tac-toe` -> PanelDialogsHost.showTicTacToe (the about dialog's email hook)
- `panel-background-image` -> blob URL used by PanelWindowCallbacks.resolveImage

## View to worker

- `panel-drag-motion` (with the view's itembar allocations, applied by panel.worker.ts:applyItembarLayout because the application's itembar is never allocated), `panel-drag-leave`, `panel-drag-drop`, `panel-drag-data`, in GTK's order, from the plugin move and from vgtk local drops of "xfce-panel/plugin-name" and "xfce-panel/plugin-widget" (dragDestSet on the window)
- `panel-plugin-move-end` (panel_application_plugin_move_drag_end)
- `provider-signal` for every XfcePanelPlugin signal; expand, shrink and small also update the view's itembar child option
- `panel-action` `logout`, `about`, `window-help` -> PanelApplication.logout, host.showAbout, host.showHelp (null, null)
- `panel-background-image` -> panel.worker.ts:sendBackgroundImage

## Snapshot

- `locked`: xfconf_channel_is_property_locked of each /panels/panel-N, read in panel.worker.ts load; PanelWindow.setLocked and the plugins' set_locked use it

## Item dialog factory

- panel-item-dialog-factory.ts:ModuleFactoryItemDialogFactory adapts PanelModuleFactory and PanelModule to ItemDialogFactory; the worker's dialog-data takes its modules from it (modules the JS panel has no code for are left out, as a module without its library)

## Removed dead code

- panel.view.ts: pluginMenu (both branches; attachPanelPlugin builds the plugin menu, panel_window_menu_popup the panel menu, which keeps the one Shift Tic Tac Toe item), its confirm helper and popup set, and the old choose-panel dialog (createCoreDialogs has it)
- plugin-properties.view.ts: the launcher and clock branches and the clock show-military default

## Not wired

- Dropping a moved plugin on the Add New Items list (panel_item_dialog_drag_data_received) needs a native drag; the pointer-driven move cannot reach that dragDestSet.
- No drop highlight while a vgtk local drag hovers the panel: vgtk does not expose the active drag's type during dragover, so motion is sent only at the drop.
- text/uri-list drops (launcher from .desktop files) are not accepted: the browser hides drag data until the drop and the guest URIs are not in it.
