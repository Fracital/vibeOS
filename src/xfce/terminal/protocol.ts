// Worker and view messages of the xfce4-terminal 1.2.0 (bcc92696) port.
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Upstream is one GTK process (org.xfce.Terminal5) with TerminalApp, many
// TerminalWindow toplevels and one TerminalScreen per tab. vgtk splits it:
// the shell Worker keeps the I/O (PTY, xfconf, D-Bus, guest files, accel
// map) in app.ts, gdbus.ts, main.ts and screen.ts; the page keeps the GTK
// widgets (window.view.ts, screen.view.ts, widget.view.ts and the dialogs).
// One WM window is one view, keyed by its windowId. Screens live in the
// page realm, so a tab can move between windows without a new PTY, as
// terminal_app_new_window_with_terminal reparents the VTE widget.
import type {CloneValue} from '../../vgtk/shell';
import type {Visibility} from './options.ts';

export type WindowId=number;
export type ScreenId=number;


// Everything terminal_app_open_window and terminal_window_new read from
// TerminalWindowAttr, already resolved against TerminalPreferences where
// upstream resolves it in the app (not in the window).
export interface WindowOpen {
	windowId:WindowId;
	role:string|null;
	startupId:string|null;
	icon:string|null;
	fullscreen:boolean;
	maximize:boolean;
	minimize:boolean;
	menubar:Visibility;
	toolbar:Visibility;
	borders:Visibility;
	scrollbar:Visibility;
	// --geometry text, or null for misc-default-geometry
	geometry:string|null;
	font:string|null;
	zoom:number;
	dropDown:boolean;
	// a drop-down window shown again after its first launch
	reuseLastWindow:boolean;
	// terminal_window_set_grid_size request of the first screen, if any
	activeTab:number;
	// window additions, process values the view cannot read: setlocale
	// (LC_MESSAGES) for xfce_dialog_show_help, the guest environment
	// (g_get_charset, XDG dirs of the preferences dialog), g_get_host_name
	// for file:// links
	locale?:string|null;
	env?:Record<string,string>;
	hostName?:string;
	// integrator addition: xsettings /Gtk/MonospaceFontName, the font
	// terminal_screen_update_font takes for font-use-system (null when the
	// channel has no such string)
	systemMonospaceFont?:string|null;
}

// TerminalTabAttr as the screen needs it, plus the child's resolved launch.
export interface ScreenOpen {
	screenId:ScreenId;
	windowId:WindowId;
	// notebook position, -1 to append (terminal_window_add)
	position:number;
	active:boolean;
	title:string|null;
	initialTitle:string|null;
	dynamicTitleMode:number|null;
	workingDirectory:string;
	hold:boolean;
	colorText:string|null;
	colorBg:string|null;
	colorTitle:string|null;
	// set when the child command comes from -x, -e or custom-command
	customCommand:readonly string[]|null;
	// worker additions: screen->session_id (the %# title code) and the
	// vte_terminal_set_size grid of terminal_screen_new
	sessionId:number;
	columns:number;
	rows:number;
}

// worker addition: a tab attribute set as TerminalTabAttr holds it, for
// undo-close-tab (terminal_window_action_undo_close_tab)
export interface TabRestore {
	command:string[]|null;directory:string|null;title:string|null;initialTitle:string|null;
	colorText:string|null;colorBg:string|null;colorTitle:string|null;
	dynamicTitleMode:number;position:number;hold:boolean;active:boolean;
}

// Worker to view. Every message for a window carries its windowId; screen
// messages carry screenId and the worker routes them to the window that
// owns the screen now.
export interface WorkerToView {
	'preferences':{values:Record<string,CloneValue>};
	'preference-changed':{name:string;value:CloneValue};
	'accels':{map:Record<string,string>};
	'window-open':WindowOpen;
	'window-present':{windowId:WindowId;timestamp:number};
	'screen-open':ScreenOpen;
	'screen-pty-ready':{screenId:ScreenId;pid:number;erase?:number};
	'screen-data':{screenId:ScreenId;bytes:Uint8Array};
	'screen-child-exit':{screenId:ScreenId;status:number};
	'screen-working-directory':{screenId:ScreenId;request:number;path:string|null};
	'screen-error':{screenId:ScreenId;message:string};
	'reply':{request:number;value?:CloneValue;error?:string};
	// worker additions (terminal-app.c and terminal-screen.c):
	// the PTY reached EOF (terminal_screen_vte_eof)
	'screen-eof':{screenId:ScreenId};
	// screen additions: answer to screen-has-foreground-process
	// (tcgetpgrp (pty) is neither -1 nor the child pid)
	'screen-foreground-process':{screenId:ScreenId;request:number;foreground:boolean};
	// terminal_window_set_scrollbar_visibility, also for a reused window
	'window-scrollbar':{windowId:WindowId;visibility:Visibility};
	// gtk_notebook_set_current_page for --active-tab
	'window-current-page':{windowId:WindowId;page:number};
	// the end of terminal_app_open_window: terminal_window_set_grid_size,
	// terminal_screen_force_resize_window on the active screen, the
	// --geometry position (x/y null when not given; negative means from
	// the right/bottom edge with the matching gravity) and gtk_widget_show
	// or, for a reused window, gtk_window_present
	'window-show':{windowId:WindowId;columns:number;rows:number;x:number|null;y:number|null;xNegative:boolean;yNegative:boolean;present:boolean};
	// terminal_window_dropdown_toggle (window, startup_id, reuse_window)
	'window-dropdown-toggle':{windowId:WindowId;startupId:string|null;reuse:boolean};
	// terminal_app_new_window_with_terminal: this new window takes the
	// screen (gtk_window_move to x/y when both are > -1) and resizes to the grid
	'window-adopt-screen':{windowId:WindowId;screenId:ScreenId;x:number;y:number;columns:number;rows:number};
	// main () --preferences: terminal_preferences_dialog_new (show_drop_down, drop_down)
	// (env: the guest environment, as WindowOpen.env carries it for a window)
	'preferences-dialog-open':{showDropDown:boolean;dropDown:boolean;env?:Record<string,string>};
	// integrator addition: the xsettings /Gtk/MonospaceFontName value after
	// a change, so the next terminal_screen_update_font reads the current
	// value as xfconf_channel_get_string does upstream (no repaint by itself)
	'system-monospace-font':{value:string|null};
}

