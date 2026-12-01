// Mousepad 0.7.0 e9b6bebf, mousepad/resources/ui/mousepad-prefs-dialog.ui
// (glade 3.40.0) and the widget ids of mousepad/mousepad-prefs-dialog.c.
// SPDX-License-Identifier: GPL-2.0-or-later
//
// The dialog's settings logic runs in the Mousepad process (settings live
// there) and its widgets in the view, so the GtkBuilder objects both sides
// need are here: list store rows, adjustment ranges, the builder ids of the
// objects whose properties cross the process boundary, and the messages.
import type {CloneValue} from '../../vgtk/shell';

// mousepad-prefs-dialog.c:32-59
export const WID_NOTEBOOK='/prefs/main-notebook';
export const WID_RIGHT_MARGIN_SPIN='/prefs/view/display/long-line-spin';
export const WID_FONT_BUTTON='/prefs/view/font/chooser-button';
export const WID_SCHEME_COMBO='/prefs/view/color-scheme/combo';
export const WID_TAB_WIDTH_SPIN='/prefs/editor/indentation/tab-width-spin';
export const WID_TAB_MODE_COMBO='/prefs/editor/indentation/tab-mode-combo';
export const WID_SMART_HOME_END_COMBO='/prefs/editor/smart-keys/smart-home-end-combo';
export const WID_TOOLBAR_STYLE_COMBO='/prefs/window/toolbar/style-combo';
export const WID_TOOLBAR_ICON_SIZE_COMBO='/prefs/window/toolbar/icon-size-combo';
export const WID_OPENING_MODE_COMBO='/prefs/window/notebook/opening-mode-combo';
export const WID_RECENT_SPIN='/prefs/file/history/recent-spin';
export const WID_SEARCH_SPIN='/prefs/file/history/search-spin';
export const WID_SESSION_COMBO='/prefs/file/history/session-combo';
export const WID_ENCODING_COMBO='/prefs/file/history/encoding-combo';
export const WID_PLUGINS_TAB='/prefs/plugins/scrolled-window';
export const WID_PLUGINS_BOX='/prefs/plugins/content-area';

// GtkListStore data of the .ui (lines 6-216), in row order
export const TAB_MODE_STORE:readonly (readonly string[])[]=[['Insert Tabs'],['Insert Spaces']];
export const SMART_HOME_END_MODEL:readonly (readonly string[])[]=[['disabled','Never'],['before','First key press'],['after','Second key press'],['always','Always']];
export const SESSION_MODEL:readonly (readonly string[])[]=[['never','never'],['after-a-crash','after a crash'],['unsaved-documents','unsaved documents'],['saved-documents','saved documents'],['always','always']];
export const COLOR_SCHEME_MODEL:readonly (readonly string[])[]=[['none','None']];
export const OPENING_MODE_MODEL:readonly (readonly string[])[]=[['tab','new tabs'],['window','new windows'],['mixed','new tabs in a new window']];
export const ICON_SIZE_MODEL:readonly (readonly string[])[]=[['menu','Menu'],['small-toolbar','Small Toolbar'],['large-toolbar','Large Toolbar'],['button','Button'],['dnd','Drag & Drop'],['dialog','Dialog']];
export const TOOLBAR_STYLE_MODEL:readonly (readonly string[])[]=[['icons','Icons Only'],['text','Text Only'],['both','Text Below Icons'],['both-horiz','Text Beside Icons']];

// GtkAdjustment objects of the .ui; page-size is 0 in all of them
export interface PrefsAdjustment {lower:number;upper:number;value:number;step:number;page:number}
export const TAB_WIDTH_ADJUSTMENT:PrefsAdjustment={lower:1,upper:32,value:8,step:1,page:10};
export const RECENT_ADJUSTMENT:PrefsAdjustment={lower:0,upper:100,value:10,step:1,page:10};
export const SEARCH_ADJUSTMENT:PrefsAdjustment={lower:0,upper:100,value:20,step:1,page:10};
export const RIGHT_MARGIN_ADJUSTMENT:PrefsAdjustment={lower:0,upper:9999,value:0,step:1,page:10};

