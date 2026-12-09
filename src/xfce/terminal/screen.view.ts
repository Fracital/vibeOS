// xfce4-terminal 1.2.0 (bcc92696) terminal/terminal-screen.c, page half.
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Public API for window.view.ts and the dialogs. C name in brackets.
//
//   new TerminalScreen(open:ScreenOpen,columns,rows,host:TerminalScreenHost)
//                                            [terminal_screen_new]
//   screen.screenId, screen.terminal (TerminalWidget, widget.view.ts)
//   receive(message:WorkerMessage)           worker screen-* messages for this screenId
//   setToplevel(win:TerminalScreenWindow|null)  call when the screen is added to or
//                                            removed from a TerminalWindow (gtk_widget_get_toplevel)
//   launchChild()                            [terminal_screen_launch_child] (relaunch)
//   getCustomTitle() / setCustomTitle(t)     [..._get/set_custom_title]
//   getTitle():string                        [terminal_screen_get_title]
//   getSize():{columns,rows} / setSize(c,r)  [..._get/set_size]
//   getGeometry():{charWidth,charHeight,xpad,ypad}  [terminal_screen_get_geometry]
//   setWindowGeometryHints(win)              [..._set_window_geometry_hints]
//   forceResizeWindow(win,columns,rows)      [..._force_resize_window]
//   getWorkingDirectory():string             [terminal_screen_get_working_directory], cached
//   queryWorkingDirectory():Promise<string>  same, refreshed through the worker (/proc cwd)
//   setWorkingDirectory(dir)                 [terminal_screen_set_working_directory]
//   hasSelection()                           [terminal_screen_has_selection]
//   copyClipboard() / copyClipboardHtml()    [..._copy_clipboard(_html)]
//   pasteClipboard() / pastePrimary()        [..._paste_clipboard/primary] (unsafe paste dialog)
//   selectAll()                              [terminal_screen_select_all]
//   reset(clear:boolean)                     [terminal_screen_reset]
//   getRestartCommand():string[]             [terminal_screen_get_restart_command], reversed like upstream
//   resetActivity()                          [terminal_screen_reset_activity]
//   getTabLabel():GtkBox                     [terminal_screen_get_tab_label]
//   focus()                                  [terminal_screen_focus]
//   getEncoding() / setEncoding(charset)     [..._get/set_encoding]
//   searchSetGregex(regex:VteRegex|null,wrapAround) / searchHasGregex()  (vteRegexNewForSearch)
//   searchFindNext() / searchFindPrevious()  [terminal_screen_search_*]
//   updateScrollingBar() / updateFont()      [terminal_screen_update_scrolling_bar/font]
//   getInputEnabled() / setInputEnabled(b)   [..._get/set_input_enabled] (read-only toggle)
//   getScrollOnOutput() / setScrollOnOutput(b)
//   saveContents():Uint8Array                [terminal_screen_save_contents] (window writes the file)
//   hasForegroundProcess():boolean           [terminal_screen_has_foreground_process], last answer
//   queryForegroundProcess():Promise<boolean>  same, asked from the worker (tcgetpgrp)
//   feedText(text)                           [terminal_screen_feed_text]
//   getCustomFgColor/BgColor/TitleColor(), setCustomTitleColor(color|null)
//   sendSignal(signum)                       [terminal_screen_send_signal]
//   widgetAppendAccels(group:TerminalAccelGroup)  [terminal_screen_widget_append_accels]
//   destroy()                                closes the tab: sends screen-close
//
// Signals (GObject connect): 'get-context-menu' (handler returns GtkMenu|null),
// 'selection-changed', 'close-tab-request', 'notify::title',
// 'notify::custom-title', 'drag-data-received' (LocalDrop of a notebook tab),
// 'destroy' (child exited without hold: the window removes the tab).
//
// Skipped (worker half, screen.ts / screen-command.ts): get_child_command,
// get_child_environment, spawn_async_cb, the spawn half of launch_child.
// terminal_screen_realize/unrealize connect "composited-changed": there is
// no compositor signal in vgtk; update_background runs on preference change.
import {GtkBox} from '../../vgtk/widgets/box';
import {GtkScrolledWindow} from '../../vgtk/widgets/scrolledWindow';
import {GtkDialog,GtkMessageDialog,type GtkWindow} from '../../vgtk/widgets/window';
import {parseFontDescription} from '../../vgtk/theme/fontDescription';
import type {GtkWidget} from '../../vgtk/widgets/widget';
import type {GtkMenu} from '../../vgtk/widgets/menu';
import {GtkLabel,PangoAttrList,pangoAttrForegroundNew} from '../../vgtk/widgets/label';
import {GtkOverlay} from '../../vgtk/widgets/overlay';
import {GtkButton} from '../../vgtk/widgets/button';
import {GtkImage} from '../../vgtk/widgets/image';
import {GtkCheckButton} from '../../vgtk/widgets/checkButton';
import {GtkInfoBar} from '../../vgtk/widgets/extra';
import {GtkTextView} from '../../vgtk/widgets/textView';
import {GtkTextBuffer} from '../../vgtk/widgets/textBuffer';
import {GtkComboBoxText} from '../../vgtk/widgets/misc';
import type {CloneValue,ViewContext,ProgramMessage} from '../../vgtk/shell';
import type {TerminalClipboard} from './vte/keyboard.ts';
import type {VteRegex} from './vte/regex.ts';
import {terminalImageLoaderGet,pixbufToImageData,type TerminalImageLoader} from './image-loader.view.ts';
import {terminalPreferencesViewFor,type PreferenceStore} from './preferences-dialog.view.ts';
import type {Rgb} from './vte/palette.ts';
import {allocateGrid} from './vte/grid.ts';
import {terminalScreenGeometryHints,terminalScreenForceResizeWindow,type TerminalGeometryHints} from './screen-geometry.ts';
import {parseRGBA,type RGBA} from './options.ts';
import {Visibility} from './options.ts';
import type {ScreenId,ScreenOpen,ViewToWorker,WorkerMessage} from './protocol.ts';
import {TerminalWidget,gFilenameFromUri,type TerminalWidgetHost,type TerminalWidgetActionEntry,actionEntries,
	type VteCursorShape,type VteTextBlinkMode,type VteEraseBinding} from './widget.view.ts';

// terminal-preferences.h enums (numeric values as the worker sends them)
export const TERMINAL_SCROLLBAR_NONE=0,TERMINAL_SCROLLBAR_LEFT=1,TERMINAL_SCROLLBAR_RIGHT=2;
export const TERMINAL_TITLE_REPLACE=0,TERMINAL_TITLE_PREPEND=1,TERMINAL_TITLE_APPEND=2,TERMINAL_TITLE_HIDE=3,TERMINAL_TITLE_DEFAULT=4;
export const TERMINAL_BACKGROUND_SOLID=0,TERMINAL_BACKGROUND_IMAGE=1,TERMINAL_BACKGROUND_TRANSPARENT=2;
export const TERMINAL_ERASE_BINDING_AUTO=0,TERMINAL_ERASE_BINDING_ASCII_DELETE=1,TERMINAL_ERASE_BINDING_DELETE_SEQUENCE=2,
	TERMINAL_ERASE_BINDING_ASCII_BACKSPACE=3,TERMINAL_ERASE_BINDING_ERASE_TTY=4;
export const TERMINAL_AMBIGUOUS_WIDTH_BINDING_NARROW=0,TERMINAL_AMBIGUOUS_WIDTH_BINDING_WIDE=1;
export const TERMINAL_CURSOR_SHAPE_BLOCK=0,TERMINAL_CURSOR_SHAPE_IBEAM=1,TERMINAL_CURSOR_SHAPE_UNDERLINE=2;
export const TERMINAL_TEXT_BLINK_MODE_NEVER=0,TERMINAL_TEXT_BLINK_MODE_FOCUSED=1,TERMINAL_TEXT_BLINK_MODE_UNFOCUSED=2,TERMINAL_TEXT_BLINK_MODE_ALWAYS=3;
// GtkPositionType
export const GTK_POS_LEFT=0,GTK_POS_RIGHT=1,GTK_POS_TOP=2,GTK_POS_BOTTOM=3;
// terminal-options.h TerminalZoomLevel
export const TERMINAL_ZOOM_LEVEL_MINIMUM=-7,TERMINAL_ZOOM_LEVEL_DEFAULT=0,TERMINAL_ZOOM_LEVEL_MAXIMUM=7;
// GtkResponseType
const GTK_RESPONSE_CANCEL=-6,GTK_RESPONSE_YES=-8;

const SATURATION_WINDOW=0.20;
// MIN_COLUMNS 4 and MIN_ROWS 1 are applied in screen-geometry.ts
const DISABLE_PASTE_DIALOG_NOT=0,DISABLE_PASTE_DIALOG_5=1,DISABLE_PASTE_DIALOG_15=2,DISABLE_PASTE_DIALOG_RESTART=3,DISABLE_PASTE_DIALOG_PERMANENT=4;
export const disableUnsafePastDialogTexts:readonly string[]=[
	'Do not disable dialog','Disable for 5 minutes','Disable for 15 minutes',
	'Disable until program restart','Disable dialog (can be re-enabled in the Preferences)',
];
// static state of terminal-screen.c, one per page realm (one per process upstream);
// screen_last_session_id lives in the worker (ScreenOpen.sessionId)
let disablePasteDialogTemporarily=false;
let disablePasteDialogUntilRestart=false;

