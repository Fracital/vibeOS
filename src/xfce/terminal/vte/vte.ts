// VTE 0.76.6 src/vte.cc, vteinternal.hh: terminal screen state.
// SPDX-License-Identifier: LGPL-3.0-or-later
// GTK drawing, accessibility, input and resize integration remain separate.
import { Cell, basicCell } from './cell.ts';
import { DEFAULT_BG } from './color-triple.ts';
import { Ring, type VisualPosition } from './ring.ts';
import { RowData } from './vterowdata.ts';
import { ECMA, Private } from './modes.ts';
import { Tabstops } from './tabstops.ts';
import { ParserInput, SeqType } from './parser-state.ts';
import { unicharWidth } from './unicode-width.ts';
import { appendUnichar } from './vteunistr.ts';
import { TerminalSequences } from './vteseq.ts';
import { Selection } from './selection.ts';
import { Palette } from './palette.ts';

export const clamp = (n: number, lo: number, hi: number) => Math.max(lo,Math.min(n,hi));
const lineDrawingMap = [0x0020,0x25c6,0x2592,0x2409,0x240c,0x240d,0x240a,0x00b0,
	0x00b1,0x2424,0x240b,0x2518,0x2510,0x250c,0x2514,0x253c,
	0x23ba,0x23bb,0x2500,0x23bc,0x23bd,0x251c,0x2524,0x2534,
	0x252c,0x2502,0x2264,0x2265,0x03c0,0x2260,0x00a3,0x00b7];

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
	send?(bytes: Uint8Array): void;
	bell?(): void;
	title?(title: string): void;
	resizeRequest?(columns: number,rows: number): void;
	changed?(): void;
}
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
	defaults=basicCell.clone();
	colorDefaults=basicCell.clone();
	replacements=[false,false];
	replacement=0;
	ambiguousWidth=1;
	lastGraphic=0;
	bidiRtl=false;
	cursorStyle=0;
	focused=false;
	windowTitle='';
	readonly titleStack: string[]=[];
	readonly palette=new Palette();
	boldIsBright=false;
	readonly pendingCommands=new Set<number>();
	scrollOnOutput=false;
	rewrapOnResize=true;
	constructor(public columns=80,public rows=24,public scrollbackLines=10000,
		public readonly events: TerminalEvents={}) {
		this.normal=new Screen(rows,Math.max(scrollbackLines,rows),true);
		this.alternate=new Screen(rows,rows,false);
		this.screen=this.normal;
		this.region=new ScrollingRegion(columns,rows);
		this.tabstops=new Tabstops(columns);
		this.sequences=new TerminalSequences(this);this.selection=new Selection(this);
		this.alternate.rowData.resize(rows);
		this.saveCursor(this.normal);this.saveCursor(this.alternate);
	}
	resetDefaultAttributes(resetOsc: boolean): void {
		const h=this.defaults.attr.hyperlinkIdx,s=this.defaults.attr.shellintegration();
		this.defaults=basicCell.clone();this.colorDefaults=basicCell.clone();
		if(!resetOsc){this.defaults.attr.hyperlinkIdx=h;this.defaults.attr.setShellintegration(s);}
	}
	getBidiFlags(): number {
		return Number(this.modesEcma.enabled('BDSM')) | (Number(this.bidiRtl)<<1) |
			(Number(this.modesPrivate.enabled('VTE_BIDI_AUTO'))<<2) |
			(Number(this.modesPrivate.enabled('VTE_BIDI_BOX_MIRROR'))<<3);
	}
	findRowDataWritable(row: number): RowData|undefined {
		return this.screen.rowData.contains(row)?this.screen.rowData.indexWritable(row):undefined;
	}
	setHardWrapped(row: number): void {
		const data=this.findRowDataWritable(row);
		if(data)data.attr.softWrapped=false;
	}
	setSoftWrapped(row: number): void {
		const data=this.findRowDataWritable(row)!;
		if(data.attr.softWrapped)return;
		data.attr.softWrapped=true;
		this.applyBidiAttributes(row+1,data.attr.bidiFlags,15);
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
	ensureRow(): RowData {
		while(this.screen.rowData.next()<=this.screen.cursor.row)this.ringAppend(false);
		return this.screen.rowData.indexWritable(this.screen.cursor.row);
	}
	ensureCursor(): RowData {
		const row=this.ensureRow();row.fill(basicCell,this.screen.cursor.col);return row;
	}
	updateInsertDelta(): void {
		const s=this.screen;
		while(s.rowData.next()<=s.cursor.row)this.ringAppend(false);
		s.insertDelta=Math.max(Math.min(s.insertDelta,s.rowData.next()-this.rows),s.cursor.row-(this.rows-1),s.rowData.delta());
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
		}else if(r.top===0&&left===0&&right===this.columns-1){
			this.setHardWrapped(bottom);s.insertDelta+=amount;s.cursor.row+=amount;
			for(let pos=bottom+1;pos<=bottom+amount;pos++)this.ringInsert(pos,fill);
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
		this.normal.scrollDelta=this.normal.insertDelta;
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
	insertChar(c: number): void {
		const unmapped=c,s=this.screen,r=this.region;
		if(this.replacements[this.replacement]&&c>=95&&c<=126)c=lineDrawingMap[c-95];
		let columns=unicharWidth(c,this.ambiguousWidth),col=s.cursor.col;
		if(columns&&(col+columns>this.columns||(col===r.right+1&&s.advanced)||(col<=r.right&&col+columns>r.right+1))){
			if(this.modesPrivate.enabled('DEC_AUTOWRAP')){
				col=s.cursor.col=r.left;
				const row=this.ensureRow();const flags=row.attr.bidiFlags;
				this.setSoftWrapped(s.cursor.row);this.cursorDownWithScrolling(false);
				this.ensureRow();this.applyBidiAttributes(s.cursor.row,flags,15);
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
	switchScreen(newScreen: Screen): void {
		const s=this.screen;
		s.rowData.getHyperlinkAtPosition(-1,-1,true);
		this.defaults.attr.hyperlinkIdx=s.rowData.getHyperlinkIdx();
		const row=s.cursor.row-s.insertDelta;
		newScreen.cursor={row:row+newScreen.insertDelta,col:s.cursor.col};
		newScreen.advanced=s.advanced;this.screen=newScreen;this.ensureRow();
	}

	screenSetSize(s:Screen,oldColumns:number,oldRows:number,rewrap:boolean):void {
		const ring=s.rowData;
		if(this.selection.block&&rewrap&&oldColumns!==this.columns)this.selection.deselectAll();
		const wasTop=Math.ceil(s.scrollDelta)===ring.delta(),wasBottom=Math.trunc(s.scrollDelta)===s.insertDelta;
		const saved={row:s.saved.row+s.insertDelta,col:s.saved.col},belowViewport={row:Math.trunc(s.scrollDelta)+oldRows,col:0};
		const belowParagraph={row:s.cursor.row+1,col:0};
		while(belowParagraph.row<ring.next()&&ring.isSoftWrapped(belowParagraph.row-1))belowParagraph.row++;
		const markers=[saved,belowViewport,belowParagraph,s.cursor];
		const selection=s===this.screen?this.selection.resolved:undefined;
		if(selection)markers.push(selection.start,selection.end);
		const oldTopLines=belowParagraph.row-s.insertDelta;
		if(rewrap&&oldColumns!==this.columns)ring.rewrap(this.columns,markers);
		if(ring.length()>this.rows){
			s.insertDelta=ring.next()-this.rows;
			const newTopLines=belowParagraph.row-s.insertDelta;
			const drop=Math.min(ring.length()-this.rows,ring.next()-belowParagraph.row,oldTopLines-newTopLines);
			if(drop>0)ring.shrink(s.insertDelta+this.rows-drop-ring.delta());
		}
		let newScroll:number;
		if(ring.length()<=this.rows){s.insertDelta=ring.delta();newScroll=s.insertDelta;}
		else{
			s.insertDelta=ring.next()-this.rows;
			if(wasBottom)newScroll=s.insertDelta;
			else if(wasTop)newScroll=ring.delta();
			else newScroll=belowViewport.row-this.rows+(s.scrollDelta-Math.floor(s.scrollDelta));
		}
		s.saved.row=saved.row-s.insertDelta;s.saved.col=saved.col;
		s.scrollDelta=clamp(newScroll,ring.delta(),s.insertDelta);
	}
	setScrollbackLines(lines:number):void {
		if(lines<0)lines=0x7fffffff;
		this.scrollbackLines=lines;
		const s=this.normal,max=Math.max(lines,this.rows);
		let next=Math.max(this.screen.cursor.row+1,s.rowData.next());
		s.rowData.resize(max);
		const low=s.rowData.delta(),high=max+Math.min(0x7fffffff-max,low-this.rows+1);
		s.insertDelta=clamp(s.insertDelta,low,high);s.scrollDelta=clamp(s.scrollDelta,low,s.insertDelta);
		next=Math.min(next,s.insertDelta+this.rows);
		if(s.rowData.next()>next)s.rowData.shrink(next-low);
		const a=this.alternate;a.rowData.resize(this.rows);
		a.scrollDelta=a.insertDelta=a.rowData.delta();
		if(a.rowData.next()>a.insertDelta+this.rows)a.rowData.shrink(this.rows);
	}
	setSize(columns:number,rows:number):void {
		this.updateInsertDelta();
		const oldColumns=this.columns,oldRows=this.rows;
		this.columns=columns;this.rows=rows;this.tabstops.resize(columns);
		if(oldColumns!==columns||oldRows!==rows){
			this.region.resetWithSize(columns,rows);this.modesPrivate.setNamed('DEC_ORIGIN',false);
			this.normal.rowData.setVisibleRows(rows);this.alternate.rowData.setVisibleRows(rows);
			this.screenSetSize(this.normal,oldColumns,oldRows,this.rewrapOnResize);
			if(this.screen===this.alternate)this.screenSetSize(this.alternate,oldColumns,oldRows,false);
			this.setScrollbackLines(this.scrollbackLines);
			const ring=this.screen.rowData;
			this.screen.cursor.row=clamp(this.screen.cursor.row,ring.delta(),Math.max(ring.delta(),ring.next()-1));
		}
		this.events.changed?.();
	}
	setScrollValue(value:number):void {
		this.screen.scrollDelta=clamp(value,this.screen.rowData.delta(),this.screen.insertDelta);this.events.changed?.();
	}

	feed(bytes: Uint8Array): void {
		const atBottom=this.screen.scrollDelta===this.screen.insertDelta;
		this.input.feed(bytes,(type,seq)=>{
			if(type===SeqType.IGNORE)return;
			this.sequences.dispatch(seq);
			if(type!==SeqType.GRAPHIC)this.lastGraphic=0;
		});
		this.updateInsertDelta();
		this.selection.deselectIfChanged();
		if(atBottom||this.scrollOnOutput)this.screen.scrollDelta=this.screen.insertDelta;
		this.events.changed?.();
	}
	flush(): void {this.input.flush(c=>this.insertChar(c));this.updateInsertDelta();this.events.changed?.();}
	send(text: string): void {this.events.send?.(new TextEncoder().encode(text));}
	reset(clearTabstops: boolean,clearHistory: boolean): void {
		this.input.reset();this.lastGraphic=0;this.modesEcma.reset();this.modesPrivate.clearSaved();this.modesPrivate.reset();
		if(clearTabstops)this.tabstops.reset();
		if(clearHistory)this.titleStack.length=0;
		this.palette.resetIndexed();
		this.resetDefaultAttributes(true);this.replacements=[false,false];this.replacement=0;
		if(clearHistory){
			this.selection.deselectAll();this.selection.selecting=false;
			this.screen=this.normal;
			for(const s of [this.normal,this.alternate]){
				s.insertDelta=s.scrollDelta=s.rowData.reset();s.cursor={row:s.insertDelta,col:0};s.advanced=false;
			}
		}
		this.cursorStyle=0;this.region.reset();this.saveCursor(this.normal);this.saveCursor(this.alternate);this.bidiRtl=false;
	}
}
