// VTE 0.76.6 src/vte.cc, vteinternal.hh: terminal screen state, processing,
// signals, text extraction, selection, search, regex matches and settings.
// Copyright (C) 2001-2004,2009,2010 Red Hat, Inc.; Copyright (C) 2008-2018 Christian Persch.
// SPDX-License-Identifier: LGPL-3.0-or-later
//
// Skipped vte.cc functions, with the module that owns the behavior instead:
// invalidate_* and the update rects (paint.ts redraws on events.changed),
// GTK realize/unrealize/measure/size_allocate/style/draw/snapshot, fonts
// and cursor/text blink timers (widget-drawing-area.ts, paint.ts,
// fonts-pangocairo.ts), widget_key_press/release, widget_paste and IM
// (keyboard.ts), mouse events, autoscroll and selection gestures (mouse.ts,
// selection.ts), PTY plumbing, child watch, pty_io_read/write and the
// process scheduler (pty.ts; the view feeds bytes synchronously),
// accessibility (no a11y in the port), process_incoming_pcterm and the ICU
// converter (the wasm build has -Dicu=false), checksum_area (VTE_DEBUG only),
// set_background_alpha/set_clear_background (paint.ts reads the palette).
import { Cell, basicCell, type CellAttr } from './cell.ts';
import { DEFAULT_BG, DEFAULT_FG } from './color-triple.ts';
import { ALL_MASK } from './attr.ts';
import { Ring, type VisualPosition } from './ring.ts';
import { RowData } from './vterowdata.ts';
import { ECMA, Private } from './modes.ts';
import { Tabstops } from './tabstops.ts';
import { ParserInput, SeqType } from './parser-state.ts';
import { unicharWidth } from './unicode-width.ts';
import { appendUnichar, appendToString } from './vteunistr.ts';
import { TerminalSequences } from './vteseq.ts';
import { Selection, type Span } from './selection.ts';
import { Palette } from './palette.ts';
import { pcre2Match, PCRE2_NOTEMPTY, PCRE2_PARTIAL_SOFT, PCRE2_ERROR_PARTIAL, type VteRegex } from './regex.ts';

export const clamp = (n: number, lo: number, hi: number) => Math.max(lo,Math.min(n,hi));
const lineDrawingMap = [0x0020,0x25c6,0x2592,0x2409,0x240c,0x240d,0x240a,0x00b0,
	0x00b1,0x2424,0x240b,0x2518,0x2510,0x250c,0x2514,0x253c,
	0x23ba,0x23bb,0x2500,0x23bc,0x23bd,0x251c,0x2524,0x2534,
	0x252c,0x2502,0x2264,0x2265,0x03c0,0x2260,0x00a3,0x00b7];

// vtedefines.hh
export const VTE_SCROLLBACK_INIT=512,VTE_ROWS=24,VTE_COLUMNS=80;
export const VTE_FONT_SCALE_MIN=0.25,VTE_FONT_SCALE_MAX=4,VTE_CELL_SCALE_MIN=1,VTE_CELL_SCALE_MAX=2;
export const VTE_MIN_GRID_WIDTH=2,VTE_MIN_GRID_HEIGHT=1;
const VTE_BELL_MINIMUM_TIME_DIFFERENCE=100;// ms; upstream compares g_get_monotonic_time microseconds
const G_MAXLONG=0x7fffffff;
const WORD_CHAR_EXCEPTIONS_DEFAULT='-#%&+,./=?@\\_~·';
// vteenums.h public enums, by value
export const CursorBlinkMode={SYSTEM:0,ON:1,OFF:2} as const;
export const CursorShape={BLOCK:0,IBEAM:1,UNDERLINE:2} as const;
export const TextBlinkMode={NEVER:0,FOCUSED:1,UNFOCUSED:2,ALWAYS:3} as const;
export const EraseBinding={AUTO:0,ASCII_BACKSPACE:1,ASCII_DELETE:2,DELETE_SEQUENCE:3,TTY:4} as const;
export type VteFormat='text'|'html';
// vteinternal.hh MouseTrackingMode
export const MouseTrackingMode={NONE:0,SEND_XY_ON_CLICK:1,SEND_XY_ON_BUTTON:2,HILITE_TRACKING:3,CELL_MOTION_TRACKING:4,ALL_MOTION_TRACKING:5} as const;
// Terminal::PendingChanges
const PENDING_TITLE=1<<0,PENDING_CWD=1<<1,PENDING_CWF=1<<2;

// _VteCharAttributes, one per code point of the extracted text (upstream
// keeps one per UTF-8 byte; every consumer here indexes code points).
export type CharAttributes={row:number;column:number;columns:number};

export class ScrollingRegion {
	top=0; bottom=0; left=0; right=0;
	constructor(public width: number,public height: number) {this.reset();}
	isRestricted(): boolean {return this.top!==0||this.bottom!==this.height-1||this.left!==0||this.right!==this.width-1;}
	containsRowCol(row: number,col: number): boolean {
		return row>=this.top&&row<=this.bottom&&col>=this.left&&col<=this.right;
	}
	setVertical(t: number,b: number): void {this.top=t;this.bottom=b;}
	resetVertical(): void {this.setVertical(0,this.height-1);}
	setHorizontal(l: number,r: number): void {this.left=l;this.right=r;}
	resetHorizontal(): void {this.setHorizontal(0,this.width-1);}
	reset(): void {this.resetVertical();this.resetHorizontal();}
	resetWithSize(w: number,h: number): void {this.width=w;this.height=h;this.reset();}
	clone(): ScrollingRegion {const r=new ScrollingRegion(this.width,this.height);r.setVertical(this.top,this.bottom);r.setHorizontal(this.left,this.right);return r;}
}
type SavedCursor = {
	row: number; col: number; advanced: boolean; reverse: boolean; origin: boolean;
	defaults: Cell; colorDefaults: Cell; replacements: boolean[]; replacement: number;
};
export class Screen {
	readonly rowData: Ring;
	cursor: VisualPosition={row:0,col:0};
	advanced=false;
	insertDelta=0; scrollDelta=0;
	saved!: SavedCursor;
	constructor(rows: number,max: number,streams: boolean) {
		this.rowData=new Ring(max,streams);
		this.rowData.setVisibleRows(rows);
	}
}
export interface TerminalEvents {
	// VteTerminal::commit: data for the child (replies, feed_child)
	send?(bytes: Uint8Array): void;
	bell?(): void;
	// gtk_widget_error_bell when audible-bell is set
	beep?(): void;
	// window-title-changed; title() also carries the new title
	windowTitleChanged?(): void;
	title?(title: string): void;
	// resize-window; resizeRequest() is the older name of the same signal
	resizeWindow?(columns: number,rows: number): void;
	resizeRequest?(columns: number,rows: number): void;
	contentsChanged?(): void;
	cursorMoved?(): void;
	currentDirectoryUriChanged?(): void;
	currentFileUriChanged?(): void;
	selectionChanged?(): void;
	hyperlinkHoverUriChanged?(uri?: string): void;
	encodingChanged?(): void;
	textScrolled?(delta: number): void;
	// the view should repaint
	changed?(): void;
}
type MatchRegex={regex:VteRegex;matchFlags:number;cursorName:string;tag:number};
const textEncoder=new TextEncoder();
// g_unichar_type to word_char_by_category: 1 word, 2 not a word, 0 ask the exceptions
const wordCategory: [RegExp,number][]=[
	[/\p{Cc}|\p{Cf}|\p{Cn}|\p{Cs}|\p{Zl}|\p{Zp}|\p{Zs}/u,2],[/\p{Co}/u,0],
	[/\p{Ll}|\p{Lm}|\p{Lo}|\p{Lt}|\p{Lu}|\p{Nd}|\p{Nl}|\p{No}/u,1],
];
// guniprop.c g_unichar_isgraph, g_unichar_isspace, g_unichar_isalnum by
// general category
const gUnicharIsgraph=(ch: string)=>!/\p{Cc}|\p{Cf}|\p{Cn}|\p{Cs}|\p{Zs}/u.test(ch);
const gUnicharIsspace=(ch: string)=>/[\t\n\r\f]|\p{Zs}|\p{Zl}|\p{Zp}/u.test(ch);
const gUnicharIsalnum=(ch: string)=>/\p{L}|\p{N}/u.test(ch);
// gmarkup.c append_escaped_text
export function gMarkupEscapeText(text: string): string {
	let s='';
	for(const ch of text){
		const c=ch.codePointAt(0)!;
		switch(ch){
			case '&':s+='&amp;';break;case '<':s+='&lt;';break;case '>':s+='&gt;';break;
			case '\'':s+='&apos;';break;case '"':s+='&quot;';break;
			default:
				if((c>=0x1&&c<=0x8)||(c>=0xb&&c<=0xc)||(c>=0xe&&c<=0x1f)||(c>=0x7f&&c<=0x84)||(c>=0x86&&c<=0x9f))s+='&#x'+c.toString(16)+';';
				else s+=ch;
		}
	}
	return s;
}
const hex2=(v: number)=>(v>>8).toString(16).toUpperCase().padStart(2,'0');