export interface TerminalScreenPreferences {
	get(name:string):CloneValue|undefined;
	set(name:string,value:CloneValue):void;
	connect(handler:(name:string)=>void):()=>void;
}
// What the screen needs from the process-level page code (the view entry
// or window.view.ts): worker channel, preferences, clipboard and dialogs.
export interface TerminalScreenHost extends TerminalWidgetHost {
	preferences:TerminalScreenPreferences;
	clipboard:TerminalClipboard;
	send<K extends keyof ViewToWorker>(type:K,payload:ViewToWorker[K]):void;
	mountTransient?(dialog:GtkDialog):()=>void;
	// guest file read (worker read-file + reply), for the background image
	readFile?(path:string):Promise<Uint8Array>;
	// g_get_charset of the guest locale (encoding-action.view.ts gGetCharset)
	defaultCharset?():string;
	// xsettings /Gtk/MonospaceFontName, else the GSettings
	// org.gnome.desktop.interface monospace-font-name (worker reads both)
	systemMonospaceFont():string|null;
}
// terminal-window.c functions terminal-screen.c calls on its toplevel.
export interface TerminalScreenWindow {
	readonly window:GtkWindow;
	getVbox():GtkWidget;
	getActive():TerminalScreen|null;
	getFont():string|null;
	getZoomLevel():number;
	setZoomLevel(level:number):void;
	isDropDown():boolean;
	getScrollbarVisibility():number;
	isRealized():boolean;
	isMapped():boolean;
	// gdk_window_get_state & (MAXIMIZED | FULLSCREEN)
	isMaximizedOrFullscreen():boolean;
	dropdownIgnoreNextFocusOutEvent?():void;
	// gtk_window_set_urgency_hint
	setUrgencyHint(urgent:boolean):void;
	// gtk_window_activate_key: toplevel accelerators run before the VTE widget
	activateKey?(event:KeyboardEvent):boolean;
}
export interface TerminalAccelGroup {
	connectActionEntries(entries:readonly TerminalWidgetActionEntry[],widget:TerminalWidget):void;
}

// Pure helpers, testable without a DOM.

// terminal_screen_parse_title
export function terminalScreenParseTitle(title:string|null,sessionId:number,directory:()=>string|null,vteTitle:()=>string|null):string{
	if(title===null)return '';
	let out='',dir:string|null|undefined;
	for(let i=0;i<title.length;i++){
		const c=title[i];
		if(c!=='%'){out+=c;continue;}
		const n=title[i+1];
		if(n==='#'){out+=String(sessionId);i++;}
		else if(n==='d'||n==='D'){
			if(dir===undefined)dir=directory();
			if(dir!==null)out+=n==='D'?dir:basename(dir);
			i++;
		}else if(n==='w'){out+=vteTitle()??'Untitled';i++;}
		// default: append '%' and continue at the following character
		else out+='%';
	}
	return out;
}
// g_path_get_basename
export function basename(path:string):string{
	if(path==='')return '.';
	const trimmed=path.replace(/\/+$/,'');
	if(trimmed==='')return '/';
	return trimmed.slice(trimmed.lastIndexOf('/')+1);
}
export interface TitleState {
	customTitle:string|null;initialTitle:string|null;dynamicTitleMode:number;
	titleMode:number;titleInitial:string|null;vteTitle:string|null;
	parse:(title:string|null)=>string;
}
// terminal_screen_get_title
export function terminalScreenGetTitle(s:TitleState):string{
	if(s.customTitle!==null)return s.parse(s.customTitle);
	const vte=s.vteTitle;
	const initial=s.parse(s.initialTitle!==null?s.initialTitle:s.titleInitial);
	const mode=s.dynamicTitleMode!==TERMINAL_TITLE_DEFAULT?s.dynamicTitleMode:s.titleMode;
	switch(mode){
		case TERMINAL_TITLE_REPLACE:return vte!==null?vte:initial;
		case TERMINAL_TITLE_PREPEND:return vte!==null?vte+' - '+initial:initial;
		case TERMINAL_TITLE_APPEND:return vte!==null?initial+' - '+vte:initial;
		case TERMINAL_TITLE_HIDE:return initial;
	}
	throw Error('Invalid title mode '+mode);
}
// terminal_screen_get_property PROP_TITLE (the tab label binding)
export function terminalScreenTitleProperty(s:TitleState):string{
	if(s.customTitle!==null)return s.parse(s.customTitle);
	const mode=s.dynamicTitleMode!==TERMINAL_TITLE_DEFAULT?s.dynamicTitleMode:s.titleMode;
	let title:string|null;
	if(mode===TERMINAL_TITLE_HIDE)title=s.parse(s.initialTitle!==null?s.initialTitle:s.titleInitial);
	else title=s.vteTitle;
	return title===null||title===''?'Untitled':title;
}
// terminal_screen_is_text_unsafe
export function terminalScreenIsTextUnsafe(text:string|null):boolean{return text!==null&&(text.includes('\n')||text.includes('\r'));}
// terminal_screen_unsafe_paste_dialog_new label
export function terminalScreenUnsafePasteMessage(text:string):string{
	return text.includes('sudo')
		?"Pasting this text to the terminal may be dangerous as it looks like some commands may be executed, potentially involving root access ('sudo')."
		:'Pasting this text to the terminal may be dangerous as it looks like some commands may be executed.';
}
// terminal_screen_vte_child_exited message for a raw wait status
export function terminalScreenChildExitMessage(status:number):string{
	const sig=status&0x7f;
	if(sig===0)return 'The child process exited normally with status '+((status>>8)&0xff)+'.';
	if(sig!==0x7f)return 'The child process was aborted by signal '+sig+'.';
	return 'The child process was aborted.';
}
// terminal_screen_binding_vte: VteEraseBinding names
export function terminalScreenBindingVte(binding:number):VteEraseBinding{
	switch(binding){
		case TERMINAL_ERASE_BINDING_AUTO:return 'AUTO';
		case TERMINAL_ERASE_BINDING_ASCII_BACKSPACE:return 'ASCII_BACKSPACE';
		case TERMINAL_ERASE_BINDING_ASCII_DELETE:return 'ASCII_DELETE';
		case TERMINAL_ERASE_BINDING_DELETE_SEQUENCE:return 'DELETE_SEQUENCE';
		case TERMINAL_ERASE_BINDING_ERASE_TTY:return 'TTY';
	}
	throw Error('Invalid erase binding '+binding);
}
export function terminalScreenCursorShape(value:number):VteCursorShape{
	switch(value){
		case TERMINAL_CURSOR_SHAPE_BLOCK:return 'block';
		case TERMINAL_CURSOR_SHAPE_IBEAM:return 'ibeam';
		case TERMINAL_CURSOR_SHAPE_UNDERLINE:return 'underline';
	}
	throw Error('Invalid cursor shape '+value);
}
// VteTextBlinkMode: NEVER 0, FOCUSED 1, UNFOCUSED 2, ALWAYS 3
export function terminalScreenTextBlinkMode(value:number):VteTextBlinkMode{
	switch(value){
		case TERMINAL_TEXT_BLINK_MODE_ALWAYS:return 3;
		case TERMINAL_TEXT_BLINK_MODE_NEVER:return 0;
		case TERMINAL_TEXT_BLINK_MODE_FOCUSED:return 1;
		case TERMINAL_TEXT_BLINK_MODE_UNFOCUSED:return 2;
	}
	throw Error('Invalid text blink mode '+value);
}
const PANGO_SCALE_XX_SMALL=0.5787037037037,PANGO_SCALE_X_SMALL=0.6944444444444,PANGO_SCALE_SMALL=0.8333333333333,
	PANGO_SCALE_MEDIUM=1.0,PANGO_SCALE_LARGE=1.2,PANGO_SCALE_X_LARGE=1.44,PANGO_SCALE_XX_LARGE=1.728;
// terminal_screen_update_font zoom switch
export function terminalScreenFontScale(zoom:number):number{
	switch(zoom){
		case -7:return PANGO_SCALE_XX_SMALL/1.2/1.2/1.2/1.2;
		case -6:return PANGO_SCALE_XX_SMALL/1.2/1.2/1.2;
		case -5:return PANGO_SCALE_XX_SMALL/1.2/1.2;
		case -4:return PANGO_SCALE_XX_SMALL/1.2;
		case -3:return PANGO_SCALE_XX_SMALL;
		case -2:return PANGO_SCALE_X_SMALL;
		case -1:return PANGO_SCALE_SMALL;
		case 1:return PANGO_SCALE_LARGE;
		case 2:return PANGO_SCALE_X_LARGE;
		case 3:return PANGO_SCALE_XX_LARGE;
		case 4:return PANGO_SCALE_XX_LARGE*1.2;
		case 5:return PANGO_SCALE_XX_LARGE*1.2*1.2;
		case 6:return PANGO_SCALE_XX_LARGE*1.2*1.2*1.2;
		case 7:return PANGO_SCALE_XX_LARGE*1.2*1.2*1.2*1.2;
	}
	return PANGO_SCALE_MEDIUM;
}
// terminal_screen_get_restart_command: GSList built by prepend, so reversed
export function terminalScreenRestartCommand(s:{customCommand:readonly string[]|null;customTitle:string|null;directory:string|null;hold:boolean}):string[]{
	const result:string[]=[];
	const prepend=(v:string)=>result.unshift(v);
	if(s.customCommand!==null){prepend('-e');prepend(s.customCommand.join(' '));}
	if(s.customTitle!==null){prepend('--title');prepend(s.customTitle);}
	if(s.directory!==null){prepend('--working-directory');prepend(s.directory);}
	if(s.hold)prepend('--hold');
	return result;
}
// gtk_rgb_to_hsv / gtk_hsv_to_rgb (gtk/gtkhsv.c)
export function gtkRgbToHsv(r:number,g:number,b:number):[number,number,number]{
	const max=Math.max(r,g,b),min=Math.min(r,g,b),v=max;
	const s=max!==0?(max-min)/max:0;
	let h=0;
	if(s!==0){
		const delta=max-min;
		if(r===max)h=(g-b)/delta;
		else if(g===max)h=2+(b-r)/delta;
		else h=4+(r-g)/delta;
		h/=6;if(h<0)h+=1;else if(h>1)h-=1;
	}
	return [h,s,v];
}
export function gtkHsvToRgb(h:number,s:number,v:number):[number,number,number]{
	if(s===0)return [v,v,v];
	let hue=h*6;if(hue===6)hue=0;
	const i=Math.trunc(hue),f=hue-i,p=v*(1-s),q=v*(1-s*f),t=v*(1-s*(1-f));
	switch(i){
		case 0:return [v,t,p];case 1:return [q,v,p];case 2:return [p,v,t];
		case 3:return [p,q,v];case 4:return [t,p,v];default:return [v,p,q];
	}
}
// The random hue/saturation pick of terminal_screen_update_colors (color-background-vary).
export function terminalScreenVaryBackground(bg:RGBA,random:(lo:number,hi:number)=>number):{red:number;green:number;blue:number}{
	const [,sat,value]=gtkRgbToHsv(bg.red,bg.green,bg.blue);
	const hue=random(0,1);
	let min:number,max:number;
	if(sat<=SATURATION_WINDOW){min=0;max=2*SATURATION_WINDOW;}
	else if(sat>=1-SATURATION_WINDOW){min=1-2*SATURATION_WINDOW;max=1;}
	else{min=sat-SATURATION_WINDOW;max=sat+SATURATION_WINDOW;}
	const [red,green,blue]=gtkHsvToRgb(hue,random(min,max),value);
	return {red,green,blue};
}
// GdkRGBA to vte::color::rgb (uint16 truncation)
export const rgbFromRGBA=(c:{red:number;green:number;blue:number}):Rgb=>({red:Math.trunc(c.red*65535),green:Math.trunc(c.green*65535),blue:Math.trunc(c.blue*65535)});
// terminal_preferences_get_color
export function preferenceColor(value:CloneValue|undefined):RGBA|undefined{
	return typeof value==='string'&&value!==''?parseRGBA(value):undefined;
}

