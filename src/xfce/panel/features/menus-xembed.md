# Menu plugins and XEmbed tray features

Upstream: xfce4-panel e801d6e2 plugins/applicationsmenu/applicationsmenu.c,
plugins/directorymenu/directorymenu.c, plugins/actions/actions.c,
plugins/systray/systray*.c, common/resources/applicationsmenu-dialog.glade,
directorymenu-dialog.glade, actions-dialog.glade, and the
xfce4-popup-*.sh scripts. Paths below are relative to src/xfce/panel.
Tests: applicationsmenu-plugin.test.mjs (AM), directorymenu.test.mjs (DM),
actions.test.mjs (AC).

## Applications Menu

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| xfconf show-generic-names (b, false) | applicationsmenu.c:148 | plugins/applicationsmenu/applicationsmenu.ts:ApplicationsMenuPlugin.setGarconMenu | works | AM garcon menu options |
| xfconf show-menu-icons (b, true) | applicationsmenu.c:155 | applicationsmenu.ts:ApplicationsMenuPlugin.setGarconMenu | works | AM garcon menu options |
| xfconf show-tooltips (b, false): item comment as tooltip | applicationsmenu.c:161 | applicationsmenu.ts:setGarconMenu, applicationsmenu.view.ts:populate | works | AM garcon menu options |
| xfconf show-button-title (b, true) | applicationsmenu.c:168 | applicationsmenu.ts:state, applicationsmenu.view.ts:ApplicationsMenuView | works | AM defaults |
| xfconf small (b, false): icon size without nrows, small child | applicationsmenu.c:175, 519 | applicationsmenu.ts:state, panel.view.ts applicationsmenu case | works | AM defaults |
| xfconf button-title (s, "Applications"), tooltip, empty title has none | applicationsmenu.c:182, 366 | applicationsmenu.ts:state | works | AM defaults |
| xfconf button-icon (s, org.xfce.panel.applicationsmenu), absolute file path allowed | applicationsmenu.c:189, 526 | applicationsmenu.ts:imageFromSource | works | AM defaults |
| xfconf custom-menu (b, false), custom-menu-file (s) | applicationsmenu.c:196, 797 | applicationsmenu.ts:setGarconMenu | works | AM garcon menu options |
| xfconf menu-editor (s, menulibre) | applicationsmenu.c:210, 454 | applicationsmenu.ts:construct | works | AM defaults |
| deskbar label beside the icon when it fits | applicationsmenu.c:530 | applicationsmenu.view.ts:applicationsMenuOrientation | works | none (view) |
| vertical panel rotates the label 270 degrees | applicationsmenu.c:552 | applicationsmenu.view.ts:ApplicationsMenuView | works | none (view) |
| left press (no Ctrl) pops the menu at the button, blocks autohide | applicationsmenu.c:824 | applicationsmenu.view.ts:popup | works | none (view) |
| launch an application from the menu | garcon-gtk activate | applicationsmenu.ts:activate | works | AM garcon menu options |
| menu reloads on icon theme and menu file change | applicationsmenu.c:259 | panel.worker.ts:start icons.subscribe, garcon.subscribe | works | none |
| remote event popup (bool true: at pointer, no autohide block) | applicationsmenu.c:721 | applicationsmenu.ts:applicationsMenuRemoteEvent, panel.worker.ts:remoteEvent, applicationsmenu.view.ts:remotePopup | works | AM remote event |
| xfce4-popup-applicationsmenu [-p] (D-Bus PluginEvent, else xfdesktop --menu) | xfce4-popup-applicationsmenu.sh | wasm program wasm/xfce/xfce-panel-wasm/xfce4-popup-applicationsmenu.c calls port-service.ts PluginEvent | works | none (wasm program) |
| Super key and Alt+F1 popup | xfce4-settings shortcuts | src/dom/desktop.ts runs xfce4-popup-applicationsmenu | works | outside the panel |
| dialog: check buttons, title entry, menu file radios, custom-box sensitivity | applicationsmenu.c:648-713 | plugin-properties.view.ts applicationsmenu branch | works | none (view) |
| dialog: Edit Menu button, hidden unless menu-editor is in PATH (wasm: hidden, no menulibre) | applicationsmenu.c:676 | plugin-properties.view.ts:setMenuEditor, applicationsmenu.ts:configureEdit | works | AM Edit Menu |
| dialog: icon chooser (XfceIconChooserDialog) | applicationsmenu.c:577 | plugin-properties.view.ts:PluginPropertiesView.iconButton, icon-chooser.view.ts:panelIconChooserRun | works | vgtk iconChooser.test.cjs; wave2-choosers.test.mjs (worker half) |

