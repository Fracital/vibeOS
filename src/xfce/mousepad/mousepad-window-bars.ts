// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-window.c, process side of the
// menubar, toolbar and statusbar visibility, and the settings the window
// views show (line numbers, the default encoding of the statusbar).
// SPDX-License-Identifier: GPL-2.0-or-later
import type {CloneValue} from '../../vgtk/shell';
import type {NativeCliWindow} from '../../vgtk/platform/cli';
import {MOUSEPAD_SETTING,mousepadSettingConnect,mousepadSettingDisconnect,mousepadSettingGetBoolean,mousepadSettingSetBoolean} from './mousepad-settings';

// MENUBAR, TOOLBAR and STATUSBAR: the window actions named after the settings
export const MOUSEPAD_BAR_ACTIONS:readonly string[]=[MOUSEPAD_SETTING.MENUBAR_VISIBLE,MOUSEPAD_SETTING.TOOLBAR_VISIBLE,MOUSEPAD_SETTING.STATUSBAR_VISIBLE];

// what a window view shows from the settings
export interface MousepadWindowSettings {
	menubarVisible:boolean;
	toolbarVisible:boolean;
	statusbarVisible:boolean;
	showLineNumbers:boolean;
	// mousepad_encoding_get_charset (mousepad_encoding_get_default ())
	defaultEncoding:string;
}

// The views have no fullscreen mode, so mousepad_window_update_bar_visibility
// always takes the window mode setting; the *-visible-in-fullscreen
// settings are watched so the views stay in step once fullscreen exists.
const WATCHED=[
	MOUSEPAD_SETTING.MENUBAR_VISIBLE,MOUSEPAD_SETTING.MENUBAR_VISIBLE_FULLSCREEN,
	MOUSEPAD_SETTING.TOOLBAR_VISIBLE,MOUSEPAD_SETTING.TOOLBAR_VISIBLE_FULLSCREEN,
	MOUSEPAD_SETTING.STATUSBAR_VISIBLE,MOUSEPAD_SETTING.STATUSBAR_VISIBLE_FULLSCREEN,
	MOUSEPAD_SETTING.SHOW_LINE_NUMBERS,MOUSEPAD_SETTING.DEFAULT_ENCODING,
];

export class MousepadWindowBars{
	private readonly windows=new Set<NativeCliWindow>();
	private readonly changed=()=>{for(const window of this.windows)this.send(window);};
	constructor(private readonly defaultEncoding:()=>string){
		for(const setting of WATCHED)mousepadSettingConnect(setting,this.changed);
	}
	settings():MousepadWindowSettings{
		return {
			menubarVisible:mousepadSettingGetBoolean(MOUSEPAD_SETTING.MENUBAR_VISIBLE),
			toolbarVisible:mousepadSettingGetBoolean(MOUSEPAD_SETTING.TOOLBAR_VISIBLE),
			statusbarVisible:mousepadSettingGetBoolean(MOUSEPAD_SETTING.STATUSBAR_VISIBLE),
			showLineNumbers:mousepadSettingGetBoolean(MOUSEPAD_SETTING.SHOW_LINE_NUMBERS),
			defaultEncoding:this.defaultEncoding(),
		};
	}
	private send(window:NativeCliWindow):void{window.send('window-settings',this.settings() as unknown as CloneValue);}
	// mousepad_window_create_menubar and _create_statusbar: the initial
	// mousepad_window_update_bar_visibility of a new window
	attach(window:NativeCliWindow):void{this.windows.add(window);this.send(window);}
	detach(window:NativeCliWindow):void{this.windows.delete(window);}
	// mousepad_window_action_bar_activate: the action state is the setting,
	// as mousepad_window_update_bar_visibility keeps it
	activate(name:string):boolean{
		if(!MOUSEPAD_BAR_ACTIONS.includes(name))return false;
		mousepadSettingSetBoolean(name,!mousepadSettingGetBoolean(name));
		return true;
	}
	dispose():void{
		for(const setting of WATCHED)mousepadSettingDisconnect(setting,this.changed);
		this.windows.clear();
	}
}
