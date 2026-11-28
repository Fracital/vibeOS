# Features: panel window (area panel-window)

Upstream paths are relative to the patched xfce4-panel e801d6e2 tree; JS
paths are relative to src/xfce/panel. Tests: panel-window.test.mjs (W),
panel-autohide.test.mjs (A), panel-window-base.test.mjs (B). "works" means
translated and unit tested; no browser smoke has run this version yet.

## xfconf properties of /panels/panel-N (panel-application.c:283 bind order)

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
|---|---|---|---|---|
| position-locked, bool, FALSE | panel-window.c:556, 961 | panel-window.ts:PanelWindow.setWindowProperty | works | W "unlocked panels reserve two handles..." |
| autohide-behavior, uint 0-2, 0 | panel-window.c:562, 970 | panel-window.ts:PanelWindow.setAutohideBehavior | works | A "always autohide hides..." |
| popdown-speed, uint 0-G_MAXINT, 25 | panel-window.c:570, 976 | panel-window.ts:PanelWindow.autohideEaseOut | works | A "a floating panel with a popdown speed..." |
| span-monitors, bool, FALSE | panel-window.c:576, 980 | panel-window.ts:PanelWindow.setWindowProperty | excluded (ignored off X11, panel-window.c:981) | W "param specs reject..." |
| mode, enum 0-2, 0 | panel-window.c:506, 877 | panel-window.ts:PanelWindow.setWindowProperty | works | W "screen position and provider info..." |
| size, uint 16-128, 48 | panel-window.c:513, 890 | panel-window.ts:PanelWindow.setWindowProperty | works | W "param specs reject..." |
| nrows, uint 1-6, 1 | panel-window.c:531, 920 | panel-window.ts:PanelWindow.setWindowProperty | works | W "param specs reject..." |
| length, double 1-100, 10 | panel-window.c:538, 932 | panel-window.ts:PanelWindow.getPreferredWidth | works | W "layout shows the window..." |
| length-adjust, bool, TRUE | panel-window.c:550, 952 | panel-window.ts:PanelWindow.getPreferredWidth | works | not tested directly |
| enter-opacity, uint 0-100, 100 | panel-base-window.c:154, 343 | panel-base-window.ts:PanelBaseWindow.setBaseProperty | works | A "leave opacity is applied..."; B "opacity follows..." |
| leave-opacity, uint 0-100, 100 | panel-base-window.c:161, 356 | panel-base-window.ts:PanelBaseWindow.setBaseProperty | works | A "leave opacity is applied..." |
| background-style, uint 0-2, 0 | panel-base-window.c:168, 369 | panel-base-window.ts:PanelBaseWindow.setBaseProperty | works | B "background styles..." |
| background-rgba, 4 doubles | panel-base-window.c:177, 399 | panel-window.ts:propertyFromXfconf | works | W "bindings apply only changed values..." |
| background-image, string | panel-base-window.c:184, 411 | panel-base-window.ts:commandlineArgUri, panel-window.view.ts:applyBackgroundCss | works (worker reads the file, the view uses a blob URL) | B "background styles..." (model only) |
| border-width, uint | panel-application.c:298 | panel-window.ts:panelWindowBoundProperties | excluded (no PanelWindow property, binding is a no-op upstream) | none |
| icon-size, uint 0-256, 0 | panel-window.c:519, 902 | panel-window.ts:PanelWindow.setWindowProperty | works | W "screen position and provider info..." |
| output-name, string (Automatic, Primary, monitor-N[-connector], connector) | panel-window.c:582, 992, 2848 | panel-window.ts:PanelWindow.screenLayoutChanged | works (connector names are vgtk monitor ids, wasm uses Broadway-0) | W "output-name picks the monitor..." |
| position, "p=%d;x=%d;y=%d" | panel-window.c:588, 1004 | panel-window.ts:PanelWindow.setWindowProperty | works | W "position property parses..." |
| enable-struts, bool, TRUE | panel-window.c:594, 1023 | panel-window.ts:PanelWindow.screenStrutsEdge | works | W "struts follow the snapped edge..." |
| keep-below, bool, FALSE | panel-window.c:600, 1032 | panel-window.ts:PanelWindow.keepBelowApply | works (stored; no effect without layer shell, as in wasm) | none |
| /panels/dark-mode, bool, FALSE | panel-window.c:525, 909 | panel-window.ts:PanelWindow.setWindowProperty | works (gtk-application-prefer-dark-theme applied by the worker's applyDarkMode) | W "screen position and provider info..." |
| length-max, uint (notify only) | panel-window.c:544, 2967 | panel-window.ts:PanelWindow.screenLayoutChanged | works | W "layout shows the window..." |
| old autohide / disable-struts migration | panel-window.c:4482 | panel-window.ts:migrateOldProperties | works (PanelApplication.xfconfWindowBindings runs core's copy) | W "old autohide and disable-struts..." |
| xfconf property lock of /panels/panel-N | panel-application.c:336 | panel.view.ts render, PanelWindow.setLocked | works (snapshot.locked) | W "panel menu items depend on the lock..." |
| default position p=0;x=100;y=30+idx*58, size 48 | panel-application.c:1613 | panel.view.ts render | works | none |

## Panel window menu (button 3 or Ctrl+button 1 on the panel itself)

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
|---|---|---|---|---|
| "Panel" title, insensitive | panel-window.c:3945 | panel-window.ts:PanelWindow.menuPopup | works | W "panel menu items..." |
| Add New Items... (list-add), unlocked only | panel-window.c:3957 | panel.view.ts windowCallbacks.menuAction | works | W "panel menu items..." |
| Panel Preferences... (preferences-system), unlocked only | panel-window.c:3968 | panel.view.ts windowCallbacks.menuAction | works | W "panel menu items..." |
| Lock Panel check item, unlocked only | panel-window.c:3982, 3889 | panel-window.ts:PanelWindow.menuToggleLocked | works | W "panel menu items..." |
| Log Out (system-log-out) | panel-window.c:3995 | panel.worker.ts panel-action 'logout' -> PanelApplication.logout | works | W "panel menu items..." (menu only) |
| Help (help-browser) | panel-window.c:4011, 3902 | panel.worker.ts panel-action 'window-help' -> host.showHelp | works | W "panel menu items..." (menu only) |
| About (help-about) | panel-window.c:4020 | panel.worker.ts panel-action 'about' -> host.showAbout | works | W "panel menu items..." (menu only) |
| Tic Tac Toe with Shift | panel-window.c:4028 | panel.view.ts windowCallbacks.menuAction | works | W "panel menu items..." |
| autohide frozen while the menu is up | panel-window.c:3936, 3917 | panel-window.ts:PanelWindow.menuPopup, menuDeactivate | works | W "panel menu items..." |

## Pointer, drag and drop

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
|---|---|---|---|---|
| drag to move with button 1, no modifiers, unlocked | panel-window.c:1380, 1263, 1442 | panel-window.ts:PanelWindow.buttonPressEvent, motionNotifyEvent, buttonReleaseEvent | works | W "drag moves the base point..." |
| snap to edges, corners and centers within 10 px | panel-window.c:2472, 2497 | panel-window.ts:PanelWindow.snapPositionCompute | works | W "drag moves the base point..." |
| move to the monitor under the pointer while dragging | panel-window.c:1314 | panel-window.ts:PanelWindow.motionNotifyEvent | works | not tested directly |
| position saved on release | panel-window.c:1458 | panel.view.ts windowCallbacks.propertyNotify | works | W "drag moves the base point..." |
| handles drawn when unlocked | panel-window.c:1107 | panel-window.ts:PanelWindow.draw, PanelWindowView.drawHandles | works (pixels over the background, not SOURCE onto the window) | W "unlocked panels reserve two handles..." |
| alt-f4 and close ignored | panel-window.c:1180 | panel-window.ts:PanelWindow.deleteEvent | works | W "delete-event is refused..." |

## Autohide, opacity, struts, background

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
|---|---|---|---|---|
| always: hide after 4 x 350 ms, popup after 225 ms | panel-window.c:3583 | panel-window.ts:PanelWindow.autohideQueue | works | A "always autohide hides...", "popup on the hidden window..." |
| hidden 3 px dock window, drag over it pops up | panel-window.c:3726, 3673 | PanelWindowView.createAutohideWindow | works | A "always autohide hides..." |
| slide out with the cubic ease-out | panel-window.c:3505 | panel-window.ts:PanelWindow.autohideEaseOut | works | A "always autohide hides..." |
| intelligently: hide when the active window overlaps | panel-window.c:3150 | panel-window.ts:PanelWindow.activeWindowGeometryChanged | works (no desktop window type from the platform) | A "freeze and thaw nest..." |
| autohide blocked by plugin popups and dialogs | panel-window.c:4365, 4384 | panel-window.ts:PanelWindow.freezeAutohide, thawAutohide | works | A "freeze and thaw nest..." |
| enter and leave opacity, leave after 350 ms | panel-window.c:3657 | panel-window.ts:PanelWindow.opacityEnterQueue | works | A "leave opacity is applied..." |
| struts reserve the work area | panel-window.c:2260 | PanelWindowView.setStruts -> DisplayHost.setStrut | works | W "struts follow the snapped edge..." |
| borders shaded from the theme background | panel-base-window.c:684 | panel-window.view.ts:shade, applyBackgroundCss | works | B "background styles..." |
| marching ants while selected in preferences | panel-base-window.c:437, 566 | panel-base-window.ts:PanelBaseWindow.setBaseProperty('active') | works (panel-active from panel-core.ts) | B "active selection shows all borders..." |
| orientation style classes horizontal, vertical, deskbar | panel-base-window.c:733 | panel-base-window.ts:PanelBaseWindow.orientationChanged | works | B "orientation classes..." |
| style class panel-N and panel-N-hidden | panel-window.c:1057, 3773 | panel-window.ts:PanelWindow.constructed, setAutohideBehavior | works | A "always autohide hides..." |
| size bump on scale change | panel-window.c:646 | panel-window.ts:PanelWindow.forceRedraw | works | W "scale factor changes bump the size..." |
| move a plugin (plugin menu Move) | panel-application.c:632, 686 | panel.view.ts:startPluginMove | works (pointer driven, no native drag) | not tested |
| drop Add New Items entries on a panel | panel-application.c:900 | PanelWindowView dragDestSet, panel.view.ts:dropOn | works (highlight only at the drop) | not tested |
| drop .desktop files to create a launcher | panel-application.c:1042 | none | missing (browser hides drag data until the drop) | none |
