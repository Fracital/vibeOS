// xfce4-terminal 1.2.0 (bcc92696) terminal/terminal-widget.c and
// terminal/terminal-regex.h, plus the VteTerminal GTK widget API
// (VTE 0.76.6 src/vtegtk.cc, widget.cc) that TerminalWidget subclasses.
// SPDX-License-Identifier: GPL-2.0-or-later (terminal-widget.c),
// GPL-3.0-or-later (terminal-regex.h), LGPL-3.0-or-later (VTE glue).
//
// The VTE model, parser, drawing and input live in vte/*.ts. VteTerminalWidget
// is the GtkWidget half of vtegtk.cc: the GtkDrawingArea, GtkScrollable,
// the vte_terminal_* setters terminal-screen.c calls, and DOM event routing.
//
// Skipped from terminal-widget.c:
// - terminal_widget_finalize: utempter records do not exist in the guest
//   (wasm build has no HAVE_LIBUTEMPTER); pcre2 code objects are RegExps.
// - terminal_widget_set_property / connect / disconnect_accelerators:
//   the accel group belongs to window.view.ts; it reads actionEntries and
//   calls the callbacks with this widget (terminalWidgetGetActionEntries).
// - terminal_widget_commit: replaced by the commit counter in
//   VteTerminalWidget.send, same purpose (did VTE write to the child).
import {GtkDrawingArea} from '../../vgtk/widgets/misc';
import type {GtkScrollable} from '../../vgtk/widgets/scrolledWindow';
import type {GtkAdjustment} from '../../vgtk/widgets/adjustment';
import {GtkMenuItem,GtkSeparatorMenuItem,type GtkMenu} from '../../vgtk/widgets/menu';
import type {GtkWidget} from '../../vgtk/widgets/widget';
import {dragDestSet,type LocalDrop} from '../../vgtk/widgets/drag';
import {getGuestPageText} from '../../vgtk/theme/guestText';
import {parseFontDescription} from '../../vgtk/theme/fontDescription';
import {Terminal,EraseBinding,CursorShape,CursorBlinkMode} from './vte/vte.ts';
import {GtkSettings} from '../../vgtk/widgets/settings';
import {vteRegexNewForMatch,pcre2Compile,pcre2Match,PCRE2_CASELESS,PCRE2_MULTILINE,PCRE2_UTF,PCRE2_NO_UTF_CHECK,PCRE2_ERROR_NOMATCH,
	type VteRegex,type Pcre2Code} from './vte/regex.ts';
import {TerminalKeyboard,type TerminalClipboard,type ClipboardSelection} from './vte/keyboard.ts';
import {TerminalMouse,type MousePoint} from './vte/mouse.ts';
import {modifiers,SHIFT,ALT,CONTROL} from './vte/keymap.ts';
import {WidgetGrid} from './vte/widget-grid.ts';
import {VteDrawingArea} from './vte/widget-drawing-area.ts';
import {VteScrollAdjustment} from './vte/scroll-adjustment.ts';
import type {GuestFontLayouts} from './vte/fonts-pangocairo.ts';
import type {FontStyle} from './vte/drawing-cairo.ts';
import type {PtySize} from './vte/pty.ts';
import {DEFAULT_BG,DEFAULT_FG} from './vte/color-triple.ts';
import {BOLD_FG,HIGHLIGHT_FG,HIGHLIGHT_BG,CURSOR_BG,CURSOR_FG,type Rgb} from './vte/palette.ts';

// terminal-widget.h
export const TARGET_URI_LIST=0,TARGET_UTF8_STRING=1,TARGET_TEXT=2,TARGET_COMPOUND_TEXT=3,TARGET_STRING=4,
	TARGET_TEXT_PLAIN=5,TARGET_MOZ_URL=6,TARGET_APPLICATION_X_COLOR=7,TARGET_GTK_NOTEBOOK_TAB=8;
export const TERMINAL_WIDGET_ACTION_SCROLL_UP=0,TERMINAL_WIDGET_ACTION_SCROLL_DOWN=1,
	TERMINAL_WIDGET_ACTION_SCROLL_PAGE_UP=2,TERMINAL_WIDGET_ACTION_SCROLL_PAGE_DOWN=3;
// terminal-widget.c PatternType
export const PATTERN_TYPE_NONE=0,PATTERN_TYPE_FULL_HTTP=1,PATTERN_TYPE_HTTP=2,PATTERN_TYPE_EMAIL=3,PATTERN_TYPE_FILE=4;
export type PatternType=0|1|2|3|4;
// terminal-preferences.h TerminalRightClickAction
const TERMINAL_RIGHT_CLICK_ACTION_CONTEXT_MENU=0,TERMINAL_RIGHT_CLICK_ACTION_PASTE_CLIPBOARD=1,TERMINAL_RIGHT_CLICK_ACTION_PASTE_SELECTION=2;
const MAILTO='mailto:';

// terminal-regex.h, verbatim macro text.
const APOS_START_DEF="(?<APOS_START>(?<='))?";
const SCHEME='(?ix: news | telnet | nntp | https? | ftps? | sftp | webcal )';
const USERCHARS='-+.[:alnum:]';
const USER='['+USERCHARS+']+';
const PASSCHARS_CLASS="[-[:alnum:]\\Q,?;.:/!%$^*&~\"#'\\E]";
const PASS='(?x: :'+PASSCHARS_CLASS+'* )?';
const USERPASS='(?:'+USER+PASS+'@)?';
const S4_DEF='(?(DEFINE)(?<S4>(?x: (?: [0-9] | [1-9][0-9] | 1[0-9]{2} | 2[0-4][0-9] | 25[0-5] ) (?! [0-9] ) )))';
const IPV4_DEF=S4_DEF+'(?(DEFINE)(?<IPV4>(?x: (?: (?&S4) \\. ){3} (?&S4) )))';
const S6_DEF='(?(DEFINE)(?<S6>[[:xdigit:]]{1,4})(?<CS6>:(?&S6))(?<S6C>(?&S6):))';
const IPV6_FULL='(?x: (?&S6C){7} (?&S6) )';
const IPV6_LEFT='(?x: : (?&CS6){1,7} )';
const IPV6_MID='(?x: (?! (?: [[:xdigit:]]*: ){8} ) (?&S6C){1,6} (?&CS6){1,6} )';
const IPV6_RIGHT='(?x: (?&S6C){1,7} : )';
const IPV6_NULL='(?x: :: )';
const IPV6V4_FULL='(?x: (?&S6C){6} )';
const IPV6V4_LEFT='(?x: :: (?&S6C){0,5} )';
const IPV6V4_MID='(?x: (?! (?: [[:xdigit:]]*: ){7} ) (?&S6C){1,4} (?&CS6){1,4} ) :';
const IPV6V4_RIGHT='(?x: (?&S6C){1,5} : )';
const IP_DEF=IPV4_DEF+S6_DEF+'(?(DEFINE)(?<IPV6>(?x: (?: '+IPV6_NULL+' | '+IPV6_LEFT+' | '+IPV6_MID+' | '+IPV6_RIGHT+' | '+IPV6_FULL+' | (?: '+IPV6V4_FULL+' | '+IPV6V4_LEFT+' | '+IPV6V4_MID+' | '+IPV6V4_RIGHT+' ) (?&IPV4) ) (?! [.:[:xdigit:]] ) )))';
const HOSTNAMESEGMENTCHARS_CLASS='(?x: [-[:alnum:]] | (?! [[:ascii:]] ) [[:graph:]] )';
const HOSTNAME1='(?x: (?: '+HOSTNAMESEGMENTCHARS_CLASS+'+ \\. )* '+HOSTNAMESEGMENTCHARS_CLASS+'* (?! [0-9] ) '+HOSTNAMESEGMENTCHARS_CLASS+'+ )';
const HOSTNAME2='(?x: (?: '+HOSTNAMESEGMENTCHARS_CLASS+'+ \\.)+ '+HOSTNAME1+' )';
const URL_HOST='(?x: '+HOSTNAME1+' | (?&IPV4) | \\[ (?&IPV6) \\] )';
const EMAIL_HOST='(?x: '+HOSTNAME2+' | \\[ (?: (?&IPV4) | (?&IPV6) ) \\] )';
const N_1_65535='(?x: (?: [1-9][0-9]{0,3} | [1-5][0-9]{4} | 6[0-4][0-9]{3} | 65[0-4][0-9]{2} | 655[0-2][0-9] | 6553[0-5] ) (?! [0-9] ) )';
const PORT='(?x: \\:'+N_1_65535+' )?';
const PATHCHARS_CLASS="[-[:alnum:]\\Q_$.+!*,:;@&=?/~#|%'\\E]";
const PATHTERM_CLASS="[-[:alnum:]\\Q_$+*:@&=/~#|%'\\E]";
const PATHTERM_NOAPOS_CLASS='[-[:alnum:]\\Q_$+*:@&=/~#|%\\E]';
const PATH_INNER_DEF='(?(DEFINE)(?<PATH_INNER>(?x: (?: '+PATHCHARS_CLASS+'* (?: \\( (?&PATH_INNER) \\) | \\[ (?&PATH_INNER) \\] ) )* '+PATHCHARS_CLASS+'* )))';
const PATH_DEF='(?(DEFINE)(?<PATH>(?x: (?: '+PATHCHARS_CLASS+'* (?: \\( (?&PATH_INNER) \\) | \\[ (?&PATH_INNER) \\] ) )* (?: '+PATHCHARS_CLASS+'* (?(<APOS_START>)'+PATHTERM_NOAPOS_CLASS+'|'+PATHTERM_CLASS+') )? )))';
const URLPATH='(?x: /(?&PATH) )?';
const DEFS=APOS_START_DEF+IP_DEF+PATH_INNER_DEF+PATH_DEF;
export const REGEX_URL_AS_IS=DEFS+SCHEME+'://'+USERPASS+URL_HOST+PORT+URLPATH;
export const REGEX_URL_FILE=DEFS+'(?ix: file:/ (?: / (?: '+HOSTNAME1+' )? / )? (?! / ) )(?&PATH)';
export const REGEX_URL_HTTP=DEFS+'(?<!(?:'+HOSTNAMESEGMENTCHARS_CLASS+'|[.]))(?=(?i:www|ftp))'+HOSTNAME1+PORT+URLPATH;
export const REGEX_EMAIL=DEFS+'(?i:mailto:)?'+USER+'@'+EMAIL_HOST;
export const REGEX_NEWS_MAN="(?i:news:|man:|info:|magnet:)[-[:alnum:]\\Q^_{|}~!\"#$%&'()*+,./;:=?`\\E]+";

