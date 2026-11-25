// GtkSourceView 4.8.4, gtksourceview/gtksourcebuffer.c.
// Copyright (C) 1999-2002 Mikael Hermansson, Chris Phelps, Jeroen Zwartepoorte
// Copyright (C) 2003 Paolo Maggi, Gustavo Giraldez
// SPDX-License-Identifier: LGPL-2.1-or-later
// Partial translation in upstream order. Not yet ported: tag space tracking,
// GType registration/property dispatch, syntax engine,
// pixbuf and child anchors, search context integration,
// invalid-char tags, tag priority and source-tag creation.
// GTK/Pango cursor and GLib Unicode/collation equivalents remain provisional.
import {GtkTextBuffer, GtkTextIter, GtkTextMark, GtkTextTag} from '../../../vgtk/widgets/textBuffer';
import {SourceTextIter} from './textIterAdapter';
import {GtkSourceMark} from './gtksourcemark';
import {GtkSourceMarksSequence} from './gtksourcemarkssequence';
import {GtkSourceUndoManagerDefault,type GtkSourceUndoManager} from './gtksourceundomanagerdefault';

const BRACKET_MATCHING_CHARS_LIMIT = 10000;
const CONTEXT_CLASSES_PREFIX = 'gtksourceview:context-classes:';
const UPDATE_BRACKET_DELAY = 50;
const isSpace = (ch:string) => /^[\t\n\f\r\p{Z}]$/u.test(ch);
export type BracketMatchType = 'none'|'out-of-range'|'not-found'|'found';
export interface BracketMatch {
	state: BracketMatchType;
	bracket?: GtkTextIter;
	match?: GtkTextIter;
}
export type ChangeCaseType = 'lower'|'upper'|'toggle'|'title';
export const SortFlags = {NONE:0, CASE_SENSITIVE:1, REVERSE_ORDER:2, REMOVE_DUPLICATES:4} as const;

export class GtkSourceBuffer extends GtkTextBuffer {
	private bracketMatchState: BracketMatchType = 'none';
	private bracketMatchTag: GtkTextTag|null = null;
	private bracketHighlightingTimeout: ReturnType<typeof setTimeout>|undefined;
	private tmpInsertMark: GtkTextMark|null = null;
	private tmpSelectionBoundMark: GtkTextMark|null = null;
	private bracketStyle: Record<string,unknown> = {};
	private undoManager:GtkSourceUndoManager|null=null;
	private undoManagerOwned=false;
	private undoHandlers:number[]=[];
	private allSourceMarks:GtkSourceMarksSequence<GtkSourceMark>;
	private sourceMarks=new Map<string,GtkSourceMarksSequence<GtkSourceMark>>();