export class TerminalScreen extends GtkOverlay {
	readonly screenId:ScreenId;
	readonly terminal:TerminalWidget;
	readonly swin:GtkScrolledWindow;
	private readonly host:TerminalScreenHost;
	private readonly preferences:TerminalScreenPreferences;
	private loader:TerminalImageLoader|null=null;
	private loaderImageSize='';
	private loaderSignal?:number;
	private tabLabel:GtkLabel|null=null;
	private tabButton:GtkButton|null=null;
	private relaunchBar:GtkInfoBar|null=null;
	private readonly backgroundColor={red:0,green:0,blue:0,alpha:1};
	private readonly sessionId:number;
	private pid=-1;
	private workingDirectory:string;
	private customCommand:readonly string[]|null=null;
	private customTitle:string|null=null;
	private initialTitle:string|null=null;
	private customFgColor:string|null=null;
	private customBgColor:string|null=null;
	private customTitleColor:string|null=null;
	private dynamicTitleMode=TERMINAL_TITLE_DEFAULT;
	private hold=false;
	private hasRandomBgColor=false;
	private contentsChangedId?:ReturnType<typeof setTimeout>;
	private activityTimeoutId?:ReturnType<typeof setTimeout>;
	private activityResizeTime=0;
	private hints:TerminalGeometryHints={baseWidth:0,baseHeight:0,minWidth:0,minHeight:0,widthInc:0,heightInc:0};
	private toplevel:TerminalScreenWindow|null=null;
	private childExited=false;
	private foreground=false;
	private requestId=0;
	private readonly replyWaiters=new Map<number,(value:unknown)=>void>();
	private readonly cleanup:(()=>void)[]=[];
	private closed=false;
	private pasteSink:HTMLTextAreaElement|null=null;
	private pasteFallbackTimer?:ReturnType<typeof setTimeout>;
	private awaitingNativePaste=false;
	constructor(attr:ScreenOpen,columns:number,rows:number,host:TerminalScreenHost){
		// terminal_screen_init
		super({visible:true,hexpand:true,vexpand:true});
		this.host=host;this.preferences=host.preferences;this.screenId=attr.screenId;
		this.sessionId=attr.sessionId;
		this.workingDirectory=attr.workingDirectory;
		Object.assign(this.element.style,{width:'100%',height:'100%',minWidth:'0',minHeight:'0'});
		const terminal=this.terminal=new TerminalWidget(host,host.clipboard,columns,rows);
		terminal.connect('child-exited',(_t,status)=>this.vteChildExited(status as number));
		terminal.connect('context-menu',()=>this.vteGetContextMenu());
		terminal.connect('selection-changed',()=>this.vteSelectionChanged());
		terminal.connect('window-title-changed',()=>this.vteWindowTitleChanged());
		terminal.connect('resize-window',(_t,w,h)=>this.vteResizeWindow(w as number,h as number));
		terminal.connect('paste-selection-request',()=>this.pastePrimary());
		terminal.connect('paste-clipboard-request',()=>this.pasteClipboard());
		terminal.connect('paste-text-request',(_t,text)=>{this.pasteText(text as string);return true;});
		terminal.connect('bell',()=>this.urgentBell());
		terminal.connect('preference-set',(_t,name,value)=>this.preferences.set(name as string,value as CloneValue));
		terminal.connect('increase-font-size',(_t,d)=>{const win=this.toplevel;if(win)win.setZoomLevel(Math.max(TERMINAL_ZOOM_LEVEL_MINIMUM,Math.min(TERMINAL_ZOOM_LEVEL_MAXIMUM,win.getZoomLevel()+(d as number))));this.updateFont();});
		terminal.connect('activate-key',(_t,e)=>this.toplevel?.activateKey?.(e as KeyboardEvent)??false);
		// PTY wiring: one screen = one screenId on the worker
		terminal.connect('commit',(_t,bytes)=>{if(!this.closed)host.send('screen-input',{screenId:this.screenId,bytes:bytes as Uint8Array});});
		terminal.connect('pty-size',(_t,size)=>{
			const s=size as {rows:number;columns:number;pixelWidth:number;pixelHeight:number};
			if(!this.closed)host.send('screen-size',{screenId:this.screenId,rows:s.rows,columns:s.columns,pixelWidth:s.pixelWidth,pixelHeight:s.pixelHeight});
		});
		// VteTerminal::current-directory-uri-changed: tell the worker the OSC 7 directory
		terminal.connect('current-directory-uri-changed',()=>{if(this.pid>=0)void this.queryWorkingDirectory();});
		terminal.connect('encoding-changed',()=>this.setProperty('encoding',this.terminal.getEncoding()));
		terminal.connect('selection-reading',(_t,enabled)=>{if(!this.closed)host.send('screen-read-enabled',{screenId:this.screenId,enabled:enabled as boolean});});
		const scrollbar=Number(this.preferences.get('scrolling-bar'));
		this.swin=new GtkScrolledWindow({visible:true,hexpand:true,vexpand:true,'hscrollbar-policy':'never',
			'vscrollbar-policy':scrollbar!==TERMINAL_SCROLLBAR_NONE?'always':'never',
			'propagate-natural-width':true,'propagate-natural-height':true});
		this.swin.add(terminal);
		this.add(this.swin);
		this.cleanup.push(this.preferences.connect(name=>this.preferencesChanged(name)));
		// apply current settings
		this.updateBindingBackspace();
		this.updateBindingDelete();
		this.updateBindingAmbiguousWidth();
		this.updateEncoding();
		this.updateFont();
		this.updateMiscBell();
		this.updateMiscCursorBlinks();
		this.updateMiscCursorShape();
		this.updateMiscMouseAutohide();
		this.updateMiscRewrapOnResize();
		this.updateScrollingBar();
		this.updateScrollingLines();
		this.updateScrollingOnOutput();
		this.updateScrollingOnKeystroke();
		this.updateKineticScrolling();
		this.updateTextBlinkMode();
		this.updateWordChars();
		this.updateBackground();
		this.updateColors();
		this.updateSixel();
		// last, connect contents-changed to avoid a race with updates above
		terminal.connect('contents-changed',()=>this.vteWindowContentsChanged());
		terminal.connect('size-allocate',()=>this.vteWindowContentsResized());
		terminal.connect('draw',()=>this.draw());
		const styleUpdated=()=>this.updateColors();
		document.addEventListener('vgtk:theme-changed',styleUpdated);
		this.cleanup.push(()=>document.removeEventListener('vgtk:theme-changed',styleUpdated));
		// terminal_screen_new
		if(attr.customCommand!==null)this.setCustomCommand(attr.customCommand);
		if(attr.title!==null)this.setCustomTitle(attr.title);
		if(attr.initialTitle!==null)this.initialTitle=attr.initialTitle;
		this.dynamicTitleMode=attr.dynamicTitleMode??TERMINAL_TITLE_DEFAULT;
		this.hold=attr.hold;
		terminal.setSize(columns,rows);
		if(attr.colorText!==null)this.customFgColor=attr.colorText;
		if(attr.colorBg!==null)this.customBgColor=attr.colorBg;
		if(attr.colorText!==null||attr.colorBg!==null)this.updateColors();
		if(attr.colorTitle!==null)this.customTitleColor=attr.colorTitle;
	}
	private pref(name:string):CloneValue|undefined{return this.preferences.get(name);}
	private bool(name:string):boolean{return Boolean(this.pref(name));}
	private num(name:string):number{return Number(this.pref(name)??0);}
	// TerminalWidget under its upstream field name for window.view.ts
	get widget():TerminalWidget{return this.terminal;}
	// The toplevel as terminal-screen.c sees it. A subclass maps another
	// window class onto TerminalScreenWindow (terminal.view.ts does).
	protected adaptWindow(win:object|null):TerminalScreenWindow|null{return win as TerminalScreenWindow|null;}
	setToplevel(window:object|null):void{
		const win=this.adaptWindow(window);
		if(win===this.toplevel)return;
		this.toplevel=win;
		// terminal_screen_init runs update_scrolling_bar before the screen
		// is realized, so it never resizes the window; a new tab must not
		// force its own default grid onto a mapped window (an 80x24 tab
		// made the window 817 px wide, a column wider than the wasm one)
		this.updateFont();this.updateColors();this.updateScrollingBar(false);
	}
	getToplevel():TerminalScreenWindow|null{return this.toplevel;}

