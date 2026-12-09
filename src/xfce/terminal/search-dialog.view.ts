// xfce4-terminal 1.2.0 (bcc92696) terminal/terminal-search-dialog.c and
// terminal-search-dialog.h, page realm.
// Copyright 2012 Nick Schermer <nick@xfce.org>
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Also here: GLib g_regex_escape_string (gregex.c), the PCRE2 flag values
// of pcre2.h, VTE 0.76.6 vte_regex_new_for_search (regex.cc adds
// PCRE2_UTF, PCRE2_NEVER_BACKSLASH_C and PCRE2_USE_OFFSET_LIMIT) and the
// libxfce4ui gtk_widget_add_accelerator lookups of the accel map.
//
// The dialog does not search itself: terminal_window_action_search_response
// (window.view.ts) maps TERMINAL_RESPONSE_SEARCH_NEXT / _PREV to
// prepare_regex + terminal_screen_search_find_next / _previous, using
// getRegex and getWrapAround below and the screen API
// searchSetGregex(regex,wrapAround), searchFindNext(), searchFindPrevious().
//
// Skipped:
// - terminal_search_dialog_class_init / _init boilerplate.
// - terminal_search_dialog_finalize: vte_regex_unref of the cached regex,
//   garbage collected here.
import {GtkDialog} from '../../vgtk/widgets/window';
import {GtkBox} from '../../vgtk/widgets/box';
import {GtkLabel} from '../../vgtk/widgets/label';
import {GtkImage} from '../../vgtk/widgets/image';
import {GtkEntry} from '../../vgtk/widgets/entry';
import {GtkCheckButton} from '../../vgtk/widgets/checkButton';
import {GtkScale} from '../../vgtk/widgets/scale';
import type {GtkButton} from '../../vgtk/widgets/button';
import {vteRegexNewForSearch as vteRegexNewForSearchVte,type VteRegex} from './vte/regex.ts';
import {bindProperty,G_BINDING_BIDIRECTIONAL,G_BINDING_SYNC_CREATE,mnemonic,type GBinding,type TerminalPreferencesView} from './preferences-dialog.view.ts';

// terminal-search-dialog.h
export const TERMINAL_RESPONSE_SEARCH_NEXT=0,TERMINAL_RESPONSE_SEARCH_PREV=1;
const GTK_RESPONSE_CLOSE=-7;

// pcre2.h compile options, and GRegexCompileFlags G_REGEX_MULTILINE
export const PCRE2_ALT_BSUX=0x00000002,PCRE2_CASELESS=0x00000008,PCRE2_MULTILINE=0x00000400,
	PCRE2_UTF=0x00080000,PCRE2_NEVER_BACKSLASH_C=0x00100000,PCRE2_USE_OFFSET_LIMIT=0x00800000,PCRE2_NO_UTF_CHECK=0x40000000;
export const G_REGEX_MULTILINE=1<<1;

// GDK has no composite test on Broadway: gdk_broadway_screen_is_composited is TRUE
const SCREEN_IS_COMPOSITED=true;

// g_regex_escape_string (string, -1)
export function gRegexEscapeString(text:string):string{
	let out='';
	for(const ch of text){
		if(ch==='\0')out+='\\0';
		else if('\\|()[]{}^$*+?.'.includes(ch))out+='\\'+ch;
		else out+=ch;
	}
	return out;
}

// the pattern and PCRE2 flags terminal_search_dialog_get_regex passes to
// vte_regex_new_for_search, or null without a pattern
export interface SearchOptions {text:string;matchCase:boolean;matchRegex:boolean;matchWord:boolean}
export function terminalSearchPattern(o:SearchOptions):{pattern:string;flags:number}|null{
	let flags=PCRE2_UTF|PCRE2_NO_UTF_CHECK|PCRE2_MULTILINE;
	// unset if no pattern is typed
	if(o.text==='')return null;
	let pattern=o.text;
	if(!o.matchCase)flags|=PCRE2_CASELESS;
	// MULTILINE flag is always used for pcre2; upstream ORs the GRegex
	// value 2, which is PCRE2_ALT_BSUX
	if(o.matchRegex)flags|=G_REGEX_MULTILINE;
	else pattern=gRegexEscapeString(pattern);
	if(o.matchWord)pattern='\\b'+pattern+'\\b';
	return {pattern,flags};
}

// vte_regex_new_for_search: the VTE model's PCRE2 port (vte/regex.ts,
// regex.cc adds PCRE2_UTF, PCRE2_NEVER_BACKSLASH_C and
// PCRE2_USE_OFFSET_LIMIT); a compile error throws the VTE message with
// the PCRE2 error offset.
export type VteSearchRegex=VteRegex;
export function vteRegexNewForSearch(pattern:string,flags:number):VteSearchRegex{return vteRegexNewForSearchVte(pattern,flags);}