// The spin buttons and combo boxes the C code binds or handles: their
// adjustment, or model, id-column, text column (the cell renderer's "text"
// attribute) and the "active" property the .ui sets. The color scheme and
// encoding models get their rows at run time.
export const PREFS_SPINS:Readonly<Record<string,PrefsAdjustment>>={
	[WID_RIGHT_MARGIN_SPIN]:RIGHT_MARGIN_ADJUSTMENT,
	[WID_TAB_WIDTH_SPIN]:TAB_WIDTH_ADJUSTMENT,
	[WID_RECENT_SPIN]:RECENT_ADJUSTMENT,
	[WID_SEARCH_SPIN]:SEARCH_ADJUSTMENT,
};
export interface PrefsComboSpec {rows:readonly (readonly (string|number)[])[];idColumn:number;textColumn:number;active:number}
export const PREFS_COMBOS:Readonly<Record<string,PrefsComboSpec>>={
	[WID_SCHEME_COMBO]:{rows:COLOR_SCHEME_MODEL,idColumn:-1,textColumn:1,active:0},
	[WID_TAB_MODE_COMBO]:{rows:TAB_MODE_STORE,idColumn:-1,textColumn:0,active:0},
	[WID_SMART_HOME_END_COMBO]:{rows:SMART_HOME_END_MODEL,idColumn:0,textColumn:1,active:-1},
	[WID_TOOLBAR_STYLE_COMBO]:{rows:TOOLBAR_STYLE_MODEL,idColumn:0,textColumn:1,active:-1},
	[WID_TOOLBAR_ICON_SIZE_COMBO]:{rows:ICON_SIZE_MODEL,idColumn:0,textColumn:1,active:-1},
	[WID_OPENING_MODE_COMBO]:{rows:OPENING_MODE_MODEL,idColumn:0,textColumn:1,active:-1},
	[WID_SESSION_COMBO]:{rows:SESSION_MODEL,idColumn:0,textColumn:1,active:-1},
	// "active" 0 is set while the model is still empty, which leaves no row active
	[WID_ENCODING_COMBO]:{rows:[],idColumn:-1,textColumn:1,active:-1},
};

// the "action-name" of every check button in the .ui, in document order
export const PREFS_CHECK_ACTIONS:readonly string[]=[
	'preferences.view.show-line-numbers','preferences.view.show-whitespace','preferences.view.show-line-endings',
	'preferences.view.show-right-margin','preferences.view.highlight-current-line','preferences.view.match-braces',
	'preferences.view.word-wrap','preferences.view.use-default-monospace-font',
	'preferences.view.auto-indent','preferences.view.indent-on-tab','preferences.view.smart-backspace',
	'preferences.window.client-side-decorations','preferences.window.path-in-title','preferences.window.app-name-in-title',
	'preferences.window.remember-size','preferences.window.remember-position','preferences.window.remember-state',
	'preferences.window.toolbar-visible','preferences.window.always-show-tabs','preferences.window.expand-tabs',
	'preferences.window.cycle-tabs',
	'preferences.file.add-last-end-of-line','preferences.file.make-backup','preferences.file.monitor-changes',
	'preferences.file.auto-reload',
];

// plugins/shortcuts-plugin/mousepad-plugin-shortcuts.c:42-50, the one
// provider the wasm build has (build script line 282). The provider name is
// its module name without "lib" and the module suffix.
export interface PrefsPluginProvider {name:string;label:string;tooltip:string;category:string}
export const MOUSEPAD_PLUGIN_PROVIDERS:readonly PrefsPluginProvider[]=[
	{name:'mousepad-plugin-shortcuts',label:'Shortcuts Editor',category:'Application',
		tooltip:'The shortcuts editor is available here as a popover or as a dialog below the preferences in the menu bar.'},
];

// mousepad-prefs-dialog.c:642-643
export const PREFS_DIALOG_TITLE='Mousepad Preferences';
export const PREFS_DIALOG_ICON='preferences-desktop';

// What the view needs to build the dialog: every bound property, the
// state of every action a check button names, and the run-time rows.
export interface PrefsSnapshot {
	properties:Record<string,Record<string,CloneValue>>;
	actions:Record<string,CloneValue>;
	schemes:[string,string][];
	encodings:string[];
	plugins:PrefsPluginProvider[];
	page:number;
}
// Process to view: prefs-open (PrefsSnapshot), prefs-property, prefs-action,
// prefs-present, prefs-close, prefs-clear-recent, prefs-fonts.
// View to process: prefs-property, prefs-activate, prefs-response,
// prefs-page, prefs-clear-recent-answer, prefs-fonts.
export const PREFS_VIEW_MESSAGES:readonly string[]=['prefs-property','prefs-activate','prefs-response','prefs-page','prefs-clear-recent-answer','prefs-fonts'];
