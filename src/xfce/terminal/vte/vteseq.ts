// VTE 0.76.6 src/vteseq.cc, terminal sequence handlers.
// Copyright (C) 2001-2004 Red Hat, Inc.; Copyright (C) 2015 David Herrmann; Copyright (C) 2008-2018 Christian Persch.
// SPDX-License-Identifier: LGPL-3.0-or-later
//
// Every Terminal::<CMD> handler of the parser-cmd.hh entries that the wasm
// build compiles (parser-seq.py with PARSER_INCLUDE_NOP off) is here, in
// upstream order. The _VTE_NOP commands are not dispatched by upstream
// either. Skipped: Sequence::print, type_string and command_string (debug
// output), DECRQCRA's checksum branch (VTE_DEBUG with g_test_flags only;
// release builds always answer 0000), SIXEL (VTE 0.76.6 has none).
import { Command } from './parser-seq.ts';
import { Charset } from './parser-charset.ts';
import { Parser, Sequence, SeqType } from './parser-state.ts';
import { basicCell } from './cell.ts';
import { BOLD, DIM } from './attr.ts';
import { DEFAULT_BG, DEFAULT_FG } from './color-triple.ts';
import { clamp, type Terminal } from './vte.ts';
import { BOLD_FG,HIGHLIGHT_BG,HIGHLIGHT_FG,CURSOR_BG,black,parseColor,rgbString } from './palette.ts';

// vteseq.cc enums
const XTERM_WM={RESTORE_WINDOW:1,MINIMIZE_WINDOW:2,SET_WINDOW_POSITION:3,SET_WINDOW_SIZE_PIXELS:4,
	RAISE_WINDOW:5,LOWER_WINDOW:6,REFRESH_WINDOW:7,SET_WINDOW_SIZE_CELLS:8,MAXIMIZE_WINDOW:9,
	FULLSCREEN_WINDOW:10,GET_WINDOW_STATE:11,GET_WINDOW_POSITION:13,GET_WINDOW_SIZE_PIXELS:14,
	GET_WINDOW_SIZE_CELLS:18,GET_SCREEN_SIZE_CELLS:19,GET_ICON_TITLE:20,GET_WINDOW_TITLE:21,
	TITLE_STACK_PUSH:22,TITLE_STACK_POP:23} as const;
const SGR_COLOR_SPEC_RGB=2,SGR_COLOR_SPEC_LEGACY=5;
// osc.hh numbers this file handles
const OSC_XTERM_SET_WINDOW_AND_ICON_TITLE=0,OSC_XTERM_SET_ICON_TITLE=1,OSC_XTERM_SET_WINDOW_TITLE=2,
	OSC_XTERM_SET_COLOR=4,OSC_XTERM_SET_COLOR_SPECIAL=5,OSC_VTECWF=6,OSC_VTECWD=7,OSC_VTEHYPER=8,
	OSC_XTERM_SET_COLOR_TEXT_FG=10,OSC_XTERM_SET_COLOR_TEXT_BG=11,OSC_XTERM_SET_COLOR_CURSOR_BG=12,
	OSC_XTERM_SET_COLOR_HIGHLIGHT_BG=17,OSC_XTERM_SET_COLOR_HIGHLIGHT_FG=19,
	OSC_XTERM_RESET_COLOR=104,OSC_XTERM_RESET_COLOR_SPECIAL=105,OSC_XTERM_RESET_COLOR_TEXT_FG=110,
	OSC_XTERM_RESET_COLOR_TEXT_BG=111,OSC_XTERM_RESET_COLOR_CURSOR_BG=112,
	OSC_XTERM_RESET_COLOR_HIGHLIGHT_BG=117,OSC_XTERM_RESET_COLOR_HIGHLIGHT_FG=119,
	OSC_ITERM2_SHELL_INTEGRATION=133;
// vtedefines.hh
const VTE_WINDOW_TITLE_MAX_LENGTH=1024,VTE_WINDOW_TITLE_STACK_MAX_DEPTH=8;
const VTE_HYPERLINK_ID_LENGTH_MAX=250,VTE_HYPERLINK_URI_LENGTH_MAX=2083;
const firmwareVersion=7606;
const enc=new TextEncoder();
const utf8Length=(s: string)=>enc.encode(s).length;

// parser-glue.hh ReplyBuilder::to_string with 7-bit introducers: a -1
// parameter is empty, -2 is skipped, values clamp to 0xffff
function params(list: readonly number[]): string {
	return list.filter(p=>p!==-2).map(p=>p<0?'':String(Math.min(p,0xffff))).join(';');
}
const CSI=(pintro: string,list: readonly number[],tail: string)=>'\x1b['+pintro+params(list)+tail;
const DCS=(pintro: string,list: readonly number[],tail: string,str: string)=>'\x1bP'+pintro+params(list)+tail+str+'\x1b\\';

