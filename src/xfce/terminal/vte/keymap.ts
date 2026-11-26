// VTE 0.76.6 keymap.cc, including modifier insertion and table matching.
// SPDX-License-Identifier: LGPL-3.0-or-later
import { keymapTables } from './keymap-tables.ts';
export const SHIFT=1,ALT=2,CONTROL=4,NUMLOCK=8;
const longKeys=new Set(['Up','Down','Left','Right','Insert','Delete','Home','End','Page_Up','Page_Down','KP_Up','KP_Down','KP_Left','KP_Right','KP_Insert','KP_Delete','KP_Home','KP_End','KP_Page_Up','KP_Page_Down','KP_Begin',...Array.from({length:35},(_,i)=>'F'+(i+1))]);
const shortKeys=new Set(['KP_Divide','KP_Multiply','KP_Subtract','KP_Add','KP_Enter']);
const cursorKeys=new Set(['Home','Left','Up','Right','Down','End','Begin','KP_Home','KP_Left','KP_Up','KP_Right','KP_Down','KP_End','KP_Begin']);
export function addKeyModifiers(key:string,modifiers:number,cursorApp:boolean,normal:string):string{
	const long=longKeys.has(key),short=shortKeys.has(key);
	if(!long&&!short)return normal;
	const mod=modifiers&(SHIFT|ALT|CONTROL);
	if(mod===0||normal.indexOf('\0')===0||normal.length<=1)return normal;
	if(cursorApp&&normal.startsWith('\x1bO')&&cursorKeys.has(key))normal='\x1b['+normal.slice(2);
	const offset=normal.length-1;
	const prefix=normal.slice(0,offset),last=normal[offset],value=String(mod+1);
	if(/[0-9]/.test(normal[offset-1]))return prefix+';'+value+last;
	return prefix+(long?'1;':'')+value+last;
}
export function keymapMap(key:string,modifiers:number,appCursor:boolean,appKeypad:boolean):string|undefined{
	const entries=keymapTables[key];if(!entries)return;
	const cursor=appCursor?2:1,keypad=appKeypad?2:1;
	modifiers&=SHIFT|ALT|CONTROL|NUMLOCK;
	for(const [cm,km,mask,normal] of entries)if((cm&cursor)&&(km&keypad)&&(modifiers&mask)===mask)return addKeyModifiers(key,modifiers,appCursor,normal);
}
export interface KeyEvent {key:string;code?:string;location?:number;shiftKey?:boolean;altKey?:boolean;ctrlKey?:boolean;metaKey?:boolean;numLock?:boolean;altGraph?:boolean;isComposing?:boolean}
const named:Record<string,string>={Enter:'Return',Tab:'Tab',Escape:'Escape',Backspace:'BackSpace',ArrowUp:'Up',ArrowDown:'Down',ArrowLeft:'Left',ArrowRight:'Right',PageUp:'Page_Up',PageDown:'Page_Down',' ':'space','/':'slash','?':'question','-':'minus',Clear:'Begin',ContextMenu:'Menu'};
const keypadNamed:Record<string,string>={Enter:'Enter',Tab:'Tab',' ':'Space','*':'Multiply','+':'Add',',':'Separator','-':'Subtract','.':'Decimal','/':'Divide',ArrowUp:'Up',ArrowDown:'Down',ArrowLeft:'Left',ArrowRight:'Right',PageUp:'Page_Up',PageDown:'Page_Down',Clear:'Begin'};
const modifierKeys=new Set(['Alt','AltGraph','CapsLock','Control','Fn','FnLock','Hyper','Meta','NumLock','ScrollLock','Shift','Super','Symbol','SymbolLock','ModeChange']);
export function keyIsModifier(event:KeyEvent):boolean{return modifierKeys.has(event.key);}
export function keyval(event:KeyEvent):string{
	if(event.location===3||event.code?.startsWith('Numpad')){
		if(event.key==='Home'||event.key==='End'||event.key==='Insert'||event.key==='Delete'||/^\d$/.test(event.key))return 'KP_'+event.key;
		const key=keypadNamed[event.key];if(key)return 'KP_'+key;
	}
	return named[event.key]??event.key;
}
export function modifiers(event:KeyEvent):number{
	// AltGraph is a layout modifier, not a terminal Ctrl+Alt chord.
	return Number(Boolean(event.shiftKey))*SHIFT+Number(Boolean(event.altKey&&!event.altGraph))*ALT+Number(Boolean(event.ctrlKey&&!event.altGraph))*CONTROL+Number(Boolean(event.numLock))*NUMLOCK;
}