export class Terminal {
	readonly input=new ParserInput();
	readonly modesEcma=new ECMA();
	readonly modesPrivate=new Private();
	readonly normal: Screen;
	readonly alternate: Screen;
	screen: Screen;
	readonly region: ScrollingRegion;
	readonly tabstops: Tabstops;
	readonly sequences: TerminalSequences;
	readonly selection: Selection;
	columns=VTE_COLUMNS;
	rows=VTE_ROWS;
	scrollbackLines=0;
	defaults=basicCell.clone();
	colorDefaults=basicCell.clone();
	replacements=[false,false];
	replacement=0;
	ambiguousWidth=1;
	lastGraphic=0;
	bidiRtl=false;
	cursorStyle=0;
	// m_has_focus
	focused=false;
	windowTitle='';
	readonly titleStack: string[]=[];
	currentDirectoryUri='';
	currentFileUri='';
	private windowTitlePending='';
	private currentDirectoryUriPending='';
	private currentFileUriPending='';
	private pendingChanges=0;
	private bellPending=false;
	private bellTimestamp=-Infinity;
	private contentsChangedPending=false;
	private cursorMovedPending=false;
	readonly palette=new Palette();
	// commands the wasm build parses but this model does not handle; stays
	// empty for every active VTE 0.76.6 command
	readonly pendingCommands=new Set<number>();
	// settings, vteinternal.hh defaults
	inputEnabled=true;
	audibleBell=true;
	allowBold=true;
	boldIsBright=false;
	allowHyperlinkSetting=false;
	rewrapOnResize=true;
	scrollOnInsert=false;
	scrollOnOutput=false;
	scrollOnKeystroke=true;
	backspaceBinding: number=EraseBinding.AUTO;
	deleteBinding: number=EraseBinding.AUTO;
	cursorShape: number=CursorShape.BLOCK;
	cursorBlinkMode: number=CursorBlinkMode.SYSTEM;
	// gtk-cursor-blink (GTK's default is TRUE); the view passes the GtkSettings
	// value to setBlinkSettings
	cursorBlinksSystem=true;
	cursorBlinks=false;
	textBlinkMode: number=TextBlinkMode.ALWAYS;
	mouseAutohide=false;
	fontScale=1;
	cellWidthScale=1;
	cellHeightScale=1;
	xtermWmIconified=false;
	mouseTrackingMode: number=MouseTrackingMode.NONE;
	mouseSmoothScrollDelta=0;
	hyperlinkHoverIdx=0;
	hyperlinkHoverUri?: string;
	// font metrics and geometry the view gives (Terminal::Terminal starts at 1;
	// the unscaled cell size is zero until a font is loaded)
	cellWidth=1;
	cellHeight=1;
	cellWidthUnscaled=0;
	cellHeightUnscaled=0;
	readonly border={left:0,right:0,top:0,bottom:0};
	private allocation={width:1,height:1};
	viewUsableWidth=1;
	viewUsableHeight=1;
	// gdk_screen_get_width/height for XTERM_WM 19
	screenWidth=0;
	screenHeight=0;
	// widget_realized(): the view sets this once its drawing area is
	// realized; scrolling only queues contents-changed after that
	realized=false;
	private searchRegex?: VteRegex;
	private searchRegexMatchFlags=0;
	searchWrapAround=false;
	private readonly matchRegexes: MatchRegex[]=[];
	private matchNextTag=0;
	wordCharExceptions: number[]=[];