	// Worker messages for this screen.
	receive(message:WorkerMessage):void{
		switch(message.type){
			case 'screen-pty-ready':{const p=message.payload as {pid:number;erase?:number};this.pid=p.pid;this.childExited=false;this.terminal.setTtyErase(p.erase);this.terminal.setHasPty(true);break;}
			case 'screen-data':this.terminal.feed((message.payload as {bytes:Uint8Array}).bytes);break;
			case 'screen-child-exit':this.childExited=true;this.terminal.emit('child-exited',(message.payload as {status:number}).status);break;
			// terminal_screen_vte_eof
			case 'screen-eof':this.terminal.setHasPty(false);if(!this.hold)this.destroy();break;
			case 'screen-working-directory':{
				const p=message.payload as {request:number;path:string|null};
				if(p.path!==null)this.workingDirectory=p.path;
				this.replyWaiters.get(p.request)?.(this.workingDirectory);this.replyWaiters.delete(p.request);break;
			}
			case 'screen-foreground-process':{
				const p=message.payload as {request:number;foreground:boolean};
				this.foreground=p.foreground;this.replyWaiters.get(p.request)?.(p.foreground);this.replyWaiters.delete(p.request);break;
			}
			// terminal_screen_spawn_async_cb / launch_child error path
			case 'screen-error':this.host.showError('Failed to execute child',(message.payload as {message:string}).message);break;
		}
	}