export interface TerminalRegexPattern {pattern:string;type:PatternType}
export const regexPatterns:readonly TerminalRegexPattern[]=[
	{pattern:REGEX_URL_AS_IS,type:PATTERN_TYPE_FULL_HTTP},
	{pattern:REGEX_URL_HTTP,type:PATTERN_TYPE_HTTP},
	{pattern:REGEX_URL_FILE,type:PATTERN_TYPE_FILE},
	{pattern:REGEX_EMAIL,type:PATTERN_TYPE_EMAIL},
	{pattern:REGEX_NEWS_MAN,type:PATTERN_TYPE_FULL_HTTP},
];
// regex_pcre of terminal_widget_init: pcre2_compile_8 (pattern, ZERO_TERMINATED,
// 0, ...), no compile options; a failure warns and leaves the slot NULL.
let compiledPatterns:(Pcre2Code|null)[]|undefined;
export function terminalRegexPcre():readonly (Pcre2Code|null)[]{
	return compiledPatterns??=regexPatterns.map(p=>{
		try{return pcre2Compile(p.pattern,0);}
		catch(e){console.warn('Failed to compile regex, error code "'+(e instanceof Error?e.message:String(e))+'".');return null;}
	});
}

// GtkTargetEntry targets[] in drop preference order (gtk_drag_dest_find_target).
export const targets:readonly {target:string;info:number}[]=[
	{target:'text/uri-list',info:TARGET_URI_LIST},{target:'text/x-moz-url',info:TARGET_MOZ_URL},
	{target:'UTF8_STRING',info:TARGET_UTF8_STRING},{target:'TEXT',info:TARGET_TEXT},
	{target:'COMPOUND_TEXT',info:TARGET_COMPOUND_TEXT},{target:'STRING',info:TARGET_STRING},
	{target:'text/plain',info:TARGET_TEXT_PLAIN},{target:'application/x-color',info:TARGET_APPLICATION_X_COLOR},
	{target:'GTK_NOTEBOOK_TAB',info:TARGET_GTK_NOTEBOOK_TAB},
];

// XfceGtkActionEntry action_entries[]; window.view.ts connects them to its
// accel group and calls callback(widget) (terminal_widget_connect_accelerators).
export interface TerminalWidgetActionEntry {id:number;accelPath:string;defaultAccelerator:string;menuItemLabelText:string;callback:(widget:TerminalWidget)=>boolean}
export const actionEntries:readonly TerminalWidgetActionEntry[]=[
	{id:TERMINAL_WIDGET_ACTION_SCROLL_UP,accelPath:'<Actions>/terminal-widget/shift-up',defaultAccelerator:'<Shift>Up',menuItemLabelText:'Scroll one line Up',callback:w=>terminalWidgetActionShiftScrollUp(w)},
	{id:TERMINAL_WIDGET_ACTION_SCROLL_DOWN,accelPath:'<Actions>/terminal-widget/shift-down',defaultAccelerator:'<Shift>Down',menuItemLabelText:'Scroll one line Down',callback:w=>terminalWidgetActionShiftScrollDown(w)},
	{id:TERMINAL_WIDGET_ACTION_SCROLL_PAGE_UP,accelPath:'<Actions>/terminal-widget/shift-pageup',defaultAccelerator:'<Shift>Page_Up',menuItemLabelText:'Scroll one Page Up',callback:w=>terminalWidgetActionScrollPageUp(w)},
	{id:TERMINAL_WIDGET_ACTION_SCROLL_PAGE_DOWN,accelPath:'<Actions>/terminal-widget/shift-pagedown',defaultAccelerator:'<Shift>Page_Down',menuItemLabelText:'Scroll one Page Down',callback:w=>terminalWidgetActionScrollPageDown(w)},
];
// terminal_widget_get_action_entries
export function terminalWidgetGetActionEntries():readonly TerminalWidgetActionEntry[]{return actionEntries;}