	constructor(columns=VTE_COLUMNS,rows=VTE_ROWS,scrollbackLines=VTE_SCROLLBACK_INIT,
		public readonly events: TerminalEvents={}) {
		this.normal=new Screen(VTE_ROWS,VTE_SCROLLBACK_INIT,true);
		this.alternate=new Screen(VTE_ROWS,VTE_ROWS,false);
		this.screen=this.normal;
		this.region=new ScrollingRegion(VTE_COLUMNS,VTE_ROWS);
		this.tabstops=new Tabstops(VTE_COLUMNS);
		this.sequences=new TerminalSequences(this);this.selection=new Selection(this);
		this.saveCursor(this.normal);this.saveCursor(this.alternate);
		this.resetDefaultAttributes(true);
		// the zero-filled Terminal starts at 0x0, so this first set_size resizes
		this.columns=this.rows=0;
		this.setSize(VTE_COLUMNS,VTE_ROWS);
		this.resetScrollingRegion();
		this.setScrollbackLines(VTE_SCROLLBACK_INIT);
		this.saveCursor(this.normal);this.saveCursor(this.alternate);
		this.setWordCharExceptions(WORD_CHAR_EXCEPTIONS_DEFAULT);
		// vte_terminal_new() then the caller's vte_terminal_set_size and
		// vte_terminal_set_scrollback_lines, in xfce4-terminal's order
		if(columns!==VTE_COLUMNS||rows!==VTE_ROWS)this.setSize(columns,rows);
		if(scrollbackLines!==VTE_SCROLLBACK_INIT)this.setScrollbackLines(scrollbackLines);
		this.emitPendingSignals();
	}
	get allowHyperlink(): boolean {return this.allowHyperlinkSetting;}
	resetScrollingRegion(): void {this.region.resetWithSize(this.columns,this.rows);}
	resetDefaultAttributes(resetOsc: boolean): void {
		const h=this.defaults.attr.hyperlinkIdx,s=this.defaults.attr.shellintegration();
		this.defaults=basicCell.clone();this.colorDefaults=basicCell.clone();
		if(!resetOsc){this.defaults.attr.hyperlinkIdx=h;this.defaults.attr.setShellintegration(s);}
	}
	// scroll_delta_pixel, pixel_to_row, row_to_pixel, first/last_displayed_row
	scrollDeltaPixel(): number {return Math.round(this.screen.scrollDelta*this.cellHeight);}
	pixelToRow(y: number): number {return Math.trunc((this.scrollDeltaPixel()+y)/this.cellHeight);}
	rowToPixel(row: number): number {return row*this.cellHeight-Math.round(this.screen.scrollDelta*this.cellHeight);}
	firstDisplayedRow(): number {return this.pixelToRow(0);}
	lastDisplayedRow(): number {
		return Math.min(this.pixelToRow(this.viewUsableHeight-1),this.screen.insertDelta+this.rows-1);
	}
	// set_allocated_rect, update_view_extents
	setAllocation(width: number,height: number): void {
		this.allocation={width,height};this.updateViewExtents();
	}
	getAllocation(): {width:number;height:number} {return {...this.allocation};}
	updateViewExtents(): void {
		this.viewUsableWidth=this.allocation.width-this.border.left-this.border.right;
		this.viewUsableHeight=this.allocation.height-this.border.top-this.border.bottom;
	}
	findRowData(row: number): RowData|undefined {
		return this.screen.rowData.contains(row)?this.screen.rowData.index(row):undefined;
	}
	findRowDataWritable(row: number): RowData|undefined {
		return this.screen.rowData.contains(row)?this.screen.rowData.indexWritable(row):undefined;
	}
	findCharcell(col: number,row: number): Cell|undefined {
		return this.screen.rowData.contains(row)?this.screen.rowData.index(row)!.get(col):undefined;
	}
	findStartColumn(col: number,row: number): number {
		const data=this.findRowData(row);
		if(col<0)return col;
		if(data){let cell=data.get(col);while(col>0&&cell?.attr.fragment())cell=data.get(--col);}
		return Math.max(col,0);
	}
	findEndColumn(col: number,row: number): number {
		const data=this.findRowData(row);let columns=0;
		if(col<0)return col;
		if(data){
			let cell=data.get(col);while(col>0&&cell?.attr.fragment())cell=data.get(--col);
			if(cell)columns=cell.attr.columns()-1;
		}
		return Math.min(col+columns,this.columns);
	}
	setHardWrapped(row: number): void {
		const data=this.findRowDataWritable(row);
		if(data)data.attr.softWrapped=false;
	}
	setSoftWrapped(row: number): void {
		const data=this.findRowDataWritable(row)!;
		if(data.attr.softWrapped)return;
		data.attr.softWrapped=true;
		const flags=data.attr.bidiFlags;
		let i=row+1,next=this.findRowDataWritable(i);
		if(next&&next.attr.bidiFlags!==flags){
			do{next.attr.bidiFlags=flags;if(!next.attr.softWrapped)break;next=this.findRowDataWritable(++i);}while(next);
		}
	}
	emitSelectionChanged(): void {this.events.selectionChanged?.();}
	// emit_commit
	emitCommit(bytes: Uint8Array): void {if(bytes.length)this.events.send?.(bytes);}
	queueContentsChanged(): void {this.contentsChangedPending=true;}
	queueCursorMoved(): void {this.cursorMovedPending=true;}
	emitHyperlinkHoverUriChanged(uri?: string): void {this.events.hyperlinkHoverUriChanged?.(uri);}
	deselectAll(): void {
		const s=this.selection;
		if(s.resolved){s.origin=s.last=undefined;s.resolveSelection();this.emitSelectionChanged();this.events.changed?.();}
	}
	// matches are evaluated from the live text, so there is no cache to clear
	matchContentsClear(): void {}
	regexMatchRemoveAll(): void {this.matchRegexes.length=0;}
	regexMatchRemove(tag: number): void {
		const i=this.matchRegexes.findIndex(m=>m.tag===tag);
		if(i>=0)this.matchRegexes.splice(i,1);
	}
	// match_rowcol_to_offset
	private matchRowcolToOffset(contents: number[],attrs: CharAttributes[],column: number,row: number):
		{offset:number;sattr:number;eattr:number}|undefined {
		if(contents.length===0)return;
		const at=(i: number)=>i>=0&&i<contents.length?contents[i]:0;
		let eattr=attrs.length,offset: number;
		for(offset=eattr;offset--;){
			const attr=attrs[offset];
			if(row<attr.row)eattr=offset;
			if(row===attr.row&&column>=attr.column&&column<attr.column+attr.columns)break;
		}
		if(offset<0)return;
		if(at(offset)===0)return;
		while(at(eattr)===10||at(eattr)===0)eattr--;
		while(!(at(eattr)===10||at(eattr)===0))eattr++;
		let sattr: number;
		if(row===0)sattr=0;
		else for(sattr=offset;sattr>0;sattr--)if(row>attrs[sattr].row)break;
		while(sattr>0&&!(at(sattr)===10||at(sattr)===0))sattr--;
		while(at(sattr)===10||at(sattr)===0)sattr++;
		if(eattr<=sattr)return;
		if(eattr<=offset||sattr>offset)return;
		return {offset,sattr,eattr};
	}
	// match_check_pcre
	private matchCheckPcre(line: number[],regex: VteRegex,matchFlags: number,sattr: number,eattr: number,offset: number):
		{match:string;start:number;end:number}|{sblank:number;eblank:number} {
		let sblank=0,eblank=Infinity,position=sattr;
		while(position<eattr){
			const r=pcre2Match(regex,line,eattr,position,matchFlags|PCRE2_NOTEMPTY|PCRE2_PARTIAL_SOFT,{offsetLimit:eattr,matchLimit:65536,depthLimit:64});
			if(r.rc<0&&r.rc!==PCRE2_ERROR_PARTIAL)break;
			const so=r.ovector[0],eo=r.ovector[1];
			if(so<0||eo<0)break;
			if(position===eo){position=eo+1;continue;}
			position=eo;
			if(r.rc===PCRE2_ERROR_PARTIAL)continue;
			if(offset>=so&&offset<eo)return {match:String.fromCodePoint(...line.slice(so,eo)),start:so,end:eo-1};
			if(offset>=eo&&eo>sblank)sblank=eo;
			if(offset<so&&so<eblank)eblank=so;
		}
		return {sblank,eblank};
	}
	// match_check_internal_pcre, match_check_internal, regex_match_check
	matchCheck(column: number,row: number): {match:string;tag:number}|undefined {
		const {text,attrs}=this.getTextDisplayed(true);
		const contents=Array.from(text,c=>c.codePointAt(0)!);
		const pos=this.matchRowcolToOffset(contents,attrs,column,row+Math.trunc(this.screen.scrollDelta));
		if(!pos)return;
		for(const rem of this.matchRegexes){
			const r=this.matchCheckPcre(contents,rem.regex,rem.matchFlags,pos.sattr,pos.eattr,pos.offset);
			if('match' in r)return {match:r.match,tag:rem.tag};
		}
	}
	// regex_match_check_extra
	matchCheckExtra(column: number,row: number,regexes: readonly VteRegex[],matchFlags=0): (string|undefined)[]|undefined {
		const {text,attrs}=this.getTextDisplayed(true);
		const contents=Array.from(text,c=>c.codePointAt(0)!);
		const pos=this.matchRowcolToOffset(contents,attrs,column,row);
		if(!pos)return;
		return regexes.map(regex=>{
			const r=this.matchCheckPcre(contents,regex,matchFlags,pos.sattr,pos.eattr,pos.offset);
			return 'match' in r?r.match:undefined;
		});
	}
	// regex_match_add, vte_terminal_match_add_regex
	matchAddRegex(regex: VteRegex,flags=0): number {
		if(regex.purpose!=='match')throw new TypeError('regex purpose is not match');
		const tag=this.matchNextTag++;
		this.matchRegexes.push({regex,matchFlags:flags,cursorName:'text',tag});
		return tag;
	}
	matchRemove(tag: number): void {this.regexMatchRemove(tag);}
	matchRemoveAll(): void {this.regexMatchRemoveAll();}
	matchSetCursorName(tag: number,name: string): void {
		const m=this.matchRegexes.find(m=>m.tag===tag);
		if(m)m.cursorName=name;
	}
	matchCursorName(tag: number): string|undefined {return this.matchRegexes.find(m=>m.tag===tag)?.cursorName;}
	// hyperlink_check: the URI part of the OSC 8 hyperlink at a visible cell
	hyperlinkCheck(column: number,row: number): string|undefined {
		if(!this.allowHyperlinkSetting)return;
		const {hyperlink}=this.screen.rowData.getHyperlinkAtPosition(row,column,false);
		if(hyperlink===undefined)return;
		return hyperlink.slice(hyperlink.indexOf(';')+1);
	}
	// hyperlink_hilite_update for the cell under the pointer (undefined when
	// the pointer is off the text, selecting or autohidden)
	hyperlinkHiliteUpdate(pos?: {row:number;col:number}): void {
		if(!this.allowHyperlinkSetting)return;
		let idx=0;
		if(pos){const data=this.findRowData(pos.row);if(data&&pos.col<data.len)idx=data.cells[pos.col].attr.hyperlinkIdx;}
		if(idx===this.hyperlinkHoverIdx)return;
		if(pos){
			const r=this.screen.rowData.getHyperlinkAtPosition(pos.row,pos.col,true);
			this.hyperlinkHoverIdx=r.idx;
			this.hyperlinkHoverUri=r.idx!==0&&r.hyperlink!==undefined?r.hyperlink.slice(r.hyperlink.indexOf(';')+1):undefined;
		}else{this.hyperlinkHoverIdx=0;this.hyperlinkHoverUri=undefined;}
		this.emitHyperlinkHoverUriChanged(this.hyperlinkHoverUri);
		this.events.changed?.();
	}
	// emit_adjustment_changed has no GTK adjustment here: the view reads
	// scroll_delta on events.changed
	queueAdjustmentValueChanged(v: number): void {
		if(Math.abs(v-this.screen.scrollDelta)<1e-6)return;
		const dy=v-this.screen.scrollDelta;
		this.screen.scrollDelta=v;
		if(!this.realized)return;
		this.events.textScrolled?.(dy);
		this.queueContentsChanged();
		this.events.changed?.();
	}
	queueAdjustmentValueChangedClamped(v: number): void {
		const lower=this.screen.rowData.delta(),upper=this.screen.insertDelta;
		this.queueAdjustmentValueChanged(clamp(v,lower,Math.max(lower,upper)));
	}
	adjustAdjustments(): void {
		const s=this.screen,delta=s.rowData.delta();
		s.insertDelta=Math.max(s.insertDelta,delta);
		s.cursor.row=Math.max(s.cursor.row,s.insertDelta);
		if(s.scrollDelta>s.insertDelta)this.queueAdjustmentValueChanged(s.insertDelta);
	}
	adjustAdjustmentsFull(): void {this.adjustAdjustments();}
	scrollLines(lines: number): void {
		let destination=this.screen.scrollDelta;
		if(lines>0)destination=Math.floor(destination);else if(lines<0)destination=Math.ceil(destination);
		this.queueAdjustmentValueChangedClamped(destination+lines);
	}
	scrollToTop(): void {this.queueAdjustmentValueChanged(this.screen.rowData.delta());}
	scrollToBottom(): void {this.queueAdjustmentValueChanged(this.screen.insertDelta);}
	scrollToPreviousPrompt(): void {
		const s=this.screen,r=s.rowData;
		let row=Math.max(Math.ceil(s.scrollDelta)-1,r.delta());
		while(row>r.delta()){if(r.containsPromptBeginning(row))break;row--;}
		this.queueAdjustmentValueChangedClamped(row);
	}
	scrollToNextPrompt(): void {
		const s=this.screen,r=s.rowData;
		let row=Math.min(Math.floor(s.scrollDelta)+1,s.insertDelta);
		while(row<s.insertDelta){if(r.containsPromptBeginning(row))break;row++;}
		this.queueAdjustmentValueChangedClamped(row);
	}
	// Encoding names from xfce4-terminal's charset list that map to WHATWG TextDecoder labels.
	private static readonly ENCODING_ALIASES: Readonly<Record<string, string>> = {
		'uhc': 'euc-kr',
		'ibm874': 'windows-874',
		'jis7': 'iso-2022-jp',
	};
	private encoding = 'UTF-8';
	setEncoding(charset?: string|null): {ok:boolean;error?:string} {
		if(charset==null||charset===''){
			this.encoding='UTF-8';
			this.input.setDecoder(null);
			this.events.encodingChanged?.();
			return {ok:true};
		}
		const lower=charset.toLowerCase();
		if(lower==='utf-8'||lower==='utf8'){
			this.encoding='UTF-8';
			this.input.setDecoder(null);
			this.events.encodingChanged?.();
			return {ok:true};
		}
		const label=Terminal.ENCODING_ALIASES[lower]??charset;
		try{
			this.input.setDecoder(label);
		}catch{
			return {ok:false,error:'Unsupported encoding: '+charset};
		}
		this.encoding=charset;
		this.events.encodingChanged?.();
		return {ok:true};
	}
	getEncoding(): string {return this.encoding;}
	setCjkAmbiguousWidth(width: number): boolean {
		if(width!==1&&width!==2)return false;
		if(this.ambiguousWidth===width)return false;
		this.ambiguousWidth=width;return true;
	}
	ensureCursor(): RowData {
		const row=this.ensureRow();row.fill(basicCell,this.screen.cursor.col);return row;
	}
	updateInsertDelta(): void {
		const s=this.screen;
		let rows=s.rowData.next(),delta=s.cursor.row-rows+1;
		if(delta>0){this.insertRows(delta);rows=s.rowData.next();}
		delta=s.insertDelta;
		delta=Math.min(delta,rows-this.rows);
		delta=Math.max(delta,s.cursor.row-(this.rows-1));
		delta=Math.max(delta,s.rowData.delta());
		if(delta!==s.insertDelta){s.insertDelta=delta;this.adjustAdjustments();}
	}
	// update_mouse_protocol
	updateMouseProtocol(): void {
		const m=this.modesPrivate;
		this.mouseTrackingMode=m.enabled('XTERM_MOUSE_ANY_EVENT')?MouseTrackingMode.ALL_MOTION_TRACKING:
			m.enabled('XTERM_MOUSE_BUTTON_EVENT')?MouseTrackingMode.CELL_MOTION_TRACKING:
			m.enabled('XTERM_MOUSE_VT220_HIGHLIGHT')?MouseTrackingMode.HILITE_TRACKING:
			m.enabled('XTERM_MOUSE_VT220')?MouseTrackingMode.SEND_XY_ON_BUTTON:
			m.enabled('XTERM_MOUSE_X10')?MouseTrackingMode.SEND_XY_ON_CLICK:MouseTrackingMode.NONE;
		this.mouseSmoothScrollDelta=0;
	}
	ringInsert(pos: number,fill: boolean): RowData {
		const ring=this.screen.rowData,notDefaultBg=this.colorDefaults.attr.back()!==DEFAULT_BG;
		while(ring.next()<pos){
			const row=ring.append(this.getBidiFlags());
			if(notDefaultBg)row.fill(this.colorDefaults,this.columns);
		}
		const row=ring.insert(pos,this.getBidiFlags());
		if(fill&&notDefaultBg)row.fill(this.colorDefaults,this.columns);
		return row;
	}
	ringAppend(fill: boolean): RowData {return this.ringInsert(this.screen.rowData.next(),fill);}
	ringRemove(pos: number): void {this.screen.rowData.remove(pos);}
	insertRows(count: number): RowData {
		let row: RowData;
		do{row=this.ringAppend(false);}while(--count>0);
		return row;
	}
	ensureRow(): RowData {
		const delta=this.screen.cursor.row-this.screen.rowData.next()+1;
		if(delta>0){const row=this.insertRows(delta);this.adjustAdjustments();return row;}
		return this.screen.rowData.indexWritable(this.screen.cursor.row);
	}
	getXtermCursorColumn(): number {
		const s=this.screen,col=s.cursor.col;
		if(col>=this.columns)return this.columns-1;
		return col===this.region.right+1&&s.advanced?col-1:col;
	}
	getXtermCursorRow(): number {return this.screen.cursor.row-this.screen.insertDelta;}
	cleanupFragments(rownum: number,start: number,end: number): void {
		const row=this.screen.rowData.indexWritable(rownum);
		const leftFragment=row.get(start)?.attr.fragment()??false;
		const right=row.getWritable(end);
		if(right?.attr.fragment()){
			let col=end;
			let cell: Cell;
			do{cell=row.getWritable(--col)!;}while(cell.attr.fragment());
			if(cell.c===9){
				right.c=9;right.attr.setFragment(false);right.attr.setColumns(cell.attr.columns()-(end-col));
			}else{
				right.c=32;right.attr.setFragment(false);right.attr.setColumns(1);
			}
		}
		if(leftFragment){
			let col=start,keep=true;
			do {
				const cell=row.getWritable(--col)!;
				if(!cell.attr.fragment())keep=false;
				cell.c=32;cell.attr.setFragment(false);cell.attr.setColumns(1);
			}while(keep);
		}
	}
	scrollTextUp(r: ScrollingRegion,amount: number,fill: boolean): void {
		const s=this.screen,top=s.insertDelta+r.top,bottom=s.insertDelta+r.bottom,left=r.left,right=r.right;
		amount=clamp(amount,1,bottom-top+1);
		while(s.rowData.next()<=bottom)this.ringAppend(false);
		if(!r.isRestricted()){
			s.insertDelta+=amount;s.cursor.row+=amount;
			while(amount--)this.ringAppend(fill);
			this.adjustAdjustments();
		}else if(r.top===0&&left===0&&right===this.columns-1){
			this.setHardWrapped(bottom);s.insertDelta+=amount;s.cursor.row+=amount;
			for(let pos=bottom+1;pos<=bottom+amount;pos++)this.ringInsert(pos,fill);
			this.adjustAdjustments();
		}else if(left===0&&right===this.columns-1){
			this.setHardWrapped(top-1);this.setHardWrapped(bottom);
			while(amount--){this.ringRemove(top);this.ringInsert(bottom,fill);}
		}else{
			for(let i=top;i<=bottom;i++)s.rowData.indexWritable(i).fill(basicCell,right+1);
			for(let i=top;i<=bottom;i++){this.cleanupFragments(i,left,left);this.cleanupFragments(i,right+1,right+1);}
			let row=top;
			for(;row<=bottom-amount;row++){
				const dst=s.rowData.indexWritable(row),src=s.rowData.indexWritable(row+amount);
				for(let c=left;c<=right;c++)dst.cells[c]=src.cells[c].clone();
			}
			for(;row<=bottom;row++){
				const dst=s.rowData.indexWritable(row);
				for(let c=left;c<=right;c++)dst.cells[c]=(fill?this.colorDefaults:basicCell).clone();
			}
		}
	}
	scrollTextDown(r: ScrollingRegion,amount: number,fill: boolean): void {
		const s=this.screen,top=s.insertDelta+r.top,bottom=s.insertDelta+r.bottom,left=r.left,right=r.right;
		amount=clamp(amount,1,bottom-top+1);
		while(s.rowData.next()<=bottom)this.ringAppend(false);
		if(left===0&&right===this.columns-1){
			while(amount--){this.ringRemove(bottom);this.ringInsert(top,fill);}
			this.setHardWrapped(top-1);this.setHardWrapped(bottom);
		}else{
			for(let i=top;i<=bottom;i++)s.rowData.indexWritable(i).fill(basicCell,right+1);
			for(let i=top;i<=bottom;i++){this.cleanupFragments(i,left,left);this.cleanupFragments(i,right+1,right+1);}
			let row=bottom;
			for(;row>=top+amount;row--){
				const dst=s.rowData.indexWritable(row),src=s.rowData.indexWritable(row-amount);
				for(let c=left;c<=right;c++)dst.cells[c]=src.cells[c].clone();
			}
			for(;row>=top;row--){
				const dst=s.rowData.indexWritable(row);
				for(let c=left;c<=right;c++)dst.cells[c]=(fill?this.colorDefaults:basicCell).clone();
			}
		}
	}
	scrollTextLeft(r: ScrollingRegion,amount: number,fill: boolean): void {
		const s=this.screen,top=s.insertDelta+r.top,bottom=s.insertDelta+r.bottom,left=r.left,right=r.right;
		amount=clamp(amount,1,right-left+1);
		while(s.rowData.next()<=bottom)this.ringAppend(false);
		for(let i=top;i<=bottom;i++){
			const row=s.rowData.indexWritable(i);row.fill(basicCell,right+1);
			this.cleanupFragments(i,left,left+amount);this.cleanupFragments(i,right+1,right+1);
			for(let c=left;c<=right-amount;c++)row.cells[c]=row.cells[c+amount].clone();
			for(let c=right+1-amount;c<=right;c++)row.cells[c]=(fill?this.colorDefaults:basicCell).clone();
			this.setHardWrapped(i);
		}
	}
	scrollTextRight(r: ScrollingRegion,amount: number,fill: boolean): void {
		const s=this.screen,top=s.insertDelta+r.top,bottom=s.insertDelta+r.bottom,left=r.left,right=r.right;
		amount=clamp(amount,1,right-left+1);
		while(s.rowData.next()<=bottom)this.ringAppend(false);
		for(let i=top;i<=bottom;i++){
			const row=s.rowData.indexWritable(i);row.fill(basicCell,right+1);
			this.cleanupFragments(i,left,left);this.cleanupFragments(i,right+1-amount,right+1);
			for(let c=right;c>=left+amount;c--)row.cells[c]=row.cells[c-amount].clone();
			for(let c=left;c<left+amount;c++)row.cells[c]=(fill?this.colorDefaults:basicCell).clone();
		}
	}
	cursorDownWithScrolling(fill: boolean): void {
		const row=this.getXtermCursorRow(),col=this.getXtermCursorColumn(),r=this.region;
		if(row===r.bottom){if(col>=r.left&&col<=r.right)this.scrollTextUp(r,1,fill);}
		else if(row!==this.rows-1)this.screen.cursor.row++;
	}
	cursorUpWithScrolling(fill: boolean): void {
		const row=this.getXtermCursorRow(),col=this.getXtermCursorColumn(),r=this.region;
		if(row===r.top){if(col>=r.left&&col<=r.right)this.scrollTextDown(r,1,fill);}
		else if(row!==0)this.screen.cursor.row--;
	}
	cursorRightWithScrolling(fill: boolean): void {
		const row=this.getXtermCursorRow(),col=this.getXtermCursorColumn(),r=this.region;
		if(col===r.right){if(row>=r.top&&row<=r.bottom)this.scrollTextLeft(r,1,fill);}
		else if(col!==this.columns-1)this.screen.cursor.col++;
	}
	cursorLeftWithScrolling(fill: boolean): void {
		const row=this.getXtermCursorRow(),col=this.getXtermCursorColumn(),r=this.region;
		if(col===r.left){if(row>=r.top&&row<=r.bottom)this.scrollTextRight(r,1,fill);}
		else if(col!==0)this.screen.cursor.col--;
	}
	dropScrollback(): void {
		this.normal.rowData.dropScrollback(this.normal.insertDelta);
		if(this.screen===this.normal){
			this.queueAdjustmentValueChanged(this.normal.insertDelta);
			this.adjustAdjustmentsFull();
		}
	}
	restoreCursor(s=this.screen): void {
		const v=s.saved;
		s.cursor.col=v.col;s.cursor.row=s.insertDelta+clamp(v.row,0,this.rows-1);s.advanced=v.advanced;
		this.modesPrivate.setNamed('DEC_REVERSE_IMAGE',v.reverse);this.modesPrivate.setNamed('DEC_ORIGIN',v.origin);
		this.defaults=v.defaults.clone();this.colorDefaults=v.colorDefaults.clone();
		this.replacements=v.replacements.slice();this.replacement=v.replacement;
	}
	saveCursor(s=this.screen): void {
		s.saved={row:s.cursor.row-s.insertDelta,col:s.cursor.col,advanced:s.advanced,
			reverse:this.modesPrivate.enabled('DEC_REVERSE_IMAGE'),origin:this.modesPrivate.enabled('DEC_ORIGIN'),
			defaults:this.defaults.clone(),colorDefaults:this.colorDefaults.clone(),
			replacements:this.replacements.slice(),replacement:this.replacement};
	}
	insertChar(c: number,_invalidateNow=false): void {
		const unmapped=c,s=this.screen,r=this.region;
		if(this.replacements[this.replacement]&&c>=95&&c<=126)c=lineDrawingMap[c-95];
		let columns=unicharWidth(c,this.ambiguousWidth),col=s.cursor.col;
		if(columns&&(col+columns>this.columns||(col===r.right+1&&s.advanced)||(col<=r.right&&col+columns>r.right+1))){
			if(this.modesPrivate.enabled('DEC_AUTOWRAP')){
				col=s.cursor.col=r.left;
				const row=this.ensureRow();
				this.setSoftWrapped(s.cursor.row);this.cursorDownWithScrolling(false);
				this.ensureRow();this.applyBidiAttributes(s.cursor.row,row.attr.bidiFlags,15);
			}else{
				col=s.cursor.col=((col===r.right+1&&s.advanced)||(col<=r.right&&col+columns>r.right+1)?r.right+1:this.columns)-columns;
			}
		}
		if(c===0)return;
		if(columns===0){
			let row: RowData|undefined;
			if(col===0){
				if(s.cursor.row>0){row=this.findRowDataWritable(s.cursor.row-1);if(row?.attr.softWrapped)col=row.len;else row=undefined;}
			}else row=this.findRowDataWritable(s.cursor.row);
			if(!row||!col)return;
			let cell=row.getWritable(--col);
			if(!cell)return;
			while(cell?.attr.fragment()&&col>0)cell=row.getWritable(--col);
			if(!cell||cell.c===9)return;
			c=appendUnichar(cell.c,c);columns=cell.attr.columns();
			for(let i=0;i<columns;i++)row.cells[col++].c=c;
		}else{
			this.lastGraphic=unmapped;
			const row=this.ensureCursor();
			if(this.modesEcma.enabled('IRM')&&s.cursor.col>=r.left&&s.cursor.col<=r.right){
				const region=r.clone();region.setVertical(this.getXtermCursorRow(),this.getXtermCursorRow());
				region.setHorizontal(s.cursor.col,r.right);this.scrollTextRight(region,columns,false);
			}else{
				this.cleanupFragments(s.cursor.row,col,col+columns);
				row.fill(basicCell,col);row.expand(col+columns);
			}
			const attr=this.defaults.attr.clone();attr.setColumns(columns);
			row.cells[col++]=new Cell(c,attr.clone());attr.setFragment(true);
			for(let i=1;i<columns;i++)row.cells[col++]=new Cell(c,attr.clone());
			if(row.len>this.columns)this.cleanupFragments(s.cursor.row,this.columns,row.len);
			row.shrink(this.columns);s.cursor.col=col;
		}
		s.advanced=true;
	}
	getBidiFlags(): number {
		return Number(this.modesEcma.enabled('BDSM')) | (Number(this.bidiRtl)<<1) |
			(Number(this.modesPrivate.enabled('VTE_BIDI_AUTO'))<<2) |
			(Number(this.modesPrivate.enabled('VTE_BIDI_BOX_MIRROR'))<<3);
	}
	applyBidiAttributes(start: number,flags: number,mask: number): void {
		flags&=mask;
		let row=this.findRowDataWritable(start);
		if(!row||(row.attr.bidiFlags&mask)===flags)return;
		while(row){
			row.attr.bidiFlags=(row.attr.bidiFlags&~mask)|flags;
			if(!row.attr.softWrapped)break;
			row=this.findRowDataWritable(++start);
		}
	}
	maybeApplyBidiAttributes(mask: number): void {
		const s=this.screen,row=s.cursor.row;
		if(s.cursor.col!==0)return;
		if(row>s.rowData.delta()&&s.rowData.index(row-1)?.attr.softWrapped)return;
		this.applyBidiAttributes(row,this.getBidiFlags(),mask);
	}
	// vteseq.cc switch_screen
	switchScreen(newScreen: Screen): void {
		const s=this.screen;
		this.hyperlinkHoverIdx=s.rowData.getHyperlinkAtPosition(-1,-1,true).idx;
		this.hyperlinkHoverUri=undefined;
		this.emitHyperlinkHoverUriChanged(undefined);
		this.defaults.attr.hyperlinkIdx=s.rowData.getHyperlinkIdx();
		const row=s.cursor.row-s.insertDelta,col=s.cursor.col,adv=s.advanced;
		this.screen=newScreen;
		newScreen.cursor={row:row+newScreen.insertDelta,col};
		newScreen.advanced=adv;this.ensureRow();
	}