	// terminal_screen_draw: terminal_image_loader_load at device pixels,
	// painted under the VTE canvas, whose background is drawn with the
	// shading alpha (the OVER compositing of the VTE surface on the image)
	private draw():void{
		const canvas=this.terminal.canvas;
		if(!this.loader){
			if(canvas.style.backgroundImage){canvas.style.backgroundImage='';canvas.style.backgroundSize='';}
			this.loaderImageSize='';return;
		}
		const scale=canvas.ownerDocument.defaultView?.devicePixelRatio||1;
		const width=Math.round(scale*canvas.clientWidth),height=Math.round(scale*canvas.clientHeight);
		const key=width+'x'+height;
		if(key===this.loaderImageSize)return;
		const image=this.loader.load(width,height);
		if(!image)return;
		const source=document.createElement('canvas');
		source.width=image.width;source.height=image.height;
		source.getContext('2d')?.putImageData(pixbufToImageData(image),0,0);
		this.loaderImageSize=key;
		canvas.style.backgroundImage='url('+source.toDataURL()+')';
		canvas.style.backgroundSize=canvas.clientWidth+'px '+canvas.clientHeight+'px';
		canvas.style.backgroundRepeat='no-repeat';
	}
	// terminal_screen_preferences_changed
	private preferencesChanged(name:string):void{
		if(name.startsWith('background-'))this.updateBackground();
		else if(name==='binding-backspace')this.updateBindingBackspace();
		else if(name==='binding-delete')this.updateBindingDelete();
		else if(name==='binding-ambiguous-width')this.updateBindingAmbiguousWidth();
		else if(name==='cell-width-scale'||name==='cell-height-scale')this.updateFont();
		else if(name.startsWith('color-'))this.updateColors();
		else if(name.startsWith('font-'))this.updateFont();
		else if(name.startsWith('misc-bell'))this.updateMiscBell();
		else if(name==='misc-cursor-blinks')this.updateMiscCursorBlinks();
		else if(name==='misc-cursor-shape')this.updateMiscCursorShape();
		else if(name==='misc-mouse-autohide')this.updateMiscMouseAutohide();
		else if(name==='misc-rewrap-on-resize')this.updateMiscRewrapOnResize();
		else if(name==='scrolling-bar'||name==='overlay-scrolling')this.updateScrollingBar();
		else if(name==='scrolling-lines'||name==='scrolling-unlimited')this.updateScrollingLines();
		else if(name==='scrolling-on-output')this.updateScrollingOnOutput();
		else if(name==='scrolling-on-keystroke')this.updateScrollingOnKeystroke();
		else if(name==='kinetic-scrolling')this.updateKineticScrolling();
		else if(name==='text-blink-mode')this.updateTextBlinkMode();
		else if(name.startsWith('title-'))this.updateTitle();
		else if(name==='word-chars')this.updateWordChars();
		else if(name==='misc-tab-position')this.updateLabelOrientation();
		else if(name==='enable-sixel')this.updateSixel();
	}
	private parseTitle(title:string|null):string{
		return terminalScreenParseTitle(title,this.sessionId,()=>this.getWorkingDirectory(),()=>this.terminal.getWindowTitle());
	}
	private titleState():TitleState{
		const initial=this.pref('title-initial');
		return {customTitle:this.customTitle,initialTitle:this.initialTitle,dynamicTitleMode:this.dynamicTitleMode,
			titleMode:this.num('title-mode'),titleInitial:typeof initial==='string'?initial:null,
			vteTitle:this.terminal.getWindowTitle(),parse:t=>this.parseTitle(t)};
	}
	// TerminalScreen:title
	getTitleProperty():string{return terminalScreenTitleProperty(this.titleState());}
	// terminal_screen_update_background
	private updateBackground():void{
		if(this.loader){
			if(this.loaderSignal!==undefined)this.loader.disconnect(this.loaderSignal);
			this.loaderSignal=undefined;this.loader=null;
		}
		const mode=this.num('background-mode');
		let alpha:number;
		if(mode===TERMINAL_BACKGROUND_TRANSPARENT)alpha=this.num('background-darkness');
		else if(mode===TERMINAL_BACKGROUND_IMAGE){
			const readFile=this.host.readFile;
			if(readFile){
				const loader=this.loader=terminalImageLoaderGet(terminalPreferencesViewFor(this.preferences as PreferenceStore),path=>readFile.call(this.host,path));
				// the image arrives after its file read: paint it then
				this.loaderSignal=loader.connect('changed',()=>{this.loaderImageSize='';this.draw();this.terminal.queueRedraw();});
			}else console.warn('Terminal screen: no guest file reader for the background image');
			alpha=this.num('background-image-shading');
		}else alpha=1;
		this.loaderImageSize='';
		this.backgroundColor.alpha=alpha;
		this.terminal.setColorBackground(rgbFromRGBA(this.backgroundColor),alpha);
		this.draw();this.terminal.queueRedraw();
	}
	private updateBindingBackspace():void{this.terminal.setBackspaceBinding(terminalScreenBindingVte(this.num('binding-backspace')));}
	private updateBindingDelete():void{this.terminal.setDeleteBinding(terminalScreenBindingVte(this.num('binding-delete')));}
	private updateBindingAmbiguousWidth():void{
		this.terminal.setCjkAmbiguousWidth(this.num('binding-ambiguous-width')===TERMINAL_AMBIGUOUS_WIDTH_BINDING_NARROW?1:2);
	}
	private updateEncoding():void{const e=this.pref('encoding');this.setEncoding(typeof e==='string'?e:null);}
	// GtkStyleContext color / background-color of the toplevel (GTK_STATE_FLAG_ACTIVE)
	private themeColors():{fg:RGBA|undefined;bg:RGBA|undefined}{
		const element=this.toplevel?.window.element??this.element;
		if(!element.isConnected)return {fg:undefined,bg:undefined};
		const style=getComputedStyle(element);
		return {fg:parseRGBA(style.color),bg:parseRGBA(style.backgroundColor)};
	}
	// terminal_screen_update_colors
	updateColors():void{
		const palette:Rgb[]=[];
		let validPalette=false;
		const paletteStr=this.pref('color-palette');
		if(typeof paletteStr==='string'){
			const colors=paletteStr.split(';');
			let n=0;
			for(;n<16&&n<colors.length;n++){
				const c=parseRGBA(colors[n]);
				if(!c){console.warn('Unable to parse color "'+colors[n]+'".');break;}
				palette.push(rgbFromRGBA(c));
			}
			validPalette=n===16;
		}
		const useTheme=this.bool('color-use-theme'),varyBg=this.bool('color-background-vary');
		let fg:RGBA|undefined,bg:RGBA|undefined,hasFg:boolean,hasBg:boolean;
		if(this.customFgColor===null){
			fg=preferenceColor(this.pref('color-foreground'));hasFg=fg!==undefined;
			if(useTheme||!hasFg){fg=this.themeColors().fg;hasFg=fg!==undefined;}
		}else{fg=parseRGBA(this.customFgColor);hasFg=fg!==undefined;}
		if(this.customBgColor===null){
			bg=preferenceColor(this.pref('color-background'));hasBg=bg!==undefined;
			if(useTheme||!hasBg){bg=this.themeColors().bg;hasBg=bg!==undefined;}
			const base=bg??{red:0,green:0,blue:0,alpha:1};
			if(varyBg&&!this.hasRandomBgColor){
				const c=terminalScreenVaryBackground(base,(lo,hi)=>lo+Math.random()*(hi-lo));
				Object.assign(this.backgroundColor,c);
				// it seems that random color may not be generated on the first run
				if(c.red!==0&&c.green!==0&&c.blue!==0)this.hasRandomBgColor=true;
			}else if(!varyBg){
				Object.assign(this.backgroundColor,{red:base.red,green:base.green,blue:base.blue});
				this.hasRandomBgColor=false;
			}
		}else{
			bg=parseRGBA(this.customBgColor);hasBg=bg!==undefined;
			// preserve the alpha value which is responsible for transparency
			if(bg)Object.assign(this.backgroundColor,{red:bg.red,green:bg.green,blue:bg.blue});
		}
		if(validPalette){
			this.terminal.setColors(hasFg&&fg?rgbFromRGBA(fg):null,hasBg?rgbFromRGBA(this.backgroundColor):null,palette);
		}else{
			this.terminal.setDefaultColors();
			console.warn('One of the terminal colors was not parsed successfully. The default palette has been applied.');
		}
		this.terminal.setColorBackground(rgbFromRGBA(this.backgroundColor),this.backgroundColor.alpha);
		if(!this.bool('color-cursor-use-default')){
			const cf=preferenceColor(this.pref('color-cursor-foreground'));this.terminal.setColorCursorForeground(cf?rgbFromRGBA(cf):null);
			const cc=preferenceColor(this.pref('color-cursor'));this.terminal.setColorCursor(cc?rgbFromRGBA(cc):null);
		}
		if(!this.bool('color-selection-use-default')){
			const sf=preferenceColor(this.pref('color-selection'));this.terminal.setColorHighlightForeground(sf?rgbFromRGBA(sf):null);
			const sb=preferenceColor(this.pref('color-selection-background'));this.terminal.setColorHighlight(sb?rgbFromRGBA(sb):null);
		}
		let boldUseDefault=this.bool('color-bold-use-default'),bold:RGBA|undefined;
		if(!boldUseDefault){bold=preferenceColor(this.pref('color-bold'));boldUseDefault=bold===undefined;}
		// the meaning of NULL for bold color changed in vte 0.52: see bug #15019
		this.terminal.setColorBold(boldUseDefault||!bold?null:rgbFromRGBA(bold));
		this.terminal.setBoldIsBright(this.bool('color-bold-is-bright'));
	}
	private updateMiscBell():void{this.terminal.setAudibleBell(this.bool('misc-bell'));}
	private updateMiscCursorBlinks():void{this.terminal.setCursorBlinkMode(this.bool('misc-cursor-blinks')?'on':'off');}
	private updateMiscCursorShape():void{this.terminal.setCursorShape(terminalScreenCursorShape(this.num('misc-cursor-shape')));}
	private updateMiscMouseAutohide():void{this.terminal.setMouseAutohide(this.bool('misc-mouse-autohide'));}
	// VTE >= 0.58 always rewraps; upstream only sets it for older VTE
	private updateMiscRewrapOnResize():void{}
	private updateScrollingLines():void{this.terminal.setScrollbackLines(this.bool('scrolling-unlimited')?-1:this.num('scrolling-lines'));}
	private updateScrollingOnOutput():void{this.setScrollOnOutput(this.bool('scrolling-on-output'));}
	private updateScrollingOnKeystroke():void{this.terminal.setScrollOnKeystroke(this.bool('scrolling-on-keystroke'));}
	// enable-fallback-scrolling / scroll-unit-is-pixels: VTE 0.76 kinetic
	// scrolling needs GTK touchpad scroll events with pixel deltas; the
	// model scrolls by rows (mouse.ts), so the preference has no effect.
	private updateKineticScrolling():void{}
	private updateTextBlinkMode():void{this.terminal.setTextBlinkMode(terminalScreenTextBlinkMode(this.num('text-blink-mode')));}
	// terminal_screen_update_title
	private updateTitle():void{
		this.notify('title');
		this.syncTabLabel();
		const templates=[this.customTitle,this.initialTitle,this.pref('title-initial')];
		// %d and %D read /proc/<pid>/cwd: refresh from the worker, then renotify
		if(this.pid>=0&&!this.terminal.getCurrentDirectoryUri()&&templates.some(t=>typeof t==='string'&&/%[dD]/.test(t))){
			const before=this.workingDirectory;
			void this.queryWorkingDirectory().then(dir=>{if(dir!==before){this.notify('title');this.syncTabLabel();}});
		}
	}
	private updateWordChars():void{const w=this.pref('word-chars');if(typeof w==='string')this.terminal.setWordCharExceptions(w);}
	// relaunch_bar_response
	private relaunchBarResponse(bar:GtkInfoBar,responseId:number,checkbox:GtkCheckButton):void{
		if(responseId===GTK_RESPONSE_YES){this.launchChild();this.focus();}
		else if(checkbox.getProperty<boolean>('active'))this.preferences.set('misc-show-relaunch-dialog',false);
		bar.destroy();if(this.relaunchBar===bar)this.relaunchBar=null;
	}
	// terminal_screen_vte_child_exited
	private vteChildExited(status:number):void{
		const showRelaunchDialog=this.bool('misc-show-relaunch-dialog');
		if(!this.hold){this.destroy();return;}
		if(!showRelaunchDialog)return;
		const bar=new GtkInfoBar({visible:true,'message-type':'info','show-close-button':true});
		bar.addButton('_Relaunch',GTK_RESPONSE_YES);
		const content=bar.getContentArea();
		content.add(new GtkLabel({label:terminalScreenChildExitMessage(status),visible:true}));
		const checkbox=new GtkCheckButton({label:'Do _not ask me again','use-underline':true,visible:true});
		content.add(checkbox);
		bar.connect('response',(_b,id)=>this.relaunchBarResponse(bar,id as number,checkbox));
		bar.setProperty('halign','fill');
		bar.setProperty('valign','start');
		this.relaunchBar?.destroy();this.relaunchBar=bar;
		this.addOverlay(bar);
		bar.showAll();
	}
	// terminal_screen_vte_get_context_menu
	private vteGetContextMenu():GtkMenu|null{
		return (this.emit('get-context-menu') as GtkMenu|null|undefined)??null;
	}
	// terminal_screen_vte_selection_changed
	private vteSelectionChanged():void{
		if(this.bool('misc-copy-on-select')&&this.terminal.getHasSelection())this.copyClipboard();
		this.emit('selection-changed');
	}
	private vteWindowTitleChanged():void{this.updateTitle();}
	// terminal_screen_vte_resize_window
	private vteResizeWindow(width:number,height:number):void{
		const win=this.toplevel;
		if(!win||!win.isRealized()||win.isMaximizedOrFullscreen())return;
		this.terminal.setSize(width,height);
		if(win.getActive()===this)this.forceResizeWindow(win,width,height);
	}
	private labelForeground():RGBA|undefined{
		return this.tabLabel?.element.isConnected?parseRGBA(getComputedStyle(this.tabLabel.element).color):undefined;
	}
	// terminal_screen_reset_activity_timeout
	private resetActivityTimeout():void{
		this.activityTimeoutId=undefined;
		if(!this.tabLabel)return;
		this.restoreTabLabelColor();
		const active=preferenceColor(this.pref('tab-activity-color')),fg=this.labelForeground();
		if(active&&fg){
			// calculate color between fg and active color
			this.setTabLabelColor({red:(active.red+fg.red)/2,green:(active.green+fg.green)/2,blue:(active.blue+fg.blue)/2,alpha:1});
		}
	}
	private restoreTabLabelColor():void{
		let label:RGBA|undefined;
		if(this.customTitleColor===null)this.setTabLabelColor(null);
		else if((label=parseRGBA(this.customTitleColor)))this.setTabLabelColor(label);
	}
	// contents_changed_idle
	private contentsChangedIdle():void{
		this.contentsChangedId=undefined;
		const now=Math.floor(Date.now()/1000);
		if(!this.tabLabel||this.terminal.terminal.focused||now-this.activityResizeTime<=1)return;
		const timeout=this.num('tab-activity-timeout');
		if(timeout<1)return;
		const color=preferenceColor(this.pref('tab-activity-color'));
		if(color)this.setTabLabelColor(color);
		else this.restoreTabLabelColor();
		if(this.activityTimeoutId!==undefined)clearTimeout(this.activityTimeoutId);
		this.activityTimeoutId=setTimeout(()=>this.resetActivityTimeout(),timeout*1000);
	}
	// terminal_screen_vte_window_contents_changed: don't react on each change
	private vteWindowContentsChanged():void{
		if(this.contentsChangedId===undefined)this.contentsChangedId=setTimeout(()=>this.contentsChangedIdle(),1000);
	}
	// avoid a content changed when the window is resized
	private vteWindowContentsResized():void{this.activityResizeTime=Math.floor(Date.now()/1000);}
	// terminal_screen_update_label_orientation
	private updateLabelOrientation():void{
		const label=this.tabLabel;if(!label)return;
		const position=this.num('misc-tab-position');
		let angle:number,ellipsize:string;
		if(position===GTK_POS_TOP||position===GTK_POS_BOTTOM){
			angle=0;ellipsize='end';
			label.setProperty('halign','start');label.setProperty('valign','center');
			// reset size request, ellipsize works now
			label.setSizeRequest(-1,-1);
		}else{
			angle=position===GTK_POS_LEFT?90:270;ellipsize='none';
			label.setProperty('halign','center');label.setProperty('valign','start');
			// set a minimum height of 30px, because ellipsize does not work
			label.setSizeRequest(-1,30);
		}
		label.setProperty('angle',angle);label.setProperty('ellipsize',ellipsize);
		label.parent?.setProperty('orientation',angle===0?'horizontal':'vertical');
	}
	// terminal_screen_urgent_bell
	private urgentBell():void{
		if(this.bool('misc-bell-urgent'))this.toplevel?.setUrgencyHint(true);
	}
	// terminal_screen_set_custom_command
	private setCustomCommand(command:readonly string[]|null):void{
		this.customCommand=command&&command.length?[...command]:null;
	}
	// terminal_screen_set_tab_label_color (null: gtk_label_set_attributes NULL)
	private setTabLabelColor(color:RGBA|null):void{
		const label=this.tabLabel;if(!label)return;
		if(!color){label.setAttributes(null);return;}
		const attrs=new PangoAttrList();
		attrs.insert(pangoAttrForegroundNew(Math.trunc(color.red*65535),Math.trunc(color.green*65535),Math.trunc(color.blue*65535)));
		label.setAttributes(attrs);
	}
	// g_object_bind_property title -> label -> tooltip-text
	private syncTabLabel():void{
		const label=this.tabLabel;if(!label)return;
		const title=this.getTitleProperty();
		label.setProperty('label',title);
		label.setProperty('tooltip-text',title);
	}
	// terminal_screen_unsafe_paste_dialog_new
	private unsafePasteDialogNew(text:string):{dialog:GtkDialog;buffer:GtkTextBuffer;combo:GtkComboBoxText}{
		const parent=this.toplevel?.window??null;
		const buffer=new GtkTextBuffer();
		const tv=new GtkTextView({buffer,visible:true,'cursor-visible':true,monospace:true,'top-margin':6,'bottom-margin':6,'right-margin':6,'left-margin':6});
		const sw=new GtkScrolledWindow({visible:true,'min-content-width':300,'min-content-height':200,vexpand:true});
		const dialog=new GtkDialog({title:'Warning: Potentially Unsafe Paste',modal:true});
		Object.assign(dialog.getActionArea().element.style,{padding:'6px 10px 10px 10px',boxSizing:'border-box'});
		const infobar=new GtkInfoBar({visible:true});
		const box=new GtkBox({orientation:'vertical',spacing:8,visible:true});
		const label=new GtkLabel({label:terminalScreenUnsafePasteMessage(text),wrap:true,visible:true});
		infobar.getContentArea().add(label);
		box.add(infobar);
		dialog.getContentArea().setBorderWidth(0);
		dialog.getContentArea().add(box);
		dialog.addButton('_Cancel',GTK_RESPONSE_CANCEL);
		const paste=dialog.addButton('_Paste',GTK_RESPONSE_YES);
		dialog.setDefaultResponse(GTK_RESPONSE_YES);
		const parentW=parent?.element.clientWidth??0,parentH=parent?.element.clientHeight??0;
		const clamp=(v:number,lo:number,hi:number)=>Math.trunc(Math.min(hi,Math.max(lo,v)));
		dialog.setDefaultSize(clamp(parentW*0.75,300,1050),clamp(parentH*0.75,200,700));
		sw.add(tv);box.add(sw);
		const combo=new GtkComboBoxText({visible:true});
		for(const t of disableUnsafePastDialogTexts)combo.appendText(t);
		combo.setProperty('active',0);
		box.add(combo);
		buffer.setText(text);
		paste.grabFocus();
		return {dialog,buffer,combo};
	}
	// terminal_screen_paste_unsafe_text
	private async pasteUnsafeText(text:string,originalClipboard:'clipboard'|'primary'):Promise<void>{
		const {dialog,buffer,combo}=this.unsafePasteDialogNew(text);
		// don't hide the drop-down terminal
		if(this.toplevel?.isDropDown())this.toplevel.dropdownIgnoreNextFocusOutEvent?.();
		const mount=this.host.mountTransient;
		if(!mount){dialog.destroy();throw Error('Unsafe paste dialog needs ViewContext.mountTransient');}
		const response=await new Promise<number>(resolve=>{
			let release:(()=>void)|undefined;
			const id=dialog.connect('response',(_d,r)=>{dialog.disconnect(id);release?.();resolve(r as number);});
			release=mount.call(this.host,dialog);
			dialog.present();
		});
		if(response===GTK_RESPONSE_YES){
			// pasting through VTE keeps bracketed paste mode; upstream sets the
			// clipboard to the edited text, pastes it and restores the original
			const resText=buffer.getText();
			this.terminal.pasteText(resText);
			const active=combo.getActiveText();
			const i=disableUnsafePastDialogTexts.indexOf(active??'');
			switch(i<0?disableUnsafePastDialogTexts.length:i){
				case DISABLE_PASTE_DIALOG_NOT:break;
				case DISABLE_PASTE_DIALOG_5:disablePasteDialogTemporarily=true;setTimeout(()=>{disablePasteDialogTemporarily=false;},300*1000);break;
				case DISABLE_PASTE_DIALOG_15:disablePasteDialogTemporarily=true;setTimeout(()=>{disablePasteDialogTemporarily=false;},900*1000);break;
				case DISABLE_PASTE_DIALOG_RESTART:disablePasteDialogUntilRestart=true;break;
				case DISABLE_PASTE_DIALOG_PERMANENT:this.preferences.set('misc-show-unsafe-paste-dialog',false);break;
			}
		}
		dialog.destroy();
	}
	// enable-sixel: VTE 0.76.6 is built without -Dsixel=true for wasm, so
	// vte_terminal_set_enable_sixel is a no-op there as well.
	private updateSixel():void{}