	constructor(properties:Record<string,unknown>={}) {
		super({'highlight-syntax':true,'highlight-matching-brackets':true,'max-undo-levels':-1,'implicit-trailing-newline':true,...properties});
		this.allSourceMarks=new GtkSourceMarksSequence(this);
		this.connect('changed',()=>this.cursorMoved(),{after:true});
		this.connect('mark-set',(_b,_iter,mark:GtkTextMark)=>{
			if(mark instanceof GtkSourceMark){
				this.addSourceMark(mark);this.emit('source-mark-updated',mark);
			} else if (mark===this.getInsert()) this.cursorMoved();
		},{after:true});
		this.connect('mark-deleted',(_b,mark:GtkTextMark)=>this.sourceMarkDeleted(mark),{after:true});
		this.connect('notify::highlight-matching-brackets',()=>this.updateBracketHighlighting());
		this.setUndoManager(null);
		this.setDefaultHandler('undo',()=>this.undoManager?.undo());
		this.setDefaultHandler('redo',()=>this.undoManager?.redo());
	}
	override dispose():void {
		for(const mark of this.allSourceMarks.getMarksInRange(...this.getBounds()))mark.setSourceBuffer(null);
		this.emit('source-buffer-disposing');
		this.sourceMarks.clear();
		this.disconnectUndoManager();
		if (this.bracketHighlightingTimeout !== undefined) clearTimeout(this.bracketHighlightingTimeout);
		this.bracketHighlightingTimeout=undefined;
		super.dispose();
	}
	private disconnectUndoManager():void {
		const manager=this.undoManager;
		if(!manager)return;
		for(const id of this.undoHandlers)manager.disconnect(id);
		if(this.undoManagerOwned)manager.dispose();
		this.undoManager=null;this.undoHandlers=[];
	}
	setUndoManager(manager:GtkSourceUndoManager|null):void {
		if(manager!==null&&manager===this.undoManager)return;
		this.disconnectUndoManager();
		this.undoManagerOwned=manager===null;
		this.undoManager=manager??new GtkSourceUndoManagerDefault(this,this.getMaxUndoLevels());
		this.undoHandlers=[
			this.undoManager.connect('can-undo-changed',()=>this.setProperty('can-undo',this.canUndo())),
			this.undoManager.connect('can-redo-changed',()=>this.setProperty('can-redo',this.canRedo())),
		];
		this.setProperty('undo-manager',this.undoManager);
		this.setProperty('can-undo',this.canUndo());
		this.setProperty('can-redo',this.canRedo());
	}
	getUndoManager():GtkSourceUndoManager|null{return this.undoManager;}
	canUndo():boolean{return this.undoManager?.canUndo()??false;}
	canRedo():boolean{return this.undoManager?.canRedo()??false;}
	undo():void{this.emit('undo');}
	redo():void{this.emit('redo');}
	getMaxUndoLevels():number{return this.getProperty('max-undo-levels');}
	setMaxUndoLevels(value:number):void{
		if(this.getMaxUndoLevels()===value)return;
		if(!Number.isInteger(value)||value<-1)throw Error('Invalid max undo levels');
		if(this.undoManager instanceof GtkSourceUndoManagerDefault)this.undoManager.setMaxUndoLevels(value);
		this.setProperty('max-undo-levels',value);
	}
	beginNotUndoableAction():void{this.undoManager?.beginNotUndoableAction();}
	endNotUndoableAction():void{this.undoManager?.endNotUndoableAction();}
	isUndoRedoEnabled():boolean{
		return this.undoManager!==null&&(!(this.undoManager instanceof GtkSourceUndoManagerDefault)||this.getMaxUndoLevels()!==0);
	}
	private updateBracketMatchStyle():void {
		if (!this.bracketMatchTag) return;
		for (const [key,value] of Object.entries(this.bracketStyle)) this.bracketMatchTag.setProperty(key,value);
	}
	private getBracketMatchTag():GtkTextTag {
		if (!this.bracketMatchTag) {
			this.bracketMatchTag=this.createTag(null);
			this.updateBracketMatchStyle();
		}
		return this.bracketMatchTag;
	}
	peekBracketMatchTag():GtkTextTag|null { return this.bracketMatchTag; }
	private bracketPair(baseChar:string):[string,number] {
		switch(baseChar) {
			case '{': return ['}',1];
			case '(': return [')',1];
			case '[': return [']',1];
			case '<': return ['>',1];
			case '}': return ['{',-1];
			case ')': return ['(',-1];
			case ']': return ['[',-1];
			case '>': return ['<',-1];
			default: return ['',0];
		}
	}
	updateBracketHighlighting():void {
		if (this.bracketMatchTag) {
			// Full range removal pending toolkit tag-toggle/minimal damage API.
			this.removeTag(this.bracketMatchTag,...this.getBounds());
		}
		if (!this.getHighlightMatchingBrackets()) {
			if (this.bracketMatchTag) this.getTagTable().remove(this.bracketMatchTag);
			this.bracketMatchTag=null;
			return;
		}
		const insertIter=this.getIterAtMark(this.getInsert());
		const previousState=this.bracketMatchState;
		const {state,bracket,match}=this.findBracketMatch(insertIter);
		this.bracketMatchState=state;
		if (state==='found' && bracket && match) {
			this.emit('bracket-matched',match,state);
			for (const iter of [match,bracket]) {
				const nextIter=iter.copy();
				nextIter.forwardChar();
				this.applyTag(this.getBracketMatchTag(),iter,nextIter);
			}
			return;
		}
		if (previousState!=='none'||state!=='none') this.emit('bracket-matched',null,state);
	}
	private bracketHighlightingTimeoutCb():void {
		this.updateBracketHighlighting();
		this.bracketHighlightingTimeout=undefined;
	}
	private queueBracketHighlightingUpdate():void {
		if (this.bracketHighlightingTimeout!==undefined) clearTimeout(this.bracketHighlightingTimeout);
		this.bracketHighlightingTimeout=setTimeout(()=>this.bracketHighlightingTimeoutCb(),UPDATE_BRACKET_DELAY);
	}
	private cursorMoved():void { this.queueBracketHighlightingUpdate(); }
	private getBracketMatchingContextClassMask(iter:GtkTextIter):number {
		let mask=0;
		for (const [i,name] of ['comment','string'].entries()) mask|=Number(this.iterHasContextClass(iter,name))<<i;
		return mask;
	}
	private findBracketMatchReal(pos:GtkTextIter):BracketMatchType {
		const baseChar=pos.getChar();
		const [searchChar,direction]=this.bracketPair(baseChar);
		if (direction===0) return 'none';
		const cclassMask=this.getBracketMatchingContextClassMask(pos);
		const iter=pos.copy();
		let bracketCount=0, charCount=0, found=false;
		do {
			iter.forwardChars(direction);
			const curChar=iter.getChar();
			charCount++;
			const curMask=this.getBracketMatchingContextClassMask(iter);
			if ((cclassMask&curMask)!==cclassMask) {
				found=false;
				break;
			}
			if (cclassMask!==curMask) continue;
			if (curChar===searchChar) {
				if (bracketCount===0) {
					found=true;
					break;
				}
				bracketCount--;
			} else if (curChar===baseChar) bracketCount++;
		} while (!iter.isEnd()&&!iter.isStart()&&charCount<BRACKET_MATCHING_CHARS_LIMIT);
		if (found) {
			pos.revalidate(iter.getOffset());
			return 'found';
		}
		if (charCount>=BRACKET_MATCHING_CHARS_LIMIT) return 'out-of-range';
		return 'not-found';
	}
	findBracketMatch(pos:GtkTextIter):BracketMatch {
		let bracketMatch=pos.copy();
		const resultRight=this.findBracketMatchReal(bracketMatch);
		if (resultRight==='found') return {state:'found',bracket:pos.copy(),match:bracketMatch};
		const prev=pos.copy();
		const adapter=new SourceTextIter(prev);
		let resultLeft:BracketMatchType='none';
		if (!adapter.startsLine()&&adapter.backwardCursorPosition()) {
			bracketMatch=prev.copy();
			resultLeft=this.findBracketMatchReal(bracketMatch);
		}
		if (resultLeft==='found') return {state:'found',bracket:prev,match:bracketMatch};
		if (resultRight==='none') return {state:resultLeft};
		if (resultLeft==='none') return {state:resultRight};
		return {state:resultRight};
	}
	getHighlightMatchingBrackets():boolean { return this.getProperty('highlight-matching-brackets'); }
	setHighlightMatchingBrackets(highlight:boolean):void { this.setProperty('highlight-matching-brackets',Boolean(highlight)); }
	getHighlightSyntax():boolean { return this.getProperty('highlight-syntax'); }
	setHighlightSyntax(highlight:boolean):void { this.setProperty('highlight-syntax',Boolean(highlight)); }
	// Style application seam until GtkSourceStyleScheme is ported.
	setBracketMatchStyle(style:Record<string,unknown>):void {
		if (this.bracketMatchTag) for (const key of Object.keys(this.bracketStyle)) this.bracketMatchTag.setProperty(key,undefined);
		this.bracketStyle={...style};
		this.updateBracketMatchStyle();
	}
	private addSourceMark(mark:GtkSourceMark):void{
		mark.setSourceBuffer(this);this.allSourceMarks.add(mark);
		const category=mark.getCategory();
		let seq=this.sourceMarks.get(category);
		if(!seq){seq=new GtkSourceMarksSequence(this);this.sourceMarks.set(category,seq);}
		seq.add(mark);
	}
	private sourceMarkDeleted(mark:GtkTextMark):void{
		if(!(mark instanceof GtkSourceMark))return;
		const category=mark.getCategory(),seq=this.sourceMarks.get(category);
		if(seq?.isEmpty()){seq.dispose();this.sourceMarks.delete(category);}
		mark.setSourceBuffer(null);this.emit('source-mark-updated',mark);
	}
	createSourceMark(name:string|null,category:string,where:GtkTextIter):GtkSourceMark{
		const mark=new GtkSourceMark(name,category);this.addMark(mark,where);return mark;
	}
	private getMarksSequence(category:string|null):GtkSourceMarksSequence<GtkSourceMark>|undefined{
		return category===null?this.allSourceMarks:this.sourceMarks.get(category);
	}
	sourceMarkNext(mark:GtkSourceMark,category:string|null=null):GtkSourceMark|null{return this.getMarksSequence(category)?.next(mark)??null;}
	sourceMarkPrev(mark:GtkSourceMark,category:string|null=null):GtkSourceMark|null{return this.getMarksSequence(category)?.prev(mark)??null;}
	forwardIterToSourceMark(iter:GtkTextIter,category:string|null=null):boolean{return this.getMarksSequence(category)?.forwardIter(iter)??false;}
	backwardIterToSourceMark(iter:GtkTextIter,category:string|null=null):boolean{return this.getMarksSequence(category)?.backwardIter(iter)??false;}
	getSourceMarksAtIter(iter:GtkTextIter,category:string|null=null):GtkSourceMark[]{return this.getMarksSequence(category)?.getMarksAtIter(iter)??[];}
	getSourceMarksAtLine(line:number,category:string|null=null):GtkSourceMark[]{
		const seq=this.getMarksSequence(category);
		if(!seq)return [];
		const start=this.getIterAtLine(line),end=start.copy();
		const adapter=new SourceTextIter(end);
		if(!adapter.endsLine())adapter.forwardToLineEnd();
		return seq.getMarksInRange(start,end);
	}
	removeSourceMarks(start:GtkTextIter,end:GtkTextIter,category:string|null=null):void{
		for(const mark of this.getMarksSequence(category)?.getMarksInRange(start,end)??[])this.deleteMark(mark);
	}
	hasSourceMarks():boolean{return !this.allSourceMarks.isEmpty();}
	private getContextClassTag(contextClass:string):GtkTextTag|undefined {
		return this.getTagTable().lookup(CONTEXT_CLASSES_PREFIX+contextClass);
	}
	iterHasContextClass(iter:GtkTextIter,contextClass:string):boolean {
		const tag=this.getContextClassTag(contextClass);
		return tag!==undefined&&iter.getTags().includes(tag);
	}
	getContextClassesAtIter(iter:GtkTextIter):string[] {
		return iter.getTags().flatMap(tag=>tag.name?.startsWith(CONTEXT_CLASSES_PREFIX)?[tag.name.slice(CONTEXT_CLASSES_PREFIX.length)]:[]);
	}
	iterForwardToContextClassToggle(iter:GtkTextIter,contextClass:string):boolean {
		const tag=this.getContextClassTag(contextClass);
		if (!tag) return false;
		let previous=iter.getTags().includes(tag);
		while (!iter.isEnd()) {
			iter.forwardChar();
			const current=iter.getTags().includes(tag);
			if (previous!==current) return true;
			previous=current;
		}
		return false;
	}
	iterBackwardToContextClassToggle(iter:GtkTextIter,contextClass:string):boolean {
		const tag=this.getContextClassTag(contextClass);
		if (!tag) return false;
		while (!iter.isStart()) {
			iter.backwardChar();
			const prev=iter.copy();
			const current=iter.getTags().includes(tag);
			const previous=prev.backwardChar()&&prev.getTags().includes(tag);
			if (previous!==current) return true;
		}
		return false;
	}
	saveAndClearSelection():void {
		if (!this.getHasSelection()) return;
		if (this.tmpInsertMark||this.tmpSelectionBoundMark) throw Error('Selection already saved');
		const insertIter=this.getIterAtMark(this.getInsert());
		const selectionBoundIter=this.getIterAtMark(this.getSelectionBound());
		this.tmpInsertMark=this.createMark(null,insertIter,false);
		this.tmpSelectionBoundMark=this.createMark(null,selectionBoundIter,false);
		this.placeCursor(insertIter);
	}
	restoreSelection():void {
		if (this.tmpInsertMark&&this.tmpSelectionBoundMark) {
			this.selectRange(this.getIterAtMark(this.tmpInsertMark),this.getIterAtMark(this.tmpSelectionBoundMark));
			this.deleteMark(this.tmpInsertMark);
			this.deleteMark(this.tmpSelectionBoundMark);
			this.tmpInsertMark=null;
			this.tmpSelectionBoundMark=null;
		}
	}
	private doLowerCase(start:GtkTextIter,end:GtkTextIter):string { return this.getText(start,end,true).toLowerCase(); }
	private doUpperCase(start:GtkTextIter,end:GtkTextIter):string { return this.getText(start,end,true).toUpperCase(); }
	private doToggleCase(start:GtkTextIter,end:GtkTextIter):string {
		let result='';
		for (const {segment} of new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(this.getText(start,end,true))) {
			const down=segment.toLowerCase(),up=segment.toUpperCase();
			if (segment===down) result+=up;
			else if (segment===up) result+=down;
			else result+=segment;
		}
		return result;
	}
	private doTitleCase(start:GtkTextIter,end:GtkTextIter):string {
		let result='',offset=start.getOffset();
		const titleDigraphs:Record<string,string>={'\u01c4':'\u01c5','\u01c5':'\u01c5','\u01c6':'\u01c5','\u01c7':'\u01c8','\u01c8':'\u01c8','\u01c9':'\u01c8','\u01ca':'\u01cb','\u01cb':'\u01cb','\u01cc':'\u01cb','\u01f1':'\u01f2','\u01f2':'\u01f2','\u01f3':'\u01f2'};
		for (const {segment} of new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(this.getText(start,end,true))) {
			if (new SourceTextIter(this.getIterAtOffset(offset)).startsWord()) {
				result+=Array.from(segment.normalize('NFD')).length===1?(titleDigraphs[segment]??segment.toUpperCase()):segment.toUpperCase();
			} else result+=segment.toLowerCase();
			offset+=Array.from(segment).length;
		}
		return result;
	}
	changeCase(caseType:ChangeCaseType,start:GtkTextIter,end:GtkTextIter):void {
		if (start.compare(end)>0) {
			const offset=start.getOffset();
			start.revalidate(end.getOffset());
			end.revalidate(offset);
		}
		let newText:string;
		switch(caseType) {
			case 'lower':newText=this.doLowerCase(start,end);break;
			case 'upper':newText=this.doUpperCase(start,end);break;
			case 'toggle':newText=this.doToggleCase(start,end);break;
			case 'title':newText=this.doTitleCase(start,end);break;
			default:throw Error('Invalid source change case type');
		}
		this.beginUserAction();
		try { this.delete(start,end);this.insert(start,newText); }
		finally { this.endUserAction(); }
	}
	private moveToLineTextEnd(iter:GtkTextIter):void {
		const adapter=new SourceTextIter(iter),line=adapter.getLine();
		if (!adapter.endsLine()) adapter.forwardToLineEnd();
		while (iter.backwardChar()&&adapter.getLine()===line) {
			if (!isSpace(iter.getChar())) break;
		}
		iter.forwardChar();
	}
	joinLines(start:GtkTextIter,end:GtkTextIter):void {
		if (start.compare(end)>0) {
			const offset=start.getOffset();start.revalidate(end.getOffset());end.revalidate(offset);
		}
		const endMark=this.createMark(null,end,false);
		this.saveAndClearSelection();
		this.beginUserAction();
		try {
			this.moveToLineTextEnd(start);
			if (!new SourceTextIter(end).endsLine()) new SourceTextIter(end).forwardToLineEnd();
			while (start.compare(end)<0) {
				const iter=start.copy();
				do {
					if (!isSpace(iter.getChar())) break;
				} while (iter.forwardChar()&&iter.compare(end)<0);
				if (!iter.isEnd()) {
					this.delete(start,iter);
					if (!new SourceTextIter(start).endsLine()) this.insert(start,' ',1);
				}
				this.moveToLineTextEnd(start);
				end.revalidate(this.getIterAtMark(endMark).getOffset());
			}
		} finally {
			this.endUserAction();
			this.restoreSelection();
			this.deleteMark(endMark);
		}
	}
	private getLineSlice(line:number):string {
		const start=this.getIterAtLine(line),end=start.copy(),adapter=new SourceTextIter(end);
		if (!adapter.endsLine()) adapter.forwardToLineEnd();
		return this.getSlice(start,end,true);
	}
	sortLines(start:GtkTextIter,end:GtkTextIter,flags:number,column:number):void {
		if (start.compare(end)>0) {
			const offset=start.getOffset();start.revalidate(end.getOffset());end.revalidate(offset);
		}
		const startLine=start.getLine();
		let endLine=end.getLine();
		if (!new SourceTextIter(start).startsLine()) new SourceTextIter(start).setLineOffset(0);
		if (new SourceTextIter(end).startsLine()) endLine=Math.max(startLine,endLine-1);
		else end.revalidate(this.getIterAtLine(endLine+1).getOffset());
		if (startLine===endLine) return;
		const lines:{line:string,key:string|null}[]=[];
		for (let i=startLine;i<=endLine;i++) {
			const line=this.getLineSlice(i);
			const key=Array.from(flags&SortFlags.CASE_SENSITIVE?line:line.toLowerCase());
			lines.push({line,key:key.length<column?null:key.slice(column).join('').normalize('NFC')});
		}
		// C-locale collation fallback; GLib casefold/collate data remains pending.
		const compare=(a:string|null,b:string|null):number=>{
			if (a===b) return 0;
			if (a===null) return -1;
			if (b===null) return 1;
			const aa=Array.from(a),bb=Array.from(b);
			for (let i=0;i<Math.min(aa.length,bb.length);i++) {
				const d=aa[i].codePointAt(0)!-bb[i].codePointAt(0)!;
				if (d) return d;
			}
			return aa.length-bb.length;
		};
		lines.sort((a,b)=>flags&SortFlags.REVERSE_ORDER?compare(b.key,a.key):compare(a.key,b.key));
		this.saveAndClearSelection();
		this.beginUserAction();
		try {
			this.delete(start,end);
			let lastLine:string|null=null;
			for (const {line} of lines) {
				if (flags&SortFlags.REMOVE_DUPLICATES&&lastLine===line) continue;
				this.insert(start,line);
				this.insert(start,'\n',1);
				lastLine=line;
			}
		} finally {
			this.endUserAction();
			this.restoreSelection();
		}
	}
	setImplicitTrailingNewline(value:boolean):void { this.setProperty('implicit-trailing-newline',Boolean(value)); }
	getImplicitTrailingNewline():boolean { return this.getProperty('implicit-trailing-newline'); }
}