// parser-glue.hh StringTokeniser over ';'
class StringTokeniser {
	readonly tokens: string[];
	readonly starts: number[]=[];
	constructor(readonly str: string,sep=';') {
		this.tokens=str.split(sep);
		let p=0;for(const t of this.tokens){this.starts.push(p);p+=t.length+1;}
	}
}
// const_iterator::number: empty is -1; digits only, at most 0xffff
function tokenNumber(token: string): number|undefined {
	if(token==='')return -1;
	let v=0;
	for(const ch of token){
		if(ch<'0'||ch>'9')return;
		v=v*10+(ch.charCodeAt(0)-48);
		if(v>0xffff)return;
	}
	return v;
}
// GLib 2.86 gconvert.c g_filename_from_uri (the wasm build's GLib): a
// file:/ URI, cut at '?' and '#', with a valid ASCII hostname if any and
// %XX escapes that are complete, not %00 and not an escaped '/'
function gFilenameFromUri(uri: string): string|undefined {
	if(!/^file:\//i.test(uri))return;
	let past=uri.slice(5);
	for(const c of ['?','#']){const i=past.indexOf(c);if(i>=0)past=past.slice(0,i);}
	if(past.startsWith('///'))past=past.slice(2);
	else if(past.startsWith('//')){
		past=past.slice(2);
		const slash=past.indexOf('/');
		if(slash<0)return;
		const host=gUnescapeUriString(past.slice(0,slash),'',true);
		if(host===undefined||!hostnameValidate(host))return;
		past=past.slice(slash);
	}
	return gUnescapeUriString(past,'/',false);
}
// g_unescape_uri_string over the UTF-8 bytes
function gUnescapeUriString(escaped: string,illegal: string,asciiMustNotBeEscaped: boolean): string|undefined {
	const raw=enc.encode(escaped),out: number[]=[];
	const hex=(b: number)=>b>=48&&b<=57?b-48:b>=65&&b<=70?b-55:b>=97&&b<=102?b-87:-1;
	for(let i=0;i<raw.length;i++){
		let c=raw[i];
		if(c===0x25){
			if(i+3>raw.length)return;
			const hi=hex(raw[i+1]),lo=hex(raw[i+2]);
			c=hi<0||lo<0?-1:hi*16+lo;
			if(c<=0)return;
			if(asciiMustNotBeEscaped&&c<=0x7f)return;
			if(illegal.includes(String.fromCharCode(c)))return;
			i+=2;
		}
		out.push(c);
	}
	return new TextDecoder().decode(Uint8Array.from(out));
}
// gconvert.c hostname_validate: dot-separated ASCII alphanumeric labels with
// inner '-', the last label starting with a letter, one trailing dot allowed
function hostnameValidate(host: string): boolean {
	if(host==='')return true;
	const cps=Array.from(host,c=>c.codePointAt(0)!);cps.push(0);
	const alnum=(c: number)=>c<=0x7f&&/[A-Za-z0-9]/.test(String.fromCharCode(c));
	const alpha=(c: number)=>c<=0x7f&&/[A-Za-z]/.test(String.fromCharCode(c));
	let p=0,c: number;
	do{
		c=cps[p++];
		if(!alnum(c))return false;
		const first=c;let last: number;
		do{last=c;c=cps[p++];}while(alnum(c)||c===0x2d);
		if(last===0x2d)return false;
		if(c===0||(c===0x2e&&cps[p]===0))return alpha(first);
	}while(c===0x2e);
	return false;
}

export class TerminalSequences {
	private hyperlinkAutoId=0;
	constructor(readonly t: Terminal) {}
	// older names of terminal state kept for the view modules
	get currentDirectoryUri(): string {return this.t.currentDirectoryUri;}
	get currentFileUri(): string {return this.t.currentFileUri;}
	get allowHyperlink(): boolean {return this.t.allowHyperlink;}
	set allowHyperlink(v: boolean) {this.t.setAllowHyperlink(v);}
	get iconified(): boolean {return this.t.xtermWmIconified;}
	// Terminal::reply and Terminal::send(seq, builder); OSC replies end the
	// way the request ended (BEL or ST)
	private reply(s: string): void {this.t.send(s);}
	maybeRetreatCursor(): void {const t=this.t;t.screen.cursor.col=t.getXtermCursorColumn();t.screen.advanced=false;}
	homeCursor(): void {this.setCursorCoords(0,0);}
	clearScreen(): void {
		const t=this.t,s=t.screen;this.maybeRetreatCursor();
		const row=t.getXtermCursorRow(),initial=s.rowData.next();
		for(let i=0;i<t.rows;i++)t.ringAppend(true);
		s.insertDelta=initial;s.cursor.row=row+initial;s.advanced=false;
		t.adjustAdjustments();
	}
	clearCurrentLine(): void {
		const t=this.t,s=t.screen;this.maybeRetreatCursor();
		if(s.rowData.next()>s.cursor.row){
			const row=s.rowData.indexWritable(s.cursor.row);
			row.shrink(0);row.fill(t.colorDefaults,t.columns);t.setHardWrapped(s.cursor.row);row.attr.bidiFlags=t.getBidiFlags();
		}
	}
	clearAboveCurrent(): void {
		const t=this.t,s=t.screen;
		if(s.insertDelta>s.rowData.delta())t.setHardWrapped(s.insertDelta-1);
		for(let i=s.insertDelta;i<s.cursor.row;i++){
			if(s.rowData.next()>i){
				const row=s.rowData.indexWritable(i);
				row.shrink(0);row.fill(t.colorDefaults,t.columns);t.setHardWrapped(i);row.attr.bidiFlags=t.getBidiFlags();
			}
		}
	}
	restoreCursor(): void {this.t.restoreCursor();}
	saveCursor(): void {this.t.saveCursor();}
	switchNormalScreen(): void {this.t.switchScreen(this.t.normal);}
	switchAlternateScreen(): void {this.t.switchScreen(this.t.alternate);}
	setModeEcma(seq: Sequence,set: boolean): void {
		const t=this.t;
		for(let i=0;i<seq.size();i=seq.next(i)){
			const mode=t.modesEcma.modeFromParam(seq.collect1(i));
			if(mode<0)continue;
			t.modesEcma.set(mode,set);
			if(t.modesEcma.modeToString(mode)==='BDSM')t.maybeApplyBidiAttributes(1);
		}
	}
	updateMouseProtocol(): void {this.t.updateMouseProtocol();}
	setModePrivate(mode: number,set: boolean): void {
		const t=this.t;
		if(mode<0)return;
		t.modesPrivate.set(mode,set);
		switch(t.modesPrivate.modeToString(mode)){
			case 'DEC_132_COLUMN':
				// DECCOLM only with XTERM_DECCOLM (mode 40)
				if(t.modesPrivate.enabled('XTERM_DECCOLM')){
					t.emitResizeWindow(set?132:80,t.rows);t.region.reset();this.clearScreen();this.homeCursor();
				}
				break;
			case 'DEC_REVERSE_IMAGE':t.events.changed?.();break;
			case 'DEC_ORIGIN':this.homeCursor();break;
			case 'DECLRMM':if(!set)t.region.resetHorizontal();break;
			case 'XTERM_ALTBUF':case 'XTERM_OPT_ALTBUF':case 'XTERM_OPT_ALTBUF_SAVE_CURSOR':{
				const name=t.modesPrivate.modeToString(mode);
				if(set){
					if(name==='XTERM_OPT_ALTBUF_SAVE_CURSOR')this.saveCursor();
					this.switchAlternateScreen();
					if(name==='XTERM_OPT_ALTBUF_SAVE_CURSOR')this.clearScreen();
				}else{
					if(name==='XTERM_OPT_ALTBUF'&&t.screen===t.alternate)this.clearScreen();
					this.switchNormalScreen();
					if(name==='XTERM_OPT_ALTBUF_SAVE_CURSOR')this.restoreCursor();
				}
				t.queueAdjustmentValueChanged(t.screen.scrollDelta);
				t.setScrollbackLines(t.scrollbackLines);
				t.queueContentsChanged();
				break;
			}
			case 'XTERM_SAVE_CURSOR':if(set)this.saveCursor();else this.restoreCursor();break;
			case 'XTERM_MOUSE_X10':case 'XTERM_MOUSE_VT220':case 'XTERM_MOUSE_VT220_HIGHLIGHT':
			case 'XTERM_MOUSE_BUTTON_EVENT':case 'XTERM_MOUSE_ANY_EVENT':case 'XTERM_MOUSE_EXT':case 'XTERM_MOUSE_EXT_SGR':
				this.updateMouseProtocol();break;
			case 'XTERM_FOCUS':if(set)t.feedFocusEventInitial();break;
			case 'VTE_BIDI_BOX_MIRROR':t.maybeApplyBidiAttributes(8);break;
			case 'VTE_BIDI_AUTO':t.maybeApplyBidiAttributes(4);break;
		}
	}
	setModesPrivate(seq: Sequence,set: boolean): void {
		for(let i=0;i<seq.size();i=seq.next(i)){
			const mode=this.t.modesPrivate.modeFromParam(seq.collect1(i));
			if(mode<0)continue;
			this.setModePrivate(mode,set);
		}
	}
	saveModePrivate(seq: Sequence,save: boolean): void {
		const m=this.t.modesPrivate;
		for(let i=0;i<seq.size();i=seq.next(i)){
			const mode=m.modeFromParam(seq.collect1(i));
			if(mode<0)continue;
			if(save)m.pushSaved(mode);else this.setModePrivate(mode,m.popSaved(mode));
		}
	}
	setCharacterReplacement(slot: number): void {this.t.replacement=slot;}
	clearToBol(): void {
		const t=this.t,s=t.screen;this.maybeRetreatCursor();
		const row=t.ensureRow();t.cleanupFragments(s.cursor.row,0,s.cursor.col+1);
		for(let i=0;i<=s.cursor.col;i++){
			if(i<row.len)row.cells[i]=t.colorDefaults.clone();
			else row.append(t.colorDefaults);
		}
	}
	clearBelowCurrent(): void {
		const t=this.t,s=t.screen;this.maybeRetreatCursor();
		let i=s.cursor.row;
		if(i<s.rowData.next()){
			const row=s.rowData.indexWritable(i);
			if(row.len>s.cursor.col)t.cleanupFragments(s.cursor.row,s.cursor.col,row.len);
			row.shrink(s.cursor.col);
		}
		for(i=s.cursor.row+1;i<s.rowData.next();i++)s.rowData.indexWritable(i).shrink(0);
		const notDefaultBg=t.colorDefaults.attr.back()!==DEFAULT_BG;
		for(i=s.cursor.row;i<s.insertDelta+t.rows;i++){
			const row=s.rowData.contains(i)?s.rowData.indexWritable(i):t.ringAppend(false);
			if(notDefaultBg)row.fill(t.colorDefaults,t.columns);
			t.setHardWrapped(i);if(i>s.cursor.row)row.attr.bidiFlags=t.getBidiFlags();
		}
	}
	clearToEol(): void {
		const t=this.t,s=t.screen,row=t.ensureCursor();
		if(row.len>s.cursor.col){t.cleanupFragments(s.cursor.row,s.cursor.col,row.len);row.shrink(s.cursor.col);}
		if(t.colorDefaults.attr.back()!==DEFAULT_BG)row.fill(t.colorDefaults,t.columns);
		t.setHardWrapped(s.cursor.row);
	}
	setCursorColumn(col: number): void {
		const t=this.t,s=t.screen,o=t.modesPrivate.enabled('DEC_ORIGIN'),l=o?t.region.left:0,r=o?t.region.right:t.columns-1;
		s.cursor.col=clamp(col+l,l,r);s.advanced=false;
	}
	setCursorColumn1(col: number): void {this.setCursorColumn(col-1);}
	setCursorRow(row: number): void {
		const t=this.t,s=t.screen,o=t.modesPrivate.enabled('DEC_ORIGIN'),a=o?t.region.top:0,b=o?t.region.bottom:t.rows-1;
		s.cursor.row=clamp(row+a,a,b)+s.insertDelta;s.advanced=false;
	}
	setCursorRow1(row: number): void {this.setCursorRow(row-1);}
	setCursorCoords(row: number,col: number): void {this.setCursorColumn(col);this.setCursorRow(row);}
	setCursorCoords1(row: number,col: number): void {this.setCursorColumn1(col);this.setCursorRow1(row);}
	eraseCharacters(count: number,useBasic: boolean): void {
		const t=this.t,s=t.screen;this.maybeRetreatCursor();
		count=clamp(count,1,t.columns-s.cursor.col);
		const row=t.ensureRow();
		if(s.rowData.next()>s.cursor.row){
			t.cleanupFragments(s.cursor.row,s.cursor.col,s.cursor.col+count);
			row.fill(basicCell,s.cursor.col);
			const cell=useBasic?basicCell:t.colorDefaults;
			for(let i=0;i<count;i++){
				const col=s.cursor.col+i;
				if(col>=0){if(col<row.len)row.cells[col]=cell.clone();else row.fill(cell,col+1);}
			}
		}
	}
	moveCursorUp(rows: number): void {
		const t=this.t,s=t.screen;rows=clamp(rows,1,t.rows);this.maybeRetreatCursor();
		const top=s.cursor.row>=s.insertDelta+t.region.top?s.insertDelta+t.region.top:s.insertDelta;
		s.cursor.row=Math.max(s.cursor.row-rows,top);s.advanced=false;
	}
	moveCursorDown(rows: number): void {
		const t=this.t,s=t.screen;rows=clamp(rows,1,t.rows);this.maybeRetreatCursor();
		const bottom=s.cursor.row<=s.insertDelta+t.region.bottom?s.insertDelta+t.region.bottom:s.insertDelta+t.rows-1;
		s.cursor.row=Math.min(s.cursor.row+rows,bottom);s.advanced=false;
	}
	moveCursorBackward(columns: number): void {
		const t=this.t,s=t.screen;columns=clamp(columns,1,t.columns);this.maybeRetreatCursor();
		const left=s.cursor.col>=t.region.left?t.region.left:0;
		s.cursor.col=Math.max(s.cursor.col-columns,left);s.advanced=false;
	}
	moveCursorForward(columns: number): void {
		const t=this.t,s=t.screen;columns=clamp(columns,1,t.columns);this.maybeRetreatCursor();
		const right=s.cursor.col<=t.region.right?t.region.right:t.columns-1;
		s.cursor.col=Math.min(s.cursor.col+columns,right);s.advanced=false;
	}
	moveCursorTabBackward(count=1): void {
		if(count===0)return;
		const t=this.t,s=t.screen,col=t.getXtermCursorColumn();
		const stop=col>=t.region.left?t.region.left:0;
		s.cursor.col=t.tabstops.getPrevious(col,count,stop);s.advanced=false;
	}
	moveCursorTabForward(count=1): void {
		if(count===0)return;
		const t=this.t,s=t.screen,col=t.getXtermCursorColumn();
		if(col<s.cursor.col)return;
		const stop=col<=t.region.right?t.region.right:t.columns-1;
		const newcol=t.tabstops.getNext(col,count,stop);
		if(newcol===col)return;
		const row=t.ensureRow(),oldLen=row.len;
		row.fill(basicCell,newcol);
		if(col>=oldLen&&newcol-col<=15){
			const c=row.cells[col];c.c=9;c.attr.setColumns(newcol-col);
			for(let i=col+1;i<newcol;i++){const c=row.cells[i];c.c=9;c.attr.setColumns(1);c.attr.setFragment(true);}
		}
		s.cursor.col=newcol;s.advanced=false;
	}
	carriageReturn(): void {
		const t=this.t,s=t.screen;s.cursor.col=s.cursor.col>=t.region.left?t.region.left:0;s.advanced=false;
	}
	lineFeed(): void {this.maybeRetreatCursor();this.t.cursorDownWithScrolling(true);this.t.maybeApplyBidiAttributes(15);}
	// seq_parse_sgr_color<redbits,greenbits,bluebits>: returns the index of
	// the last consumed parameter and the color, if any
	seqParseSgrColor(seq: Sequence,index: number,deco: boolean): [number,number|undefined] {
		let i=index,red=-1,green=-1,blue=-1;
		if(seq.paramNonfinal(i)){
			switch(seq.param(++i)){
				case SGR_COLOR_SPEC_RGB:{
					const n=seq.next(i)-i;if(n<4)return [i,undefined];
					if(n>4&&!seq.paramDefault(++i))return [i,undefined];
					red=seq.param(++i);green=seq.param(++i);blue=seq.param(++i);break;
				}
				case SGR_COLOR_SPEC_LEGACY:{if(seq.next(i)-i<2)return [i,undefined];const v=seq.param(++i);return [i,v>=0&&v<256?v:undefined];}
				default:return [i,undefined];
			}
		}else{
			i=seq.next(i);
			switch(seq.param(i)){
				case SGR_COLOR_SPEC_RGB:i=seq.next(i);red=seq.param(i);i=seq.next(i);green=seq.param(i);i=seq.next(i);blue=seq.param(i);break;
				case SGR_COLOR_SPEC_LEGACY:{i=seq.next(i);const v=seq.param(i);return [i,(v&0xff)===v?v:undefined];}
				default:return [i,undefined];
			}
		}
		if([red,green,blue].some(v=>(v&0xff)!==v))return [i,undefined];
		return [i,deco?8192|((red>>4)<<9)|((green>>3)<<4)|(blue>>4):0x1000000|(red<<16)|(green<<8)|blue];
	}
	eraseInDisplay(s: Sequence): void {
		switch(s.collect1(0)){
			case -1:case 0:this.clearBelowCurrent();break;
			case 1:this.clearAboveCurrent();this.clearToBol();break;
			case 2:this.clearScreen();break;
			case 3:this.t.dropScrollback();break;
		}
	}
	eraseInLine(s: Sequence): void {
		switch(s.collect1(0)){case -1:case 0:this.clearToEol();break;case 1:this.clearToBol();break;case 2:this.clearCurrentLine();break;}
	}
	// get_osc_color_index: -1 for the known but unimplemented OSC 5 colors
	getOscColorIndex(osc: number,value: number): number|undefined {
		if(value<0)return;
		let index: number;
		if(osc===OSC_XTERM_SET_COLOR||osc===OSC_XTERM_RESET_COLOR){
			if(value<DEFAULT_FG)return value;
			index=value-DEFAULT_FG;
		}else index=value;
		switch(index){case 0:return BOLD_FG;case 1:case 2:case 3:case 4:return -1;}
	}
	setColor(seq: Sequence,tokens: string[],osc: number): void {
		for(let i=0;i<tokens.length;i++){
			const value=tokenNumber(tokens[i]);
			if(++i===tokens.length)break;
			const index=value===undefined?undefined:this.getOscColorIndex(osc,value);
			if(index===undefined)continue;
			this.setColorIndex(seq,tokens[i],value!,index,DEFAULT_FG,osc);
		}
	}
	setColorIndex(seq: Sequence,str: string,number: number,index: number,fallback: number,osc: number): void {
		const palette=this.t.palette;
		if(str==='?'){
			let color=black;
			const c=(index!==-1?palette.getColor(index):undefined)??(fallback!==-1?palette.getColor(fallback):undefined);
			if(c)color=c;
			const st=seq.st()===7?'\x07':'\x1b\\';
			this.reply('\x1b]'+osc+';'+(number!==-1?number+';':'')+rgbString(color)+st);
		}else if(index!==-1){const color=parseColor(str);if(color)palette.setColor(index,0,color);}
	}
	setSpecialColor(seq: Sequence,tokens: string[],index: number,fallback: number,osc: number): void {
		if(tokens.length===0)return;
		this.setColorIndex(seq,tokens[0],-1,index,fallback,osc);
	}
	resetColor(tokens: string[],rest: string,hasToken: boolean,osc: number): void {
		const palette=this.t.palette;
		if(!hasToken||rest.length===0){
			if(osc===OSC_XTERM_RESET_COLOR)for(let idx=0;idx<DEFAULT_FG;idx++)palette.resetColor(idx,0);
			palette.resetColor(BOLD_FG,0);
			return;
		}
		for(const token of tokens){
			const value=tokenNumber(token);
			if(value===undefined)continue;
			const index=this.getOscColorIndex(osc,value);
			if(index!==undefined&&index!==-1)palette.resetColor(index,0);
		}
	}
	setCurrentDirectoryUri(rest: string|undefined): void {
		let uri='';
		if(rest!==undefined&&rest.length>0){uri=rest;if(gFilenameFromUri(uri)===undefined)uri='';}
		this.t.setCurrentDirectoryUriPending(uri);
	}
	setCurrentFileUri(rest: string|undefined): void {
		let uri='';
		if(rest!==undefined&&rest.length>0){uri=rest;if(gFilenameFromUri(uri)===undefined)uri='';}
		this.t.setCurrentFileUriPending(uri);
	}
	setCurrentHyperlink(tokens: string[],rest: string): void {
		const t=this.t;
		if(tokens.length===0)return;
		if(!t.allowHyperlink)return;
		let hyperlink='';
		for(const sub of tokens[0].split(':')){
			if(sub.length<3)continue;
			if(!sub.startsWith('id='))continue;
			if(utf8Length(sub)>3+VTE_HYPERLINK_ID_LENGTH_MAX)break;
			hyperlink=sub.slice(3);break;
		}
		if(hyperlink.length===0)hyperlink=':'+this.hyperlinkAutoId++;
		if(tokens.length<2)return;
		hyperlink+=';';
		const uri=rest.slice(tokens[0].length+1),len=utf8Length(uri);
		let idx: number;
		if(len>0&&len<=VTE_HYPERLINK_URI_LENGTH_MAX)idx=t.screen.rowData.getHyperlinkIdx(hyperlink+uri);
		else idx=t.screen.rowData.getHyperlinkIdx();
		t.defaults.attr.hyperlinkIdx=idx;
	}
	setCurrentShellIntegrationMode(tokens: string[],rest: string): void {
		const t=this.t;
		if(tokens.length===0||rest.length===0)return;
		switch(tokens[0]){
			case 'A':t.defaults.attr.setShellintegration(1);break;
			case 'B':t.defaults.attr.setShellintegration(2);break;
			case 'C':t.defaults.attr.setShellintegration(0);break;
			case 'L':
				while(t.screen.cursor.col>0||t.screen.rowData.isSoftWrapped(t.screen.cursor.row-1)){this.setCursorColumn(0);t.cursorDownWithScrolling(true);}
				t.maybeApplyBidiAttributes(15);break;
		}
	}
	private scrollingRegionCopy(){return this.t.region.clone();}

	// The command handlers below follow the enabled parser-cmd.hh order.
	NONE(_s: Sequence): void {}
	GRAPHIC(s: Sequence): void {this.t.insertChar(s.terminator(),false);}
	// ACS: every announced code conformance level is accepted and ignored
	ACS(_s: Sequence): void {}
	BEL(_s: Sequence): void {this.t.queueBell();}
	BS(_s: Sequence): void {this.moveCursorBackward(1);}
	CBT(s: Sequence): void {this.moveCursorTabBackward(s.collect1(0,1));}
	CHA(s: Sequence): void {this.setCursorColumn1(s.collect1(0,1,1,this.t.columns));}
	CHT(s: Sequence): void {this.moveCursorTabForward(s.collect1(0,1));}
	CNL(s: Sequence): void {this.carriageReturn();this.moveCursorDown(s.collect1(0,1));}
	CPL(s: Sequence): void {this.carriageReturn();this.moveCursorUp(s.collect1(0,1));}
	CR(_s: Sequence): void {this.carriageReturn();}
	CTC(s: Sequence): void {
		const t=this.t;
		switch(s.collect1(0)){case -1:case 0:t.tabstops.set(t.getXtermCursorColumn());break;case 2:t.tabstops.unset(t.getXtermCursorColumn());break;case 4:case 5:t.tabstops.clear();break;}
	}
	CUB(s: Sequence): void {this.moveCursorBackward(s.collect1(0,1));}
	CUD(s: Sequence): void {this.moveCursorDown(s.collect1(0,1));}
	CUF(s: Sequence): void {this.moveCursorForward(s.collect1(0,1));}
	CUP(s: Sequence): void {
		const t=this.t;
		this.setCursorCoords1(s.collect1(0,1,1,t.rows),s.collect1(s.next(0),1,1,t.columns));
	}
	CUU(s: Sequence): void {this.moveCursorUp(s.collect1(0,1));}
	// level 61 (g_test_flags is 0 outside the test suite), 132 columns, horizontal scrolling, colour text
	DA1(s: Sequence): void {if(s.collect1(0,0)!==0)return;this.reply(CSI('?',[61,1,21,22],'c'));}
	DA2(s: Sequence): void {if(s.collect1(0,0)!==0)return;this.reply(CSI('>',[61,firmwareVersion,1],'c'));}
	DA3(s: Sequence): void {if(s.collect1(0,0)!==0)return;this.reply(DCS('',[],'!|','7E565445'));}
	DCH(s: Sequence): void {
		const t=this.t,row=t.getXtermCursorRow(),col=t.getXtermCursorColumn();
		if(col<t.region.left||col>t.region.right)return;
		this.maybeRetreatCursor();
		const count=s.collect1(0,1),r=this.scrollingRegionCopy();
		r.setVertical(row,row);r.setHorizontal(col,r.right);
		t.scrollTextLeft(r,count,true);
	}
	DECALN(_s: Sequence): void {
		const t=this.t,s=t.screen;t.region.reset();t.modesPrivate.setNamed('DEC_ORIGIN',false);this.homeCursor();
		for(let i=s.insertDelta;i<s.insertDelta+t.rows;i++){
			while(s.rowData.next()<=i)t.ringAppend(false);
			t.adjustAdjustments();
			const row=s.rowData.indexWritable(i),c=basicCell.clone();c.c=69;c.attr.setColumns(1);
			row.shrink(0);row.fill(c,t.columns);
		}
	}
	DECBI(_s: Sequence): void {this.maybeRetreatCursor();this.t.cursorLeftWithScrolling(true);}
	DECDC(s: Sequence): void {
		const t=this.t,row=t.getXtermCursorRow(),col=t.getXtermCursorColumn();
		if(!t.region.containsRowCol(row,col))return;
		const count=s.collect1(0,1),r=this.scrollingRegionCopy();
		r.setHorizontal(col,r.right);t.scrollTextLeft(r,count,true);
	}
	DECFI(_s: Sequence): void {
		const t=this.t;
		if(t.screen.cursor.col===t.columns&&t.region.right<t.columns-1)this.maybeRetreatCursor();
		t.cursorRightWithScrolling(true);
	}
	DECIC(s: Sequence): void {
		const t=this.t,row=t.getXtermCursorRow(),col=t.getXtermCursorColumn();
		if(!t.region.containsRowCol(row,col))return;
		const count=s.collect1(0,1),r=this.scrollingRegionCopy();
		r.setHorizontal(col,r.right);t.scrollTextRight(r,count,true);
	}
	DECKPAM(_s: Sequence): void {this.setModePrivate(this.t.modesPrivate.modeFromParam(66),true);}
	DECKPNM(_s: Sequence): void {this.setModePrivate(this.t.modesPrivate.modeFromParam(66),false);}
	DECPCTERM_OR_XTERM_RPM(s: Sequence): void {if(s.sizeFinal()<=1)this.XTERM_RPM(s);}
	DECRC(_s: Sequence): void {this.restoreCursor();}
	DECREQTPARM(s: Sequence): void {
		switch(s.collect1(0)){
			case -1:case 0:this.reply(CSI('',[2,1,1,120,120,1,0],'x'));break;
			case 1:this.reply(CSI('',[3,1,1,120,120,1,0],'x'));break;
		}
	}
	DECREQTPARM_OR_WYCDIR(s: Sequence): void {if(s.sizeFinal()<=1)this.DECREQTPARM(s);}
	DECRQCRA(s: Sequence): void {this.reply(DCS('',[s.collect1(0)],'!~','0000'));}
	DECRQM_DEC(s: Sequence): void {const p=s.collect1(0);this.reply(CSI('?',[p,this.t.modesPrivate.report(p)],'$y'));}
	DECRQM_ECMA(s: Sequence): void {const p=s.collect1(0);this.reply(CSI('',[p,this.t.modesEcma.report(p)],'$y'));}
	DECRQPSR(s: Sequence): void {switch(s.collect1(0)){case 1:case 2:this.reply(DCS('',[0],'$u',''));break;}}
	DECRQSS(s: Sequence): void {
		const p=new Parser();p.feed(0x9b);
		let rv=SeqType.NONE,i=0;
		const str=s.string();
		for(;i<str.length;i++){const c=str[i];if(c<0x20||c>=0x7f)break;rv=p.feed(c);}
		const req=new Sequence(p),t=this.t;
		if(i!==str.length||rv!==SeqType.CSI||req.size()>0){this.reply(DCS('',[0],'$r',''));return;}
		switch(req.command()){
			case Command.DECSCUSR:this.reply(DCS('',[1],'$r',params([t.cursorStyle])+' q'));break;
			case Command.DECSTBM:this.reply(DCS('',[1],'$r',params([t.region.top+1,t.region.bottom+1])+'r'));break;
			case Command.DECSLRM_OR_SCOSC:this.reply(DCS('',[1],'$r',params([t.region.left+1,t.region.right+1])+'s'));break;
			default:this.reply(DCS('',[0],'$r',''));
		}
	}
	DECRQTSR(s: Sequence): void {switch(s.collect1(0)){case 1:case 2:this.reply(DCS('',[0],'$s',''));break;}}
	DECSC(_s: Sequence): void {this.saveCursor();}
	// upstream has the DECSCL body disabled
	DECSCL(_s: Sequence): void {}
	DECSCUSR(s: Sequence): void {const p=s.collect1(0,0);if(p>=0&&p<=6)this.t.setCursorStyle(p);}
	DECSED(s: Sequence): void {this.eraseInDisplay(s);}
	DECSEL(s: Sequence): void {this.eraseInLine(s);}
	DECSLPP(s: Sequence): void {
		let p=s.collect1(0);
		if(p===0)p=24;else if(p<24)return;
		this.t.emitResizeWindow(this.t.columns,p);
	}
	DECSLPP_OR_XTERM_WM(s: Sequence): void {const p=s.collect1(0);if(p>0&&p<24)this.XTERM_WM(s);else this.DECSLPP(s);}
	DECSLRM(s: Sequence): void {
		const t=this.t,left=s.collect1(0,1,1,t.columns),right=s.collect1(s.next(0),t.columns,1,t.columns);
		if(right<=left)return;
		t.region.setHorizontal(left-1,right-1);
		if(t.region.isRestricted())while(t.screen.rowData.next()<t.screen.insertDelta+t.rows)t.screen.rowData.insert(t.screen.rowData.next(),t.getBidiFlags());
		this.homeCursor();
	}
	DECSLRM_OR_SCOSC(s: Sequence): void {if(this.t.modesPrivate.enabled('DECLRMM'))this.DECSLRM(s);else this.SCOSC(s);}
	DECSR(s: Sequence): void {const token=s.collect1(0);this.t.reset(true,true);this.reply(CSI('',[token],'*q'));}
	DECST8C(s: Sequence): void {if(s.collect1(0)!==5)return;this.t.tabstops.reset(8);this.t.tabstops.unset(0);}
	DECSTBM(s: Sequence): void {
		const t=this.t,top=s.collect1(0,1,1,t.rows),bottom=s.collect1(s.next(0),t.rows,1,t.rows);
		if(bottom<=top)return;
		t.region.setVertical(top-1,bottom-1);
		if(t.region.isRestricted())while(t.screen.rowData.next()<t.screen.insertDelta+t.rows)t.screen.rowData.insert(t.screen.rowData.next(),t.getBidiFlags());
		this.homeCursor();
	}
	DECSTR(_s: Sequence): void {this.t.reset(false,false);}
	DL(s: Sequence): void {
		const t=this.t,row=t.getXtermCursorRow(),col=t.getXtermCursorColumn();
		if(!t.region.containsRowCol(row,col))return;
		this.carriageReturn();
		const count=s.collect1(0,1),r=this.scrollingRegionCopy();
		r.setVertical(row,r.bottom);t.scrollTextUp(r,count,true);
	}
	private cursorReport(): [number,number] {
		const t=this.t,o=t.modesPrivate.enabled('DEC_ORIGIN'),r=t.region;
		const top=o?r.top:0,bottom=o?r.bottom:t.rows-1,left=o?r.left:0,right=o?r.right:t.columns-1;
		return [clamp(t.getXtermCursorRow(),top,bottom)-top+1,clamp(t.getXtermCursorColumn(),left,right)-left+1];
	}
	DSR_DEC(s: Sequence): void {
		switch(s.collect1(0)){
			case 6:this.reply(CSI('?',[...this.cursorReport(),1],'R'));break;
			case 15:this.reply(CSI('?',[13],'n'));break;
			case 25:this.reply(CSI('?',[21],'n'));break;
			case 26:this.reply(CSI('?',[27,0,0,5],'n'));break;
			case 55:this.reply(CSI('?',[53],'n'));break;
			case 56:this.reply(CSI('?',[57,0],'n'));break;
			case 62:this.reply(CSI('',[0],'*{'));break;
			case 63:this.reply(DCS('',[s.collect1(1)],'!~','0000'));break;
			case 75:this.reply(CSI('?',[70],'n'));break;
			case 85:this.reply(CSI('?',[83],'n'));break;
		}
	}
	DSR_ECMA(s: Sequence): void {
		switch(s.collect1(0)){
			case 5:this.reply(CSI('',[0],'n'));break;
			case 6:this.reply(CSI('',this.cursorReport(),'R'));break;
		}
	}
	ECH(s: Sequence): void {this.eraseCharacters(s.collect1(0,1),false);}
	ED(s: Sequence): void {this.eraseInDisplay(s);}
	EL(s: Sequence): void {this.eraseInLine(s);}
	FF(s: Sequence): void {this.LF(s);}
	GnDm(s: Sequence): void {
		const replacement=s.charset()===Charset.DEC_SPECIAL_GRAPHIC;
		const slot=s.slot();
		if(slot>=2)return;
		this.t.replacements[slot]=replacement;
	}
	HPA(s: Sequence): void {this.setCursorColumn1(s.collect1(0,1,1,this.t.columns));}
	// upstream has the HPR body disabled
	HPR(_s: Sequence): void {}
	HT(_s: Sequence): void {this.moveCursorTabForward();}
	HTJ(_s: Sequence): void {this.moveCursorTabForward();}
	HTS(_s: Sequence): void {this.t.tabstops.set(this.t.getXtermCursorColumn());}
	HVP(s: Sequence): void {this.CUP(s);}
	ICH(s: Sequence): void {
		const t=this.t,row=t.getXtermCursorRow(),col=t.getXtermCursorColumn();
		if(col<t.region.left||col>t.region.right)return;
		this.maybeRetreatCursor();
		const count=s.collect1(0,1),r=this.scrollingRegionCopy();
		r.setVertical(row,row);r.setHorizontal(col,r.right);
		t.scrollTextRight(r,count,true);
	}
	IL(s: Sequence): void {
		const t=this.t,row=t.getXtermCursorRow(),col=t.getXtermCursorColumn();
		if(!t.region.containsRowCol(row,col))return;
		this.carriageReturn();
		const count=s.collect1(0,1),r=this.scrollingRegionCopy();
		r.setVertical(row,r.bottom);t.scrollTextDown(r,count,true);
	}
	IND(s: Sequence): void {this.LF(s);}
	LF(_s: Sequence): void {this.lineFeed();}
	LS0(_s: Sequence): void {this.setCharacterReplacement(0);}
	LS1(_s: Sequence): void {this.setCharacterReplacement(1);}
	// G2/G3 locking and single shifts are parsed but have no effect upstream
	LS1R(_s: Sequence): void {}
	LS2(_s: Sequence): void {}
	LS2R(_s: Sequence): void {}
	LS3(_s: Sequence): void {}
	LS3R(_s: Sequence): void {}
	NEL(_s: Sequence): void {this.t.cursorDownWithScrolling(true);this.carriageReturn();}
	OSC(s: Sequence): void {
		const str=s.stringUtf8(),tok=new StringTokeniser(str);
		const osc=tokenNumber(tok.tokens[0]);
		if(osc===undefined)return;
		// the iterator after the number: tokens/rest past the first ';'
		const has=tok.tokens.length>1,tokens=tok.tokens.slice(1),rest=has?str.slice(tok.starts[1]):'';
		const t=this.t;
		switch(osc){
			case OSC_VTECWF:this.setCurrentFileUri(has?rest:undefined);break;
			case OSC_VTECWD:this.setCurrentDirectoryUri(has?rest:undefined);break;
			case OSC_VTEHYPER:this.setCurrentHyperlink(tokens,rest);break;
			case OSC_ITERM2_SHELL_INTEGRATION:this.setCurrentShellIntegrationMode(tokens,rest);break;
			case -1:case OSC_XTERM_SET_WINDOW_AND_ICON_TITLE:case OSC_XTERM_SET_WINDOW_TITLE:{
				let title='';
				if(has&&utf8Length(rest)<VTE_WINDOW_TITLE_MAX_LENGTH)title=rest;
				t.setWindowTitlePending(title);
				break;
			}
			case OSC_XTERM_SET_COLOR:case OSC_XTERM_SET_COLOR_SPECIAL:this.setColor(s,tokens,osc);break;
			case OSC_XTERM_SET_COLOR_TEXT_FG:this.setSpecialColor(s,tokens,DEFAULT_FG,-1,osc);break;
			case OSC_XTERM_SET_COLOR_TEXT_BG:this.setSpecialColor(s,tokens,DEFAULT_BG,-1,osc);break;
			case OSC_XTERM_SET_COLOR_CURSOR_BG:this.setSpecialColor(s,tokens,CURSOR_BG,DEFAULT_FG,osc);break;
			case OSC_XTERM_SET_COLOR_HIGHLIGHT_BG:this.setSpecialColor(s,tokens,HIGHLIGHT_BG,DEFAULT_FG,osc);break;
			case OSC_XTERM_SET_COLOR_HIGHLIGHT_FG:this.setSpecialColor(s,tokens,HIGHLIGHT_FG,DEFAULT_BG,osc);break;
			case OSC_XTERM_RESET_COLOR:case OSC_XTERM_RESET_COLOR_SPECIAL:this.resetColor(tokens,rest,has,osc);break;
			case OSC_XTERM_RESET_COLOR_TEXT_FG:t.palette.resetColor(DEFAULT_FG,0);break;
			case OSC_XTERM_RESET_COLOR_TEXT_BG:t.palette.resetColor(DEFAULT_BG,0);break;
			case OSC_XTERM_RESET_COLOR_CURSOR_BG:t.palette.resetColor(CURSOR_BG,0);break;
			case OSC_XTERM_RESET_COLOR_HIGHLIGHT_BG:t.palette.resetColor(HIGHLIGHT_BG,0);break;
			case OSC_XTERM_RESET_COLOR_HIGHLIGHT_FG:t.palette.resetColor(HIGHLIGHT_FG,0);break;
			// icon title, X properties, fonts, mouse/Tek colors, OSC 777 and the
			// other numbers in osc.hh are parsed and ignored
			case OSC_XTERM_SET_ICON_TITLE:default:break;
		}
	}
	REP(s: Sequence): void {
		const t=this.t;if(t.lastGraphic===0)return;
		const count=s.collect1(0,1,1,t.columns-t.screen.cursor.col);
		for(let i=0;i<count;i++)t.insertChar(t.lastGraphic,true);
	}
	RI(_s: Sequence): void {this.maybeRetreatCursor();this.t.cursorUpWithScrolling(true);}
	RIS(_s: Sequence): void {this.t.reset(true,true);}
	RM_DEC(s: Sequence): void {this.setModesPrivate(s,false);}
	RM_ECMA(s: Sequence): void {this.setModeEcma(s,false);}
	SCORC(_s: Sequence): void {this.restoreCursor();}
	SCOSC(_s: Sequence): void {this.saveCursor();}
	SCP(s: Sequence): void {
		switch(s.collect1(0)){case -1:case 0:case 1:this.t.bidiRtl=false;break;case 2:this.t.bidiRtl=true;break;default:return;}
		this.t.maybeApplyBidiAttributes(2);
	}
	SD(s: Sequence): void {this.t.scrollTextDown(this.t.region,Math.max(s.collect1(0,1),1),true);}
	SD_OR_XTERM_IHMT(s: Sequence): void {if(s.sizeFinal()<=1)this.SD(s);}
	SGR(s: Sequence): void {
		const t=this.t;if(s.size()===0){t.resetDefaultAttributes(false);return;}
		for(let i=0;i<s.size();i=s.next(i)){
			const p=s.param(i),a=t.defaults.attr;
			switch(p){
				case -1:case 0:t.resetDefaultAttributes(false);break;case 1:a.setBold(true);break;case 2:a.setDim(true);break;case 3:a.setItalic(true);break;
				case 4:{let v=1;if(s.paramNonfinal(i)){v=s.paramRange(i+1,1,0,5,-2);if(v===-2)break;}a.setUnderline(v);break;}
				case 5:case 6:a.setBlink(true);break;case 7:a.setReverse(true);break;case 8:a.setInvisible(true);break;case 9:a.setStrikethrough(true);break;
				case 21:a.setUnderline(2);break;case 22:a.unset(BOLD|DIM);break;case 23:a.setItalic(false);break;case 24:a.setUnderline(0);break;
				case 25:a.setBlink(false);break;case 27:a.setReverse(false);break;case 28:a.setInvisible(false);break;case 29:a.setStrikethrough(false);break;
				case 38:case 48:case 58:{let v:number|undefined;[i,v]=this.seqParseSgrColor(s,i,p===58);if(v!==undefined){if(p===38)a.setFore(v);else if(p===48)a.setBack(v);else a.setDeco(v);}break;}
				case 39:a.setFore(DEFAULT_FG);break;case 49:a.setBack(DEFAULT_BG);break;case 53:a.setOverline(true);break;case 55:a.setOverline(false);break;case 59:a.setDeco(DEFAULT_FG);break;
				default:if(p>=30&&p<=37)a.setFore(512+p-30);else if(p>=40&&p<=47)a.setBack(512+p-40);else if(p>=90&&p<=97)a.setFore(520+p-90);else if(p>=100&&p<=107)a.setBack(520+p-100);
			}
		}
		t.colorDefaults.attr.copyColors(t.defaults.attr);
	}
	SL(s: Sequence): void {
		const t=this.t;
		if(!t.region.containsRowCol(t.getXtermCursorRow(),t.getXtermCursorColumn()))return;
		t.scrollTextLeft(t.region,Math.max(s.collect1(0,1),1),true);
	}
	SM_DEC(s: Sequence): void {this.setModesPrivate(s,true);}
	SM_ECMA(s: Sequence): void {this.setModeEcma(s,true);}
	SPD(s: Sequence): void {
		switch(s.collect1(0)){case -1:case 0:this.t.bidiRtl=false;break;case 3:this.t.bidiRtl=true;break;default:return;}
		this.t.maybeApplyBidiAttributes(2);
	}
	SR(s: Sequence): void {
		const t=this.t;
		if(!t.region.containsRowCol(t.getXtermCursorRow(),t.getXtermCursorColumn()))return;
		t.scrollTextRight(t.region,Math.max(s.collect1(0,1),1),true);
	}
	SS2(_s: Sequence): void {}
	SS3(_s: Sequence): void {}
	SU(s: Sequence): void {this.t.scrollTextUp(this.t.region,Math.max(s.collect1(0,1),1),true);}
	SUB(_s: Sequence): void {this.t.insertChar(0xfffd,true);}
	TBC(s: Sequence): void {
		const t=this.t;
		switch(s.collect1(0)){case -1:case 0:t.tabstops.unset(t.getXtermCursorColumn());break;case 2:case 3:case 5:t.tabstops.clear();break;}
	}
	TCC(_s: Sequence): void {}
	TSR(s: Sequence): void {const p=s.collect1(0);if(p<1||p>this.t.columns)return;this.t.tabstops.unset(p-1);}
	VPA(s: Sequence): void {this.maybeRetreatCursor();this.setCursorRow1(s.collect1(0,1,1,this.t.rows));}
	// upstream has the VPR body disabled
	VPR(_s: Sequence): void {}
	VT(s: Sequence): void {this.LF(s);}
	XTERM_RPM(s: Sequence): void {this.saveModePrivate(s,false);}
	XTERM_SHIFTESCAPE(_s: Sequence): void {}
	XTERM_SMGRAPHICS(s: Sequence): void {this.reply(CSI('?',[s.collect1(0),1,-2,-2],'S'));}
	XTERM_SPM(s: Sequence): void {this.saveModePrivate(s,true);}
	XTERM_VERSION(s: Sequence): void {if(s.collect1(0,0)!==0)return;this.reply(DCS('>',[],'|','VTE('+firmwareVersion+')'));}
	XTERM_WM(s: Sequence): void {
		const t=this.t,p=s.collect1(0);
		switch(p){
			case XTERM_WM.RESTORE_WINDOW:t.xtermWmIconified=false;break;
			case XTERM_WM.MINIMIZE_WINDOW:t.xtermWmIconified=true;break;
			case XTERM_WM.SET_WINDOW_SIZE_PIXELS:{
				const {values:[height,width]}=s.collect(1,2);
				// upstream divides the width by the cell height and the height by the cell width
				if(width!==-1&&height!==-1)t.emitResizeWindow(Math.trunc(width/Math.trunc(t.cellHeight)),Math.trunc(height/Math.trunc(t.cellWidth)));
				break;
			}
			case XTERM_WM.SET_WINDOW_SIZE_CELLS:{
				const {values:[height,width]}=s.collect(1,2);
				if(width!==-1&&height!==-1)t.emitResizeWindow(width,height);
				break;
			}
			case XTERM_WM.GET_WINDOW_STATE:this.reply(CSI('',[t.xtermWmIconified?2:1],'t'));break;
			case XTERM_WM.GET_WINDOW_POSITION:this.reply(CSI('',[3,0,0],'t'));break;
			case XTERM_WM.GET_WINDOW_SIZE_PIXELS:
				this.reply(CSI('',[4,Math.trunc(t.rows*t.cellHeightUnscaled),Math.trunc(t.columns*t.cellWidthUnscaled)],'t'));break;
			case XTERM_WM.GET_WINDOW_SIZE_CELLS:this.reply(CSI('',[8,t.rows,t.columns],'t'));break;
			case XTERM_WM.GET_SCREEN_SIZE_CELLS:
				this.reply(CSI('',[9,Math.trunc(t.screenHeight/Math.trunc(t.cellHeight)),Math.trunc(t.screenWidth/Math.trunc(t.cellWidth))],'t'));break;
			case XTERM_WM.GET_ICON_TITLE:this.reply('\x1b]L\x1b\\');break;
			case XTERM_WM.GET_WINDOW_TITLE:this.reply('\x1b]l\x1b\\');break;
			case XTERM_WM.TITLE_STACK_PUSH:
				switch(s.collect1(1)){
					case -1:case OSC_XTERM_SET_WINDOW_AND_ICON_TITLE:case OSC_XTERM_SET_WINDOW_TITLE:
						if(t.titleStack.length>=VTE_WINDOW_TITLE_STACK_MAX_DEPTH)t.titleStack.shift();
						t.titleStack.push(t.hasPendingTitle()?t.getWindowTitlePending():t.windowTitle);
						break;
				}
				break;
			case XTERM_WM.TITLE_STACK_POP:
				switch(s.collect1(1)){
					case -1:case OSC_XTERM_SET_WINDOW_AND_ICON_TITLE:case OSC_XTERM_SET_WINDOW_TITLE:
						if(t.titleStack.length===0)break;
						t.setWindowTitlePending(t.titleStack.pop()!);
						break;
				}
				break;
		}
	}
	dispatch(s: Sequence): void {
		const command=s.command();
		// Active parser commands all have a corresponding handler. NOP entries
		// in parser-cmd.hh are excluded from the wasm build and do nothing.
		if(command>=Command.ACK)return;
		const key=Command[command] as keyof TerminalSequences;
		const handler=this[key];
		if(typeof handler==='function')(handler as (s: Sequence)=>void).call(this,s);
		else this.t.pendingCommands.add(command);
	}
}