	// terminal_screen_launch_child: the worker spawns the first child when
	// the first screen-size arrives; a relaunch after a held exit asks it again.
	launchChild():void{
		if(this.childExited&&!this.closed){this.childExited=false;this.host.send('screen-relaunch',{screenId:this.screenId});}
	}
	getCustomTitle():string|null{return this.customTitle;}
	setCustomTitle(title:string|null):void{
		if(this.customTitle===title)return;
		this.customTitle=title!==null&&title!==''?title:null;
		this.notify('custom-title');
		this.updateTitle();
	}
	getSize():{columns:number;rows:number}{return {columns:this.terminal.getColumnCount(),rows:this.terminal.getRowCount()};}
	setSize(columns:number,rows:number):void{this.terminal.setSize(columns,rows);}
	getGeometry():{charWidth:number;charHeight:number;xpad:number;ypad:number}{
		const b=this.terminal.getStyleBorder();
		return {charWidth:this.terminal.getCharWidth(),charHeight:this.terminal.getCharHeight(),xpad:b.left+b.right,ypad:b.top+b.bottom};
	}
	private static rect(widget:GtkWidget):{width:number;height:number}{
		const r=widget.element.getBoundingClientRect();return {width:Math.round(r.width),height:Math.round(r.height)};
	}
	private static natural(widget:GtkWidget):{width:number;height:number}{
		return {width:widget.getPreferredWidth().natural,height:widget.getPreferredHeight().natural};
	}
	// terminal_screen_set_window_geometry_hints
	setWindowGeometryHints(window:object):void{
		const win=this.adaptWindow(window),grid=this.terminal.grid;
		if(!win)return;
		if(!grid||!win.isRealized())return;
		const vbox=win.getVbox();
		this.hints=terminalScreenGeometryHints(grid.metrics,this.getSize(),TerminalScreen.natural(vbox),TerminalScreen.rect(vbox),TerminalScreen.rect(win.window));
		win.window.setGeometryHints(this.hints);
	}
	// terminal_screen_force_resize_window. Before the window maps, the
	// requisition comes from the GTK child tree measured with the VTE at its
	// provisional allocation (the wasm terminal's first-map geometry,
	// PORT_STATUS.md matched captures); afterwards from live allocations.
	forceResizeWindow(window:object,columns:number,rows:number):void{
		const win=this.adaptWindow(window),grid=this.terminal.grid;if(!win||!grid)return;
		// before window-show the toplevel is not laid out, so there is no
		// requisition to measure; the set_default_size of these early calls
		// is overwritten by the one window-show makes before the map anyway
		if(!win.isMapped()&&win.window.element.hidden)return;
		if(win.isMapped()){
			this.setWindowGeometryHints(win);
			const request=terminalScreenForceResizeWindow(grid.metrics,grid.styleBorder,columns,rows,this.getSize(),
				TerminalScreen.natural(win.getVbox()),TerminalScreen.natural(this.terminal));
			win.window.resize(request.width,request.height);
			return;
		}
		const w=win.window,vbox=win.getVbox(),drawing=this.terminal,canvas=drawing.canvas,scrolled=this.swin;
		// VTE first realizes at its minimum before force_resize_window
		// requests the saved grid. Derive the provisional allocation
		// from the actual themed widgets, not the captured dimensions.
		const minimum=grid.requisition(2,1);
		// Pre-map requisition measures the actual GTK child tree before
		// any host percentage allocation. Do not let the browser's
		// provisional WM client size become VTE's natural request.
		const chain:GtkWidget[]=[];
		for(let node:GtkWidget|undefined=drawing;node;node=node.parent){chain.push(node);if(node===vbox)break;}
		const premap=chain.map(n=>n.element);
		const allocationStyles=premap.map(e=>({width:e.style.width,height:e.style.height}));
		for(const e of premap){e.style.width='';e.style.height='';}
		const measureDrawing=(size:{width:number;height:number})=>{
			drawing.premapSize=size;
			scrolled.getPreferredWidth();scrolled.getPreferredHeight();
		};
		measureDrawing(minimum);
		const scrollbar=this.num('scrolling-bar')!==TERMINAL_SCROLLBAR_NONE&&!this.bool('overlay-scrolling')&&scrolled.getProperty('vscrollbar-policy')!=='never';
		const scroll=scrollbar?scrolled.getVscrollbar():undefined;
		// GtkScrollbar realizes its themed gadget requisition after
		// attachment. Query it before measuring the parent, not after.
		const scrollWidth=scroll?.getPreferredWidth().natural??0;
		const scrollHeight=scroll?.getPreferredHeight().natural??0;
		// vertical chrome: the vbox siblings of the notebook (menubar,
		// toolbar) plus any container between the vbox child and this screen
		let menuHeight=0;
		for(let child:GtkWidget=this,parent=this.parent;parent;child=parent,parent=parent.parent){
			menuHeight+=Math.max(0,parent.getPreferredHeight().natural-child.getPreferredHeight().natural);
			if(parent===vbox)break;
		}
		const initial=w.getProvisionalGeometry();
		const provisional=allocateGrid(grid.metrics,grid.styleBorder,
			Math.max(minimum.width,initial.contentAllocation.width-scrollWidth-(scroll?parseFloat(scrolled.element.style.columnGap)||0:0)),
			Math.max(minimum.height,initial.contentAllocation.height-menuHeight));
		const terminalRequest=grid.requisition(provisional.columns,provisional.rows);
		measureDrawing(terminalRequest);
		const measured=w.getProvisionalGeometry();
		this.hints=terminalScreenGeometryHints(grid.metrics,provisional,measured.contentRequisition,
			initial.contentAllocation,initial.windowAllocation);
		const request=terminalScreenForceResizeWindow(grid.metrics,grid.styleBorder,columns,rows,
			provisional,measured.contentRequisition,terminalRequest);
		drawing.premapSize=undefined;
		premap.forEach((e,i)=>Object.assign(e.style,allocationStyles[i]));
		canvas.style.minWidth='0';canvas.style.minHeight='0';
		scrolled.getPreferredWidth();scrolled.getPreferredHeight();
		w.setGeometryHints(this.hints);
		w.resize(request.width,request.height);
		Object.assign(w.element.style,{width:'100%',height:'100%'});
		w.element.dataset.terminalGeometry=JSON.stringify({minimum,initial,provisional,terminalRequest,measured,hints:this.hints,request,scrollWidth,scrollHeight,menuHeight});
	}
	getTitle():string{return terminalScreenGetTitle(this.titleState());}
	// terminal_screen_get_working_directory: OSC 7 URI first (bug #13902),
	// else the last /proc/<pid>/cwd answer from the worker.
	getWorkingDirectory():string{
		const uri=this.terminal.getCurrentDirectoryUri();
		if(uri!==null){
			const file=gFilenameFromUri(uri);
			if(file)this.workingDirectory=new TextDecoder().decode(file.filename);
		}
		return this.workingDirectory;
	}
	queryWorkingDirectory():Promise<string>{
		const dir=this.getWorkingDirectory(),uri=this.terminal.getCurrentDirectoryUri();
		const uriDirectory=uri!==null?dir:null;
		if(this.pid<0||this.closed)return Promise.resolve(dir);
		const request=++this.requestId;
		return new Promise(resolve=>{
			this.replyWaiters.set(request,v=>resolve(v as string));
			this.host.send('screen-get-working-directory',{screenId:this.screenId,request,currentDirectory:uriDirectory});
		});
	}
	setWorkingDirectory(directory:string):void{this.workingDirectory=directory;}
	hasSelection():boolean{return this.terminal.getHasSelection();}
	copyClipboard():void{this.terminal.copyClipboardFormat('text');}
	copyClipboardHtml():void{this.terminal.copyClipboardFormat('html');}
	private async pasteFrom(selection:'clipboard'|'primary'):Promise<void>{
		const text=await this.host.clipboard.readText(selection);
		if(this.bool('misc-show-unsafe-paste-dialog')&&terminalScreenIsTextUnsafe(text)&&!disablePasteDialogTemporarily&&!disablePasteDialogUntilRestart)
			await this.pasteUnsafeText(text,selection);
		else this.terminal.pasteText(text);
	}
	pasteText(text:string):void{
		if(!this.terminal.getInputEnabled())return;
		if(this.bool('misc-show-unsafe-paste-dialog')&&terminalScreenIsTextUnsafe(text)&&!disablePasteDialogTemporarily&&!disablePasteDialogUntilRestart)
			void this.pasteUnsafeText(text,'clipboard').catch(e=>console.error('Terminal screen:',e));
		else this.terminal.pasteText(text);
	}
	// Firefox opens a floating "Paste" permission popup when navigator.clipboard.readText()
	// is called from a keydown handler. Focusing a hidden textarea before letting Ctrl+Shift+V
	// run its default action triggers Firefox's native "Paste without formatting" event with
	// synchronous clipboardData and no permission prompt.
	prepareNativePaste():boolean{
		if(!this.terminal.getInputEnabled())return false;
		let sink=this.pasteSink;
		if(!sink){
			sink=document.createElement('textarea');
			sink.setAttribute('aria-hidden','true');
			sink.tabIndex=-1;
			Object.assign(sink.style,{position:'fixed',left:'-9999px',top:'0',width:'1px',height:'1px',opacity:'0',pointerEvents:'none',padding:'0',border:'0',margin:'0'});
			sink.addEventListener('paste',e=>{
				if(!this.awaitingNativePaste)return;
				e.preventDefault();e.stopPropagation();
				this.finishNativePaste(e.clipboardData?.getData('text/plain'));
			});
			sink.addEventListener('input',()=>{if(this.pasteSink)this.pasteSink.value='';});
			this.element.append(sink);
			this.pasteSink=sink;
		}
		if(this.pasteFallbackTimer!==undefined){clearTimeout(this.pasteFallbackTimer);this.pasteFallbackTimer=undefined;}
		this.awaitingNativePaste=true;
		sink.value='';
		this.terminal.setSuppressFocusEvents(true);
		sink.focus({preventScroll:true});
		this.pasteFallbackTimer=setTimeout(()=>{
			this.pasteFallbackTimer=undefined;
			if(!this.awaitingNativePaste)return;
			this.finishNativePaste(undefined,true);
		},50);
		return true;
	}
	private finishNativePaste(text:string|undefined,fallback=false):void{
		this.awaitingNativePaste=false;
		if(this.pasteFallbackTimer!==undefined){clearTimeout(this.pasteFallbackTimer);this.pasteFallbackTimer=undefined;}
		if(this.pasteSink)this.pasteSink.value='';
		if(!this.closed){
			this.terminal.canvas.focus({preventScroll:true});
			this.terminal.setSuppressFocusEvents(false);
			if(fallback)this.pasteClipboard();
			else if(text!==undefined)this.pasteText(text);
		}
	}
	// terminal_screen_paste_clipboard
	pasteClipboard():void{this.pasteFrom('clipboard').catch(e=>console.error('Terminal screen:',e));}
	// terminal_screen_paste_primary
	pastePrimary():void{this.pasteFrom('primary').catch(e=>console.error('Terminal screen:',e));}
	selectAll():void{this.terminal.selectAll();}
	reset(clear:boolean):void{
		this.terminal.reset(true,clear);
		if(clear)this.terminal.searchSetRegex(null,0);
	}
	getRestartCommand():string[]{
		return terminalScreenRestartCommand({customCommand:this.customCommand,customTitle:this.customTitle,directory:this.getWorkingDirectory(),hold:this.hold});
	}
	resetActivity():void{
		if(this.activityTimeoutId!==undefined){clearTimeout(this.activityTimeoutId);this.activityTimeoutId=undefined;}
		if(this.tabLabel)this.restoreTabLabelColor();
	}
	// terminal_screen_get_tab_label
	getTabLabel():GtkBox{
		const hbox=new GtkBox({orientation:'horizontal',spacing:0,visible:true});
		hbox.setBorderWidth(2);
		const label=this.tabLabel=new GtkLabel({label:'',visible:true,'margin-start':2,'has-tooltip':true});
		hbox.packStart(label,true,true,0);
		const button=this.tabButton=new GtkButton({relief:'none','focus-on-click':false,'can-focus':false,
			'tooltip-text':'Close this tab',halign:'center',valign:'center',visible:true});
		hbox.add(button);
		button.connect('clicked',()=>this.emit('close-tab-request'));
		const image=new GtkImage({'icon-name':'window-close-symbolic','pixel-size':16,visible:true});
		button.add(image);
		hbox.showAll();
		this.updateLabelOrientation();
		const bindClose=()=>button.setVisible(this.bool('misc-tab-close-buttons'));
		bindClose();
		this.cleanup.push(this.preferences.connect(name=>{if(name==='misc-tab-close-buttons')bindClose();}));
		if(this.customTitleColor!==null)this.setCustomTitleColor(this.customTitleColor);
		else this.syncTabLabel();
		return hbox;
	}
	focus():void{this.terminal.grabFocus();}
	getEncoding():string{return this.terminal.getEncoding();}
	setEncoding(charset:string|null):void{
		const effective=charset!=null&&charset!==''?charset:(this.host.defaultCharset?.()??'UTF-8');
		if(!this.terminal.setEncoding(effective))console.warn('Failed to set encoding '+effective);
	}
	searchSetGregex(regex:VteRegex|null,wrapAround:boolean):void{
		this.terminal.searchSetRegex(regex,0);
		this.terminal.searchSetWrapAround(wrapAround);
	}
	searchHasGregex():boolean{return this.terminal.searchGetRegex()!==null;}
	searchFindNext():void{this.terminal.searchFindNext();}
	searchFindPrevious():void{this.terminal.searchFindPrevious();}
	// terminal_screen_update_scrolling_bar
	updateScrollingBar(resize=true):void{
		const scrollbar=this.num('scrolling-bar'),overlay=this.bool('overlay-scrolling');
		const win=this.toplevel;
		let grid={columns:0,rows:0};
		if(this.element.isConnected&&win?.isRealized())grid=this.getSize();
		const visibility=win?win.getScrollbarVisibility():Visibility.Default;
		const swin=this.swin;
		if(visibility===Visibility.Default){
			if(scrollbar===TERMINAL_SCROLLBAR_LEFT)swin.setPlacement('top-right');
			else if(scrollbar!==TERMINAL_SCROLLBAR_NONE)swin.setPlacement('top-left');
			swin.setProperty('vscrollbar-policy',scrollbar!==TERMINAL_SCROLLBAR_NONE?'always':'never');
		}else if(visibility===Visibility.Hide){
			// gtk_widget_hide (scrollbar): vgtk shows its range by policy, so
			// hide it by policy (the allocation then excludes it, as in GTK)
			swin.setProperty('vscrollbar-policy','never');
		}else{
			swin.setPlacement(scrollbar===TERMINAL_SCROLLBAR_LEFT?'top-right':'top-left');
			swin.setProperty('vscrollbar-policy','always');
		}
		swin.setProperty('overlay-scrolling',overlay);
		if(resize&&win&&grid.columns>0&&grid.rows>0)this.forceResizeWindow(win,grid.columns,grid.rows);
	}
	// terminal_screen_update_font
	updateFont():void{
		const win=this.toplevel;
		const resizeOnZoom=this.bool('misc-resize-on-zoom');
		let fontName:string|null=null;
		if(win&&win.getFont()!==null)fontName=win.getFont();
		else if(this.bool('font-use-system'))fontName=this.host.systemMonospaceFont();
		else{const f=this.pref('font-name');fontName=typeof f==='string'?f:null;}
		let fontChange=false;
		if(fontName!==null){
			const old=this.terminal.getFont();
			fontChange=old===null||!fontDescriptionEqual(fontName,old);
			this.terminal.setAllowBold(this.bool('font-allow-bold'));
			this.terminal.setFont(fontName);
		}
		let scale=1;
		if(win){
			if(fontChange)win.setZoomLevel(TERMINAL_ZOOM_LEVEL_DEFAULT);
			scale=terminalScreenFontScale(win.getZoomLevel());
		}
		this.terminal.setFontScale(scale);
		this.terminal.setCellWidthScale(this.num('cell-width-scale')||1);
		this.terminal.setCellHeightScale(this.num('cell-height-scale')||1);
		// update window geometry if required: not needed for drop-down, optional when only zoomed in/out
		if((fontChange||resizeOnZoom)&&win&&!win.isDropDown()&&this.hints.widthInc>0&&this.hints.heightInc>0){
			const a=TerminalScreen.rect(win.window);
			const gridW=Math.trunc((a.width-this.hints.baseWidth)/this.hints.widthInc);
			const gridH=Math.trunc((a.height-this.hints.baseHeight)/this.hints.heightInc);
			this.forceResizeWindow(win,gridW,gridH);
		}
	}
	getInputEnabled():boolean{return this.terminal.getInputEnabled();}
	setInputEnabled(enabled:boolean):void{this.terminal.setInputEnabled(enabled);}
	getScrollOnOutput():boolean{return this.terminal.getScrollOnOutput();}
	setScrollOnOutput(enabled:boolean):void{this.terminal.setScrollOnOutput(enabled);}
	// vte_terminal_write_contents_sync (VTE_WRITE_DEFAULT); window.view.ts
	// sends the bytes with save-contents to its chosen guest file
	saveContents():Uint8Array{return this.terminal.writeContentsSync();}
	hasForegroundProcess():boolean{return this.pid!==-1&&!this.childExited&&this.foreground;}
	queryForegroundProcess():Promise<boolean>{
		if(this.pid===-1||this.childExited||this.closed)return Promise.resolve(false);
		const request=++this.requestId;
		return new Promise(resolve=>{
			this.replyWaiters.set(request,v=>resolve(Boolean(v)));
			this.host.send('screen-has-foreground-process',{screenId:this.screenId,request});
		});
	}
	feedText(text:string):void{this.terminal.feedChild(text);}
	getCustomFgColor():string|null{return this.customFgColor;}
	getCustomBgColor():string|null{return this.customBgColor;}
	getCustomTitleColor():string|null{return this.customTitleColor;}
	setCustomTitleColor(color:string|null):void{
		this.customTitleColor=null;
		let label:RGBA|undefined;
		if(color===null)this.setTabLabelColor(null);
		else if((label=parseRGBA(color))){this.customTitleColor=color;this.setTabLabelColor(label);}
	}
	sendSignal(signum:number):void{
		if(this.pid<=0||signum<1||signum>31)return;
		this.host.send('screen-send-signal',{screenId:this.screenId,signum});
	}
	// window.view.ts keeps the widget action entries in its own accel map
	// and calls them with screen.widget; a TerminalAccelGroup is connected here.
	widgetAppendAccels(group:unknown):void{
		const g=group as Partial<TerminalAccelGroup>|null;
		if(typeof g?.connectActionEntries==='function')g.connectActionEntries(actionEntries,this.terminal);
	}
	override destroy():void{
		if(!this.closed){this.closed=true;this.host.send('screen-close',{screenId:this.screenId});}
		if(this.activityTimeoutId!==undefined)clearTimeout(this.activityTimeoutId);
		if(this.contentsChangedId!==undefined)clearTimeout(this.contentsChangedId);
		if(this.pasteFallbackTimer!==undefined)clearTimeout(this.pasteFallbackTimer);
		this.pasteSink?.remove();this.pasteSink=null;
		for(const c of this.cleanup.splice(0))c();
		for(const resolve of this.replyWaiters.values())resolve(undefined);
		this.replyWaiters.clear();
		super.destroy();
	}
}
// pango_font_description_equal on the parsed fields
function fontDescriptionEqual(a:string,b:string):boolean{
	const key=(s:string)=>JSON.stringify(parseFontDescriptionFields(s));
	return key(a)===key(b);
}
function parseFontDescriptionFields(s:string){
	const d=parseFontDescription(s);
	return [d.families.map(f=>f.toLowerCase()),d.size,d.absolute,d.weight,d.style,d.stretch];
}