	// process_incoming, process_incoming_utf8: the parser and the per-chunk
	// processing context, run synchronously on each fed chunk
	processIncoming(bytes: Uint8Array): void {
		const s0=this.screen,bottom=s0.insertDelta===Math.trunc(s0.scrollDelta);
		const savedCursor={...s0.cursor},savedVisible=this.modesPrivate.enabled('DEC_TEXT_CURSOR'),savedStyle=this.cursorStyle;
		let modified=false;
		this.input.feed(bytes,(type,seq)=>{
			if(type===SeqType.IGNORE||type<0)return;
			if(type===SeqType.GRAPHIC){this.sequences.dispatch(seq);modified=true;return;}
			this.sequences.dispatch(seq);
			this.lastGraphic=0;
			modified=true;
		});
		if(modified){
			this.updateInsertDelta();
			if(this.scrollOnOutput||bottom||this.screen===this.alternate)this.scrollToBottom();
			if(this.selection.resolved&&this.getSelectedText()!==this.selection.primary)this.deselectAll();
		}
		if(modified||this.screen!==s0)this.queueContentsChanged();
		this.emitPendingSignals();
		if(savedCursor.col!==this.screen.cursor.col||savedCursor.row!==this.screen.cursor.row)this.queueCursorMoved();
		else if(savedVisible!==this.modesPrivate.enabled('DEC_TEXT_CURSOR')||savedStyle!==this.cursorStyle){}
		this.screen.rowData.hyperlinkMaybeGc(bytes.length*8);
	}
	// Terminal::feed, then the process() pass that follows on the next frame
	feed(bytes: Uint8Array): void {
		if(bytes.length)this.processIncoming(bytes);
		this.emitPendingSignals();
		this.events.changed?.();
	}
	// the EOS path of process_incoming_utf8: an unfinished UTF-8 sequence
	// becomes U+FFFD
	flush(): void {this.input.flush(c=>this.insertChar(c,true));this.updateInsertDelta();this.emitPendingSignals();this.events.changed?.();}
	// send_child: the ::commit signal is emitted even without a PTY
	sendChild(data: Uint8Array): void {
		if(!this.inputEnabled)return;
		this.emitCommit(data);
	}
	feedChild(text: string|Uint8Array): void {
		if(!this.inputEnabled)return;
		this.sendChild(typeof text==='string'?textEncoder.encode(text):text);
	}
	// feed_child_binary needs a PTY; the view's PTY is the send callback
	feedChildBinary(data: Uint8Array): void {
		if(!this.inputEnabled||!this.hasPty)return;
		this.emitCommit(data);
	}
	hasPty=false;
	// replies to the child (Terminal::send through feed_child)
	send(text: string): void {this.feedChild(text);}
	// emit_resize_window, with the bounds of vte issue 2786
	emitResizeWindow(columns: number,rows: number): void {
		if(columns<VTE_MIN_GRID_WIDTH||columns>511||rows<VTE_MIN_GRID_HEIGHT||rows>511)return;
		this.events.resizeWindow?.(columns,rows);
		this.events.resizeRequest?.(columns,rows);
	}
	emitBell(): void {this.events.bell?.();}
	beep(): void {if(this.audibleBell)this.events.beep?.();}
	queueBell(): void {this.bellPending=true;}
	setWindowTitlePending(title: string): void {this.windowTitlePending=title;this.pendingChanges|=PENDING_TITLE;}
	hasPendingTitle(): boolean {return Boolean(this.pendingChanges&PENDING_TITLE);}
	getWindowTitlePending(): string {return this.windowTitlePending;}
	setCurrentDirectoryUriPending(uri: string): void {this.currentDirectoryUriPending=uri;this.pendingChanges|=PENDING_CWD;}
	setCurrentFileUriPending(uri: string): void {this.currentFileUriPending=uri;this.pendingChanges|=PENDING_CWF;}
	emitPendingSignals(): void {
		if(this.pendingChanges&PENDING_TITLE){
			if(this.windowTitle!==this.windowTitlePending){
				this.windowTitle=this.windowTitlePending;
				this.events.windowTitleChanged?.();this.events.title?.(this.windowTitle);
			}
			this.windowTitlePending='';
		}
		if(this.pendingChanges&PENDING_CWD){
			if(this.currentDirectoryUri!==this.currentDirectoryUriPending){
				this.currentDirectoryUri=this.currentDirectoryUriPending;
				this.events.currentDirectoryUriChanged?.();
			}
			this.currentDirectoryUriPending='';
		}
		if(this.pendingChanges&PENDING_CWF){
			if(this.currentFileUri!==this.currentFileUriPending){
				this.currentFileUri=this.currentFileUriPending;
				this.events.currentFileUriChanged?.();
			}
			this.currentFileUriPending='';
		}
		this.pendingChanges=0;
		if(this.cursorMovedPending){this.cursorMovedPending=false;this.events.cursorMoved?.();}
		if(this.contentsChangedPending){this.contentsChangedPending=false;this.events.contentsChanged?.();}
		if(this.bellPending){
			const timestamp=performance.now();
			if(timestamp-this.bellTimestamp>=VTE_BELL_MINIMUM_TIME_DIFFERENCE){
				this.beep();this.emitBell();this.bellTimestamp=timestamp;
			}
			this.bellPending=false;
		}
	}

