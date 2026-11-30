# xfdesktop feature table

Every user-visible feature of the wasm xfdesktop (37729c47, Broadway build,
defines in TRANSLATION.md), listed from the reference source, with the
state of the JS port. This is item 1 of the functional bar in
.handoff/js-ports-default-on.md. Started 2026-11-28.

Status values: `match` (checked against wasm, evidence named), `gap`
(differs; what differs), `pending` (not yet checked), `n/a` (absent from
the wasm build too).

## Desktop window and backdrop

| Feature | Upstream | JS | Evidence |
| --- | --- | --- | --- |
| One desktop window per monitor, covering it, below other windows | xfce-desktop.c xfce_desktop_place_on_monitor, application.c create_desktop | pending | |
| Monitor add, remove and resize recreate or move desktops | application.c screen_monitor_added/removed, monitor_changed | pending | |
| Backdrop color styles: solid, horizontal, vertical gradient, transparent | backdrop-renderer.c create_solid, create_gradient | pending | |
| Backdrop image styles: none, centered, tiled, stretched, scaled, zoomed, spanning | backdrop-renderer.c loader_closed_cb | pending | |
| Per-workspace backdrops and single-workspace mode | xfce-desktop.c update_backdrop_workspace, backdrop-manager.c build_property_prefix | pending | |
| Backdrop cycling: timer periods, startup, chronological, random order, directory changes | backdrop-cycler.c | pending | |
| Next Background (menu, -N, action, shortcut) | application.c desktop_action_next_background | pending | |
| Backdrop reacts to xfconf changes without restart | backdrop-manager.c channel_property_changed | pending | |
| Video backdrops | ENABLE_VIDEO_BACKDROP | n/a | absent in wasm |

## Icons

| Feature | Upstream | JS | Evidence |
| --- | --- | --- | --- |
| Icon styles: none, window icons, file icons | application.c xfdesktop_application_set_icon_style | pending | |
| Special icons Home, File System, Trash, each switchable | file-icon-model.c add_special_file_icon, model-filter.c | pending | |
| Desktop directory contents, live updates on create, delete, rename | file-icon-model.c file_monitor_changed | pending | |
| Hidden and backup files shown or hidden | regular-file-icon.c is_file_hidden, show-hidden-files | pending | |
| .desktop launchers show Name and Icon; Hidden/NoDisplay rules | regular-file-icon.c xfdesktop_load_icon_from_desktop_file | pending | |
| Thumbnails | common/xfdesktop-thumbnailer.c | pending | wasm has no tumbler |
| Emblems: symlink, read-only, unreadable, user assigned | file-icon.c xfdesktop_file_icon_add_emblems | pending | |
| Tooltips with size, type, dates; tooltip size | regular/special peek_tooltip, icon-view.c show_tooltip | pending | |
| Icon size, font size, label colors, centered text | icon-view.c setters, cell renderer | pending | |
| Grid layout, gravity, placement of new icons | icon-view.c size_grid, next_pos | pending | |
| Saved positions per monitor in icons.screen0.yaml | icon-position-configs.c | pending | |
| Legacy position migration | icon-position-migration.c | pending | |
| Arrange Desktop Icons with confirmation and "Do not ask me again" | icon-view-manager.c sort_icons | pending | |
| Sort folders before files | file-icon-manager.c sort_icons | pending | |
| Show icons on primary monitor only | /desktop-icons/primary | pending | |
| Monitor layout chooser dialog for a new monitor with candidates | file-icon-manager.c begin_create_icon_view | pending | |
| Window icons: minimized windows, per workspace and monitor | window-icon-manager.c | gap | Translated manager wired; worker-level style 1 startup, minimized window activation and style 0 cleanup tested. Backend difference: the wasm build's Broadway Xfw has one dummy workspace holding every window, so wasm shows minimized windows of all workspaces; xfw-screen.ts follows the vibeOS WM's real workspaces and shows the active one's. Real-browser differential still pending. |

## Mouse and keyboard

| Feature | Upstream | JS | Evidence |
| --- | --- | --- | --- |
| Click select, Ctrl toggle, Shift range, rubber band | icon-view.c button_press, motion_notify | pending | |
| Double click or single click activation, underline on hover | icon-view.c button_release, single-click props | pending | |
| Right click: context menu; middle click: window list | application.c xfce_desktop_button_press_event | pending | |
| Shift+right click: desktop menu without icon items | application.c popup_secondary_root_menu | pending | |
| Scroll on desktop switches workspace | application.c scroll_cb | pending | X11 only path? check |
| Keyboard navigation: arrows, Home, End, typeahead | icon-view.c keyboard_navigate, move_cursor | pending | |
| Accelerators: every entry in common/xfdesktop-keyboard-shortcuts.c tables | keyboard-shortcuts.c | pending | |
| Custom accelerators from accels.scm, saved on change | keyboard-shortcuts.c load/save | pending | |
| Drag icons to move, between monitors | icon-view.c drag, icon-moved | pending | |
| Drag files onto folders, Trash, executables; Ctrl copy, Shift move, Alt or Ctrl+Shift link; drop ask menu | file-icon-manager.c drag_* | pending | |
| External drops: URI list, XDS, octet-stream, Netscape URL | file-icon-manager.c handle_*_drop_data | pending | |

## Menus