// gtk_accelerator_parse subset for the accel map strings ("<Primary><Shift>n")
export function acceleratorParse(accel:string):{key:string;shift:boolean;control:boolean;alt:boolean;meta:boolean}|undefined{
	const m=/^((?:<[A-Za-z0-9]+>)*)(.+)$/.exec(accel);
	if(!m)return;
	const mods=m[1].toLowerCase();
	return {key:m[2].toLowerCase(),shift:mods.includes('<shift>'),control:/<(control|ctrl|primary|ctl)>/.test(mods),
		alt:/<(alt|mod1)>/.test(mods),meta:/<(super|meta|hyper)>/.test(mods)};
}
const keyNames:Record<string,string>={' ':'space',Enter:'return',Escape:'escape',Backspace:'backspace',Tab:'tab',
	ArrowUp:'up',ArrowDown:'down',ArrowLeft:'left',ArrowRight:'right',PageUp:'page_up',PageDown:'page_down',Home:'home',End:'end',
	Delete:'delete',Insert:'insert'};
export function acceleratorMatches(accel:string,event:Pick<KeyboardEvent,'key'|'shiftKey'|'ctrlKey'|'altKey'|'metaKey'>):boolean{
	const a=acceleratorParse(accel);if(!a)return false;
	const key=(keyNames[event.key]??event.key).toLowerCase();
	return key===a.key&&event.shiftKey===a.shift&&event.ctrlKey===a.control&&event.altKey===a.alt&&event.metaKey===a.meta;
}

export interface TerminalSearchDialogHost {
	preferences:TerminalPreferencesView;
	// gtk_accel_map_lookup_entry of an accel path, from the worker 'accels' map
	accelFor(path:string):string|undefined;
}

export class TerminalSearchDialog extends GtkDialog {
	private lastGregex:VteSearchRegex|null=null;
	readonly buttonPrev:GtkButton;
	readonly buttonNext:GtkButton;
	readonly entry:GtkEntry;
	readonly matchCase:GtkCheckButton;
	readonly matchRegex:GtkCheckButton;
	readonly matchWord:GtkCheckButton;
	readonly wrapAround:GtkCheckButton;
	private readonly opacityScale:GtkScale;
	private readonly binding:GBinding;

	// terminal_search_dialog_init
	constructor(host:TerminalSearchDialogHost,properties:Record<string,unknown>={}){
		super({title:'Find','default-width':400,'default-height':-1,...properties});
		Object.assign(this.getActionArea().element.style,{padding:'6px 10px 10px 10px',boxSizing:'border-box'});
		const close=this.addButton(mnemonic('_Close'),GTK_RESPONSE_CLOSE);
		close.setImage(new GtkImage({'icon-name':'window-close','icon-size':'button',visible:true}));
		this.buttonPrev=this.addButton(mnemonic('_Previous'),TERMINAL_RESPONSE_SEARCH_PREV);
		this.buttonPrev.setImage(new GtkImage({'icon-name':'go-previous','icon-size':'button',visible:true}));
		this.setDefaultResponse(TERMINAL_RESPONSE_SEARCH_PREV);
		this.buttonNext=this.addButton(mnemonic('_Next'),TERMINAL_RESPONSE_SEARCH_NEXT);
		this.buttonNext.setImage(new GtkImage({'icon-name':'go-next','icon-size':'button',visible:true}));

		// gtk_widget_add_accelerator (button, "activate", ...) on the dialog's accel group
		const prev=host.accelFor('<Actions>/terminal-window/search-prev');
		const next=host.accelFor('<Actions>/terminal-window/search-next');
		this.element.addEventListener('keydown',event=>{
			const button=prev&&acceleratorMatches(prev,event)?this.buttonPrev:next&&acceleratorMatches(next,event)?this.buttonNext:undefined;
			if(button?.getProperty('sensitive')){event.preventDefault();event.stopPropagation();button.clicked();}
		},{capture:true});

		const vbox=new GtkBox({orientation:'vertical',spacing:6,'border-width':6,visible:true});
		this.getContentArea().packStart(vbox,true,true,0);
		const hbox=new GtkBox({orientation:'horizontal',spacing:12,visible:true});
		vbox.packStart(hbox,false,true,0);
		const label=new GtkLabel({label:mnemonic('_Search for:'),visible:true});
		hbox.packStart(label,false,false,0);
		this.entry=new GtkEntry({visible:true});
		Object.assign(this.entry.element.style,{minWidth:'0',maxWidth:'100%'});
		Object.assign(this.entry.input.style,{minWidth:'0',width:'100%'});
		hbox.packStart(this.entry,true,true,0);
		label.element.id||='vgtk-terminal-search-label';
		this.entry.element.setAttribute('aria-labelledby',label.element.id);
		this.entry.setIconFromIconName('secondary','edit-clear');
		this.entry.element.addEventListener('keydown',event=>{if(this.entryKeyPress(event)){event.preventDefault();event.stopPropagation();}});
		this.entry.connect('icon-release',(_e:unknown,position:unknown)=>this.entryIconRelease(String(position)));
		this.entry.connect('changed',()=>this.entryChanged());

		const option=(text:string,active=false)=>{
			const b=new GtkCheckButton({label:mnemonic(text),active,visible:true});
			vbox.packStart(b,false,false,0);
			b.connect('toggled',()=>this.clearGregex());
			return b;
		};
		this.matchCase=option('C_ase sensitive');
		this.matchRegex=option('Match as _regular expression');
		this.matchWord=option('Match _entire word only');
		this.wrapAround=option('_Wrap around',true);

		const opacityBox=new GtkBox({orientation:'horizontal',spacing:6,'margin-start':6,visible:true});
		opacityBox.packStart(new GtkLabel({label:mnemonic('_Opacity:'),visible:true}),false,false,0);
		this.opacityScale=new GtkScale({min:10,max:100,step:1,digits:0,'value-pos':'right',visible:true});
		opacityBox.packStart(this.opacityScale,true,true,0);
		// don't want text entry to lose focus when user changes opacity
		this.opacityScale.element.addEventListener('pointerdown',event=>event.preventDefault());
		opacityBox.packStart(new GtkLabel({label:'%',visible:true}),false,false,0);
		// connect opacity properties
		this.binding=bindProperty(host.preferences,'misc-search-dialog-opacity',this.opacityScale,'value',G_BINDING_SYNC_CREATE|G_BINDING_BIDIRECTIONAL,
			undefined,v=>({value:Math.trunc(Number(v))}));
		this.opacityScale.connect('value-changed',()=>this.opacityChanged());
		// don't show opacity controls if compositing is not enabled
		if(SCREEN_IS_COMPOSITED)vbox.packStart(opacityBox,false,true,0);
		this.entryChanged();
	}