## Directory Menu

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| xfconf base-directory (s, home), file URI or path | directorymenu.c:137, 314 | plugins/directorymenu/directorymenu.ts:setProperty, commandlineArgPath | works | DM properties |
| xfconf icon-name (s, folder) | directorymenu.c:144 | directorymenu.ts:snapshot | works | DM properties |
| xfconf open-folder, open-in-terminal, new-folder, new-document (b, true) | directorymenu.c:151-172 | directorymenu.ts:menuLoad | works | DM menu load |
| xfconf sort-mode (u, 0 name, 1 date), sort-reversed (b, false) | directorymenu.c:179, 188 | directorymenu.ts:sortDirectoryEntries | works | DM sort modes |
| xfconf file-pattern (s, ""; ';' separated GPatternSpec, none hides files) | directorymenu.c:195 | directorymenu.ts:patternMatches, menuLoad | works | DM menu load |
| xfconf hidden-files (b, false), dot files and .hidden lists | directorymenu.c:202, 1189 | directorymenu.ts:menuLoad, hiddenNames | works | DM menu load |
| button tooltip is the base directory | directorymenu.c:324 | directorymenu.ts:snapshot | works | DM properties |
| Open Folder (FileManager helper with path) | directorymenu.c:921 | directorymenu.ts:menuOpen | works | DM activation |
| Open in Terminal (TerminalEmulator helper, cwd only) | directorymenu.c:909 | directorymenu.ts:menuOpen | works | DM activation |
| preferred application fallback (xfce4-mime-helper, helpers.rc, xdg-mime) | libxfce4ui xfce-execute.c:201 | directorymenu.ts:executePreferredApplication, fallbackApplication | works | DM fallback |
| Create Folder... and Create Text Document... dialog (Create, Create & Open default) | directorymenu.c:954 | directorymenu.view.ts:DirectoryCreateView, directorymenu.ts:create | works | DM create |
| lazy nested submenus, unloaded on hide | directorymenu.c:1286 | directorymenu.view.ts:updateMenu | works | DM menu load |
| .desktop files shown by Name, Icon, Comment; Hidden skipped; launched as apps | directorymenu.c:1250, 724 | directorymenu.ts:desktopAppInfo, menuLaunchDesktopFile | works | DM menu load, DM activation |
| other files launched through the default handler | directorymenu.c:756 | directorymenu.ts:menuLaunch | works | DM activation |
| error dialogs for failed launches and creation | directorymenu.c:745, 809, 894, 1036 | panel.view.ts plugin-error | works | DM create, DM fallback |
| remote event popup (bool true: at pointer) | directorymenu.c:598 | directorymenu.ts:directoryMenuRemoteEvent, directorymenu.view.ts:remotePopup | works | DM sort modes |
| xfce4-popup-directorymenu [-p] | xfce4-popup-directorymenu.sh | none: the wasm build installs no such program (build-xfce-panel-wasm.sh builds only the applicationsmenu and whiskermenu popups) | excluded | none |
| dialog: base directory chooser, checks, sort combo, pattern entry | directorymenu.c:513 | plugin-properties.view.ts directorymenu branch | works | none (view) |
| dialog: icon chooser | directorymenu.c:477 | plugin-properties.view.ts:PluginPropertiesView.iconButton, icon-chooser.view.ts:panelIconChooserRun | works | vgtk iconChooser.test.cjs; wave2-choosers.test.mjs (worker half) |