| Feature | Upstream | JS | Evidence |
| --- | --- | --- | --- |
| Root menu: Open in New Window, Create Launcher, URL Link, Folder, Document (templates, Empty File, "No templates installed"), Paste, Arrange Desktop Icons, Next Background (when cycling), Desktop Settings, Properties, Applications | file-icon-manager.c get_context_menu, menu.c | pending | |
| Icon menu: Open / Open All / Execute, Edit Launcher, Open With submenu or items, Open With Other Application, Set Default Application, Cut, Copy, Paste Into Folder, Move to Trash, Delete (show-delete-menu), Rename, Empty Trash, Properties | file-icon-manager.c get_context_menu | pending | |
| Applications menu (garcon), with icons switch | menu.c | pending | |
| Window list menu with workspace names, submenus, sticky once, urgent section, add and remove workspace | windowlist.c | pending | |
| Window icon menu: unminimize, close, root items | window-icon-manager.c | pending | |

## File operations (D-Bus out)

| Feature | Upstream | JS | Evidence |
| --- | --- | --- | --- |
| Open folders (org.xfce.FileManager DisplayFolder, fallback FileManager1 ShowFolders, then xfce-open) | file-utils.c open_folders | pending | |
| Launch files, execute, app chooser, default app | file-utils.c launch, execute, display_app_chooser_dialog | pending | |
| Rename (single, bulk rename via Thunar) | file-utils.c rename_file, bulk_rename | pending | |
| Trash, delete, empty trash, Trash state updates | file-utils.c trash_files, unlink_files, empty_trash | pending | |
| Copy, move, link transfers | file-utils.c transfer_files | pending | |
| Properties dialog | file-utils.c show_properties_dialog | pending | |
| Create folder, empty file, from template, with name dialog and validation | file-utils.c create_*, prompt_* | pending | |
| Create launcher and URL link via xfce-desktop-item-edit, placed at the click slot | file-utils.c create_desktop_file | pending | |
| Cut, copy, paste through the clipboard | clipboard-manager.c | pending | |
| Error dialogs with upstream titles and text | file-utils.c *_error | pending | |

## D-Bus in, CLI and session

| Feature | Upstream | JS | Evidence |
| --- | --- | --- | --- |
| Unique application org.xfce.xfdesktop on the session bus | application.c | pending | |
| Actions reload, next, quit, menu(b), arrange, debug(b) over org.gtk.Actions | application.c | pending | |
| CLI -V, -R, -N, -M, -W, -A, -e, -d, -Q, --help, exit codes and stdout | application.c handle_local_options, command_line | pending | |
| Session client: logout, replaced, die | application.c session_* | pending | |
| Reload re-reads settings and icons | application.c reload_idle_cb | pending | |

## xfconf (channel xfce4-desktop)

Every property below is read at start and on change; writes listed are
the ones xfdesktop itself makes.

| Property | Upstream | JS | Evidence |
| --- | --- | --- | --- |
| /desktop-icons/style, icon-size, font-size, use-custom-font-size, gravity, primary | icon-view.c, application.c | pending | |
| /desktop-icons/label-text-color, label-background-color and their use-custom-* switches | icon-view.c | pending | |
| /desktop-icons/show-tooltips, tooltip-size, single-click, single-click-underline-hover | icon-view.c | pending | |
| /desktop-icons/show-hidden-files, show-thumbnails, sort-folders-before-files, confirm-sorting (written by Arrange dialog) | file-icon-manager.c, icon-view-manager.c | pending | |
| /desktop-icons/show-emblems, show-symlink-emblem, show-readonly-emblem, show-unreadable-emblem, show-user-assigned-emblem | file-icon.c | pending | |
| /desktop-icons/file-icons/show-home, show-filesystem, show-trash, show-removable and the device/network variants | model-filter.c | pending | |
| /desktop-menu/show, show-icons, show-delete | menu.c, file-icon-manager.c | pending | |
| /windowlist-menu/show, show-icons, show-sticky-once, show-workspace-names, show-submenus, show-add-remove-workspaces, show-urgent-windows-section, show-all-workspaces | windowlist.c | pending | |
| /backdrop/single-workspace-mode, single-workspace-number | xfce-desktop.c | pending | |
| /backdrop/screen0/monitor<name>/workspace<n>/color-style, rgba1, rgba2, image-style, last-image (written by cycler), backdrop-cycle-enable, -period, -timer, -random-order | backdrop-*.c | pending | |
| Legacy backdrop settings migration on start | common/xfdesktop-common.c xfdesktop_migrate_backdrop_settings | pending | |

## Files

| Path | Upstream | JS | Evidence |
| --- | --- | --- | --- |
| ~/Desktop (XDG_DESKTOP_DIR), created when missing, error dialog when it cannot be | file-icon-model.c check_create_desktop_folder (+desktop-folder-error patch) | pending | |
| ~/Templates (XDG_TEMPLATES_DIR) read for Create Document | file-icon-manager.c fill_template_menu | pending | |
| ~/.config/xfce4/desktop/icons.screen0.yaml read and written | icon-position-configs.c | pending | |
| ~/.config/xfce4/desktop/accels.scm read, watched, written after 1000 ms | keyboard-shortcuts.c (+accel-map-save patch) | pending | |
| Legacy icons.screen*.rc read for migration | icon-position-migration.c | pending | |