// GLib helpers used by terminal_widget_drag_data_received and
// terminal_widget_link_clickable, on UTF-8 strings.
const encoder=new TextEncoder(),decoder=new TextDecoder();
// g_shell_quote
export function gShellQuote(text:string):string{return "'"+text.replaceAll("'","'\\''")+"'";}
// g_strescape on bytes; exceptions are copied verbatim.
export function gStrescape(source:Uint8Array,exceptions:ReadonlySet<number>=new Set()):Uint8Array{
	const out:number[]=[];
	const push=(s:string)=>{for(const ch of s)out.push(ch.charCodeAt(0));};
	for(const b of source){
		if(exceptions.has(b)){out.push(b);continue;}
		switch(b){
			case 8:push('\\b');break;case 12:push('\\f');break;case 10:push('\\n');break;
			case 13:push('\\r');break;case 9:push('\\t');break;case 11:push('\\v');break;
			case 92:push('\\\\');break;case 34:push('\\"');break;
			default:
				if(b<0x20||b>=0x7f)push('\\'+(b>>6).toString()+((b>>3)&7).toString()+(b&7).toString());
				else out.push(b);
		}
	}
	return Uint8Array.from(out);
}
// g_uri_list_extract_uris
export function gUriListExtractUris(text:string):string[]{
	const result:string[]=[];
	for(const line of text.split('\n')){
		if(line.startsWith('#'))continue;
		const uri=line.replace(/^[\t\n\v\f\r ]+/,'').replace(/[\t\n\v\f\r ]+$/,'');
		if(uri)result.push(uri);
	}
	return result;
}
function unescapeSegment(text:string,illegal:string):Uint8Array|undefined{
	const out:number[]=[];
	const bytes=encoder.encode(text);
	for(let i=0;i<bytes.length;i++){
		let b=bytes[i];
		if(b===37){
			const hex=String.fromCharCode(bytes[i+1]??0,bytes[i+2]??0);
			if(!/^[0-9A-Fa-f]{2}$/.test(hex))return;
			b=parseInt(hex,16);i+=2;
			if(b===0||illegal.includes(String.fromCharCode(b)))return;
		}
		out.push(b);
	}
	return Uint8Array.from(out);
}
// hostname_validate: labels of ASCII alnum, '-' or non-ASCII, separated by dots.
const hostnameValid=(host:string)=>host.split('.').every((label,i,all)=>(label.length>0||i===all.length-1&&i>0)&&/^[A-Za-z0-9\u0080-￿](?:[-A-Za-z0-9\u0080-￿]*[A-Za-z0-9\u0080-￿])?$|^$/.test(label));
// g_filename_from_uri; the filename is returned as UTF-8 bytes.
export function gFilenameFromUri(uri:string):{filename:Uint8Array;hostname:string|null}|undefined{
	if(!/^file:\//i.test(uri))return;
	let path=uri.slice('file:'.length),hostname:string|null=null;
	if(path.includes('#'))return;
	if(path.startsWith('///'))path=path.slice(2);
	else if(path.startsWith('//')){
		path=path.slice(2);
		const slash=path.indexOf('/');if(slash<0)return;
		const host=unescapeSegment(path.slice(0,slash),'');
		if(!host)return;
		hostname=decoder.decode(host);
		if(!hostnameValid(hostname))return;
		path=path.slice(slash);
	}
	const filename=unescapeSegment(path,'/');
	if(!filename)return;
	return {filename,hostname};
}

// terminal_widget_drag_data_received, minus the GTK selection plumbing:
// returns what to feed to the child, or the color to store.
export interface DragSelectionData {format:number;data:Uint8Array}
export type DragDataResult={feed:Uint8Array[]}|{color:{red:number;green:number;blue:number;alpha:number}}|{notebookTab:true}|{warning:string}|undefined;
const excluded=new Set([0x22,0x5c,...Array.from({length:128},(_,i)=>0x80+i)]);
export function terminalWidgetDragDataReceived(info:number,selection:DragSelectionData):DragDataResult{
	const {format,data}=selection,length=data.length;
	switch(info){
		case TARGET_STRING:case TARGET_UTF8_STRING:case TARGET_COMPOUND_TEXT:case TARGET_TEXT:{
			// gtk_selection_data_get_text converts to UTF-8; empty text feeds nothing.
			return {feed:length?[data]:[]};
		}
		case TARGET_TEXT_PLAIN:
			if(format!==8||length===0)return {warning:'Unable to drop selection of type text/plain to terminal: Wrong format ('+format+') or length ('+length+')'};
			return {feed:[data]};
		case TARGET_MOZ_URL:{
			if(format!==8||length===0||length%2!==0)return {warning:'Unable to drop Mozilla URL on terminal: Wrong format ('+format+') or length ('+length+')'};
			let str='';
			for(let n=0;n<length/2;n++){const u=data[2*n]|data[2*n+1]<<8;if(u===10)break;str+=String.fromCharCode(u);}
			const file=gFilenameFromUri(str);
			return {feed:[file?file.filename:encoder.encode(str),encoder.encode(' ')]};
		}
		case TARGET_URI_LIST:{
			if(format!==8||length===0)return {warning:'Unable to drop URI list on terminal: Wrong format ('+format+') or length ('+length+')'};
			const uris:Uint8Array[]=gUriListExtractUris(decoder.decode(data)).map(uri=>{
				const file=gFilenameFromUri(uri);
				return file?gStrescape(encoder.encode(gShellQuote(decoder.decode(file.filename))),excluded):encoder.encode(uri);
			});
			const joined:number[]=[];
			uris.forEach((u,i)=>{if(i)joined.push(32);joined.push(...u);});
			return {feed:[Uint8Array.from(joined),encoder.encode(' ')]};
		}
		case TARGET_APPLICATION_X_COLOR:
			if(format!==16||length!==8)return {warning:'Received invalid color data: Wrong format ('+format+') or length ('+length+')'};
			// upstream reads data as guchar, so each channel is one byte over 65535
			return {color:{red:data[0]/65535,green:data[1]/65535,blue:data[2]/65535,alpha:1}};
		case TARGET_GTK_NOTEBOOK_TAB:return {notebookTab:true};
	}
	return undefined;
}

// terminal_widget_open_uri: the URI handed to gtk_show_uri_on_window.
export function terminalWidgetUriForType(wlink:string,type:PatternType):string|undefined{
	switch(type){
		case PATTERN_TYPE_FULL_HTTP:case PATTERN_TYPE_FILE:return wlink;
		case PATTERN_TYPE_HTTP:return 'http://'+wlink;
		case PATTERN_TYPE_EMAIL:return wlink.startsWith(MAILTO)?wlink:MAILTO+wlink;
	}
	return undefined;
}
// terminal_widget_link_clickable
export function terminalWidgetLinkClickable(uri:string,type:PatternType,hostName:string):boolean{
	if(type!==PATTERN_TYPE_FILE)return true;
	const file=gFilenameFromUri(uri);
	const hostname=file?.hostname??null;
	if(hostname!==null)return hostname.toLowerCase()==='localhost'||hostname.toLowerCase()===hostName.toLowerCase();
	return true;
}
// terminal_widget_context_menu_copy: strip mailto from links, bug #7909
export function terminalWidgetCopyLinkText(wlink:string):string{return wlink.startsWith(MAILTO)?wlink.slice(MAILTO.length):wlink;}
// The OSC 8 half of terminal_widget_get_link: pcre2_match_8 of every
// regex_pcre on the URI bytes (strlen (uri)), first match wins.
export function terminalWidgetClassifyHyperlink(uri:string):PatternType{
	const subject=Array.from(encoder.encode(uri)),res=terminalRegexPcre();
	for(let i=0;i<res.length;i++){
		const code=res[i];if(!code)continue;
		const rc=pcre2Match(code,subject,subject.length,0,0).rc;
		if(rc>=0)return regexPatterns[i].type;
		if(rc!==PCRE2_ERROR_NOMATCH)console.warn('pcre2_match returned error code "'+rc+'".');
	}
	return PATTERN_TYPE_NONE;
}

// vte_regex_new_for_match/for_search flags terminal-widget.c passes
// (VTE itself adds PCRE2_UTF and PCRE2_NO_UTF_CHECK)
export const terminalWidgetMatchFlags=PCRE2_CASELESS|PCRE2_UTF|PCRE2_NO_UTF_CHECK|PCRE2_MULTILINE;

export type VteCursorShape='block'|'ibeam'|'underline';
export type VteCursorBlinkMode='system'|'on'|'off';
export type VteEraseBinding='AUTO'|'ASCII_BACKSPACE'|'ASCII_DELETE'|'DELETE_SEQUENCE'|'TTY';
// VteTextBlinkMode bit values: FOCUSED 1, UNFOCUSED 2
export type VteTextBlinkMode=0|1|2|3;
export interface WidgetPoint extends MousePoint {clientX:number;clientY:number}

function fontDescriptions(font:string,scale:number):Record<FontStyle,string>{
	const desc=parseFontDescription(font);
	// vte update_font_desc: pango_font_description_set_size (m_font_scale * size), truncated to Pango units
	const units=Math.trunc(scale*Math.round(desc.size*1024)),size=units/1024+(desc.absolute?'px':'');
	const normal=scale===1?font:/(?:\d+(?:\.\d*)?|\.\d+)(?:px)?(\s*(?:[@#]\S*\s*)*)$/.test(font)
		?font.replace(/(?:\d+(?:\.\d*)?|\.\d+)(?:px)?(\s*(?:[@#]\S*\s*)*)$/,size+'$1'):font+' '+size;
	const family=desc.families.join(', '),stretch=desc.stretch==='normal'?'':desc.stretch+' ';
	return {normal,bold:family+' '+stretch+'Bold '+size,
		italic:family+' '+stretch+'Italic '+size,'bold-italic':family+' '+stretch+'Bold Italic '+size};
}

// gdk_cursor_new_from_name names as CSS cursors: the X cursor-font names
// VTE and terminal-widget.c pass (hand2 for links) and the CSS names GDK 3
// takes as they are
const gdkCursorCss:Readonly<Record<string,string>>={hand1:'pointer',hand2:'pointer',xterm:'text',left_ptr:'default',
	watch:'wait',crosshair:'crosshair',question_arrow:'help',fleur:'move'};
export function cursorNameToCss(name:string):string{return gdkCursorCss[name]??name;}

// The GtkWidget half of VteTerminal: GtkScrollable drawing area, the
// vte_terminal_* calls (forwarded to the vte.cc model), the font and
// geometry the model needs from the widget, and the widget.cc events.
export class VteTerminalWidget extends GtkDrawingArea implements GtkScrollable {
	readonly terminal:Terminal;
	readonly keyboard:TerminalKeyboard;
	readonly mouse:TerminalMouse;
	readonly clipboard:TerminalClipboard;
	grid?:WidgetGrid;
	drawing?:VteDrawingArea;
	premapSize?:{width:number;height:number};
	private h:GtkAdjustment|null=null;
	private v:GtkAdjustment|null=null;
	private binding?:VteScrollAdjustment;
	private readonly listeners=new AbortController();
	private blinkTimer?:ReturnType<typeof setInterval>;
	private cursorBlinkState=true;
	private textBlinkState=true;
	private font:string|null=null;
	// m_background_alpha of vte_terminal_set_color_background
	private backgroundAlpha=1;
	private ttyErase:number|undefined;
	private committed=0;
	private pointer?:{clientX:number;clientY:number};
	// apply_mouse_cursor for a hovered hyperlink or regex match: the canvas
	// cursor before it (null while none is applied), and m_match_span as the
	// cell last checked with its match cursor
	private hoverRestore:string|null=null;
	private hoverCell?:string;
	private hoverMatchCursor:string|null=null;
	private disposedWidget=false;
	private pendingFeed:Uint8Array[]=[];
	private pendingFeedBytes=0;
	private feedRaf=0;
	private inDrawFlush=false;
	private suppressFocusEvents=false;
	setSuppressFocusEvents(suppress:boolean):void{this.suppressFocusEvents=suppress;}
	private flushPendingFeed():void{
		if(this.feedRaf){cancelAnimationFrame(this.feedRaf);this.feedRaf=0;}
		if(this.pendingFeedBytes===0)return;
		const chunks=this.pendingFeed;
		this.pendingFeed=[];
		const total=this.pendingFeedBytes;
		this.pendingFeedBytes=0;
		if(chunks.length===1){
			this.terminal.feed(chunks[0]);
			return;
		}
		const merged=new Uint8Array(total);
		let offset=0;
		for(const chunk of chunks){merged.set(chunk,offset);offset+=chunk.length;}
		this.terminal.feed(merged);
	}
	constructor(clipboard:TerminalClipboard,columns=80,rows=24){
		super({visible:true,hexpand:true,vexpand:true,'can-focus':true});
		this.clipboard=clipboard;
		this.terminal=new Terminal(columns,rows,undefined,{
			send:bytes=>this.send(bytes),
			changed:()=>this.queueRepaint(),
			// match_contents_clear: the next motion checks the matches again
			contentsChanged:()=>{this.hoverCell=undefined;this.emit('contents-changed');},
			windowTitleChanged:()=>this.emit('window-title-changed'),
			currentDirectoryUriChanged:()=>this.emit('current-directory-uri-changed'),
			bell:()=>this.emit('bell'),
			// gtk_widget_error_bell: gdk_broadway_display_beep is empty in the wasm build
			beep:()=>{},
			resizeWindow:(c,r)=>this.emit('resize-window',c,r),
			selectionChanged:()=>this.emit('selection-changed'),
			hyperlinkHoverUriChanged:uri=>this.emit('hyperlink-hover-uri-changed',uri??null),
			encodingChanged:()=>this.emit('encoding-changed'),
		});
		const report=(e:unknown)=>console.error('Terminal widget:',e);
		this.keyboard=new TerminalKeyboard(this.terminal,{clipboard,ttyErase:()=>this.ttyErase,error:report,
			changeFontSize:d=>this.emit('increase-font-size',d)});
		const canvas=this.canvas;
		canvas.tabIndex=0;canvas.setAttribute('aria-label','Terminal');
		canvas.style.outline='none';canvas.style.minWidth='0';canvas.style.minHeight='0';
		// VTE sets the xterm text pointer on its widget window
		canvas.style.cursor='text';
		this.mouse=new TerminalMouse(this.terminal,{
			geometry:()=>({cellWidth:this.terminal.cellWidth,cellHeight:this.terminal.cellHeight,usableHeight:this.drawing?.allocation?.usableHeight??0}),
			inputEnabled:()=>this.terminal.inputEnabled,
			pastePrimary:()=>this.keyboard.paste('primary'),copyPrimary:text=>void clipboard.writeText('primary',text).catch(report),
			focus:()=>canvas.focus({preventScroll:true}),
			// no VTE context menu model is set (vte_terminal_set_context_menu)
			contextMenu:()=>false,
			selectionReading:enabled=>this.emit('selection-reading',enabled)});
		// widget_size_allocate (set_allocated_rect) and widget_realize: the
		// draw signal carries the logical allocation, before the grid allocates
		this.connect('draw',(_w,_ctx,width,height)=>{
			const t=this.terminal;
			if(!t.realized){
				t.realized=true;
				// gdk_screen_get_width/height on Broadway: the browser viewport
				const view=canvas.ownerDocument.defaultView;
				t.screenWidth=view?.innerWidth??0;t.screenHeight=view?.innerHeight??0;
			}
			t.setAllocation(width as number,height as number);
		});
		// gtk-cursor-blink (GtkSettings)
		const blink=GtkSettings.getDefault().getProperty<boolean|undefined>('gtk-cursor-blink');
		this.terminal.setBlinkSettings(blink!==false);
		this.installEvents();
		this.restartBlink();
	}
	// vte.cc send_child: every byte for the child goes through ::commit
	protected send(bytes:Uint8Array):void{
		this.committed++;
		this.emit('commit',bytes);
	}
	private syncQueued=false;
	private queueRepaint():void{
		if(!this.syncQueued){
			this.syncQueued=true;
			requestAnimationFrame(()=>{this.syncQueued=false;if(!this.disposedWidget)this.binding?.sync();});
		}
		if(!this.inDrawFlush)this.drawing?.queueDraw();
	}
	// GtkScrollable
	getHadjustment(){return this.h;}
	getVadjustment(){return this.v;}
	setHadjustment(a:GtkAdjustment|null){this.h=a;}
	setVadjustment(a:GtkAdjustment|null){
		if(a===this.v)return;
		this.binding?.dispose();this.v=a;
		this.binding=a?new VteScrollAdjustment(this.terminal,a):undefined;
	}
	syncAdjustment(){this.binding?.sync();}
	// vte.cc widget_measure_width/height: minimum is the 2x1 grid, natural
	// the current grid; premapSize overrides natural while the window
	// measures its first-map requisition (terminal_screen_force_resize_window).
	private preferred(axis:'width'|'height'){
		const minimum=this.grid?.requisition(2,1)[axis]??0;
		const natural=(this.premapSize??this.grid?.requisition())?.[axis]??minimum;
		return {minimum,natural:Math.max(minimum,natural)};
	}
	override getPreferredWidth(){return this.preferred('width');}
	override getPreferredHeight(){return this.preferred('height');}

	private browserLayouts():GuestFontLayouts{
		const measureCanvas=document.createElement('canvas');
		const measureCtx=measureCanvas.getContext('2d')!;
		const toCssFont=(desc:string)=>{
			const tokens=desc.trim().split(/\s+/);
			let size=10,bold=false,italic=false;
			const familyParts:string[]=[];
			for(let i=0;i<tokens.length;i++){
				const tok=tokens[i];
				if(i===tokens.length-1&&/^\d+(?:\.\d+)?(?:px)?$/i.test(tok)){
					size=tok.toLowerCase().endsWith('px')?parseFloat(tok):parseFloat(tok)*96/72;
				}else if(/^bold$/i.test(tok))bold=true;
				else if(/^(italic|oblique)$/i.test(tok))italic=true;
				else if(!/^(regular|normal|medium|book|roman)$/i.test(tok))familyParts.push(tok);
			}
			const rawFamily=familyParts.join(' ')||'Monospace';
			const family=/^monospace$/i.test(rawFamily)?'"DejaVu Sans Mono", monospace':`${JSON.stringify(rawFamily)}, "DejaVu Sans Mono", monospace`;
			return `${italic?'italic ':''}${bold?'700 ':''}${size.toFixed(2)}px ${family}`;
		};
		return {createLayout:overrides=>{
			const cssFont=toCssFont(overrides?.description??'Monospace 10');
			measureCtx.font=cssFont;
			const ref=measureCtx.measureText('Mg');
			const ascentPx=Math.ceil(ref.fontBoundingBoxAscent||ref.actualBoundingBoxAscent||12);
			const descentPx=Math.ceil(ref.fontBoundingBoxDescent||ref.actualBoundingBoxDescent||4);
			const heightPx=Math.max(1,ascentPx+descentPx);
			const hUnits=heightPx*1024,baselineUnits=ascentPx*1024;
			const measureCache=new Map<string,{baseline:number;ink:{x:number;y:number;width:number;height:number};logical:{x:number;y:number;width:number;height:number};missingGlyphs:number}>();
			return {
				measureUnits(text:string){
					const hit=measureCache.get(text);
					if(hit)return hit;
					if(measureCtx.font!==cssFont)measureCtx.font=cssFont;
					const m=measureCtx.measureText(text);
					const w=Math.max(0,Math.round(m.width*1024));
					const res={baseline:baselineUnits,ink:{x:0,y:0,width:w,height:hUnits},logical:{x:0,y:0,width:w,height:hUnits},missingGlyphs:0};
					if(measureCache.size<2048)measureCache.set(text,res);
					return res;
				},
				contextMetrics(){return {ascent:baselineUnits,descent:descentPx*1024,height:hUnits};},
				draw(){},
				drawCanvas(ctx,text,x,baseline,color){
					if(ctx.font!==cssFont)ctx.font=cssFont;
					if(ctx.textBaseline!=='alphabetic')ctx.textBaseline='alphabetic';
					ctx.fillStyle=`rgb(${Math.round(color.red/257)},${Math.round(color.green/257)},${Math.round(color.blue/257)})`;
					ctx.fillText(text,x,baseline);
				},
				dispose(){measureCache.clear();},
			};
		}};
	}

	// vte.cc update_font: rebuild the Pango rasterizer and metrics with the
	// model's font scale and cell scales, then give the model the cell size.
	private updateFont():void{
		if(this.font===null)return;
		const service=getGuestPageText();
		const canvas=this.canvas,t=this.terminal;
		const layouts:GuestFontLayouts=service?{createLayout:overrides=>{
			const layout=(service.createLayout as (o:unknown,node?:Element)=>unknown).call(service,overrides,canvas) as ReturnType<GuestFontLayouts['createLayout']>;
			if(typeof layout.measureUnits!=='function'||typeof layout.contextMetrics!=='function'){
				layout.dispose();throw Error('Native terminal requires raw guest Pango metrics');
			}
			return layout;
		}}:this.browserLayouts();
		const border={left:1,right:1,top:1,bottom:1};
		const grid=new WidgetGrid(canvas,t,layouts,fontDescriptions(this.font,t.fontScale),border,
			size=>this.ptySize(size),undefined,t.cellWidthScale,t.cellHeightScale,false);
		this.drawing?.dispose();
		this.grid=grid;
		const m=grid.metrics;
		t.cellWidthUnscaled=m.font.width;t.cellHeightUnscaled=m.font.ascent+m.font.descent;
		t.cellWidth=m.cellWidth;t.cellHeight=m.cellHeight;
		Object.assign(t.border,grid.styleBorder);t.updateViewExtents();
		this.drawing=new VteDrawingArea(this,grid,()=>({allowBold:t.allowBold,cursorBlinkState:this.cursorBlinkState,
			textBlinkState:this.textBlinkState,backgroundAlpha:this.backgroundAlpha}),()=>{
			this.inDrawFlush=true;
			try{this.flushPendingFeed();}finally{this.inDrawFlush=false;}
		});
		this.queueResize();this.drawing.queueDraw();
		this.emit('char-size-changed',m.cellWidth,m.cellHeight);
	}
	// vte.cc Terminal::set_size from widget_size_allocate ends in
	// gtk_widget_queue_resize_no_redraw: the scrolled window and the
	// notebook pages above re-read the new grid requisition, or a later
	// force_resize_window measures the old grid (a second tab opened the
	// window one column wider than the wasm one)
	private ptySize(size:PtySize):void{this.emit('size-allocate');this.emit('pty-size',size);this.queueResize();}
	private installEvents():void{
		const canvas=this.canvas,signal=this.listeners.signal;
		const point=(event:MouseEvent):WidgetPoint=>{
			const r=canvas.getBoundingClientRect(),b=this.terminal.border;
			return {x:event.clientX-r.x-b.left,y:event.clientY-r.y-b.top,clientX:event.clientX,clientY:event.clientY,
				modifiers:modifiers(event as unknown as Parameters<typeof modifiers>[0])};
		};
		canvas.addEventListener('keydown',e=>{
			this.cursorBlinkState=true;
			// gtk_window_activate_key: toplevel accelerators precede the focus widget
			if(this.emit('activate-key',e)===true){e.preventDefault();e.stopPropagation();return;}
			if(this.keyPressEvent(e)){e.preventDefault();e.stopPropagation();this.drawing?.queueDraw();}
		},{signal});
		canvas.addEventListener('compositionend',e=>{this.keyboard.commitText(e.data);},{signal});
		canvas.addEventListener('paste',e=>{const text=e.clipboardData?.getData('text/plain');if(text!==undefined){e.preventDefault();if(this.emit('paste-text-request',text)!==true)this.keyboard.pasteText(text);}},{signal});
		canvas.addEventListener('focus',()=>{if(this.suppressFocusEvents)return;this.keyboard.focus(true);this.cursorBlinkState=true;this.drawing?.queueDraw();this.emit('focus-in-event');},{signal});
		canvas.addEventListener('blur',()=>{if(this.suppressFocusEvents)return;this.keyboard.focus(false);this.drawing?.queueDraw();this.emit('focus-out-event');},{signal});
		canvas.addEventListener('contextmenu',e=>e.preventDefault(),{signal});
		// gdkevents.c _gdk_event_button_generate: a press of the same button
		// within gtk-double-click-time ms and gtk-double-click-distance px of
		// the last one is GDK_2BUTTON_PRESS, then GDK_3BUTTON_PRESS. A
		// PointerEvent's detail is 0 on pointerdown, so double and triple
		// click never selected a word or a line before.
		let last:{button:number;time:number;x:number;y:number;count:number}|undefined;
		canvas.addEventListener('pointerdown',e=>{
			if(e.button>2)return;
			const settings=GtkSettings.getDefault();
			const time=Number(settings.getProperty('gtk-double-click-time')??400),distance=Number(settings.getProperty('gtk-double-click-distance')??5);
			const near=last&&last.button===e.button&&e.timeStamp-last.time<=time&&Math.abs(e.clientX-last.x)<=distance&&Math.abs(e.clientY-last.y)<=distance;
			const clicks=near&&last!.count<3?last!.count+1:1;
			last={button:e.button,time:e.timeStamp,x:e.clientX,y:e.clientY,count:clicks};
			const button=(e.button+1) as 1|2|3,count=clicks as 1|2|3;
			this.pointer={clientX:e.clientX,clientY:e.clientY};
			const result=this.buttonPressEvent({...point(e),button,count});
			if(result.handled){e.preventDefault();if(result.capture)canvas.setPointerCapture(e.pointerId);}
		},{signal});
		canvas.addEventListener('pointermove',e=>{
			this.pointer={clientX:e.clientX,clientY:e.clientY};
			if(canvas.style.cursor==='none')canvas.style.cursor='text';
			const p=point(e);
			if(this.mouse.motion(p))e.preventDefault();
			this.applyHoverCursor(p);
		},{signal});
		// widget_leave: match_hilite_clear, and the hover cursor goes
		canvas.addEventListener('pointerleave',()=>{this.hoverCell=undefined;this.applyHoverCursor(null);},{signal});
		canvas.addEventListener('pointerup',e=>{if(e.button<3&&this.mouse.release({...point(e),button:(e.button+1) as 1|2|3}))e.preventDefault();},{signal});
		canvas.addEventListener('wheel',e=>{const dy=e.deltaMode===0?e.deltaY/this.terminal.cellHeight:e.deltaY;if(this.mouse.scroll(dy,point(e)))e.preventDefault();},{signal,passive:false});
	}
	// widget.cc key_press: returns whether the event was consumed.
	protected keyPressEvent(event:KeyboardEvent):boolean{
		// vte.cc widget_key_press: hide the pointer while typing (mouse-autohide)
		if(this.terminal.mouseAutohide&&!event.isComposing)this.canvas.style.cursor='none';
		return this.keyboard.keyPress(event);
	}
	// widget.cc button_press: VTE's own handling
	protected buttonPressEvent(event:WidgetPoint&{button:1|2|3;count:1|2|3}):{handled:boolean;capture:boolean}{
		const handled=this.mouse.press(event);
		return {handled,capture:handled};
	}
	// VTE's press, and whether it wrote to the child (::commit) meanwhile
	protected vteButtonPress(event:WidgetPoint&{button:1|2|3;count:1|2|3}):{handled:boolean;committed:boolean}{
		const before=this.committed,handled=this.mouse.press(event);
		return {handled,committed:this.committed!==before};
	}
	// match_hilite_update and apply_mouse_cursor: VTE_HYPERLINK_CURSOR
	// ("pointer") over an OSC 8 hyperlink, else the cursor name of the regex
	// match under the pointer. Without either, the cursor the canvas had
	// before comes back; the default cursor itself is not set here.
	private applyHoverCursor(p:WidgetPoint|null):void{
		const t=this.terminal,style=this.canvas.style;
		let name:string|null=null;
		// do_check_hilite: on the text, not autohidden, not selecting
		if(p&&style.cursor!=='none'&&!t.selection.selecting){
			if(t.allowHyperlink&&t.hyperlinkHoverIdx!==0)name='pointer';
			else{
				const rc=this.rowColFromPoint(p),key=rc?rc.column+':'+rc.row:undefined;
				if(key!==this.hoverCell){
					this.hoverCell=key;
					const match=key?this.matchCheckEvent(p):null;
					this.hoverMatchCursor=match?t.matchCursorName(match.tag)??null:null;
				}
				// a match still at VTE_DEFAULT_CURSOR ("text") keeps the default cursor
				name=key&&this.hoverMatchCursor!=='text'?this.hoverMatchCursor:null;
			}
		}else this.hoverCell=undefined;
		if(name!==null){
			if(this.hoverRestore===null)this.hoverRestore=style.cursor;
			style.cursor=cursorNameToCss(name);
		}else if(this.hoverRestore!==null){
			// an autohidden pointer stays hidden; the motion that shows it again restores the I-beam
			if(style.cursor!=='none')style.cursor=this.hoverRestore;
			this.hoverRestore=null;
		}
	}
	lastPointer():{clientX:number;clientY:number}{
		if(this.pointer)return this.pointer;
		const r=this.canvas.getBoundingClientRect();return {clientX:r.x,clientY:r.y};
	}
	// grid_coords_from_view_coords + grid_coords_visible, or null outside
	rowColFromPoint(p:{x:number;y:number}):{column:number;row:number}|null{
		const t=this.terminal;
		const column=Math.floor(p.x/t.cellWidth),row=t.pixelToRow(p.y);
		if(column<0||column>=t.columns||row<t.firstDisplayedRow()||row>t.lastDisplayedRow())return null;
		return {column,row};
	}
	// the cursor and text blink timers of vte.cc (gtk-cursor-blink-time
	// 1200 ms: a 600 ms cycle for both)
	private restartBlink():void{
		if(this.blinkTimer!==undefined)clearInterval(this.blinkTimer);
		this.blinkTimer=undefined;this.cursorBlinkState=true;this.textBlinkState=true;
		const t=this.terminal;
		if(!t.cursorBlinks&&t.textBlinkMode===0)return;
		this.blinkTimer=setInterval(()=>{
			const textBlinkActive=Boolean(t.textBlinkMode&(t.focused?1:2));
			const cursorBlinkActive=t.cursorBlinks&&t.focused;
			if(!cursorBlinkActive&&!textBlinkActive)return;
			const el=this.drawing?.element;
			if(typeof document!=='undefined'&&document.hidden)return;
			if(!el||!el.isConnected||el.closest('[hidden], .vo-workspace-hidden'))return;
			this.cursorBlinkState=cursorBlinkActive?!this.cursorBlinkState:true;
			this.textBlinkState=textBlinkActive?Math.floor(performance.now()/600)%2===0:true;
			this.drawing?.queueDraw();
		},600);
	}

	// vtegtk.cc API, in the order terminal-screen.c calls it.
	setTtyErase(erase:number|undefined):void{this.ttyErase=erase;}
	setHasPty(hasPty:boolean):void{this.terminal.hasPty=hasPty;}
	setBackspaceBinding(binding:VteEraseBinding):void{this.terminal.setBackspaceBinding(EraseBinding[binding]);}
	setDeleteBinding(binding:VteEraseBinding):void{this.terminal.setDeleteBinding(EraseBinding[binding]);}
	setCjkAmbiguousWidth(width:1|2):void{this.terminal.setCjkAmbiguousWidth(width);}
	setEncoding(charset:string|null):boolean{return this.terminal.setEncoding(charset).ok;}
	getEncoding():string{return this.terminal.getEncoding();}
	setColors(foreground:Rgb|null,background:Rgb|null,palette:readonly Rgb[]):void{
		this.terminal.palette.setColors(foreground??undefined,background??undefined,palette);this.queueRepaint();
	}
	setDefaultColors():void{this.setColors(null,null,[]);}
	private setPaletteEntry(index:number,color:Rgb|null):void{
		const p=this.terminal.palette;
		if(color)p.setColor(index,1,color);else p.resetColor(index,1);
		this.queueRepaint();
	}
	setColorBold(color:Rgb|null):void{this.setPaletteEntry(BOLD_FG,color);}
	setColorForeground(color:Rgb):void{this.setPaletteEntry(DEFAULT_FG,color);}
	// vte set_color_background also takes the alpha (m_background_alpha)
	setColorBackground(color:Rgb,alpha=1):void{this.backgroundAlpha=alpha;this.setPaletteEntry(DEFAULT_BG,color);}
	setColorCursor(color:Rgb|null):void{this.setPaletteEntry(CURSOR_BG,color);}
	setColorCursorForeground(color:Rgb|null):void{this.setPaletteEntry(CURSOR_FG,color);}
	setColorHighlight(color:Rgb|null):void{this.setPaletteEntry(HIGHLIGHT_BG,color);}
	setColorHighlightForeground(color:Rgb|null):void{this.setPaletteEntry(HIGHLIGHT_FG,color);}
	setBoldIsBright(value:boolean):void{this.terminal.setBoldIsBright(value);}
	setAudibleBell(value:boolean):void{this.terminal.setAudibleBell(value);}
	setCursorBlinkMode(mode:VteCursorBlinkMode):void{
		this.terminal.setCursorBlinkMode(mode==='on'?CursorBlinkMode.ON:mode==='off'?CursorBlinkMode.OFF:CursorBlinkMode.SYSTEM);
		this.restartBlink();
	}
	setCursorShape(shape:VteCursorShape):void{
		this.terminal.setCursorShape(shape==='ibeam'?CursorShape.IBEAM:shape==='underline'?CursorShape.UNDERLINE:CursorShape.BLOCK);
	}
	setMouseAutohide(value:boolean):void{
		this.terminal.setMouseAutohide(value);
		if(!value&&this.canvas.style.cursor==='none')this.canvas.style.cursor='text';
	}
	setRewrapOnResize(value:boolean):void{this.terminal.setRewrapOnResize(value);}
	setScrollbackLines(lines:number):void{this.terminal.setScrollbackLines(lines);}
	setScrollOnOutput(value:boolean):void{this.terminal.setScrollOnOutput(value);}
	getScrollOnOutput():boolean{return this.terminal.scrollOnOutput;}
	setScrollOnKeystroke(value:boolean):void{this.terminal.setScrollOnKeystroke(value);}
	setTextBlinkMode(mode:VteTextBlinkMode):void{this.terminal.setTextBlinkMode(mode);this.restartBlink();}
	setWordCharExceptions(exceptions:string):void{this.terminal.setWordCharExceptionsString(exceptions);}
	setAllowBold(value:boolean):void{this.terminal.setAllowBold(value);}
	setAllowHyperlink(value:boolean):void{this.terminal.setAllowHyperlink(value);}
	setEnableSixel(value:boolean):void{this.terminal.setEnableSixel(value);}
	getFont():string|null{return this.font;}
	setFont(font:string):void{if(font===this.font&&this.grid)return;this.font=font;this.updateFont();}
	setFontScale(scale:number):void{if(this.terminal.setFontScale(scale))this.updateFont();}
	getFontScale():number{return this.terminal.fontScale;}
	setCellWidthScale(scale:number):void{if(this.terminal.setCellWidthScale(scale))this.updateFont();}
	setCellHeightScale(scale:number):void{if(this.terminal.setCellHeightScale(scale))this.updateFont();}
	// vte set_size: resize the model and PTY; the widget requisition follows
	setSize(columns:number,rows:number):void{
		const t=this.terminal;
		if(t.columns!==columns||t.rows!==rows){t.setSize(columns,rows);this.emit('pty-size',{columns,rows,pixelWidth:0,pixelHeight:0});}
		this.queueResize();
	}
	getColumnCount():number{return this.terminal.columns;}
	getRowCount():number{return this.terminal.rows;}
	getCharWidth():number{return this.terminal.cellWidth;}
	getCharHeight():number{return this.terminal.cellHeight;}
	getStyleBorder(){return this.grid?.styleBorder??{left:1,right:1,top:1,bottom:1};}
	getHasSelection():boolean{return this.terminal.getHasSelection();}
	// vte_terminal_copy_clipboard_format; the shared clipboard is text
	// only, so VTE_FORMAT_HTML puts its HTML text on the text target
	copyClipboardFormat(format:'text'|'html'):void{
		if(!this.terminal.getHasSelection())return;
		const text=this.terminal.copyClipboardFormat(format);
		this.clipboard.writeText('clipboard',text).catch(e=>console.error('Terminal widget:',e));
	}
	pasteClipboard():void{this.keyboard.paste('clipboard');}
	pastePrimary():void{this.keyboard.paste('primary');}
	pasteText(text:string):void{this.keyboard.pasteText(text);}
	// vte select_all also emits selection-changed and claims PRIMARY
	selectAll():void{this.terminal.selectAll();}
	// vte_terminal_reset
	reset(clearTabstops:boolean,clearHistory:boolean):void{this.terminal.resetFromApi(clearTabstops,clearHistory);}
	searchSetRegex(regex:VteRegex|null,flags=0):void{this.terminal.searchSetRegex(regex??undefined,flags);}
	searchGetRegex():VteRegex|null{return this.terminal.searchGetRegex()??null;}
	searchSetWrapAround(wrap:boolean):void{this.terminal.searchSetWrapAround(wrap);}
	searchFindNext():boolean{return this.terminal.searchFindNext();}
	searchFindPrevious():boolean{return this.terminal.searchFindPrevious();}
	matchAddRegex(regex:VteRegex,flags=0):number{return this.terminal.matchAddRegex(regex,flags);}
	matchRemove(tag:number):void{this.terminal.matchRemove(tag);}
	matchSetCursorName(tag:number,cursor:string):void{this.terminal.matchSetCursorName(tag,cursor);}
	// vte_terminal_match_check_event: row relative to scroll_delta
	matchCheckEvent(p:{x:number;y:number}|null):{match:string;tag:number}|null{
		const rc=p&&this.rowColFromPoint(p);
		if(!rc)return null;
		return this.terminal.matchCheck(rc.column,rc.row-Math.trunc(this.terminal.screen.scrollDelta))??null;
	}
	// vte_terminal_hyperlink_check_event
	hyperlinkCheckEvent(p:{x:number;y:number}|null):string|null{
		const rc=p&&this.rowColFromPoint(p);
		if(!rc)return null;
		return this.terminal.hyperlinkCheck(rc.column,rc.row)??null;
	}
	getInputEnabled():boolean{return this.terminal.inputEnabled;}
	setInputEnabled(enabled:boolean):void{this.terminal.setInputEnabled(enabled);}
	writeContentsSync():Uint8Array{this.flushPendingFeed();return this.terminal.screen.rowData.writeContents();}
	// vte feed_child: does nothing while input is disabled
	feedChild(data:string|Uint8Array):void{this.terminal.feedChild(data);}
	feed(bytes:Uint8Array):void{
		if(bytes.length===0)return;
		this.pendingFeed.push(bytes);
		this.pendingFeedBytes+=bytes.length;
		if(this.pendingFeedBytes>=131072){
			this.flushPendingFeed();
			return;
		}
		// Queue the drawing area first so its rAF flushes pendingFeed and
		// paints in the same frame instead of waiting a second rAF.
		this.drawing?.queueDraw();
		if(!this.feedRaf){
			this.feedRaf=requestAnimationFrame(()=>{
				this.feedRaf=0;
				if(!this.disposedWidget)this.flushPendingFeed();
			});
		}
	}
	getWindowTitle():string{return this.terminal.windowTitle;}
	getCurrentDirectoryUri():string|null{return this.terminal.currentDirectoryUri||null;}
	queueRedraw():void{this.drawing?.queueDraw();}
	override dispose():void{
		if(this.disposedWidget)return;this.disposedWidget=true;
		if(this.feedRaf){cancelAnimationFrame(this.feedRaf);this.feedRaf=0;}
		this.pendingFeed=[];this.pendingFeedBytes=0;
		this.listeners.abort();if(this.blinkTimer!==undefined)clearInterval(this.blinkTimer);
		this.mouse.dispose();this.drawing?.dispose();
		this.setVadjustment(null);this.setHadjustment(null);super.dispose();
	}
}

export interface TerminalWidgetPreferences {
	get(name:string):unknown;
	connect(handler:(name:string)=>void):()=>void;
}
export interface TerminalWidgetHost {
	preferences:TerminalWidgetPreferences;
	// g_get_host_name of the guest, for file:// link checks
	hostName():string;
	// gtk_show_uri_on_window through the worker (open-uri); rejects on failure
	openUri(uri:string):Promise<void>;
	// xfce_dialog_show_error
	showError(message:string,secondary:string):void;
}
interface TerminalHyperlink {uri:string|null;type:PatternType}

// TerminalWidget, the VteTerminal subclass of terminal-widget.c.
export class TerminalWidget extends VteTerminalWidget {
	private readonly regexTags:number[]=regexPatterns.map(()=>-1);
	private readonly unsubscribe:(()=>void)[]=[];
	readonly host:TerminalWidgetHost;
	constructor(host:TerminalWidgetHost,clipboard:TerminalClipboard,columns=80,rows=24){
		super(clipboard,columns,rows);
		this.host=host;
		// terminal_widget_init
		this.unsubscribe.push(dragDestSet(this,['GTK_NOTEBOOK_TAB'],drop=>this.notebookTabDropped(drop)));
		this.installDragDest();
		this.unsubscribe.push(host.preferences.connect(name=>{
			if(name==='misc-highlight-urls')this.updateHighlightUrls();
			else if(name==='misc-hyperlinks-enabled')this.setAllowHyperlink(Boolean(host.preferences.get('misc-hyperlinks-enabled')));
		}));
		this.connect('hyperlink-hover-uri-changed',(_w,uri)=>this.hyperlinkHoverUriChanged(uri as string|null));
		this.setAllowHyperlink(Boolean(host.preferences.get('misc-hyperlinks-enabled')));
		this.updateHighlightUrls();
		// regex_pcre: compiled once here (terminal_widget_init pcre2_compile_8)
		terminalRegexPcre();
	}
	private pref(name:string):unknown{return this.host.preferences.get(name);}
	// terminal_widget_context_menu_copy
	private contextMenuCopy(wlink:string):void{
		const text=terminalWidgetCopyLinkText(wlink);
		// order matters, xfce4-terminal issue #367: PRIMARY first
		void this.clipboard.writeText('primary',text).then(()=>this.clipboard.writeText('clipboard',text)).catch(e=>console.error('Terminal widget:',e));
	}
	// terminal_widget_context_menu_open
	private contextMenuOpen(wlink:string,type:PatternType):void{
		if(terminalWidgetLinkClickable(wlink,type,this.host.hostName()))this.openUri(wlink,type);
	}
	// terminal_widget_context_menu
	contextMenu(event:WidgetPoint|null):void{
		const menu=this.emit('context-menu') as GtkMenu|null|undefined;
		if(!menu)return;
		const link=this.getLink(event);
		const added:GtkWidget[]=[];
		if(link.uri!==null){
			const uri=link.uri,type=link.type;
			const prepend=(item:GtkWidget)=>{menu.prepend(item);added.push(item);};
			// prepend a separator to the menu if it does not already contain one
			if(!(menu.getChildren()[0] instanceof GtkSeparatorMenuItem))prepend(new GtkSeparatorMenuItem({visible:true}));
			let itemCopy:GtkMenuItem,itemOpen:GtkMenuItem|null=null;
			if(type===PATTERN_TYPE_EMAIL){
				itemCopy=new GtkMenuItem({label:'Copy Email Address',visible:true});
				itemOpen=new GtkMenuItem({label:'Compose Email',visible:true});
			}else if(type===PATTERN_TYPE_FILE){
				itemCopy=new GtkMenuItem({label:'Copy Link Address',visible:true});
				if(terminalWidgetLinkClickable(uri,type,this.host.hostName()))itemOpen=new GtkMenuItem({label:'Open Link',visible:true});
			}else{
				itemCopy=new GtkMenuItem({label:'Copy Link Address',visible:true});
				itemOpen=new GtkMenuItem({label:'Open Link',visible:true});
			}
			itemCopy.connect('activate',()=>this.contextMenuCopy(uri));
			prepend(itemCopy);
			if(itemOpen){itemOpen.connect('activate',()=>this.contextMenuOpen(uri,type));prepend(itemOpen);}
		}
		menu.showAll();
		const id=menu.connect('deactivate',()=>{
			menu.disconnect(id);
			// remove the additional items once the menu is gone (after activate ran)
			queueMicrotask(()=>{for(const item of added)item.destroy();});
		});
		menu.popupAtPointer(this.lastPointer(),this);
	}
	// terminal_widget_button_press_event
	protected override buttonPressEvent(event:WidgetPoint&{button:1|2|3;count:1|2|3}):{handled:boolean;capture:boolean}{
		const mask=SHIFT|CONTROL|ALT;
		let intercept=false,handled=false,committed=false;
		if(event.count===1){
			const middleClickOpensUri=Boolean(this.pref('misc-middle-click-opens-uri'));
			if(middleClickOpensUri?event.button===2:event.button===1&&(event.modifiers&mask)===CONTROL){
				const link=this.getLink(event);
				if(link.uri!==null&&terminalWidgetLinkClickable(link.uri,link.type,this.host.hostName())){
					this.openUri(link.uri,link.type);
					return {handled:true,capture:false};
				}
			}
			if(event.button===3&&(event.modifiers&mask)===SHIFT)intercept=true;
		}
		if(!intercept){const r=this.vteButtonPress(event);handled=r.handled;committed=r.committed;}
		if(event.button===2&&event.count===1){
			// VTE either pasted itself or reported the click to the application
			if(!handled)this.emit('paste-selection-request');
		}else if(event.button===3&&event.count===1){
			if(!committed){
				const action=Number(this.pref('misc-right-click-action'));
				if(action===TERMINAL_RIGHT_CLICK_ACTION_CONTEXT_MENU)this.contextMenu(event);
				else if(action===TERMINAL_RIGHT_CLICK_ACTION_PASTE_CLIPBOARD)this.emit('paste-clipboard-request');
				else if(action===TERMINAL_RIGHT_CLICK_ACTION_PASTE_SELECTION)this.emit('paste-selection-request');
			}
		}
		return {handled:true,capture:handled};
	}
	// HTML drag and drop stands in for the X11 selection targets: the
	// browser offers text/uri-list, text/x-moz-url and text/plain.
	private installDragDest():void{
		const element=this.element,abort=new AbortController(),signal=abort.signal;
		this.unsubscribe.push(()=>abort.abort());
		const pick=(types:readonly string[])=>{
			if(types.includes('application/x-vgtk-local-drag'))return undefined;
			return targets.find(t=>types.includes(t.target));
		};
		element.addEventListener('dragover',e=>{
			const t=e.dataTransfer&&pick([...e.dataTransfer.types]);
			if(!t||t.info===TARGET_GTK_NOTEBOOK_TAB)return;
			// GTK_DEST_DEFAULT_MOTION | GTK_DEST_DEFAULT_HIGHLIGHT
			e.preventDefault();element.classList.add('drop-active');
		},{signal});
		element.addEventListener('dragleave',e=>{if(!element.contains(e.relatedTarget as Node|null))element.classList.remove('drop-active');},{signal});
		element.addEventListener('drop',e=>{
			const dt=e.dataTransfer,t=dt&&pick([...dt.types]);
			element.classList.remove('drop-active');
			if(!dt||!t||t.info===TARGET_GTK_NOTEBOOK_TAB)return;
			e.preventDefault();e.stopPropagation();
			const text=dt.getData(t.target);
			const data=t.info===TARGET_MOZ_URL?Uint8Array.from([...text].flatMap(c=>{const u=c.charCodeAt(0);return [u&255,u>>8];})):encoder.encode(text);
			this.dragDataReceived(t.info,{format:t.info===TARGET_APPLICATION_X_COLOR?16:8,data});
		},{signal});
	}
	// terminal_widget_drag_data_received
	dragDataReceived(info:number,selection:DragSelectionData):void{
		const result=terminalWidgetDragDataReceived(info,selection);
		if(!result)return;
		if('warning' in result){console.warn(result.warning);return;}
		if('feed' in result){for(const bytes of result.feed)this.feedChild(bytes);return;}
		if('color' in result){
			const c=result.color,hex=(v:number)=>Math.round(v*255).toString(16).padStart(2,'0');
			this.emit('preference-set','color-background','#'+hex(c.red)+hex(c.green)+hex(c.blue));
		}
	}
	private notebookTabDropped(drop:LocalDrop):boolean{
		// 'send' the drag to TerminalScreen (TerminalWidget -> GtkScrolledWindow -> TerminalScreen)
		const screen=this.parent?.parent;
		return screen?Boolean(screen.emit('drag-data-received',drop)):false;
	}
	// terminal_widget_key_press_event
	protected override keyPressEvent(event:KeyboardEvent):boolean{
		const shortcutsNoMenukey=Boolean(this.pref('shortcuts-no-menukey'));
		if(event.key==='ContextMenu'||!shortcutsNoMenukey&&event.shiftKey&&event.key==='F10'){
			this.contextMenu(null);return true;
		}
		return super.keyPressEvent(event);
	}
	// terminal_widget_open_uri
	private openUri(wlink:string,type:PatternType):void{
		const uri=terminalWidgetUriForType(wlink,type);
		if(uri===undefined){console.warn('Invalid tag specified while trying to open link "'+wlink+'".');return;}
		this.host.openUri(uri).catch(e=>this.host.showError("Failed to open the URL '"+uri+"'",e instanceof Error?e.message:String(e)));
	}
	// terminal_widget_update_highlight_urls
	private updateHighlightUrls():void{
		const highlightUrls=Boolean(this.pref('misc-highlight-urls'));
		if(!highlightUrls){
			for(let i=0;i<regexPatterns.length;i++)if(this.regexTags[i]!==-1){this.matchRemove(this.regexTags[i]);this.regexTags[i]=-1;}
			return;
		}
		for(let i=0;i<regexPatterns.length;i++){
			if(this.regexTags[i]!==-1)continue;
			try{
				const regex=vteRegexNewForMatch(regexPatterns[i].pattern,terminalWidgetMatchFlags);
				this.regexTags[i]=this.matchAddRegex(regex,0);
				this.matchSetCursorName(this.regexTags[i],'hand2');
			}catch(e){
				console.error('Failed to parse regular expression pattern '+i+': '+(e instanceof Error?e.message:String(e)));
			}
		}
	}
	// terminal_widget_action_scroll_page_up/down, shift_scroll_up/down
	scrollAdjustment(delta:'page-up'|'page-down'|'line-up'|'line-down'):boolean{
		const a=this.getVadjustment();if(!a)return true;
		const value=a.getValue(),page=a.getProperty<number>('page-size'),upper=a.getProperty<number>('upper');
		if(delta==='page-up')a.setValue(value-page);
		else if(delta==='page-down')a.setValue(value+page);
		else if(delta==='line-up')a.setValue(value-1);
		else a.setValue(Math.min(value+1,upper-page));
		return true;
	}
	// terminal_widget_get_link
	getLink(event:WidgetPoint|null):TerminalHyperlink{
		if(Boolean(this.pref('misc-hyperlinks-enabled'))){
			const uri=this.hyperlinkCheckEvent(event);
			if(uri!==null){
				const type=terminalWidgetClassifyHyperlink(uri);
				if(type!==PATTERN_TYPE_NONE)return {uri,type};
			}
		}
		const match=this.matchCheckEvent(event);
		if(match){
			const i=this.regexTags.indexOf(match.tag);
			if(i>=0)return {uri:match.match,type:regexPatterns[i].type};
		}
		return {uri:null,type:PATTERN_TYPE_NONE};
	}
	// terminal_widget_hyperlink_hover_uri_changed
	private hyperlinkHoverUriChanged(uri:string|null):void{
		if(!this.canvas.isConnected)return;
		this.setProperty('tooltip-text',uri??'');
	}
	override dispose():void{for(const u of this.unsubscribe.splice(0))u();super.dispose();}
}
export function terminalWidgetActionScrollPageUp(widget:TerminalWidget):boolean{return widget.scrollAdjustment('page-up');}
export function terminalWidgetActionScrollPageDown(widget:TerminalWidget):boolean{return widget.scrollAdjustment('page-down');}
export function terminalWidgetActionShiftScrollUp(widget:TerminalWidget):boolean{return widget.scrollAdjustment('line-up');}
export function terminalWidgetActionShiftScrollDown(widget:TerminalWidget):boolean{return widget.scrollAdjustment('line-down');}
export type {ClipboardSelection};
