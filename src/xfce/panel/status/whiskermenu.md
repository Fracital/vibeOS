# whiskermenu status

xfce4-whiskermenu-plugin 2.10.1 as the wasm xfce4-panel links it
(build-xfce-panel-wasm.sh: no source patches, only
-Dxfce_panel_module_construct=whiskermenu_xfce_panel_module_construct, libxfce4ui
4.21.9, no HAVE_ACCOUNTS_SERVICE, no HAVE_GTK_LAYER_SHELL). Paths below are under
src/xfce/panel/plugins/whiskermenu/. Settings live in xfconf below
/plugins/plugin-N; the rc file is read for defaults and migration, as upstream.

## panel-plugin/plugin.cpp

- [x] `whiskermenu_construct` -> panel.worker.ts:PanelWorker.load (whiskermenu branch), whiskermenu.ts:WhiskerMenuPlugin.init; xfce_textdomain is a no-op (no translations)
- [x] `Plugin::Plugin` -> whiskermenu.ts:WhiskerMenuPlugin.init (settings, defaults.rc, rc lookup, migration, icon switch) and whiskermenu.view.ts:WhiskerMenuController.constructor/createButton (button, signals, window); menu items in panel.view.ts (about, Edit Applications)
- [x] `Plugin::~Plugin` -> whiskermenu.ts:WhiskerMenuPlugin.dispose, whiskermenu.view.ts:WhiskerMenuController.destroy
- [x] `Plugin::get_button_style` -> whiskermenu.ts:WhiskerMenuPlugin.getButtonStyle
- [x] `Plugin::get_button_title_default` -> settings.ts:Settings.buttonTitleDefault (sent as WhiskerState.buttonTitleDefault)
- [x] `Plugin::get_menu_position` -> whiskermenu.view.ts:WhiskerMenuController.menuPosition (xfce_panel_plugin_position_widget from the panel anchors)
- [x] `Plugin::menu_hidden` -> whiskermenu.view.ts:WhiskerMenuController (windowHost.menuHidden)
- [x] `Plugin::reload_button` -> whiskermenu.ts:WhiskerMenuPlugin.reloadButton, whiskermenu.view.ts:WhiskerMenuController.reloadButton
- [x] `Plugin::reload_menu` -> whiskermenu.ts:WhiskerMenuPlugin.reloadMenu ('reload' message), window.view.ts:WhiskerWindow.receive
- [x] `Plugin::set_button_style` -> whiskermenu.ts:WhiskerMenuPlugin.setButtonStyle, whiskermenu.view.ts:WhiskerMenuController.reloadButton
- [x] `Plugin::set_button_title` -> whiskermenu.ts:WhiskerMenuPlugin.setButtonTitle
- [x] `Plugin::set_button_icon_name` -> whiskermenu.ts:WhiskerMenuPlugin.setButtonIconName
- [x] `Plugin::set_loaded` -> whiskermenu.view.ts:WhiskerMenuController.setLoaded
- [x] `Plugin::configure` -> whiskermenu.view.ts:WhiskerMenuController.configure (destroy saves search actions via 'search-actions-save')
- [x] `Plugin::icon_changed` -> whiskermenu.ts:WhiskerMenuPlugin.iconChanged (themed or file icon URL at the size_changed pixel size)
- [x] `Plugin::mode_changed` -> whiskermenu.view.ts:WhiskerMenuController.reloadButton (label angle 270 when vertical)
- [x] `Plugin::remote_event` -> whiskermenu.ts:WhiskerMenuPlugin.remoteEvent (name and G_VALUE_HOLDS_INT), whiskermenu.view.ts:WhiskerMenuController.remoteEvent (hide time, toggle), window-model.ts:remoteEventIgnored
- [x] `Plugin::show_about` -> whiskermenu.view.ts:WhiskerMenuController.showAbout (gtk_show_about_dialog (nullptr) as vgtk-panel/xfce-panel-convenience.view.ts:gtkShowAboutDialog with the panel process's one dialog; the logo is an icon name only, no worker lookup)
- [x] `Plugin::size_changed` -> window-model.ts:buttonLayout, whiskermenu.view.ts:WhiskerMenuController.reloadButton
- [x] `Plugin::update_size` -> whiskermenu.view.ts:WhiskerMenuController.reloadButton
- [x] `Plugin::show_menu` -> whiskermenu.view.ts:WhiskerMenuController.showMenu; the opacity window rebuild is not needed, the page composites the background alpha

## panel-plugin/window.cpp

- [x] `Window::Window` -> window.view.ts:WhiskerWindow.constructor (popup root on DisplayHost.mountPopup instead of a menu-hint toplevel)
- [x] `Window::~Window` -> window.view.ts:WhiskerWindow.destroy
- [x] `Window::get_active_page` -> window.view.ts:WhiskerWindow.getActivePage
- [x] `Window::hide` -> window.view.ts:WhiskerWindow.hide ('save' of the modified lists, worker whiskermenu.ts event 'save')
- [x] `Window::show` -> window.view.ts:WhiskerWindow.show; the half-second wait for an auto-hidden panel is EXCLUDED (X11 position -9999 only)
- [x] `Window::resize` -> window.view.ts:WhiskerWindow.resize
- [x] `Window::resize_start` -> window.view.ts:WhiskerWindow.resizeStart
- [x] `Window::resize_end` -> window.view.ts:WhiskerWindow.resizeEnd
- [x] `Window::set_child_has_focus` -> window.view.ts:WhiskerWindow.setChildHasFocus
- [x] `Window::set_categories` -> window.view.ts:WhiskerWindow.setCategories
- [x] `Window::set_items` -> window.view.ts:WhiskerWindow.setItems
- [x] `Window::set_loaded` -> window.view.ts:WhiskerWindow.setLoaded
- [x] `Window::unset_items` -> window.view.ts:WhiskerWindow.unsetItems
- [x] `Window::get_active_category_button` -> window.view.ts:WhiskerWindow.getActiveCategoryButton
- [x] `Window::on_key_press_event` -> window.view.ts:WhiskerWindow.onKeyPressEvent (capture phase; a key for the new focus widget is redispatched to it)
- [x] `Window::on_key_press_event_after` -> window.view.ts:WhiskerWindow.onKeyPressEventAfter
- [x] `Window::on_map_event` -> window.view.ts:WhiskerWindow.show (the popup root is above all windows)
- [-] `Window::on_state_flags_changed` EXCLUDED: gtk_window_present on a GDK state change of the X11/Broadway toplevel; the popup root has no window state
- [x] `Window::on_screen_changed` -> window.view.ts:WhiskerWindow.applyOpacity (alpha only below 100)
- [x] `Window::on_draw_event` -> window.view.ts:WhiskerWindow.applyOpacity (background color with the menu opacity alpha)
- [x] `Window::check_scrollbar_needed` -> window.view.ts:WhiskerWindow.checkScrollbarNeeded
- [x] `Window::favorites_toggled` -> window.view.ts:WhiskerWindow.favoritesToggled
- [x] `Window::recent_toggled` -> window.view.ts:WhiskerWindow.recentToggled
- [x] `Window::category_toggled` -> window.view.ts:WhiskerWindow.categoryToggled
- [x] `Window::center_window` -> window-model.ts:centerWindow
- [x] `Window::move_window` -> window-model.ts:moveWindow, window.view.ts:WhiskerWindow.moveWindow; gtk_layer_set_margin EXCLUDED (no HAVE_GTK_LAYER_SHELL)
- [x] `Window::set_size` -> window-model.ts:setSize, window.view.ts:WhiskerWindow.setSize
- [x] `Window::reset_default_button` -> page.ts:defaultButtonOrder, window.view.ts:WhiskerWindow.resetDefaultButton
- [x] `Window::show_favorites` -> window.view.ts:WhiskerWindow.showFavorites
- [x] `Window::show_default_page` -> window.view.ts:WhiskerWindow.showDefaultPage
- [x] `Window::search` -> window.view.ts:WhiskerWindow.search
- [x] `Window::update_layout` -> window-model.ts:updateLayout, window.view.ts:WhiskerWindow.updateLayout (the GtkSizeGroup is a min-width on the commands box)

## panel-plugin/settings.cpp

- [x] `Settings::Settings` -> settings.ts:Settings.constructor (libxfce4ui 4.21 xfce-open search actions)
- [x] `Settings::~Settings` -> whiskermenu.ts:WhiskerMenuPlugin.dispose (no xfconf_shutdown: the channel is the panel's)
- [x] `Settings::load(file, is_default)` -> settings.ts:Settings.loadRc, whisker-util.ts:XfceRc
- [x] `Settings::load(base)` -> settings.ts:Settings.loadBase, Settings.update (the property-changed handler)
- [x] `Settings::prevent_invalid` -> settings.ts:Settings.preventInvalid
- [x] `Settings::property_changed` -> settings.ts:Settings.propertyChanged
- [x] `Boolean::Boolean` -> settings-values.ts:BooleanSetting.constructor
- [x] `Boolean::load(rc)` -> settings-values.ts:BooleanSetting.loadRc
- [x] `Boolean::load(property)` -> settings-values.ts:BooleanSetting.load
- [x] `Boolean::set` -> settings-values.ts:BooleanSetting.set
- [x] `Integer::Integer` -> settings-values.ts:IntegerSetting.constructor
- [x] `Integer::load(rc)` -> settings-values.ts:IntegerSetting.loadRc
- [x] `Integer::load(property)` -> settings-values.ts:IntegerSetting.load
- [x] `Integer::set` -> settings-values.ts:IntegerSetting.set
- [x] `String::String` -> settings-values.ts:StringSetting.constructor
- [x] `String::load(rc)` -> settings-values.ts:StringSetting.loadRc
- [x] `String::load(property)` -> settings-values.ts:StringSetting.load
- [x] `String::set` -> settings-values.ts:StringSetting.set
- [x] `StringList::StringList` -> settings-values.ts:StringList.constructor
- [x] `StringList::clear` -> settings-values.ts:StringList.clear
- [x] `StringList::erase` -> settings-values.ts:StringList.erase
- [x] `StringList::insert` -> settings-values.ts:StringList.insert
- [x] `StringList::push_back` -> settings-values.ts:StringList.pushBack
- [x] `StringList::resize` -> settings-values.ts:StringList.resize
- [x] `StringList::set(pos)` -> settings-values.ts:StringList.setAt
- [x] `StringList::load(rc)` -> settings-values.ts:StringList.loadRc
- [x] `StringList::load(property)` -> settings-values.ts:StringList.load (m_saved echo kept: settings.ts:Settings.update delivers an own array write once)
- [x] `StringList::save` -> settings-values.ts:StringList.save
- [x] `StringList::set(data)` -> settings-values.ts:StringList.set (exo id renames, duplicates dropped)
- [x] `SearchActionList::SearchActionList` -> settings.ts:SearchActionList.constructor
- [x] `SearchActionList::~SearchActionList` -> settings.ts:SearchActionList (garbage collected, nothing to free)
- [x] `SearchActionList::erase` -> settings.ts:SearchActionList.erase
- [x] `SearchActionList::push_back` -> settings.ts:SearchActionList.pushBack
- [x] `SearchActionList::load(rc)` -> settings.ts:SearchActionList.loadRc
- [x] `SearchActionList::load()` -> settings.ts:SearchActionList.loadChannel
- [x] `SearchActionList::load(property)` -> settings.ts:SearchActionList.load
- [x] `SearchActionList::save` -> settings.ts:SearchActionList.save
- [x] `SearchActionList::clone` -> settings.ts:SearchActionList.clone

## panel-plugin/settings-dialog.cpp

- [x] `make_aligned_frame` -> settings-dialog.view.ts:makeAlignedFrame
- [x] `SettingsDialog::SettingsDialog` -> settings-dialog.view.ts:SettingsDialog.constructor (5 tabs: General, Appearance, Behavior, Commands, Search Actions)
- [x] `SettingsDialog::~SettingsDialog` -> settings-dialog.view.ts:SettingsDialog (widgets destroyed with the dialog)
- [x] `SettingsDialog::choose_icon` -> settings-dialog.view.ts:SettingsDialog.chooseIcon (xfce_icon_chooser_dialog_new "Select an Icon" through icon-chooser.view.ts:panelIconChooserRun; on ACCEPT the image icon name and Plugin::set_button_icon_name)
- [x] `SettingsDialog::get_selected_action` -> settings-dialog.view.ts:SettingsDialog.selectedAction
- [x] `SettingsDialog::add_action` -> settings-dialog.view.ts:SettingsDialog.addAction
- [x] `SettingsDialog::remove_action` -> settings-dialog.view.ts:SettingsDialog.removeAction (xfce_dialog_confirm as a GtkMessageDialog)
- [x] `SettingsDialog::response` -> settings-dialog.view.ts:SettingsDialog.onResponse, help in whiskermenu.ts event 'help'
- [x] `SettingsDialog::init_general_tab` -> settings-dialog.view.ts:SettingsDialog.initGeneralTab (opacity always sensitive: the page composites)
- [x] `SettingsDialog::init_appearance_tab` -> settings-dialog.view.ts:SettingsDialog.initAppearanceTab
- [x] `SettingsDialog::init_behavior_tab` -> settings-dialog.view.ts:SettingsDialog.initBehaviorTab
- [x] `SettingsDialog::init_commands_tab` -> settings-dialog.view.ts:SettingsDialog.initCommandsTab
- [x] `SettingsDialog::init_search_actions_tab` -> settings-dialog.view.ts:SettingsDialog.initSearchActionsTab

## panel-plugin/command-edit.cpp

- [ ] `CommandEdit::CommandEdit` open: toggle and entry translated (settings-dialog.view.ts:CommandEdit); the browse button needs the panel's guest file chooser routed to this plugin, so it stays insensitive

## panel-plugin/command.cpp

- [x] `Command::Command` -> command.ts:Command.constructor, Command.resolveIcon (gtk_icon_theme_has_icon), WhiskerMenuPlugin.init runs check
- [x] `Command::~Command` -> command.ts:Command (nothing to free)
- [x] `Command::get_button` -> window.view.ts:CommandButton
- [x] `Command::get_menuitem` -> whiskermenu.view.ts:WhiskerMenuController.menuEditorItem, panel.view.ts plugin menu
- [x] `Command::set` -> command.ts:Command.set
- [x] `Command::set_shown` -> command.ts:Command.setShown
- [x] `Command::check` -> command.ts:Command.check, window.view.ts:CommandButton.update
- [x] `Command::activate` -> window.view.ts:activateCommand, command.ts:Command.spawn
- [x] `Command::load(rc)` -> command.ts:Command.loadRc
- [x] `Command::load(property)` -> command.ts:Command.load
- [x] `Command::confirm` -> window.view.ts:confirmCommand
- [x] `Command::confirm_countdown` -> window.view.ts:confirmCommand (countdown)

## panel-plugin/applications-page.cpp

- [x] `ApplicationsPage::ApplicationsPage` -> page.ts:ApplicationsPageView.constructor, applications-page.ts:ApplicationsModel.constructor (garcon_set_environment_xdg is the platform garcon's)
- [x] `ApplicationsPage::~ApplicationsPage` -> page.ts:ApplicationsPageView.destroy
- [x] `ApplicationsPage::create_launcher_model` -> page.ts:ApplicationsPageView.createLauncherModel
- [x] `ApplicationsPage::find` -> applications-page.ts:ApplicationsModel.find, page.ts:ApplicationsPageView.find
- [x] `ApplicationsPage::find_all` -> applications-page.ts:ApplicationsModel.findAll, page.ts:ApplicationsPageView.findAll
- [x] `ApplicationsPage::show_category` -> page.ts:ApplicationsPageView.showCategory
- [x] `ApplicationsPage::invalidate` -> applications-page.ts:ApplicationsModel.invalidate, page.ts:ApplicationsPageView.invalidate
- [x] `ApplicationsPage::load` -> applications-page.ts:ApplicationsModel.load, page.ts:ApplicationsPageView.load
- [x] `ApplicationsPage::reload_category_icon_size` -> page.ts:ApplicationsPageView.reloadCategoryIconSize
- [x] `ApplicationsPage::clear` -> applications-page.ts:ApplicationsModel.clear, page.ts:ApplicationsPageView.clear
- [x] `ApplicationsPage::load_garcon_menu` -> applications-page.ts:ApplicationsModel.loadGarconMenu (TryExec through PATH; reload-required is garcon.subscribe)
- [x] `ApplicationsPage::load_contents` -> applications-page.ts:ApplicationsModel.loadContents, whiskermenu.ts:WhiskerMenuPlugin.loadContents, page.ts:ApplicationsPageView.loadContents
- [x] `ApplicationsPage::load_menu` -> applications-page.ts:ApplicationsModel.loadMenu

## panel-plugin/favorites-page.cpp

- [x] `FavoritesPage::FavoritesPage` -> page.ts:FavoritesPage.constructor
- [x] `FavoritesPage::~FavoritesPage` -> page.ts:FavoritesPage.destroy
- [x] `FavoritesPage::contains` -> page.ts:FavoritesPage.contains
- [x] `FavoritesPage::add` -> page.ts:FavoritesPage.add
- [x] `FavoritesPage::remove` -> page.ts:FavoritesPage.remove
- [x] `FavoritesPage::set_menu_items` -> page.ts:FavoritesPage.setMenuItems
- [x] `FavoritesPage::unset_menu_items` -> page.ts:FavoritesPage.unsetMenuItems
- [x] `FavoritesPage::extend_context_menu` -> page.ts:FavoritesPage.extendContextMenu
- [x] `FavoritesPage::remember_launcher` -> page.ts:FavoritesPage.rememberLauncher
- [x] `FavoritesPage::on_row_changed` -> page.ts:FavoritesPage.onRowChanged
- [x] `FavoritesPage::on_row_inserted` -> page.ts:FavoritesPage.onRowInserted
- [x] `FavoritesPage::on_row_deleted` -> page.ts:FavoritesPage.onRowDeleted
- [x] `FavoritesPage::sort` -> page.ts:FavoritesPage.sort (find_all order is Element::less_than)
- [x] `FavoritesPage::sort_ascending` -> page.ts:FavoritesPage.sortAscending
- [x] `FavoritesPage::sort_descending` -> page.ts:FavoritesPage.sortDescending
- [x] `FavoritesPage::view_created` -> page.ts:FavoritesPage.viewCreated

## panel-plugin/recent-page.cpp

- [x] `RecentPage::RecentPage` -> page.ts:RecentPage.constructor
- [x] `RecentPage::~RecentPage` -> page.ts:RecentPage.destroy
- [x] `RecentPage::add` -> page.ts:RecentPage.add
- [x] `RecentPage::enforce_item_count` -> page.ts:RecentPage.enforceItemCount
- [x] `RecentPage::set_menu_items` -> page.ts:RecentPage.setMenuItems
- [x] `RecentPage::unset_menu_items` -> page.ts:RecentPage.unsetMenuItems
- [x] `RecentPage::extend_context_menu` -> page.ts:RecentPage.extendContextMenu

## panel-plugin/search-page.cpp

- [x] `SearchPage::SearchPage` -> page.ts:SearchPageView.constructor, window.view.ts:WhiskerWindow.constructor (activate; stop-search is the window's Escape)
- [x] `SearchPage::~SearchPage` -> page.ts:SearchPageView.destroy
- [x] `SearchPage::set_filter` -> search-page.ts:SearchModel.setFilter, whiskermenu.ts:WhiskerMenuPlugin.searchFilter, page.ts:SearchPageView.setFilter/results
- [x] `SearchPage::set_menu_items` -> search-page.ts:SearchModel.setMenuItems, page.ts:SearchPageView.setMenuItems
- [x] `SearchPage::unset_menu_items` -> search-page.ts:SearchModel.unsetMenuItems, page.ts:SearchPageView.unsetMenuItems
- [x] `SearchPage::move_launcher` -> search-page.ts:SearchModel.moveLauncher
- [x] `SearchPage::update_search_order` -> search-page.ts:SearchModel.updateSearchOrder
- [x] `SearchPage::view_created` -> page.ts:SearchPageView.viewCreated
- [x] `SearchPage::Match` (search-page.h) -> search-page.ts:Match

## panel-plugin/search-action.cpp

- [x] `SearchAction::SearchAction()` -> search-action.ts:SearchAction.constructor (defaults)
- [x] `SearchAction::SearchAction(name, pattern, command, is_regex)` -> search-action.ts:SearchAction.constructor
- [x] `SearchAction::~SearchAction` -> search-action.ts:SearchAction (nothing to free)
- [x] `SearchAction::search` -> search-action.ts:SearchAction.search
- [x] `SearchAction::match_prefix` -> search-action.ts:SearchAction.matchPrefix
- [x] `SearchAction::match_regex` -> search-action.ts:SearchAction.matchRegex, expandReferences (GRegex as a JS RegExp)
- [x] `SearchAction::run` -> search-action.ts:SearchAction.run
- [x] `SearchAction::set_name` -> search-action.ts:SearchAction.setName
- [x] `SearchAction::set_pattern` -> search-action.ts:SearchAction.setPattern
- [x] `SearchAction::set_command` -> search-action.ts:SearchAction.setCommand
- [x] `SearchAction::set_is_regex` -> search-action.ts:SearchAction.setIsRegex
- [x] `SearchAction::operator==` -> search-action.ts:SearchAction.equals
- [x] `SearchAction::update_text` -> search-action.ts:SearchAction.updateText

## panel-plugin/run-action.cpp

- [x] `RunAction::RunAction` -> run-action.ts:RunAction.constructor
- [x] `RunAction::run` -> run-action.ts:RunAction.run
- [x] `RunAction::search` -> run-action.ts:RunAction.prepare (PATH lookup) and RunAction.search

## panel-plugin/category.cpp

- [x] `Category::Category` -> category.ts:Category.constructor (directory comments are not in the platform MenuTree, so the tooltip is empty)
- [x] `Category::~Category` -> page.ts:CategoryView.destroy
- [x] `Category::get_button` -> page.ts:CategoryView.getButton
- [x] `Category::get_model` -> category.ts:Category.getModel, page.ts:CategoryView.getModel
- [x] `Category::append_separator` -> category.ts:Category.appendSeparator
- [x] `Category::set_button` -> page.ts:CategoryView.setButton
- [x] `Category::sort` -> category.ts:Category.sort
- [x] `Category::insert_items(GtkTreeStore)` -> category.ts:Category.insertTreeItems
- [x] `Category::insert_items(GtkListStore)` -> category.ts:Category.insertListItems
- [x] `Category::unset_model` -> category.ts:Category.unsetModel
- [x] `Category::append_category` (category.h) -> category.ts:Category.appendCategory
- [x] `Category::append_item` (category.h) -> category.ts:Category.appendItem
- [x] `Category::append_items` (category.h) -> category.ts:Category.appendItems

## panel-plugin/category-button.cpp

- [x] `hover_timeout` -> launcher-view.view.ts:CategoryButton.constructor (150 ms timer while hovered)
- [x] `CategoryButton::CategoryButton` -> launcher-view.view.ts:CategoryButton.constructor (radio semantics in toggle/setActive)
- [x] `CategoryButton::~CategoryButton` -> launcher-view.view.ts:CategoryButton.destroy
- [x] `CategoryButton::join_group` (category-button.h) -> launcher-view.view.ts:CategoryButton.joinGroup
- [x] `CategoryButton::reload_icon_size` -> launcher-view.view.ts:CategoryButton.reloadIconSize

## panel-plugin/launcher.cpp

- [x] `normalize` -> query.ts:normalize
- [x] `Launcher::Launcher` -> launcher.ts:Launcher.constructor, query.ts:launcherSearchFields
- [x] `Launcher::~Launcher` -> launcher.ts:Launcher (nothing to free)
- [x] `Launcher::has_auto_start` -> launcher.ts:Launcher.hasAutoStart, whisker-util.ts:rcConfigOpen
- [x] `Launcher::hide` -> launcher.ts:Launcher.hide (confirm through the view)
- [x] `Launcher::run` -> launcher.ts:Launcher.run (xfce_expand_desktop_entry_field_codes via launcher-exec.ts)
- [x] `Launcher::run(action)` -> launcher.ts:Launcher.runAction
- [x] `Launcher::search` -> launcher.ts:Launcher.search, query.ts:searchLauncherFields
- [x] `Launcher::set_auto_start` -> launcher.ts:Launcher.setAutoStart
- [x] `DesktopAction` (launcher.h) -> launcher.ts:DesktopAction

## panel-plugin/element.cpp

- [x] `Element::set_icon` -> element.ts:elementIcon, Element.setIcon
- [x] `Element::spawn` -> element.ts:Element.spawn
- [x] `Element::less_than` (element.h) -> element.ts:Element.lessThan/compare (musl strxfrm: code point order of NFKC)
- [x] `Element::set_text` (element.h) -> element.ts:Element.setText
- [x] `Element::set_tooltip` (element.h) -> element.ts:Element.setTooltip

## panel-plugin/query.cpp

- [x] `is_start_word` -> query.ts:boundary
- [x] `Query::Query` -> query.ts:Query.constructor
- [x] `Query::match` -> query.ts:Query.match
- [x] `Query::match_as_characters` -> query.ts:Query.matchAsCharacters
- [x] `Query::clear` -> query.ts:Query.clear
- [x] `Query::set` -> query.ts:Query.set

## panel-plugin/page.cpp

- [x] `Page::Page` -> page.ts:Page.constructor
- [x] `Page::~Page` -> page.ts:Page.destroy
- [x] `Page::reset_selection` -> page.ts:Page.resetSelection
- [x] `Page::select_first` -> page.ts:Page.selectFirst
- [x] `Page::update_view` -> page.ts:Page.updateView
- [x] `Page::set_reorderable` -> page.ts:Page.setReorderable, launcher-view.view.ts (HTML drag: text/uri-list and a private row type)
- [x] `Page::create_view` -> page.ts:Page.createView
- [x] `Page::remember_launcher` -> page.ts:Page.rememberLauncher
- [x] `Page::launcher_activated` -> page.ts:Page.launcherActivated
- [x] `Page::launcher_action_activated` -> page.ts:Page.launcherActionActivated
- [x] `Page::view_button_press_event` -> page.ts:Page.viewButtonPressEvent
- [x] `Page::view_button_release_event` -> page.ts:Page.viewButtonReleaseEvent
- [x] `Page::view_drag_data_get` -> page.ts:Page.viewDragDataGet
- [x] `Page::view_drag_end` -> page.ts:Page.viewDragEnd
- [x] `Page::view_popup_menu_event` -> page.ts:Page.viewPopupMenuEvent (Menu key and Shift+F10)
- [x] `Page::create_context_menu` -> page.ts:Page.createContextMenu, whiskermenu.view.ts:WhiskerMenuController.popupMenu
- [x] `Page::extend_context_menu` -> page.ts:Page.extendContextMenu
- [ ] `Page::add_selected_to_desktop` open: copy with mode 0755 done (whiskermenu.ts:WhiskerMenuPlugin.addToDesktop); xfce_g_file_set_trusted needs GIO metadata the platform fs lacks
- [x] `Page::add_selected_to_panel` -> whiskermenu.ts:WhiskerMenuPlugin.addToPanel (AddNewItem on org.xfce.Panel)
- [x] `Page::edit_selected` -> page.ts:Page.editSelected, whiskermenu.ts event 'edit' (xfce-desktop-item-edit)

## panel-plugin/launcher-view.h

- [x] `LauncherView::enable_hover_selection` -> launcher-view.view.ts:LauncherViewBase.init
- [x] `LauncherView::select_path_at_pos` -> launcher-view.view.ts:LauncherViewBase.selectPathAtPos
- [x] `LauncherView::get_model` -> launcher-view.view.ts:LauncherViewBase.getModel

## panel-plugin/launcher-icon-view.cpp

- [x] `LauncherIconView::LauncherIconView` -> launcher-view.view.ts:LauncherIconView.constructor
- [x] `LauncherIconView::~LauncherIconView` -> launcher-view.view.ts:LauncherViewBase.destroy
- [x] `LauncherIconView::get_cursor` -> launcher-view.view.ts:LauncherIconView.getCursor (GtkIconView.getCursor)
- [x] `LauncherIconView::get_path_at_pos` -> launcher-view.view.ts:LauncherIconView.getPathAtPos (GtkIconView.getPathAtPos)
- [x] `LauncherIconView::get_selected_path` -> launcher-view.view.ts:LauncherViewBase.getSelectedPath
- [x] `LauncherIconView::is_path_selected` -> launcher-view.view.ts:LauncherViewBase.isPathSelected
- [x] `LauncherIconView::activate_path` -> launcher-view.view.ts:LauncherIconView.activatePath
- [x] `LauncherIconView::scroll_to_path` -> launcher-view.view.ts:LauncherIconView.scrollToPath
- [x] `LauncherIconView::select_path` -> launcher-view.view.ts:LauncherViewBase.selectPath
- [x] `LauncherIconView::set_cursor` -> launcher-view.view.ts:LauncherIconView.setCursor
- [x] `LauncherIconView::set_fixed_height_mode` -> launcher-view.view.ts:LauncherIconView.setFixedHeightMode
- [x] `LauncherIconView::set_selection_mode` -> launcher-view.view.ts:LauncherViewBase.setSelectionMode
- [x] `LauncherIconView::hide_tooltips` -> launcher-view.view.ts:LauncherViewBase.hideTooltips
- [x] `LauncherIconView::show_tooltips` -> launcher-view.view.ts:LauncherViewBase.showTooltips
- [x] `LauncherIconView::clear_selection` -> launcher-view.view.ts:LauncherViewBase.clearSelection
- [x] `LauncherIconView::collapse_all` -> launcher-view.view.ts:LauncherIconView.collapseAll
- [x] `LauncherIconView::set_model` -> launcher-view.view.ts:LauncherViewBase.setModel
- [x] `LauncherIconView::unset_model` -> launcher-view.view.ts:LauncherViewBase.unsetModel
- [x] `LauncherIconView::set_drag_source` -> launcher-view.view.ts:LauncherViewBase.setDragSource
- [x] `LauncherIconView::set_drag_dest` -> launcher-view.view.ts:LauncherViewBase.setDragDest
- [x] `LauncherIconView::unset_drag_source` -> launcher-view.view.ts:LauncherViewBase.unsetDragSource
- [x] `LauncherIconView::unset_drag_dest` -> launcher-view.view.ts:LauncherViewBase.unsetDragDest
- [x] `LauncherIconView::reload_icon_size` -> launcher-view.view.ts:LauncherIconView.reloadIconSizeFor

## panel-plugin/launcher-tree-view.cpp

- [x] `is_separator` -> launcher-view.view.ts:LauncherTreeView.constructor (setRowSeparatorFunc)
- [x] `LauncherTreeView::LauncherTreeView` -> launcher-view.view.ts:LauncherTreeView.constructor (row-activated on a category row: rowExpanded, collapseRow or expandRow)
- [x] `LauncherTreeView::~LauncherTreeView` -> launcher-view.view.ts:LauncherViewBase.destroy
- [x] `LauncherTreeView::get_cursor` -> launcher-view.view.ts:LauncherTreeView.getCursor (GtkTreeView.getCursor)
- [x] `LauncherTreeView::get_path_at_pos` -> launcher-view.view.ts:LauncherTreeView.getPathAtPos
- [x] `LauncherTreeView::get_selected_path` -> launcher-view.view.ts:LauncherViewBase.getSelectedPath
- [x] `LauncherTreeView::is_path_selected` -> launcher-view.view.ts:LauncherViewBase.isPathSelected
- [x] `LauncherTreeView::activate_path` -> launcher-view.view.ts:LauncherTreeView.activatePath
- [x] `LauncherTreeView::scroll_to_path` -> launcher-view.view.ts:LauncherTreeView.scrollToPath
- [x] `LauncherTreeView::select_path` -> launcher-view.view.ts:LauncherViewBase.selectPath
- [x] `LauncherTreeView::set_cursor` -> launcher-view.view.ts:LauncherTreeView.setCursor (vgtk setCursor also selects; every caller selects or clears right after)
- [x] `LauncherTreeView::set_fixed_height_mode` -> launcher-view.view.ts:LauncherTreeView.setFixedHeightMode
- [x] `LauncherTreeView::set_selection_mode` -> launcher-view.view.ts:LauncherViewBase.setSelectionMode
- [x] `LauncherTreeView::hide_tooltips` -> launcher-view.view.ts:LauncherTreeView.hideTooltips (setTooltipColumn -1)
- [x] `LauncherTreeView::show_tooltips` -> launcher-view.view.ts:LauncherTreeView.showTooltips (setTooltipColumn COLUMN_TOOLTIP)
- [x] `LauncherTreeView::clear_selection` -> launcher-view.view.ts:LauncherViewBase.clearSelection
- [x] `LauncherTreeView::collapse_all` -> launcher-view.view.ts:LauncherTreeView.collapseAll
- [x] `LauncherTreeView::set_model` -> launcher-view.view.ts:LauncherViewBase.setModel
- [x] `LauncherTreeView::unset_model` -> launcher-view.view.ts:LauncherViewBase.unsetModel
- [x] `LauncherTreeView::set_drag_source` -> launcher-view.view.ts:LauncherViewBase.setDragSource
- [x] `LauncherTreeView::set_drag_dest` -> launcher-view.view.ts:LauncherViewBase.setDragDest
- [x] `LauncherTreeView::unset_drag_source` -> launcher-view.view.ts:LauncherViewBase.unsetDragSource
- [x] `LauncherTreeView::unset_drag_dest` -> launcher-view.view.ts:LauncherViewBase.unsetDragDest
- [x] `LauncherTreeView::reload_icon_size` -> launcher-view.view.ts:LauncherTreeView.reloadIconSize
- [x] `LauncherTreeView::create_column` -> launcher-view.view.ts:LauncherTreeView.createColumn/pack

## panel-plugin/icon-renderer.cpp

- [x] `whiskermenu_icon_renderer_get_preferred_width` -> launcher-view.view.ts:LauncherIconView.reloadIconSizeFor (item-width size + 76 - size / 4)
- [x] `whiskermenu_icon_renderer_get_preferred_height` -> launcher-view.view.ts:LauncherTreeView.pack (pixbuf renderer size)
- [x] `whiskermenu_icon_renderer_render` -> whiskermenu.ts:WhiskerMenuPlugin.iconUrl (lookup by GIcon, application-x-executable / applications-other fallback), cells draw the URL
- [x] `whiskermenu_icon_renderer_get_property` -> whiskermenu-types.ts:WhiskerRow (GObject property boilerplate as row data)
- [x] `whiskermenu_icon_renderer_set_property` -> whiskermenu-types.ts:WhiskerRow
- [x] `whiskermenu_icon_renderer_finalize` -> launcher-view.view.ts (nothing to free)
- [x] `whiskermenu_icon_renderer_class_init` -> launcher-view.view.ts:TreeCellRenderer {kind:'pixbuf'} (class boilerplate)
- [x] `whiskermenu_icon_renderer_init` -> launcher-view.view.ts (empty)
- [x] `whiskermenu_icon_renderer_new` -> launcher-view.view.ts:LauncherTreeView.pack, LauncherIconView.reloadIconSizeFor

## panel-plugin/icon-size.cpp

- [x] `IconSize::IconSize` -> settings-values.ts:IconSizeSetting.constructor
- [x] `IconSize::get_size` -> icon-size.ts:iconSizeGetSize, settings-values.ts:IconSizeSetting.getSize
- [x] `IconSize::get_strings` -> icon-size.ts:iconSizeGetStrings
- [x] `IconSize::load(rc)` -> settings-values.ts:IconSizeSetting.loadRc
- [x] `IconSize::load(property)` -> settings-values.ts:IconSizeSetting.load
- [x] `IconSize::set` -> settings-values.ts:IconSizeSetting.set

## panel-plugin/profile.cpp

- [x] `Profile::Profile` -> window.view.ts:Profile.constructor, whiskermenu.ts:WhiskerMenuPlugin.initFallback
- [x] `Profile::~Profile` -> whiskermenu.ts:WhiskerMenuPlugin.dispose (watch and URL release)
- [x] `Profile::reset_tooltip` -> window.view.ts:Profile.resetTooltip
- [x] `Profile::update_picture` -> whiskermenu.ts:WhiskerMenuPlugin.updatePicture, window.view.ts:Profile.updatePicture (round clip as border-radius)
- [x] `Profile::init_fallback` -> whiskermenu.ts:WhiskerMenuPlugin.initFallback (g_get_real_name from /etc/passwd GECOS)
- [x] `Profile::set_username` -> whiskermenu.ts:WhiskerMenuPlugin.initFallback
- [-] `Profile::on_user_changed` EXCLUDED: HAVE_ACCOUNTS_SERVICE is not defined in the wasm build (profile.h:23)
- [-] `Profile::on_user_info_loaded` EXCLUDED: HAVE_ACCOUNTS_SERVICE is not defined in the wasm build (profile.h:23)

## panel-plugin/resizer.cpp

- [x] `Resizer::Resizer` -> window.view.ts:Resizer.constructor, window-model.ts:resizerDeltas (CSS cursors)
- [x] `Resizer::~Resizer` -> window.view.ts:Resizer (nothing to free)
- [x] `Resizer::cancel` (resizer.h) -> window.view.ts:Resizer.cancel

## panel-plugin/image-menu-item.h

- [x] `whiskermenu_image_menu_item_new` -> whiskermenu.view.ts:WhiskerMenuController.popupMenu (GtkImageMenuItem)
- [x] `whiskermenu_image_menu_item_new_with_mnemonic` -> panel.view.ts plugin menu item of menuEditorItem (GtkMenuItem with use-underline)

## panel-plugin/slot.h

- [-] `connect` EXCLUDED: C++ lambda to GSignal glue; vgtk connect and DOM listeners take its place

## panel-plugin/register-plugin.c

- [x] `XFCE_PANEL_PLUGIN_REGISTER (whiskermenu_construct)` -> panel-module.ts:implementedPluginNames (whiskermenu), panel.worker.ts and panel.view.ts whiskermenu branches

## panel-plugin/xfce4-popup-whiskermenu.cpp

- [x] `listInstances` -> popup-whiskermenu.ts:listInstances
- [x] `main` -> popup-whiskermenu.ts:popupWhiskermenuMain (the session still runs the wasm program; this translation is not wired as a CLI replacement)
