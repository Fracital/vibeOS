# Appfinder flip: two shared prerequisite seams (Nov 30)
Base 2f70b119. Do not duplicate another port's shared vgtk implementation.
The following is caller preflight only; neither dependency is in origin/master.

## Preferences lifetime
Terminal-dsh commit 1a4806eb exports openKeyedView(key, options),
closeKeyedView(key), sendView(key,type,payload), receiveView and
keyedViewClosed. Its nativePorts.ts diff conflicts with the appfinder
per-handle closePolicy (af6b0b2f) and exited/nonUnique runtime from the
current base. Owner must preserve handle.closePolicy in both keyed/main
last-window decisions. Do not import its old runtime wholesale.

Caller plan:
- Use one key "preferences" per service process. The native view factory
  dispatches context.id's key to a separate PreferencesView, whose
  GtkDialog is mounted as its own root toplevel (no transient parent on
  the main appfinder). Nested confirm/help dialogs still mount transient
  to that keyed view. The main dialog must not be mounted only when its
  initial properties message arrives: its natural requisition is needed
  before first map.
- Worker preferencesQueue remains the authoritative snapshot/change
  ordering. Route its "preferences" payloads through sendView after
  opening/presenting the key. Route receiveView for the key to the same
  appfinder worker; a WM keyed close sends preferences-close and clears
  the attached-main guard. Keep the main window's keep_open before
  focusing preferences, but detach on main-window destruction; reattach
  only when preferences_show is invoked on a later window (upstream
  appfinder-preferences.c:678-701).
- Service stays alive with preferences open across main-window close.
  If no service owner or enable-service is false, C main.c exits on last
  main-window destruction; close keyed view before allowing runtime
  dispose. Preserve dynamic closePolicy and avoid a keyed view keeping a
  non-service process artificially alive.
- Check property edits after main close, reopen main, present same dialog
  without resetting action tab/selection, close dialog, re-open a fresh
  dialog. Close-on-focus-lost must respect keep_open only on attached
  main window. Verify both WM-close and programmatic close paths, service
  disabled case, no orphan keyed frame, correct PID/theme scope.

## List row tooltips
Task Manager commit 20337e45 exports GtkTreeView.getTooltipContext(x,y,
keyboardTip) returning {model,path,iter} and setTooltipRow(tooltip,path).
That commit implements row query-tooltip hit testing, but does not yet
export the GTK tooltip-column property. The owner should implement the
generic gtk_tree_view_set_tooltip_column in treeView.ts atop that API
(including disabling when -1, automatic has-tooltip, escaped markup,
row anchoring and empty value false). Appfinder's caller then adds
'tooltip-column': 4 to the list GtkTreeView constructor in
createItemView; its existing GtkIconView uses column 4 already.
No appfinder-specific hover geometry or DOM title shortcut.

Test list and icon mode, desktop row tooltip markup (Name/Comment/
Command/Categories/Filename), command history row empty, change model
selection/rows, pointer over header/empty area and keyboard tooltip.
