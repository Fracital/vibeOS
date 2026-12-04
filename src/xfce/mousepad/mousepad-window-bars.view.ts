// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-window.c, view side of the
// menubar and statusbar visibility, the View menu toggles, the statusbar
// updates and the preferences dialog of one Mousepad window.
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Not shown yet: the toolbar (this view has none; View > Toolbar writes its
// setting) and the line numbers gutter (GtkTextView has an empty gutter
// and no GtkSourceGutterRendererLines; View > Line Numbers writes its
// setting). The views have no fullscreen mode.
import type {GtkBox} from '../../vgtk/widgets/box';
import type {GtkWidget} from '../../vgtk/widgets/widget';
import type {ProgramMessage,ViewContext} from '../../vgtk/shell';
import type {GtkSourceBuffer} from './gtksourceview/gtksourcebuffer';
import type {DocumentState} from './mousepad-document';
import type {MousepadWindowSettings} from './mousepad-window-bars';
import {MousepadStatusbar} from './mousepad-statusbar.view';
import {MousepadPrefsHost} from './mousepad-prefs-dialog.view';
import {mousepadCursorPosition} from './mousepad-cursor';
import {MOUSEPAD_ENCODING_NONE,mousepad_encoding_get_charset} from './mousepad-encoding';

// menus.ui: the menu items this module answers, with their action
const COMMANDS:Readonly<Record<string,{group:'app'|'win';name:string}>>={
	'preferences':{group:'app',name:'preferences'},
	'line-numbers':{group:'app',name:'preferences.view.show-line-numbers'},
	'menubar':{group:'win',name:'preferences.window.menubar-visible'},
	'toolbar':{group:'win',name:'preferences.window.toolbar-visible'},
	'statusbar':{group:'win',name:'preferences.window.statusbar-visible'},
};
// the check menu items among them
export const MOUSEPAD_BAR_CHECKS:ReadonlySet<string>=new Set(['line-numbers','menubar','toolbar','statusbar']);

export interface MousepadWindowBarsViewOptions {
	box:GtkBox;
	menubar:GtkWidget;
	current():{buffer:GtkSourceBuffer;state:DocumentState;languageName?:string|null}|undefined;
	tabWidth():number;
	onLineNumbers?(show:boolean):void;
	onFiletypeClick?(event:PointerEvent):void;
}
export class MousepadWindowBarsView{
	readonly statusbar=new MousepadStatusbar();
	readonly prefs:MousepadPrefsHost;
	private settings:MousepadWindowSettings={menubarVisible:true,toolbarVisible:false,statusbarVisible:false,showLineNumbers:false,defaultEncoding:'UTF-8'};
	constructor(private readonly ctx:ViewContext,private readonly options:MousepadWindowBarsViewOptions){
		this.prefs=new MousepadPrefsHost(ctx);
		// mousepad_window_create_statusbar: packed at the end of the window box
		options.box.packEnd(this.statusbar,false,false,0);
		this.statusbar.setVisible(false);
		// mousepad_window_action_statusbar_overwrite sets the document's
		// overwrite mode; GtkTextView has none, so it stays off
		this.statusbar.connect('enable-overwrite',()=>this.statusbar.setOverwrite(false));
		this.statusbar.connect('choose-filetype',(_bar,event:PointerEvent)=>this.options.onFiletypeClick?.(event));
	}
	// a View or Edit menu item, or an accelerator, of this module
	action(command:string):boolean{
		const action=COMMANDS[command];
		if(!action)return false;
		this.ctx.send('gaction',action);
		return true;
	}
	// the state of a check menu item, the setting its action follows
	active(command:string):boolean{
		switch(command){
			case 'line-numbers':return this.settings.showLineNumbers;
			case 'menubar':return this.settings.menubarVisible;
			case 'toolbar':return this.settings.toolbarVisible;
			case 'statusbar':return this.settings.statusbarVisible;
		}
		return false;
	}
	// notify::cursor-position of a document's buffer: an insert mark move
	// or a text change
	track(buffer:GtkSourceBuffer):void{
		const update=()=>{if(this.options.current()?.buffer===buffer)this.refresh();};
		buffer.connect('changed',update,{after:true});
		buffer.connect('mark-set',(_b,_iter:unknown,mark:unknown)=>{if(mark===buffer.getInsert())update();});
	}
	// mousepad_document_send_signals for the active document: cursor
	// position, encoding, language and overwrite mode
	refresh():void{
		const page=this.options.current();
		if(!page)return;
		const buffer=page.buffer,insert=buffer.getInsert().offset;
		const {line,column}=mousepadCursorPosition(buffer.getText(),insert,this.options.tabWidth());
		this.statusbar.setCursorPosition(line,column,Math.abs(buffer.getSelectionBound().offset-insert));
		const encoding=page.state.format.encoding;
		this.statusbar.setEncoding(encoding===MOUSEPAD_ENCODING_NONE?this.settings.defaultEncoding:mousepad_encoding_get_charset(encoding)??'');
		this.statusbar.setLanguage(page.languageName??null);
		this.statusbar.setOverwrite(false);
	}
	// window-settings and the prefs-* messages
	receive(message:ProgramMessage):boolean{
		if(message.type==='window-settings'){
			this.settings={...this.settings,...(message.payload as unknown as MousepadWindowSettings)};
			// mousepad_window_update_bar_visibility
			this.options.menubar.setVisible(this.settings.menubarVisible);
			this.statusbar.setVisible(this.settings.statusbarVisible);
			this.options.onLineNumbers?.(this.settings.showLineNumbers);
			this.refresh();
			return true;
		}
		return this.prefs.receive(message);
	}
	// whether focus is in the preferences dialog (or one of its dialogs)
	ownsFocus():boolean{return this.prefs.ownsFocus();}
	dispose():void{this.prefs.dispose();}
}