// View to worker.
export interface ViewToWorker {
	// VTE allocation; the first one spawns the child (terminal_screen_launch_child)
	'screen-size':{screenId:ScreenId;rows:number;columns:number;pixelWidth:number;pixelHeight:number};
	'screen-input':{screenId:ScreenId;bytes:Uint8Array};
	'screen-read-enabled':{screenId:ScreenId;enabled:boolean};
	// the screen now belongs to another window (tab drag, detach)
	'screen-moved':{screenId:ScreenId;windowId:WindowId};
	// the tab is closing: SIGHUP the child and release the PTY
	'screen-close':{screenId:ScreenId};
	// relaunch after a held child exit (terminal_screen_relaunch)
	'screen-relaunch':{screenId:ScreenId};
	// currentDirectory: the VTE OSC 7 directory when the view has one
	// (vte_terminal_get_current_directory_uri comes first upstream)
	'screen-get-working-directory':{screenId:ScreenId;request:number;currentDirectory?:string|null};
	// screen additions: terminal_screen_has_foreground_process and
	// terminal_screen_send_signal (kill (tcgetpgrp (pty), signum) unless
	// the foreground group is the child itself)
	'screen-has-foreground-process':{screenId:ScreenId;request:number};
	'screen-send-signal':{screenId:ScreenId;signum:number};
	// File > Open Tab / Open Terminal, and the tab context menu.
	// directory: terminal_window_get_working_directory when the view
	// resolved it; otherwise the worker resolves it from inheritFrom.
	// restore: undo-close-tab, with the window grid size.
	'new-tab':{windowId:WindowId;inheritFrom:ScreenId|null;directory?:string|null;restore?:{attr:TabRestore;columns:number;rows:number}};
	// screen set: terminal_app_new_window_with_terminal (x/y, the screen
	// grid and whether the source is a drop-down). Otherwise
	// terminal_app_new_window with the source window's font, zoom level
	// and active screen grid (for misc-inherit-geometry).
	'new-window':{fromWindow:WindowId|null;inheritFrom:ScreenId|null;screen?:ScreenId;directory?:string|null;
		font?:string|null;zoom?:number;columns?:number;rows?:number;x?:number;y?:number;fromDropDown?:boolean};
	// worker additions: focus-in/out of a toplevel
	// (gtk_window_has_toplevel_focus, for --tab into the focused window),
	// the default accels of the window and widget action entries
	// (xfce_gtk_accel_map_add_entries)
	'window-focus':{windowId:WindowId;focused:boolean};
	'accel-defaults':{entries:Record<string,string>};
	'window-closed':{windowId:WindowId};
	// window addition: gtk_window_set_title from terminal_window_notify_title;
	// the worker sets the WM frame title (NativePortHost.setKeyedTitle)
	'window-title':{windowId:WindowId;title:string};
	// window addition: libxfce4ui xfce4/help.rc "auto-online" (XfceRc,
	// XFCE_RESOURCE_CONFIG). Without autoOnline the reply value is the
	// boolean read; with it the worker writes the entry first.
	'help-auto-online':{request:number;autoOnline?:boolean};
	// window additions for GtkFileChooserDialog (FileChooserHost): the
	// GuestFileEntry of one path or null when it does not exist
	// (_gtk_file_system_get_info), and g_file_make_directory.
	// list-directory replies GuestFileEntry[] (listGuestDirectory, with mimeType).
	'query-info':{path:string;request:number};
	'make-directory':{path:string;request:number};
	'preference-set':{name:string;value:CloneValue};
	'accel-changed':{path:string;accel:string};
	// exo-open style helpers the view cannot do itself
	'open-uri':{uri:string;request:number};
	// integrator addition: terminal_window_action_open_folder runs
	// g_spawn_command_line_async ("xdg-open 'directory'"); the reply error is
	// the spawn GError only, as upstream shows nothing for xdg-open's own exit
	'open-folder':{directory:string;request:number};
	'save-contents':{path:string;bytes:Uint8Array;request:number};
	'read-file':{path:string;request:number};
	'list-directory':{path:string;request:number};
	// GtkFontChooser catalog for the preferences font button: reply value is
	// the guest FontFamily[] (vgtk platform/choosers.ts, services.fonts.list)
	// plus the four pango alias families pangofc-fontmap.c ensure_families adds
	'list-fonts':{request:number};
	// gtk_icon_theme_lookup_icon for the GtkImage icon names of the window
	// and its dialogs: the reply value is [name, url, symbolic][] (the guest
	// icon theme, services.icons); a name the theme lacks is left out
	'icon-lookup':{names:string[];size:number;scale:number;request:number};
}

export type WorkerMessage<K extends keyof WorkerToView=keyof WorkerToView>={type:K;payload:WorkerToView[K]};
export type ViewMessage<K extends keyof ViewToWorker=keyof ViewToWorker>={type:K;payload:ViewToWorker[K]};
