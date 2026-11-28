// VTE 0.76.6 vte.cc widget_key_press, widget_paste and focus events.
// XFCE terminal-window.c default copy and paste accelerators precede VTE.
// SPDX-License-Identifier: LGPL-3.0-or-later
import type {Terminal} from './vte.ts';
import {RingView} from './ringview.ts';
import {BIDI_AUTO,BIDI_IMPLICIT,BIDI_RTL,type BidiEngine} from './bidi.ts';
import {addKeyModifiers,keymapMap,keyIsModifier,keyval,modifiers,SHIFT,CONTROL,ALT,type KeyEvent} from './keymap.ts';
import {pastify} from './pastify.ts';
export type ClipboardSelection='clipboard'|'primary';
export interface TerminalClipboard {
	readText(selection:ClipboardSelection):Promise<string>;
	writeText(selection:ClipboardSelection,text:string):Promise<void>;
}
export type EraseBinding='auto'|'ascii-backspace'|'ascii-delete'|'delete-sequence'|'tty';
export interface KeyboardOptions{
	inputEnabled?:boolean;scrollOnKeystroke?:boolean;scrollOnInsert?:boolean;
	backspaceBinding?:EraseBinding;deleteBinding?:EraseBinding;ttyErase?:()=>number|undefined;
	clipboard:TerminalClipboard;changeFontSize?:(direction:number)=>void;
	contextMenu?:()=>void;engine?:BidiEngine;error?:(e:unknown)=>void;
}
// VteEraseBinding values, in enum order
const eraseNames:EraseBinding[]=['auto','ascii-backspace','ascii-delete','delete-sequence','tty'];
export class TerminalKeyboard {
	constructor(readonly t:Terminal,readonly options:KeyboardOptions){}
	// the options override the terminal's vte_terminal_set_* settings
	private get inputEnabled():boolean{return this.options.inputEnabled!==false&&this.t.inputEnabled;}
	private get scrollOnKeystroke():boolean{return this.options.scrollOnKeystroke??this.t.scrollOnKeystroke;}
	private get scrollOnInsert():boolean{return this.options.scrollOnInsert??this.t.scrollOnInsert;}
	copy(selection:ClipboardSelection='clipboard'):void{
		if(this.t.selection.resolved)this.options.clipboard.writeText(selection,this.t.selection.getSelectedText()).catch(e=>this.options.error?.(e));
	}
	paste(selection:ClipboardSelection='clipboard'):void{
		if(!this.inputEnabled)return;
		this.options.clipboard.readText(selection).then(s=>this.pasteText(s)).catch(e=>this.options.error?.(e));
	}
	pasteText(text:string):void{
		if(!this.inputEnabled)return;
		this.t.send(pastify(text,this.t.modesPrivate.enabled('XTERM_READLINE_BRACKETED_PASTE')));
		if(this.scrollOnInsert)this.t.scrollToBottom();
	}
	commitText(text:string):void{
		if(!this.inputEnabled||!text)return;
		this.t.send(text);
		if(this.scrollOnKeystroke)this.t.scrollToBottom();
	}
	focus(inFocus:boolean):void{
		if(this.t.focused===inFocus)return;
		this.t.setHasFocus(inFocus);
	}
	private erase(binding:EraseBinding,backspace:boolean):string|undefined {
		if(binding==='ascii-backspace')return '\x08';
		if(binding==='ascii-delete')return '\x7f';
		if(binding==='delete-sequence'||(!backspace&&binding==='auto'))return '\x1b[3~';
		const erase=this.options.ttyErase?.();
		if(binding==='tty')return erase===undefined?undefined:String.fromCharCode(erase);
		return erase===undefined||erase===0?'\x08':String.fromCharCode(erase);
	}
	private scrollPrompt(direction:number):void{
		const s=this.t.screen,r=s.rowData;
		let row=direction<0?Math.max(Math.ceil(s.scrollDelta)-1,r.delta()):Math.min(Math.floor(s.scrollDelta)+1,s.insertDelta);
		while(direction<0?row>r.delta():row<s.insertDelta){if(r.containsPromptBeginning(row))break;row+=direction;}
		this.t.setScrollValue(row);
	}
	keyPress(event:KeyEvent):boolean{
		if(event.isComposing||keyIsModifier(event)||event.metaKey)return false;
		const t=this.t,s=t.screen,mod=modifiers(event),significant=mod&7;
		let key=keyval(event);
		const ctrl=Boolean(mod&CONTROL),shift=Boolean(mod&SHIFT);
		// XFCE GTK accelerators are exact, not a Ctrl+C handler.
		if(significant===(CONTROL|SHIFT)&&event.key.toLowerCase()==='c'){this.copy();return true;}
		if(significant===(CONTROL|SHIFT)&&event.key.toLowerCase()==='v'){this.paste();return true;}
		if(!this.inputEnabled)return false;
		if((key==='Menu'&&significant===0)||(key==='F10'&&significant===SHIFT)){this.options.contextMenu?.();return true;}
		const motion=key.replace(/^KP_/,'');
		if(motion==='Insert'){
			if(shift){this.paste(ctrl?'clipboard':'primary');return true;}
			if(ctrl){this.copy();return true;}
		}
		if(s===t.normal){
			if(ctrl&&shift){
				if(motion==='Up'||motion==='Down'){const d=motion==='Up'?-1:1;t.setScrollValue((d<0?Math.ceil(s.scrollDelta):Math.floor(s.scrollDelta))+d);return true;}
				if(motion==='Left'||motion==='Right'){this.scrollPrompt(motion==='Left'?-1:1);return true;}
			}
			if(shift){
				if(motion==='Page_Up'||motion==='Page_Down'){t.setScrollValue(s.scrollDelta+(motion==='Page_Up'?-1:1)*t.rows);return true;}
				if(motion==='Home'||motion==='End'){t.setScrollValue(motion==='Home'?s.rowData.delta():s.insertDelta);return true;}
			}
		}
		if((key==='KP_Add'||key==='KP_Subtract')&&(ctrl||shift)){this.options.changeFontSize?.(key==='KP_Add'?1:-1);return true;}
		const modes=t.modesPrivate,appCursor=modes.enabled('DEC_APPLICATION_CURSOR_KEYS'),appKeypad=modes.enabled('DEC_APPLICATION_KEYPAD');
		let normal:string|undefined,suppressAlt=false;
		if(key==='BackSpace'){
			normal=this.erase(this.options.backspaceBinding??eraseNames[this.t.backspaceBinding],true);
			if(ctrl&&normal?.length===1)normal=normal==='\x08'?'\x7f':normal==='\x7f'?'\x08':normal;
			if(normal==='\x1b[3~'){normal=addKeyModifiers(key,mod,appCursor,normal);suppressAlt=true;}
		}else if(motion==='Delete'){
			normal=this.erase(this.options.deleteBinding??eraseNames[this.t.deleteBinding],false);
			if(normal==='\x1b[3~')normal=addKeyModifiers(key,mod,appCursor,normal);
			suppressAlt=true;
		}else{
			if(modes.enabled('VTE_BIDI_SWAP_ARROW_KEYS')&&['Left','Right','KP_Left','KP_Right'].includes(key)){
				const row=s.rowData.index(s.cursor.row);let rtl=Boolean((row?.attr.bidiFlags??0)&BIDI_RTL);
				if(row&&(row.attr.bidiFlags&(BIDI_IMPLICIT|BIDI_AUTO))===(BIDI_IMPLICIT|BIDI_AUTO)){
					const rv=new RingView(this.options.engine);rv.setRing(s.rowData);rv.setRows(s.cursor.row,1);rv.setWidth(t.columns);rv.update();rtl=rv.getBidiRow(s.cursor.row).baseRtl;
				}
				if(rtl)key=key.endsWith('Left')?key.replace('Left','Right'):key.replace('Right','Left');
			}
			normal=keymapMap(key,mod,appCursor,appKeypad);
			suppressAlt=normal!==undefined;
			if(normal===undefined&&[...event.key].length===1){
				normal=event.key;
				if(ctrl){
					// GDK's ctrlkey translation uses the Latin key when a
					// non-Latin layout offers the physical A-Z key.
					if(event.code&&/^Key[A-Z]$/.test(event.code)&&!/^[\x00-\x7f]$/.test(normal))normal=event.code.slice(3).toLowerCase();
					const c=normal.charCodeAt(0);
					if(c>=0x40&&c<0x80)normal=String.fromCharCode(c&~0x60);
				}
			}
		}
		if(normal===undefined||normal.length===0)return false;
		if(!suppressAlt&&(mod&ALT)&&modes.enabled('XTERM_META_SENDS_ESCAPE'))normal='\x1b'+normal;
		t.send(normal);
		if(this.scrollOnKeystroke)t.scrollToBottom();
		return true;
	}
}