	// is_word_char, process_word_char_exceptions, set_word_char_exceptions
	isWordChar(c: number): boolean {
		const s=String.fromCodePoint(c);
		for(const [re,v] of wordCategory)if(re.test(s))return v===1;
		return this.wordCharExceptions.includes(c);
	}
	processWordCharExceptions(str: string): number[]|undefined {
		const array: number[]=[];
		let first=true;
		for(const ch of str){
			const c=ch.codePointAt(0)!,atStart=first;first=false;
			if(c===0x2d&&!atStart)continue;
			if(!gUnicharIsgraph(ch))continue;
			if(gUnicharIsspace(ch))continue;
			if(gUnicharIsalnum(ch))continue;
			array.push(c);
		}
		array.sort((a,b)=>a-b);
		for(let i=1;i<array.length;i++)if(array[i-1]===array[i])return;
		return array;
	}
	// Widget::set_word_char_exceptions and word_char_exceptions(): the string
	// the caller set, kept only when Terminal accepted it
	private wordCharExceptionsString?: string;
	setWordCharExceptionsString(exceptions: string|null): boolean {
		const opt=exceptions??undefined;
		if(opt===this.wordCharExceptionsString)return false;
		if(!this.setWordCharExceptions(opt))return false;
		this.wordCharExceptionsString=opt;return true;
	}
	getWordCharExceptions(): string|undefined {return this.wordCharExceptionsString;}
	setWordCharExceptions(exceptions?: string|null): boolean {
		const array=this.processWordCharExceptions(exceptions??WORD_CHAR_EXCEPTIONS_DEFAULT);
		if(!array)return false;
		this.wordCharExceptions=array;return true;
	}

