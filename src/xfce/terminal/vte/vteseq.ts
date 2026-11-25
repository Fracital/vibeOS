// VTE 0.76.6 src/vteseq.cc, terminal sequence handlers.
// Copyright (C) 2001-2024 The VTE authors.
// SPDX-License-Identifier: LGPL-3.0-or-later
import { Command } from './parser-seq.ts';
import { Charset } from './parser-charset.ts';
import { Parser, Sequence, SeqType } from './parser-state.ts';
import { basicCell } from './cell.ts';
import { BOLD, DIM } from './attr.ts';
import { DEFAULT_BG, DEFAULT_FG } from './color-triple.ts';
import { clamp, type Terminal } from './vte.ts';
import { BOLD_FG,HIGHLIGHT_BG,HIGHLIGHT_FG,CURSOR_BG,black,parseColor,rgbString } from './palette.ts';

const CSI='\x1b[',DCS='\x1bP',ST='\x1b\\',OSC='\x1b]';
const firmwareVersion=7606;
const enc=new TextEncoder();
const n=(s: Sequence)=>s.collect1(0,1);
export class TerminalSequences {
	private hyperlinkAutoId=0;
	currentDirectoryUri='';
	currentFileUri='';
	allowHyperlink=false;
	iconified=false;
	constructor(readonly t: Terminal) {}
	private csi(s: string): void {this.t.send(CSI+s);}
	private dcs(s: string): void {this.t.send(DCS+s+ST);}
	private osc(s: string): void {this.t.send(OSC+s+ST);}
	maybeRetreatCursor(): void {const t=this.t;t.screen.cursor.col=t.getXtermCursorColumn();t.screen.advanced=false;}
	homeCursor(): void {this.setCursorCoords(0,0);}
	clearScreen(): void {
		const t=this.t,s=t.screen;this.maybeRetreatCursor();
		const row=t.getXtermCursorRow(),initial=s.rowData.next();
		for(let i=0;i<t.rows;i++)t.ringAppend(true);
		s.insertDelta=initial;s.cursor.row=row+initial;s.advanced=false;
	}
	clearCurrentLine(): void {
		const t=this.t,s=t.screen;this.maybeRetreatCursor();
		const row=t.findRowDataWritable(s.cursor.row);
		if(row){row.shrink(0);row.fill(t.colorDefaults,t.columns);t.setHardWrapped(s.cursor.row);row.attr.bidiFlags=t.getBidiFlags();}
	}
	clearAboveCurrent(): void {
		const t=this.t,s=t.screen;
		if(s.insertDelta>s.rowData.delta())t.setHardWrapped(s.insertDelta-1);
		for(let i=s.insertDelta;i<s.cursor.row;i++){
			const row=t.findRowDataWritable(i);
			if(row){row.shrink(0);row.fill(t.colorDefaults,t.columns);t.setHardWrapped(i);row.attr.bidiFlags=t.getBidiFlags();}
		}
	}
	setModeEcma(seq: Sequence,set: boolean): void {
		const t=this.t;
		for(let i=0;i<seq.size();i=seq.next(i)){
			const mode=t.modesEcma.modeFromParam(seq.collect1(i));
			if(mode<0)continue;
			t.modesEcma.set(mode,set);
			if(t.modesEcma.modeToString(mode)==='BDSM')t.maybeApplyBidiAttributes(1);
		}
	}
	setModePrivate(mode: number,set: boolean): void {
		const t=this.t;
		if(mode<0)return;
		t.modesPrivate.set(mode,set);
		switch(t.modesPrivate.modeToString(mode)){
			case 'DEC_132_COLUMN':
				if(t.modesPrivate.enabled('XTERM_DECCOLM')){t.events.resizeRequest?.(set?132:80,t.rows);t.region.reset();this.clearScreen();this.homeCursor();}
				break;
			case 'DEC_ORIGIN':this.homeCursor();break;
			case 'DECLRMM':if(!set)t.region.resetHorizontal();break;
			case 'XTERM_ALTBUF':case 'XTERM_OPT_ALTBUF':case 'XTERM_OPT_ALTBUF_SAVE_CURSOR':{
				const name=t.modesPrivate.modeToString(mode);
				if(set){
					if(name==='XTERM_OPT_ALTBUF_SAVE_CURSOR')t.saveCursor();
					t.switchScreen(t.alternate);
					if(name==='XTERM_OPT_ALTBUF_SAVE_CURSOR')this.clearScreen();
				}else{
					if(name==='XTERM_OPT_ALTBUF'&&t.screen===t.alternate)this.clearScreen();
					t.switchScreen(t.normal);
					if(name==='XTERM_OPT_ALTBUF_SAVE_CURSOR')t.restoreCursor();
				}
				t.alternate.insertDelta=t.alternate.scrollDelta=t.alternate.rowData.delta();
				t.screen.scrollDelta=t.screen.insertDelta;
				break;
			}
			case 'XTERM_SAVE_CURSOR':if(set)t.saveCursor();else t.restoreCursor();break;
			case 'XTERM_FOCUS':if(set)this.csi(t.focused?'I':'O');break;
			case 'VTE_BIDI_BOX_MIRROR':t.maybeApplyBidiAttributes(8);break;
			case 'VTE_BIDI_AUTO':t.maybeApplyBidiAttributes(4);break;
		}
	}
	setModesPrivate(seq: Sequence,set: boolean): void {
		for(let i=0;i<seq.size();i=seq.next(i))this.setModePrivate(this.t.modesPrivate.modeFromParam(seq.collect1(i)),set);
	}
	saveModePrivate(seq: Sequence,save: boolean): void {
		const m=this.t.modesPrivate;
		for(let i=0;i<seq.size();i=seq.next(i)){
			const mode=m.modeFromParam(seq.collect1(i));
			if(mode<0)continue;
			if(save)m.pushSaved(mode);else this.setModePrivate(mode,m.popSaved(mode));
		}
	}
	clearToBol(): void {
		const t=this.t,s=t.screen;this.maybeRetreatCursor();
		const row=t.ensureRow();t.cleanupFragments(s.cursor.row,0,s.cursor.col+1);
		row.fill(t.colorDefaults,s.cursor.col+1);
		for(let i=0;i<=s.cursor.col;i++)row.cells[i]=t.colorDefaults.clone();
	}
	clearBelowCurrent(): void {
		const t=this.t,s=t.screen;this.maybeRetreatCursor();
		let row=t.findRowDataWritable(s.cursor.row);
		if(row){if(row.len>s.cursor.col)t.cleanupFragments(s.cursor.row,s.cursor.col,row.len);row.shrink(s.cursor.col);}
		for(let i=s.cursor.row+1;i<s.rowData.next();i++)s.rowData.indexWritable(i).shrink(0);
		for(let i=s.cursor.row;i<s.insertDelta+t.rows;i++){
			row=t.findRowDataWritable(i)??t.ringAppend(false);
			if(t.colorDefaults.attr.back()!==DEFAULT_BG)row.fill(t.colorDefaults,t.columns);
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
	setCursorRow(row: number): void {
		const t=this.t,s=t.screen,o=t.modesPrivate.enabled('DEC_ORIGIN'),a=o?t.region.top:0,b=o?t.region.bottom:t.rows-1;
		s.cursor.row=clamp(row+a,a,b)+s.insertDelta;s.advanced=false;
	}
	setCursorCoords(row: number,col: number): void {this.setCursorColumn(col);this.setCursorRow(row);}
	eraseCharacters(count: number,useBasic: boolean): void {
		const t=this.t,s=t.screen;this.maybeRetreatCursor();
		count=clamp(count,1,t.columns-s.cursor.col);
		const row=t.ensureRow();t.cleanupFragments(s.cursor.row,s.cursor.col,s.cursor.col+count);
		row.fill(basicCell,s.cursor.col);const cell=useBasic?basicCell:t.colorDefaults;
		row.fill(cell,s.cursor.col+count);
		for(let i=s.cursor.col;i<s.cursor.col+count;i++)row.cells[i]=cell.clone();
	}
	moveCursorUp(count: number): void {
		const t=this.t,s=t.screen;this.maybeRetreatCursor();
		const top=s.insertDelta+(t.getXtermCursorRow()>=t.region.top?t.region.top:0);
		s.cursor.row=Math.max(s.cursor.row-clamp(count,1,t.rows),top);s.advanced=false;
	}
	moveCursorDown(count: number): void {
		const t=this.t,s=t.screen;this.maybeRetreatCursor();
		const bottom=s.insertDelta+(t.getXtermCursorRow()<=t.region.bottom?t.region.bottom:t.rows-1);
		s.cursor.row=Math.min(s.cursor.row+clamp(count,1,t.rows),bottom);s.advanced=false;
	}
	moveCursorBackward(count: number): void {
		const t=this.t,s=t.screen;this.maybeRetreatCursor();
		s.cursor.col=Math.max(s.cursor.col-clamp(count,1,t.columns),s.cursor.col>=t.region.left?t.region.left:0);s.advanced=false;
	}
	moveCursorForward(count: number): void {
		const t=this.t,s=t.screen;this.maybeRetreatCursor();
		s.cursor.col=Math.min(s.cursor.col+clamp(count,1,t.columns),s.cursor.col<=t.region.right?t.region.right:t.columns-1);s.advanced=false;
	}
	moveCursorTabBackward(count=1): void {
		if(count===0)return;
		const t=this.t,s=t.screen,col=t.getXtermCursorColumn();
		s.cursor.col=t.tabstops.getPrevious(col,Math.min(count,t.columns),col>=t.region.left?t.region.left:0);s.advanced=false;
	}
	moveCursorTabForward(count=1): void {
		if(count===0)return;
		const t=this.t,s=t.screen,col=t.getXtermCursorColumn();
		if(col<s.cursor.col)return;
		const newcol=t.tabstops.getNext(col,Math.min(count,t.columns),col<=t.region.right?t.region.right:t.columns-1);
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
	seqParseSgrColor(seq: Sequence,index: number,deco: boolean): [number,number|undefined] {
		let i=index,red=-1,green=-1,blue=-1;
		if(seq.paramNonfinal(i)){
			switch(seq.param(++i)){
				case 2:{
					const n=seq.next(i)-i;if(n<4)return [i,undefined];
					if(n>4&&!seq.paramDefault(++i))return [i,undefined];
					red=seq.param(++i);green=seq.param(++i);blue=seq.param(++i);break;
				}
				case 5:{if(seq.next(i)-i<2)return [i,undefined];const v=seq.param(++i);return [i,v>=0&&v<256?v:undefined];}
				default:return [i,undefined];
			}
		}else{
			i=seq.next(i);
			switch(seq.param(i)){
				case 2:i=seq.next(i);red=seq.param(i);i=seq.next(i);green=seq.param(i);i=seq.next(i);blue=seq.param(i);break;
				case 5:{i=seq.next(i);const v=seq.param(i);return [i,v>=0&&v<256?v:undefined];}
				default:return [i,undefined];
			}
		}
		if([red,green,blue].some(v=>v<0||v>255))return [i,undefined];
		return [i,deco?8192|((red>>4)<<9)|((green>>3)<<4)|(blue>>4):0x1000000|(red<<16)|(green<<8)|blue];
	}
	private cursorReport(): [number,number] {
		const t=this.t,o=t.modesPrivate.enabled('DEC_ORIGIN'),r=t.region;
		const top=o?r.top:0,left=o?r.left:0;
		return [clamp(t.getXtermCursorRow(),top,o?r.bottom:t.rows-1)-top+1,
			clamp(t.getXtermCursorColumn(),left,o?r.right:t.columns-1)-left+1];
	}
	private eraseInDisplay(s: Sequence): void {
		switch(s.collect1(0,0)){
			case 0:this.clearBelowCurrent();break;
			case 1:this.clearAboveCurrent();this.clearToBol();break;
			case 2:this.clearScreen();break;
			case 3:this.t.dropScrollback();break;
		}
	}
	private eraseInLine(s: Sequence): void {
		switch(s.collect1(0,0)){case 0:this.clearToEol();break;case 1:this.clearToBol();break;case 2:this.clearCurrentLine();break;}
	}
	private scrollCharacters(s: Sequence,right: boolean,wholeRegion: boolean): void {
		const t=this.t,row=t.getXtermCursorRow(),col=t.getXtermCursorColumn(),r=t.region.clone();
		if(col<r.left||col>r.right||(wholeRegion&&!r.containsRowCol(row,col)))return;
		if(!wholeRegion){this.maybeRetreatCursor();r.setVertical(row,row);}
		r.setHorizontal(col,r.right);
		if(right)t.scrollTextRight(r,n(s),true);else t.scrollTextLeft(r,n(s),true);
	}
	private scrollLines(s: Sequence,down: boolean): void {
		const t=this.t,row=t.getXtermCursorRow(),col=t.getXtermCursorColumn(),r=t.region.clone();
		if(!r.containsRowCol(row,col))return;
		this.maybeRetreatCursor();this.carriageReturn();r.setVertical(row,r.bottom);
		if(down)t.scrollTextDown(r,n(s),true);else t.scrollTextUp(r,n(s),true);
	}
	private extendRestrictedRing(): void {
		const t=this.t,s=t.screen;
		if(t.region.isRestricted())while(s.rowData.next()<s.insertDelta+t.rows)s.rowData.append(t.getBidiFlags());
	}
	// The command handlers below follow the enabled parser-cmd.hh order.
	NONE(_s: Sequence): void {}
	GRAPHIC(s: Sequence): void {this.t.insertChar(s.terminator());}
	ACS(_s: Sequence): void {} // Upstream has no active state changes.
	BEL(_s: Sequence): void {this.t.events.bell?.();}
	BS(_s: Sequence): void {this.moveCursorBackward(1);}
	CBT(s: Sequence): void {this.moveCursorTabBackward(n(s));}
	CHA(s: Sequence): void {this.setCursorColumn(s.collect1(0,1)-1);}
	CHT(s: Sequence): void {this.moveCursorTabForward(n(s));}
	CNL(s: Sequence): void {this.carriageReturn();this.moveCursorDown(n(s));}
	CPL(s: Sequence): void {this.carriageReturn();this.moveCursorUp(n(s));}
	CR(_s: Sequence): void {this.carriageReturn();}
	CTC(s: Sequence): void {
		const t=this.t;
		switch(s.collect1(0,0)){case 0:t.tabstops.set(t.getXtermCursorColumn());break;case 2:t.tabstops.unset(t.getXtermCursorColumn());break;case 4:case 5:t.tabstops.clear();break;}
	}
	CUB(s: Sequence): void {this.moveCursorBackward(n(s));}
	CUD(s: Sequence): void {this.moveCursorDown(n(s));}
	CUF(s: Sequence): void {this.moveCursorForward(n(s));}
	CUP(s: Sequence): void {this.setCursorCoords(s.collect1(0,1)-1,s.collect1(s.next(0),1)-1);}
	CUU(s: Sequence): void {this.moveCursorUp(n(s));}
	DA1(s: Sequence): void {if(s.collect1(0,0)===0)this.csi('?61;1;21;22c');}
	DA2(s: Sequence): void {if(s.collect1(0,0)===0)this.csi('>61;'+firmwareVersion+';1c');}
	DA3(s: Sequence): void {if(s.collect1(0,0)===0)this.dcs('!|7E565445');}
	DCH(s: Sequence): void {this.scrollCharacters(s,false,false);}
	DECALN(_s: Sequence): void {
		const t=this.t,s=t.screen;t.region.reset();t.modesPrivate.setNamed('DEC_ORIGIN',false);this.homeCursor();
		for(let i=s.insertDelta;i<s.insertDelta+t.rows;i++){
			while(s.rowData.next()<=i)t.ringAppend(false);
			const row=s.rowData.indexWritable(i),c=basicCell.clone();c.c=69;
			row.shrink(0);row.fill(c,t.columns);
		}
	}
	DECBI(_s: Sequence): void {this.maybeRetreatCursor();this.t.cursorLeftWithScrolling(true);}
	DECDC(s: Sequence): void {this.scrollCharacters(s,false,true);}
	DECFI(_s: Sequence): void {const t=this.t;if(t.screen.cursor.col===t.columns&&t.region.right<t.columns-1)this.maybeRetreatCursor();t.cursorRightWithScrolling(true);}
	DECIC(s: Sequence): void {this.scrollCharacters(s,true,true);}
	DECKPAM(_s: Sequence): void {this.t.modesPrivate.setNamed('DEC_APPLICATION_KEYPAD',true);}
	DECKPNM(_s: Sequence): void {this.t.modesPrivate.setNamed('DEC_APPLICATION_KEYPAD',false);}
	DECPCTERM_OR_XTERM_RPM(s: Sequence): void {if(s.sizeFinal()<=1)this.XTERM_RPM(s);}
	DECRC(_s: Sequence): void {this.t.restoreCursor();}
	DECREQTPARM(s: Sequence): void {
		const p=s.collect1(0,0);if(p===0||p===1)this.csi((p+2)+';1;1;120;120;1;0x');
	}
	DECREQTPARM_OR_WYCDIR(s: Sequence): void {if(s.sizeFinal()<=1)this.DECREQTPARM(s);}
	DECRQCRA(s: Sequence): void {this.dcs((s.collect1(0)<0?'':s.collect1(0))+'!~0000');}
	DECRQM_DEC(s: Sequence): void {const p=s.collect1(0);this.csi('?'+p+';'+this.t.modesPrivate.report(p)+'$y');}
	DECRQM_ECMA(s: Sequence): void {const p=s.collect1(0);this.csi(p+';'+this.t.modesEcma.report(p)+'$y');}
	DECRQPSR(s: Sequence): void {if([1,2].includes(s.collect1(0)))this.dcs('0$u');}
	DECRQSS(s: Sequence): void {
		const p=new Parser();p.feed(0x9b);
		let rv=SeqType.NONE;
		for(const c of s.string()){if(c<0x20||c>=0x7f){this.dcs('0$r');return;}rv=p.feed(c);}
		const req=new Sequence(p),t=this.t;
		if(rv!==SeqType.CSI||req.size()>0){this.dcs('0$r');return;}
		switch(req.command()){
			case Command.DECSCUSR:this.dcs('1$r'+t.cursorStyle+' q');break;
			case Command.DECSTBM:this.dcs('1$r'+(t.region.top+1)+';'+(t.region.bottom+1)+'r');break;
			case Command.DECSLRM_OR_SCOSC:this.dcs('1$r'+(t.region.left+1)+';'+(t.region.right+1)+'s');break;
			default:this.dcs('0$r');
		}
	}
	DECRQTSR(s: Sequence): void {if([1,2].includes(s.collect1(0)))this.dcs('0$s');}
	DECSC(_s: Sequence): void {this.t.saveCursor();}
	DECSCL(_s: Sequence): void {} // Upstream disabled implementation.
	DECSCUSR(s: Sequence): void {const p=s.collect1(0,0);if(p>=0&&p<=6)this.t.cursorStyle=p;}
	DECSED(s: Sequence): void {this.eraseInDisplay(s);}
	DECSEL(s: Sequence): void {this.eraseInLine(s);}
	DECSLPP(s: Sequence): void {let p=s.collect1(0);if(p===0)p=24;else if(p<24)return;this.t.events.resizeRequest?.(this.t.columns,p);}
	DECSLPP_OR_XTERM_WM(s: Sequence): void {const p=s.collect1(0);if(p>0&&p<24)this.XTERM_WM(s);else this.DECSLPP(s);}
	DECSLRM_OR_SCOSC(s: Sequence): void {
		const t=this.t;if(!t.modesPrivate.enabled('DECLRMM')){this.SCOSC(s);return;}
		const left=s.collect1(0,1,1,t.columns),right=s.collect1(s.next(0),t.columns,1,t.columns);
		if(right<=left)return;t.region.setHorizontal(left-1,right-1);this.extendRestrictedRing();this.homeCursor();
	}
	DECSR(s: Sequence): void {const token=s.collect1(0);this.t.reset(true,true);this.csi((token<0?'':token)+'*q');}
	DECST8C(s: Sequence): void {if(s.collect1(0)===5){this.t.tabstops.reset(8);this.t.tabstops.unset(0);}}
	DECSTBM(s: Sequence): void {
		const t=this.t,top=s.collect1(0,1,1,t.rows),bottom=s.collect1(s.next(0),t.rows,1,t.rows);
		if(bottom<=top)return;t.region.setVertical(top-1,bottom-1);this.extendRestrictedRing();this.homeCursor();
	}
	DECSTR(_s: Sequence): void {this.t.reset(false,false);}
	DL(s: Sequence): void {this.scrollLines(s,false);}
	DSR_DEC(s: Sequence): void {
		switch(s.collect1(0)){
			case 6:this.csi('?'+this.cursorReport().join(';')+';1R');break;
			case 15:this.csi('?13n');break;case 25:this.csi('?21n');break;case 26:this.csi('?27;0;0;5n');break;
			case 55:this.csi('?53n');break;case 56:this.csi('?57;0n');break;case 62:this.csi('0*{');break;
			case 63:this.dcs((s.collect1(1)<0?'':s.collect1(1))+'!~0000');break;
			case 75:this.csi('?70n');break;case 85:this.csi('?83n');break;
		}
	}
	DSR_ECMA(s: Sequence): void {switch(s.collect1(0)){case 5:this.csi('0n');break;case 6:this.csi(this.cursorReport().join(';')+'R');break;}}
	ECH(s: Sequence): void {this.eraseCharacters(n(s),false);}
	ED(s: Sequence): void {this.eraseInDisplay(s);}
	EL(s: Sequence): void {this.eraseInLine(s);}
	FF(s: Sequence): void {this.LF(s);}
	GnDm(s: Sequence): void {if(s.slot()<2)this.t.replacements[s.slot()]=s.charset()===Charset.DEC_SPECIAL_GRAPHIC;}
	HPA(s: Sequence): void {this.CHA(s);}
	HPR(_s: Sequence): void {} // Upstream body disabled.
	HT(_s: Sequence): void {this.moveCursorTabForward();}
	HTJ(_s: Sequence): void {this.moveCursorTabForward();}
	HTS(_s: Sequence): void {this.t.tabstops.set(this.t.getXtermCursorColumn());}
	HVP(s: Sequence): void {this.CUP(s);}
	ICH(s: Sequence): void {this.scrollCharacters(s,true,false);}
	IL(s: Sequence): void {this.scrollLines(s,true);}
	IND(s: Sequence): void {this.LF(s);}
	LF(_s: Sequence): void {this.lineFeed();}
	LS0(_s: Sequence): void {this.t.replacement=0;}
	LS1(_s: Sequence): void {this.t.replacement=1;}
	LS1R(_s: Sequence): void {}
	LS2(_s: Sequence): void {}
	LS2R(_s: Sequence): void {}
	LS3(_s: Sequence): void {}
	LS3R(_s: Sequence): void {}
	NEL(_s: Sequence): void {this.t.cursorDownWithScrolling(true);this.carriageReturn();}
	private oscColorIndex(osc:number,value:number):number|undefined {
		if(value<0)return;
		if(osc===4||osc===104){if(value<256)return value;value-=256;}
		if(value===0)return BOLD_FG;
		if(value<=4)return -1;
	}
	private setOscColor(s:Sequence,osc:number,number:number,index:number,fallback:number,spec:string):void {
		const palette=this.t.palette;
		if(spec==='?'){
			const color=(index!==-1?palette.getColor(index):undefined)??(fallback!==-1?palette.getColor(fallback):undefined)??black;
			this.t.send(OSC+osc+';'+(number!==-1?number+';':'')+rgbString(color)+(s.st()===7?'\x07':ST));
		}else if(index!==-1){const color=parseColor(spec);if(color)palette.setColor(index,0,color);}
	}
	OSC(s: Sequence): void {
		const t=this.t,str=s.stringUtf8(),separator=str.indexOf(';'),head=separator<0?str:str.slice(0,separator);
		if(head!==''&&!/^\d+$/.test(head))return;
		const osc=head===''?-1:Number(head),rest=separator<0?'':str.slice(separator+1),tokens=rest.split(';');
		switch(osc){
			case 6:case 7:{
				let valid='';try{const u=new URL(rest);if(u.protocol==='file:'&&u.pathname&&decodeURIComponent(u.pathname))valid=rest;}catch{}
				if(osc===6)this.currentFileUri=valid;else this.currentDirectoryUri=valid;break;
			}
			case 8:{
				if(!this.allowHyperlink||separator<0||tokens.length<2)return;
				let id='';
				for(const token of tokens[0].split(':'))if(token.startsWith('id=')){if(enc.encode(token.slice(3)).length<=250)id=token.slice(3);break;}
				if(!id)id=':'+this.hyperlinkAutoId++;
				const uri=tokens.slice(1).join(';'),len=enc.encode(uri).length;
				t.defaults.attr.hyperlinkIdx=t.screen.rowData.getHyperlinkIdx(len>0&&len<=2083?id+';'+uri:undefined);break;
			}
			case 133:
				switch(tokens[0]){
					case 'A':t.defaults.attr.setShellintegration(1);break;case 'B':t.defaults.attr.setShellintegration(2);break;
					case 'C':t.defaults.attr.setShellintegration(0);break;
					case 'L':while(t.screen.cursor.col>0||t.screen.rowData.isSoftWrapped(t.screen.cursor.row-1)){this.setCursorColumn(0);t.cursorDownWithScrolling(true);}t.maybeApplyBidiAttributes(15);break;
				}break;
			case -1:case 0:case 2:
				t.windowTitle=enc.encode(rest).length<1024?rest:'';t.events.title?.(t.windowTitle);break;
			case 4:case 5:
				for(let i=0;i+1<tokens.length;i+=2){
					const value=tokens[i]===''?-1:/^\d+$/.test(tokens[i])?Number(tokens[i]):-1;
					const index=this.oscColorIndex(osc,value);
					if(index!==undefined)this.setOscColor(s,osc,value,index,DEFAULT_FG,tokens[i+1]);
				}break;
			case 10:case 11:case 12:case 17:case 19:{
				const index=osc===10?DEFAULT_FG:osc===11?DEFAULT_BG:osc===12?CURSOR_BG:osc===17?HIGHLIGHT_BG:HIGHLIGHT_FG;
				if(separator>=0)this.setOscColor(s,osc,-1,index,osc===19?DEFAULT_BG:osc===12||osc===17?DEFAULT_FG:-1,tokens[0]);
				break;
			}
			case 104:case 105:
				if(rest===''){if(osc===104)t.palette.resetIndexed();t.palette.resetColor(BOLD_FG,0);}
				else for(const token of tokens){const i=this.oscColorIndex(osc,/^\d+$/.test(token)?Number(token):-1);if(i!==undefined&&i!==-1)t.palette.resetColor(i,0);}
				break;
			case 110:t.palette.resetColor(DEFAULT_FG,0);break;
			case 111:t.palette.resetColor(DEFAULT_BG,0);break;
			case 112:t.palette.resetColor(CURSOR_BG,0);break;
			case 117:t.palette.resetColor(HIGHLIGHT_BG,0);break;
			case 119:t.palette.resetColor(HIGHLIGHT_FG,0);break;
		}
	}
	REP(s: Sequence): void {
		const t=this.t;if(t.lastGraphic===0)return;
		const count=s.collect1(0,1,1,t.columns-t.screen.cursor.col);
		for(let i=0;i<count;i++)t.insertChar(t.lastGraphic);
	}
	RI(_s: Sequence): void {this.maybeRetreatCursor();this.t.cursorUpWithScrolling(true);}
	RIS(_s: Sequence): void {this.t.reset(true,true);}
	RM_DEC(s: Sequence): void {this.setModesPrivate(s,false);}
	RM_ECMA(s: Sequence): void {this.setModeEcma(s,false);}
	SCORC(_s: Sequence): void {this.t.restoreCursor();}
	SCOSC(_s: Sequence): void {this.t.saveCursor();}
	SCP(s: Sequence): void {const p=s.collect1(0,0);if(p>=0&&p<=2){this.t.bidiRtl=p===2;this.t.maybeApplyBidiAttributes(2);}}
	SD(s: Sequence): void {this.t.scrollTextDown(this.t.region,n(s),true);}
	SD_OR_XTERM_IHMT(s: Sequence): void {if(s.sizeFinal()<=1)this.SD(s);}
	SGR(s: Sequence): void {
		const t=this.t;if(s.size()===0){t.resetDefaultAttributes(false);return;}
		for(let i=0;i<s.size();i=s.next(i)){
			const p=s.param(i),a=t.defaults.attr;
			switch(p){
				case -1:case 0:t.resetDefaultAttributes(false);break;case 1:a.setBold(true);break;case 2:a.setDim(true);break;case 3:a.setItalic(true);break;
				case 4:{const v=s.paramNonfinal(i)?s.paramRange(i+1,1,0,5,-2):1;if(v!==-2)a.setUnderline(v);break;}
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
	SL(s: Sequence): void {const t=this.t;if(t.region.containsRowCol(t.getXtermCursorRow(),t.getXtermCursorColumn()))t.scrollTextLeft(t.region,n(s),true);}
	SM_DEC(s: Sequence): void {this.setModesPrivate(s,true);}
	SM_ECMA(s: Sequence): void {this.setModeEcma(s,true);}
	SPD(s: Sequence): void {const p=s.collect1(0,0);if(p===0||p===3){this.t.bidiRtl=p===3;this.t.maybeApplyBidiAttributes(2);}}
	SR(s: Sequence): void {const t=this.t;if(t.region.containsRowCol(t.getXtermCursorRow(),t.getXtermCursorColumn()))t.scrollTextRight(t.region,n(s),true);}
	SS2(_s: Sequence): void {}
	SS3(_s: Sequence): void {}
	SU(s: Sequence): void {this.t.scrollTextUp(this.t.region,n(s),true);}
	SUB(_s: Sequence): void {this.t.insertChar(0xfffd);}
	TBC(s: Sequence): void {const t=this.t;switch(s.collect1(0,0)){case 0:t.tabstops.unset(t.getXtermCursorColumn());break;case 2:case 3:case 5:t.tabstops.clear();break;}}
	TCC(_s: Sequence): void {}
	TSR(s: Sequence): void {const p=s.collect1(0);if(p>=1&&p<=this.t.columns)this.t.tabstops.unset(p-1);}
	VPA(s: Sequence): void {this.setCursorRow(s.collect1(0,1)-1);}
	VPR(_s: Sequence): void {}
	VT(s: Sequence): void {this.LF(s);}
	XTERM_RPM(s: Sequence): void {this.saveModePrivate(s,false);}
	XTERM_SHIFTESCAPE(_s: Sequence): void {}
	XTERM_SMGRAPHICS(s: Sequence): void {this.csi('?'+s.collect1(0)+';1S');}
	XTERM_SPM(s: Sequence): void {this.saveModePrivate(s,true);}
	XTERM_VERSION(s: Sequence): void {if(s.collect1(0,0)===0)this.dcs('>|VTE('+firmwareVersion+')');}
	XTERM_WM(s: Sequence): void {
		const t=this.t,p=s.collect1(0);
		switch(p){
			case 1:this.iconified=false;break;case 2:this.iconified=true;break;
			case 4:case 14:case 19:t.pendingCommands.add(Command.XTERM_WM);break;
			case 8:{const {values:[height,width]}=s.collect(1,2);if(width!==-1&&height!==-1)t.events.resizeRequest?.(width,height);break;}
			case 11:this.csi((this.iconified?2:1)+'t');break;case 13:this.csi('3;0;0t');break;
			case 18:this.csi('8;'+t.rows+';'+t.columns+'t');break;
			case 20:this.osc('L');break;case 21:this.osc('l');break;
			case 22:if([-1,0,2].includes(s.collect1(1))){if(t.titleStack.length>=8)t.titleStack.shift();t.titleStack.push(t.windowTitle);}break;
			case 23:if([-1,0,2].includes(s.collect1(1))&&t.titleStack.length){t.windowTitle=t.titleStack.pop()!;t.events.title?.(t.windowTitle);}break;
		}
	}
	dispatch(s: Sequence): void {
		const command=s.command();
		// Active parser commands all have a corresponding handler. NOP entries
		// in parser-cmd.hh are intentionally excluded from the wasm build.
		if(command>=Command.ACK){this.t.pendingCommands.add(command);return;}
		const key=Command[command] as keyof TerminalSequences;
		const handler=this[key];
		if(typeof handler==='function')(handler as (s: Sequence)=>void).call(this,s);
		else this.t.pendingCommands.add(command);
	}
}