	// terminal_search_dialog_opacity_changed. gtk_widget_set_opacity of a
	// toplevel is the window opacity; vgtk can only fade the client.
	private opacityChanged():void{
		const opacity=SCREEN_IS_COMPOSITED?this.opacityScale.getValue()/100:1;
		this.element.style.opacity=String(opacity);
	}
	// terminal_search_dialog_clear_gregex
	private clearGregex():void{this.lastGregex=null;}
	// terminal_search_dialog_entry_icon_release
	private entryIconRelease(position:string):void{if(position==='secondary')this.entry.setText('');}
	// terminal_search_dialog_entry_changed
	private entryChanged():void{
		const hasText=this.entry.getText()!=='';
		this.clearGregex();
		this.buttonPrev.setSensitive(hasText);
		this.buttonNext.setSensitive(hasText);
		this.setDefaultResponse(hasText?TERMINAL_RESPONSE_SEARCH_PREV:GTK_RESPONSE_CLOSE);
	}
	// terminal_search_dialog_entry_key_press
	private entryKeyPress(event:KeyboardEvent):boolean{
		if(event.key==='Enter'){
			this.response(event.shiftKey?TERMINAL_RESPONSE_SEARCH_NEXT:TERMINAL_RESPONSE_SEARCH_PREV);
			return true;
		}
		return false;
	}
	// terminal_search_dialog_get_wrap_around
	getWrapAround():boolean{return this.wrapAround.getActive();}
	// terminal_search_dialog_get_regex with the pattern and PCRE2 flags
	// kept: null without a pattern, throws the vte_regex_new_for_search error
	getRegexSpec():VteSearchRegex|null{
		// if not cleared, use the old regex
		if(this.lastGregex)return this.lastGregex;
		const spec=terminalSearchPattern({text:this.entry.getText(),matchCase:this.matchCase.getActive(),
			matchRegex:this.matchRegex.getActive(),matchWord:this.matchWord.getActive()});
		if(!spec)return null;
		// keep around
		this.lastGregex=vteRegexNewForSearch(spec.pattern,spec.flags);
		return this.lastGregex;
	}
	// terminal_search_dialog_get_regex as the screen API takes it
	getRegex():VteRegex|null{return this.getRegexSpec();}
	getVisible():boolean{return Boolean(this.getProperty('visible'));}
	// terminal_search_dialog_present
	override present():void{
		this.showAll();
		this.opacityChanged();
		super.present();
		// gtk_entry_grab_focus_without_selecting
		const input=this.entry.element.querySelector('input');
		if(input){const end=input.value.length;input.focus({preventScroll:true});input.setSelectionRange(end,end);}
		else this.entry.grabFocus();
	}
	override destroy():void{this.binding.unbind();super.destroy();}
}

// terminal_search_dialog_new: transient-for and destroy-with-parent are
// the window's ViewContext.mountTransient
export function terminalSearchDialogNew(host:TerminalSearchDialogHost):TerminalSearchDialog{
	return new TerminalSearchDialog(host);
}