	// get_text: the text of the cells between two positions; attrs gets one
	// entry per code point when given
	getText(startRow: number,startCol: number,endRow: number,endCol: number,block: boolean,preserveEmpty: boolean,
		attrs?: CharAttributes[]): string {
		let text='';
		if(attrs)attrs.length=0;
		const attr: CharAttributes={row:0,column:0,columns:0};
		const push=(s: string)=>{text+=s;if(attrs)for(const _ of s)attrs.push({...attr});};
		if(startCol<0)startCol=0;
		let lcol=block?0:startCol;
		for(let row=startRow;row<endRow+1;row++,lcol=0){
			const data=this.findRowData(row),lineLast=!block&&row===endRow?endCol:this.columns;
			let lastEmpty=text.length,lastNonempty=text.length,lastEmptyCol=-1,lastNonemptyCol=-1,lastNonemptyAttrs=attrs?.length??0;
			attr.row=row;attr.column=lcol;
			let cell: Cell|undefined;
			if(data){
				while(lcol<lineLast&&(cell=data.get(lcol))){
					if(block&&(lcol<startCol||lcol>=endCol)){lcol++;continue;}
					attr.column=lcol;
					if(!cell.attr.fragment()){
						attr.columns=cell.attr.columns();
						if(cell.c===0){push(preserveEmpty?'\0':' ');lastEmpty=text.length;lastEmptyCol=lcol;}
						else{push(appendToString(cell.c));lastNonempty=text.length;lastNonemptyCol=lcol;lastNonemptyAttrs=attrs?.length??0;}
					}
					lcol++;
				}
			}
			if(lastEmpty>lastNonempty){
				lcol=lastEmptyCol+1;cell=undefined;
				if(data){
					while((cell=data.get(lcol))){lcol++;if(cell.attr.fragment())continue;if(cell.c!==0)break;}
				}
				if(!cell){text=text.slice(0,lastNonempty);if(attrs)attrs.length=lastNonemptyAttrs;attr.column=lastNonemptyCol;}
			}
			attr.column=Math.max(this.columns,attr.column+1);
			if(block)push('\n');
			else if(row<endRow&&!this.screen.rowData.isSoftWrapped(row))push('\n');
		}
		return text;
	}
	// get_text_displayed; the a11y variant counts rows from scroll_delta
	getTextDisplayed(withAttrs=false): {text:string;attrs:CharAttributes[]} {
		const attrs: CharAttributes[]=[];
		const text=this.getText(this.firstDisplayedRow(),0,this.lastDisplayedRow()+1,0,false,false,withAttrs?attrs:undefined);
		return {text,attrs};
	}
	getSelectedText(attrs?: CharAttributes[]): string {
		const s=this.selection.resolved;
		if(!s)return '';
		return this.getText(s.start.row,s.start.col,s.end.row,s.end.col,this.selection.block,false,attrs);
	}
	// cellattr_to_html
	cellattrToHtml(attr: CellAttr,text: string): string {
		let s=text;
		let [fore,back,deco]=this.palette.determineColors(attr,false,false,this.modesPrivate.enabled('DEC_REVERSE_IMAGE'),this.boldIsBright);
		if(attr.bold())s='<b>'+s+'</b>';
		if(attr.italic())s='<i>'+s+'</i>';
		if(attr.underline()!==0){
			const styles=['','solid','double','wavy','dotted','dashed'];
			let colorattr='';
			if(deco!==DEFAULT_FG){
				const c=this.palette.rgbFromIndex(deco,4,5,4);
				colorattr=';text-decoration-color:#'+hex2(c.red)+hex2(c.green)+hex2(c.blue);
			}
			s='<u style="text-decoration-style:'+(styles[attr.underline()]??'')+colorattr+'">'+s+'</u>';
		}
		if(fore!==DEFAULT_FG||attr.reverse()){
			const c=this.palette.rgbFromIndex(fore);
			s='<font color="#'+hex2(c.red)+hex2(c.green)+hex2(c.blue)+'">'+s+'</font>';
		}
		if(back!==DEFAULT_BG||attr.reverse()){
			const c=this.palette.rgbFromIndex(back);
			s='<span style="background-color:#'+hex2(c.red)+hex2(c.green)+hex2(c.blue)+'">'+s+'</span>';
		}
		if(attr.strikethrough())s='<strike>'+s+'</strike>';
		if(attr.overline())s='<span style="text-decoration-line:overline">'+s+'</span>';
		if(attr.blink())s='<blink>'+s+'</blink>';
		return s;
	}
	// attributes_to_html, with vte_terminal_cellattr_equal and char_to_cell_attr
	attributesToHtml(text: string,attrs: CharAttributes[]): string {
		const chars=Array.from(text);
		const cellAttr=(i: number)=>this.findCharcell(attrs[i].column,attrs[i].row)?.attr;
		const equal=(a?: CellAttr,b?: CellAttr)=>!!a&&!!b&&((a.attr^b.attr)&ALL_MASK)===0&&a.colors()===b.colors()&&a.hyperlinkIdx===b.hyperlinkIdx;
		let s='<pre>',from=0,to=0;
		while(from<chars.length&&chars[from]!=='\0'){
			if(chars[from]==='\n'){s+='\n';from=++to;continue;}
			const attr=cellAttr(from);
			while(to<chars.length&&chars[to]!=='\0'&&chars[to]!=='\n'&&equal(attr,cellAttr(to)))to++;
			s+=this.cellattrToHtml(attr!,gMarkupEscapeText(chars.slice(from,to).join('')));
			from=to;
		}
		return s+'</pre>';
	}
	// vte_terminal_get_text_range_format (_full, not block)
	getTextRangeFormat(format: VteFormat,startRow: number,startCol: number,endRow: number,endCol: number,block=false): string {
		const attrs: CharAttributes[]=[];
		const text=this.getText(startRow,startCol,endRow,endCol,block,false,format==='html'?attrs:undefined);
		return format==='html'?this.attributesToHtml(text,attrs):text;
	}
	// vte_terminal_get_text_format
	getTextFormat(format: VteFormat): string {
		const {text,attrs}=this.getTextDisplayed(format==='html');
		return format==='html'?this.attributesToHtml(text,attrs):text;
	}
	// vte_terminal_get_text_selected_full
	getTextSelected(format: VteFormat): string {
		const s=this.selection.resolved;
		// an empty selection extracts nothing: "" or an empty <pre></pre>
		if(!s)return format==='html'?'<pre></pre>':'';
		return this.getTextRangeFormat(format,s.start.row,s.start.col,s.end.row,s.end.col,this.selection.block);
	}
	getHasSelection(): boolean {return this.selection.resolved!==undefined;}
	// widget_copy: what goes on the clipboard for vte_terminal_copy_clipboard_format
	// (CLIPBOARD) and on PRIMARY when a selection ends
	widgetCopy(format: VteFormat): string {
		const attrs: CharAttributes[]=[];
		const text=this.getSelectedText(format==='html'?attrs:undefined);
		return format==='html'?this.attributesToHtml(text,attrs):text;
	}
	copyClipboardFormat(format: VteFormat): string {return this.widgetCopy(format);}
	// select_all, select_text, select_empty
	selectAll(): void {
		this.deselectAll();
		const ring=this.screen.rowData,s=this.selection;
		s.hadDelta=true;s.block=false;
		s.resolved={start:{row:ring.delta(),col:0},end:{row:ring.next(),col:0}};
		s.primary=this.widgetCopy('text');
		this.emitSelectionChanged();this.events.changed?.();
	}
	unselectAll(): void {this.deselectAll();}
	selectText(startCol: number,startRow: number,endCol: number,endRow: number): void {
		this.deselectAll();
		const s=this.selection;
		s.type='char';s.hadDelta=true;
		const span: Span={start:{row:startRow,col:startCol},end:{row:endRow,col:endCol}};
		s.resolved=span.start.row<span.end.row||(span.start.row===span.end.row&&span.start.col<span.end.col)?span:undefined;
		s.primary=this.widgetCopy('text');
		this.emitSelectionChanged();this.events.changed?.();
	}
	selectEmpty(col: number,row: number): void {this.selectText(col,row,col,row);}