// Process-level page state the screens share: the preference snapshot from
// the worker (terminal_preferences_get in the page realm), the worker
// channel, the clipboard and reply routing for open-uri. The view entry
// (window.view.ts) creates one per port instance and passes it every
// incoming message first; receive returns true when it consumed it.
export interface TerminalViewHostOptions {
	hostName?:()=>string;
	systemMonospaceFont?:()=>string|null;
	// worker read-file + reply (background image); g_get_charset of the guest
	readFile?:(path:string)=>Promise<Uint8Array>;
	defaultCharset?:()=>string;
}
export class TerminalViewHost implements TerminalScreenHost {
	readonly preferences:TerminalScreenPreferences;
	readonly clipboard:TerminalClipboard;
	private readonly values=new Map<string,CloneValue>();
	private readonly handlers=new Set<(name:string)=>void>();
	private readonly replies=new Map<number,{resolve:(v:CloneValue|undefined)=>void;reject:(e:Error)=>void}>();
	private request=0;
	private readonly ctx:ViewContext;
	private readonly options:TerminalViewHostOptions;
	mountTransient?:(dialog:GtkDialog)=>()=>void;
	readFile?:(path:string)=>Promise<Uint8Array>;
	constructor(ctx:ViewContext,options:TerminalViewHostOptions={}){
		this.ctx=ctx;this.options=options;
		const values=this.values,handlers=this.handlers;
		this.preferences={
			get:name=>values.get(name),
			set:(name,value)=>ctx.send('preference-set',{name,value} satisfies ViewToWorker['preference-set']),
			connect:handler=>{handlers.add(handler);return ()=>{handlers.delete(handler);};},
		};
		const missing=()=>Promise.reject(Error('Shared GTK clipboard unavailable'));
		this.clipboard={
			readText:selection=>ctx.clipboard?ctx.clipboard.readText(selection):missing(),
			writeText:(selection,text)=>ctx.clipboard?ctx.clipboard.writeText(selection,text):missing(),
		};
		if(ctx.mountTransient)this.mountTransient=dialog=>ctx.mountTransient!(dialog);
		if(options.readFile)this.readFile=options.readFile;
	}
	receive(message:ProgramMessage):boolean{
		const m=message as WorkerMessage;
		switch(m.type){
			case 'preferences':{
				const values=(m.payload as {values:Record<string,CloneValue>}).values;
				for(const [name,value] of Object.entries(values)){
					const old=this.values.get(name);this.values.set(name,value);
					if(old!==value)for(const h of [...this.handlers])h(name);
				}
				return true;
			}
			case 'preference-changed':{
				const p=m.payload as {name:string;value:CloneValue};
				this.values.set(p.name,p.value);
				for(const h of [...this.handlers])h(p.name);
				return true;
			}
			case 'reply':{
				const p=m.payload as {request:number;value?:CloneValue;error?:string};
				const r=this.replies.get(p.request);if(!r)return false;
				this.replies.delete(p.request);
				if(p.error!==undefined)r.reject(Error(p.error));else r.resolve(p.value);
				return true;
			}
		}
		return false;
	}
	send<K extends keyof ViewToWorker>(type:K,payload:ViewToWorker[K]):void{this.ctx.send(type,payload as unknown as CloneValue);}
	hostName():string{return this.options.hostName?.()??'localhost';}
	systemMonospaceFont():string|null{return this.options.systemMonospaceFont?.()??null;}
	defaultCharset():string{return this.options.defaultCharset?.()??'UTF-8';}
	openUri(uri:string):Promise<void>{
		const request=++this.request;
		return new Promise<void>((resolve,reject)=>{
			this.replies.set(request,{resolve:()=>resolve(),reject});
			this.send('open-uri',{uri,request});
		});
	}
	// xfce_dialog_show_error (libxfce4ui): "Error" message dialog, Close button
	showError(message:string,secondary:string):void{
		const dialog=new GtkMessageDialog({title:'Error','message-type':'error',buttons:'close',text:message,'secondary-text':secondary,modal:true});
		const mount=this.mountTransient;
		if(!mount){console.error(message+': '+secondary);return;}
		const release=mount(dialog);
		dialog.connect('response',()=>{release();dialog.destroy();});
		dialog.present();
	}
	dispose():void{
		this.handlers.clear();
		for(const r of this.replies.values())r.reject(Error('Terminal view closed'));
		this.replies.clear();
	}
}