## Action Buttons

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| xfconf items (array of +/- names, default +lock-screen +switch-user +separator +suspend -hibernate -hybrid-sleep -separator +shutdown -restart +separator +logout) | actions.c:263, 1436 | plugins/actions/actions-entries.ts:actionsPluginDefaultArray, actions.ts:pack | works | AC default items |
| xfconf appearance (u, 1: 0 buttons, 1 session menu) | actions.c:270 | actions.ts:setProperty, actions.view.ts:ActionsView | works | AC button title types |
| xfconf button-title (u, 0 full name, 1 username, 2 user id, 3 custom) | actions.c:279, 1359 | actions.ts:title | works | AC button title types |
| xfconf custom-title (s, "Session Menu") | actions.c:288 | actions.ts:title | works | AC button title types |
| xfconf ask-confirmation (b, true) | actions.c:295, 1104 | actions.ts:actionActivate | works | AC confirmation |
| buttons in a deskbar grid of nrows, separators span a row | actions.c:1299 | actions.view.ts:ActionsView | works | none (view) |
| session menu button with mnemonic items, popup blocks autohide | actions.c:1486 | actions.view.ts:ActionsView | works | none (view) |
| insensitive items for disallowed actions (CanShutdown, CanRestart, CanSuspend, CanHibernate, CanHybridSleep on org.xfce.Session.Manager; xflock4 in PATH) | actions.c:1009 | actions.ts:actionsAllowed | works | AC default items |
| fallback without a session manager (loginctl, dm-tool, gdmflexiserver, shutdown, systemctl) | actions.c:1046, 959 | actions.ts:actionsAllowed, dbusXfsm | works | AC fallback |
| repack when org.xfce.SessionManager appears or vanishes | actions.c:304, 334 | actions.ts:construct | works | AC session manager watch |
| Log Out (Logout bb false,save), Log Out... (true,save), Restart b, Shut Down b, Suspend, Hibernate, Hybrid Sleep, Switch User | actions.c:1110 | actions.ts:actionActivate, dbusXfsm | works | AC each action |
| Lock Screen runs xflock4 | actions.c:1152 | actions.ts:actionActivate | works | AC each action |
| confirmation dialog, 30 s countdown, unattended accept does not save the session | actions.c:817, 844 | actions.ts:confirm, actions.view.ts:ActionConfirmationView | works | AC confirmation |
| "Failed to run action" error dialog | actions.c:1163 | actions.ts:actionActivate, panel.view.ts plugin-error | works | AC failures |
| dialog: appearance combo, title revealer, title combo, custom title sensitivity, confirmation check | actions.c:692-718 | plugin-properties.view.ts actions branch | works | none (view) |
| dialog: items list with Visible toggles | actions.c:720-788 | actions.view.ts:ActionsItemsView, actions-entries.ts:actionsConfigureRows | works | AC configure store |
| dialog: reorder items by dragging rows | actions-dialog.glade:296, actions.c:791 | actions.view.ts:ActionsItemsView (GtkTreeView reorderable) | works | vgtk treeViewReorder "a list store row move is row-inserted and row-changed..." (the dialog view is not unit tested) |

## XEmbed system tray

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| _NET_SYSTEM_TRAY_Sn selection manager, XEmbed sockets, legacy icon box | systray-manager.c, systray-socket.c, systray-box.c, systray.c | none: compiled only with enable_x11 (plugins/systray/meson.build:22), the wasm build passes -Dx11=disabled (build-xfce-panel-wasm.sh:184), and sn-plugin.c:345 creates the box only under ENABLE_X11 and WINDOWING_IS_X11 | excluded | none |