	// search_set_regex, search_get_regex, search_set_wrap_around
	searchSetRegex(regex?: VteRegex,flags=0): boolean {
		if(regex&&regex.purpose!=='search')throw new TypeError('regex purpose is not search');
		if(regex===this.searchRegex&&flags===this.searchRegexMatchFlags)return false;
		this.searchRegex=regex;this.searchRegexMatchFlags=flags;this.events.changed?.();
		return true;
	}
	searchGetRegex(): VteRegex|undefined {return this.searchRegex;}
	searchSetWrapAround(wrap: boolean): boolean {
		if(wrap===this.searchWrapAround)return false;
		this.searchWrapAround=wrap;return true;
	}
	searchGetWrapAround(): boolean {return this.searchWrapAround;}
	// search_rows
	private searchRows(startRow: number,endRow: number,backward: boolean): boolean {
		const regex=this.searchRegex!;
		const text=this.getText(startRow,0,endRow,0,false,false);
		const subject=Array.from(text,c=>c.codePointAt(0)!);
		const r=pcre2Match(regex,subject,subject.length,0,this.searchRegexMatchFlags|PCRE2_NOTEMPTY|PCRE2_PARTIAL_SOFT,{matchLimit:65536,depthLimit:64});
		if(r.rc<0)return false;
		const start=r.ovector[0],end=r.ovector[1];
		if(start<0||end<0)return false;
		const attrs: CharAttributes[]=[];
		this.getText(startRow,0,endRow,0,false,false,attrs);
		let ca=attrs[start];
		startRow=ca.row;const startCol=ca.column;
		ca=attrs[end-1];
		endRow=ca.row;const endCol=ca.column+ca.columns;
		this.selectText(startCol,startRow,endCol,endRow);
		const value=this.screen.scrollDelta,pageSize=this.rows;
		if(backward){if(endRow<value||endRow>value+pageSize-1)this.queueAdjustmentValueChangedClamped(endRow-pageSize+1);}
		else if(startRow<value||startRow>value+pageSize-1)this.queueAdjustmentValueChangedClamped(startRow);
		return true;
	}
	// search_rows_iter
	private searchRowsIter(startRow: number,endRow: number,backward: boolean): boolean {
		const ring=this.screen.rowData;
		if(backward){
			let iterStart=endRow;
			while(iterStart>startRow){
				const iterEnd=iterStart;
				do{iterStart--;}while(ring.isSoftWrapped(iterStart-1));
				if(this.searchRows(iterStart,iterEnd,backward))return true;
			}
		}else{
			let iterEnd=startRow;
			while(iterEnd<endRow){
				const iterStart=iterEnd;
				do{iterEnd++;}while(ring.isSoftWrapped(iterEnd-1));
				if(this.searchRows(iterStart,iterEnd,backward))return true;
			}
		}
		return false;
	}
	// search_find
	searchFind(backward: boolean): boolean {
		if(!this.searchRegex)return false;
		const ring=this.screen.rowData,bufferStart=ring.delta(),bufferEnd=ring.next(),sel=this.selection.resolved;
		let lastStart: number,lastEnd: number;
		if(sel){lastStart=sel.start.row;lastEnd=sel.end.row+1;}
		else{lastStart=Math.trunc(this.screen.scrollDelta+this.rows);lastEnd=Math.trunc(this.screen.scrollDelta);}
		lastStart=Math.max(bufferStart,lastStart);lastEnd=Math.min(bufferEnd,lastEnd);
		if(backward){
			if(this.searchRowsIter(bufferStart,lastStart,backward))return true;
			if(this.searchWrapAround&&this.searchRowsIter(lastEnd,bufferEnd,backward))return true;
			if(sel){
				if(this.searchWrapAround)this.selectEmpty(sel.start.col,sel.start.row);
				else this.selectEmpty(-1,bufferStart-1);
			}
		}else{
			if(this.searchRowsIter(lastEnd,bufferEnd,backward))return true;
			if(this.searchWrapAround&&this.searchRowsIter(bufferStart,lastStart,backward))return true;
			if(sel){
				if(this.searchWrapAround)this.selectEmpty(sel.end.col,sel.end.row);
				else this.selectEmpty(0,bufferEnd);
			}
		}
		return false;
	}
	searchFindNext(): boolean {return this.searchFind(false);}
	searchFindPrevious(): boolean {return this.searchFind(true);}

	// settings (vte.cc set_* in upstream order)
	setAudibleBell(setting: boolean): boolean {if(setting===this.audibleBell)return false;this.audibleBell=setting;return true;}
	setTextBlinkMode(setting: number): boolean {
		if(setting===this.textBlinkMode)return false;
		this.textBlinkMode=setting;this.events.changed?.();return true;
	}
	setAllowBold(setting: boolean): boolean {if(setting===this.allowBold)return false;this.allowBold=setting;this.events.changed?.();return true;}
	setBoldIsBright(setting: boolean): boolean {if(setting===this.boldIsBright)return false;this.boldIsBright=setting;this.events.changed?.();return true;}
	setAllowHyperlink(setting: boolean): boolean {
		if(setting===this.allowHyperlinkSetting)return false;
		if(!setting){
			this.hyperlinkHoverIdx=this.screen.rowData.getHyperlinkAtPosition(-1,-1,true).idx;
			this.hyperlinkHoverUri=undefined;
			this.emitHyperlinkHoverUriChanged(undefined);
			this.defaults.attr.hyperlinkIdx=this.screen.rowData.getHyperlinkIdx();
		}
		this.allowHyperlinkSetting=setting;this.events.changed?.();return true;
	}
	setScrollOnInsert(scroll: boolean): boolean {if(scroll===this.scrollOnInsert)return false;this.scrollOnInsert=scroll;return true;}
	setScrollOnOutput(scroll: boolean): boolean {if(scroll===this.scrollOnOutput)return false;this.scrollOnOutput=scroll;return true;}
	setScrollOnKeystroke(scroll: boolean): boolean {if(scroll===this.scrollOnKeystroke)return false;this.scrollOnKeystroke=scroll;return true;}
	setRewrapOnResize(rewrap: boolean): boolean {if(rewrap===this.rewrapOnResize)return false;this.rewrapOnResize=rewrap;return true;}
	updateCursorBlinks(): void {
		const mode=this.decscusrCursorBlink();
		const blink=mode===CursorBlinkMode.SYSTEM?this.cursorBlinksSystem:mode===CursorBlinkMode.ON;
		if(this.cursorBlinks===blink)return;
		this.cursorBlinks=blink;this.events.changed?.();
	}
	setCursorBlinkMode(mode: number): boolean {
		if(mode===this.cursorBlinkMode)return false;
		this.cursorBlinkMode=mode;this.updateCursorBlinks();return true;
	}
	setCursorShape(shape: number): boolean {
		if(shape===this.cursorShape)return false;
		this.cursorShape=shape;this.events.changed?.();return true;
	}
	// set_cursor_style (DECSCUSR)
	setCursorStyle(style: number): boolean {
		if(this.cursorStyle===style)return false;
		this.cursorStyle=style;this.updateCursorBlinks();this.events.changed?.();return true;
	}
	decscusrCursorBlink(): number {
		switch(this.cursorStyle){
			case 1:case 3:case 5:return CursorBlinkMode.ON;
			case 2:case 4:case 6:return CursorBlinkMode.OFF;
			default:return this.cursorBlinkMode;
		}
	}
	decscusrCursorShape(): number {
		switch(this.cursorStyle){
			case 1:case 2:return CursorShape.BLOCK;
			case 3:case 4:return CursorShape.UNDERLINE;
			case 5:case 6:return CursorShape.IBEAM;
			default:return this.cursorShape;
		}
	}
	// set_blink_settings from gtk-cursor-blink
	setBlinkSettings(blink: boolean): void {this.cursorBlinks=this.cursorBlinksSystem=blink;this.updateCursorBlinks();}
	setScrollbackLines(lines: number): boolean {
		// G_MAXLONG of wasm32, where long is 32 bits
		if(lines<0)lines=G_MAXLONG;
		this.scrollbackLines=lines;
		let s=this.normal;
		lines=Math.max(lines,this.rows);
		let next=Math.max(this.screen.cursor.row+1,s.rowData.next());
		s.rowData.resize(lines);
		const low=s.rowData.delta(),high=lines+Math.min(G_MAXLONG-lines,low-this.rows+1);
		s.insertDelta=clamp(s.insertDelta,low,high);
		s.scrollDelta=clamp(s.scrollDelta,low,s.insertDelta);
		next=Math.min(next,s.insertDelta+this.rows);
		if(s.rowData.next()>next)s.rowData.shrink(next-low);
		s=this.alternate;
		s.rowData.resize(this.rows);
		s.scrollDelta=s.rowData.delta();
		s.insertDelta=s.rowData.delta();
		if(s.rowData.next()>s.insertDelta+this.rows)s.rowData.shrink(this.rows);
		const scrollDelta=this.screen.scrollDelta;
		this.screen.scrollDelta=-1;
		this.queueAdjustmentValueChanged(scrollDelta);
		this.adjustAdjustmentsFull();
		this.events.changed?.();
		return true;
	}
	setBackspaceBinding(binding: number): boolean {if(binding===this.backspaceBinding)return false;this.backspaceBinding=binding;return true;}
	setDeleteBinding(binding: number): boolean {if(binding===this.deleteBinding)return false;this.deleteBinding=binding;return true;}
	setMouseAutohide(autohide: boolean): boolean {if(autohide===this.mouseAutohide)return false;this.mouseAutohide=autohide;return true;}
	// set_input_enabled (the IM and READ_ONLY style class belong to the view)
	setInputEnabled(enabled: boolean): boolean {if(enabled===this.inputEnabled)return false;this.inputEnabled=enabled;return true;}
	// vte_terminal_set_font_scale clamps; the view reloads metrics on change
	setFontScale(scale: number): boolean {
		scale=clamp(scale,VTE_FONT_SCALE_MIN,VTE_FONT_SCALE_MAX);
		if(Math.abs(scale-this.fontScale)<1e-6)return false;
		this.fontScale=scale;this.events.changed?.();return true;
	}
	setCellWidthScale(scale: number): boolean {
		scale=clamp(scale,VTE_CELL_SCALE_MIN,VTE_CELL_SCALE_MAX);
		if(Math.abs(scale-this.cellWidthScale)<1e-6)return false;
		this.cellWidthScale=scale;this.events.changed?.();return true;
	}
	setCellHeightScale(scale: number): boolean {
		scale=clamp(scale,VTE_CELL_SCALE_MIN,VTE_CELL_SCALE_MAX);
		if(Math.abs(scale-this.cellHeightScale)<1e-6)return false;
		this.cellHeightScale=scale;this.events.changed?.();return true;
	}
	// vte_terminal_set_enable_sixel: VTE 0.76.6 has no SIXEL, the setter does nothing
	setEnableSixel(_enabled: boolean): void {}
	getEnableSixel(): boolean {return false;}
	reset(clearTabstops: boolean,clearHistory: boolean,fromApi=false): void {
		if(fromApi&&!this.inputEnabled)return;
		this.bellPending=false;
		this.input.reset();
		this.lastGraphic=0;
		this.modesEcma.reset();this.modesPrivate.clearSaved();this.modesPrivate.reset();
		if(clearTabstops)this.tabstops.reset();
		if(clearHistory)this.titleStack.length=0;
		this.updateMouseProtocol();
		this.palette.resetIndexed();
		this.resetDefaultAttributes(true);
		this.replacements=[false,false];this.replacement=0;
		if(clearHistory){
			this.screen=this.normal;
			for(const s of [this.normal,this.alternate]){
				s.scrollDelta=s.insertDelta=s.rowData.reset();s.cursor={row:s.insertDelta,col:0};s.advanced=false;
			}
			this.screen.scrollDelta=-1;
			this.queueAdjustmentValueChanged(this.screen.insertDelta);
			this.adjustAdjustmentsFull();
		}
		this.setCursorStyle(0);
		this.resetScrollingRegion();
		if(clearHistory){
			this.deselectAll();
			const s=this.selection;
			s.selecting=false;s.hadDelta=false;s.origin=s.last=undefined;s.resolved=undefined;
		}
		this.mouseSmoothScrollDelta=0;
		this.saveCursor(this.normal);this.saveCursor(this.alternate);
		this.bidiRtl=false;
		this.xtermWmIconified=false;
		this.events.changed?.();
	}
	// vte_terminal_reset
	resetFromApi(clearTabstops: boolean,clearHistory: boolean): void {this.reset(clearTabstops,clearHistory,true);}

	screenSetSize(s:Screen,oldColumns:number,oldRows:number,rewrap:boolean):void {
		const ring=s.rowData;
		if(this.selection.block&&rewrap&&oldColumns!==this.columns)this.deselectAll();
		const wasTop=Math.ceil(s.scrollDelta)===ring.delta(),wasBottom=Math.trunc(s.scrollDelta)===s.insertDelta;
		const saved={row:s.saved.row+s.insertDelta,col:s.saved.col},belowViewport={row:Math.trunc(s.scrollDelta+oldRows),col:0};
		const belowParagraph={row:s.cursor.row+1,col:0};
		while(belowParagraph.row<ring.next()&&ring.indexUnchecked(belowParagraph.row-1).attr.softWrapped)belowParagraph.row++;
		const markers=[saved,belowViewport,belowParagraph,s.cursor];
		const selection=this.selection.resolved;
		const selStart=selection?{...selection.start}:undefined,selEnd=selection?{...selection.end}:undefined;
		if(selStart&&selEnd)markers.push(selStart,selEnd);
		const oldTopLines=belowParagraph.row-s.insertDelta;
		if(rewrap&&oldColumns!==this.columns)ring.rewrap(this.columns,markers);
		if(ring.length()>this.rows){
			s.insertDelta=ring.next()-this.rows;
			const newTopLines=belowParagraph.row-s.insertDelta;
			const drop=Math.min(ring.length()-this.rows,ring.next()-belowParagraph.row,oldTopLines-newTopLines);
			if(drop>0)ring.shrink(s.insertDelta+this.rows-drop-ring.delta());
		}
		if(selection&&selStart&&selEnd)this.selection.resolved={start:selStart,end:selEnd};
		let newScroll:number;
		if(ring.length()<=this.rows){s.insertDelta=ring.delta();newScroll=s.insertDelta;}
		else{
			s.insertDelta=ring.next()-this.rows;
			if(wasBottom)newScroll=s.insertDelta;
			else if(wasTop)newScroll=ring.delta();
			else newScroll=belowViewport.row-this.rows+(s.scrollDelta-Math.floor(s.scrollDelta));
		}
		s.saved.row=saved.row-s.insertDelta;s.saved.col=saved.col;
		if(s===this.screen)this.queueAdjustmentValueChanged(newScroll);
		else s.scrollDelta=newScroll;
	}
	setSize(columns:number,rows:number):void {
		if(columns<1||rows<1)return;
		this.updateInsertDelta();
		const oldColumns=this.columns,oldRows=this.rows;
		this.columns=columns;this.rows=rows;this.tabstops.resize(columns);
		if(oldColumns!==columns||oldRows!==rows){
			this.resetScrollingRegion();this.modesPrivate.setNamed('DEC_ORIGIN',false);
			this.normal.rowData.setVisibleRows(rows);this.alternate.rowData.setVisibleRows(rows);
			this.screenSetSize(this.normal,oldColumns,oldRows,this.rewrapOnResize);
			if(this.screen===this.alternate)this.screenSetSize(this.alternate,oldColumns,oldRows,false);
			this.setScrollbackLines(this.scrollbackLines);
			const ring=this.screen.rowData;
			this.screen.cursor.row=clamp(this.screen.cursor.row,ring.delta(),Math.max(ring.delta(),ring.next()-1));
			this.adjustAdjustmentsFull();
		}
		this.emitPendingSignals();
		this.events.changed?.();
	}
	// set_scroll_value: the user moved the scrollbar
	setScrollValue(value:number):void {
		const lower=this.screen.rowData.delta(),upper=this.screen.insertDelta;
		value=clamp(value,lower,Math.max(lower,upper));
		const dy=value-this.screen.scrollDelta;
		this.screen.scrollDelta=value;
		if(!this.realized)return;
		if(Math.abs(dy)>=1e-6){this.events.textScrolled?.(dy);this.queueContentsChanged();this.emitPendingSignals();}
		this.events.changed?.();
	}
	// feed_focus_event, feed_focus_event_initial, maybe_feed_focus_event
	feedFocusEvent(inFocus: boolean): void {this.send(inFocus?'\x1b[I':'\x1b[O');}
	feedFocusEventInitial(): void {this.feedFocusEvent(this.focused);}
	maybeFeedFocusEvent(inFocus: boolean): void {if(this.modesPrivate.enabled('XTERM_FOCUS'))this.feedFocusEvent(inFocus);}
	// widget_focus_in/out: the focus state and the XTERM_FOCUS report
	setHasFocus(inFocus: boolean): void {
		if(!inFocus)this.selection.maybeEndSelection();
		this.focused=inFocus;
		this.maybeFeedFocusEvent(inFocus);
		this.events.changed?.();
	}
}
